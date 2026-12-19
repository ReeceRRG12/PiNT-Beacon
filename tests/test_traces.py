import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from beacon import traces


def line(**fields):
    return json.dumps(fields, ensure_ascii=False) + "\n"


def header(**changes):
    fields = dict(format="beacon-spectrum", version=1, id=str(uuid4()),
                  origin="simulated", receiver="virtual-01", config=dict(channel=6),
                  startedAt="2026-12-19T15:00:00.000Z", lab=dict(runId="practice-01"))
    return line(**{**fields, **changes})


FRAME = line(type="frame", origin="simulated", t=0, dt=.1, values=[-41.6, -80.9])
GAP = line(type="gap", origin="simulated", t=.1, dt=.2, reason="No sample")
END = line(type="end", origin="simulated", duration=.3, status="complete")


class TraceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "Spectrum"
        self.store = traces.Store(self.root)
        self.head = header()

    def test_local_history_round_trip(self):
        with patch.object(traces.preferences, "_path", return_value=self.root.parent / "prefs.json"):
            self.assertEqual(traces.Store().root, self.root)
        self.assertEqual(self.store.history(), [])
        self.assertFalse(self.root.exists())
        key = self.store.begin(self.head, 1, 2)
        self.store.append(key, FRAME)
        size = self.store.append(key, GAP + END)
        self.assertEqual(size, len((self.head + FRAME + GAP + END).encode()))
        fresh = traces.Store(self.root)
        self.assertEqual(fresh.history(), [dict(
            id=key, origin="simulated", receiver="virtual-01", startedAt="2026-12-19T15:00:00.000Z",
            duration=.3, channel=6, runId="practice-01", status="complete", size=size)])
        self.assertEqual(fresh.read(key), self.head + FRAME + GAP + END)
        dest = self.root.parent / "copy.spectrum"
        self.assertTrue(fresh.save(key, dest))
        self.assertEqual(traces.read_file(dest), fresh.read(key))
        with self.assertRaises(ValueError):
            self.store.append(key, FRAME)

    def test_interruption_preserves_complete_rows(self):
        key = self.store.begin(self.head, 1, 2)
        self.store.append(key, FRAME)
        path = next(self.root.iterdir())
        torn = (self.head + FRAME).encode() + b'{"note":"\xe2\x82'
        path.write_bytes(torn)
        self.assertEqual(self.store.read(key), self.head + FRAME)
        row, = self.store.history()
        self.assertEqual((row["status"], row["duration"]), ("interrupted", .1))
        with self.assertRaisesRegex(ValueError, "changed"):
            self.store.append(key, GAP)
        self.assertEqual(path.read_bytes(), torn)

    def test_history_never_removes_or_replaces_recordings(self):
        key = self.store.begin(self.head, 1, 1)
        with self.assertRaisesRegex(ValueError, "History limit"):
            self.store.begin(header(), 1, 1)
        with self.assertRaises(FileExistsError):
            self.store.begin(self.head, 1, 2)
        with self.assertRaises(ValueError):
            self.store.save(key, self.root / "another.spectrum")
        self.assertEqual(self.store.read(key), self.head)

    def test_reject_bad_settings_paths_and_bad_data(self):
        for limit, count in [(0, 1), (17, 1), (True, 1), (1, 101), (1, 0), (1, .1)]:
            with self.assertRaises(ValueError):
                self.store.begin(self.head, limit, count)
        for bad in ("", "x", "[]\n", header(id="../beacon"), header(startedAt="yesterday"),
                    header(origin="unknown"), header(version=2)):
            with self.assertRaises(ValueError):
                self.store.begin(bad, 1, 1)
        key = self.store.begin(self.head, 1, 1)
        for bad in (FRAME.strip(), "null\n", FRAME + "x\n", FRAME.replace("simulated", "physical"),
                    FRAME.replace("0.1", "-1"), FRAME.replace("0.1", "NaN"), FRAME + END + GAP):
            with self.assertRaises(ValueError):
                self.store.append(key, bad)
        self.assertEqual(self.store.read(key), self.head)
        for bad in ("../invalid", str(uuid4())):
            with self.assertRaises(ValueError):
                self.store.read(bad)

    def test_history_survives_incompatible_and_broken_neighbours(self):
        key = self.store.begin(self.head, 1, 3)
        self.store.append(key, FRAME)
        (self.root / (str(uuid4()) + ".spectrum")).write_bytes(b"not json\n")
        (self.root / (str(uuid4()) + ".spectrum")).write_text(header(version=2))
        self.assertCountEqual([r["status"] for r in self.store.history()],
                              ["interrupted", "corrupt", "unsupported"])

    def test_maximum_byte_budget(self):
        # Fill the native writer to the last byte, including a multibyte label.
        key = self.store.begin(self.head, 16, 2)
        limit = 16 * 1024 * 1024
        row = line(type="gap", t=0, dt=1, origin="simulated", reason="µ", padding="x"*64512)
        count, remaining = divmod(limit-len(self.head.encode())-len(END.encode()), len(row.encode()))
        self.store.append(key, row*count)
        last = line(type="gap", t=0, dt=1, origin="simulated", padding="")
        last = last.replace('""', '"' + "x"*(remaining-len(last)) + '"')
        with self.assertRaisesRegex(ValueError, "size limit"):
            self.store.append(key, last + END + FRAME)
        self.assertEqual(self.store.append(key, last + END), limit)
        self.assertEqual(self.store.history()[0]["size"], limit)
        path = next(self.root.iterdir())
        with path.open("ab") as stream:
            stream.write(b"x")
        with self.assertRaisesRegex(ValueError, "16 MiB"):
            traces.read_file(path)
