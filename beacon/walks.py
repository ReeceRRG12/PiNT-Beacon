"""Validate original walk evidence. Positions between taps are never saved."""
from datetime import datetime
import math

# Keep in step with WalkModel.limits in ui/walk_model.js.
MAX_WALKS = 64
MAX_SEGMENTS = 256
MAX_MARKS = 3000
MAX_READINGS = 18000
MAX_MS = 7_200_000


def _require(ok):
    if not ok:
        raise ValueError("Invalid or incompatible Beacon walk.")


def _stamp(row, earliest, latest=MAX_MS, *fields):
    _require(isinstance(row, dict) and row.keys() == {"ms", "time", *fields})
    ms, time = row["ms"], row["time"]
    _require(type(ms) is int and earliest <= ms <= latest)
    _require(isinstance(time, str) and len(time) == 24 and time.endswith("Z"))
    try:
        datetime.fromisoformat(time)
    except ValueError:
        _require(False)
    return ms


def _reading(row):
    duration = row["read_ms"]
    _require(type(duration) is int and 0 <= duration <= row["ms"])
    radio = row["radio"]
    _require(isinstance(radio, dict) and radio.get("status") in ("connected", "disconnected", "unavailable"))
    for key in ("ssid", "bssid", "band", "message", "link_warning", "permission", "time", "interface"):
        value = radio.get(key)
        _require(value is None or isinstance(value, str) and len(value) <= 2048)
    for key in ("channel", "rssi", "noise", "snr", "tx_rate", "rx_rate", "frequency", "width"):
        value = radio.get(key)
        _require(value is None or type(value) in (int, float) and abs(value) <= 1e12 and math.isfinite(value))


def validate(walks, plan_ids, demo):
    _require(isinstance(walks, list) and len(walks) <= MAX_WALKS)
    segments = marks = readings = 0
    for walk in walks:
        _require(isinstance(walk, dict) and walk.keys() - {"finish"} ==
                 {"version", "plan_id", "simulated", "segments"})
        _require(type(walk["version"]) is int and walk["version"] == 1 and walk["simulated"] is demo)
        _require(isinstance(walk["plan_id"], str) and walk["plan_id"] in plan_ids)
        parts = walk["segments"]
        _require(isinstance(parts, list) and parts)
        segments += len(parts)
        _require(segments <= MAX_SEGMENTS)
        previous = 0
        for index, part in enumerate(parts):
            _require(isinstance(part, dict) and part.keys() - {"end"} ==
                     {"start", "taps", "readings", "dropouts"})
            start = _stamp(part["start"], previous)
            _require(index or start == 0)
            if "end" in part:
                previous = _stamp(part["end"], start, MAX_MS, "reason")
                _require(part["end"]["reason"] in ("pause", "gap", "finished", "limit"))
                if index < len(parts) - 1:
                    _require(part["end"]["reason"] in ("pause", "gap"))
            else:
                # An autosave can end mid-segment. It is always review-only on open.
                _require(index == len(parts) - 1 and "finish" not in walk)
                previous = MAX_MS
            _require(all(isinstance(part[k], list) for k in ("taps", "readings", "dropouts")))
            marks += len(part["taps"]) + len(part["dropouts"])
            readings += len(part["readings"])
            _require(marks <= MAX_MARKS and readings <= MAX_READINGS)
            last = start
            for tap in part["taps"]:
                last = _stamp(tap, last, previous, "x", "y")
                for axis in ("x", "y"):
                    _require(type(tap[axis]) in (int, float) and 0 <= tap[axis] <= 1)
            last = start
            for mark in part["dropouts"]:
                last = _stamp(mark, last, previous)
            last = start
            for row in part["readings"]:
                ms = _stamp(row, last, previous, "radio", "read_ms")
                _reading(row)
                _require(ms - row["read_ms"] >= last)
                last = ms
        if "finish" in walk:
            _stamp(walk["finish"], previous, MAX_MS, "reason")
            _require(walk["finish"]["reason"] in ("finished", "limit"))
