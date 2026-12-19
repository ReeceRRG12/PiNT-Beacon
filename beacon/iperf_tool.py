"""iPerf3 client arguments and local executable inspection. No workspace commands."""
from decimal import Decimal
from ipaddress import IPv4Address, IPv4Network
import os
from pathlib import Path
import re
import subprocess
import sys


_MAC_PATHS = tuple(Path(folder) / "iperf3" for folder in (
    "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"))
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
    """Accept only the native picker's selection or known macOS install locations."""
    if sys.platform == "win32":
        if experimental is not True or selected is None:
            raise ValueError("Windows live tests are experimental. Opt in and select a trusted iPerf3 .exe, or import JSON.")
    elif sys.platform == "darwin":
        if selected is None:
            selected = next((path for path in _MAC_PATHS if path.is_file()), None)
            if selected is None:
                raise ValueError("iPerf3 was not found. Select your installed iPerf3 executable or import client JSON. iPerf2 is incompatible.")
    else:
        raise ValueError("Live iPerf3 requires macOS or experimental Windows support. You can import JSON.")
    try:
        path, identity = _executable(selected, workspace)
        version = re.match(r"\s*iperf3?\s+(?:version\s+)?(3\.\d+[\w.+~-]*)(?=\s|$)",
                           _read_option(path, "--version"), re.I)
        if not version:
            raise ValueError("This executable did not report iPerf3. iPerf2 is incompatible.")
        tool = {"path": str(path), "identity": identity, "version": version[1]}
        check_tool(tool, workspace)
        help_text = _read_option(path, "--help")
        flags = set(re.findall(r"(?<!\S)(?:--[\w-]+|-[a-zA-Z0-9])(?=[\s,=\[<]|$)", help_text))
        _require_flags(flags, ["-c", "-p", "-P", "-t", "-i", "-J"])
        return {**tool, "flags": sorted(flags), "stream": "--json-stream" in flags}
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError("Cannot run iPerf3. Check the selected file, architecture, permissions and required libraries.") from exc
