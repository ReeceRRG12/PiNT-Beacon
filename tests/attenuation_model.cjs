// Deterministic measurements, no DOM, hardware, permissions or timers.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const start=Date.UTC(2026,10,5)
const iso=seconds=>new Date(start+seconds*1000).toISOString()
const ctx=vm.createContext({clock:()=>iso(0)})
for (const file of ['radio','attenuation_model','attenuation_capture'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'),ctx)
const model=vm.runInContext('AttModel',ctx), capture=vm.runInContext('AttCapture',ctx)
const target={source:'scan',ssid:'Dock',bssid:'02:00:00:00:00:01',band:'5',channel:44,
  width:80,center:5210,frequency:5220,vendor:'',interface:'Radio 1'}
const manual={...target,source:'manual',channel:null,interface:''}
const demo={...target,source:'demo'}
const link={...target,source:'link'}
const empty=()=>({started:iso(0),timeLimit:15,elapsed:15,status:'complete',reason:'',samples:[]})
function reading(n,rssi,t,changes={}) {
  const {bssid,channel,band,source,interface:adapter}=t
  return {bssid,channel,band,source,interface:adapter,rssi,elapsed:n%20,time:iso(n+.1),
    token:source==='scan'?String(n+1):'',freshness:source==='link'?'unknown':'fresh',
    observedAt:source==='scan'?iso(n).replace('Z','+00:00'):null,...changes}
}
function series(values,offset=0,t=target) {
  const c={...empty(),started:iso(offset)}
  const seen=new Set()
  values.forEach((r,i)=>model.record(c,t,reading(offset+i,r,t),seen))
  return c
}
const constant=(r=-47,n=12)=>Array(n).fill(r)
const pair=(a=constant(),b=constant(-65),t=target)=>({
  id:'pair',position:'Left',target:t,duration:15,settle:3,repetitions:1,power:null,dA:null,dB:null,compensate:false,
  floorA:'First',floorB:'Second',vertical:3,offset:0,mount:'',height:1.2,geometry:'',colocated:'unknown',
  pointA:{planId:'a',pinId:42,x:0,y:1},pointB:{planId:'b',pinId:null,x:.5,y:.75},
  reference:series(a,0,t),obstructed:series(b,20,t),history:[],exclusion:''
})
function demoPair(i) {
  return {...pair([],[],demo),reference:capture.example(i,'reference',demo),
    obstructed:capture.example(i,'obstructed',demo)}
}
const measured=pair()
const external={...pair([],[],manual),reference:capture.manual(manual,'-47, -47; -46'),
  obstructed:capture.manual(manual,'-65 -65 -64')}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' differs from '+b)
const stats=model.stats(series([-48,-50,-42,-51]))
assert.equal(stats.count,4)
assert.equal(stats.min,-51)
assert.equal(stats.max,-42)
assert.equal(stats.median,-49)
assert.equal(stats.mean,-47.75)
assert.equal(stats.iqr,3.75)
close(stats.sd,Math.sqrt(48.75/3))
assert.equal(stats.duration,3)
assert.equal(stats.cadence,1)
assert.equal(model.stats(series([-51])).sd,null)
assert.equal(model.stats(series([-51])).cadence,null)
assert.equal(model.stats(null).median,null)
assert.equal(model.stats(series([null,0,10,-201,Infinity,NaN])).count,0)
const timed=series([-48,-50,-42])
timed.samples[1].elapsed=4
timed.samples[2].elapsed=10
assert.equal(model.stats(timed).cadence,1)
for (const s of timed.samples) s.observedAt=null
assert.equal(model.stats(timed).cadence,5)
assert.equal(model.result(external).reference.duration,null)
assert.equal(model.result(external).obstructed.cadence,null)
assert.equal(model.result(external).loss,18)

const regular=model.result(measured)
assert.equal(regular.loss,18)
assert.equal(regular.quality,'Good')
assert.equal(regular.correction,null)
assert.equal(regular.adjusted,null)
assert.equal(model.result({...measured,summary:{loss:80}}).loss,18)
assert.equal(model.result(pair([-47,-47,-4],[-65,-65,-65])).loss,18)
const compensated={...measured,compensate:true,dA:3,dB:6}
const corrected=model.result(compensated)
close(corrected.correction,6.020599913279624)
close(corrected.adjusted,11.979400086720375)
assert.equal(corrected.loss,18)
close(model.distance(6,3),-corrected.correction)
assert.equal(model.distance(3,3),0)
for (const invalid of [null,undefined,'3',0,-1,NaN,Infinity,-Infinity]) {
  assert.throws(()=>model.distance(invalid,1))
  assert.throws(()=>model.distance(1,invalid))
  const r=model.result({...compensated,dA:invalid})
  assert.equal(r.loss,18)
  assert.equal(r.adjusted,null)
}
const stronger=pair(constant(-65),constant(-47))
assert.equal(model.result(stronger).loss,-18)
assert.match(model.result(stronger).reasons.join(' '),/stronger/)
assert.equal(model.result(pair([],[-65])).loss,null)
assert.equal(model.result(pair([null,null],[-65])).loss,null)
for (const [n,quality] of [[1,'Inconclusive'],[2,'Poor'],[4,'Poor'],[5,'Fair'],[9,'Fair'],[10,'Good']]) {
  const p=pair(constant(-47,n))
  assert.equal(model.result(p).quality,quality)
  assert.equal(model.included(p),n>1)
}
for (const [missing,quality] of [[1,'Good'],[2,'Fair'],[3,'Fair'],[4,'Poor']]) {
  const signal=constant()
  signal.fill(null,0,missing)
  const r=model.result(pair(signal))
  assert.equal(r.quality,quality)
  assert.equal(r.reference.missing,missing)
}
for (const [variation,quality] of [[1,'Good'],[3,'Fair'],[7,'Poor']])
  assert.equal(model.result(pair(constant().map((r,i)=>r+(i%2?variation:-variation)))).quality,quality)
assert.equal(model.result(pair(constant(),constant(-65),link)).quality,'Fair')

// A change of channel width warns and lowers the rating. It never blocks the loss, and unknown is not a change.
function wide(a,b) {
  const p=pair()
  for (const [side,widths] of [['reference',a],['obstructed',b]])
    p[side].samples.forEach((s,i)=>{if (widths[i%widths.length]) s.width=widths[i%widths.length]})
  return p
}
const narrowed=wide([80],[20])
assert.equal(model.result(narrowed).loss,18)
assert.equal(model.result(narrowed).quality,'Poor')
assert.match(model.result(narrowed).reasons.join(' '),/80 MHz for the reference and 20 MHz for the obstruction/)
assert.equal(model.aggregate([narrowed]).median,18)
for (const [a,b] of [[[80],[80]],[[80],[null]],[[null],[20]],[[null],[null]],[[80],[80,80,80,20]],[[80,null],[80]]]) {
  const r=model.result(wide(a,b))
  assert.equal(r.quality,'Good',JSON.stringify([a,b]))
  assert.doesNotMatch(r.reasons.join(' '),/width/i)
}
// A tie is mixed regardless of which width was seen first. It still contributes a loss.
for (const widths of [[80,20],[20,80],[40,80,20],[20,null,80]]) {
  const mixed=wide([80],widths)
  const r=model.result(mixed)
  assert.equal(r.quality,'Poor')
  assert.match(r.reasons.join(' '),/Mixed channel widths.*obstructed/)
  assert.equal(model.aggregate([mixed]).median,18)
  assert.equal(model.widthChange(mixed),model.widthChange(wide([80],[...widths].reverse())))
}
assert.match(model.widthChange(wide([20,80],[null])),/Mixed channel widths.*reference/)
assert.match(model.widthChange(wide([80,20],[20,80])),/Mixed channel widths.*both/)
assert.equal(model.width(wide([80],[20,40,80,80]).obstructed),80)
const rejected=wide([80],[80])
for (let i=0;i<20;i++) rejected.obstructed.samples.push({...reading(40+i,-65,target),reason:'Cached observation.',width:20})
assert.equal(model.width(rejected.obstructed),80)
assert.equal(model.widthChange(rejected),'')
const stopped=wide([80],[20])
stopped.obstructed.status='interrupted'
assert.equal(model.result(stopped).loss,null)
assert.doesNotMatch(model.result(stopped).reasons.join(' '),/width/i)

const c=empty(), seen=new Set()
function add(index,changes={}) {
  return model.record(c,target,reading(index,-47,target,changes),seen)
}
assert.equal(add(0).reason,'')
assert.match(add(1,{token:'1'}).reason,/Repeated/)
assert.match(add(2,{freshness:'cached'}).reason,/Cached/)
assert.equal(add(3).reason,'')
assert.equal(model.stats(c).count,2) // same RSSI, two distinct observations
assert.equal(model.stats(c).fresh,2)
assert.match(add(4,{observedAt:iso(-1)}).reason,/predates/)
assert.match(add(5,{observedAt:iso(6)}).reason,/ahead/)
const unknown={observedAt:null,token:'',freshness:'unknown'}
assert.equal(add(6,unknown).reason,'')
assert.match(add(7,unknown).reason,/Repeated scan/)
assert.equal(add(8,{...unknown,rssi:-48}).reason,'')
assert.equal(model.stats(c).count,4)
assert.equal(model.stats(c).fresh,2)
const retry=empty()
model.record(retry,target,reading(9,-47,target,unknown),seen)
assert.equal(model.stats(retry).count,1)
model.record(retry,target,reading(10,-51,target,unknown),seen)
const overlap={...measured,reference:c,obstructed:retry}
assert.equal(model.stats(retry).median,-49)
assert.equal(model.result(overlap).loss,null)
assert.equal(model.result(overlap).quality,'Inconclusive')
assert.equal(model.aggregate([overlap]).count,0)
const stale=pair()
model.record(stale.obstructed,target,reading(32,-65,target,{freshness:'cached'}),new Set())
assert.equal(model.result(stale).quality,'Inconclusive')
assert.equal(model.result(stale).loss,null)
assert.equal(model.aggregate([stale]).count,0)
assert.match(model.result(stale).reasons.join(' '),/cached entry/)
const reused=pair()
reused.obstructed.samples[0].token=reused.reference.samples[0].token
assert.equal(model.result(reused).quality,'Invalid')
assert.equal(model.aggregate([reused]).count,0)

for (const change of [{bssid:'02:00:00:00:00:22'},{band:'6'},{channel:36},{source:'link'},
                        {bssid:''},{interface:'Radio 2'}]) {
  const bad=pair()
  const s=model.record(bad.obstructed,target,reading(12,-40,target,change),new Set())
  assert.ok(s.reason)
  assert.equal(bad.obstructed.status,'invalid')
  assert.equal(model.result(bad).loss,null)
  assert.equal(model.aggregate([measured,bad]).count,1)
  // A restored capture with a false completed flag must still fail.
  bad.obstructed.status='complete'
  s.reason=''
  assert.equal(model.result(bad).quality,'Invalid')
  assert.equal(model.included(bad),false)
}
for (const status of ['cancelled','interrupted','invalid']) {
  const p=pair()
  p.reference.status=status
  assert.equal(model.result(p).quality,'Invalid')
  assert.equal(model.aggregate([p]).median,null)
}
assert.match(model.result(demoPair(7)).reasons.join(' '),/no longer observed/)
for (const [i,loss] of [4,18,31,13,22,9,null,null,-4].entries())
  assert.equal(model.result(demoPair(i)).loss,loss)
assert.equal(model.result(demoPair(5)).quality,'Poor')
assert.equal(model.result(demoPair(6)).quality,'Invalid')
const excluded={...stronger,exclusion:'Moved during capture'}
const two=pair(constant(-47),constant(-67))
const aggregate=model.aggregate([measured,two,excluded,demoPair(6)])
assert.equal(aggregate.median,19)
assert.equal(aggregate.max,20)
assert.equal(aggregate.min,18)
assert.equal(aggregate.spread,2)
assert.equal(aggregate.count,2)
assert.equal(aggregate.excluded,2)
assert.equal(model.aggregate([excluded]).count,0)
assert.equal(model.aggregate([measured,pair([-47],[-65])]).count,1)
assert.equal(model.aggregate([measured,compensated],true).median,corrected.adjusted)
assert.equal(model.aggregate([measured,compensated],true).excluded,1)
for (const [spread,status] of [[3,'Good'],[4,'Fair'],[6,'Fair'],[7,'Poor']])
  assert.equal(model.aggregate([measured,pair(constant(),constant(-65-spread))]).quality,status)
// A spread of exactly 3 or 6 dB is within the limit, however the arithmetic falls.
const apart=(loss,dA,dB)=>({...pair(constant(),constant(-47-loss)),compensate:true,dA,dB})
for (const [a,b,dA,dB,status] of [[14,20,2,3,'Fair'],[17,20,1,1.5,'Good'],[14,20.1,2,3,'Poor'],[17,20.1,1,1.5,'Fair']])
  for (const adjusted of [false,true])
    assert.equal(model.aggregate([apart(a,dA,dB),apart(b,dA,dB)],adjusted).quality,status,[a,b,adjusted].join())
const tied=model.result(pair([-40.1,-40.1],[-40.3,-39.9]))
assert.equal(tied.loss.toFixed(1),'0.0')
assert.doesNotMatch(tied.reasons.join(' '),/stronger/)
assert.equal(model.aggregate([measured,demoPair(0)],false,true).quality,'Invalid')
assert.equal(model.aggregate([measured,external]).count,0)
assert.equal(model.aggregate([measured,external],false,true).quality,'Poor')
const six=pair(constant(),constant(-58),{...target,band:'6',channel:5,bssid:'02:00:00:00:00:06'})
assert.equal(model.aggregate([measured,six],false,true).count,0)
for (const [band,loss] of [['2.4',null],['5',18],['6',11]])
  assert.equal(model.aggregate([measured,six].filter(p=>p.target.band===band)).median,loss)

// Exercise both language runtimes on precisely the same evidence.
if (process.argv.includes('--workspace')) {
  const profile=(id,p,simulated=false)=>({
    id,simulated,name:'Window',location:'Dock',category:'Marine',material:'Glass',thickness:18,
    construction:'Toughened',method:'sides',notes:'',created:iso(0),pairs:[{...p,summary:model.result(p)}]
  })
  const material={id:'glass',name:'Glass',category:'Marine',description:'',thickness:18,construction:'Toughened',
    method:'sides',created:iso(0),modified:iso(10),location:'',notes:'',profileIds:['baseline','manual'],
    imported:[{band:'6',source:'manual',median:-4,count:3,spread:4,quality:'Fair'}]}
  const profiles=[profile('baseline',compensated),profile('manual',external),profile('link',pair(constant(),constant(-65),link))]
  const untimed=pair([],[])
  const unverified=new Set()
  for (const n of [0,1,2,20,21,22]) {
    const s=reading(n,n<20?-47-n:-65-(n-20),target,unknown)
    model.record(n<20?untimed.reference:untimed.obstructed,target,s,unverified)
  }
  profiles.push(profile('macscan',untimed),profile('width',narrowed))
  for (let i=0;i<9;i++) profiles.push({...profile('case'+i,demoPair(i),true),example:i})
  console.log(JSON.stringify({version:1,profiles,materials:[material]}))
} else console.log('Attenuation observations, signed loss, stability and aggregation passed.')
