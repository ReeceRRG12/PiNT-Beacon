"""One reviewed plan. Live and simulated trials follow the same bounded sequence."""
import math
import threading
import time
from dataclasses import asdict

from ..flow import credential
from .evidence import LossGuard, assess, blank, interval
from .fixtures import capture
from .plan import (CATALOGUE, COST, CRITERIA, DEFAULT_RESERVE, FIXTURES, LIMITS, SCENARIOS,
                   SEQUENCE, preview)

TERMINAL = ("cancelled", "stopped", "inconclusive")


def check_location(text):
    if not isinstance(text, str) or len(text) > 120:
        raise ValueError("Enter a location up to 120 characters.")
    if credential(text):
        # Reports refuse text like this. Say so before the test, not after it.
        raise ValueError("The location reads like a password or token. Use a different name.")


def sequence(settings, reserve):
    """Yield the next approved step. A repeat never upgrades an excursion."""
    clean = []
    for rate in settings.rates(reserve):
        status = yield "probe", rate, SEQUENCE["probe_s"]
        if status == "borderline":
            yield "repeat", rate, SEQUENCE["probe_s"]
        if status != "clean":
            break
        clean.append(rate)
    for rate in reversed(clean[-SEQUENCE["max_confirmations"]:]):
        status = yield "confirm", rate, SEQUENCE["confirm_s"]
        if status == "clean":
            return
        if status == "borderline":
            yield "repeat", rate, SEQUENCE["confirm_s"]


def summarise(settings, reserve, scenario, trials, outcome, reason):
    clean = [t["requested_mbps"] for t in trials if t["phase"] == "probe" and t["status"] == "clean"]
    confirmed = None
    if (outcome == "completed" and trials and trials[-1]["phase"] == "confirm"
            and trials[-1]["status"] == "clean"):
        confirmed = trials[-1]["requested_mbps"]
    payload = working = headroom = fixed = None
    eligible = []
    verdict = "inconclusive" if outcome != "completed" else "failed"
    if confirmed is not None:
        payload = min(
            min(t["requested_mbps"], t["sender_mbps"], t["receiver_mbps"])
            for t in trials
            if t["requested_mbps"] == confirmed
        )
        if settings.reverse:
            verdict = "reverse_only"
        else:
            headroom = round(100 - settings.target * COST / payload, 3)
            working = math.floor(payload * (100 - reserve) / COST) or None
            if (
                settings.profile != "custom"
                and (working or 0) < CATALOGUE["profiles"]["fixed"]["min_mbps"]
            ):
                working = None
            verdict = (
                "fits" if working and working >= settings.target else "insufficient_headroom"
            )
            if settings.profile != "custom" and working:
                profiles = CATALOGUE["profiles"]
                limits = profiles["fixed"]
                if working >= limits["min_mbps"]:
                    fixed = [limits["min_mbps"], min(working, limits["max_mbps"])]
                eligible = [
                    key
                    for key, p in profiles.items()
                    if "mbps" in p and math.ceil(p["mbps"]) <= working
                ]
    return dict(
        schema="pint.av.result/1" if scenario and reserve == DEFAULT_RESERVE else "beacon.av.result/1",
        catalogue=CATALOGUE["schema"],
        sequence=SEQUENCE["schema"],
        source="simulated" if scenario else "live",
        scenario=scenario or "measured",
        settings=asdict(settings),
        direction=settings.direction,
        iperf_direction=settings.iperf_direction,
        target_mbps=settings.target,
        outcome=outcome,
        reason=reason,
        trials=trials,
        load_s=sum(t["observed_s"] for t in trials),
        highest_clean_probe_mbps=max(clean, default=None),
        highest_clean_mbps=confirmed,
        confirmed_payload_mbps=payload,
        recommended_mbps=working,
        headroom_percent=headroom,
        ceiling_reached_cleanly=confirmed == settings.ceiling_mbps,
        profile_verdict=verdict,
        fixed_range_mbps=fixed,
        eligible_profiles=eligible,
    )


class Session:
    def __init__(self, settings, reserve, scenario, location, receiver=None):
        settings.rates(reserve)
        self.plan_reserve = DEFAULT_RESERVE if receiver else reserve
        self.plan = preview(settings, self.plan_reserve)
        if receiver is None:
            if scenario not in SCENARIOS:
                raise ValueError("Choose an offline example.")
        elif scenario is not None or not receiver.control:
            raise ValueError("Live AV requires supervision on both computers.")
        check_location(location)
        self.settings, self.reserve, self.scenario = settings, reserve, scenario
        self.location, self.receiver = location.strip(), receiver
        self.progress = "Ready"
        self.cancel = threading.Event()

    def stop(self):
        self.cancel.set()
        if self.receiver:
            self.receiver.stop()

    def _replay(self, phase, rate, duration, tick):
        case = FIXTURES["cases"][self.scenario]
        data = capture(self.settings, rate, duration, case)
        direction = self.settings.iperf_direction
        receiving = data if direction == "download" else data.get("server_output_json", {})
        rows = receiving.get("intervals", [])
        guard = LossGuard()
        trial = blank(phase, rate, duration)
        missing = 0
        for second in range(1, duration + 1):
            self.progress = f"SIMULATED · {phase.title()} · {rate} Mbps · {second}/{duration} s"
            if self.cancel.wait(tick):
                trial.update(status="cancelled", reason="Stopped by operator.")
                break
            trial["observed_s"] = second
            if second <= len(rows):
                missing = 0
                if guard.observe(interval(rows[second - 1])):
                    trial.update(status="stopped", reason="Sustained receiver loss or no delivery.")
                    break
            else:
                missing += 1
                if missing >= CRITERIA["feedback_timeout_s"]:
                    trial.update(reason="Receiver feedback missing for two seconds.")
                    break
            if second == case.get("cancel_after_s"):
                trial.update(status="cancelled", reason="Simulated operator stop.")
                break
        else:
            return assess(data, direction, phase, rate, duration)
        return dict(trial, worst_interval=guard.worst)

    def run(self, approved, tick=0, invitation=None):
        if approved is not True:
            raise ValueError("Confirm an isolated network or maintenance window first.")
        if type(tick) not in (float, int) or not 0 <= tick <= 1:
            raise ValueError("Invalid playback speed.")
        deadline = time.monotonic() + LIMITS["max_wall_s"]
        try:
            if self.receiver and not self.cancel.is_set():
                try:
                    self.receiver.connect(self, invitation)
                except (OSError, ValueError):
                    if not self.cancel.is_set():
                        raise
            return self._run(deadline, tick)
        finally:
            if self.receiver and self.receiver.pair:
                self.receiver.pair.channel.close()

    def _run(self, deadline, tick):
        trials = []
        steps = sequence(self.settings, self.plan_reserve)
        step = next(steps)
        while True:
            phase, rate, duration = step
            if self.cancel.is_set():
                outcome, reason = "cancelled", "Stopped by operator."
                break
            if (len(trials) >= 15 or time.monotonic() + duration > deadline
                    or sum(t["duration_s"] for t in trials) + duration > LIMITS["max_load_s"]):
                outcome, reason = "stopped", "Hard time or trial limit reached."
                break
            if self.receiver:
                trial = self.receiver.measure(self, deadline, phase, rate, duration)
            else:
                trial = self._replay(phase, rate, duration, tick)
            trials.append(trial)
            if self.cancel.is_set():
                outcome, reason = "cancelled", "Stopped by operator."
                break
            if time.monotonic() >= deadline:
                outcome, reason = "stopped", "Hard time limit reached."
                break
            if trial["status"] in TERMINAL:
                outcome, reason = trial["status"], trial["reason"]
                break
            try:
                step = steps.send(trial["status"])
            except StopIteration:
                outcome = "completed"
                passed = phase == "confirm" and trial["status"] == "clean"
                reason = ("Sustained confirmation passed." if passed else
                          "No candidate passed sustained confirmation.")
                break
        result = summarise(self.settings, self.plan_reserve, self.scenario, trials, outcome, reason)
        if self.receiver and self.receiver.pair:
            result.update(schema="pint.av.result/1", scenario=None, measurement=self.receiver.pair.measurement)
        return dict(schema="beacon.av/1", reserve_percent=self.reserve, result=result,
                    location=self.location, path=self.receiver.path if self.receiver else None,
                    samples=self.receiver.samples if self.receiver else [], redacted=False)
