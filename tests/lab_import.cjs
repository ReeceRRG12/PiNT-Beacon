// A rejected whole-document save must leave every run intact.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const doc={lab:{experiments:[{id:'exp',runs:[{id:'x',samples:[]},{id:'y',samples:[]}],schedule:[]}]}}
const runs=doc.lab.experiments[0].runs, snapshots=[]
let reject=true
const context=vm.createContext({doc,working:false,desktop:true,document:{addEventListener(){}},$:()=>null,
  api:()=>({flow_check:async next=>{
    snapshots.push(JSON.stringify(next))
    assert.equal(runs[0].samples.length,0)
    if (reject) throw Error('Workspace exceeds 96 MiB.')
    return true
  }}),changed(){},draw(){},dlg:{close(){}}})
vm.runInContext(fs.readFileSync(__dirname+'/../ui/lab.js','utf8'),context)
vm.runInContext("labSelected='exp';labPending={valid:true,rows:[{runId:'x',value:2},{runId:'y',value:3}]}",context)
;(async()=>{
  const original=JSON.stringify(doc)
  await assert.rejects(context.labAction('labAccept'),/96 MiB/)
  assert.equal(JSON.stringify(doc),original)
  reject=false
  await Promise.all([context.labAction('labAccept'),context.labAction('labAccept')])
  assert.equal(snapshots.length,2)
  assert.equal(JSON.stringify(doc),snapshots[0])
  assert.equal(runs.map(r=>r.samples.length).join(),'1,1')
  console.log('CSV preflight, rollback, retry and double acceptance passed.')
})().catch(e=>{console.error(e);process.exitCode=1})
