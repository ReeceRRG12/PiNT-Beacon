// Window-only state machine. No native bridge, listeners, probes or files.
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const notes=[], state={active:false,started:false,missing:[],warnings:[],peers:[],group:''}
const run={status:'planned',flow:{code:'DEMO',records:[]},config:{},notes}
const calls=[]
let status=state, savedOk=true, callback, directed=false, typed
const context=vm.createContext({
  desktop:true,prefs:{},page:'lab',isDemo:()=>false,labActive:null,refreshing:false,saved:true,dirty:false,
  draw:()=>{},dlg:{close:()=>{}},clock:()=>new Date().toISOString(),confirm:()=>true,
  document:{addEventListener:(type,fn)=>{ if (type==='input') typed=fn }},
  $:k=>k==='#fc-consent'?{checked:true}:null,changed:()=>{ context.dirty=!savedOk },
  interval:15,setIntervalSeconds:n=>{ context.interval=n },setTimeout:fn=>{callback=fn},clearTimeout:()=>{},
  ipClients:()=>[{id:'A'},{id:'B'}],flowReview:(documents,e,r,mapping)=>{
    assert.equal(r,run)
    assert.deepEqual({...mapping},{one:'A',two:'B'})
    assert.equal(documents.length,3)
  },
  api:()=>({flow_control:async (cmd,data)=>{
    calls.push(cmd)
    if (cmd==='start') {
      assert.equal(run.flow.managedStarted,true)
      assert.equal(context.interval,0)
      assert.equal(data.ticket,'single-use')
      status={...state,group:'group-id',active:true,started:true,state:'Preparing'}
      if (directed) throw Error('Lost reply')
      return status
    }
    if (cmd==='status') return status
    if (cmd==='cancel') return status={...status,cancelled:true}
    if (cmd==='results') return [{},{},{}]
    if (cmd==='close') return
    throw Error('unexpected bridge action')
  }})
})
vm.runInContext(fs.readFileSync(__dirname+'/../ui/flow_control.js','utf8'),context)
const invoke=(cmd,e={})=>context.flowControlAction('flowControl'+cmd,'',e,run)
const session=()=> {
  context.session={state,run,assignments:['one','two'],review:{ticket:'single-use'}}
  vm.runInContext('flowSession=session',context)
}
async function test() {
  Object.assign(context,{esc:String,alertBox:String,btn:(action,label)=>label+' '+action})
  const roster=context.fcRoster({state:{...state,final:true,archive:['one']}})
  assert.match(roster,/Retry archive save/)
  assert.match(roster,/flowControlArchive:one/)
  // Flow leaves a client that was slow to stop connected, approved and Stopped.
  context.ipValue=String
  const missing=(peer,warning='')=>context.fcRoster({state:{...state,final:true,missing:['one'],
    peers:[{id:'one',name:'Client one',role:'client',state:peer}],warnings:warning?[warning]:[]}})
  for (const peer of ['Ready','Stopped']) assert.match(missing(peer),/Recover this group flowControlRecover:one/)
  for (const peer of ['Missing','Pending','Failed']) assert.doesNotMatch(missing(peer),/flowControlRecover/)
  const slow=missing('Stopped','Client one was still stopping, so its result is not included. Select it and use Recover last group.')
  assert.match(slow,/still stopping, so its result is not included\. Wait a moment, then choose Recover this group\./)
  assert.doesNotMatch(slow,/Recover last group/)
  const unsaved=missing('Ready','Client one was not saved. Select it and use Recover last group to try again. Disk full')
  assert.match(unsaved,/not saved\. Review and attach the evidence, then save the workspace\. Disk full/)
  context.desktop=false
  await invoke('Check')
  context.desktop=true
  context.prefs.training=true
  await invoke('Check')
  context.prefs.training=false
  context.isDemo=()=>true
  await invoke('Check')
  context.isDemo=()=>false
  await invoke('Check',{simulated:true})
  assert.deepEqual(calls,[])

  session()
  const lookup=context.$
  run.observer=[{time:'original'}]
  context.$=k=>k==='#fc-observe'?{checked:true}:lookup(k)
  context.labPassiveReading=async()=>({time:'provisional'})
  savedOk=false
  await assert.rejects(invoke('Start'),/checkpoint/)
  assert.deepEqual(calls,[])
  assert.equal(run.flow.managedStarted,undefined)
  assert.equal(context.interval,15)
  assert.deepEqual(run.observer,[{time:'original'}])
  context.$=lookup
  context.dirty=false
  savedOk=directed=true
  session()
  await assert.rejects(invoke('Start'),/Lost reply/)
  assert.deepEqual(calls,['start','status'])
  assert.equal(context.interval,0)
  assert.equal(context.flowControlBlocked('page'),true)
  assert.equal(context.fcFresh(JSON.parse(JSON.stringify(run))),false)
  await invoke('Cancel')
  assert.equal(context.interval,0)
  typed({target:{id:'fc-note',value:' Door opened '}})
  status={...status,active:false,state:'Stopped',final:true,missing:['one']}
  await callback()
  assert.equal(context.interval,15)
  assert.equal(context.flowControlBlocked('flowAccept'),false)
  assert.ok(notes.some(n=>n.text.includes('Stopped')))
  assert.ok(notes.some(n=>n.text==='Managed Flow · Door opened')) // still being typed when the group ended
  assert.ok(!JSON.stringify(run).includes('single-use'))
  await invoke('Results')
  await invoke('Close')
  assert.equal(context.flowControlOpen(),false)
  assert.equal(calls.filter(x=>x==='start').length,1)

  // Beacon refused before sending anything. The attempt can be reviewed again.
  delete run.flow.managedStarted
  status={...state}
  const send=context.api
  context.api=()=>({flow_control:async(cmd,data)=>{
    if (cmd==='start') throw Error('The ready roster changed. Review it again.')
    return send().flow_control(cmd,data)
  }})
  session()
  await assert.rejects(invoke('Start'),/Review it again/)
  assert.equal(run.flow.managedStarted,undefined)
  assert.equal(context.fcFresh(run),true)
  assert.equal(context.interval,15)
  assert.match(notes.at(-1).text,/Nothing was sent/)
  // Losing both replies must not cause automatic resubmission. A later
  // explicit status reconciles exactly this window's pending approval.
  let attempts=0, polls=0
  context.api=()=>({flow_control:async(cmd,data)=>{
    if (cmd==='start') { attempts++; throw Error('Lost Start') }
    if (cmd==='status' && !polls++) throw Error('Lost status')
    if (cmd==='status' && polls===2) assert.equal(data.reconcile,'single-use')
    return send().flow_control(cmd,data)
  }})
  session()
  await assert.rejects(invoke('Start'),/Lost Start/)
  assert.equal(context.fcFresh(run),false)
  assert.equal(context.interval,0)
  await invoke('Refresh')
  assert.equal(context.fcFresh(run),true)
  assert.equal(context.interval,15)
  assert.match(notes.at(-1).text,/Nothing was sent/)
  assert.equal(attempts,1)
  assert.ok(!JSON.stringify(run).includes('single-use'))
  const count=notes.length
  await invoke('Refresh')
  assert.equal(notes.length,count)
  console.log('Flow control · offline guard, checkpoints, dropped reply, stop, scan restoration and final review passed')
}
test().catch(err=>{console.error(err);process.exitCode=1})
