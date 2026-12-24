"""Validation for version 1 of the optional attenuation workspace section.

Only original observations and target identities are authoritative. The UI
recalculates its summaries when opening a profile or using it in a library.
"""
from datetime import datetime
import math
import re


_BANDS = ("2.4", "5", "6")
_SOURCES = ("link", "scan", "manual")
_METHODS = ("sides", "door", "levels")
_QUALITY = ("Good", "Fair", "Poor")
_IDENTITY = ("source", "bssid", "band", "channel", "interface")
_DATE = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)")
_ADDRESS = re.compile(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}")


def _require(ok):
    if not ok:
        raise ValueError("Invalid attenuation data.")


def _shape(obj, required, optional=""):
    keys = set(required.split())
    _require(isinstance(obj, dict) and keys <= obj.keys() <= keys.union(optional.split()))


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _integer(value, low, high):
    _require(type(value) is int and low <= value <= high)


def _positive(value):
    _require(value is None or _number(value) and value > 0)


def _texts(obj, keys, limit=200):
    for key in keys.split():
        _require(isinstance(obj[key], str) and len(obj[key]) <= limit)


def _time(text):
    _require(isinstance(text, str) and _DATE.fullmatch(text))
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def _rows(items, limit=2000):
    _require(isinstance(items, list) and len(items) <= limit)
    return items


def _index(items):
    indexed = {}
    for row in _rows(items):
        key = row["id"]
        _require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", key) and key not in indexed)
        indexed[key] = row
    return indexed


def _target(t, simulated):
    _shape(t, "source ssid bssid band channel width center frequency vendor interface")
    _texts(t, "ssid vendor interface")
    _require(t["source"] in (_SOURCES + ("demo",)) and (t["source"] == "demo") == simulated)
    _require(t["band"] in _BANDS and _ADDRESS.fullmatch(t["bssid"]))
    _require(t["bssid"] not in ("00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff"))
    if t["source"] != "manual" or t["channel"] is not None:
        _integer(t["channel"], 1, 233)
    for key in ("width", "center", "frequency"):
        _positive(t[key])


def _point(point):
    # The plan or pin can later be removed. Keep the recorded position.
    if point is not None:
        _shape(point, "planId pinId x y")
        _texts(point, "planId")
        _require(point["planId"].strip() and (point["pinId"] is None or type(point["pinId"]) is int))
        for axis in ("x", "y"):
            _require(_number(point[axis]) and 0 <= point[axis] <= 1)


def _capture(c, target, seen):
    _shape(c, "started timeLimit elapsed status reason samples", "pendingAtEnd")
    start = _time(c["started"])
    manual = target["source"] == "manual"
    _integer(c["timeLimit"], 0 if manual else 1, 0 if manual else 900)
    _require(_number(c["elapsed"]) and 0 <= c["elapsed"] <= c["timeLimit"])
    _require(c["status"] in ("complete", "invalid", "interrupted", "cancelled"))
    if "pendingAtEnd" in c:
        _require(c["pendingAtEnd"] is True and not manual and c["status"] == "complete"
                 and c["elapsed"] == c["timeLimit"])
    _texts(c, "reason", 2000)
    previous = 0
    unverified = set()
    for row in _rows(c["samples"], 100000):
        _shape(row, "time observedAt elapsed rssi bssid band channel source freshness token interface reason", "width")
        _require("width" not in row or _number(row["width"]) and row["width"] > 0)
        _texts(row, "token interface bssid band")
        _texts(row, "reason", 2000)
        receipt = _time(row["time"])
        observed = None if row["observedAt"] is None else _time(row["observedAt"])
        _require(_number(row["elapsed"]) and previous <= row["elapsed"] <= c["elapsed"] + .001)
        previous = row["elapsed"]
        _require(row["source"] == target["source"])
        _require(row["freshness"] in ("fresh", "unknown", "manual", "cached"))
        _require((row["freshness"] == "manual") == manual)
        if row["channel"] is not None:
            _integer(row["channel"], 0, 65535)
        if c["status"] == "complete" or not row["reason"]:
            _require(all(row[key] == target[key] for key in _IDENTITY))
        if row["reason"]:
            _require(row["rssi"] is None or _number(row["rssi"]))
            continue
        _require(_number(row["rssi"]) and -200 <= row["rssi"] < 0 and row["freshness"] != "cached")
        token = row["token"]
        if row["source"] == "link":
            _require(row["freshness"] == "unknown")
        if row["source"] == "scan":
            _require(token and (observed is None or start <= observed <= receipt))
            if observed is None:
                _require(row["freshness"] == "unknown" and token.startswith("unverified:"))
                _require(float(token[11:]) == row["rssi"] and row["rssi"] not in unverified)
                unverified.add(row["rssi"])
                continue
            _require(not token.startswith("unverified:"))
        if token:
            _require(token not in seen)
            seen.add(token)


def _summary(summary):
    _shape(summary, "reference obstructed loss correction adjusted quality reasons")
    for side in ("reference", "obstructed"):
        stats = summary[side]
        _shape(stats, "count min max mean median sd iqr duration cadence missing fresh")
        _integer(stats["count"], 0, 100000)
        _integer(stats["fresh"], 0, stats["count"])
        _integer(stats["missing"], 0, 100001 - stats["count"])
        for key in ("min", "max", "mean", "median", "sd", "iqr", "duration", "cadence"):
            _require(stats[key] is None or _number(stats[key]))
    _require(summary["quality"] in _QUALITY + ("Inconclusive", "Invalid"))
    _require(all(isinstance(r, str) and len(r) <= 2000 for r in _rows(summary["reasons"], 32)))
    for key in ("loss", "correction", "adjusted"):
        _require(summary[key] is None or _number(summary[key]))


def _pair(pair, simulated, targets):
    _shape(pair, "id position target duration settle repetitions power dA dB compensate floorA floorB vertical "
           "offset mount height geometry colocated pointA pointB reference obstructed history exclusion", "summary")
    _texts(pair, "position floorA floorB mount")
    _texts(pair, "geometry exclusion", 2000)
    _integer(pair["duration"], 1, 600)
    _integer(pair["settle"], 0, 60)
    _integer(pair["repetitions"], 1, 50)
    _require(pair["power"] is None or _number(pair["power"]))
    _require(type(pair["compensate"]) is bool and pair["colocated"] in ("yes", "no", "unknown"))
    for key in ("dA", "dB"):
        _positive(pair[key])
        _require(not pair["compensate"] or pair[key] is not None)
    for key in ("vertical", "offset", "height"):
        _require(pair[key] is None or _number(pair[key]) and pair[key] >= 0)
    _point(pair["pointA"])
    _point(pair["pointB"])
    target = pair["target"]
    _target(target, simulated)
    identity = tuple(target[k] for k in _IDENTITY)
    _require(targets.setdefault(target["band"], identity) == identity)
    _require(pair["reference"] is not None or pair["obstructed"] is not None)
    seen = set()
    for side in ("reference", "obstructed"):
        if pair[side] is not None:
            _capture(pair[side], target, seen)
    for old in _rows(pair["history"], 200):
        _shape(old, "side capture")
        _require(old["side"] in ("reference", "obstructed"))
        _capture(old["capture"], target, seen)
    if "summary" in pair:
        _summary(pair["summary"])


def _details(item):
    _texts(item, "name category location")
    _texts(item, "notes construction", 2000)
    _positive(item["thickness"])
    _time(item["created"])
    _require(item["method"] in _METHODS)


def _material(m, profiles):
    _shape(m, "id name category description thickness construction method created modified location notes "
           "profileIds imported")
    _details(m)
    _require(m["name"].strip())
    _texts(m, "description", 2000)
    _time(m["modified"])
    ids = _rows(m["profileIds"])
    _require(len(set(ids)) == len(ids) and all(not profiles[i]["simulated"] for i in ids))
    for row in _rows(m["imported"], 300):
        _shape(row, "band source median count spread quality")
        _require(row["band"] in _BANDS and row["source"] in _SOURCES + ("mixed",))
        _integer(row["count"], 1, 1000000)
        _require(_number(row["median"]) and abs(row["median"]) <= 200)
        _require(_number(row["spread"]) and 0 <= row["spread"] <= 400 and row["quality"] in _QUALITY)
        _require(row["count"] > 1 or not row["spread"])


def validate(section, demo):
    try:
        _shape(section, "version profiles materials")
        _integer(section["version"], 1, 1)
        profiles = _index(section["profiles"])
        for p in profiles.values():
            _shape(p, "id name location category material thickness construction method notes created simulated pairs",
                   "example")
            _details(p)
            _texts(p, "material")
            _require(type(p["simulated"]) is bool and (not demo or p["simulated"]))
            if "example" in p:
                _require(p["simulated"])
                _integer(p["example"], 0, 8)
            targets = {}
            _require(p["pairs"])
            for pair in _index(p["pairs"]).values():
                _pair(pair, p["simulated"], targets)
        materials = _index(section["materials"])
        _require(not demo or not materials)
        for m in materials.values():
            _material(m, profiles)
    except (KeyError, TypeError, OverflowError, ValueError) as exc:
        raise ValueError("Invalid or incompatible Beacon attenuation data.") from exc
