"""In-memory exercise of the real command, stream and teardown state machine."""
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from beacon.spectrum_usb import Receiver, open_port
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
            for i in range(2050):
                self.pending.extend(packet(i, i * 32768, bins=1024, span=4096))
        return n

    def close(self):
        super().close()
        self.finished.set()


class Lines:
    """DTR and RTS as pySerial 3.5 drives them. macOS raises both on open."""

    def __init__(self, unplug=False, **_settings):
        self.unplug, self.is_open = unplug, False
        self.wanted, self.level, self.seen = dict(dtr=True, rts=True), {}, []

    def _set(self, name, value):
        self.wanted[name] = value
        if self.is_open:
            if self.unplug and not value:
                raise OSError("Unplugged")
            self.level[name] = value
            self.seen.append((self.level["dtr"], self.level["rts"]))

    dtr = property(lambda self: self.wanted["dtr"], lambda self, value: self._set("dtr", value))
    rts = property(lambda self: self.wanted["rts"], lambda self, value: self._set("rts", value))

    def open(self):
        self.is_open = True
        if sys.platform == "win32":  # Windows applies both together.
            self.level = dict(self.wanted)
            self.seen.append((self.level["dtr"], self.level["rts"]))
        else:
            self.level = dict(dtr=True, rts=True)
            self.dtr, self.rts = self.wanted["dtr"], self.wanted["rts"]

    def close(self):
        self.is_open = False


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
        events = []
        deadline = time.monotonic()+2
        while time.monotonic() < deadline and len(events) < 3:
            events += self.usb.read(ticket)["events"]
            time.sleep(.005)
        self.assertEqual([e["type"] for e in events[:3]], ["frame", "gap", "frame"])
        events = events[:3]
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
                # A late reader gets everything still held, in one read.
                self.assertEqual(len(first["events"]), 4095)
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
                # 2,048 frames and 2,047 gaps fit. The next gap/frame pair would
                # exceed the 4,096-event budget, so neither half is retained.
                events = first["events"] + result["events"]
                self.assertEqual([e["seq"] for e in events], list(range(4095)))
                self.assertEqual([e["wireSeq"] for e in events[::2]], list(range(2048)))
                self.assertTrue(all(e["type"] == "gap" for e in events[1::2]))
                self.assertTrue(all(e["origin"] == "physical" and e["receiver"] == "C5-fixture-a"
                                    for e in events))
                with self.assertRaises(ValueError):
                    self.usb.read(ticket)

    def test_cancel_ends_a_capture_without_waiting(self):
        ticket = self.connect()["ticket"]
        self.usb.start(ticket, 6, 256, -1)
        worker = self.usb._worker
        with self.usb._control:  # A connect or stop can hold this.
            self.usb.cancel()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertTrue(self.port.closed)

    def test_a_slow_close_only_blocks_reconnecting_until_it_ends(self):
        stuck, self.port = threading.Event(), Cable()
        self.addCleanup(stuck.set)
        ticket = self.connect()["ticket"]
        self.usb.start(ticket, 6, 256, -1)
        read = self.port.read
        self.port.read = lambda size: read(size) if stuck.wait(10) else b""
        worker = self.usb._worker
        with patch.object(threading.Thread, "join"), self.assertRaisesRegex(RuntimeError, "still closing"):
            self.usb.stop(ticket)
        # The page has dropped its ticket by now.
        with self.assertRaisesRegex(RuntimeError, "still closing"):
            self.connect()
        stuck.set()
        worker.join(5)
        self.port = Cable()
        ticket = self.connect()["ticket"]
        self.usb.start(ticket, 6, 256, -1)
        self.assertFalse(self.usb.stop(ticket)["error"])

    @unittest.skipUnless(sys.platform == "darwin", "App Nap is a macOS feature")
    def test_capture_asks_macos_to_stay_awake_and_always_lets_go(self):
        for port in (Cable(), Cable("unplug"), FloodCable(True)):
            with self.subTest(port=port.mode), patch("beacon.spectrum_usb.NSProcessInfo") as info:
                process, self.port = info.processInfo.return_value, port
                ticket = self.connect()["ticket"]
                process.beginActivityWithOptions_reason_.assert_not_called()
                self.usb.start(ticket, 36, 1024, -1)
                self.usb.stop(ticket)
                process.beginActivityWithOptions_reason_.assert_called_once()
                process.endActivity_.assert_called_once_with(process.beginActivityWithOptions_reason_.return_value)

    def test_opening_never_resets_the_chip(self):
        # DTR low with RTS high is the reset. SYNC is then lost while it boots.
        for platform in ("darwin", "win32"):
            with self.subTest(platform=platform), patch.object(sys, "platform", platform), \
                    patch.dict(sys.modules, serial=SimpleNamespace(Serial=Lines)):
                port = open_port("fixture")
                self.assertNotIn((False, True), port.seen)
                self.assertEqual(port.seen[-1], (False, False))
                self.assertTrue(port.is_open)

    def test_a_port_lost_while_opening_is_closed(self):
        port = Lines(unplug=True)
        with patch.object(sys, "platform", "darwin"), self.assertRaises(RuntimeError), \
                patch.dict(sys.modules, serial=SimpleNamespace(Serial=lambda **_settings: port)):
            open_port("fixture")
        self.assertFalse(port.is_open)

    def test_missing_changed_and_forged_ports(self):
        choice, = self.usb.choices()
        self.serial = "different"
        with self.assertRaises(RuntimeError):
            self.usb.connect(choice["key"])
        with self.assertRaises(ValueError):
            self.usb.connect("demo")
        self.assertFalse(self.port.commands)
