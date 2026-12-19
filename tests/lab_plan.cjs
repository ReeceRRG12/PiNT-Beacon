// Offline template, scheduling and plan edit checks.
const fs = require('node:fs')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const copy = value => JSON.parse(JSON.stringify(value))
let fields=[], current
const plan = {
  labId:randomUUID, labCopy:copy, labExperiment:()=>current,
  labCommit:tab=>assert.equal(tab,'plan'), $$:()=>fields, $:()=>null, confirm:()=>true
}
vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/lab_plan.js','utf8'),plan)
const {labNew,labSchedule,labDuplicate,labPlanAction}=plan
const sequence=e=>Array.from(e.schedule,r=>e.scenarios.findIndex(s=>s.id===r.scenarioId))

for (const [band,a,b] of [['5',36,44],['2.4',1,11]]) {
  const e=labNew('standard',band)
  assert.equal(e.band,band)
  assert.equal(e.warmup,10)
  assert.equal(e.duration,120)
  assert.equal(e.repetitions,5)
  assert.equal(e.schedule.length,30)
  assert.equal(e.aps.length,2)
  assert.ok(e.aps.every(ap=>ap.width===20))
  assert.notEqual(e.aps[0].ssid,e.aps[1].ssid)
  assert.ok(e.scenarios.every(s=>s.channelA===a))
  assert.deepEqual(Array.from(e.scenarios,s=>[s.loadA,s.loadB,s.channelB]),[
    ['loaded','off',a],['off','loaded',a],['off','loaded',b],
    ['loaded','idle',a],['loaded','loaded',a],['loaded','loaded',b]
  ])
  assert.equal(e.baselineId,e.scenarios[5].id)
  for (const kind of ['ofdma','wifi']) {
    const pilot=labNew(kind,band,true)
    assert.ok(pilot.duration<e.duration && pilot.warmup<e.warmup)
    assert.equal(pilot.schedule.length,8)
    assert.equal(pilot.repetitions,1)
    assert.ok(pilot.aps.every(ap=>pilot.clients.filter(c=>c.apId===ap.id).length===2))
    if (kind==='wifi') {
      assert.match(pilot.name,/Wi-Fi mode comparison/)
      assert.ok(pilot.scenarios.every(s=>s.ofdma==='unknown'))
    }
    for (const profile of ['Small packets','Bulk transfer']) {
      const cells=pilot.scenarios.filter(s=>s.profile===profile)
      assert.equal(cells.length,4)
      assert.ok(cells.every(s=>s.loadA==='loaded' && s.loadB==='loaded' && s.offered===cells[0].offered))
      assert.equal(new Set(cells.map(s=>[s.channelB,kind==='wifi'?s.wifiMode:s.ofdma].join('/'))).size,4)
    }
  }
}

const experiment=labNew()
experiment.repetitions=6
experiment.schedule=labSchedule(experiment)
const order=sequence(experiment)
for (let i=0;i<6;i++) {
  assert.equal(new Set(order.slice(i*6,i*6+6)).size,6)
  assert.equal(new Set(order.filter((_,j)=>j%6===i)).size,6)
}
const before=experiment.schedule
experiment.order='shuffled'
experiment.schedule=labSchedule(experiment)
assert.notDeepEqual(sequence(experiment),order)
for (const slot of before) {
  assert.ok(experiment.schedule.some(r=>r.id===slot.id && r.round===slot.round && r.scenarioId===slot.scenarioId))
}
assert.deepEqual(copy(labSchedule(experiment)),copy(experiment.schedule))
assert.notDeepEqual(copy(labSchedule({...experiment,seed:'a different seed'})),copy(experiment.schedule))
experiment.runs=[{scenarioId:experiment.scenarios[0].id,round:1}]
experiment.simulated=true
const duplicate=labDuplicate(experiment)
assert.equal(duplicate.simulated,true)
assert.equal(duplicate.runs.length,0)
assert.notEqual(duplicate.id,experiment.id)
assert.deepEqual(sequence(duplicate),sequence(experiment))
assert.equal(duplicate.baselineId,duplicate.scenarios[5].id)
for (const key of ['clients','aps','scenarios','schedule']) {
  assert.equal(new Set([...experiment[key],...duplicate[key]].map(x=>x.id)).size,2*experiment[key].length)
}
assert.ok(duplicate.clients.every(client=>duplicate.aps.some(ap=>ap.id===client.apId)))
duplicate.clients[0].name='Changed'
assert.notEqual(duplicate.clients[0].name,experiment.clients[0].name)

current=experiment
labPlanAction('lpRemoveScenario','0') // used by an attempt
labPlanAction('lpRemoveScenario','5') // baseline
assert.equal(current.scenarios.length,6)
labPlanAction('lpRemoveScenario','1')
assert.equal(current.scenarios.length,5)
assert.equal(current.schedule.length,30)
function edit(cmd,arg,data) {
  fields=Object.entries(data).map(([k,v])=>({
    id:'lp-'+k,type:typeof v==='number'?'number':'text',value:String(v),reportValidity:()=>true
  }))
  labPlanAction('lpSave'+cmd,arg)
}
edit('Timing','',{baselineId:current.scenarios[1].id})
assert.equal(current.baselineId,current.scenarios[1].id)
current=labNew('wifi','5')
edit('Method','',{name:current.name,band:'2.4'})
assert.ok(current.scenarios.every(s=>s.channelA===1 && [1,11].includes(s.channelB) && s.wifiMode!=='802.11ac'))
const first=current.scenarios[0].id
edit('Scenario','0',{name:'Custom',channelA:6})
assert.equal(current.scenarios[0].id,first)
assert.equal(current.scenarios[0].channelA,6)

// Render the actual helpers without a web view. Names are also used in
// attribute values, where a quote must not end an accessible button label.
const dialog={open:true,querySelector:()=>null}
const ui=vm.createContext({document:{querySelector:()=>dialog}})
for (const source of ['core','lab_plan'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+source+'.js','utf8'),ui)
const hostile='"><img src=x onerror=alert()>'
current.simulated=true
current.runs.push({scenarioId:current.scenarios[0].id,round:1})
current.scenarios[0].name=hostile
current.clients[0].name=hostile
current.criteria=hostile
assert.ok(!ui.labPlan(current).includes(hostile))
ui.labPlanDialog(current,'Method')
assert.match(dialog.innerHTML,/SIMULATED/)
assert.match(dialog.innerHTML,/id="lp-criteria" disabled/)
assert.match(dialog.innerHTML,/id="lp-hypothesis" disabled/)
assert.ok(!dialog.innerHTML.includes(hostile))
ui.labPlanDialog(current,'Scenario','0')
assert.ok(!dialog.innerHTML.includes(hostile))
assert.ok(!dialog.innerHTML.includes('lpRemove'))
ui.labPlanDialog(current,'Timing')
assert.match(dialog.innerHTML,/id="lp-baselineId"/)
console.log('Lab template, editor, duplication and schedule checks passed.')
