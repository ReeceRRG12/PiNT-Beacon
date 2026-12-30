"""Offline AV JSON interchange. Preserve the shared result under optional Beacon evidence."""
from copy import deepcopy
from datetime import datetime
from ipaddress import IPv4Address
import json
import re

from jsonschema import Draft202012Validator

from .. import flow
from . import path
from .plan import _data, DEFAULT_RESERVE, SCENARIOS, TRANSPORT, Settings
from .session import check_location, sequence, summarise, TERMINAL


FLOW_SCHEMA = "pint.av.result/1"
BEACON_SCHEMA = "beacon.av.result/1"
FLOW = Draft202012Validator(_data("result.schema.json"))
_local = deepcopy(FLOW.schema)
_local["properties"]["schema"] = {"const": BEACON_SCHEMA}
del _local["properties"]["measurement"]
# Beacon-only replays, pre-pair cancellations and redacted measurements have no endpoints.
_local["allOf"] = [rule for rule in _local["allOf"]
                   if not {"source", "iperf_direction"}.intersection(rule["if"].get("properties", {}))]
BEACON = Draft202012Validator(_local)


def _check(ok):
    if not ok:
        raise ValueError("Invalid or inconsistent AV evidence. Check the report format and version.")


def supervised(result):
    return result["source"] == "live" and result["scenario"] is None


def budget(doc):
    """A different local reserve never overwrites the peer's common 15% verdict."""
    r = doc["result"]
    if supervised(r) and doc["reserve_percent"] != DEFAULT_RESERVE:
        adjusted = summarise(Settings(**r["settings"]), doc["reserve_percent"], None,
                             r["trials"], r["outcome"], r["reason"])
        return {k: adjusted[k] for k in ("recommended_mbps", "eligible_profiles",
                                          "fixed_range_mbps", "profile_verdict")}


def _trials(result, reserve):
    settings = Settings(**result["settings"])
    steps = sequence(settings, reserve)
    expected = next(steps)
    for i, trial in enumerate(result["trials"]):
        rate, duration = trial["requested_mbps"], trial["duration_s"]
        status, observed = trial["status"], trial["observed_s"]
        _check(expected == (trial["phase"], rate, duration) and observed <= duration)
        worst = trial["worst_interval"]
        if worst:
            # Ending late can be why a trial has no score, and 30 full intervals can drift by 2.55 s.
            late = 3 if status in TERMINAL else .05
            _check(worst["start_s"] < worst["end_s"] <= duration + late)
        if status in TERMINAL:
            _check(i == len(result["trials"]) - 1 and result["outcome"] in TERMINAL)
            break
        _check(observed == duration and trial["sender_mbps"] is not None
               and trial["sender_mbps"] >= rate * .99)
        if status == "clean":
            fragment = worst["start_s"] >= duration - .05 and worst["end_s"] - worst["start_s"] < .05
            _check(trial["receiver_mbps"] >= rate * .99
                   and worst["receiver_mbps"] is not None and (fragment or worst["receiver_mbps"] >= rate * .95))
        try:
            expected = steps.send(status)
        except StopIteration:
            expected = None
    _check(expected is None or result["outcome"] in TERMINAL)
    scenario = result["scenario"] if result["source"] == "simulated" else None
    calculated = summarise(settings, reserve, scenario, result["trials"], result["outcome"], result["reason"])
    if supervised(result):
        calculated.update(schema=result["schema"], scenario=None)
        if "measurement" in result:
            m = result["measurement"]
            _check(IPv4Address(m["client_ip"]) != IPv4Address(m["peer_ip"]) and m["port"] != m["control_port"])
            _check(datetime.fromisoformat(m["started_utc"]).tzinfo is not None)
            calculated["measurement"] = m
    _check(result == calculated)


def _row(row, origin=False):
    fields = {*path.ROUTE, "time"}
    if origin:
        fields.update(("peer", "port"))
        _check(isinstance(row["peer"], str) and (row["port"] is None or
               type(row["port"]) is int and 1 <= row["port"] <= 65535))
    _check(row["kind"] in ("Wi-Fi", "Ethernet", "Unknown", "VPN", "Loopback"))
    for k in ("interface", "client", "gateway", "time"):
        _check(row[k] is None or isinstance(row[k], str))
    if row["kind"] == "Wi-Fi":
        fields.update((*path.RADIO, "unstable"))
        _check(row["band"] in (None, "2.4", "5", "6") and type(row["unstable"]) is bool)
        for key in ("ssid", "bssid"):
            _check(row[key] is None or isinstance(row[key], str))
        for key in ("channel", "rssi", "noise", "tx_rate", "rx_rate"):
            _check(row[key] is None or type(row[key]) in (float, int))
    _check(set(row) == fields)


def validate(doc):
    flow._tree(doc, names=("ssid",))
    _check(set(doc) == {"schema", "result", "reserve_percent", "location", "path", "samples", "redacted"}
           and doc["schema"] == "beacon.av/1" and type(doc["redacted"]) is bool
           and isinstance(doc["location"], str) and len(doc["location"]) <= 120)
    result, reserve, origin = doc["result"], doc["reserve_percent"], doc["path"]
    validator = FLOW if result.get("schema") == FLOW_SCHEMA else BEACON
    _check(validator.is_valid(result))
    _check(type(reserve) is int and 1 <= reserve <= 90)
    if doc["redacted"]:
        masked = deepcopy(doc)
        _redact(masked)
        _check(masked == doc)
    if supervised(result) and validator is BEACON:
        _check(doc["redacted"])
    _trials(result, DEFAULT_RESERVE if supervised(result) else reserve)
    _check(isinstance(doc["samples"], list))
    if origin is None:
        _check(not doc["samples"] and (result["source"] == "simulated" or supervised(result)))
        return doc
    _row(origin, True)
    _check(origin["kind"] in ("Wi-Fi", "Ethernet") and origin["interface"] and origin["client"])
    _check(len(doc["samples"]) == len(result["trials"]))
    if "measurement" in result:
        m = result["measurement"]
        _check((origin["client"], origin["peer"], origin["port"]) == (m["client_ip"], m["peer_ip"], m["port"]))
    elif result["source"] == "live" and not supervised(result):
        _check(result["outcome"] == "cancelled" and not result["trials"])
    history = []
    for sample, trial in zip(doc["samples"], result["trials"]):
        _check(set(sample) == {"before", "during", "after", "flags", "socket"}
               and isinstance(sample["during"], list) and len(sample["during"]) <= 40
               and isinstance(sample["flags"], list) and type(sample["socket"]) is bool
               and all(k in path.CHANGES for k in sample["flags"]))
        rows = [sample["before"], *sample["during"], sample["after"]]
        for row in rows:
            _row(row)
        history.extend(rows)
        _check(set(path.changes(origin, history)).issubset(sample["flags"]))
        if trial["status"] not in TERMINAL:
            _check(not sample["flags"] and sample["socket"])
    return doc


def read(raw, location=""):
    if len(raw.encode("utf-8")) > 1024 * 1024:
        raise ValueError("Choose an AV JSON report up to 1 MiB.")
    check_location(location)
    try:
        doc = json.loads(raw, object_pairs_hook=flow._unique)
        if doc.get("schema") == FLOW_SCHEMA:
            doc = dict(schema="beacon.av/1", reserve_percent=DEFAULT_RESERVE, result=doc,
                       location=location, path=None, samples=[], redacted=False)
        return validate(doc)
    except (ValueError, KeyError, AttributeError, TypeError, RecursionError, OverflowError) as exc:
        raise ValueError("Choose a valid Flow AV v1 or Beacon AV report.") from exc


def _redacted_reason(trial, direction):
    """Keep bounded numeric observations, never arbitrary text from an imported report."""
    reason = trial["reason"]
    safe = "Free text withheld."
    gap = re.search(
        r" Sender interval samples total ([1-9][0-9]{0,4}) B less than the verified final counter\.\Z",
        reason,
    )
    suffix = ""
    if gap and trial["status"] in ("clean", "borderline", "failed"):
        size = TRANSPORT["payload_bytes"]
        count = int(gap[1])
        if count % size == 0 and count <= size * (trial["duration_s"] + 2):
            suffix = gap[0]
            reason = reason[:gap.start()]
    if trial["status"] == "clean":
        if suffix and reason == "All receiver checks passed.":
            safe = reason
        tail = re.fullmatch(
            r"Zero loss in the full receiver window\. Sender ran ([0-5]\.[0-9]{3}) ms longer\. "
            r"([1-9][0-9]{0,2}) extra sender packets have no receiver evidence\.", reason)
        if tail and direction == "download" and float(tail[1]) <= 5 and int(tail[2]) <= 490:
            safe = reason
    return safe + suffix


def _redact(doc):
    doc["redacted"], doc["location"] = True, ""
    aliases = {}

    def mask(row):
        for key in ("interface", "client", "gateway", "peer", "ssid", "bssid"):
            if row.get(key):
                label = {"bssid": "AP", "ssid": "Network"}.get(key, key.capitalize())
                values = aliases.setdefault(key, {})
                row[key] = values.setdefault(row[key], f"{label} {len(values) + 1}")
        row["time"] = None

    if doc["path"]:
        mask(doc["path"])
        doc["path"]["port"] = None
        for sample in doc["samples"]:
            for row in [sample["before"], *sample["during"], sample["after"]]:
                mask(row)
    result = doc["result"]
    if result.pop("measurement", None):
        result["schema"] = BEACON_SCHEMA
    if result["source"] == "simulated" and result["scenario"] not in SCENARIOS:
        result["scenario"] = "redacted"
    result["reason"] = "Free text withheld."
    for trial in result["trials"]:
        trial["reason"] = _redacted_reason(trial, result["iperf_direction"])


def export(original, shared, redact):
    doc = deepcopy(validate(original))
    if redact:
        _redact(doc)
    if shared:
        if doc["result"]["schema"] != FLOW_SCHEMA:
            raise ValueError("Use Beacon JSON for redacted live evidence or a non-Flow plan.")
        doc = doc["result"]
    return json.dumps(doc, allow_nan=False, indent=2, ensure_ascii=False) + "\n"
