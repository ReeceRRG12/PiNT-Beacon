// Exercise the published simulated records and Beacon's receiver overlap
// rules without exposing any desktop APIs to the VM.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const lab=vm.createContext({
  crypto:require('node:crypto').webcrypto,
  document:{querySelector:()=>({href:''}),addEventListener:()=>{}},
  Spectrum:require('../ui/spectrum.js'),TextEncoder,atob,btoa
})
for (const script of ['core','lab_run','lab_plan','lab_compare','flow_analysis','flow_timeline','spectrum_lab','spectrum_trace'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+script+'.js','utf8'),lab)
const {flowAnalysis,flowSeries,flowTimeline,flowAt,flowTraces,flowCompare,labCopy,labId}=lab
const file=name=>JSON.parse(fs.readFileSync(__dirname+'/fixtures/flow/simulated-'+name+'.json','utf8'))
const e=lab.labNew('standard','5',false)
Object.assign(e,{simulated:true,duration:2,warmup:0})
function make(index=4) {
  const slot=e.schedule.find(s=>s.scenarioId===e.scenarios[index].id && s.round===1)
  const run=lab.labAttempt(e,slot)
  const records=['client-a','client-b'].map((name,i)=>({record:file(name),clientId:e.clients[i].id}))
  return Object.assign(run,{status:'recorded',startedAt:null,flow:{version:1,code:'EXAMPLE-001',records}})
}
const shared=make(), separate=make(5)
const group=labId()
for (const {record:r} of separate.flow.records) {
  r.group_id=group
  r.id=labId()
  for (const row of [...r.intervals,...r.summaries]) Object.assign(row,{mbps:100,bytes:12500000*row.seconds})
}
e.runs.push(shared,separate)
function analyse(run) {return flowAnalysis(run)[0]}
const result=analyse(shared)
assert.equal(result.mbps,170)
assert.equal(result.seconds,2)
assert.equal(result.partial,false)
assert.equal(result.startUtc,'2026-01-01T00:00:00.000Z')
assert.equal(result.endUtc,'2026-01-01T00:00:02.000Z')
assert.equal(result.aps[0].mbps,80)
assert.equal(result.clients[1].mbps,90)
// Beta 4 divides all matched bytes by one duration. A sub-millisecond
// difference in an interior UTC edge cancels, even if the engine rounds
// its reported durations differently.
const rounded=labCopy(shared)
const [firstB,lastB]=rounded.flow.records[1].record.intervals
firstB.end_utc=lastB.start_utc='2026-01-01T00:00:01.002400+00:00'
firstB.end=lastB.start=1.0004
firstB.seconds=1.0004
firstB.mbps=90/firstB.seconds
const sameWindow=analyse(rounded)
assert.equal(sameWindow.seconds,2)
assert.equal(sameWindow.mbps,170)
assert.equal(sameWindow.clients[1].mbps,90)
assert.equal(analyse(separate).mbps,200)
assert(Math.abs(flowSeries(e).pairs[0].penalty-15)<1e-9)
assert.match(flowCompare(e),/\+15%/)
assert.match(flowCompare(e),/SIMULATED/)
const renamed=labCopy(e)
renamed.scenarios.find(s=>s.id===renamed.runs[0].scenarioId).name='Updated plan only'
assert.ok(!flowCompare(renamed).includes('Updated plan only'))
assert.ok(flowCompare(renamed).includes(renamed.runs[0].config.scenario.name))
const malicious=labCopy(e)
malicious.runs[0].config.clients[0].name='Private <script>'
malicious.runs[0].evidence='Private <script>'
assert.match(flowCompare(malicious),/Private &lt;script&gt;/)
assert.doesNotMatch(flowCompare(malicious,(type,id)=>type+' x'),/Private|<script>/)
for (const change of [
  (run,a,b)=>{a.intervals=[]},
  (run,a,b)=>{a.intervals[1].start_utc=null},
  (run,a,b)=>{a.intervals=[a.intervals[0],a.intervals[0]]},
  (run,a,b)=>{b.clock.uncertainty_ms=null},
  (run,a,b)=>{b.clock.offset_ms=null},
  (run,a,b)=>{b.clock.uncertainty_ms=24.51}, // 24.51 + 0.5 ms > 25 ms
  (run,a,b)=>{b.clock.samples=0},
  (run,a,b)=>{b.clock.offset_ms=2.6},
  (run,a,b)=>{b.source='unknown'},
  (run,a,b)=>{b.source='imported'},
  (run,a,b)=>{b.outcome='partial'},
  (run,a,b)=>{b.redacted=true},
  (run,a,b)=>{b.endpoint_id=a.endpoint_id},
  (run,a,b)=>{b.config.rate=40},
  (run,a,b)=>{b.config.warmup=5},
  (run,a,b)=>{b.config.protocol='UDP'},
  (run,a,b)=>{b.group_id=labId()},
  (run,a,b)=>{b.experiment_id=labId()},
  (run,a,b)=>{b.intervals.forEach(r=>r.omitted=true)},
  (run,a,b)=>{run.flow.records.pop()},
  (run,a,b)=>{run.flow.records[1].record=file('sender-only')},
  (run,a,b)=>{run.status='cancelled'},
  (run,a,b)=>{run.exclusion='Retest required'}
]) {
  const r=make()
  change(r,...r.flow.records.map(x=>x.record))
  const result=analyse(r)
  assert.equal(result.mbps,null,change.toString())
  assert.ok(result.reason)
  assert.equal(result.clients[0].summaryMbps,80)
}
const zero=labCopy(e)
for (const {record:r} of zero.runs[1].flow.records)
  for (const row of [...r.intervals,...r.summaries]) Object.assign(row,{bytes:0,mbps:0})
assert.equal(flowSeries(zero).pairs[0].penalty,null)
for (const mutate of [
  r=>{r.flow.records[0].record.endpoint_id=labId()},
  r=>{r.flow.records[0].record.config.streams=4},
  r=>{r.config.clients[0].position='Moved'},
  r=>{r.flow.records[0].record.warnings.push('Wi-Fi BSSID changed during test.')},
  r=>{r.config.aps[0].width=80}
]) {
  const copy=labCopy(e)
  mutate(copy.runs[1])
  assert.equal(flowSeries(copy).pairs.length,0)
}
// Only a different AP removes the penalty, regardless of the planned BSSID format.
for (const [planned,pairs] of [['02:aa:00:00:01:0b',1],['02-AA-00-00-01-0B',1],['02-AA-00-00-01-0C',0],
                              ['02AA.0000.010b',1],['02aa.0000.010c',0]]) {
  const copy=labCopy(e)
  for (const run of copy.runs) {
    const {clientId,record}=run.flow.records[0]
    const {apId}=run.config.clients.find(c=>c.id===clientId)
    run.config.aps.find(ap=>ap.id===apId).bssid=planned
    record.path={...record.path,wifi:{...record.path?.wifi,bssid:'02:aa:00:00:01:0b'}}
  }
  assert.equal(flowSeries(copy).pairs.length,pairs,planned)
}
const reported=make(), records=reported.flow.records.map(x=>x.record)
reported.flow.group={source:'simulated',expected:records.map(x=>x.endpoint_id),missing:[],
  clients:Object.fromEntries(records.map(r=>[r.endpoint_id,{run_id:r.id}])),experiment_id:records[0].experiment_id,
  group_id:records[0].group_id,directions:{upload:{mbps:999,partial:false}}}
assert.equal(analyse(reported).sourceMbps,999)
assert.equal(analyse(reported).mbps,170)
const groupOnly=labCopy(reported)
groupOnly.flow.records=[]
assert.equal(analyse(groupOnly).sourceMbps,999)
assert.equal(analyse(groupOnly).mbps,null)
assert.match(flowCompare({...e,runs:[groupOnly]}),/999 Mbps/)
reported.flow.group.missing.push(records[0].endpoint_id)
assert.equal(analyse(reported).mbps,null)

const measured=make()
measured.config.simulated=false
for (const {record:r} of measured.flow.records) {
  // Mathematical timing inputs only. Never exported as live measurements.
  r.source='live'
  r.clock.method='synthetic clock test'
  r.clock.uncertainty_ms=1
  r.config.duration=r.summaries[0].seconds=4
  r.intervals=Array.from({length:4},(_,i)=>{
    const utc=t=>new Date(Date.parse(r.started)+1000*t).toISOString()
    return {...r.intervals[0],start:i,end:i+1,start_utc:utc(i),end_utc:utc(i+1)}
  })
}
assert.equal(analyse(measured).mbps,null)
for (const {record:r} of measured.flow.records)
  for (const item of r.intervals) Object.assign(item,{timing_source:'receiver-window',timing_uncertainty_ms:1})
const interior=analyse(measured)
assert.equal(interior.mbps,170)
assert.equal(interior.count,2)
assert.equal(interior.partial,false) // only the edge interval at each end is uncertain
assert.equal(interior.startUtc,'2026-01-01T00:00:01.000Z')
assert.equal(interior.endUtc,'2026-01-01T00:00:03.000Z')
for (const {record:r} of measured.flow.records)
  for (const item of r.intervals) item.timing_source='client-start'
assert.equal(analyse(measured).mbps,null) // upload receiver may never borrow client start

// Live clocks are never exact, so the outermost intervals can't be guaranteed.
// Nothing else in the plan may be missing from a complete result.
// Tail and timing take one value for both stations or one each. Jitter is in ms.
function liveRun(index,rates,{duration=10,tail=0,late=0,skip=null,exact=false,timing=.3,jitter=0,interval=1,split=false}={}) {
  const run=make(index), group=labId()
  run.config.simulated=exact
  for (const [i,{record:r}] of run.flow.records.entries()) {
    const own=value=>Array.isArray(value)?value[i]:value, extra=own(tail)
    const origin=Date.parse('2026-01-01T00:00:00Z')*1000+(i?3000+Math.round(late*1e6):-2000)
    const utc=t=>{
      const us=origin+Math.round(1e6*t)
      return new Date(Math.floor(us/1000)).toISOString().replace('Z',String(us%1000).padStart(3,'0')+'+00:00')
    }
    Object.assign(r,{source:'live',id:labId(),group_id:group,started:utc(0),ended:utc(duration+extra)})
    Object.assign(r.clock,{method:'synthetic clock test',offset_ms:i?3:-2,uncertainty_ms:.2})
    Object.assign(r.config,{duration,interval})
    const edges=[...Array(duration+1).keys()].map(j=>j+jitter*((7*j+3*i*j)%5)/4000)
    if (split) edges.splice(5,0,4.99)
    if (extra) edges.push(duration+extra)
    const mbps=rates[i], bytes=seconds=>Math.round(mbps*125000*seconds)
    r.intervals=edges.slice(1).map((end,j)=>({...r.intervals[0],start:edges[j],end,seconds:end-edges[j],
      start_utc:utc(edges[j]),end_utc:utc(end),mbps,bytes:bytes(end-edges[j]),
      timing_source:'receiver-window',timing_uncertainty_ms:own(timing)})).filter((_,j)=>j!==skip)
    Object.assign(r.summaries[0],{seconds:edges.at(-1),mbps,bytes:bytes(edges.at(-1))})
    if (!exact) continue
    // Simulated clocks have no error, so every interval can be matched.
    Object.assign(r,{source:'simulated',clock:{...r.clock,method:'simulated',uncertainty_ms:0}})
    for (const row of r.intervals) Object.assign(row,{timing_source:null,timing_uncertainty_ms:null})
  }
  return run
}
const liveTest={...labCopy(e),simulated:false,duration:10,runs:[liveRun(4,[80,90]),liveRun(5,[100,100])]}
assert.equal(analyse(liveTest.runs[0]).count,8)
assert.equal(flowSeries(liveTest).series.map(s=>s.median).join(),'170,200')
assert.ok(Math.abs(flowSeries(liveTest).pairs[0].penalty-15)<1e-9)
// Short intervals can align within 25 ms without sharing any certain time.
for (const [late,count] of [[.015,5],[.009,5],[.008999,10]]) {
  const row=analyse(liveRun(4,[80,90],{tail:.125,late,split:true}))
  assert.equal(row.count,count,late)
  assert.equal(row.partial,count===5,late)
}
const tailed=analyse(liveRun(4,[80,90],{tail:.125}))
assert.equal([tailed.count,tailed.partial,tailed.mbps].join(),'9,false,170')
for (const tail of [1.2,2.5,3])
  assert.equal(analyse(liveRun(4,[80,90],{tail})).partial,false,tail)
for (const options of [{late:2},{skip:0},{skip:4},{skip:9},{tail:3.25}])
  assert.equal(analyse(liveRun(4,[80,90],options)).partial,true,JSON.stringify(options))
assert.match(analyse(liveRun(4,[80,90],{tail:3.25})).reason,/over three seconds past/)
assert.match(analyse(liveRun(4,[80,90],{skip:4})).reason,/partial receiver window/)
for (const [late,count,partial] of [[0,10,false],[1,9,true]]) {
  const row=analyse(liveRun(4,[80,90],{exact:true,late}))
  assert.equal([row.count,row.partial].join(),[count,partial].join())
}
// Timing measured from two real clients: starts 3.479 ms apart, 5.4 and 6.2 ms
// of engine error, and intervals up to 2.8 ms long of a second.
const real={late:.003479,timing:[5.36,6.158],jitter:2.8}
const paired=analyse(liveRun(4,[80,90],real))
assert.equal([paired.count,paired.partial,paired.reason].join(),'8,false,')
assert.ok(Math.abs(paired.mbps-170)<.05,paired.mbps)
// The window is the average of both stations, whichever record comes first.
const plain=analyse(liveRun(4,[80,90],{...real,jitter:0}))
assert.equal(plain.startUtc+' '+plain.endUtc,'2026-01-01T00:00:01.002Z 2026-01-01T00:00:09.002Z')
const swapped=liveRun(4,[80,90],real)
swapped.flow.records.reverse()
for (const key of ['mbps','seconds','count','partial','startUtc','endUtc'])
  assert.equal(analyse(swapped)[key],paired[key],key)
// Flow's limit is 25 ms between any two stations, both errors included.
for (const [late,ok] of [[.0146,true],[.014601,false],[-.0146,true],[-.014601,false]]) {
  const row=analyse(liveRun(4,[80,90],{late,timing:5}))
  assert.equal([row.mbps,row.partial].join(),ok?'170,false':',true',late)
  assert.match(row.reason,ok?/^$/:/line up within 25 ms/)
}
function trio(ms) {
  const run=liveRun(4,[80,90],{late:.014}), entry=labCopy(run.flow.records[0]), id=labId()
  Object.assign(entry.record,{id:labId(),endpoint_id:labId()})
  entry.record.clock.offset_ms+=ms // corrected to that much earlier
  run.config.clients.push({...run.config.clients.find(c=>c.id===entry.clientId),id})
  run.flow.records.push({...entry,clientId:id})
  return analyse(run)
}
assert.equal([trio(9).mbps,trio(9).partial].join(),'250,false')
assert.match(trio(14).reason,/line up within 25 ms/) // each fits the first station, not each other
// One slipped boundary splits the run in two.
const slipped=liveRun(4,[80,90],real), [left5,right5]=slipped.flow.records[1].record.intervals.slice(4,6)
const slip=text=>text.replace(/\.\d+/,f=>'.'+String(Math.round(1e6*Number('0'+f))+30000).padStart(6,'0'))
left5.end_utc=right5.start_utc=slip(left5.end_utc)
left5.end=right5.start+=.03
left5.seconds+=.03
right5.seconds-=.03
assert.equal([analyse(slipped).count,analyse(slipped).partial].join(),'3,true')
// So does an interval without timing evidence, even if its clock looks right.
const untimed=liveRun(4,[80,90],real)
untimed.flow.records[1].record.intervals[5].timing_source=null
assert.equal([analyse(untimed).count,analyse(untimed).partial].join(),'4,true')
// Stations don't finish together. Only what the plan covers has to match.
for (const [tail,count] of [[[.3,0],8],[[0,.3],8],[[.04,.9],9],[[.0004,0],8]]) {
  const row=analyse(liveRun(4,[80,90],{tail}))
  assert.equal([row.count,row.partial,row.mbps].join(),count+',false,170',tail.join())
}
// iPerf3 servers report each second, whatever interval the client asks for.
assert.equal(analyse(liveRun(4,[80,90],{...real,interval:.5})).partial,false)
// The first and last intervals never qualify, so two are not enough.
assert.equal([1,2,3].map(duration=>analyse(liveRun(4,[80,90],{...real,duration})).count).join(),'0,0,1')
assert.match(analyse(liveRun(4,[80,90],{...real,duration:2})).reason,/inside the guaranteed overlap/)
// The controller's own exclusions count for a group, as the total needs every client.
for (const [report,ok] of [[{partial:false,excluded:[]},true],[{partial:false,excluded:['x']},false],[{partial:true,excluded:[]},false]]) {
  const run=liveRun(4,[80,90]), records=run.flow.records.map(x=>x.record)
  run.flow.group={source:'live',expected:records.map(r=>r.endpoint_id),missing:[],experiment_id:records[0].experiment_id,
    group_id:records[0].group_id,clients:Object.fromEntries(records.map(r=>[r.endpoint_id,{run_id:r.id}])),settings:{},
    directions:{upload:{mbps:170,...report}}}
  assert.equal(analyse(run).reason,ok?'':'Controller coverage is partial or unverified.')
}
// A group can set a tighter limit than 25 ms, but not a looser one.
for (const [tolerance_ms,late,reason] of [[10,.0035,/^$/],[10,.0105,/within 10 ms/],[100,.03,/within 25 ms/]]) {
  const run=liveRun(4,[80,90],{late}), records=run.flow.records.map(x=>x.record)
  run.flow.group={source:'live',expected:records.map(r=>r.endpoint_id),missing:[],experiment_id:records[0].experiment_id,
    group_id:records[0].group_id,clients:Object.fromEntries(records.map(r=>[r.endpoint_id,{run_id:r.id}])),settings:{},
    tolerance_ms,directions:{upload:{mbps:170,partial:false,excluded:[]}}}
  assert.match(analyse(run).reason,reason,tolerance_ms+' '+late)
}

// A lone station uses its own summary. The window can include late data, and
// Flow's controller always calls one client partial. It lists the client as
// excluded if its clock timing is too loose to match with others.
function single(seconds,report) {
  const run=make(0), record=run.flow.records[0].record
  run.flow.records.length=1
  run.config.simulated=false
  Object.assign(record,{source:'live'})
  Object.assign(record.config,{duration:10})
  Object.assign(record.summaries[0],{seconds,mbps:80,bytes:Math.round(1e7*seconds)})
  if (report) run.flow.group={source:'live',expected:[record.endpoint_id],missing:[],experiment_id:record.experiment_id,
    group_id:record.group_id,clients:{[record.endpoint_id]:{run_id:record.id}},settings:{},
    directions:{upload:{mbps:null,partial:true,excluded:[],...report}}}
  return analyse(run)
}
for (const [seconds,partial] of [[9.97,true],[9.98,false],[10,false],[10.04,false],[10.125,false],[11,false],[11.1,false],[12.5,false],[13,false],[13.25,true]])
  assert.equal(single(seconds).partial,partial,seconds)
assert.match(single(9.5).reason,/partial receiver window/)
assert.match(single(13.25).reason,/over three seconds past/)
assert.equal(single(10,{}).reason,'')
assert.equal(single(10,{}).mbps,80)
assert.equal(single(10,{excluded:['client']}).reason,'')
const gap=make()
for (const {record:r} of gap.flow.records) {
  r.config.duration=r.summaries[0].seconds=5
  r.intervals=Array.from([0,2,3,4],i=>{
    const utc=t=>new Date(Date.parse(r.started)+1000*t).toISOString()
    return {...r.intervals[0],start:i,end:i+1,start_utc:utc(i),end_utc:utc(i+1)}
  })
}
assert.equal(analyse(gap).count,3)
assert.equal(analyse(gap).partial,true)
assert.equal(analyse(gap).startUtc,'2026-01-01T00:00:02.000Z')
for (const {record:r} of gap.flow.records) Object.assign(r.intervals[1],{start_utc:null,end_utc:null})
assert.equal(analyse(gap).count,2)
assert.equal(analyse(gap).partial,true)
const udp=make()
for (const [i,{record:r}] of udp.flow.records.entries()) {
  r.config.protocol='UDP'
  for (const row of r.intervals)
    Object.assign(row,{packets:i?900:100,lost_packets:i?30:10,jitter_ms:2})
  r.intervals.push({...r.intervals[0],role:'sender'}, {...r.intervals[0],omitted:true})
}
assert.equal(analyse(udp).lossPercent,4) // compatible counts only
assert.equal(analyse(udp).mbps,170)
udp.flow.records[0].record.intervals[0].packets=null
assert.equal(analyse(udp).lossPercent,null)

const repeated=make()
for (const {record:r} of repeated.flow.records) {
  r.config.repetitions=2
  for (const key of ['summaries','intervals']) r[key].push(...r[key].map(m=>({...m,repetition:2})))
}
assert.equal(flowAnalysis(repeated).length,2)
assert.equal(flowAnalysis(repeated)[1].mbps,170)
const both=make()
for (const {record:r} of both.flow.records) {
  r.config.direction='bidir'
  for (const key of ['summaries','intervals']) r[key].push(...r[key].map(m=>({...m,direction:'download'})))
}
assert.equal(flowAnalysis(both).length,2)
assert.equal(flowAnalysis(both)[1].mbps,170)
const another=labCopy(e)
another.runs.push({...labCopy(shared),repetitionId:labId()})
assert.equal(flowSeries(another).series[0].count,1)
assert.match(flowSeries(another).rows[2].reason,/Duplicate/)

assert.match(flowTimeline(shared),/170 Mbps/)
assert.equal(flowTraces(shared).length,1)
assert.equal(flowTraces(make())[0].tracks.get('upload · receiver').series.size,2)
const training=make()
const [left,right]=training.flow.records
training.startedAt=left.record.started
training.start=left.record.started
training.end=left.record.ended
training.flow.training=true
training.notes=[{time:'2026-01-01T00:00:01Z',text:'Event'}]
training.observer=[{time:training.start,bssid:'Observer only'}]
left.link=[{time:0,bssid:'AP A',rssi:-40,noise:-92},{time:1,bssid:'AP B',rssi:-50}]
left.record.latency={samples:[{time:.25,phase:'idle',status:'ok',rtt_ms:2},
  {time:1.2,phase:'measured',status:'ok',rtt_ms:30},{time:1.3,phase:'measured',status:'timeout',rtt_ms:null}]}
assert.equal(analyse(training).partial,true)
const traces=flowTraces(training)
assert.equal(traces.length,1)
assert.equal(traces[0].tracks.get('BSSID').series.size,2)
function at(name,t) {
  const track=traces[0].tracks.get(name)
  return flowAt([...track.series.values()][0],t,track.kind)?.value
}
assert.equal(at('BSSID',1.2),'AP B')
assert.equal(at('Notes',1.2),'Event')
assert.equal(at('RTT',1.2),30)
assert.equal(at('upload · receiver',1.2),80)
assert.equal(at('upload · receiver',2),undefined)
assert.equal(at('Probe status',1.3),'timeout')
assert.equal(at('Notes',.99),undefined)
right.record.clock.uncertainty_ms=null
assert.equal(flowTraces(training).length,2)
training.flow.training=false
assert.equal(flowTraces(training).length,3)
const longTrace=make()
longTrace.flow.records[0].record.latency={samples:Array.from({length:60000},(_,i)=>
  ({time:i/1000,phase:'measured',status:'ok',rtt_ms:i%7}))}
const points=[...flowTraces(longTrace)[0].tracks.get('RTT').series.values()][0]
assert.equal(points.length,60000)
assert.equal(flowAt(points,59.999,'point').value,59999%7)
const retro=make()
retro.notes.push({time:'2026-07-01T10:00:01Z',text:'Retrospective annotation'})
retro.observer.push({time:'2026-07-01T10:00:00Z',status:'denied'})
const retroGroups=flowTraces(retro)
assert.equal(retroGroups.length,2)
assert.equal(retroGroups[1].tracks.get('Notes').series.get('Lab')[0].value,'Retrospective annotation')
assert.equal(retroGroups[1].tracks.get('Link').series.get('Observer laptop')[0].value,'denied')
assert.equal(analyse(retro).mbps,170)
retro.flow.controllerLocal=true
retro.notes.push({time:'2026-01-01T00:00:01Z',text:'Captured by this controller'})
const local=flowTraces(retro)
assert.equal(local.length,1)
assert.equal(local[0].tracks.get('Notes').series.get('Lab')[0].start,1)
assert.ok(local[0].clocks.some(s=>s.includes('Retrospective annotation')))

// Construct a fictional USB-shaped trace in memory only. Verify the join
// through the production journal writer and reader, and for the rows that 0.7.2
// and earlier wrote, which repeat the settings each time. No receiver or file calls.
const S=lab.Spectrum, T=vm.runInContext('SpectrumTrace',lab), SL=vm.runInContext('SpectrumLab',lab)
const empty=lab.labNew('standard','5',true)
const timed=lab.labAttempt(empty,empty.schedule[0])
lab.labAdvance(timed,empty.warmup+empty.duration)
timed.status='completed'
const source=new S.Source('physical','fictional receiver',{})
source.config={channel:36,centre:5180,first:5170,span:20,spacing:5,bins:4,units:'dB relative',gain:0,rate:20000000}
const meta=T.header(source,labId(),timed.startedAt,SL.bind(timed,'physical',{offset:.01,uncertainty:.02}))
const frames=[0,1].map(seq=>({seq,t:seq*.1,dt:.1,type:'frame',values:[-32,-31,-28,-40],config:source.config,
  flags:[],receiver:source.receiver,origin:source.origin,wireSeq:seq,sampleIndex:seq*2000000,sampleSpan:2000000,
  fftCount:1,wireFlags:8,gainMetadata:0,dropCount:0,discontinuity:false}))
let compact=''
const writer=new T.Writer(meta,1,text=>{compact+=text})
frames.forEach(f=>writer.write(f))
const earlier=[{...meta,version:1},...frames].map(v=>JSON.stringify(v)+'\n').join('')
writer.finish('stopped').then(()=>{
  assert.equal(meta.version,2)
  for (const journal of [earlier,writer.head+compact]) {
    const replay=new T.Replay(journal)
    const joined=lab.flowRecording(timed,meta.id,replay)
    assert.equal(joined.offset,.01)
    assert.equal(JSON.stringify(joined.frames.map(f=>[f.type,f.t,f.dt,f.config.channel,f.values])),
      JSON.stringify(frames.map(f=>[f.type,f.t,f.dt,36,f.values])))
    assert.throws(()=>lab.flowRecording({...timed,external:true},meta.id,replay))
    assert.throws(()=>lab.flowRecording({...timed,startedAt:null},meta.id,replay))
    assert.throws(()=>lab.flowRecording(timed,labId(),replay))
    replay.meta.lab.offset=null
    replay.meta.lab.uncertainty=null
    assert.throws(()=>lab.flowRecording(timed,meta.id,replay))
  }
  console.log('Flow receiver arithmetic, workload isolation, clock bounds, timeline and 60,000-sample trace passed.')
}).catch(e=>{console.error(e);process.exitCode=1})
