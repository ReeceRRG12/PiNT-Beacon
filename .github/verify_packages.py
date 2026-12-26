"""Verify the two release formats on the native runner, using only offline fixtures."""
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["PINT_FLOW_OFFLINE"] = "1"
import package
from app import render

DIST = ROOT / "dist"
STEM = f"PiNT-Beacon-{package.VERSION}-" + ("macOS-arm64" if package.MAC else "Windows-AMD64")
PREVIEW = render(False)


def run(*args, timeout=120):
    print(*args, flush=True)
    subprocess.run(args, check=True, timeout=timeout)


def check_files(folder, runtime):
    package.check_runtime(runtime)
    for source in package.release_documents():
        assert (folder / source.name).read_bytes() == source.read_bytes()
    metadata = runtime / f"pint_flow-{package.FLOW_VERSION}.dist-info"
    assert not (metadata / "direct_url.json").exists()
    with zipfile.ZipFile(ROOT / f"vendor/pint_flow-{package.FLOW_VERSION}-py3-none-any.whl") as wheel:
        for item in ("METADATA", "licenses/LICENSE"):
            assert (metadata / item).read_bytes() == wheel.read(f"{metadata.name}/{item}")


def demo(exe):
    with tempfile.TemporaryDirectory() as tmp:
        preview = Path(tmp) / "preview.html"
        run(exe, "--preview", preview)
        assert preview.read_text(encoding="utf-8") == PREVIEW
    run(exe, "--smoke")


def check_mac(folder):
    app = folder / "PiNT Beacon.app"
    contents = app / "Contents"
    runtime = contents / "Frameworks"
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
    check_files(folder, runtime)
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == package.IDENTIFIER
    for key, value in package.mac_versions(package.VERSION).items():
        assert info[key] == value
    assert info["LSMinimumSystemVersion"] == "26.0"
    assert info["BeaconIperfSHA256"] == package.sha256(contents / "Helpers/iperf3")
    python = runtime / "Python.framework/Versions/3.14/Resources/Info.plist"
    assert plistlib.loads(python.read_bytes())["CFBundleVersion"] == "3.14.11"
    exe = contents / "MacOS/PiNT Beacon"
    for binary in (exe, contents / "Helpers/iperf3", contents / "Helpers/PiNT Beacon Radio.app/Contents/MacOS/BeaconRadio"):
        run("/usr/bin/lipo", binary, "-verify_arch", "arm64")
    demo(exe)


def check_windows(folder):
    import pefile
    app = folder / "PiNT Beacon"
    runtime = app / "_internal"
    check_files(app, runtime)
    python = Path(sys.base_prefix)
    for name, original in (("python314.dll", python / "python314.dll"),
                           ("libcrypto-3.dll", python / "DLLs/libcrypto-3.dll")):
        assert (runtime / name).read_bytes() == original.read_bytes()
    major, minor, patch = map(int, package.VERSION.split("."))
    for exe in (app / "PiNT Beacon.exe", DIST / (STEM + ".exe")):
        with pefile.PE(str(exe)) as pe:
            assert pe.FILE_HEADER.Machine == 0x8664
            fixed = pe.VS_FIXEDFILEINFO[0]
            assert fixed.FileVersionMS == fixed.ProductVersionMS == (major << 16 | minor)
            assert fixed.FileVersionLS == fixed.ProductVersionLS == patch << 16
        demo(exe)


def main():
    if not __debug__:
        raise RuntimeError("Run the checks without Python optimisation")
    lines = (DIST / "SHA256SUMS.txt").read_text().splitlines()
    targets = {STEM + ".zip", STEM + (".dmg" if package.MAC else ".exe")}
    assert len(lines) == 2
    for line in lines:
        digest, name = line.split("  ")
        targets.remove(name)
        assert package.sha256(DIST / name) == digest
        print(line, flush=True)
    (DIST / "Preview.html").write_text(PREVIEW, encoding="utf-8", newline="\n")
    archive = DIST / (STEM + ".zip")
    with tempfile.TemporaryDirectory() as tmp:
        if package.MAC:
            run("/usr/bin/ditto", "-x", "-k", archive, tmp)
            check_mac(Path(tmp))
        else:
            with zipfile.ZipFile(archive) as bundle:
                bundle.extractall(tmp)
            check_windows(Path(tmp))
    if package.MAC:
        with tempfile.TemporaryDirectory() as mount:
            run("/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, DIST / (STEM + ".dmg"))
            try:
                check_mac(Path(mount))
            finally:
                run("/usr/bin/hdiutil", "detach", mount)


if __name__ == "__main__":
    if sys.argv[1:] == ["--walkthroughs"]:
        for script in sorted((ROOT / "tests").glob("*_smoke.py")):
            if script.name != "spectrum_smoke.py":
                run(sys.executable, script, timeout=180)
    elif sys.argv[1:] == ["--spectrum-and-previews"]:
        run(sys.executable, ROOT / "tests/spectrum_smoke.py", timeout=180)
        for script in ("flow_smoke.py", "attenuation_smoke.py"):
            run(sys.executable, ROOT / "tests" / script, "--preview")
    elif len(sys.argv) == 1:
        main()
    else:
        raise SystemExit("Unknown verification stage")
