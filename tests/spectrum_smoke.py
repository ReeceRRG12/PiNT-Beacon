"""Exercise the bundled production page with all active measurement APIs denied."""
from pathlib import Path
import sys
import subprocess
import tempfile
import threading
import time
import traceback
from unittest.mock import patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from test_spectrum_usb import Cable


class Offline(app.Desktop):
    calls = []

    def preferences(self):
        return dict(training=True, platform=sys.platform, updates=True, liveMap=True)

    def forbidden(self, *args):
        self.calls.append(args)
        raise AssertionError('Unexpected external action')

    scan = connection = permission = check_updates = iperf_run = iperf_review = speed = forbidden


def snapshot(window, name):
    if sys.platform != 'darwin' or '--snapshots' not in sys.argv:
        return
    from AppKit import NSBitmapImageRep, NSBitmapImageFileTypePNG
    from PyObjCTools import AppHelper
    from webview.platforms.cocoa import BrowserView
    output = app.UI.parent / 'build' / 'spectrum' / (name + '.png')
    output.parent.mkdir(exist_ok=True, parents=True)
    done = threading.Event()

    def capture():
        def save(image, error):
            if image:
                rep = NSBitmapImageRep.imageRepWithData_(image.TIFFRepresentation())
                data = rep.representationUsingType_properties_(NSBitmapImageFileTypePNG, {})
                output.write_bytes(bytes(data))
                done.set()
        BrowserView.instances[window.uid].webview.takeSnapshotWithConfiguration_completionHandler_(None, save)
    time.sleep(.2)
    AppHelper.callAfter(capture)
    assert done.wait(6), name


def exercise(window, backend, failures):
    js = window.evaluate_js

    def check(condition, timeout=15):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            if js(condition):
                return
            time.sleep(.06)
        raise AssertionError((condition, js('document.body.innerText.slice(-1400)')))

    def click(action):
        js(f"""$('[data-action="{action}"]').click()""")

    def field(selector, value, event='change'):
        js(f"""$('{selector}').value='{value}';$('{selector}').dispatchEvent(new Event('{event}',{{bubbles:true}}))""")

    def seek(t):
        js(f'RF.player.seek({t});RF.paint()')

    try:
        assert window.events.loaded.wait(45)
        check("page==='spectrum' && interval===0 && !!$('#rf-summary')?.textContent")
        check("$('#rf-origin').innerText==='SIMULATED • TRAINING'")
        if '--reopen' in sys.argv:
            click('rf:open')
            check("RF.player.source.meta?.origin==='simulated' && !RF.player.playing && !SpectrumFiles.locked")
            for speed in (.25, 1, 4):
                field('#rf-speed', speed)
                js(f'RF.player.play();RF.player.advance({30/speed});RF.paint()')
                check("RF.player.elapsed===30 && RF.player.analyser.history.length===300 && RF.player.analyser.peak[160]===-40")
            assert not backend.calls and not backend.enumerations
            print('Fresh process reopened the recording paused and reproduced all three speeds.')
            return
        if '--realtime' in sys.argv and '--record' in sys.argv:
            click('rf:record')
            check('SpectrumFiles.active() && RF.player.playing')
            start = time.monotonic()
            check('!SpectrumFiles.active() && !SpectrumFiles.locked', 90)
            print('Reference, 1x through recording flush, seconds', round(time.monotonic()-start, 2))
            check('RF.player.elapsed===30 && RF.player.analyser.history.length===300')
            click('rf:save')
            check('!SpectrumFiles.locked')
            assert not backend.calls and not backend.enumerations
            return
        click('rf:play')
        check('RF.player.elapsed>0.2')
        click('rf:play')
        t = js('RF.player.elapsed')
        time.sleep(.3)
        assert js('RF.player.elapsed') == t
        seek(8)
        check("$('#rf-summary').textContent.includes('-40.0 dBFS at 2439.5 MHz')")
        js("""const c=$('#rf-plot');c.focus();for(let i=0;i<5;i++) c.dispatchEvent(
            new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:i<3}))""")
        check("$('#rf-cursor').textContent.includes('bin 160')")
        seek(13)
        check("$('#rf-cursor').textContent.includes('-55.0 dBFS · bin 160 · held -40.0')")
        snapshot(window, 'reference')
        seek(16)
        check("$('#rf-summary').textContent.includes('-45.0 dBFS at 2434.5 MHz')")
        seek(21.8)
        check("$('#rf-cursor').textContent.includes('No sample')")
        snapshot(window, 'gap')
        seek(30)
        check("$('#rf-summary').textContent.includes('Missing 2 s') && RF.player.analyser.history.length===300")
        check('Math.max(...RF.player.analyser.current.values)<-75 && RF.player.analyser.peak[160]===-40')
        click('rf:clear')
        check('!RF.player.analyser.peak')
        click('rf:restart')
        check('RF.player.elapsed===0')
        for i in range(10):
            field('#rf-lesson', i)
            js('RF.player.play();RF.player.advance(30);RF.paint()')
            check("!$('#rf-debrief').hidden && $('#rf-cue').textContent.includes(RF.player.source.scene.cues.at(-1)[1])")
        click('rf:blind')
        check("!SpectrumLessons.some(s=>$('#page').innerHTML.includes(s.name)) && !$('#rf-cue')")
        seek(18)
        snapshot(window, 'blind')
        field('#rf-next', 'Check counters during a repeat')
        click('rf:submit')
        check("$('#rf-debrief').innerText.includes('Good restraint')")
        click('rf:sandbox')
        seek(5)
        field('#rf-amplitude', -15)
        check('RF.player.analyser.current.values[160]===-55')
        click('rf:fault')
        check("RF.player.analyser.current.type==='gap'")
        click('rf:reset')
        check('!RF.player.elapsed && !RF.player.source.generator.changes.length')
        click('rf:reference')
        field('#rf-seek', 20.9, 'input')
        click('rf:step')
        check("RF.player.elapsed===21 && RF.player.analyser.average===null")
        field('#rf-seek', 3, 'input')
        check("Math.max(...RF.player.analyser.peak)<-75 && $('#rf-cue').innerText.startsWith('0 s')")
        field('#rf-speed', 4)
        js("$('#rf-loop').click();RF.player.play();RF.player.advance(7);RF.paint()")
        check('RF.player.elapsed===1 && RF.player.analyser.history.length===11')
        click('rf:restart')
        for _ in range(4):
            click('rf:play')
            click('page:map')
            check("!RF.player.playing && !$('#rf-plot') && !interval")
            click('page:spectrum')
        check("document.activeElement.dataset.action==='rf:play'")
        click('rf:record')
        check('SpectrumFiles.active() && RF.player.playing')
        js('RF.player.advance(30);RF.paint()')
        check('!SpectrumFiles.active() && !SpectrumFiles.locked', 75)
        click('rf:save')
        check('!SpectrumFiles.locked')
        click('rf:history')
        check("dlg.open && dlg.innerText.includes('SIMULATED') && dlg.innerText.includes('complete')")
        click('rf:open')
        check("RF.player.source.meta?.origin==='simulated' && !RF.player.playing && !dlg.open")
        seek(30)
        check('RF.player.analyser.peak[160]===-40 && RF.player.analyser.history.length===300')
        for kind in ('html', 'csv'):
            click('rf:exportTrace')
            check("dlg.open && !SpectrumFiles.locked")
            click('rf:' + kind)
            check('!dlg.open && !SpectrumFiles.locked')
            contents = (backend._traces.root.parent / ('fixture.' + kind)).read_text()
            assert 'SIMULATED' in contents and 'virtual-01' not in contents and 'dBFS' in contents
            if kind == 'csv':
                assert len(contents.splitlines()) == 301
                assert all('SIMULATED' in row for row in contents.splitlines()[1:])
        click('rf:wlan')
        field('#rf-condition', 2)
        seek(19.4)
        check("$('#rf-cue').textContent.includes('No RF sample') && $('#rf-metrics').innerText.includes('114 Mbps')")
        field('#rf-ofdma', 'unknown')
        check("$('#rf-answer').innerText.includes('Correct')")
        snapshot(window, 'wlan')
        field('#rf-condition', 3)
        js("$('#rf-retuned').click()")
        check("RF.player.source.config.channel===44")
        field('#rf-band', '2.4')
        check("RF.player.source.config.channel===11")
        assert not backend.calls, backend.calls
        assert not backend.enumerations
        click('rf:usb')
        check("!!$('[data-action*=usbList]') && !SpectrumFiles.locked")
        assert not backend.enumerations
        click('rf:usbList')
        check("!!$('#usb-port') && !SpectrumFiles.locked")
        js("$('#usb-port').selectedIndex=1")
        click('rf:usbConnect')
        check("!!$('#usb-gain') && !SpectrumFiles.locked")
        click('rf:usbStart')
        check("SpectrumUSB.active && RF.player?.analyser.current?.seq===2 && !$('#rf-seek')", 30)
        check("$('#rf-origin').textContent.includes('Physical')")
        click('rf:stop')
        check("!SpectrumUSB.active && !SpectrumFiles.locked")
        click('rf:recent')
        check("RF.player.source.meta?.origin==='physical' && !RF.player.playing && !SpectrumFiles.locked")
        check("$('#rf-origin').textContent.includes('Recorded') && !$('#rf-origin').textContent.includes('SIMULATED')")
        check("RF.player.source.records.length===3 && RF.player.source.records[1].type==='gap'")
        assert backend.fixture.closed
        click('rf:reference')
        check("RF.player.source.origin==='simulated'")
        check("!$('[data-action*=save]') && !$('#rf-loop').checked")
        copy_path = backend._traces.root.parent / 'fixture.spectrum'
        original_copy = copy_path.read_bytes()
        js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}))")
        check("!SpectrumFiles.locked")
        assert copy_path.read_bytes() == original_copy
        seek(30)
        print('Web view paint times in ms, 60 draws', js("""(()=>{
          const samples=[]
          for(let i=0;i<60;i++){const t=performance.now();RF.paint();samples.push(performance.now()-t)}
          samples.sort((a,b)=>a-b)
          return [samples[30],samples[56],samples[59]]
        })()"""))
        js("document.documentElement.dataset.theme='daylight'; RF.paint()")
        time.sleep(.4)
        snapshot(window, 'daylight')
        window.resize(510, 760)
        check("innerWidth<610 && document.documentElement.scrollWidth<=innerWidth")
        js("RF.paint()")
        snapshot(window, 'narrow')
        click('rf:blind')
        check("document.documentElement.scrollWidth<=innerWidth && $('#rf-plot').getAttribute('aria-label').includes('Escape')")
        click('page:map')
        click('project')
        click('demo')
        check("isDemo() && page==='map' && !!$('#chart path')")
        check("doc.spectrum===undefined")
        click('page:spectrum')
        click('rf:reference')  # Exit the blind challenge before showing file metadata.
        click('rf:open')
        check("RF.player.source.meta?.origin==='simulated' && !SpectrumFiles.locked")
        click('rf:link')
        check("saved && !dirty && !SpectrumFiles.locked && doc.spectrum?.links[0].origin==='simulated'")
        assert js("$('#rf-origin').innerText.includes('SIMULATED')")
        (backend._traces.root / (js('doc.spectrum.links[0].id') + '.spectrum')).rename(
            backend._traces.root.parent / 'archived.spectrum')
        click('rf:history')
        check("dlg.open && dlg.innerText.includes('unavailable here') && !SpectrumFiles.locked")
        click('close')
        click('page:map')
        check("!!$('#chart path') && isDemo() && !interval")
        assert not backend.calls
        print('Offline production spectrum and USB fixture workflows passed.')
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as root:
        if '--round-trip' in sys.argv:
            for flag in ('--record', '--reopen'):
                subprocess.run([sys.executable, __file__, flag, root,
                                *(v for v in sys.argv if v in ('--snapshots', '--realtime'))], check=True, timeout=120)
            raise SystemExit(0)
        if '--record' in sys.argv or '--reopen' in sys.argv:
            root = sys.argv[2]
        backend, failures = Offline(), []
        backend.enumerations = 0
        backend.fixture = Cable()

        def enumerate_fixture():
            backend.enumerations += 1
            return {'mock': 'receiver-01'}

        backend._usb = app.spectrum_usb.Receiver(enumerate_fixture, lambda path: backend.fixture, 60)
        backend._traces = app.traces.Store(Path(root) / 'history')
        with patch.object(app, 'pick', lambda title, extensions, name=None: Path(root) / ('fixture.' + extensions[0])), \
                patch.object(app, 'collector', side_effect=AssertionError):
            window = webview.create_window('Spectrum fixture', html=app.render(), js_api=backend,
                                           width=1260, height=940, hidden='--realtime' not in sys.argv)
            webview.start(exercise, (window, backend, failures))
        if failures:
            raise SystemExit(failures[0])
