"""No binaries run here. The version and capability probes are fixtures."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from beacon import iperf_tool as tools


TCP = dict(preset="tcp", protocol="TCP", direction="upload", address="192.0.2.8",
           port=5201, streams=2, duration=12, warmup=2)
UDP = dict(TCP, preset="udp", protocol="UDP", direction="download", streams=3,
           size=1200, rate=20, probe="192.0.2.9")
HELP = """  -p, --port #          server port
  -c, --client host       run in client mode
  -J, --json              output in JSON format
  -P, --parallel #        number of parallel client streams
  -i, --interval #        report interval
  -t, --time #            duration
  -O, --omit #            warm-up
  -u, --udp
  -b, --bitrate #
  -l, --length #
  -R, --reverse
"""


class Profiles(unittest.TestCase):
    def test_client_only_and_no_workspace_command_or_executable(self):
        supplied = dict(TCP, path="/untrusted/program", argv=["-s"], experimental=True)
        self.assertEqual(tools.validate(supplied), tools.validate(TCP))
        self.assertEqual(tools.argv(supplied), [
            "iperf3", "-c", "192.0.2.8", "-p", "5201", "-P", "2",
            "-t", "12", "-i", "1", "-O", "2", "-J"])
        self.assertNotIn("-O", tools.argv(dict(TCP, preset="wired", warmup=0)))

    def test_fixed_offered_load_and_reverse(self):
        args = tools.argv(UDP)
        self.assertEqual(args[-7:], ["-R", "-u", "-b", "6666666", "-l", "1200", "-J"])
        self.assertNotIn(UDP["probe"], args)
        self.assertIn("1001000", tools.argv(dict(UDP, streams=1, rate=1.001)))
        self.assertIn("62", tools.argv(dict(UDP, streams=16, rate=0.001)))

    def test_reject_invalid_settings_and_nonlocal_targets(self):
        bad = dict(port=[0, 65536, 1.2, "5201", False], duration=[0, 601, -1],
                   warmup=[-1, 61], streams=[0, 17, True], size=[15, 65508],
                   rate=[None, 0, True, -1, 10001, float("inf"), float("nan")],
                   direction=["-s", "both"], preset=["wired", "server"], protocol=["TCP", "SCTP"])
        bad["address"] = bad["probe"] = ["localhost", "-s", "192.0.2.1 -s", "0.0.0.0", "8.8.8.8",
                                         "224.0.0.1", "255.255.255.255", None, 127]
        for field, values in bad.items():
            for value in values:
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    tools.argv({**UDP, field: value})
        for value in ["10.1.2.3", "172.16.0.2", "192.168.0.8", "127.0.0.1", "198.18.0.8"]:
            self.assertIn(value, tools.argv(dict(TCP, address=value)))


class Discovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name).resolve()
        self.selected = self.folder / "My iPerf 3.exe"
        self.selected.touch(mode=0o700)
        self.workspace = self.folder / "lab" / "test.beacon"
        self.workspace.parent.mkdir()
        for override in (patch.object(tools.sys, "platform", "darwin"),
                         patch.object(tools.subprocess, "run")):
            self.run = override.start()
            self.addCleanup(override.stop)

    def inspect(self, help_text=HELP, version="iperf 3.22.2 (cJSON)\nlocal host details", auto=False):
        self.run.side_effect = [Mock(stdout=version), Mock(stdout=help_text)]
        return tools.inspect_tool(None if auto else self.selected, True, self.workspace)

    def test_missing_dependency_and_standard_macos_locations(self):
        for prefix in ["/opt/homebrew/bin", "/usr/local/bin"]:
            self.assertIn(Path(prefix) / "iperf3", tools._MAC_PATHS)
        with patch.dict(os.environ, PATH=str(self.folder)), patch.object(tools, "_MAC_PATHS", ()):
            with self.assertRaisesRegex(ValueError, "not found"):
                tools.inspect_tool(None, False, self.workspace)
            self.run.assert_not_called()
        with patch.object(tools, "_MAC_PATHS", (self.folder / "missing", self.selected)):
            self.assertEqual(self.inspect(auto=True)["path"], str(self.selected))

    def test_capability_probe_and_streaming(self):
        tool = self.inspect(HELP + "  --json-stream    real-time\n  --forceflush\n")
        self.assertEqual([call.args[0] for call in self.run.call_args_list],
                         [[str(self.selected), arg] for arg in ("--version", "--help")])
        for call in self.run.call_args_list:
            self.assertIs(call.kwargs["shell"], False)
            self.assertGreater(call.kwargs["timeout"], 0)
        self.assertEqual(tool["version"], "3.22.2")
        self.assertTrue(tool["stream"])
        self.assertEqual(tools.argv(UDP, tool), [str(self.selected), *tools.argv(UDP)[1:-1],
                                                 "--json-stream", "--forceflush"])

    def test_legacy_json_and_incompatible_capabilities(self):
        old = self.inspect(HELP + "  --json-stream-full-output\n", version="iperf 3.7")
        self.assertFalse(old["stream"])
        self.assertEqual(tools.argv(UDP, old)[-1], "-J")
        with self.assertRaisesRegex(ValueError, "-R"):
            tools.argv(UDP, self.inspect(HELP.replace("-R,", "")))
        with self.assertRaisesRegex(ValueError, "-J"):
            self.inspect(HELP.replace("-J,", ""))
        with self.assertRaisesRegex(ValueError, "iPerf2"):
            self.inspect(version="iperf version 2.2.1")
        self.run.side_effect = subprocess.TimeoutExpired("iperf3", 4)
        with self.assertRaisesRegex(ValueError, "Cannot run"):
            tools.inspect_tool(self.selected, False, self.workspace)

    def test_windows_gate_precedes_inspection(self):
        with patch.object(tools.sys, "platform", "win32"):
            for path, consent in [(None, True), (self.selected, False), (self.selected, "true"),
                                  (self.selected.with_suffix(".cmd"), True)]:
                with self.assertRaises(ValueError):
                    tools.inspect_tool(path, consent, self.workspace)
            self.run.assert_not_called()
            self.assertFalse(self.inspect()["stream"])

    def test_reject_workspace_executables_and_relative_paths(self):
        self.workspace.touch(mode=0o700)
        inside = self.workspace.parent / "bin"
        inside.mkdir()
        candidate = inside / "iperf3"
        candidate.touch(mode=0o700)
        paths = [candidate, self.workspace, Path("iperf3"), Path(__file__).resolve()]
        alternate_case = self.folder / "LAB" / "bin" / "iperf3"
        if alternate_case.is_file():
            paths.append(alternate_case)
        if os.name != "nt":
            alias = self.folder / "outside"
            alias.symlink_to(candidate)
            paths.append(alias)
        for path in paths:
            with self.subTest(path=path), self.assertRaises(ValueError):
                tools.inspect_tool(path, False, self.workspace)
        self.run.assert_not_called()

    def test_recheck_on_workspace_change_or_replacement(self):
        tool = self.inspect()
        tools.check_tool(tool, self.workspace)
        with self.assertRaisesRegex(ValueError, "outside"):
            tools.check_tool(tool, self.folder / "new.beacon")
        self.selected.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "changed"):
            tools.check_tool(tool, self.workspace)
