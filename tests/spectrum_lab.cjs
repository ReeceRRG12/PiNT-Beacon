// Exercise Lab fixtures and the same virtual receiver as the Spectrum UI.
// No desktop APIs, network, timers, iPerf or measurement clients are present.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const {webcrypto}=require('node:crypto')
const Spectrum=require('../ui/spectrum.js')
const fields={'#rf-cue':{},'#rf-metrics':{},'#rf-answer':{}}
const listeners={}
const ctx=vm.createContext({Spectrum,crypto:webcrypto,clock:()=>'2026-01-01T00:00:00Z',
  document:{addEventListener:(name,fn)=>{listeners[name]=fn}},
  $:s=>fields[s],select:id=>'<select id="'+id+'"></select>',esc:String})
for (const key of ['lab_plan','lab_run','spectrum_lab'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+key+'.js','utf8'),ctx)
const lab=vm.runInContext('SpectrumLab',ctx)
const clone=x=>JSON.parse(JSON.stringify(x))
const runs=new Set()
for (const band of ['5','2.4']) {
  const [a,b]=band==='5'?[36,44]:[1,11]
  for (const condition of [0,1,2,3]) {
    const {scene,lab:s}=lab.create(band,condition)
    const source=new Spectrum.Simulator({scene})
    assert.equal(source.config.channel,a)
    assert.equal(s.band,band)
    assert.equal(s.origin,'simulated')
    assert.equal(s.startedAt,'2026-01-01T00:00:00Z')
    assert.equal(s.offset,0)
    assert.equal(s.uncertainty,0)
    assert.equal(s.start,4)
    assert.equal(s.end,28)
    assert(!runs.has(s.runId))
    runs.add(s.runId)
    assert.equal(lab.at(s,0).phase,'Warm-up')
    assert.equal(lab.at(s,3.99).rows.length,0)
    assert.equal(lab.at(s,4).phase,'Measurement')
    assert.equal(lab.at(s,4).note.text,'Light traffic')
    assert.equal(lab.at(s,16).note.text,'Bulk traffic')
    assert.equal(lab.at(s,28).phase,'After run')
    assert.equal(lab.at(s,28).rows.length,0)
    assert.equal(lab.at(s,15).rows.length,condition>1?6:3)
    assert.equal(lab.at(s,16).rows.length,condition>1?6:3)
    assert(s.rows.every(r=>r.origin==='simulated' && r.clientId))
    assert.equal(new Set(s.rows.map(r=>r.clientId)).size,condition>1?2:1)
    assert.equal(lab.validate(clone(s),'simulated').runId,s.runId)
    assert.throws(()=>lab.validate(s,'physical'))
    const tampered=clone(s)
    tampered.rows[0].origin='physical'
    assert.throws(()=>lab.validate(tampered,'simulated'))
    tampered.rows[0].origin='simulated'
    tampered.rows[0].value=Infinity
    assert.throws(()=>lab.validate(tampered,'simulated'))
    assert.match(lab.sidebar(s),/rf-condition/)
    assert.doesNotMatch(lab.sidebar(s,true),/rf-condition/)
    const events=source.events(30)
    assert.equal(events.filter(e=>e.type==='gap').length,10)
    lab.update(s,19.4,events[194])
    assert.match(fields['#rf-cue'].textContent,/No RF sample/)
    assert.match(fields['#rf-metrics'].innerHTML,/Mbps .*ms .*%/)
    lab.update(s,5,events[50])
    assert.doesNotMatch(fields['#rf-cue'].textContent,/No RF sample/)
    assert.match(fields['#rf-metrics'].innerHTML,/12 Mbps/)
  }
  const {scene,lab:separate}=lab.create(band,3)
  const retuned=lab.create(band,3,true)
  assert.equal(retuned.scene.channel,b)
  assert.notEqual(retuned.lab.runId,separate.runId)
  const first=new Spectrum.Simulator({scene}).events(30)
  const second=new Spectrum.Simulator({scene:retuned.scene}).events(30)
  const peak=events=>Math.max(...events.filter(e=>e.values).map(e=>Math.max(...e.values)))
  assert(Math.abs(peak(first)+48)<.2)
  assert(Math.abs(peak(second)+56)<.2)
  const shared=lab.create(band,2).lab
  const latency=(s,t)=>lab.at(s,t).rows.find(r=>r.client==='A1' && r.metric==='latency').value
  assert.equal(latency(shared,8),4)
  assert.equal(latency(separate,8),3)
  assert.equal(latency(shared,18),39)
  assert.equal(latency(separate,18),10)
}
for (const value of ['yes','unknown']) {
  listeners.change({target:{id:'rf-ofdma',value}})
  assert.match(fields['#rf-answer'].textContent,/scheduling counters/)
  assert.equal(fields['#rf-answer'].textContent.startsWith('Correct.'),value==='unknown')
}

// A completed timed attempt has a monotonic reference only when the caller
// retained one. In particular, do not match external times on UTC alone.
const e=ctx.labNew(), run=ctx.labAttempt(e,e.schedule[0])
ctx.labAdvance(run,130)
run.status='completed'
run.summaries.push({clientId:e.clients[0].id,metric:'loss',unit:'%',value:0,start:run.start,end:run.end,time:null})
const clock={offset:7,uncertainty:.025}
const bound=lab.bind(run,'physical',clock)
assert.equal(bound.uncertainty,.025)
assert.equal(lab.at(bound,2.99).phase,'Warm-up')
assert.equal(lab.at(bound,3).phase,'Measurement')
assert.equal(lab.at(bound,3).rows[0].value,0)
assert.equal(lab.at(bound,123).rows.length,0)
assert.equal(lab.at(lab.bind(run,'physical'),3).phase,'Unaligned clocks')
assert.equal(lab.at(lab.bind({...run,external:true},'physical',clock),3).phase,'Unaligned clocks')
assert.equal(lab.bind({...run,elapsed:119},'physical',clock).offset,null)
assert.throws(()=>lab.bind({...run,status:'cancelled'},'physical',clock))
assert.throws(()=>lab.bind(run,'simulated',clock))
console.log('WLAN-001, two bands, retuned control, gap cursor, OFDMA and Lab clock isolation passed.')
