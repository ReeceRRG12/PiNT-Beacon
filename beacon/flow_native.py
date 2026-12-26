"""One explicitly authorised native client. No controller, discovery or fallback."""
from dataclasses import asdict
from math import isclose
import os
from socket import AF_INET
import sys

from . import flow, flow_control, iperf_tool


ENGINE = "PiNT Flow TCP/1"
_OFFLINE = "Native Flow is offline."
_UNAVAILABLE = f"This installation needs PiNT Flow {flow_control.FLOW_VERSION} with LAN speed test support."
_FAILED = "Native test failed. Check the addresses and server mode."
_WARNINGS = {"failed": _FAILED, "partial": "The test ended before final confirmation.",
             "cancelled": "Native test stopped."}


def offline():
    return os.environ.get("PINT_FLOW_OFFLINE") == "1"


def _library():
    if offline():
        raise ValueError(_OFFLINE)
    try:
        if flow_control.installed_version() == flow_control.FLOW_VERSION:
            from flow import native, network, safety
            from flow.model import Plan

            if safety.OFFLINE_NOTICE:
                raise ValueError
            if (native.NAME == ENGINE and native.PORT == 5202
                    and callable(getattr(native, "run_ip", None))
                    and callable(getattr(native, "speed_plan", None))):
                return native, network, Plan
    except Exception:
        pass
    raise ValueError(_UNAVAILABLE)


def _eligible(value):
    try:
        return iperf_tool._address(value, "test") == value and not value.startswith("127.")
    except ValueError:
        return False


def sources():
    """Only local adapter metadata, without route lookups or peer checks."""
    _library()
    return local_sources()


def local_sources(min_mtu=0):
    """Used by the native picker and AV. No Flow library or discovery required."""
    try:
        import psutil

        stats = psutil.net_if_stats()
        owners = {}
        for name, rows in psutil.net_if_addrs().items():
            for row in rows:
                if row.family == AF_INET and _eligible(row.address):
                    owners.setdefault(row.address, set()).add(name)
        return [dict(address=ip, interface=name) for ip, names in owners.items()
                if len(names) == 1 for name in names if name and name in stats and stats[name].isup
                and (not min_mtu or stats[name].mtu >= min_mtu)]
    except Exception:
        pass
    raise ValueError("Could not read local IPv4 addresses.")


def _matches(path, plan, interface):
    return (path["interface"] == interface and path["family"] == "IPv4"
            and path["source"] == plan.bind and path["destination"] == plan.host
            and path["port"] == plan.port)


def _portable(record, plan, interface):
    """Keep only portable evidence and never display dependency exception text."""
    doc = {k: v for k, v in record.items() if k != "raw"}
    outcome, rows = doc["outcome"], doc["summaries"]
    duration = plan.duration
    bps = plan.rate * 1_000_000
    budget = bps * duration // 8
    limits = {"completed": (2,), "failed": (0,), "partial": (1, 2), "cancelled": (0, 1, 2)}
    if (doc["schema"] != "network.run/1" or doc["app"] != flow_control.FLOW_VERSION or doc["source"] != "live"
            or doc["engine"] != ENGINE or doc["role"] != "client" or doc["config"] != asdict(plan)
            or len(rows) not in limits[outcome] or len(doc["legs"]) != len(rows)
            or len(doc["intervals"]) != duration * len(rows)):
        raise ValueError
    if rows or "path" in doc:
        if not _matches(doc["path"], plan, interface):
            raise ValueError
    observed = dict(source=plan.bind, destination=plan.host, port=plan.port)
    if (rows or "observed" in doc) and doc["observed"] != observed:
        raise ValueError
    for i, summary in enumerate(rows):
        leg = doc["legs"][i]
        windows = doc["intervals"][duration*i:duration*(i+1)]
        if (leg["observed"] != observed or leg["direction"] != plan.legs[i]
                or type(leg["rate_bps"]) is not int or leg["rate_bps"] != bps
                or type(leg["byte_limit"]) is not int or leg["byte_limit"] != budget
                or any(row["role"] != "receiver" or row["direction"] != plan.legs[i]
                       for row in (summary, *windows))
                or not duration - 0.1 <= summary["seconds"] <= duration + 3
                or not isclose(summary["seconds"], leg["end"] - leg["start"], abs_tol=1e-6)
                or not isclose(summary["seconds"], sum(row["seconds"] for row in windows), abs_tol=1e-6)
                or summary["bytes"] <= 0
                or summary["bytes"] != sum(row["bytes"] for row in windows)
                or (budget and summary["bytes"] > budget)):
            raise ValueError
        # Each window covers a second, with the receiver tail in the final window.
        for j, row in enumerate(windows):
            end = leg["end"] if j == duration - 1 else leg["start"] + j + 1
            if (row["omitted"] or row.get("timing_source") != "receiver-window"
                    or not isclose(row["start"], leg["start"] + j, abs_tol=1e-6)
                    or not isclose(row["end"], end, abs_tol=1e-6)):
                raise ValueError
    # Flow records late starts only in its warnings. Never pass through library text.
    warnings = doc.get("warnings", [])
    doc["warnings"] = ["Peer identity was not verified."]
    for summary in rows:
        direction = summary["direction"]
        if any(isinstance(w, str) and w.startswith(f"Timing of the {direction} may have started up to ")
               for w in warnings):
            doc["warnings"].append(f"{direction.title()} timing may have started late. The rate may be too high.")
        if summary["seconds"] > duration + 1:
            doc["warnings"].append(f"{direction.title()} data arrived over a second late. The rate includes that wait.")
    if budget:
        doc["warnings"].append("Capped application payload. Maximum link capacity is unknown.")
    if outcome in _WARNINGS:
        doc["warnings"].append(_WARNINGS[outcome])
    return flow.validate(doc)


def run(review, source, host, port, rate, authorised, experimental, cancel):
    if authorised is not True or (sys.platform == "win32" and experimental is not True):
        raise ValueError("Confirm authorisation and Windows opt-in where applicable.")
    automatic = rate == "auto"
    if (not _eligible(source) or source not in review or not _eligible(host) or host in review
            or type(port) is not int or not 1 <= port <= 65535 or port == 5201
            or not (automatic or type(rate) is int and 1 <= rate <= 100)):
        raise ValueError("Review the local IPv4 source, server, native port and rate.")
    native, network, plan_type = _library()
    interface = review[source]
    try:
        if automatic:
            plan = native.speed_plan(bind=source, host=host, port=port)
            if (plan.bind, plan.host, plan.port, plan.rate, plan.duration, plan.direction,
                    plan.protocol, plan.streams) != (source, host, port, 0, 10, "sequential", "TCP", 1):
                raise ValueError
        else:
            plan = plan_type(bind=source, host=host, port=port, rate=rate, duration=2,
                             direction="sequential", protocol="TCP", streams=1)
        native.validate_plan(plan)

        def verify(event, value):
            # Flow emits its own path before connecting. Catch a late adapter change.
            if event == "path" and not _matches(value, plan, interface):
                cancel.set()

        path = network.native_path(host, port, source)
        if _matches(path, plan, interface) and not cancel.is_set() and not offline():
            record = native.run_ip(plan, cancel, verify)
            if cancel.is_set():
                record["outcome"] = "cancelled"
            return _portable(record, plan, interface)
    except Exception:
        # Keep diagnostic text from dependencies out of the desktop bridge.
        pass
    raise ValueError(_FAILED)
