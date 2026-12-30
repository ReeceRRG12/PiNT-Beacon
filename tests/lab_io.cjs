// Exercise the desktop CSV interchange and local reports without a DOM or radio.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const context=vm.createContext({exporter:'PiNT Beacon fixture',
  crypto:require('node:crypto').webcrypto, document:{querySelector:()=>({href:''})}
})
for (const script of ['core','lab_plan','lab_run','lab_compare','lab_io'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+script+'.js','utf8'),context)
const {labExample,labSample,labParse,labPreview,labExport,labResults,labRecords,labNew,labExternalRun}=context

const demo=labExample(), run=demo.runs.at(-1)
const sample=labSample(demo,run)
const parse=text=>labParse(text,demo)
const preview=parse(sample)
assert.ok(preview.valid)
assert.match(labPreview(preview),/Column mapping/)
assert.equal(preview.rows.length,2)
assert.equal(preview.rows[0].runId,run.id)
assert.equal(labResults({...run,samples:preview.rows}).total,170)
assert.equal(run.samples.length,0) // Preview cannot mutate the workspace.
function rejected(text,pattern) {
  const review=parse(text)
  assert.equal(review.valid,false)
  assert.match(review.errors.join(' '),pattern)
}
rejected('',/header/)
rejected(sample.replace('SIMULATED','LIVE'),/Row 2/)
rejected(sample.replace(run.id,'other'),/completed run/)
rejected(sample.replace(demo.clients[0].id,'unknown'),/client/)
rejected(sample.replace('Mbps','MBps'),/Row 2 .*Mbps/)
rejected(sample.replace('receiver','sender'),/Unknown metric/)
rejected(sample.replace('SIMULATED-1',''),/source ID/)
rejected(sample.replace('unit','metric'),/repeated heading/)
rejected(sample+'bad,"unterminated',/row 4/)
rejected(sample.replace('receiver','"broken'),/row 2/)
rejected(sample.replace(run.start,run.end),/later end/)
rejected(sample.replace(run.end,demo.runs[0].end),/later end/)
rejected(sample.replace(run.start,demo.runs[0].start),/outside/)
rejected(sample.replace(run.start,'2026-02-31T00:00:00Z'),/ISO/)
rejected(sample.replace(run.start,'0000-01-01T12:00:00Z'),/ISO/)
rejected(sample.replace(run.start,'2026-01-01T10:06:00'),/time zone/)
for (const n of ['-2','1e9999','NaN','3ms','0xFF','=1+2'])
  rejected(sample.replace('"80"','"'+n+'"'),/non-negative/)
const duplicate=sample.split('\r\n')[1].replace('"80"','"60"').replace('10:06:00.000Z','11:06:00+01:00')
rejected(sample+duplicate,/Row 4 .*Duplicate/)
const missing=parse(sample.replace('"80"','""'))
assert.ok(missing.valid)
assert.equal(missing.rows[0].value,null)
assert.equal(labResults({...run,samples:missing.rows}).total,null)

const point='client id,run_id,time,source,unit,metric,mode,value\n'+
  `${demo.clients[0].id},${run.id},2026-01-01T11:06:00+01:00,"<img>, ""probe""",%,loss,SIMULATED,0`
const one=parse(point)
assert.equal(one.rows[0].value,0)
assert.equal(one.rows[0].time,run.start)
assert.equal(one.rows[0].source,'<img>, "probe"')
assert.equal(one.rows[0].end,null)
assert.match(labPreview(one),/&lt;img&gt;/)
assert.doesNotMatch(labPreview(parse(point.replace('value','<img>'))),/<img>/)
rejected(point+'01.5e2',/0 to 100/)
rejected(point.replace('time','end'),/missing/)
rejected(point.replace('time','start,time').replace(run.id+',',run.id+','+run.start+','),/either/)
run.samples=preview.rows.map(({runId,...row})=>row)
rejected(sample,/Duplicate/)

const live=labNew()
const timed=labExternalRun(live,live.schedule[0],run.start,run.end)
live.runs=[timed]
const template=labSample(live,timed)
assert.doesNotMatch(template,/SIMULATED|[",]80"/)
assert.equal(labParse(template,live).valid,false)
assert.ok(labParse(template.replaceAll('"Mbps","",""','"Mbps","probe","22"'),live).valid)
const csv=point.replace('mode,','').replace('SIMULATED,','').replace(run.id,timed.id).replace(demo.clients[0].id,live.clients[0].id)
assert.ok(labParse(csv,live).valid)
assert.equal(labParse(csv,demo).valid,false)
assert.equal(labParse(csv.replace('<img>','SIMULATED'),live).valid,false)
const ap=labNew('ofdma')
const attempt=labExternalRun(ap,ap.schedule[0],run.start,run.end)
ap.runs.push(attempt)
const utilisation=ap.clients.map(c=>[c.id,attempt.id,attempt.start,'controller','%','utilisation',12].join(','))
const columns='client_id,run_id,time,source,unit,metric,value'
assert.ok(labParse([columns,utilisation[0],utilisation[1]].join('\n'),ap).valid)
assert.match(labParse([columns,utilisation[0],utilisation[2]].join('\n'),ap).errors[0],/Duplicate/)
timed.status='cancelled'
assert.equal(labParse(csv,live).valid,false)
run.config.simulated=false
assert.throws(()=>labExport(demo,'html',true),/Separate/)
run.config.simulated=true

const sensitive='<script>private</script>, 192.0.2.3, 00:11:22:33:44:55'
demo.name=demo.layout=demo.hypothesis=demo.criteria=sensitive
demo.scenarios[0].name=demo.aps[0].ssid=demo.clients[0].name=sensitive
run.config.aps[1].bssid=run.config.scenario.offered=run.evidence=sensitive
run.notes=[{time:run.end,text:sensitive}]
run.observer=[{time:run.start,interface:sensitive,bssid:sensitive,status:sensitive,rssi:-65}]
run.observations=[{clientId:demo.clients[0].id,bssid:sensitive}]
run.samples[0].source='  =1+2'
run.samples[1].source=sensitive
const before=JSON.stringify(demo)
const report=labExport(demo,'html',false)
assert.match(report,/SIMULATED/)
assert.match(report,/&lt;script&gt;/)
assert.match(report,/170 Mbps/)
assert.match(report,/15%/)
assert.doesNotMatch(report,/<script>/)
const full=labExport(demo,'csv',false)
assert.match(full,/'  =1\+2/)
assert.match(full,/CSV sample/)
assert.match(full,/Manual summary/)
assert.match(full,/Combined receiver/)
assert.match(full,/Capacity penalty/)
assert.match(full,/192\.0\.2\.3/)
const records=[...labRecords(full)]
assert.ok(records.every(({row})=>row.length===records[0].row.length))
assert.ok(records.slice(1).every(({row})=>row[0]==='SIMULATED'))
assert.equal(parse(full).valid,false)
for (const kind of ['csv','html']) {
  const redacted=labExport(demo,kind,true)
  assert.match(redacted,/SIMULATED/)
  assert.match(redacted,/Exported by PiNT Beacon fixture/)
  assert.match(redacted,/Start, end and time are UTC/)
  assert.match(redacted,/elapsed seconds/)
  assert.ok(redacted.includes(new Date(run.start).toISOString()))
  assert.match(redacted,/Redacted/)
  assert.doesNotMatch(redacted,/private|192\.0\.2\.3|00:11:22:33:44:55|WLAN-001|=1\+2/)
  for (const id of [demo.id,run.id,run.scenarioId,run.repetitionId,demo.clients[0].id,demo.aps[0].id])
    assert.ok(!redacted.includes(id))
}
assert.equal(JSON.stringify(demo),before)
const route={kind:'Wi-Fi',warnings:[sensitive]}
timed.quick=[{target:sensitive,provider:'OpenSpeedTest',download:91,upload:64,latency:4.5,changed:true,
  end:'2026-01-01T01:23:45.123456+00:00',route,raw:{notes:sensitive}}]
live.iperf={groups:[{code:'private',round:1,runId:timed.id,config:timed.config,wired:false,
  entries:[{clientId:timed.config.clients[0].id,source:'live',status:'stopped',profile:{address:'192.0.2.3'},
    routes:{'192.0.2.3':route},error:sensitive,raw:'secret-log'}]}]}
for (const kind of ['html','csv']) {
  const redacted=labExport(live,kind,true)
  assert.match(redacted,/Lab attempt Run 1/)
  assert.match(redacted,/Route or association changed/)
  assert.match(redacted,/OpenSpeedTest/)
  assert.match(redacted,/Median HTTP RTT · 4.5 ms/)
  assert.ok(redacted.includes('2026-01-01T01:23:45.123456Z'))
  assert.match(redacted,/stopped/)
  assert.doesNotMatch(redacted,/private|192\.0\.2\.3|00:11:22:33:44:55|secret-log/)
  assert.ok(!redacted.includes(timed.id))
  assert.ok(!labExport(live,kind,false).includes('secret-log'))
}

// A standalone result still refers to its original setup after a plan edit.
const past=structuredClone(live)
past.runs=[]
const group=past.iperf.groups[0]
delete group.runId
group.config.aps[0].width=40
past.aps[0].width=80
group.config.scenario.name='Private first run'
for (const kind of ['html','csv']) {
  const snapshot=labExport(past,kind,false)
  assert.ok(snapshot.includes('40 MHz') && snapshot.includes('80 MHz'))
  assert.ok(snapshot.includes('Setup 2 · Private first run'))
  const hidden=labExport(past,kind,true)
  assert.ok(hidden.includes('Setup 2 · Scenario '))
  assert.ok(!hidden.includes('Private first run'))
}

// One name per run and station throughout a redacted report, even after the plan changes.
const busy=labNew()
busy.runs=[0,1,2].map(n=>labExternalRun(busy,busy.schedule[n],run.start,run.end))
const [,,third]=busy.runs, removed=third.config.clients.slice(-2)
third.quick=[{...timed.quick[0]}]
third.summaries=removed.map((c,i)=>({clientId:c.id,metric:'receiver',unit:'Mbps',source:'meter-'+i,value:70-i*10,
  start:third.start,end:third.end,time:null}))
third.config.scenario=third.config.scenarios?.[4]||busy.scenarios[4]
third.scenarioId=third.config.scenario.id
busy.iperf={groups:[{...live.iperf.groups[0],runId:third.id,config:third.config,
  entries:[{...live.iperf.groups[0].entries[0],clientId:removed[1].id}]}]}
busy.clients=busy.clients.slice(0,-1)
for (const kind of ['html','csv']) {
  const redacted=labExport(busy,kind,true)
  assert.match(redacted,/Lab attempt Run 3/)
  assert.match(redacted,/Run 3 · Quick test 1/)
  assert.doesNotMatch(redacted,/Lab attempt Run [12]/)
}
const page=labExport(busy,'html',true), last='Client '+third.config.clients.length
assert.ok(page.includes(`<td>${last}</td><td>60 Mbps</td>`),last)
assert.ok(page.includes('Completed None · Missing') && page.includes(last+' · Beacon iPerf3'))
assert.doesNotMatch(page,/<td>Client<\/td><td>\d/)

// Text that Python would refuse must never reach the survey.
assert.equal(labParse(csv.replace('<img>','\u0085'),live).valid,false)
console.log('Lab sample, CSV validation, local reports and redaction passed.')
