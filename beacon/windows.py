"""Windows Native Wi-Fi and IP Helper collectors. No shell or profile access."""

import ctypes as C
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import lru_cache
import os
import socket
import struct
import threading
import time

from .ie import frequency, parse_ies, planned_center
from .identity import MAX_IE_BYTES


# Fixed sizes match wlanapi.h, including WCHAR on non-Windows fixture hosts.
U8, U16, U32, U64, I32 = C.c_uint8, C.c_uint16, C.c_uint32, C.c_uint64, C.c_int32
PTR = C.c_void_p
GUID = U8 * 16
MAC = U8 * 6


class _Interface(C.Structure):
    _fields_ = [("guid", GUID), ("description", U16 * 256), ("state", U32)]

    @property
    def name(self):
        return bytes(self.description).decode("utf-16le", "replace").split("\0", 1)[0]


class _Notification(C.Structure):
    _fields_ = [("source", U32), ("code", U32), ("guid", GUID), ("size", U32), ("data", PTR)]


class _SSID(C.Structure):
    _fields_ = [("size", U32), ("data", U8 * 32)]

    @property
    def name(self):
        raw = bytes(self.data)[:self.size]
        return raw.decode("utf-8", "replace") if any(raw) else None


class _Connection(C.Structure):
    _fields_ = [
        ("state", U32), ("mode", U32), ("profile", U16 * 256),
        ("ssid", _SSID), ("bss_type", U32), ("bssid", MAC), ("phy", U32),
        ("phy_index", U32), ("quality", U32), ("rx", U32), ("tx", U32),
        ("secured", U32), ("onex", U32), ("auth", U32), ("cipher", U32),
    ]


class _RateSet(C.Structure):
    _fields_ = [("size", U32), ("rates", U16 * 126)]


class _Link(C.Structure):
    _fields_ = [
        ("id", U8), ("frequency", U32), ("bandwidth", U32), ("rssi", I32),
        ("rates", _RateSet),
    ]


class _Bss(C.Structure):
    _fields_ = [
        ("ssid", _SSID), ("phy_id", U32), ("bssid", MAC), ("bss_type", U32),
        ("phy", U32), ("rssi", I32), ("quality", U32), ("in_domain", U8),
        ("period", U16), ("timestamp", U64), ("host_timestamp", U64),
        ("capabilities", U16), ("frequency_khz", U32), ("rates", _RateSet),
        ("ie_offset", U32), ("ie_size", U32),
    ]


class _IfRow(C.Structure):
    """MIB_IF_ROW2, grouping unused columns by consecutive SDK field types."""
    _fields_ = [
        ("luid", U64), ("index", U32), ("guid", GUID),
        ("alias", U16 * 257), ("description", U16 * 257),
        ("address_length", U32), ("physical_addresses", U8 * 64),
        ("mtu_to_direction", U32 * 7), ("flags", U8), ("status", U32 * 3),
        ("network_guid", GUID), ("connection_type", U32), ("link_speeds", U64 * 2),
        ("rx", U64), ("rx_details", U64 * 8), ("tx", U64), ("tx_details", U64 * 8),
    ]


_PHY = {
    1: "FHSS", 2: "DSSS", 3: "IR", 4: "802.11a", 5: "802.11b", 6: "802.11g",
    7: "802.11n", 8: "802.11ac", 9: "802.11ad", 10: "802.11ax", 11: "802.11be",
}
_AUTH = {
    1: "Open", 2: "Shared key", 3: "WPA Enterprise", 4: "WPA Personal",
    5: "WPA None", 6: "WPA2 Enterprise", 7: "WPA2 Personal",
    8: "WPA3 Enterprise 192-bit", 9: "WPA3 Personal", 10: "Enhanced Open (OWE)",
    11: "WPA3 Enterprise",
}
_LOCATION = ("Allow location services and desktop app access in "
             "Windows Settings > Privacy & security > Location, then retry.")
_ACM, _SCAN_COMPLETE, _SCAN_FAILED = 8, 7, 8
_CURRENT, _CHANNEL, _REALTIME, _RSSI = 7, 8, 19, 0x10000102


def _check(code):
    if not code:
        return
    if code == 5:
        raise PermissionError("Wi-Fi access denied. " + _LOCATION)
    if code == 1062:
        raise OSError("The Windows WLAN AutoConfig service is stopped.")
    if code == 0x80342002:
        raise OSError("Turn on Wi-Fi and disable flight mode, then retry.")
    # FormatError takes a signed C int. Wi-Fi codes such as 0x80340018 don't fit until converted.
    raise OSError(f"Windows Wi-Fi error {code}. {C.FormatError(C.c_int32(code).value)}")


@lru_cache(maxsize=1)
def _apis():
    if os.name != "nt":
        raise OSError("Windows Native Wi-Fi requires Windows.")
    # Load only from System32. Declare pointers explicitly for 64-bit handles.
    wlan = C.WinDLL("wlanapi.dll", winmode=0x800)
    ip = C.WinDLL("iphlpapi.dll", winmode=0x800)
    signatures = (
        (wlan.WlanOpenHandle, [U32, PTR, PTR, PTR]),
        (wlan.WlanCloseHandle, [PTR, PTR]),
        (wlan.WlanEnumInterfaces, [PTR, PTR, PTR]),
        (wlan.WlanQueryInterface, [PTR, PTR, U32, PTR, PTR, PTR, PTR]),
        (wlan.WlanGetNetworkBssList, [PTR, PTR, PTR, U32, I32, PTR, PTR]),
        (wlan.WlanRegisterNotification, [PTR, U32, I32, PTR, PTR, PTR, PTR]),
        (wlan.WlanScan, [PTR, PTR, PTR, PTR, PTR]),
        (ip.ConvertInterfaceGuidToLuid, [PTR, PTR]),
        (ip.GetIfEntry2, [PTR]),
        (ip.GetIpAddrTable, [PTR, PTR, I32]),
    )
    for function, types in signatures:
        function.argtypes = types
        function.restype = U32
    wlan.WlanFreeMemory.argtypes = [PTR]
    wlan.WlanFreeMemory.restype = None
    return wlan, ip


@contextmanager
def _session():
    wlan, _ = _apis()
    handle, pointer = PTR(), PTR()
    _check(wlan.WlanOpenHandle(2, None, C.byref(U32()), C.byref(handle)))
    try:
        _check(wlan.WlanEnumInterfaces(handle, None, C.byref(pointer)))
        try:
            count = U32.from_address(pointer.value).value
            if not 0 < count <= 256:
                raise OSError("No usable Wi-Fi adapter was found by Windows.")
            interfaces = (_Interface * count).from_address(pointer.value + 8)
            selected = next((item for item in interfaces if item.state == 1), interfaces[0])
            interface = _Interface.from_buffer_copy(selected)
        finally:
            wlan.WlanFreeMemory(pointer)
        yield wlan, handle, interface
    finally:
        wlan.WlanCloseHandle(handle, None)


def _query(wlan, handle, interface, opcode):
    size, pointer = U32(), PTR()
    code = wlan.WlanQueryInterface(handle, interface.guid, opcode, None,
                                   C.byref(size), C.byref(pointer), None)
    if code and opcode != _CURRENT:  # Many drivers omit optional readings.
        return b""
    _check(code)
    try:
        if pointer and 0 < size.value <= 65536:
            return C.string_at(pointer, size.value)
        return b""
    finally:
        wlan.WlanFreeMemory(pointer)


def _channel(mhz):
    if mhz == 2484:
        return "2.4", 14
    if mhz == 5935:
        return "6", 2
    for low, high, offset, band in ((2412, 2472, 2407, "2.4"), (4910, 4980, 4000, "5"),
                                    (5005, 5905, 5000, "5"), (5955, 7115, 5950, "6")):
        if low <= mhz <= high and (mhz - offset) % 5 == 0:
            return band, (mhz - offset) // 5
    return None, None


def _links(data):
    # Windows 11 24H2+ can report multiple links. Keep these distinct.
    if len(data) < 24:
        return []
    count = U32.from_buffer_copy(data, 20).value
    if count > (len(data) - 24) // C.sizeof(_Link):
        return []
    result = []
    for link in (_Link * count).from_buffer_copy(data, 24):
        # Some SDKs name this field MHz but document it in kHz.
        mhz = link.frequency // 1000 if link.frequency > 100000 else link.frequency
        width = link.bandwidth if link.bandwidth in (20, 40, 80, 160, 320) else None
        result.append(dict(id=link.id, frequency=mhz or None, width=width, rssi=link.rssi))
    return result


def _ie_ranges(data, entries_end, total):
    """Accept only disjoint payloads, even when looking up just one BSSID."""
    spans = []
    for pos in range(8, entries_end, C.sizeof(_Bss)):
        offset, length = struct.unpack_from("<II", data, pos + _Bss.ie_offset.offset)
        start = pos + offset
        if 0 < length <= MAX_IE_BYTES and entries_end <= start and start + length <= total:
            spans.append((start, start + length, pos))
    # No byte can be attributed to more than one entry. Skip both sides of
    # an overlap without dropping unrelated entries, regardless of order.
    spans.sort()
    accepted = {}
    previous_end = entries_end
    for i, (start, end, pos) in enumerate(spans):
        next_start = spans[i + 1][0] if i + 1 < len(spans) else total
        if previous_end <= start and end <= next_start:
            accepted[pos] = slice(start, end)
        previous_end = max(previous_end, end)
    return accepted


def _parse_bss(data, name, match=None):
    """Decode a bounded copy. IE offsets are relative to each BSS entry."""
    if len(data) < 8:
        raise OSError("Incomplete Windows BSS list.")
    total, count = struct.unpack_from("<II", data)
    size = C.sizeof(_Bss)
    entries_end = 8 + size * count
    if not entries_end <= total <= len(data):
        raise OSError("Incomplete Windows BSS list.")
    radios = []
    ranges = _ie_ranges(data, entries_end, total)
    for pos in range(8, entries_end, size):
        entry = _Bss.from_buffer_copy(data, pos)
        bssid = bytes(entry.bssid).hex(":")
        if match and match != bssid:
            continue
        ies = data[ranges[pos]] if pos in ranges else b""
        mhz = entry.frequency_khz // 1000
        band, channel = _channel(mhz)
        radio = parse_ies(ies, channel, band, bssid)
        if not radio["security"]:
            radio["security"] = "Protected" if entry.capabilities & 0x10 else "Open"
        # WLAN_RATE_SET documents the size in bytes, each rate is a USHORT.
        rates = entry.rates.rates[:entry.rates.size // C.sizeof(U16)]
        radio.update(
            interface=name, ssid=entry.ssid.name, bssid=bssid, frequency=mhz or None,
            band=band, channel=channel, phy=_PHY.get(entry.phy), rssi=entry.rssi,
            noise=None, snr=None, quality=entry.quality, beacon_interval_tu=entry.period,
            rates_mbps=[(rate & 0x7fff) / 2 for rate in rates],
            basic_rates_mbps=[(rate & 0x7fff) / 2 for rate in rates if rate & 0x8000],
            capabilities=entry.capabilities, in_regulatory_domain=bool(entry.in_domain),
            # Preserve FILETIME precision when the record crosses into JavaScript.
            host_timestamp_100ns=str(entry.host_timestamp), timestamp_us=str(entry.timestamp),
            ie_hex=ies.hex(),
        )
        radios.append(radio)
    return radios


def _cached(wlan, handle, interface, match=None):
    pointer = PTR()
    _check(wlan.WlanGetNetworkBssList(handle, interface.guid, None, 3, 0, None, C.byref(pointer)))
    try:
        size = U32.from_address(pointer.value).value
        if not 8 <= size <= 16 * 1024 * 1024:
            raise OSError("Invalid Windows BSS list size.")
        return _parse_bss(C.string_at(pointer, size), interface.name, match)
    finally:
        wlan.WlanFreeMemory(pointer)


def _scan_timing(radio, start_ns, end_ns):
    """A completed WlanScan can still return older entries in the BSS list."""
    # WLAN_BSS_ENTRY.ullHostTimestamp counts 100 ns units since 1601 UTC.
    # ullTimestamp comes from the AP's clock and is not a host receive time.
    stamp = int(radio["host_timestamp_100ns"])
    received_ns = (stamp - 116444736000000000) * 100
    radio.update(freshness="unknown", observation_id=None, observed_at=None)
    if received_ns <= 0 or received_ns > end_ns:
        return
    seconds, ns = divmod(received_ns, 1_000_000_000)
    observed = datetime.fromtimestamp(seconds, timezone.utc).replace(microsecond=ns // 1000)
    radio.update(freshness="fresh" if received_ns >= start_ns else "cached",
                 observation_id=str(stamp), observed_at=observed.isoformat(timespec="milliseconds"))


def scan() -> list[dict]:
    """Refresh the Windows scan cache only on explicit scan requests."""
    finished = threading.Event()
    with _session() as (wlan, handle, interface):
        outcome = None

        # Keep a strong reference until WlanCloseHandle drains the callbacks.
        @C.WINFUNCTYPE(None, C.POINTER(_Notification), PTR)
        def notify(pointer, context):
            nonlocal outcome
            event = pointer.contents
            if event.source == _ACM and bytes(event.guid) == bytes(interface.guid):
                if event.code in (_SCAN_COMPLETE, _SCAN_FAILED) and outcome is None:
                    outcome = event.code
                    finished.set()

        _check(wlan.WlanRegisterNotification(handle, _ACM, 0, notify, None, None, None))
        start_ns = time.time_ns()
        _check(wlan.WlanScan(handle, interface.guid, None, None, None))
        # Usually under 4 s. A slower adapter is still scanning, so its list would be incomplete.
        if not finished.wait(10):
            raise OSError("The Windows Wi-Fi scan timed out. Retry in a few seconds.")
        if outcome == _SCAN_FAILED:
            raise OSError("The adapter could not complete its Wi-Fi scan. Check the radio and retry.")
        rows = _cached(wlan, handle, interface)
        end_ns = time.time_ns()
        for radio in rows:
            _scan_timing(radio, start_ns, end_ns)
        return rows


_counter_lock = threading.Lock()
_counters = {}


def _traffic(row):
    with _counter_lock:
        now = time.monotonic()
        previous = _counters.get(row.luid)
        _counters[row.luid] = (now, row.rx, row.tx)
    if previous:
        elapsed = now - previous[0]
        if 0.1 <= elapsed <= 15 and row.rx >= previous[1] and row.tx >= previous[2]:
            return tuple(round(delta * 8e-6 / elapsed, 3)
                         for delta in (row.rx - previous[1], row.tx - previous[2]))
    return None, None


def _ip_details(interface, info):
    _, ip = _apis()
    row, luid = _IfRow(), U64()
    if ip.ConvertInterfaceGuidToLuid(interface.guid, C.byref(luid)):
        return
    row.luid = luid
    if ip.GetIfEntry2(C.byref(row)):
        return
    info["traffic_rx"], info["traffic_tx"] = _traffic(row)
    size = U32()
    ip.GetIpAddrTable(None, C.byref(size), 0)
    if not 4 <= size.value <= 1048576:
        return
    table = C.create_string_buffer(size.value)
    if ip.GetIpAddrTable(table, C.byref(size), 0):
        return
    # MIB_IPADDRTABLE rows hold 5 DWORDs followed by 2 WORDs.
    count = U32.from_buffer_copy(table).value
    for offset in range(4, min(len(table) - 23, 4 + count * 24), 24):
        addr, index = struct.unpack_from("<4sI", table, offset)
        if index == row.index and any(addr):
            info["ipv4"] = socket.inet_ntoa(addr)
            break


def _link_warning(wlan, handle, interface, current, channel, realtime, links, matches):
    """Check that a single, identifiable link bracketed the RSSI query."""
    if len(links) > 1 or (len(realtime) >= 24 and I32.from_buffer_copy(realtime, 16).value):
        return "Windows reports a multi-link connection. Use a single BSSID scan instead."
    if len(channel) != 4 or not U32.from_buffer_copy(channel).value:
        return "Windows did not confirm the current channel independently of its scan cache."
    primary = U32.from_buffer_copy(channel).value
    bands = {r["band"] for r in matches if r["channel"] == primary and r["band"]}
    link_channel = None
    if links and links[0]["frequency"]:
        band, link_channel = _channel(links[0]["frequency"])
        if band:
            bands.add(band)
    if len(bands) > 1:
        return "Windows reported conflicting bands for the associated BSSID."
    # A wider channel's centre can differ from the primary.
    if link_channel is not None and links[0]["width"] == 20 and link_channel != primary:
        return "Windows reported conflicting channels for the associated BSSID."
    # An optional query can return no value when access is revoked. The
    # required connection query also reports the permission error to the UI.
    after_channel = _query(wlan, handle, interface, _CHANNEL)
    raw = _query(wlan, handle, interface, _CURRENT)
    if len(raw) < C.sizeof(_Connection):
        return "Windows could not confirm the associated BSSID after the reading."
    after = _Connection.from_buffer_copy(raw)
    if after.state != 1 or bytes(after.bssid) != bytes(current.bssid):
        return "The associated BSSID changed or became unavailable during the reading."
    if after_channel != channel:
        return "The Wi-Fi channel changed or became unavailable during the reading."
    return None


def connection() -> dict:
    """Read the associated radio, without requesting a new scan."""
    info = dict.fromkeys(("ssid", "bssid", "band", "channel", "frequency", "width", "center",
                          "rssi", "noise", "snr", "country", "phy", "security", "interface",
                          "mcs", "nss", "rx_rate", "tx_rate", "ipv4", "traffic_rx", "traffic_tx"))
    # A new interface query is a separate read, with no frame timestamp.
    info.update(status="unavailable", message="", freshness="unknown",
                observation_id=None, observed_at=None)
    try:
        with _session() as (wlan, handle, interface):
            info.update(interface=interface.name, interface_state=interface.state)
            if interface.state != 1:
                if interface.state == 4:
                    info.update(status="disconnected", message="No associated Wi-Fi network.")
                else:
                    info["message"] = "The Wi-Fi adapter is not ready or is changing connection."
                return info
            raw = _query(wlan, handle, interface, _CURRENT)
            if len(raw) < C.sizeof(_Connection):
                raise OSError("Windows returned incomplete Wi-Fi connection details.")
            current = _Connection.from_buffer_copy(raw)
            if current.state != 1:
                info["message"] = "Wi-Fi association changed while reading the adapter."
                return info
            info.update(
                status="connected", ssid=current.ssid.name, bssid=bytes(current.bssid).hex(":"),
                quality=current.quality, phy=_PHY.get(current.phy), cipher=current.cipher,
                rx_rate=current.rx / 1000 or None, tx_rate=current.tx / 1000 or None,
                security="Protected" if current.auth == 1 and current.secured else _AUTH.get(current.auth),
            )
            channel = _query(wlan, handle, interface, _CHANNEL)
            if len(channel) == 4:
                info["channel"] = U32.from_buffer_copy(channel).value or None
            rssi = _query(wlan, handle, interface, _RSSI)
            if len(rssi) == 4:
                info["rssi"] = I32.from_buffer_copy(rssi).value
            try:
                matches = _cached(wlan, handle, interface, info["bssid"])
            except OSError:
                matches = []
            for radio in matches:
                if info["channel"] and radio["channel"] != info["channel"]:
                    continue
                for key in ("band", "frequency", "channel", "width", "center", "country"):
                    info[key] = radio[key]
                if info["width"]:
                    info["width_source"] = "Advertised (Windows BSS cache)"
                break
            realtime = _query(wlan, handle, interface, _REALTIME)
            links = _links(realtime)
            warning = _link_warning(wlan, handle, interface, current, channel, realtime, links, matches)
            if warning:
                info["link_warning"] = warning
            if links:
                info["links"] = links
            if len(links) == 1:
                link = links[0]
                if info["rssi"] is None and not warning:
                    info["rssi"] = link["rssi"]
                if link["width"]:
                    if info["width"] != link["width"]:
                        info["center"] = None
                    info.update(width=link["width"], width_source="Windows real-time link")
                if not info["band"] and link["frequency"] and info["channel"]:
                    band, _ = _channel(link["frequency"])
                    info.update(band=band, frequency=frequency(info["channel"], band))
                if not info["center"]:
                    if info["width"] == 20:
                        info["center"] = info["frequency"]
                    else:
                        info["center"] = planned_center(info["channel"], info["band"], info["width"])
                        if info["center"]:
                            info["center_source"] = "channel plan"
            _ip_details(interface, info)
    except OSError as error:
        info["message"] = str(error)
        if info["status"] == "connected":
            info["link_warning"] = str(error)
    return info


def request_permission() -> dict:
    """Open the OS privacy controls without modifying settings."""
    if os.name == "nt":
        try:
            os.startfile("ms-settings:privacy-location")
        except OSError:
            pass
    return {"message": _LOCATION}
