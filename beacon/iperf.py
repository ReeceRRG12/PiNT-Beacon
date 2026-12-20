"""One reviewed client invocation. No UI, shell, server or persisted authority."""
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import threading
import time

from . import iperf_local as local, iperf_results as results, iperf_tool as tool

LIMIT = 8 * 1024 * 1024
PROBE_SECONDS = 10
GRACE = 15


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_result(path):
    path = Path(path)
    if path.suffix.lower() not in (".json", ".jsonl", ".ndjson") or not path.is_file():
        raise ValueError("Select an iPerf3 JSON or JSON lines file.")
    with path.open("rb") as source:
        data = source.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError("Choose iPerf3 output up to 8 MiB.")
    # Older Windows PowerShell redirects native stdout as UTF-16 with a BOM.
    raw = data.decode("utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    return dict(status="completed", source="import", raw=raw, result=results.parse(raw),
                recordedAt=now(), exitCode=None)


def _stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=1)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=2)


class Client:
    """The desktop owns this short-lived object from review through recovery."""

    def __init__(self, profile, binary, connection, expected):
        self.profile = tool.validate(profile)
        self.binary = binary
        self.args = tool.argv(self.profile, binary)
        self.cancel = threading.Event()
        self.phase = "Ready"
        self.stdout = bytearray()
        self.stderr = bytearray()
        self.too_large = threading.Event()
        self.stream_start = None
        self.intervals = 0
        self.connection = connection
        self.expected = expected
        self.targets = {self.profile["address"]: local.route(self.profile["address"], connection, expected)}
        probe = self.profile["probe"]
        if probe and probe not in self.targets:
            self.targets[probe] = local.route(probe, connection)
        self.evidence = dict(source="live", profile=self.profile, toolVersion=binary["version"],
                             streaming=binary["stream"], arguments=self.args[1:], routes=self.targets,
                             reviewedAt=now(), exitCode=None, status="running", raw="")

    def progress(self, checkpoint):
        update = dict(phase=self.phase, intervals=self.intervals)
        if checkpoint:
            update.update(raw=self.stdout.decode(errors="replace"), stderr=self.stderr.decode(errors="replace"))
        return update

    def _read(self, stream, output):
        pending = b""
        with stream:
            while chunk := stream.read1(65536):
                if len(output) + len(chunk) > LIMIT:
                    output.extend(chunk[:LIMIT - len(output)])
                    self.too_large.set()
                    return
                output.extend(chunk)
                if output is self.stdout and self.binary["stream"]:
                    *lines, pending = (pending + chunk).split(b"\n")
                    for line in lines:
                        # Receipt times support probe labelling only. Result
                        # validation and aggregation use the original output.
                        try:
                            event = json.loads(line).get("event")
                        except (ValueError, AttributeError, RecursionError):
                            continue
                        if event == "start" and self.stream_start is None:
                            self.stream_start = time.monotonic()
                        elif event == "interval":
                            self.intervals += 1

    def _check_routes(self):
        for address, original in self.targets.items():
            before = tuple(original.get(k) for k in ("interface", "client", "gateway"))
            after = local.route_key(address)
            if before != after:
                self.evidence["routeChange"] = dict(address=address, time=now(), before=list(before), after=list(after))
                raise ValueError("Route changed. Review the interface and client address before repeating.")

    def _snapshot(self, when):
        # An associated wireless interface may be unrelated to the selected route.
        # Keep this evidence on the local client only. It does not establish a clock.
        try:
            reading = local.route(self.profile["address"], self.connection, self.expected)
        except (ValueError, OSError, RuntimeError, subprocess.SubprocessError):
            reading = {"kind": "Unknown", "warnings": ["Local link reading unavailable."]}
        self.evidence[when] = dict(reading, observedAt=now())

    def _probe_period(self):
        deadline = time.monotonic() + PROBE_SECONDS
        while (remaining := deadline - time.monotonic()) > 0:
            if self.cancel.wait(min(2, remaining)):
                raise InterruptedError
            self._check_routes()

    def _client(self, workspace):
        self._check_routes()
        tool.check_tool(self.binary, workspace)
        if self.cancel.is_set():
            raise InterruptedError
        p = self.profile
        origin = self.launched = time.monotonic()
        deadline = origin + p["duration"] + p["warmup"] + GRACE
        self.evidence["launchedAt"] = now()
        child = subprocess.Popen(self.args, shell=False, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 cwd=Path(self.args[0]).parent,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        readers = []
        try:
            for stream, output in ((child.stdout, self.stdout), (child.stderr, self.stderr)):
                reader = threading.Thread(target=self._read, args=(stream, output), daemon=True)
                reader.start()
                readers.append(reader)
            check = origin + 2
            while child.poll() is None:
                if self.cancel.wait(.08):
                    raise InterruptedError
                if self.too_large.is_set():
                    break
                current = time.monotonic()
                if current >= deadline:
                    raise TimeoutError("iPerf3 exceeded the test time and connection allowance.")
                if current >= check:
                    self._check_routes()
                    check = current + 2
                if self.binary["stream"] and self.stream_start is None:
                    self.phase = "Connecting"
                else:
                    elapsed = current - (self.stream_start or origin)
                    self.phase = "Warm-up" if elapsed < p["warmup"] else "Measuring"
        finally:
            _stop(child)
            self.exited = time.monotonic()
            self.evidence.update(exitCode=child.returncode, exitedAt=now(),
                                 processSeconds=self.exited - origin)
            for reader in readers:
                reader.join(timeout=1)
        if self.too_large.is_set() or any(reader.is_alive() for reader in readers):
            raise ValueError("Incomplete capture. Check the 8 MiB output limit and selected executable.")
        self._check_routes()
        if self.cancel.is_set():
            raise InterruptedError
        if child.returncode and not self.stdout.strip():
            raise ValueError(self.stderr.decode(errors="replace").strip()[:500] or "iPerf3 exited without results.")
        result = results.parse(self.stdout.decode())
        if child.returncode:
            raise ValueError("iPerf3 exited unsuccessfully. Check the retained output.")
        expected = {k: p[k] for k in ("protocol", "direction", "streams", "duration", "port")}
        expected.update(omit=p["warmup"], host=p["address"])
        if p["protocol"] == "UDP":
            expected.update(targetBps=int(self.args[self.args.index("-b") + 1]), blockSize=p["size"])
        if any(result.get(k) is not None and result[k] != value for k, value in expected.items()):
            raise ValueError("Reported test settings differ from the reviewed command.")
        self.evidence["result"] = result

    def _finish_probe(self, probe, origin):
        capture = probe.finish()
        result = self.evidence.get("result")
        # For final-only output the connection setup is unknown. Work
        # backwards from exit, never claim synchronisation to another clock.
        if result:
            seconds = result.get("measuredSeconds") or self.profile["duration"]
            if self.stream_start is not None:
                start = self.stream_start + self.profile["warmup"]
                capture["timing"] = "Approximate, from JSON start receipt plus warm-up."
            else:
                start = max(self.launched + self.profile["warmup"], self.exited - seconds)
                capture["timing"] = "Approximate, from process exit minus reported duration. Includes teardown uncertainty."
            for row in capture["samples"]:
                if row["period"] == "test":
                    instant = origin + row["elapsed"]
                    row["period"] = "loaded" if start <= instant < min(self.exited, start + seconds) else "transition"
            capture["periods"] = local.periods(capture["samples"])
        self.evidence["probe"] = capture

    def run(self, workspace):
        evidence = self.evidence
        probe = None
        origin = time.monotonic()
        evidence.update(startedAt=now(), status="failed")
        try:
            if self.cancel.is_set():
                raise InterruptedError
            self._snapshot("before")
            if self.profile["probe"]:
                self._check_routes()
                if self.cancel.is_set():
                    raise InterruptedError
                self.phase = "Idle"
                probe = local.Probe(self.profile["probe"])
                origin = probe.start()
                self._probe_period()
                probe.phase("test")
            self.phase = "Connecting"
            self._client(workspace)
            if probe:
                self.phase = "Recovery"
                probe.phase("recovery")
                self._probe_period()
            evidence["status"] = "completed"
        except InterruptedError:
            evidence.update(status="stopped", error="Stopped by operator.")
        except TimeoutError as exc:
            evidence.update(status="timeout", error=str(exc))
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            evidence["error"] = str(exc)
        finally:
            if probe:
                self._finish_probe(probe, origin)
            if "before" in evidence:
                self._snapshot("after")
                evidence["changed"] = any(evidence["before"].get(k) != evidence["after"].get(k)
                                          for k in ("interface", "client", "gateway", "ssid", "bssid"))
            evidence.update(finishedAt=now(), raw=self.stdout.decode(errors="replace"),
                            stderr=self.stderr.decode(errors="replace"))
            if evidence["status"] != "completed":
                evidence.pop("result", None)
        return evidence
