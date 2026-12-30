"""Read optional AP identity fields from passive scan evidence. See docs/ap-identity.md."""
import re
import unicodedata

from .ap_oui import REGISTRANTS

MAX_IE_BYTES = 65535
_BSSID = re.compile(r"[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5}")

# Vendor elements are selected by their full format discriminator, never by
# a BSSID prefix. An element identifies its format, not the maker of the AP.
_NAMES = {
    b"\x00\x40\x96\x2f": "Cisco AP Name v2",
    b"\x00\x13\x92\x03": "Ruckus",
    b"\x5c\x5b\x35\x01": "Mist",
    b"\x00\x15\x6d\x01": "Ubiquiti",
    b"\x14\x22\xdb\x05": "eero",
    b"\x00\x11\x74\x06": "Arista",
    b"\x84\x80\x94\x00": "Meter",
    b"\x48\xd0\x17\x02": "TIP",
    b"\xdc\x08\x56\x01": "Alcatel-Lucent",
    b"\x3c\xb9\xa6\x01": "Belden",
}
_WPS = b"\x00\x50\xf2\x04"
_WPS_FIELDS = {0x1011: ("device", 32), 0x1021: ("make", 64),
               0x1023: ("model", 32), 0x1024: ("number", 32)}
_FORTINET_FIELDS = {1: ("name", 128), 2: ("model", 128)}


def registrant(bssid):
    """Only globally administered unicast addresses are evidence for MA-L."""
    if not isinstance(bssid, str) or not _BSSID.fullmatch(bssid):
        return None
    if int(bssid[:2], 16) & 3 or bssid == "00:00:00:00:00:00":
        return None
    return REGISTRANTS.get(bssid[:8].replace(":", "").lower())


def ie_bytes(value):
    """Decode the original hex without accepting a partial or oversized blob."""
    if not isinstance(value, str) or len(value) > MAX_IE_BYTES * 2:
        return b""
    try:
        return bytes.fromhex(value)
    except ValueError:
        return b""


def elements(data):
    """Yield complete outer elements only. A damaged length ends the stream."""
    if len(data) > MAX_IE_BYTES:
        return
    pos = 0
    while pos + 2 <= len(data):
        tag, length = data[pos:pos + 2]
        pos += 2
        if pos + length > len(data):
            return
        yield tag, bytes(data[pos:pos + length])
        pos += length


def _text(raw, limit, encoding):
    if not 0 < len(raw) <= limit:
        return None
    try:
        text = raw.rstrip(b"\0").decode(encoding)
    except UnicodeDecodeError:
        return None
    # Reject embedded NULs, line breaks, control and bidi formatting codes.
    if not text.isprintable():
        return None
    return unicodedata.normalize("NFC", text.strip()) or None


def _attributes(data, size, fields, encoding):
    """Validate the entire nested TLV stream before accepting its fields."""
    result = []
    pos = 0
    while pos < len(data):
        if pos + 2 * size > len(data):
            return []
        kind = int.from_bytes(data[pos:pos + size], "big")
        length = int.from_bytes(data[pos + size:pos + 2 * size], "big")
        pos += 2 * size
        if pos + length > len(data):
            return []
        if kind in fields:
            key, limit = fields[kind]
            value = _text(data[pos:pos + length], limit, encoding)
            if value:
                result.append((key, value))
        pos += length
    return result


def advertised(fields, bssid=None):
    """Retain the source of each claim. Competing values never win by order."""
    values, sources, conflicts = {}, {}, set()
    wps, aironet = bytearray(), []

    def add(key, value, source):
        if not value:
            return
        sources.setdefault(key, set()).add(source)
        if key in values and values[key] != value:
            conflicts.add(key)
        values[key] = value

    for tag, body in fields:
        if tag == 133 and len(body) >= 26:
            aironet.append(_text(body[10:26], 16, "ascii"))
        elif tag == 221:
            prefix = body[:4]
            if prefix == _WPS:
                # The WPS attribute stream can span several vendor elements.
                # Never promote serials, UUIDs or unrelated attributes.
                wps.extend(body[4:])
            elif prefix in _NAMES:
                encoding = "utf-8" if prefix == b"\x14\x22\xdb\x05" else "ascii"
                limit = 32 if prefix == b"\x00\x40\x96\x2f" else 128
                add("name", _text(body[4:], limit, encoding), _NAMES[prefix])
            elif body.startswith(b"\x00\x0b\x86\x01\x03\x00"):
                add("name", _text(body[6:], 128, "ascii"), "Aruba")
            elif body.startswith(b"\x00\x09\x0f\x0a\x00"):
                for key, value in _attributes(body[5:], 1, _FORTINET_FIELDS, "ascii"):
                    add(key, value, "Fortinet")
    for name in filter(None, aironet):
        # This older field holds 16 bytes, so a full one can be the start of a longer name.
        longer = values.get("name", "")
        add("name", longer if len(name) >= 15 and longer.startswith(name) else name, "Cisco Aironet")
    for key, value in _attributes(wps, 2, _WPS_FIELDS, "utf-8"):
        add(key, value, "WPS")
    for key in conflicts:
        values.pop(key)
    if sources:
        values["sources"] = {k: ", ".join(sorted(v)) for k, v in sources.items()}
    if conflicts:
        values["conflicts"] = sorted(conflicts)
    owner = registrant(bssid)
    if owner:
        values["oui"] = owner
    return values


def from_radio(radio):
    """Recreate the view from original evidence, including pre-0.9 surveys."""
    return advertised(elements(ie_bytes(radio.get("ie_hex"))), radio.get("bssid"))


def examples():
    """Synthetic elements for the offline map. Use the real decoder on reopen too."""
    def vendor(body):
        return bytes((221, len(body))) + body

    def wps(name, make, model, number):
        items = zip((0x1011, 0x1021, 0x1023, 0x1024), (name, make, model, number))
        return vendor(_WPS + b"".join(key.to_bytes(2, "big") + len(v).to_bytes(2, "big") + v
                                      for key, v in items))

    data = {
        0: wps(b"Reception", b"Northline", b"Summit", b"S6"),
        1: vendor(b"\x00\x13\x92\x03Loft-01"),
        2: vendor(b"\x00\x40\x96\x2fStudio-East"),
        4: wps(b"Meeting-Room", b"Northline", b"Summit", b"S6"),
        6: vendor(b"\x00\x09\x0f\x0a\0\x01\x08Bench-01\x02\x05AP-6E"),
        9: vendor(b"\x00\x0b\x86\x01\x03\0Hallway"),
        15: wps(b"Reception-6", b"Northline", b"Summit", b"S6E"),
    }
    return {i: dict(ie_hex=raw.hex(), ap_identity=advertised(elements(raw)))
            for i, raw in data.items()}
