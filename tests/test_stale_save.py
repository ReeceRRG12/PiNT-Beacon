"""Survey conflicts using real temporary files and an offline picker."""
import errno
import itertools
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import app
from beacon import workspace


class SurveySaves(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.path = self.folder / "survey.beacon"
        self.copy = self.folder / "copy.beacon"
        self.initial = dict(version=1, mode="live", name="Site", plans=[], scans=[], measurements=[],
                            case={"notes": "before"}, limits=dict(rssi=-67, snr=25, secondary=-67))
        self.path.write_text(json.dumps(self.initial, indent=2) + "\n", encoding="utf8")
        self.picker = self.enterContext(patch.object(app, "pick", return_value=self.path))
        self.editor = app.Desktop(smoke=True)
        self.draft = self.editor.open_file(1)
        self.draft["case"]["notes"] = "draft"

    def save(self, copy=False):
        return self.editor.save(self.draft, copy, 1)

    def test_rebuild_legacy_scan_details_without_trusting_or_writing_cached_values(self):
        raw = "dd07001392034c6162"
        self.initial["scans"] = [{"time": "2026-12-03T15:30:00Z", "radios": [
            {"ie_hex": raw, "ap_identity": {"name": "Forged"}}, {"ssid": "Lab"},
            {"ap_identity": {"make": "Forged"}}]}]
        self.path.write_text(json.dumps(self.initial), encoding="utf8")
        before = self.path.read_bytes()
        with patch.object(app, "collector", side_effect=AssertionError("Unexpected scan")):
            found, empty, forged = self.editor.reopen_file(1)["scans"][0]["radios"]
        self.assertEqual(found["ap_identity"], {"name": "Lab", "sources": {"name": "Ruckus"}})
        self.assertEqual(found["ie_hex"], raw)
        self.assertNotIn("ap_identity", empty)
        self.assertNotIn("ap_identity", forged)
        self.assertEqual(before, self.path.read_bytes())

    def test_two_windows_save_as_then_autosave_only_changes_copy(self):
        other = app.Desktop(smoke=True)
        doc = other.open_file(1)
        doc["case"]["notes"] = "newer"
        self.assertIs(other.save(doc, False, 1), True)
        newer = self.path.read_bytes()
        self.assertEqual(self.save(), {"conflict": True})
        self.picker.return_value = None
        self.assertIs(self.save(copy=True), False)
        self.assertEqual(self.save(), {"conflict": True})
        self.picker.return_value = self.path
        self.assertEqual(self.save(copy=True), {"conflict": True})
        self.picker.return_value = self.copy
        self.assertIs(self.save(copy=True), True)
        self.assertEqual(workspace.read(self.copy), self.draft)
        self.draft["name"] = "Renamed"
        self.assertIs(self.save(), True)
        self.assertEqual(workspace.read(self.copy), self.draft)
        self.assertEqual(self.path.read_bytes(), newer)

    def test_raw_bytes_and_same_size_same_timestamp(self):
        # Opening refreshed, pretty-printed input must not itself cause a conflict.
        self.assertIs(self.save(), True)
        self.assertIs(self.save(), True)
        before = self.path.stat()
        edited = self.path.read_bytes().replace(b"draft", b"other")
        self.path.write_bytes(edited)
        os.utime(self.path, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.assertEqual(self.path.stat().st_size, before.st_size)
        self.assertEqual(self.save(), {"conflict": True})
        self.assertEqual(self.path.read_bytes(), edited)

    def test_missing_and_invalid_reopen_keep_the_draft_and_old_baseline(self):
        self.path.unlink()
        self.assertEqual(self.save(), {"conflict": True})
        self.assertFalse(self.path.exists())
        with self.assertRaises(FileNotFoundError):
            self.editor.reopen_file(1)
        self.path.write_bytes(b'{"broken"')
        with self.assertRaises(ValueError):
            self.editor.reopen_file(1)
        self.assertEqual(self.save(), {"conflict": True})
        self.assertEqual(self.path.read_bytes(), b'{"broken"')
        self.picker.return_value = self.copy
        self.assertIs(self.save(copy=True), True)
        self.assertEqual(workspace.read(self.copy), self.draft)

    def test_reopen_uses_current_file_without_picker_and_rejects_old_callbacks(self):
        newest = dict(self.initial, name="Newest")
        self.path.write_bytes(workspace.serialise(newest))
        self.assertEqual(self.save(), {"conflict": True})
        self.picker.reset_mock()
        self.editor._scanning = True
        with self.assertRaisesRegex(ValueError, "finish"):
            self.editor.reopen_file(1)
        self.editor._scanning = False
        reopened = self.editor.reopen_file(1)
        self.assertEqual(reopened, newest)
        with self.assertRaises(ValueError):
            self.editor.reopen_file(1)
        for copy in (False, True):
            with self.assertRaisesRegex(ValueError, "not saved"):
                self.save(copy)
        self.picker.assert_not_called()
        reopened["name"] = "Edited again"
        self.assertIs(self.editor.save(reopened, False, 2), True)
        self.assertEqual(workspace.read(self.path), reopened)

    def test_change_while_staging_keeps_external_edit_and_removes_temp(self):
        with patch.object(workspace.os, "fsync", side_effect=lambda fd: self.path.write_bytes(b"outside")):
            self.assertEqual(self.save(), {"conflict": True})
        self.assertEqual(self.path.read_bytes(), b"outside")
        self.assertEqual(list(self.folder.iterdir()), [self.path])

    @unittest.skipUnless(os.name == "posix", "Replaces an open file")
    def test_other_application_replaces_path_during_final_read(self):
        self.copy.write_bytes(b"outside")
        original = Path.open

        def swap(path, *args, **kwargs):
            stream = original(path, *args, **kwargs)
            if path == self.path.resolve() and args == ("rb",):
                self.copy.replace(self.path)
            return stream

        with patch.object(Path, "open", swap):
            self.assertEqual(self.save(), {"conflict": True})
        self.assertEqual(self.path.read_bytes(), b"outside")

    def test_new_save_as_target_appears_during_write(self):
        self.picker.return_value = self.copy
        with patch.object(workspace.os, "fsync", side_effect=lambda fd: self.copy.write_bytes(b"outside")):
            with self.assertRaisesRegex(ValueError, "destination changed"):
                self.save(copy=True)
        self.assertEqual(self.copy.read_bytes(), b"outside")
        self.assertIs(self.save(), True)
        self.assertEqual(workspace.read(self.path), self.draft)

    def test_failed_replace_does_not_advance_revision_or_leave_lock(self):
        with patch.object(workspace.os, "replace", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(OSError, "disk full"):
                self.save()
        self.assertEqual(workspace.read(self.path), self.initial)
        self.assertEqual(list(self.folder.iterdir()), [self.path])
        self.assertIs(self.save(), True)

    @unittest.skipUnless(os.name == "posix", "Windows locks with a file")
    def test_folder_that_refuses_a_lock_still_saves_and_finds_changes(self):
        import fcntl
        # Apple's SMB driver answers a folder lock with EISDIR. Other shares vary.
        for code in (errno.EISDIR, errno.ENOTSUP, errno.ENOLCK, errno.EINVAL):
            self.path.write_bytes(workspace.serialise(self.initial))
            self.picker.return_value = self.path
            self.editor.open_file(1)
            self.draft["case"]["notes"] = f"draft {code}"
            files = len(os.listdir("/dev/fd"))
            with self.subTest(errno.errorcode[code]), \
                    patch.object(fcntl, "flock", side_effect=OSError(code, os.strerror(code))) as lock:
                self.assertIs(self.save(), True)
                self.assertEqual(workspace.read(self.path), self.draft)
                self.path.write_bytes(b"outside")
                self.assertEqual(self.save(), {"conflict": True})
                self.assertEqual(self.path.read_bytes(), b"outside")
                self.picker.return_value = self.folder / f"new-{code}.beacon"
                self.assertIs(self.save(copy=True), True)
                self.assertEqual(workspace.read(self.picker.return_value), self.draft)
                self.assertEqual(lock.call_count, 3)
            self.assertEqual(len(os.listdir("/dev/fd")), files)

    @unittest.skipUnless(os.name == "posix" and os.geteuid(), "Needs an ordinary Unix user")
    def test_folder_without_read_access_still_saves(self):
        self.addCleanup(self.folder.chmod, 0o700)
        self.folder.chmod(0o300)
        self.assertIs(self.save(), True)
        self.assertEqual(workspace.read(self.path), self.draft)

    @unittest.skipUnless(os.name == "posix", "Windows locks with a file")
    def test_another_save_in_progress_still_stops_this_one(self):
        import fcntl
        other = os.open(self.folder, os.O_RDONLY)
        self.addCleanup(os.close, other)
        fcntl.flock(other, fcntl.LOCK_EX)
        with patch.object(workspace.time, "monotonic", side_effect=itertools.count()), \
                self.assertRaisesRegex(OSError, "Another save is in progress"):
            self.save()
        self.assertEqual(workspace.read(self.path), self.initial)
        fcntl.flock(other, fcntl.LOCK_UN)
        self.assertIs(self.save(), True)

    @unittest.skipUnless(os.name == "posix", "Creating symbolic links may need Windows privileges")
    def test_save_as_alias_and_retargeted_link(self):
        link = self.folder / "link.beacon"
        link.symlink_to(self.path)
        self.picker.return_value = link
        self.path.write_bytes(workspace.serialise(dict(self.initial, name="Other")))
        self.assertEqual(self.save(copy=True), {"conflict": True})
        self.assertEqual(workspace.read(self.path)["name"], "Other")
        self.draft = self.editor.open_file(1)
        self.draft["name"] = "Draft"
        self.copy.write_bytes(self.path.read_bytes())
        link.unlink()
        link.symlink_to(self.copy)
        self.assertEqual(self.save(), {"conflict": True})
        self.assertEqual(workspace.read(self.copy)["name"], "Other")
        self.assertTrue(link.is_symlink())

    def test_save_as_does_not_redirect_a_hard_link_to_the_original(self):
        os.link(self.path, self.copy)
        self.picker.return_value = self.copy
        with self.assertRaisesRegex(ValueError, "different file"):
            self.save(copy=True)
        self.assertTrue(self.copy.samefile(self.path))
        self.assertEqual(workspace.read(self.path), self.initial)

    def test_first_save_after_reset_owns_a_new_revision(self):
        self.editor.reset_file()
        self.picker.return_value = self.copy
        self.assertIs(self.editor.save(self.draft, False, 2), True)
        self.copy.unlink()
        self.assertEqual(self.editor.save(self.draft, False, 2), {"conflict": True})
        self.assertFalse(self.copy.exists())
        self.assertEqual(workspace.read(self.path), self.initial)
