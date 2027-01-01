"""Offline checks for the isolated signing job. Never use the local keychain."""
import hashlib
import importlib.util
import os
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

from beacon import VERSION, updates

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("sign_macos", ROOT / ".github/sign_macos.py")
signer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signer)


class SigningTests(unittest.TestCase):
    def test_helper_digest_is_sealed_after_nested_signing(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / signer.APP.name
            client = app / "Contents/Helpers/iperf3"
            client.parent.mkdir(parents=True)
            client.write_bytes(b"original")
            plist = app / "Contents/Info.plist"
            plist.write_bytes(plistlib.dumps({"BeaconIperfSHA256": signer.iperf_hash(app)}))

            def sign(*args):
                self.assertEqual(args[:3], ("codesign", "--options", "runtime"))
                if args[-1] == client:
                    client.write_bytes(b"signed")
                else:
                    self.assertEqual(args[-1], app)
                    self.assertEqual(plistlib.loads(plist.read_bytes())["BeaconIperfSHA256"],
                                     hashlib.sha256(b"signed").hexdigest())

            with patch.object(signer, "run", side_effect=sign) as calls:
                signer.sign_app(app, [client, app], ())
                self.assertEqual(calls.call_count, 2)

    def test_local_signing_refused_before_keychain_access(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(signer, "run") as run:
            with self.assertRaisesRegex(SystemExit, "Hosted dispatch only"):
                signer.main("sign")
            run.assert_not_called()

    def test_final_zip_is_submitted_without_stapling_container(self):
        conf = dict.fromkeys(signer.KEYS, "fixture")
        with patch.object(signer, "run", return_value='{"status":"Accepted","id":"ok"}') as run:
            archive = f"PiNT-Beacon-{VERSION}-macOS-arm64.zip"
            self.assertEqual(signer.notarize(archive, None, conf), "ok")
            self.assertEqual(run.call_count, 1)
            self.assertEqual(run.call_args.args[:4], ("xcrun", "notarytool", "submit", archive))
        assets = [{"name": archive, "size": 1, "id": 1, "digest": "sha256:" + "0" * 64}]
        with patch.object(updates, "VERSION", "0.9.3"):
            rows = [{"tag_name": "v" + VERSION, "assets": assets}]
            self.assertEqual(updates.select(rows, "Darwin", "arm64")["name"], archive)
            self.assertIsNone(updates.select(rows, "Darwin", "x86_64"))
