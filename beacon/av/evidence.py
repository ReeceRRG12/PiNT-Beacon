"""AV-specific checks over one stream of iPerf3 UDP evidence. Never substitute sender for receiver."""

import math

from .plan import CRITERIA, SUPERVISION, TRANSPORT


def blank(phase, rate, duration):
    return dict(
        phase=phase,
        requested_mbps=rate,
        duration_s=duration,
        observed_s=0,
        sender_mbps=None,
        receiver_mbps=None,
        loss_percent=None,
        lost_packets=None,
        jitter_ms=None,
        worst_interval=None,
        status="inconclusive",
        reason="",
    )


def _worst(rows):
    if not rows:
        return None

    def rank(row):
        # Nothing is worse than no packets, and there is no loss or jitter to rank.
        # A healthy run can still close with an empty fragment under 50 ms.
        if not row["bytes"]:
            return 1 if row["seconds"] >= 0.05 else -1, 0, 0, 0
        return 0, row.get("loss_percent", -1), row.get("jitter_ms", -1), -row["mbps"]

    row = max(rows, key=rank)
    seen = row if row["bytes"] else {}
    return dict(
        start_s=row["start"],
        end_s=row["end"],
        receiver_mbps=row["mbps"],
        lost_packets=seen.get("lost_packets"),
        loss_percent=seen.get("loss_percent"),
        jitter_ms=seen.get("jitter_ms"),
    )


class LossGuard:
    """Feed each receiver interval at the receiver, without waiting for final JSON."""

    def __init__(self):
        self.streak = 0
        self.rows = []

    def observe(self, row):
        if row["role"] != "receiver" or row["omitted"]:
            raise ValueError("Expected an active receiver interval.")
        previous = self.rows[-1]["end"] if self.rows else 0
        if abs(row["start"] - previous) > 0.001 or row["seconds"] > 1.05:
            raise ValueError("A receiver observation arrived out of sequence.")
        if row["bytes"] and not _complete(row):
            raise ValueError("Receiver feedback is missing loss or jitter evidence.")
        self.rows.append(row)
        bad = not row["bytes"] or row["loss_percent"] >= CRITERIA["stop_loss_percent"]
        self.streak = self.streak + 1 if bad else 0
        return self.streak >= CRITERIA["stop_consecutive_intervals"]

    @property
    def worst(self):
        return _worst(self.rows)


def _complete(row, sent=None):
    # iPerf3 3.22.2 uses sender packets as the denominator of the end
    # summary, and the receiver's own count for each receiver interval.
    return (
        row.get("packets", 0) > 0
        and "jitter_ms" in row
        and "lost_packets" in row
        and "loss_percent" in row
        and math.isclose(
            row["loss_percent"],
            100 * row["lost_packets"] / (sent or row["packets"]),
            abs_tol=0.00001,
        )
    )


def _verdict(rate, duration, sender, receiver, rows):
    if sender["mbps"] < rate * CRITERIA["min_sender_percent"] / 100:
        return "inconclusive", "Sender did not achieve 99% of the requested rate."
    if any(abs(r["seconds"] - duration) > 0.05 for r in (sender, receiver)):
        return "inconclusive", "Incomplete or mistimed measurement."
    if not rows or not _complete(receiver, sender.get("packets")):
        return "inconclusive", "Missing receiver intervals or diagnostics."
    cursor = 0
    for row in rows:
        if (
            not _complete(row)
            or row["bytes"] % TRANSPORT["payload_bytes"]
            or abs(row["start"] - cursor) > 0.001
            or row["seconds"] > 1.05
            or (row is not rows[-1] and row["seconds"] < 0.95)
        ):
            return "inconclusive", "Missing or inconsistent one-second receiver data."
        cursor = row["end"]
    if abs(cursor - duration) > 0.05:
        return "inconclusive", "Receiver intervals do not cover the test."
    if sum(row["bytes"] for row in rows) != receiver["bytes"]:
        return "inconclusive", "Receiver byte totals disagree."
    if (
        not sender.get("packets")
        or sender["bytes"] != sender["packets"] * TRANSPORT["payload_bytes"]
        or receiver["packets"] > sender["packets"]
        or receiver["bytes"] > sender["bytes"]
    ):
        return "inconclusive", "Inconsistent sender and receiver totals."
    points = [receiver, *rows]
    loss = max(r["loss_percent"] for r in points)
    jitter = max(r["jitter_ms"] for r in points)
    if receiver["mbps"] < rate * CRITERIA["min_receiver_percent"] / 100:
        return "failed", "Receiver below 99% of the requested rate."
    # A server can emit one last sub-50 ms fragment while TEST_END is in
    # flight. Check the full second both with and without the fragment. Its
    # loss and jitter remain independent observations, even for one packet.
    minimum = rate * CRITERIA["min_interval_percent"] / 100
    tail = (
        rows[-1]
        if rows[-1]["start"] >= duration - 0.05 and rows[-1]["seconds"] < 0.05
        else None
    )
    if any(r["mbps"] < minimum for r in rows if r is not tail):
        return "failed", "A receiver interval fell below 95% of the requested rate."
    if tail:
        last = rows[-2]
        combined = (
            (last["bytes"] + tail["bytes"])
            * 8
            / (last["seconds"] + tail["seconds"])
            / 1_000_000
        )
        if combined < minimum:
            return "failed", "Final receiver interval including its tail fell below 95%."
    if loss > CRITERIA["repeat_below_or_equal_loss_percent"]:
        return "failed", "Receiver loss exceeded 0.1%."
    if jitter > CRITERIA["repeat_up_to_jitter_ms"]:
        return "failed", "Receiver jitter exceeded 2 ms."
    if any(r["lost_packets"] > CRITERIA["max_lost_packets"] for r in points):
        return "borderline", "Packet loss in the receiver evidence."
    if jitter > CRITERIA["max_jitter_ms"]:
        return "borderline", "Receiver jitter exceeded 1 ms."
    size = TRANSPORT["payload_bytes"]
    if (
        receiver["bytes"] != receiver["packets"] * size
        or sum(r["packets"] for r in rows) != receiver["packets"]
    ):
        return "inconclusive", "Inconsistent receiver counters despite zero reported loss."
    extra = sender["packets"] - receiver["packets"]
    if extra:
        # With -R the remote sender can run until it receives TEST_END.
        # Score only a full receiver window. Never credit unobserved packets.
        delta = sender["seconds"] - receiver["seconds"]
        if (
            sender["direction"] == "download"
            and min(cursor, receiver["seconds"]) >= duration
            and 0 < delta * 1000 <= SUPERVISION["max_download_tail_ms"]
            and extra <= math.ceil(delta * rate * 1_000_000 / (8 * size))
        ):
            return "clean", (
                f"Zero loss in the full receiver window. Sender ran {delta * 1000:.3f} ms longer. "
                f"{extra} extra sender packets have no receiver evidence."
            )
        return "inconclusive", "Unexplained delivery discrepancy despite zero reported loss."
    return "clean", "All receiver checks passed."


def check_start(start, direction, rate, duration, server=False):
    test = start["test_start"]
    expected = dict(protocol="UDP", num_streams=1, blksize=TRANSPORT["payload_bytes"],
                    duration=duration, target_bitrate=rate * 1_000_000, omit=0,
                    reverse=int(direction == "download"))
    if (("accepted_connection" in start) != server or any(test.get(k) for k in ("bidir", "bytes", "blocks"))
            or test.get("interval", 1) != 1
            or any(test.get(k) != v or type(test[k]) is bool for k, v in expected.items())):
        raise ValueError("iPerf3 metadata differs from the approved UDP plan.")


def _number(n, count=False):
    if type(n) not in (int, float) or not 0 <= n < 2**53 or count and int(n) != n:
        raise ValueError("Invalid UDP counter or time.")
    return n


def _metric(raw, sender=False):
    if raw["sender"] is not sender:
        raise ValueError("Incorrect measurement role.")
    seconds, size = _number(raw["seconds"]), _number(raw["bytes"], True)
    if not 1e-9 <= seconds <= 31:
        raise ValueError("Invalid measurement duration.")
    row = dict(seconds=seconds, bytes=size, packets=_number(raw["packets"], True),
               mbps=size * 8 / seconds / 1_000_000)
    if not sender:
        if row["packets"]:
            row.update(lost_packets=_number(raw["lost_packets"], True),
                       jitter_ms=_number(raw["jitter_ms"]),
                       loss_percent=_number(raw["lost_percent"]))
            if row["lost_packets"] > row["packets"] or row["loss_percent"] > 100:
                raise ValueError("Contradictory receiver loss counters.")
        elif size:
            raise ValueError("Missing UDP packet count.")
    return row


def interval(item):
    raw = item["sum"]
    row = _metric(raw)
    start, end = _number(raw["start"]), _number(raw["end"])
    if (end <= start or abs(end - start - row["seconds"]) > 0.001
            or raw.get("omitted") is not False):
        raise ValueError("Invalid receiver interval.")
    return dict(row, start=start, end=end, role="receiver", omitted=False)


def assess(data, direction, phase, rate, duration):
    """Read both client summaries. On upload only a matched server can supply intervals."""
    result = blank(phase, rate, duration)
    result["observed_s"] = duration
    guard = LossGuard()
    try:
        start, end = data["start"], data["end"]
        check_start(start, direction, rate, duration)
        sender = dict(_metric(end["sum_sent"], True), direction=direction)
        result["sender_mbps"] = sender["mbps"]
        peer = data
        if direction == "upload":
            peer = data["server_output_json"]
            check_start(peer["start"], direction, rate, duration, server=True)
            if not start.get("cookie") or start["cookie"] != peer["start"].get("cookie"):
                raise ValueError("Unmatched receiver report.")
        if data.get("error") or peer.get("error") or len(peer["intervals"]) > duration + 1:
            raise ValueError("Invalid iPerf3 capture.")
        for item in peer["intervals"]:
            if guard.observe(interval(item)):
                result.update(status="stopped", reason="Sustained receiver loss or no delivery.",
                              observed_s=min(duration, guard.rows[-1]["end"]))
                return result
        receiver = _metric(end["sum_received"])
        result["receiver_mbps"] = receiver["mbps"]
        for field in ("loss_percent", "lost_packets", "jitter_ms"):
            result[field] = receiver.get(field)
        result["status"], result["reason"] = _verdict(rate, duration, sender, receiver, guard.rows)
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        result["reason"] = f"Unusable UDP evidence. {exc}"
    finally:
        result["worst_interval"] = guard.worst
    return result
