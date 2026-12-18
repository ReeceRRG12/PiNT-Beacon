import csv
from datetime import datetime
from io import BytesIO, StringIO
import json
from unittest import TestCase

from openpyxl import load_workbook

from beacon.reports import csv_report, xlsx_report


def row(sheet, number=5):
    return dict(zip((c.value for c in sheet[4]), (c.value for c in sheet[number])))


def as_csv(workspace):
    return list(csv.DictReader(StringIO(csv_report(workspace).decode("utf-8-sig"))))


class ReportTests(TestCase):
    def setUp(self):
        self.samples = [
            {"bssid": "AA", "mcs": 0, "rssi": -73, "tx_rate": 72.2, "nss": 1},
            {"bssid": "aa", "mcs": 4, "rssi": -63, "tx_rate": 100, "nss": 2},
            {"bssid": None, "mcs": None, "rssi": None},
            {"bssid": "BB", "mcs": 4, "rssi": -59, "tx_rate": 120, "ssid": "=1+1"},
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
