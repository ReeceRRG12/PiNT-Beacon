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

MONTEREY = "--monterey" in sys.argv


class Fixture(app.Desktop):
    def preferences(self):
        return {"platform": sys.platform, "updates": False, "pdfImportLimit": workspace.pdf_import_limit()}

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
        # Ready for a screen reader before the first message, but not in sight or in the way.
        assert js("['opacity','pointerEvents'].map(k=>getComputedStyle($('#toast'))[k])") == ["0", "none"]
        if MONTEREY:
            assert js("!$('#toast').showPopover && prefs.pdfImportLimit.includes('macOS 13')")
            js("toast('Ready')")
            until("getComputedStyle($('#toast')).opacity==='1' && $('#toast').innerText==='Ready'")
        elif js("!!$('#toast').showPopover"):
            assert js("$('#toast').matches(':popover-open')")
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
        if MONTEREY:
            until("$('#toast.show')?.innerText==='Report saved.' && getComputedStyle($('#toast')).visibility==='visible'")
        assert 'DEMO DATA' in (folder / "fixture.html").read_text(encoding="utf-8")
        click("project")
        click("save")
        until("saved && !dirty")
        demo = workspace.read(folder / "fixture.beacon")
        assert demo["mode"] == "demo"
        # An older demo can have measurements but no scan to simulate further readings from.
        demo.update(name="Empty demo", scans=[])
        workspace.atomic(folder / "fixture.beacon", workspace.serialise(demo))
        click("project")
        click("open")
        until("saved && doc.name==='Empty demo' && !working && !dlg.open && page==='map'")
        assert js("!interval && !dirty && !link.bssid && !doc.scans.length && !$('#auto')")
        assert js("$('#page').innerText.includes('no recorded scan')")
        js("window.demoResult=null; scanNow().then(()=>readLink()).then(r=>window.demoResult=r.status); void 0")
        until("window.demoResult==='unavailable'")
        click("page:survey")
        click("capture")
        assert js("!dlg.open && !doc.scans.length && !dirty && !link.bssid")
        assert js("doc.measurements.length") == len(demo["measurements"])
        assert workspace.read(folder / "fixture.beacon") == demo
        click("live")
        field("#name", "Test survey")
        click("new")
        until("doc.mode==='live' && link.ssid==='Test <lab>'")
        click("import")
        if workspace.pdf_import_limit():
            until("!$('#pdfpage') && dlg.innerText.includes('PNG or JPEG in Preview')")
        else:
            until("!!$('#pdfpage')")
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
        # A refused address returns the form as typed, with the reason above the dimmed page.
        click("close")
        click("pin:1")
        click("speed:1")
        js("window.review=api().speed_review; window.pywebview.api.speed_review=async()=>{throw Error('Use a private address.')}")
        js("dlg.style.maxHeight='150px'; $('#target').focus()")  # As on a short window, where the form has to scroll.
        field("#target", "http://203.0.113.9")
        click("test:1")
        until("!working && !!$('dialog .failure')")
        assert js("document.activeElement===$('#target')")
        shown = js("[$('dialog .failure'),dlg].flatMap(el=>{const r=el.getBoundingClientRect();return [r.top,r.bottom]}).concat(dlg.scrollTop)")
        assert shown[4] > 0 and shown[2] <= shown[0] and shown[1] <= shown[3] + 1, shown
        js("dlg.style.maxHeight=''")
        assert js("[$('#target').value, $('dialog .failure').innerText.includes('private address'), dlg.open]") == ["http://203.0.113.9", True, True]
        js("window.pywebview.api.speed_review=review; toast('Visible')")
        if js("!!$('#toast').showPopover"):
            assert js("$('#toast').matches(':popover-open') && getComputedStyle($('#toast')).display!=='none'")
        else:
            until("dlg.querySelector('.dialog-toast')?.innerText==='Visible' && "
                  "getComputedStyle($('.dialog-toast')).opacity==='1' && $('.dialog-toast').offsetWidth>0")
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
        # Saving while a large or remote survey loads must not touch that file.
        read = workspace.read_snapshot
        with patch.object(app.workspace, "read_snapshot", lambda path: (time.sleep(1), read(path))[1]):
            click("project")
            click("open")
            until("working")
            js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',metaKey:true,ctrlKey:true,cancelable:true})); save()")
            until("saved && doc.mode==='live'")
        until("saveQueue.then(()=>window.settled=true) && window.settled")
        assert js("!dirty && doc.name") == "Test survey"
        assert workspace.read(folder / "fixture.beacon")["name"] == "Test survey"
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

        # The outermost pixel can report a position just outside the image. A
        # reading already under way must not use up the capture. Nothing but
        # Cancel may hide the only view with progress.
        until("$('#drawing img').getBoundingClientRect().width>0")
        js("""{const r=$('#drawing img').getBoundingClientRect()
            $('#drawing img').dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left-2,clientY:r.bottom+2}))}""")
        field("#room", "Corner")
        js("duration=1; refreshing=true")
        click("begin")
        until("$('#message').textContent.startsWith('Waiting')")
        time.sleep(1.2)
        assert js("(()=>{const e=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});dlg.dispatchEvent(e);return e.defaultPrevented})()")
        js("dlg.close()")
        until("dlg.open && working")
        js("refreshing=false")
        until("!working && doc.measurements.length===2")
        assert js("[doc.measurements[1].x,doc.measurements[1].y]") == [0, 1]
        assert js("doc.measurements[1].samples.length>0 && !dlg.open")
        until("!dirty")
        assert workspace.read(folder / "fixture.beacon")["measurements"][1]["x"] == 0

        # A typed note survives Repeat, and the plan stays where it was scrolled.
        click("pin:2")
        field("#fieldnote", "By the door")
        click("repeat:2")
        assert js("doc.measurements[1].note") == "By the door"
        click("close")
        js("zoom=5; draw()")
        until("$('.viewport').scrollWidth>$('.viewport').clientWidth+50")
        # Multiples of 4 stay exact when Windows scales the display to 125% or 150%.
        js("$('.viewport').scrollTo(40,32)")
        until("planView.left===40")
        js("draw()")
        until("$('.viewport').scrollLeft===40 && $('.viewport').scrollTop===32")
        # Zooming doesn't scroll it, so a redraw mustn't either.
        click("minus")
        assert js("[zoom,$('.viewport').scrollLeft]") == [4.75, 40]
        js("draw()")
        until("$('.viewport').scrollLeft===40 && $('.viewport').scrollTop===32")

        # A plan can be removed. Its measurements stay, without a position.
        js("doc.attenuation={profiles:[{pairs:[{pointA:{planId},pointB:null},{pointA:null,pointB:{planId:'other'}}]}]}")
        click("dropPlan")
        js("delete doc.attenuation")
        for words in ("2 measurements keep", "1 attenuation pair keeps its readings but can no longer show this plan"):
            assert words in js("dlg.textContent"), js("dlg.textContent")
        click("dropPlanNow")
        until("!dirty && !doc.plans.length && !dlg.open")
        saved = workspace.read(folder / "fixture.beacon")
        assert [m["plan_id"] for m in saved["measurements"]] == [None, None]
        js("const roomy=planLimit; window.Blob=class {constructor(){this.size=roomy+1}}")
        click("import")
        click("choose")
        until("!working && $('#toast').textContent.includes('no room')")
        assert js("doc.plans.length") == 0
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
            if title == "Floor plan":
                assert ("pdf" in extensions) == (not workspace.pdf_import_limit())
            return folder / ("fixture." + extensions[0])
        failures = []
        # WebView2 sends no scroll or dialog close events to a hidden window, so on Windows show it off screen.
        place = dict(x=-4000, y=0, focus=False) if sys.platform == "win32" else dict(hidden=True)
        with patch.object(app, "pick", picker), patch.object(app, "collector", side_effect=AssertionError), \
                patch.object(workspace, "platform", wraps=workspace.platform) as platform:
            html = app.render()
            if MONTEREY:
                platform.mac_ver.return_value = ("12.3",)
                # A hidden WKWebView may suspend the fade. Check the final styles directly.
                html = html.replace("</style>", "#toast,.dialog-toast{transition:none}</style>", 1)
                # Simulate the missing API before the first line of Beacon's script runs.
                html = html.replace('<div id="toast" role="status" popover="manual">', '<div id="toast" role="status">')
                html = html.replace("'use strict';", "'use strict'; delete HTMLElement.prototype.showPopover;", 1)
            window = webview.create_window("PiNT fixture", html=html, js_api=Fixture(),
                                           width=980, height=700, **place)
            webview.start(exercise, (window, folder, failures))
        if failures:
            raise SystemExit(failures[0])
