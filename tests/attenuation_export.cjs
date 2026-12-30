const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const context=vm.createContext({exporter:'PiNT Beacon fixture',crypto:require('node:crypto').webcrypto, TextEncoder,
  document:{querySelector:()=>({href:''})}})
for (const script of ['core','lab_io','lab_run','radio','attenuation_model','attenuation_capture','attenuation_export','attenuation_views'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+script+'.js','utf8'),context)
const {AttFiles:files,AttCapture:c}=vm.runInContext('({AttFiles,AttCapture})',context)
const secret='=private(<img>, "customer")'
const bssid='02:00:00:12:34:56'
const t={source:'manual',ssid:secret,band:'5',bssid,channel:44,interface:secret,width:80,center:5210,frequency:5220,vendor:secret}
const pair={id:secret,target:t,position:secret,reference:c.manual(t,'-47,-47,-48'),obstructed:c.manual(t,'-65,-65,-68'),
  history:[],exclusion:'',duration:15,settle:3,repetitions:1,geometry:secret,power:13,dA:2,dB:4,compensate:true,
  floorA:secret,floorB:secret,vertical:0,offset:1,mount:secret,height:1.25,colocated:'unknown',
  pointA:{planId:secret,pinId:9,x:.5,y:.7},pointB:null}
const retry=structuredClone(pair.reference)
retry.status='invalid'
retry.reason=secret
Object.assign(retry.samples[0],{rssi:null,token:secret,reason:secret,band:secret,bssid:secret})
pair.history.push({side:'reference',capture:retry})
const p={id:'secret-id',name:secret,material:secret,category:secret,thickness:60,construction:secret,method:'sides',
  notes:secret,created:'2026-11-01T16:00:00Z',simulated:false,location:secret,pairs:[pair]}
const hidden=/private|customer|secret-id|02:00:00:12:34:56|2026-11-01/
const rows=text=>[...context.labRecords(text,128)].map(r=>r.row)
function records(text) {
  const [columns,...data]=rows(text)
  assert.equal(new Set(columns).size,columns.length)
  return data.map(row=>{
    assert.equal(row.length,columns.length)
    return Object.fromEntries(columns.map((k,i)=>[k,row[i]]))
  })
}
const distances={...p,pairs:[{...pair,dA:1,dB:1},{...pair,id:'other',dA:1,dB:3}]}
for (const redact of [true,false]) {
  const html=files.profile(distances,'html',redact)
  assert.match(html,/5 GHz · Adjusted · [^<]*Results differ by more than 6 dB\./)
  assert.match(html,/5 GHz · Observed · [^<]*Included pairs agree within 3 dB\./)
}
const before=JSON.stringify(p)
for (const kind of ['csv','raw','html']) {
  const redacted=files.profile(p,kind)
  assert.doesNotMatch(redacted,hidden)
  assert.match(redacted,/Redacted profile/)
  assert.match(redacted,/manual/i)
  const full=files.profile(p,kind,false)
  assert.match(full,/02:00:00:12:34:56/)
  if (kind==='html') {
    assert.match(full,/&lt;img&gt;/)
    assert.doesNotMatch(full,/<img>|<script>/)
    assert.match(full,/Observed 18 dB/)
    assert.match(full,/Adjusted 11\.98 dB/)
    assert.match(full,/Content-Security-Policy/)
    assert.match(redacted,/Exported by PiNT Beacon fixture/)
    continue
  }
  assert.match(full,/'=private/)
  const data=records(redacted)
  if (kind==='csv') {
    const r=data[0]
    assert.equal(r.observed_loss_dB,'18')
    assert.equal(r.reference_median_dBm,'-47')
    assert.equal(r.obstructed_median_dBm,'-65')
    assert.equal(r.band_observed_count,'1')
    assert.equal(r.band_adjusted_count,'1')
    assert.ok(Math.abs(+r.distance_adjusted_dB-11.9794)<.001)
  } else {
    assert.equal(data.length,9)
    assert.ok(data.every(r=>!r.started_UTC && !r.received_UTC && !r.observed_UTC))
    assert.equal(data[0].sample_state,'Rejected')
    assert.equal(data[0].rssi_dBm,'')
    assert.equal(data[0].rejected_reason,'Redacted')
    assert.equal(data[0].sample_band_GHz,'')
    assert.equal(data[0].capture,'Retained attempt 1')
    assert.equal(data[1].used_in_band_median,'no')
    assert.equal(data.at(-1).used_in_band_median,'yes')
    assert.equal(data.at(-1).rssi_dBm,'-68')
    assert.equal(data.at(-1).condition,'obstructed')
  }
}
assert.equal(JSON.stringify(p),before)
const other={...pair,exclusion:secret}
const two={...p,pairs:[pair,other]}
const excluded=records(files.profile(two,'csv'))[1]
assert.equal(excluded.observed_included,'no')
assert.equal(excluded.exclusion,'Redacted')
assert.equal(excluded.band_observed_count,'1')
assert.equal(excluded.band_observed_excluded,'1')
const material={id:'secret-id',name:secret,category:secret,thickness:60,method:'sides',construction:secret,
  location:secret,description:secret,notes:secret,profileIds:[p.id],imported:[]}
const csv=files.library([material],[two],'materials')
assert.doesNotMatch(csv,hidden)
assert.equal(records(csv)[0].observed_median_dB,'18')
assert.equal(records(csv)[0].pairs,'1')
const profile2={...p,id:'another-id',pairs:[{...pair,obstructed:c.manual(t,'-67,-67,-67')}]}
const combined={...material,profileIds:[p.id,profile2.id]}
const [both]=records(files.library([combined],[two,profile2],'materials'))
assert.equal(both.pairs,'2')
assert.equal(both.observed_median_dB,'19')
assert.equal(both.spread_dB,'2')
const missing={...p,pairs:[{...pair,obstructed:retry}]}
const [invalid]=records(files.library([material],[missing],'materials'))
assert.equal(invalid.observed_median_dB,'')
assert.equal(invalid.evidence,'No included measurements')
assert.equal(files.summaries(material,[missing]).assessments[0].quality,'Invalid')
assert.match(files.library([material],[two],'materials',false),/'=private/)
const json=files.library([material,material],[p],'json')
assert.doesNotMatch(json,hidden)
const [first,second]=files.parse(json)
assert.notEqual(first.id,second.id)
assert.equal(first.profileIds.length,0)
assert.equal(first.imported[0].source,'manual')
assert.equal(first.imported[0].median,18)
const noRedaction=files.library([material],[p],'json',false)
assert.match(noRedaction,/private/)
assert.doesNotMatch(noRedaction,/secret-id|02:00:00:12:34:56|2026-11-01|location|notes|profileIds|bssid/)
const [custom]=files.parse(noRedaction)
assert.equal(custom.name,secret)
assert.equal(custom.location,'')
assert.equal(custom.notes,'')
custom.profileIds.push(p.id)
const inherited=records(files.library([custom],[p],'materials'))
assert.equal(inherited.length,2)
assert.equal(inherited[0].evidence,'Workspace')
assert.equal(inherited[1].evidence,'Imported summary (unverified)')
assert.equal(inherited[0].pairs,'1')
assert.equal(files.parse(files.library([custom],[p],'json'))[0].imported.length,2)
// A change of width is beside the loss in each profile export. The library has only the rating to carry it.
const linked={...t,source:'link'}
const side=(rssi,width)=>({started:'2026-11-01T16:00:00Z',timeLimit:15,elapsed:15,status:'complete',reason:'',
  samples:Array.from({length:12},(_,i)=>({time:'2026-11-01T16:00:00Z',observedAt:null,elapsed:i,rssi,bssid,band:'5',channel:44,
    source:'link',freshness:'unknown',token:'',interface:secret,reason:'',...(width?{width}:{})}))})
for (const [b,changed] of [[20,true],[80,false],[null,false]]) {
  const profile={...p,pairs:[{...pair,target:linked,history:[],reference:side(-47,80),obstructed:side(-65,b)}]}
  const [r]=records(files.profile(profile,'csv'))
  assert.equal(r.observed_loss_dB,'18')
  assert.equal(r.observed_included,'yes')
  assert.equal(r.reference_width_MHz,'80')
  assert.equal(r.obstructed_width_MHz,b?String(b):'')
  assert.equal(r.quality,changed?'Poor':'Fair')
  assert.equal(/80 MHz for the reference and 20 MHz for the obstruction/.test(r.assessment),changed)
  assert.equal(records(files.profile(profile,'raw')).at(-1).sample_width_MHz,b?String(b):'')
  const html=files.profile(profile,'html')
  assert.equal(html.split('for the obstruction.').length-1,changed?1:0)
  if (changed) assert.match(html,/Observed 18 dB[^<]*<\/b><p><b>Channel width was 80 MHz/)
  assert.equal(html.includes('Obstructed · 15 s of 15 s · Channel width'),!!b)
  assert.equal(records(files.library([material],[profile],'materials'))[0].quality,r.quality)
  assert.equal(files.parse(files.library([material],[profile],'json'))[0].imported[0].quality,r.quality)
}
// The width at selection can differ from both captures.
const changedBeforeA={...pair,target:linked,history:[],reference:side(-47,20),obstructed:side(-65,20)}
const selected={...p,pairs:[changedBeforeA]}
const [row]=records(files.profile(selected,'csv'))
assert.deepEqual([row.width_MHz,row.reference_width_MHz,row.obstructed_width_MHz],['80','20','20'])
assert.match(row.assessment,/width_MHz.*at selection/)
assert.equal(row.quality,'Fair')
const report=files.profile(selected,'html')
assert.match(report,/Width at selection 80 MHz/)
assert.equal(report.match(/Channel width 20 MHz/g).length,2)
// Keep width columns numeric and preserve every reported width in the raw file.
const mixed=structuredClone(selected)
mixed.pairs[0].obstructed.samples.forEach((sample,i)=>{if (i%2) sample.width=80})
const [summary]=records(files.profile(mixed,'csv'))
assert.equal(summary.obstructed_width_MHz,'')
assert.match(summary.assessment,/Mixed channel widths/)
assert.equal(summary.band_observed_quality,'Poor')
assert.equal(summary.observed_included,'yes')
assert.deepEqual(records(files.profile(mixed,'raw')).slice(-2).map(r=>r.sample_width_MHz),['20','80'])
assert.match(files.profile(mixed,'html'),/Obstructed · 15 s of 15 s · Channel width Mixed/)
const {AttViews,AttModel}=vm.runInContext('({AttViews,AttModel})',context)
const sides=[mixed.pairs[0].reference,mixed.pairs[0].obstructed]
assert.match(AttViews.stats(...sides.map(AttModel.stats),sides.map(AttModel.width)),/<td>20 MHz<\/td><td>Mixed<\/td>/)
const partial=structuredClone(mixed)
partial.pairs[0].reference=null
const [incomplete]=records(files.profile(partial,'csv'))
assert.equal(incomplete.observed_loss_dB,'')
assert.equal(incomplete.obstructed_width_MHz,'')
assert.match(incomplete.assessment,/Mixed channel widths in the obstructed capture/)
const demoTarget={...t,source:'demo'}
const simulated={...p,simulated:true,pairs:[{...pair,target:demoTarget,history:[],
  reference:c.example(1,'reference',demoTarget),obstructed:c.example(1,'obstructed',demoTarget)}]}
for (const kind of ['csv','raw','html']) {
  const text=files.profile(simulated,kind)
  assert.match(text,/SIMULATED/)
  assert.doesNotMatch(text,hidden)
  if (kind!=='html') assert.ok(records(text).every(row=>row.mode==='SIMULATED'))
  assert.throws(()=>files.profile({...simulated,simulated:false},kind),/separate/)
}
assert.throws(()=>files.library([material],[simulated],'json'),/field/)
assert.throws(()=>files.library([material],[],'json'),/links/)
assert.throws(()=>files.parse(json,1999),/2,000/)
assert.throws(()=>files.parse('not json'),/syntax/)
assert.throws(()=>files.parse('x'.repeat(8*1024*1024+1)),/8 MiB/)
function bad(change) {
  const file=JSON.parse(json)
  const m=file.materials[1]
  change(file,m,m.summaries[0])
  assert.throws(()=>files.parse(JSON.stringify(file)),/field material|entry 2/)
}
bad(f=>f.schema='other')
bad(f=>f.origin='simulated')
bad((_,m)=>m.name=' ')
bad((_,m)=>m.profileIds=['other'])
bad((_,m)=>m.thickness=-1)
bad((_,m)=>m.method='constructor')
bad((_,m)=>m.description='x'.repeat(2001))
bad((_,m)=>m.summaries=Array(301).fill(m.summaries[0]))
bad((_,m)=>m.summaries[0].quality='Invalid')
bad((_,m,s)=>s.band='7')
bad((_,m,s)=>s.source='demo')
bad((_,m,s)=>s.median='18')
bad((_,m,s)=>s.median=999)
bad((_,m,s)=>s.spread=2)
bad((_,m,s)=>s.count=1.5)
bad((_,m,s)=>s.bssid=bssid)
bad((_,m)=>Object.defineProperty(m,'__proto__',{value:{x:1},enumerable:true}))
console.log('Attenuation exports, privacy, isolated material summaries and strict JSON import passed.')
