"""Closing the window stops every transfer. Fixtures only, with no radio or network."""
import threading
import unittest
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
            measure.assert_not_called()
            download.assert_not_called()


if __name__ == "__main__":
    unittest.main()
