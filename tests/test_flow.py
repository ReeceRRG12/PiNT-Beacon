"""Portable Flow contract, inert loading and .beacon round trips."""
from copy import deepcopy
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import app
from beacon import flow, workspace

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "tests" / "fixtures" / "flow"
NATIVE_EXAMPLE = EXAMPLES.parent / "flow-04-offline-example.json"


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "result"
        self.record = flow.read(EXAMPLES / "simulated-client-a.json")

    def test_training_rejects_live_calls_before_access(self):
        desktop = app.Desktop(training=True)
        self.addCleanup(desktop._shutdown)
        for method, args in (("check_updates", ()), ("download", ()), ("settings", ()),
                             ("permission", ()), ("connection", ()), ("scan", ()),
                             ("speed", ("",)), ("speed_review", ("", "")), ("usb_ports", ()),
                             ("usb_connect", ("",)), ("usb_start", ("", 1, 1, 1)),
                             ("usb_read", ("",)), ("usb_stop", ("",))):
            with self.subTest(method=method), self.assertRaisesRegex(ValueError, "offline"):
                getattr(desktop, method)(*args)

    def test_reader_is_offline_and_keeps_native_values(self):
        files = sorted(EXAMPLES.glob("*.json"))
        desktop = app.Desktop(lab=True)
        with patch("app.webview.active_window") as window, patch("socket.socket") as socket, \
                patch("subprocess.Popen") as process, patch("app.collector") as radio, \
                patch.object(desktop._flow, "request") as control:
            window.return_value.create_file_dialog.return_value = files
            records = desktop.flow_import()
            self.assertEqual(records, [json.loads(p.read_text()) for p in files])
            self.assertEqual([r["source"] for r in records], ["simulated"] * 3)
            self.assertEqual([r["summaries"][0]["mbps"] for r in records], [80, 90, 70])
            for mock in (socket, process, radio, control):
                mock.assert_not_called()
        self.record["extension"] = {"opaque": ["safe", 42]}
        for encoding in ("utf-16", "utf-8-sig", "utf-8"):
            self.path.write_bytes(json.dumps(self.record).encode(encoding))
            self.assertEqual(flow.read(self.path), self.record)

    def test_native_simulation_is_inert_and_preserves_origin(self):
        expected = json.loads(NATIVE_EXAMPLE.read_text(encoding="utf-8"))
        with patch("socket.socket") as socket, patch("subprocess.Popen") as process:
            record = flow.read(NATIVE_EXAMPLE)
            self.assertEqual(record, expected)
            self.assertEqual(record["engine"], "PiNT Flow TCP/1")
            self.assertEqual((record["source"], record["outcome"]), ("simulated", "simulated"))
            self.assertEqual([r["direction"] for r in record["summaries"]], ["upload", "download"])
            for outcome in ("partial", "failed", "cancelled"):
                interrupted = dict(record, outcome=outcome)
                self.assertEqual(flow.validate(interrupted)["source"], "simulated")
            socket.assert_not_called()
            process.assert_not_called()

    def test_native_exception_never_allows_paths_secrets_or_conflicting_origins(self):
        record = flow.read(NATIVE_EXAMPLE)
        for engine in ("/tmp/PiNT Flow TCP/1", "PiNT Flow TCP/1/tool", "PiNT Flow TCP/1.exe",
                       "PiNT Flow TCP/1 ", "pint flow tcp/1", r"PiNT Flow TCP\1", "other/1"):
            with self.subTest(engine=engine), self.assertRaisesRegex(ValueError, "engine"):
                flow.validate(dict(record, engine=engine))
        for change in (dict(source="live", os="unknown", path={}),
                       dict(source="live", outcome="completed", os="unknown"),
                       dict(source="live", outcome="partial", path={}),
                       dict(source="imported"), dict(source="unknown"),
                       dict(config={**record["config"], "protocol": "UDP"}),
                       dict(invite="unused"), dict(extension={"peer": {"Invite": None}}),
                       dict(notes="PF1." + "a" * 64 + "." + "b" * 43),
                       dict(legs=[{"args": ["PiNT Flow TCP/1"]}])):
            with self.subTest(change=change), self.assertRaises(ValueError):
                flow.validate({**record, **change})

    def test_schema_and_semantics(self):
        for item in flow._validator().schema["required"]:
            bad = self.record.copy()
            del bad[item]
            with self.subTest(item=item), self.assertRaises(ValueError):
                flow.validate(bad)
        for change in (dict(schema="network.run/2"), dict(raw=[]), dict(summaries=[]),
                       dict(source="live"), dict(profile_revision="abc"), dict(engine="/tmp/tool"),
                       dict(legs=[{"args": ["../../script"]}]), dict(extension={"action": "run"}),
                       dict(notes="token=hidden"), dict(notes="f" * 64 + "." + "a" * 43), dict(path={"api_key": ""}),
                       dict(units={**self.record["units"], "rate": "MiB/s"}),
                       dict(config={**self.record["config"], "command": "start"}),
                       dict(config={**self.record["config"], "port": 0}),
                       dict(clock={"method": "none"}), dict(phases=[{"name": "warmup", "at": 0}]),
                       dict(started="2026-02-31T00:00:00Z"), dict(latency={"samples": [
                           dict(time=1, phase="measured", status="timeout", rtt_ms=0)]})):
            with self.subTest(change=change), self.assertRaises(ValueError):
                flow.validate({**self.record, **change})
        for change in (dict(end=1.1), dict(seconds=0), dict(mbps=79), dict(omitted=1),
                       dict(start_utc=None), dict(end_utc="2026-01-01T00:00:02Z"),
                       dict(timing_source="client-start"), dict(timing_uncertainty_ms=1),
                       dict(packets=2, lost_packets=3), dict(bytes=2**53+1), dict(bytes=True)):
            bad = deepcopy(self.record)
            bad["intervals"][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                flow.validate(bad)

    def test_partial_sender_unverified_and_missing_intervals(self):
        for outcome in ("partial", "stopped", "cancelled", "failed", "missing"):
            r = dict(self.record, outcome=outcome, summaries=[], intervals=[], started=None)
            self.assertEqual(flow.validate(r), r)
        r = flow.read(EXAMPLES / "simulated-sender-only.json")
        self.assertIsNone(r["clock"]["uncertainty_ms"])
        self.assertTrue(all(i["role"] == "sender" for i in r["intervals"]))
        for source in ("unknown", "imported"):
            flow.validate(dict(r, source=source, engine="unknown", intervals=[]))

    def test_wrong_inputs_and_size_limit(self):
        for data, message in [('{"a":0,"a":1}', "duplicate"), ("a,b\n10,1", "CSV"),
                              ('{"start":{},"end":{}}', "iPerf3"), ('{"event":"start"}\n{}', "iPerf3"),
                              ('{"measurements":[],"version":1}', "workspace"), ("{", "valid"),
                              ('{"x":NaN}', "finite"), ('{"x":1e900}', "finite"),
                              ("["*50 + "]"*50, "network.run")]:
            self.path.write_text(data)
            with self.subTest(data=data), self.assertRaisesRegex(ValueError, message):
                flow.read(self.path)
        with self.path.open("wb") as dest:
            dest.truncate(flow.LIMIT+1)
        with self.assertRaisesRegex(ValueError, "16 MiB"):
            flow.read(self.path)

    def test_group_references(self):
        r = self.record
        k = r["endpoint_id"]
        report = dict(schema="network.group/1", source=r["source"], group_id=r["group_id"],
                      experiment_id=r["experiment_id"], server_id=r["profile_revision"],
                      settings={}, expected=[k], clients={k: dict(run_id=r["id"])},
                      missing=[], directions={"upload": dict(mbps=80, partial=False)})
        self.assertEqual(flow.validate(report), report)
        for changed in (dict(expected=[k, k]), dict(missing=[k]), dict(tolerance_ms=-1),
                        dict(clients={}), dict(directions={"upload": dict(mbps="rate")})):
            with self.assertRaises(ValueError):
                flow.validate({**report, **changed})

    @unittest.skipUnless(shutil.which("node"), "Node required for web view fixtures")
    def test_training_save_failure_reopen_and_provenance(self):
        legacy = dict(version=1, mode="live", name="Legacy", plans=[], measurements=[], scans=[],
                      limits=dict(rssi=-67, snr=25, secondary=-67), case={})
        self.path.write_bytes(workspace.serialise(legacy))
        doc = workspace.read(self.path)
        doc["lab"] = json.loads(subprocess.check_output(
            ["node", "tests/flow_import.cjs", "--workspace"], cwd=ROOT))
        data = workspace.serialise(doc)
        with patch("beacon.workspace.os.replace", side_effect=OSError), self.assertRaises(OSError):
            workspace.atomic(self.path, data)
        self.assertEqual(workspace.read(self.path), legacy)
        workspace.atomic(self.path, data)
        self.assertEqual(workspace.read(self.path), doc)
        native = doc["lab"]["experiments"][1]
        self.assertTrue(native["simulated"])
        self.assertEqual(native["runs"][0]["flow"]["records"][0]["record"], flow.read(NATIVE_EXAMPLE))
        with patch.dict(native, simulated=False), patch.dict(native["runs"][0]["config"], simulated=False), \
                self.assertRaises(ValueError):
            workspace.serialise(doc)
        e = doc["lab"]["experiments"][0]
        first = e["runs"][0]["flow"]
        for target, changes in ((first, dict(version=2)), (first, dict(pinId=44)),
                                (first, dict(records=first["records"] * 2)),
                                (first["records"][0], dict(clientId="other")),
                                (first["records"][0]["record"], dict(source="live")),
                                (e["runs"][1]["flow"], dict(code=first["code"]))):
            with patch.dict(target, changes), self.assertRaises(ValueError):
                workspace.serialise(doc)
        self.assertEqual(self.path.read_bytes(), data)
