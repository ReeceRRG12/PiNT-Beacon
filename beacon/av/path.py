"""Passive route evidence. Never attach the default radio to a different interface."""
import re
import subprocess
import sys

from .. import flow_native, iperf, iperf_local as local

ROUTE = ("interface", "client", "gateway", "kind")
RADIO = ("ssid", "bssid", "band", "channel", "rssi", "noise", "tx_rate", "rx_rate")
IDENTITY = ("bssid", "channel", "band", "ssid")
CHANGES = {"route": "Interface, source or gateway changed or unavailable.",
           "socket": "iPerf3 used a different or unverifiable path.",
           "bssid": "Access point changed. Possible roam.",
           "ssid": "Wireless network changed.",
           "band": "Wi-Fi band changed.",
           "channel": "Wi-Fi channel changed.",
           "uncertain": "Could not verify continuous AP and channel identity.",
           "unstable": "The adapter reported an unstable or ambiguous Wi-Fi link."}


def adapter(interface):
    if sys.platform == "win32" and interface:
        # GetBestRoute uses the interface index. psutil lists its adapter alias.
        return re.sub(r" \(\d+\)$", "", interface)
    return interface


def observe(peer, connection, expected=None):
    interface, client, gateway, kind = local._path(peer)
    alias = adapter(interface)
    owners = flow_native.local_sources(min_mtu=1228)
    if (not any(s["address"] == client and s["interface"] == alias for s in owners)
            or expected and (interface != expected["interface"] or client != expected["client"])):
        return dict(interface=interface, client=client, gateway=gateway, kind="Unknown", time=iperf.now())
    elif sys.platform == "darwin" and re.fullmatch(r"en\d+", alias):
        try:
            media = local._mac("/sbin/ifconfig", alias)
            if re.search(r"media:.*\d+G?base", media, re.I):
                kind = "Ethernet"
        except (OSError, subprocess.SubprocessError):
            pass
    row = dict(interface=interface, client=client, gateway=gateway, kind=kind, time=iperf.now())
    if kind == "Ethernet":
        return row
    if not alias or not client or kind in ("VPN", "Loopback"):
        return row
    try:
        radio = connection(False)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        radio = {}
    matched = (radio.get("interface") == alias if sys.platform == "darwin"
               else kind == "Wi-Fi" and radio.get("ipv4") == client)
    if matched and radio.get("status") == "connected":
        if radio.get("ipv4") and radio["ipv4"] != client:
            return dict(row, kind="Unknown")
        row.update(kind="Wi-Fi", unstable=bool(radio.get("link_warning")))
        row.update({k: radio.get(k) for k in RADIO})
        if row["bssid"]:
            bssid = local._bssid_key(row["bssid"])
            row["bssid"] = (bssid if re.fullmatch(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}", bssid)
                            and bssid not in ("00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff") else None)
    elif kind == "Wi-Fi":
        row.update(dict.fromkeys(RADIO), unstable=True)
    return row


def review(source, interface, peer, port, connection):
    if not flow_native._eligible(peer) or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Enter a private LAN IPv4 peer and a port from 1 to 65535.")
    if not flow_native._eligible(source) or any(s["address"] == peer for s in flow_native.local_sources()):
        raise ValueError("Choose a local interface and a separate iPerf3 peer.")
    row = observe(peer, connection)
    if (row["kind"] not in ("Wi-Fi", "Ethernet") or not row["interface"]
            or row["client"] != source or adapter(row["interface"]) != interface):
        raise ValueError("The route does not verify the selected Wi-Fi or Ethernet address. Check routing.")
    return dict(row, peer=peer, port=port)


def changes(origin, samples):
    """Compare against the reviewed route and the last known radio values across gaps."""
    last, found = {}, []
    for row in [origin, *samples]:
        if any(origin[k] != row[k] for k in ROUTE):
            found.append("route")
            continue
        if row["kind"] == "Wi-Fi":
            for key in IDENTITY:
                value = row.get(key)
                if value is not None:
                    if key in last and last[key] != value:
                        found.append(key)
                    last[key] = value
            if row.get("unstable"):
                found.append("unstable")
            if not row.get("bssid") or not row.get("channel"):
                found.append("uncertain")
    return list(dict.fromkeys(found))
