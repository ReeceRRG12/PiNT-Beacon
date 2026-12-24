"""All traffic and clock examples are synthetic. No adapters or sockets."""
import json
from pathlib import Path
import unittest
from unittest.mock import patch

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
        # Beacon 0.8.0 accepted one where nothing arrived, so a survey can hold it.
        doc["end"]["sum"].update(packets=0, lost_packets=0, lost_percent=0, jitter_ms=0)
        run = parse(json.dumps(doc))
        self.assertEqual((run["receiverMbps"], run["lossPercent"], run["jitterMs"]), (None, None, None))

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

    def test_interval_across_the_warmup_boundary_is_left_out(self):
        doc = json.loads(fixture("tcp-reverse.json"))
        clean = parse(json.dumps(doc))
        rows = [i for i in doc["intervals"] if not i["sum"].get("omitted")]
        first = doc["intervals"].index(rows[0])
        # Captured from iPerf3 3.22.2: a two second interval with collapsed times.
        for start, end in ((.999, 1.001), (1.001, .999)):
            crossing = dict(rows[0]["sum"], start=start, end=end, seconds=2.000071)
            broken = [*doc["intervals"][:first], {"sum": crossing}, *doc["intervals"][first + 1:]]
            run = parse(json.dumps(dict(doc, intervals=broken)))
            self.assertEqual(run["intervals"], clean["intervals"][1:])
            self.assertEqual(run["receiverMbps"], clean["receiverMbps"])

    def test_server_output_repeats_fields(self):
        raw = fixture("udp-loss.json")
        self.assertEqual(parse(raw.replace('"omit": 0', '"omit": 0, "target_bitrate": 20000000')), parse(raw))
        for repeat in ('"target_bitrate": 1', '"omit": false'):
            with self.assertRaisesRegex(ValueError, "Ambiguous"):
                parse(raw.replace('"omit": 0', '"omit": 0, ' + repeat))
        with self.assertRaisesRegex(ValueError, "server is busy"):
            parse('{"start": {}, "error": "the server is busy", "error": "unable to send control message"}')

    def test_udp_loss_needs_arrivals(self):
        doc = json.loads(fixture("udp-loss.json"))
        received = doc["end"]["sum_received"]
        # Nothing arrived. iPerf3 still writes zero loss and zero jitter.
        received.update(bits_per_second=0, packets=0, lost_packets=0, lost_percent=0, jitter_ms=0)
        run = parse(json.dumps(doc))
        self.assertEqual((run["receiverMbps"], run["lossPercent"], run["jitterMs"]), (0, None, None))
        self.assertEqual((run["undelivered"], run["sentPackets"]), (5000, 5000))
        # The path stopped half way, so no later datagram revealed the gap.
        received.update(bits_per_second=1e7, packets=2500, jitter_ms=.4)
        run = parse(json.dumps(doc))
        self.assertEqual((run["lossPercent"], run["jitterMs"], run["undelivered"]), (None, .4, 2500))
        # Half a second can still be in flight at the end.
        received.update(packets=3750, lost_packets=75, lost_percent=2)
        run = parse(json.dumps(doc))
        self.assertEqual(run["lossPercent"], 2)
        self.assertNotIn("undelivered", run)
        # An empty receiver interval has no loss or jitter either.
        for item in doc["intervals"]:
            item["sum"].update(sender=False, packets=0, lost_packets=0, lost_percent=0, jitter_ms=0)
        doc["start"]["test_start"]["reverse"] = 1
        row = parse(json.dumps(doc))["intervals"][0]
        self.assertEqual((row["lossPercent"], row["jitterMs"]), (None, None))

    def test_late_datagram_keeps_the_run(self):
        doc = json.loads(fixture("udp-loss.json"))
        doc["start"]["test_start"]["reverse"] = 1
        for item, lost in zip(doc["intervals"], (1, -1)):
            item["sum"].update(sender=False, lost_packets=lost, lost_percent=lost * 100 / 2500, jitter_ms=.4)
        doc["end"]["sum_received"].update(lost_packets=-1, lost_percent=-.02)
        run = parse(json.dumps(doc))
        self.assertEqual([row["lossPercent"] for row in run["intervals"]], [.04, None])
        self.assertEqual(run["lossPercent"], 0)
        doc["end"]["sum_received"].update(lost_packets=6000, lost_percent=120)
        with self.assertRaises(ValueError):
            parse(json.dumps(doc))

    def test_warmup_loss_from_older_programs_is_unknown(self):
        doc = json.loads(fixture("udp-loss.json"))
        test, streams = doc["start"]["test_start"], [{"udp": {"lost_packets": 101}}, {"udp": {"lost_packets": 150}}]
        doc["end"]["streams"] = streams
        self.assertEqual(parse(json.dumps(doc))["lossPercent"], 5)  # No warm-up.
        test["omit"] = 2
        self.assertIsNone(parse(json.dumps(doc))["lossPercent"])
        streams[0]["udp"]["lost_packets"] = 100
        self.assertEqual(parse(json.dumps(doc))["lossPercent"], 5)
        doc["start"]["version"] = "iperf 3.12"
        self.assertIsNone(parse(json.dumps(doc))["lossPercent"])
        # Warm-up losses over a shorter measured window can pass 100%.
        with patch.dict(doc["end"]["sum_received"], lost_packets=2600, lost_percent=107.96):
            run = parse(json.dumps(doc))
            self.assertEqual((run["lossPercent"], run["jitterMs"]), (None, .432))
        test["reverse"] = 1
        self.assertEqual(parse(json.dumps(doc | {"intervals": []}))["lossPercent"], 5)

    def test_losses_hidden_by_an_older_server_are_unknown(self):
        # Without warm-up, a newer client writes 0 whatever an older server lost.
        doc = json.loads(fixture("udp-loss.json"))
        size = doc["start"]["test_start"]["blksize"]
        final = doc["end"]["sum_received"]
        final.update(lost_packets=0, lost_percent=0)
        for arrived, loss in ((5000, 0), (4999, 0), (3000, None), (0, None)):
            with self.subTest(arrived=arrived):
                final["bytes"] = arrived * size
                self.assertEqual(parse(json.dumps(doc))["lossPercent"], loss)
        # The server's own output and downloads count their own arrivals.
        doc["start"]["test_start"]["reverse"] = 1
        self.assertEqual(parse(json.dumps(doc | {"intervals": []}))["lossPercent"], 0)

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
