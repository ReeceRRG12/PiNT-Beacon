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

// A note added days after the run must not stop its recording opening.
const base=Date.parse(run.startedAt), utc=seconds=>new Date(base+1000*seconds).toISOString()
const noted={...clone(run),notes:[[12,'Door opened'],[49*3600,'Report sent'],[-60*3600,'Site booked']].map(([t,text])=>({time:utc(t),text}))}
assert.equal(lab.bind(noted,'physical',clock).notes.map(n=>n.t+' '+n.text).join(),'12 Door opened')
assert.equal(lab.at(lab.bind(noted,'physical',clock),6).note.text,'Door opened')
const long={...clone(run),notes:[{time:utc(1),text:'x'.repeat(5000)}]}
assert.equal(lab.bind(long,'physical',clock).notes.length,1) // Lab accepts it, so Spectrum has to.

// Single readings, such as a ping log, show until the next one, with their own time.
const [first,other]=e.clients, ping=(clientId,t,value)=>({clientId,metric:'latency',unit:'ms',value,time:utc(t),start:null,end:null,source:'ping'})
const logged={...clone(run),samples:[...Array(10).keys()].map(i=>ping(first.id,20+10*i,5+i)).concat(ping(other.id,60,null))}
logged.summaries.push({clientId:first.id,metric:'latency',unit:'ms',value:7,start:run.start,end:run.end,time:null})
const timed=lab.bind(logged,'physical',clock)
const reading=t=>{lab.update(timed,t,{type:'frame'});return fields['#rf-metrics'].innerHTML}
assert.equal(lab.at(timed,12.9).rows.filter(r=>r.metric==='latency').length,0)
assert.match(reading(13),/– \/ 5 ms at 13 s \/ 0 %/)
assert.match(reading(22.99),/ 5 ms at 13 s /)
assert.match(reading(23.02),/ 6 ms at 23 s /)
assert.match(reading(60),/ 9 ms at 53 s .*B1 · – \/ Missing at 53 s/s)
assert.match(reading(122.9),/ 14 ms at 103 s /)
assert.match(reading(123.1),/No aligned client readings/)
// Two imports can hold more readings than one, and an import with no values must not hide the typed one.
const many={...clone(run),samples:Array.from({length:100000},(_,i)=>ping(first.id,10+i/1000,i))}
assert.equal(lab.at(lab.bind(many,'physical',clock),53).rows.find(r=>r.metric==='latency').value,50000)
const blankLog={...logged,samples:[ping(first.id,20,null)]}
assert(lab.bind(blankLog,'physical',clock).rows.some(r=>r.metric==='latency' && r.value===7))
assert.match(lab.sidebar(lab.bind(run,'physical',{offset:7,uncertainty:.005599999964237213})),/± 0\.0056 s/)
console.log('WLAN-001, two bands, retuned control, gap cursor, OFDMA and Lab clock isolation passed.')
