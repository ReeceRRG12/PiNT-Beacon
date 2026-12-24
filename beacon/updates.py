"""Optional release checks and verified manual downloads for PiNT Beacon only."""
import hashlib
import json
import os
import platform
import re
import shutil
import ssl
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from . import VERSION

API = "https://api.github.com/repos/ReeceRRG12/PiNT-Beacon/releases"
MAX_BYTES = 512 * 1024 * 1024


def preference():
    root = (Path(os.environ["LOCALAPPDATA"]) if sys.platform == "win32" else
            Path.home() / "Library" / "Application Support")
    return root / "PiNT Beacon" / "check-updates"


def set_preference(enabled):
    path = preference()
    if enabled:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    else:
        path.unlink(missing_ok=True)


def select(releases, system, arch):
    if system == "Darwin" and arch in ("arm64", "x86_64"):
        suffix = f"macOS-{arch}.zip"
    elif system == "Windows" and arch.lower() in ("amd64", "x86_64", "arm64", "aarch64"):
        suffix = "Windows-AMD64.zip"
    else:
        return None
    if not isinstance(releases, list):
        raise ValueError("Unexpected release list.")
    # A stable build supersedes a beta with the same numeric version.
    base, separator, _ = VERSION.partition("-")
    current = (tuple(map(int, base.split("."))), not separator)
    best = None
    for row in releases:
        if not isinstance(row, dict) or row.get("draft") or row.get("prerelease"):
            continue
        tag = row.get("tag_name")
        if not isinstance(tag, str) or not re.fullmatch(r"v[0-9]{1,9}(?:\.[0-9]{1,9}){1,2}", tag):
            continue
        parts = tuple(map(int, tag[1:].split(".")))
        parts += (0,) * (3 - len(parts))
        candidate = (parts, True)
        if candidate <= current or not isinstance(row.get("assets"), list):
            continue
        name = f"PiNT-Beacon-{tag[1:]}-{suffix}"
        for a in row["assets"]:
            if (isinstance(a, dict) and a.get("name") == name
                    and type(a.get("size")) is int and 0 < a["size"] <= MAX_BYTES
                    and type(a.get("id")) is int and a["id"] > 0
                    and isinstance(a.get("digest"), str)
                    and re.fullmatch("sha256:[0-9a-f]{64}", a["digest"])):
                current = candidate
                notes = row.get("body")
                best = dict(tag=tag, notes=notes[:4000] if isinstance(notes, str) else "", name=name,
                            size=a["size"], digest=a["digest"][7:], id=a["id"])
                break
    return best


def _check_cancel(cancelled):
    if cancelled is not None and cancelled.is_set():
        raise InterruptedError("Download cancelled.")


def https_context():
    context = ssl.create_default_context()
    # A frozen Mac app may still point to the build machine's OpenSSL prefix.
    # Keep certificate and hostname validation enabled, and respect local overrides.
    if (sys.platform == "darwin" and not context.get_ca_certs()
            and "SSL_CERT_FILE" not in os.environ and "SSL_CERT_DIR" not in os.environ):
        context.load_verify_locations(cafile="/etc/ssl/cert.pem")
    return context


def _receive(path, accept, private, consume, limit, cancelled):
    _check_cancel(cancelled)
    last_read = time.monotonic()

    def copy(stream):
        nonlocal last_read
        size = 0
        while True:
            _check_cancel(cancelled)
            chunk = stream.read1(128 * 1024)  # Return what has arrived, so Cancel is prompt.
            _check_cancel(cancelled)
            if not chunk:
                return size
            last_read = time.monotonic()
            size += len(chunk)
            if size > limit:
                raise ValueError("Unexpected release size.")
            consume(chunk)

    if not private:
        request = Request(API + path, headers={"Accept": accept, "User-Agent": "PiNT-Beacon/" + VERSION})
        with urlopen(request, timeout=20, context=https_context()) as response:
            if not response.url.startswith("https://"):
                raise ValueError("An HTTPS download is required.")
            return copy(response)

    # gh owns its credentials. Never request, read or forward its access token.
    cli = shutil.which("gh") or "/opt/homebrew/bin/gh"
    if not Path(cli).is_file():
        raise RuntimeError("For private releases install GitHub CLI and sign in first.")
    with subprocess.Popen([cli, "api", API + path, "-H", "Accept: " + accept],
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        # A stalled CLI can block a pipe read before wait(timeout) is reached.
        finished = threading.Event()

        def watch():
            while not finished.wait(0.25):
                if (cancelled and cancelled.is_set()) or time.monotonic() - last_read > 30:
                    proc.kill()
                    return

        monitor = threading.Thread(target=watch, daemon=True)
        monitor.start()
        try:
            size = copy(proc.stdout)
            code = proc.wait(timeout=20)
            _check_cancel(cancelled)
            if code:
                raise RuntimeError("Cannot read the release. Check GitHub CLI access.")
            return size
        finally:
            finished.set()
            monitor.join()
            if proc.poll() is None:
                proc.kill()


def check(cancelled=None):
    for private in (False, True):
        data = bytearray()
        try:
            _receive("?per_page=100", "application/vnd.github+json", private,
                     data.extend, 4 * 1024**2, cancelled)
        except HTTPError as exc:
            exc.close()
            if exc.code == 404 and not private:
                continue
            raise
        release = select(json.loads(data), platform.system(), platform.machine())
        if release:
            release["private"] = private
        return release


def mark(path):
    if sys.platform == "darwin":
        # CPython's os.setxattr is unavailable on macOS. Use the system tool
        # and read the value back before allowing any response bytes to be saved.
        name = "com.apple.quarantine"
        value = f"0083;{int(time.time()):x};PiNT Beacon;"
        target = os.path.abspath(path)
        try:
            subprocess.run(["/usr/bin/xattr", "-w", name, value, target],
                           capture_output=True, check=True, timeout=5)
            stored = subprocess.run(["/usr/bin/xattr", "-p", name, target],
                                    capture_output=True, check=True, timeout=5)
        except (OSError, subprocess.SubprocessError) as exc:
            raise OSError("Could not set quarantine. Choose a local Mac folder.") from exc
        if stored.stdout.rstrip(b"\r\n") != value.encode():
            raise OSError("Could not set quarantine.")
    elif sys.platform == "win32":
        zone = Path(str(path) + ":Zone.Identifier")
        value = b"[ZoneTransfer]\r\nZoneId=3\r\n"
        zone.write_bytes(value)
        if zone.read_bytes() != value:
            raise OSError("Could not mark this file. Use a local NTFS folder.")
    else:
        raise OSError("Unsupported platform.")


def download(folder, release, cancel, progress):
    _check_cancel(cancel)
    path = folder / release["name"]
    sha = hashlib.sha256()

    def write(chunk):
        output.write(chunk)
        sha.update(chunk)
        progress(output.tell() / release["size"])

    output = path.open("xb")  # Never remove a pre-existing destination on failure.
    try:
        with output:
            mark(path)
            size = _receive(f"/assets/{release['id']}", "application/octet-stream",
                            release["private"], write, release["size"], cancel)
            _check_cancel(cancel)
            if size != release["size"] or sha.hexdigest() != release["digest"]:
                raise ValueError("Release size or SHA-256 mismatch.")
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return str(path)
