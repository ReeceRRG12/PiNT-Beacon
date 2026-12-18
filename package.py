"""Build locally on the target OS. No publication, installation or radio access."""

import argparse
import hashlib
import math
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import zipfile

from PIL import Image, ImageDraw

from beacon import VERSION

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / "build" / "packaging"
DIST = ROOT / "dist"
NAME = "PiNT Beacon"
IDENTIFIER = "com.pinetworktools.beacon"
MAC = sys.platform == "darwin"


def icon(path):
    """Render the UI's beacon mark at native desktop icon sizes."""
    image = Image.new("RGBA", (2048, 2048))
    draw = ImageDraw.Draw(image)
    pad = 200 if path.suffix == ".icns" else 92
    draw.rounded_rectangle((pad, pad, 2048-pad, 2048-pad), radius=370,
                           fill="#101923", outline="#273947", width=18)
    mint = "#47e2bc"
    scale = (2048 - 2 * pad) / 42
    x, y = 1024, 1024 - 3 * scale
    weight = round(3.3 * scale)

    def dot(cx, cy, radius):
        draw.ellipse((cx-radius, cy-radius, cx+radius, cy+radius), fill=mint)

    for radius in (9.3 * scale, 15.5 * scale):
        outer = radius + weight / 2
        bounds = (x - outer, y - outer, x + outer, y + outer)
        for angle in (0, 180):
            draw.arc(bounds, angle - 45, angle + 45, fill=mint, width=weight)
            for t in (angle - 45, angle + 45):
                dot(x + radius * math.cos(math.radians(t)), y + radius * math.sin(math.radians(t)),
                    weight / 2)
    draw.line((x, y, x, y + scale * 16), fill=mint, width=weight)
    dot(x, y, 4.4 * scale)
    dot(x, y + scale * 16, weight/2)
    image.resize((1024, 1024), Image.Resampling.LANCZOS).save(path)


def freeze(staging, artwork, name, onefile=False):
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--windowed", "--noupx",
            "--onefile" if onefile else "--onedir", "--name", name, "--icon", artwork,
            "--specpath", BUILD, "--workpath", BUILD / "work", "--distpath", staging,
            "--add-data", f"{ROOT / 'ui'}:ui", "--exclude-module", "webview.platforms.qt",
            "--exclude-module", "webview.platforms.gtk", "--log-level", "WARN"]
    if MAC:
        args.extend(["--osx-bundle-identifier", IDENTIFIER, "--target-arch", platform.machine(),
                     "--exclude-module", "beacon.windows"])
    else:
        args.extend(["--hidden-import", "clr", "--exclude-module", "beacon.macos"])
    subprocess.run([*args, "app.py"], cwd=ROOT, check=True,
                   env={**os.environ, "PYINSTALLER_CONFIG_DIR": str(BUILD / "cache")})


def check_runtime(root):
    required = ["webview/js/api.js", "pypdfium2_raw/version.json"]
    if MAC:
        required.append("pypdfium2_raw/libpdfium.dylib")
    else:
        required.extend(["pypdfium2_raw/pdfium.dll", "webview/lib/Microsoft.Web.WebView2.Core.dll",
                         "webview/lib/runtimes/win-x64/native/WebView2Loader.dll"])
    for relative in required:
        if not (root / relative).is_file():
            raise RuntimeError(f"Missing runtime file {relative}")
    for source in (ROOT / "ui").iterdir():
        if source.suffix in (".html", ".js", ".css"):
            if (root / "ui" / source.name).read_bytes() != source.read_bytes():
                raise RuntimeError(f"Bundled UI differs from {source.name}")


def mac_bundle(staging, archive):
    from PyInstaller.utils.osx import macosx_version_min
    from beacon.macos import prepare

    app = staging / f"{NAME}.app"
    contents = app / "Contents"
    check_runtime(contents / "Frameworks")
    helper = prepare()
    shutil.copytree(helper, contents / "Helpers" / helper.name)
    binaries = [p for p in contents.rglob("*") if not p.is_symlink() and p.is_file()
                and (p.suffix in {".dylib", ".so"} or p.name in {NAME, "Python", "BeaconRadio"})]
    minimum = max(macosx_version_min(str(path)) for path in binaries)
    target = ".".join(map(str, minimum if minimum[2] else minimum[:2]))
    print(f"Minimum macOS version from bundled binaries: {target}")
    info = contents / "Info.plist"
    settings = plistlib.loads(info.read_bytes())
    settings.update(CFBundleShortVersionString=VERSION, CFBundleVersion=VERSION,
                    LSMinimumSystemVersion=target, NSHighResolutionCapable=True,
                    NSLocalNetworkUsageDescription="Run throughput tests against a local server you choose.")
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
    if info.get("CFBundleIdentifier") != IDENTIFIER or info.get("CFBundleShortVersionString") != VERSION:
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
