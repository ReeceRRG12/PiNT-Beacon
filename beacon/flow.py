"""Offline PiNT Flow evidence. No controller, engine or path lookups."""
from datetime import datetime
from functools import lru_cache
from hashlib import sha256
from threading import Lock
import json
import math
from pathlib import Path
import re

from jsonschema import Draft202012Validator


LIMIT = 16 << 20
# Cache only digests, never customer documents. All mappings and workspace
# limits are checked again on every save, even for unchanged native evidence.
_checked = {}
_lock = Lock()
_INVITATION = re.compile(r"[a-fA-F0-9]{64}\.[A-Za-z0-9_-]{43}")
_SECRET = re.compile(r"-----BEGIN .*PRIVATE KEY-----|(?:password|bearer|token|invitation)\s*[:=]\s*\S+", re.I)
PHASES = {"idle", "measured", "warm-up", "cooldown", "recovery", "finalising", "setup"}
UUID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
FORBIDDEN = re.compile(
    r"credential|passw|secret|pairing|private[_-]?key|token|invitation|certificate|"
    r"^(raw|__proto__|constructor|prototype|ticket|invite|api[_-]?key|action[s]?|cmd|command|"
    r"shell|exec(?:utable)?|binary|script|argv|(?:engine|executable|tool|binary)[_-]?path)$", re.I)
PLAN = {"port": (1, 65535), "duration": (1, 600), "warmup": (0, 60), "idle": (0, 120),
        "recovery": (0, 120), "streams": (1, 16), "repetitions": (1, 10), "cooldown": (0, 120),
        "payload": (16, 65507), "timeout": (1, 30), "probe_port": (0, 65535),
        "interval": (.25, 10), "rate": (0, 10000), "dscp": (-1, 63)}


def _check(ok, reason):
    if not ok:
        raise ValueError("Flow evidence: " + reason)


def _unique(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs), "duplicate JSON field.")
    return obj


def credential(text):
    """Text that reads like a password, token, private key or invitation."""
    return bool(_INVITATION.search(text) or _SECRET.search(text))


def _tree(value, depth=0, names=(), named=False):
    # A network can call itself anything. Its own name is evidence, not a leaked
    # credential, so callers can list the fields that hold one.
    _check(depth <= 20, "excessive nesting.")
    if isinstance(value, dict):
        for key, child in value.items():
            _check(isinstance(key, str) and len(key) <= 128 and not FORBIDDEN.search(key)
                   and not _INVITATION.search(key),
                   "unsafe field, credentials or raw attachment. Export portable JSON.")
            if key == "args":
                # Flow legs contain flags as text, without the engine executable.
                _check(isinstance(child, list) and all(isinstance(s, str) and
                       not re.search(r"[/\\]|\.exe$|[;&|`]", s, re.I) for s in child),
                       "unexpected executable path in arguments.")
            _tree(child, depth + 1, names, key in names)
    elif isinstance(value, list):
        _check(len(value) <= 60000, "too many samples.")
        for item in value:
            _tree(item, depth + 1, names)
    elif isinstance(value, str):
        _check(len(value) <= 65536 and "\x00" not in value and (named or not credential(value)),
               "invalid text or credentials.")
    elif type(value) in (int, float):
        _check(abs(value) <= 1e20, "non-finite or excessive value.")
        # The desktop bridge uses ECMAScript numbers. Never round a byte counter.
        _check(type(value) is float or abs(value) < 2**53, "integer exceeds exact web view precision.")
    else:
        _check(value is None or type(value) is bool, "invalid JSON value.")


def _timestamp(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00")) if text is not None else None


def _number(n):
    return type(n) in (float, int) and 0 <= n < 2**63


def _config(c):
    # Imported, partial and redacted profiles may omit settings.
    for key in PLAN.keys() - {"interval", "rate"}:
        _check(key not in c or type(c[key]) is int, "expected an integer setting.")
    if c.keys() != PLAN.keys() | {"host", "protocol", "direction", "bind", "probe"}:
        return
    for k, (lo, hi) in PLAN.items():
        _check(lo <= c[k] <= hi, "invalid " + k + ".")
    _check(c["interval"] <= c["duration"] and (c["rate"] or c["protocol"] == "TCP") and
           (not c["rate"] or c["rate"] * 1e6 >= c["streams"]), "invalid load or interval.")
    _check(not c["probe_port"] or c["probe"] and c["probe_port"] != c["port"], "invalid probe port.")
    legs = 2 if c["direction"] == "sequential" else 1
    total = (c["idle"] + c["recovery"] + (c["duration"] + c["warmup"]) * legs) * c["repetitions"]
    total += c["cooldown"] * (c["repetitions"] - 1)
    _check(total <= 3600 and total * c["streams"] / c["interval"] <= 40000, "excessive profile.")


def _metric(row, interval):
    for k in ("bytes", "packets", "lost_packets", "retransmits", "repetition"):
        _check(row.get(k) is None or type(row[k]) is int, "invalid integer count.")
    _check(math.isclose(row["mbps"], 8 * row["bytes"] / row["seconds"] / 1e6,
                        rel_tol=1e-6, abs_tol=1e-8), "rate disagrees with bytes and seconds.")
    if row.get("lost_packets") is not None and row.get("packets") is not None:
        _check(row["lost_packets"] <= row["packets"], "loss exceeds packet count.")
    if interval:
        a, b = row["start"], row["end"]
        _check(b > a and abs(b - a - row["seconds"]) <= .0011, "invalid interval duration.")
        a, b = _timestamp(row["start_utc"]), _timestamp(row["end_utc"])
        if a is not None:
            _check(b > a and abs((b - a).total_seconds() - row["seconds"]) <= .0011,
                   "UTC interval disagrees with duration.")


@lru_cache(maxsize=1)
def _validator():
    local = Path(__file__).resolve().parents[1] / "ui" / "run-v1.schema.json"
    schema = json.loads(local.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def _group(g):
    """A group is corroborating evidence only. Its totals are never inputs."""
    for key in ("experiment_id", "group_id", "server_id"):
        _check(isinstance(g.get(key), str) and UUID.fullmatch(g[key]), "invalid group identifier.")
    expected, missing, clients = g.get("expected"), g.get("missing"), g.get("clients")
    _check(g.get("source") in ("live", "simulated", "unknown", "imported") and
           isinstance(expected, list) and 1 <= len(expected) <= 4 and
           all(isinstance(i, str) and UUID.fullmatch(i) for i in expected) and
           len(set(expected)) == len(expected) and isinstance(missing, list) and
           len(set(missing)) == len(missing) and set(missing) <= set(expected) and
           isinstance(clients, dict) and set(clients) == set(expected), "invalid group roster.")
    ids = set()
    for k, client in clients.items():
        _check(isinstance(client, dict), "invalid participant.")
        uid = client.get("run_id")
        _check(uid is None if k in missing else isinstance(uid, str) and UUID.fullmatch(uid)
               and uid not in ids, "missing or duplicate participant run ID.")
        ids.add(uid)
    _check(isinstance(g.get("settings"), dict) and isinstance(g.get("directions"), dict)
           and isinstance(g.get("warnings", []), list) and all(isinstance(w, str) for w in g.get("warnings", [])),
           "invalid group report.")
    _check(_number(g.get("tolerance_ms", 25)) and g.get("tolerance_ms", 25) <= 100, "invalid tolerance.")
    for direction, row in g["directions"].items():
        _check(direction in ("upload", "download") and isinstance(row, dict) and
               (row.get("mbps") is None or _number(row["mbps"])) and
               type(row.get("partial", True)) is bool, "invalid group direction.")


def validate(record):
    """Run the pinned local schema and Flow's additional semantic checks."""
    _check(isinstance(record, dict), "choose a network.run/1 file.")
    try:
        payload = json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode()
        _check(len(payload) <= LIMIT, "record exceeds 16 MiB.")
        digest = sha256(payload).digest()
        with _lock:
            if digest in _checked:
                return record
        # Name the right menu first. These files can hold long or unexpected text.
        if "start" in record and ("end" in record or "intervals" in record) or "event" in record:
            raise ValueError("Use iPerf3 → Import JSON for raw engine output.")
        if "measurements" in record and "version" in record:
            raise ValueError("Use Open workspace for a .beacon document.")
        _tree(record)
        if record.get("schema") == "network.group/1":
            _group(record)
            return record
        _check(record.get("schema") == "network.run/1", "unsupported version. Export network.run/1.")
        error = next(_validator().iter_errors(record), None)
        if error:
            field = ".".join(map(str, error.absolute_path)) or "document"
            raise ValueError(f"Flow evidence: check {field} against network.run/1 ({error.validator}).")
        # The slash belongs to the native protocol version. Keep every other path blocked.
        native = record["engine"] == "PiNT Flow TCP/1"
        _check(native or not re.search(r"[/\\]|\.exe$", record["engine"], re.I),
               "engine must be a version, not a path.")
        if native:
            _check(record["config"].get("protocol") != "UDP", "PiNT Flow TCP/1 requires TCP.")
            _check(record["source"] == "simulated" or
                   (record.get("os") != "In memory" and record.get("path", {}).get("kind") != "Simulation"),
                   "conflicting simulation labels.")
        _check(record["source"] == "simulated" or not (record["outcome"] == "simulated"
               or record["engine"].upper().startswith("SIMULATED") or record.get("simulated") is True
               or record["clock"]["method"].lower() == "simulated"), "conflicting simulation labels.")
        _check(type(record["clock"]["samples"]) is int, "invalid clock count.")
        a, b = _timestamp(record["started"]), _timestamp(record["ended"])
        _check(not a or not b or b >= a, "invalid date order.")
        _config(record["config"])
        for key in ("summaries", "intervals"):
            for row in record[key]:
                _metric(row, key == "intervals")
        for phase in record.get("phases", []):
            _check(phase.get("name") in PHASES and _number(phase.get("at")), "invalid phase.")
        for sample in record.get("latency", {}).get("samples", []):
            _check((sample["status"] == "ok") == (sample["rtt_ms"] is not None), "invalid RTT status.")
        with _lock:
            if len(_checked) >= 128:
                _checked.pop(next(iter(_checked)))
            _checked[digest] = None
        return record
    except (KeyError, TypeError, OverflowError, RecursionError, ZeroDivisionError) as exc:
        raise ValueError("Malformed Flow evidence.") from exc


def read(path):
    path = Path(path)
    _check(path.is_file(), "choose a regular local file.")
    with path.open("rb") as stream:
        data = stream.read(LIMIT + 1)
    _check(0 < len(data) <= LIMIT, "choose a non-empty file up to 16 MiB.")
    try:
        encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        text = data.decode(encoding)
        if not text.lstrip().startswith(("{", "[")) and "," in text.partition("\n")[0]:
            raise ValueError("Use Runs → Import CSV for tabular measurements.")
        if re.match(r'\s*\{\s*"event"\s*:', text):
            raise ValueError("Use iPerf3 → Import JSON for an engine event stream.")
        result = json.loads(text, object_pairs_hook=_unique)
        return validate(result)
    except (json.JSONDecodeError, UnicodeError, RecursionError) as exc:
        raise ValueError("Choose a valid UTF-8 or BOM-marked UTF-16 Flow JSON export.") from exc


def attachment(run, codes, ids, groups, pins):
    """Recheck local mappings independently of the import dialogue on open and save."""
    data, config = run["flow"], run["config"]
    _check(type(data["version"]) is int and data["version"] == 1 and
           set(data) <= {"version", "code", "pinId", "records", "group", "training", "controllerLocal",
                         "managedStarted", "retrospective", "window", "annotation", "history"},
           "invalid attachment version or fields.")
    code, pin = data["code"], data.get("pinId")
    _check(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", code) and code not in codes, "duplicate run code.")
    codes.add(code)
    _check(pin is None or type(pin) is int and (pins is None or pin in pins), "unknown pin.")
    for k in ("training", "controllerLocal", "managedStarted", "retrospective"):
        _check(type(data.get(k, False)) is bool, "invalid flag.")
    _check(not data.get("training") or config["simulated"], "training origin changed.")
    _check(not data.get("controllerLocal") or not config["simulated"], "invalid controller origin.")
    if "annotation" in data:
        _check(isinstance(data["annotation"], str) and len(data["annotation"]) <= 256, "invalid run label.")
        _tree(data["annotation"])
    if "window" in data:
        a, b = data["window"]
        _check(a.endswith("Z") and b.endswith("Z") and _timestamp(b) > _timestamp(a), "invalid external window.")
    aps = {ap["id"] for ap, side in zip(config["aps"], ("A", "B"))
           if config["scenario"]["load" + side] == "loaded"}
    clients = {c["id"] for c in config["clients"] if c["apId"] in aps}
    records, group = data["records"], data.get("group")
    _check(isinstance(records, list) and len(records) <= 4 and
           (run["status"] != "recorded" or records or group), "invalid participant list.")
    _check(run["status"] != "planned" or not records and not group, "unexpected planned results.")
    endpoints, scope = set(), set()
    if group is not None:
        _check(validate(group)["schema"] == "network.group/1", "invalid group.")
        scope.add((group["experiment_id"], group["group_id"], group["source"]))
    history = data.get("history", [])
    _check(isinstance(history, list) and len(history) <= 4 and (not history or group), "invalid history.")
    for old in history:
        _check(validate(old)["schema"] == "network.group/1" and old["group_id"] == group["group_id"]
               and old["experiment_id"] == group["experiment_id"] and old["source"] == group["source"]
               and old["expected"] == group["expected"], "different group in recovery history.")
    for row in records:
        _check(set(row) <= {"clientId", "record", "link"}, "invalid mapping.")
        r = validate(row["record"])
        _check(r["schema"] == "network.run/1" and r["id"] not in ids and row["clientId"] in clients and
               r["endpoint_id"] not in endpoints, "duplicate run or participant.")
        ids.add(r["id"])
        clients.remove(row["clientId"])
        endpoints.add(r["endpoint_id"])
        scope.add((r["experiment_id"], r["group_id"], r["source"]))
        if group:
            _check(group["clients"][r["endpoint_id"]]["run_id"] == r["id"], "group run ID mismatch.")
        if "link" in row:
            _check(data.get("training") and isinstance(row["link"], list) and len(row["link"]) <= 60000,
                   "invalid training trace.")
            for item in row["link"]:
                _check(set(item) == {"time", "bssid", "rssi", "noise"} and _number(item["time"]) and
                       isinstance(item["bssid"], str) and all(type(item[k]) in (float, int)
                       for k in ("rssi", "noise")), "invalid training reading.")
    if scope:
        _check(len(scope) == 1, "different experiment, source or group.")
        _, gid, source = scope.pop()
        _check((source == "simulated") == config["simulated"] and gid not in groups,
               "different origin or group already attached.")
        groups.add(gid)
