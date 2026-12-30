// Report provenance, time zones and retained timestamps, using small offline examples.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const {webcrypto}=require('node:crypto')
const exporter='PiNT Beacon fixture (offline preview)'
const ui=vm.createContext({document:{querySelector:()=>({href:''})},crypto:webcrypto,exporter,
  Spectrum:require('../ui/spectrum.js'),TextEncoder,atob,btoa})
const run=src=>vm.runInContext(src,ui)
for (const file of ['core','radio','review','lab_plan','lab_run','lab_compare','lab_io','spectrum_trace'])
  run(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'))

const stamp='2026-10-01T00:15:02.123456+01:00'
assert.equal(ui.reportUTC(stamp),'2026-09-30T23:15:02.123456Z')
assert.equal(ui.reportUTC('2026-09-30 22:18:02-0100'),'2026-09-30T23:18:02Z')
for (const legacy of ['2026-10-25T01:30:00','2026-02-31T09:00:00Z','<b>unknown</b>',null]) {
  assert.equal(ui.reportUTC(legacy),null)
  assert.equal(ui.dateTime(legacy),'Time unverified')
}
ui.data={mode:'live',version:1,name:'<branch>',case:{},limits:{rssi:-67,snr:25,secondary:-67},
  measurements:[{id:1,room:'Room',note:'',time:stamp,samples:[{status:'connected',tx_rate:72}],
    tests:[{provider:'Test',end:'2026-10-25T01:30:00'}]}],scans:[{time:'<b>unknown</b>',room:'Room',radios:[]}]}
const original=JSON.stringify(ui.data)
const html=run('doc=data;handover()')
assert.ok(html.includes('LIVE survey · Exported by '+exporter))
assert.match(html,/Generated \d{4}-\d\d-\d\dT[\d:.]+Z \(UTC\)/)
assert.match(html,/Capture version unknown/)
assert.ok(html.includes('2026-09-30T23:15:02.123456Z'))
assert.match(html,/Time unverified · 2026-10-25T01:30:00/)
assert.match(html,/Time unverified · &lt;b&gt;unknown&lt;\/b&gt;/)
assert.match(html,/Avg Tx PHY 72 Mbps/)
assert.equal(JSON.stringify(ui.data),original)

const example=ui.labExample()
const started=new Date(example.runs[0].start).toISOString()
for (const kind of ['html','csv']) {
  const redacted=ui.labExport(example,kind,true)
  assert.ok(redacted.includes('Exported by '+exporter))
  assert.ok(redacted.includes(started))
  assert.match(redacted,/elapsed seconds/)
  assert.ok(!redacted.includes(example.id))
}
const quick=ui.labExample()
quick.simulated=false
for (const r of quick.runs) r.config.simulated=false
quick.runs[0].quick=[{end:stamp,download:75},{end:'2026-10-25T01:30:00',download:80}]
for (const kind of ['csv','html']) {
  const result=ui.labExport(quick,kind,true)
  assert.ok(result.includes('2026-09-30T23:15:02.123456Z'))
  assert.ok(result.includes('Time unverified'))
  assert.ok(!result.includes('2026-10-25T01:30:00'))
}
const trace=run('SpectrumTrace')
const sim=new ui.Spectrum.Simulator()
const header=trace.header(sim,webcrypto.randomUUID(),started)
const journal=[header,...sim.events(1)].map(row=>JSON.stringify(row)+'\n').join('')
const replay=new trace.Replay(journal)
for (const kind of ['html','csv']) {
  const report=trace.output(replay,kind,true)
  assert.ok(report.includes(started))
  assert.ok(!report.includes(replay.receiver))
  if (kind==='html') assert.ok(report.includes('Exported by '+exporter))
  assert.ok(trace.output(replay,kind,false).includes(replay.receiver))
}
console.log('Survey, Lab and Spectrum report times, units, privacy and exporter details passed.')
