"""Exercise OpenSpeedTest HTTP/1.1 responses in memory, with no network."""
import http.client
import io
import threading
import unittest
from unittest.mock import Mock, patch

from beacon import throughput


ORIGIN = "http://192.0.2.8:3000"


def response(method, body=b"", status=200, headers="", length=None):
    sock = Mock()
    length = len(body) if length is None else length
    head = f"HTTP/1.1 {status} test\r\nContent-Length: {length}\r\n{headers}\r\n"
    sock.makefile.return_value = io.BytesIO(head.encode() + body)
    result = http.client.HTTPResponse(sock, method=method)
    result.begin()
    return result


class Origin(unittest.TestCase):
    def test_hosts_and_ports(self):
        # Constructor only. connect() is forbidden even if the implementation changes.
        with patch("socket.create_connection", side_effect=AssertionError("Unexpected network")):
            for url, host, port in [(ORIGIN, "192.0.2.8", 3000), ("http://[::1]", "::1", 80),
                                    ("https://ap.test/", "ap.test", 443)]:
                conn = throughput.endpoint(url)
                self.assertEqual((conn.host, conn.port, conn.timeout), (host, port, 6))
                self.assertEqual(isinstance(conn, http.client.HTTPSConnection), url.startswith("https"))

    def test_only_server_origins(self):
        for target in ("", "file:///tmp", "http://user@host", "https://foo:bar@host", "http://a b",
                       "http://host/path", "http://host?key=x", "http://host#foo", "http://host:0",
                       "http://host:65536", "http://a\\b"):
            with self.subTest(target=target), self.assertRaises(ValueError):
                throughput.endpoint(target)


class Throughput(unittest.TestCase):
    def setUp(self):
        self.cancel = threading.Event()
        self.conn = Mock()
        self.seconds = 0.0
        self.responses = []
        self.conn.getresponse.side_effect = self.receive
        for override in (patch.object(throughput, "endpoint", return_value=self.conn),
                         patch.object(throughput, "_LIMIT", 100_000),
                         patch.object(throughput, "time", perf_counter=lambda: self.seconds)):
            override.start()
            self.addCleanup(override.stop)

    def receive(self):
        delay, reply = self.responses.pop(0)
        self.seconds += delay
        if isinstance(reply, Exception):
            raise reply
        return reply

    def latency_checks(self):
        for ms in (200, 1, 3, 2, 4, 5):
            self.responses.append((ms / 1000, response("HEAD", length=30_000_000)))

    def test_complete_test_and_changed_link(self):
        self.latency_checks()
        self.responses.extend([
            (0.1, response("GET", b"x" * 60_000)),
            (0.1, response("GET", b"y" * 60_000)),
            (0.05, response("POST")), (0.05, response("HEAD")),
            (0.1, response("POST")), (0.05, response("HEAD")),
        ])
        link = Mock(side_effect=[{"bssid": "aa"}, {"bssid": "bb"}])
        result = throughput.measure(ORIGIN, link, self.cancel)
        self.assertEqual(result["provider"], "OpenSpeedTest")
        self.assertEqual(result["target"], ORIGIN)
        self.assertTrue(result["changed"])
        self.assertEqual((result["before"]["bssid"], result["after"]["bssid"]), ("aa", "bb"))
        self.assertEqual((result["latency"], result["jitter"]), (3, 1.5))
        self.assertEqual((result["download"], result["upload"]), (4, 3.2))
        self.assertIsNone(result["loss"])
        self.assertEqual([result["raw"][key]["bytes"] for key in ("download", "upload")], [100_000] * 2)
        calls = self.conn.request.call_args_list
        self.assertEqual([c.args[:2] for c in calls],
                         [("HEAD", "/downloading")] * 6 + [("GET", "/downloading")] * 2 +
                         [("POST", "/upload"), ("HEAD", "/downloading")] * 2)
        posts = [c.args for c in calls if c.args[0] == "POST"]
        self.assertEqual([len(b"".join(args[2])) for args in posts], [65536, 100_000 - 65536])
        self.assertEqual([args[3]["Content-Length"] for args in posts], ["65536", "34464"])
        self.assertEqual(posts[-1][3]["Content-Type"], "application/octet-stream")
        self.conn.close.assert_called()

    def test_reject_redirect_and_cleanup(self):
        self.responses = [(0.01, response("HEAD", status=302, headers="Location: https://example.org/\r\n"))]
        with self.assertRaisesRegex(ValueError, "HTTP 302"):
            throughput.local_test(ORIGIN, self.cancel)
        self.assertEqual(self.conn.request.call_count, 1)
        self.conn.close.assert_called()

    def test_bad_downloads_do_not_trigger_upload(self):
        for reply in (response("GET"), response("GET", b"x", length=1000),
                      response("GET", b"login", headers="Content-Type: Text/HTML; charset=UTF-8\r\n"),
                      response("GET", b"gzip", headers="Content-Encoding: gzip\r\n")):
            self.latency_checks()
            self.responses.append((0.1, reply))
            with self.assertRaises(ValueError):
                throughput.local_test(ORIGIN, self.cancel)
            self.assertTrue(reply.closed)
            self.assertEqual(self.conn.request.call_args.args[0], "GET")

    def test_invalid_uploads(self):
        for reply in (response("POST", status=413), response("POST", b"ok", length=32),
                      response("POST", b"x" * 65537), response("POST", b" <HTML>login")):
            self.responses = [(0.1, reply)]
            with self.assertRaises(ValueError):
                throughput._upload(self.conn, self.cancel)
            self.assertTrue(reply.closed)

    def test_upload_failure_keeps_the_finished_stages(self):
        for reply, message in ((response("POST", status=405), "HTTP 405"), (TimeoutError("timed out"), "timed out")):
            self.latency_checks()
            self.responses += [(0.2, response("GET", b"x" * 100_000)), (0.1, reply)]
            result = throughput.measure(ORIGIN, Mock(return_value={"status": "disconnected"}), self.cancel)
            self.assertEqual((result["latency"], result["download"], result["upload"]), (3, 4, None))
            self.assertRegex(result["error"], "^Upload failed. .*" + message)
            self.assertIsNone(result["raw"]["upload"])
            self.assertFalse(result["changed"])

    def test_cancelled_upload_is_not_a_result(self):
        self.latency_checks()
        self.responses += [(0.2, response("GET", b"x" * 100_000)), (0.1, TimeoutError())]
        receive = self.conn.getresponse.side_effect
        def stop():
            if len(self.responses) == 1:
                self.cancel.set()
            return receive()
        self.conn.getresponse.side_effect = stop
        with self.assertRaises(InterruptedError):
            throughput.local_test(ORIGIN, self.cancel)

    def test_slow_upload_stays_small(self):
        # 100 KB/s, answered on arrival. Each request carries about a second.
        def reply():
            method, _, *rest = self.conn.request.call_args.args
            self.seconds += len(b"".join(rest[0])) / 100_000 if method == "POST" else 0
            return response(method)
        self.conn.getresponse.side_effect = reply
        with patch.object(throughput, "_LIMIT", 128 * 1024**2):
            trace = throughput._upload(self.conn, self.cancel)
        self.assertEqual(round(trace["bytes"] / trace["seconds"]), 100_000)
        self.assertLess(trace["seconds"], 6.1)
        sizes = [int(c.args[3]["Content-Length"]) for c in self.conn.request.call_args_list if c.args[0] == "POST"]
        self.assertEqual(sizes[0], 65536)
        self.assertAlmostEqual(max(sizes), 100_000, delta=1)

    def test_early_answers_do_not_end_the_clock(self):
        # nginx can answer an upload at once, then read it before the next request.
        pending = [0]
        def reply():
            method, _, *rest = self.conn.request.call_args.args
            self.seconds += pending[0] / 250_000
            pending[0] = len(b"".join(rest[0])) if method == "POST" else 0
            return response(method)
        self.conn.getresponse.side_effect = reply
        with patch.object(throughput, "_LIMIT", 128 * 1024**2):
            trace = throughput._upload(self.conn, self.cancel)
        self.assertEqual(round(trace["bytes"] / trace["seconds"]), 250_000)

    def test_closed_connection_is_not_reopened_to_check_arrival(self):
        self.conn.sock = None
        self.responses = [(0.1, response("POST")), (0.1, response("POST"))]
        self.assertEqual(throughput._upload(self.conn, self.cancel), {"bytes": 100_000, "seconds": 0.2})

    def test_link_change_needs_two_answers(self):
        wifi = dict(status="connected", interface="en0", ssid="Lab", bssid="aa")
        withheld = dict(wifi, ssid=None, bssid=None)
        for before, after, expected in [
                (wifi, wifi, False), (wifi, dict(wifi, bssid="bb"), True), (withheld, withheld, None),
                (wifi, withheld, None), (wifi, {"status": "unavailable"}, None), (withheld, dict(withheld, interface="en1"), True),
                (wifi, {"status": "disconnected", "interface": "en0"}, True),
                ({"status": "disconnected"}, {"status": "disconnected"}, False)]:
            with self.subTest(before=before, after=after):
                self.assertIs(throughput._changed(before, after), expected)
        done = {"download": 1, "upload": 1}
        with patch.object(throughput, "local_test", return_value=done):
            result = throughput.measure(ORIGIN, Mock(side_effect=[wifi, OSError("No reading")]), self.cancel)
        self.assertEqual((result["download"], result["changed"], result["after"]["message"]), (1, None, "No reading"))

    def test_cancel_before_collection(self):
        self.cancel.set()
        link = Mock()
        with self.assertRaises(InterruptedError):
            throughput.measure(ORIGIN, link, self.cancel)
        link.assert_not_called()
        self.conn.request.assert_not_called()

    def test_cancel_during_download(self):
        self.latency_checks()
        reply = response("GET", b"test")
        self.responses.append((0.1, reply))
        read = reply.read1

        def cancel_read(size):
            self.cancel.set()
            return read(size)

        reply.read1 = cancel_read
        with self.assertRaises(InterruptedError):
            throughput.local_test(ORIGIN, self.cancel)
        self.assertTrue(reply.closed)
        self.conn.close.assert_called()
        self.assertEqual(self.conn.request.call_args.args[0], "GET")

    def test_partial_download_at_time_limit(self):
        self.responses = [(5.0, response("GET", b"x" * 100_000))]
        trace = throughput._download(self.conn, self.cancel)
        self.assertEqual(trace, {"bytes": 65536, "seconds": 5})
        self.conn.close.assert_called()

    def test_timeout_closes_connection(self):
        self.conn.getresponse.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            throughput.local_test(ORIGIN, self.cancel)
        self.conn.close.assert_called()
