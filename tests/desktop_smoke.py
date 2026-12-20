"""Opt-in webview integration test. All selectors and radio calls use fixtures."""
import sys
import tempfile
import time
import traceback
from pathlib import Path
from unittest.mock import patch

import webview
from PIL import Image
from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from beacon import workspace


class Fixture(app.Desktop):
    def preferences(self):
        return {"platform": sys.platform, "updates": False}

    def connection(self, sampling=False):
        return {"time": "2026-11-01T12:00:00Z", "ssid": "Test <lab>", "status": "connected",
                "band": "5", "bssid": "02:11:22:33:44:55", "channel": 36,
                "frequency": 5180, "rssi": -58, "snr": 33, "mcs": 6 if sampling else None}

    def scan(self):
        return {"time": "2026-11-01T12:00:05Z", "radios": [self.connection()]}

    def speed(self, target):
        return {"provider": "Fixture", "target": target, "download": 245, "upload": 90,
                "latency": 4.5, "end": self.connection()["time"]}


def exercise(window, folder, failures):
    def js(code):
        return window.evaluate_js(code)

    def until(condition):
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            if js(condition):
                return
            time.sleep(.08)
        raise AssertionError((condition, js("document.body.innerText.slice(-1000)")))

    def click(action):
        js(f"""document.querySelector('[data-action="{action}"]').dispatchEvent(new MouseEvent('click', {{bubbles:true}}))""")

    def field(selector, text):
        js(f"""document.querySelector('{selector}').value = '{text}'""")

    try:
        if not window.events.loaded.wait(90):
            raise TimeoutError("The native web view did not load.")
        until("document.querySelectorAll('#beacons tbody tr').length === 9")
        assert js("getComputedStyle(document.querySelector('header')).display === 'flex'")
        assert js("getComputedStyle(document.querySelector('#chart')).display === 'flex'")
        click("band:2.4")
        until("document.querySelectorAll('#beacons tbody tr').length === 6")
        click("band:6")
        click("radio:15")
        until("document.querySelector('dialog').open")
        click("close")
        click("page:review")
        click("review:compare")
        click("diff:0")
        click("close")
        click("review:case")
        click("export:html")
        until("!document.querySelector('dialog').open")
        assert 'DEMO DATA' in (folder / "fixture.html").read_text(encoding="utf-8")
        click("project")
        click("save")
        until("saved && !dirty")
        assert workspace.read(folder / "fixture.beacon")["mode"] == "demo"
        click("live")
        field("#name", "Test survey")
        click("new")
        until("doc.mode==='live' && link.ssid==='Test <lab>'")
        click("import")
        click("choose")
        until("!!document.querySelector('#drawing img')")
        js("duration=5; prepareSample({plan_id:planId, x:.4, y:.2})")
        field("#room", "Room 1")
        click("begin")
        until("!working && doc.measurements.length===1")
        click("project")
        click("save")
        until("saved && !dirty")
        click("pin:1")
        field("#fieldnote", "Audio dropout")
        click("note:1")
        until("!dirty")
        click("pin:1")
        click("speed:1")
        field("#target", "http://example.test")
        click("test:1")
        until("!!$('#quick-authorise') && !working")
        click("pathStart")
        until("!!$('dialog .failure') && !doc.measurements[0].tests.length")
        js("$('#quick-authorise').click()")
        click("pathStart")
        until("!working && !dirty && doc.measurements[0].tests.length===1")
        click("close")
        click("page:map")
        click("scan")
        click("runscan")
        until("!dirty && !working && doc.scans.length===1")
        click("project")
        click("demo")
        until("doc.mode==='demo'")
        click("project")
        click("open")
        until("saved && doc.mode==='live'")
        until("document.querySelectorAll('#beacons tbody tr').length===1")
        click("page:review")
        for fmt in ("xlsx", "csv"):
            click("export:"+fmt)
            until("!working")
            assert (folder / ("fixture."+fmt)).stat().st_size > 0
        book = load_workbook(folder / "fixture.xlsx", read_only=True)
        assert "Throughput" in book.sheetnames
        book.close()
        doc = workspace.read(folder / "fixture.beacon")
        assert doc["measurements"][0]["note"] == "Audio dropout"
        assert doc["measurements"][0]["tests"][0]["download"] == 245
        assert doc["measurements"][0]["samples"][0]["mcs"] == 6
        assert doc["plans"][0]["image"].startswith("data:image/png")
        click("page:survey")
        click("capture")
        field("#room","Cancelled")
        click("begin")
        click("cancel")
        until("!working")
        assert js("doc.measurements.length") == 1
        print("Desktop integration passed.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as root:
        folder = Path(root)
        Image.new("RGB", (100, 50), "white").save(folder / "fixture.png")
        def picker(title, extensions, name=None):
            return folder / ("fixture." + extensions[0])
        failures = []
        with patch.object(app, "pick", picker), patch.object(app, "collector", side_effect=AssertionError):
            window = webview.create_window("PiNT fixture", html=app.render(), js_api=Fixture(),
                                           width=980, height=700, hidden=True)
            webview.start(exercise, (window, folder, failures))
        if failures:
            raise SystemExit(failures[0])
