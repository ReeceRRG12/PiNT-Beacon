"""Cross-runtime workspace checks for the optional Attenuation Profiler."""
from copy import deepcopy
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from beacon import workspace


def survey():
    return dict(version=1, mode="live", name="Workshop", plans=[], scans=[], measurements=[],
                limits=dict(rssi=-67, snr=25, secondary=-67), case={"symptom": "Slow Wi-Fi"},
                lab={"version": 1, "experiments": []})


class AttenuationStorage(unittest.TestCase):
    def test_legacy_and_extension(self):
        old = survey()
        data = workspace.serialise(old)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "legacy.beacon"
            path.write_bytes(data)
            reopened = workspace.read(path)
            self.assertNotIn("attenuation", reopened)
            self.assertEqual(workspace.serialise(reopened), data)
            reopened["attenuation"] = dict(version=1, profiles=[], materials=[])
            workspace.atomic(path, workspace.serialise(reopened))
            current = workspace.read(path)
            self.assertEqual(current.pop("attenuation"), reopened["attenuation"])
            self.assertEqual(current, old)

    def test_unsupported_extensions(self):
        empty = dict(version=1, profiles=[], materials=[])
        for data in (None, [], {}, dict(empty, version=True), dict(empty, version=2),
                     dict(empty, profiles=[None]), dict(empty, profiles=""),
                     dict(empty, materials=[[]]), dict(empty, unknown=1)):
            with self.subTest(data=data), self.assertRaisesRegex(ValueError, "attenuation"):
                workspace.serialise(dict(survey(), attenuation=data))


@unittest.skipUnless(shutil.which("node"), "Node required for UI evidence fixture")
class CapturedEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        data = subprocess.check_output(["node", "tests/attenuation_model.cjs", "--workspace"],
                                       cwd=Path(__file__).resolve().parents[1])
        cls.fixture = json.loads(data)

    def setUp(self):
        self.section = deepcopy(self.fixture)
        self.doc = dict(survey(), attenuation=self.section)
        self.profile = self.section["profiles"][0]
        self.material = self.section["materials"][0]
        self.pair = self.profile["pairs"][0]

    def reject(self, obj, **changes):
        with self.subTest(fields=list(changes)), patch.dict(obj, changes), self.assertRaisesRegex(ValueError, "attenuation"):
            workspace.serialise(self.doc)

    def test_original_evidence_and_materials_round_trip(self):
        self.pair["exclusion"] = "Too close to the door"
        self.pair["history"].append({"side": "obstructed", "capture": self.pair.pop("obstructed")})
        self.pair["obstructed"] = None
        del self.pair["summary"]
        data = workspace.serialise(self.doc)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "field.beacon"
            workspace.atomic(path, data)
            self.assertEqual(workspace.read(path), self.doc)
            with patch.object(workspace, "MAX_SIZE", len(data)-1):
                with self.assertRaisesRegex(ValueError, "96 MiB"):
                    workspace.serialise(self.doc)
                with self.assertRaisesRegex(ValueError, "96 MiB"):
                    workspace.read(path)
            with patch("beacon.workspace.os.replace", side_effect=OSError), self.assertRaises(OSError):
                workspace.atomic(path, workspace.serialise(survey()))
            self.assertEqual(path.read_bytes(), data)

    def test_simulation_boundaries(self):
        demo = self.section["profiles"][-1]
        self.reject(self.doc, mode="demo")
        self.reject(self.material, profileIds=[demo["id"]])
        self.reject(self.profile, example=0)
        self.reject(self.profile, simulated=True)
        self.reject(demo["pairs"][0]["target"], source="link")
        self.reject(self.pair["obstructed"]["samples"][0], source="demo")
        self.section["profiles"] = [demo]
        self.material["profileIds"] = []
        self.reject(self.doc, mode="demo")
        self.section["materials"] = []
        workspace.serialise(dict(self.doc, mode="demo"))

    def test_material_validation(self):
        self.reject(self.material, profileIds=["unknown"])
        self.reject(self.material, profileIds=[self.profile["id"]] * 2)
        self.reject(self.material, thickness=0)
        self.reject(self.material, name=" ")
        self.reject(self.material, modified="2026-02-31T13:00:00Z")
        self.reject(self.section, materials=[self.material] * 2)
        imported = self.material["imported"][0]
        for fields in [dict(source="demo"), dict(count=True), dict(spread=-1), dict(count=1),
                       dict(median=float("nan")), dict(band="7"), dict(quality="Invalid"), dict(ssid="site")]:
            self.reject(imported, **fields)

    def test_channel_width_is_optional(self):
        sample = self.pair["reference"]["samples"][0]
        self.assertNotIn("width", sample)  # As in every file saved before 0.8.2.
        changed = next(p for p in self.section["profiles"] if p["id"] == "width")["pairs"][0]
        self.assertEqual([{s["width"] for s in changed[side]["samples"]} for side in ("reference", "obstructed")],
                         [{80}, {20}])
        workspace.serialise(self.doc)
        for width in (None, 0, -20, True, "80", float("nan"), float("inf")):
            self.reject(sample, width=width)

    def test_record_identity_and_timings(self):
        sample = self.pair["reference"]["samples"][0]
        self.reject(sample, observedAt=None)
        self.reject(self.section["profiles"][2]["pairs"][0]["reference"]["samples"][0], freshness="fresh")
        for fields in [dict(channel=36), dict(channel=True), dict(band="6"), dict(bssid=""), dict(source="manual"),
                       dict(freshness="cached"), dict(freshness="manual"), dict(token=""), dict(token="2"),
                       dict(rssi=None), dict(rssi=True), dict(rssi=0), dict(elapsed=-1), dict(elapsed=18),
                       dict(observedAt="2026-01-01T00:00:00Z"), dict(observedAt="2026-12-31T00:00:00Z")]:
            self.reject(sample, **fields)
        self.reject(self.pair["obstructed"]["samples"][0], token=sample["token"])
        self.reject(self.pair["obstructed"], timeLimit=1)
        self.reject(self.pair["obstructed"], status="discarded")
        self.reject(self.profile, pairs=[])
        self.reject(self.pair, reference=None, obstructed=None)
        self.reject(self.pair["target"], bssid="redacted")
        self.reject(self.pair["pointA"], x=1.001)
        self.reject(self.pair["pointB"], pinId=False)
        self.reject(self.pair["summary"], quality="Certain")
        self.reject(self.pair["summary"]["reference"], count=1)
        for invalid in [None, -1, 0, True, "1", float("inf")]:
            self.reject(self.pair, dA=invalid)
        alternate = deepcopy(self.pair)
        alternate.update(id="two")
        alternate["target"]["interface"] = "different"
        for side in ("reference", "obstructed"):
            for row in alternate[side]["samples"]:
                row["interface"] = "different"
        self.reject(self.profile, pairs=[self.pair, alternate])
