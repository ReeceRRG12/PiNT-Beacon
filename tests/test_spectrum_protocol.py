"""Constructed byte fixtures from ESPARGOS docs/spectrum.md at
3ab3b65bb62f2d9427ee33c2c3b627427e729294. No physical captures or firmware code.
"""
import base64
import binascii
import json
from pathlib import Path
import shutil
import subprocess
import unittest

from beacon.spectrum_protocol import Decoder, configuration


END = b"SPECEND 0 0 2 2048 10100 0 100 2 0 0 8 1\r\n"


def packet(seq=0, start=0, bins=256, span=1024, flags=8, drops=0,
           count=4, factor=2, power=None):
    # Populate offsets directly so the fixture does not share the unpacker's struct.
    body = bytearray(28)
    body[:4] = b"SPC1"
    for offset, size, value in [(4, 4, seq), (8, 8, start), (16, 4, span), (20, 2, count),
                                (22, 1, flags), (23, 1, 93), (24, 2, drops),
                                (26, 1, bins.bit_length()-1), (27, 1, factor)]:
        body[offset:offset+size] = value.to_bytes(size, "little")
    body.extend(bytes([20] * bins) if power is None else power)
    return bytes(body) + binascii.crc32(body).to_bytes(4, "little")


def levels(row):
    return [(code - 255) / 2 for code in base64.b64decode(row["power"], validate=True)]


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        self.config = configuration(6, 256, -1)
        self.decoder = Decoder("fixture-a", self.config)

    def test_fft_order_and_level_reference(self):
        power = bytearray([45] * 256)
        power[0], power[32], power[128], power[224] = 70, 175, 0, 145
        src = packet(0x12345678, 2**33 + 17, flags=14, drops=17, power=power)
        self.assertEqual(self.decoder.feed(src[:1]), [])
        self.assertEqual(self.decoder.feed(src[1:-1]), [])
        gap, row = self.decoder.feed(src[-1:])
        self.assertEqual((gap["type"], gap["t"], gap["dt"]), ("gap", 0, (2**33+17)/20000000))
        self.assertEqual((row["wireSeq"], row["sampleIndex"], row["gainMetadata"], row["dropCount"]),
                         (0x12345678, 2**33+17, 93, 17))
        self.assertEqual((row["t"], row["dt"]), ((2**33+17)/20000000, .0000512))
        self.assertEqual((row["receiver"], row["origin"]), ("fixture-a", "physical"))
        self.assertEqual((row["wireFlags"], row["fftCount"]), (14, 4))
        self.assertIn("Snapshot gaps within batch, timing unknown", row["flags"])
        c = row["config"]
        self.assertEqual((c["units"], c["first"], c["centre"], c["spacing"]),
                         ("dB relative", 2427, 2437, .078125))
        for i, freq, level in [(0, 2427, -127.5), (96, 2434.5, -55), (128, 2437, -92.5),
                               (160, 2439.5, -40)]:
            self.assertEqual(c["first"]+i*c["spacing"], freq)
            self.assertEqual(levels(row)[i], level)

    def test_negotiated_profile_and_independent_receiver(self):
        for bins in (256, 512, 1024, 2048):
            config = configuration(44, bins, 13)
            self.assertEqual(config["centre"], 5220)
            src = packet(bins=bins, span=4096, count=4096//bins)
            other = Decoder("fixture-b", config)
            parts = [row for byte in src for row in other.feed(bytes([byte]))]
            self.assertEqual((parts[0]["receiver"], len(levels(parts[0]))), ("fixture-b", bins))
        for bad in [(0, 256, -1), (6, 128, 0), (6, 256, -2), (6, 256, float("nan")),
                    (True, 256, 0), (200, 256, 1)]:
            with self.assertRaises(ValueError):
                configuration(*bad)
        with self.assertRaises(ValueError):
            Decoder("fixture", dict(self.config, units="dBFS"))

    def test_crc_header_validation_and_resynchronisation(self):
        bad_crc = bytearray(packet())
        bad_crc[35] ^= 1
        bad_length = packet(bins=512)
        dropped = packet()[:60] + packet()[61:]
        junk = b"".join([bad_crc, bad_length, packet(factor=1), packet(count=0),
                         packet(span=0), packet(flags=16), dropped])
        row, = self.decoder.feed(junk + packet(10))
        self.assertEqual(self.decoder.errors, 7)
        self.assertEqual(row["wireSeq"], 10)
        self.assertTrue(row["discontinuity"])
        self.assertIn("Stream resynchronised", row["flags"])

    def test_known_holes_duplicate_stale_and_wrap(self):
        sequence = (packet(0xffffffff) + packet(0, 1024) + packet(0, 2048) +
                    packet(0xffffffff, 2048) + packet(1, 1024) + packet(2, 20_002_048))
        rows = self.decoder.feed(sequence)
        self.assertEqual(self.decoder.errors, 3)
        self.assertEqual([r["type"] for r in rows], ["frame", "frame", "gap", "frame"])
        self.assertEqual([r["seq"] for r in rows], list(range(4)))
        self.assertEqual((rows[2]["t"], rows[2]["dt"]), (.0001024, 1))
        self.assertNotIn("power", rows[2])
        self.assertIn("Missing 1 wire frames", rows[3]["flags"])

    def test_incompatible_capture_does_not_establish_sample_clock(self):
        for invalid in [packet(flags=9), packet(flags=0), packet(span=1025),
                        packet(start=2**53), packet(flags=24)]:
            self.assertEqual(self.decoder.feed(invalid), [])
        self.assertEqual(self.decoder.errors, 5)
        row, = self.decoder.feed(packet())
        self.assertEqual((row["t"], row["fftCount"], row["config"]["detector"]), (0, 4, "mean"))

    def test_bounded_noise_partial_stop_and_bad_end(self):
        self.decoder.feed(b"x" * 1000000 + b"SPECEND 0 1\n")
        self.assertIsNone(self.decoder.end)
        self.assertLessEqual(len(self.decoder._buffer), 7)
        self.decoder.feed(packet()[:40] + END[:4])
        self.assertIsNone(self.decoder.end)
        self.assertEqual(self.decoder.feed(END[4:]), [])
        self.assertEqual(self.decoder.end, (0, 0, 2, 2048, 10100, 0, 100, 2, 0, 0, 8, 1))
        self.assertEqual(self.decoder.feed(packet()), [])
        fresh = Decoder("fixture-b", self.config)
        self.assertEqual(len(fresh.feed(packet() + END)), 1)
        self.assertEqual(fresh.end, self.decoder.end)

    @unittest.skipUnless(shutil.which("node"), "Node needed for the shared analyser and replay")
    def test_decoded_frames_enter_the_production_analyser_and_recording(self):
        power = bytearray(256)
        power[32] = 175
        events = self.decoder.feed(packet(power=power) + packet(1, 20_001_024))
        script = """
          const assert=require('node:assert/strict')
          const S=require('./ui/spectrum.js'),T=require('./ui/spectrum_trace.js')
          const events=JSON.parse(require('node:fs').readFileSync(0,'utf8')).map(({power,...e})=>
            power?{...e,values:T.levels(power)}:e)
          const analyser=new S.Analyser()
          const h=T.header(events[0],'c4602305-64cd-4b52-8623-105cfefd1243','2026-12-19T00:00:00Z')
          let data=''
          const writer=new T.Writer(h,1,chunk=>{data+=chunk})
          for(const e of events) analyser.accept(e,event=>writer.write(event))
          writer.finish('complete').then(()=>{
            const replay=new T.Replay(writer.head+data)
            assert.deepEqual(replay.records,events)
            assert.equal(replay.origin,'physical')
            assert.equal(replay.receiver,'fixture-a')
            const again=new S.Analyser(),player=new S.Player(replay,again)
            player.play()
            player.advance(2)
            assert.deepEqual(again.peak,analyser.peak)
            assert.equal(again.peak[160],-40)
            assert.equal(again.history[1].dt,1)
            assert.equal(again.current.wireSeq,1)
          }).catch(e=>{console.error(e);process.exitCode=1})
        """
        subprocess.run(["node", "-e", script], check=True, cwd=Path(__file__).resolve().parents[1],
                       input=json.dumps(events), text=True, timeout=15)
