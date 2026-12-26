// Exercise the comparison with the same template, snapshots and example as the UI.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const lab = vm.createContext({
  crypto:require('node:crypto').webcrypto,
  clock:()=>new Date().toISOString(),
  document:{querySelector:()=>({href:''})}
})
for (const script of ['core','lab_run','lab_plan','lab_compare'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+script+'.js','utf8'),lab)

const {labExample,labAnalysis,labCompare,labResults,labNew,labExternalRun,labCopy} = lab
const e=labExample(), [shared,separate,empty]=e.runs
const [a,b]=shared.summaries
assert.equal(labResults(shared).total,170)
assert.equal(labResults(shared).count,1)
assert.equal(labResults(separate).total,200)
assert.equal(labResults(empty).total,null)
assert.ok(Math.abs(labAnalysis(e).pairs[0].penalty-15)<1e-9)
const report=labCompare(e)
for (const value of ['170 Mbps','-30 Mbps','15%','SIMULATED','1 / 2']) assert.ok(report.includes(value))
assert.match(report,/OFDMA use is unverified/)
for (const elapsed of [1.5,62,200]) {
  shared.elapsed=elapsed
  assert.equal(labAnalysis(e).pairs.filter(p=>p.penalty!=null).length,0)
  assert.equal(labAnalysis(e).series.length,3)
  assert.match(labCompare(e),/instead of 120 s/)
}
shared.elapsed=120
assert.equal(labResults(shared).aps[0].total,80)
assert.equal(labResults(shared).clients[1].total,90)
for (const patch of [
  {start:b.end,end:separate.end}, {start:new Date(Date.parse(b.start)+100).toISOString()},
  {start:null,end:null,time:b.start}, {value:null}, {unit:'ms'}, {metric:'sender'}, {clientId:'observer'}
]) assert.equal(labResults({...shared,summaries:[a,{...b,...patch}]}).total,null)
assert.equal(labResults({...shared,summaries:[a,b,{...a,source:'other'}]}).total,null)
assert.equal(labResults({...shared,summaries:[a,b,{...a,metric:'sender'}]}).total,170)
assert.equal(labResults({...shared,samples:[a]}).total,null) // no mixing sample and summary
assert.equal(labResults({...shared,samples:[{...a,value:45},{...b,value:50}]}).total,95)
const more=shared.summaries.map(s=>({...s,start:separate.start,end:separate.end,value:95}))
const raw=labResults({...shared,samples:[a,b,...more,{...a,metric:'latency',unit:'ms',value:2.3},
  {...b,metric:'loss',unit:'%',value:0},{...a,metric:'utilisation',unit:'%',value:54}]})
assert.equal(raw.count,2)
assert.equal(raw.total,180)
assert.equal(raw.loss,0)
assert.equal(raw.latency,2.3)
assert.equal(raw.aps[0].utilisation,54)
assert.equal(raw.aps[1].utilisation,null)
const alone=labCopy(shared)
alone.config.scenario=e.scenarios[3] // B idle
assert.equal(labResults(alone).total,80)

// An idle AP has no test traffic. Its other readings get rows of their own.
const [idleClient]=alone.config.clients.filter(c=>c.apId===alone.config.aps[1].id)
const reading=(metric,unit,value)=>({...b,clientId:idleClient.id,metric,unit,value})
alone.summaries.push(reading('utilisation','%',55),reading('latency','ms',4.2))
alone.samples=[{...a,metric:'latency',unit:'ms',value:2}]
const mixed=labResults(alone)
assert.equal([mixed.total,mixed.latency,mixed.idle.length,mixed.idle[0].total,mixed.idle[0].latency,mixed.idle[0].utilisation].join(),'80,2,1,,4.2,55')
assert.equal(mixed.clients.length,1)
// An idle AP's imported samples say nothing about where the loaded client's figure came from.
assert.equal([mixed.raw.has('receiver'),mixed.raw.has('latency')].join(),'false,true')
const byHand=labCopy(alone)
byHand.samples=[{...a,clientId:idleClient.id}]
assert.equal([labResults(byHand).total,labResults(byHand).raw.has('receiver')].join(),'80,false')
const quiet=labCopy(alone)
Object.assign(quiet.config.scenario,{loadA:'idle',loadB:'idle'})
assert.equal([labResults(quiet).total,labResults(quiet).count,labResults(quiet).latency].join(),',0,2')
assert.equal(labResults(shared).idle.length,0)
const both=labCopy(e)
both.runs=[alone]
assert.match(labCompare(both),/B · not loaded<\/td><td>Total<\/td><td>Unavailable<\/td><td>0<\/td><td>4\.2 ms/)

// A repetition has a single vote. Cancellation and exclusions remove no other evidence.
empty.summaries=more
assert.equal(labAnalysis(e).series[0].median,180)
assert.equal(labAnalysis(e).series[0].range.join(','),'170,190')
const repeat=labCopy(empty)
repeat.summaries[0].value=5
e.runs.push(repeat)
assert.equal(labAnalysis(e).series[0].median,135)
for (const status of ['cancelled','interrupted','measuring']) {
  repeat.status=status
  assert.equal(labAnalysis(e).series[0].median,180)
}
repeat.status='completed'
repeat.config.simulated=false
assert.equal(labAnalysis(e).series[0].median,180)
repeat.config.simulated=true
repeat.exclusion='Private <script>'
empty.config.clients[0].position='moved'
shared.observer=[{bssid:'aa'},{bssid:'bb'}]
shared.config.scenario.name='Private <script>'
assert.equal(labAnalysis(e).series.length,3)
assert.equal(labAnalysis(e).pairs.length,1)
assert.match(labCompare(e),/Plan changed/)
assert.match(labCompare(e),/Observer BSSID changed/)
assert.match(labCompare(e),/Private &lt;script&gt;/)
assert.doesNotMatch(labCompare(e,(type,id)=>type+' x'),/Private|<script>/)
separate.summaries.forEach(r=>r.value=0)
assert.equal(labAnalysis(e).pairs[0].penalty,null)
assert.match(labCompare(e),/\+170 Mbps · Unavailable/)
assert.doesNotMatch(labCompare(e),/Infinity|NaN/)

for (const mode of ['ofdma','wifi']) {
  const matrix=labNew(mode,'5',true)
  for (const [index,scenario] of matrix.scenarios.entries()) {
    const slot=matrix.schedule.find(s=>s.scenarioId===scenario.id)
    const run=labExternalRun(matrix,slot,shared.start,shared.end)
    run.summaries=matrix.clients.map(c=>({...a,clientId:c.id,value:[40,50,45,50][index%4]}))
    matrix.runs.push(run)
  }
  const analysis=labAnalysis(matrix)
  assert.equal(analysis.pairs.length,4) // never mix workloads
  assert.equal(analysis.differences.length,mode==='ofdma'?2:0)
  if (mode==='ofdma') {
    assert.ok(Math.abs(analysis.differences[0].delta+10)<1e-9)
    assert.match(labCompare(matrix),/-10 percentage points/)
  } else assert.match(labCompare(matrix),/Wi-Fi mode comparison/)
  matrix.runs[0].config.aps[0].width=40
  assert.equal(labAnalysis(matrix).pairs.length,3)
}
const wide=labExample()
for (const run of wide.runs) run.config.aps.forEach(ap=>ap.width=80)
assert.equal(labAnalysis(wide).pairs.length,0) // 36 and 44 in the same 80 MHz block
for (const run of wide.runs) run.config.aps.forEach(ap=>ap.width=40)
assert.equal(labAnalysis(wide).pairs.length,1)
const two=labNew('standard','2.4')
assert.ok(lab.labSeparated({...two,scenario:two.scenarios[5]}))
assert.ok(!lab.labSeparated({...two,scenario:{channelA:1,channelB:2}}))
// Compare recognised BSSID formats without treating arbitrary punctuation as separators.
const typed=labExample(), [observedRun]=typed.runs, client=observedRun.config.clients[0]
const planned=observedRun.config.aps.find(ap=>ap.id===client.apId)
observedRun.observations=[{clientId:client.id,bssid:'02:aa:00:00:01:0b'}]
for (const [bssid,differs] of [
  ['02:aa:00:00:01:0b',false],['02-AA-00-00-01-0B',false],['02-AA-00-00-01-0C',true],
  ['02aA.0000.010B',false],['02aa.0000.010c',true],['02.aa00.00010b',true],
  ['02.aa.00.00.01.0b',true],['02aa0000010b',true],['02aa.0000.010b.extra',true]
]) {
  planned.bssid=bssid
  assert.equal(lab.labChanges(observedRun).includes('Client BSSID differs from plan'),differs,bssid)
}

// Retyping an address in another style is not a change of access point.
const styled=labExample()
styled.aps[0].bssid='02:AA:00:00:01:0B'
styled.runs[0].config.aps[0].bssid='02-aa-00-00-01-0b'
styled.runs[1].config.aps[0].bssid='02aa.0000.010B'
assert.ok(labAnalysis(styled).series.every(group=>group.changed===(group.rows[0].index===2)))
assert.ok(Math.abs(labAnalysis(styled).pairs[0].penalty-15)<1e-9)
styled.runs[1].config.aps[0].bssid='02:aa:00:00:01:0c'
assert.equal(labAnalysis(styled).pairs.length,0)
console.log('Lab comparisons passed.')
