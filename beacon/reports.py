"""Local survey exports. Missing measurements stay blank, even in averages."""

import csv
import io
import json
import re
import statistics
import sys
from datetime import datetime, timezone
from functools import cache

from openpyxl import Workbook
from openpyxl.formatting.rule import ColorScaleRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter, quote_sheetname
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.hyperlink import Hyperlink

from . import VERSION
from .identity import from_radio


PLATFORM = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "Desktop")
EXPORTER = f"PiNT Beacon {VERSION} ({PLATFORM})"

# Keep the survey time grammar in step with reportUTC in ui/core.js.
# Only convert a known instant. Keep unzoned and invalid legacy text verbatim.
_STAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?P<fraction>\.[0-9]{1,9})?(?:Z|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])"
)


def _survey_time(value, *, excel=False):
    match = _STAMP.fullmatch(value) if isinstance(value, str) else None
    if not match:
        return value
    try:
        utc = datetime.fromisoformat(value).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return value
    if excel and utc.year >= 1900:
        return utc.replace(tzinfo=None)
    # Offset conversion never changes the fractional second. Keep the source precision.
    return utc.replace(tzinfo=None).isoformat(timespec="seconds") + (match["fraction"] or "") + "Z"


RADIO = {
    "SSID": "ssid", "BSSID": "bssid", "RSSI (dBm)": "rssi", "SNR (dB)": "snr",
    "Noise (dBm)": "noise", "Band (GHz)": "band", "Channel": "channel",
    "Width (MHz)": "width", "Primary (MHz)": "frequency", "Centre (MHz)": "center",
    "PHY": "phy", "Security": "security", "Country": "country",
    "MCS": "mcs", "NSS": "nss", "Tx PHY (Mbps)": "tx_rate", "Rx PHY (Mbps)": "rx_rate",
    "Traffic Rx (Mbps)": "traffic_rx", "Traffic Tx (Mbps)": "traffic_tx",
    "Interface": "interface", "IPv4": "ipv4", "Status": "status", "Message": "message",
}
TEST = {
    "Provider": "provider", "Target": "target", "Started (UTC)": "start", "Ended (UTC)": "end",
    "Download (Mbps)": "download", "Upload (Mbps)": "upload", "Latency (ms)": "latency",
    "Jitter (ms)": "jitter", "Loss (%)": "loss", "Link changed": "changed",
    "Problem": "error",
}
BEACON = {
    "Layout": "channel_layout", "Segment centres (MHz)": "segment_centers",
    "Stations": "station_count", "Advertised utilisation (%)": "channel_utilisation",
    "BSS colour": "bss_colour", "Beacon interval (TU)": "beacon_interval_tu",
    "Beacon interval (ms)": "beacon_interval_ms",
    "Disabled bitmap": "disabled_subchannel_bitmap",
}
IDENTITY = {
    "AP name": "name", "WPS device name": "device", "Advertised make": "make",
    "Model": "model", "Model number": "number", "BSSID OUI registrant": "oui",
    "AP field sources": "sources", "AP field conflicts": "conflicts",
}


def _json(value):
    if value is not None:
        # Escaped, a semicolon in the data can't split a CSV cell. It reads back unchanged.
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace(";", "\\u003b")


def _fields(mapping, data):
    values = {column: data.get(key) for column, key in mapping.items()}
    return {k: _json(v) if isinstance(v, (list, dict)) else v for k, v in values.items()}


def _numbers(rows, key):
    return [r[key] for r in rows if type(r.get(key)) in (float, int)]


def _stats(samples):
    mcs = _numbers(samples, "mcs")
    tx = _numbers(samples, "tx_rate")
    rssi = _numbers(samples, "rssi")
    snr = _numbers(samples, "snr")
    return {
        "Avg RSSI (dBm)": statistics.fmean(rssi) if rssi else None,
        "Avg SNR (dB)": statistics.fmean(snr) if snr else None,
        "Avg Tx (Mbps)": statistics.fmean(tx) if tx else None,
        "Min MCS": min(mcs, default=None), "Max MCS": max(mcs, default=None),
        "MCS available": len(mcs) / len(samples) if samples else None,
    }


def _observed_ap(sample):
    """Match the survey's observedAP rule. Raw samples are exported separately."""
    value = sample.get("bssid")
    if (sample.get("status") != "connected" or sample.get("link_warning")
            or sample.get("freshness") == "cached" or not isinstance(value, str)):
        return None
    key = value.lower()
    if re.fullmatch(r"[0-9a-f]{4}(?:\.[0-9a-f]{4}){2}", key):
        key = ":".join(re.findall(r"[0-9a-f]{2}", key))
    elif ":" not in key:
        key = key.replace("-", ":")
    if key != "00:00:00:00:00:00" and re.fullmatch(r"[0-9a-f][02468ace](?::[0-9a-f]{2}){5}", key):
        return key
    return None


def _ap_changes(samples):
    """Count changes between consecutive reliable readings. None means unknown.

    A reading with no reliable AP breaks the comparison. If the AP differs after
    a break, it changed at some point, but nobody can say how often.
    """
    changes = last = None
    broken = False
    for key in map(_observed_ap, samples):
        if not key:
            broken = True
            continue
        changes = changes or 0
        if last and key != last:
            if broken:
                return None
            changes += 1
        last, broken = key, False
    return changes


def _poll(poll, plans):
    samples, tests = poll.get("samples", []), poll.get("tests", [])
    last = samples[-1] if samples else {}
    plan = plans.get(poll.get("plan_id"), {})
    tx, mcs = _numbers(samples, "tx_rate"), _numbers(samples, "mcs")
    rssi = _numbers(samples, "rssi")
    trace_keys = ("time", "bssid", "rssi", "snr", "mcs", "nss", "tx_rate", "rx_rate")
    return {
        "Pin": poll.get("id"), "Room": poll.get("room"), "Time (UTC)": poll.get("time"),
        **_stats(samples), "AP changes": _ap_changes(samples), "Note": poll.get("note"),
        "Duration (s)": poll.get("duration"), "Samples": len(samples),
        "Plan": plan.get("name"), "Page": plan.get("page"), "Plan ID": poll.get("plan_id"),
        "X": poll.get("x"), "Y": poll.get("y"),
        "MCS mode": statistics.mode(mcs) if mcs else None,
        "MCS median": statistics.median(mcs) if mcs else None,
        "Observed NSS": ", ".join(map(str, sorted(set(_numbers(samples, "nss"))))),
        "Min Tx (Mbps)": min(tx, default=None), "Max Tx (Mbps)": max(tx, default=None),
        "Min RSSI (dBm)": min(rssi, default=None), "Max RSSI (dBm)": max(rssi, default=None),
        "Observed BSSIDs": ", ".join(dict.fromkeys(filter(None, map(_observed_ap, samples)))),
        **_fields(RADIO, last),
        "Tests": len(tests), **_fields(TEST, tests[-1] if tests else {}),
        "Trace": _json([{k: s[k] for k in trace_keys if k in s} for s in samples]),
    }


def _beacons(workspace):
    for number, scan in enumerate(workspace.get("scans", []), 1):
        link = scan.get("link")
        for radio in scan.get("radios", []) or [{}]:
            yield {
                "Scan": number, "Room": scan.get("room"), "Time (UTC)": scan.get("time"),
                **_fields(RADIO, radio), **_fields(BEACON, radio),
                "Associated BSSID": link.get("bssid") if isinstance(link, dict) else None,
                "Radio JSON": _json(radio) if radio else None,
                **_fields(IDENTITY, from_radio(radio)),
            }


# Some spreadsheets split on semicolons instead of commas, and then on new lines inside quotes.
# A dash after a new line is left alone, because notes use it for lists.
_CELL_START = re.compile(r";(?=[\s\ufeff]*[-=+@－＝＋＠])|[\r\n](?=[ \t\ufeff]*[=+@＝＋＠])")


def _csv_value(value):
    if not isinstance(value, str):
        return value
    # Spreadsheet clients can evaluate text from the air as formulas, even inside quotes.
    value = _CELL_START.sub(r"\g<0>'", value)
    if value.lstrip().lstrip("\ufeff").lstrip().startswith(("=", "+", "-", "@", "＝", "＋", "－", "＠")):
        return "'" + value
    return value


def csv_report(workspace: dict) -> bytes:
    """One measurement per row with full traces, followed by scan observations."""
    plans = {p["id"]: p for p in workspace.get("plans", [])}
    columns = dict.fromkeys([
        "Mode", "Survey", "Record", *_poll({}, {}), "Samples JSON", "Tests JSON",
        "Scan", *BEACON, "Associated BSSID", "Radio JSON", *IDENTITY,
    ])
    output = io.StringIO(newline="")
    # Quoted text stays in one cell when a spreadsheet splits on commas, semicolons and tabs.
    writer = csv.DictWriter(output, fieldnames=list(columns), restval=None, quoting=csv.QUOTE_STRINGS)
    writer.writeheader()

    def write(kind, row):
        data = {"Mode": workspace["mode"].upper(), "Survey": workspace.get("name"),
                "Record": kind, **row}
        writer.writerow({key: _csv_value(_survey_time(value) if key.endswith("(UTC)") else value)
                         for key, value in data.items()})

    for poll in workspace.get("measurements", []):
        write("Measurement", {**_poll(poll, plans), "Samples JSON": _json(poll.get("samples")),
                              "Tests JSON": _json(poll.get("tests"))})
    for beacon in _beacons(workspace):
        write("Beacon" if beacon["Radio JSON"] else "Empty scan", beacon)
    if not workspace.get("measurements") and not workspace.get("scans"):
        write("Survey", {})
    return output.getvalue().encode("utf-8-sig")


NAVY, TEAL, INK, PALE = "12243B", "007769", "20364B", "EFF5F8"
INVALID = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
WIDTHS = {"Room": 28, "Note": 54, "SSID": 30, "BSSID": 22, "Observed BSSIDs": 44,
          "Target": 36, "Plan": 25, "Plan ID": 38, "Message": 42, "Interface": 24,
          "Security": 24, "Provider": 23, "Trace": 65, "IPv4": 18,
          **{name: 28 for name in IDENTITY}, "AP field sources": 55}


@cache
def _font(size, colour, bold):
    return Font(name="Calibri", size=size, color=colour, bold=bold)


@cache
def _fill(colour):
    return PatternFill("solid", fgColor=colour)


ALIGNMENTS = (Alignment(vertical="center"), Alignment(vertical="center", horizontal="center"))


def _put(cell, value, *, fill=None, colour=INK, bold=False, size=11, centre=False):
    if isinstance(value, str):
        text = INVALID.sub("\ufffd", value)
        if len(text) > 32767:
            text = text[:32700] + "… [Full value in workspace]"
        cell.value = text
        cell.data_type = "s"  # Allow only the fixed calculator formula below.
    else:
        cell.value = value
    cell.font = _font(size, colour, bold)
    cell.alignment = ALIGNMENTS[centre]
    if fill:
        cell.fill = _fill(fill)


def _link(cell, sheet_name, text):
    cell.hyperlink = Hyperlink(ref=cell.coordinate, location=f"{quote_sheetname(sheet_name)}!A1")
    _put(cell, text, colour=TEAL, bold=True, fill="DCF4ED")
    cell.font = Font(name="Calibri", color=TEAL, underline="single", bold=True)


def _sheet(book, name, title, hint):
    sheet = book.create_sheet(name)
    sheet.sheet_view.showGridLines = False
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1 if name in {"Index", "MCS Analysis"} else 0
    sheet.page_setup.fitToHeight = 0
    sheet.sheet_properties.tabColor = NAVY if name == "Index" else TEAL
    sheet.row_dimensions[1].height = 35
    sheet.row_dimensions[2].height = 25
    sheet.row_dimensions[3].height = 22
    end = "L" if name == "MCS Analysis" else "J"
    sheet.merge_cells(f"A1:{end}1")
    _put(sheet["A1"], f"  Exported by {EXPORTER}    /    {book.properties.subject}    /    {title}",
         fill=NAVY, colour="FFFFFF", bold=True, size=15)
    if name != "Index":
        _link(sheet["A2"], "Index", "‹ Index")
    sheet.merge_cells(f"B2:{end}2")
    _put(sheet["B2"], hint, colour=TEAL)
    return sheet


def _value(cell, key, val, row):
    if key.endswith("(UTC)") and isinstance(val, str):
        val = _survey_time(val, excel=True)
        cell.number_format = "dd mmm yyyy hh:mm:ss.000"
    elif key == "MCS available":
        cell.number_format = "0%"
    elif key in ("X", "Y"):
        cell.number_format = "0.0000"
    elif type(val) is float:
        cell.number_format = "#,##0.00"
    _put(cell, val, fill=PALE if row % 2 == 0 else None)


def _table(book, name, title, hint, columns, rows):
    sheet = _sheet(book, name, title, hint)
    sheet.freeze_panes = "C5"
    sheet.row_dimensions[4].height = 26
    for col, key in enumerate(columns, 1):
        _put(sheet.cell(4, col), key, fill=TEAL, colour="FFFFFF", bold=True)
        width = 48 if key.endswith(" JSON") else 30 if key.endswith("(UTC)") else 12
        sheet.column_dimensions[get_column_letter(col)].width = max(WIDTHS.get(key, width), len(key) + 6)
    for i, row in enumerate(rows, 5):
        sheet.row_dimensions[i].height = 21
        for j, key in enumerate(columns, 1):
            if row.get(key) is not None or i % 2 == 0:
                _value(sheet.cell(i, j), key, row.get(key), i)
    if sheet.max_row > 4:
        sheet.auto_filter.ref = f"A4:{get_column_letter(len(columns))}{sheet.max_row}"
        for col, key in enumerate(columns, 1):
            if key in {"Avg RSSI (dBm)", "Avg Tx (Mbps)", "RSSI (dBm)", "Tx PHY (Mbps)"}:
                letter = get_column_letter(col)
                sheet.conditional_formatting.add(
                    f"{letter}5:{letter}{sheet.max_row}",
                    ColorScaleRule(start_type="min", start_color="FFE7CD",
                                   end_type="max", end_color="BAEDE0"),
                )
    return sheet


def _calculator(book):
    sheet = _sheet(book, "MCS Analysis", "MCS analysis",
                   "Edit the five teal inputs to calculate a full-channel, single-user PHY rate.")
    sheet.freeze_panes = "A6"
    for letter in "ABCDEFGHIJKL":
        sheet.column_dimensions[letter].width = 17 if letter in "AB" else 13
    for row in range(4, 30):
        sheet.row_dimensions[row].height = 23
    fields = [
        ("Standard", "Wi-Fi 6", "Wi-Fi 5,Wi-Fi 6"),
        ("MCS", 11, "0,1,2,3,4,5,6,7,8,9,10,11"),
        ("MHz", 80, "20,40,80,160"),
        ("Streams", 2, "1,2,3,4,5,6,7,8"),
        ("GI (ns)", 800, "400,800,1600,3200"),
    ]
    for col, (label, default, choices) in enumerate(fields, 1):
        _put(sheet.cell(4, col), label, fill=TEAL, colour="FFFFFF", bold=True, centre=True)
        cell = sheet.cell(5, col)
        _put(cell, default, fill="DCF4ED", colour=TEAL, bold=True, centre=True)
        rule = DataValidation(type="list", formula1=f'"{choices}"', showErrorMessage=True,
                              error="Choose an option from the list.", errorStyle="stop")
        sheet.add_data_validation(rule)
        rule.add(cell)

    sheet.merge_cells("F4:G4")
    sheet.merge_cells("F5:G5")
    _put(sheet["F4"], "PHY rate (Mbps)", fill=NAVY, colour="FFFFFF", bold=True, centre=True)
    _put(sheet["F5"], None, fill=PALE, colour=NAVY, bold=True, size=14, centre=True)
    sheet["F5"].number_format = "#,##0.0"
    # Reject invalid VHT tuples and pasted input that bypasses Excel's list validation.
    sheet["F5"] = (
        '=IFERROR(IF(AND(COUNT(B5:E5)=4,B5=INT(B5),B5>=0,B5<=11,D5=INT(D5),D5>=1,D5<=8,'
        'OR(AND(A5="Wi-Fi 6",OR(E5=800,E5=1600,E5=3200)),'
        'AND(A5="Wi-Fi 5",B5<=9,OR(E5=400,E5=800),NOT(OR('
        'AND(B5=9,C5=20,D5<>3,D5<>6),AND(B5=6,C5=80,OR(D5=3,D5=7)),'
        'AND(B5=9,C5=80,D5=6),AND(B5=9,C5=160,D5=3)))))),'
        'ROUND(INDEX(C11:C22,B5+1)*INDEX(D11:D22,B5+1)*D5*'
        'INDEX(B28:E29,IF(A5="Wi-Fi 5",1,2),MATCH(C5,B27:E27,0))/'
        '(IF(A5="Wi-Fi 5",3.2,12.8)+E5/1000),1),"Check inputs"),"Check inputs")'
    )
    for row, text in [
        (7, "Wi-Fi 5 supports MCS 0 to 9 and 400 or 800 ns GI. Wi-Fi 6 supports MCS 0 to 11 and 800, 1600 or 3200 ns GI."),
        (8, "Check inputs indicates an unsupported combination. Reference values below use one spatial stream and the shortest guard interval."),
        (24, "PHY rates exclude overhead. Application throughput depends on airtime, contention and the rest of the network path."),
        (25, "Full-channel data subcarriers by width in MHz"),
    ]:
        sheet.merge_cells(start_row=row, end_row=row, start_column=1, end_column=12)
        _put(sheet.cell(row, 1), text, colour=TEAL, bold=row == 25)
    for letter, end, text in [("A", "D", "Modulation and coding"),
                              ("E", "H", "Wi-Fi 5   /   400 ns   /   Mbps"),
                              ("I", "L", "Wi-Fi 6   /   800 ns   /   Mbps")]:
        sheet.merge_cells(f"{letter}9:{end}9")
        _put(sheet[f"{letter}9"], text, fill=NAVY, colour="FFFFFF", bold=True)
    widths = [20, 40, 80, 160]
    vht, he = [52, 108, 234, 468], [234, 468, 980, 1960]
    for col, label in enumerate(["MCS", "Modulation", "Bits", "Code rate"] +
                                [f"{w} MHz" for w in widths] * 2, 1):
        _put(sheet.cell(10, col), label, fill=TEAL, colour="FFFFFF", bold=True, centre=True)
    for row, values in enumerate([["Standard", *widths], ["Wi-Fi 5", *vht], ["Wi-Fi 6", *he]], 27):
        for col, value in enumerate(values, 1):
            _put(sheet.cell(row, col), value, fill=PALE if row > 27 else "DCF4ED", centre=True)
    bits = [1, 2, 2, 4, 4, 6, 6, 6, 8, 8, 10, 10]
    codes = [1/2, 1/2, 3/4, 1/2, 3/4, 2/3, 3/4, 5/6, 3/4, 5/6, 3/4, 5/6]
    for mcs, (depth, code) in enumerate(zip(bits, codes)):
        mod = {1: "BPSK", 2: "QPSK"}.get(depth, f"{2**depth}-QAM")
        rates = [round(depth * code * n / 3.6, 1) if mcs < 9 or (mcs == 9 and n != 52)
                 else None for n in vht] + [round(depth * code * n / 13.6, 1) for n in he]
        for col, value in enumerate([mcs, mod, depth, code, *rates], 1):
            cell = sheet.cell(mcs + 11, col)
            _put(cell, value, fill=PALE if mcs % 2 == 0 else None, centre=True)
            if col == 4:
                cell.number_format = "?/?"
            elif col >= 5:
                cell.number_format = "#,##0.0"


def _room_name(number, room):
    # A numeric prefix keeps different rooms unique after shortening for Excel.
    name = re.sub(r"[\[\]:*?/\\]", " ", INVALID.sub(" ", room)).strip()
    return f"{number} {name}".encode("utf-16-le")[:62].decode("utf-16-le", "ignore").rstrip(" '")


def xlsx_report(workspace: dict) -> bytes:
    book = Workbook()
    book.remove(book.active)
    book.properties.subject = workspace["mode"].upper()
    book.properties.creator = EXPORTER
    book.properties.description = ("Version identifies the exporter. Capture version unknown. "
                                   "Times without a verified zone remain text. Raw JSON retains source values.")
    book.properties.title = INVALID.sub(" ", workspace.get("name") or "Survey")
    plans = {p["id"]: p for p in workspace.get("plans", [])}
    rooms, room_samples, index_rows, samples, tests = {}, {}, [], [], []
    for poll in workspace.get("measurements", []):
        row = _poll(poll, plans)
        room = row["Room"] or "Unlabelled"
        rooms.setdefault(room, []).append(row)
        room_samples.setdefault(room, []).extend(poll.get("samples", []))
        labels = {"Pin": row["Pin"], "Room": row["Room"]}
        for sample in poll.get("samples", []):
            samples.append({**labels, "Time (UTC)": sample.get("time"), **_fields(RADIO, sample),
                            "Radio JSON": _json(sample)})
        for test in poll.get("tests", []):
            tests.append({**labels, **_fields(TEST, test), "Before JSON": _json(test.get("before")),
                          "After JSON": _json(test.get("after")), "Provider JSON": _json(test.get("raw"))})
    for room, rows in rooms.items():
        # One pin with an unknown count makes the room total unknown too.
        changes = [row["AP changes"] for row in rows]
        index_rows.append({"Room": room, "Pins": len(rows), **_stats(room_samples[room]),
                           "AP changes": None if None in changes else sum(changes),
                           "Tests": sum(r["Tests"] for r in rows)})
    index = _table(book, "Index", book.properties.title,
                   "Select a room. Blanks mean unavailable. Avg Tx is the transmit PHY rate. Times without a zone remain text.",
                   ["Room", "Pins", *_stats([]), "AP changes", "Tests"], index_rows)
    _put(index["A2"], "  Survey overview", colour=TEAL, bold=True)
    _calculator(book)
    _table(book, "Beacons", "Beacon observations", "One row per observed radio. An empty scan keeps its timestamp.",
           ["Scan", "Room", "Time (UTC)", *RADIO, *BEACON, "Associated BSSID", "Radio JSON", *IDENTITY],
           _beacons(workspace))
    _table(book, "Throughput", "Throughput history", "Measured across the active network path at test time.",
           ["Pin", "Room", *TEST, "Before JSON", "After JSON", "Provider JSON"], tests)
    _table(book, "Samples", "Individual readings", "One row per sample. Radio JSON includes platform-specific data.",
           ["Pin", "Room", "Time (UTC)", *RADIO, "Radio JSON"], samples)
    for col, name in enumerate(book.sheetnames[1:], 1):
        _link(index.cell(3, col), name, name)
    for number, (room, rows) in enumerate(rooms.items(), 1):
        sheet = _table(book, _room_name(number, room), room,
                       "Final radio sample and latest test. Avg, Min and Max Tx are PHY rates. X and Y are fractions from top left.",
                       list(rows[0]), rows)
        _link(index.cell(4 + number, 1), sheet.title, room)
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()
