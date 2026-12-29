"""Verify the default startup, timer and settings on a synthetic desktop radio."""
from pathlib import Path
import sys
import tempfile
import time
import traceback
from unittest.mock import patch

import webview

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import Desktop, render
from beacon import identity, updates


class RadioFixture(Desktop):
    def __init__(self):
        super().__init__()
        self._started = []

    def permission(self):
        return {"permission": "authorised"}

    def connection(self, sampling=False):
        return dict(ssid="Fixture", bssid="02:00:00:00:00:01", status="connected",
                    band="2.4", channel=1, width=20, frequency=2412, rssi=-56)

    def scan(self):
        self._started.append(time.monotonic())
        one = self.connection()
        two = dict(one, bssid="02:00:00:00:00:02", rssi=-80, freshness="cached")
        three = dict(one, bssid="02:00:00:00:00:03", band="5", channel=36, frequency=5180)
        body = b'\x00\x13\x92\x03<img data-test="ap"> & <b>Lab</b>'
        two["ie_hex"] = (bytes((221, len(body))) + body).hex()
        two["ap_identity"] = identity.from_radio(two)
        return {"time": "2026-12-18T12:00:00Z", "radios": [one, two, three]}


def exercise(window, backend, errors):
    js = window.evaluate_js

    def check(condition, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if js(condition):
                return
            time.sleep(.15)
        raise AssertionError(condition)

    def choose(selector, value):
        js(f"""document.querySelector('{selector}').value='{value}';
               document.querySelector('{selector}').dispatchEvent(new Event('change',{{bubbles:true}}))""")

    try:
        assert window.events.loaded.wait(90)
        check("doc?.scans.length===1 && !working")
        check("!isDemo() && page==='map' && band==='2.4' && $('#auto').value==='15'")
        js("$('#search').value='fixture'; $('#search').dispatchEvent(new Event('input',{bubbles:true}))")
        check("doc.scans.length===2 && !refreshing", 24)
        gap = backend._started[1] - backend._started[0]
        assert 13 <= gap <= 20, gap
        check("$('#search').value==='fixture' && radios().length===2")
        # Windows listed the second radio without hearing it in either scan.
        check("[...$$('#beacons tbody tr')].map(r=>r.innerText.includes('older')).join()==='false,true'")
        check("$$('#chart g[data-radio]').length===2 && $('#chart g[opacity]').textContent.includes('Not heard in this scan')")
        js("perform('radio:1')")
        check("dlg.open && dlg.innerText.includes('Windows returned an earlier reading')")
        check("$('.ap-details').innerText.includes('<b>Lab</b>') && !document.querySelector('[data-test=ap]')")
        check("$('#chart').textContent.includes('<img data-test=') && !JSON.stringify(doc).includes('ap_identity')")
        js("dlg.close(); perform('page:review')")
        check("$('#page').innerText.includes('Unseen') && !$('#page').innerText.includes('-80')")
        js("perform('review:compare')")
        check("$$('#page tbody tr').length===2 && $('#page').innerText.includes('2 older entries not heard during the scans left out.')")
        js("perform('page:map')")
        check("page==='map' && !!$('#chart g[data-radio]')")
        js("document.querySelector('[data-action=settings]').click()")
        check("dlg.open && !mayRefresh()")
        for theme in ("dusk", "daylight", "midnight", "daylight"):
            js(f"""document.querySelector('button[data-theme="{theme}"]').click()""")
            check(f"document.documentElement.dataset.theme==='{theme}'")
            check("getComputedStyle(document.querySelector('#chart g[data-radio] path')).stroke !== 'none'")
        choose('#default-duration', '30')
        choose('#min-signal', '-67')
        check("radios().length===1 && scan().radios.length===3")
        choose('#preferred-band', '5')
        check("band==='5' && duration===30")
        js("document.querySelector('dialog footer .primary').click()")
        check("!dlg.open")
        js("window.persisted=false; preferenceQueue.then(()=>window.persisted=true); void 0")
        check("window.persisted")
        # A fresh desktop backend reads the same local defaults without any radio access.
        settings = Desktop().preferences()
        assert settings["theme"] == "daylight" and settings["duration"] == 30
        assert settings["minRssi"] == -67 and settings["band"] == "5"
        assert settings["liveMap"] and not Desktop(smoke=True).preferences()["liveMap"]
        js("useWorkspace(doc,true)")
        check("interval===0 && !mayRefresh()")
        js("useWorkspace(example())")
        check("isDemo() && interval===0")
        # One damaged reading must not stretch the map or hide the rest. Keep these values small:
        # without the limit, a huge one never ends the grid and the page fills the computer's memory.
        js("""scan().radios[0].rssi=-5000; scan().radios[1].rssi=5000;
              page='map'; band=scan().radios[0].band; prefs.minRssi=null; search=''; draw()""")
        check("$$('#chart .grid path').length<60 && /^[1-9] without a usable/.test($('.omitted').textContent)")
        js("useWorkspace(blank('Test'),false,true); addSnapshot({radios:[],room:'manual'},false);"
           "for(let i=0;i<66;i++) addSnapshot({radios:[],room:'auto'+i},true)")
        check("doc.scans.length===61 && doc.scans[0].room==='manual' && scan().room==='auto65'")
        print(f"Live startup, refresh ({gap:.1f} s), themes, filters, local preferences and history passed.")
    except Exception:
        errors.append(traceback.format_exc())
    finally:
        window.destroy()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder, patch.object(
        updates, "preference", return_value=Path(folder) / "check-updates"
    ), patch("app.collector", side_effect=AssertionError("Unexpected live radio")):
        backend = RadioFixture()
        errors = []
        window = webview.create_window("Beacon test", html=render(), js_api=backend,
                                       width=1060, height=820, hidden=True)
        webview.start(exercise, (window, backend, errors))
        if errors:
            raise SystemExit(errors[0])
