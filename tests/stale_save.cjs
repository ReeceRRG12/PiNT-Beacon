// Use the real save queue, keyboard shortcuts, menu, conflict banner and reopen path.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const ui=name=>fs.readFileSync(__dirname+'/../ui/'+name,'utf8')
const markup=ui('index.html').match(/<section id="save-conflict"[\s\S]*?<\/section>/)[0]
assert.match(markup,/role="alert" hidden/)
assert.match(markup,/data-action="saveas"/)
assert.match(markup,/data-action="reopen"/)
const buttons=[{},{}], banner={querySelectorAll:()=>buttons}, hint={}, keys=[], writes=[], messages=[], prompts=[]
const dialog={open:false,addEventListener(){},close(){this.open=false},showModal(){this.open=true},
  querySelector:s=>s==='[data-action=close]'?{}:null}
const nodes={'#save-conflict':banner,'#conflict-hint':hint,'#dialog':dialog,header:{},'link[rel="icon"]':{href:''}}
const fixture=name=>({name,mode:'live',plans:[],measurements:[],scans:[]})
let proceed=false, reply=()=>({conflict:true}), reopens=0, read=()=>fixture('disk')
const bridge={
  save(snapshot,as,generation){writes.push([snapshot.name,as,generation]);return reply()},
  reopen_file(generation){assert.equal(generation,1);reopens++;return read()}
}
const context=vm.createContext({
  desktop:true,fixture,labActive:null,labReset(){},RF:{reset(){}},radioColours:new Map(),preferredBand:()=>5,
  setInterval(){},clearInterval(){},messages,confirm:q=>{prompts.push(q);return proceed},AttUI:{running:()=>false},
  window:{addEventListener(){},pywebview:{api:bridge}},document:{
    querySelector:s=>s==='#survey-files'?dialog.innerHTML?.includes('id="survey-files"'):nodes[s],
    addEventListener(type,handler){if(type==='keydown') keys.push(handler)}
  }
})
const run=code=>vm.runInContext(code,context)
for (const file of ['core','survey','flow_control','actions']) run(ui(file+'.js'))
run("doc=fixture('before'); generation=1; saved=true; draw=header; toast=t=>messages.push(t)")
const key=async as=>{
  for (const fn of keys) fn({key:'s',metaKey:true,shiftKey:as,preventDefault(){}})
  await run('saveQueue')
}
const conflict=()=> {
  assert.equal(run('dirty && saved && saveConflict'),true)
  assert.equal(banner.hidden,false)
  assert.equal(run('generation'),1)
}
;(async()=>{
  // An external edit can be noticed by Save even if the menu was showing Saved.
  context.fileMenu()
  assert.match(dialog.innerHTML,/· Saved/)
  await key(false)
  conflict()
  assert.match(dialog.innerHTML,/Reopen/)
  assert.doesNotMatch(dialog.innerHTML,/· Saved/)
  dialog.close()
  run("doc.name='draft'; changed(); changed()")
  await run('saveQueue')
  assert.equal(writes.length,1)
  assert.equal(messages.length,1)
  await key(false)
  assert.match(messages.at(-1),/Save As or Reopen/)
  assert.equal(writes.length,1)
  // Cancel the picker, try the original name, and fail to write a new file.
  reply=()=>false
  await context.perform('saveas')
  conflict()
  reply=()=>({conflict:true})
  await context.perform('saveas')
  assert.match(messages.at(-1),/different file/)
  reply=()=>{throw Error('Disk full')}
  await context.perform('saveas')
  assert.match(messages.at(-1),/Disk full/)
  conflict()
  // Busy or ineligible states must not let the recovery controls replace a session.
  run("page='spectrum'; header()")
  assert.ok(buttons.every(b=>b.hidden))
  assert.match(hint.textContent,/Leave Spectrum/)
  run("page='survey'; header()")
  assert.ok(buttons.every(b=>!b.hidden))
  const before=writes.length
  for (const flag of ['working','labActive','flowControlBusy']) {
    run(flag+'=true')
    await context.perform('reopen')
    await context.perform('saveas')
    await key(true)
    run(flag+'=false')
  }
  assert.equal(writes.length,before)
  assert.equal(prompts.length,0)
  await context.perform('reopen')
  assert.match(prompts[0],/discards all unsaved changes/)
  assert.equal(reopens,0)
  proceed=true
  read=()=>{throw Error('Invalid survey')}
  await assert.rejects(context.perform('reopen'),/Invalid survey/)
  assert.equal(run('doc.name'),'draft')
  assert.equal(run('working'),false)
  conflict()
  read=()=>fixture('disk')
  await context.perform('reopen')
  assert.equal(reopens,2)
  assert.equal(run('doc.name'),'disk')
  assert.equal(run('generation===2 && saved && !dirty && !saveConflict && interval===0'),true)
  assert.equal(banner.hidden,true)
  // A conflict stops saves already in the queue. The latest draft survives.
  reply=()=>({conflict:true})
  run("doc.name='first';changed();doc.name='second';changed()")
  await run('saveQueue')
  assert.equal(writes.length,before+1)
  assert.deepEqual(writes.at(-1),['first',false,2])
  assert.equal(run('dirty && saveConflict'),true)
  context.fileMenu()
  reply=()=>true
  await key(true)
  assert.deepEqual(writes.at(-1),['second',true,2])
  assert.match(dialog.innerHTML,/· Saved/)
  assert.doesNotMatch(dialog.innerHTML,/Reopen/)
  assert.equal(banner.hidden,true)
  dialog.close()
  await run("doc.name='on copy';changed()")
  assert.deepEqual(writes.at(-1),['on copy',false,2])
  // A late reply and a queued picker cannot rebind a different survey.
  let finish
  reply=()=>new Promise(resolve=>{finish=resolve})
  run("doc.name='old';changed();save(true)")
  await Promise.resolve()
  const count=writes.length
  run("useWorkspace(fixture('current'),true)")
  finish({conflict:true})
  await run('saveQueue')
  assert.equal(writes.length,count)
  assert.equal(run("doc.name==='current' && saved && !dirty && !saveConflict"),true)
  // A change made while the first Save is open follows it to the new file.
  const holding=async (edit,answer)=>{
    let choose
    reply=()=>new Promise(resolve=>{choose=resolve})
    run("useWorkspace(fixture('new'),false);doc.name='first save'")
    const from=writes.length
    run('changed();save()')
    await Promise.resolve()
    run(edit)
    reply=()=>true
    choose(answer)
    await new Promise(setImmediate)
    return writes.slice(from).map(w=>w[0])
  }
  assert.deepEqual(await holding("doc.name='scan finished';changed()",true),['first save','scan finished'])
  assert.equal(run('saved && !dirty'),true)
  assert.deepEqual(await holding('',true),['first save'])
  assert.equal(run('saved && !dirty'),true)
  // Edits that save themselves later stay out of it, and Cancel asks only once.
  assert.deepEqual(await holding("doc.name='own timing';changed(false)",true),['first save'])
  assert.equal(run('saved && dirty'),true)
  assert.deepEqual(await holding("doc.name='kept in memory';changed()",false),['first save'])
  assert.equal(run('!saved && dirty'),true)
  console.log('Stale survey saves pause. Save As, Reopen, cancellation, busy sessions and queued edits checked.')
})().catch(e=>{console.error(e);process.exitCode=1})
