"""Hidden offline import, migration, simulated Training and standalone preview."""
import argparse
from pathlib import Path
import sys
import tempfile
import threading
import time
import traceback
from unittest.mock import patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from beacon import workspace

FIXTURES = Path(__file__).parent / "fixtures" / "flow"


class Offline(app.Desktop):
    def preferences(self):
        return dict(lab=True, platform=sys.platform, updates=False)

    def flow_control(self, action, data):
        raise AssertionError("Unexpected controller access")


def screenshot(window, path):
    from AppKit import NSBitmapImageRep, NSBitmapImageFileTypePNG
    from PyObjCTools import AppHelper
    from webview.platforms.cocoa import BrowserView

    event = threading.Event()

    def receive(image, error):
        if not error:
            rep = NSBitmapImageRep.imageRepWithData_(image.TIFFRepresentation())
            rep.representationUsingType_properties_(NSBitmapImageFileTypePNG, {}).writeToFile_atomically_(
                str(path.resolve()), True)
        event.set()

    def capture():
        BrowserView.instances[window.uid].webview.takeSnapshotWithConfiguration_completionHandler_(None, receive)

    time.sleep(.2)
    AppHelper.callAfter(capture)
    assert event.wait(5) and path.is_file()


def exercise(window, path, args, failures):
    js = window.evaluate_js

    def check(predicate):
        end = time.monotonic()+10
        while time.monotonic() < end:
            if js(predicate):
                return
            time.sleep(.08)
        raise AssertionError((predicate, js("document.body.innerText.slice(-900)")))

    def click(name):
        selector = f"""$('[data-action="{name}"]')"""
        check(f"!!{selector} && !{selector}.disabled")
        js(f"{selector}.click()")

    def saved():
        check("!working && !dlg.open && !dirty && saved")

    def snap(name):
        if args.snapshots:
            screenshot(window, args.snapshots / (name + ".png"))

    try:
        assert window.events.loaded.wait(90)
        if args.preview:
            check("!desktop && isDemo()")
            click("page:lab")
        else:
            check("page==='lab' && !interval")
            click("project")
            click("open")
            check("doc.name==='Legacy' && !doc.lab && !interval")
            click("page:lab")
            click("labNew")
            click("labCreate")
            saved()
            click("labTab:flow")
            # A cancelled offline observation must leave the external owner alone.
            js("setIntervalSeconds(15)")
            click("flowPrepare")
            saved()
            click("flowWindow")
            js("$('#flow-begin').value='2026-01-01T00:00:00Z';$('#flow-end').value='2026-01-01T00:00:02Z'")
            click("flowSaveWindow")
            saved()
            check("flowSelected(labExperiment()).flow.window.length===2")
            click("flowObserve")
            js("$('#flow-passive').checked=false")
            click("flowObserveStart")
            check("!!labActive && interval===0")
            click("labCancel")
            saved()
            check("!labActive && interval===15 && labExperiment().runs.length===1")
            click("labTab:flow")
            before = path.read_bytes()
            click("flowImport")
            check("!!$('#flow-client-1') && !!$('#flow-label')")
            check("$('#dialog').innerText.includes('SIMULATED') && !$('#flow-client-0').value")
            snap("flow-import")
            click("flowAccept")
            check("!!$('#flow-error').textContent")
            assert before == path.read_bytes()
            js("$('#flow-client-0').selectedIndex=1;$('#flow-client-1').selectedIndex=2;$('#flow-confirm').checked=true")
            click("flowAccept")
            saved()
            check("labExperiment().simulated && flowAnalysis(flowSelected(labExperiment()))[0].mbps===170")
            assert len(workspace.read(path)["lab"]["experiments"]) == 2
            # Detach results from the wrong attempt, then import the same files again.
            click("flowDetach")
            check("$('#dialog').innerText.includes('2 client records')")
            snap("flow-detach")
            click("flowDetachNow")
            saved()
            empty = workspace.read(path)["lab"]["experiments"][1]["runs"][0]
            assert (empty["status"], empty["flow"]["records"], empty["flow"]["group"]) == ("planned", [], None)
            # The notes name this attempt, so choosing another one gives a warning.
            js("window.realImport=api().flow_import;window.pywebview.api.flow_import=async()=>"
               "(await realImport()).map(r=>({...r,notes:'Repeat of '+labExperiment().runs[0].flow.code}))")
            click("flowPrepare")
            saved()
            click("flowImport")
            check("$('#flow-target')?.value===labExperiment().runs[0].id && !dlg.innerText.includes('name attempt')")
            js("$('#flow-target').value=labExperiment().runs[1].id;"
               "$('#flow-target').dispatchEvent(new Event('change',{bubbles:true}))")
            check("dlg.innerText.includes('These results name attempt #1')")
            snap("flow-mismatch")
            click("close")
            js("window.pywebview.api.flow_import=realImport")
            click("flowImport")
            check("!!$('#flow-target') && !dlg.innerText.includes('name attempt')")
            js("$('#flow-target').value=labExperiment().runs[0].id;"
               "$('#flow-target').dispatchEvent(new Event('change',{bubbles:true}))")
            js("$('#flow-client-0').selectedIndex=1;$('#flow-client-1').selectedIndex=2;$('#flow-confirm').checked=true")
            click("flowAccept")
            saved()
            check("flowAnalysis(flowSelected(labExperiment()))[0].mbps===170")
            click("project")
            click("open")
            check("!labExperiment() && page==='lab' && !interval")
            click("labResume:1")
            click("labTab:flow")
            js("$('#flow-run').value=labExperiment().runs[0].id;"
               "$('#flow-run').dispatchEvent(new Event('change',{bubbles:true}))")
            check("flowSelected(labExperiment()).flow.records.length===2 && !flowControlOpen()")
            before = path.read_bytes()
            click("flowImport")
            check("dlg.open && $('#dialog').innerText.includes('Already imported')")
            click("close")
            assert path.read_bytes() == before
            click("labHome")

        click("flowTraining")
        check("!!$('.ft-rf') && labExperiment().simulated && labExperiment().runs.length===5")
        check("!$('#fc-panel') && !$('#ip-review') && !labActive")
        if not args.preview:
            saved()
        # Use a two-second range centred on the scripted RTT spike.
        js("$('.ft-start').value=15;$('.ft-end').value=17;$('.ft-zoom').click();$('.ft-area').focus()")
        js("""$('.ft-area').dispatchEvent(new KeyboardEvent('keydown',{key:'Home'}));
          for(let i=0;i<10;i++) $('.ft-area').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true}))""")
        check("Math.abs(Number($('.ft-area').getAttribute('aria-valuenow'))-16)<.00001")
        check("$('.ft-area').innerText.includes('91 ms') && $('.ft-area').innerText.includes('RTT spike')")
        js("$('.ft-reset').click();$('.ft-live').scrollIntoView()")
        snap("flow-timeline")
        js("$('.ft-reset').click()")
        click("labTab:compare")
        check("document.body.innerText.includes('15%') && document.body.innerText.includes('170 Mbps')")
        js("window.scrollTo(0,0)")
        snap("flow-compare")
        window.resize(510, 720)
        check("innerWidth<610")
        for tab in ("flow", "compare", "runs"):
            click("labTab:"+tab)
            check("document.documentElement.scrollWidth<=innerWidth")
            if tab == "flow":
                snap("flow-narrow")
        if not args.preview:
            check("!dirty && !working")
            doc = workspace.read(path)
            assert doc["lab"]["experiments"][-1]["runs"][0]["flow"]["training"]
            assert doc["case"] == {"notes": "Retained"}
        print("Flow Training, keyboard cursor, zoom and 510 px layout passed.",
              "Standalone preview." if args.preview else "Offline migration, save and duplicate import passed.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--snapshots", type=Path, help="Existing Mac output folder")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / "old.beacon"
        path.write_bytes(workspace.serialise(dict(version=1, name="Legacy", mode="live",
            limits=dict(rssi=-67, snr=25, secondary=-67), measurements=[], scans=[], plans=[],
            case={"notes": "Retained"})))
        failures = []
        backend = None if args.preview else Offline()
        with patch.object(app, "collector", side_effect=AssertionError), \
                patch.object(app, "pick", return_value=path), \
                patch.object(app.webview, "active_window") as active:
            active.return_value.create_file_dialog.return_value = sorted(FIXTURES.glob("simulated-client-*.json"))
            window = webview.create_window("Flow fixture", html=app.render(not args.preview), js_api=backend,
                                           width=1190, height=1190, hidden=True)
            webview.start(exercise, (window, path, args, failures))
        if failures:
            raise SystemExit(failures[0])
