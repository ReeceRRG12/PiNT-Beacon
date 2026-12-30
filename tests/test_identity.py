"""Synthetic information elements only. No interfaces or device access."""
import unittest

from beacon import identity
from beacon.ie import parse_ies


def ie(data, tag=221):
    return bytes((tag, len(data))) + data


def attr(key, value):
    return key.to_bytes(2, 'big') + len(value).to_bytes(2, 'big') + value


def wps(data):
    return ie(bytes.fromhex("0050f204") + data)


def read(data, bssid=None):
    return parse_ies(data, 36, "5", bssid).get("ap_identity", {})


class AccessPoints(unittest.TestCase):
    def test_cisco_aironet_fixed_offset_name_only(self):
        body = b"0123456789" + b"AP-West".ljust(16, b"\0")
        self.assertEqual(read(ie(body + b"\x00\x3f\x01\x00", 133)),
                         dict(name="AP-West", sources=dict(name="Cisco Aironet")))
        self.assertFalse(read(ie(body[:-1], 133)))
        self.assertFalse(read(ie(bytes(10) + bytes(16) + b"AP", 133)))

    def test_named_vendor_formats_need_exact_prefix(self):
        for prefix, source in (("00139203", "Ruckus"), ("0040962f", "Cisco AP Name v2"),
                               ("00500001", None), ("5c5b3501", "Mist"), ("00156d01", "Ubiquiti"),
                               ("000b86010300", "Aruba"), ("000b86010301", None),
                               ("00139201", None), ("00117406", "Arista"), ("84809400", "Meter"),
                               ("48d01702", "TIP"), ("dc085601", "Alcatel-Lucent"), ("3cb9a601", "Belden")):
            with self.subTest(prefix=prefix):
                element = ie(bytes.fromhex(prefix) + b"Lab-43")
                self.assertEqual(read(element), {"name": "Lab-43", "sources": {"name": source}} if source else {})
        self.assertEqual(read(ie(bytes.fromhex("1422db05") + "Café".encode()))["name"], "Café")

    def test_fortinet_name_and_model_without_serial_or_guessing(self):
        base = bytes.fromhex("00090f0a00")
        tlvs = b"\x01\x05North\x02\x04F-43\x03\x04abcd"
        expected = dict(name="North", model="F-43", sources=dict(name="Fortinet", model="Fortinet"))
        self.assertEqual(read(ie(base + tlvs)), expected)
        self.assertFalse(read(ie(base + tlvs[:-1])))
        self.assertFalse(read(ie(base[:-1] + b"\x01" + tlvs)))

    def test_wps_fragments_utf8_and_unrelated_attributes(self):
        raw = (attr(0x1011, "Cafe\u0301".encode()) + attr(0x1021, b"Make") +
               attr(0x1023, b"Wave") + attr(0x1024, b"12") + attr(0x1042, b"Serial"))
        expected = dict(device="Café", make="Make", model="Wave", number="12",
                        sources=dict.fromkeys(("device", "make", "model", "number"), "WPS"))
        for n in range(len(raw)+1):
            with self.subTest(n=n):
                self.assertEqual(read(wps(raw[:n]) + ie(b"My SSID", 0) + wps(raw[n:])), expected)
        self.assertFalse(read(wps(raw[:-1])))
        self.assertFalse(read(wps(raw + b"\0")))

    def test_shortened_cisco_name_matches_the_full_one(self):
        def pair(old, new):
            return (ie(bytes(10) + old.ljust(16, b"\0"), 133), ie(b"\x00\x40\x96\x2f" + new))
        full = b"HQ-Floor3-East-AP-07"
        for old in (full[:16], full[:15]):
            for data in (pair(old, full), pair(old, full)[::-1]):
                self.assertEqual(read(b"".join(data)), {
                    "name": full.decode(), "sources": {"name": "Cisco AP Name v2, Cisco Aironet"}})
        # The old field had room for more, or holds something else.
        for old, new in ((b"AP-1", b"AP-10"), (b"HQ-Floor3-West-AP", full), (full[:16], full[:15] + b"X-other")):
            for data in (pair(old[:16], new), pair(old[:16], new)[::-1]):
                self.assertEqual(read(b"".join(data))["conflicts"], ["name"])

    def test_ambiguous_values_do_not_win_by_order(self):
        a, b = ie(b"\x00\x13\x92\x03A"), ie(b"\x5c\x5b\x35\x01B")
        self.assertEqual(read(a+a), read(a))
        for data in (a+b+a, b+a):
            self.assertEqual(read(data + wps(attr(0x1011, b"Device"))), {
                "device": "Device", "sources": {"name": "Mist, Ruckus", "device": "WPS"},
                "conflicts": ["name"]})
        make = attr(0x1021, b"Co")
        self.assertEqual(read(wps(make + make + attr(0x1021, b"Other"))),
                         {"conflicts": ["make"], "sources": {"make": "WPS"}})

    def test_skip_bad_values_and_preserve_printable_text_for_escaped_display(self):
        for invalid in (b"", b" ", b"\xff", b"X\0Y", b"\x1b[4m", b"X\r\nY", b"x"*33, "x\u202e".encode()):
            self.assertFalse(read(wps(attr(0x1011, invalid))))
        self.assertEqual(read(wps(attr(0x1021, b"  <lab> & '  ")))["make"], "<lab> & '")
        self.assertFalse(read(ie(b"\0\x40\x96\x2f"+b"x"*33)))
        self.assertFalse(read(ie(b"\x00\x13\x92\x03\xfe")))

    def test_bounds_hex_and_unknown_tags(self):
        data = ie(b"\x00\x13\x92\x03Shelf")
        self.assertEqual(read(bytearray(data)), read(data))
        for n in range(len(data)):
            self.assertFalse(read(data[:n]))
        self.assertFalse(read(b"\xdd\xff" + data))
        self.assertFalse(read(ie(b"Shelf", 0)+ie(b"\0\0\0\1Shelf")))
        self.assertEqual(read(data + b"\xdd\xff"), read(data))
        self.assertFalse(read(data + bytes(identity.MAX_IE_BYTES)))
        for value in (None, [], False, "GG", "a", data.hex()+"G", "00"*(identity.MAX_IE_BYTES+1)):
            self.assertFalse(identity.from_radio({"ie_hex": value}))
        self.assertEqual(identity.from_radio({"ie_hex": data.hex(" ")}), read(data))

    def test_address_prefix_is_only_an_inference(self):
        self.assertEqual(read(b"", "00:13:92:AB:CD:EF"), {"oui": "Ruckus Wireless"})
        for address in ("02:13:92:01:02:03", "01:13:92:01:02:03", "00:00:00:00:00:00",
                        "00:13:92", "00:13:92:ab:cd:ef ", [], None, "00:00:5e:00:53:12"):
            self.assertFalse(read(b"", address))
        data = wps(attr(0x1021, b"Other"))
        info = read(data, "00:13:92:33:55:77")
        self.assertEqual((info["make"], info["oui"]), ("Other", "Ruckus Wireless"))
        self.assertNotIn("name", info)
