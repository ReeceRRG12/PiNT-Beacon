"""Local survey document and drawing storage. Keep imported data inert."""
import base64
import ctypes
import errno
import hashlib
import io
import json
import math
import os
import platform
import re
import secrets
import stat
import sys
import time
from contextlib import closing, contextmanager, suppress
from pathlib import Path
from typing import NamedTuple

from PIL import Image, ImageOps

from . import attenuation, iperf_tool, lab, walks

MAX_SIZE = 96 * 1024 * 1024
_IMAGES = ("data:image/png;base64,iVBOR", "data:image/jpeg;base64,/9j/")
PDF_MACOS_MAJOR = 13


def pdf_import_limit():
    """The bundled PDFium is loaded only for new PDF imports on supported systems."""
    if sys.platform == "darwin":
        major = platform.mac_ver()[0].split(".")[0]
        if not major.isdecimal() or int(major) < PDF_MACOS_MAJOR:
            return (f"PDF import needs macOS {PDF_MACOS_MAJOR} or later. "
                    "Export the page as PNG or JPEG in Preview, then choose that image.")
    return ""


def validate(doc):
    def require(test):
        if not test:
            raise ValueError("Invalid or incompatible Beacon workspace.")

    require(isinstance(doc, dict) and doc.get("version") == 1)
    require(doc.get("mode") in ("live", "demo") and isinstance(doc.get("name"), str))
    for key in ("measurements", "plans", "scans"):
        require(isinstance(doc.get(key), list) and all(isinstance(x, dict) for x in doc[key]))
    for key in ("case", "limits"):
        require(isinstance(doc.get(key), dict))
    for key, low, high in (("rssi", -100, -10), ("snr", 0, 80), ("secondary", -100, -10)):
        value = doc["limits"].get(key)
        require(type(value) in (int, float) and low <= value <= high)
    ids = set()
    for plan in doc["plans"]:
        require(isinstance(plan.get("id"), str) and plan["id"] not in ids)
        ids.add(plan["id"])
        require(isinstance(plan.get("name"), str) and isinstance(plan.get("image"), str))
        require(plan["image"].startswith(_IMAGES))
    if "endpoints" in doc:
        require(doc["mode"] == "live")
        iperf_tool.validate_endpoints(doc["endpoints"])
    numbers = set()
    for m in doc["measurements"]:
        require(type(m.get("id")) is int and m["id"] not in numbers)
        numbers.add(m["id"])
        require(isinstance(m.get("room"), str) and isinstance(m.get("time"), str))
        require(isinstance(m.get("samples"), list) and m["samples"])
        require(isinstance(m.get("tests"), list))
        require(all(isinstance(s, dict) for s in m["samples"] + m["tests"]))
        if "iperf" in m:
            require(doc["mode"] == "live")
            lab.pin_iperf(m)
        if m.get("plan_id") is not None:
            require(m["plan_id"] in ids)
            for axis in ("x", "y"):
                require(type(m.get(axis)) in (int, float) and 0 <= m[axis] <= 1)
    for s in doc["scans"]:
        require(isinstance(s.get("time"), str) and isinstance(s.get("radios"), list))
        require(all(isinstance(r, dict) for r in s["radios"]))
    # Legacy workspaces remain byte-for-byte untouched on open. The extension
    # is only added when the first experiment is created.
    if "walks" in doc:
        walks.validate(doc["walks"], ids, doc["mode"] == "demo")
    if "lab" in doc:
        lab.validate(doc["lab"], doc["mode"] == "demo", numbers)
    if "attenuation" in doc:
        attenuation.validate(doc["attenuation"], doc["mode"] == "demo")
    if "spectrum" in doc:
        index = doc["spectrum"]
        require(isinstance(index, dict) and type(index.get("version")) is int)
        if index["version"] == 1:  # A later version's index is kept as it is, and the page says so.
            require(isinstance(index.get("links"), list))
            for link in index["links"]:
                require(isinstance(link, dict) and link.get("origin") in ("simulated", "physical"))
                require(isinstance(link.get("id"), str) and re.fullmatch("[0-9a-f-]{36}", link["id"]))
                require(link.get("runId") is None or isinstance(link["runId"], str))
    return doc


def serialise(doc):
    data = json.dumps(validate(doc), allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
    if len(data) > MAX_SIZE:
        raise ValueError("Workspace exceeds 96 MiB. Start another survey or export the existing readings.")
    return data


class Revision(NamedTuple):
    target: Path
    digest: bytes | None  # None means the selected destination did not exist.


class StaleSurvey(Exception):
    """The survey no longer matches what this window loaded or saved."""


def read(path):
    return read_snapshot(path)[0]


def read_snapshot(path):
    target = Path(path).resolve()
    with target.open("rb") as stream:
        data = stream.read(MAX_SIZE + 1)
    if len(data) > MAX_SIZE:
        raise ValueError("Workspace exceeds 96 MiB.")
    doc = json.loads(data)
    if isinstance(doc, dict):
        lab.refresh(doc)
    serialise(doc)
    # Fingerprint the bytes we actually parsed, before any refresh or reformatting.
    return doc, Revision(target, hashlib.sha256(data).digest())


def revision_at(path):
    target = Path(path).resolve()
    try:
        with target.open("rb") as stream:
            before = os.fstat(stream.fileno())
            digest = hashlib.sha256()
            remaining = MAX_SIZE
            while chunk := stream.read(1024 * 1024):
                remaining -= len(chunk)
                if remaining < 0:
                    raise StaleSurvey
                digest.update(chunk)
            # An external editor can replace the directory entry while we read
            # the old file. Check the name and the open stream still agree.
            after = target.stat()
            if (not os.path.samestat(before, after) or Path(path).resolve() != target
                    or before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns):
                raise StaleSurvey
            return Revision(target, digest.digest())
    except FileNotFoundError:
        return Revision(target, None)
    except IsADirectoryError:
        raise StaleSurvey from None


def _lock_folder(folder):
    # The name must survive os.replace. Locking the previous file would leave
    # the replacement unprotected. Both systems release the lock on exit.
    if os.name == "nt":
        flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY
        return os.open(folder / ".pint-beacon-save.lock", flags)
    import fcntl
    # SMB shares can't lock a folder, and some folders accept files but can't be
    # opened. Save there without a lock. The revision check still finds changes.
    try:
        fd = os.open(folder, os.O_RDONLY)
    except OSError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException as exc:
        os.close(fd)
        if isinstance(exc, OSError) and not isinstance(exc, BlockingIOError):
            return None
        raise
    return fd


@contextmanager
def _save_guard(folder):
    # A simultaneous save should see the winner's revision. Never wait indefinitely.
    deadline = time.monotonic() + 1
    while True:
        try:
            fd = _lock_folder(folder)
            break
        except (FileExistsError, BlockingIOError):
            if time.monotonic() >= deadline:
                raise OSError("Another save is in progress in this folder. Try Save again.") from None
            time.sleep(0.02)
    try:
        yield
    finally:
        if fd is not None:
            os.close(fd)


def _access_rules(source, target):
    """Give a Mac file the same access list as another. None as the source clears it."""
    libc = ctypes.CDLL(None, use_errno=True)
    libc.acl_get_file.restype = libc.acl_init.restype = ctypes.c_void_p
    libc.acl_get_file.argtypes = ctypes.c_char_p, ctypes.c_int
    libc.acl_set_file.argtypes = ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p
    libc.acl_free.argtypes = ctypes.c_void_p,
    extended = 0x100  # ACL_TYPE_EXTENDED
    rules = libc.acl_get_file(os.fsencode(source), extended) if source else None
    code = ctypes.get_errno()
    if source and not rules and code != errno.ENOENT:  # ENOENT is a file without a list.
        raise OSError(code, os.strerror(code))
    # A file without a list must also lose anything it inherits from the folder.
    rules = rules or libc.acl_init(0)
    try:
        if libc.acl_set_file(os.fsencode(target), extended, rules):
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code))
    finally:
        libc.acl_free(rules)


def _match_access(original, path):
    """Copy group, access list and mode from a file to its private replacement.

    Stop at the first refusal. The replacement then stays narrower, never wider.
    """
    before = original.stat()
    mode = stat.S_IMODE(before.st_mode)
    if path.stat().st_gid != before.st_gid:
        try:
            os.chown(path, -1, before.st_gid)
        except OSError:
            mode &= ~stat.S_IRWXG  # The group bits would admit a different group.
    if sys.platform == "darwin":
        try:
            _access_rules(original, path)
        except OSError as exc:
            # Some volumes and shares have no access lists, so there is nothing to copy.
            if exc.errno not in (errno.ENOTSUP, errno.EOPNOTSUPP):
                raise
    os.chmod(path, mode)


def atomic(path, data, expected=None):
    path = Path(path)
    # Save through a link, so the shared original is the file that changes.
    target = path.resolve() if expected is not None or path.is_symlink() else path
    exists = target.exists()
    if expected is not None and (expected.target != target or exists != (expected.digest is not None)):
        raise StaleSurvey
    if exists and not os.access(target, os.W_OK):
        if expected is not None and revision_at(path) != expected:
            raise StaleSurvey
        raise PermissionError("This file is read-only. Use Save as to keep your changes in another file.")
    # Windows files take their access from the folder.
    keep = exists and os.name == "posix"
    tmp = target.with_name(f".beacon-{secrets.token_hex(8)}.tmp")

    def create(name, flags):
        # A new file follows the umask. A replacement starts private, then takes
        # the original's access, so a refused change never widens it.
        return os.open(name, flags, 0o600 if keep else 0o666)

    try:
        with open(tmp, "xb", opener=create) as output:
            if keep:
                with suppress(OSError):  # Some network shares refuse these changes.
                    _match_access(target, tmp)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        if expected is None:
            os.replace(tmp, target)
        else:
            updated = Revision(target, hashlib.sha256(data).digest())
            with _save_guard(target.parent):
                if revision_at(path) != expected:
                    raise StaleSurvey
                os.replace(tmp, target)
            return updated
    finally:
        if tmp.exists():
            if keep and sys.platform == "darwin":
                with suppress(OSError):  # A copied rule can forbid deletion.
                    _access_rules(None, tmp)
            tmp.unlink(missing_ok=True)


def _plain(image):
    """Opaque 8-bit grey or colour, on white. Convert before any resize.

    Pillow can't blend one-bit or palette pixels, so shrinking them first loses
    thin lines. Transparent areas would otherwise show the dark page behind.
    """
    if image.mode.startswith("I"):
        # 16-bit grey. A plain conversion clips almost everything to white.
        image = image.convert("I").point(lambda v: v * (1 / 257)).convert("L")
    if "A" in image.getbands() or "transparency" in image.info:
        image = image.convert("RGBA")
        page = Image.new("RGB", image.size, "white")
        page.paste(image, mask=image.getchannel("A"))
        return page
    return image.convert("L" if image.mode in ("1", "L") else "RGB")


def _encode(image):
    """PNG keeps drawings sharp. Photos and scans take far less space as JPEG."""
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    kind = "png"
    if buffer.tell() > 4 * 1024 * 1024:
        photo = io.BytesIO()
        image.save(photo, format="JPEG", quality=90)
        if photo.tell() < buffer.tell() / 2:
            buffer, kind = photo, "jpeg"
    return f"data:image/{kind};base64," + base64.b64encode(buffer.getvalue()).decode()


def drawing(path, page):
    path = Path(path)
    if path.stat().st_size > 128 * 1024 * 1024:
        raise ValueError("Drawing file exceeds 128 MiB.")
    if path.suffix.lower() == ".pdf":
        if message := pdf_import_limit():
            raise ValueError(message)
        import pypdfium2 as pdf
        with closing(pdf.PdfDocument(path)) as document:
            if type(page) is not int or not 1 <= page <= len(document):
                raise ValueError(f"Choose a page from 1 to {len(document)}.")
            with closing(document[page - 1]) as sheet:
                scale = 4096 / max(sheet.get_size())
                image = _plain(sheet.render(scale=scale).to_pil())
    else:
        with Image.open(path, formats=["PNG", "JPEG"]) as original:
            if math.prod(original.size) > 64_000_000:
                raise ValueError("Image exceeds 64 megapixels. Export a smaller copy first.")
            image = _plain(ImageOps.exif_transpose(original))
            image.thumbnail((4096, 4096))
        page = None
    return {"image": _encode(image), "name": path.stem, "page": page}
