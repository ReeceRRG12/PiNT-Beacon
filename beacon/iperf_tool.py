"""iPerf3 client arguments and local executable inspection. No workspace commands."""
from decimal import Decimal
import hashlib
from ipaddress import IPv4Address, IPv4Network
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys


_MAC_PATHS = tuple(Path(folder) / "iperf3" for folder in (
    "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"))
WINDOWS_ENGINE = {
    "iperf3.exe": "98efb48c8287d8b4237c8ee584a50f510178ffe7de8b3b93261f890ed21c9987",
    "cygwin1.dll": "ed9d5379061e5de79c3375cc62246c2142ea1c97d94f4d16bfbea6fb1b7fc889",
}
_LAB_NETWORKS = tuple(map(IPv4Network, (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
    "198.18.0.0/15", "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24")))


def _address(value, label):
    if isinstance(value, str):
        try:
            ip = IPv4Address(value.strip())
        except ValueError:
            pass
        else:
            if any(ip in network for network in _LAB_NETWORKS):
                return str(ip)
    raise ValueError(f"Enter a local IPv4 address for the {label}.")


def validate_endpoints(rows):
    """Saved server hints cannot contain a command, invitation or approval."""
    aliases = set()
    if not isinstance(rows, list) or len(rows) > 64:
        raise ValueError("Keep up to 64 saved endpoints.")
    for row in rows:
        if (not isinstance(row, dict) or set(row) != {"alias", "address", "port", "expected", "endpointId"}
                or not isinstance(row["alias"], str) or not 1 <= len(row["alias"].strip()) <= 64
                or row["alias"].strip().casefold() in aliases
                or row["address"] != _address(row["address"], "server")
                or type(row["port"]) is not int or not 1 <= row["port"] <= 65535
                or row["expected"] not in ("Wi-Fi", "Ethernet")
                or row["endpointId"] is not None and not (
                    isinstance(row["endpointId"], str) and
                    re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", row["endpointId"]))):
            raise ValueError("Check the endpoint name, address, port and connection type.")
        aliases.add(row["alias"].strip().casefold())
    return rows


def validate(profile):
    """Return only measurement settings. Binary selection and consent stay in memory."""
    if not isinstance(profile, dict):
        raise ValueError("Choose an iPerf3 profile.")

    def integer(key, low, high, default=None):
        value = profile.get(key, default)
        if type(value) is not int or not low <= value <= high:
            raise ValueError(f"Enter a whole number from {low} to {high} for {key}.")
        return value

    preset, protocol = profile.get("preset"), profile.get("protocol")
    if preset not in ("tcp", "wired", "udp") or protocol != ("UDP" if preset == "udp" else "TCP"):
        raise ValueError("Match the iPerf3 protocol to the selected profile.")
    direction = profile.get("direction")
    if direction not in ("upload", "download"):
        raise ValueError("Choose upload or download relative to the client.")
    probe = profile.get("probe", "")
    rate = profile.get("rate", 10 if protocol == "TCP" else None)
    if type(rate) not in (int, float) or not 0.001 <= rate <= 10000:
        raise ValueError("Enter a total UDP target from 0.001 to 10000 Mbps.")
    return {
        "preset": preset, "protocol": protocol, "direction": direction,
        "address": _address(profile.get("address"), "server"), "port": integer("port", 1, 65535),
        "streams": integer("streams", 1, 16), "duration": integer("duration", 1, 600),
        "warmup": integer("warmup", 0, 60), "rate": float(rate),
        "size": integer("size", 16, 65507, 1200 if protocol == "TCP" else None),
        "probe": "" if probe == "" else _address(probe, "wired probe target"),
    }


def _require_flags(flags, args):
    missing = sorted({value for value in args if value.startswith("-")} - set(flags))
    if missing:
        raise ValueError("This iPerf3 build lacks " + ", ".join(missing) + ". Choose a compatible build.")


def argv(profile, tool=None):
    """With no inspected binary, produce a portable command for external clients."""
    p = validate(profile)
    args = ["-c", p["address"], "-p", str(p["port"]), "-P", str(p["streams"]),
            "-t", str(p["duration"]), "-i", "1"]
    if p["warmup"]:
        args += ["-O", str(p["warmup"])]
    if p["direction"] == "download":
        args.append("-R")
    if p["protocol"] == "UDP":
        # -b applies to EACH parallel stream. Round down to a whole bit/s.
        bps = int(Decimal(str(p["rate"])) * 1_000_000 / p["streams"])
        args += ["-u", "-b", str(bps), "-l", str(p["size"])]
    if tool is None:
        return ["iperf3", *args, "-J"]
    if tool["stream"]:
        args.append("--json-stream")
        if "--forceflush" in tool["flags"]:
            args.append("--forceflush")
    else:
        args.append("-J")
    _require_flags(tool["flags"], args)
    return [tool["path"], *args]


def _local_path(path):
    if not path.is_absolute() or str(path).startswith(("//", "\\\\")):
        raise ValueError("Choose a local iPerf3 executable by absolute path.")
    if path.suffix.lower() == ".beacon":
        raise ValueError("Choose an executable outside the workspace.")
    if sys.platform == "win32" and (path.suffix.lower() != ".exe" or ":" in path.name):
        raise ValueError("Select a trusted local iPerf3 .exe file.")
    if os.name == "nt":
        from ctypes import windll
        if windll.kernel32.GetDriveTypeW(path.anchor) not in (2, 3, 5, 6):
            raise ValueError("Choose a local drive for the iPerf3 executable.")


def mac_contents():
    """Only a packaged Mac build owns an iPerf3 helper."""
    if sys.platform == "darwin" and getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parents[1]
    return None


def windows_engine():
    if sys.platform == "win32" and getattr(sys, "frozen", False):
        return Path(sys._MEIPASS).resolve() / "engine"
    return None


def has_bundle():
    return mac_contents() is not None or windows_engine() is not None


def verify_windows_engine(folder):
    """Validate the fixed private pair in both onedir and onefile builds."""
    message = "The built-in iPerf3 client or runtime changed. Reopen a verified copy of Beacon."
    for name, expected in WINDOWS_ENGINE.items():
        path = folder / name
        try:
            if path.resolve(strict=True) != path or not path.is_file():
                raise ValueError(message)
            with path.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                    raise ValueError(message)
        except OSError as exc:
            raise ValueError(message) from exc
    return folder / "iperf3.exe", WINDOWS_ENGINE["iperf3.exe"]


def _bundled(*, verify_signature=False):
    """Resolve from the running app each time, never from an imported path."""
    folder = windows_engine()
    if folder is not None:
        return verify_windows_engine(folder)
    contents = mac_contents()
    error = "The built-in iPerf3 client is missing or has changed. Reopen a verified copy of Beacon."
    if contents is None:
        raise ValueError(error)
    path = contents / "Helpers" / "iperf3"
    info = contents / "Info.plist"
    try:
        if (path.resolve(strict=True) != path or info.is_symlink()
                or not path.is_file() or not os.access(path, os.X_OK)):
            raise ValueError(error)
        if verify_signature:
            subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(contents.parent)],
                           stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=10)
        expected = plistlib.loads(info.read_bytes()).get("BeaconIperfSHA256")
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if not expected or digest != expected:
            raise ValueError(error)
        return path, digest
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, AttributeError) as exc:
        raise ValueError(error) from exc


def _executable(selected, workspace):
    path = Path(selected)
    _local_path(path)
    resolved = path.resolve(strict=True)
    _local_path(resolved)
    roots = [Path(__file__).resolve().parents[1]]
    cwd = Path.cwd()
    if cwd != cwd.parent and cwd != Path.home():
        roots.append(cwd)
    if workspace:
        roots.extend((Path(workspace).parent.resolve(), Path(workspace).resolve().parent))
    # On case-insensitive macOS volumes resolve() can preserve a different
    # spelling of the same folder. Check directory identity as well.
    for root in set(roots):
        if (path.is_relative_to(root) or resolved.is_relative_to(root)
                or any(parent.samefile(root) for parent in resolved.parents)):
            raise ValueError("Choose a trusted iPerf3 installation outside the workspace and project folders.")
    if not resolved.is_file() or not os.access(resolved, os.X_OK):
        raise ValueError("Choose an executable iPerf3 file. Check file permissions.")
    info = resolved.stat()
    identity = f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"
    return resolved, identity


def check_tool(tool, workspace):
    """Call again immediately before launch, including after a workspace change."""
    try:
        if tool.get("bundled"):
            path, identity = _bundled()
        else:
            path, identity = _executable(tool["path"], workspace)
        if str(path) == tool["path"] and identity == tool["identity"]:
            return
    except OSError:
        pass
    raise ValueError("The iPerf3 executable changed or disappeared. Check it again.")


def _read_option(path, option):
    return subprocess.run(
        [str(path), option], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        shell=False, cwd=path.parent, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        encoding="utf-8", errors="replace", check=True, timeout=4).stdout


def inspect_tool(selected, experimental, workspace):
    """Use the packaged helper by default. Keep external selection explicit."""
    bundled = selected is None and has_bundle()
    if sys.platform == "win32":
        if experimental is not True or (selected is None and not bundled):
            raise ValueError("Windows live tests are experimental. Opt in and use the built-in client or select a trusted iPerf3 EXE.")
    elif sys.platform == "darwin":
        if selected is None and not bundled:
            selected = next((path for path in _MAC_PATHS if path.is_file()), None)
            if selected is None:
                raise ValueError("iPerf3 was not found. Select your installed iPerf3 executable or import client JSON. iPerf2 is incompatible.")
    else:
        raise ValueError("Live iPerf3 requires macOS or experimental Windows support. You can import JSON.")
    try:
        path, identity = _bundled(verify_signature=True) if bundled else _executable(selected, workspace)
        version = re.match(r"\s*iperf3?\s+(?:version\s+)?(3\.\d+[\w.+~-]*)(?=\s|$)",
                           _read_option(path, "--version"), re.I)
        if not version:
            raise ValueError("This executable did not report iPerf3. iPerf2 is incompatible.")
        tool = {"path": str(path), "identity": identity, "version": version[1], "bundled": bundled}
        check_tool(tool, workspace)
        help_text = _read_option(path, "--help")
        flags = set(re.findall(r"(?<!\S)(?:--[\w-]+|-[a-zA-Z0-9])(?=[\s,=\[<]|$)", help_text))
        _require_flags(flags, ["-c", "-p", "-P", "-t", "-i", "-J"])
        return {**tool, "flags": sorted(flags), "stream": "--json-stream" in flags}
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError("Cannot run iPerf3. Check the selected file, architecture, permissions and required libraries.") from exc
