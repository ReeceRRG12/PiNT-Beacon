"""macOS Wi-Fi reads through a separately signed CoreWLAN helper app."""
import json
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from functools import lru_cache
from pathlib import Path

from .ie import frequency, parse_ies, planned_center
from .identity import ie_bytes

_APP = "PiNT Beacon Radio.app"
_ROOT = Path(__file__).resolve().parents[1]
_BUILD_LOCK = threading.Lock()
_READ_LOCK = threading.Lock()


@lru_cache(maxsize=1)
def prepare() -> Path:
    """Locate the packaged helper or compile the source build, without polling."""
    if sys.platform != "darwin":
        raise RuntimeError("The macOS collector requires macOS.")
    if getattr(sys, "frozen", False):
        for folder in (Path(sys.executable).resolve().parents[1] / "Helpers",
                       Path(sys._MEIPASS) / "native"):
            if (folder / _APP / "Contents/MacOS/BeaconRadio").is_file():
                return folder / _APP
        raise RuntimeError("PiNT Beacon Radio is missing from the application bundle.")

    source = _ROOT / "native/radio.m"
    plist = _ROOT / "native/Info.plist"
    app = _ROOT / "build" / _APP
    executable = app / "Contents/MacOS/BeaconRadio"
    with _BUILD_LOCK:
        try:
            if (executable.is_file() and
                    executable.stat().st_mtime_ns > max(source.stat().st_mtime_ns,
                                                         plist.stat().st_mtime_ns) and
                    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(app)],
                                   capture_output=True, timeout=15).returncode == 0):
                return app
            executable.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=app.parent) as folder:
                binary = Path(folder) / "BeaconRadio"
                subprocess.run(["/usr/bin/clang", "-O2", "-fobjc-arc", "-mmacosx-version-min=12.0",
                                "-framework", "AppKit", "-framework", "CoreWLAN",
                                "-framework", "CoreLocation", str(source), "-o", str(binary)],
                               check=True, capture_output=True, timeout=60)
                shutil.copyfile(plist, app / "Contents/Info.plist")
                binary.replace(executable)
                subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", str(app)],
                               check=True, capture_output=True, timeout=15)
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError("Could not build PiNT Beacon Radio. Install Xcode Command "
                               "Line Tools and check the build directory is writable.") from exc
    return app


def _read(command: str, timeout: int) -> dict:
    # Use Launch Services for a distinct, consistent macOS privacy identity.
    args = ["/usr/bin/open", "-W", "-n"]
    if command != "permission":
        args.append("-g")
    app = prepare()
    try:
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "result.json"
            output.touch(mode=0o600)
            # A short-lived helper can finish before open -W attaches to its
            # PID. The complete reply in this private file is authoritative.
            launcher = subprocess.run([*args, "--stdout", str(output), str(app), "--args", command],
                                      check=False, capture_output=True, timeout=timeout)
            reply = output.read_bytes()
            if not reply:
                launcher.check_returncode()
            result = json.loads(reply)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("PiNT Beacon Radio timed out. Check Wi-Fi and Location Services.") from exc
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise RuntimeError("PiNT Beacon Radio could not complete the request. "
                           "Check macOS privacy and application permissions.") from exc
    if result.get("error"):
        raise RuntimeError(result["error"])
    return result


def _location_settings():
    path = ("System Preferences > Security & Privacy > Privacy" if platform.mac_ver()[0].startswith("12.")
            else "System Settings > Privacy & Security")
    return f"Allow PiNT Beacon Radio in {path} > Location Services to identify Wi-Fi networks."


def request_permission() -> dict:
    result = _read("permission", 70)
    result["message"] = ("Wi-Fi identification allowed." if result["permission"] == "authorised"
                         else _location_settings())
    return result


def _permission_hint(state):
    if state == "not determined":
        return "Request Wi-Fi access in Beacon to let Location Services reveal network identities."
    return _location_settings()


def _radio(row: dict, *, scanned=False) -> dict:
    """Combine CoreWLAN with advertised parameters and preserve both if they differ."""
    # CoreWLAN exposes neither a frame timestamp nor an observation identifier.
    # The helper's completion time cannot establish the age of a scan entry.
    row.update(freshness="unknown", observation_id=None, observed_at=None)
    primary, band = row.get("channel"), row.get("band")
    row["frequency"] = frequency(primary, band)
    if scanned or "ie_hex" in row:
        info = parse_ies(ie_bytes(row.get("ie_hex")), primary, band, row.get("bssid"))
        for key in ("security", "country"):
            advertised = info.pop(key)
            if row.get(key) and advertised and row[key] != advertised:
                row["advertised_" + key] = advertised
            elif not row.get(key):
                row[key] = advertised
        # An HT element can describe just the primary portion of a wider
        # channel. Preserve the larger width and both sources on disagreement.
        width, centre = info.pop("width"), info.pop("center")
        native = row.get("width")
        if width and native and width < native:
            row["advertised_width"] = width
        elif width or info.get("channel_layout"):
            if native and native != width:
                row["corewlan_width"] = native
            row.update(width=width, center=centre)
        row.update(info)
    if row.get("width") == 20:
        row["center"] = row["frequency"]
    elif not row.get("center"):
        nominal = planned_center(primary, band, row.get("width"))
        if nominal:
            row.update(center=nominal, center_source="channel plan")
    for key in ("ssid", "bssid", "channel", "band", "width", "center", "rssi", "noise",
                "snr", "phy", "security", "country"):
        row.setdefault(key, None)
    return row


def scan() -> list[dict]:
    result = _read("scan", 35)
    if "networks" not in result:
        raise RuntimeError(_permission_hint(result.get("permission")))
    return sorted((_radio(item, scanned=True) for item in result["networks"]),
                  key=lambda item: item.get("rssi") or -1000, reverse=True)


def _active_profile(data: dict, interface: str) -> dict:
    """Keep only the current network from the matching adapter, never neighbours."""
    for group in data.get("SPAirPortDataType", []):
        for device in group.get("spairport_airport_interfaces", []):
            if device.get("_name") != interface:
                continue
            network = device.get("spairport_current_network_information")
            if not isinstance(network, dict):
                continue
            return {key: value for key, value in network.items()
                    if type(value) in (str, int, float, bool)}
    return {}


def _profile_matches(profile: dict, row: dict) -> bool:
    name = profile.get("_name")
    if name and name != "<redacted>" and name != row.get("ssid"):
        return False
    bssid = profile.get("spairport_network_bssid")
    if bssid and bssid != "<redacted>" and str(bssid).lower() != str(row.get("bssid")).lower():
        return False
    channel = re.match(r"\d+", str(profile.get("spairport_network_channel", "")))
    return not channel or not row.get("channel") or int(channel[0]) == row["channel"]


def _index(value, minimum, maximum):
    if value is not None and re.fullmatch(r"[0-9]+", str(value)):
        number = int(value)
        if minimum <= number <= maximum:
            return number
    return None


class _Profiler:
    """Avoid blocking CoreWLAN and avoid counting one MCS reading repeatedly."""

    def __init__(self):
        self.worker = None
        self.result = None

    def _collect(self, identity, start):
        try:
            output = subprocess.run(["/usr/sbin/system_profiler", "SPAirPortDataType", "-json"],
                                    capture_output=True, check=True, timeout=8)
            data = _active_profile(json.loads(output.stdout), identity[0])
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, AttributeError):
            return
        self.result = (identity, start, data)

    def poll(self, row):
        if self.worker and self.worker.is_alive():
            return
        now = time.monotonic()
        identity = (row["interface"], row["bssid"], row.get("channel"), row.get("band"))
        if self.result:
            source, start, data = self.result
            self.result = None
            if source == identity and now - start < 10 and data and _profile_matches(data, row):
                row["profile"] = data
                row["profile_elapsed_s"] = round(now - start, 3)
                row["mcs"] = _index(data.get("spairport_network_mcs"), 0, 76)
                row["nss"] = _index(data.get("spairport_network_nss"), 1, 16)
        self.worker = threading.Thread(target=self._collect, args=(identity, now), daemon=True)
        self.worker.start()


_profiler = _Profiler()
_previous = None


def _traffic(row, now, previous):
    if previous:
        then, prior = previous
        elapsed = now - then
        if row.get("interface") == prior.get("interface") and 0.05 <= elapsed <= 10:
            for direction in ("rx", "tx"):
                current = row.get(direction + "_bytes")
                old = prior.get(direction + "_bytes")
                if current is not None and old is not None and current >= old:
                    row["traffic_" + direction] = round((current - old) * 8e-6 / elapsed, 4)


def connection(profile: bool = False) -> dict:
    """Read the default interface. Only capture windows request a system profile."""
    global _previous, _profiler
    with _READ_LOCK:
        try:
            row = _read("connection", 8)
        except RuntimeError as exc:
            row = {"status": "unavailable", "message": str(exc)}
        row.setdefault("message", "")
        row.update(os="macOS " + platform.mac_ver()[0], architecture=platform.machine())
        if row["status"] == "connected":
            now = time.monotonic()
            _traffic(row, now, _previous)
            _previous = (now, row.copy())
            if row.get("permission") != "authorised":
                row["message"] = _permission_hint(row.get("permission"))
            elif not row.get("bssid"):
                row["message"] = "macOS has withheld the access point identifier."
        else:
            _previous = None

        if (profile and row.get("permission") == "authorised" and row.get("interface")
                and row.get("bssid") and row["status"] == "connected"):
            _profiler.poll(row)
        elif _profiler.worker:
            _profiler = _Profiler()  # Forget in-flight readings once a capture ends.
        for key in ("interface", "tx_rate", "rx_rate", "mcs", "nss", "ipv4", "traffic_rx",
                    "traffic_tx"):
            row.setdefault(key, None)
        return _radio(row)
