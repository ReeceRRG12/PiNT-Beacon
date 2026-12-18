import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from beacon import preferences, updates


DEFAULTS = {"theme": "midnight", "band": "auto", "minRssi": None, "duration": 10}


class PreferenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.flag = Path(temp.name) / "settings" / "check-updates"
        self.path = self.flag.with_name("preferences.json")
        mocked = patch.object(updates, "preference", return_value=self.flag)
        mocked.start()
        self.addCleanup(mocked.stop)

    def test_missing_file_gives_independent_defaults_without_writing(self):
        first = preferences.load()
        self.assertEqual(first, DEFAULTS)
        first["theme"] = "dusk"
        self.assertEqual(preferences.load(), DEFAULTS)
        self.assertFalse(self.path.parent.exists())

    def test_round_trip_preserves_update_consent(self):
        settings = {"theme": "daylight", "band": "2.4", "minRssi": -67, "duration": 30}
        saved = preferences.save(settings)
        self.assertEqual(saved, settings)
        self.assertFalse(self.flag.exists())
        self.assertEqual(json.loads(self.path.read_bytes()), settings)
        settings["theme"] = "dusk"
        self.assertEqual(preferences.load(), saved)
        self.flag.touch()
        for minimum in (None, -90, -85, -80, -75, -70, -67, -65, -60, -55, -50):
            updated = dict(settings, minRssi=minimum)
            self.assertEqual(preferences.save(updated), updated)
            self.assertEqual(preferences.load(), updated)
        self.assertTrue(self.flag.exists())

    def test_strict_validation_keeps_previous_settings(self):
        preferences.save(DEFAULTS)
        before = self.path.read_bytes()
        invalid = [None, [], {}, dict(DEFAULTS, updates=True), dict(DEFAULTS, theme="light"),
                   dict(DEFAULTS, band=5), dict(DEFAULTS, band="all"), dict(DEFAULTS, duration=True),
                   dict(DEFAULTS, duration=10.0), dict(DEFAULTS, duration=20),
                   dict(DEFAULTS, minRssi=-66), dict(DEFAULTS, minRssi=-67.0),
                   dict(DEFAULTS, minRssi="-67"), dict(DEFAULTS, minRssi=[])]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError):
                preferences.save(value)
            self.assertEqual(self.path.read_bytes(), before)

    def test_bad_storage_falls_back_without_overwriting(self):
        self.path.parent.mkdir()
        for data in (b"{", b"\xff", b"[]", b"{}", b"[" * 4097,
                     json.dumps(dict(DEFAULTS, band="invalid")).encode()):
            self.path.write_bytes(data)
            self.assertEqual(preferences.load(), DEFAULTS)
            self.assertEqual(self.path.read_bytes(), data)

    def test_failed_atomic_write_is_reported(self):
        preferences.save(DEFAULTS)
        with patch.object(preferences.workspace, "atomic", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(OSError, "disk full"):
                preferences.save(dict(DEFAULTS, band="6", duration=15))
        self.assertEqual(preferences.load(), DEFAULTS)
