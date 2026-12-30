"""Exercise desktop material editing and file interchange with typed fixture data."""
import csv
import json
from pathlib import Path
import sys
import tempfile
import time
import traceback
from unittest.mock import patch

import webview

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import app
from beacon import workspace


def exercise(window, folder, failures):
    js = window.evaluate_js

    def check(condition):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if js(condition):
                return
            time.sleep(.05)
        raise AssertionError((condition, js("document.body.innerText.slice(-1200)")))

    def click(action):
        element = f"""$('[data-action="{action}"]')"""
        check(f"{element} && !{element}.disabled")
        js(f"{element}.click()")

    def field(name, value):
        check(f"!!$('#{name}')")
        js(f"$('#{name}').value={json.dumps(value)}")
        js(f"$('#{name}').dispatchEvent(new Event('input',{{bubbles:true}}))")

    def ready():
        check("saved && !working && !dirty && !dlg.open")

    def export(button, kind):
        click(button)
        check("$('#al-redact')?.checked")
        if button == "attExport":
            check("dlg.innerText.includes('Redacted profiles keep durations and measurements')")
        click("alWrite:" + kind)
        ready()

    def manual_pair(obstruction):
        click("attManual")
        field("at-ssid", "Customer")
        field("at-bssid", "02:00:00:00:20:01")
        field("at-channel", "44")
        click("attUseManual")
        field("at-material", "Brick <fixture>")
        field("at-location", "Customer")
        field("at-thickness", "200")
        click("attReady")
        for values in ("-47, -46, -47", obstruction):
            field("at-readings", values)
            click("attStart")
            click("attAccept")
        check("!working && !!$('[data-action=attLink]')")

    try:
        assert window.events.loaded.wait(90)
        check("page==='lab' && !interval")
        click("attHome")
        manual_pair("-65, -66, -65")
        check("doc.attenuation?.profiles[0]?.pairs[0]?.summary?.loss===18")
        click("attLink")
        click("alCreate")
        click("alApply")
        check("!working && !dlg.open && doc.attenuation.materials.length===1")
        click("attLibrary")
        click("save")
        ready()
        check("$('#al-list').innerText.includes('18.0 dB') && !$('#al-list fixture')")
        click("alDuplicate:0")
        click("alApply")
        ready()
        check("!doc.attenuation.materials[1].profileIds.length")
        click("alEdit:1")
        field("al-name", "Acoustic panel")
        field("al-thickness", "35")
        field("al-category", "Partition")
        click("alApply")
        ready()
        field("al-query", "acoustic")
        check("$$('.al-entry').length===1")
        field("al-query", "")
        field("al-filter-category", "Partition")
        check("$$('.al-entry').length===1")
        field("al-filter-category", "")
        field("al-band", "5")
        check("$$('.al-entry').length===1")
        field("al-band", "")
        field("al-sort", "thickness")
        check("$('.al-entry strong').innerText==='Acoustic panel'")
        for i in (0, 1):
            js(f"""$('[data-al-check="{i}"]').click()""")
        check("$('#al-list').innerText.includes('Compare selected materials')")
        click("alClear")
        js("window.confirm=()=>false")
        click("alDelete:1")
        check("doc.attenuation.materials.length===2")
        js("window.confirm=()=>true")
        click("alDelete:1")
        ready()
        check("doc.attenuation.materials.length===1")
        export("alExport", "materials")
        table = folder / "fixture.csv"
        with table.open(encoding="utf-8-sig", newline="") as stream:
            row = next(csv.DictReader(stream))
        assert row["observed_median_dB"] == "18" and row["source"] == "manual"
        export("alExport", "json")
        source = folder / "fixture.json"
        content = source.read_text(encoding="utf-8")
        assert "Customer" not in content and "Brick" not in content and "02:00" not in content
        good = json.loads(content)
        assert good["materials"][0]["summaries"][0]["median"] == 18
        bad = json.loads(content)
        bad["materials"][0]["summaries"][0]["source"] = "demo"
        source.write_text(json.dumps(bad), encoding="utf-8")
        click("alImport")
        check("!working && !dlg.open && $('#toast').innerText.includes('No materials imported')")
        check("doc.attenuation.materials.length===1")
        source.write_text(content, encoding="utf-8")
        click("alImport")
        check("dlg.open && doc.attenuation.materials.length===1")
        click("alConfirm")
        ready()
        path = folder / "fixture.beacon"
        saved = workspace.read(path)["attenuation"]
        original, copy = saved["materials"]
        assert original["id"] != copy["id"] and not copy["profileIds"]
        assert copy["imported"][0]["median"] == 18
        assert original["profileIds"] == [saved["profiles"][0]["id"]]
        click("project")
        click("open")
        check("!dlg.open && !interval && page==='lab'")
        click("attHome")
        click("attLibrary")
        check("$$('.al-entry').length===2 && $('#al-list').innerText.includes('1 imported')")
        window.resize(530, 720)
        check("innerWidth<=600 && document.documentElement.scrollWidth<=innerWidth")
        js("$('.al-info').open=true")
        check("document.documentElement.scrollWidth<=innerWidth")
        click("alView:0")
        for fmt in ("csv", "raw", "html"):
            export("attExport", fmt)
            report = (folder / "fixture.html" if fmt == "html" else table).read_text(encoding="utf-8")
            assert "FIELD" in report and "Customer" not in report and "02:00" not in report
            assert ("-65" if fmt == "raw" else "18") in report
            if fmt == "html":
                assert f"Exported by {app.reports.EXPORTER}" in report
            if fmt == "raw":
                for reading in csv.DictReader(report.lstrip("\ufeff").splitlines()):
                    assert not any(reading[key] for key in ("started_UTC", "observed_UTC", "received_UTC"))
        click("attHome")
        manual_pair("-67, -68, -67")
        click("attLink")
        field("al-existing", "0")
        click("alLink")
        ready()
        click("attLibrary")
        check("$('#al-list').innerText.includes('19.0 dB')")
        check("doc.attenuation.materials[0].profileIds.length===2 && doc.attenuation.materials[1].imported[0].median===18")
        click("alUnlink:0,1")
        ready()
        check("!$('#al-list').innerText.includes('19.0 dB') && doc.attenuation.profiles.length===2")
        click("alNew")
        field("al-name", "Empty template")
        field("al-category", "Floor")
        click("alApply")
        ready()
        check("doc.attenuation.materials.length===3 && !doc.attenuation.materials[2].profileIds.length")
        print("Material library, manual pair, redaction, import isolation, save and reopen passed.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    build = ROOT / "build"
    build.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=build) as directory:
        folder = Path(directory)
        failures = []
        backend = app.Desktop(smoke=True, live_map=False, lab=True)

        def picker(title, extensions, name=None):
            return folder / ("fixture." + extensions[0])

        with patch.object(app, "pick", picker), patch.object(app, "collector", side_effect=AssertionError) as radio:
            window = webview.create_window("Beacon material fixture", html=app.render(), js_api=backend,
                                           width=960, height=740, hidden=True)
            webview.start(exercise, (window, folder, failures))
            radio.assert_not_called()
        if failures:
            raise SystemExit(failures[0])
