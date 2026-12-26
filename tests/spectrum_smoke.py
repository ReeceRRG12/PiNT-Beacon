"""Exercise the bundled production page with all active measurement APIs denied."""
import base64
from contextlib import nullcontext
import json
from math import log10
from pathlib import Path
import re
import sys
import subprocess
import tempfile
import threading
import time
import traceback
from unittest.mock import patch
import uuid

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from test_spectrum_protocol import packet
from test_spectrum_usb import Cable


class Offline(app.Desktop):
    calls = []

    def preferences(self):
        if not self._training:
            return dict(lab=True, platform=sys.platform, updates=False)
        return dict(training=True, platform=sys.platform, updates=True, liveMap=True)

    def forbidden(self, *args):
        self.calls.append(args)
        raise AssertionError('Unexpected external action')

    scan = connection = permission = check_updates = iperf_run = iperf_review = speed = forbidden
    settings = download = speed_review = flow_control = forbidden


# One bin at -22.5 dB. Each long recording below has it in a single snapshot.
LOUD = bytes([20] * 30 + [210] + [20] * 225)


def average(quiet):
    """The mean power of that bin with 806 quiet snapshots, which is half a second at the rate one board sent."""
    return 10 * log10((10 ** -2.25 + 806 * 10 ** (quiet / 10)) / 807)


def long_recording(path):
    """20 s at the rate one board sent: quiet, ten busy seconds with half a second missing, then quiet."""
    fixture = Path(__file__).parent / 'fixtures' / 'spectrum' / 'usb-0.7.2.jsonl'
    header, *first = (json.loads(row) for row in fixture.read_text(encoding='utf-8').splitlines()[:3])
    lab = dict(origin='physical', runId='fixture', band='2.4', startedAt=header['startedAt'], start=0, end=20,
               offset=0, uncertainty=.004, notes=[], rows=[])
    rows, following = [{**header, 'version': 2, 'id': str(uuid.uuid4()), 'lab': lab}], 0
    for i in range(20 * 1612):
        index = 401 + i * 12406
        t = index / 2e7
        if 12 <= t < 12.5:
            continue
        codes = LOUD if i == 4030 else bytes([170 if 5 <= t < 15 else 60] * 256)
        rows.append(dict(type='gap', t=following / 2e7, dt=(index - following) / 2e7))
        rows.append(dict(type='frame', t=t, dt=256 / 2e7, wireSeq=i, power=base64.b64encode(codes).decode()))
        following = index + 256
    for seq, row in enumerate(rows[1:]):
        row['seq'] = seq
        if seq < 2:  # Later rows repeat these.
            row.update((key, first[seq][key]) for key in ('flags', 'reason', 'fftCount', 'wireFlags', 'gainMetadata',
                                                          'dropCount', 'discontinuity') if key in first[seq])
    rows.append(dict(type='end', duration=round(following / 2e7, 9), origin='physical', status='stopped', reason=''))
    path.write_bytes(''.join(json.dumps(row) + '\n' for row in rows).encode())
    return (401 + 4030 * 12406) / 2e7


class PacedCable(Cable):
    """Frames fall due by the clock at the rate one board sent them at 256 bins."""
    sent = 0

    def write(self, data):
        if data.startswith(b'SPEC '):
            self.start = time.monotonic()
        return super().write(data)

    @property
    def in_waiting(self):
        if self.streaming and not self.pending:
            due = int((time.monotonic() - self.start) * 1612)
            while self.sent < due and len(self.pending) < 16384:
                self.pending.extend(packet(self.sent, self.sent * 12406, span=256, count=1,
                                           power=LOUD if self.sent == 1612 else None))
                self.sent += 1
        return len(self.pending)


class TornWrite(app.traces.Store):
    """Let the normal writer persist the first 24 s, then stall inside a partial write."""
    stalled = threading.Event()

    def append(self, key, lines):
        rows = lines.splitlines(keepends=True)
        for i, row in enumerate(rows):
            if json.loads(row).get('seq') == 240:
                if i:
                    super().append(key, ''.join(rows[:i]))
                with self._path(key).open('ab', buffering=0) as stream:
                    stream.write(row.encode()[:32])
                    self.stalled.set()
                    threading.Event().wait(60)
                    raise TimeoutError('Parent did not terminate the recording fixture')
        return super().append(key, lines)


def crash_recovery(root):
    """Kill only our child web view while its journal has an incomplete final row."""
    with subprocess.Popen([sys.executable, __file__, '--interrupt', root]) as child:
        try:
            deadline = time.monotonic() + 90
            while not (root / 'ready').exists():
                if child.poll() is not None or time.monotonic() >= deadline:
                    raise AssertionError('Recording did not reach the interruption point')
                time.sleep(.05)
        finally:
            child.kill()
            child.wait(timeout=15)
        assert child.returncode != 0
    store = app.traces.Store(root / 'history')
    interrupted, neighbour = store.history()
    assert (interrupted['status'], interrupted['duration'], interrupted['origin']) == ('interrupted', 24, 'simulated')
    assert neighbour['status'] == 'stopped'
    path = store._path(interrupted['id'])
    original = path.read_bytes()
    complete = store.read(interrupted['id']).encode()
    assert original.startswith(complete) and len(original) - len(complete) == 32
    subprocess.run([sys.executable, __file__, '--recover', root], check=True, timeout=90)
    assert (root / 'fixture.spectrum').read_bytes() == complete
    assert path.read_bytes() == original
    assert store._path(neighbour['id']).read_bytes() == (root / 'neighbour.spectrum').read_bytes()
    assert store.history() == [interrupted, neighbour]
    print('Forced closure recovered 240 observations including 20 gaps, paused and labelled SIMULATED. '
          'Copy excluded the torn 32 bytes. Both History files are unchanged.')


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
        if not backend._training:
            # Access the simulated cable from a regular desktop session.
            check("page==='lab' && !interval")
            click('page:spectrum')
            check("page==='spectrum' && !!$('#rf-summary')?.textContent")

            def connect(enumerations):
                click('rf:usb')
                check("!!$('[data-action*=usbList]') && !SpectrumFiles.locked")
                assert backend.enumerations == enumerations
                click('rf:usbList')
                check("!!$('#usb-port') && !SpectrumFiles.locked")
                js("$('#usb-port').selectedIndex=1")
                click('rf:usbConnect')
                check("!!$('#usb-gain') && !SpectrumFiles.locked")

            def start(enumerations):
                connect(enumerations)
                click('rf:usbStart')

            def linked_run():
                """Time a Lab run with the receiver, leave part way through a question, then use its recording."""
                click('page:lab')
                click('labNew')
                click('labCreate')
                check("!dlg.open && labExperiment()?.schedule.length>0")
                click('save')
                check('saved && !dirty && !working && !dlg.open')
                js("Object.assign(labExperiment(),{warmup:0,duration:2});changed()")
                check('!dirty')
                click('page:spectrum')
                backend.fixture = PacedCable('paced')
                backend.fixture.replies['SPEC 0 1 1 0 2 256'] = 'SPEC 256 20000000 256 5180'
                connect(backend.enumerations)
                # Looking at History or pressing Save keeps the receiver and what was typed.
                damaged = backend._traces.root / (str(uuid.uuid4()) + '.spectrum')
                damaged.write_bytes(b'')
                js("$('#usb-location').value='Roof plant room'")
                js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}))")
                check("$('#toast').textContent.includes('Use History') && !SpectrumFiles.locked")
                click('rf:history')
                check('dlg.open && !SpectrumFiles.locked')
                text = js("[...$$('.lab-item')].find(row=>row.innerText.includes('Unavailable')).innerText")
                assert 'corrupt' in text and damaged.stem in text and 'GHz' not in text and '0.00 s' not in text, text
                click('close')
                assert js("[SpectrumUSB.connected,$('#usb-location').value]") == [True, 'Roof plant room']
                assert not backend.fixture.closed
                field('#usb-channel', 36)
                field('#usb-slot', 0)
                click('rf:usbStart')
                check('SpectrumUSB.active && RF.player?.source.duration>.3', 30)
                text = js("$('.rf-sides').innerText")
                for part in ('USB receiver', 'Uncalibrated', '0 invalid records', 'Lab timeline', 'Same host'):
                    assert part in text, text
                snapshot(window, 'linked')
                # Leaving asks first. The capture has to carry on for as long as the question is open.
                for answer in ("$('[data-action=\"rf:stay\"]').click()", 'dlg.close()'):
                    click('page:lab')
                    check("dlg.open && dlg.innerText.includes('stops the recording')")
                    shown = js('RF.player.source.duration')
                    check(f'RF.player.source.duration>{shown}+1')
                    js(answer)
                    check("!dlg.open && page==='spectrum' && SpectrumUSB.active && SpectrumFiles.active()")
                click('page:lab')
                check('dlg.open')
                click('rf:go')
                check("page==='lab' && !dlg.open && !SpectrumUSB.active && !SpectrumFiles.active() && !dirty")
                assert backend.fixture.closed
                recorded = backend._traces.history()[0]
                assert recorded['status'] == 'stopped' and recorded['duration'] > 2.3, recorded
                # The run's own timeline reads the same levels the strip shows.
                click('labTab:runs')
                check("labExperiment().runs[0].status==='completed' && !!$('.ft-spectrum button')")
                js("$('.ft-spectrum button').click()")
                check("$('.ft-spectrum button')?.innerText.includes('Show linked waterfall')")
                js("$('.ft-spectrum button').click()")
                check("!!$('.ft-rf')")
                js("""window.sweep=()=>{const canvas=$('.ft-rf'),track=canvas.closest('.ft-track'),box=canvas.getBoundingClientRect()
                  canvas.setPointerCapture=()=>{}
                  return Array.from({length:canvas.width},(_,i)=>{
                    for (const type of ['pointerdown','pointerup']) canvas['on'+type]({button:0,pointerId:1,clientX:box.left+(i+.5)*box.width/canvas.width})
                    return track.querySelector('.ft-values').textContent})}""")
                readings = js('sweep()')
                blank = [text for text in readings if text == 'No RF sample']
                assert len(blank) < len(readings) * .03, (len(blank), len(readings), readings[:3])
                peaks = [re.fullmatch(r'Peak (-[\d.]+) dB relative at ([\d.]+) MHz( · highest of (\d+) snapshots)?', text)
                         for text in readings if text != 'No RF sample']
                assert all(peaks) and '-22.5' in {match[1] for match in peaks}, readings[:3]
                assert max(int(match[4] or 1) for match in peaks) > 3, readings[:3]
                snapshot(window, 'linked-timeline')
                # Timed readings show beside the recording, and a note made days later doesn't stop it opening.
                js("""(()=>{const run=labExperiment().runs[0],at=s=>new Date(Date.parse(run.startedAt)+s*1000).toISOString()
                  run.samples=[.5,1,1.5].map((t,i)=>({clientId:run.config.clients[0].id,metric:'latency',unit:'ms',value:5+i,
                    time:at(t),start:null,end:null,source:'ping'}))
                  run.notes.push({time:at(49*3600),text:'Report sent'});changed()})()""")
                check('!dirty && !working')
                click('page:spectrum')
                click('rf:history')
                check('dlg.open && !SpectrumFiles.locked')
                click('rf:read0')
                check("RF.player.source.meta?.origin==='physical' && !dlg.open && !SpectrumFiles.locked")
                text = js("$('.rf-sides').textContent")
                for part in ('Recorded · stopped', 'User stopped capture · 0 invalid records', 'Roof plant room', 'Lab timeline'):
                    assert part in text, text
                seek(1.25)
                text = js("$('#rf-metrics').innerText")
                assert re.search(r'– / 6 ms at (0\.9\d|1) s / –', text), text
                snapshot(window, 'linked-replay')
                click('rf:reference')
                check("RF.player.source.origin==='simulated'")

            assert not backend.enumerations
            start(0)
            check("SpectrumUSB.active && RF.player?.analyser.current?.seq===2 && !$('#rf-seek')", 30)
            check("$('#rf-origin').textContent.includes('Physical')")
            click('rf:stop')
            check("!SpectrumUSB.active && !SpectrumFiles.locked")
            click('rf:recent')
            check("RF.player.source.meta?.origin==='physical' && !RF.player.playing && !SpectrumFiles.locked")
            check("$('#rf-origin').textContent.includes('Recorded') && !$('#rf-origin').textContent.includes('SIMULATED')")
            check("RF.player.source.records.length===3 && RF.player.source.records[1].type==='gap'")
            assert backend.fixture.closed
            check("RF.player.source.meta.version===2 && $('#rf-limit').max==='32' && $('#rf-limit').value==='16'")
            # A recording made by 0.7.2 and the same samples in compact rows must look the same.
            target, pictures = backend._traces.root.parent / 'fixture.spectrum', []
            old = (Path(__file__).parent / 'fixtures' / 'spectrum' / 'usb-0.7.2.jsonl').read_text(encoding='utf-8')
            for version, text in ((1, lambda: old), (2, lambda: js('window.compactText'))):
                target.write_text(text(), encoding='utf-8')
                js("RF.action('open')")
                check(f"RF.player.source.meta?.version==={version} && RF.player.source.records.length===10 && !SpectrumFiles.locked")
                check("!RF.player.playing && RF.player.elapsed===0 && !SpectrumFiles.active()")
                check("$('#rf-origin').textContent==='Recorded · Physical USB'")
                seek('RF.player.source.duration')
                check("$('#rf-summary').textContent.includes('Missing 0.004 of 0.004 s') && $('#rf-status').textContent.includes('Stream resynchronised')")
                pictures.append(js("[$('#rf-plot').toDataURL(),$('#rf-summary').textContent,$('.rf-lesson').innerText]"))
                if version == 1:
                    js('''(()=>{const s=RF.player.source;let rows=''
                      const w=new SpectrumTrace.Writer({...s.meta,version:2},1,text=>{rows+=text})
                      s.records.forEach(e=>w.write(e))
                      w.finish(s.result,s.reason).then(()=>{window.compactText=w.head+rows})})()''')
                    check('!!window.compactText')
            assert pictures[0] == pictures[1] and len(pictures[0][0]) > 10000

            # The first and last points of the waterfall in a colour, in page pixels.
            js('''window.locate=test=>{const c=$('#rf-plot'),box=c.getBoundingClientRect(),top=Math.round(c.height*.54),found=[]
              const px=c.getContext('2d').getImageData(0,top,c.width,Math.round(c.height*.91)-top).data
              for (let i=0;i<px.length;i+=4) if (test(...px.subarray(i,i+3))) found.push(i/4)
              return found.length && [found[0],found.at(-1)].map(n=>[box.left+(n%c.width+.5)*box.width/c.width,
                box.top+(top+Math.floor(n/c.width)+.5)*box.height/c.height])}
              // The status, average and readout vary in length. The plot must not move under the pointer, at this width or
              // that of a 1150 pixel window, where the average has least room.
              window.steady=words=>['','1045px'].every(width=>{
                $('.rf').style.width=width
                const place=()=>$('#rf-plot').getBoundingClientRect().top+scrollY+' '+$('.rf-graph').offsetHeight
                $('#rf-status').textContent='Paused';$('#rf-mean').textContent='Average · 0 snapshots';const before=place()
                $('#rf-status').textContent+=' · longer'.repeat(words);$('#rf-cursor').textContent+=' · longer'.repeat(40)
                $('#rf-mean').textContent='Average · 1613 snapshots over 0.99 s'
                const after=place();$('.rf').style.width='';return after===before});0''')
            loud = '(r,g,b)=>r>235 && g<165 && b<130'

            def whole(tone, bin, quiet):
                """All of a recording shows as it opens, paused. Go to its one loud snapshot as a user would."""
                check("!RF.player.playing && RF.player.elapsed===0 && !SpectrumUSB.active && !SpectrumFiles.active()")
                check("$('#rf-merged').textContent.startsWith('Waterfall · whole recording, highest level in each 0.')")
                assert backend.fixture.closed
                (x, y), _ = js(f'locate({loud})')
                js(f"$('#rf-plot').dispatchEvent(new MouseEvent('click',{{clientX:{x},clientY:{y},bubbles:true}}))")
                check(f"RF.player.elapsed==={tone!r} && RF.player.analyser.current.t==={tone!r} && !RF.player.playing")
                check("$('#rf-cursor').textContent.includes('-22.5 dB relative · bin ')")
                assert js('steady(8)')
                # Playback nearly always stops between snapshots. The chart keeps the last one and gives its own time.
                seek(tone + .0003)
                check("RF.player.analyser.current.type==='gap'")
                mhz = 2427 + bin * 20 / 256
                check(f"$('#rf-cursor').textContent==='{tone:.3g} s · {mhz} MHz · -22.5 dB relative · bin {bin} · held -22.5'")
                check(f"$('#rf-summary').textContent.startsWith('Peak -22.5 dB relative at {mhz:.3f} MHz')")
                check("!$('#rf-status').textContent.includes('No samples') && $('#rf-status').textContent.includes('Mean detector')")
                check("$('#rf-mean').textContent==='Average · 807 snapshots over 0.5 s'")
                assert abs(js(f'RF.player.analyser.average[{bin}]') - average(quiet)) < 1e-9
                return y

            tone = long_recording(target)
            js("RF.action('open')")
            check("RF.player.source.records.length>60000 && !SpectrumFiles.locked", 30)
            (_, first), (_, last) = js('locate((r,g,b)=>r>190 && r<220 && g>215 && b<140)')
            y = whole(tone, 30, -97.5)
            assert abs((first - y) / (last - y) - (5 - tone) / (15 - tone)) < .02, (y, first, last)
            check("$('#rf-summary').textContent.includes('Missing 19.596 of 19.998 s · longest gap 0.501 s at 12 s')")
            check("$('#rf-cue').textContent==='2.50 s · Measurement'")
            # Half a second is missing from 12 s, so nothing carries across it.
            seek(12.25)
            check("$('#rf-mean').textContent==='Average · 0 snapshots' && $('#rf-cursor').textContent.includes('No sample')")
            check("$('#rf-cue').textContent.endsWith('No RF sample') && $('#rf-status').textContent.includes('No samples between')")
            seek(12.55)
            check("$('#rf-mean').textContent==='Average · 81 snapshots over 0.05 s'")
            seek(14)
            check("[...$('#rf-average').options].map(o=>o.text).join()==='0.1 s,0.5 s,1 s'")
            for seconds, count in ((.1, 162), (1, 1613)):
                field('#rf-average', seconds)
                check(f"$('#rf-mean').textContent==='Average · {count} snapshots over {seconds} s'")
            click('rf:display')
            check("$('#rf-mean').textContent==='Average · 807 snapshots over 0.5 s' && $('#rf-average').value==='0.5'")
            click('rf:exportTrace')
            check("dlg.open && !SpectrumFiles.locked")
            click('rf:html')
            check('!dlg.open && !SpectrumFiles.locked')
            report = target.with_suffix('.html').read_text(encoding='utf-8')
            assert 'grouped by second' in report and report.count('<tr><td>') == 20
            linked_run()
            # Windows runs a minimised page's timers about once a second, so reading must not wait for one.
            backend.fixture = PacedCable('paced')
            reads, read = [], backend._usb.read
            backend._usb.read = lambda ticket: reads.append(time.monotonic()) or read(ticket)
            full = '--full' in sys.argv
            if full:  # This window is hidden, so the system really does slow it down.
                field('#rf-limit', 32)
            else:
                js('''(()=>{const set=window.setTimeout;window.setTimeout=(run,ms=0,...args)=>set(run,ms+3000,...args)})()''')
            # Point at the loud snapshot and just above it during the capture. The page does this as it repaints,
            # because asking it from here could keep it awake.
            js('''(()=>{const {draw}=SpectrumPlot
              SpectrumPlot.draw=(...args)=>{
                draw(...args)
                const found=!window.live && SpectrumUSB.active && locate(%s)
                if (!found) return
                const [[x,y]]=found, move=(type,clientY)=>{
                  $('#rf-plot').dispatchEvent(new PointerEvent(type,{clientX:x,clientY,bubbles:true}))
                  return $('#rf-cursor').textContent
                }
                // A slow first repaint may have dropped early rows from the bounded history.
                // Check those rows too, then sample below the tone to keep five numeric checks.
                const oldest=RF.player.analyser.history[0].t
                const readings=[0,1,2,3,4].map(up=>move('pointermove',y-up))
                const expired=readings.filter(text=>text.includes('No longer shown')).length
                for (let down=1;down<=expired;down++) readings.push(move('pointermove',y+down))
                window.live={mean:$('#rf-mean').textContent,average:RF.player.analyser.average[158],newest:RF.player.analyser.newest.t,
                  oldest,readings,now:move('pointerleave',y),steady:steady(16)}
                draw(...args)
              }})()''' % loud)
            start(backend.enumerations)
            check('SpectrumUSB.active')
            if full:
                assert js('document.hidden')
                time.sleep(40)  # Polling the page could keep it awake.
                check('!SpectrumUSB.active', 30)
            check('!SpectrumUSB.active || RF.player.source.duration>4', 30)
            js('''$('[data-action="rf:stop"]')?.click()''')
            check("!SpectrumUSB.active && !SpectrumFiles.locked")
            row = backend._traces.history()[0]
            assert row['status'] == ('limit' if full else 'stopped') and row['duration'] > (40 if full else 4), row
            wait = max(b - a for a, b in zip(reads, reads[1:]))
            assert wait < 2, f'Reading waited {wait:.1f} s for a page timer'
            live = js('window.live')
            assert live['steady'] and ' to ' not in live['now'], live
            # On a busy machine, the loud snapshot can leave the average before the page first draws it.
            expected = average(-117.5) if live['newest'] - 1612 * 12406 / 2e7 < .5 else -117.5
            assert live['mean'] == 'Average · 807 snapshots over 0.5 s' and abs(live['average'] - expected) < 1e-9, live
            measured = 0
            for i, text in enumerate(live['readings']):
                gone = re.fullmatch(r'([\d.]+) to ([\d.]+) s · [\d.]+ MHz · No longer shown · bin 15[78]', text)
                if gone:
                    # The cursor rounds seconds to three decimal places. The tone and
                    # replacement rows must always have real readings.
                    assert 0 < i < 5 and float(gone[1]) < float(gone[2]) <= live['oldest'] + .0005, live
                    continue
                measured += 1
                reading = re.fullmatch(r'([\d.]+) to ([\d.]+) s · ([\d.]+ MHz) · highest (-[\d.]+) dB relative of (\d+) snapshots · bin (\d+)', text)
                # A pixel can hold two bins on a sharp screen. Away from the loud snapshot they are equal, and the first is named.
                assert reading and (reading.group(3, 4, 6) == ('2439.34375 MHz', '-22.5', '158') if i == 0
                                    else reading[4] in ('-22.5', '-117.5') and reading[6] in ('157', '158')), live
                assert float(reading[1]) >= live['oldest'] - .0005, live
                assert abs((float(reading[2]) - float(reading[1])) * 1612 - int(reading[5])) < 5, live
            assert measured == 5, live
            click('rf:recent')
            check("RF.player.source.meta?.origin==='physical' && !SpectrumFiles.locked", 30)
            whole(1612 * 12406 / 2e7, 158, -117.5)
            click('rf:reference')
            check("RF.player.source.origin==='simulated' && !$('#rf-loop').checked")
            check("$('#rf-mean').textContent==='Average · 4' && $('#rf-average').value==='4'")
            # Another workspace starts afresh. This recording belongs to the last one.
            click('rf:history')
            check('dlg.open && !SpectrumFiles.locked')
            click('rf:read0')
            check("RF.player.source.meta?.origin==='physical' && !SpectrumFiles.locked", 30)
            click('page:map')
            check("page==='map' && !dirty")
            click('project')
            click('demo')
            check("isDemo() && page==='map'")
            click('page:spectrum')
            check("RF.player?.source.origin==='simulated' && !$('.rf-sides').innerText.includes('Lab timeline')")
            assert not backend.calls
            print('Normal Lab launch and USB fixture workflow passed.', f"Recorded {row['duration']:.1f} s in a hidden window.")
            return
        check("page==='spectrum' && interval===0 && !!$('#rf-summary')?.textContent")
        check("$('#rf-origin').innerText==='SIMULATED • TRAINING'")
        check("!$('[data-action=\"rf:usb\"]')")
        js("RF.action('usbList')")
        click('page:survey')
        check("page==='survey' && !pollTimer && $('#link').textContent.includes('Training is offline')")
        click('capture')
        check("!dlg.open")
        click('settings')
        check("dlg.open && !$('[data-action=permission]') && !$('[data-action=updates]')")
        click('close')
        click('page:map')
        field('#auto', 15)
        click('scan')
        check("!interval && !dlg.open && !doc.scans.length")
        click('page:spectrum')
        check("page==='spectrum' && !!$('#rf-summary')?.textContent")
        assert not backend.calls and not backend.enumerations
        if '--interrupt' in sys.argv:
            # Preserve a real earlier recording alongside the one being interrupted.
            click('rf:record')
            check('SpectrumFiles.active() && RF.player.playing && !SpectrumFiles.locked')
            js('RF.player.advance(1)')
            click('rf:stop')
            check('!SpectrumFiles.active() && !SpectrumFiles.locked')
            store = backend._traces
            neighbour, = store.history()
            store.save(neighbour['id'], store.root.parent / 'neighbour.spectrum')
            click('rf:record')
            check('SpectrumFiles.active() && RF.player.playing && !SpectrumFiles.locked')
            js('RF.player.advance(25)')
            assert store.stalled.wait(45)
            assert not backend.calls and not backend.enumerations
            (store.root.parent / 'ready').touch()
            threading.Event().wait(60)
            raise AssertionError('Expected forced closure')
        if '--recover' in sys.argv:
            click('rf:history')
            check("dlg.open && dlg.innerText.includes('interrupted') && !SpectrumFiles.locked")
            click('rf:read0')
            check("RF.player.source.result==='interrupted' && !dlg.open && !SpectrumFiles.locked")
            check("!RF.player.playing && RF.player.elapsed===0 && !SpectrumFiles.active() && !interval")
            check("$('#rf-origin').textContent==='SIMULATED • TRAINING · Recorded'")
            check("RF.player.source.duration===24 && JSON.stringify(RF.player.source.records)==="
                  "JSON.stringify(new Spectrum.Simulator().events(23.9))")
            seek(24)
            check("RF.player.analyser.peak[160]===-40 && RF.player.analyser.peak[96]===-45 && "
                  "RF.player.analyser.history.filter(e=>e.type==='gap').length===20")
            click('rf:history')
            check("dlg.open && !SpectrumFiles.locked")
            click('rf:copy0')
            check("!dlg.open && !SpectrumFiles.locked")
            assert not backend.calls and not backend.enumerations
            return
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
        # WebKit loses a click on Pause if a repaint replaces its text while it is pressed.
        assert js("""(()=>{const play=$('[data-action="rf:play"]'),word=play.firstChild
          RF.paint();return [play.textContent,play.firstChild===word]})()""")==['Pause',True]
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
        check("$('#rf-merged').textContent.startsWith('Waterfall · highest level in each 0.')")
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
        # A recording that ends by itself takes the question about stopping it away.
        click('page:map')
        check("dlg.open && dlg.innerText.includes('stops the recording')")
        js('RF.player.advance(30);RF.paint()')
        check('!SpectrumFiles.active() && !SpectrumFiles.locked', 75)
        check("!dlg.open && page==='spectrum' && $('#toast').textContent.includes('saved in local History')")
        click('rf:save')
        check('!SpectrumFiles.locked')
        click('rf:history')
        check("dlg.open && dlg.innerText.includes('SIMULATED') && dlg.innerText.includes('complete')")
        click('rf:open')
        check("RF.player.source.meta?.origin==='simulated' && !RF.player.playing && !dlg.open")
        check("!$('#rf-merged').textContent.includes('whole')")  # A lesson does not show what comes next.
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
        click('rf:reference')
        check("RF.player.source.origin==='simulated'")
        # The survey conflict banner stays in the document while hidden.
        # No recording save action or visible survey save may be available here.
        check("""$$('[data-action*=save]').every(button =>
            button.matches('#save-conflict[hidden] [data-action=saveas]') &&
            !button.getClientRects().length) && !$('#rf-loop').checked""")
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
        click('page:lab')
        check("!$('#fs-address') && !!$('[data-action=flowTraining]')")
        click('flowTraining')
        check("!!$('.ft-rf') && labExperiment().simulated && labExperiment().runs.length===5")
        check("!$('#fc-panel') && !$('#ip-review') && !labActive && !dirty && !working")
        assert not backend.calls and not backend.enumerations
        print('Offline Training, navigation, spectrum and four-station Flow workflows passed.')
    except Exception:
        failures.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == '__main__':
    # Child processes share the parent's disposable fixture. A killed child cannot clean up.
    child_mode = len(sys.argv) > 1 and sys.argv[1] in ('--record', '--reopen', '--interrupt', '--recover')
    folder = nullcontext(sys.argv[2]) if child_mode else tempfile.TemporaryDirectory()
    with folder as root:
        if '--crash-recovery' in sys.argv:
            crash_recovery(Path(root))
            raise SystemExit(0)
        if '--round-trip' in sys.argv:
            for flag in ('--record', '--reopen'):
                subprocess.run([sys.executable, __file__, flag, root,
                                *(v for v in sys.argv if v in ('--snapshots', '--realtime'))], check=True, timeout=120)
            raise SystemExit(0)
        if '--usb' not in sys.argv and (not child_mode or '--record' in sys.argv):
            subprocess.run([sys.executable, __file__, '--usb'], check=True, timeout=90)
        backend, failures = Offline(training='--usb' not in sys.argv), []
        backend.enumerations = 0
        backend.fixture = Cable()

        def enumerate_fixture():
            backend.enumerations += 1
            return {'mock': 'receiver-01'}

        backend._usb = app.spectrum_usb.Receiver(enumerate_fixture, lambda path: backend.fixture, 60)
        store_type = TornWrite if '--interrupt' in sys.argv else app.traces.Store
        backend._traces = store_type(Path(root) / 'history')
        with patch.object(app, 'pick', lambda title, extensions, name=None: Path(root) / ('fixture.' + extensions[0])), \
                patch.object(app, 'collector', side_effect=AssertionError):
            window = webview.create_window('Spectrum fixture', html=app.render(), js_api=backend,
                                           width=1260, height=940, hidden='--realtime' not in sys.argv)
            webview.start(exercise, (window, backend, failures))
        if failures:
            raise SystemExit(failures[0])
