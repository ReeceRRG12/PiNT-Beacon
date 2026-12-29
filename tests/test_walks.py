"""Offline walking survey evidence, including an interrupted atomic save."""
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from beacon import workspace


def stamp(ms, **extra):
    return dict(ms=ms, time=f"2026-12-29T12:00:{ms // 1000:02d}.000Z", **extra)


class WalkTests(unittest.TestCase):
    def setUp(self):
        self.segment = dict(start=stamp(0), taps=[stamp(0, x=0, y=.5), stamp(10000, x=1, y=0)],
                            readings=[stamp(1000, read_ms=45, radio={"status": "connected", "rssi": -67}),
                                      stamp(2000, read_ms=100, radio={"status": "unavailable", "snr": None})],
                            dropouts=[stamp(4000)])
        self.walk = dict(version=1, plan_id="a", simulated=True, segments=[self.segment])
        self.doc = dict(version=1, mode="demo", name="Survey", measurements=[], scans=[], case={},
                        plans=[dict(id="a", name="Plan", image="data:image/png;base64,iVBOR")],
                        limits=dict(rssi=-67, snr=25, secondary=-67), walks=[self.walk])

    def test_checkpoint_then_interrupted_replace_then_finish(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "walk.beacon"
            revision = workspace.atomic(path, workspace.serialise(self.doc), workspace.revision_at(path))
            checkpoint = deepcopy(self.doc)
            self.segment["end"] = stamp(11000, reason="pause")
            self.walk["segments"].append(dict(start=stamp(20000), taps=[stamp(20000, x=.2, y=.8)],
                                              readings=[], dropouts=[], end=stamp(21000, reason="finished")))
            self.walk["finish"] = stamp(21000, reason="finished")
            data = workspace.serialise(self.doc)
            with patch.object(workspace.os, "replace", side_effect=OSError("interrupted")), self.assertRaises(OSError):
                workspace.atomic(path, data, revision)
            self.assertEqual(workspace.read(path), checkpoint)
            self.assertEqual(list(Path(folder).iterdir()), [path])
            workspace.atomic(path, data, revision)
            self.assertEqual(workspace.read(path), self.doc)
            with self.assertRaises(workspace.StaleSurvey):
                workspace.atomic(path, workspace.serialise(checkpoint), revision)
            self.assertEqual(workspace.read(path), self.doc)

    def test_invalid_walk_evidence(self):
        for target, change in [
            (self.doc, {"mode": "live"}), (self.walk, {"simulated": 1}), (self.walk, {"plan_id": "b"}),
            (self.walk, {"version": True}), (self.walk, {"segments": []}),
            (self.walk, {"finish": stamp(20000, reason="finished")}),
            (self.segment, {"end": stamp(5000, reason="pause")}),
            (self.segment, {"taps": [stamp(1000, x=.3, y=0), stamp(500, x=0, y=0)]}),
            (self.segment["taps"][0], {"x": float("nan")}), (self.segment["taps"][0], {"y": 1.001}),
            (self.segment["dropouts"][0], {"ms": False}), (self.segment["dropouts"][0], {"time": "invalid"}),
            (self.segment["readings"][1], {"read_ms": 1001}), (self.segment["readings"][0], {"x": .5}),
            (self.segment["readings"][0]["radio"], {"status": "unknown"}),
            (self.segment["readings"][0]["radio"], {"rssi": "unknown"}),
        ]:
            with self.subTest(change=change), patch.dict(target, change), self.assertRaises(ValueError):
                workspace.serialise(self.doc)
        with patch("beacon.walks.MAX_READINGS", 1), self.assertRaises(ValueError):
            workspace.serialise(self.doc)
        with patch.object(workspace, "MAX_SIZE", 100), self.assertRaisesRegex(ValueError, "96 MiB"):
            workspace.serialise(self.doc)
