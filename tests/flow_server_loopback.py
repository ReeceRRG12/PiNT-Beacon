"""Mac and Windows opt-in. Exercise the desktop form against Beta 4's actual Server on loopback."""
import argparse
from pathlib import Path
import socket
import sys
import tempfile
import time
import traceback
from unittest.mock import patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from beacon import workspace
from flow_smoke import screenshot


def exercise(window, backend, engine, root, snapshots, bundle, failures):
    js = window.evaluate_js

    def wait(condition):
        until = time.monotonic() + 12
        while time.monotonic() < until:
            if js(condition):
                return
            time.sleep(.08)
        raise AssertionError((condition, js("document.body.innerText.slice(-900)")))

    def click(action):
        node = f"""$('[data-action="{action}"]')"""
        wait(f"!!{node} && !{node}.disabled")
        js(f"{node}.click()")

    try:
        from flow.engine import discover
        from flow.server import Server

        assert window.events.loaded.wait(60)
        wait("page==='lab' && !interval && !!$('[data-action=flowServer]') && !dirty")
        click("flowServer")
        click("flowServerStock")
        wait("dlg.open && !!$('#fs-address')")
        if snapshots:
            screenshot(window, snapshots / "server-setup.png")
        local = "127.0.0.1"
        with socket.socket() as reserve:
            reserve.bind((local, 0))
            port = reserve.getsockname()[1]
        tool = discover(str(engine))
        path = root / "server.beacon"
        with patch.object(app, "pick", return_value=path), \
                patch.object(webview, "active_window") as active:
            picker = active.return_value.create_file_dialog
            picker.return_value = (str(engine),)
            js(f"$('#fs-address').value='{local}'; $('#fs-port').value={port}")
            if bundle:
                picker.side_effect = AssertionError("Unexpected executable picker")
                if sys.platform == "win32":
                    click("flowServerReview")
                    wait("$('#fs-error').innerText.includes('Opt in')")
                    assert not path.exists() and not backend._active
                    js("$('#fs-experimental').click()")
                click("flowServerReview")
                wait("!!$('#ip-authorise') && !working && !$('#ip-authorise').checked")
                assert js("ipPending.review.bundled && dlg.innerText.includes('Built-in iPerf3')")
                assert Path(js("ipPending.review.path")) == bundle / (
                    "_internal/engine/iperf3.exe" if sys.platform == "win32" else "Contents/Helpers/iperf3")
                assert js("ipPending.profile.duration===10 && ipPending.profile.warmup===2")
                assert path.exists() and not backend._active
                # Leave the initial review and use only one second for loopback.
                click("close")
            else:
                click("flowServerSetup")
            wait("labTab==='iperf' && $('#ip-station').options.length===1")
            assert not picker.called and path.exists() == bool(bundle)
            if snapshots:
                screenshot(window, snapshots / "server-client.png")
            for index, direction in enumerate(("download", "upload")):
                if index:
                    click("ipRepeat")
                    wait("!ipGroup(labExperiment()) && !!$('#ip-address')")
                js(f"$('#ip-direction').value='{direction}'; $('#ip-duration').value=1; $('#ip-warmup').value=0")
                if sys.platform == "win32":
                    js("$('#ip-experimental').checked=true")
                click("ipReview" if bundle else "ipSelect")
                wait("!!$('#ip-authorise') && !$('#ip-authorise').checked && !working")
                if bundle:
                    picker.assert_not_called()
                    assert js("ipPending.review.bundled")
                    if snapshots and not index:
                        screenshot(window, snapshots / "server-review.png")
                else:
                    picker.assert_called_with(webview.FileDialog.OPEN, directory=str(engine.parent))
                assert js("ipPending.profile.address") == local and js("ipPending.profile.port") == port
                assert js("ipPending.review.evidence.routes['127.0.0.1'].kind") == "Loopback"
                click("ipStart")
                wait("!!$('dialog .failure') && !labActive")
                assert backend._active is None
                # A one-shot listener would expose any speculative connection.
                host = Server(tool, bind=local, port=port, mode="once", seconds=15)
                try:
                    host.start()
                    js("$('#ip-authorise').click()")
                    click("ipStart")
                    wait("!labActive && !dirty && !working && !dlg.open && !!ipGroup(labExperiment())")
                    groups = workspace.read(path)["lab"]["experiments"][0]["iperf"]["groups"]
                    assert len(groups) == index + 1
                    entry, = groups[-1]["entries"]
                    assert entry["status"] == "completed", entry.get("error")
                    assert entry["result"]["direction"] == direction
                    assert entry["result"]["receiverMbps"] > 0
                    print(f"Flow Server → Beacon · {direction} · one second on loopback passed.")
                finally:
                    host.stop()
            click("project")
            click("open")
            wait("!labSelected && !interval && !working && !dlg.open")
            click("labResume:0")
            click("labTab:iperf")
            wait("$('#ip-group').options.length===3 && !labActive && !interval")
            assert picker.call_count == (0 if bundle else 2) and backend._review is None
            print("Saved and reopened both results without a new review or test.")
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--snapshots", type=Path)
    parser.add_argument("--app", type=Path, help="Test the client in a Mac app or extracted Windows ZIP")
    args = parser.parse_args()
    if sys.platform not in ("darwin", "win32") or not args.engine.is_absolute():
        parser.error("Use a trusted absolute iPerf3 path on macOS or Windows.")
    errors = []
    bundle = args.app.resolve(strict=True) if args.app else None
    backend = app.Desktop(lab=True, iperf_folder=None if bundle else args.engine.parent)
    with tempfile.TemporaryDirectory() as temp, patch.object(app, "collector", side_effect=AssertionError), \
            patch.object(app.iperf.tool, "mac_contents", return_value=bundle / "Contents" if bundle and sys.platform == "darwin" else None), \
            patch.object(app.iperf.tool, "windows_engine",
                         return_value=bundle / "_internal/engine" if bundle and sys.platform == "win32" else None), \
            patch.object(app.preferences, "load", return_value={}):
        window = webview.create_window("Beacon loopback", html=app.render(), js_api=backend,
                                       width=1190, height=865, hidden=True)
        try:
            webview.start(exercise, (window, backend, args.engine, Path(temp), args.snapshots, bundle, errors), gui="cocoa" if sys.platform == "darwin" else "edgechromium")
        finally:
            backend._shutdown()
    if errors:
        raise SystemExit(errors[0])
