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

    def connection(self, sampling=False):
        return {"status": "denied"}

    def speed(self, target):
        return dict(provider="OpenSpeedTest", target=target, download=98, upload=63,
                    latency=3.0, end="2026-01-01T00:00:34Z")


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
        click("flowServer")
        click("flowServerStock")
        check("$('#fs-port').value==='5201' && $('#fs-address').value===''")
        js("$('#fs-address').value='8.8.8.8'")
        click("flowServerSetup")
        check("$('#fs-error').textContent.includes('local IPv4') && !doc.lab && !dirty")
        assert not (picker.called or inspect.called or launch.called)
        click("close")
        js("prefs.training=true; draw()")
        check("!dlg.open && !$('#page [data-action=flowServer]')")
        js("prefs.training=false; draw()")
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
        js(f"prefs.platform={json.dumps(sys.platform)}")
        click("labHome")
        click("labResume:0")
        click("labTab:runs")
        click("labExternal")
        js("""$('#lab-start').value='2026-01-01T00:00:00Z'
              $('#lab-end').value='2026-01-01T00:00:10Z'
              $('dialog footer .primary').click()""")
        saved()
        run = js("labRunId")
        click("pathRun:" + run)
        click("pathQuick:" + run)
        js("$('#target').value='http://192.0.2.1:3000'")
        click("pathQuickReview:" + run)
        check("!!$('#quick-authorise')")
        js("$('#quick-authorise').click()")
        click("pathStart")
        saved()
        check("labExperiment().runs[0].quick[0].download===98")
        click("pathRun:" + run)
        click("pathStandard:" + run)
        check("!$('#ip-slot') && $('#ip-station').options.length>=1")
        set_field("address", "192.0.2.1")
        click("ipCommands")
        check("!!$('#ip-command-0')")
        click("close")
        saved()
        check("ipGroup(labExperiment()).runId===labRunId")
        js("""doc.measurements.push({id:1, room:'Fixture', time:clock(), tests:[], samples:[{status:'denied'}],
              duration:5, note:''}); setIntervalSeconds(15); void changed()""")
        saved()
        click("page:survey")
        click("pin:1")
        for i in range(3):
            click("pathPin:1")
            check("!!$('#ip-address') && dlg.scrollWidth<=dlg.clientWidth")
            if not i:
                set_field("address", "192.0.2.1")
                js("$('#path-profiles').open=true; $('#path-alias').value='Wired server'")
                click("pathSaveProfile")
                check("doc.endpoints?.[0].alias==='Wired server' && !dirty")
                assert inspect.call_count == 2 and launch.call_count == 2
            else:
                js("""$('#ip-address').value=''
                      $('#path-profile').value='0'
                      $('#path-profile').dispatchEvent(new Event('change',{bubbles:true}))""")
                check("$('#ip-address').value==='192.0.2.1'")
            set_field("duration", 4)
            set_field("warmup", 1)
            if WINDOWS:
                js("$('#ip-experimental').click()")
            click("pathSelect:1" if WINDOWS else "pathReview:1")
            check("!!$('#ip-authorise') && dlg.innerText.includes('Pin #1') && dlg.innerText.includes('Unverified route')")
            js("$('#ip-authorise').click()")
            click("ipStart")
            if not i:
                check("labActive?.pin && !interval")
                click("ipStop")
            check("!working && !labActive && !dirty && dlg.open && !!$('#fieldnote') && interval===15")
            check(f"measure(1).tests.length==={i} && measure(1).iperf.length==={i+1}")
        check("measure(1).iperf[0].status==='stopped' && measure(1).tests.every(t=>t.download===90)")
        click("close")
        click("project")
        click("open")
        check("!interval && labSelected===null && measure(1).tests.length===2")
        pin = workspace.read(path)["measurements"][0]
        assert len({e["id"] for e in pin["iperf"]}) == 3
        assert all(entry["before"]["kind"] == entry["after"]["kind"] for entry in pin["iperf"])
        click("page:survey")
        click("pin:1")
        click("pathFlowPin:1")
        click("pathPrepare:1")
        saved()
        check("labTab==='flow' && flowSelected(labExperiment()).flow.pinId===1")
        check("ipClients(flowSelected(labExperiment()).config,false).length===1")
        attempt_id = js("labRunId")
        click("page:survey")
        click("pin:1")
        click("pathFlowView:" + js("labSelected") + "." + attempt_id)
        check(f"labTab==='flow' && labRunId==={json.dumps(attempt_id)} && !flowControlOpen()")
        assert workspace.read(path)["lab"]["experiments"][-1]["runs"][0]["flow"]["pinId"] == 1
        click("flowServer")
        click("flowServerStock")
        check("dlg.open && $('#fs-port').value==='5201'")
        js("""$('#fs-address').value='192.0.2.20'; $('#fs-port').value=5278
              $('#fs-direction').value='upload'; $('#fs-band').value='2.4'""")
        click("flowServerSetup")
        saved()
        check("labTab==='iperf' && $('#ip-station').options.length===1 && $('#ip-address').value==='192.0.2.20'")
        check("$('#ip-direction').value==='upload' && $('#ip-port').value==='5278' && !ipGroup(labExperiment())")
        check("document.documentElement.scrollWidth<=innerWidth")
        experiments = workspace.read(path)["lab"]["experiments"]
        assert experiments[-2]["runs"][0]["flow"]["pinId"] == 1
        assert experiments[-1]["band"] == "2.4" and not experiments[-1]["iperf"]["groups"]
        assert experiments[-1]["iperf"]["profile"]["port"] == 5278
        assert launch.call_count == 5
        assert all(c.args[0][0] == str(EXECUTABLE) and c.kwargs["shell"] is False for c in launch.call_args_list)
        print(f"iPerf3 {sys.platform} review, consent, import, clocks, stop, recovery, linked Lab, pin retests and simulation passed.")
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
            commands.Popen.side_effect = [child(None), child(0), child(None), child(0), child(0)]
            window = webview.create_window("Beacon iPerf3 fixture", html=app.render(), js_api=Offline(lab=True),
                                           width=960, height=740, hidden=True)
            webview.start(exercise, (window, path, picker, inspect, commands.Popen, errors),
                          gui="edgechromium" if WINDOWS else "cocoa")
        if errors:
            raise SystemExit(errors[0])
