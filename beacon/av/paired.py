"""Client half of PiNT Flow 0.6.7 pint.av.control/1 (ReeceRRG12, MIT).

Only exchange a matching plan and measurement events. No command comes from
the peer. Beacon separately owns route sampling, cancellation and its child.
"""
from dataclasses import asdict, dataclass
import json
import queue
import threading
import time

from flow.metrics import Stream

from .. import iperf
from . import pairing
from .evidence import LossGuard, assess
from .plan import CATALOGUE, CRITERIA, SEQUENCE, SUPERVISION, TRANSPORT


@dataclass(frozen=True)
class Link:
    local_ip: str
    peer_ip: str
    port: int
    control_port: int

    def opposite(self):
        return Link(self.peer_ip, self.local_ip, self.port, self.control_port)


class Halt(ValueError):
    def __init__(self, status, reason):
        self.status = status
        super().__init__(reason)


class Evidence:
    """Each operator checks both starts and independently scores the receiver's stream."""

    def __init__(self, settings, client_link, phase, rate, duration):
        self.direction = settings.iperf_direction
        self.receiver_is_peer = self.direction == "upload"
        self.peer_sum = "sum_received" if self.receiver_is_peer else "sum_sent"
        self.link = client_link
        self.phase, self.rate, self.duration = phase, rate, duration
        self.feeds = {False: Stream(self.direction), True: Stream(self.direction)}
        self.guard = LossGuard()
        self.intervals = []

    def _start(self, data, peer):
        link = self.link.opposite() if peer else self.link
        (connected,) = data["connected"]
        if (
            connected["local_host"] != link.local_ip
            or connected["remote_host"] != link.peer_ip
            or connected["local_port" if peer else "remote_port"] != link.port
            or ("accepted_connection" in data) != peer
            or (peer and data["accepted_connection"]["host"] != link.peer_ip)
        ):
            raise ValueError("iPerf3 did not use the approved endpoints.")
        test = data["test_start"]
        expected = dict(
            protocol="UDP",
            num_streams=1,
            blksize=TRANSPORT["payload_bytes"],
            duration=self.duration,
            target_bitrate=self.rate * 1_000_000,
            omit=0,
            reverse=int(self.direction == "download"),
        )
        if (
            any(test.get(k) != v for k, v in expected.items())
            or any(test.get(k, 0) for k in ("bidir", "bytes", "blocks"))
            or test.get("interval", 1) != 1
        ):
            raise ValueError("iPerf3 started outside the approved AV plan.")
        cookie = data["cookie"]
        other = self.feeds[not peer].start
        port = connected["remote_port" if peer else "local_port"]
        if (
            type(port) is not int
            or not 1 <= port <= 65535
            or (
                other and other["connected"][0]["local_port" if peer else "remote_port"] != port
            )
        ):
            raise ValueError("The peer is supervising a different UDP connection.")
        if (
            not isinstance(cookie, str)
            or not 1 <= len(cookie) <= 128
            or (other and other["cookie"] != cookie)
        ):
            raise ValueError("The peer is supervising a different iPerf3 test.")
        # Never forward host descriptions, system information or arbitrary engine text.
        start = {
            "cookie": cookie,
            "test_start": expected,
            "connected": [
                {
                    k: connected[k]
                    for k in ("local_host", "remote_host", "local_port", "remote_port")
                }
            ],
        }
        if peer:
            start["accepted_connection"] = {"host": link.peer_ip}
        return start

    def feed(self, packet, peer):
        """Return only the evidence needed by the opposite supervisor."""
        name, data = packet["event"], packet["data"]
        stream = self.feeds[peer]
        if name == "start":
            data = self._start(data, peer)
        elif name == "interval":
            if data["sum"].get("sender") is not (peer != self.receiver_is_peer):
                raise ValueError("Unexpected iPerf3 interval role.")
            data = {"sum": data["sum"]}
        elif name == "end":
            if not isinstance(data, dict):
                raise ValueError("Invalid iPerf3 end event.")
            if peer == self.receiver_is_peer and (
                not self.guard.rows or self.guard.rows[-1]["end"] < self.duration - 0.05
            ):
                raise ValueError("Receiver ended without full interval coverage.")
            if peer != self.receiver_is_peer and (
                not stream.intervals or stream.intervals[-1]["end"] < self.duration - 0.05
            ):
                raise ValueError("Sender ended without full pacing evidence.")
            # The peer reports only its own counters. The client has both summaries.
            fields = (self.peer_sum,) if peer else ("sum_sent", "sum_received")
            data = {key: data[key] for key in fields if key in data}
        else:
            raise ValueError("iPerf3 reported an error or an unexpected event.")
        event = {"event": name, "data": data}
        # Flow 0.4 predates the duplicate final interval check in the v1 kit.
        if name == "interval" and stream.end is None and getattr(stream, "_av_last", None) == data:
            return None
        rows = stream.feed(json.dumps(event, allow_nan=False))
        if name == "interval":
            stream._av_last = data
            if not rows:
                return None
            if len(stream.intervals) > self.duration + 2:
                raise ValueError("Too many iPerf3 intervals.")
            if peer != self.receiver_is_peer:
                row = rows[0]
                previous = stream.intervals[-2]["end"] if len(stream.intervals) > 1 else 0
                if (
                    row["omitted"]
                    or abs(previous - row["start"]) > 0.001
                    or row["seconds"] > 1.05
                    or (row["seconds"] < 0.95 and row["start"] < self.duration - 0.05)
                ):
                    raise ValueError("Missing or inconsistent sender pacing evidence.")
                # One datagram of rounding plus a small pacing tolerance. The
                # requested and negotiated rate always stays at the exact cap.
                budget = self.rate * 1_000_000 * row["seconds"] / 8
                allowance = budget * SUPERVISION["sender_tolerance_percent"] / 100
                if row["seconds"] >= 0.95 and row["bytes"] > (
                    budget + allowance + TRANSPORT["payload_bytes"]
                ):
                    raise Halt("stopped", "Sender exceeded the approved pacing allowance.")
                return event
            self.intervals.append(data)
            if self.guard.observe(rows[0]):
                raise Halt("stopped", "Sustained receiver loss or no delivery.")
        return event

    def complete(self, peer):
        feed = self.feeds[peer]
        if not feed.start or feed.end is None:
            raise ValueError("iPerf3 exited without a complete report.")

    def result(self):
        self.complete(False)
        self.complete(True)
        client = self.feeds[False]
        raw = dict(start=client.start, end=client.end, intervals=[])
        if self.receiver_is_peer:
            raw["server_output_json"] = dict(
                start=self.feeds[True].start, intervals=self.intervals
            )
        else:
            raw["intervals"] = self.intervals
        trial = assess(raw, self.direction, self.phase, self.rate, self.duration)
        if trial["sender_mbps"] is None or trial["status"] == "inconclusive":
            return trial
        local = self.feeds[True].end.get(self.peer_sum)
        exchanged = client.end[self.peer_sum]
        if not isinstance(local, dict) or any(
            local.get(key) != exchanged[key] for key in ("bytes", "packets", "sender")
        ):
            return trial | dict(status="inconclusive", reason="The peer's final counters disagree.")

        # iPerf3 can finish a UDP write between sampling and resetting interval
        # bytes. Flow 0.6.7 bounds that gap across the trial, independently of
        # receiver delivery and any extra sender time at the end of a download.
        sender = self.feeds[not self.receiver_is_peer]
        sampled = sum(row["bytes"] for row in sender.intervals)
        sent = client.end["sum_sent"]["bytes"]
        size = TRANSPORT["payload_bytes"]
        partial = any(row["bytes"] % size for row in sender.intervals)
        if sampled == sent:
            if partial:
                return trial | dict(status="inconclusive", reason="Partial datagram in a sender interval.")
            return trial
        gap = sent - sampled
        scheduled = self.rate * 1_000_000 * self.duration / 8
        if (
            sampled < scheduled * CRITERIA["min_sender_percent"] / 100
            or gap < 0
            or partial
            or gap % size
            or gap > size * len(sender.intervals)
        ):
            return trial | dict(
                status="inconclusive",
                reason=f"Sender totals disagree. Intervals {sampled} B, final {sent} B.",
            )
        trial["reason"] += (
            f" Sender interval samples total {gap} B less than the verified final counter."
        )
        return trial


class Client:
    def __init__(self, session, link, invitation):
        self.session, self.link = session, link
        self.cancel = session.cancel
        self.clock = time.monotonic
        self.step = 0
        self._halted = threading.Lock()
        settings = session.settings
        session.progress = "Joining the approved AV peer…"
        self.channel = pairing.join(link, invitation, session.cancel)
        try:
            if self.channel.address != link.peer_ip:
                raise ValueError("Unexpected peer address.")
            hello = dict(protocol=SUPERVISION["protocol"], settings=asdict(settings),
                         link=asdict(link), rates=settings.rates(), sequence=SEQUENCE["schema"],
                         catalogue=CATALOGUE["schema"], target_mbps=settings.target)
            self._send("plan", hello)
            self.expect("plan", hello, self.clock() + 5)
        except BaseException:
            self.channel.close()
            raise
        self.measurement = dict(client_ip=link.local_ip, peer_ip=link.peer_ip, port=link.port,
                                control_port=link.control_port, started_utc=iperf.now(),
                                supervised_by="peer" if settings.iperf_direction == "upload" else "client")

    def _check(self, deadline):
        if self.cancel.is_set():
            raise Halt("cancelled", "Stopped by operator.")
        if self.clock() >= deadline:
            raise Halt("stopped", "AV safety deadline reached.")

    def _send(self, name, data=None):
        self.channel.send({"step": self.step, "type": name, "data": data}, timeout=0.25)

    def _receive(self):
        try:
            frame = self.channel.receive(0.025, limit=16384)
        except TimeoutError:
            return None
        if type(frame.get("step")) is not int or frame["step"] != self.step:
            raise ValueError("Stale AV control message.")
        if set(frame) != {"step", "type", "data"} or (frame["type"] in ("done", "pulse") and frame["data"] is not None):
            raise ValueError("Unexpected AV control data.")
        if frame["type"] == "halt":
            status = frame["data"]
            if status not in ("cancelled", "inconclusive", "stopped"):
                raise ValueError("Invalid AV stop message.")
            raise Halt(status, "The other operator or supervisor stopped this test.")
        return frame["type"], frame["data"]

    def expect(self, name, data, deadline):
        while True:
            self._check(deadline)
            packet = self._receive()
            if packet is None:
                continue
            if packet[0] != name or json.dumps(
                packet[1], sort_keys=True, allow_nan=False
            ) != json.dumps(data, sort_keys=True, allow_nan=False):
                raise ValueError(
                    "AV plans differ. Check both addresses, ports, locations and settings."
                )
            return

    def arm(self, trial, deadline):
        self.step += 1
        step = [trial[k] for k in ("phase", "requested_mbps", "duration_s")]
        self._check(deadline)
        self._send("arm", step)
        self.expect("ready", step, min(deadline, self.clock() + 5))

    def collect(self, child, trial, record, events, guard, deadline):
        duration = trial["duration_s"]
        evidence = Evidence(self.session.settings, self.link, trial["phase"], trial["requested_mbps"], duration)
        evidence.guard = guard
        started = last_peer = pulse = self.clock()
        feedback = pacing = None
        sent_count = 0
        sender = evidence.feeds[not evidence.receiver_is_peer]
        local_done = remote_done = False
        end_by = min(deadline, started + duration + 5)
        while not (local_done and remote_done):
            self._check(end_by)
            now = self.clock()
            if not remote_done and now - last_peer >= SUPERVISION["heartbeat_timeout_s"]:
                raise ValueError("AV peer heartbeat missing.")
            if not local_done:
                try:
                    line = events.get_nowait()
                except queue.Empty:
                    if now >= pulse:
                        self._send("pulse")
                        pulse = now + SUPERVISION["heartbeat_s"]
                else:
                    if line is None:
                        evidence.complete(False)
                        if child.wait(timeout=.5):
                            raise ValueError("iPerf3 exited unsuccessfully.")
                        local_done = True
                        self._send("done")
                    else:
                        packet = json.loads(line, object_pairs_hook=iperf.results._object,
                                            parse_constant=iperf.results._invalid_constant)
                        try:
                            event = evidence.feed(packet, False)
                        except Halt:
                            if not evidence.receiver_is_peer:
                                self._send("event", {"event": "interval", "data": evidence.intervals[-1]})
                            raise
                        except ValueError:
                            if packet.get("event") == "start":
                                record["flags"].append("socket")
                            raise
                        if event is not None:
                            self._send("event", event)
            if not remote_done:
                message = self._receive()
                if message:
                    last_peer = self.clock()
                    name, data = message
                    if name == "event":
                        try:
                            evidence.feed(data, True)
                        except ValueError:
                            if data.get("event") == "start":
                                record["flags"].append("socket")
                            raise
                    elif name == "done":
                        evidence.complete(True)
                        remote_done = True
                    elif name != "pulse":
                        raise ValueError("Unexpected AV peer message.")
            elif not local_done:
                self.cancel.wait(.025)
            record["socket"] = all(f.start for f in evidence.feeds.values())
            if not record["socket"] and now - started >= 3:
                raise ValueError("Missing verified UDP endpoints.")
            if feedback is None and any(f.start for f in evidence.feeds.values()):
                feedback = pacing = now
                end_by = min(end_by, now + duration + 2)
            if len(sender.intervals) > sent_count:
                sent_count, pacing = len(sender.intervals), now
            if (pacing is not None and now - pacing >= CRITERIA["feedback_timeout_s"]
                    and sender.end is None):
                raise ValueError("Sender pacing feedback missing for two seconds.")
            if guard.rows and min(duration, guard.rows[-1]["end"]) > trial["observed_s"]:
                feedback = now
                trial["observed_s"] = min(duration, guard.rows[-1]["end"])
                self.session.progress = (f"{evidence.phase.title()} · {evidence.rate} Mbps · "
                                         f"{trial['observed_s']:.1f}/{duration} s received")
            if (feedback is not None and now - feedback >= CRITERIA["feedback_timeout_s"]
                    and evidence.feeds[evidence.receiver_is_peer].end is None):
                raise ValueError("Receiver feedback missing for two seconds.")
        self._check(deadline)
        return evidence.result()

    def agree(self, status, deadline):
        self._check(deadline)
        self._send("verdict", status)
        self.expect("verdict", status, deadline)
        self._check(deadline)

    def halt(self, status):
        if not self._halted.acquire(blocking=False):
            return
        try:
            self._send("halt", status)
        except (OSError, ValueError):
            pass
