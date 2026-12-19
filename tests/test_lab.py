"""Lab migration, cross-language round trips and file safety."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from beacon import workspace


def survey():
    return dict(version=1, name="Existing", mode="live", limits=dict(rssi=-67, snr=25, secondary=-67),
                case={"notes": "Retain"}, measurements=[dict(id=1, room="Room", time="2026-01-02",
                samples=[dict(status="connected")], tests=[dict(download=90)])],
                plans=[], scans=[dict(time="2026-01-01", radios=[])])


class LabStorage(unittest.TestCase):
    def test_legacy_and_empty_extension(self):
        old = survey()
        original = workspace.serialise(old)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "old.beacon"
            path.write_bytes(original)
            reopened = workspace.read(path)
            self.assertEqual(old, reopened)
            self.assertNotIn("lab", reopened)
            self.assertEqual(path.read_bytes(), original)
            reopened["lab"] = {"version": 1, "experiments": []}
            workspace.atomic(path, workspace.serialise(reopened))
            upgraded = workspace.read(path)
            self.assertEqual(upgraded.pop("lab"), reopened["lab"])
            self.assertEqual(upgraded, old)

    def test_incompatible(self):
        for lab in [None, [], {}, {"version": 2, "experiments": []},
                    {"version": 1, "experiments": [None]}]:
            with self.assertRaisesRegex(ValueError, "Lab"):
                workspace.serialise(dict(survey(), lab=lab))

    @unittest.skipUnless(shutil.which("node"), "Node needed for UI fixture")
    def test_real_lab_data_and_failed_write(self):
        code = """
        const fs=require('node:fs'),vm=require('node:vm')
        const ctx=vm.createContext({crypto:require('node:crypto').webcrypto,clock:()=>new Date().toISOString()})
        for (const file of ['lab_run','lab_plan','lab_io'])
          vm.runInContext(fs.readFileSync('ui/'+file+'.js','utf8'),ctx)
        const e=ctx.labExample(), run=e.runs[2]
        run.samples=ctx.labParse(ctx.labSample(e,run),e).rows.map(({runId,...x})=>x)
        console.log(JSON.stringify({version:1,experiments:[e,ctx.labNew('ofdma','2.4',true),ctx.labDuplicate(e)]}))
        """
        data = subprocess.check_output(["node", "-e", code], cwd=Path(__file__).resolve().parents[1])
        doc = dict(survey(), lab=json.loads(data))
        raw = workspace.serialise(doc)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "lab.beacon"
            workspace.atomic(path, raw)
            self.assertEqual(workspace.read(path), doc)
            with patch("beacon.workspace.os.replace", side_effect=OSError), self.assertRaises(OSError):
                workspace.atomic(path, workspace.serialise(survey()))
            self.assertEqual(path.read_bytes(), raw)
        e = doc["lab"]["experiments"][0]
        run = e["runs"][2]
        row = run["samples"][0]
        for target, changes in [
            (run["config"], dict(simulated=False)), (run, dict(repetitionId="unknown")),
            (e, dict(baselineId="unknown")), (e, dict(clients=e["clients"] * 2)),
            (row, dict(unit="ms")), (row, dict(clientId="unknown")), (row, dict(value=-1)),
            (run, dict(samples=run["samples"] * 2)), (e, dict(name=None)), (doc, dict(mode="demo"))
        ]:
            with self.subTest(fields=list(changes)), patch.dict(target, changes), self.assertRaises(ValueError):
                workspace.serialise(doc)
