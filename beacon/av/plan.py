"""Bounded AV plans. Build iPerf3 arguments without discovery, DNS or execution."""

import json
import math
from dataclasses import dataclass
from pathlib import Path


KIT = Path(__file__).resolve().parents[2] / "ui" / "av"


def _data(name):
    return json.loads((KIT / name).read_text(encoding="utf-8"))


CATALOGUE = _data("catalogue.json")
SEQUENCE = _data("sequence.json")
FIXTURES = _data("fixtures.json")
PROFILES = {key: p["label"] for key, p in CATALOGUE["profiles"].items()}
SCENARIOS = {key: p["label"] for key, p in FIXTURES["cases"].items()}
LIMITS = SEQUENCE["limits"]
TRANSPORT = SEQUENCE["transport"]
SUPERVISION = SEQUENCE["supervision"]
CRITERIA = SEQUENCE["criteria"]
DEFAULT_RESERVE = SEQUENCE["budget"]["reserve_percent"]
COST = 100 + SEQUENCE["budget"]["extra_percent"]


@dataclass(frozen=True)
class Settings:
    profile: str = "adaptive-1080p60"
    bitrate_mbps: int | None = None
    mode: str = "quick"
    ceiling_mbps: int = 940
    local: str = "encoder"
    reverse: bool = False

    @property
    def target(self):
        if type(self.profile) is not str or self.profile not in PROFILES:
            raise ValueError("Choose a listed AV profile.")
        profile = CATALOGUE["profiles"][self.profile]
        if "mbps" in profile:
            if self.bitrate_mbps is not None:
                raise ValueError("The selected profile has a documented rate.")
            return math.ceil(profile["mbps"])
        low, high = profile["min_mbps"], profile["max_mbps"]
        if type(self.bitrate_mbps) is not int or not low <= self.bitrate_mbps <= high:
            raise ValueError(f"Enter a whole bitrate from {low} to {high} Mbps.")
        return self.bitrate_mbps

    @property
    def direction(self):
        return "decoder_to_encoder" if self.reverse else "encoder_to_decoder"

    @property
    def iperf_direction(self):
        return "download" if (self.local == "decoder") != self.reverse else "upload"

    def rates(self, reserve=DEFAULT_RESERVE):
        if type(reserve) is not int or not 1 <= reserve <= 90:
            raise ValueError("Choose 1 to 90% headroom in whole percent.")
        if self.local not in ("encoder", "decoder") or type(self.reverse) is not bool:
            raise ValueError("Choose a local end and a single direction.")
        ceiling = self.ceiling_mbps
        if type(ceiling) is not int or not LIMITS["min_mbps"] <= ceiling <= LIMITS["max_mbps"]:
            raise ValueError("Set the UDP ceiling from 1 to 940 Mbps.")
        target = self.target
        if self.mode == "quick":
            need = math.ceil(target * COST * 100 / ((100 - reserve) * CRITERIA["min_receiver_percent"]))
            return [min(ceiling, need)]
        if self.mode == "search":
            return [*range(SEQUENCE["step_mbps"], ceiling, SEQUENCE["step_mbps"]), ceiling]
        raise ValueError("Choose a quick check or stepped search.")


def example_settings(scenario):
    if type(scenario) is not str or scenario not in SCENARIOS:
        raise ValueError("Choose an offline example.")
    return Settings(**(FIXTURES["defaults"] | FIXTURES["cases"][scenario].get("settings", {})))


def preview(settings, reserve):
    rates = settings.rates(reserve)
    peak = rates[-1]
    wire = peak * (1 + TRANSPORT["ipv4_tagged_overhead_bytes"] / TRANSPORT["payload_bytes"])
    confirmations = min(len(rates), SEQUENCE["max_confirmations"])
    # Only the final probe can be borderline. Either confirmation may need a repeat.
    load = ((len(rates) + 1) * SEQUENCE["probe_s"] + 2 * confirmations * SEQUENCE["confirm_s"])
    return dict(rates=rates, wire=round(wire, 1), seconds=load, wall=LIMITS["max_wall_s"],
                trials=len(rates) + 1 + 2 * confirmations, target=settings.target,
                direction=settings.direction, transfer=settings.iperf_direction, reserve=reserve)
