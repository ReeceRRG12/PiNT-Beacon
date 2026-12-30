import csv
from datetime import datetime
from io import BytesIO, StringIO
import json
from unittest import TestCase

from openpyxl import load_workbook

from beacon.reports import EXPORTER, csv_report, xlsx_report


def row(sheet, number=5):
    return dict(zip((c.value for c in sheet[4]), (c.value for c in sheet[number])))


def cells(text, separators):
    """Split as lenient spreadsheets do, where quotes count only at the start of a cell."""
    found, cell, quoted, start = [], "", False, True
    letters = iter(enumerate(text))
    for i, letter in letters:
        if quoted and letter == '"':
            if text[i + 1:i + 2] == '"':
                cell += letter
                next(letters)
            else:
                quoted = False
        elif not quoted and letter in separators + "\r\n":
            found.append(cell)
            cell, start = "", True
            continue
        elif start and letter == '"':
            quoted = True
        else:
            cell += letter
        start = False
    return found + [cell]


def as_csv(workspace):
    return list(csv.DictReader(StringIO(csv_report(workspace).decode("utf-8-sig"))))


class ReportTests(TestCase):
    def setUp(self):
        self.samples = [
            {"status": "connected", "bssid": "02:AA:00:00:00:01", "mcs": 0, "rssi": -73, "tx_rate": 72.2, "nss": 1},
            {"status": "connected", "bssid": "02:bb:00:00:00:02", "mcs": 4, "rssi": -63, "tx_rate": 100, "nss": 2},
            {"bssid": None, "mcs": None, "rssi": None},
            {"status": "connected", "bssid": "02:bb:00:00:00:02", "mcs": 4, "rssi": -59, "tx_rate": 120, "ssid": "=1+1"},
        ]
        self.tests = [
            {"provider": "OpenSpeedTest", "download": 50, "changed": True,
             "before": {"bssid": "aa"}, "after": {"bssid": "bb"}, "raw": {"streams": 1}},
            {"provider": "OpenSpeedTest", "download": 22.1, "loss": 0.0},
        ]
        self.pin = {
            "id": 1, "room": "Stage / King's Hall", "time": "2026-10-01T09:15:00+01:00",
            "note": "\t +1", "duration": 5, "plan_id": "abc", "x": 0.4, "y": 0.02,
            "samples": self.samples, "tests": self.tests,
        }
        self.workspace = {
            "name": "@Example", "mode": "demo", "plans": [{"name": "Deck", "id": "abc", "page": 3}],
            "measurements": [self.pin, {**self.pin, "id": 2, "tests": [], "samples": [{"rssi": -61}]}],
            "scans": [{"room": "Lobby", "radios": [
                {"ssid": "=1+2", "rssi": -42, "band": "5", "width": 80,
                 "channel_utilisation": 22.9, "extra": [123]},
            ]}, {"radios": []}],
        }

    def test_ap_changes_require_consecutive_reliable_connected_addresses(self):
        a, b = self.samples[:2]
        for middle in [{"bssid": None}, {"bssid": "00:00:00:00:00:00"}, {"bssid": "01:00:00:00:00:01"},
                       {"bssid": "masked"}, {"bssid": "02:bb-00:00:00:02"}, {"link_warning": "Uncertain"},
                       {"freshness": "cached"}, {"status": "disconnected"}, {"status": "unavailable"}]:
            for last in (a, b):
                with self.subTest(middle=middle, last=last):
                    self.pin["samples"] = [a, {**b, **middle}, last]
                    first = as_csv(self.workspace)[0]
                    # Back on the same AP is no change. A different one changed at some
                    # point during the break, so the count is unknown and stays blank.
                    self.assertEqual(first["AP changes"], "0" if last is a else "")
                    self.assertEqual(json.loads(first["Samples JSON"]), self.pin["samples"])
        self.pin["samples"] = [a, dict(a, bssid="02aa.0000.0001"), dict(a, bssid="02-AA-00-00-00-01"), b]
        self.assertEqual(as_csv(self.workspace)[0]["AP changes"], "1")
        off = dict(a, status="disconnected", bssid=None)
        for samples, changes in (([a, b, off, a], ""), ([off, a, b, off, b], "1"), ([off, a, off], "0"), ([off], "")):
            self.pin["samples"] = samples
            self.assertEqual(as_csv(self.workspace)[0]["AP changes"], changes)

    def test_room_total_is_blank_when_one_pin_hides_an_ap_change(self):
        a, b = self.samples[:2]
        off = dict(a, status="disconnected", bssid=None)
        self.pin["samples"] = [a, b]
        self.workspace["measurements"] = [self.pin, dict(self.pin, id=2)]
        self.assertEqual(self.index_changes(), 2)
        self.workspace["measurements"][1]["samples"] = [a, off, b]
        self.assertIsNone(self.index_changes())

    def index_changes(self):
        sheet = load_workbook(BytesIO(xlsx_report(self.workspace)))["Index"]
        rows = list(sheet.iter_rows(values_only=True))
        head = next(i for i, row in enumerate(rows) if "AP changes" in row)
        return rows[head + 1][rows[head].index("AP changes")]
        self.pin["samples"] = [a, dict(b, link_warning="Uncertain"), a]
        book = load_workbook(BytesIO(xlsx_report(self.workspace)))
        self.assertEqual(row(book["Index"])["AP changes"], 0)
        book.close()

    def test_access_point_columns_from_legacy_evidence_are_literal(self):
        raw = "dd08001392033d312b32dd0c0050f2041023000457617665"
        self.workspace["scans"][0]["radios"][0].update(ie_hex=raw, bssid="00:13:92:12:34:56")
        *_, beacon, empty = as_csv(self.workspace)
        self.assertEqual(beacon["AP name"], "'=1+2")
        self.assertEqual(beacon["Model"], "Wave")
        self.assertEqual(beacon["BSSID OUI registrant"], "Ruckus Wireless")
        self.assertEqual(beacon["Advertised make"], "")
        self.assertEqual(json.loads(beacon["AP field sources"]), {"name": "Ruckus", "model": "WPS"})
        self.assertEqual(json.loads(beacon["Radio JSON"])["ie_hex"], raw)
        self.assertEqual(empty["AP name"], "")
        book = load_workbook(BytesIO(xlsx_report(self.workspace)))
        sheet = book["Beacons"]
        cell = next(c for c in sheet[5] if c.value == "=1+2" and sheet.cell(4, c.column).value == "AP name")
        self.assertEqual(cell.data_type, "s")
        self.assertEqual(row(sheet)["Model"], "Wave")
        self.assertIsNone(row(sheet, 6)["AP name"])
        book.close()

    def test_csv_summary_history_and_untrusted_fields(self):
        first, second, beacon, empty = as_csv(self.workspace)
        self.assertEqual(first["Mode"], "DEMO")
        self.assertEqual(first["Survey"], "'@Example")
        self.assertEqual(first["SSID"], "'=1+1")
        self.assertEqual(first["Note"], "'\t +1")
        self.assertEqual(first["AP changes"], "1")
        self.assertEqual(first["Observed NSS"], "1, 2")
        self.assertEqual(first["Download (Mbps)"], "22.1")
        self.assertEqual(json.loads(first["Samples JSON"]), self.samples)
        self.assertEqual(json.loads(first["Tests JSON"]), self.tests)
        self.assertEqual(second["Avg Tx (Mbps)"], "")
        self.assertEqual(second["AP changes"], "")
        self.assertEqual(beacon["Record"], "Beacon")
        self.assertEqual(beacon["SSID"], "'=1+2")
        self.assertEqual(beacon["RSSI (dBm)"], "-42")
        self.assertEqual(json.loads(beacon["Radio JSON"])["extra"], [123])
        self.assertEqual(empty["Record"], "Empty scan")

    def test_csv_text_stays_inert_for_every_separator(self):
        names = ["x;=1+1;", "x; @SUM(1)", "x;\t-1+1;", "x\n=1+1;", "a\t+1"]
        for name in names:
            with self.subTest(name=name):
                self.pin.update(room=name, note=name)
                self.samples[-1]["ssid"] = name
                self.workspace["scans"][0]["radios"][0]["ssid"] = name
                text = csv_report(self.workspace).decode("utf-8-sig")
                for separators in (",", ";", ",;\t"):
                    for cell in cells(text, separators):
                        if cell.strip()[:1] in tuple("=+@-"):
                            float(cell)  # Only a negative reading may start that way.
                first, _, beacon, _ = as_csv(self.workspace)
                self.assertEqual(first["Room"].replace("'", ""), name)
                self.assertEqual(json.loads(first["Samples JSON"]), self.samples)
                self.assertEqual(json.loads(beacon["Radio JSON"])["ssid"], name)
                self.assertEqual(beacon["RSSI (dBm)"], "-42")
        # Lists in a note keep their dashes, and missing readings stay blank.
        self.pin["note"] = "Checked:\n- hatch shut\n- radio on"
        first, second, *_ = as_csv(self.workspace)
        self.assertEqual(first["Note"], self.pin["note"])
        self.assertEqual(second["Avg Tx (Mbps)"], "")

    def test_export_times_use_explicit_offsets_without_changing_evidence(self):
        stamp = "2026-10-01T00:15:02.123456+01:00"
        sample = self.samples[0]
        sample["time"] = stamp
        self.tests[-1].update(start=stamp, end="2026-09-30T22:18:02-0100")
        self.workspace["scans"][0]["time"] = stamp
        original = json.dumps(self.workspace)
        first, _, scan, _ = as_csv(self.workspace)
        self.assertEqual(first["Time (UTC)"], "2026-10-01T08:15:00Z")
        self.assertEqual(first["Started (UTC)"], "2026-09-30T23:15:02.123456Z")
        self.assertEqual(first["Ended (UTC)"], "2026-09-30T23:18:02Z")
        self.assertEqual(scan["Time (UTC)"], first["Started (UTC)"])
        self.assertEqual(json.loads(first["Trace"])[0]["time"], stamp)
        self.assertEqual(json.loads(first["Tests JSON"]), self.tests)
        book = load_workbook(BytesIO(xlsx_report(self.workspace)))
        self.assertEqual(book.properties.creator, EXPORTER)
        self.assertIn(EXPORTER, book["Index"]["A1"].value)
        self.assertIn("PHY", book["Index"]["B2"].value)
        self.assertEqual(row(book["Samples"])["Time (UTC)"], datetime(2026, 9, 30, 23, 15, 2, 123000))
        self.assertEqual(json.loads(row(book["Samples"])["Radio JSON"])["time"], stamp)
        self.assertEqual(json.dumps(self.workspace), original)

    def test_unverified_times_remain_text_and_inert(self):
        legacy = "2026-10-25T01:30:00"
        self.pin["time"] = legacy
        self.tests[-1].update(start="2026-02-31T09:00:00Z", end="=1+2")
        first = as_csv(self.workspace)[0]
        self.assertEqual(first["Time (UTC)"], legacy)
        self.assertEqual(first["Started (UTC)"], self.tests[-1]["start"])
        self.assertEqual(first["Ended (UTC)"], "'=1+2")
        book = load_workbook(BytesIO(xlsx_report(self.workspace)))
        self.assertEqual(row(book.worksheets[-1])["Time (UTC)"], legacy)
        end = next(c for c in book["Throughput"][6] if c.value == "=1+2")
        self.assertEqual(end.data_type, "s")

    def test_excel_keeps_a_time_it_cannot_convert(self):
        for stamp in ("9999-12-31T23:59:59-10:00", "0001-01-01T00:00:00+10:00"):
            self.workspace["scans"][0]["time"] = stamp
            workbook = load_workbook(BytesIO(xlsx_report(self.workspace)))
            self.assertEqual(row(workbook["Beacons"])["Time (UTC)"], stamp)

    def test_excel_links_statistics_and_history(self):
        workbook = load_workbook(BytesIO(xlsx_report(self.workspace)))
        index, room = workbook["Index"], workbook.worksheets[-1]
        self.assertIn("DEMO", index["A1"].value)
        self.assertEqual(index["A5"].hyperlink.location, "'1 Stage   King''s Hall'!A1")
        self.assertEqual(room["A2"].hyperlink.location, "'Index'!A1")
        self.assertEqual(row(index)["Pins"], 2)
        self.assertEqual(row(index)["Avg RSSI (dBm)"], -64)
        self.assertEqual(row(index)["MCS available"], 0.6)
        self.assertEqual(row(room)["Time (UTC)"], datetime(2026, 10, 1, 8, 15))
        self.assertEqual(row(room)["Plan"], "Deck")
        self.assertEqual(row(room)["X"], 0.4)
        self.assertEqual(row(room)["MCS available"], 0.75)
        self.assertEqual(row(room)["MCS mode"], 4)
        self.assertEqual(row(room)["Min MCS"], 0)
        self.assertEqual(row(room)["MCS median"], 4)
        self.assertEqual(row(room)["AP changes"], 1)
        self.assertIsNone(row(room, 6)["MCS mode"])
        self.assertEqual(row(workbook["Beacons"])["Advertised utilisation (%)"], 22.9)
        self.assertEqual(row(workbook["Beacons"])["SSID"], "=1+2")
        self.assertEqual(workbook["Samples"].max_row, 9)
        self.assertEqual(row(workbook["Throughput"], 6)["Download (Mbps)"], 22.1)
        self.assertEqual(json.loads(row(workbook["Throughput"])["After JSON"]), {"bssid": "bb"})
        formulas = [(s.title, c.coordinate) for s in workbook for r in s for c in r if c.data_type == "f"]
        self.assertEqual(formulas, [("MCS Analysis", "F5")])

    def test_calculator_and_reference_values(self):
        workbook = load_workbook(BytesIO(xlsx_report({"mode": "live"})))
        sheet = workbook["MCS Analysis"]
        self.assertEqual(len(sheet.data_validations.dataValidation), 5)
        self.assertIn("Check inputs", sheet["F5"].value)
        self.assertIsNone(sheet["E20"].value)  # VHT 20 MHz, MCS 9, one stream
        self.assertEqual(sheet["G20"].value, 433.3)
        self.assertEqual(sheet["K22"].value, 600.5)
        self.assertEqual(sheet["L22"].value, 1201.0)
        self.assertEqual(as_csv({"mode": "demo"})[0]["Mode"], "DEMO")

    def test_sheet_names_and_control_characters(self):
        for pin in self.workspace["measurements"]:
            pin["room"] = "Zone []* ? /:\\" + "🍺" * 20 + str(pin["id"])
            pin["note"] = "a\x00b"
        workbook = load_workbook(BytesIO(xlsx_report(self.workspace)))
        self.assertEqual(len(workbook.sheetnames), 7)
        for sheet in workbook.worksheets[-2:]:
            self.assertLessEqual(len(sheet.title.encode("utf-16-le")), 62)
            self.assertEqual(row(sheet)["Note"], "a\ufffdb")
