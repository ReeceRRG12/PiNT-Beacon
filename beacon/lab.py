"""Validation for the optional, independently versioned Lab workspace section."""
from contextlib import suppress
from datetime import datetime
import math
import re

from . import flow, iperf_results, iperf_tool, iperf_local


_UNITS = {"receiver": "Mbps", "latency": "ms", "p95": "ms",
          "loss": "%", "retry": "%", "utilisation": "%"}


def _require(ok):
    if not ok:
        raise ValueError("Invalid or incompatible Beacon Lab data.")


def _texts(obj, names):
    _require(isinstance(obj, dict) and all(isinstance(obj.get(k), str) for k in names.split()))


def _number(x):
    return type(x) in (int, float) and math.isfinite(x)


def _integer(x, low, high):
    _require(type(x) is int and low <= x <= high)


def _timestamp(value):
    _require(isinstance(value, str) and value.endswith("Z"))
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _list(obj, key):
    rows = obj[key]
    _require(isinstance(rows, list) and all(isinstance(r, dict) for r in rows))
    return rows


def _index(obj, key):
    rows = _list(obj, key)
    for row in rows:
        _require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", row["id"]))
    by_id = {row["id"]: row for row in rows}
    _require(len(by_id) == len(rows))
    return by_id


def _scenario(s):
    _texts(s, "name wifiMode profile offered direction")
    _require(s["ofdma"] in ("on", "off", "unknown"))
    for group in ("A", "B"):
        _integer(s["channel" + group], 1, 233)
        _require(s["load" + group] in ("loaded", "idle", "off"))


def _settings(e):
    _texts(e, "name hypothesis criteria layout background headroom seed")
    _require(e["mode"] in ("standard", "ofdma", "wifi") and e["band"] in ("5", "2.4"))
    _require(e["order"] in ("counterbalanced", "shuffled") and type(e["simulated"]) is bool)
    _integer(e["repetitions"], 1, 100)
    _integer(e["warmup"], 0, 86400)
    _integer(e["duration"], 1, 86400)
    _require(e["wiredMbps"] is None or _number(e["wiredMbps"]) and e["wiredMbps"] > 0)
    aps = _index(e, "aps")
    _require(len(aps) == 2)
    for ap in aps.values():
        _texts(ap, "name model firmware ssid bssid position power")
        _integer(ap["width"], 1, 320)
    clients = _index(e, "clients")
    for client in clients.values():
        _texts(client, "name apId model os position")
    _require({c["apId"] for c in clients.values()} == set(aps))
    return clients


def _measurements(run, clients):
    for key in ("samples", "summaries"):
        seen = set()
        for row in _list(run, key):
            _require(run["status"] == "completed" and row["clientId"] in clients)
            _texts(row, "metric source unit")
            _require(0 < len(row["source"].strip()) <= 256 and _UNITS[row["metric"]] == row["unit"])
            value = row["value"]
            _require(value is None or _number(value) and value >= 0 and (row["unit"] != "%" or value <= 100))
            subject = clients[row["clientId"]]["apId"] if row["metric"] == "utilisation" else row["clientId"]
            identity = (subject, row["metric"])
            if not run["config"]["simulated"]:
                # Match the page, which only ignores the case of A to Z.
                _require(not re.match(r"SIMULATED\b", row["source"].strip(), re.I | re.A))

            start, end, time = row["start"], row["end"], row["time"]
            if key == "samples":
                if time is not None:
                    _require(start is None and end is None)
                    first = last = _timestamp(time)
                else:
                    first, last = _timestamp(start), _timestamp(end)
                    _require(first < last)
                _require(_timestamp(run["start"]) <= first <= last <= _timestamp(run["end"]))
                identity += (row["source"], first, last)
            else:
                _require(time is None and ((start is None and end is None) or
                                           (start == run["start"] and end == run["end"])))
            _require(identity not in seen)
            seen.add(identity)


def _run(run, e, schedule):
    slot = schedule[run["repetitionId"]]
    _require(run["scenarioId"] == slot["scenarioId"] and run["round"] == slot["round"])
    config = run["config"]
    clients = _settings(config)
    _require(all(e[k] == config[k] for k in ("id", "simulated", "criteria", "hypothesis", "band", "mode")))
    _scenario(config["scenario"])
    _require(config["scenario"]["id"] == run["scenarioId"])
    _require(run["status"] in ("warmup", "measuring", "completed", "cancelled", "interrupted", "planned", "recorded"))
    if run["status"] in ("planned", "recorded"):
        _require("flow" in run)
    _require(_number(run["elapsed"]) and run["elapsed"] >= 0)
    _require(_number(run["scanPause"]) and run["scanPause"] >= 0)
    for key in ("startedAt", "start", "end"):
        if run[key] is not None:
            _timestamp(run[key])
    if run["status"] == "completed":
        seconds = (_timestamp(run["end"]) - _timestamp(run["start"])).total_seconds()
        _require(seconds > 0 and abs(seconds - run["elapsed"]) < .002)
    _texts(run, "exclusion evidence")
    for k in ("ofdmaUL", "ofdmaDL"):
        _require(run[k] in ("yes", "no", "unknown"))
        _require(run[k] == "unknown" or run["evidence"].strip())
    for note in _list(run, "notes"):
        _texts(note, "text")
        _timestamp(note["time"])
    for entry in _list(run, "observations"):
        _require(entry["clientId"] in clients)
        _texts(entry, "bssid")
    for row in _list(run, "observer"):
        _require(not e["simulated"])
        _timestamp(row["time"])
        _texts(row, "status")
        for key in ("interface", "band", "bssid"):
            _require(row[key] is None or isinstance(row[key], str))
        _require(row.get("noise") is None or _number(row["noise"]))
        for key in ("channel", "rssi"):
            _require(row[key] is None or _number(row[key]))
    if "quick" in run:
        _require(not e["simulated"])
        for test in _index(run, "quick").values():
            _texts(test, "provider target end")
            _require(test["provider"] == "OpenSpeedTest")
            _route(test["route"])
            for key in ("download", "upload", "latency"):
                if key == "upload" and test[key] is None:
                    _texts(test, "error")
                    _require(test["error"].strip())
                else:
                    _require(_number(test[key]) and test[key] >= 0)
    _measurements(run, clients)


def _probe(probe):
    _texts(probe, "type target limitations")
    samples = _list(probe, "samples")
    for sample in samples:
        _timestamp(sample["time"])
        _require(_number(sample["elapsed"]) and sample["elapsed"] >= 0)
        _require(sample["period"] in ("idle", "test", "transition", "loaded", "recovery"))
        _require(sample["status"] in ("ok", "timeout", "error"))
        rtt = sample["rttMs"]
        _require((_number(rtt) and rtt >= 0) if sample["status"] == "ok" else rtt is None)
    _require(probe["periods"] == iperf_local.periods(samples))


def _route(route):
    _texts(route, "kind")
    _require(isinstance(route["warnings"], list) and all(isinstance(w, str) for w in route["warnings"]))


def _iperf_entry(entry, wired):
    _texts(entry, "source raw clientId status")
    _require(entry["source"] in ("live", "import"))
    if entry["source"] == "live":
        _require(iperf_tool.validate(entry["profile"]) == entry["profile"])
        _require(wired == (entry["profile"]["preset"] == "wired"))
        _texts(entry, "toolVersion reviewedAt")
        _require(isinstance(entry["routes"], dict) and
                 isinstance(entry["routes"].get(entry["profile"]["address"]), dict))
        for route in entry["routes"].values():
            _route(route)
        for key in ("before", "after"):
            if key in entry:
                _route(entry[key])
        target = entry["profile"]["probe"]
        if entry["status"] == "completed":
            _require(bool(target) == ("probe" in entry))
        if "probe" in entry:
            _probe(entry["probe"])
            _require(target and entry["probe"]["target"] == target)
    else:
        _require(entry["status"] == "completed" and
                 not any(k in entry for k in ("probe", "routes", "profile", "arguments", "before", "after")))
    if entry["status"] != "completed":
        _require(entry["status"] in ("running", "interrupted", "stopped", "timeout", "failed")
                 and "result" not in entry)
        return None
    if entry["source"] == "live":
        _require(entry["exitCode"] == 0)
    result = iperf_results.parse(entry["raw"])
    _require(entry["result"] == result)
    _require(not wired or result["protocol"] == "TCP")
    if entry.get("startUtc") is not None:
        _timestamp(entry["startUtc"])
        _require(_number(entry["uncertaintyMs"]) and entry["uncertaintyMs"] >= 0)
        _texts(entry, "clockSource")
        _require(entry["clockSource"].strip())
    return result


def refresh(doc):
    """Recalculate saved iPerf3 figures from their raw output as a file opens.

    A newer parser can read the same output differently, and the figures are
    only summaries. validate() still checks the whole document afterwards.
    Return the number of results that changed.
    """
    count = 0

    def renew(entry):
        nonlocal count
        if entry["status"] != "completed":
            return False
        result = iperf_results.parse(entry["raw"])
        if result == entry["result"]:
            return False
        entry["result"] = result
        count += 1
        return True

    # Leave anything malformed for validate() to refuse.
    with suppress(KeyError, TypeError, AttributeError, ValueError):
        for pin in doc["measurements"]:
            for entry in pin.get("iperf", []):
                if renew(entry):
                    result = entry["result"]
                    summary = next((t for t in pin["tests"] if t.get("attemptId") == entry["id"]), None)
                    summary.update(loss=result["lossPercent"], jitter=result["jitterMs"],
                                   **{d: result["receiverMbps"] if result["direction"] == d else None
                                      for d in ("upload", "download")})
    with suppress(KeyError, TypeError, AttributeError, ValueError):
        for e in doc.get("lab", {}).get("experiments", []):
            for group in e.get("iperf", {}).get("groups", []):
                done = [x for x in group["entries"] if x["status"] == "completed"]
                total = group.get("common") is not None and iperf_results.common(done) == group["common"]
                if any([renew(x) for x in done]) and total:
                    group["common"] = iperf_results.common(done)
    return count


def pin_iperf(measurement):
    """Pin attempts use the same client evidence as Lab. Keep raw logs out of test summaries."""
    try:
        entries = _index(measurement, "iperf")
        tests = {t["attemptId"]: t for t in measurement["tests"] if "attemptId" in t}
        _require(len(tests) == sum("attemptId" in t for t in measurement["tests"]))
        for key, entry in entries.items():
            _require(entry["source"] == "live" and entry["clientId"] == "local")
            result = _iperf_entry(entry, False)
            if result:
                summary = tests.pop(key)
                _require(summary["provider"] == "iPerf3" and summary["target"] == entry["profile"]["address"])
                for direction in ("upload", "download"):
                    _require(summary[direction] == (result["receiverMbps"] if result["direction"] == direction else None))
                _require(summary["loss"] == result["lossPercent"] and summary["jitter"] == result["jitterMs"])
                _require(summary["latency"] == entry.get("probe", {}).get("periods", {}).get("loaded", {}).get("median"))
        _require(not tests)
    except (KeyError, TypeError, OverflowError, AttributeError, ValueError) as exc:
        raise ValueError("Invalid survey iPerf3 evidence.") from exc


def _iperf(e):
    data = e["iperf"]
    _integer(data["version"], 1, 1)
    _require(not e["simulated"])
    if "profile" in data:
        _require(iperf_tool.validate(data["profile"]) == data["profile"])
    codes = set()
    runs = _index(e, "runs")
    for group in _index(data, "groups").values():
        _require(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", group["code"]) and group["code"] not in codes)
        codes.add(group["code"])
        config = group["config"]
        if "runId" in group:
            run = runs[group["runId"]]
            _require(not group["wired"] and group["round"] == run["round"] and config == run["config"])
        clients = _settings(config)
        _require(all(e[k] == config[k] for k in ("id", "simulated", "criteria", "hypothesis", "band", "mode")))
        _scenario(config["scenario"])
        _integer(group["round"], 1, config["repetitions"])
        _require(type(group["wired"]) is bool)
        if "planned" in group:
            _require(iperf_tool.validate(group["planned"]) == group["planned"])
        loaded = {ap["id"] for ap, key in zip(config["aps"], ("loadA", "loadB"))
                  if config["scenario"][key] == "loaded"}
        expected = {"wired"} if group["wired"] else {k for k, c in clients.items() if c["apId"] in loaded}
        complete = {}
        cookies = set()
        for entry in _list(group, "entries"):
            result = _iperf_entry(entry, group["wired"])
            client = entry["clientId"]
            _require(client in expected)
            if result is None:
                continue
            _require(client not in complete)
            if result["cookie"]:
                _require(result["cookie"] not in cookies)
                cookies.add(result["cookie"])
            complete[client] = entry
        common = group.get("common")
        if common is not None:
            _require(isinstance(common, dict))
            if len(complete) == len(expected) and len(expected) > 1:
                _require(common == iperf_results.common(list(complete.values())))
            else:
                _require(common.get("receiverMbps") is None)


def validate(section, demo, pins=None):
    codes, record_ids, groups = set(), set(), set()
    try:
        _integer(section["version"], 1, 1)
        for e in _index(section, "experiments").values():
            _settings(e)
            _require(not demo or e["simulated"])
            if "iperf" in e:
                _iperf(e)
            scenarios = _index(e, "scenarios")
            _require(e["baselineId"] in scenarios)
            for s in scenarios.values():
                _scenario(s)
            schedule = _index(e, "schedule")
            pairs = set()
            for slot in schedule.values():
                _require(slot["scenarioId"] in scenarios)
                _integer(slot["round"], 1, e["repetitions"])
                pairs.add((slot["scenarioId"], slot["round"]))
            _require(len(pairs) == len(schedule) == len(scenarios) * e["repetitions"])
            for run in _index(e, "runs").values():
                _run(run, e, schedule)
                if "flow" in run:
                    flow.attachment(run, codes, record_ids, groups, pins)
    except (KeyError, TypeError, OverflowError, AttributeError, ValueError) as exc:
        raise ValueError("Invalid or incompatible Beacon Lab data.") from exc
