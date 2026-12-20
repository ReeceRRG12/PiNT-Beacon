"""One short DNS-SD browse on the chosen IPv4 interface. Never connect to a peer."""
import asyncio
from collections.abc import Collection
from ipaddress import IPv4Address
from threading import Event

from . import flow_native


SERVICE_TYPE = "_pint-flow._tcp.local."
_SECONDS = 3
_MAX_SERVERS = 64


def _number(value):
    """Accept only the short positive decimal fields emitted by Flow."""
    if isinstance(value, bytes) and len(value) <= 9 and value.isdigit() and not value.startswith(b"0"):
        return int(value)
    return 0


def _server(info, local_addresses):
    """Only expose fields Beacon can use. A Flow listener advertises one IPv4."""
    if info is None or len(info.addresses) != 1:
        return None
    address, port, txt = str(IPv4Address(info.addresses[0])), info.port, info.properties
    if (not flow_native._eligible(address) or address in local_addresses
            or type(port) is not int or not 1 <= port <= 65535 or port == 5201
            or txt.get(b"txtvers") != b"1"):
        return None

    # Match the native handshake version and the requested duration per leg.
    # A limited listener publishes upper bounds. Beacon uses whole Mbps only.
    mode, wire, seconds = txt.get(b"mode"), txt.get(b"wire"), _number(txt.get(b"seconds"))
    if (mode, wire, seconds) == (b"speed", b"2", 10) and b"max_bps" not in txt:
        return dict(address=address, port=port, mode="speed", maxMbps=None)
    if mode == b"limited" and wire == b"1" and 2 <= seconds <= 10:
        cap = _number(txt.get(b"max_bps"))
        if 1_000_000 <= cap <= 100_000_000:
            return dict(address=address, port=port, mode="limited", maxMbps=cap // 1_000_000)
    return None


async def _browse(source, local_addresses, cancel):
    from zeroconf import Error, IPVersion, ServiceStateChange
    from zeroconf.asyncio import AsyncServiceBrowser, AsyncZeroconf

    if cancel.is_set():
        return []
    jobs = {}

    async def resolve(name):
        try:
            info = await mdns.async_get_service_info(SERVICE_TYPE, name, timeout=_SECONDS * 1000)
            return _server(info, local_addresses)
        except (Error, ValueError, OSError):
            return None  # A malformed or disappearing service cannot spoil other results.

    def changed(zeroconf, service_type, name, state_change):
        # Browser and resolvers share this event loop. Drop the old result even
        # if an earlier lookup has already finished when a goodbye arrives.
        key = name.lower()
        if service_type != SERVICE_TYPE or not key.endswith("." + SERVICE_TYPE):
            return
        if key in jobs:
            jobs.pop(key).cancel()
        elif state_change is not ServiceStateChange.Added:
            return
        if state_change is not ServiceStateChange.Removed and len(jobs) < _MAX_SERVERS:
            jobs[key] = group.create_task(resolve(name))

    async with AsyncZeroconf(interfaces=[source], ip_version=IPVersion.V4Only) as mdns:
        await mdns.zeroconf.async_wait_for_start(timeout=1)
        if not mdns.zeroconf.engine.senders:
            raise OSError("No mDNS sender for this interface.")
        async with asyncio.TaskGroup() as group:
            async with AsyncServiceBrowser(mdns.zeroconf, SERVICE_TYPE, handlers=[changed]):
                await asyncio.to_thread(cancel.wait, _SECONDS)
            for job in jobs.values():
                job.cancel()

    # Withhold conflicting advertisements for the same test slot.
    servers = {}
    for job in jobs.values():
        if not job.cancelled() and (row := job.result()):
            key = IPv4Address(row["address"]), row["port"]
            if servers.setdefault(key, row) != row:
                servers[key] = None
    return [row for _, row in sorted(servers.items()) if row]


def browse(source: str, local_addresses: Collection[str], cancel: Event) -> list[dict]:
    if cancel.is_set():
        return []
    if flow_native.offline() or not flow_native._eligible(source) or source not in local_addresses:
        raise ValueError("Choose an active local IPv4 address for discovery.")
    try:
        rows = asyncio.run(_browse(source, local_addresses, cancel))
        return [] if cancel.is_set() else rows
    except Exception:
        pass  # Never put dependency or network exception text in the desktop bridge.
    raise ValueError("Server discovery is unavailable. Enter the server IPv4 address manually.")
