"""Offline Lab exercise. No adapter, executable, chooser or network."""
import argparse
import os
from pathlib import Path
import sys
import time
import traceback
from unittest.mock import patch

import webview

os.environ["PINT_FLOW_OFFLINE"] = "1"
from flow_smoke import app, screenshot


class Offline(app.Desktop):
    def av_sources(self):
        raise AssertionError("Unexpected interface query")

    def connection(self, sampling=False):
        raise AssertionError("Unexpected radio query")

    def scan(self):
        raise AssertionError("Unexpected scan")


def exercise(window, failures, snapshots):
    js = window.evaluate_js

    def check(test):
        end = time.monotonic() + 10
        while time.monotonic() < end:
            if js(test):
                return
            time.sleep(.06)
        raise AssertionError((test, js("document.body.innerText.slice(-1200)")))

    def click(name):
        selector = f"""$('[data-action="{name}"]')"""
        check(f"!!{selector}?.getClientRects().length && !{selector}.disabled")
        js(f"{selector}.click()")

    def snap(name):
        check("dlg.open && dlg.scrollWidth<=dlg.clientWidth && document.documentElement.scrollWidth<=innerWidth")
        if snapshots:
            js("document.getAnimations().forEach(a=>a.finish())")
            screenshot(window, snapshots / (name + ".png"))

    try:
        assert window.events.loaded.wait(40)
        check("page==='lab' && !interval && !working")
        click("avExample")
        check("dlg.innerText.includes('485 Mbps') && dlg.innerText.includes('-52 dBm → -56 dBm') && !$('#av-authorise')")
        snap("example")
        click("avOpen")
        check("$('#av-scenario')?.value==='edge' && !$('#av-source')")
        js("$('#av-location').value='<img onerror=x> Row 4'")
        snap("settings")
        click("avReview")
        check("!!$('#av-authorise') && !$('#av-authorise').checked && dlg.innerText.includes('175 s')")
        snap("review")
        check("$('[data-action=avStart]').disabled && !working")
        js("$('#av-authorise').click()")
        click("avEdit")
        check("$('#av-location')?.value==='<img onerror=x> Row 4'")
        click("avReview")
        check("!!$('#av-authorise') && !$('#av-authorise').checked")
        js("$('#av-authorise').click()")
        click("avStart")
        check("working && !!$('#av-progress')")
        js("dlg.close()")
        check("dlg.open && working")
        click("avStop")
        check("!working && dlg.innerText.includes('cancelled') && dlg.innerText.includes('No recommendation')")
        click("avOpen")
        js("$('#av-scenario').value='healthy'; $('#av-scenario').dispatchEvent(new Event('change'))")
        js("$('#av-location').value='Trial location'; $('#av-reserve').value=20")
        click("avReview")
        check("!!$('#av-authorise') && dlg.innerText.includes('531 Mbps')")
        js("$('#av-authorise').click()")
        click("avStart")
        check("!working && dlg.innerText.includes('404 Mbps') && dlg.innerText.includes('Trial location')")
        check("$('#av-redact').checked && !$('[data-action=avFlow]')")
        snap("result")
        click("avOpen")
        click("avImport")
        check("dlg.innerText.includes('485 Mbps') && !!$('[data-action=avFlow]')")
        click("close")
        # Exercise the invitation form with JS fixtures only. Native smoke and offline
        # guards remain active. There is no real source, peer, approval or launch.
        js("""api().av_sources=async()=>[{interface:'en0', address:'192.0.2.1'}]
           api().av_review=async config=>({ticket:'fixture',route:avKit.sample.path,
             plan:{rates:[500],target:400,direction:'encoder_to_decoder',transfer:'download',
             seconds:70,trials:4,wall:240,wire:529.2}})
           prefs.flowOffline=false""")
        click("avOpen")
        check("$('#av-source')?.value==='192.0.2.1'")
        js("$('#av-peer').value='192.0.2.2';$('#av-location').value='Stage left'")
        snap("interface")
        click("avReview")
        check("!!$('#av-invite') && !$('#av-authorise').checked")
        snap("peer")
        js("$('#av-authorise').click()")
        check("$('[data-action=avStart]').disabled")
        js("$('#av-invite').value='a'.repeat(64)+'.'+'b'.repeat(43);$('#av-invite').dispatchEvent(new Event('input'))")
        check("!$('#av-authorise').checked")
        js("$('#av-authorise').click()")
        check("!$('[data-action=avStart]').disabled")
        click("close")
        check("!$('#av-invite').value && !working")
        js("prefs.flowOffline=true")
        # Exercise a clean trial with Flow's sender sampling disclosure.
        js("""avKit.sample.result.trials.find(t=>t.status==='clean').reason +=
            ' Sender interval samples total 1200 B less than the verified final counter.'""")
        click("avExample")
        check("dlg.innerText.includes('1200 B less than the verified final counter.')")
        window.resize(510, 720)
        check("innerWidth<610")
        js("document.documentElement.dataset.theme='daylight'")
        snap("narrow")
        click("close")
        check("!dlg.open && !dirty && !doc.lab && !working")
        print("Offline example, setup, consent, Stop, custom reserve, AV import and narrow view passed.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshots", type=Path)
    args = parser.parse_args()
    failures = []
    bridge = Offline(smoke=True, lab=True)
    # As in desktop_smoke, WebView2 needs a shown window to deliver dialog close events.
    place = dict(x=-4000, y=0, focus=False) if sys.platform == "win32" else dict(hidden=True)
    window = webview.create_window("AV offline", html=app.render(), js_api=bridge,
                                   width=1130, height=860, **place)
    with patch.object(app, "pick", return_value=app.av_plan.KIT / "edge-result.json"):
        webview.start(exercise, (window, failures, args.snapshots.resolve() if args.snapshots else None))
    if failures:
        raise SystemExit(failures[0])
