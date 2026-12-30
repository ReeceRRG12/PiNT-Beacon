"""Portable AV parity, safety and report checks. No peer, radio or executable."""
from copy import deepcopy
from dataclasses import asdict, replace
import json
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

import app
from beacon.av import evidence, fixtures, plan, report, session


EXAMPLES = Path(__file__).parent / "fixtures" / "av"


def simulate(case="healthy", reserve=15, **changes):
    settings = replace(plan.example_settings(case), **changes)
    return session.Session(settings, reserve, case, "Stage left").run(True)


class AV(unittest.TestCase):
    def setUp(self):
        for name in ("socket.socket.__init__", "socket.getaddrinfo", "subprocess.Popen",
                     "app.collector", "beacon.flow_native.local_sources"):
            attempt = self.enterContext(patch(name, side_effect=AssertionError(name)))
            self.addCleanup(attempt.assert_not_called)

    def test_all_portable_fixtures_and_round_trips(self):
        for key, case in plan.FIXTURES["cases"].items():
            with self.subTest(key):
                doc = simulate(key)
                result = doc["result"]
                self.assertEqual(case["expected"], {k: result[k] for k in case["expected"]})
                report.FLOW.validate(result)
                self.assertEqual(report.read(report.export(doc, False, False)), doc)
                self.assertEqual(json.loads(report.export(doc, True, False)), result)
                for shared in (True, False):
                    raw = report.export(doc, shared, True)
                    self.assertNotIn("Stage left", raw)
                    self.assertEqual(report.read(raw)["result"]["recommended_mbps"], result["recommended_mbps"])
        self.assertEqual(simulate("edge")["result"], plan._data("edge-result.json"))

    def test_radio_example_and_redaction_marker(self):
        doc = fixtures.example()
        self.assertEqual(report.read(report.export(doc, True, False))["result"], plan._data("edge-result.json"))
        shared = report.read(report.export(doc, False, True))
        self.assertEqual(shared["samples"][-1]["after"]["rssi"], -56)
        self.assertFalse(shared["location"])
        with self.assertRaises(ValueError):
            report.read(json.dumps(dict(doc, redacted=True)))

    def test_short_last_bucket_and_download_tail(self):
        sample = fixtures.capture(plan.Settings(local="decoder"), 500, 5, {})
        sender = sample["end"]["sum_sent"]
        sender.update(seconds=5.001, bytes=sender["bytes"] + 53 * 1200, packets=sender["packets"] + 53)
        trial = evidence.assess(sample, "download", "probe", 500, 5)
        self.assertEqual(trial["status"], "clean")
        doc = simulate(local="decoder")
        doc["result"]["trials"][0] = trial
        self.assertIn("53 extra sender packets", report.export(doc, False, True))
        sender["seconds"] = 5.006
        self.assertEqual(evidence.assess(sample, "download", "probe", 500, 5)["status"], "inconclusive")

        sample = fixtures.capture(plan.Settings(), 500, 5, {})
        rows = sample["server_output_json"]["intervals"]
        last = rows[-1]["sum"]
        last["bytes"] -= 1200
        last["packets"] -= 1
        rows.append({"sum": dict(last, start=5, end=5.001, seconds=.001, bytes=1200, packets=1)})
        for jitter, expected in ((.1, "clean"), (1.6, "borderline"), (2.2, "failed")):
            rows[-1]["sum"]["jitter_ms"] = jitter
            self.assertEqual(evidence.assess(sample, "upload", "probe", 500, 5)["status"], expected)

    def test_redaction_only_preserves_bounded_sender_disclosures(self):
        doc = simulate()
        trial = doc["result"]["trials"][0]
        note = " Sender interval samples total 1200 B less than the verified final counter."
        for suffix in (note + " Private field", note.replace("1200", "1"), note.replace("1200", "36000")):
            with self.subTest(suffix=suffix):
                trial["reason"] = "Private note." + suffix
                shared = report.read(report.export(doc, False, True))
                self.assertEqual(shared["result"]["trials"][0]["reason"], "Free text withheld.")

    def test_portable_receiver_inputs(self):
        for case, rate in (("burst", 500), ("ceiling", 735)):
            raw = json.loads((EXAMPLES / f"{case}-probe.json").read_text())
            settings = plan.example_settings(case)
            self.assertEqual(raw, fixtures.capture(settings, rate, 5, plan.FIXTURES["cases"][case]))
            trial = evidence.assess(raw, settings.iperf_direction, "probe", rate, 5)
            self.assertIn(trial, simulate(case)["result"]["trials"])

    def test_profile_direction_and_caps(self):
        for profile, target in {"adaptive-1080p60": 400, "adaptive-uhd30": 517,
                                "adaptive-uhd60": 750, "adaptive-dci60": 782, "variable": 750}.items():
            self.assertEqual(plan.Settings(profile=profile).target, target)
        for local, reverse, expected in (("encoder", False, "upload"), ("decoder", False, "download"),
                                          ("encoder", True, "download"), ("decoder", True, "upload")):
            r = simulate(local=local, reverse=reverse)["result"]
            self.assertEqual(r["iperf_direction"], expected)
            if reverse:
                self.assertEqual(r["profile_verdict"], "reverse_only")
                self.assertIsNone(r["recommended_mbps"])
        r = simulate(profile="custom", bitrate_mbps=70)["result"]
        self.assertEqual(r["recommended_mbps"], 71)
        self.assertFalse(r["eligible_profiles"])
        self.assertIsNone(r["fixed_range_mbps"])
        r = simulate(profile="fixed", bitrate_mbps=950)["result"]
        self.assertEqual(r["profile_verdict"], "insufficient_headroom")
        self.assertTrue(r["ceiling_reached_cleanly"])
        self.assertIsNone(simulate(ceiling_mbps=240)["result"]["recommended_mbps"])
        self.assertEqual(plan.preview(plan.Settings(mode="search"), 15)["seconds"], 175)
        self.assertEqual(plan.preview(plan.Settings(), 15)["seconds"], 70)
        self.assertEqual(plan.preview(plan.Settings(mode="search"), 15)["trials"], 15)
        for invalid in (dict(profile="fixed", bitrate_mbps=199), dict(profile="custom", bitrate_mbps=951),
                        dict(ceiling_mbps=941), dict(reverse=1), dict(reserve=0), dict(reserve=91),
                        dict(mode="tcp"), dict(ceiling_mbps=True), dict(ceiling_mbps=1.5)):
            with self.subTest(invalid), self.assertRaises(ValueError):
                simulate(**invalid)
        doc = simulate(reserve=20)
        self.assertEqual(doc["result"]["highest_clean_mbps"], 531)
        with self.assertRaises(ValueError):
            report.export(doc, True, False)
        self.assertEqual(report.read(report.export(doc, False, False)), doc)

    def test_discrepancies_and_tail_in_flight(self):
        sample = fixtures.capture(plan.Settings(), 500, 5, {})
        for field in ("cookie", "gap", "negative", "role", "wrong_plan", "sum", "packets", "tail", "duration"):
            trial = deepcopy(sample)
            server, end = trial["server_output_json"], trial["end"]
            if field == "cookie":
                server["start"]["cookie"] = "foreign"
            elif field == "gap":
                server["intervals"].pop(1)
            elif field == "negative":
                server["intervals"][1]["sum"]["lost_packets"] = -1
            elif field == "role":
                end["sum_received"]["sender"] = True
            elif field == "wrong_plan":
                trial["start"]["test_start"]["num_streams"] = 2
            elif field == "sum":
                end["sum"] = end.pop("sum_received")
            elif field == "duration":
                end["sum_sent"]["seconds"] = 4
            else:
                end["sum_sent"]["packets"] += 1
                if field == "tail":
                    end["sum_sent"]["bytes"] += 1200
            with self.subTest(field):
                self.assertEqual(evidence.assess(trial, "upload", "probe", 500, 5)["status"], "inconclusive")

    def test_partial_receiver_datagrams_cannot_cancel_across_intervals(self):
        raw = fixtures.capture(plan.Settings(), 500, 5, {})
        rows = raw["server_output_json"]["intervals"]
        rows[0]["sum"]["bytes"] -= 1
        rows[1]["sum"]["bytes"] += 1
        trial = evidence.assess(raw, "upload", "probe", 500, 5)
        self.assertEqual(trial["status"], "inconclusive")

    def test_worst_interval_and_failed_confirmation_repeat(self):
        raw = fixtures.capture(plan.Settings(), 500, 5, {})
        rows = raw["server_output_json"]["intervals"]
        for jitter, status in ((1, "clean"), (1.5, "borderline"), (2.1, "failed")):
            rows[2]["sum"]["jitter_ms"] = jitter
            trial = evidence.assess(raw, "upload", "probe", 500, 5)
            self.assertEqual(trial["status"], status)
            self.assertEqual(trial["worst_interval"]["start_s"], 2)
        rows[2]["sum"]["jitter_ms"] = .1
        rows[1]["sum"]["bytes"] -= 4_999_200
        rows[3]["sum"]["bytes"] += 4_999_200
        trial = evidence.assess(raw, "upload", "probe", 500, 5)
        self.assertEqual(trial["status"], "failed")
        self.assertEqual(trial["worst_interval"]["start_s"], 1)

        seen = []
        def intermittent(settings, rate, duration, case):
            if rate == 300 and duration == 30 and not seen:
                seen.append(rate)
                case = {"loss_by_second": {"20": .08}}
            return fixtures.capture(settings, rate, duration, case)

        with patch.object(session, "capture", intermittent):
            r = simulate(mode="search", ceiling_mbps=300)["result"]
        self.assertEqual([t["status"] for t in r["trials"][-3:]], ["borderline", "clean", "clean"])
        self.assertEqual((r["highest_clean_probe_mbps"], r["highest_clean_mbps"]), (300, 200))

    def test_worst_interval_is_the_second_with_no_packets(self):
        for local in ("encoder", "decoder"):
            settings = plan.Settings(local=local)
            data = fixtures.capture(settings, 500, 5, {})
            rows = data["server_output_json"]["intervals"] if local == "encoder" else data["intervals"]
            for row in rows[2:]:
                row["sum"].update(bytes=0, packets=0)
            with self.subTest(local):
                trial = evidence.assess(data, settings.iperf_direction, "probe", 500, 5)
                self.assertEqual(trial["status"], "stopped")
                self.assertEqual(trial["worst_interval"], dict(start_s=2, end_s=3, receiver_mbps=0,
                                 lost_packets=None, loss_percent=None, jitter_ms=None))
        # The live stream repeats the last jitter and a zero loss count for an empty second.
        full = dict(start=0, end=1, seconds=1, bytes=1200, packets=1, mbps=.0096, lost_packets=0,
                    loss_percent=0, jitter_ms=.2)
        empty = dict(full, start=1, end=2, bytes=0, packets=0, mbps=0)
        self.assertEqual(evidence._worst([full, empty])["loss_percent"], None)
        self.assertEqual(evidence._worst([full, empty])["start_s"], 1)
        # A healthy run can close with an empty fragment.
        tail = dict(empty, end=1.0004, seconds=.0004)
        self.assertEqual(evidence._worst([full, tail])["start_s"], 0)

    def test_borderline_import_needs_sender_evidence(self):
        raw = json.loads((plan.KIT / "edge-result.json").read_text())
        trial = next(t for t in raw["trials"] if t["status"] == "borderline")
        for rate in (None, trial["requested_mbps"] * .98):
            trial["sender_mbps"] = rate
            with self.subTest(rate=rate), self.assertRaises(ValueError):
                report.read(json.dumps(raw))

    def test_import_check_and_no_hidden_execution(self):
        raw = (plan.KIT / "edge-result.json").read_text()
        with self.assertRaisesRegex(ValueError, "location reads like"):
            report.read(raw, "Token: gate 7")
        doc = report.read(raw, "Stage left")
        self.assertEqual(json.loads(report.export(doc, True, False)), json.loads(raw))
        doc["result"]["reason"] = "private remarks"
        self.assertNotIn("private remarks", report.export(doc, True, True))
        self.assertEqual(doc["result"]["reason"], "private remarks")
        for change in ({"schema": "pint.av.result/2"}, {"source": "live"}, {"path": "tool"},
                       {"recommended_mbps": 600}, {"target_mbps": 25}, {"trials": []},
                       {"direction": "decoder_to_encoder"}, {"headroom_percent": float("nan")}):
            with self.subTest(change), self.assertRaises(ValueError):
                report.read(json.dumps(doc["result"] | change))
        forged = deepcopy(doc["result"])
        forged["trials"][-1]["sender_mbps"] = 350
        with self.assertRaises(ValueError):
            report.read(json.dumps(forged))
        with self.assertRaises(ValueError):
            report.read('{"schema":"bad",' + raw[1:])

    def test_consent_holds_and_stop_before_dispatch(self):
        desktop = app.Desktop(smoke=True, lab=True)
        data = dict(settings=asdict(plan.Settings()), scenario="healthy", reserve=15, location="Site")
        with self.assertRaises(ValueError):
            desktop.av_review(data | {"scenario": None})
        with self.assertRaises(ValueError):
            desktop.av_sources()
        ticket = desktop.av_review(data)["ticket"]
        for consent in (False, True):
            with self.assertRaises(ValueError):
                desktop.av_run(ticket, consent)
        ticket = desktop.av_review(data)["ticket"]
        desktop.av_stop(ticket)
        result = desktop.av_run(ticket, True)["document"]["result"]
        self.assertEqual((result["outcome"], result["trials"]), ("cancelled", []))
        with self.assertRaises(ValueError):
            desktop.av_run(ticket, True)
        desktop._scanning = True
        with self.assertRaises(ValueError):
            desktop.av_review(data)
        desktop._scanning = False
        desktop._native_cancel = threading.Event()
        with self.assertRaises(ValueError):
            desktop.av_review(data)

    def test_hard_deadlines_and_load(self):
        for limit in ({"max_load_s": 5}, {"max_wall_s": 10}):
            with patch.dict(session.LIMITS, limit):
                result = simulate()["result"]
            self.assertEqual(result["outcome"], "stopped")
            self.assertIsNone(result["recommended_mbps"])
            self.assertEqual(len(result["trials"]), 1)
