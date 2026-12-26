"""Hidden Flow server picker with a fixture-only desktop bridge."""
import argparse
from pathlib import Path
import sys
import time
import traceback

import webview

from flow_smoke import app, screenshot


class Fixture:
    def __init__(self):
        self._searches = []
        self._runs = []

    def preferences(self):
        return dict(lab=True, platform=sys.platform, updates=False)

    def flow_native_sources(self):
        return [dict(interface="Wi-Fi", address="192.0.2.15")]

    def flow_native_discover(self, source):
        self._searches.append(source)
        return [dict(address="192.0.2.21", port=5202, mode="speed", maxMbps=None),
                dict(address="192.0.2.42", port=5500, mode="limited", maxMbps=5)]

    def flow_native_run(self, source, host, port, rate, authorised, experimental):
        self._runs.append((source, host, port, rate, authorised, experimental))
        return dict(schema="network.run/1", source="live", engine="PiNT Flow TCP/1",
                    warnings=["Upload timing may have started late. The rate may be too high.",
                              "Download data arrived over a second late. The rate includes that wait.",
                              "Private diagnostic"],
                    outcome="completed", summaries=[
                        dict(direction="upload", role="receiver", mbps=3.98),
                        dict(direction="download", role="receiver", mbps=3.99)])


def exercise(window, bridge, snapshots, failures):
    js = window.evaluate_js

    def check(predicate):
        end = time.monotonic() + 8
        while time.monotonic() < end:
            if js(predicate):
                return
            time.sleep(.06)
        raise AssertionError((predicate, js("document.body.innerText.slice(-900)")))

    def click(action, container="dialog"):
        button = f"""$('{container} [data-action="{action}"]')"""
        check(f"!!{button}?.getClientRects().length && !{button}.disabled")
        js(f"{button}.click()")

    def snap(name):
        check("dlg.open && dlg.scrollWidth<=dlg.clientWidth && document.documentElement.scrollWidth<=innerWidth")
        if snapshots:
            # Hidden WebKit windows can leave colour transitions paused.
            js("document.getAnimations().forEach(animation=>animation.finish())")
            screenshot(window, snapshots / f"flow-{name}.png")

    try:
        assert window.events.loaded.wait(90)
        check("page==='lab' && !interval")
        click("flowServer", "#page")
        check("$('#fn-source')?.value==='192.0.2.15'")
        snap("find")
        assert not bridge._searches and not bridge._runs

        click("flowNativeFind")
        check("dlg.innerText.includes('192.0.2.21') && dlg.innerText.includes('192.0.2.42')")
        snap("servers")
        click("flowNativeChoose:0")
        check("$('#fn-plan').innerText.includes('Uncapped') && $('#fn-limit').hidden")
        check("!$('#fn-address') && !$('#fn-port') && !$('#fn-mode')")
        snap("speed")
        js("$('#fn-authorise').click()")
        click("flowNativeBack")
        check("!$('#fn-authorise') && !$('#fn-search').hidden")
        click("flowNativeChoose:1")
        check("$('#fn-rate')?.max==='5' && !$('#fn-authorise').checked")
        check("$('[data-action=flowNativeStart]').disabled")
        snap("limited")
        js("$('#fn-authorise').click()")
        js("$('#fn-rate').value=4; $('#fn-rate').dispatchEvent(new Event('input',{bubbles:true}))")
        check("!$('#fn-authorise').checked && $('[data-action=flowNativeStart]').disabled")
        js("$('#fn-authorise').click()")
        windows = sys.platform == "win32"
        if windows:
            check("$('[data-action=flowNativeStart]').disabled")
            js("$('#fn-experimental').click()")
        assert not bridge._runs
        click("flowNativeStart")
        check("!working && dlg.innerText.includes('3.98 Mbps') && dlg.innerText.includes('3.99 Mbps')")
        check("dlg.innerText.includes('Upload timing may have started late.') && "
              "dlg.innerText.includes('Download data arrived over a second late.') && "
              "!dlg.innerText.includes('Private diagnostic')")
        snap("result")
        assert bridge._runs == [("192.0.2.15", "192.0.2.42", 5500, 4, True, windows)]

        click("flowServer")
        check("$('#fn-source')?.value==='192.0.2.15'")
        click("flowNativeManual")
        check("$('#fn-address')?.value==='' && $('#fn-port').value==='5202' && !$('#fn-authorise').checked")
        window.resize(510, 720)
        check("innerWidth<610")
        js("document.documentElement.dataset.theme='daylight'")
        snap("manual-narrow")
        js("$('#fn-mode').value='limited'; $('#fn-mode').dispatchEvent(new Event('input',{bubbles:true}))")
        check("!$('#fn-limit').hidden && $('#fn-rate').max==='100'")
        snap("manual-limited")
        click("close")
        check("!dlg.open && !working && !dirty && !doc.lab")
        assert bridge._searches == ["192.0.2.15"] and len(bridge._runs) == 1
        print("Flow discovery, limited test, consent, receiver rates and narrow manual setup passed with fixtures.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshots", type=Path, help="Existing Mac output folder")
    args = parser.parse_args()
    bridge, failures = Fixture(), []
    window = webview.create_window("Flow fixture", html=app.render(), js_api=bridge,
                                   width=1060, height=780, hidden=True)
    webview.start(exercise, (window, bridge, args.snapshots, failures))
    if failures:
        raise SystemExit(failures[0])
