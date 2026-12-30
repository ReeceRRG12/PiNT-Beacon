"""Package assembly with temporary fixtures and mocked macOS tools only."""
import plistlib
import shutil
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch

import package


class PackagingTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.output = self.root / "output"
        self.output.mkdir()
        paths = patch.multiple(package, ROOT=self.root, DIST=self.output, BUILD=self.root / "build")
        paths.start()
        self.addCleanup(paths.stop)
        self.documents = ["LICENSE", "THIRD_PARTY_NOTICES.txt"]
        for name in self.documents:
            (self.root / name).write_bytes(b"fixture")
        self.old = self.output / "prior.zip"
        self.old.write_bytes(b"original")
        self.manifest = self.output / "SHA256SUMS.txt"
        self.previous = f"{package.sha256(self.old)}  prior.zip\n"
        self.manifest.write_text(self.previous)

    def test_windows_engine_includes_runtime_and_notices(self):
        vendor = self.root / "vendor"
        vendor.mkdir()
        source = Path(__file__).resolve().parents[1] / "vendor" / "iperf-3.22.2-windows-x64.zip"
        archive = vendor / source.name
        shutil.copyfile(source, archive)
        folder = package.windows_iperf(self.output)
        self.assertEqual({p.name for p in folder.iterdir()},
                         package.WINDOWS_NOTICES | {"iperf3.exe", "cygwin1.dll"})
        archive.write_bytes(b"changed")
        with self.assertRaisesRegex(RuntimeError, "checksum"):
            package.windows_iperf(self.output)

    def test_current_release_metadata(self):
        version = package.VERSION
        self.assertEqual(version, "0.9.2")
        self.assertEqual(package.MAC_MINIMUM, "12.3")
        self.assertEqual(package.mac_versions(version),
                         {"CFBundleShortVersionString": version, "CFBundleVersion": version})
        notices = Path(__file__).resolve().parents[1] / "THIRD_PARTY_NOTICES.txt"
        self.assertEqual(notices.read_text(encoding="utf-8").splitlines()[0], f"PiNT Beacon {version}")
        guide = notices.parent / "docs" / "spectrum.md"
        self.assertIn(rf".\PiNT-Beacon-{version}-Windows-AMD64.exe --training", guide.read_text(encoding="utf-8"))
        numeric = (*map(int, version.split(".")), 0)
        for name in (package.NAME, f"PiNT-Beacon-{version}-Windows-AMD64"):
            resource = package.windows_version(self.output, name).read_text(encoding="utf-8")
            self.assertIn(f"filevers={numeric}, prodvers={numeric}, flags=0", resource)
            self.assertIn(f"StringStruct('OriginalFilename', '{name}.exe')", resource)
            for field in ("FileVersion", "ProductVersion"):
                self.assertIn(f"StringStruct('{field}', '{version}')", resource)

    def test_discovery_modules_and_licences_in_every_build(self):
        self.enterContext(patch.dict(sys.modules, flow=Mock()))
        self.enterContext(patch("beacon.flow_control.installed_version", return_value="0.6.7"))
        self.enterContext(patch("beacon.flow_control._library"))
        self.enterContext(patch.object(package, "windows_iperf", return_value=self.output))
        run = self.enterContext(patch.object(package.subprocess, "run"))
        for mac, onefile in ((True, False), (False, False), (False, True)):
            with self.subTest(mac=mac, onefile=onefile), patch.object(package, "MAC", mac):
                package.freeze(self.output, "icon", package.NAME, onefile=onefile)
                args = run.call_args.args[0]
                options = list(zip(args, args[1:]))
                self.assertIn(("--collect-submodules", "zeroconf"), options)
                self.assertIn(("--hidden-import", "ifaddr"), options)
                for dependency in ("zeroconf", "ifaddr"):
                    self.assertIn(("--copy-metadata", dependency), options)

    def test_documents_in_both_archives(self):
        for windows in (True, False):
            archive = self.root / f"{windows}.zip"
            with zipfile.ZipFile(archive, "w") as output:
                output.writestr("original", b"unchanged")
            package.add_documents(archive, windows=windows)
            with zipfile.ZipFile(archive) as result:
                self.assertEqual(result.read("original"), b"unchanged")
                for name in self.documents:
                    self.assertEqual(result.read(("PiNT Beacon/" if windows else "") + name), b"fixture")
                self.assertIsNone(result.testzip())

    def test_prior_checksum_mismatch_stops_publication(self):
        self.old.write_bytes(b"changed")
        staged = self.root / "release.dmg"
        staged.write_bytes(b"new")
        with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
            package.publish_outputs([staged])
        self.assertEqual(self.manifest.read_text(), self.previous)
        self.assertFalse((self.output / staged.name).exists())

    def test_a_package_that_was_moved_away_does_not_stop_publication(self):
        self.manifest.write_text(self.previous + "0" * 64 + "  moved.zip\n")
        staged = self.root / "release.dmg"
        staged.write_bytes(b"new")
        digest = package.sha256(staged)
        with patch("builtins.print") as said:
            package.publish_outputs([staged])
        self.assertIn("moved.zip", said.call_args_list[0].args[0])
        self.assertEqual(self.manifest.read_text(), f"{self.previous}{digest}  release.dmg\n")
        self.assertEqual((self.output / staged.name).read_bytes(), b"new")

    def test_mac_beta_build_is_distinct_from_stable(self):
        self.assertEqual(package.mac_versions("0.4.0-beta.1"),
                         {"CFBundleShortVersionString": "0.4.0", "CFBundleVersion": "0.4.0b1"})
        self.assertEqual(package.mac_versions("0.4.0"),
                         {"CFBundleShortVersionString": "0.4.0", "CFBundleVersion": "0.4.0"})
        app = self.output / "PiNT Beacon.app"
        (app / "Contents").mkdir(parents=True)
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": package.IDENTIFIER, "LSMinimumSystemVersion": package.MAC_MINIMUM,
            **package.mac_versions("0.4.0")}))
        with patch.object(package, "VERSION", "0.4.0-beta.1"), self.assertRaisesRegex(RuntimeError, "match"):
            package.mac_image(app, self.output / "beta.dmg")

    def test_changed_iperf_source_rejected_before_extraction_or_build(self):
        source = self.root / "vendor" / f"{package.IPERF_SOURCE}.tar.gz"
        source.parent.mkdir()
        source.write_bytes(b"wrong archive")
        with patch.object(package.subprocess, "run") as run, self.assertRaisesRegex(RuntimeError, "checksum"):
            package.mac_iperf(self.output)
        run.assert_not_called()

    @unittest.skipUnless(sys.platform == "darwin", "macOS package layout")
    def test_mac_minima_cover_extensionless_files_and_only_exempt_lazy_pdfium(self):
        # Real, minimal Mach-O headers. No code is compiled or run.
        def binary(name, major, minor=0, cpu=0x100000C, link_pdf=False):
            path = self.output / name
            path.parent.mkdir(parents=True, exist_ok=True)
            commands = struct.pack("<6I", 0x32, 24, 1, major << 16 | minor << 8, 0, 0)
            if link_pdf:
                commands += struct.pack("<6I24s", 0xC, 48, 24, 0, 0, 0, b"@rpath/libpdfium.dylib")
            path.write_bytes(struct.pack("<8I", 0xFEEDFACF, cpu, 0, 2, 1 + link_pdf,
                                         len(commands), 0, 0) + commands)

        binary("MacOS/PiNT Beacon", 11)
        binary("Frameworks/Python.framework/Versions/3.14/Python", 11)
        binary("Helpers/PiNT Beacon Radio.app/Contents/MacOS/BeaconRadio", 12)
        binary("Helpers/iperf3", 12, 3)
        binary(package.PDF_LIBRARY, 13)
        binary("Frameworks/plugin", 12, 3)
        with patch("builtins.print"):
            minima = package.check_mac_minima(self.output)
        self.assertEqual(len(minima), 6)
        self.assertEqual(minima["Frameworks/plugin"], "12.3")
        self.assertEqual(minima[package.PDF_LIBRARY], "13.0")
        for kwargs, reason in [({"minor": 4}, "above"), ({"cpu": 0x1000007}, "arm64"),
                               ({"link_pdf": True}, "links directly")]:
            binary("Frameworks/plugin", 12, **kwargs)
            with self.assertRaisesRegex(RuntimeError, reason):
                package.check_mac_minima(self.output)
        binary("Frameworks/plugin", 11)
        binary(package.PDF_LIBRARY, 13, 1)
        with self.assertRaisesRegex(RuntimeError, "above"):
            package.check_mac_minima(self.output)

    @unittest.skipUnless(sys.platform == "darwin", "macOS package layout")
    def test_image_only_uses_a_clean_copy_and_keeps_prior_outputs(self):
        app = self.output / "PiNT Beacon.app"
        (app / "Contents").mkdir(parents=True)
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": package.IDENTIFIER, "LSMinimumSystemVersion": "12.3",
            **package.mac_versions(package.VERSION)}))
        (app / ".DS_Store").write_bytes(b"original metadata")
        calls = []

        def tool(args, check):
            self.assertTrue(check)
            calls.append((args[0], args[1]))
            if args[0] == "/usr/bin/ditto":
                shutil.copytree(args[-2], args[-1])
            if args[1] == "create":
                volume = args[args.index("-srcfolder") + 1]
                self.assertEqual(set(p.name for p in volume.iterdir()),
                                 {app.name, "Applications", *self.documents})
                self.assertEqual((volume / "Applications").readlink(), Path("/Applications"))
                self.assertFalse((volume / app.name / ".DS_Store").exists())
                self.assertEqual(args[args.index("-format") + 1], "UDZO")
                args[-1].write_bytes(b"fixture image")

        with patch.object(sys, "argv", ["package.py", "--dmg-only"]), \
                patch.object(package, "check_mac_minima") as minima, \
                patch.object(package.subprocess, "run", side_effect=tool), \
                patch.object(package, "freeze") as freeze, patch("builtins.print"):
            package.main()
            minima.assert_called_once_with(app / "Contents")
            freeze.assert_not_called()
        self.assertEqual(calls.count(("/usr/bin/codesign", "--verify")), 2)
        self.assertEqual(calls[-1], ("/usr/bin/hdiutil", "verify"))
        self.assertEqual((app / ".DS_Store").read_bytes(), b"original metadata")
        self.assertEqual(self.old.read_bytes(), b"original")
        image, = self.output.glob("*.dmg")
        self.assertEqual(self.manifest.read_text(),
                         self.previous + f"{package.sha256(image)}  {image.name}\n")
