"""PiNT Beacon desktop entry point. The UI is bundled, with no network listener."""
import argparse
import base64
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time

import webview

from beacon import (VERSION, flow, flow_control, flow_discovery, flow_native, identity, iperf, preferences,
                    reports, spectrum_usb, throughput, traces, updates, workspace)
from beacon.av import live as av_live, path as av_path, plan as av_plan, report as av_report
from beacon.av.fixtures import example as av_example
from beacon.av.session import Session as AVSession

UI = Path(__file__).resolve().parent / "ui"


def render(desktop=True):
    scripts = ["radio", "demo", "core", "identity", "map", "walk_model", "walk_capture", "walk_report", "walk",
               "survey", "review",
               "lab_plan", "lab_compare", "lab_io", "lab_run", "lab_iperf", "lab", "path_test", "av",
               "attenuation_model", "attenuation_capture", "attenuation_export", "attenuation_library",
               "attenuation_views", "attenuation",
               "flow_analysis", "flow_timeline", "flow_control", "flow_native", "flow", "flow_training", "flow_export",
               "spectrum", "spectrum_lessons", "spectrum_training", "spectrum_plot",
               "spectrum_trace", "spectrum_lab", "spectrum_files", "spectrum_usb", "spectrum_ui", "actions"]
    page = (UI / "index.html").read_text(encoding="utf-8")
    kit = dict(profiles=av_plan.PROFILES, examples=av_plan.FIXTURES, changes=av_path.CHANGES,
               sample=av_example())
    constants = "const avKit = " + json.dumps(kit).replace("<", "\\u003c") + ";\n"
    # The offline preview is portable and must be byte-identical on both build hosts.
    exporter = reports.EXPORTER if desktop else f"PiNT Beacon {VERSION} (offline preview)"
    constants += "const exporter = " + json.dumps(exporter) + ";\n"
    constants += "const demoBeacons = " + json.dumps(identity.examples()).replace("<", "\\u003c") + ";\n"
    return (page.replace("/*CSS*/", "\n".join((UI / name).read_text(encoding="utf-8")
                                         for name in ("style.css", "spectrum_plot.css", "spectrum.css", "flow.css", "flow_plots.css",
                                                      "attenuation.css", "attenuation_library.css", "av.css", "walk.css")))
            .replace("/*ICON*/", base64.b64encode((UI / "beacon.svg").read_bytes()).decode("ascii"))
            .replace("/*PLATFORM*/", f"const desktop = {json.dumps(desktop)}, version = '{VERSION}';")
            .replace("/*SCRIPTS*/", constants + "\n".join((UI / (s + ".js")).read_text(encoding="utf-8") for s in scripts)))


def collector():
    if sys.platform == "darwin":
        from beacon import macos
        return macos
    if sys.platform == "win32":
        from beacon import windows
        return windows
    raise RuntimeError("Live radio readings require macOS or Windows.")


def host():
    """The window for native dialogs. None is active while another app is in front."""
    return webview.active_window() or webview.windows[0]


# A dot can be part of a site name. Still reject a conflicting file format.
_FILE_SUFFIXES = {".beacon", ".spectrum", ".csv", ".xlsx", ".html", ".htm", ".json", ".jsonl",
                  ".ndjson", ".png", ".jpg", ".jpeg", ".pdf", ".txt", ".zip", ".exe", ".dmg"}


def pick(title, extensions, name=None):
    mode = webview.FileDialog.SAVE if name else webview.FileDialog.OPEN
    patterns = ";".join("*." + ext for ext in extensions)
    selected = host().create_file_dialog(
        mode, file_types=(f"{title} ({patterns})",), save_filename=name or "")
    if not selected:
        return None
    path = Path(selected if isinstance(selected, str) else selected[0])
    if name and path.suffix.lower() != "." + extensions[0]:
        if path.suffix.lower() in _FILE_SUFFIXES:
            raise ValueError(f"Use a .{extensions[0]} filename.")
        # Only the original name went through the native overwrite prompt.
        path = path.with_name(path.name + "." + extensions[0])
        if path.exists() or path.is_symlink():
            raise FileExistsError("This filename already exists. Choose another.")
    return path


class Desktop:
    def __init__(self, smoke=False, live_map=True, lab=False, training=False, iperf_folder=None):
        self._training = training
        # Optional starting folder for the native picker only. Never take an
        # executable from a document, or launch one from this hint.
        self._iperf_folder = iperf_folder if sys.platform == "darwin" else None
        self._traces = traces.Store()
        self._usb = spectrum_usb.Receiver()
        self._lab = lab
        self._flow = flow_control.Managed()
        self._live_map = live_map and not smoke
        self._demo = not live_map and not lab
        self._native_sources = {}
        self._native_cancel = None
        self._av_review = self._av_active = self._av_last = None
        self._speed_start = threading.Lock()
        self._speeding = self._scanning = False
        self._requesting_permission = False
        self._smoke = smoke
        self._path = self._revision = None
        # The page's number for the survey that belongs to _path.
        self._generation = None
        self._files = threading.RLock()
        self._writing = threading.Lock()
        self._radio = threading.Lock()
        self._cancel = threading.Event()
        self._cancel_lock = threading.Lock()
        self._release = None
        self._fraction = 0
        self._review = self._active = None
        self._live_file = False
        self._closing = False

    def preferences(self):
        return {**({} if self._smoke else preferences.load()),
                "updates": not self._smoke and updates.preference().exists(), "lab": self._lab,
                "training": self._training, "platform": sys.platform, "liveMap": self._live_map,
                "pdfImportLimit": workspace.pdf_import_limit(),
                "flowOffline": self._smoke or self._training or flow_native.offline(),
                "iperfBundled": iperf.tool.has_bundle(),
                "iperfPicker": bool(self._iperf_folder)}

    def save_preferences(self, values):
        with self._files:
            return preferences.save(values)

    def auto_updates(self, enabled):
        updates.set_preference(enabled)

    def _require_live(self):
        if self._training:
            raise ValueError("Training Mode is offline.")

    def check_updates(self):
        self._require_live()
        self._clear_cancel()
        self._release = updates.check(self._cancel)
        return self._release

    def _clear_cancel(self):
        # A late worker must never undo shutdown for an existing transfer.
        with self._cancel_lock:
            if self._closing:
                raise ValueError("PiNT Beacon is closing.")
            self._cancel.clear()

    def download(self):
        self._require_live()
        if not self._release:
            raise ValueError("Check for updates first.")
        folder = host().create_file_dialog(webview.FileDialog.FOLDER)
        if not folder:
            return None
        self._fraction = 0
        self._clear_cancel()
        def progress(fraction):
            self._fraction = fraction
        return updates.download(Path(folder[0]), self._release, self._cancel, progress)

    def progress(self):
        return self._fraction

    def cancel(self):
        self._cancel.set()

    def _radio_collector(self):
        # A worker may have been queued behind another read when the window closed.
        # Check inside _radio, without making shutdown wait for a consent prompt.
        if self._closing:
            raise ValueError("PiNT Beacon is closing.")
        return collector()

    def permission(self):
        self._require_live()
        with self._files:
            if busy := self._test_busy():
                raise ValueError(busy)
            self._requesting_permission = True
        try:
            with self._radio:
                return self._radio_collector().request_permission()
        finally:
            with self._files:
                self._requesting_permission = False

    def settings(self):
        self._require_live()
        if sys.platform == "darwin":
            subprocess.run(["/usr/bin/open", "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"], check=True)
        else:
            self.permission()

    def connection(self, sampling=False):
        self._require_live()
        with self._radio:
            source = self._radio_collector()
            if sys.platform == "darwin":
                radio = source.connection(profile=sampling)
            else:
                radio = source.connection()
            return {**radio, "time": throughput.now()}

    def _test_busy(self):
        """Say what to wait for, or return None. Check and reserve under _files,
        then release it before any scan or transfer."""
        if self._requesting_permission:
            return "Wait for the Wi-Fi access request to finish."
        if self._scanning:
            return "Wait for the current scan to finish."
        if self._speeding or self._active or self._native_cancel or self._av_active or self._flow.running:
            return "Wait for the current test to finish."

    def scan(self):
        self._require_live()
        with self._files:
            if busy := self._test_busy():
                raise RuntimeError(busy)
            self._scanning = True
        try:
            with self._radio:
                return {"radios": self._radio_collector().scan(), "time": throughput.now()}
        finally:
            with self._files:
                self._scanning = False

    def speed(self, target):
        self._require_live()
        # Clear before waiting for a save. A second Start must not clear Cancel
        # while the first is waiting for _files or already measuring.
        if not self._speed_start.acquire(blocking=False):
            raise ValueError("Finish the current test first.")
        try:
            if self._speeding:
                raise ValueError("Finish the current test first.")
            self._clear_cancel()
            with self._files:
                if busy := self._test_busy():
                    raise ValueError(busy)
                throughput.check(self._cancel)
                self._speeding = True
        finally:
            self._speed_start.release()
        try:
            return throughput.measure(target, self.connection, self._cancel)
        finally:
            with self._files:
                self._speeding = False

    def speed_review(self, target, expected):
        self._require_live()
        # Do not resolve a hostname, open a TCP connection or send HTTP here.
        host = throughput.endpoint(target).host
        try:
            return iperf.local.route(host, self.connection, expected)
        except ValueError:
            return dict(kind="Unknown", warnings=[
                "Route unverified. Use a literal IPv4 address to review the interface without DNS."])

    def check_endpoints(self, rows):
        return iperf.tool.validate_endpoints(rows)

    def iperf_commands(self, profile, count):
        if type(count) is not int or count < 1 or count > 65535:
            raise ValueError("Choose a scenario with loaded clients.")
        clean = iperf.tool.validate(profile)
        return {"profile": clean, "commands": [
            " ".join(iperf.tool.argv(dict(clean, port=clean["port"] + i))) for i in range(count)]}

    def iperf_import(self):
        with self._files:
            path = pick("iPerf3 output", ["json", "jsonl", "ndjson"])
            return iperf.read_result(path) if path else None

    def iperf_common(self, entries):
        return iperf.results.common(entries)

    def iperf_review(self, profile, manual, experimental, expected):
        with self._files:
            self._review = None
            if self._training:
                raise ValueError("Training stays offline. Open a normal Lab window for server tests.")
            if not self._live_file or self._smoke or self._closing:
                raise ValueError("Save a live workspace before reviewing a new run.")
            if busy := self._test_busy():
                raise ValueError(busy)
            selected = None
            if manual:
                options = {"directory": str(self._iperf_folder)} if self._iperf_folder else {}
                files = host().create_file_dialog(webview.FileDialog.OPEN, **options)
                if not files:
                    return None
                selected = Path(files if isinstance(files, str) else files[0])
            binary = iperf.tool.inspect_tool(selected, experimental, self._path)
            client = iperf.Client(profile, binary, self.connection, expected)
            ticket = secrets.token_hex(16)
            self._review = ticket, client, self._path
            return dict(ticket=ticket, path=binary["path"], bundled=binary.get("bundled", False),
                        evidence=client.evidence)

    def iperf_run(self, ticket, authorised):
        # pywebview calls each method on a worker. Do not hold the file
        # lock during the measurement, so stop and checkpoints stay usable.
        with self._files:
            if (self._training or authorised is not True or not self._review or ticket != self._review[0]
                    or not self._live_file or self._path != self._review[2] or self._closing):
                raise ValueError("Review and authorise this client again.")
            if busy := self._test_busy():
                raise ValueError(busy)
            _, client, path = self._review
            # Stop looks at both without the lock, so never leave a gap.
            self._active = ticket, client
            self._review = None
        try:
            return client.run(path)
        finally:
            with self._files:
                self._active = None

    def iperf_progress(self, ticket, checkpoint):
        active = self._active
        if active and ticket == active[0]:
            return active[1].progress(checkpoint)

    def iperf_stop(self, ticket):
        # Don't take the file lock. A save can hold it while traffic runs on.
        for current in (self._review, self._active):
            if current and ticket == current[0]:
                current[1].cancel.set()

    def _shutdown(self):
        # Workers outlive the window. Signal every transfer before the stops
        # below, which can wait or raise.
        with self._cancel_lock:
            self._closing = True
            self._cancel.set()
        active, native = self._active, self._native_cancel
        if active:
            active[1].cancel.set()
        if native:
            native.set()
        self._usb.cancel()
        try:
            self._av_reset()
        finally:
            try:
                self._flow.shutdown()
            finally:
                try:
                    self._usb.shutdown()
                finally:
                    # Quitting can end the process as soon as this returns.
                    if self._writing.acquire(timeout=30):
                        self._writing.release()

    def _av_reset(self):
        for entry in (self._av_review, self._av_active):
            if entry:
                entry[1].stop()
        self._av_review = self._av_last = None

    def av_sources(self):
        with self._files:
            self._native_ready()
            return flow_native.local_sources(min_mtu=1228)

    def av_review(self, request):
        with self._files:
            self._av_review = None
            if self._closing:
                raise ValueError("PiNT Beacon is closing.")
            if busy := self._test_busy():
                raise ValueError(busy)
            settings = av_plan.Settings(**request["settings"])
            scenario, reserve = request["scenario"], request["reserve"]
            settings.rates(reserve)
            receiver = route = engine = None
            if scenario is None:
                self._native_ready()
                if request.get("control") is None:
                    raise ValueError("Use a supervised Flow AV peer with a separate control port.")
                if sys.platform == "win32" and request.get("experimental") is not True:
                    raise ValueError("Opt in to experimental Windows live testing.")
                route = av_path.review(request["source"], request["interface"], request["peer"],
                                       request["port"], self.connection)
                selected = None
                if request.get("manual") is True:
                    files = host().create_file_dialog(webview.FileDialog.OPEN)
                    if not files:
                        return None
                    selected = Path(files if isinstance(files, str) else files[0])
                binary = iperf.tool.inspect_tool(selected, request.get("experimental"), self._path)
                receiver = av_live.Client(route, self.connection, binary, self._path, settings, request.get("control"))
                engine = dict(version=binary["version"], path=binary["path"])
            session = AVSession(settings, reserve, scenario, request["location"], receiver)
            ticket = secrets.token_hex(16)
            self._av_review = ticket, session, time.monotonic() + 120, self._path
            return dict(ticket=ticket, plan=session.plan, route=route, engine=engine)

    def av_run(self, ticket, approved, invitation=None):
        with self._files:
            review = self._av_review
            if (not review or ticket != review[0] or approved is not True or self._closing
                    or time.monotonic() >= review[2] or review[3] != self._path):
                self._av_review = None
                raise ValueError("Review and authorise the AV test again.")
            if busy := self._test_busy():
                self._av_review = None
                raise ValueError(busy)
            session = review[1]
            if session.receiver:
                self._native_ready()
            self._av_active = review
            self._av_review = None
            if self._closing:
                session.stop()
        try:
            document = session.run(approved, tick=.06, invitation=invitation)
            with self._files:
                return self._av_store(document)
        finally:
            with self._files:
                self._av_active = None

    def av_progress(self, ticket):
        entry = self._av_active
        if entry and ticket == entry[0]:
            return entry[1].progress

    def av_stop(self, ticket):
        for entry in (self._av_review, self._av_active):
            if entry and ticket == entry[0]:
                entry[1].stop()

    def _av_store(self, document):
        # Keep original numbers on the Python side, independent of UI display precision.
        self._av_last = secrets.token_hex(16), document
        return dict(key=self._av_last[0], document=document, budget=av_report.budget(document))

    def av_import(self, location=""):
        with self._files:
            self._av_review = None
            if self._av_active:
                raise ValueError("Finish the current AV test first.")
            raw = self._read_interchange("AV video path", "json")
            if raw is not None:
                return self._av_store(av_report.read(raw, location))

    def av_export(self, key, shared, redact):
        with self._files:
            if not self._av_last or self._av_last[0] != key:
                raise ValueError("Open the AV result again before exporting.")
            doc = self._av_last[1]
            contents = av_report.export(doc, shared is True, redact is not False)
            name = "Flow AV" if shared else "Beacon AV"
            if doc["result"]["source"] == "simulated":
                name = "SIMULATED - " + name
            path = pick("AV video path", ["json"], f"{name} - {reports.EXPORTER}.json")
            if not path:
                return False
            with self._writing:
                workspace.atomic(path, contents.encode("utf-8"))
            return True

    def usb_ports(self):
        self._require_live()
        return self._usb.choices()

    def usb_connect(self, key):
        self._require_live()
        return self._usb.connect(key)

    def usb_start(self, ticket, channel, bins, gain):
        self._require_live()
        return self._usb.start(ticket, channel, bins, gain)

    def usb_read(self, ticket):
        self._require_live()
        time.sleep(.024)  # The page asks again as soon as it has used this batch.
        return self._usb.read(ticket)

    def usb_stop(self, ticket):
        self._require_live()
        return self._usb.stop(ticket)

    def trace_begin(self, header, limit, retention):
        return self._traces.begin(header, limit, retention)

    def trace_append(self, identifier, lines):
        return self._traces.append(identifier, lines)

    def trace_history(self):
        return self._traces.history()

    def trace_read(self, identifier=None):
        if identifier:
            return self._traces.read(identifier)
        with self._files:
            path = pick("Spectrum recording", ["spectrum"])
            return traces.read_file(path) if path else None

    def trace_save(self, identifier, simulated):
        with self._files:
            name = ("SIMULATED - " if simulated else "") + "Spectrum.spectrum"
            path = pick("Spectrum recording", ["spectrum"], name)
            if not path:
                return False
            with self._writing:
                return self._traces.save(identifier, path)

    def _native_ready(self):
        if self._training or self._smoke or self._demo or self._closing or flow_native.offline():
            raise ValueError("Native Flow needs a live Lab window.")
        if busy := self._test_busy():
            raise ValueError(busy)

    def _native_begin(self):
        self._native_cancel = cancel = threading.Event()
        # _shutdown sets this before it looks for a test to cancel.
        if self._closing:
            cancel.set()
        return cancel

    def flow_native_sources(self):
        with self._files:
            self._native_ready()
            self._native_sources = {}
            rows = flow_native.sources()
            self._native_sources = {row["address"]: row["interface"] for row in rows}
            return rows

    def flow_native_discover(self, source):
        # Browsing shares the native operation slot, but never consumes a test
        # review or opens the server's one-shot TCP connection.
        with self._files:
            self._native_ready()
            if not isinstance(source, str) or source not in self._native_sources:
                raise ValueError("Choose a local interface first.")
            current = {row["address"]: row["interface"] for row in flow_native.sources()}
            if current.get(source) != self._native_sources[source]:
                raise ValueError("The local interface changed. Refresh the list.")
            cancel = self._native_begin()
        try:
            return flow_discovery.browse(source, current.keys(), cancel)
        finally:
            with self._files:
                self._native_cancel = None

    def flow_native_run(self, source, host, port, rate, authorised, experimental):
        # Consume a single local review, even on rejection.
        with self._files:
            self._native_ready()
            review, self._native_sources = self._native_sources, {}
            if not review:
                raise ValueError("Refresh the available source addresses first.")
            self._review = None
            cancel = self._native_begin()
        try:
            return flow_native.run(review, source, host, port, rate, authorised, experimental, cancel)
        finally:
            with self._files:
                self._native_cancel = None

    def flow_native_stop(self):
        cancel = self._native_cancel
        if cancel:  # Before the lock, which a save can hold.
            cancel.set()
        with self._files:
            self._native_sources = {}
            if self._native_cancel:
                self._native_cancel.set()

    def flow_control(self, action, data):
        with self._files:
            busy = self._test_busy()
            enabled = self._live_file and not (self._smoke or self._training or self._closing or busy)
            return self._flow.request(action, data, self._path if enabled else None, busy)

    def flow_import(self):
        with self._files:
            files = host().create_file_dialog(
                webview.FileDialog.OPEN, allow_multiple=True,
                file_types=("Flow evidence (*.json;*.jsonl;*.csv;*.beacon)",))
            if not files:
                return []
            paths = [Path(p) for p in ([files] if isinstance(files, str) else files)]
            if len(paths) > 5:
                raise ValueError("Select up to four Flow participants and one group report.")
            return [flow.read(path) for path in paths]

    def flow_check(self, doc):
        # Preflight the entire candidate before changing the open document.
        workspace.serialise(doc)
        return True

    def lab_csv(self):
        return self._read_interchange("Lab results", "csv")

    def attenuation_import(self):
        return self._read_interchange("Material library", "json")

    def _read_interchange(self, title, suffix):
        with self._files:
            path = pick(title, [suffix])
            if not path:
                return None
            if path.suffix.lower() != "." + suffix:
                raise ValueError(f"Choose a {suffix.upper()} file.")
            limit = 8 * 1024 * 1024
            with path.open("rb") as stream:
                data = stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError(f"Choose a {suffix.upper()} file up to 8 MiB.")
            return data.decode("utf-8-sig")

    def lab_export(self, kind, contents, simulated):
        formats = {"csv": "Lab results", "html": "Lab report", "sample": "Lab sample",
                   "walk-csv": "Survey walks",
                   "spectrum-html": "Spectrum report", "spectrum-csv": "Spectrum samples"}
        formats.update({"attenuation-json": "Material library", "attenuation-csv": "Attenuation results",
                        "attenuation-raw": "Attenuation readings", "attenuation-html": "Attenuation report",
                        "material-csv": "Material summary"})
        suffix = kind.split("-")[-1] if kind.endswith(("html", "json")) else "csv"
        with self._files:
            title = formats[kind]
            stamp = time.strftime(" %Y%m%d-%H%M%SZ", time.gmtime()) if kind == "walk-csv" else ""
            name = ("SIMULATED - " if simulated else "") + f"{title}{stamp} - {reports.EXPORTER}.{suffix}"
            path = pick(title, [suffix], name)
            if not path:
                return False
            with self._writing:
                workspace.atomic(path, contents.encode("utf-8"))
            return True

    def import_plan(self, page):
        with self._files:
            formats = ["png", "jpg", "jpeg"]
            if not workspace.pdf_import_limit():
                formats.append("pdf")
            path = pick("Floor plan", formats)
            if path:
                return workspace.drawing(path, page)

    def reset_file(self, mode="demo"):
        with self._files:
            self._av_reset()
            self.flow_native_stop()
            self._demo = mode != "live"
            self._path = self._revision = self._generation = None
            self._review = None
            self._live_file = False

    def _load_survey(self, path, generation):
        if path.suffix.lower() != ".beacon":
            raise ValueError("Open a .beacon document.")
        doc, revision = workspace.read_snapshot(path)
        # Derive the same view for old surveys. Never rely on cached claims
        # in an imported file, and don't change its on-disk representation.
        for scan in doc.get("scans", []):
            for radio in scan["radios"]:
                radio.pop("ap_identity", None)
                if details := identity.from_radio(radio):
                    radio["ap_identity"] = details
        self._av_reset()
        self.flow_native_stop()
        self._demo = doc["mode"] != "live"
        self._review = None
        self._live_file = doc["mode"] == "live"
        self._path, self._revision, self._generation = path, revision, generation
        return doc

    def open_file(self, generation=None):
        with self._files:
            path = pick("Beacon survey", ["beacon"])
            if path:
                return self._load_survey(path, generation)

    def reopen_file(self, generation=None):
        with self._files:
            if not self._path or generation != self._generation:
                raise ValueError("This survey is no longer open.")
            if self._closing or self._test_busy():
                raise ValueError("Wait for the current operation to finish before reopening.")
            return self._load_survey(self._path, generation + 1 if generation is not None else None)

    def workspace_size(self, doc):
        """Check remaining space before capture using the real on-disk encoding."""
        return len(workspace.serialise(doc))

    def save(self, doc, save_as=False, generation=None):
        with self._files:
            path, expected = self._path, self._revision
            if path and generation != self._generation:
                raise ValueError("Another survey was opened first. This one was not saved.")
            data = None
            if not path or save_as:
                data = workspace.serialise(doc)
                name = self._filename(doc) + (" copy" if path else "") + ".beacon"
                path = pick("Beacon survey", ["beacon"], name)
                if not path:
                    return False
                # An alias of the open file must never acquire a fresh baseline.
                if expected and (path == self._path or path.resolve() == expected.target):
                    path = self._path
                elif expected and path.exists() and self._path.exists() and path.samefile(self._path):
                    raise ValueError("That name also points to the open survey. Choose a different file.")
            try:
                with self._writing:
                    if path != self._path:
                        expected = workspace.revision_at(path)
                    revision = workspace.atomic(path, data or workspace.serialise(doc), expected)
            except workspace.StaleSurvey:
                if path == self._path:
                    return {"conflict": True}
                raise ValueError("The destination changed or is unsuitable. Choose another filename.") from None
            self._revision = revision
            if self._demo != (doc["mode"] != "live"):
                self._av_reset()
            self._demo = doc["mode"] != "live"
            if self._demo:
                self.flow_native_stop()
            self._live_file = doc["mode"] == "live"
            self._path, self._generation = path, generation
            return True

    def _filename(self, doc):
        name = re.sub(r"[^\w .-]", "_", doc["name"])[:70].strip(" .") or "Survey"
        return ("DEMO - " if doc["mode"] == "demo" else "") + name

    def export(self, doc, kind, handover=""):
        formats = {"xlsx": "Excel report", "csv": "CSV data", "html": "Handover"}
        with self._files:
            workspace.validate(doc)
            path = pick(formats[kind], [kind], f"{self._filename(doc)} - {reports.EXPORTER}.{kind}")
            if not path:
                return False
            if kind == "html":
                data = handover.encode("utf-8")
            else:
                data = (reports.xlsx_report if kind == "xlsx" else reports.csv_report)(doc)
            with self._writing:
                workspace.atomic(path, data)
            return True


def watch_quit(backend):
    """Cmd+Q ends a Mac process inside AppKit, so webview.start() never returns."""
    if sys.platform == "darwin":
        from Foundation import NSNotificationCenter
        NSNotificationCenter.defaultCenter().addObserverForName_object_queue_usingBlock_(
            "NSApplicationWillTerminateNotification", None, None, lambda _: backend._shutdown())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", type=Path, help="Write an offline demonstration HTML file")
    parser.add_argument("--iperf-folder", type=Path, help="Initial folder for manual iPerf3 selection on macOS")
    launch = parser.add_mutually_exclusive_group()
    launch.add_argument("--smoke", action="store_true", help="Check the desktop demo and exit")
    launch.add_argument("--live-map", dest="demo", action="store_false", help="Open the live map (default)")
    launch.add_argument("--demo", action="store_true", help="Start with example data without using Wi-Fi")
    launch.add_argument("--lab", action="store_true", help="Start in Lab without a scan or a permission request")
    launch.add_argument("--training", action="store_true", help="Open offline Spectrum Training without a scan")
    parser.set_defaults(demo=False)
    args = parser.parse_args()
    if args.preview:
        args.preview.write_text(render(False), encoding="utf-8")
        return
    webview.settings["ALLOW_FILE_URLS"] = False
    if args.smoke:
        # Exercise the frozen schema resources and optional library imports.
        # No listener, device, store or engine is opened during this check.
        flow._validator()
        if iperf.tool.has_bundle():
            iperf.tool._bundled()
        if getattr(sys, "frozen", False) and any(Path(sys._MEIPASS).glob("pint_flow-*.dist-info")):
            flow_control._library()
            from zeroconf.asyncio import AsyncServiceBrowser, AsyncZeroconf
        if sys.platform == "darwin":
            if getattr(sys, "frozen", False):
                collector().check_helper()
            if "pypdfium2_raw" in sys.modules:
                raise RuntimeError("PDFium must not load during startup.")
            if not workspace.pdf_import_limit():
                import pypdfium2  # Check the optional library in the frozen app.
    backend = Desktop(args.smoke, not args.demo, args.lab, args.training, args.iperf_folder)
    window = webview.create_window("PiNT Beacon", html=render(), js_api=backend, width=1370,
                                   height=920, min_size=(940, 675), text_select=True,
                                   background_color="#0b1018", hidden=args.smoke, confirm_close=not args.smoke,
                                   localization={"global.quitConfirmation": "Close PiNT Beacon? Any unsaved changes will be lost."})
    result = []
    window.events.closed += backend._shutdown
    watch_quit(backend)
    def smoke():
        try:
            if not window.events.loaded.wait(90):
                return
            for _ in range(80):
                time.sleep(0.15)
                if window.evaluate_js("!!document.querySelector('#chart path')"):
                    result.append(window.evaluate_js(
                        "getComputedStyle(document.querySelector('header')).display === 'flex' && "
                        "getComputedStyle(document.documentElement).getPropertyValue('--mint').trim() !== '' && "
                        "isDemo() && document.querySelectorAll('tbody tr').length > 0"))
                    break
        finally:
            window.destroy()
    try:
        webview.start(smoke if args.smoke else None, gui="edgechromium" if sys.platform == "win32" else "cocoa")
    finally:
        backend._shutdown()
    if args.smoke and not any(result):
        raise SystemExit("Desktop UI failed to load.")


if __name__ == "__main__":
    main()
