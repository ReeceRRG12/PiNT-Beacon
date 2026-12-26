"""Offline bridge and installed Flow checks. No real sockets, adapters or windows."""
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import socket
import ssl
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

import app
from beacon import flow_control, flow_native


SOURCE, SERVER = "192.0.2.50", "192.0.2.51"
PRIVATE = "PF1." + "a" * 64 + "." + "B" * 43
ARGS = dict(source=SOURCE, host=SERVER, port=5202, rate=1, authorised=True, experimental=True)
AUTO = dict(ARGS, rate="auto")
PATH = dict(source=SOURCE, destination=SERVER, interface="en7", port=5202, family="IPv4")
FIXTURE = Path(__file__).parent / "fixtures" / "flow-04-offline-example.json"


@dataclass(frozen=True)
class Plan:
    bind: str
    host: str
    port: int
    rate: int
    duration: int
    direction: str
    protocol: str
    streams: int
    legs = ("upload", "download")


def evidence(plan):
    """Use fictional receiver windows, adapting the context for the bridge contract."""
    doc = json.loads(FIXTURE.read_text(encoding="utf-8"))
    observed = dict(source=SOURCE, destination=SERVER, port=5202)
    doc.update(app="0.6.7", config=asdict(plan), source="live", outcome="completed", os="fixture",
               host="fixture", observed=observed, path=PATH, raw=[], warnings=[PRIVATE])
    for leg in doc["legs"]:
        leg["observed"] = observed
    if not plan.rate:
        # Independent ten-window receiver totals with a tail and over 4 GiB per leg.
        doc.update(intervals=[], summaries=[], legs=[], phases=[], started=None, ended=None, elapsed=20.25)
        for i, direction in enumerate(plan.legs):
            start, count = i * 10.125, 16380 * (32768 + i)
            common = dict(direction=direction, role="receiver", repetition=1)
            doc["legs"].append(dict(direction=direction, start=start, end=start+10.125,
                                    rate_bps=0, byte_limit=0, observed=observed))
            for j in range(10):
                seconds = 1 if j < 9 else 1.125
                doc["intervals"].append(dict(**common, bytes=count, seconds=seconds,
                    mbps=count*8/seconds/1e6, start=start+j, end=start+j+seconds,
                    omitted=False, timing_source="receiver-window", timing_uncertainty_ms=0,
                    start_utc=None, end_utc=None))
            doc["summaries"].append(dict(**common, bytes=count*10, seconds=10.125,
                                         mbps=count*80/10.125/1e6))
    return doc


class InstalledFlowTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, PINT_FLOW_OFFLINE="1"))
        for name in ("socket.socket.__init__", "socket.getaddrinfo", "subprocess.Popen"):
            blocked = self.enterContext(patch(name, side_effect=AssertionError(name)))
            self.addCleanup(blocked.assert_not_called)
        self.enterContext(patch("platform.platform", return_value="fixture"))
        self.enterContext(patch("socket.gethostname", return_value="fixture"))

    def test_both_loaders_accept_the_installed_wheel(self):
        from flow import control, native, safety

        self.assertEqual(flow_control.installed_version(), "0.6.7")
        self.assertIs(flow_control._library()[0], control)
        with patch.object(flow_native, "offline", return_value=False), patch.object(safety, "OFFLINE_NOTICE", ""):
            self.assertIs(flow_native._library()[0], native)

    def test_receiver_time_limit_and_fixed_warnings(self):
        from flow import native, native_protocol as protocol

        plan = native.speed_plan(bind=SOURCE, host=SERVER)
        for seconds in (11, 12.5, 13, 13.25):
            with self.subTest(seconds=seconds):
                doc = native.new_run(plan, native.NAME)
                doc.update(path=PATH, observed=dict(source=SOURCE, destination=SERVER, port=5202),
                           outcome="completed", ended=None, elapsed=10 + seconds, warnings=[PRIVATE])
                for direction, start, length, late in (("upload", 0, 10, .3), ("download", 10, seconds, 0)):
                    report = protocol.Report(int(length*1e6), (125000,)*10, start, 0, late)
                    native._append(doc, direction, report, native._terms(plan), 0, lambda *_: None)
                if seconds > 13:
                    with self.assertRaises(ValueError):
                        flow_native._portable(doc, plan, "en7")
                    continue
                result = flow_native._portable(doc, plan, "en7")
                expected = ["Peer identity was not verified.",
                            "Upload timing may have started late. The rate may be too high."]
                if seconds > 11:
                    expected.append("Download data arrived over a second late. The rate includes that wait.")
                self.assertEqual(result["warnings"], expected)
                self.assertEqual(result["summaries"][1]["seconds"], seconds)

    def test_stuck_peer_releases_client_on_stop_and_deadline(self):
        # Adapted from PiNT Flow v0.6.7 tests/test_native_io.py (MIT).
        from flow import native, native_io, network, safety
        from flow.model import Plan

        plan = Plan(bind=SOURCE, host=SERVER, port=5202, duration=2, rate=1, timeout=1)
        sock, context = MagicMock(), MagicMock()
        sock.__enter__.return_value = sock
        sock.getsockname.return_value = (SOURCE, 54321)
        sock.getpeername.return_value = (SERVER, 5202)
        sock.connect_ex.return_value = 0
        tls = context.wrap_socket.return_value.__enter__.return_value
        factory = self.enterContext(patch.object(socket, "socket", return_value=sock))
        self.enterContext(patch.object(native_io, "client_context", return_value=context))
        self.enterContext(patch.object(native_io.select, "select", side_effect=AssertionError("Unexpected select")))
        self.enterContext(patch.multiple(network, native_path=Mock(return_value=PATH),
                                        bind_device=Mock(), verify_device=Mock(), verify_native_scope=Mock()))
        self.enterContext(patch.object(safety, "OFFLINE_NOTICE", ""))
        for stop in (True, False):
            with self.subTest(stop=stop):
                cancel, closed = threading.Event(), threading.Event()

                def stuck():
                    if stop:
                        cancel.set()
                    self.assertTrue(closed.wait(4), "Flow left the TLS operation running")
                    raise ssl.SSLError("Connection closed")

                tls.do_handshake.side_effect = stuck
                factory.shutdown.reset_mock()
                factory.shutdown.side_effect = lambda *_: closed.set()
                result = native.run_ip(plan, cancel)
                factory.shutdown.assert_called_once_with(tls, socket.SHUT_RDWR)
                self.assertEqual(result["outcome"], "cancelled" if stop else "failed")
                if not stop:
                    self.assertEqual(result["warnings"][-1], "Session deadline reached.")
                self.assertLess(result["elapsed"], 3)
                self.assertFalse(any(t.name == "PiNT Flow time limit" for t in threading.enumerate()))


class NativeBridgeTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, PINT_FLOW_OFFLINE="1"))
        for name in ("socket.socket.__init__", "socket.getaddrinfo", "subprocess.Popen",
                     "beacon.iperf.tool.inspect_tool"):
            attempt = self.enterContext(patch(name, side_effect=AssertionError(name)))
            self.addCleanup(attempt.assert_not_called)
        self.desktop = app.Desktop(lab=True)
        self.native, self.network = Mock(), Mock()
        self.network.native_path.return_value = PATH
        self.native.speed_plan.return_value = Plan(SOURCE, SERVER, 5202, 0, 10, "sequential", "TCP", 1)
        self.native.run_ip.side_effect = lambda plan, *_: evidence(plan)
        self.adapters = Mock()
        self.enterContext(patch.dict(sys.modules, psutil=self.adapters))
        row = lambda ip: SimpleNamespace(family=flow_native.AF_INET, address=ip)
        self.adapters.net_if_stats.return_value = {
            name: SimpleNamespace(isup=name != "down") for name in ("en7", "en8", "down")}
        self.adapters.net_if_addrs.return_value = {
            "en7": [row(SOURCE), row("127.0.0.1"), row("192.0.2.52")],
            "en8": [row("192.0.2.52")], "down": [row("192.0.2.53")]}

    def fake_runtime(self):
        self.enterContext(patch.object(flow_native, "_library", return_value=(self.native, self.network, Plan)))
        self.enterContext(patch.object(flow_native, "offline", return_value=False))

    def test_holds_precede_library_or_adapter_access(self):
        with patch.object(flow_control, "installed_version") as version:
            with self.assertRaises(ValueError):
                self.desktop.flow_native_sources()
            with self.assertRaises(ValueError):
                self.desktop.flow_native_run(**ARGS)
            with self.assertRaises(ValueError):
                flow_native.sources()
            version.assert_not_called()
        self.fake_runtime()
        for settings in (dict(smoke=True), dict(training=True), dict(live_map=False)):
            with self.assertRaises(ValueError):
                app.Desktop(**settings).flow_native_sources()
        self.desktop.reset_file("demo")
        with self.assertRaises(ValueError):
            self.desktop.flow_native_sources()
        self.adapters.net_if_stats.assert_not_called()
        self.native.run_ip.assert_not_called()

    def test_wrong_library_or_source_hold(self):
        stub = SimpleNamespace(safety=SimpleNamespace(OFFLINE_NOTICE="held"),
                               native=self.native, network=self.network)
        with patch.object(flow_native, "offline", return_value=False), \
                patch.dict(sys.modules, {"flow": stub, "flow.model": SimpleNamespace(Plan=Plan)}), \
                patch.object(flow_control, "installed_version") as version:
            for release in ("0.1.0b4", "0.4", "0.5", "0.6.7"):
                version.return_value = release
                with self.assertRaises(ValueError):
                    self.desktop.flow_native_sources()
            stub.safety.OFFLINE_NOTICE = ""
            stub.native = SimpleNamespace(NAME=flow_native.ENGINE, PORT=5202, run_ip=Mock())
            with self.assertRaises(ValueError):
                self.desktop.flow_native_sources()
        self.adapters.net_if_stats.assert_not_called()

    def test_discovery_needs_a_reviewed_unchanged_adapter_and_live_window(self):
        browse = self.enterContext(patch("app.flow_discovery.browse"))
        with self.assertRaises(ValueError):
            self.desktop.flow_native_discover(SOURCE)
        self.fake_runtime()
        for settings in (dict(training=True), dict(smoke=True), dict(live_map=False)):
            with self.assertRaises(ValueError):
                app.Desktop(**settings).flow_native_discover(SOURCE)
        with self.assertRaises(ValueError):
            self.desktop.flow_native_discover(SOURCE)
        self.desktop.flow_native_sources()
        for address in (SERVER, "127.0.0.1", None, [SOURCE]):
            with self.assertRaises(ValueError):
                self.desktop.flow_native_discover(address)
        with patch.object(flow_native, "sources", return_value=[dict(address=SOURCE, interface="en8")]):
            with self.assertRaises(ValueError):
                self.desktop.flow_native_discover(SOURCE)
        self.desktop.reset_file("demo")
        with self.assertRaises(ValueError):
            self.desktop.flow_native_discover(SOURCE)
        browse.assert_not_called()

    def test_browsing_blocks_simultaneous_tests_and_preserves_manual_fallback(self):
        self.fake_runtime()
        self.desktop.flow_native_sources()
        def search(source, local_addresses, cancel):
            self.assertEqual((source, set(local_addresses)), (SOURCE, {SOURCE}))
            self.assertFalse(cancel.is_set())
            with self.assertRaises(ValueError):
                self.desktop.flow_native_discover(SOURCE)
            with self.assertRaises(ValueError):
                self.desktop.flow_native_run(**AUTO)
            with self.assertRaises(ValueError):
                self.desktop.flow_native_sources()
            raise ValueError("Discovery unavailable")
        with patch("app.flow_discovery.browse", side_effect=search):
            with self.assertRaisesRegex(ValueError, "unavailable"):
                self.desktop.flow_native_discover(SOURCE)
        self.network.native_path.assert_not_called()
        self.native.run_ip.assert_not_called()
        self.assertEqual(self.desktop.flow_native_run(**AUTO)["outcome"], "completed")

    def test_browse_stops_on_close_and_does_not_start_a_test(self):
        self.fake_runtime()
        self.desktop.flow_native_sources()
        def search(source, local_addresses, cancel):
            self.desktop._shutdown()
            self.assertTrue(cancel.is_set())
            return []
        with patch("app.flow_discovery.browse", side_effect=search):
            self.assertEqual(self.desktop.flow_native_discover(SOURCE), [])
        self.native.run_ip.assert_not_called()
        self.network.native_path.assert_not_called()

    def test_closing_while_the_adapters_are_read_stops_the_browse(self):
        self.fake_runtime()
        rows = self.desktop.flow_native_sources()

        def closing():
            self.desktop._shutdown()
            return rows

        with patch.object(flow_native, "sources", side_effect=closing), \
                patch("app.flow_discovery.browse", side_effect=lambda source, addresses, cancel: cancel.is_set()):
            self.assertTrue(self.desktop.flow_native_discover(SOURCE))

    def test_one_review_one_run_and_portable_result(self):
        self.fake_runtime()
        self.assertEqual(self.desktop.flow_native_sources(), [dict(address=SOURCE, interface="en7")])
        self.native.run_ip.assert_not_called()
        result = self.desktop.flow_native_run(**ARGS)
        self.native.validate_plan.assert_called_once_with(Plan(SOURCE, SERVER, 5202, 1, 2, "sequential", "TCP", 1))
        self.network.native_path.assert_called_once_with(SERVER, 5202, SOURCE)
        self.assertEqual(result["outcome"], "completed")
        self.assertIn("Capped", " ".join(result["warnings"]))
        self.native.speed_plan.assert_not_called()
        self.assertNotIn("raw", result)
        self.assertNotIn(PRIVATE, json.dumps(result))
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**ARGS)
        self.native.run_ip.assert_called_once()
        self.native.run_native.assert_not_called()

    def test_auto_uses_speed_plan_with_verified_receiver_windows(self):
        self.fake_runtime()
        self.desktop.flow_native_sources()
        result = self.desktop.flow_native_run(**AUTO)
        self.native.speed_plan.assert_called_once_with(bind=SOURCE, host=SERVER, port=5202)
        self.native.validate_plan.assert_called_once_with(self.native.speed_plan.return_value)
        self.assertEqual(self.native.run_ip.call_args.args[0], self.native.speed_plan.return_value)
        self.assertEqual(result["outcome"], "completed")
        self.assertEqual(len(result["intervals"]), 20)
        self.assertEqual([s["direction"] for s in result["summaries"]], ["upload", "download"])
        self.assertTrue(all(s["bytes"] > 2**32 and s["seconds"] == 10.125 for s in result["summaries"]))
        self.assertNotIn("cap", " ".join(result["warnings"]).lower())
        self.assertNotIn(PRIVATE, json.dumps(result))
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**AUTO)

    def test_auto_cannot_fall_back_to_a_limited_plan(self):
        self.fake_runtime()
        self.native.speed_plan.return_value = Plan(SOURCE, SERVER, 5202, 1, 2, "sequential", "TCP", 1)
        self.desktop.flow_native_sources()
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**AUTO)
        self.network.native_path.assert_not_called()
        self.native.run_ip.assert_not_called()

    def test_speed_evidence_must_match_the_request_and_receiver_totals(self):
        self.fake_runtime()
        for target, index, edit in (
            ("legs", 0, dict(rate_bps=1_000_000)),
            ("legs", 1, dict(byte_limit=250000)),
            ("intervals", 10, dict(omitted=True)),
            ("intervals", 9, dict(role="sender")),
            ("intervals", 18, dict(bytes=125000, mbps=1)),
            ("intervals", 0, dict(start=0.1, end=1.1)),
            ("summaries", 1, dict(bytes=1250000, seconds=10, mbps=1)),
            ("summaries", 0, dict(seconds=11.1)),
        ):
            doc = evidence(self.native.speed_plan.return_value)
            doc[target][index].update(edit)
            self.native.run_ip.side_effect = lambda *_: doc
            self.desktop.flow_native_sources()
            with self.subTest(target=target, edit=edit), self.assertRaises(ValueError):
                self.desktop.flow_native_run(**AUTO)

    def test_invalid_or_unapproved_inputs_do_not_reach_a_path_check(self):
        self.fake_runtime()
        with patch.object(sys, "platform", "win32"):
            for change in (dict(authorised=1), dict(experimental=False), dict(host="rack.example"),
                           dict(host="127.0.0.1"), dict(host=SOURCE), dict(source="192.0.2.52"),
                           dict(port=5201), dict(port=True), dict(rate=True), dict(rate=0),
                           dict(rate=101), dict(rate=1.5), dict(rate="0"), dict(rate=None),
                           dict(rate="AUTO"), dict(rate="auto", experimental=False),
                           dict(rate="auto", authorised=False), dict(host=PRIVATE)):
                self.desktop.flow_native_sources()
                with self.subTest(change=change), self.assertRaises(ValueError):
                    self.desktop.flow_native_run(**dict(ARGS, **change))
        self.network.native_path.assert_not_called()
        self.native.run_ip.assert_not_called()
        self.native.speed_plan.assert_not_called()

    def test_rebinding_and_transport_errors_release_the_slot(self):
        self.fake_runtime()
        self.desktop.flow_native_sources()
        self.network.native_path.return_value = dict(PATH, interface="en8")
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**ARGS)
        self.native.run_ip.assert_not_called()
        self.network.native_path.return_value = PATH
        self.desktop.flow_native_sources()
        self.native.run_ip.side_effect = OSError(PRIVATE)
        with self.assertRaises(ValueError) as error:
            self.desktop.flow_native_run(**ARGS)
        self.assertNotIn(PRIVATE, str(error.exception))
        self.assertIsNone(error.exception.__context__)
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**ARGS)
        self.native.run_ip.assert_called_once()
        self.desktop.flow_native_sources()

    def test_reject_conflicting_or_private_evidence(self):
        self.fake_runtime()
        for change in (dict(app="0.4"), dict(engine="iperf3"), dict(source="simulated"), dict(config={}),
                       dict(observed=dict(PATH, source=SERVER)), dict(path=dict(PATH, interface="en8")),
                       dict(notes=PRIVATE), dict(summaries=[])):
            self.desktop.flow_native_sources()
            self.native.run_ip.side_effect = lambda plan, *_: dict(evidence(plan), **change)
            with self.assertRaises(ValueError):
                self.desktop.flow_native_run(**ARGS)

    def test_stop_close_and_concurrent_starts(self):
        self.fake_runtime()
        self.desktop.flow_native_sources()
        self.desktop.flow_native_stop()
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**ARGS)
        for stop, args in ((self.desktop.flow_native_stop, AUTO), (self.desktop._shutdown, ARGS)):
            def running(plan, cancel, emit):
                with self.assertRaises(ValueError):
                    self.desktop.flow_native_sources()
                with self.assertRaises(ValueError):
                    self.desktop.flow_native_run(**ARGS)
                stop()
                self.assertTrue(cancel.is_set())
                return evidence(plan)
            self.native.run_ip.side_effect = running
            self.desktop.flow_native_sources()
            self.assertEqual(self.desktop.flow_native_run(**args)["outcome"], "cancelled")
        with self.assertRaises(ValueError):
            self.desktop.flow_native_sources()
