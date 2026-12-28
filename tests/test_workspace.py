import base64
import errno
import io
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

import app
from beacon import workspace


class Documents(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.doc = dict(version=1, name="Level 1", mode="live", plans=[], measurements=[], scans=[],
                        limits={"rssi": -67, "snr": 25, "secondary": -67}, case={})

    def test_dotted_save_names_preserve_the_full_stem(self):
        with patch.object(app, "host") as host:
            picker = host.return_value.create_file_dialog
            for stem, ext in (("Site 1.2", "beacon"), ("HQ.North", "beacon"), ("Floor 2.1", "csv"),
                              ("Site.4.3", "spectrum"), ("Workshop", "html")):
                with self.subTest(stem=stem):
                    picker.return_value = [str(self.folder / stem)]
                    self.assertEqual(app.pick("Fixture", [ext], "Default." + ext),
                                     self.folder / (stem + "." + ext))
            full = self.folder / "Site 1.2.BEACON"
            picker.return_value = str(full)
            self.assertEqual(app.pick("Fixture", ["beacon"], "Default.beacon"), full)
            picker.return_value = None
            self.assertIsNone(app.pick("Fixture", ["beacon"], "Default.beacon"))

    def test_dotted_save_never_overwrites_a_changed_name(self):
        with patch.object(app, "host") as host:
            picker = host.return_value.create_file_dialog
            path = self.folder / "Site 1.2.beacon"
            path.write_bytes(b"original")
            picker.return_value = [str(self.folder / "Site 1.2")]
            with self.assertRaises(FileExistsError):
                app.Desktop(lab=True).save(self.doc)
            self.assertEqual(path.read_bytes(), b"original")
            for name in ("Site.BEACON.csv", "Site.spectrum", "Site.xlsx", "Site.PDF", "Site.txt"):
                picker.return_value = [str(self.folder / name)]
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "beacon filename"):
                    app.pick("Fixture", ["beacon"], "Default.beacon")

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

    def test_recording_links(self):
        link = dict(id="1b4e28ba-2fa1-41d2-883f-0016d3cca427", origin="physical", runId=None)
        path = self.folder / "doc.beacon"
        # A later version's index is not ours to judge, only to keep.
        for index in (dict(version=1, links=[]), dict(version=2, anything="kept"),
                      dict(version=1, links=[link, dict(link, origin="simulated", runId="run-1")])):
            self.doc["spectrum"] = index
            workspace.atomic(path, workspace.serialise(self.doc))
            self.assertEqual(workspace.read(path), self.doc)
        damaged = [dict(link, **change) for change in
                   (dict(id="../notes"), dict(id=None), dict(origin="other"), dict(runId=4))]
        for index in ("text", 3, [], {}, dict(version="1", links=[]), dict(version=1),
                      dict(version=1, links={}), *(dict(version=1, links=[row]) for row in ["x", *damaged])):
            with self.subTest(index=index), self.assertRaisesRegex(ValueError, "Invalid or incompatible"):
                self.doc["spectrum"] = index
                workspace.serialise(self.doc)

    def test_monterey_imports_images_and_reopens_plans_without_loading_pdfium(self):
        file = self.folder / "plan.PDF"
        file.write_bytes(b"should not be rendered")
        desktop = app.Desktop(smoke=True)
        with patch.object(workspace, "sys", platform="darwin"), \
                patch.object(workspace.platform, "mac_ver", return_value=("12.3",)), \
                patch.dict(sys.modules, {"pypdfium2": None}), patch.object(app, "pick", return_value=file) as pick:
            self.assertIn("PNG or JPEG", desktop.preferences()["pdfImportLimit"])
            with self.assertRaisesRegex(ValueError, "macOS 13"):
                desktop.import_plan(1)
            pick.assert_called_once_with("Floor plan", ["png", "jpg", "jpeg"])
            for extension in ("png", "jpeg"):
                pick.return_value = file.with_suffix("." + extension)
                Image.new("RGB", (80, 40)).save(pick.return_value)
                plan = desktop.import_plan(1)
                self.doc["plans"] = [dict(plan, id="A", page=2)]
                survey = self.folder / "with-plan.beacon"
                survey.write_bytes(workspace.serialise(self.doc))
                self.assertEqual(workspace.read(survey)["plans"], self.doc["plans"])
        for version in ("13.0", "26.0", "27.3"):
            with patch.object(workspace, "sys", platform="darwin"), \
                    patch.object(workspace.platform, "mac_ver", return_value=(version,)), \
                    patch.object(app, "pick", return_value=None) as pick:
                self.assertFalse(workspace.pdf_import_limit())
                desktop.import_plan(1)
                self.assertIn("pdf", pick.call_args.args[1])

    @unittest.skipIf(workspace.pdf_import_limit(), "PDFium requires macOS 13 or later")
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

    def picture(self, image, name="plan.png", **options):
        file = self.folder / name
        image.save(file, **options)
        data = workspace.drawing(file, 1)["image"]
        self.doc["plans"] = [dict(id="A", name="Plan", image=data)]
        workspace.serialise(self.doc)
        kind, encoded = data.split(",")
        with Image.open(io.BytesIO(base64.b64decode(encoded))) as result:
            result.load()
            return kind, result

    def test_thin_lines_survive_every_kind_of_plan(self):
        plan = Image.new("1", (9000, 60), 1)
        for x in range(50, 9000, 98):
            plan.paste(0, (x, 0, x + 1, 60))
        for source in (plan, plan.convert("L").convert("P"), plan.convert("RGB")):
            _, image = self.picture(source)
            row = image.convert("L").crop((0, 10, 4096, 11)).tobytes()
            lines = sum(a >= b < c and b < 230 for a, b, c in zip(row, row[1:], row[2:]))
            self.assertEqual(lines, len(range(50, 9000, 98)), source.mode)

    def test_sixteen_bit_and_transparent_plans_are_readable(self):
        deep = Image.new("I;16", (40, 20), 65535)
        for x in range(40):
            deep.putpixel((x, 5), 0)
            deep.putpixel((x, 9), 32768)
        image = self.picture(deep)[1]
        self.assertEqual([image.getpixel((3, y)) for y in (0, 5, 9)], [255, 0, 127])
        clear = Image.new("RGBA", (40, 20))
        clear.paste((0, 0, 0, 255), (0, 5, 40, 6))
        indexed = Image.new("P", (40, 20))
        indexed.putpalette([0] * 768)
        indexed.paste(1, (0, 5, 40, 6))
        for source, options in ((clear, {}), (clear.convert("LA"), {}), (indexed, dict(transparency=0))):
            image = self.picture(source, **options)[1].convert("RGB")
            self.assertEqual([image.getpixel((3, y)) for y in (0, 5)], [(255,) * 3, (0,) * 3], source.mode)

    def test_photos_stay_small_and_upright(self):
        turned = Image.Exif()
        turned[0x112] = 6
        photo = Image.effect_noise((2400, 1800), 60).convert("RGB")
        kind, image = self.picture(photo, "photo.jpg", quality=80, exif=turned)
        self.assertEqual((kind, image.size), ("data:image/jpeg;base64", (1800, 2400)))
        self.assertEqual(self.picture(Image.new("RGB", (2400, 1800), "white"))[0], "data:image/png;base64")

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

    def test_read_only_file_is_not_replaced(self):
        path = self.folder / "Final.beacon"
        workspace.atomic(path, b"original")
        path.chmod(0o444)
        self.addCleanup(path.chmod, 0o644)
        with self.assertRaisesRegex(PermissionError, "read-only"):
            workspace.atomic(path, b"new")
        self.assertEqual(path.read_bytes(), b"original")
        self.assertEqual(list(self.folder.iterdir()), [path])

    @unittest.skipUnless(os.name == "posix", "POSIX groups")
    def test_save_keeps_the_group_or_drops_its_access(self):
        path = self.folder / "Shared.beacon"
        workspace.atomic(path, b"original")
        path.chmod(0o660)
        original = path.stat()
        other = next((g for g in os.getgroups() if g != original.st_gid), None)
        if other is not None:
            os.chown(path, -1, other)
            workspace.atomic(path, b"kept")
            self.assertEqual((path.stat().st_gid, stat.S_IMODE(path.stat().st_mode)), (other, 0o660))
            os.chown(path, -1, other)
            with patch("beacon.workspace.os.chown", side_effect=PermissionError):
                workspace.atomic(path, b"refused")
            self.assertEqual((path.read_bytes(), stat.S_IMODE(path.stat().st_mode)), (b"refused", 0o600))

    @unittest.skipUnless(sys.platform == "darwin", "Mac access lists")
    def test_save_keeps_mac_access_rules(self):
        def rules(path):
            # By ID. Looking up a name can fail on a busy Mac.
            listing = subprocess.run(["/bin/ls", "-len", path], capture_output=True, text=True, check=True).stdout
            return [line.strip() for line in listing.splitlines()[1:]]
        def allow(path, rule):
            subprocess.run(["/bin/chmod", "+a", rule, path], check=True)
        path = self.folder / "Rules.beacon"
        workspace.atomic(path, b"original")
        allow(path, "everyone deny execute")
        allow(path, "nobody allow read")
        before = rules(path)
        self.assertEqual(len(before), 2)
        workspace.atomic(path, b"new")
        self.assertEqual((path.read_bytes(), rules(path)), (b"new", before))
        # Without a list, a file doesn't pick up one from its folder.
        plain = self.folder / "Plain.beacon"
        workspace.atomic(plain, b"original")
        allow(self.folder, "nobody allow read,file_inherit")
        workspace.atomic(plain, b"new")
        self.assertEqual(rules(plain), [])
        # If the rules can't be copied, the replacement stays private.
        path.chmod(0o644)
        with patch("beacon.workspace._access_rules", side_effect=OSError):
            workspace.atomic(path, b"private")
        self.assertEqual((path.read_bytes(), stat.S_IMODE(path.stat().st_mode)), (b"private", 0o600))
        # A volume without access lists has none to copy, so the file stays shared.
        path.chmod(0o644)
        with patch("beacon.workspace._access_rules", side_effect=OSError(errno.ENOTSUP, "")):
            workspace.atomic(path, b"shared")
        self.assertEqual((path.read_bytes(), stat.S_IMODE(path.stat().st_mode)), (b"shared", 0o644))
        # Rules that can't be read are not the same as no rules.
        hidden = self.folder / "Hidden"
        hidden.mkdir()
        (hidden / "Survey.beacon").write_bytes(b"original")
        hidden.chmod(0)
        self.addCleanup(hidden.chmod, 0o700)
        with self.assertRaises(PermissionError):
            workspace._access_rules(hidden / "Survey.beacon", path)
        # A rule against deletion refuses the save and leaves nothing behind.
        kept = self.folder / "Kept.beacon"
        workspace.atomic(kept, b"original")
        allow(kept, "everyone deny delete")
        with self.assertRaises(PermissionError):
            workspace.atomic(kept, b"new")
        self.assertEqual(kept.read_bytes(), b"original")
        self.assertEqual(list(self.folder.glob(".beacon-*")), [])
        subprocess.run(["/bin/chmod", "-N", kept], check=True)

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
