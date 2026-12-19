"""All traffic and clock examples are synthetic. No adapters or sockets."""
import json
from pathlib import Path
import unittest

from beacon.iperf_results import common, parse


def fixture(name):
    return (Path(__file__).parent / "fixtures" / "iperf" / name).read_text(encoding="utf-8")


class Results(unittest.TestCase):
    def test_forward_tcp_parallel_and_omit(self):
        run = parse(fixture("tcp-forward.json"))
        self.assertEqual(run["version"], "iperf 3.12")
        self.assertEqual((run["direction"], run["streams"]), ("upload", 2))
        self.assertEqual((run["receiverMbps"], run["retransmits"]), (90, 4))
        self.assertIsNone(run["lossPercent"])
        self.assertEqual([row["senderMbps"] for row in run["intervals"]], [100, 100])
        self.assertEqual([row["retransmits"] for row in run["intervals"]], [3, 1])
        self.assertIsNone(run["intervals"][0]["receiverMbps"])

    def test_reverse_tcp_sender_flag_means_local(self):
        run = parse(fixture("tcp-reverse.json"))
        self.assertEqual((run["direction"], run["timestamp"]), ("download", 1767225600.123))
        self.assertEqual((run["host"], run["port"]), ("192.0.2.1", 5202))
        self.assertEqual((run["receiverMbps"], run["senderMbps"], run["retransmits"]), (80, 88, 7))
        self.assertEqual(run["measuredSeconds"], 4)
        self.assertEqual(run["intervals"][0]["receiverMbps"], 65)
        self.assertIsNone(run["intervals"][0]["retransmits"])
        self.assertIsNone(run["intervals"][0]["senderMbps"])

    def test_streamed_and_continuous_omit_offsets(self):
        raw = fixture("tcp-stream.jsonl")
        run = parse(raw)
        self.assertIsNone(run["retransmits"])
        self.assertEqual([row["start"] for row in run["intervals"]], [0, 1, 2, 3])
        events = list(map(json.loads, raw.splitlines()))
        for event in events[2:-1]:
            for edge in ("start", "end"):
                event["data"]["sum"][edge] += 1
        self.assertEqual(parse("\n".join(map(json.dumps, events))), run)

    def test_udp_loss_vs_configured_load(self):
        doc = json.loads(fixture("udp-loss.json"))
        run = parse(json.dumps(doc))
        self.assertEqual((run["targetBps"], run["blockSize"]), (20000000, 1000))
        self.assertEqual((run["receiverMbps"], run["jitterMs"], run["lossPercent"]), (19, .432, 5))
        self.assertIsNone(run["retransmits"])
        self.assertIsNone(run["intervals"][0]["lossPercent"])
        # Older UDP SUMs combine sender traffic and receiver loss.
        doc["start"]["version"] = "iperf 3.9"
        doc["end"] = {"sum": doc["end"]["sum"]}
        run = parse(json.dumps(doc))
        self.assertIsNone(run["receiverMbps"])
        self.assertEqual((run["lossPercent"], run["jitterMs"]), (5, .432))

    def test_upload_server_and_download_client_receiver_intervals(self):
        doc = json.loads(fixture("udp-loss.json"))
        for item in doc["intervals"]:
            item["sum"].update(sender=False, lost_packets=125, jitter_ms=.432, bits_per_second=19000000)
        doc["start"].pop("connecting_to")
        doc["start"]["accepted_connection"] = {"host": "192.0.2.2", "port": 30000}
        run = parse(json.dumps(doc))
        self.assertEqual(run["direction"], "upload")
        row = run["intervals"][0]
        self.assertEqual((row["receiverMbps"], row["lossPercent"], row["jitterMs"]), (19, 5, .432))
        doc["start"].pop("accepted_connection")
        doc["start"]["test_start"]["reverse"] = 1
        self.assertEqual(parse(json.dumps(doc))["intervals"][0], row)

    def test_reverse_server_intervals_do_not_determine_goodput(self):
        doc = json.loads(fixture("tcp-forward.json"))
        doc["start"].pop("connecting_to")
        doc["start"]["test_start"]["reverse"] = 1
        doc["start"]["accepted_connection"] = {"host": "192.0.2.2", "port": 30000}
        run = parse(json.dumps(doc))
        self.assertEqual(run["direction"], "download")
        self.assertEqual(run["receiverMbps"], 90)
        self.assertIsNone(run["intervals"][0]["receiverMbps"])
        doc["end"]["sum_received"]["bits_per_second"] = 0
        with self.assertRaisesRegex(ValueError, "client JSON"):
            parse(json.dumps(doc))

    def test_busy_and_invalid_or_interrupted(self):
        with self.assertRaisesRegex(ValueError, "busy"):
            parse(fixture("busy.json"))
        for file in ("truncated.json", "malformed.json", "interrupted.jsonl"):
            with self.subTest(file=file), self.assertRaises(ValueError):
                parse(fixture(file))
        raw = fixture("tcp-reverse.json")
        for invalid in (None, "null", "[]", "{}", raw.replace("3.22.2", "2.1.9"),
                        raw.replace('"bidir": 0', '"bidir": 1'), raw.replace('"reverse": 1', '"reverse": 0'),
                        raw.replace("80000000", "-1"), raw.replace("80000000", "NaN"),
                        raw.replace("80000000", "1e400"), raw.replace('"sum_received"', '"sum_sent"'),
                        fixture("tcp-stream.jsonl") * 2, '{"event":"error","data":"test interrupted"}'):
            with self.assertRaises(ValueError):
                parse(invalid)


class MultiStation(unittest.TestCase):
    def setUp(self):
        self.a, self.b = json.loads(fixture("clocks.json"))
        self.a["result"] = parse(fixture("tcp-reverse.json"))
        self.b["result"] = parse(fixture("tcp-stream.jsonl"))
        self.entries = [self.a, self.b]

    def aligned(self, error):
        self.b["startUtc"] = self.a["startUtc"]
        self.a["uncertaintyMs"] = self.b["uncertaintyMs"] = error
        return common(self.entries)

    def test_clock_evidence_and_overlap_required(self):
        self.assertIn("overlap", common(self.entries)["reason"])
        for missing in ("startUtc", "uncertaintyMs"):
            self.aligned(0)
            self.a[missing] = None
            self.assertIsNone(common(self.entries)["receiverMbps"])
            self.a[missing] = self.b[missing]
        self.assertIsNone(self.aligned(-1)["receiverMbps"])
        self.assertIsNone(self.aligned(6)["receiverMbps"])
        self.assertIsNone(self.aligned(3000)["receiverMbps"])

    def test_exact_and_guarded_overlap(self):
        result = self.aligned(0)
        self.assertEqual((result["seconds"], result["count"], result["receiverMbps"]), (4, 4, 170))
        result = self.aligned(2)
        self.assertEqual(result["overlapSeconds"], 3.996)
        self.assertEqual((result["seconds"], result["count"], result["receiverMbps"]), (2, 2, 175))
        self.assertEqual(result["startUtc"], "2026-01-01T00:00:02.000000Z")
        self.assertEqual(result["endUtc"], "2026-01-01T00:00:04.000000Z")

    def test_staggered_and_unmatched_bins(self):
        self.aligned(0)
        self.b["startUtc"] = "2026-01-01T00:00:03Z"
        result = common(self.entries)
        self.assertEqual((result["seconds"], result["receiverMbps"]), (2, 172.5))
        self.b["startUtc"] = "2026-01-01T00:00:03.100Z"
        result = common(self.entries)
        self.assertEqual(result["overlapSeconds"], 1.9)
        self.assertIsNone(result["receiverMbps"])

    def test_no_aggregation_across_gaps_or_duplicate_station(self):
        self.a["result"]["intervals"].pop(2)
        result = self.aligned(0)
        self.assertEqual((result["seconds"], result["receiverMbps"]), (2, 167.5))
        self.assertIsNone(common([self.a, self.a])["receiverMbps"])

    def test_weight_by_interval_duration(self):
        for station in self.entries:
            rows = station["result"]["intervals"]
            rows[0]["end"] = rows[1]["start"] = .5
        result = self.aligned(0)
        self.assertEqual(result["receiverMbps"], (65 * .5 + 90 * 1.5 + 80 + 85) / 4 + 90)

    def test_no_sender_aggregation(self):
        self.a["result"] = self.b["result"] = parse(fixture("tcp-forward.json"))
        result = self.aligned(0)
        self.assertIsNone(result["receiverMbps"])
        self.assertIn("receiver intervals", result["reason"])
