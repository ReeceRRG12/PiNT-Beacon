"""Portable iPerf3 JSON decoding and multi-station interval matching.

ESnet src/iperf_api.c emits interval SUMs from the reporting endpoint.
The final sum_sent and sum_received names denote roles even when their
TCP 'sender' flags both describe the local endpoint.
"""
from datetime import datetime, timedelta
import json
import math
import re


def _require(ok, message="Incomplete or invalid iPerf3 measurement."):
    if not ok:
        raise ValueError(message)


def _number(value):
    _require(type(value) in (int, float) and math.isfinite(value) and value >= 0)
    return value


def _flag(value):
    _require(type(value) in (int, bool) and value in (0, 1))
    return bool(value)


def _object(pairs):
    obj = {}
    for key, value in pairs:
        # iPerf3 repeats target_bitrate in server output. A refused test can
        # hold two errors, and the first is the reason.
        same = key not in obj or type(obj[key]) is type(value) and obj[key] == value
        _require(same or key == "error", "Ambiguous JSON with duplicate fields.")
        obj.setdefault(key, value)
    return obj


def _invalid_constant(value):
    raise ValueError("Invalid iPerf3 JSON number.")


def _decode(raw):
    """Accept one final document or a complete, ordered --json-stream run."""
    raw = raw.lstrip("\ufeff")
    try:
        obj = json.loads(raw, object_pairs_hook=_object, parse_constant=_invalid_constant)
    except json.JSONDecodeError:
        obj = None
    if isinstance(obj, dict) and "event" not in obj:
        return obj

    doc = {"intervals": []}
    for line in raw.splitlines():
        if not line.strip():
            continue
        event = json.loads(line, object_pairs_hook=_object, parse_constant=_invalid_constant)
        kind, data = event["event"], event["data"]
        if kind == "error":
            return {"error": data}
        _require("end" not in doc)
        if kind == "start":
            _require("start" not in doc)
            doc["start"] = data
        elif kind == "interval" and "start" in doc:
            doc["intervals"].append(data)
        elif kind == "end" and "start" in doc:
            doc["end"] = data
        else:
            _require(kind in ("server_output_text", "server_output_json") and "start" in doc)
    _require("end" in doc, "Missing iPerf3 end event. The output may be interrupted.")
    return doc


def _rate(row):
    if "bits_per_second" in row:
        return _number(row["bits_per_second"]) / 1_000_000
    if "bytes" in row and row.get("seconds"):
        megabits = _number(row["bytes"]) * 8e-6
        return _number(megabits / _number(row["seconds"]))
    return None


def _loss(data, final):
    """iPerf3 counts gaps between arrivals, so it knows nothing if none arrived."""
    packets, lost, percent = (data.get(k) for k in ("packets", "lost_packets", "lost_percent"))
    if packets == 0:
        return None
    if percent in (None, -1):
        if not packets or lost in (None, -1):
            return None
        percent = lost * 100 / packets
    _require(type(percent) in (int, float) and math.isfinite(percent) and percent <= 100)
    # A late datagram is counted as lost, then credited back. That can take the
    # next figure below zero. One interval can't say which it belongs to.
    if percent < 0:
        return 0 if final else None
    return percent


def _metrics(protocol, sent, received, final=False):
    row = dict(senderMbps=_rate(sent), receiverMbps=_rate(received),
               retransmits=None, lossPercent=None, jitterMs=None)
    if protocol == "TCP":
        if sent.get("retransmits") not in (None, -1):
            count = _number(sent["retransmits"])
            _require(count == int(count))
            row["retransmits"] = int(count)
    else:
        row["lossPercent"] = _loss(received, final)
        if received.get("jitter_ms") is not None and received.get("packets") != 0:
            row["jitterMs"] = _number(received["jitter_ms"])
    return row


def _undelivered(sent, received):
    """Datagrams sent after the last one to arrive. No later arrival shows the gap.

    Sequence numbers give both counts. Allow half a second in flight at the end.
    """
    planned, reached = sent.get("packets"), received.get("packets")
    if type(planned) is not int or type(reached) is not int or not sent.get("seconds"):
        return 0
    missing = planned - reached
    return missing if missing > max(2, planned / _number(sent["seconds"]) / 2) else 0


def _intervals(items, protocol, sender, streams):
    _require(isinstance(items, list))
    rows = []
    for item in items:
        parts = item.get("streams", [])
        _require(isinstance(parts, list))
        # Prefer exactly one SUM. A single unaggregated stream is equivalent.
        total = item.get("sum")
        if total is None:
            _require(streams == len(parts) == 1, "Missing iPerf3 interval SUM.")
            total = parts[0]
        if any(_flag(r.get("omitted", False)) for r in [total, *parts]):
            continue
        start, end = _number(total["start"]), _number(total["end"])
        # The end of -O can restart the clock inside an interval. Its times then
        # disagree with its length, and part of it is warm-up.
        seconds = total.get("seconds")
        if seconds is not None and abs(end - start - _number(seconds)) > .1 * seconds:
            continue
        _require(start < end and (not rows or start >= rows[-1]["end"]))
        sending = _flag(total.get("sender", sender))
        _require(sending == sender, "Inconsistent iPerf3 interval sender and direction.")
        metrics = _metrics(protocol, total if sending else {}, {} if sending else total)
        _require(metrics["senderMbps" if sending else "receiverMbps"] is not None)
        rows.append(dict(start=start, end=end, **metrics))
    return rows


def _parse(doc):
    if "error" in doc:
        raise ValueError("iPerf3 reported an error. " + str(doc["error"])[:300])
    start, end = doc["start"], doc["end"]
    version = start["version"]
    release = re.match(r"^iperf3?\s+3\.(\d+)", version, re.I)
    _require(release, "Use iPerf3 JSON. iPerf2 is incompatible.")
    test = start["test_start"]
    protocol = test["protocol"]
    _require(protocol in ("TCP", "UDP") and not _flag(test.get("bidir", 0)),
             "Choose a one-way TCP or UDP iPerf3 run.")
    reverse = _flag(test["reverse"])
    streams = test["num_streams"]
    _require(type(streams) is int and streams > 0)
    duration, omit = _number(test["duration"]), _number(test.get("omit", 0))
    server = "accepted_connection" in start
    sender = reverse if server else not reverse
    rows = _intervals(doc.get("intervals", []), protocol, sender, streams)
    sent, received = end.get("sum_sent", {}), end.get("sum_received", {})
    # Older server JSON can contain zero placeholders for the remote endpoint.
    if server and not sender and not _rate(sent):
        sent = {}
    if server and sender and not _rate(received) and not received.get("lost_percent"):
        raise ValueError("No verified receiver summary. For downloads choose the client JSON.")
    if protocol == "UDP" and not received and "sum" in end:
        # Older UDP SUM combines sent bytes with receiver loss and jitter.
        # Its bitrate cannot establish delivered goodput.
        legacy = end["sum"]
        received = {k: legacy[k] for k in ("lost_percent", "jitter_ms", "lost_packets", "packets")
                    if k in legacy}
    undelivered = _undelivered(sent, received) if protocol == "UDP" else 0
    unknown = undelivered > 0
    if protocol == "UDP" and not server and not reverse:
        # Before 3.14, servers didn't separate warm-up losses. A newer client
        # handles that in its text output, but its JSON gives a wrong figure.
        lost = received.get("lost_packets") or 0
        if omit:
            # It includes the warm-up, with one too many losses in each affected
            # stream. That can pass 100%.
            streamed = sum(s["udp"].get("lost_packets") or 0 for s in end.get("streams", []) if "udp" in s)
            unknown |= lost > 0 and (streamed > lost or int(release[1]) < 14)
        elif not lost and test.get("blksize") and received.get("bytes") is not None:
            # It is always zero. The bytes show how many datagrams arrived.
            arrived = _number(received["bytes"]) / _number(test["blksize"])
            unknown |= (received.get("packets") or 0) - arrived > 2
    if unknown:
        received = {k: v for k, v in received.items() if k not in ("lost_packets", "lost_percent")}
    metrics = _metrics(protocol, sent, received, True)
    _require(metrics["receiverMbps"] is not None or protocol == "UDP" and (
                 received.get("packets") is not None or metrics["lossPercent"] is not None
                 or metrics["jitterMs"] is not None),
             "Missing final iPerf3 receiver summary. Check for an interrupted run.")
    seconds = received.get("seconds", received.get("end"))
    if seconds is not None:
        _require(_number(seconds) > 0)
    elif rows and not sender:
        seconds = rows[-1]["end"]

    # ESnet resets the measurement origin after -O. Only shift a continuous
    # clock when both the warm-up boundary and final duration corroborate it.
    if (rows and omit and seconds and abs(rows[0]["start"] - omit) < .001
            and abs(rows[-1]["end"] - omit - seconds) < .001):
        for row in rows:
            row["start"] = max(0, row["start"] - omit)
            row["end"] -= omit

    # The control connection timestamp predates the measured window.
    stamp = start.get("timestamp", {})
    timestamp = stamp.get("timesecs")
    if "timemillisecs" in stamp:
        timestamp = _number(stamp["timemillisecs"]) / 1000
    if timestamp is not None:
        _number(timestamp)
    endpoint = start.get("connecting_to", {})
    host, port = endpoint.get("host"), endpoint.get("port")
    cookie = start.get("cookie")
    _require(host is None or isinstance(host, str))
    _require(cookie is None or isinstance(cookie, str))
    _require(port is None or type(port) is int and 1 <= port <= 65535)
    for key in ("target_bitrate", "blksize"):
        if key in test:
            _number(test[key])
    result = dict(version=version, protocol=protocol, direction="download" if reverse else "upload",
                  streams=streams, duration=duration, omit=omit, measuredSeconds=seconds,
                  timestamp=timestamp, host=host, port=port, cookie=cookie,
                  targetBps=test.get("target_bitrate"), blockSize=test.get("blksize"),
                  intervals=rows, **metrics)
    if undelivered:
        result.update(undelivered=undelivered, sentPackets=sent["packets"])
    return result


def parse(raw):
    """Decode complete JSON. Callers retain raw output on any failure."""
    try:
        result = _parse(_decode(raw))
        json.dumps(result, ensure_ascii=False).encode()  # Half a character could never be saved.
        return result
    except (json.JSONDecodeError, RecursionError, KeyError, AttributeError, TypeError,
            OverflowError, ZeroDivisionError, UnicodeEncodeError) as exc:
        raise ValueError("Malformed or truncated iPerf3 JSON. Check the file and tool version.") from exc


# Compare times in integer microseconds and match reported interval boundaries
# at Lab's millisecond resolution. Never infer a start from connection metadata.
_EPOCH = datetime(1970, 1, 1)
_US = timedelta(microseconds=1)


def _utc(micros):
    return (_EPOCH + _US * micros).isoformat(timespec="microseconds") + "Z"


def _station(entry):
    start, uncertainty = entry.get("startUtc"), entry.get("uncertaintyMs")
    _require(isinstance(start, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", start)
             and uncertainty is not None, "Supply a verified measured UTC start and clock uncertainty for each client.")
    origin = (datetime.fromisoformat(start[:-1]) - _EPOCH) // _US
    error = math.ceil(_number(uncertainty) * 1000)
    result = entry["result"]
    _require(result["measuredSeconds"], "Missing actual measurement duration.")
    finish = origin + round(_number(result["measuredSeconds"]) * 1e6)
    intervals = {}
    last = 0
    for row in result["intervals"]:
        a, b = _number(row["start"]), _number(row["end"])
        _require(last <= a < b, "Overlapping or invalid intervals.")
        last = b
        if row["receiverMbps"] is None:
            continue
        a, b = origin + round(a * 1e6), origin + round(b * 1e6)
        key = ((a + 500) // 1000, (b + 500) // 1000)
        if key[0] < key[1]:
            intervals[key] = (a, b, error, _number(row["receiverMbps"]))
    return origin + error, finish - error, intervals


def _aligned(group, first, last):
    """Guard against uncertainty hiding skew, even for identical UTC labels."""
    shortest = min(b - a for a, b, _, _ in group)
    for edge in (0, 1):
        earliest = min(row[edge] - row[2] for row in group)
        latest = max(row[edge] + row[2] for row in group)
        if earliest < first or latest > last or 100 * (latest - earliest) > shortest:
            return False
    return True


def common(entries):
    """Find the longest contiguous block of complete matched receiver intervals.

    startUtc is the independently corrected UTC instant at measured zero, after
    any -O. uncertaintyMs bounds both clock and start identification error.
    No clipping, pro-rating, sender substitution or averaging across gaps.
    """
    out = dict(receiverMbps=None, startUtc=None, endUtc=None, seconds=None,
               overlapStartUtc=None, overlapEndUtc=None, overlapSeconds=None,
               count=0, reason="")
    try:
        _require(len(entries) >= 2, "Select at least two clients.")
        _require(len({e["clientId"] for e in entries}) == len(entries), "Duplicate client assignment.")
        _require(len({(e["result"]["protocol"], e["result"]["direction"]) for e in entries}) == 1,
                 "Protocol or direction differs between clients.")
        starts, ends, stations = zip(*map(_station, entries))
        first, last = max(starts), min(ends)
        _require(first < last, "No guaranteed overlap after allowing for clock uncertainty.")
        out.update(overlapStartUtc=_utc(first), overlapEndUtc=_utc(last), overlapSeconds=(last - first) / 1e6)
        _require(all(stations), "Each client needs receiver intervals. Use reverse clients or upload receiver JSON.")
        matches = set(stations[0]).intersection(*stations[1:])
        best, current = [], []
        for key in sorted(matches):
            if not _aligned([station[key] for station in stations], first, last):
                continue
            if not current or current[-1][1] != key[0] or any(
                    station[current[-1]][1] != station[key][0] for station in stations):
                current = []
            current.append(key)
            if not best or key[1] - current[0][0] > best[-1][1] - best[0][0]:
                best = current
        _require(best, "No complete receiver intervals align within the clock uncertainty limit.")
        total = 0
        for station in stations:
            rows = [station[key] for key in best]
            total += sum((b - a) * mbps for a, b, _, mbps in rows) / sum(b - a for a, b, _, _ in rows)
        begin, end = best[0][0], best[-1][1]
        out.update(receiverMbps=_number(total), startUtc=_utc(begin * 1000), endUtc=_utc(end * 1000),
                   seconds=(end - begin) / 1000, count=len(best))
    except ValueError as exc:
        out["reason"] = str(exc)
    except (KeyError, AttributeError, TypeError, OverflowError, ZeroDivisionError):
        out["reason"] = "Invalid measurement data or UTC clock evidence."
    return out
