// Run the real keyboard and history handlers with an in-memory save bridge.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const handlers=[], writes=[]
const dlg={open:true,addEventListener(){},close(){this.open=false}}
const note={value:'edited',dataset:{pin:'7'}}
const state={mode:'live',measurements:[{id:7,note:'before'}],lab:{experiments:[{id:'lab',runs:[{id:'trial'}]}]}}
const context=vm.createContext({desktop:true,state,window:{addEventListener(){}},
  document:{querySelector:s=>s==='#dialog'?dlg:s==='#fieldnote'?note:s==='#survey-files'?null:{href:''},
    addEventListener:(key,fn)=>{if (key==='keydown') handlers.push(fn)}},
  bridge:()=>({save:(snapshot,as)=>{writes.push([snapshot.measurements[0].note,as]);return true}}),
  labActive:null,AttUI:{running:()=>false},flowControlBlocked:()=>false,
  labExperiment:()=>null,labChoose:()=>dlg.close(),draw(){}})
context.window.pywebview={api:context.bridge()}
for (const name of ['core','radio','identity','survey','path_test','actions'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),context)
vm.runInContext('doc=state; saved=true; draw=header=()=>{}; toast=x=>{throw Error(x)}',context)
async function key(mac,as) {
  for (const handler of handlers) handler({key:'s',metaKey:mac,ctrlKey:!mac,shiftKey:as,preventDefault(){}})
  await vm.runInContext('saveQueue',context)
}
;(async()=>{
  await key(true,false)
  note.value='second'
  await key(false,true)
  note.value='lab edit'
  await context.pathAction('pathFlowView','lab.trial')
  await vm.runInContext('saveQueue',context)
  note.value='stale'
  await key(false,false)
  assert.deepEqual(writes,[['edited',false],['second',true],['lab edit',false],['lab edit',false]])
  // HTML discards a newline immediately following the textarea start tag.
  Object.defineProperty(dlg,'innerHTML',{set(html){
    const slot=html.match(/<textarea id="fieldnote" data-pin="(\d+)">([\s\S]*?)<\/textarea>/)
    note.dataset.pin=slot[1]
    note.value=slot[2].replace(/^\n/,'')
  }})
  dlg.open=true
  dlg.querySelector=()=>null
  const pin=state.measurements[0]
  Object.assign(pin,{note:'\nFirst line',samples:[{}],tests:[],time:'2026-01-01'})
  context.assess=()=>({})
  context.pinDetails(pin)
  await key(false,false)
  assert.equal(writes.at(-1)[0],'\nFirst line')
  console.log('Pin notes survive keyboard Save, Save As and Open in Lab. Closed drafts stay closed.')
})().catch(e=>{console.error(e);process.exitCode=1})
