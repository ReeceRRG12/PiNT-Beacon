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
        for target, edits in [(matched, dict(receiverMbps=180)), (entries[0], dict(probe={})),
                              (entries[0], dict(clientId=entries[1]["clientId"])),
                              (entries[0]["result"], dict(receiverMbps=0)), (profile, dict(path="untrusted")),
                              (group, dict(wired=True)), (doc, dict(mode="demo"))]:
            with patch.dict(target, edits), self.assertRaises(ValueError):
                workspace.serialise(doc)
