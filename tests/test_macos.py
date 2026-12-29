"""Offline fixtures only. Do not query a real interface or trigger privacy prompts."""
import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from beacon import macos


def link(**overrides):
    return dict({"status": "connected", "permission": "authorised", "interface": "en0",
                 "ssid": "Lab", "bssid": "02:02:03:04:05:06", "channel": 36,
                 "band": "5", "width": 80}, **overrides)


class MacCollector(unittest.TestCase):
    def setUp(self):
        self.previous = macos._previous
        self.profiler = macos._profiler
        macos._previous = None
        macos._profiler = macos._Profiler()

    def tearDown(self):
        macos._previous = self.previous
        macos._profiler = self.profiler

    def test_extended_sae_preserves_corewlan_and_advertised_security(self):
        rsn = "30 16 0100 000fac04 0100 000fac04 0200 000fac02 000fac18"
        radio = macos._radio(link(security="WPA3 Personal", ie_hex=rsn))
        self.assertEqual(radio["security"], "WPA3 Personal")
        self.assertEqual(radio["advertised_security"], "WPA2/WPA3 Personal")

    def test_launch_services_background_and_private_result_removal(self):
        outputs = []

        def fake_run(args, **kwargs):
            self.assertIn("-W", args)
            self.assertIn("-n", args)
            self.assertEqual("-g" in args, args[-1] != "permission")
            path = Path(args[args.index("--stdout") + 1])
            outputs.append(path)
            path.write_text('{"permission":"denied"}')

        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(subprocess, "run", side_effect=fake_run):
            self.assertIn("Location Services", macos.request_permission()["message"])
            with self.assertRaisesRegex(RuntimeError, "Location Services"):
                macos.scan()
        self.assertEqual(len(outputs), 2)
        self.assertFalse(any(path.exists() for path in outputs))

    def test_valid_reply_when_helper_exits_before_open_attaches(self):
        def fast_helper(args, **kwargs):
            self.assertFalse(kwargs["check"])
            path = Path(args[args.index("--stdout") + 1])
            path.write_text('{"networks":[]}')
            return subprocess.CompletedProcess(args, 1, stderr=b"Unable to block on application")

        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(subprocess, "run", side_effect=fast_helper):
            self.assertEqual(macos.scan(), [])

    def test_late_reply_uses_the_same_private_file_without_relaunching(self):
        output = None

        def lost_wait(args, **kwargs):
            nonlocal output
            output = Path(args[args.index("--stdout") + 1])
            return subprocess.CompletedProcess(args, 1, stderr=b"Unable to block on applications")

        writes = iter([b'{"networks":', b'{"networks":[]}'])
        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(subprocess, "run", side_effect=lost_wait) as launch, \
                patch.object(macos.time, "sleep", side_effect=lambda _: output.write_bytes(next(writes))):
            self.assertEqual(macos.scan(), [])
        launch.assert_called_once()
        self.assertFalse(output.parent.exists())

    def test_empty_failed_version_retries_once_with_private_output_and_one_deadline(self):
        files, budgets = [], []

        def version(args, **kwargs):
            path = Path(args[args.index("--stdout") + 1])
            self.assertEqual(args[-2:], ["--args", "version"])
            if files:
                self.assertFalse(files[0].exists())
                self.assertNotEqual(path.parent, files[0].parent)
                path.write_bytes(b'{"version":"0.1"}')
            files.append(path)
            budgets.append(kwargs["timeout"])
            return subprocess.CompletedProcess(args, 1, stderr=b"/private/Example Code=-10810")

        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(subprocess, "run", side_effect=version), \
                self.assertLogs(macos.__name__, "WARNING") as log:
            self.assertEqual(macos._read("version", 20), {"version": "0.1"})
        self.assertEqual(len(files), 2)
        self.assertTrue(0 < budgets[1] < budgets[0] <= 20)
        self.assertFalse(any(p.parent.exists() for p in files))
        self.assertIn("macOS code -10810", log.output[0])
        self.assertNotIn("/private", log.output[0])

    def test_missing_reply_never_repeats_a_radio_or_permission_request(self):
        for command in ("scan", "permission", "connection", "version"):
            with self.subTest(command=command), patch.object(macos, "prepare", return_value="example.app"), \
                    patch.object(macos, "_reply", return_value=None), \
                    patch.object(subprocess, "run", return_value=subprocess.CompletedProcess(
                        [], 1, stderr=b"Unable to block on application /private/Example")) as launch, \
                    patch.object(macos.logging, "getLogger"):
                with self.assertRaisesRegex(RuntimeError, "open exit 1, lost process wait") as error:
                    macos._read(command, 20)
                self.assertIn("Applications", str(error.exception))
                self.assertNotIn("/private", str(error.exception))
                self.assertEqual(launch.call_count, 2 if command == "version" else 1)

    def test_zero_exit_with_lost_wait_and_no_reply_retries_version_only(self):
        warning = subprocess.CompletedProcess([], 0, stderr=b"Unable to block on application")
        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(macos, "_reply", side_effect=[None, {"version": "0.1"}, None]), \
                patch.object(subprocess, "run", return_value=warning) as launch, \
                self.assertLogs(macos.__name__, "WARNING"):
            macos.check_helper()
            with self.assertRaisesRegex(RuntimeError, "lost process wait"):
                macos.scan()
        self.assertEqual([call.args[0][-1] for call in launch.call_args_list], ["version", "version", "scan"])
        with patch.object(macos, "_read", return_value={"version": "unexpected"}):
            with self.assertRaisesRegex(RuntimeError, "Unexpected PiNT Beacon Radio version"):
                macos.check_helper()

    def test_version_does_not_replay_errors_invalid_data_timeouts_or_successful_empty_launch(self):
        for data, code, message in [(b'{"error":"declined"}', 1, "declined"),
                                    (b'{"version":', 1, "unreadable"),
                                    (b'[]', 1, "invalid"),
                                    (b'', 0, "did not reply"),
                                    (None, 1, "timed out")]:
            def run(args, **kwargs):
                if data is None:
                    raise subprocess.TimeoutExpired(args, 1)
                Path(args[args.index("--stdout") + 1]).write_bytes(data)
                return subprocess.CompletedProcess(args, code)

            with self.subTest(data=data), patch.object(macos, "prepare", return_value="example.app"), \
                    patch.object(subprocess, "run", side_effect=run) as launch:
                with self.assertRaisesRegex(RuntimeError, message):
                    macos._read("version", 2)
                launch.assert_called_once()

    def test_timeout_checks_private_reply_once_before_cleanup_without_relaunch(self):
        for command, payload, error in [
                ("version", {"version": "0.1"}, None),
                ("connection", {"status": "disconnected"}, None),
                ("permission", {"permission": "authorised"}, None),
                ("scan", {"networks": []}, None),
                ("scan", {"permission": "denied"}, None),
                ("scan", {"error": "Adapter unavailable"}, "Adapter unavailable"),
                ("version", b"", "timed out"),
                ("version", b'{"version":', "timed out"),
                ("connection", {"version": "0.1"}, "timed out"),
                ("permission", {"permission": ""}, "timed out"),
                ("scan", {"permission": "authorised"}, "timed out"),
                ("scan", {"networks": [None]}, "timed out"),
                ("permission", [], "timed out")]:
            outputs = []

            def timeout(args, **kwargs):
                output = Path(args[args.index("--stdout") + 1])
                outputs.append(output)
                output.write_bytes(payload if isinstance(payload, bytes) else json.dumps(payload).encode())
                raise subprocess.TimeoutExpired(args, kwargs["timeout"])

            with self.subTest(command=command, payload=payload), \
                    patch.object(macos, "prepare", return_value="example.app"), \
                    patch.object(subprocess, "run", side_effect=timeout) as launch, \
                    patch.object(macos.time, "sleep", side_effect=AssertionError("Extra wait")):
                if error:
                    with self.assertRaisesRegex(RuntimeError, error):
                        macos._read(command, 10)
                else:
                    self.assertEqual(macos._read(command, 10), payload)
                launch.assert_called_once()
                self.assertFalse(outputs[0].parent.exists())

    def test_no_retry_or_extra_wait_after_deadline(self):
        with patch.object(macos, "prepare", return_value="example.app"), \
                patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 1)) as launch, \
                patch.object(macos.time, "monotonic", side_effect=[0, 0, 2, 2, 2]), \
                patch.object(macos.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "did not reply"):
                macos._read("version", 2)
        launch.assert_called_once()
        sleep.assert_not_called()

    def test_location_settings_by_macos_version(self):
        for version, path in (("12.3", "System Preferences > Security & Privacy > Privacy"),
                              ("13.0", "System Settings > Privacy & Security"),
                              ("27.3", "System Settings > Privacy & Security")):
            with self.subTest(version=version), patch.object(macos.platform, "mac_ver", return_value=(version,)), \
                    patch.object(macos, "_read", return_value={"permission": "denied"}):
                self.assertIn(path + " > Location Services", macos.request_permission()["message"])
                with self.assertRaisesRegex(RuntimeError, path):
                    macos.scan()

    def test_unavailable_is_distinct_from_disconnected(self):
        with patch.object(macos, "_read", side_effect=[RuntimeError("No adapter"),
                                                      {"status": "disconnected"}]):
            unavailable, disconnected = macos.connection(), macos.connection()
        self.assertEqual(unavailable["status"], "unavailable")
        self.assertEqual(unavailable["message"], "No adapter")
        self.assertEqual(disconnected["status"], "disconnected")
        self.assertIsNone(disconnected["rssi"])

    def test_no_profile_outside_capture_or_without_permission(self):
        with patch.object(macos, "_read", side_effect=[link(), link(permission="denied",
                                                                  ssid=None, bssid=None)]), \
                patch.object(macos._profiler, "poll") as poll:
            self.assertIsNone(macos.connection()["mcs"])
            restricted = macos.connection(profile=True)
            poll.assert_not_called()
        self.assertEqual(restricted["status"], "connected")
        self.assertIn("Location Services", restricted["message"])
        self.assertIsNone(restricted["ssid"])

    def test_no_counter_spikes_or_phantom_receive_phy(self):
        data = [link(rx_bytes=50, tx_bytes=200), link(rx_bytes=250050, tx_bytes=200),
                link(rx_bytes=0), link(interface="en2", rx_bytes=5000)]
        with patch.object(macos, "_read", side_effect=data), \
                patch.object(macos.time, "monotonic", side_effect=[0, 2, 3, 4]):
            first, next_, reset, changed = [macos.connection() for _ in data]
        self.assertIsNone(first["traffic_rx"])
        self.assertEqual(next_["traffic_rx"], 1.0)
        self.assertEqual(next_["traffic_tx"], 0)
        self.assertIsNone(next_["rx_rate"])
        self.assertIsNone(reset["traffic_rx"])
        self.assertIsNone(changed["traffic_rx"])

    def test_existing_scan_decodes_name_and_keeps_rows_without_valid_elements(self):
        raw = "dd08001392034C61622D"
        networks = [link(ie_hex=raw, rssi=-31), link(bssid="00:13:92:11:22:33", rssi=-60),
                    link(ie_hex="123x", rssi=-75)]
        with patch.object(macos, "_read", return_value={"networks": networks}) as reader:
            named, owner, malformed = macos.scan()
        reader.assert_called_once_with("scan", 35)
        self.assertEqual(named["ie_hex"], raw)
        self.assertEqual(named["ap_identity"]["name"], "Lab-")
        self.assertEqual(owner["ap_identity"], {"oui": "Ruckus Wireless"})
        self.assertNotIn("ap_identity", malformed)
        self.assertEqual(malformed["ie_hex"], "123x")

    def test_scan_preserves_raw_fields_and_distinguishes_control_and_centre(self):
        raw = "c005012a0000000b050200660000"
        data = [{"band": "2.4", "channel": 1, "width": 20, "rssi": -89},
                {"band": "5", "channel": 36, "width": 80, "rssi": -56, "ie_hex": raw}]
        with patch.object(macos, "_read", return_value={"networks": data}):
            strong, weak = macos.scan()
        self.assertEqual(strong["ie_hex"], raw)
        self.assertEqual((strong["frequency"], strong["center"]), (5180, 5210))
        self.assertEqual(strong["station_count"], 2)
        self.assertEqual(strong["channel_utilisation"], 40)
        self.assertIsNone(weak["ssid"])
        self.assertEqual(weak["center"], 2412)

    def test_no_invented_frame_timestamp_or_freshness(self):
        with patch.object(macos, "_read", side_effect=[
            {"networks": [link(rssi=-47)]}, link(rssi=-47),
            link(rssi=-47, link_warning="The associated BSSID changed during the reading.")]):
            scanned, = macos.scan()
            associated = macos.connection()
            changed = macos.connection()
        for reading in (scanned, associated):
            self.assertEqual(reading["interface"], "en0")
            self.assertEqual(reading["freshness"], "unknown")
            self.assertIsNone(reading["observation_id"])
            self.assertIsNone(reading["observed_at"])
        self.assertIn("BSSID", changed["link_warning"])

    def test_split_channel_overrides_contiguous_corewlan_width(self):
        radio = macos._radio(link(ie_hex="c005012a6a0000", width=160))
        self.assertEqual(radio["channel_layout"], "80+80")
        self.assertEqual(radio["segment_centers"], [5210, 5530])
        self.assertIsNone(radio["center"])
        self.assertIsNone(radio["width"])
        self.assertEqual(radio["corewlan_width"], 160)

    def test_only_infer_a_centre_for_unambiguous_bonded_channels(self):
        # Legacy HT operation describes the primary 40 MHz portion.
        radio = macos._radio(link(ie_hex="3d162401" + 20 * "00"))
        self.assertEqual(radio["advertised_width"], 40)
        self.assertEqual((radio["width"], radio["center"]), (80, 5210))
        self.assertEqual(radio["center_source"], "channel plan")
        self.assertIsNone(macos._radio(link(band="2.4", width=40, channel=6))["center"])
        self.assertIsNone(macos._radio(link(width=160))["center"])

    def test_profile_result_is_per_network_and_consumed_once(self):
        profile = {"_name": "Lab", "spairport_network_mcs": "0",
                   "spairport_network_channel": "36 (5GHz, 80MHz)"}
        neighbour = {"_name": "Other"}
        interfaces = [{"_name": "en2", "spairport_current_network_information": neighbour},
                      {"_name": "en0", "spairport_current_network_information": profile,
                       "spairport_airport_other_local_wireless_networks": [neighbour]}]
        output = json.dumps({"SPAirPortDataType": [{"spairport_airport_interfaces": interfaces}]})
        profiler = macos._profiler
        row, repeat = link(), link()
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, output)), \
                patch.object(macos.time, "monotonic", return_value=2), \
                patch.object(macos.threading, "Thread"):
            profiler._collect(("en0", row["bssid"], 36, "5"), 1)
            profiler.poll(row)
            profiler.poll(repeat)
        self.assertEqual(row["profile"], profile)
        self.assertEqual(row["mcs"], 0)
        self.assertIsNone(row["nss"])
        self.assertNotIn("mcs", repeat)

    def test_profile_rejects_roamed_or_stale_measurements(self):
        for field, value in (("_name", "Different"), ("spairport_network_channel", "40"),
                             ("spairport_network_bssid", "02:01:02:03:04:05")):
            self.assertFalse(macos._profile_matches({field: value}, link()))
        with patch.object(macos.time, "monotonic", return_value=16), \
                patch.object(macos.threading, "Thread"):
            for address, started in ((link()["bssid"], 1), ("02:01:02:03:04:05", 15)):
                row = link()
                profiler = macos._Profiler()
                profiler.result = (("en0", address, 36, "5"), started, {"spairport_network_mcs": 8})
                profiler.poll(row)
                self.assertNotIn("mcs", row)
