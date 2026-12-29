"""Offline Native Wi-Fi fixtures, including ABI layout and call lifetimes."""

import ctypes as C
from types import SimpleNamespace
import struct
import unittest
from unittest.mock import patch

from beacon import windows as win
from beacon.ie import frequency, parse_ies, planned_center


def ie(tag, payload):
    return bytes((tag, len(payload))) + payload


class Elements(unittest.TestCase):
    def test_channels(self):
        for band, channel in (("2.4", 1), ("2.4", 14), ("5", 36), ("5", 184),
                              ("6", 1), ("6", 2), ("6", 233)):
            self.assertEqual(win._channel(frequency(channel, band)), (band, channel))
        self.assertEqual(win._channel(0), (None, None))

    def test_nominal_centres(self):
        self.assertEqual(planned_center(177, "5", 80), 5855)
        self.assertEqual(planned_center(161, "5", 40), 5795)
        self.assertEqual(planned_center(221, "6", 80), 7025)
        self.assertIsNone(planned_center(225, "6", 80))
        self.assertIsNone(planned_center(6, "2.4", 40))
        self.assertIsNone(planned_center(42, "5", 80))
        self.assertIsNone(planned_center(36, "5", 160))

    def test_ht(self):
        for secondary, width, centre in ((0, 20, 2437), (1, 40, 2447), (3, 40, 2427)):
            data = ie(61, bytes((6, secondary)) + bytes(20))
            info = parse_ies(data, 6, "2.4")
            self.assertEqual((info["width"], info["center"]), (width, centre))
            self.assertIsNone(parse_ies(data, 7, "2.4")["width"])

    def test_vht(self):
        for code, a, b, width, centre in ((1, 42, 0, 80, 5210), (1, 42, 50, 160, 5250),
                                         (2, 50, 0, 160, 5250), (1, 106, 0, None, None)):
            info = parse_ies(ie(192, bytes((code, a, b, 0, 0))), 36, "5")
            self.assertEqual((info["width"], info["center"]), (width, centre))
        # The same 160 MHz, with its centre in the second segment of HT Operation.
        def ht(second):
            return ie(61, bytes((36, 5)) + (second << 5).to_bytes(2, "little") + bytes(18))

        vht_in_he = ie(255, bytes((36, 0, 0x40, 0, 0, 0, 0, 1, 42, 0)))
        for data in (ie(192, bytes((1, 42, 0, 0, 0))), vht_in_he):
            for second, width, centre in ((50, 160, 5250), (0, 80, 5210), (51, 80, 5210)):
                info = parse_ies(ht(second) + data, 36, "5")
                self.assertEqual((info["width"], info["center"]), (width, centre))
        info = parse_ies(ie(192, bytes((1, 42, 106, 0, 0))), 36, "5")
        self.assertEqual(info["segment_centers"], [5210, 5530])
        self.assertIsNone(info["width"])

    def test_he_and_eht(self):
        he = ie(255, bytes((36, 0, 0xc0, 2, 24, 0, 0, 0, 0, 0, 0, 5, 3, 7, 15, 0)))
        info = parse_ies(he, 5, "6")
        self.assertEqual((info["width"], info["center"], info["bss_colour"]), (160, 6025, 24))
        eht = ie(255, bytes((106, 3, 0, 0, 0, 0, 4, 15, 31, 0x80, 0)))
        info = parse_ies(eht + he, 5, "6")
        self.assertEqual((info["width"], info["center"]), (320, 6105))
        self.assertEqual(info["disabled_subchannel_bitmap"], 128)

    def test_rsn_extended_sae_and_enterprise(self):
        def security(*types):
            header = bytes.fromhex("0100 000fac04 0100 000fac04")
            suites = b"".join(bytes((0, 15, 172, kind)) for kind in types)
            rsn = header + len(types).to_bytes(2, "little") + suites
            return parse_ies(ie(48, rsn), 36, "5")["security"]

        for sae in (8, 9, 24, 25):
            with self.subTest(sae=sae):
                self.assertEqual(security(sae), "WPA3 Personal")
                self.assertEqual(security(2, sae), "WPA2/WPA3 Personal")
                self.assertEqual(security(sae, 4), "WPA2/WPA3 Personal")
        for enterprise in (22, 23):
            with self.subTest(enterprise=enterprise):
                self.assertEqual(security(enterprise), "RSN Enterprise")
        self.assertEqual(security(12), "WPA3 Enterprise 192-bit")
        self.assertEqual(security(255), "RSN")

    def test_load_rsn_and_truncated_elements(self):
        rsn = bytes.fromhex("0100 000fac04 0100 000fac04 0200 000fac02 000fac08")
        data = ie(7, b"GB ") + ie(11, bytes((3, 1, 51, 0, 0))) + ie(48, rsn)
        info = parse_ies(data + b"\xc0\x05\x01", 36, "5")
        self.assertEqual(info["security"], "WPA2/WPA3 Personal")
        self.assertEqual(info["country"], "GB")
        self.assertEqual((info["station_count"], info["channel_utilisation"]), (259, 20.0))
        self.assertIsNone(info["width"])
        self.assertEqual(parse_ies(ie(48, rsn[:-1]), None, None)["security"], "RSN")
        # Both elements mean both generations are allowed, in either order.
        wpa = ie(221, bytes.fromhex("0050f201 0100 0050f202 0100 0050f202 0100 0050f202"))
        self.assertEqual(parse_ies(wpa, None, None)["security"], "WPA")
        for akm, name in ((2, "WPA/WPA2 Personal"), (1, "WPA/WPA2 Enterprise")):
            both = ie(48, bytes.fromhex("0100 000fac02 0100 000fac04 0100 000fac") + bytes((akm,)))
            self.assertEqual(parse_ies(both + wpa, None, None)["security"], name)
            self.assertEqual(parse_ies(wpa + both, None, None)["security"], name)


def _sample(kind):
    record = kind()
    record.ssid.size = 4
    record.ssid.data[:4] = b"Test"
    record.bssid[:] = b"\x02\x00\x00\x00\x00\xde"
    record.phy, record.quality = 10, 95
    return record


def _bss_list(host_timestamp=0, extra=b""):
    entry = _sample(win._Bss)
    entry.frequency_khz, entry.rssi = 5180000, -63
    entry.host_timestamp = host_timestamp
    entry.rates.size = 4
    entry.rates.rates[:2] = [0x800c, 108]
    payload = ie(192, bytes((1, 42, 0, 0, 0))) + extra
    entry.ie_offset, entry.ie_size = C.sizeof(entry), len(payload)
    return struct.pack("<II", 8 + C.sizeof(entry) + len(payload), 1) + bytes(entry) + payload


class NativeFixture:
    """Use C callbacks even on macOS to exercise real ctypes pointer conversion."""
    def __init__(self):
        self.buffers = {}
        self.closed = 0
        self.scans = 0
        self.host_timestamp = 0
        self.status = 0
        self.state = 1
        self.outcome = win._SCAN_COMPLETE
        self.queries = []
        current = _sample(win._Connection)
        current.state, current.auth = 1, 9
        current.rx, current.tx = 1201000, 600500
        self.results = {win._CURRENT: bytes(current), win._CHANNEL: struct.pack("<I", 36),
                        win._RSSI: struct.pack("<i", -57)}

    def allocate(self, pointer, data):
        buffer = C.create_string_buffer(data)
        self.buffers[C.addressof(buffer)] = buffer
        win.PTR.from_address(pointer).value = C.addressof(buffer)
        return 0

    def bind(self):
        u, p, i = win.U32, win.PTR, win.I32
        api = SimpleNamespace()
        for name, args, fn in (
            ("WlanOpenHandle", (u, p, p, p), lambda *args: 0),
            ("WlanCloseHandle", (p, p), self.close),
            ("WlanEnumInterfaces", (p, p, p), self.interfaces),
            ("WlanQueryInterface", (p, p, u, p, p, p, p), self.query),
            ("WlanGetNetworkBssList", (p, p, p, u, i, p, p),
             lambda *args: self.allocate(args[-1], _bss_list(self.host_timestamp))),
            ("WlanRegisterNotification", (p, u, i, p, p, p, p), self.register),
            ("WlanScan", (p, p, p, p, p), self.scan),
            ("ConvertInterfaceGuidToLuid", (p, p), lambda *args: 0),
            ("GetIfEntry2", (p,), lambda *args: 0),
            ("GetIpAddrTable", (p, p, i), self.address),
        ):
            setattr(api, name, C.CFUNCTYPE(u, *args)(fn))
        api.WlanFreeMemory = C.CFUNCTYPE(None, p)(self.buffers.pop)
        return api

    def close(self, *args):
        self.closed += 1
        return 0

    def interfaces(self, handle, reserved, output):
        chosen = win._Interface(state=self.state)
        chosen.description[:4] = [ord(c) for c in "WiFi"]
        return self.allocate(output, struct.pack("<II", 2, 0) + bytes(win._Interface(state=4)) + bytes(chosen))

    def query(self, handle, guid, opcode, reserved, size, pointer, source):
        self.queries.append(opcode)
        if self.status or opcode not in self.results:
            return self.status or 50
        data = self.results[opcode]
        win.U32.from_address(size).value = len(data)
        return self.allocate(pointer, data)

    def register(self, handle, source, ignore, callback, *args):
        self.callback = C.CFUNCTYPE(None, C.POINTER(win._Notification), win.PTR)(callback)
        return 0

    def scan(self, *args):
        self.scans += 1
        self.callback(C.byref(win._Notification(source=8, code=self.outcome)), None)
        return self.status

    def address(self, table, size, order):
        if not table:
            win.U32.from_address(size).value = 28
            return 122
        C.memmove(table, struct.pack("<I4s", 1, bytes((192, 0, 2, 8))), 8)
        return 0


class Windows(unittest.TestCase):
    def setUp(self):
        self.native = NativeFixture()
        dll = self.native.bind()
        for mock in (patch.object(win, "os", SimpleNamespace(name="nt")),
                     patch.object(C, "WinDLL", return_value=dll, create=True),
                     patch.object(C, "WINFUNCTYPE", C.CFUNCTYPE, create=True)):
            mock.start()
            self.addCleanup(mock.stop)
        win._apis.cache_clear()
        self.addCleanup(win._apis.cache_clear)
        self.addCleanup(win._counters.clear)

    def tearDown(self):
        self.assertFalse(self.native.buffers)

    def test_struct_layouts(self):
        self.assertEqual(C.sizeof(win._Connection), 604)
        self.assertEqual(C.sizeof(win._Interface), 532)
        self.assertEqual(C.sizeof(win._Bss), 360)
        self.assertEqual(win._Bss.ie_offset.offset, 352)
        self.assertEqual(C.sizeof(win._Link), 272)
        self.assertEqual(C.sizeof(win._IfRow), 1352)

    def test_connected_no_scan(self):
        info = win.connection()
        self.assertEqual((info["status"], info["interface"], info["ssid"]), ("connected", "WiFi", "Test"))
        self.assertEqual(info["bssid"], "02:00:00:00:00:de")
        self.assertEqual((info["tx_rate"], info["rx_rate"], info["rssi"]), (600.5, 1201, -57))
        self.assertEqual((info["width"], info["center"], info["band"]), (80, 5210, "5"))
        self.assertEqual(info["ipv4"], "192.0.2.8")
        self.assertEqual(self.native.scans, 0)
        self.assertEqual(self.native.closed, 1)
        self.assertIsNone(info["mcs"])
        self.assertNotIn("link_warning", info)
        self.assertEqual(info["freshness"], "unknown")
        self.assertIsNone(info["observed_at"])

    def test_link_changes_during_rssi_query(self):
        original = win._query
        change = None

        def observe(wlan, handle, interface, opcode):
            result = original(wlan, handle, interface, opcode)
            if opcode == win._RSSI:
                if change == "roam":
                    other = win._Connection.from_buffer_copy(self.native.results[win._CURRENT])
                    other.bssid[-1] = 1
                    self.native.results[win._CURRENT] = bytes(other)
                elif change == "channel":
                    self.native.results[win._CHANNEL] = struct.pack("<I", 44)
                else:
                    self.native.status = 5
            return result

        initial = self.native.results.copy()
        with patch.object(win, "_query", side_effect=observe):
            for change, reason in (("roam", "BSSID"), ("channel", "channel"), ("denied", "Location")):
                self.native.results = initial.copy()
                self.assertIn(reason, win.connection()["link_warning"])
        self.assertEqual(self.native.scans, 0)

    def test_link_requires_live_channel_and_unambiguous_band(self):
        original = self.native.results.pop(win._CHANNEL)
        info = win.connection()
        self.assertEqual(info["channel"], 36)  # Cached metadata remains visible to Survey.
        self.assertIn("scan cache", info["link_warning"])
        self.native.results[win._CHANNEL] = original
        link = win._Link(frequency=5955, bandwidth=20, rssi=-60)
        self.native.results[win._REALTIME] = bytes(20) + struct.pack("<I", 1) + bytes(link)
        self.assertIn("conflicting bands", win.connection()["link_warning"])
        self.native.results[win._REALTIME] = bytes(16) + struct.pack("<II", 1, 1) + bytes(link)
        self.assertIn("multi-link", win.connection()["link_warning"])

    def test_realtime_fallback_requires_consistent_channel(self):
        del self.native.results[win._RSSI]
        for mhz, width, conflict in ((5240, 20, True), (5180, 20, False), (5210, 80, False)):
            with self.subTest(mhz=mhz, width=width):
                link = win._Link(frequency=mhz, bandwidth=width, rssi=-89)
                self.native.results[win._REALTIME] = bytes(20) + struct.pack("<I", 1) + bytes(link)
                info = win.connection()
                if conflict:
                    self.assertIn("conflicting channels", info["link_warning"])
                    self.assertIsNone(info["rssi"])
                else:
                    self.assertNotIn("link_warning", info)
                    self.assertEqual(info["rssi"], -89)

    def test_missing_rssi_and_realtime_link(self):
        del self.native.results[win._RSSI]
        self.assertIsNone(win.connection()["rssi"])
        link = win._Link(frequency=5180, bandwidth=40, rssi=-56)
        self.native.results[win._REALTIME] = bytes(20) + struct.pack("<I", 1) + bytes(link)
        info = win.connection()
        self.assertEqual((info["rssi"], info["width"], info["center"]), (-56, 40, 5190))
        self.assertEqual(info["center_source"], "channel plan")

    def test_permission_and_disconnection(self):
        self.native.status = 5
        self.assertEqual(win.connection()["status"], "unavailable")
        with self.assertRaisesRegex(PermissionError, "Location"):
            win.scan()
        self.native.state = 4
        self.assertEqual(win.connection()["status"], "disconnected")
        self.assertEqual(self.native.closed, 3)

    def test_scan_uses_entry_relative_ies_without_extra_queries(self):
        payload = ie(221, b"\x00\x13\x92\x03Lab") + ie(221, b"\x00\x50\xf2\x04\x10\x23\0\x04Wave")
        fixture = _bss_list(extra=payload)
        with patch(__name__ + "._bss_list", return_value=fixture) as bss:
            radio, = win.scan()
        bss.assert_called_once()
        self.assertEqual(self.native.scans, 1)
        self.assertEqual((radio["ssid"], radio["width"]), ("Test", 80))
        self.assertEqual(radio["ap_identity"]["name"], "Lab")
        self.assertEqual(radio["ap_identity"]["model"], "Wave")
        self.assertTrue(radio["ie_hex"].endswith(payload.hex()))
        for field, value in ((win._Bss.ie_offset, 0), (win._Bss.ie_size, 0xffffffff)):
            damaged = bytearray(fixture)
            struct.pack_into("<I", damaged, 8+field.offset, value)
            row, = win._parse_bss(damaged, "test")
            self.assertNotIn("ap_identity", row)
            self.assertEqual(row["ie_hex"], "")

    def test_scan(self):
        radio, = win.scan()
        self.assertEqual((radio["channel"], radio["rssi"], radio["width"]), (36, -63, 80))
        self.assertEqual((radio["rates_mbps"], radio["basic_rates_mbps"]), ([6, 54], [6]))
        self.assertEqual(radio["freshness"], "unknown")
        self.assertIsNone(radio["observation_id"])
        self.assertIsNone(radio["observed_at"])
        self.native.outcome = win._SCAN_FAILED
        with self.assertRaisesRegex(OSError, "complete"):
            win.scan()
        self.assertEqual(self.native.closed, 2)

    def test_a_slow_scan_is_kept(self):
        """Some adapters need longer than the usual 4 s to report completion."""
        def adapter(seconds):
            return SimpleNamespace(Event=lambda: SimpleNamespace(set=lambda: None, wait=lambda limit: seconds <= limit))

        with patch.object(win, "threading", adapter(6)):
            self.assertEqual(win.scan()[0]["channel"], 36)
        with patch.object(win, "threading", adapter(60)), self.assertRaisesRegex(OSError, "timed out"):
            win.scan()

    def test_large_error_codes_stay_ordinary_errors(self):
        def describe(code):  # CPython reads the code as a signed C int.
            if not -2**31 <= code < 2**31:
                raise OverflowError("signed integer is greater than maximum")
            return "Adapter removed."

        with patch.object(C, "FormatError", create=True, side_effect=describe):
            for code in (170, 0x80340018, 0x80342001):
                with self.subTest(code=code):
                    self.native.status = code
                    info = win.connection()
                    self.assertEqual(info["status"], "unavailable")
                    self.assertIn("Adapter removed.", info["message"])
                    with self.assertRaisesRegex(OSError, "Adapter removed."):
                        win.scan()

    def test_host_receive_time_distinguishes_cache_from_identical_rssi(self):
        start = 1704067200 * 10**9

        def scan(seconds, ticks):
            self.native.host_timestamp = ticks
            when = start + seconds * 10**9
            with patch.object(win.time, "time_ns", side_effect=[when, when + 10**9]):
                radio, = win.scan()
                return radio

        first = 116444736000000000 + start // 100 + 1234567
        a, cached, b = scan(0, first), scan(5, first), scan(10, first + 10**8)
        self.assertEqual(a["observed_at"], "2024-01-01T00:00:00.123+00:00")
        self.assertEqual(a["observation_id"], str(first))
        self.assertEqual(a["observation_id"], cached["observation_id"])
        self.assertNotEqual(a["observation_id"], b["observation_id"])
        self.assertEqual((a["rssi"], b["rssi"]), (-63, -63))
        self.assertEqual([r["freshness"] for r in (a, cached, b)], ["fresh", "cached", "fresh"])
        for stamp in (1, first + 10**9, 2**64 - 1):
            self.assertEqual(scan(0, stamp)["freshness"], "unknown")

    def test_ambiguous_ie_offsets_do_not_steal_or_hide_other_names(self):
        first, last = (ie(221, b"\x00\x13\x92\x03" + suffix) for suffix in (b"One", b"Two"))
        size = C.sizeof(win._Bss)
        for overlap in (0, 1):
            payload = first + bytes(overlap) + last
            data = bytearray(struct.pack("<II", 8 + 3 * size + len(payload), 3))
            for i, start in enumerate((0, overlap, len(first) + overlap)):
                row = _sample(win._Bss)
                row.bssid[-1] = i+1
                row.ie_offset, row.ie_size = (3-i)*size + start, len(first)
                data.extend(bytes(row))
            data.extend(payload)
            a, b, c = win._parse_bss(data, "fixture")
            self.assertEqual([r["ie_hex"] for r in (a, b, c)], ["", "", last.hex()])
            self.assertEqual(c["ap_identity"]["name"], "Two")
            self.assertNotIn("ap_identity", win._parse_bss(data, "fixture", a["bssid"])[0])

    def test_corrupt_bss_extents(self):
        data = bytearray(_bss_list())
        struct.pack_into("<I", data, 8 + 352, 0xffffffff)
        self.assertIsNone(win._parse_bss(data, "test")[0]["width"])
        with self.assertRaises(OSError):
            win._parse_bss(data[:-1], "test")

    def test_counter_deltas(self):
        with patch.object(win.time, "monotonic", side_effect=[1, 3, 4]):
            self.assertEqual(win._traffic(win._IfRow(rx=100, tx=10)), (None, None))
            self.assertEqual(win._traffic(win._IfRow(rx=1000100, tx=500010)), (4, 2))
            self.assertEqual(win._traffic(win._IfRow()), (None, None))
