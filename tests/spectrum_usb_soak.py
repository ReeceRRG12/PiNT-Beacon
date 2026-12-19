"""One minute through the native reader with a paced, in-memory SPC1 cable.

Run with python tests/spectrum_usb_soak.py. The rate and consumer delays are
test inputs, not measurements of an ESP32-C5 or the desktop rendering speed.
"""
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from beacon.spectrum_usb import Receiver
from test_spectrum_protocol import packet
from test_spectrum_usb import Cable


FPS = 625  # 288 bytes per frame, 180,000 B/s at this artificial cadence.
FRAMES = 60 * FPS
STEP = 20_000_000 // FPS
BAD = 12_345


class PacedCable(Cable):
    def __init__(self):
        super().__init__("paced")
        self.sent = self.stops = 0

    def write(self, data):
        if data.startswith(b"SPEC "):
            self.start = time.monotonic()
        if data == b"\n":
            self.stops += 1
        return super().write(data)

    @property
    def in_waiting(self):
        # The wire clock advances independently of both the reader and polls.
        if self.streaming and not self.pending:
            due = int((time.monotonic() - self.start) * FPS)
            while self.sent < min(due, FRAMES) and len(self.pending) < 16384:
                data = packet(self.sent, self.sent * STEP)
                if self.sent == BAD:
                    data = data[:-1] + bytes([data[-1] ^ 1])
                self.pending.extend(data)
                self.sent += 1
        return len(self.pending)


def main():
    port = PacedCable()
    usb = Receiver(lambda: {"mock": "soak"}, lambda path: port)
    ticket = usb.connect(usb.choices()[0]["key"])["ticket"]
    try:
        config = usb.start(ticket, 6, 256, -1)
        seq = expected = previous_end = full_batches = 0
        stalled = False
        while expected < FRAMES:
            elapsed = time.monotonic() - port.start
            assert elapsed < 75, "Reader failed to catch up"
            if elapsed >= 5 and not stalled:
                stalled = True
                time.sleep(1)  # Suspend only the consumer, leaving capture running.
            batch = usb.read(ticket)
            assert not batch["error"] and not batch["ended"], batch["error"]
            assert len(batch["events"]) <= 256
            for event in batch["events"]:
                assert event["seq"] == seq and event["config"] == config
                assert event["origin"] == "physical" and event["receiver"] == "C5-soak"
                assert event["t"] == previous_end / 20_000_000
                if seq % 2:
                    assert event["type"] == "gap" and "values" not in event
                    end = expected * STEP
                else:
                    assert event["type"] == "frame" and event["wireSeq"] == expected
                    assert event["sampleIndex"] == previous_end == expected * STEP
                    assert event["sampleSpan"] == 1024 and len(event["values"]) == 256
                    assert event["discontinuity"] == (expected == BAD + 1)
                    if expected == BAD + 1:
                        assert "Stream resynchronised" in event["flags"]
                    end = previous_end + 1024
                    expected += 1
                    if expected == BAD:
                        expected += 1
                assert event["dt"] == (end - previous_end) / 20_000_000
                previous_end = end
                seq += 1
            if len(batch["events"]) == 256:
                full_batches += 1
            elif expected < FRAMES:
                time.sleep(.024)
        result = usb.stop(ticket)
        elapsed = time.monotonic() - port.start
        assert result == dict(events=[], error="", invalid=1, ended=True), result
        assert port.closed and port.stops == 1 and port.commands[-1] == "RELEASE"
        assert stalled and full_batches and port.sent == FRAMES and seq == 2 * (FRAMES - 1) - 1
        print(f"Fake USB, {elapsed:.2f} s, {port.sent} packets at {FPS}/s, {port.sent * 288} bytes")
        print(f"{seq // 2 + 1} frames, {seq // 2} gaps, 1 injected bad CRC, "
              f"1 s consumer stall, {full_batches} full polls, clean stop and release")
    finally:
        usb.shutdown()


if __name__ == "__main__":
    main()
