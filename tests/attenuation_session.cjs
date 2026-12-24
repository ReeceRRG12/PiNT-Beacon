// Drive the live state machine with explicit monotonic ticks and deferred
// radio responses. These are adapter fixtures, never a real Wi-Fi session.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const ctx=vm.createContext({clock:()=>stamp(0)})
for (const file of ['radio','attenuation_model','attenuation_capture'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'),ctx)
const {AttCapture:C,AttModel:M}=vm.runInContext('({AttCapture,AttModel})',ctx)
const epoch=Date.UTC(2026,5,1,7)
const stamp=ms=>new Date(epoch+ms).toISOString()
const link={source:'link',band:'5',channel:36,ssid:'Pier',bssid:'02:00:00:00:00:10',interface:'Radio 1'}
const scan={...link,source:'scan'}
const current={...link,rssi:-54,status:'connected',freshness:'unknown'}
const drain=()=>new Promise(resolve=>setImmediate(resolve))

function harness({target=link,settle=0,limit=3,read=()=>current}={}) {
  let time=0, clockShift=0
  const calls=[], frames=[], results=[]
  const session=C.session({
    pair:{target,settle},limit,now:()=>time,wall:()=>epoch+time+clockShift,seen:new Set(),
    paint:(c,left)=>frames.push({left,count:c.samples.length,limit:c.timeLimit}),
    read:i=>{calls.push(time); return read(i,time)},
    finish:c=>results.push(c)
  })
  async function tick(ms,shift=0) {
    time=ms
    clockShift=shift
    session.tick()
    await drain()
  }
  function finished(status) {
    assert.equal(results.length,1)
    assert.equal(results[0].status,status)
    return results[0]
  }
  return {session,calls,frames,results,tick,finished}
}

// Separators after the last reading are harmless. Separators alone are not readings.
const typed={...link,source:'manual',channel:null,interface:''}
for (const text of ['-47, -46, -48,','-47;-46;-48;',' ,-47 -46\n-48\n'])
  assert.deepEqual(Array.from(C.manual(typed,text).samples,s=>s.rssi),[-47,-46,-48])
for (const text of ['',' , ;','-47,x','47']) assert.throws(()=>C.manual(typed,text),/negative readings/)

async function check() {
  const timed=harness({settle:3})
  for (const n of [0,1000,2999]) await timed.tick(n)
  assert.equal(timed.calls.length,0)
  assert.equal(timed.frames[0].left,3)
  for (const n of [3000,3200,3999,4000,5000,6000,6100]) await timed.tick(n)
  assert.deepEqual(timed.calls,[3000,4000,5000])
  const completed=timed.finished('complete')
  assert.equal(completed.started,stamp(3000))
  assert.equal(completed.elapsed,3)
  assert.equal(completed.samples[0].elapsed,0)
  assert.equal(completed.samples[0].time,stamp(3000))
  assert.equal(M.stats(completed).count,3)
  assert.equal(M.stats(completed).fresh,0)
  assert.equal(M.stats(completed).duration,2)

  // The width stays with its reading. Unknown is left out, as in files saved before 0.8.2.
  const widths=harness({read:i=>({...current,width:[80,null,20][i]})})
  for (const n of [0,1000,2000,3000]) await widths.tick(n)
  const kept=widths.finished('complete').samples
  assert.deepEqual(Array.from(kept,s=>s.width),[80,undefined,20])
  assert.equal(Object.hasOwn(kept[1],'width'),false)

  const extended=harness({limit:2})
  await extended.tick(0)
  extended.session.extend()
  for (let n=1;n<17;n++) await extended.tick(n*1000)
  assert.equal(extended.results.length,0)
  await extended.tick(17000)
  const longer=extended.finished('complete')
  assert.equal(longer.timeLimit,17)
  assert.equal(M.stats(longer).count,17)
  const bounded=harness({limit:899})
  bounded.session.extend()
  bounded.session.extend()
  await bounded.tick(0)
  assert.equal(bounded.frames.at(-1).limit,900)
  bounded.session.cancel()

  // Both stopping during settling and stopping a pending call must leave
  // the window sealed. Late results cannot enter the next capture.
  const early=harness({settle:2})
  await early.tick(100)
  early.session.cancel()
  await early.tick(3000)
  assert.equal(early.finished('cancelled').samples.length,0)
  assert.equal(early.calls.length,0)
  for (const status of ['cancelled','interrupted','complete']) {
    let resolve
    const pending=harness({target:scan,limit:2,read:()=>new Promise(r=>{resolve=r})})
    await pending.tick(0)
    await pending.tick(1000)
    assert.equal(pending.calls.length,1)
    if (status==='cancelled') pending.session.cancel()
    if (status==='interrupted') pending.session.interrupt()
    await pending.tick(2000)
    const ended=pending.finished(status), snapshot=JSON.stringify(ended)
    assert.equal(M.stats(ended).missing,status==='complete'?1:0)
    resolve({...scan,rssi:-54,observation_id:'1',observed_at:stamp(1000),freshness:'fresh'})
    await drain()
    pending.session.cancel()
    await pending.tick(3000)
    assert.equal(JSON.stringify(pending.finished(status)),snapshot)
    assert.equal(M.stats(ended).count,0)
  }
  for (const [ms,shift] of [[4500,0],[500,3600000],[500,-20000]]) {
    const sleep=harness({limit:15})
    await sleep.tick(0)
    await sleep.tick(ms,shift)
    assert.match(sleep.finished('interrupted').reason,/interrupted|asleep/i)
    assert.equal(sleep.calls.length,1)
  }
  for (const row of [{...current,status:'disconnected'}, {...current,link_warning:'Multi-link connection'},
                     {...current,bssid:'02:00:00:00:00:11'}, {...current,channel:40},
                     {...current,band:'6'}, {...current,interface:'Radio 2'},null]) {
    const changed=harness({read:i=>i?row:current})
    await changed.tick(0)
    await changed.tick(1000)
    const interrupted=changed.finished('invalid')
    assert.ok(interrupted.reason)
    assert.equal(M.stats(interrupted).missing,1)
    assert.equal(M.result({target:link,reference:completed,obstructed:interrupted}).loss,null)
  }
  const denied=harness({read:async()=>{throw Error('Permission denied')}})
  await denied.tick(0)
  assert.match(denied.finished('interrupted').reason,/Permission denied/)
  assert.equal(denied.calls.length,1)

  const fresh={...scan,rssi:-52,freshness:'fresh'}
  const cached={...fresh,rssi:-50,freshness:'cached'}
  const other={...fresh,bssid:'02:00:00:00:00:11'}
  const changed={...fresh,channel:44}
  assert.equal(C.scanRow([other],scan),undefined)
  assert.equal(C.scanRow([cached,other,fresh],scan),fresh)
  assert.equal(C.scanRow([cached,other],scan),cached)
  assert.equal(C.scanRow([fresh,changed],scan),changed)
  const unseen=harness({target:scan,read:()=>C.scanRow([other],scan)})
  await unseen.tick(0)
  assert.match(unseen.finished('invalid').reason,/no longer observed/)
  const slow=harness({target:scan,limit:12,read:(i,ms)=>({
    ...fresh,observation_id:i===1?'1':String(i+1),observed_at:stamp(ms)
  })})
  for (let n=0;n<=12;n++) await slow.tick(n*1000)
  assert.deepEqual(slow.calls,[0,5000,10000])
  const captured=slow.finished('complete')
  assert.equal(M.stats(captured).count,2)
  assert.equal(M.stats(captured).missing,1)
  assert.equal(M.stats(captured).cadence,10)
  assert.match(captured.samples[1].reason,/Repeated/)
  console.log('Attenuation timing, delayed reads, cancellation, interruption and radio fixtures passed.')
}
check().catch(error=>{console.error(error);process.exitCode=1})
