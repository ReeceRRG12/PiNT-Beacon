"""PiNT Beacon desktop entry point. The UI is bundled, with no network listener."""
import argparse
import base64
import json
from pathlib import Path
import re
import subprocess
import sys
import threading
import time

import webview

from beacon import VERSION, preferences, reports, throughput, updates, workspace

UI = Path(__file__).resolve().parent / "ui"


def render(desktop=True):
    scripts = ["radio", "demo", "core", "map", "survey", "review",
               "lab_plan", "lab_compare", "lab_io", "lab_run", "lab", "actions"]
    page = (UI / "index.html").read_text(encoding="utf-8")
    return (page.replace("/*CSS*/", (UI / "style.css").read_text(encoding="utf-8"))
            .replace("/*ICON*/", base64.b64encode((UI / "beacon.svg").read_bytes()).decode("ascii"))
            .replace("/*PLATFORM*/", f"const desktop = {json.dumps(desktop)}, version = '{VERSION}';")
            .replace("/*SCRIPTS*/", "\n".join((UI / (s + ".js")).read_text(encoding="utf-8") for s in scripts)))


def collector():
    if sys.platform == "darwin":
        from beacon import macos
        return macos
    if sys.platform == "win32":
        from beacon import windows
        return windows
    raise RuntimeError("Live radio readings require macOS or Windows.")


def pick(title, extensions, name=None):
    mode = webview.FileDialog.SAVE if name else webview.FileDialog.OPEN
    patterns = ";".join("*." + ext for ext in extensions)
    selected = webview.active_window().create_file_dialog(
        mode, file_types=(f"{title} ({patterns})",), save_filename=name or "")
    if not selected:
        return None
    path = Path(selected if isinstance(selected, str) else selected[0])
    if name and path.suffix.lower() != "." + extensions[0]:
        if path.suffix:
            raise ValueError(f"Use a .{extensions[0]} filename.")
        path = path.with_suffix("." + extensions[0])
        if path.exists():
            raise FileExistsError("This filename already exists. Choose another.")
    return path


class Desktop:
    def __init__(self, smoke=False, live_map=True, lab=False):
        self._lab = lab
        self._live_map = live_map and not smoke
        self._smoke = smoke
        self._path = None
        self._files = threading.RLock()
        self._radio = threading.Lock()
        self._cancel = threading.Event()
        self._release = None
        self._fraction = 0

    def preferences(self):
        return {**({} if self._smoke else preferences.load()),
                "updates": not self._smoke and updates.preference().exists(), "lab": self._lab,
                "platform": sys.platform, "liveMap": self._live_map}

    def save_preferences(self, values):
        with self._files:
            return preferences.save(values)

    def auto_updates(self, enabled):
        updates.set_preference(enabled)

    def check_updates(self):
        self._release = updates.check()
        return self._release

    def download(self):
        if not self._release:
            raise ValueError("Check for updates first.")
        folder = webview.active_window().create_file_dialog(webview.FileDialog.FOLDER)
        if not folder:
            return None
        self._fraction = 0
        self._cancel.clear()
        def progress(fraction):
            self._fraction = fraction
        return updates.download(Path(folder[0]), self._release, self._cancel, progress)

    def progress(self):
        return self._fraction

    def cancel(self):
        self._cancel.set()

    def permission(self):
        return collector().request_permission()

    def settings(self):
        if sys.platform == "darwin":
            subprocess.run(["/usr/bin/open", "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"], check=True)
        else:
            self.permission()

    def connection(self, sampling=False):
        with self._radio:
            if sys.platform == "darwin":
                radio = collector().connection(profile=sampling)
            else:
                radio = collector().connection()
            return {**radio, "time": throughput.now()}

    def scan(self):
        with self._radio:
            return {"radios": collector().scan(), "time": throughput.now()}

    def speed(self, target):
        self._cancel.clear()
        return throughput.measure(target, self.connection, self._cancel)

    def lab_csv(self):
        with self._files:
            path = pick("Lab results", ["csv"])
            if not path:
                return None
            if path.suffix.lower() != ".csv":
                raise ValueError("Choose a CSV file.")
            limit = 8 * 1024 * 1024
            with path.open("rb") as stream:
                data = stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Choose a CSV file up to 8 MiB.")
            return data.decode("utf-8-sig")

    def lab_export(self, kind, contents, simulated):
        formats = {"csv": "Lab results", "html": "Lab report", "sample": "Lab sample"}
        suffix = "html" if kind == "html" else "csv"
        with self._files:
            title = formats[kind]
            name = ("SIMULATED - " if simulated else "") + title + "." + suffix
            path = pick(title, [suffix], name)
            if not path:
                return False
            workspace.atomic(path, contents.encode("utf-8"))
            return True

    def import_plan(self, page):
        with self._files:
            path = pick("Floor plan", ["png", "jpg", "jpeg", "pdf"])
            if path:
                return workspace.drawing(path, page)

    def reset_file(self):
        with self._files:
            self._path = None

    def open_file(self):
        with self._files:
            path = pick("Beacon survey", ["beacon"])
            if path:
                if path.suffix.lower() != ".beacon":
                    raise ValueError("Open a .beacon document.")
                doc = workspace.read(path)
                self._path = path
                return doc

    def save(self, doc, save_as=False):
        with self._files:
            data = workspace.serialise(doc)
            path = self._path
            if not path or save_as:
                path = pick("Beacon survey", ["beacon"], self._filename(doc) + ".beacon")
            if path:
                workspace.atomic(path, data)
                self._path = path
                return True
            return False

    def _filename(self, doc):
        name = re.sub(r"[^\w .-]", "_", doc["name"])[:70].strip(" .") or "Survey"
        return ("DEMO - " if doc["mode"] == "demo" else "") + name

    def export(self, doc, kind, handover=""):
        formats = {"xlsx": "Excel report", "csv": "CSV data", "html": "Handover"}
        with self._files:
            workspace.validate(doc)
            path = pick(formats[kind], [kind], self._filename(doc) + "." + kind)
            if not path:
                return False
            if kind == "html":
                data = handover.encode("utf-8")
            else:
                data = (reports.xlsx_report if kind == "xlsx" else reports.csv_report)(doc)
            workspace.atomic(path, data)
            return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", type=Path, help="Write an offline demonstration HTML file")
    launch = parser.add_mutually_exclusive_group()
    launch.add_argument("--smoke", action="store_true", help="Check the desktop demo and exit")
    launch.add_argument("--live-map", dest="demo", action="store_false", help="Open the live map (default)")
    launch.add_argument("--demo", action="store_true", help="Start with example data without using Wi-Fi")
    launch.add_argument("--lab", action="store_true", help="Start in Lab without a scan or a permission request")
    parser.set_defaults(demo=False)
    args = parser.parse_args()
    if args.preview:
        args.preview.write_text(render(False), encoding="utf-8")
        return
    webview.settings["ALLOW_FILE_URLS"] = False
    window = webview.create_window("PiNT Beacon", html=render(), js_api=Desktop(args.smoke, not args.demo, args.lab), width=1370,
                                   height=920, min_size=(940, 675), text_select=True,
                                   background_color="#0b1018", hidden=args.smoke, confirm_close=not args.smoke,
                                   localization={"global.quitConfirmation": "Close PiNT Beacon? Any unsaved changes will be lost."})
    result = []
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
                        "document.querySelectorAll('tbody tr').length > 0"))
                    break
        finally:
            window.destroy()
    webview.start(smoke if args.smoke else None, gui="edgechromium" if sys.platform == "win32" else "cocoa")
    if args.smoke and not any(result):
        raise SystemExit("Desktop UI failed to load.")


if __name__ == "__main__":
    main()
