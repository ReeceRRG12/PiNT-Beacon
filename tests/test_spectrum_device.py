"""Constructed command fixtures, never sampled from hardware.

Based on ESPARGOS/esp-sdr 3ab3b65bb62f2d9427ee33c2c3b627427e729294,
main/common/{burst_commands.h,burst_limits.h,spectrum.c,burst_gain.h},
main/targets/esp32c5/chip.h and main/families/c5_c6_c61/receiver.c.
The revision and gain maximum here are fictional fixture values.
"""
import json
import unittest
from unittest.mock import patch

from beacon import spectrum_device as device


class FakePort:
    def __init__(self):
        self.commands = []
        self.pending = bytearray()
        self.replies = {
            "INFO": "C5SDR 6 burst 16380",
            "TRANSPORT?": "TRANSPORT USB 0",
            "CAPS": "CAPS VERSION GPIO SPEC SPECN SPECCAPS SPECSTAT DCT UARTBAUD RXLIMITS"
                    " GAIN HWAGC IQ8 SERIALLEASE TUNEEXT LPF LPF12 ALPF DUALSERIAL",
            "VERSION?": 'VERSION {"revision":"' + "a"*40 + '","profile":"esp32c5"}',
            "RANGE?": "RANGE 100 6000 1",
            "LIMITS?": 'LIMITS {"gain":[0,65,1],"bandwidth":[11,48,1,0],'
                       '"rates":[80000000,40000000,20000000,10000000,8000000,4000000],"bits":[8,10]}',
            "SPECINFO?": "SPECINFO " + json.dumps({
                "continuous": False, "transports": ["USB", "UART"],
                "profiles": [[rate, code, bins, 1, 1, 0]
                             for code, rate in enumerate([80000000, 40000000, 20000000, 10000000, 8000000, 4000000])
                             for bins in (256, 512, 1024, 2048)]
            }),
            "FREQ 2437": "OK", "FREQ 5180": "OK", "BANDWIDTH 20": "OK",
            "GAIN HARDWARE": "OK", "GAIN MANUAL 32": "OK",
            "SPEC 0 1 1 0 2 256": "SPEC 256 20000000 256 2437",
            "SPEC 0 1 1 0 2 1024": "SPEC 1024 20000000 1024 5180",
            "RELEASE": "OK"
        }

    def write(self, data):
        assert data.endswith(b"\n") and data.count(b"\n") == 1 and not self.pending
        command = data[:-1].decode("ascii")
        self.commands.append(command)
        if command.startswith("SYNC "):
            self.pending.extend(b"\x00\xffboot\nSYNC 0\nstale-" + data)
        else:
            self.pending.extend(self.replies[command].encode("ascii") + b"\n")
            if command.startswith("SPEC "):
                self.pending.extend(b"SPC1")
        return len(data)

    def read(self, size):
        result = bytes(self.pending[:size])
        del self.pending[:size]
        return result


class SpectrumDevice(unittest.TestCase):
    def test_identification_and_release_only(self):
        port = FakePort()
        identity = device.identify(port)
        self.assertRegex(port.commands[0], r"^SYNC [0-9]+$")
        self.assertEqual(port.commands[1:], ["INFO", "TRANSPORT?", "CAPS", "VERSION?",
                                             "RANGE?", "LIMITS?", "SPECINFO?"])
        self.assertIn("a"*40, identity["firmware"])
        self.assertEqual(identity["profiles"], [{"bins": n, "units": 1} for n in (256, 512, 1024, 2048)])
        self.assertEqual(identity["gains"], [0, 65, 1])
        self.assertEqual(identity["bandwidth"], 20)
        device.release(port)
        self.assertEqual(port.commands[-1], "RELEASE")

    def test_both_bands_leave_first_binary_frame_intact(self):
        for channel, bins, gain, centre, mode in [(6, 256, -1, 2437, "HARDWARE"),
                                                   (36, 1024, 32, 5180, "MANUAL 32")]:
            port = FakePort()
            device.start(port, device.identify(port), channel, bins, gain)
            self.assertEqual(port.commands[-4:], [f"FREQ {centre}", "BANDWIDTH 20",
                                                  f"GAIN {mode}", f"SPEC 0 1 1 0 2 {bins}"])
            self.assertEqual(port.read(4), b"SPC1")

    def test_reject_unknown_or_invalid_firmware(self):
        for command, reply in [
            ("INFO", "C6SDR 6 burst 16380"), ("INFO", "C5SDR 7 burst 16380"),
            ("TRANSPORT?", "TRANSPORT UART 2000000"), ("CAPS", "CAPS VERSION SPEC"),
            ("VERSION?", 'VERSION {"profile":"esp32c6","revision":"unknown"}'),
            ("LIMITS?", 'LIMITS {"gain":[0,60,0],"rates":[20000000]}'),
            ("LIMITS?", 'LIMITS {"gain":[0,60,1],"rates":[40000000]}'),
            ("SPECINFO?", "SPECINFO {"), ("SPECINFO?", "x"*4096),
            ("SPECINFO?", 'SPECINFO {"continuous":false,"transports":["USB"],'
                          '"profiles":[[20000000,2,512,2,1,0],[20000000,2,256,1,1,1]]}'),
        ]:
            with self.subTest(command=command, reply=reply[:70]):
                port = FakePort()
                port.replies[command] = reply
                with self.assertRaises(ValueError):
                    device.identify(port)
                self.assertEqual(port.commands[-1], command)

    def test_limits_and_negotiated_settings(self):
        port = FakePort()
        port.replies["LIMITS?"] = 'LIMITS {"gain":[2,42,2],"rates":[20000000],"bandwidth":null}'
        port.replies["SPECINFO?"] = ('SPECINFO {"transports":["USB"],"continuous":false,'
                                     '"profiles":[[20000000,2,256,1,1]]}')
        identity = device.identify(port)
        for args in [(6, 512, 2), (6, 256, 1), (6, 256, 3), (6, 256, 44), (6, 256, -2),
                     (6, 256, True), (14, 256, -1), (233, 256, -1), (6, "256\n", -1)]:
            with self.assertRaises(ValueError):
                device.start(port, identity, *args)
            self.assertEqual(port.commands[-1], "SPECINFO?")
        device.start(port, identity, 6, 256, -1)
        self.assertNotIn("BANDWIDTH 20", port.commands)

    def test_setting_error_or_mismatched_start_stops_commands(self):
        for command, reply in [("GAIN HARDWARE", "ERR gain"),
                               ("SPEC 0 1 1 0 2 256", "SPEC 256 20000000 256 2412")]:
            port = FakePort()
            identity = device.identify(port)
            port.replies[command] = reply
            with self.assertRaises(ValueError):
                device.start(port, identity, 6, 256, -1)
            self.assertEqual(port.commands[-1], command)

    def test_busy_short_write_and_timeout(self):
        port = FakePort()
        port.replies["INFO"] = "ERR busy"
        with self.assertRaisesRegex(OSError, "busy"):
            device.identify(port)
        with patch.object(port, "write", return_value=1), self.assertRaises(OSError):
            device.identify(port)
        with patch.object(device.time, "monotonic", side_effect=[0, .01, 3]), self.assertRaises(TimeoutError):
            device.identify(port)
