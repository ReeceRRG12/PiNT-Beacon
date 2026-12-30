const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const env=vm.createContext({document:{querySelector:()=>({href:''})}})
for (const file of ['core','demo','walk_model'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'),env)
const model=vm.runInContext('WalkModel',env)
assert.equal(model.validRadio({}),false)
assert.equal(model.validRadio({status:'connected',bssid:3}),false)
assert.equal(model.validRadio({status:'connected',rssi:-54,noise:null}),true)
const demo=()=>env.exampleWalk({status:'connected',noise:-95,bssid:'02:00:00:00:00:01'},{bssid:'02:00:00:00:00:02'})
const walk=demo(),s=walk.segments[0]
const projection=()=>model.derive(walk)
let view=projection()
const at=i=>view.samples[i]
assert.ok(Math.abs(at(5).pos.x-(.15+.675)/2)<1e-12)
assert.equal(at(5).pos.y,.44)
assert.equal(at(20).pos.x,.675)
assert.ok(Math.abs(at(20).pos.y-(.44+.82)/2)<1e-12)
assert.ok(view.samples.every(e=>e.pos.x===.675 || e.pos.y===.44))
assert.equal(view.samples.filter(e=>e.change).length,1)
assert.equal(view.samples.filter(e=>e.unseen).length,0)
assert.equal(at(0).comparable,false)
assert.equal(at(1).comparable,true)
assert.equal(at(1).change,false)
assert.equal(at(18).comparable,true)
assert.equal(at(18).change,true)
for (const uncertain of [{bssid:'00:00:00:00:00:00'},{bssid:'01:00:00:00:00:01'},{bssid:'unknown'},
                         {link_warning:'Uncertain'},{freshness:'cached'}]) {
  const test=demo(),readings=test.segments[0].readings
  Object.assign(readings[3].radio,{bssid:readings[18].radio.bssid},uncertain)
  Object.assign(readings[17].radio,uncertain)
  const samples=model.derive(test).samples
  assert.equal(samples.filter(e=>e.change).length,0)
  // The AP differs after the uncertain reading, so it changed during the break.
  assert.deepEqual(Array.from(samples.flatMap((e,i)=>e.unseen?[i]:[])),[18])
  for (const i of [3,4,17,18]) assert.equal(samples[i].comparable,false)
}
assert.equal(view.events.find(e=>e.kind==='Marked dropout').row.ms,14500)
const raw=JSON.stringify(s.readings)
const tail=s.taps.pop()
assert.equal(projection().samples[20].placement,'Unplaced')
s.taps.push(tail)
s.taps[1].x=.5
assert.ok(Math.abs(projection().samples[5].pos.x-.325)<1e-12)
assert.equal(JSON.stringify(s.readings),raw)
s.taps.splice(1,0,{...s.taps[0]}, {...s.taps[0],ms:2000})
view=projection()
assert.equal(view.legs[0].broken,true)
assert.equal(at(0).pos,undefined)
assert.equal(at(1).pos.x,.15)
s.readings[17].radio={status:'disconnected'}
view=projection()
assert.equal(at(18).change,false)
assert.equal(at(17).placement,'Estimated')
s.readings[17].radio={status:'unavailable',message:'Permission denied'}
view=projection()
assert.equal(at(20).placement,'Unplaced · gap')
assert.equal(view.gaps.length,1)
assert.equal(at(18).unseen,true)
assert.equal(at(5).placement,'Estimated')
s.readings.splice(16,3)
view=projection()
assert.equal(view.gaps[0].reason,'No readings')
assert.equal(at(16).change,false)
assert.equal(view.legs.at(-1).broken,true)
const resumed=demo()
resumed.segments=[{...s,taps:[s.taps[0]],readings:s.readings.slice(0,3),dropouts:[],
  end:{ms:3000,reason:'pause'}},{...s,start:{ms:9000},taps:s.taps.slice(-2),readings:s.readings.slice(9)}]
const split=model.derive(resumed)
assert.equal(split.legs.length,1)
assert.equal(split.samples[2].pos,undefined)
assert.equal(split.samples[3].pos,undefined)
const interrupted=demo()
delete interrupted.finish
delete interrupted.segments[0].end
interrupted.segments[0].readings.length=2
assert.equal(model.derive(interrupted).samples[1].placement,'Unplaced · gap')
console.log('Timed walk placement, corrections, gaps and segment boundaries passed.')
