"""Explicit, bounded throughput measurements. Never invoked by radio polling."""
import http.client
import os
import statistics
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit


_LIMIT = 128 * 1024**2
_SECONDS = 5
_DOWNLOAD_HEADERS = {"Cache-Control": "no-store, no-cache", "Accept-Encoding": "identity"}


def now():
    return datetime.now(timezone.utc).isoformat()


def check(cancel):
    if cancel.is_set():
        raise InterruptedError("Cancelled")


def endpoint(target):
    target = target.strip()
    url = urlsplit(target)
    if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
            or url.password is not None or url.path not in ("", "/") or url.query or url.fragment
            or "\\" in target or any(c.isspace() for c in target) or url.port == 0):
        raise ValueError("Enter a server origin such as http://192.168.1.20:3000.")
    cls = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    # urlsplit strips IPv6 brackets. Pass a port so http.client does not parse
    # the last hextet as a port number.
    return cls(url.hostname, url.port or cls.default_port, timeout=6)


def _validate(response, stage):
    if response.status != 200:
        raise ValueError(f"{stage} returned HTTP {response.status}. Check the OpenSpeedTest server URL.")
    if stage != "Download":
        return
    mime = response.getheader("Content-Type", "").partition(";")[0].strip().lower()
    if mime in ("text/html", "application/xhtml+xml", "application/json"):
        raise ValueError(f"{stage} returned {mime}. Check the server URL or sign in to the network.")
    if response.getheader("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("Disable compression on the OpenSpeedTest download endpoint.")


def _acknowledge(response, cancel):
    # The default /upload is an empty static file. Custom hosts may return
    # a short acknowledgement. Never treat a login page as a successful POST.
    deadline = time.perf_counter() + 6
    body = bytearray()
    while chunk := response.read1(65537 - len(body)):
        check(cancel)
        body.extend(chunk)
        if len(body) > 65536 or time.perf_counter() > deadline:
            raise ValueError("Unexpected upload acknowledgement.")
    if response.length or body.lstrip().lower().startswith((b"<!doctype html", b"<html")):
        raise ValueError("Unexpected or incomplete upload acknowledgement.")


def _transfer(conn, direction, cancel):
    payload = os.urandom(1024 * 1024) if direction == "upload" else None
    start = time.perf_counter()
    count = 0
    while count < _LIMIT and time.perf_counter() - start < _SECONDS:
        check(cancel)
        if payload:
            data = payload[:_LIMIT - count]
            conn.request("POST", "/upload", data, {"Content-Type": "application/octet-stream"})
        else:
            conn.request("GET", "/downloading", headers=_DOWNLOAD_HEADERS)
        with conn.getresponse() as response:
            check(cancel)
            _validate(response, direction.title())
            if payload:
                _acknowledge(response, cancel)
                count += len(data)
            else:
                previous = count
                # read1 gives cancellation and time checks a chance between
                # socket reads, even if the server trickles the response.
                while chunk := response.read1(min(65536, _LIMIT - count)):
                    count += len(chunk)
                    check(cancel)
                    if count >= _LIMIT or time.perf_counter() - start >= _SECONDS:
                        # No subsequent request may reuse a partly consumed body.
                        conn.close()
                        break
                else:
                    # Sized reads can return EOF instead of raising IncompleteRead.
                    if response.length or count == previous:
                        raise ValueError("The server returned an empty or incomplete download.")
    check(cancel)
    return {"bytes": count, "seconds": time.perf_counter() - start}


def local_test(target, cancel):
    # One stream, application payload only. Reuse the TCP connection if supported.
    check(cancel)
    conn = endpoint(target)
    latencies = []
    try:
        for i in range(6):
            check(cancel)
            start = time.perf_counter()
            conn.request("HEAD", "/downloading", headers=_DOWNLOAD_HEADERS)
            with conn.getresponse() as response:
                _validate(response, "Latency check")
                response.read()
            if i:
                latencies.append((time.perf_counter() - start) * 1000)
        trace = {direction: _transfer(conn, direction, cancel) for direction in ("download", "upload")}
        rates = {k: round(v["bytes"] * 8e-6 / v["seconds"], 2) for k, v in trace.items()}
        return {**rates, "latency": round(statistics.median(latencies), 2),
                "jitter": round(statistics.mean(abs(a-b) for a, b in zip(latencies, latencies[1:])), 2),
                "loss": None, "raw": {**trace, "http_ms": latencies, "streams": 1}}
    finally:
        conn.close()


def measure(destination, connection, cancel):
    check(cancel)
    before = connection()
    start = now()
    check(cancel)
    result = {"target": destination, **local_test(destination, cancel)}
    end = now()
    after = connection()
    check(cancel)
    keys = ("interface", "ssid", "bssid", "status")
    changed = any(before.get(k) != after.get(k) for k in keys)
    return dict(result, provider="OpenSpeedTest", before=before, after=after, changed=changed, start=start, end=end)
