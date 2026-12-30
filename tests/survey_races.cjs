// Exercise the real permission handler and walk/save queue with a deferred bridge.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const turn=()=>new Promise(setImmediate)
function fixture() {
  let t=0,status,button,scans=0,links=0
  const requests=[],writes=[],actions={dataset:{}}
  const dlg={open:false,addEventListener(){},close(){this.open=false},showModal(){this.open=true},
    set innerHTML(html) {
      status=html.includes('id="permissionStatus"')?{}:null
      button=html.includes('data-action="request"')?{}:null
    },
    querySelector:s=>s==='[data-action="request"]'?button:null}
  const api={
    workspace_size:()=>5000,
    save:(doc,as,owner)=>new Promise((resolve,reject)=>writes.push({doc,as,owner,resolve,reject})),
    connection(){links++;return {status:'connected',bssid:'02:ab:cd:00:01:02'}},
    permission:()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),
    scan(){scans++;return {time:'2026-12-29T10:05:00Z',radios:[]}}
  }
  const env=vm.createContext({Blob,desktop:true,window:{addEventListener(){},pywebview:{api}},
    document:{addEventListener(){},querySelector:s=>s==='#dialog'?dlg:s.startsWith('link[')?{href:''}:
      s==='#walk-actions'?actions:s==='#permissionStatus'?status:null},
    labActive:null,AttUI:{running:()=>false},flowControlBlocked:()=>false,
    setInterval:()=>12,clearInterval(){},performance:{now:()=>t},Date:class extends Date {
      static now(){return 1798531200000+t}
    }})
  const run=code=>vm.runInContext(code,env)
  for (const name of ['core','radio','identity','map','survey','walk_model','walk_capture','walk','actions'])
    run(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'))
  run("doc={mode:'live',plans:[{id:'f1',name:'Floor 1'}],scans:[],measurements:[]};planId='f1';prefs={platform:'darwin',band:'auto'}")
  run("draw=header=toast=redrawAfterScan=()=>{};busy=()=>working=true;endBusy=()=>working=false")
  async function start(saved=true) {
    run("page='survey';walkMode=true;saved="+saved)
    await run("Walk.action('start')")
    run('walkSession.tap(.1,.2)')
    await turn()
  }
  async function slowSave() {
    await start()
    for(let i=1;i<=15;i++){t=i*1000;run('walkSession.tick()');await turn()}
    assert.equal(writes.length,1)
    t=15200
    run('walkSession.dropout();walkSession.pause()')
    assert.equal(writes[0].doc.walks[0].segments[0].end,undefined)
  }
  return {run,writes,requests,dlg,start,slowSave,button:()=>button,counts:()=>[scans,links]}
}

async function checkpoints() {
  for (const scenario of ['pause','rapid','finish','conflict','replaced']) {
    const {run,writes,slowSave}=fixture()
    await slowSave()
    if (scenario==='rapid') run('walkSession.resume();walkSession.tap(.4,.5);walkSession.pause()')
    if (scenario==='finish') run('walkSession.finish()')
    if (scenario==='replaced') run('generation++;Walk.reset()')
    writes[0].resolve(scenario==='conflict'?{conflict:true}:true)
    await turn()
    if (scenario==='conflict' || scenario==='replaced') {
      assert.equal(writes.length,1)
      if (scenario==='conflict') assert(run('dirty && saveConflict'))
      continue
    }
    assert.equal(writes.length,2,scenario)
    const w=writes[1].doc.walks[0]
    assert.equal(w.segments[0].dropouts[0].ms,15200)
    assert.equal(w.segments[0].end.reason,'pause')
    assert.equal(w.segments.length,scenario==='rapid'?2:1)
    assert.equal(w.segments.at(-1).end.reason,'pause')
    assert.equal(!!w.finish,scenario==='finish')
    writes[1].resolve(true)
    await turn()
    assert(!run('dirty'))
    assert.equal(writes.length,2)
  }
  for (const mode of ['new','conflict']) for (const accepted of [true,false]) {
    const {run,writes,start}=fixture()
    await start(mode==='conflict')
    if (mode==='conflict') run('saveConflict=true')
    run('manualSave(true)')
    await turn()
    run('walkSession.pause();walkSession.finish()')
    writes[0].resolve(accepted)
    await turn()
    assert.equal(writes.length,accepted?2:1)
    if (accepted) {
      assert(writes[1].doc.walks[0].finish)
      assert.equal(writes[1].as,false)
      writes[1].resolve(true)
      await turn()
    }
    assert.equal(run('dirty'),!accepted)
  }
  for (const armed of [true,false]) {
    const {run,writes,start}=fixture()
    await start(!armed)
    if (!armed) run('saveConflict=true')
    run('manualSave(true)')
    await turn()
    run('walkSession.pause();walkSession.finish()')
    if (armed) await run("Walk.action('start')")
    writes[0].resolve(true)
    await turn()
    assert.equal(writes.length,2)
    assert(writes[1].doc.walks[0].finish)
    if (armed) {
      run('walkSession.finish()')
      writes[1].resolve(true)
    } else writes[1].reject(Error('Write failed'))
    await turn()
    assert.equal(writes.length,2)
    assert.equal(run('dirty'),!armed)
  }
}

async function permissions() {
  for (const scenario of ['closed','replaced','new survey','rejected','late denial','authorised','denied']) {
    const {run,button,dlg,requests,counts}=fixture()
    run("error='Previous scan failed';permissionDialog()")
    const request=run("perform('request')")
    assert.equal(button().disabled,true)
    await run("perform('request')")
    assert.equal(requests.length,1)
    if (scenario==='closed') dlg.close()
    if (scenario==='new survey') run('generation++')
    if (['replaced','rejected','late denial'].includes(scenario)) {
      dlg.close()
      await run("perform('scan')")
      assert(dlg.open)
      await run("perform('runscan')")
      assert.deepEqual(counts(),[0,0])
    }
    if (scenario==='rejected') requests[0].reject(Error('Dismissed'))
    else requests[0].resolve({permission:['denied','late denial'].includes(scenario)?'denied':'authorised',message:scenario})
    await request
    assert(!run('requestingPermission'))
    if (scenario==='authorised') {
      assert.deepEqual(counts(),[1,1])
      assert(!dlg.open)
    } else if (scenario==='denied') {
      assert.deepEqual(counts(),[0,1])
      assert.equal(button().disabled,false)
    } else {
      assert.deepEqual(counts(),[0,0])
      assert.equal(dlg.open,scenario!=='closed')
      assert.equal(run('interval'),0)
    }
  }
  // Walk has no connection panel to refresh, but the answer still replaces the old message.
  for (const walking of [false,true]) {
    const {run,requests,counts}=fixture()
    run("page='survey';walkMode=true;link={message:'Allow access'};permissionDialog()")
    const request=run("perform('request')")
    if (walking) run('walkSession={}')
    requests[0].resolve({permission:'authorised',message:'Granted'})
    await request
    assert.deepEqual(counts(),[0,walking?0:1])
    assert.equal(run('link.message'),walking?'Allow access':undefined)
    // The regular refresh still leaves the radio to the walk.
    await run('refresh()')
    assert.deepEqual(counts(),[0,walking?0:1])
  }
  const {run,dlg,requests,counts}=fixture()
  run('permissionDialog()')
  const request=run("perform('request')")
  dlg.close()
  run("page='survey';prepareSample()")
  assert(!dlg.open)
  await run("page='survey';walkMode=true;Walk.action('start')")
  assert.equal(run('walkSession'),null)
  requests[0].resolve({permission:'authorised'})
  await request
  assert.deepEqual(counts(),[0,0])
}

;(async()=>{
  await checkpoints()
  await permissions()
  console.log('Delayed checkpoints, Save As, permission cancellation and single requests passed.')
})().catch(e=>{console.error(e);process.exitCode=1})
