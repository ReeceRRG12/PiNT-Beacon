"""Bounded, append-only spectrum history. The shared JS reader validates all measurements."""
from datetime import datetime, timedelta
import json
from pathlib import Path
import re
import threading

from . import preferences, workspace

_MIB = 1024 * 1024
_MAX = 32 * _MIB
_LINE = 128 * 1024
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
_STATUS = ("complete", "stopped", "interrupted", "limit")


class _Unsupported(ValueError):
    pass


def _check(test, message="Invalid spectrum recording."):
    if not test:
        raise ValueError(message)


def _identifier(value):
    _check(isinstance(value, str) and _UUID.fullmatch(value), "Invalid spectrum recording ID.")
    return value


def _line(data, limit=_LINE):
    _check(0 < len(data) <= limit, "Missing or oversized spectrum record.")
    try:
        obj = json.loads(data.decode("utf-8"), parse_constant=lambda s: _check(False))
    except (ValueError, RecursionError) as exc:
        raise ValueError("Corrupt spectrum record.") from exc
    _check(isinstance(obj, dict))
    return obj


def _header(data):
    header = _line(data, _MIB)
    _check(header.get("format") == "beacon-spectrum")
    if type(header.get("version")) is not int or header["version"] not in (1, 2):
        raise _Unsupported("Unsupported spectrum version.")
    _identifier(header.get("id"))
    _check(header.get("origin") in ("simulated", "physical"))
    _check(isinstance(header.get("receiver"), str) and 0 < len(header["receiver"]) <= 120)
    _check(isinstance(header.get("startedAt"), str) and len(header["startedAt"]) <= 40)
    _check(datetime.fromisoformat(header["startedAt"].replace("Z", "+00:00")).utcoffset() == timedelta(0))
    _check(isinstance(header.get("config"), dict) and type(header["config"].get("channel")) is int)
    if header["version"] == 2:  # Compact USB rows. The header gives the origin and settings for all of them.
        rate = header["config"].get("rate")
        _check(header["origin"] == "physical" and type(rate) is int and rate > 0)
    lab = header.get("lab")
    _check(lab is None or isinstance(lab, dict) and isinstance(lab.get("runId"), str)
           and len(lab["runId"]) <= 128)
    return header


def _duration(item):
    if item.get("type") == "end":
        _check(item.get("status") in _STATUS)
        duration = item.get("duration")
    else:
        _check(item.get("type") in ("frame", "gap"))
        t, dt = item.get("t"), item.get("dt")
        _check(type(t) in (int, float) and 0 <= t <= 86400
               and type(dt) in (int, float) and 0 < dt <= 86400)
        duration = t + dt
    _check(type(duration) in (int, float) and 0 <= duration <= 86400)
    return duration


def _size(path):
    _check(not path.is_symlink() and path.is_file(), "Missing or unavailable spectrum recording.")
    size = path.stat().st_size
    _check(size <= _MAX, "Spectrum recording exceeds 32 MiB.")
    return size


def read_file(path):
    """Discard only an unfinished final line, including a torn UTF-8 code point."""
    path = Path(path)
    _size(path)
    with path.open("rb") as stream:
        data = stream.read(_MAX + 1)
    _check(len(data) <= _MAX, "Spectrum recording exceeds 32 MiB.")
    data = data[:data.rfind(b"\n")+1]
    _check(data, "Incomplete spectrum header.")
    _header(data[:data.find(b"\n")])
    return data.decode("utf-8")


def _summary(path):
    row = dict(id=path.stem, origin=None, receiver="", startedAt="", duration=None,
               channel=None, runId="", status="corrupt", size=0)
    try:
        row["size"] = _size(path)
        with path.open("rb") as stream:
            first = stream.readline(_MIB + 1)
            _check(first.endswith(b"\n"))
            header = _header(first)
            _check(header["id"] == row["id"])
            row.update(origin=header["origin"], receiver=header["receiver"], startedAt=header["startedAt"],
                       channel=header["config"]["channel"], runId=(header.get("lab") or {}).get("runId", ""))
            # Read the footer or the last whole sample. Never parse an entire capture for the list.
            offset = max(len(first), row["size"] - 2 * _LINE - 2)
            stream.seek(offset)
            tail = stream.read(2 * _LINE + 2)
            end = tail.rfind(b"\n")
            if end < 0:
                _check(offset == len(first))
                row.update(status="interrupted", duration=0)
            else:
                item = _line(tail[tail.rfind(b"\n", 0, end)+1:end])
                row["duration"] = _duration(item)
                row["status"] = item["status"] if item["type"] == "end" else "interrupted"
    except OSError:
        row["status"] = "unavailable"
    except _Unsupported:
        row["status"] = "unsupported"
    except ValueError:
        row["status"] = "corrupt"
    return row


class Store:
    def __init__(self, root=None):
        self.root = Path(root) if root is not None else preferences._path().parent / "Spectrum"
        self._lock = threading.RLock()
        self._active = None

    def _path(self, id):
        return self.root / (_identifier(id) + ".spectrum")

    def _files(self):
        for path in self.root.glob("*.spectrum"):
            if _UUID.fullmatch(path.stem):
                yield path

    def begin(self, header, limitMiB, retention):
        _check(type(limitMiB) is int and 1 <= limitMiB <= 32, "Choose a size from 1 to 32 MiB.")
        _check(type(retention) is int and 1 <= retention <= 100, "Choose a history limit from 1 to 100.")
        _check(isinstance(header, str) and len(header) <= _MIB and header.endswith("\n"))
        data = header.encode("utf-8")
        meta = _header(data)
        path = self._path(meta["id"])
        with self._lock:
            self.root.mkdir(parents=True, exist_ok=True)
            for count, _ in enumerate(self._files(), 1):
                _check(count < retention, f"History limit reached. Raise the limit or move recordings out of {self.root}.")
            with path.open("xb") as stream:
                stream.write(data)
            self._active = (meta["id"], len(data), limitMiB * _MIB, meta["origin"], meta["version"])
        return meta["id"]

    def append(self, id, lines):
        path = self._path(id)
        with self._lock:
            _check(self._active and self._active[0] == id, "Recording is no longer active.")
            _, size, limit, origin, version = self._active
            _check(isinstance(lines, str) and lines.endswith("\n"), "Expected complete spectrum records.")
            _check(len(lines) <= limit - size, "Recording size limit reached.")
            data = lines.encode("utf-8")
            _check(len(data) <= limit - size, "Recording size limit reached.")
            finished = False
            start = 0
            while start < len(data):
                stop = data.index(b"\n", start) + 1
                item = _line(data[start:stop])
                _check(not finished and item.get("origin", origin if version == 2 else None) == origin)
                _duration(item)
                finished = item["type"] == "end"
                start = stop
            _check(_size(path) == size, "Recording changed outside Beacon.")
            with path.open("r+b") as stream:
                _check(stream.seek(0, 2) == size, "Recording changed outside Beacon.")
                stream.write(data)
            size += len(data)
            self._active = None if finished else (id, size, limit, origin, version)
            return size

    def save(self, id, path):
        path = Path(path)
        _check(path.resolve().parent != self.root.resolve(), "Save a copy outside the local history folder.")
        workspace.atomic(path, self.read(id).encode("utf-8"))
        return True

    def read(self, id):
        with self._lock:
            data = read_file(self._path(id))
            _check(_header(data[:data.find("\n")].encode("utf-8"))["id"] == id)
            return data

    def history(self):
        with self._lock:
            rows = []
            for path in self._files():
                rows.append(_summary(path))
                if len(rows) == 100:
                    break
        return sorted(rows, key=lambda row: row["startedAt"], reverse=True)
