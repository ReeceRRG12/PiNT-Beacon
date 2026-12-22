"""Local survey document and drawing storage. Keep imported data inert."""
import base64
import io
import json
import math
import os
import secrets
import stat
from contextlib import closing, suppress
from pathlib import Path

from PIL import Image, ImageOps

from . import attenuation, iperf_tool, lab

MAX_SIZE = 96 * 1024 * 1024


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
        require(plan["image"].startswith("data:image/png;base64,iVBOR"))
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
    if "lab" in doc:
        lab.validate(doc["lab"], doc["mode"] == "demo", numbers)
    if "attenuation" in doc:
        attenuation.validate(doc["attenuation"], doc["mode"] == "demo")
    return doc


def serialise(doc):
    data = json.dumps(validate(doc), allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
    if len(data) > MAX_SIZE:
        raise ValueError("Workspace exceeds 96 MiB. Start another survey or export the existing readings.")
    return data


def read(path):
    with Path(path).open("rb") as stream:
        data = stream.read(MAX_SIZE + 1)
    if len(data) > MAX_SIZE:
        raise ValueError("Workspace exceeds 96 MiB.")
    doc = json.loads(data)
    serialise(doc)
    return doc


def atomic(path, data):
    path = Path(path)
    # Save through a link, so the shared original is the file that changes.
    target = path.resolve() if path.is_symlink() else path
    # Windows files take their access from the folder.
    mode = stat.S_IMODE(target.stat().st_mode) if os.name == "posix" and target.exists() else None
    tmp = target.with_name(f".beacon-{secrets.token_hex(8)}.tmp")

    def create(name, flags):
        # A new file follows the umask. A replacement starts private, then takes
        # the original mode, so a refused change never widens access.
        return os.open(name, flags, 0o666 if mode is None else 0o600)

    try:
        with open(tmp, "xb", opener=create) as output:
            if mode is not None:
                with suppress(OSError):  # Some network shares refuse mode changes.
                    os.chmod(tmp, mode)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)


def drawing(path, page):
    path = Path(path)
    if path.stat().st_size > 128 * 1024 * 1024:
        raise ValueError("Drawing file exceeds 128 MiB.")
    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdf
        with closing(pdf.PdfDocument(path)) as document:
            if type(page) is not int or not 1 <= page <= len(document):
                raise ValueError(f"Choose a page from 1 to {len(document)}.")
            with closing(document[page - 1]) as sheet:
                scale = 4096 / max(sheet.get_size())
                image = sheet.render(scale=scale).to_pil().copy()
    else:
        with Image.open(path, formats=["PNG", "JPEG"]) as original:
            if math.prod(original.size) > 64_000_000:
                raise ValueError("Image exceeds 64 megapixels. Export a smaller copy first.")
            original.thumbnail((4096, 4096))
            image = ImageOps.exif_transpose(original)
        page = None
    buffer = io.BytesIO()
    image.convert("RGBA").save(buffer, format="PNG")
    return {"image": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode(),
            "name": path.stem, "page": page}
