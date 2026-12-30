function reviewPage() {
  return heading('Review', 'Check the measurements, compare scans and prepare the engineer handover.',
    (doc.walks?.length?btn('walk:csv','Walk CSV','export'):'')+
    btn('export:csv',doc.walks?.length?'Pins and scans CSV':'CSV','export')+btn('export:xlsx','Excel','export','primary'))+
    `<details class="sub"><summary>What do these exports include?</summary>
      <p>CSV and Excel contain identifiers, locations and raw measurements. Keep the suggested filename to identify the exporter.
      The capture version is unknown. Times without a verified zone stay as text. Avg, Min and Max Tx are transmit PHY rates in Mbps.</p>
      ${doc.walks?.length?'<p>'+WalkReport.csvNote+'</p>':''}</details>
    <div class="segmented reviewnav">${[['checks','Survey checks'],['compare','Compare scans'],['case','Handover']].map(([tab,name])=>
       btn('review:'+tab,name,'',reviewTab===tab?'chosen':'')).join('')}</div>`+
    (reviewTab==='checks'?checks():reviewTab==='compare'?comparison():handoverForm())
}
const resultTag = result=>`<span class="tag ${result==='Pass'?'good':result==='Review'?'warn':''}">${result}</span>`
function checks() {
  const assessed=doc.measurements.map(m=>({m,...assess(m,doc.limits)}))
  const limits=doc.limits
  return `<section class="panel content">
    <div class="split"><h2>Associated link</h2>${btn('limits','Edit targets','sliders')}</div>
    <p>Window averages · RSSI ≥ ${limits.rssi} dBm · SNR ≥ ${limits.snr} dB. Missing readings are excluded from averages.</p>
    ${assessed.length?`<div class="scroll"><table><thead><tr><th>Room</th><th>RSSI</th><th>SNR</th><th>AP changes</th><th>Result</th><th>Next check</th></tr></thead>
    <tbody>${assessed.map(s=>`<tr data-action="pin:${s.m.id}"><td><button class="cell">#${s.m.id} · ${esc(s.m.room)}</button></td>
    <td>${fmt(s.rssi,' dBm')}</td><td>${fmt(s.snr,' dB')}</td><td>${fmt(s.changes)}</td><td>${resultTag(s.status)}</td><td>${advice(s)}</td></tr>`).join('')}</tbody></table></div>`:
    empty('Capture a sample on Survey to check its signal and SNR.')}
    </section>
    <section class="panel content"><h2>Secondary coverage</h2>
    <p>Strongest other BSSID heard on the associated SSID and band during each scan. Target ≥ ${limits.secondary} dBm. A matching name alone cannot confirm a usable roaming candidate or a different physical AP.</p>
    ${doc.scans.length?`<div class="scroll"><table><thead><tr><th>Scan</th><th>SSID</th><th>Band</th><th>Other BSSID</th><th>Signal</th><th>Result</th></tr></thead>
    <tbody>${doc.scans.map((s,i)=>{
      const result=secondary(s,limits)
      return `<tr data-action="show:${i}"><td><button class="cell">${scanName(s,i)}</button></td><td>${fmt(s.link?.ssid)}</td><td>${fmt(s.link?.band,' GHz')}</td>
        <td class="mono">${fmt(result.best?.bssid)}</td><td>${fmt(result.best?.rssi,' dBm')}</td><td>${resultTag(result.status)}</td></tr>`
    }).join('')}</tbody></table></div>`:empty('Capture a frequency scan at each location to check alternate coverage.')}
    </section>`
}
function advice(s) {
  if (s.weak.includes('RSSI')) return 'Repeat at the edge and check the alternate AP.'
  if (s.weak.includes('SNR')) return 'Compare noise and channel use at the same spot.'
  if (s.missing.length) return 'Missing '+s.missing.join(', ')+'. Check the adapter or repeat.'
  if (s.changes) return 'Correlate the AP change with the symptom.'
  return 'Both averages meet target.'
}
function scanName(s,i) {
  return '#'+(i+1)+' · '+(s.room?esc(s.room)+' · ':'')+dateTime(s.time,true)
}
function scanChoices() {
  return doc.scans.map((s,i)=>[i,'#'+(i+1)+' · '+(s.room?s.room+' · ':'')+dateTime(s.time,true)])
}
function comparison() {
  if (doc.scans.length<2) return `<section class="panel content">${empty('Two scans are needed. Repeat a scan after a change, or in a second room.',btn('page:map','Frequency map','map'))}</section>`
  const chosen=[fromIndex,toIndex].map(i=>doc.scans[i])
  const list=compare(...chosen)
  const [baselineAP,latestAP]=chosen.map(comparisonAP)
  const older=chosen.reduce((n,s)=>n+s.radios.length-present(s).length,0)
  const channel = r=>r?fmt(r.band,' GHz')+' · '+fmt(r.channel)+' / '+fmt(widthText(r),' MHz'):'–'
  const options=scanChoices()
  return `<section class="panel content"><div class="row"><label>Baseline${select('from',options,fromIndex,'Baseline')}</label>
    <label>Compare with${select('to',options,toIndex,'Comparison')}</label></div>
    <p>Matched by BSSID. Rows without a BSSID are excluded. Changed covers SSID, channel, width, centre, band or security, where both scans reported it. Signal change is shown separately.${older?' '+older+(older===1?' older entry':' older entries')+' not heard during the scans left out.':''}</p>
    ${fromIndex===toIndex?alertBox('Choose two different scans.'):`<div class="scroll"><table><thead><tr><th>Network</th><th>BSSID</th><th>Access point</th><th>Baseline</th><th>Comparison</th><th>RSSI change</th><th>Observation</th></tr></thead>
    <tbody>${list.map(({first,last,delta,change},i)=>`<tr data-action="diff:${i}"><td><button class="cell">${esc(label(last||first))}</button></td><td class="mono">${esc((first||last).bssid)}</td>
      <td>${last?latestAP(last):baselineAP(first)}</td><td>${channel(first)}</td><td>${channel(last)}</td><td>${delta>0?'+':''}${fmt(delta,' dB')}</td><td>${change}</td></tr>`).join('')}</tbody></table></div>`}
    </section>`
}
const questions=[['symptom','What happened, where and when?'],['device','Affected device and application'],['expected','Expected behaviour'],['tried','Checks already tried or changes made']]
function handoverForm() {
  return `<section class="panel content"><h2>Incident notes</h2><p>Describe what the user saw. Beacon will attach the signal checks, observations and test results.</p>
    <div class="formgrid">${questions.map(([key,q])=>`<label>${q}<textarea data-case="${key}">${esc(doc.case[key])}</textarea></label>`).join('')}</div>
    <div class="split"><p>${doc.measurements.length} measurements · ${doc.walks?.length||0} walks · ${doc.scans.length} scans · ${doc.plans.length} plans</p>
    <div class="row">${btn('save','Save workspace','save')}${btn('export:html','Export handover','export','primary')}</div></div>
    ${alertBox('The offline HTML summary includes room names, notes and walk routes with floor names and relative positions. Check the text and locations before sharing. Keep the raw .beacon file private.')}
    </section>`
}
// What a stored speed test could not measure or confirm, as plain text.
function testNotes(t) {
  return (t.changed?' · Link changed':t.changed===null?' · Link change not checked':'')+(t.error?' · '+t.error:'')
}
function reportTime(value) {
  if (!value) return 'Time unavailable'
  return reportUTC(value) || 'Time unverified · '+esc(value)
}
function handover() {
  const limits=doc.limits
  return `<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${esc(doc.name)} | PiNT Beacon</title><style>body{max-width:980px;margin:5% auto;padding:0 24px;font:16px/1.5 system-ui;color:#172537}b,h2{color:#006758}h1{border-top:4px solid #0e9678;padding-top:16px}p{white-space:pre-line;overflow-wrap:anywhere}article{border-top:1px solid #bdc8ca;break-inside:avoid}small{color:#415460}</style>
    <small>${isDemo()?'DEMO DATA · Simulated':'LIVE survey'} · Exported by ${esc(exporter)} · Generated ${clock()} (UTC)</small>
    <p>Capture version unknown. Event times with a known zone are shown in UTC. Times marked unverified retain the original text.</p>
    <h1>${esc(doc.name)}</h1>${questions.map(([k,q])=>`<b>${q}</b><p>${esc(doc.case[k]||'Not recorded')}</p>`).join('')}
    <h2>Survey checks</h2><p>Average RSSI ≥ ${limits.rssi} dBm · Average SNR ≥ ${limits.snr} dB · Secondary RSSI ≥ ${limits.secondary} dBm</p>
    ${doc.measurements.map(m=>{
      const s=assess(m,limits)
      return `<article><h3>#${m.id} · ${esc(m.room)} · ${s.status}</h3>
      <small>${reportTime(m.time)} · ${m.samples.length} samples · ${fmt(s.changes)} AP changes</small>
      <p>RSSI ${fmt(s.rssi,' dBm')} · SNR ${fmt(s.snr,' dB')} · Avg Tx PHY ${fmt(mean(m.samples,'tx_rate'),' Mbps')}</p>
      <p>${esc(m.note)}</p>${m.tests.map(t=>`<p>${reportTime(t.end)} · ${esc(t.provider)} · Down ${fmt(t.download,' Mbps')} · Up ${fmt(t.upload,' Mbps')} · ${t.provider==='iPerf3'?'Loaded ICMP':'HTTP'} ${fmt(t.latency,' ms')}${esc(testNotes(t))}</p>`).join('')}
      <p>${advice(s)}</p></article>`
    }).join('')||'No stationary samples captured.'}
    ${doc.walks?.length?WalkReport.handover():''}
    <h2>Scan evidence</h2>${doc.scans.map(s=>{
      const check=secondary(s,limits)
      return `<p>${esc(s.room)} · ${reportTime(s.time)} · ${s.radios.length} beacons · Secondary ${fmt(check.best?.rssi,' dBm')} (${check.status})</p>`
    }).join('')||'No scans captured.'}
    <p>Tx PHY is the reported transmit link rate. Download and upload measure the network path. All rates use decimal Mbps.</p>
    <p>Secondary coverage uses the strongest other observed BSSID on the associated SSID and band. It cannot confirm roaming suitability. Counts describe visibility only. Missing readings are excluded from averages.</p></html>`
}
