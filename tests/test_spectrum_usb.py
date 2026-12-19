"""In-memory exercise of the real command, stream and teardown state machine."""
import time
import unittest

from beacon.spectrum_usb import Receiver
from test_spectrum_device import FakePort
from test_spectrum_protocol import packet, END


class Cable(FakePort):
    def __init__(self, mode="normal"):
        super().__init__()
        self.mode = mode
        self.closed = self.streaming = False

    @property
    def in_waiting(self):
        if self.mode == "unplug":
            raise OSError("unplugged")
        return len(self.pending)

    def write(self, data):
        if data == b"\n" and self.streaming:
            self.streaming = False
            self.pending.extend(END)
            return 1
        n = super().write(data)
        if data.startswith(b"SPEC "):
            self.streaming = True
            self.pending = self.pending[:-4]
            if self.mode == "normal":
                self.pending.extend(packet() + packet(1, 2000000))
        return n

    def read(self, size):
        if not self.pending:
            time.sleep(.002)
        return super().read(min(85, size))

    def close(self):
        self.closed = True


class Transport(unittest.TestCase):
    def setUp(self):
        self.port = Cable()
        self.serial = "fixture-a"
        self.usb = Receiver(lambda: {"demo": self.serial}, lambda path: self.port, .25)
        self.addCleanup(self.usb.shutdown)

    def connect(self):
        choice, = self.usb.choices()
        return self.usb.connect(choice["key"])

    def test_cancellation_reconnect_and_ownership(self):
        first = self.connect()
        ticket = first["ticket"]
        with self.assertRaises(RuntimeError):
            self.connect()
        self.usb.start(ticket, 6, 256, -1)
        time.sleep(.04)
        events = self.usb.read(ticket)["events"]
        self.assertEqual([e["type"] for e in events], ["frame", "gap", "frame"])
        self.assertEqual(events[-1]["receiver"], first["receiver"])
        result = self.usb.stop(ticket)
        self.assertTrue(result["ended"])
        self.assertFalse(result["error"])
        self.assertTrue(self.port.closed)
        self.assertEqual(self.port.commands[-1], "RELEASE")
        self.port = Cable()
        self.serial = "fixture-b"
        second = self.connect()
        self.assertNotEqual(first["receiver"], second["receiver"])
        with self.assertRaises(ValueError):
            self.usb.read(ticket)
        with self.assertRaises(ValueError):
            self.usb.stop(ticket)
        self.usb.shutdown()
        self.assertTrue(self.port.closed)

    def test_timeout_and_unplug_do_not_issue_more_commands(self):
        for mode in ("timeout", "unplug"):
            self.port = Cable(mode)
            ticket = self.connect()["ticket"]
            self.usb.start(ticket, 6, 256, -1)
            deadline = time.monotonic()+1
            while time.monotonic() < deadline and not self.usb.read(ticket)["ended"]:
                time.sleep(.01)
            self.assertTrue(self.usb.stop(ticket)["error"])
            self.assertTrue(self.port.closed)
            self.assertNotIn("RELEASE", self.port.commands)

    def test_missing_changed_and_forged_ports(self):
        choice, = self.usb.choices()
        self.serial = "different"
        with self.assertRaises(RuntimeError):
            self.usb.connect(choice["key"])
        with self.assertRaises(ValueError):
            self.usb.connect("demo")
        self.assertFalse(self.port.commands)
