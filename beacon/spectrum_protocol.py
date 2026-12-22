"""Receive-only ESP32-C5 SPC1 snapshot decoder, independent of the serial transport.

Wire format: ESPARGOS/esp-sdr 3ab3b65bb62f2d9427ee33c2c3b627427e729294
docs/spectrum.md and docs/protocol.md. No statistics or raw I/Q mode.
"""
import base64
import re
import struct
import zlib

RATE = 20_000_000
BINS = (256, 512, 1024, 2048)
_CHANNELS = (*range(1, 14), *range(36, 65, 4), *range(100, 145, 4), *range(149, 166, 4))
_HEADER = struct.Struct("<4sIQIHBBHBB")
_END = re.compile(rb"SPECEND (-?[0-9]{1,20}) (-?[0-9]{1,20})(?: [0-9]{1,20}){9} [01]\r?\n")


def configuration(channel, bins, gain):
    """The caller separately enforces the receiver's advertised limits and profiles."""
    if (type(channel) is not int or channel not in _CHANNELS or type(bins) is not int
            or bins not in BINS or type(gain) is not int or not -1 <= gain <= 150):
        raise ValueError("Invalid ESP32-C5 spectrum configuration.")
    centre = (2407 if channel <= 13 else 5000) + channel * 5
    return dict(channel=channel, centre=centre, first=centre-10, spacing=20/bins, bins=bins,
                span=20, units="dB relative", gain=gain,
                profile=f"SPC1 C5 snapshot 20 MS/s {bins}", rate=RATE, detector="mean",
                gainMode="AGC" if gain == -1 else "index")


class Decoder:
    """One negotiated capture only. SPECEND seals it, even if stop status is non-zero."""

    def __init__(self, receiver, config):
        if not isinstance(receiver, str) or not 0 < len(receiver) <= 120 or not isinstance(config, dict):
            raise ValueError("Expected receiver identity and negotiated configuration.")
        expected = configuration(config.get("channel"), config.get("bins"), config.get("gain"))
        if any(config.get(k) != v for k, v in expected.items()):
            raise ValueError("Mismatched ESP32-C5 spectrum configuration.")
        self.receiver = receiver
        self.config = dict(config)
        self.end = None
        self.errors = 0
        self._buffer = bytearray()
        self._seq = 0
        self._wire_seq = None
        self._drops = 0
        self._next = 0
        self._damaged = False

    def _event(self, kind, start, span, flags, **data):
        event = dict(type=kind, origin="physical", receiver=self.receiver, seq=self._seq,
                     t=start/RATE, dt=span/RATE, config=self.config, flags=flags, **data)
        self._seq += 1
        return event

    def _reject(self):
        self.errors += 1
        self._damaged = True

    def _accept(self, header, codes, events):
        _, seq, index, span, count, bits, gain, drops, _, _ = header
        # The wire field is unsigned 32-bit. Reject duplicates and backwards jumps,
        # accepting wrap only when the wall-time sample index also advances.
        step = 1 if self._wire_seq is None else (seq - self._wire_seq) & 0xffffffff
        if not 0 < step < 2**31 or index < self._next or drops < self._drops:
            self._reject()
            return
        if index + span > 86400 * RATE:
            self._reject()
            return

        flags = ["Mean detector"]
        if bits & 2:
            flags.append("Skipped processing")
        if bits & 4 or drops > self._drops:
            flags.append("Prior output drop")
        if bits & 8:
            flags.append("Snapshot gaps within batch, timing unknown")
        if step > 1:
            flags.append(f"Missing {step-1} wire frames")
        if self._damaged:
            flags.append("Stream resynchronised")
        if 0 in codes:
            flags.append("Quantised floor")
        if 255 in codes:
            flags.append("Quantiser ceiling")

        # Only known holes get a duration. Never distribute missing coverage
        # within an aggregate by guessing an FFT cadence.
        if index > self._next:
            events.append(self._event("gap", self._next, index-self._next, [],
                                      reason="No samples between receiver snapshots"))
        half = len(codes) // 2
        # The page turns these codes into levels. Passing it lists of numbers instead
        # took a Windows VM a quarter of every second.
        power = base64.b64encode(codes[half:] + codes[:half]).decode()
        events.append(self._event("frame", index, span, flags, power=power, wireSeq=seq,
                                  sampleIndex=index, sampleSpan=span, fftCount=count, wireFlags=bits,
                                  gainMetadata=gain, dropCount=drops,
                                  discontinuity=bool(step > 1 or self._damaged or drops > self._drops or bits & 4)))
        self._next = index + span
        self._wire_seq = seq
        self._drops = drops
        self._damaged = False

    def _drain(self, events):
        buf = self._buffer
        size = _HEADER.size + self.config["bins"] + 4
        while buf:
            if buf.startswith(b"SPECEND "):
                stop = buf.find(b"\n", 0, 264)
                if stop < 0 and len(buf) < 264:
                    return
                if stop >= 0 and _END.fullmatch(buf, 0, stop+1):
                    self.end = tuple(map(int, buf[:stop+1].split()[1:]))
                    buf.clear()
                    return
                self._reject()
                del buf[0]
            elif buf.startswith(b"SPC1"):
                if len(buf) < _HEADER.size:
                    return
                header = _HEADER.unpack_from(buf)
                _, _, _, span, count, bits, _, _, log_bins, multiplier = header
                # Only mean snapshots were negotiated. The pinned C5 packer
                # counts complete, non-overlapping FFT windows in the span.
                if (1 << log_bins != self.config["bins"] or multiplier != 2
                        or not count or span != count * self.config["bins"]
                        or bits & ~6 != 8):
                    self._reject()
                    del buf[0]
                elif len(buf) < size:
                    # A bounded firmware stop can truncate the final frame.
                    tail = _END.search(buf)
                    if not tail or tail.end() != len(buf):
                        return
                    self._reject()
                    del buf[:tail.start()]
                elif zlib.crc32(buf[:size-4]) != struct.unpack_from("<I", buf, size-4)[0]:
                    self._reject()
                    del buf[0]
                else:
                    self._accept(header, buf[_HEADER.size:size-4], events)
                    del buf[:size]
                    continue

            # Noise, a rejected boundary or a short marker at the chunk edge.
            offsets = [i for i in (buf.find(b"SPC1"), buf.find(b"SPECEND ")) if i >= 0]
            if not offsets:
                if len(buf) > 7:
                    self._damaged = True
                    del buf[:-7]
                return
            skip = min(offsets)
            if skip:
                self._damaged = True
                del buf[:skip]

    def feed(self, data):
        """Consume arbitrary byte chunks. Retain at most one unfinished record."""
        if not isinstance(data, (bytes, bytearray, memoryview)):
            raise TypeError("Expected serial bytes.")
        events = []
        for start in range(0, len(data), 4096):
            if self.end is not None:
                break
            self._buffer.extend(data[start:start+4096])
            self._drain(events)
        return events
