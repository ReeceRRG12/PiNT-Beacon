"""Build locally on the target OS. No publication, installation or radio access."""

import argparse
import hashlib
import io
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import sysconfig
import tarfile
import tempfile
import zipfile

from PIL import Image

from beacon import VERSION
from beacon.flow_control import FLOW_VERSION

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / "build" / "packaging"
DIST = ROOT / "dist"
NAME = "PiNT Beacon"
IDENTIFIER = "com.pinetworktools.beacon"
MAC = sys.platform == "darwin"
# Monterey 12.3 ships WebKit 15.4, including native modal dialogues.
MAC_MINIMUM = "12.3"
PDF_LIBRARY = "Frameworks/pypdfium2_raw/libpdfium.dylib"
RADIO_APP = "Helpers/PiNT Beacon Radio.app"
IPERF_SOURCE = "iperf-3.22.2"
IPERF_SHA256 = "b9c1cc6c7e16152e0fff7921bd3a88d9d242c4670edf4df6ef815e89d9b260a4"
WINDOWS_ENGINE_SHA256 = "cdaf34edcadd6d3fa8122091b757d7e3422262f915f910ce91f170456ba046bb"
WINDOWS_NOTICES = {"IPERF3-LICENSE.txt", "CYGWIN_LICENSE", "COPYING", "COPYING.LIB", "COPYING.NEWLIB"}


def windows_iperf(staging):
    """Keep the verified standalone PE and Cygwin runtime together as data."""
    from beacon.iperf_tool import WINDOWS_ENGINE, verify_windows_engine
    archive = (ROOT / "vendor" / f"{IPERF_SOURCE}-windows-x64.zip").read_bytes()
    if hashlib.sha256(archive).hexdigest() != WINDOWS_ENGINE_SHA256:
        raise RuntimeError("Windows iPerf3 archive checksum mismatch.")
    folder = staging / "engine"
    folder.mkdir(exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(archive)) as payload:
        names = WINDOWS_NOTICES | set(WINDOWS_ENGINE)
        if sorted(payload.namelist()) != sorted(names):
            raise RuntimeError("Unexpected Windows iPerf3 files.")
        for name in names:
            (folder / name).write_bytes(payload.read(name))
    verify_windows_engine(folder.resolve())
    return folder


def icon(path):
    """Package the Beacon artwork with the original platform-specific margins."""
    padding = 100 if path.suffix == ".icns" else 46
    size = 1024 - 2 * padding
    canvas = Image.new("RGBA", (1024, 1024))
    with Image.open(ROOT / "beacon.png") as artwork:
        tile = artwork.resize((size, size), Image.Resampling.LANCZOS)
        canvas.paste(tile, (padding, padding))
    canvas.save(path)


def windows_version(staging, name):
    """Give both Windows executables the app version shown in Settings."""
    base, beta, number = VERSION.partition("-beta.")
    parts = (*map(int, base.split(".")), int(number or 0))
    path = staging / "Beacon.version"
    path.write_text(f"""VSVersionInfo(
    ffi=FixedFileInfo(filevers={parts!r}, prodvers={parts!r}, flags={2 if beta else 0}),
    kids=[
        StringFileInfo([StringTable('080904B0', [
            StringStruct('FileDescription', {NAME!r}),
            StringStruct('FileVersion', {VERSION!r}),
            StringStruct('OriginalFilename', {name + '.exe'!r}),
            StringStruct('ProductName', {NAME!r}),
            StringStruct('ProductVersion', {VERSION!r})
        ])]),
        VarFileInfo([VarStruct('Translation', [2057, 1200])])
    ])""", encoding="utf-8")
    return path


def freeze(staging, artwork, name, onefile=False):
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--windowed", "--noupx",
            "--onefile" if onefile else "--onedir", "--name", name, "--icon", artwork,
            "--specpath", BUILD, "--workpath", BUILD / "work", "--distpath", staging,
            "--add-data", f"{ROOT / 'ui'}:ui", "--exclude-module", "webview.platforms.qt",
            "--exclude-module", "webview.platforms.gtk", "--log-level", "WARN"]
    # Frozen builds ship the pinned native engine and the existing controller.
    from beacon.flow_control import _library, installed_version
    if installed_version() != FLOW_VERSION:
        raise RuntimeError(f"Install the bundled PiNT Flow {FLOW_VERSION} wheel before packaging.")
    from flow import native
    if not all(callable(getattr(native, name, None)) for name in ("run_ip", "speed_plan")):
        raise RuntimeError(f"This build requires PiNT Flow {FLOW_VERSION} with LAN speed test support.")
    _library()
    args.extend(["--copy-metadata", "pint-flow", "--hidden-import", "flow.control",
                 "--hidden-import", "flow.storage", "--hidden-import", "flow.model",
                 "--hidden-import", "flow.native", "--hidden-import", "flow.network"])
    # Compiled zeroconf modules import peers that PyInstaller cannot see.
    args.extend(["--collect-submodules", "zeroconf", "--hidden-import", "ifaddr",
                 "--copy-metadata", "zeroconf", "--copy-metadata", "ifaddr"])
    if MAC:
        args.extend(["--osx-bundle-identifier", IDENTIFIER, "--target-arch", platform.machine(),
                     "--exclude-module", "beacon.windows"])
    else:
        args.extend(["--version-file", windows_version(staging, name),
                     "--hidden-import", "clr", "--exclude-module", "beacon.macos",
                     "--add-data", f"{windows_iperf(staging)}:engine"])
    subprocess.run([*args, "app.py"], cwd=ROOT, check=True,
                   env={**os.environ, "PYINSTALLER_CONFIG_DIR": str(BUILD / "cache")})


def check_runtime(root):
    required = ["webview/js/api.js", "pypdfium2_raw/version.json",
                "zeroconf-0.154.1.dist-info/licenses/COPYING", "ifaddr-0.2.0.dist-info/LICENSE.txt"]
    if MAC:
        required.append("pypdfium2_raw/libpdfium.dylib")
    else:
        from beacon.iperf_tool import verify_windows_engine
        verify_windows_engine((root / "engine").resolve())
        required.extend(f"engine/{name}" for name in WINDOWS_NOTICES)
        required.extend(["pypdfium2_raw/pdfium.dll", "webview/lib/Microsoft.Web.WebView2.Core.dll",
                         "webview/lib/runtimes/win-x64/native/WebView2Loader.dll"])
    if not (root / f"pint_flow-{FLOW_VERSION}.dist-info/METADATA").is_file():
        raise RuntimeError(f"Missing PiNT Flow {FLOW_VERSION} runtime metadata.")
    for relative in required:
        if not (root / relative).is_file():
            raise RuntimeError(f"Missing runtime file {relative}")
    for source in (ROOT / "ui").rglob("*"):
        if source.suffix in (".html", ".js", ".css", ".svg", ".json"):
            if (root / source.relative_to(ROOT)).read_bytes() != source.read_bytes():
                raise RuntimeError(f"Bundled UI differs from {source.name}")


def mac_versions(version):
    """Keep the release number numeric and encode beta builds in CFBundleVersion."""
    base, beta, number = version.partition("-beta.")
    return {"CFBundleShortVersionString": base,
            "CFBundleVersion": f"{base}b{number}" if beta else base}


def mac_iperf(contents):
    """Build the pinned source locally. Nothing is installed on the host."""
    archive = (ROOT / "vendor" / f"{IPERF_SOURCE}.tar.gz").read_bytes()
    if hashlib.sha256(archive).hexdigest() != IPERF_SHA256:
        raise RuntimeError("iPerf3 source checksum mismatch.")
    target = contents / "Helpers" / "iperf3"
    # libtool needs a clean build directory without spaces in its path.
    with tempfile.TemporaryDirectory(prefix="beacon-iperf-") as folder:
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as source:
            source.extractall(folder, filter="data")
        root = Path(folder) / IPERF_SOURCE
        env = {**os.environ, "CC": "/usr/bin/clang", "MACOSX_DEPLOYMENT_TARGET": MAC_MINIMUM,
               "CFLAGS": f"-O2 -mmacosx-version-min={MAC_MINIMUM} -Werror=unguarded-availability"}
        subprocess.run(["./configure", "--without-openssl", "--disable-shared"],
                       cwd=root, env=env, check=True)
        subprocess.run(["/usr/bin/make", "-C", "src", "-j4", "iperf3"], cwd=root, env=env, check=True)
        shutil.copy(root / "src" / "iperf3", target)
        shutil.copyfile(root / "LICENSE", contents / "Resources" / "iPerf3-LICENSE.txt")
    subprocess.run(["/usr/bin/lipo", target, "-verify_arch", platform.machine()], check=True)
    links = subprocess.check_output(["/usr/bin/otool", "-L", target], text=True).splitlines()[1:]
    if any(not line.strip().startswith(("/usr/lib/", "/System/Library/")) for line in links):
        raise RuntimeError("Bundled iPerf3 requires a non-system library.")
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", target], check=True)
    version = subprocess.check_output([target, "--version"], text=True).splitlines()[0].split()
    if version[:2] != ["iperf", IPERF_SOURCE.removeprefix("iperf-")]:
        raise RuntimeError("Unexpected bundled iPerf3 version.")
    return target


def check_mac_minima(contents):
    """Inspect the actual arm64 load commands, including extensionless binaries."""
    from macholib import mach_o
    from macholib.MachO import MachO
    from beacon.workspace import PDF_MACOS_MAJOR

    required = {f"MacOS/{NAME}", f"{RADIO_APP}/Contents/MacOS/BeaconRadio", "Helpers/iperf3",
                "Frameworks/Python.framework/Versions/3.14/Python", PDF_LIBRARY}
    target = (*map(int, MAC_MINIMUM.split(".")), 0)
    # PyInstaller targets a single architecture. Never take the lowest of several slices.
    magic = {mach_o.MH_MAGIC, mach_o.MH_MAGIC_64, mach_o.MH_CIGAM, mach_o.MH_CIGAM_64,
             mach_o.FAT_MAGIC, mach_o.FAT_MAGIC_64, mach_o.FAT_CIGAM, mach_o.FAT_CIGAM_64}
    minima = {}
    for path in sorted(contents.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        name = path.relative_to(contents).as_posix()
        with path.open("rb") as stream:
            if int.from_bytes(stream.read(4), "big") not in magic:
                if path.suffix in {".so", ".dylib"} or name in required:
                    raise RuntimeError(f"Expected a Mach-O binary at {name}")
                continue
        headers = MachO(str(path)).headers
        if len(headers) != 1 or mach_o.CPU_TYPE_NAMES.get(headers[0].header.cputype) != "ARM64":
            raise RuntimeError(f"Expected a thin arm64 binary at {name}")
        header = headers[0]
        versions = []
        for cmd, info, _ in header.commands:
            if cmd.cmd == mach_o.LC_VERSION_MIN_MACOSX:
                versions.append(info.version)
            elif cmd.cmd == mach_o.LC_BUILD_VERSION and info.platform == mach_o.PLATFORM_MACOS:
                versions.append(info.minos)
        if len(versions) != 1 or not versions[0]:
            raise RuntimeError(f"Missing or ambiguous macOS minimum at {name}")
        raw = versions[0]
        minimum = (raw >> 16, (raw >> 8) & 255, raw & 255)
        # The only permitted exception is loaded by workspace.drawing after its OS check.
        if any(Path(lib).name == "libpdfium.dylib" for _, _, lib in header.walkRelocatables()):
            raise RuntimeError(f"{name} links directly to optional PDFium")
        limit = (PDF_MACOS_MAJOR, 0, 0) if name == PDF_LIBRARY else target
        if minimum > limit:
            raise RuntimeError(f"{name} requires macOS {minimum}, above {limit}")
        minima[name] = ".".join(map(str, minimum if minimum[2] else minimum[:2]))
    missing = required - minima.keys()
    if missing:
        raise RuntimeError(f"Missing Mac binaries: {sorted(missing)}")
    print(f"Checked {len(minima)} arm64 binaries for macOS {MAC_MINIMUM} (PDF import from {PDF_MACOS_MAJOR}).")
    return minima


def mac_bundle(staging, archive):
    from beacon.flow_discovery import SERVICE_TYPE
    from beacon.macos import prepare

    app = staging / f"{NAME}.app"
    contents = app / "Contents"
    check_runtime(contents / "Frameworks")
    helper = prepare()
    shutil.copytree(helper, contents / "Helpers" / helper.name)
    client = mac_iperf(contents)
    check_mac_minima(contents)
    info = contents / "Info.plist"
    settings = plistlib.loads(info.read_bytes())
    settings.update(**mac_versions(VERSION),
                    BeaconIperfSHA256=sha256(client),
                    LSMinimumSystemVersion=MAC_MINIMUM, NSHighResolutionCapable=True,
                    NSBonjourServices=[SERVICE_TYPE.removesuffix(".local.")],
                    NSLocalNetworkUsageDescription="Find PiNT Flow servers on your local network "
                                                   "and run tests against the server you choose.")
    info.write_bytes(plistlib.dumps(settings))
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", app], check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True)
    subprocess.run(["/usr/bin/ditto", "-c", "-k", "--keepParent", app, archive], check=True)

    return app


def release_documents():
    documents = [ROOT / "LICENSE", ROOT / "THIRD_PARTY_NOTICES.txt"]
    for document in documents:
        if not document.is_file() or not document.stat().st_size:
            raise RuntimeError(f"Missing release document {document.name}")
    return documents


def add_documents(archive, *, windows):
    """Include licences in a staged ZIP without modifying the signed app."""
    documents = release_documents()
    prefix = f"{NAME}/" if windows else ""
    with zipfile.ZipFile(archive, "a", compression=zipfile.ZIP_DEFLATED) as package:
        if any(prefix + document.name in package.namelist() for document in documents):
            raise RuntimeError(f"Release documents already present in {archive.name}")
        for document in documents:
            package.write(document, prefix + document.name)


def mac_image(app, image):
    """Create a compressed, read-only image from a copy of a signed app."""
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    expected = {"CFBundleIdentifier": IDENTIFIER, "LSMinimumSystemVersion": MAC_MINIMUM,
                **mac_versions(VERSION)}
    if any(info.get(key) != value for key, value in expected.items()):
        raise RuntimeError("The application does not match this PiNT Beacon release.")
    verify = ["/usr/bin/codesign", "--verify", "--deep", "--strict"]
    subprocess.run([*verify, app], check=True)
    subprocess.run(["/usr/bin/lipo", app / "Contents/MacOS" / NAME,
                    "-verify_arch", platform.machine()], check=True)

    # Only explicitly selected payloads belong on the volume. Do not copy
    # Finder metadata, ACLs or resource forks from the build machine.
    volume = image.parent / "volume"
    volume.mkdir()
    for document in release_documents():
        shutil.copyfile(document, volume / document.name)
    staged = volume / app.name
    subprocess.run(["/usr/bin/ditto", "--norsrc", "--noextattr", "--noacl", app, staged],
                   check=True)
    for pattern in (".DS_Store", "._*"):
        for metadata in staged.rglob(pattern):
            metadata.unlink()
    subprocess.run([*verify, staged], check=True)
    (volume / "Applications").symlink_to("/Applications", target_is_directory=True)
    subprocess.run(["/usr/bin/hdiutil", "create", "-volname", NAME, "-fs", "HFS+",
                    "-srcfolder", volume, "-scrub", "-format", "UDZO",
                    "-imagekey", "zlib-level=9", image], check=True)
    subprocess.run(["/usr/bin/hdiutil", "verify", image], check=True)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def publish_outputs(outputs):
    """Keep checksums for other verified packages when building one target."""
    manifest = DIST / "SHA256SUMS.txt"
    checksums = {}
    replacements = {path.name for path in outputs}
    if manifest.exists():
        for line in manifest.read_text(encoding="utf-8").splitlines():
            expected, separator, name = line.partition("  ")
            if not separator or not name or Path(name).name != name:
                raise RuntimeError("Invalid package entry in SHA256SUMS.txt")
            if name not in replacements:
                if not (DIST / name).exists():
                    print(f"{name} is no longer in {DIST.name}/. Left out of {manifest.name}.")
                    continue
                if sha256(DIST / name) != expected:
                    raise RuntimeError(f"Existing package checksum mismatch for {name}")
                checksums[name] = expected
    for output in outputs:
        destination = DIST / output.name
        checksums[output.name] = sha256(output)
        output.replace(destination)
        if sha256(destination) != checksums[output.name]:
            raise RuntimeError(f"Package checksum mismatch for {output.name}")
        print(destination)
    staged = outputs[0].parent / manifest.name
    staged.write_text("".join(f"{digest}  {name}\n" for name, digest in checksums.items()),
                      encoding="utf-8")
    staged.replace(manifest)


def publish_app(app):
    # Only replace our own previous output after the new app and ZIP pass verification.
    destination = DIST / app.name
    previous = app.parent / "previous.app"
    if destination.exists():
        old = plistlib.loads((destination / "Contents/Info.plist").read_bytes())
        if old.get("CFBundleIdentifier") != IDENTIFIER:
            raise RuntimeError(f"Another application is present at {destination}")
        destination.rename(previous)
    try:
        app.rename(destination)
    except OSError:
        if previous.exists():
            previous.rename(destination)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--onefile", action="store_true", help="Also build a standalone Windows EXE")
    parser.add_argument("--dmg-only", action="store_true",
                        help="Create a macOS DMG from dist/PiNT Beacon.app without rebuilding it")
    args = parser.parse_args()
    if MAC and args.onefile:
        parser.error("--onefile is only available on Windows")
    if not MAC and args.dmg_only:
        parser.error("--dmg-only is only available on macOS")
    if not MAC and sysconfig.get_platform() != "win-amd64":
        parser.error("Build on macOS or use x64 Python on Windows")
    BUILD.mkdir(parents=True, exist_ok=True)
    DIST.mkdir(exist_ok=True)
    platform_name = f"macOS-{platform.machine()}" if MAC else "Windows-AMD64"
    stem = f"PiNT-Beacon-{VERSION}-{platform_name}"
    with tempfile.TemporaryDirectory(dir=BUILD) as folder:
        staging = Path(folder)
        image = staging / f"{stem}.dmg"
        if args.dmg_only:
            check_mac_minima(DIST / f"{NAME}.app" / "Contents")
            mac_image(DIST / f"{NAME}.app", image)
            publish_outputs([image])
            return

        from app import render
        render()  # Check every UI source before starting the build, without opening a window.
        artwork = BUILD / ("Beacon.icns" if MAC else "Beacon.ico")
        icon(artwork)
        freeze(staging, artwork, NAME)
        archive = staging / f"{stem}.zip"
        outputs = [archive]
        if MAC:
            app = mac_bundle(staging, archive)
            mac_image(app, image)
            outputs.append(image)
        else:
            check_runtime(staging / NAME / "_internal")
            shutil.make_archive(str(staging / stem), "zip", staging, NAME)
            if args.onefile:
                freeze(staging, artwork, stem, onefile=True)
                outputs.append(staging / f"{stem}.exe")
        add_documents(archive, windows=not MAC)
        with zipfile.ZipFile(archive) as package:
            if package.testzip() is not None:
                raise RuntimeError("Archive verification failed.")
        if MAC:
            publish_app(app)
        publish_outputs(outputs)


if __name__ == "__main__":
    main()
