"""Exercise the Profiler with a scripted adapter or the self-contained preview."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import time
import traceback
from unittest.mock import patch

import webview

from flow_smoke import app, screenshot
from beacon import identity, workspace


class Fixture(app.Desktop):
    """No calls to network devices, OS permissions or preferences."""

    def __init__(self):
        super().__init__(lab=True)
        self.reads = self.requests = self.scans = 0
        self.strength = -47
        self.width = 80
        self.roam = False
        self.denied = False

    def preferences(self):
        return dict(lab=True, platform=sys.platform, updates=False)

    def permission(self):
        self.requests += 1
        return dict(permission="authorised")

    def connection(self, sampling=False):
        assert not sampling
        self.reads += 1
        if self.denied:
            return dict(status="unavailable", message="Permission lost")
        return dict(ssid="Fixture", bssid="02:00:00:00:00:02" if self.roam else "02:00:00:00:00:01",
                    interface="Radio 1", band="5", channel=44, status="connected", rssi=self.strength,
                    width=self.width, frequency=5220, center=5210, freshness="unknown")

    def scan(self):
        self.scans += 1
        row = self.connection()
        neighbour = dict(row, bssid="02:00:00:00:00:03", ssid="Other", band="6", channel=37)
        unassociated = dict(row, **identity.examples()[0], bssid="02:00:00:00:00:04", freshness="fresh",
                            observation_id=str(self.scans),
                            observed_at=datetime.now(timezone.utc).isoformat(timespec="milliseconds"))
        radios = [row, neighbour] if self.scans > 2 else [row, unassociated, neighbour]
        return dict(time="2026-12-01T01:00:00Z", radios=radios)


def exercise(window, backend, path, args, errors):
    js = window.evaluate_js

    def check(expr, timeout=8):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if js(expr):
                return
            time.sleep(.08)
        raise AssertionError((expr, js("document.body.innerText.slice(0,1600)"), js("$('#toast').textContent")))

    def click(name):
        el = f"""$('[data-action="{name}"]')"""
        check(f"!!{el} && !{el}.disabled && !working")
        js(f"{el}.click()")

    def field(name, value):
        check(f"!!$('#at-{name}')")
        js(f"""$('#at-{name}').value={json.dumps(value)};
             $('#at-{name}').dispatchEvent(new Event('change',{{bubbles:true}}))""")

    def snap(name):
        check("document.documentElement.scrollWidth<=innerWidth")
        if args.snapshots:
            js("document.getAnimations().forEach(a=>a.finish())")
            screenshot(window, args.snapshots / ("profiler-"+name+".png"))

    def readings(value):
        field("readings", " ".join([str(value)]*6))
        click("attStart")
        click("attAccept")

    def started():
        check("AttUI.running() && !interval && !mayRefresh()")

    def done():
        check("!AttUI.running() && interval===15 && !!$('[data-action=attAccept]')", timeout=12)

    def saved():
        check("saved && !working && !dirty && !dlg.open")

    try:
        assert window.events.loaded.wait(90)
        if args.preview:
            check("page==='map' && isDemo()")
            click("page:lab")
        check("page==='lab' && !interval")
        click("attHome")
        snap("targets")
        # Viewing a teaching example must not change a workspace.
        for i, value in enumerate(("4.0 dB", "18.0 dB", "31.0 dB", "13.0 dB", "22.0 dB",
                                   "9.0 dB", "No estimate", "No estimate", "-4.0 dB")):
            click("attExample")
            click("attDemo:"+str(i))
            check(f"$('.at-number')?.textContent==={json.dumps(value)} && !doc.attenuation")
            check("$('#page').innerText.includes('SIMULATED') && !$('[data-action=attLink]')")
            if i == 1:
                snap("example")
            if i == 6:
                check("$('#page').innerText.includes('BSSID changed')")
            if i == 7:
                check("$('#page').innerText.includes('no longer observed')")
        # Excluding a pair in an example is practice too.
        click("attExclude:0")
        field("reason", "Practice")
        click("attReason:0")
        check("$('#page').innerText.includes('Excluded · Practice') && !doc.attenuation && $('#lab-saved').textContent==='Example only'")
        js("header()")
        check("$('#lab-saved').textContent==='Example only'")
        click("attExclude:0")
        check("!$('#page').innerText.includes('Excluded · Practice') && !doc.attenuation")
        click("attFinish")
        click("attReview")
        click("attHome")
        if args.preview:
            click("attPick:0")
            field("material", "Fire door")
            field("method", "door")
            field("duration", "3")
            field("settle", "0")
            for side, pin in (("A", "1"), ("B", "2")):
                field("plan"+side, "level-1")
                field("pin"+side, pin)
            click("attReady")
            for _ in range(2):
                click("attStart")
                started()
                click("attAccept")
            check("doc.attenuation?.profiles[0]?.simulated && !!$('.at-map line')")
            check("doc.attenuation.profiles[0].pairs[0].target.source==='demo'")
            workspace.serialise(js("doc"))
            window.resize(510, 730)
            check("innerWidth<610")
            snap("preview-narrow")
            js("""doc.plans.push({...doc.plans[0],id:'level-2',name:'Deck 2'});
                  document.documentElement.dataset.theme='dusk'""")
            click("attHome")
            click("attExample")
            click("attPractise:4")
            field("duration", "2")
            field("settle", "0")
            field("planA", "level-1")
            field("pinA", "3")
            field("planB", "level-2")
            # Looking at another page before marking the point keeps the plan.
            click("page:map")
            click("page:lab")
            check("$('#at-planB').value==='level-2' && $('#at-planB').closest('details').open && $('#at-pinA').value==='3'")
            check("$('#at-drawB').complete")
            js("""$('#at-drawB').closest('details').open=true;
                  const bounds=$('#at-drawB').getBoundingClientRect();
                  $('#at-drawB').dispatchEvent(new MouseEvent('click',
                    {bubbles:true,clientX:bounds.left+bounds.width/2,clientY:bounds.top+bounds.height/2}))""")
            click("attReady")
            for _ in range(2):
                click("attStart")
                started()
                click("attAccept")
            check("$$('.at-map').length===2 && !$('.at-map line')")
            second = js("doc.attenuation.profiles[1].pairs[0]")
            assert second["pointA"]["pinId"] == 3
            assert second["pointB"]["planId"] == "level-2"
            assert abs(second["pointB"]["x"] - .5) < .02
            workspace.serialise(js("doc"))
            # A repeat starts from the last pair's positions, but not from a plan removed since.
            js("doc.plans.pop()")
            click("attFinish")
            click("attRepeat")
            check("$('#at-planA').value==='level-1' && $('#at-planB').value===''")
            click("attReady")
            for _ in range(2):
                click("attStart")
                started()
                click("attAccept")
            third = js("doc.attenuation.profiles[1].pairs[1]")
            assert (third["pointA"], third["pointB"]) == (second["pointA"], None), third
            print("Offline preview, nine cases, timed practice, pin links and two-floor placements passed.")
            return

        assert not (backend.requests or backend.scans or backend.reads)
        js("setIntervalSeconds(15)")
        click("attConnected")
        field("material", "Deck <script>")
        field("method", "levels")
        field("floorA", "Bridge")
        field("floorB", "Deck 2")
        field("vertical", 3)
        field("duration", 3)
        field("settle", 1)
        field("repetitions", 2)
        js("$('#at-compensate').click()")
        click("attReady")
        check("$('#at-distances').open && !AttUI.running()")
        field("dA", 2)
        field("dB", 4)
        # A look at another page must not lose anything typed, blurred or not.
        js("""$('#at-notes').value='Hatch shut';$('#at-notes').dispatchEvent(new Event('input',{bubbles:true}))""")
        form = "JSON.stringify([...$$('#at-config input,#at-config select,#at-config textarea')].map(el=>el.id+'='+(el.type==='checkbox'?el.checked:el.value)))"
        typed = js(form)
        click("page:map")
        click("page:lab")
        assert js(form) == typed and "Hatch shut" in typed and "at-method=levels" in typed and "at-compensate=true" in typed, typed
        check("!$('#at-levels').hidden && $('#at-distances').open")
        snap("configure")
        click("attReady")
        snap("reference")
        # Observe the one-second settling phase in the page. Several bridge
        # round trips on a busy runner can outlast it, even when it was shown.
        js("""window.settlingBlocked = false
              const onPhase = new MutationObserver(() => {
                if (!$('#at-phase')?.innerText.includes('Settling')) return
                onPhase.disconnect()
                const map = $('[data-action="page:map"]')
                if (working || !map || map.disabled || !AttUI.running()) return
                map.click()
                window.settlingBlocked = page === 'lab' && $('#at-phase').innerText.includes('Settling')
              })
              onPhase.observe($('#page'), {childList:true, subtree:true})""")
        click("attStart")
        started()
        check("window.settlingBlocked && page==='lab' && AttUI.running()")
        click("attExtend")
        click("attExtend")
        js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}))")
        assert not path.exists()
        check("parseInt($('#at-left').innerText)>15")
        check("$('#at-live').textContent==='-47.0 dBm'")
        snap("live")
        click("attCancel")
        done()
        check("!doc.attenuation && $('#page').innerText.includes('cancelled')")
        # 3 s, extended twice, is 33 s. The next, longer window has to be longer than that.
        click("attLonger")
        check("$('#page').innerText.includes('hold still for 48 s')")
        click("attStart")
        started()
        click("attCancel")
        done()
        click("attBack")
        click("attBack")
        # The stability check needs at least two completed reads per side.
        # Hidden WebKit windows can throttle the one-second polling timer.
        field("duration", 6)
        click("attReady")
        field_name = "doc.attenuation.profiles[0].pairs"
        for value in (-47, -65):
            backend.strength = value
            click("attStart")
            started()
            done()
            click("attAccept")
            check("!working && !$('[data-action=attAccept]')")
        check("$('.at-number').textContent==='18.0 dB' && !$('.at script')")
        check(field_name+"[0].summary.adjusted.toFixed(2)==='11.98'")
        click("attFinish")
        # Save explains a paused autosave, and keeps the profile in the survey for Save As.
        js("$('#toast').textContent='';saveConflict=true")
        click("attSave")
        check("$('#toast').textContent.includes('Autosave paused') && "+field_name+".length===1")
        js("saveConflict=false")
        click("attFinish")
        click("attSave")
        saved()
        check("document.body.innerText.includes('Next pair')")
        backend.roam = True
        click("attRedo:obstructed")
        click("attStart")
        done()
        check("$('#page').innerText.includes('BSSID changed') && $('#page').innerText.includes('previous capture stays in use')")
        click("attAccept")
        saved()
        # The good reading stays in use. The failed retake only joins the history.
        check("(({side,capture})=>side==='obstructed' && capture.status==='invalid')("+field_name+"[0].history[0])")
        check(field_name+"[0].obstructed.samples[0].rssi===-65 && $('.at-number').textContent==='18.0 dB'")
        backend.roam = False
        backend.denied = True
        click("attRedo:obstructed")
        click("attStart")
        done()
        check("$('#page').innerText.includes('Permission lost')")
        backend.denied = False
        click("attRetry")
        # A good retake still replaces the side. This one was taken after the AP changed width.
        backend.width = 20
        click("attStart")
        done()
        check("$('#page').innerText.includes('Accepting moves the previous capture')")
        click("attAccept")
        saved()
        width = "$('.at-summary .notice')?.innerText.includes('80 MHz for the reference and 20 MHz for the obstruction')"
        check(width+" && $('.at-number').textContent==='18.0 dB' && "+field_name+"[0].summary.reasons.join().includes('Channel width')")
        check("AttModel.included("+field_name+"[0]) && $('#page').innerText.split('for the obstruction').length===2")
        snap("width")
        backend.width = 80
        click("attRedo:obstructed")
        click("attStart")
        done()
        click("attAccept")
        saved()
        check("!$('.at-summary .notice') && !"+field_name+"[0].summary.reasons.join().includes('Channel width') && "+field_name+"[0].history.length===3")
        click("attExclude:0")
        field("reason", "Opening nearby")
        click("attReason:0")
        saved()
        check(field_name+"[0].exclusion==='Opening nearby'")
        click("attExclude:0")
        saved()
        check("!"+field_name+"[0].exclusion")

        click("attBand")
        click("attManual")
        field("bssid", "0200.0000.0015")
        field("band", "6")
        field("channel", 37)
        click("attUseManual")
        field("colocated", "yes")
        click("attReady")
        readings(-48)
        readings(-71)
        saved()
        check(field_name+"[1].target.bssid==='02:00:00:00:00:15'")
        click("attPosition")
        field("position", "Starboard")
        field("dA", 3)
        field("dB", 3)
        click("page:map")
        click("page:lab")
        check("$('#at-position').value==='Starboard' && $('#at-dA').value==='3' && $('#at-dB').value==='3'")
        click("attReady")
        js("""$('#at-readings').value='-42, -42';$('#at-readings').dispatchEvent(new Event('input',{bubbles:true}))""")
        click("page:map")
        click("page:lab")
        check("$('#at-readings').value==='-42, -42'")
        readings(-42)
        readings(-67)
        saved()
        check(field_name+".length===3 && $('#page').innerText.includes('24.0 dB')")
        js("document.documentElement.dataset.theme='daylight'")
        snap("bands")
        js("$('.at-columns').scrollIntoView()")
        snap("comparison")
        click("project")
        click("open")
        check("!AttUI.active() && page==='lab' && !interval")
        click("attHome")
        click("attOpen:0")
        check(field_name+"[0].history.length===3")
        assert workspace.read(path)["attenuation"]["profiles"][0]["pairs"][2]["summary"]["loss"] == 25

        # A matching SSID is never a substitute for a missing unassociated AP.
        click("attHome")
        click("attRefresh")
        field("network", "#Fixture")
        check("$$('#at-rows tbody tr').length===2")
        check("$('#at-rows').innerText.includes('Northline Summit S6')")
        snap("radios")
        click("attPick:1")
        field("material", "Partition")
        # A bad value left in fields that only Between levels shows must not block another method, or be saved.
        field("method", "levels")
        field("floorA", "Bridge")
        field("vertical", -3)
        field("method", "sides")
        field("duration", 7)
        field("settle", 5)
        click("attReady")
        click("attStart")
        started()
        check("!AttUI.running() && $('#page').innerText.includes('no longer observed')", 16)
        click("attAccept")
        saved()
        check("doc.attenuation.profiles[1].pairs[0].summary.quality==='Invalid'")
        assert js("(({floorA,vertical})=>[floorA,vertical])(doc.attenuation.profiles[1].pairs[0])") == ["", None]
        assert backend.scans == 3

        # With no B yet, a failed retake of A keeps the reference and doesn't move on to B.
        js("setIntervalSeconds(15)")
        click("attHome")
        click("attConnected")
        field("material", "Glass")
        field("duration", 2)
        field("settle", 0)
        click("attReady")
        click("attStart")
        done()
        click("attAccept")
        check("$('#page').innerText.includes('B · Obstruction')")
        click("attBack")
        click("attRedo:reference")
        backend.roam = True
        click("attStart")
        done()
        click("attAccept")
        saved()
        check("$('[data-action=\"attRedo:obstructed\"].primary')?.innerText.includes('Capture obstruction')")
        kept = js("(p=>[p.reference.status,p.history.map(h=>h.side+' '+h.capture.status).join()])(doc.attenuation.profiles[2].pairs[0])")
        assert kept == ["complete", "reference invalid"], kept
        window.resize(510, 730)
        check("innerWidth<610")
        snap("narrow")
        print("Profiler link and scan fixtures, interruption guards, distance, history, exclusion, multi-band save and reopen passed.")
    except Exception:
        errors.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--snapshots", type=Path, help="Existing Mac output folder")
    args = parser.parse_args()
    bridge, errors = None if args.preview else Fixture(), []
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "test.beacon"
        with patch.object(app, "collector", side_effect=AssertionError), patch.object(app, "pick", return_value=path):
            window = webview.create_window("Attenuation fixture", html=app.render(not args.preview), js_api=bridge,
                                           width=1170, height=910, hidden=True)
            webview.start(exercise, (window, bridge, path, args, errors))
        if errors:
            raise SystemExit(errors[0])
