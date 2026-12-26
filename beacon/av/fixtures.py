"""Portable synthetic iPerf3 client JSON, plus matching receiver-side evidence."""

from .plan import _data, TRANSPORT


def example():
    """The unmodified Flow example plus a fictional Wi-Fi installation."""
    result = _data("edge-result.json")
    def reading(n, elapsed):
        return dict(interface="en0", client="192.0.2.1", gateway=None, kind="Wi-Fi",
                    ssid="Stage lab", bssid="02:00:00:00:00:01", channel=36, band="5",
                    rssi=-52 - n // 2, noise=-94, tx_rate=866 if n < 6 else 780,
                    rx_rate=None, unstable=False, time=f"T+{elapsed} s")
    samples, elapsed = [], 0
    for n, trial in enumerate(result["trials"]):
        before = reading(n, elapsed)
        elapsed += trial["observed_s"]
        samples.append(dict(before=before, during=[], after=reading(n + 1, elapsed),
                            flags=[], socket=True))
    return dict(schema="beacon.av/1", reserve_percent=15, result=result, redacted=False,
                location="Stage left · Row 4", samples=samples,
                path=dict(reading(0, 0), peer="192.0.2.2", port=5201))


def capture(settings, rate, duration, case):
    """Recreate the portable kit's deterministic packet counts without an engine."""
    size = TRANSPORT["payload_bytes"]
    bps = rate * 1_000_000
    reverse = settings.iperf_direction == "download"
    test = dict(
        protocol="UDP",
        num_streams=1,
        reverse=int(reverse),
        bidir=0,
        omit=0,
        duration=duration,
        blksize=size,
        target_bitrate=bps,
        interval=TRANSPORT["interval_s"],
    )
    start = {"test_start": test, "cookie": "simulated-session"}
    if rate < case.get("from_mbps", 0):
        case = {}
    send, receive = [], []
    total = lost = 0

    def receiver(seconds, packets, drops, jitter):
        return dict(
            seconds=seconds,
            bytes=(packets - drops) * size,
            packets=packets,
            lost_packets=drops,
            lost_percent=100 * drops / packets,
            jitter_ms=jitter,
            sender=False,
        )

    for second in range(1, duration + 1):
        n = bps * second * case.get("sender_percent", 100) // (8 * size * 100)
        packets = n - total
        total = n
        pct = case.get("loss_by_second", {}).get(str(second), 0)
        drops = max(1, round(packets * pct / 100)) if pct else 0
        lost += drops
        bounds = {"start": second - 1, "end": second, "omitted": False}
        send.append(
            {"sum": dict(bounds, seconds=1, bytes=packets * size, packets=packets, sender=True)}
        )
        receive.append({"sum": bounds | receiver(1, packets, drops, 0.15 if drops else 0.1)})

    sent = dict(seconds=duration, packets=total, bytes=total * size, sender=True)
    end = {"sum_sent": sent}
    data = {"start": start, "intervals": [] if reverse else send, "end": end}
    if not case.get("missing_receiver"):
        end["sum_received"] = receiver(duration, total, lost, 0.1)
        if reverse:
            data["intervals"] = receive
        else:
            data["server_output_json"] = {
                "start": start | {"accepted_connection": {"host": "192.0.2.1"}},
                "intervals": receive,
            }
    return data
