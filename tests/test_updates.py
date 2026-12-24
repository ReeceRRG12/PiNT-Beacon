"""Offline release fixtures, including a macOS file quarantine check."""
from contextlib import ExitStack
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from beacon import updates

PAYLOAD = b"A" * (128 * 1024) + b"second chunk"
DIGEST = hashlib.sha256(PAYLOAD).hexdigest()


def release(version="0.2", platform="macOS-arm64", **overrides):
    asset = {"id": 123, "name": f"PiNT-Beacon-{version}-{platform}.zip",
             "digest": "sha256:" + DIGEST, "size": len(PAYLOAD),
             "browser_download_url": "https://ignored.invalid/archive.zip"}
    return {"tag_name": "v" + version, "assets": [asset], **overrides}


def response(data, url="https://example.invalid/content"):
    stream = io.BytesIO(data)
    stream.url = url
    return stream


class UpdateTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(updates, "VERSION", "0.1.0"))
        self.fetch = stack.enter_context(patch.object(updates, "urlopen"))
        self.cli = stack.enter_context(patch.object(updates.subprocess, "Popen"))
        self.folder = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.asset = updates.select([release()], "Darwin", "arm64")
        self.asset["private"] = False
        self.destination = self.folder / self.asset["name"]
        self.cancel = threading.Event()
        self.progress = []

    def download(self):
        return updates.download(self.folder, self.asset, self.cancel, self.progress.append)

    def test_stable_numeric_selection_and_exact_package(self):
        rows = [release("0.10", body="news"), release("0.9.1"),
                release("0.12", draft=True), release("0.13", prerelease=True),
                release("0.14-beta"), release("0.15", "macOS-x86_64"),
                release("0.16", "Windows-AMD64")]
        mac = updates.select(rows, "Darwin", "arm64")
        self.assertEqual((mac["tag"], mac["notes"]), ("v0.10", "news"))
        self.assertEqual(updates.select(rows, "Darwin", "x86_64")["tag"], "v0.15")
        for arch in ("AMD64", "ARM64"):
            self.assertEqual(updates.select(rows, "Windows", arch)["name"],
                             "PiNT-Beacon-0.16-Windows-AMD64.zip")
        self.assertIsNone(updates.select(rows, "Linux", "x86_64"))
        self.assertIsNone(updates.select(rows, "Windows", "x86"))
        self.assertIsNone(updates.select([release("0.1"), release("0.0.9")], "Darwin", "arm64"))

    def test_beta_only_offers_stable_releases_at_or_above_its_base_version(self):
        for system, arch, suffix in (("Darwin", "arm64", "macOS-arm64"),
                                     ("Windows", "AMD64", "Windows-AMD64")):
            rows = [release("0.3.0", suffix), release("0.4.0-beta.2", suffix, prerelease=True),
                    release("0.4.1", suffix, draft=True), release("0.5.0-beta.1", suffix)]
            with self.subTest(system=system), patch.object(updates, "VERSION", "0.4.0-beta.1"):
                self.assertIsNone(updates.select(rows, system, arch))
                rows.append(release("0.4.0", suffix))
                self.assertEqual(updates.select(rows, system, arch)["tag"], "v0.4.0")
                rows.insert(0, release("0.4.1", suffix))
                self.assertEqual(updates.select(rows, system, arch)["tag"], "v0.4.1")
            with patch.object(updates, "VERSION", "0.4.0"):
                self.assertIsNone(updates.select(rows[1:], system, arch))

    def test_invalid_or_oversized_assets_do_not_mask_a_usable_release(self):
        rows = [None, {}, release(assets=None), release(tag_name=4), release(assets=[None])]
        for key, value in (("id", True), ("id", -1), ("digest", None), ("digest", DIGEST),
                           ("digest", 123), ("size", updates.MAX_BYTES + 1), ("size", 0),
                           ("size", 3.5), ("name", "../package.zip")):
            invalid = release("1.0")
            invalid["assets"][0][key] = value
            rows.append(invalid)
        self.assertIsNone(updates.select(rows, "Darwin", "arm64"))
        self.assertEqual(updates.select([*rows, release()], "Darwin", "arm64")["tag"], "v0.2")

    def test_private_check_uses_cli_only_after_public_not_found(self):
        self.fetch.side_effect = HTTPError(updates.API, 404, "Not found", {}, None)
        proc = self.cli.return_value.__enter__.return_value
        proc.stdout = io.BytesIO(json.dumps([release()]).encode())
        proc.wait.return_value = 0
        with patch.object(updates.shutil, "which", return_value=__file__), \
                patch.object(updates.platform, "system", return_value="Darwin"), \
                patch.object(updates.platform, "machine", return_value="arm64"):
            result = updates.check()
        self.assertTrue(result["private"])
        self.assertEqual(self.cli.call_args.args[0], [__file__, "api", updates.API + "?per_page=100",
                                                      "-H", "Accept: application/vnd.github+json"])
        self.cli.reset_mock()
        self.fetch.side_effect = HTTPError(updates.API, 403, "Forbidden", {}, None)
        with self.assertRaises(HTTPError):
            updates.check()
        self.cli.assert_not_called()

    def test_public_check_caps_metadata_and_leaves_credentials_to_cli(self):
        with patch.object(updates.platform, "system", return_value="Darwin"), \
                patch.object(updates.platform, "machine", return_value="arm64"):
            self.fetch.return_value = response(json.dumps([release()]).encode())
            result = updates.check()
            self.assertFalse(result["private"])
            request = self.fetch.call_args.args[0]
            self.assertEqual(request.full_url, updates.API + "?per_page=100")
            self.assertFalse(request.has_header("Authorization"))
            self.cancel.set()
            with self.assertRaises(InterruptedError):
                updates.check(self.cancel)
            self.fetch.return_value = response(b"x" * (4 * 1024 * 1024 + 1))
            with self.assertRaisesRegex(ValueError, "size"):
                updates.check()
        self.cli.assert_not_called()

    def test_verified_download_uses_the_release_asset_id_and_reports_progress(self):
        self.fetch.return_value = response(PAYLOAD)
        with patch.object(updates, "mark") as mark:
            saved = self.download()
        self.assertEqual(self.fetch.call_args.args[0].full_url, updates.API + "/assets/123")
        mark.assert_called_once_with(self.destination)
        self.assertEqual(saved, str(self.destination))
        self.assertEqual(self.destination.read_bytes(), PAYLOAD)
        self.assertEqual(self.progress[-1], 1)
        self.assertTrue(0 < self.progress[0] < 1)
        self.cli.assert_not_called()

    def test_mismatch_or_insecure_response_removes_file(self):
        for data in (PAYLOAD[:-1], PAYLOAD + b"!", b"B" * len(PAYLOAD)):
            with self.subTest(size=len(data)), patch.object(updates, "mark"):
                self.fetch.return_value = response(data)
                with self.assertRaises(ValueError):
                    self.download()
                self.assertFalse(self.destination.exists())
        self.fetch.return_value = response(PAYLOAD, url="http://example.invalid")
        with patch.object(updates, "mark"), self.assertRaisesRegex(ValueError, "HTTPS"):
            self.download()
        self.assertFalse(self.destination.exists())

    def test_fail_closed_when_protection_is_unavailable_and_never_overwrite(self):
        with patch.object(updates, "mark", side_effect=OSError("no marker")):
            with self.assertRaisesRegex(OSError, "no marker"):
                self.download()
            self.assertFalse(self.destination.exists())
            self.destination.write_bytes(b"keep me")
            with self.assertRaises(FileExistsError):
                self.download()
            self.assertEqual(self.destination.read_bytes(), b"keep me")
        self.fetch.assert_not_called()

    def test_cancellation_before_fetch_and_during_download(self):
        self.cancel.set()
        with patch.object(updates, "mark"):
            with self.assertRaises(InterruptedError):
                self.download()
            self.fetch.assert_not_called()
            self.cancel.clear()
            self.fetch.return_value = response(PAYLOAD)
            with self.assertRaises(InterruptedError):
                updates.download(self.folder, self.asset, self.cancel, lambda _: self.cancel.set())
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_cancellation_interrupts_a_blocked_private_pipe(self):
        self.asset["private"] = True
        proc = self.cli.return_value.__enter__.return_value
        stopped = threading.Event()
        proc.kill.side_effect = stopped.set

        def waiting_read(_):
            self.cancel.set()
            self.assertTrue(stopped.wait(3))
            return b""

        proc.stdout.read1.side_effect = waiting_read
        with patch.object(updates, "mark"), patch.object(updates.shutil, "which", return_value=__file__):
            with self.assertRaises(InterruptedError):
                self.download()
        self.assertFalse(self.destination.exists())
        self.fetch.assert_not_called()

    def test_mac_ca_bundle_used_only_if_runtime_has_no_trust_roots_or_overrides(self):
        with patch.object(updates.sys, "platform", "darwin"), \
                patch.dict(updates.os.environ, {}, clear=True), \
                patch.object(updates.ssl, "create_default_context") as create:
            context = create.return_value
            context.get_ca_certs.return_value = []
            self.assertIs(updates.https_context(), context)
            context.load_verify_locations.assert_called_once_with(cafile="/etc/ssl/cert.pem")
            context.load_verify_locations.reset_mock()
            for name in ("SSL_CERT_FILE", "SSL_CERT_DIR"):
                with patch.dict(updates.os.environ, {name: "custom"}):
                    updates.https_context()
            context.get_ca_certs.return_value = [{}]
            updates.https_context()
            context.load_verify_locations.assert_not_called()

    def test_mac_quarantine_must_round_trip(self):
        with patch.object(updates.sys, "platform", "darwin"), \
                patch.object(subprocess, "run") as run, \
                patch.object(updates.time, "time", return_value=16):
            value = "0083;10;PiNT Beacon;"
            run.return_value.stdout = value.encode() + b"\n"
            updates.mark(self.destination)
            self.assertEqual(run.call_args_list[0].args[0],
                             ["/usr/bin/xattr", "-w", "com.apple.quarantine", value, str(self.destination)])
            self.assertEqual(run.call_args_list[1].args[0],
                             ["/usr/bin/xattr", "-p", "com.apple.quarantine", str(self.destination)])
            run.return_value.stdout = b""
            with self.assertRaises(OSError):
                updates.mark(self.destination)

    def test_mac_xattr_error_cancels_before_transfer(self):
        with patch.object(updates.sys, "platform", "darwin"), \
                patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "xattr")):
            with self.assertRaisesRegex(OSError, "quarantine"):
                self.download()
            self.fetch.assert_not_called()
            self.assertFalse(self.destination.exists())

    def test_windows_internet_zone_must_round_trip(self):
        with patch.object(updates.sys, "platform", "win32"), \
                patch.object(Path, "write_bytes", autospec=True) as write, \
                patch.object(Path, "read_bytes", autospec=True) as read:
            marker = b"[ZoneTransfer]\r\nZoneId=3\r\n"
            read.return_value = marker
            updates.mark(self.destination)
            write.assert_called_once_with(Path(str(self.destination) + ":Zone.Identifier"), marker)
            read.return_value = marker.replace(b"=3", b"=30")
            with self.assertRaises(OSError):
                updates.mark(self.destination)


@unittest.skipUnless(sys.platform == "darwin", "macOS extended attributes")
class MacDownloadTests(unittest.TestCase):
    def test_quarantine_survives_writing_the_download(self):
        with tempfile.TemporaryDirectory(prefix="Beacon download ") as directory, \
                patch.object(updates, "urlopen", return_value=response(PAYLOAD)):
            asset = release("99.0.0")["assets"][0].copy()
            asset.update(digest=DIGEST, private=False)
            path = Path(updates.download(Path(directory), asset, threading.Event(), lambda _: None))
            self.assertEqual(path.read_bytes(), PAYLOAD)
            attr = subprocess.check_output(["/usr/bin/xattr", "-p", "com.apple.quarantine", path])
            self.assertRegex(attr.strip(), rb"^0083;[0-9a-f]+;PiNT Beacon;$")
