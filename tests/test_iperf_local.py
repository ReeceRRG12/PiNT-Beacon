"""Local path and probe fixtures. No packets or radio calls."""
import json
import subprocess
import threading
import unittest
from unittest.mock import Mock, patch

from beacon import iperf_local as local

TARGET = "192.0.2.10"
CLIENT = "192.0.2.20"
BSSID = "02:00:00:00:00:ab"


class Route(unittest.TestCase):
    def setUp(self):
        for option in (patch.object(local.sys, "platform", "darwin"),
                       patch.object(local.socket, "socket"), patch.object(local, "_mac")):
            option.start()
            self.addCleanup(option.stop)
        self.sock = local.socket.socket.return_value.__enter__.return_value
        self.sock.getsockname.return_value = (CLIENT, 1234)
        self.read = Mock(return_value=dict(status="connected", interface="en0",
                                           ipv4=CLIENT, bssid=BSSID))

    def test_mac_wifi_and_route_change(self):
        local._mac.return_value = "  gateway: 192.0.2.1\n  interface: en0\n"
        before = local.route(TARGET, self.read, BSSID.upper().replace(":", "-"))
        local._mac.assert_called_with("/sbin/route", "-n", "get", TARGET)
        self.read.assert_called_once_with(False)
        self.sock.send.assert_not_called()
        self.sock.sendto.assert_not_called()
        self.assertEqual(before, dict(kind="Wi-Fi", interface="en0", client=CLIENT,
                                      gateway="192.0.2.1", bssid=BSSID, verified=True, warnings=[]))
        self.assertEqual(local.route_key(TARGET), ("en0", CLIENT, "192.0.2.1"))
        self.assertIn("Unexpected BSSID", local.route(TARGET, self.read, "other")["warnings"][0])
        local._mac.return_value = "  interface: utun5\n"
        self.assertEqual(local.route_key(TARGET), ("utun5", CLIENT, None))
        self.assertIn("VPN", local.route(TARGET, self.read)["warnings"][0])

    def test_dotted_bssid_in_plan(self):
        local._mac.return_value = "interface: en0"
        route = local.route(TARGET, self.read, "0200.0000.00AB")
        self.assertEqual(route["warnings"], [])
        self.assertEqual(route["bssid"], BSSID)
        for other in ("0200.0000.00ac", "02.0000.0000ab", "02.00.00.00.00.ab", "0200000000ab"):
            with self.subTest(other=other):
                self.assertIn("Unexpected BSSID", local.route(TARGET, self.read, other)["warnings"][0])

    def test_only_a_known_difference_is_a_change(self):
        wifi = dict(kind="Wi-Fi", interface="en0", client=CLIENT, gateway=None, bssid=BSSID, ssid="Lab")
        missed = dict(wifi, kind="Unknown", bssid=None)
        missed.pop("ssid")
        lookup = dict(missed, interface=None)
        failed = {"kind": "Unknown", "warnings": []}
        wired = dict(kind="Ethernet", interface="en3", client=CLIENT, gateway=None, bssid=None)
        for before, after, expected in [
                (wifi, wifi, False), (wired, wired, False), (wifi, dict(wifi, bssid="02:00:00:00:00:ac"), True),
                (wifi, wired, True), (wifi, dict(wifi, gateway="192.0.2.1"), True), (wifi, dict(wifi, client=None), True),
                (wifi, missed, None), (missed, missed, None), (wifi, lookup, None), (wifi, failed, None),
                (failed, failed, None)]:
            with self.subTest(before=before, after=after):
                self.assertIs(local.link_changed(before, after), expected)
        key = ("en0", CLIENT, "192.0.2.1")
        self.assertFalse(local.moved(key, (None, CLIENT, None)))
        self.assertTrue(local.moved(key, (None, None, None)))
        self.assertTrue(local.moved(key, ("utun1", CLIENT, None)))

    def test_ten_gigabit_ethernet(self):
        for media in ("100baseTX", "1000baseT", "2500Base-T", "10Gbase-T", "10GBase-T"):
            local._mac.side_effect = ["interface: en3\n", f"media: autoselect ({media} <full-duplex>)"]
            self.assertEqual(local.route(TARGET, self.read)["kind"], "Ethernet", media)
        local._mac.side_effect = ["interface: en3\n", "media: autoselect"]
        self.assertEqual(local.route(TARGET, self.read)["kind"], "Unknown")

    def test_ethernet_never_inherits_observer_bssid(self):
        local._mac.side_effect = ["interface: en3\ngateway: link#8\n",
                                  "media: autoselect (1000baseT <full-duplex>)"]
        data = local.route(TARGET, self.read, BSSID)
        self.assertEqual(data["kind"], "Ethernet")
        self.assertIsNone(data["bssid"])
        self.assertIn("Ethernet", data["warnings"][0])
        self.assertIn("BSSID", data["warnings"][1])

    def test_local_wireless_observation_and_possible_management_hotspot(self):
        local._mac.return_value = "interface: en0"
        self.read.return_value.update(ssid="PiNT-Fixture", rssi=-45, noise=-91, tx_rate=600)
        data = local.route(TARGET, self.read)
        self.assertEqual((data["rssi"], data["noise"], data["tx_rate"]), (-45, -91, 600))
        self.assertIn("management hotspot", data["warnings"][0])
        local._mac.return_value = "interface: utun2"
        vpn = local.route(TARGET, self.read)
        self.assertEqual(vpn["kind"], "VPN")
        self.assertNotIn("ssid", vpn)

    def test_route_or_radio_unavailable(self):
        self.read.side_effect = OSError()
        local._mac.return_value = "interface: en0"
        self.assertEqual(local.route(TARGET, self.read)["kind"], "Unknown")
        local._mac.side_effect = subprocess.TimeoutExpired("route", 1)
        self.sock.connect.side_effect = OSError()
        self.assertEqual(local.route_key(TARGET), (None, None, None))
        self.assertIn("Unverified", local.route(TARGET, self.read)["warnings"][0])

    @patch("beacon.windows._apis")
    def test_windows_best_effort(self, apis):
        def best(dest, source, data):
            data[3], data[4] = 0x010200C0, 8
            return 0

        def adapter(pointer):
            row = pointer._obj
            row.alias[:3] = list(map(ord, "LAN"))
            row.mtu_to_direction[1] = 6
            return 0

        apis.return_value = None, Mock(GetBestRoute=best, GetIfEntry2=adapter)
        with patch.object(local.sys, "platform", "win32"):
            row = local.route(TARGET, self.read)
            self.assertEqual(local.route_key(TARGET), ("LAN (8)", CLIENT, "192.0.2.1"))
        self.assertEqual(row["kind"], "Ethernet")
        self.assertIn("Unverified", row["warnings"][-1])

    def test_reject_non_literal_or_multicast(self):
        for address in ("-s", "test.invalid", "0.0.0.0", "224.0.0.1", "255.255.255.255"):
            with self.assertRaises(ValueError):
                local.Probe(address)
            with self.assertRaises(ValueError):
                local.route(address, self.read)
        self.sock.connect.assert_not_called()
        local._mac.assert_not_called()


class Latency(unittest.TestCase):
    @patch.object(local.sys, "platform", "darwin")
    @patch.object(local.subprocess, "run")
    def test_mac_echo_syntax_and_status(self, run):
        run.return_value = Mock(stdout=b"64 bytes from 192.0.2.10: icmp_seq=0 ttl=64 time=1.034 ms\n",
                                stderr=b"", returncode=0)
        self.assertEqual(local._echo(TARGET), ("ok", 1.034))
        self.assertEqual(run.call_args.args[0],
                         ["/sbin/ping", "-n", "-c", "1", "-t", "1", "-W", "750", TARGET])
        run.return_value.stdout = b"1 packets received, 0.0% packet loss, 1 packets out of wait time"
        self.assertEqual(local._echo(TARGET), ("timeout", None))
        run.return_value.stdout = b"1 packets transmitted, 0 packets received"
        run.return_value.returncode = 2
        self.assertEqual(local._echo(TARGET), ("timeout", None))
        run.return_value.stderr = b"No route to host"
        self.assertEqual(local._echo(TARGET), ("error", None))
        run.return_value.returncode = 1
        self.assertEqual(local._echo(TARGET), ("error", None))

    @patch.object(local.C, "WinDLL", create=True)
    def test_windows_native_echo(self, loader):
        ip = loader.return_value
        ip.IcmpCreateFile.return_value = 123

        def echo(handle, target, data, n, options, reply, size, timeout):
            reply[:3] = (target.value, 0, 2)
            return 1

        ip.IcmpSendEcho.side_effect = echo
        self.assertEqual(local._win_echo(TARGET), ("ok", 2))
        ip.IcmpSendEcho.side_effect = None
        ip.IcmpSendEcho.return_value = 0
        with patch.object(local.C, "get_last_error", create=True, return_value=11010):
            self.assertEqual(local._win_echo(TARGET), ("timeout", None))
        self.assertEqual(ip.IcmpCloseHandle.call_count, 2)

    def test_periods_exclude_transitions_and_errors(self):
        def sample(period, rtt=None, status="ok"):
            return dict(period=period, rttMs=rtt, status=status)

        rows = [sample("loaded", rtt) for rtt in range(100, 0, -1)]
        rows += [sample("transition", 1000), sample("idle", 2), sample("idle", 4),
                 sample("idle", status="timeout"), sample("idle", status="error"),
                 sample("recovery", status="timeout")]
        data = local.periods(rows)
        self.assertEqual(data["loaded"], dict(count=100, median=50.5, p95=95, p99=99,
                                              timeoutPercent=0, timeouts=0, errors=0, warning=""))
        self.assertEqual(data["idle"]["median"], 3)
        self.assertEqual(data["idle"]["timeoutPercent"], 100 / 3)
        self.assertIn("p95 and p99", data["idle"]["warning"])
        self.assertEqual(data["recovery"]["timeoutPercent"], 100)
        self.assertIsNone(data["recovery"]["p99"])
        self.assertIsNone(local.periods([])["idle"]["timeoutPercent"])

    @patch.object(local, "_echo")
    def test_owned_worker_joins_and_records_dispatch_period(self, echo):
        dispatched = threading.Event()
        proceed = threading.Event()

        def slow_call(address):
            dispatched.set()
            proceed.wait(1)
            raise OSError()

        echo.side_effect = slow_call
        probe = local.Probe(TARGET)
        echo.assert_not_called()
        probe.start()
        self.assertTrue(dispatched.wait(1))
        probe.phase("loaded")
        proceed.set()
        data = probe.finish()
        json.dumps(data, allow_nan=False)
        self.assertFalse(probe._worker.is_alive())
        self.assertGreaterEqual(data["samples"][0]["elapsed"], 0)
        self.assertEqual(data["periods"]["idle"]["errors"], 1)
        self.assertEqual(data["periods"]["loaded"]["count"], 0)


if __name__ == "__main__":
    unittest.main()
