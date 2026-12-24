"""Explicit, bounded throughput measurements. Never invoked by radio polling."""
import http.client
import os
import statistics
import subprocess
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from .updates import https_context


_LIMIT = 128 * 1024**2
_SECONDS = 5
_BLOCK = 64 * 1024
_POST = 1024 * 1024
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
    # urlsplit strips IPv6 brackets. Pass a port so http.client does not parse
    # the last hextet as a port number.
    if url.scheme == "https":
        return http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=6, context=https_context())
    return http.client.HTTPConnection(url.hostname, url.port or 80, timeout=6)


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


def _download(conn, cancel):
    start = time.perf_counter()
    count = 0
    while count < _LIMIT and time.perf_counter() - start < _SECONDS:
        check(cancel)
        conn.request("GET", "/downloading", headers=_DOWNLOAD_HEADERS)
        with conn.getresponse() as response:
            check(cancel)
            _validate(response, "Download")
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


def _head(conn, stage):
    conn.request("HEAD", "/downloading", headers=_DOWNLOAD_HEADERS)
    with conn.getresponse() as response:
        _validate(response, stage)
        response.read()


def _post(conn, data, cancel):
    def blocks():
        # The timeout covers one send, so a slow link needs small ones.
        for i in range(0, len(data), _BLOCK):
            check(cancel)
            yield data[i:i + _BLOCK]
    conn.request("POST", "/upload", blocks(), {"Content-Type": "application/octet-stream",
                                               "Content-Length": str(len(data))})
    with conn.getresponse() as response:
        check(cancel)
        _validate(response, "Upload")
        _acknowledge(response, cancel)


def _arrived(conn, cancel):
    # nginx can answer before it has read the upload. It reads the rest before
    # the next request on the same connection, so that answer proves arrival.
    check(cancel)
    if conn.sock is not None:
        _head(conn, "Upload check")


def _upload(conn, cancel):
    payload = os.urandom(_POST)
    size, count = _BLOCK, 0
    start = time.perf_counter()
    while count < _LIMIT and time.perf_counter() - start < _SECONDS:
        check(cancel)
        data = payload[:min(size, _LIMIT - count)]
        _post(conn, data, cancel)
        # Each answer proves only that the earlier uploads arrived. Send about a
        # second at the proven rate, so a slow link can empty its buffer in time.
        proven = count
        count += len(data)
        if not proven:
            _arrived(conn, cancel)
            proven = count
        rate = proven / max(time.perf_counter() - start, 1e-6)
        size = min(_POST, max(size, int(rate)))
    _arrived(conn, cancel)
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
            _head(conn, "Latency check")
            if i:
                latencies.append((time.perf_counter() - start) * 1000)
        trace = {"download": _download(conn, cancel), "upload": None}
        problem = {}
        try:
            trace["upload"] = _upload(conn, cancel)
        except InterruptedError:
            raise
        except (OSError, ValueError, http.client.HTTPException) as exc:
            # Keep the stages that finished.
            check(cancel)
            problem["error"] = "Upload failed. " + (str(exc) or type(exc).__name__)
        rates = {k: round(v["bytes"] * 8e-6 / v["seconds"], 2) if v else None for k, v in trace.items()}
        return {**rates, **problem, "latency": round(statistics.median(latencies), 2),
                "jitter": round(statistics.mean(abs(a-b) for a, b in zip(latencies, latencies[1:])), 2),
                "loss": None, "raw": {**trace, "http_ms": latencies, "streams": 1}}
    finally:
        conn.close()


def _changed(before, after):
    """A reading that is missing or withheld can't rule out a change."""
    pairs = {k: (before.get(k), after.get(k)) for k in ("interface", "ssid", "bssid", "status")}
    if "unavailable" in pairs["status"]:
        pairs["status"] = None, None
    if any(None not in pair and pair[0] != pair[1] for pair in pairs.values()):
        return True
    known = None not in pairs["bssid"] or pairs["status"] == ("disconnected", "disconnected")
    return False if known else None


def measure(destination, connection, cancel):
    check(cancel)
    before = connection()
    start = now()
    check(cancel)
    result = {"target": destination, **local_test(destination, cancel)}
    end = now()
    try:
        after = connection()
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        after = {"status": "unavailable", "message": str(exc)}
    check(cancel)
    return dict(result, provider="OpenSpeedTest", before=before, after=after,
                changed=_changed(before, after), start=start, end=end)
