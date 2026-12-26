"""Run the release suites with simulated radios and no network tests."""
import hashlib
from importlib.metadata import version
import os
from pathlib import Path
import platform
import ssl
import subprocess
import sys
import sysconfig
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["PINT_FLOW_OFFLINE"] = "1"
blocked = []


def audit(event, args):
    if event in {"socket.connect", "socket.bind"} and sys.platform == "win32":
        # asyncio on Windows implements its internal wake-up pipe with socketpair.
        caller = sys._getframe(1)
        if caller.f_globals.get("__name__") == "socket" and "socketpair" in caller.f_code.co_name:
            return
    if event in {"socket.connect", "socket.bind", "socket.getaddrinfo", "socket.sendto"}:
        blocked.append(event)
        raise RuntimeError(f"Unexpected network call during offline tests: {event}")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run the checks without Python optimisation")
    print(sys.version, ssl.OPENSSL_VERSION, platform.machine(), flush=True)
    assert sys.version_info[:3] == (3, 14, 11) and not sysconfig.get_config_var("Py_GIL_DISABLED")
    assert ssl.OPENSSL_VERSION.startswith("OpenSSL 3.5.10 ")
    assert (sys.platform == "darwin" and platform.machine() == "arm64") or sysconfig.get_platform() == "win-amd64"
    wheel = ROOT / "vendor/pint_flow-0.6.7-py3-none-any.whl"
    assert hashlib.sha256(wheel.read_bytes()).hexdigest() == "0855d567ab301abd8403a704d256c9cfafcd3031fa0e491560a2e05e44a47723"
    assert version("pint-flow") == "0.6.7"
    sys.addaudithook(audit)
    result = unittest.TextTestRunner().run(unittest.defaultTestLoader.discover("tests"))
    print("Blocked attempts:", blocked, flush=True)
    if not result.wasSuccessful() or not result.testsRun or blocked:
        raise SystemExit(1)
    pages = sorted(Path("tests").glob("*.cjs"))
    assert pages
    for page in pages:
        print("Checking", page, flush=True)
        subprocess.run(["node", "--expose-gc", "--max-old-space-size=768", page], check=True, timeout=120)
    print(f"{len(pages)} page suites passed.")
