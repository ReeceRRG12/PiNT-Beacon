"""Receive-only command boundary for one explicitly selected native USB port.

Protocol reference: ESPARGOS/esp-sdr, docs/protocol.md, docs/spectrum.md,
main/common/{burst_commands.h,burst_limits.h,burst_gain.h,spectrum.c} and
main/targets/esp32c5/chip.h at PROTOCOL_REVISION. Connection tested on one ESP32-C5 under macOS.
The caller owns the port and sets finite read and write timeouts.
"""
import json
import re
import secrets
import time

from .spectrum_protocol import BINS, RATE, configuration

PROTOCOL_REVISION = "3ab3b65bb62f2d9427ee33c2c3b627427e729294"


def _command(port, command, sync=False, timeout=2):
    """Consume only the reply line. SPC1 may immediately follow its newline."""
    data = command.encode("ascii") + b"\n"
    # An abandoned stream or half-typed command swallows the next line. Give it
    # a blank one, which the firmware otherwise ignores.
    sent = b"\n" + data if sync else data
    if port.write(sent) != len(sent):
        raise OSError("Incomplete USB command. Reconnect the receiver.")
    deadline = time.monotonic() + timeout
    line = bytearray()
    # A stale partial binary reply or boot text may precede the nonce.
    for _ in range(32768 if sync else 4096):
        if time.monotonic() >= deadline:
            raise TimeoutError("Receiver timed out. Check ESP-SDR firmware and reconnect.")
        byte = port.read(1)
        if not byte:
            continue
        line.extend(byte)
        if byte != b"\n":
            continue
        if line == b"ERR busy\n":
            raise OSError("Receiver busy. Close other clients and retry after five seconds.")
        if sync and not line.endswith(data):
            line.clear()
            continue
        if sync:
            return command
        if line.startswith(b"ERR"):
            raise ValueError(f"ESP-SDR rejected {command.split()[0]}. Check the firmware and settings.")
        return line[:-1].decode("ascii")
    raise ValueError("Oversized or missing ESP-SDR reply. Reconnect the receiver.")


def _synchronise(port):
    """Commands sent while the chip boots are lost. One ESP32-C5 took 0.9 s."""
    for attempt in range(4):
        try:
            # A fresh nonce, so a late echo of an earlier attempt cannot match.
            return _command(port, f"SYNC {secrets.randbits(63)}", sync=True, timeout=.5)
        except TimeoutError:
            if attempt == 3:
                raise


def _expect(port, command, expected="OK"):
    if _command(port, command) != expected:
        raise ValueError(f"Unexpected {command.split()[0]} reply. Check the receiver and firmware.")


def _metadata(port, name):
    prefix, _, payload = _command(port, name + "?").partition(" ")
    try:
        record = json.loads(payload)
    except (ValueError, RecursionError):
        record = None
    if prefix != name or not isinstance(record, dict):
        raise ValueError(f"Invalid ESP-SDR {name} metadata.")
    return record


def _integers(items):
    return isinstance(items, list) and all(type(item) is int for item in items)


def _profiles(spec):
    transports, rows = spec.get("transports"), spec.get("profiles")
    if (not isinstance(transports, list) or "USB" not in transports or
            not isinstance(rows, list) or spec.get("continuous") is not False):
        raise ValueError("Expected ESP32-C5 USB snapshot profiles.")
    profiles = {}
    for row in rows:
        if not _integers(row) or len(row) not in (5, 6):
            raise ValueError("Malformed ESP-SDR spectrum profile.")
        rate, code, bins, stride, units = row[:5]
        if ((rate, code, stride) != (RATE, 2, 1) or bins not in BINS or
                not 1 <= units <= 8 or (len(row) == 6 and row[5] != 0)):
            continue
        if bins in profiles:
            raise ValueError("Ambiguous ESP-SDR snapshot profile.")
        profiles[bins] = {"bins": bins, "units": units}
    if not profiles:
        raise ValueError("No compatible 20 MS/s USB snapshot profile advertised.")
    return [profiles[n] for n in sorted(profiles)]


def identify(port):
    """Take the serial lease and query identity without changing RX settings."""
    _synchronise(port)
    _expect(port, "INFO", "C5SDR 6 burst 16380")
    _expect(port, "TRANSPORT?", "TRANSPORT USB 0")
    caps = _command(port, "CAPS").split()
    required = {"VERSION", "SPEC", "SPECN", "SPECCAPS", "RXLIMITS", "GAIN", "HWAGC", "SERIALLEASE"}
    if not caps or caps[0] != "CAPS" or not required.issubset(caps):
        raise ValueError("ESP-SDR firmware lacks required spectrum or receiver controls.")
    version = _metadata(port, "VERSION")
    revision = version.get("revision")
    if (version.get("profile") != "esp32c5" or not isinstance(revision, str) or
            not re.fullmatch(r"(?:[0-9a-f]{40}(?:-dirty)?|unknown)", revision)):
        raise ValueError("Expected ESP-SDR firmware for esp32c5.")
    _expect(port, "RANGE?", "RANGE 100 6000 1")
    limits = _metadata(port, "LIMITS")
    gains, rates, width = limits.get("gain"), limits.get("rates"), limits.get("bandwidth")
    if not _integers(gains) or len(gains) != 3 or not 0 <= gains[0] <= gains[1] < 90 or gains[2] <= 0:
        raise ValueError("Invalid ESP-SDR gain index limits.")
    if not _integers(rates) or RATE not in rates:
        raise ValueError("The receiver does not advertise 20 MS/s.")
    if width is not None and (not _integers(width) or len(width) != 4 or width[2] <= 0):
        raise ValueError("Invalid ESP-SDR analogue bandwidth limits.")
    supported = width and width[0] <= 20 <= width[1] and (20 - width[0]) % width[2] == 0
    return {"firmware": f"C5SDR 6 burst · {revision}", "protocol": 6, "revision": revision,
            "profiles": _profiles(_metadata(port, "SPECINFO")), "gains": gains,
            "bandwidth": 20 if supported else None, "filter": "LPF" in caps}


def start(port, identity, channel, bins, gain):
    """Use only the identity negotiated on this port. Leave binary data unread."""
    centre = configuration(channel, bins, gain)["centre"]
    units = next((p["units"] for p in identity["profiles"] if p["bins"] == bins), None)
    if type(units) is not int or not 1 <= units <= 8:
        raise ValueError("Choose an advertised snapshot profile.")
    low, high, step = identity["gains"]
    if gain != -1 and gain not in range(low, high + 1, step):
        raise ValueError("Choose hardware gain or a supported manual index.")
    _expect(port, f"FREQ {centre}")
    if identity["filter"]:
        # Connecting keeps a digital filter another client left set. It shifts levels.
        _expect(port, "LPF AUTO")
    if identity["bandwidth"] == 20:
        _expect(port, "BANDWIDTH 20")
    _expect(port, "GAIN HARDWARE" if gain == -1 else f"GAIN MANUAL {gain}")
    # Duration zero, stride one, mean detector, rate code two, no statistics.
    _expect(port, f"SPEC 0 1 {units} 0 2 {bins}", f"SPEC {bins} {RATE} {bins} {centre}")


def release(port):
    """Only at an idle command boundary, never after a lost SPECEND."""
    _expect(port, "RELEASE")
