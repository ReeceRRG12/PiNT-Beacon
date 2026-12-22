import base64
import io
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from beacon import workspace


class Documents(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.doc = dict(version=1, name="Level 1", mode="live", plans=[], measurements=[], scans=[],
                        limits={"rssi": -67, "snr": 25, "secondary": -67}, case={})

    def test_round_trip_with_pin(self):
        plan = self.folder / "Office.jpg"
        Image.new("RGB", (6300, 50)).save(plan)
        picture = workspace.drawing(plan, 1)
        self.doc["plans"].append(dict(picture, id="A"))
        self.doc["measurements"].append(dict(id=1, room="Café", time="2026-12-18T19:45:00Z",
                                             plan_id="A", x=0, y=0.5, samples=[{"snr": None}], tests=[]))
        path = self.folder / "doc.beacon"
        workspace.atomic(path, workspace.serialise(self.doc))
        restored = workspace.read(path)
        self.assertEqual(restored, self.doc)
        data = base64.b64decode(restored["plans"][0]["image"].split(",")[1])
        with Image.open(io.BytesIO(data)) as picture:
            self.assertEqual((picture.format, picture.width), ("PNG", 4096))
        self.doc["measurements"][0]["x"] = 1.2
        with self.assertRaises(ValueError):
            workspace.serialise(self.doc)

    def test_pdf_page(self):
        file = self.folder / "plan.pdf"
        Image.new("RGB", (110, 70), "white").save(
            file, save_all=True, append_images=[Image.new("RGB", (70, 150), "red")])
        pic = workspace.drawing(file, 2)
        self.assertEqual(pic["page"], 2)
        with Image.open(io.BytesIO(base64.b64decode(pic["image"].split(",")[1]))) as image:
            self.assertEqual(image.height, 4096)
            self.assertGreater(image.getpixel((5, 5))[0], 200)
            self.assertLess(image.getpixel((5, 5))[1], 20)
        with self.assertRaisesRegex(ValueError, "1 to 2"):
            workspace.drawing(file, 3)

    def test_bad_workspace(self):
        for bad in ({"version": 2}, {"mode": "unknown"}, {"scans": [None]},
                    {"plans": [{"image": "file:///broken"}]}, {"limits": {}}):
            with self.assertRaises(ValueError):
                workspace.serialise(dict(self.doc, **bad))

    def test_failed_save_preserves_original(self):
        path = self.folder / "file.beacon"
        workspace.atomic(path, b"original")
        with patch("beacon.workspace.os.replace", side_effect=OSError), self.assertRaises(OSError):
            workspace.atomic(path, b"new")
        self.assertEqual(path.read_bytes(), b"original")
        self.assertEqual(list(self.folder.iterdir()), [path])

    @unittest.skipUnless(os.name == "posix", "POSIX file modes")
    def test_save_keeps_shared_and_private_modes(self):
        self.addCleanup(os.umask, os.umask(0o022))
        path = self.folder / "Shared.beacon"
        workspace.atomic(path, b"new")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o644)
        for mode in (0o664, 0o600):
            path.chmod(mode)
            workspace.atomic(path, b"saved")
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), mode)

    @unittest.skipUnless(os.name == "posix", "POSIX file modes")
    def test_refused_mode_change_still_saves_privately(self):
        self.addCleanup(os.umask, os.umask(0o022))
        path = self.folder / "Share.beacon"
        path.write_bytes(b"original")
        with patch("beacon.workspace.os.chmod", side_effect=PermissionError):
            workspace.atomic(path, b"saved")
        self.assertEqual(path.read_bytes(), b"saved")
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

    @unittest.skipUnless(os.name == "posix", "Symlinks need extra rights on Windows")
    def test_save_through_a_link_updates_the_original(self):
        (self.folder / "shared").mkdir()
        original = self.folder / "shared" / "Site.beacon"
        original.write_bytes(b"original")
        link = self.folder / "Site.beacon"
        link.symlink_to(Path("shared") / "Site.beacon")
        workspace.atomic(link, b"saved")
        self.assertTrue(link.is_symlink())
        self.assertEqual(original.read_bytes(), b"saved")
        with patch("beacon.workspace.os.replace", side_effect=OSError), self.assertRaises(OSError):
            workspace.atomic(link, b"new")
        self.assertEqual(original.read_bytes(), b"saved")
        self.assertEqual(list(original.parent.iterdir()), [original])
