// The CSV is an evidence export. The printable handover omits radio IDs and the image.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const env=vm.createContext({document:{querySelector:()=>({href:''})}})
const run=src=>vm.runInContext(src,env)
for (const name of ['core','lab_io','demo','walk_model','walk_report']) run(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'))
const w=env.exampleWalk({ssid:'=test',status:'connected',noise:-95,bssid:'02:00:00:00:00:01'},
  {bssid:'02:00:00:00:00:02'})
const s=w.segments[0]
s.readings[2].radio.bssid='00:00:00:00:00:00'
s.readings[0].radio.time='2026-10-01T00:15:02.123456+01:00'
s.readings[1].radio.time='2026-10-01T00:15:02'
s.readings[7].radio={status:'disconnected'}
s.readings[22].radio={status:'unavailable',message:'Permission denied'}
s.taps.pop()
env.data={plans:[{id:'level-1',name:'<office>;=test',image:'private-image'}],walks:[w],limits:{rssi:-67,snr:25}}
const original=JSON.stringify(env.data)
const report=run('doc=data;WalkReport')
const html=report.handover()
assert.match(html,/&lt;office&gt;/)
assert.match(html,/Disconnected/)
assert.match(html,/Link unavailable/)
assert.match(html,/Observed AP change/)
assert.match(html,/1 AP change in 24 comparisons/)
assert.equal(report.comparisonSummary([{comparable:false}]),'No reliable AP comparisons')
assert.equal(report.comparisonSummary([{comparable:true,change:false}]),'0 AP changes in 1 comparison')
const steady={comparable:true,change:false},changed={comparable:true,change:true},unseen={comparable:false,unseen:true}
// A change during a break has no count, so it never reads as 0.
assert.equal(report.comparisonSummary([steady,unseen,steady]),'AP changed during 1 break in the readings, 2 comparisons')
assert.equal(report.comparisonSummary([changed,unseen,steady,unseen]),
  '1 AP change in 2 comparisons, and the AP also changed during 2 breaks in the readings')
assert.equal(report.comparisonSummary([unseen]),'No reliable AP comparisons, but the AP changed during 1 break in the readings')
assert.match(html,/blank AP change.*no reliable comparison/)
assert.match(html,/fractions from 0 to 1/)
assert.match(html,/Marked dropout/)
assert.match(html,/ · Unplaced *</)
assert.doesNotMatch(html,/Unplaced unplaced/)
assert.doesNotMatch(html,/02:00:00|private-image|<office>/)
const lines=report.csv().slice(1).trim().split('\r\n')
const fields=line=>line.slice(1,-1).split('","')
const headings=fields(lines.shift())
const rows=lines.map(line=>Object.fromEntries(fields(line).map((v,i)=>[headings[i],v])))
assert.equal(rows.filter(row=>row.Event==='Gap').length,1)
assert.ok(rows.every(row=>row.Source==='SIMULATED' && row.Floor==="<office>;'=test"))
const readings=rows.filter(row=>row.Event==='Reading')
assert.equal(readings[0].SSID,"'=test")
assert.equal(readings[0]['Radio time (UTC)'],'2026-09-30T23:15:02.123456Z')
assert.equal(readings[1]['Radio time (UTC)'],'2026-10-01T00:15:02')
for (const i of [0,1,2,3,7,8,22,23]) assert.equal(readings[i]['Observed AP change'],'')
assert.equal(readings[7]['Reported state'],'disconnected')
assert.equal(readings[7]['RSSI (dBm)'],'')
assert.equal(readings[22].Message,'Permission denied')
assert.equal(readings[20].Placement,'Unplaced')
assert.equal(readings[20]['Estimated X'],'')
assert.equal(readings[20]['Tap X'],'')
assert.equal(readings[18]['Observed AP change'],'Yes')
assert.equal(readings[2].BSSID,'00:00:00:00:00:00')
assert.equal(readings.filter(r=>r['Observed AP change']==='Yes').length,1)
assert.equal(JSON.stringify(env.data),original)
// A different AP after a break: no count and no Yes, but the handover shows where.
s.readings[18].radio={status:'disconnected'}
const broken=run('doc=data;WalkReport').handover()
assert.match(broken,/AP changed during 1 break in the readings, 2[0-9] comparisons/)
assert.match(broken,/19 s · AP differs after a break/)
assert.doesNotMatch(broken,/Observed AP change|0 AP changes/)
assert.doesNotMatch(report.csv(),/"Yes"/)
console.log('Walk CSV and printable handover keep source, events, privacy, missing fields and unplaced readings.')
