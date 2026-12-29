"""Best-effort decoding of untrusted information elements from OS Wi-Fi APIs.

Use operation fields, never capability maxima, for advertised channel geometry.
Segment centres are in MHz. Missing evidence stays unknown.
"""

from .identity import advertised, elements


def frequency(channel, band):
    if not channel or channel < 1:
        return None
    if band == "2.4" and channel <= 14:
        return 2484 if channel == 14 else 2407 + channel * 5
    if band == "5" and channel <= 196:
        return (4000 if channel >= 182 else 5000) + channel * 5
    if band == "6" and channel <= 233:
        return 5935 if channel == 2 else 5950 + channel * 5
    return None


def planned_center(primary, band, width):
    """Unique nominal 40/80 MHz centre for a known primary and width."""
    if not primary or width not in (40, 80):
        return None
    blocks = {"5": ((36, 64), (100, 144), (149, 177)), "6": ((1, 233),)}
    span = width // 5
    for first, last in blocks.get(band, ()):
        if first <= primary <= last and (primary - first) % 4 == 0:
            start = primary - (primary - first) % span
            if start + span - 4 <= last:
                return frequency(start + span // 2 - 2, band)
    return None


def _rsn_security(rsn):
    # Version, group cipher, pairwise cipher list, then AKM suite list.
    if len(rsn) < 8 or rsn[:2] != b"\x01\x00":
        return "RSN"
    offset = 8 + 4 * int.from_bytes(rsn[6:8], "little")
    count = int.from_bytes(rsn[offset:offset + 2], "little")
    offset += 2
    end = offset + 4 * count
    if end > len(rsn):
        return "RSN"
    suites = {rsn[i + 3] for i in range(offset, end, 4) if rsn[i:i + 3] == b"\x00\x0f\xac"}
    psk = suites & {2, 4, 6, 19, 20}
    # SAE and FT-SAE, including the extended-key variants.
    if suites & {8, 9, 24, 25}:
        return "WPA2/WPA3 Personal" if psk else "WPA3 Personal"
    if psk:
        return "WPA2 Personal"
    if 18 in suites:
        return "Enhanced Open (OWE)"
    if 12 in suites:
        return "WPA3 Enterprise 192-bit"
    if suites & {1, 3, 5, 11, 13, 22, 23}:
        return "RSN Enterprise"
    return "RSN"


def _vht(code, first, second, ht_second):
    if code == 2:  # Original contiguous 160 MHz signalling
        return 160, first, None
    if code == 3:
        return 80, first, second
    if code == 1:
        # An AP with fewer streams at 160 MHz sends that centre in HT Operation instead.
        if not second and abs(first - ht_second) == 8:
            second = ht_second
        if second and abs(first - second) == 8:
            return 160, second, None
        return 80, first, second or None
    return None


def _geometry(info, band, primary, layout):
    if layout is None:
        return
    width, segment, other = layout
    centre = frequency(segment, band)
    main = frequency(primary, band)
    if not main or not centre or (band == "2.4" and width > 40) or (band != "6" and width == 320):
        return
    # The primary 20 MHz must be a constituent channel of the first segment.
    if abs(main - centre) not in range(width // 2 - 10, -1, -20):
        return
    if other is not None:
        second = frequency(other, band)
        if second and abs(second - centre) > 80:
            info.update(channel_layout="80+80", segment_centers=[centre, second])
        return
    info.update(width=width, center=centre)


def parse_ies(data: bytes, primary: int | None, band: str | None, bssid=None) -> dict:
    """Read complete TLVs and keep the most specific channel operation."""
    info = dict(width=None, center=None, security=None, country=None)
    ht = vht = he = eht = None
    ht_second, wpa = 0, False
    identity_fields = []
    for tag, field in elements(data):
        length = len(field)
        if tag in (133, 221):
            identity_fields.append((tag, field))
        if tag == 7 and length >= 3 and field[:2].isalnum():
            info["country"] = field[:2].decode("ascii")
        elif tag == 11 and length == 5:
            info["station_count"] = int.from_bytes(field[:2], "little")
            info["channel_utilisation"] = round(100 * field[2] / 255, 1)
        elif tag == 48:
            info["security"] = _rsn_security(field)
        elif tag == 221 and field.startswith(b"\x00\x50\xf2\x01"):
            wpa = True
        elif tag == 61 and length >= 22 and field[0] == primary and band != "6":
            ht_second = int.from_bytes(field[2:4], "little") >> 5 & 0xff
            secondary = field[1] & 3
            if not secondary:
                ht = (20, primary, None)
            elif secondary in (1, 3):
                ht = (40, primary + (2 if secondary == 1 else -2), None)
        elif tag == 192 and length >= 5 and band == "5":
            vht = _vht(*field[:3], ht_second)
        elif tag == 255 and length >= 7 and field[0] == 36:  # HE Operation
            flags = int.from_bytes(field[1:4], "little")
            if not field[4] & 0x80:
                info["bss_colour"] = field[4] & 63
            offset = 7
            if flags & 0x4000:
                if band == "5" and length >= offset + 3:
                    he = _vht(*field[offset:offset + 3], ht_second)
                offset += 3
            if flags & 0x8000:
                offset += 1
            if band == "6" and flags & 0x20000 and length >= offset + 5:
                channel, control, first, second = field[offset:offset + 4]
                if channel == primary:
                    width = 20 << (control & 3)
                    if width == 160 and second:
                        he = (160, second, None) if abs(first - second) == 8 else (80, first, second)
                    else:
                        he = (width, first, None)
        elif tag == 255 and length >= 9 and field[0] == 106 and field[1] & 1:
            # EHT Operation info follows four bytes of basic MCS/NSS.
            code = field[6] & 7
            if code <= 4:
                eht = (20 << code, field[8] if code >= 3 else field[7], None)
                if field[1] & 2 and length >= 11:
                    info["disabled_subchannel_bitmap"] = int.from_bytes(field[9:11], "little")
    if wpa:
        # The older element beside RSN means WPA is still allowed. Same names as the Mac helper.
        rsn = (info["security"] or "").replace("RSN Enterprise", "WPA2 Enterprise")
        info["security"] = "WPA/" + rsn if rsn else "WPA"
    _geometry(info, band, primary, eht or he or vht or ht)
    identity = advertised(identity_fields, bssid)
    if identity:
        info["ap_identity"] = identity
    return info
