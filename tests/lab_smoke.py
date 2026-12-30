"""Offline desktop Lab workflow. No access to radios, preferences or traffic."""
import json
from pathlib import Path
import sys
import tempfile
import time
import traceback
from unittest.mock import patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from beacon import workspace


class Denied(app.Desktop):
    reads = 0
    requests = 0

    def preferences(self):
        return dict(lab=True, platform=sys.platform, updates=False)

    def connection(self, sampling=False):
        assert not sampling
        self.reads += 1
        return dict(status="unavailable", message="Permission denied")

    def scan(self):
        self.requests += 1
        raise AssertionError("Unexpected scan")

    def save_preferences(self, values):
        return None


def exercise(window, backend, folder, failures, snapshot=lambda name: None):
    js = window.evaluate_js

    def check(condition, timeout=8):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if js(condition):
                return
            time.sleep(.08)
        raise AssertionError((condition, js("document.body.innerText.slice(-1300)")))

    def click(action):
        selector = f"""$('[data-action="{action}"]')"""
        check(f"!!{selector} && !{selector}.disabled")
        js(f"{selector}.click()")

    def field(selector, text):
        js(f"$('{selector}').value={json.dumps(text)}")

    def ready():
        check("saved && !dirty && !working && !dlg.open")

    try:
        assert window.events.loaded.wait(90)
        check("page==='lab' && interval===0")
        snapshot("home")
        click("labNew")
        field("#lab-length", "pilot")
        click("labCreate")
        check("labExperiment().schedule.length===6")
        click("lpTiming")
        field("#lp-warmup", "0")
        field("#lp-duration", "5")
        js("$('#lp-duration').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")
        check("!dlg.open && labExperiment().duration===5")
        click("lpScenario:0")
        field("#lp-name", "External <client>")
        click("lpSaveScenario:0")
        check("!$('.lab client') && $('.lab').innerText.includes('External <client>')")
        snapshot("plan")
        click("save")
        ready()
        click("labDuplicate")
        ready()
        check("doc.lab.experiments.length===2 && !labExperiment().runs.length")
        click("labTab:runs")
        check("document.activeElement.dataset.action==='labTab:runs'")
        js("setIntervalSeconds(15)")
        click("labPrepare")
        slot = js("$('#lab-slot').value")
        click("labStart:" + slot)
        check("!!labActive && interval===0 && labActive.run.observer.length>0")
        check("labActive.run.observer[0].status==='unavailable'")
        click("page:map")
        check("page==='lab' && !mayRefresh()")
        field("#lab-note", "Test note")
        click("labNote")
        ready()
        snapshot("timer")
        path = folder / "fixture.beacon"
        checkpoint = path.read_bytes()
        click("labCancel")
        ready()
        check("!labActive && interval===15 && labExperiment().runs[0].status==='cancelled'")
        click("labRepeat")
        click("labStart:" + slot)
        check("labActive?.run.elapsed>0.15")
        click("labStop")
        ready()
        check("labExperiment().runs[1].status==='completed'")
        click("labObserve")
        field("#lab-UL", "yes")
        click("labObserved")
        check("!!$('dialog .failure')")
        field("#lab-evidence", "Test log")
        field("#lab-bssid-0", "02:00:00:00:00:01")
        click("labObserved")
        ready()
        click("labManual")
        field("#v-receiver", "80")
        field("#s-receiver", "source-a")
        field("#v-loss", "0")
        field("#s-loss", "source-a")
        js("$('#lab-match').click()")
        click("labSummarise:" + js("$('#lab-client').value"))
        ready()
        check("labExperiment().runs[1].summaries[1].value===0")
        click("labExclude")
        field("#lab-reason", "Wrong channel")
        click("labOmit")
        ready()
        click("labTab:compare")
        check("$('.lab').innerText.includes('Wrong channel')")
        # Emulate abrupt closure by reopening the saved in-progress snapshot.
        reads = backend.reads
        path.write_bytes(checkpoint)
        click("project")
        click("open")
        check("labSelected===null && page==='lab' && !dlg.open")
        click("labResume:1")
        check("!labActive && interval===0 && labExperiment().runs[0].status==='interrupted'")
        check("labExperiment().runs[0].notes[0].text==='Test note'")
        assert path.read_bytes() == checkpoint
        # Exercise externally timed groups with the same four fixture devices
        # (two APs and two clients), including an explicit measurement source.
        for scenario, rates, minute in ((4, [80, 90], "01"), (5, [100, 100], "02")):
            slot = js(f"labExperiment().schedule.find(s=>s.scenarioId===labExperiment().scenarios[{scenario}].id).id")
            field("#lab-slot", slot)
            click("labExternal")
            field("#lab-start", f"2026-01-01T12:{minute}:00Z")
            field("#lab-end", f"2026-01-01T12:{minute}:05Z")
            click("labWindow:" + slot)
            ready()
            check("$('#lab-saved').textContent==='Saved locally'")
            click("labSample")
            check("!working")
            sample = folder / "fixture.csv"
            table = sample.read_text()
            assert "LIVE" in table and "SIMULATED" not in table
            for index, rate in enumerate(rates):
                table = table.replace('"Mbps","",""', f'"Mbps","fixture-{index}","{rate}"', 1)
            sample.write_text(table)
            click("labImport")
            check("dlg.open && labPending?.valid && labPending.rows.length===2")
            click("labAccept")
            ready()
        click("labTab:compare")
        check("$('.lab').innerText.includes('15%') && $('.lab').innerText.includes('170 Mbps')")
        click("labExport")
        check("dlg.open && dlg.innerText.includes('UTC timestamps, elapsed times and measurements')")
        click("labWrite:html")
        check("!working && !dlg.open")
        report = (folder / "fixture.html").read_text()
        assert "170 Mbps" in report and "15%" in report and "fixture-0" not in report
        click("labHome")
        click("labExample")
        ready()
        check("$('.lab').innerText.includes('15%') && $('.lab').innerText.includes('170 Mbps')")
        snapshot("compare")
        click("labTab:runs")
        click("labSample")
        check("!working")
        click("labImport")
        check("dlg.open && !!labPending?.valid && labPending.rows.length===2")
        snapshot("preview")
        click("labAccept")
        ready()
        check("labResults(labExperiment().runs.at(-1)).total===170")
        click("labImport")
        check("!!$('dialog [role=alert]') && !labPending.valid")
        click("close")
        for fmt in ("csv", "html"):
            click("labExport")
            click("labWrite:" + fmt)
            check("!working && !dlg.open")
            report = (folder / ("fixture." + fmt)).read_text()
            assert "SIMULATED" in report and "Redacted" in report and "170" in report
            assert f"Exported by {app.reports.EXPORTER}" in report and "elapsed seconds" in report
        click("settings")
        click("theme:daylight")
        click("close")
        check("document.documentElement.dataset.theme==='daylight'")
        check("document.documentElement.scrollWidth<=innerWidth")
        snapshot("runs")
        window.resize(510, 700)
        check("innerWidth<610")
        for tab in ("plan", "runs", "compare"):
            click("labTab:" + tab)
            check("document.documentElement.scrollWidth<=innerWidth")
            snapshot("narrow-" + tab)
        assert backend.reads == reads and not backend.requests
        # A v1 survey with no Lab section must reopen unchanged and inert.
        legacy = dict(version=1, name="Legacy", mode="live", measurements=[], plans=[],
                      scans=[dict(time="2026-01-01T00:00:00Z", radios=[], link={})],
                      case={}, limits=dict(rssi=-67, snr=25, secondary=-67))
        before = workspace.serialise(legacy)
        path.write_bytes(before)
        click("project")
        click("open")
        check("doc.name==='Legacy' && !doc.lab && page==='map' && interval===0")
        assert backend.reads == reads and not backend.requests and path.read_bytes() == before
        print("Lab desktop workflow, recovery, denied permissions, exports, themes and narrow layout passed.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as root:
        folder = Path(root)
        backend, failures = Denied(), []

        def picker(title, extensions, name=None):
            return folder / ("fixture." + extensions[0])

        with patch.object(app, "pick", picker), patch.object(app, "collector", side_effect=AssertionError):
            window = webview.create_window("Beacon Lab fixture", html=app.render(), js_api=backend,
                                           width=960, height=740, hidden=True)
            webview.start(exercise, (window, backend, folder, failures))
        if failures:
            raise SystemExit(failures[0])
