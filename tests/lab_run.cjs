// Run the clock deterministically without a window, network or device.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const lab=vm.createContext({
  crypto:require('node:crypto').webcrypto,clock:()=> '2026-12-01T23:59:55.000Z'
})
for (const file of ['lab_run','lab_plan'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'),lab)

const e=lab.labNew(), slot=e.schedule[0]
const first=lab.labAttempt(e,slot), second=lab.labAttempt(e,slot)
assert.notEqual(first.id,second.id)
assert.equal(first.repetitionId,second.repetitionId)
e.aps[0].power='10 dBm'
assert.equal(first.config.aps[0].power,'')
e.runs.push(first,second)
assert.equal(lab.labAdvance(first,9.999),false)
assert.equal(first.status,'warmup')
assert.equal(first.start,null)
assert.equal(lab.labAdvance(first,10),false)
assert.equal(first.status,'measuring')
assert.equal(first.start,'2026-12-02T00:00:05.000Z')
assert.equal(lab.labAdvance(first,12.5),false)
assert.equal(first.elapsed,2.5)
const persisted=lab.labCopy(e)
lab.labRecover([persisted])
assert.equal(persisted.runs[0].status,'interrupted')
assert.equal(persisted.runs[1].status,'interrupted')
assert.equal(persisted.runs[0].elapsed,2.5)
assert.equal(persisted.runs[0].end,null)
assert.equal(lab.labAdvance(first,140),true)
assert.equal(first.elapsed,120)
assert.equal(first.end,'2026-12-02T00:02:05.000Z')
assert.equal(lab.labAdvance(second,15.75,true),true)
assert.equal(second.elapsed,5.75)
first.status='completed'
second.status='cancelled'
lab.labRecover([e])
assert.equal(first.status,'completed')
assert.equal(second.status,'cancelled')
assert.throws(()=>lab.labExternalRun(e,slot,null,''))
assert.throws(()=>lab.labExternalRun(e,slot,first.end,first.start))
first.observer=[
  {time:first.start,interface:'wifi1',bssid:'aa',band:'2.4',channel:1},
  {time:first.start,interface:null,bssid:null,band:null,channel:null},
  {time:first.end,interface:'wifi2',bssid:'bb',band:'5',channel:36}
]
assert.equal(lab.labLinkChanges(first).map(x=>x.key).sort().join(','),'band,bssid,channel,interface')
console.log('Lab timer, recovery and observer checks passed.')
