"""Closing the window stops every transfer. Fixtures only, with no radio or network."""
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import app


class ShutdownTests(unittest.TestCase):
    def setUp(self):
        self.app = app.Desktop(lab=True)

    def close_during(self, call):
        """Run a bridge call as pywebview does, close the window and return the cancel state."""
        started, stopped = threading.Event(), []

        def transfer(*args):
            cancel = next(a for a in args if isinstance(a, threading.Event))
            started.set()
            stopped.append(cancel.wait(3))

        with patch.object(app.throughput, "measure", transfer), \
                patch.object(app.updates, "download", transfer), \
                patch.object(app.webview, "active_window") as window:
            window.return_value.create_file_dialog.return_value = ["/fixture"]
            worker = threading.Thread(target=call)
            worker.start()
            self.assertTrue(started.wait(3))
            self.app._shutdown()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        return stopped

    def test_suggested_export_names_identify_exporter_without_changing_workspace_names(self):
        doc = {"mode": "demo", "name": "Test site"}
        with patch.object(app, "pick", return_value=None) as dialog, patch.object(app.workspace, "validate"):
            self.assertEqual(self.app._filename(doc), "DEMO - Test site")
            for kind in ("csv", "xlsx", "html"):
                self.assertFalse(self.app.export(doc, kind))
                self.assertEqual(dialog.call_args.args[2], f"DEMO - Test site - {app.reports.EXPORTER}.{kind}")
            for kind in ("walk-csv", "csv", "spectrum-csv", "attenuation-raw"):
                self.assertFalse(self.app.lab_export(kind, "", True))
                name = dialog.call_args.args[2]
                self.assertTrue(name.startswith("SIMULATED - "))
                self.assertTrue(name.endswith(f" - {app.reports.EXPORTER}.csv"))

    def test_queued_radio_calls_recheck_shutdown_after_acquiring_the_lock(self):
        for method in ("connection", "scan", "permission"):
            desktop = app.Desktop(lab=True)
            with self.subTest(method=method), patch.object(app, "collector") as radio, \
                    patch.object(desktop, "_radio") as lock:
                lock.__enter__.side_effect = desktop._shutdown
                with self.assertRaisesRegex(ValueError, "closing"):
                    getattr(desktop, method)()
                lock.__enter__.assert_called_once()
                radio.assert_not_called()
                self.assertFalse(desktop._test_busy())

    def test_permission_is_exclusive_and_released_on_failure(self):
        def during_permission():
            self.assertTrue(self.app._radio.locked())
            with self.assertRaisesRegex(ValueError, "Wait"):
                self.app.permission()
            with self.assertRaisesRegex(RuntimeError, "Wait"):
                self.app.scan()
            raise RuntimeError("Fixture failed")

        with patch.object(app, "collector") as radio:
            request = radio.return_value.request_permission
            request.side_effect = during_permission
            with self.assertRaisesRegex(RuntimeError, "Fixture failed"):
                self.app.permission()
            request.assert_called_once()
            radio.return_value.scan.assert_not_called()
            self.assertFalse(self.app._test_busy())
            request.side_effect = None
            request.return_value = {"permission": "authorised"}
            self.assertEqual(self.app.permission(), request.return_value)
            self.assertFalse(self.app._test_busy())

    def test_close_cancels_a_speed_test(self):
        self.assertEqual(self.close_during(lambda: self.app.speed("http://192.0.2.1")), [True])

    def test_close_cancels_an_update_download(self):
        self.app._release = {"name": "fixture"}
        self.assertEqual(self.close_during(self.app.download), [True])

    def test_one_failed_stop_does_not_leave_the_others_running(self):
        for broken in ("_flow", "_usb"):
            with self.subTest(broken=broken):
                desktop = app.Desktop(lab=True)
                client = SimpleNamespace(cancel=threading.Event())
                desktop._active = "ticket", client
                desktop._flow, desktop._usb = Mock(), Mock()
                getattr(desktop, broken).shutdown.side_effect = RuntimeError("Still closing.")
                with self.assertRaisesRegex(RuntimeError, "Still closing"):
                    desktop._shutdown()
                self.assertTrue(client.cancel.is_set())
                self.assertTrue(desktop._cancel.is_set())
                desktop._usb.shutdown.assert_called_once()

    def test_av_stops_after_the_other_tests_are_signalled(self):
        client, native, seen = SimpleNamespace(cancel=threading.Event()), threading.Event(), []
        self.app._active, self.app._native_cancel = ("ticket", client), native
        self.app._flow, self.app._usb = Mock(), Mock()

        def stop():
            # Closing the AV peer can wait or fail, so the others must know by now.
            seen.append((client.cancel.is_set(), native.is_set(), self.app._usb.cancel.call_count))
            raise RuntimeError("AV peer still closing.")

        self.app._av_active = "av", SimpleNamespace(stop=stop)
        with self.assertRaisesRegex(RuntimeError, "AV peer"):
            self.app._shutdown()
        self.assertEqual(seen, [(True, True, 1)])
        self.app._flow.shutdown.assert_called_once()
        self.app._usb.shutdown.assert_called_once()

    def test_a_busy_radio_or_test_is_the_reason_given(self):
        self.app._live_file, self.app._path = True, "survey.beacon"
        controller = Mock(job=None)
        calls = {
            "scan": self.app.scan, "permission": self.app.permission,
            "speed": lambda: self.app.speed("fixture"),
            "interfaces": self.app.flow_native_sources,
            "iPerf3 review": lambda: self.app.iperf_review({}, False, False, ""),
            "iPerf3 start": lambda: self.app.iperf_run("ticket", True),
            "AV review": lambda: self.app.av_review({}),
            "AV start": lambda: self.app.av_run("ticket", True),
            "Flow open": lambda: self.app.flow_control("open", {}),
            "Flow review": lambda: self.app.flow_control("review", {}),
        }
        with patch.object(app, "collector") as radio, patch.object(app.throughput, "measure") as measure, \
                patch.object(app.flow_native, "offline", return_value=False), \
                patch.object(app.flow_native, "local_sources") as sources:
            for flag, reason in (("_scanning", "current scan to finish"),
                                 ("_requesting_permission", "Wi-Fi access request to finish"),
                                 ("_speeding", "current test to finish")):
                setattr(self.app, flag, True)
                for name, call in calls.items():
                    self.app._review = "ticket", Mock(), self.app._path
                    self.app._av_review = "ticket", Mock(), float("inf"), self.app._path
                    self.app._flow._controller = controller if name == "Flow review" else None
                    if (flag, name) == ("_speeding", "speed"):
                        continue  # It has its own message.
                    with self.subTest(flag, call=name), self.assertRaisesRegex((ValueError, RuntimeError), reason):
                        call()
                setattr(self.app, flag, False)
            # With nothing running, each keeps its usual reason.
            self.app._live_file, self.app._review, self.app._av_review = False, None, None
            for name, reason in (("iPerf3 review", "Save a live workspace"), ("iPerf3 start", "Review and authorise"),
                                 ("AV start", "Review and authorise"), ("Flow open", "Save a live workspace")):
                with self.subTest(name), self.assertRaisesRegex(ValueError, reason):
                    calls[name]()
            radio.assert_not_called()
            measure.assert_not_called()
            sources.assert_not_called()

    def test_stop_and_close_do_not_wait_for_a_save(self):
        client, native = SimpleNamespace(cancel=threading.Event()), threading.Event()
        self.app._active, self.app._native_cancel = ("ticket", client), native
        self.app._flow, self.app._usb = Mock(), Mock()
        self.app._usb.shutdown.side_effect = lambda: self.assertTrue(client.cancel.is_set() and native.is_set())
        held, release = threading.Event(), threading.Event()

        def serialise(doc):
            held.set()
            release.wait(5)
            return b"x"

        self.app._path = "survey.beacon"
        with patch.object(app.workspace, "atomic"), patch.object(app.workspace, "serialise", serialise):
            saver = threading.Thread(target=self.app.save, args=({"mode": "live"},))
            saver.start()
            self.assertTrue(held.wait(3))
            stoppers = [threading.Thread(target=self.app.iperf_stop, args=("ticket",)),
                        threading.Thread(target=self.app.flow_native_stop)]
            for thread, stopped in zip(stoppers, (client.cancel, native)):
                thread.start()
                self.assertTrue(stopped.wait(3))
            closer = threading.Thread(target=self.app._shutdown)
            closer.start()
            closer.join(.3)
            self.assertTrue(closer.is_alive())  # The save must finish before the process can end.
            release.set()
            for thread in (saver, *stoppers, closer):
                thread.join(3)
                self.assertFalse(thread.is_alive())
            self.app._usb.cancel.assert_called_once()

    def test_quitting_waits_for_every_kind_of_file(self):
        def write(*args):
            self.assertTrue(self.app._writing.locked())
            return True

        doc = {"mode": "live", "name": "Fixture"}
        self.app._traces = Mock(save=Mock(side_effect=write))
        with patch.object(app, "pick", return_value=Path("/fixture/file")), \
                patch.object(app.workspace, "atomic", side_effect=write) as atomic, \
                patch.object(app.workspace, "serialise", return_value=b"x"), \
                patch.object(app.workspace, "validate"):
            self.assertTrue(self.app.save(doc))
            self.assertTrue(self.app.export(doc, "html", "x"))
            self.assertTrue(self.app.lab_export("csv", "x", False))
            self.assertTrue(self.app.trace_save("id", True))
        self.assertEqual(atomic.call_count, 3)
        self.app._traces.save.assert_called_once()

    def test_cancel_counts_while_a_speed_test_waits_to_start(self):
        cleared, clear = threading.Event(), self.app._clear_cancel

        def clear_cancel():
            clear()
            cleared.set()

        with patch.object(app.throughput, "measure") as measure, \
                patch.object(self.app, "_clear_cancel", clear_cancel):
            failures = []

            def speed():
                try:
                    self.app.speed("http://192.0.2.1")
                except InterruptedError as exc:
                    failures.append(str(exc))

            worker = threading.Thread(target=speed)
            try:
                with self.app._files:
                    worker.start()
                    self.assertTrue(cleared.wait(3))
                    self.app.cancel()
                    # Another Start must not erase the pending cancellation.
                    with self.assertRaises(ValueError):
                        self.app.speed("fixture")
            finally:
                worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(failures, ["Cancelled"])
            measure.assert_not_called()
            self.app.speed("http://192.0.2.1")
            measure.assert_called_once()

    def test_speed_and_iperf_exclude_each_other(self):
        self.app._live_file, self.app._path = True, "survey.beacon"
        client = Mock(cancel=threading.Event())
        self.app._review = "ticket", client, self.app._path

        def measuring(*args):
            with self.subTest("reviewed iPerf3"), self.assertRaises(ValueError):
                self.app.iperf_run("ticket", True)
            with self.subTest("new review"), self.assertRaises(ValueError):
                self.app.iperf_review({}, False, False, "")

        def iperf(path):
            with self.assertRaises(ValueError):
                self.app.speed("fixture")
            self.app.iperf_stop("ticket")
            self.assertTrue(client.cancel.is_set())

        with patch.object(app.iperf.tool, "inspect_tool", return_value={"path": "fixture"}) as inspect, \
                patch.object(app.iperf, "Client"), patch.object(app.throughput, "measure") as measure:
            with self.subTest("iPerf3 running"):
                client.run.side_effect = iperf
                self.app.iperf_run("ticket", True)
                measure.assert_not_called()
            client.run.reset_mock(side_effect=True)
            self.app._review = "ticket", client, self.app._path
            measure.side_effect = measuring
            self.app.speed("fixture")
            inspect.assert_not_called()
            client.run.assert_not_called()

    def test_scans_and_speed_exclude_each_other_even_on_failure(self):
        def scanning():
            with self.assertRaises(ValueError):
                self.app.speed("fixture")
            raise OSError("Scan failed")

        def measuring(*args):
            with self.assertRaises(RuntimeError):
                self.app.scan()
            raise OSError("Test failed")

        with patch.object(app, "collector") as radio, patch.object(app.throughput, "measure") as measure:
            with self.subTest("scan running"):
                radio.return_value.scan.side_effect = scanning
                with self.assertRaisesRegex(OSError, "Scan failed"):
                    self.app.scan()
                measure.assert_not_called()
            radio.return_value.scan.side_effect = None
            measure.side_effect = measuring
            with self.assertRaisesRegex(OSError, "Test failed"):
                self.app.speed("fixture")
            self.app.scan()
            self.assertEqual(radio.return_value.scan.call_count, 2)

    def test_native_test_blocks_speed_until_it_stops(self):
        self.app._native_cancel = threading.Event()
        with patch.object(app.throughput, "measure") as measure:
            self.app.flow_native_stop()
            self.assertTrue(self.app._native_cancel.is_set())
            with self.assertRaises(ValueError):
                self.app.speed("fixture")
            measure.assert_not_called()

    def test_save_only_writes_the_survey_that_owns_the_file(self):
        doc = {"mode": "live", "name": "New"}
        with patch.object(app, "pick", return_value=Path("/fixture/new.beacon")), \
                patch.object(app.workspace, "read_snapshot", return_value=(doc, object())), \
                patch.object(app.workspace, "serialise", return_value=b"x"), \
                patch.object(app.workspace, "atomic") as write:
            self.app.open_file(2)
            with self.assertRaisesRegex(ValueError, "not saved"):
                self.app.save({"mode": "live", "name": "Old"}, False, 1)
            write.assert_not_called()
            self.assertTrue(self.app.save(doc, False, 2))
            with self.assertRaisesRegex(ValueError, "not saved"):
                self.app.save({"mode": "live", "name": "Old"}, True, 1)
            self.assertEqual(write.call_count, 1)

    def test_dialogs_work_while_another_app_is_in_front(self):
        window = Mock()
        window.create_file_dialog.return_value = None
        with patch.object(app.webview, "active_window", return_value=None), patch.object(app.webview, "windows", [window]):
            self.assertIsNone(app.pick("Beacon survey", ["beacon"]))
        window.create_file_dialog.assert_called_once()

    def test_nothing_starts_once_closing(self):
        # A worker can reach these after the window has gone, for example from
        # the folder picker. It must not clear the cancel request and carry on.
        self.app._release = {"name": "fixture"}
        self.app._shutdown()
        with patch.object(app.throughput, "measure") as measure, \
                patch.object(app.updates, "download") as download, \
                patch.object(app.webview, "active_window") as window:
            window.return_value.create_file_dialog.return_value = ["/fixture"]
            for call in (lambda: self.app.speed("http://192.0.2.1"), self.app.download):
                with self.assertRaisesRegex(ValueError, "closing"):
                    call()
                self.assertTrue(self.app._cancel.is_set())
            measure.assert_not_called()
            download.assert_not_called()


if __name__ == "__main__":
    unittest.main()
