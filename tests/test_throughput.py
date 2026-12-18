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
        return reply

    def latency_checks(self):
        for ms in (200, 1, 3, 2, 4, 5):
            self.responses.append((ms / 1000, response("HEAD", length=30_000_000)))

    def test_complete_test_and_changed_link(self):
        self.latency_checks()
        self.responses.extend([
            (0.1, response("GET", b"x" * 60_000)),
            (0.1, response("GET", b"y" * 60_000)),
            (0.25, response("POST")),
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
                         [("HEAD", "/downloading")] * 6 + [("GET", "/downloading")] * 2 + [("POST", "/upload")])
        self.assertEqual(len(calls[-1].args[2]), 100_000)
        self.assertEqual(calls[-1].args[3]["Content-Type"], "application/octet-stream")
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
                throughput._transfer(self.conn, "upload", self.cancel)
            self.assertTrue(reply.closed)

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
        trace = throughput._transfer(self.conn, "download", self.cancel)
        self.assertEqual(trace, {"bytes": 65536, "seconds": 5})
        self.conn.close.assert_called()

    def test_timeout_closes_connection(self):
        self.conn.getresponse.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            throughput.local_test(ORIGIN, self.cancel)
        self.conn.close.assert_called()
