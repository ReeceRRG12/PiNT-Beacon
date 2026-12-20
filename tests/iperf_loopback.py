"""Explicit Mac-only smoke test. One second each way to our own loopback listener."""
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app
from beacon import iperf, workspace


def check(binary, folder):
    local = "127.0.0.1"
    path = folder / "loopback.beacon"
    doc = dict(version=1, mode="live", name="Loopback", limits=dict(rssi=-67, snr=25, secondary=-67),
               plans=[], measurements=[], case={}, scans=[])
    desktop = app.Desktop(lab=True)
    with patch.object(app, "pick", return_value=path):
        assert desktop.save(doc)
    for direction in ("upload", "download"):
        with socket.socket() as reserve:
            reserve.bind((local, 0))
            port = reserve.getsockname()[1]
        profile = dict(address=local, port=port, preset="tcp", direction=direction, protocol="TCP",
                       streams=1, warmup=0, duration=1)
        with patch.object(app.webview, "active_window") as window:
            window.return_value.create_file_dialog.return_value = [str(binary)]
            review = desktop.iperf_review(profile, True, False, "")
        route = review["evidence"]["routes"][local]
        assert route["kind"] == "Loopback" and route["client"] == local and route["verified"], route
        ready = threading.Event()

        def drain():
            for line in server.stdout:
                if b"Server listening" in line:
                    ready.set()

        args = [review["path"], "-s", "-1", "-B", local, "-p", str(port), "--forceflush"]
        with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, cwd=binary.parent) as server:
            reader = threading.Thread(target=drain, daemon=True)
            reader.start()
            try:
                assert ready.wait(3), "Local server failed to become ready"
                entry = desktop.iperf_run(review["ticket"], True)
                assert entry["status"] == "completed", (entry.get("error"), entry.get("stderr"))
                assert server.wait(timeout=3) == 0
                result = entry["result"]
                assert result["direction"] == direction and result["receiverMbps"] > 0
                assert iperf.results.parse(entry["raw"]) == result
                assert workspace.read(path) == doc
                print("Loopback", direction, entry["toolVersion"], route["interface"], entry["status"])
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        server.kill()
                reader.join(2)
    desktop._shutdown()


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2 or not Path(sys.argv[1]).is_absolute():
        raise SystemExit("On Mac supply the absolute path to a trusted iPerf3 installation.")
    with tempfile.TemporaryDirectory() as root, patch.object(app, "collector", side_effect=AssertionError):
        check(Path(sys.argv[1]), Path(root))
