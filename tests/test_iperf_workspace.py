"""Cross-platform file import, inert evidence and single-use launch reviews."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import app
from beacon import iperf, workspace

FIXTURES = Path(__file__).parent / "fixtures" / "iperf"
PROFILE = dict(preset="tcp", protocol="TCP", direction="download", streams=1, duration=4,
               warmup=0, address="192.0.2.1", port=5201)


class DesktopTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = app.Desktop(lab=True)

    def test_power_shell_json_and_size_limit(self):
        text = (FIXTURES / "tcp-reverse.json").read_text()
        path = self.root / "A.json"
        with patch.object(app, "pick", return_value=path), patch.object(iperf.tool, "inspect_tool") as inspect:
            for encoding in ("utf-8", "utf-8-sig", "utf-16"):
                path.write_bytes(text.encode(encoding))
                data = self.app.iperf_import()
                self.assertEqual(data["raw"], text)
                self.assertEqual(data["result"]["receiverMbps"], 80)
            with patch.object(iperf, "LIMIT", 20), self.assertRaisesRegex(ValueError, "MiB"):
                self.app.iperf_import()
            inspect.assert_not_called()

    def test_endpoint_hints_are_inert_and_credentials_are_rejected(self):
        endpoint = dict(alias="Test Pi", address="192.0.2.10", port=5201, expected="Wi-Fi",
                        endpointId="a53ae1e6-842b-4fab-a1d6-d7eae4fc184e")
        doc = dict(version=1, name="Fixture", mode="live", limits=dict(rssi=-67, snr=25, secondary=-67),
                   case={}, measurements=[], plans=[], scans=[], endpoints=[endpoint])
        path = self.root / "hints.beacon"
        with patch.object(iperf.local, "route", side_effect=AssertionError), \
                patch.object(iperf.tool, "inspect_tool", side_effect=AssertionError):
            self.assertEqual(self.app.check_endpoints(doc["endpoints"]), [endpoint])
            path.write_bytes(workspace.serialise(doc))
            self.assertEqual(workspace.read(path), doc)
            for invalid in (dict(ticket="unsafe"), dict(endpointId="unsafe"), dict(address="example.invalid"),
                            dict(port=0), dict(port=True), dict(expected="VPN"), dict(alias=""), dict(argv=[])):
                with self.subTest(invalid=invalid), patch.dict(endpoint, invalid), self.assertRaises(ValueError):
                    workspace.serialise(doc)
            with self.assertRaises(ValueError):
                self.app.check_endpoints([endpoint, dict(endpoint, alias="TEST PI")])

    def test_quick_review_does_not_resolve_or_send(self):
        with patch("socket.getaddrinfo", side_effect=AssertionError), \
                patch("socket.socket", side_effect=AssertionError), \
                patch.object(app.throughput, "measure", side_effect=AssertionError):
            self.assertEqual(self.app.speed_review("https://lab.invalid", "")["kind"], "Unknown")
            with self.assertRaises(ValueError):
                self.app.speed_review("https://secret@lab.invalid", "")

    def test_pin_evidence_keeps_the_original_attempt_and_summary(self):
        entry = iperf.read_result(FIXTURES / "tcp-reverse.json")
        profile = iperf.tool.validate(dict(PROFILE, warmup=1))
        entry.update(id="local-1", source="live", clientId="local", profile=profile, exitCode=0,
                     toolVersion="3.17.1", reviewedAt=entry["recordedAt"],
                     routes={profile["address"]: {"kind": "Unknown", "warnings": ["Permission refused"]}})
        summary = dict(attemptId=entry["id"], provider="iPerf3", target=profile["address"], download=80,
                       upload=None, loss=None, latency=None, jitter=None)
        pin = dict(id=1, room="Test", time=entry["recordedAt"], samples=[{}], tests=[summary], iperf=[entry])
        doc = dict(version=1, name="Fixture", mode="live", limits=dict(rssi=-67, snr=25, secondary=-67),
                   case={}, measurements=[pin], plans=[], scans=[])
        path = self.root / "pin.beacon"
        path.write_bytes(workspace.serialise(doc))
        self.assertEqual(workspace.read(path), doc)
        for target, changes in [(doc, dict(mode="demo")), (summary, dict(download=81)), (entry, dict(raw="{}")),
                                (entry, dict(before={"kind": "Unknown", "warnings": 1})),
                                (pin, dict(iperf=[entry, entry])), (pin, dict(tests=[]))]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                workspace.serialise(doc)

    def test_open_recalculates_results_from_an_earlier_parser(self):
        entry = iperf.read_result(FIXTURES / "tcp-reverse.json")
        fresh = json.loads(json.dumps(entry["result"]))
        profile = iperf.tool.validate(dict(PROFILE, warmup=1))
        entry.update(id="local-1", source="live", clientId="local", profile=profile, exitCode=0,
                     toolVersion="3.22.2", reviewedAt=entry["recordedAt"],
                     routes={profile["address"]: {"kind": "Unknown", "warnings": []}})
        entry["result"]["intervals"].insert(0, dict(entry["result"]["intervals"][0], start=0, end=.001))
        entry["result"].update(receiverMbps=79, lossPercent=0)
        summary = dict(attemptId=entry["id"], provider="iPerf3", target=profile["address"], download=79,
                       upload=None, loss=0, latency=None, jitter=None)
        pin = dict(id=1, room="Test", time=entry["recordedAt"], samples=[{}], tests=[summary], iperf=[entry])
        doc = dict(version=1, name="Fixture", mode="live", limits=dict(rssi=-67, snr=25, secondary=-67),
                   case={}, measurements=[pin], plans=[], scans=[])
        path = self.root / "pin.beacon"
        path.write_text(json.dumps(doc), encoding="utf-8")
        opened = workspace.read(path)["measurements"][0]
        self.assertEqual(opened["iperf"][0]["result"], fresh)
        self.assertEqual((opened["tests"][0]["download"], opened["tests"][0]["loss"]), (80, None))
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), doc)  # Opening never writes.
        # Saving stays strict, and evidence without its raw output is refused.
        with self.assertRaises(ValueError):
            workspace.serialise(doc)
        for changes in (dict(raw="{}"), dict(raw=None)):
            path.write_text(json.dumps(dict(doc, measurements=[dict(pin, iperf=[dict(entry, **changes)])])),
                            encoding="utf-8")
            with self.assertRaises(ValueError):
                workspace.read(path)

    def test_review_consent_cancellation_and_close(self):
        with patch.object(iperf.tool, "inspect_tool") as inspect, patch.object(iperf, "Client") as factory:
            with self.assertRaises(ValueError):
                self.app.iperf_review(PROFILE, False, False, "")
            inspect.assert_not_called()
            self.app._path, self.app._live_file = self.root / "a.beacon", True
            inspect.return_value = {"path": "/fixture/iperf3"}
            client = factory.return_value
            client.evidence = {"source": "live"}
            review = self.app.iperf_review(PROFILE, False, False, "")
            self.assertNotIn("ticket", client.evidence)
            ticket = review["ticket"]
            for key, allowed in ((ticket, False), ("stale", True), (ticket, "true")):
                with self.assertRaises(ValueError):
                    self.app.iperf_run(key, allowed)
            client.run.assert_not_called()
            self.app.iperf_stop("stale")
            client.cancel.set.assert_not_called()
            client.run.side_effect = lambda path: self.app._shutdown()
            self.app.iperf_run(ticket, True)
            client.cancel.set.assert_called_once()
            with self.assertRaises(ValueError):
                self.app.iperf_run(ticket, True)
            client.run.assert_called_once_with(self.app._path)

    def test_training_and_manual_picker_do_not_select_an_engine(self):
        with patch.object(app.sys, "platform", "darwin"), \
                patch.object(app.webview, "active_window") as window, \
                patch.object(iperf.tool, "inspect_tool") as inspect:
            picker = window.return_value.create_file_dialog
            picker.return_value = None
            backend = app.Desktop(training=True, iperf_folder=self.root)
            backend._path, backend._live_file = self.root / "lab.beacon", True
            with self.assertRaisesRegex(ValueError, "Training"):
                backend.iperf_review(PROFILE, True, False, "")
            picker.assert_not_called()
            lab = app.Desktop(lab=True, iperf_folder=self.root)
            lab._path, lab._live_file = self.root / "lab.beacon", True
            self.assertIsNone(lab.iperf_review(PROFILE, True, False, ""))
            picker.assert_called_once_with(app.webview.FileDialog.OPEN, directory=str(self.root))
            inspect.assert_not_called()
            self.assertIsNone(lab._review)

    def test_per_station_port_and_total_profile(self):
        profile = dict(PROFILE, preset="udp", protocol="UDP", rate=20, streams=2, size=1200)
        commands = self.app.iperf_commands(profile, 2)["commands"]
        self.assertIn("-p 5201 ", commands[0])
        self.assertIn("-p 5202 ", commands[1])
        self.assertTrue(all("-b 10000000 " in c and "-R" in c and c.endswith("-J") for c in commands))
        with self.assertRaises(ValueError):
            self.app.iperf_commands(dict(profile, port=65535), 2)

    @unittest.skipUnless(shutil.which("node"), "Node needed for plan snapshot")
    def test_reject_changed_results_and_untrusted_profile(self):
        script = """
        const fs=require('node:fs'),vm=require('node:vm')
        const ctx=vm.createContext({crypto:require('node:crypto').webcrypto,clock:()=>new Date().toISOString()})
        for (const file of ['lab_run','lab_plan'])
          vm.runInContext(fs.readFileSync('ui/'+file+'.js','utf8'),ctx)
        const e=ctx.labNew(), slot=e.schedule.find(s=>s.scenarioId===e.scenarios[4].id)
        console.log(JSON.stringify([e,ctx.labAttempt(e,slot).config]))
        """
        e, config = json.loads(subprocess.check_output(["node", "-e", script], cwd=FIXTURES.parents[2]))
        profile = iperf.tool.validate(PROFILE)
        entries = [dict(iperf.read_result(FIXTURES / file), clientId=c["id"], clockSource="reference",
                        startUtc="2026-01-01T00:00:01.000Z", uncertaintyMs=2) for c, file in
                   zip(e["clients"], ["tcp-stream.jsonl", "tcp-reverse.json"])]
        matched = iperf.results.common(entries)
        self.assertEqual(matched["receiverMbps"], 175)
        group = dict(id="g", code="trial", config=config, wired=False, round=1, entries=entries, common=matched)
        e["iperf"] = dict(version=1, profile=profile, groups=[group])
        doc = dict(version=1, name="Trial", mode="live", limits=dict(rssi=-67, snr=25, secondary=-67),
                   case={}, measurements=[], plans=[], scans=[], lab=dict(version=1, experiments=[e]))
        path = self.root / "trial.beacon"
        path.write_bytes(workspace.serialise(doc))
        with patch.object(iperf.tool, "inspect_tool") as inspect, patch.object(iperf, "Client") as launch:
            self.assertEqual(workspace.read(path), doc)
            inspect.assert_not_called()
            launch.assert_not_called()
        # An earlier parser's figures are recalculated, with the total they gave.
        old = json.loads(json.dumps(doc))
        stale = old["lab"]["experiments"][0]["iperf"]["groups"][0]
        for row in stale["entries"][1]["result"]["intervals"]:
            row["receiverMbps"] -= 1
        stale["common"] = iperf.results.common(stale["entries"])
        self.assertEqual(stale["common"]["receiverMbps"], 174)
        path.write_text(json.dumps(old), encoding="utf-8")
        self.assertEqual(workspace.read(path), doc)
        for target, edits in [(matched, dict(receiverMbps=180)), (entries[0], dict(probe={})),
                              (entries[0], dict(clientId=entries[1]["clientId"])),
                              (entries[0]["result"], dict(receiverMbps=0)), (profile, dict(path="untrusted")),
                              (group, dict(wired=True)), (doc, dict(mode="demo"))]:
            with patch.dict(target, edits), self.assertRaises(ValueError):
                workspace.serialise(doc)
