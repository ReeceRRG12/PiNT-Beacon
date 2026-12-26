"""One reviewed iPerf3 client with paired supervision at both endpoints."""
from pathlib import Path
import queue
import re
import subprocess
import threading
import time

from .. import flow_native, iperf
from . import evidence, path
from .plan import TRANSPORT


def command(binary, route, rate, duration, direction):
    profile = dict(protocol="UDP", preset="udp", address=route["peer"], port=route["port"],
                   direction=direction, streams=1, duration=duration, warmup=0,
                   size=TRANSPORT["payload_bytes"], rate=rate)
    args = iperf.tool.argv(profile, binary)
    extra = ["-4", "-B", route["client"], "--pacing-timer", str(TRANSPORT["pacing_timer_us"]),
             "--connect-timeout", "1500"]
    iperf.tool._require_flags(binary["flags"], [*extra, "--json-stream", "--forceflush"])
    if not binary["stream"] or "-J" in args:
        raise ValueError("Choose iPerf3 with streaming JSON and forced flushing.")
    return args + extra


def _read(stream, events):
    # A complete run has at most 31 intervals. Bound both lines and total output.
    with stream:
        for _ in range(40):
            line = stream.readline(65537)
            if not line:
                events.put(None)
                return
            if len(line) > 65536:
                break
            events.put(line)
        events.put(b"")


class Client:
    def __init__(self, route, connection, binary, workspace, settings, control=None):
        self.path, self.connection = route, connection
        self.binary, self.workspace = binary, workspace
        self.direction, self.control = settings.iperf_direction, control
        if type(control) is not int or not 1 <= control <= 65535 or control == route["port"]:
            raise ValueError("Choose a separate control port from 1 to 65535.")
        self.pair = None
        self.samples = []
        self.history = []
        self.child = None
        self.lock = threading.Lock()
        command(binary, route, 1, 5, self.direction)  # Check capabilities before consent.

    def connect(self, session, invitation):
        if not isinstance(invitation, str) or not re.fullmatch(r"[a-f0-9]{64}\.[A-Za-z0-9_-]{43}", invitation):
            raise ValueError("Enter a complete private AV invitation.")
        if session.cancel.is_set() or flow_native.offline() or path.changes(self.path, [self._sample()]):
            raise ValueError("Review the local path before pairing.")
        from .paired import Client as PairedClient, Link
        link = Link(self.path["client"], self.path["peer"], self.path["port"], self.control)
        self.pair = PairedClient(session, link, invitation)

    def stop(self, status="cancelled"):
        # A slow route read or file operation must never delay Stop or application quit.
        with self.lock:
            if self.child and self.child.poll() is None:
                try:
                    self.child.terminate()
                except OSError:
                    pass
        if self.pair:
            self.pair.halt(status)

    def _sample(self):
        try:
            return path.observe(self.path["peer"], self.connection, self.path)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            return dict.fromkeys(path.ROUTE) | dict(kind="Unknown", time=iperf.now())

    def _watch(self, record, done, changed):
        while not done.wait(1):
            row = self._sample()
            if done.is_set():
                return
            record["during"].append(row)
            if path.changes(self.path, [*self.history, record["before"], *record["during"]]):
                changed.set()
                self.stop("inconclusive")
                return

    def measure(self, session, deadline, phase, rate, duration):
        session.progress = f"{phase.title()} · {rate} Mbps · Verifying route"
        record = dict(before=self._sample(), during=[], after=None, flags=[], socket=False)
        self.samples.append(record)
        trial = evidence.blank(phase, rate, duration)
        guard = evidence.LossGuard()
        done, changed = threading.Event(), threading.Event()
        scored = False
        watch = threading.Thread(target=self._watch, args=(record, done, changed), daemon=True)
        try:
            if path.changes(self.path, [*self.history, record["before"]]):
                raise ValueError("Route or association could not be verified.")
            args = command(self.binary, self.path, rate, duration, self.direction)
            self.pair.arm(trial, deadline)
            ready_until = time.monotonic() + 2
            # Recheck ownership after the peer has armed its one-off listener.
            record["during"].append(self._sample())
            if path.changes(self.path, [*self.history, record["before"], *record["during"]]):
                raise ValueError("Route changed while waiting for the peer.")
            iperf.tool.check_tool(self.binary, self.workspace)
            with self.lock:
                if session.cancel.is_set() or flow_native.offline():
                    raise ValueError("AV test cancelled or offline.")
                if time.monotonic() >= ready_until:
                    raise ValueError("Route check outlasted peer readiness. Review again.")
                if time.monotonic() + duration > deadline:
                    raise TimeoutError("Hard time limit reached.")
                self.child = subprocess.Popen(
                    args, shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, cwd=Path(args[0]).parent,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            watch.start()
            events = queue.Queue()
            reader = threading.Thread(target=_read, args=(self.child.stdout, events), daemon=True)
            reader.start()
            trial = self.pair.collect(self.child, trial, record, events, guard, deadline)
            agree_by = min(deadline, time.monotonic() + 2)
            scored = True
        except TimeoutError:
            trial.update(status="stopped", reason="Hard time limit reached.")
        except (ValueError, OSError, RuntimeError, subprocess.SubprocessError, KeyError, TypeError,
                AttributeError, OverflowError, IndexError) as exc:
            trial["reason"] = str(exc)[:200] if isinstance(exc, ValueError) else "Incomplete iPerf3 evidence."
            if hasattr(exc, "status"):
                trial["status"] = exc.status
            if guard.rows:
                trial["observed_s"] = min(duration, guard.rows[-1]["end"])
        finally:
            done.set()
            with self.lock:
                child, self.child = self.child, None
            if child:
                iperf._stop(child)
            if not scored:
                self.pair.halt("cancelled" if session.cancel.is_set() else trial["status"])
            if watch.ident is not None:
                watch.join(timeout=1)
            record["after"] = self._sample()
            self.history.extend([record["before"], *record["during"], record["after"]])
            record["flags"].extend(path.changes(self.path, self.history))
            if changed.is_set() and not record["flags"]:
                record["flags"].append("route")
        if scored and not record["flags"] and not session.cancel.is_set():
            # Withhold agreement until the post-run route and radio check has passed.
            try:
                self.pair.agree(trial["status"], agree_by)
            except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
                trial.update(status=getattr(exc, "status", "inconclusive"),
                             reason="The peer did not confirm the trial verdict.")
        if record["flags"]:
            trial.update(status="inconclusive", reason=" ".join(path.CHANGES[k] for k in record["flags"]))
        if session.cancel.is_set():
            trial.update(status="cancelled", reason="Stopped by operator.")
        if self.pair and trial["status"] in ("cancelled", "stopped", "inconclusive"):
            self.pair.halt(trial["status"])
        if not trial["worst_interval"]:
            trial["worst_interval"] = guard.worst
        return trial
