"""Synthetic Beacon bridge checks. No live library, adapter or desktop window."""
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import app
from beacon import flow_control, flow_native


SOURCE, SERVER = "192.0.2.50", "192.0.2.51"
PRIVATE = "PF1." + "a" * 64 + "." + "B" * 43
ARGS = dict(source=SOURCE, host=SERVER, port=5202, rate=1, authorised=True, experimental=True)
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
    doc.update(config=asdict(plan), source="live", outcome="completed", os="fixture",
               host="fixture", observed=observed, path=PATH, raw=[], warnings=[PRIVATE])
    for leg in doc["legs"]:
        leg["observed"] = observed
    return doc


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
            for release in ("0.1.0b4", "0.5", "0.4"):
                version.return_value = release
                with self.assertRaises(ValueError):
                    self.desktop.flow_native_sources()
            stub.safety.OFFLINE_NOTICE = ""
            stub.native = SimpleNamespace(NAME=flow_native.ENGINE, PORT=5202)
            with self.assertRaises(ValueError):
                self.desktop.flow_native_sources()
        self.adapters.net_if_stats.assert_not_called()

    def test_one_review_one_run_and_portable_result(self):
        self.fake_runtime()
        self.assertEqual(self.desktop.flow_native_sources(), [dict(address=SOURCE, interface="en7")])
        self.native.run_ip.assert_not_called()
        result = self.desktop.flow_native_run(**ARGS)
        self.native.validate_plan.assert_called_once_with(Plan(SOURCE, SERVER, 5202, 1, 2, "sequential", "TCP", 1))
        self.network.native_path.assert_called_once_with(SERVER, 5202, SOURCE)
        self.assertEqual(result["outcome"], "completed")
        self.assertNotIn("raw", result)
        self.assertNotIn(PRIVATE, json.dumps(result))
        with self.assertRaises(ValueError):
            self.desktop.flow_native_run(**ARGS)
        self.native.run_ip.assert_called_once()
        self.native.run_native.assert_not_called()

    def test_invalid_or_unapproved_inputs_do_not_reach_a_path_check(self):
        self.fake_runtime()
        with patch.object(sys, "platform", "win32"):
            for change in (dict(authorised=1), dict(experimental=False), dict(host="rack.example"),
                           dict(host="127.0.0.1"), dict(host=SOURCE), dict(source="192.0.2.52"),
                           dict(port=5201), dict(port=True), dict(rate=True), dict(rate=0),
                           dict(rate=101), dict(host=PRIVATE)):
                self.desktop.flow_native_sources()
                with self.subTest(change=change), self.assertRaises(ValueError):
                    self.desktop.flow_native_run(**dict(ARGS, **change))
        self.network.native_path.assert_not_called()
        self.native.run_ip.assert_not_called()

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
        for change in (dict(engine="iperf3"), dict(source="simulated"), dict(config={}),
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
        for stop in (self.desktop.flow_native_stop, self.desktop._shutdown):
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
            self.assertEqual(self.desktop.flow_native_run(**ARGS)["outcome"], "cancelled")
        with self.assertRaises(ValueError):
            self.desktop.flow_native_sources()
