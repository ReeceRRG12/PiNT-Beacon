"""Exercise the supervised client with in-memory pipes and scripted route and radio readers."""
from dataclasses import asdict
import hashlib
import io
import json
from collections import deque
import threading
import unittest
from unittest.mock import Mock, patch

import app
from beacon.av import fixtures, live, paired, pairing, path, plan, report

CLIENT, PEER = "192.0.2.1", "192.0.2.2"
RADIO = dict(status="connected", interface="en0", ipv4=CLIENT, bssid="02:00:00:00:00:01",
             channel=36, band="5", ssid="Private AP", tx_rate=720, rx_rate=None, rssi=-54, noise=-94)
INVITE = "a" * 64 + "." + "b" * 43
REQUEST = dict(control=5212, source=CLIENT, peer=PEER, port=5201, interface="en0", scenario=None, experimental=True,
               settings=asdict(plan.Settings(local="decoder")), reserve=15, location="Private room")
FLAGS = ("-c -p -P -t -i -R -u -b -l --json-stream --forceflush -4 -B "
         "--connect-timeout --pacing-timer").split()
BINARY = dict(path="/fixture/iperf3", stream=True, flags=FLAGS, version="3.22.2")


class PairingTests(unittest.TestCase):
    """Exercise the actual framing with a byte buffer and fake transport."""
    def test_ticket_only_after_identity_and_source_checks(self):
        link = paired.Link(CLIENT, PEER, 5201, 5212)
        pin = hashlib.sha256(b"fixture").hexdigest()
        token = "b" * 43
        reply = b'{"paired":true}'
        with (patch.object(pairing.socket, "socket") as create,
              patch.object(pairing.ssl, "SSLContext") as context,
              patch.object(pairing, "require_live") as check):
            sock = create.return_value
            sock.connect_ex.return_value = 0
            sock.getsockname.return_value = CLIENT, 50000
            tls = context.return_value.wrap_socket.return_value
            tls.getpeercert.return_value = b"fixture"
            tls.getpeername.return_value = PEER, 5212
            tls.fileno.return_value = 1
            tls.recv.return_value = len(reply).to_bytes(4, "big") + reply
            tls.send.side_effect = len
            with self.assertRaises(ValueError):
                pairing.join(link, INVITE, threading.Event())
            tls.send.assert_not_called()
            channel = pairing.join(link, pin + "." + token, threading.Event())
            self.assertEqual(check.call_count, 2)
            sock.bind.assert_called_with((CLIENT, 0))
            sock.connect_ex.assert_called_with((PEER, 5212))
            raw = bytes(tls.send.call_args.args[0])
            self.assertEqual(int.from_bytes(raw[:4], "big"), len(raw[4:]))
            self.assertEqual(json.loads(raw[4:]), {"ticket": token})
            channel.close()

    def test_stop_interrupts_connection_wait(self):
        cancel = threading.Event()
        sock = Mock()
        sock.connect_ex.return_value = pairing.errno.EINPROGRESS
        def interrupt(*args):
            cancel.set()
            return [], [], []
        with patch.object(pairing.select, "select", side_effect=interrupt):
            with self.assertRaisesRegex(ValueError, "cancelled"):
                pairing._bound_connect(sock, CLIENT, (PEER, 5212), cancel, pairing.monotonic() + 1)
        sock.getsockopt.assert_not_called()


class MemoryPeer:
    """A scripted remote peer. No TLS, process, listener or real invitation."""
    address = PEER

    def __init__(self, case):
        self.case = case
        self.replies = deque()
        self.sent = []
        self.closed = False
        self.fault = None
        self.sample_gaps = ()

    def adjust_sender(self, rows):
        # iPerf3 samples and resets interval bytes separately from cumulative counters.
        for row, gap in zip(rows, self.sample_gaps):
            row["sum"]["bytes"] -= gap

    def close(self):
        self.closed = True

    def send(self, frame, timeout):
        self.sent.append(frame)
        step, name, data = frame["step"], frame["type"], frame["data"]
        if name == "plan":
            self.settings = plan.Settings(**data["settings"])
            self.replies.append(frame if self.fault != "plan" else dict(frame, data={}))
        if name == "verdict":
            self.replies.append(frame if self.fault != "verdict" else dict(frame, data="fail"))
        if name == "arm":
            self.replies.append(dict(frame, type="ready"))
            if self.fault == "disconnect":
                return
            _, rate, duration = data
            raw = fixtures.capture(self.settings, rate, duration, self.case)
            connection = dict(local_host=PEER, remote_host=CLIENT, local_port=5201, remote_port=50123)
            start = dict(raw["start"], connected=[connection], accepted_connection=dict(host=CLIENT))
            if self.fault == "cookie":
                start["cookie"] = "different"
            if self.settings.iperf_direction == "upload":
                rows = raw["server_output_json"]["intervals"]
                key = "sum_received"
            else:
                rows = fixtures.capture(plan.Settings(), rate, duration, self.case)["intervals"]
                key = "sum_sent"
                self.adjust_sender(rows)
                if self.fault == "overspeed":
                    rows[0]["sum"]["bytes"] *= 2
                if self.fault == "final-send" and duration == 5:
                    rows[-1]["sum"]["bytes"] += 1200
                    rows[-1]["sum"]["packets"] += 1
                    raw["end"][key].update(seconds=5.000709, packets=5210, bytes=5210 * 1200)
            end = {key: raw["end"][key]} if key in raw["end"] else {}
            if self.fault == "no-summary":
                end = {}
            elif self.fault in ("bytes", "packets"):
                end[key][self.fault] -= 1
            elif self.fault == "role":
                end[key]["sender"] = not end[key]["sender"]
            events = [("start", start)] + [("interval", r) for r in rows] + [("end", end)]
            for kind, value in events:
                self.replies.append(dict(step=step, type="event", data=dict(event=kind, data=value)))
            self.replies.append(dict(step=step, type="done", data=None))

    def receive(self, timeout, limit):
        if not self.replies:
            raise ConnectionError
        return self.replies.popleft()


class Child:
    def __init__(self, raw):
        self.returncode = None
        self.stop = threading.Event()
        self.stdout = io.BytesIO(raw)

    def poll(self):
        return self.returncode

    def wait(self, timeout):
        self.returncode = self.returncode or 0
        return self.returncode

    def terminate(self):
        self.returncode = -1
        self.stop.set()


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        for name in ("socket.socket.__init__", "socket.getaddrinfo", "app.collector",
                     "beacon.flow_native._library", "beacon.flow_native.run"):
            attempt = self.enterContext(patch(name, side_effect=AssertionError(name)))
            self.addCleanup(attempt.assert_not_called)
        self.enterContext(patch.object(path.sys, "platform", "darwin"))
        self.enterContext(patch.object(live.flow_native, "offline", return_value=False))
        self.adapters = self.enterContext(patch.object(live.flow_native, "local_sources",
            return_value=[dict(address=CLIENT, interface="en0")]))
        self.route = self.enterContext(patch.object(path.local, "_path",
            return_value=("en0", CLIENT, None, "Unknown")))
        self.media = self.enterContext(patch.object(path.local, "_mac", return_value="media: autoselect"))
        self.inspect = self.enterContext(patch.object(live.iperf.tool, "inspect_tool", return_value=BINARY))
        self.check = self.enterContext(patch.object(live.iperf.tool, "check_tool"))
        self.launch = self.enterContext(patch.object(live.subprocess, "Popen", side_effect=self.spawn))
        self.app = app.Desktop(lab=True)
        self.app.connection = self.radio = Mock(return_value=RADIO)
        self.case = {}
        self.peer = MemoryPeer(self.case)
        self.join = self.enterContext(patch.object(paired.pairing, "join", return_value=self.peer))
        self.socket = dict(local_host=CLIENT, remote_host=PEER, local_port=50123, remote_port=5201)
        self.children = []

    def spawn(self, args, **kwargs):
        rate = int(args[args.index("-b") + 1]) // 1000000
        seconds = int(args[args.index("-t") + 1])
        raw = fixtures.capture(plan.Settings(local="decoder" if "-R" in args else "encoder"), rate, seconds, self.case)
        if "-R" not in args:
            self.peer.adjust_sender(raw["intervals"])
        if self.peer.fault == "legacy":
            raw["end"].pop("sum_received")
        if self.peer.fault == "final-send" and seconds == 5:
            # Flow's 10 Mbps shutdown fixture. One last sender write after its snapshot.
            raw["intervals"][-1]["sum"]["bytes"] += 1200
            raw["intervals"][-1]["sum"]["packets"] += 1
            raw["end"]["sum_sent"].update(seconds=5.000709, packets=5210, bytes=5210 * 1200)
            raw["end"]["sum_received"].update(seconds=5.000647, packets=5209, bytes=5209 * 1200)
        if self.peer.fault == "late-tail":
            # TEST_END arrives 80 ms late. The last packets land in a closing fragment.
            last, size = raw["intervals"][-1]["sum"], 1500 * 1200
            last.update(bytes=last["bytes"] - size, packets=last["packets"] - 1500)
            raw["intervals"].append(dict(sum=dict(last, start=last["end"], end=last["end"] + .08, seconds=.08,
                                                  bytes=size, packets=1500, jitter_ms=.4)))
            raw["end"]["sum_received"]["seconds"] += .08
        start = dict(raw["start"], connected=[self.socket])
        events = [("start", start)] + [("interval", r) for r in raw["intervals"]] + [("end", raw["end"])]
        child = Child(b"".join(json.dumps(dict(event=k, data=v)).encode() + b"\n" for k, v in events))
        self.children.append(child)
        return child

    def execute(self, **kwargs):
        review = self.app.av_review(REQUEST | kwargs)
        self.assertFalse(self.app._test_busy())
        doc = self.app.av_run(review["ticket"], True, INVITE)["document"]
        self.assertFalse(self.app._test_busy())
        return report.validate(doc)

    def test_verified_binding_no_tcp_and_site_report(self):
        self.radio.side_effect = [RADIO] * 4 + [dict(RADIO, rssi=-56), RADIO, RADIO, dict(RADIO, rssi=-58, tx_rate=600)]
        doc = self.execute()
        self.assertEqual(doc["result"]["recommended_mbps"], 404)
        self.assertEqual(doc["samples"][1]["after"]["rssi"], -58)
        self.assertIsNone(doc["samples"][0]["before"]["rx_rate"])
        self.assertEqual(self.check.call_count, 2)
        for call, duration in zip(self.launch.call_args_list, ("5", "30"), strict=True):
            args = call.args[0]
            self.assertFalse(call.kwargs["shell"])
            for flag in FLAGS:
                self.assertIn(flag, args)
            for flag, expected in (("-P", "1"), ("-l", "1200"), ("-B", CLIENT), ("-c", PEER),
                                   ("-b", "500000000"), ("-t", duration), ("--pacing-timer", "1000")):
                self.assertEqual(args[args.index(flag) + 1], expected)
        portable = report.export(doc, True, False)
        self.assertEqual(report.read(portable)["result"], doc["result"])
        self.assertNotIn("Private", portable)
        with self.assertRaises(ValueError):
            report.export(doc, True, True)
        raw = report.export(doc, False, False)
        self.assertEqual(report.read(raw), doc)
        redacted = report.export(doc, False, True)
        for private in (CLIENT, PEER, "Private", RADIO["bssid"], "en0", doc["path"]["time"]):
            self.assertNotIn(private, redacted)
        shared = report.read(redacted)
        self.assertEqual(shared["result"]["recommended_mbps"], 404)
        self.assertEqual(shared["samples"][1]["after"]["tx_rate"], 600)
        self.assertEqual(doc["location"], "Private room")

    def test_ethernet_while_wireless_connected(self):
        self.media.return_value = "media: autoselect (1000baseT full-duplex)"
        doc = self.execute()
        self.radio.assert_not_called()
        self.assertEqual(doc["path"]["kind"], "Ethernet")
        self.assertEqual(doc["result"]["highest_clean_mbps"], 500)
        for key in path.RADIO:
            self.assertNotIn(key, doc["path"])
            self.assertNotIn(key, doc["samples"][0]["before"])

    def test_windows_uses_source_adapter_and_requires_opt_in(self):
        with patch.object(path.sys, "platform", "win32"):
            self.route.return_value = ("Wi-Fi (17)", CLIENT, None, "Wi-Fi")
            self.adapters.return_value = [dict(interface="Wi-Fi", address=CLIENT)]
            with self.assertRaises(ValueError):
                self.app.av_review(REQUEST | dict(interface="Wi-Fi", experimental=False))
            self.radio.return_value = dict(RADIO, noise=None)
            doc = self.execute(interface="Wi-Fi")
            self.assertIsNone(doc["samples"][0]["after"]["noise"])
            self.assertEqual(doc["result"]["recommended_mbps"], 404)
            self.radio.return_value = dict(RADIO, ipv4="192.0.2.17")
            with self.assertRaises(ValueError):
                self.execute(interface="Wi-Fi")

    def test_roam_channel_and_missing_identity(self):
        for field, value, flag in (("channel", 44, "channel"), ("bssid", "02:00:00:00:00:09", "bssid"),
                                   ("bssid", None, "uncertain"), ("band", "6", "band"),
                                   ("link_warning", "Unstable", "unstable")):
            with self.subTest(field=field):
                self.radio.side_effect = [RADIO] * 4 + [dict(RADIO, **{field: value})]
                doc = self.execute()
                self.assertIn(flag, doc["samples"][0]["flags"])
                self.assertEqual(doc["result"]["outcome"], "inconclusive")
                self.assertEqual(doc["result"]["trials"][0]["receiver_mbps"], 499.99872)
                self.assertIsNone(doc["result"]["recommended_mbps"])
                report.read(report.export(doc, False, True))
                doc["samples"][0]["flags"] = []
                with self.assertRaises(ValueError):
                    report.read(json.dumps(doc))

    def test_changed_between_trials_prevents_confirmation(self):
        self.radio.side_effect = [RADIO] * 5 + [dict(RADIO, channel=44), RADIO]
        doc = self.execute()
        self.assertIn("channel", doc["samples"][-1]["flags"])
        self.assertEqual(self.launch.call_count, 1)
        self.assertIsNone(doc["result"]["highest_clean_mbps"])

    def test_interface_loss_and_disagreement(self):
        lost = (None, None, None, "Unknown")
        self.route.side_effect = [self.route.return_value, lost]
        with self.assertRaises(ValueError):
            self.execute()
        self.join.assert_not_called()
        self.route.side_effect = [self.route.return_value] * 2 + [lost, self.route.return_value]
        doc = self.execute()
        self.launch.assert_not_called()
        self.assertEqual(doc["samples"][0]["flags"], ["route"])
        self.route.side_effect = None
        self.socket["local_host"] = "192.0.2.67"
        doc = self.execute()
        self.assertIn("socket", doc["samples"][0]["flags"])
        self.assertTrue(self.children[-1].stop.is_set())
        self.assertIsNone(doc["result"]["recommended_mbps"])

    def test_stop_during_output_and_shutdown(self):
        for method in ("av_stop", "_shutdown"):
            with self.subTest(method):
                self.peer = self.join.return_value = MemoryPeer({})
                ticket = self.app.av_review(REQUEST)["ticket"]
                launched = threading.Event()
                child = Child(b"")
                def read(n):
                    launched.set()
                    child.stop.wait(timeout=3)
                    return b""
                child.stdout.readline = read
                self.launch.side_effect = None
                self.launch.return_value = child
                results = []
                worker = threading.Thread(target=lambda: results.append(self.app.av_run(ticket, True, INVITE)))
                worker.start()
                try:
                    self.assertTrue(launched.wait(2))
                    with self.assertRaises(RuntimeError):
                        self.app.scan()
                    with self.assertRaises(ValueError):
                        self.app.speed("fixture")
                    if method == "av_stop":
                        with self.app._files:
                            self.app.av_stop(ticket)
                    else:
                        self.app._shutdown()
                    self.assertTrue(child.stop.is_set())
                    self.assertIn("halt", [f["type"] for f in self.peer.sent])
                finally:
                    child.stop.set()
                    worker.join(3)
                self.assertFalse(worker.is_alive())
                self.assertEqual(results[0]["document"]["result"]["outcome"], "cancelled")

    def test_stop_before_pairing_upload(self):
        ticket = self.app.av_review(REQUEST | dict(settings=asdict(plan.Settings())))["ticket"]
        self.app.av_stop(ticket)
        doc = self.app.av_run(ticket, True, INVITE)["document"]
        self.join.assert_not_called()
        self.assertEqual(report.read(report.export(doc, False, True))["result"]["outcome"], "cancelled")
        self.assertNotIn(INVITE, report.export(doc, False, False))

    def test_stop_in_pairing_and_missing_ap(self):
        self.radio.return_value = dict(RADIO, bssid="00:00:00:00:00:00")
        with self.assertRaises(ValueError):
            self.execute()
        self.join.assert_not_called()
        self.radio.return_value = RADIO
        ticket = self.app.av_review(REQUEST)["ticket"]
        def cancel(link, invitation, event):
            self.app.av_stop(ticket)
            self.assertTrue(event.is_set())
            raise ValueError("Pairing cancelled.")
        self.join.side_effect = cancel
        doc = self.app.av_run(ticket, True, INVITE)["document"]
        self.launch.assert_not_called()
        self.assertEqual(report.read(report.export(doc, False, False))["result"]["outcome"], "cancelled")

    def test_no_launch_without_reviewed_path_or_receiver(self):
        for changes in ({"source": PEER}, {"interface": "en1"}, {"peer": CLIENT}, {"peer": "google.com"},
                        {"peer": "127.0.0.1"}, {"port": 0}, {"control": None}):
            with self.subTest(changes), self.assertRaises(ValueError):
                self.app.av_review(REQUEST | changes)
        self.adapters.return_value = []
        with self.assertRaises(ValueError):
            self.app.av_review(REQUEST)
        self.inspect.assert_not_called()
        self.launch.assert_not_called()

    def test_early_abort_and_wrong_capabilities(self):
        self.inspect.return_value = dict(BINARY, flags=[f for f in FLAGS if f != "--forceflush"])
        with self.assertRaises(ValueError):
            self.app.av_review(REQUEST)
        self.launch.assert_not_called()
        self.inspect.return_value = BINARY
        self.case = plan.FIXTURES["cases"]["sustained"]
        doc = self.execute()
        self.assertEqual(doc["result"]["outcome"], "stopped")
        self.assertEqual(doc["result"]["load_s"], 2)
        self.assertTrue(self.children[0].stop.is_set())
        self.assertEqual(self.launch.call_count, 1)

    def test_supervised_upload_and_headroom(self):
        doc = self.execute(settings=asdict(plan.Settings()), reserve=20)
        self.assertTrue(self.peer.closed)
        self.assertNotIn("-R", self.launch.call_args.args[0])
        self.assertEqual(doc["result"]["measurement"]["supervised_by"], "peer")
        self.assertEqual(doc["result"]["recommended_mbps"], 404)
        self.assertEqual(report.budget(doc)["recommended_mbps"], 380)
        self.assertEqual(report.budget(doc)["profile_verdict"], "insufficient_headroom")
        shared = report.export(doc, True, False)
        self.assertNotIn(INVITE, shared)
        self.assertNotIn("simulated-session", shared)
        self.assertEqual(report.read(shared)["result"], doc["result"])
        self.assertEqual(report.budget(report.read(report.export(doc, False, True))), report.budget(doc))

    def test_refuse_bad_invitation_or_plan_before_launch(self):
        for token in (None, "invalid"):
            with self.assertRaises(ValueError):
                self.app.av_run(self.app.av_review(REQUEST)["ticket"], True, token)
        self.join.assert_not_called()
        self.peer.fault = "plan"
        with self.assertRaises(ValueError):
            self.execute()
        self.assertTrue(self.peer.closed)
        self.launch.assert_not_called()

    def test_peer_fault_or_pacing_aborts(self):
        for fault in ("cookie", "disconnect", "overspeed", "verdict", "legacy"):
            with self.subTest(fault):
                self.peer = self.join.return_value = MemoryPeer({})
                self.peer.fault = fault
                doc = self.execute()
                self.assertEqual(doc["result"]["outcome"], "stopped" if fault == "overspeed" else "inconclusive")
                self.assertIsNone(doc["result"]["recommended_mbps"])
                self.assertEqual(len(doc["result"]["trials"]), 1)
                self.assertTrue(self.peer.closed)
                if fault == "legacy":
                    trial = doc["result"]["trials"][0]
                    self.assertGreater(trial["sender_mbps"], 499)
                    self.assertIsNone(trial["receiver_mbps"])
                    self.assertTrue(trial["worst_interval"])

    def test_interval_reset_keeps_verified_totals_in_both_directions(self):
        for local in ("encoder", "decoder"):
            settings = plan.Settings(local=local, profile="custom", bitrate_mbps=8, ceiling_mbps=10)
            for gap in (1200, 6000):
                with self.subTest(local=local, gap=gap):
                    self.peer = self.join.return_value = MemoryPeer({})
                    self.peer.sample_gaps = (gap,)
                    doc = self.execute(settings=asdict(settings))
                    result = doc["result"]
                    self.assertEqual(result["highest_clean_mbps"], 10)
                    self.assertEqual(result["recommended_mbps"], 8)
                    self.assertEqual([t["duration_s"] for t in result["trials"]], [5, 30])
                    for trial in result["trials"]:
                        self.assertEqual(trial["status"], "clean")
                        self.assertEqual(trial["sender_mbps"], trial["receiver_mbps"])
                        self.assertIn(f"{gap} B less", trial["reason"])
                    self.assertEqual(report.read(report.export(doc, True, False))["result"], result)
                    shared = report.read(report.export(doc, False, True))
                    self.assertEqual(shared["result"]["trials"], result["trials"])

    def test_unverified_peer_counters_block_even_an_exact_sender(self):
        for local in ("encoder", "decoder"):
            for fault in ("no-summary", "bytes", "packets", "role"):
                with self.subTest(local=local, fault=fault):
                    self.peer = self.join.return_value = MemoryPeer({})
                    self.peer.fault = fault
                    result = self.execute(settings=asdict(plan.Settings(local=local)))["result"]
                    self.assertEqual(result["outcome"], "inconclusive")
                    self.assertIn("peer's final counters", result["trials"][0]["reason"])
                    self.assertIsNone(result["recommended_mbps"])
                    self.assertEqual(len(result["trials"]), 1)

    def test_interval_reset_cannot_excuse_a_peer_disagreement_or_loss(self):
        self.peer.sample_gaps = (1200,)
        self.peer.fault = "bytes"
        result = self.execute()["result"]
        self.assertEqual(result["outcome"], "inconclusive")
        self.assertIn("peer's final counters", result["trials"][0]["reason"])
        self.assertIsNone(result["recommended_mbps"])

        self.case = plan.FIXTURES["cases"]["burst"]
        self.peer = self.join.return_value = MemoryPeer(self.case)
        self.peer.sample_gaps = (1200,)
        doc = self.execute()
        self.assertIsNone(doc["result"]["recommended_mbps"])
        trial = doc["result"]["trials"][0]
        self.assertEqual(trial["status"], "borderline")
        self.assertGreater(trial["worst_interval"]["lost_packets"], 0)
        self.assertIn("1200 B less", trial["reason"])
        trial["reason"] = trial["reason"].replace("Packet loss", "Private note")
        redacted = report.export(doc, False, True)
        self.assertNotIn("Private note", redacted)
        self.assertIn("1200 B less", report.read(redacted)["result"]["trials"][0]["reason"])

    def test_unexplained_sender_gap_aborts_before_confirmation(self):
        for rate, gaps in ((10, (7200,)), (10, (-1200,)), (10, (1,)), (10, (600, 600)), (10, (1, -1)),
                           (1, (6000,))):  # 515 of 520 packets sampled, below 99% of scheduled bytes
            with self.subTest(rate=rate, gaps=gaps):
                self.peer = self.join.return_value = MemoryPeer({})
                self.peer.sample_gaps = gaps
                result = self.execute(settings=asdict(plan.Settings(local="decoder", ceiling_mbps=rate)))["result"]
                self.assertEqual(result["outcome"], "inconclusive")
                reason = result["trials"][0]["reason"]
                if sum(gaps):
                    self.assertRegex(reason, r"Sender totals disagree\. Intervals \d+ B, final \d+ B\.")
                else:
                    self.assertIn("Partial datagram", reason)
                self.assertIsNone(result["recommended_mbps"])
                self.assertEqual(len(result["trials"]), 1)

    def test_download_sender_final_write(self):
        self.peer.fault = "final-send"
        settings = plan.Settings(local="decoder", profile="custom", bitrate_mbps=8, ceiling_mbps=10)
        doc = self.execute(settings=asdict(settings))
        trial = doc["result"]["trials"][0]
        self.assertAlmostEqual(trial["receiver_mbps"], 9.999986, places=5)
        self.assertEqual(doc["result"]["recommended_mbps"], 8)
        redacted = report.read(report.export(doc, False, True))
        self.assertIn("0.062 ms longer", redacted["result"]["trials"][0]["reason"])
        self.assertIn("1200 B less", redacted["result"]["trials"][0]["reason"])

    def test_late_closing_fragment_can_still_be_exported(self):
        self.peer.fault = "late-tail"
        doc = self.execute()
        trial = doc["result"]["trials"][0]
        self.assertEqual(trial["status"], "inconclusive")
        self.assertEqual(trial["worst_interval"]["end_s"], 5.08)
        self.assertEqual(report.read(report.export(doc, False, False)), doc)
        self.assertEqual(report.read(report.export(doc, True, False))["result"], doc["result"])
        shared = report.read(report.export(doc, False, True))
        self.assertEqual(shared["result"]["trials"][0]["worst_interval"], trial["worst_interval"])
        # A scored trial must still end on time, and any other within reason.
        for change in (dict(status="borderline"), dict(status="failed"),
                       dict(worst_interval=dict(trial["worst_interval"], end_s=50))):
            late = json.loads(json.dumps(doc))
            late["result"]["trials"][0].update(change)
            with self.subTest(change), self.assertRaises(ValueError):
                report.validate(late)

    def test_network_name_like_a_credential_does_not_block_exports(self):
        name = "Password: letmein"
        self.radio.return_value = dict(RADIO, ssid=name)
        doc = self.execute()
        self.assertEqual(doc["path"]["ssid"], name)
        raw = report.export(doc, False, False)
        self.assertEqual(report.read(raw), doc)
        for shared, redact in ((True, False), (False, True)):
            text = report.export(doc, shared, redact)
            self.assertNotIn(name, text)
            report.read(text)
        # The rule still covers every other field.
        doc["location"] = "Token: gate 7"
        with self.assertRaisesRegex(ValueError, "credentials"):
            report.export(doc, False, False)

    def test_location_like_a_credential_is_refused_before_the_test(self):
        for text in ("Token: gate 7", "Guest password = see desk", INVITE):
            with self.subTest(text), self.assertRaisesRegex(ValueError, "location"):
                self.app.av_review(REQUEST | dict(location=text))
        self.join.assert_not_called()
        self.launch.assert_not_called()
        self.assertTrue(self.app.av_review(REQUEST | dict(location="Password reset desk, gate 7"))["ticket"])

    def test_in_flight_roam_aborts_even_if_back_afterwards(self):
        self.radio.side_effect = [RADIO] * 4 + [dict(RADIO, bssid="02:00:00:00:00:99"), RADIO]
        child = Child(b"")
        def read(n):
            child.stop.wait(timeout=3)
            return b""
        child.stdout.readline = read
        self.launch.side_effect = None
        self.launch.return_value = child
        doc = self.execute()
        self.assertTrue(child.stop.is_set())
        self.assertEqual(doc["samples"][0]["flags"], ["bssid"])
        self.assertEqual(len(doc["samples"][0]["during"]), 2)
        self.assertEqual(doc["result"]["outcome"], "inconclusive")
