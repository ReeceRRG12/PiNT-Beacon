"""Hidden desktop workflow. No real radios, commands, probe traffic or preferences."""
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
import time
import traceback
from unittest.mock import Mock, patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from beacon import iperf, workspace

FIXTURES = Path(__file__).parent / "fixtures" / "iperf"
WINDOWS = sys.platform == "win32"
EXECUTABLE = Path(r"C:\Fixture\iperf3.exe" if WINDOWS else "/fixture/iperf3")


class Offline(app.Desktop):
    def preferences(self):
        return dict(lab=True, platform=sys.platform, updates=False)

    def scan(self):
        raise AssertionError("Unexpected radio scan")


def exercise(window, path, picker, inspect, launch, errors):
    js = window.evaluate_js

    def check(condition):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if js(condition):
                return
            time.sleep(.06)
        raise AssertionError((condition, js("document.body.innerText.slice(-1300)")))

    def click(action):
        selector = f"""$('[data-action="{action}"]')"""
        check(f"!!{selector} && !{selector}.disabled")
        js(f"{selector}.click()")

    def set_field(field, value):
        js(f"""$('#ip-{field}').value={json.dumps(value)};
              $('#ip-{field}').dispatchEvent(new Event('change',{{bubbles:true}}))""")

    def saved():
        check("saved && !working && !dirty && !dlg.open && !labActive")

    def windows_gate():
        check("!!$('#ip-experimental') && !$('#ip-experimental').checked && !$('[data-action=ipReview]')")
        before = picker.call_count, inspect.call_count, launch.call_count
        js("$('#toast').textContent=''")
        click("ipSelect")
        check("$('#toast').innerText.includes('Opt in')")
        assert before == (picker.call_count, inspect.call_count, launch.call_count)

    def review(previous):
        if WINDOWS:
            windows_gate()
            js("$('#ip-experimental').click()")
            click("ipSelect")
        else:
            check("!$('#ip-experimental')")
            click("ipReview")
        check("dlg.open && !!$('#ip-authorise') && !$('#ip-authorise').checked && dlg.innerText.includes('Unverified route')")
        check(f"dlg.querySelector('pre').textContent.startsWith({json.dumps(str(EXECUTABLE))})")
        if WINDOWS:
            picker.assert_called_with(webview.FileDialog.OPEN)
            assert picker.call_count == previous + 1
        else:
            picker.assert_not_called()
        inspect.assert_called_with(EXECUTABLE if WINDOWS else None, WINDOWS, path)
        assert inspect.call_count == previous + 1
        click("ipStart")
        check("!!$('dialog .failure') && dlg.innerText.includes('Confirm authorisation')")
        assert launch.call_count == previous
        js("$('#ip-authorise').click()")
        click("ipStart")

    try:
        assert window.events.loaded.wait(90)
        check("page==='lab'")
        check(f"prefs.platform==={json.dumps(sys.platform)}")
        click("labNew")
        click("labCreate")
        click("save")
        saved()
        click("labTab:iperf")
        set_field("preset", "wired")
        check("$('#ip-scenario').hidden && $('#ip-station').value==='wired'")
        set_field("preset", "udp")
        check("!$('#ip-udp').hidden && $('#ip-station').options.length===2")
        set_field("preset", "tcp")
        check("$('#ip-udp').hidden")
        set_field("code", "fixture-pair")
        set_field("address", "192.0.2.1")
        set_field("duration", 4)
        set_field("warmup", 1)
        click("ipCommands")
        check("$('#ip-command-1')?.value.includes('-p 5202') && $('#ip-command-0').value.includes('-R')")
        click("close")
        saved()
        check("$('#ip-code').value==='fixture-pair'")
        for i in range(2):
            click("ipImport")
            click("ipAccept")
            saved()
            click("ipClock:" + str(i))
            set_field("start", "2026-01-01T00:00:01Z")
            set_field("error", 2)
            set_field("source", "Fixture reference")
            click("ipSet:" + str(i))
            saved()
        check("$('.lab').innerText.includes('175 Mbps')")
        check("ipGroup(labExperiment()).common.overlapSeconds===3.996")
        check("labExperiment().runs.length===0")
        for kind in ("html", "csv"):
            js(f"window.report=labExport(labExperiment(),'{kind}',true); void 0")
            check("report.includes('175 Mbps') && !['192.0.2.1','fixture-pair','Fixture reference','fixture-stream'].some(x=>report.includes(x))")
        click("labTab:compare")
        check("$('.lab').innerText.includes('fixture-pair')")
        click("labTab:iperf")
        set_field("group", "")
        set_field("code", "fixture-local")
        js("setIntervalSeconds(15)")
        review(0)
        check("labActive?.iperf && !interval")
        check("$('#ip-progress').innerText.includes('interval events')")
        click("page:map")
        check("page==='lab' && !mayRefresh()")
        checkpoint = path.read_bytes()
        click("ipStop")
        saved()
        check("interval===15 && ipGroup(labExperiment()).entries[0].status==='stopped'")
        check("$('.lab').innerText.includes('Partial evidence only')")
        review(1)
        saved()
        check("ipGroup(labExperiment()).entries[1].result.receiverMbps===90")
        check("interval===15")
        assert workspace.read(path)["lab"]["experiments"][0]["iperf"]["groups"][1]["entries"][1]["exitCode"] == 0
        for interrupted in (False, True):
            if interrupted:
                path.write_bytes(checkpoint)
            click("project")
            click("open")
            check("labSelected===null && !interval")
            click("labResume:0")
            click("labTab:iperf")
            if interrupted:
                check("ipGroup(labExperiment()).entries[0].status==='interrupted'")
                assert path.read_bytes() == checkpoint
            else:
                check("ipGroup(labExperiment()).entries[1].result.receiverMbps===90")
        window.resize(510, 700)
        check("innerWidth<610 && document.documentElement.scrollWidth<=innerWidth")
        click("labDuplicate")
        saved()
        check("!labExperiment().iperf")
        if not WINDOWS:
            js("prefs.platform='win32'")
        click("labTab:iperf")
        windows_gate()
        click("labHome")
        click("labExample")
        click("labTab:iperf")
        check("!$('[data-action=ipReview]') && !$('#ip-address')")
        assert launch.call_count == 2
        assert all(c.args[0][0] == str(EXECUTABLE) and c.kwargs["shell"] is False for c in launch.call_args_list)
        print(f"iPerf3 {sys.platform} review, consent, import, clocks, stop, recovery, save and simulation passed.")
    except Exception:
        errors.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == "__main__":
    errors = []
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / "fixture.beacon"
        imports = iter((FIXTURES / "tcp-stream.jsonl", FIXTURES / "tcp-reverse.json"))

        def pick(title, extensions, name=None):
            return next(imports) if extensions[0] == "json" else path

        def child(code):
            process = Mock(stdout=BytesIO((FIXTURES / "tcp-stream.jsonl").read_bytes()),
                           stderr=BytesIO(), returncode=code)
            process.poll.side_effect = lambda: process.returncode
            process.terminate.side_effect = lambda: setattr(process, "returncode", -15)
            return process

        picker = Mock(return_value=(str(EXECUTABLE),))
        active = Mock(create_file_dialog=picker)
        detected = Mock()
        detected.is_file.return_value = True
        options = {"--version": "iperf 3.17.1", "--help": "-c -p -i -t -O -R -P -J --json-stream"}
        route = dict(kind="Unknown", interface="en0", client="192.0.2.2", gateway=None,
                     bssid=None, warnings=["Unverified route"])
        with patch.object(app, "pick", pick), patch.object(app, "collector", side_effect=AssertionError), \
                patch.object(webview, "active_window", return_value=active), \
                patch.object(iperf.tool, "_MAC_PATHS", (detected,)), \
                patch.object(iperf.tool, "_executable", return_value=(EXECUTABLE, "fixture")), \
                patch.object(iperf.tool, "_read_option", side_effect=lambda path, opt: options[opt]), \
                patch.object(iperf.tool, "inspect_tool", wraps=iperf.tool.inspect_tool) as inspect, \
                patch.object(iperf.local, "Probe", side_effect=AssertionError), \
                patch.object(iperf.local, "route", return_value=route), \
                patch.object(iperf.local, "route_key", return_value=("en0", "192.0.2.2", None)), \
                patch.object(iperf, "subprocess", wraps=iperf.subprocess) as commands:
            commands.Popen.side_effect = [child(None), child(0)]
            window = webview.create_window("Beacon iPerf3 fixture", html=app.render(), js_api=Offline(lab=True),
                                           width=960, height=740, hidden=True)
            webview.start(exercise, (window, path, picker, inspect, commands.Popen, errors),
                          gui="edgechromium" if WINDOWS else "cocoa")
        if errors:
            raise SystemExit(errors[0])
