"""Optional PiNT Flow controller. No listeners or library imports on launch.

One explicit session owns at most one coordinated start. Invitations, approval
codes and the single-use review stay out of the document and exports.
"""
from importlib import import_module, metadata, util
from pathlib import Path
import re
import secrets
import sys
import sysconfig
import threading

from . import iperf_tool, updates


FLOW_VERSION = "0.6.7"
_PROTOCOL = "network.control/1"
_UNAVAILABLE = (f"Managed control needs the trusted pint-flow {FLOW_VERSION} library in "
                "Beacon’s runtime. Use the run sheet in Flow and import the results instead.")
_PLAN = {"host", "port", "protocol", "direction", "streams", "duration", "warmup",
         "rate", "idle", "recovery", "payload", "interval", "dscp"}
_PEER = ("id", "name", "label", "address", "role", "kind", "interface", "engine",
         "version", "state", "progress", "uncertainty_ms", "slots", "speed_mbps")


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def installed_version():
    """Allow only the reviewed installed distribution, never a local flow.py."""
    try:
        dist = metadata.distribution("pint-flow")
        root = Path(dist.locate_file("")).resolve()
        if getattr(sys, "frozen", False):
            trusted = {Path(sys._MEIPASS).resolve()}
        else:
            trusted = {Path(sysconfig.get_path(k)).resolve() for k in ("purelib", "platlib")}
        spec = util.find_spec("flow")
        _require(dist.version == FLOW_VERSION and root in trusted and spec and spec.origin
                 and Path(spec.origin).resolve() == root / "flow" / "__init__.py", _UNAVAILABLE)
        _require(import_module("flow.brand").VERSION == dist.version, _UNAVAILABLE)
        return dist.version
    except (AttributeError, ImportError, OSError, ValueError, TypeError) as exc:
        raise ValueError(_UNAVAILABLE) from exc


def _library():
    try:
        installed_version()
        control = import_module("flow.control")
        _require(control.PROTOCOL == _PROTOCOL and set(control.FIELDS) == _PLAN
                 and all(callable(getattr(control.Controller, m, None)) for m in
                         ("invite", "peers", "approve", "revoke", "start", "recover", "cancel", "close")),
                 _UNAVAILABLE)
        return control, import_module("flow.storage").Store, import_module("flow.model").Plan
    except (AttributeError, ImportError, OSError, ValueError, TypeError) as exc:
        raise ValueError(_UNAVAILABLE) from exc


def _consent(data):
    _require(data.get("authorised") is True, "Confirm authorisation before proceeding.")
    if sys.platform == "win32":
        _require(data.get("experimental") is True, "Opt in to experimental Windows live control.")


def _ready(peers, ids):
    servers = [p for p in peers if p["role"] == "server" and p["state"] == "Ready"]
    _require(len(servers) == 1, "Approve exactly one ready wired server.")
    clients = {p["id"]: p for p in peers if p["role"] == "client" and p["state"] == "Ready"}
    _require(all(k in clients for k in ids), "Approve each selected client and check readiness.")
    selected = [servers[0], *(clients[k] for k in ids)]
    _require(all(type(p.get("slots")) is int and p["slots"] >= len(ids) for p in selected),
             "Check the authorised port pool on every endpoint.")
    return selected


class Managed:
    def __init__(self):
        self._lock = threading.RLock()
        self._controller = self._review = self._last_ticket = self._path = None
        self._started = self._cancelled = False

    @property
    def running(self):
        c = self._controller
        return c is not None and c.job is not None and c.job.is_alive()

    def shutdown(self):
        with self._lock:
            c = self._controller
            self._controller = self._review = self._last_ticket = self._path = None
            if c is not None:
                c.close()

    def _open(self, data, path):
        _consent(data)
        bind = iperf_tool._address(data.get("bind"), "control interface")
        port = data.get("port")
        _require(type(port) is int and 1024 <= port <= 65535, "Choose a control port from 1024 to 65535.")
        control, store, self._plan = _library()
        private = updates.preference().with_name("Flow controller")
        _require(not private.is_symlink(), "Use a private controller directory.")
        self._controller = control.Controller(bind, port, store(private))
        self._path, self._started, self._cancelled = path, False, False
        self._control = control
        self._bind = bind

    def _archive_pending(self, report):
        # Some unsaved IDs are clients that have not returned a result.
        # Only an already verified record can be retried without a peer.
        c = self._controller
        return [key for key in report.get("expected", [])
                if key in c.records and key in c.unsaved]

    def _state(self):
        c = self._controller
        active = self.running
        report = c.report if not active else {}
        # Pairing codes are checked by matching what the remote operator reads.
        # Never return a comparison code in a status packet.
        peers = [{k: p.get(k) for k in _PEER} for p in c.peers()]
        return dict(bind=self._bind, port=c.port, state=c.status, peers=peers, active=active,
                    started=self._started, cancelled=self._cancelled, group=getattr(c, "group", ""),
                    missing=report.get("missing", []), final=bool(report),
                    archive=self._archive_pending(report),
                    warnings=list(getattr(c, "warnings", []))[:32])

    def _prepare(self, data):
        self._review = None
        values = data.get("plan")
        _require(isinstance(values, dict) and set(values) == _PLAN, "Check the managed test settings.")
        plan = self._plan(**{**values, "host": iperf_tool._address(values["host"], "wired server")})
        mapping = data.get("assignments")
        _require(isinstance(mapping, list) and 1 <= len(mapping) <= 4
                 and all(isinstance(x, str) for x in mapping), "Assign up to four stations.")
        ids = [x for x in mapping if x]
        _require(ids and len(set(ids)) == len(ids), "Choose at least one client and assign each only once.")
        # Flow validates all plan fields, limits, port allocation and endpoint authority.
        self._control.limits(plan, len(ids))
        peers = _ready(self._controller.peers(), ids)
        baseline = data.get("baseline")
        _require(type(baseline) in (int, float) and 0 <= baseline <= 1e9, "Check the wired baseline in Mbps.")
        experiment, run, code = (data.get(k) for k in ("experiment", "run", "code"))
        _require(all(isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", s)
                     for s in (experiment, run, code)), "Use a Beacon experiment, run and code.")
        reduced = len(ids) != len(mapping)
        ticket = self._last_ticket = secrets.token_hex(16)
        self._review = (ticket, plan, ids, baseline, experiment, f"Beacon {run} · {code}",
                        reduced, [p["id"] for p in peers])
        return dict(ticket=ticket, total=plan.load * len(ids), reduced=reduced,
                    server=peers[0]["id"], perClient=plan.load)

    def _start(self, data):
        _consent(data)
        review = self._review
        _require(review and review[0] == data.get("ticket"), "Review the plan again before Start.")
        self._review = None
        _, plan, ids, baseline, experiment, notes, reduced, roster = review
        _require(not reduced or data.get("reduced") is True, "Confirm the reduced group explicitly.")
        peers = _ready(self._controller.peers(), ids)
        _require(roster == [p["id"] for p in peers], "The ready roster changed. Review it again.")
        # Consume before dispatch, including on an ambiguous failure or lost reply.
        self._started = True
        try:
            self._controller.start(plan, ids, baseline, experiment, notes)
        except ValueError:
            # Flow 0.6.7 validates the plan and session before assigning a group.
            # Any later failure or transport error remains an uncertain start.
            if self._controller.job is None and not getattr(self._controller, "group", ""):
                self._started = False
            raise

    def request(self, action, data, path, busy=None):
        """Without a path, nothing new may start. Busy says why, when it is only for now."""
        with self._lock:
            _require(isinstance(data, dict), "Check the controller request.")
            c = self._controller
            if action == "check":
                try:
                    _library()
                except ValueError:
                    return dict(available=False, reason=_UNAVAILABLE)
                return dict(available=True, version=import_module("flow.brand").VERSION, protocol=_PROTOCOL)
            if action == "open":
                _require(path and c is None, busy or "Save a live workspace and close any previous session first.")
                self._open(data, path)
                return self._state()
            _require(c is not None, "Open an authorised Flow session first.")
            if action == "close":
                _require(not self.running, "Request cancellation and wait for the final status first.")
                self.shutdown()
                return
            if action == "status":
                if "reconcile" in data:
                    _require(self._last_ticket and self._last_ticket == data["reconcile"],
                             "This approval belongs to a different review or session.")
                    if not self._started:
                        _require(path and path == self._path, busy or "Check the current workspace.")
                        # Under the same lock as Start. A queued request must
                        # never dispatch after this reply says nothing started.
                        self._review = None
                return self._state()
            if action == "cancel":
                _require(self.running and data.get("group") == c.group, "Check the active Flow group ID.")
                c.cancel()
                self._cancelled = True
                return self._state()

            _require(not self.running, "Wait for Flow to finish or request cancellation.")
            if action in ("results", "recover", "archive"):
                _require(c.report and data.get("group") == c.group, "Select the last completed Flow group ID.")
                if action == "results":
                    # Controller.job has exited. Keep exact run evidence without local captures.
                    from .flow import validate
                    return [validate({k: v for k, v in r.items() if k != "raw"})
                            for r in c.records.values()] + [validate(c.report)]
            _require(path and path == self._path and not c.closed.is_set(),
                     busy or "This session expired or the workspace changed. Close the session and review again.")
            if action == "start" or action == "review":
                _require(not self._started, "Start already requested. Reconcile the last Flow group.")
                if action == "review":
                    return self._prepare(data)
                self._start(data)
                return self._state()
            self._review = None
            if action == "invite":
                return c.invite()
            key = data.get("id")
            if action == "archive":
                _require(key in self._archive_pending(c.report), "No local save pending for this result.")
                c.recover(key)
                return self._state()
            peer = next((p for p in c.peers() if p["id"] == key), None)
            _require(peer, "Check the endpoint identity.")
            if action == "approve":
                _require(peer.get("state") == "Pending" and peer.get("code")
                         and peer["code"] == data.get("code"), "Pairing code mismatch or expired approval.")
                c.approve(key)
            elif action == "revoke":
                c.revoke(key)
            elif action == "recover":
                # A client that was slow to stop stays connected and approved as Stopped.
                _require(key in c.report["missing"] and peer["state"] in ("Ready", "Stopped"),
                         "Re-pair and approve the same missing client before recovery.")
                c.recover(key)
            else:
                raise ValueError("Unknown managed control request.")
            return self._state()
