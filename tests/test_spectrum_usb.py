"""In-memory exercise of the real command, stream and teardown state machine."""
import threading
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


class FloodCable(Cable):
    """Feed a full reader queue before the consumer makes its first poll."""

    def __init__(self, fail_stop):
        super().__init__("flood")
        self.fail_stop = fail_stop
        self.stops = 0
        self.finished = threading.Event()

    def write(self, data):
        if data == b"\n":
            self.stops += 1
            if self.fail_stop:
                raise OSError("Unplugged during stop")
        n = super().write(data)
        if data.startswith(b"SPEC "):
            for i in range(514):
                self.pending.extend(packet(i, i * 32768, bins=1024, span=4096))
        return n

    def close(self):
        super().close()
        self.finished.set()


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

    def test_stalled_consumer_preserves_prefix_and_reports_loss_even_if_stop_fails(self):
        for unplug in (False, True):
            with self.subTest(unplug=unplug):
                self.port = FloodCable(unplug)
                ticket = self.connect()["ticket"]
                self.usb.start(ticket, 36, 1024, -1)
                self.assertTrue(self.port.finished.wait(5))
                first = self.usb.read(ticket)
                self.assertEqual(len(first["events"]), 256)
                self.assertFalse(first["ended"])
                result = self.usb.stop(ticket)
                self.assertTrue(result["ended"])
                self.assertIn("queue full", result["error"])
                self.assertIn("Tail samples lost", result["error"])
                self.assertEqual(self.port.stops, 1)
                if unplug:
                    self.assertIn("Unplugged during stop", result["error"])
                    self.assertNotIn("RELEASE", self.port.commands)
                else:
                    self.assertEqual(self.port.commands[-1], "RELEASE")
                # 512 frames and 511 gaps fit. The next gap/frame pair would
                # exceed the 1,024-event budget, so neither half is retained.
                events = first["events"] + result["events"]
                self.assertEqual([e["seq"] for e in events], list(range(1023)))
                self.assertEqual([e["wireSeq"] for e in events[::2]], list(range(512)))
                self.assertTrue(all(e["type"] == "gap" for e in events[1::2]))
                self.assertTrue(all(e["origin"] == "physical" and e["receiver"] == "C5-fixture-a"
                                    for e in events))
                with self.assertRaises(ValueError):
                    self.usb.read(ticket)

    def test_missing_changed_and_forged_ports(self):
        choice, = self.usb.choices()
        self.serial = "different"
        with self.assertRaises(RuntimeError):
            self.usb.connect(choice["key"])
        with self.assertRaises(ValueError):
            self.usb.connect("demo")
        self.assertFalse(self.port.commands)
