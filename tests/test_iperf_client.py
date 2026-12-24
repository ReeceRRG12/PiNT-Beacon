"""Exercise the process lifecycle with in-memory pipes and no live traffic."""
from io import BytesIO
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, call, patch

from beacon import iperf


FIXTURES = Path(__file__).parent / "fixtures" / "iperf"
FORWARD = dict(preset="tcp", protocol="TCP", direction="upload", address="192.0.2.1",
               port=5201, streams=2, duration=2, warmup=1)
REVERSE = dict(FORWARD, direction="download", streams=1, duration=4)
ROUTE = ("en0", "192.0.2.2", None)
OTHER = ("utun1", "192.0.2.3", None)


class Client(unittest.TestCase):
    def setUp(self):
        route = dict(zip(("interface", "client", "gateway"), ROUTE))
        self.enterContext(patch.object(iperf.local, "route", return_value=route))
        self.key = self.enterContext(patch.object(iperf.local, "route_key", return_value=ROUTE))
        self.probe = self.enterContext(patch.object(iperf.local, "Probe")).return_value
        self.check = self.enterContext(patch.object(iperf.tool, "check_tool"))
        self.launch = self.enterContext(patch.object(iperf.subprocess, "Popen"))
        self.clock = self.enterContext(patch.object(iperf, "time")).monotonic
        self.clock.return_value = 10

    def prepare(self, name, code=0, profile=FORWARD):
        self.raw = (FIXTURES / name).read_bytes()
        self.child = self.launch.return_value = Mock(stdout=BytesIO(self.raw), stderr=BytesIO(b"trace"),
                                                       returncode=code)
        self.child.poll.side_effect = lambda: self.child.returncode
        self.child.wait.side_effect = lambda timeout: setattr(self.child, "returncode", -15)
        streaming = name.endswith(".jsonl")
        binary = dict(path="/opt/My iPerf3", version="3.17.1" if streaming else "3.12",
                      flags="-c -p -P -t -i -O -R -J -u -b -l --json-stream".split(), stream=streaming)
        return iperf.Client(profile, binary, Mock(), "")

    def test_streaming_command_progress_and_capture(self):
        client = self.prepare("tcp-stream.jsonl", profile=REVERSE)
        record = client.run(Path("test.beacon"))
        self.check.assert_called_once_with(client.binary, Path("test.beacon"))
        self.launch.assert_called_once()
        command = self.launch.call_args.args[0]
        self.assertIs(self.launch.call_args.kwargs["shell"], False)
        self.assertEqual(command, ["/opt/My iPerf3", *record["arguments"]])
        self.assertIn("--json-stream", command)
        self.assertIn("-R", command)
        self.assertEqual(record["status"], "completed")
        self.assertEqual((record["toolVersion"], record["exitCode"]), ("3.17.1", 0))
        self.assertEqual(record["raw"], self.raw.decode())
        self.assertEqual(client.progress(True)["raw"], record["raw"])
        self.assertNotIn("raw", client.progress(False))
        self.assertGreater(client.progress(False)["intervals"], 0)
        self.assertEqual(len(record["result"]["intervals"]), 4)
        self.child.terminate.assert_not_called()

    def test_stop_retains_partial_capture_and_reaps_only_owned_child(self):
        client = self.prepare("interrupted.jsonl", None, REVERSE)
        self.child.poll.side_effect = client.cancel.set
        record = client.run(None)
        self.assertEqual(record["status"], "stopped")
        self.assertEqual((record["raw"], record["stderr"]), (self.raw.decode(), "trace"))
        self.assertNotIn("result", record)
        self.launch.assert_called_once()
        self.child.terminate.assert_called_once()
        self.child.wait.assert_called_once_with(timeout=1)
        self.child.kill.assert_not_called()
        self.assertEqual(record["exitCode"], -15)

    def test_timeout_escalates_only_after_terminate(self):
        client = self.prepare("truncated.json", None)
        self.child.poll.side_effect = lambda: setattr(self.clock, "return_value", 100)
        self.child.wait.side_effect = [subprocess.TimeoutExpired("iperf3", 1), -9]
        self.child.kill.side_effect = lambda: setattr(self.child, "returncode", -9)
        record = client.run(None)
        self.assertEqual((record["status"], record["exitCode"]), ("timeout", -9))
        self.assertNotIn("result", record)
        self.child.assert_has_calls([call.terminate(), call.wait(timeout=1), call.kill(), call.wait(timeout=2)])

    def test_busy_unsuccessful_mismatched_and_oversized_outputs_are_excluded(self):
        for name, code, profile, reason in [
                ("busy.json", 1, FORWARD, "busy"), ("tcp-forward.json", 1, FORWARD, "unsuccessfully"),
                ("tcp-forward.json", 0, REVERSE, "settings"), ("truncated.json", 0, FORWARD, "truncated")]:
            with self.subTest(reason=reason):
                record = self.prepare(name, code, profile).run(None)
                self.assertEqual((record["status"], record["exitCode"]), ("failed", code))
                self.assertIn(reason, record["error"])
                self.assertEqual(record["raw"], self.raw.decode())
                self.assertNotIn("result", record)
        with patch.object(iperf, "LIMIT", 20):
            record = self.prepare("tcp-forward.json").run(None)
        self.assertEqual(record["status"], "failed")
        self.assertEqual(record["raw"], self.raw[:20].decode())

    def test_changed_route_blocks_launch_or_stops_an_active_run(self):
        self.key.return_value = OTHER
        record = self.prepare("tcp-forward.json").run(None)
        self.assertEqual(record["routeChange"]["after"], list(OTHER))
        self.launch.assert_not_called()
        self.key.side_effect = [ROUTE, OTHER]
        client = self.prepare("tcp-forward.json", None)
        self.child.poll.side_effect = lambda: setattr(self.clock, "return_value", 13)
        record = client.run(None)
        self.child.terminate.assert_called_once()
        self.assertEqual(record["status"], "failed")
        self.assertIn("routeChange", record)
        self.assertNotIn("result", record)

    def test_failed_lookup_does_not_stop_a_run(self):
        self.key.side_effect = [ROUTE, (None, ROUTE[1], None), ROUTE]
        client = self.prepare("tcp-forward.json", None)
        self.child.poll.side_effect = [None, None, 0, 0, 0]
        self.child.returncode = 0
        self.clock.side_effect = [10, 10, 13] + [14] * 20
        record = client.run(None)
        self.assertEqual(self.key.call_count, 3)
        self.assertEqual(record["status"], "completed")
        self.assertNotIn("routeChange", record)
        self.assertIsNone(record["changed"])  # The fixture route has no BSSID.

    def test_final_json_probe_excludes_warmup(self):
        client = self.prepare("tcp-forward.json", profile=dict(FORWARD, probe="192.0.2.9"))
        self.probe.start.return_value = 0
        self.probe.finish.return_value = {"samples": [
            dict(elapsed=t, period=period, status="ok", rttMs=rtt) for t, period, rtt in
            [(1, "idle", 2), (10.5, "test", 99), (11.5, "test", 8), (14, "recovery", 3)]]}

        def exited():
            self.clock.return_value = 13
            return 0

        self.child.poll.side_effect = exited
        with patch.object(iperf, "PROBE_SECONDS", 0):
            record = client.run(None)
        self.assertEqual(record["status"], "completed")
        self.assertIn("-J", record["arguments"])
        self.assertEqual(record["processSeconds"], 3)
        self.probe.finish.assert_called_once()
        periods = record["probe"]["periods"]
        self.assertEqual([periods[k]["median"] for k in ("idle", "loaded", "recovery")], [2, 8, 3])

    def test_wired_and_fixed_load_profiles(self):
        wired = self.prepare("tcp-forward.json", profile=dict(FORWARD, preset="wired")).run(None)
        self.assertEqual(wired["result"]["receiverMbps"], 90)
        udp = dict(FORWARD, preset="udp", protocol="UDP", streams=1, warmup=0, size=1000, rate=20)
        record = self.prepare("udp-loss.json", profile=udp).run(None)
        self.assertEqual(record["profile"]["rate"], 20)
        self.assertEqual(record["result"]["receiverMbps"], 19)
        for key, setting in [("rate", 25), ("size", 1200), ("port", 5202), ("duration", 5), ("warmup", 2)]:
            with self.subTest(key=key):
                failed = self.prepare("udp-loss.json", profile={**udp, key: setting}).run(None)
                self.assertEqual(failed["status"], "failed")
                self.assertNotIn("result", failed)

    def test_stop_before_probe_and_route_change_during_idle(self):
        profile = dict(FORWARD, probe=FORWARD["address"])
        client = self.prepare("tcp-forward.json", profile=profile)
        client.cancel.set()
        self.assertEqual(client.run(None)["status"], "stopped")
        self.probe.start.assert_not_called()
        self.probe.finish.return_value = {"samples": []}
        self.key.side_effect = [ROUTE, OTHER]
        client = self.prepare("tcp-forward.json", profile=profile)
        with patch.object(client.cancel, "wait", return_value=False):
            record = client.run(None)
        self.assertIn("routeChange", record)
        self.probe.finish.assert_called_once()
        self.launch.assert_not_called()
