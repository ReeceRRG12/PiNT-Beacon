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

// performance.now() stops while a Mac sleeps. The wall clock doesn't.
const page={note:{value:' Door opened '}}, nodes={}
let mono=0, wall=Date.parse('2026-12-02T10:00:00Z'), committed=0, message=''
Object.assign(lab,{performance:{now:()=>mono},clearInterval(){},setIntervalSeconds(n){lab.interval=n},changed(){},
  toast(text){message=text},labCommit(){committed++},interval:0,
  $:key=>key==='#lab-note'?page.note:nodes[key]??={}})
vm.runInContext('Date.now=()=>wallNow()',Object.assign(lab,{wallNow:()=>wall}))
function timed() {
  const run=lab.labAttempt(e,slot)
  Object.assign(run,{startedAt:new Date(wall).toISOString(),scanPause:15})
  lab.session={run,origin:mono,wall,checkpoint:-10}
  vm.runInContext('labActive=session',lab)
  return run
}
function pass(seconds,asleep=0) {
  mono+=seconds*1000
  wall+=(seconds+asleep)*1000
  lab.labTick()
}
const slept=timed()
pass(9);pass(21)
assert.equal([slept.status,slept.elapsed].join(),'measuring,20')
pass(.2,600)
assert.equal([slept.status,slept.elapsed,slept.end,lab.interval,committed].join(),'interrupted,20,,15,1')
assert.equal(slept.notes[0].text,'Door opened')
assert.match(slept.notes[1].text,/slept or its clock moved 600 s ahead.*no longer reliable/)
assert.match(message,/Run interrupted/)
assert.equal(vm.runInContext('labActive',lab),null)
const moved=timed()
pass(30);pass(1,-3600)
assert.equal(moved.status,'interrupted')
assert.match(moved.notes.at(-1).text,/moved 3600 s back/)
// Slow timers, a stopped page and small corrections are still a complete run.
page.note.value=''
const steady=timed()
pass(12,1.5);pass(60,.5);pass(58)
assert.equal([steady.status,steady.elapsed,steady.end].join(),'completed,120,'+new Date(Date.parse(steady.startedAt)+130000).toISOString())
assert.equal(steady.notes.map(n=>n.text).join(),'Beacon’s timer stopped for up to 60 s. If the laptop slept, check the readings from that time.')
// On Windows both clocks run on through sleep, so the gap is the only sign.
const windows=timed()
for (let i=0;i<20;i++) pass(1)
pass(600)
assert.equal([windows.status,windows.elapsed,windows.notes.length].join(),'completed,120,1')
assert.match(windows.notes[0].text,/up to 600 s/)
const smooth=timed()
for (let i=0;i<130;i++) pass(1)
assert.equal([smooth.status,smooth.notes.length].join(),'completed,0')
const quit=timed()
pass(20);mono+=100;wall+=900000
lab.labTick('cancel')
assert.equal(quit.status,'cancelled')
console.log('Lab timer, recovery and observer checks passed.')
