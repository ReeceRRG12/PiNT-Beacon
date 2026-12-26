"""Local IPv4 route hints and a low-rate, independently timed ICMP probe."""
import ctypes as C
from datetime import datetime, timezone
from ipaddress import IPv4Address
import re
import socket
from statistics import median
import subprocess
import sys
import threading
import time


def _literal(value):
    ip = IPv4Address(value)
    if str(ip) != value or ip.is_unspecified or ip.is_multicast or ip.is_reserved:
        raise ValueError("Choose a unicast IPv4 address.")
    return str(ip)


def _mac(*args):
    return subprocess.run(args, capture_output=True, check=True, timeout=1,
                          env={"LC_ALL": "C"}).stdout.decode("ascii", "replace")


def _win_address(address):
    return C.c_uint32.from_buffer_copy(socket.inet_aton(address))


def _win_route(address):
    from .windows import _apis, _IfRow
    _, ip = _apis()
    # MIB_IPFORWARDROW comprises 14 DWORDs, including next hop and interface index.
    data = (C.c_uint32 * 14)()
    if ip.GetBestRoute(_win_address(address), 0, data):
        return None, None, "Unknown"
    gateway = socket.inet_ntoa(bytes(data)[12:16]) if data[3] else None
    row = _IfRow(index=data[4])
    if ip.GetIfEntry2(C.byref(row)):
        return f"Index {data[4]}", gateway, "Unknown"
    name = bytes(row.alias).decode("utf-16le", "replace").split("\0", 1)[0]
    kind = {6: "Ethernet", 23: "VPN", 24: "Loopback", 71: "Wi-Fi",
            131: "VPN"}.get(row.mtu_to_direction[1], "Unknown")
    return f"{name} ({data[4]})", gateway, kind


def _path(address):
    address = _literal(address)
    client = interface = gateway = None
    kind = "Unknown"
    try:
        # Let the kernel select a source without sending a datagram or resolving a name.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect((address, 9))
            client = sock.getsockname()[0]
    except OSError:
        pass
    try:
        if sys.platform == "darwin":
            output = _mac("/sbin/route", "-n", "get", address)
            fields = dict(re.findall(r"^\s*(interface|gateway):\s*(\S+)", output, re.M))
            interface = fields.get("interface")
            if interface and interface.startswith(("utun", "ppp", "ipsec", "tun", "tap", "gif")):
                kind = "VPN"
            elif interface == "lo0":
                kind = "Loopback"
            # An on-link route can list a link-layer address instead of a router.
            if "gateway" in fields and ":" not in fields["gateway"]:
                gateway = str(IPv4Address(fields["gateway"]))
        elif sys.platform == "win32":
            interface, gateway, kind = _win_route(address)
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return interface, client, gateway, kind


def route_key(address):
    """Lightweight polling key, with no Wi-Fi calls."""
    return _path(address)[:3]


def moved(before, after):
    """Compare two route keys. A failed lookup has no interface, so it proves nothing."""
    if before[0] is None or after[0] is None:
        return before[1] != after[1]
    return before != after


def link_changed(before, after):
    """True or False when both readings can answer, otherwise None."""
    if "client" not in before or "client" not in after:
        return None
    keys = [tuple(r.get(k) for k in ("interface", "client", "gateway")) for r in (before, after)]
    pairs = [(before.get(k), after.get(k)) for k in ("ssid", "bssid")]
    if moved(*keys) or any(None not in pair and pair[0] != pair[1] for pair in pairs):
        return True
    if not all(key[0] for key in keys):
        return None
    if before.get("kind") == after.get("kind") in ("Ethernet", "Loopback"):
        return False
    # Without both BSSIDs, a move to another AP would go unseen.
    return False if None not in pairs[1] else None


def _bssid_key(value):
    key = value.lower()
    if re.fullmatch(r"[0-9a-f]{4}(?:\.[0-9a-f]{4}){2}", key):
        return ":".join(re.findall(r"[0-9a-f]{2}", key))
    return key.replace("-", ":")


def route(address, connection, expected_bssid=""):
    interface, client, gateway, kind = _path(address)
    warnings = []
    mismatch = False
    bssid = None
    link = {}
    if interface and kind in ("Wi-Fi", "Unknown"):
        try:
            radio = connection(False)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            radio = {}
        # Darwin en* names can refer to either Wi-Fi or wired adapters.
        same = (radio.get("interface") == interface if sys.platform == "darwin"
                else client and radio.get("ipv4") == client)
        if same and radio.get("status") == "connected":
            kind, bssid = "Wi-Fi", radio.get("bssid")
            link = {key: radio[key] for key in ("time", "ssid", "channel", "band", "rssi", "noise",
                                                "tx_rate") if radio.get(key) is not None}
            if re.search(r"\bpi(?:nt|[-_ ]?networktools|[-_ ]?management|[-_ ]?hotspot)", link.get("ssid", ""), re.I):
                warnings.append("Possible Pi management hotspot. Verify that the client is on the AP under test.")
            if radio.get("ipv4") and client != radio["ipv4"]:
                mismatch = True
                warnings.append("Unverified route. The Wi-Fi address differs from the selected source.")
        elif sys.platform == "darwin" and re.fullmatch(r"en\d+", interface):
            try:
                if re.search(r"media:.*\d+G?base", _mac("/sbin/ifconfig", interface), re.I):
                    kind = "Ethernet"
            except (OSError, subprocess.SubprocessError):
                pass
    if kind == "Ethernet":
        warnings.append("Ethernet route. Use this for wired checks only.")
    elif kind == "VPN":
        warnings.append("Possible VPN or tunnel. Confirm the intended path.")
    elif kind == "Loopback":
        warnings.append("Loopback traffic stays on this device.")
    verified = sys.platform == "darwin" and kind != "Unknown" and bool(client) and not mismatch
    if not verified and not mismatch:
        warnings.append("Unverified route. Check the interface, Ethernet and VPN settings.")
    if expected_bssid:
        if not bssid:
            warnings.append("The expected BSSID could not be verified on this route.")
        elif _bssid_key(bssid) != _bssid_key(expected_bssid):
            warnings.append("Unexpected BSSID. Check the client's AP assignment.")
    return dict(interface=interface, client=client, gateway=gateway, kind=kind, verified=verified,
                bssid=bssid, warnings=warnings, **link)


_WAIT_MS = 750


def _win_echo(address):
    # IcmpSendEcho avoids localised ping output and censored '<1 ms' strings.
    ip = C.WinDLL("iphlpapi.dll", winmode=0x800, use_last_error=True)
    ip.IcmpCreateFile.restype = C.c_void_p
    handle = C.c_void_p(ip.IcmpCreateFile())
    if handle.value in (None, C.c_void_p(-1).value):
        raise OSError("ICMP unavailable")
    try:
        # Both ICMP_ECHO_REPLY layouts begin with Address, Status and RTT in ms.
        reply = (C.c_uint32 * 32)()
        target = _win_address(address)
        count = ip.IcmpSendEcho(handle, target, b"Beacon", 6, None, reply, C.sizeof(reply), _WAIT_MS)
        status = reply[1] if count else C.get_last_error()
        if status == 11010:  # IP_REQ_TIMED_OUT
            return "timeout", None
        if count and status == 0 and reply[0] == target.value:
            return "ok", reply[2]
        return "error", None
    finally:
        ip.IcmpCloseHandle(handle)


def _echo(address):
    if sys.platform == "win32":
        return _win_echo(address)
    if sys.platform == "darwin":
        # Apple ping can wait an extra interval after the last send. Bound it
        # with -t so genuine timeouts finish before the subprocess watchdog.
        call = subprocess.run(["/sbin/ping", "-n", "-c", "1", "-t", "1", "-W", str(_WAIT_MS), address],
                              capture_output=True, timeout=1.5, env={"LC_ALL": "C"})
        if (call.returncode == 2 and not call.stderr and b" from " not in call.stdout
                or b"packets out of wait time" in call.stdout):
            return "timeout", None
        reply = re.search(rb"bytes from ([\d.]+): .*?time=([\d.]+) ms", call.stdout)
        if not call.returncode and reply and reply[1].decode() == address:
            return "ok", float(reply[2])
    return "error", None


def _summary(samples):
    """Median midpoint, nearest-rank tails. Only definitive outcomes enter timeout rate."""
    valid = sorted(s["rttMs"] for s in samples if s["status"] == "ok")
    n = len(valid)
    timeouts = sum(s["status"] == "timeout" for s in samples)
    errors = len(samples) - n - timeouts
    warnings = []
    if n < 100:
        warnings.append("Insufficient samples for reliable " +
                        ("p95 and p99." if n < 20 else "p99."))
    if errors:
        warnings.append(f"{errors} probe errors excluded.")
    return dict(count=n, timeouts=timeouts, errors=errors,
                timeoutPercent=100 * timeouts / (n + timeouts) if n + timeouts else None,
                median=median(valid) if n else None,
                p95=valid[(95 * n - 1) // 100] if n else None,
                p99=valid[(99 * n - 1) // 100] if n else None,
                warning=" ".join(warnings))


def periods(samples):
    return {p: _summary([s for s in samples if s["period"] == p])
            for p in ("idle", "loaded", "recovery")}


class Probe:
    """One outstanding echo at most. Attribute each attempt to its dispatch phase."""

    def __init__(self, target):
        self.target = _literal(target)
        self._stop = threading.Event()
        self._worker = threading.Thread(target=self._collect, daemon=True)
        self._period = "idle"
        self._samples = []

    def start(self):
        self._origin = time.monotonic()
        self._worker.start()
        return self._origin

    def phase(self, name):
        self._period = name

    def _collect(self):
        while not self._stop.is_set():
            start, period = time.monotonic(), self._period
            stamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            try:
                status, rtt = _echo(self.target)
            except (OSError, subprocess.SubprocessError, ValueError):
                status, rtt = "error", None
            self._samples.append(dict(time=stamp, elapsed=start - self._origin,
                                      period=period, status=status, rttMs=rtt))
            self._stop.wait(max(0, 1 - (time.monotonic() - start)))

    def finish(self):
        self._stop.set()
        if self._worker.ident is not None:
            self._worker.join()
        limits = ("OS-selected interface, no binding. ICMP can follow a different path "
                  "or receive different treatment from test traffic.")
        if sys.platform == "win32":
            limits += " Windows reports whole milliseconds."
        return dict(type="ICMPv4 echo", target=self.target, limitations=limits,
                    timeoutMs=_WAIT_MS, intervalMs=1000,
                    samples=self._samples, periods=periods(self._samples))
