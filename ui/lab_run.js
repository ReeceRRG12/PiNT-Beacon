// Only the evidence below lives in the document. A clock and polling handles
// belong to this window and can only be created by an explicit start.
let labActive=null
function labId() {
  // Some embedded web views lack randomUUID on an in-memory page.
  const bytes=crypto.getRandomValues(new Uint8Array(16))
  bytes[6]=(bytes[6]&15)|64
  bytes[8]=(bytes[8]&63)|128
  return Array.from(bytes,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('')
}
function labCopy(value) { return JSON.parse(JSON.stringify(value)) }

function labAttempt(e,slot) {
  const {runs,scenarios,schedule,baselineId,iperf,...settings}=e
  const scenario=scenarios.find(s=>s.id===slot.scenarioId)
  return {id:labId(),scenarioId:scenario.id,repetitionId:slot.id,round:slot.round,
    config:labCopy({...settings,scenario}),status:'warmup',startedAt:clock(),start:null,end:null,
    elapsed:0,exclusion:'',notes:[],observations:[],observer:[],scanPause:0,
    ofdmaUL:'unknown',ofdmaDL:'unknown',evidence:'',summaries:[],samples:[]}
}
function labRecover(experiments) {
  for (const e of experiments) for (const group of e.iperf?.groups||[]) {
    for (const entry of group.entries) if (entry.status==='running') entry.status='interrupted'
  }
  for (const e of experiments) for (const run of e.runs) {
    if (['warmup','measuring'].includes(run.status)) run.status='interrupted'
  }
}
function labExternalRun(e,slot,start,end) {
  const first=Date.parse(start), last=Date.parse(end)
  if (!Number.isFinite(first) || !Number.isFinite(last) || last<=first)
    throw Error('Enter a measured end after the start, both in UTC.')
  const run=labAttempt(e,slot)
  return {...run,status:'completed',external:true,startedAt:null,
    start:new Date(first).toISOString(),end:new Date(last).toISOString(),elapsed:(last-first)/1000}
}
function labExample() {
  const e=labNew('standard','5',false)
  e.simulated=true
  e.name='WLAN-001 · Shared and separate channels'
  e.repetitions=2
  e.schedule=labSchedule(e)
  e.wiredMbps=1000
  e.layout='Fixed APs and clients in two groups. One wired server.'
  e.background='No other traffic in this simulation.'
  e.criteria='Compare the measured receiver totals for the two channel plans.'
  const epoch=Date.UTC(2026,0,1,10)
  for (const [i,values] of [[0,[80,90]],[1,[100,100]],[2,[]]]) {
    const sid=e.scenarios[i===1?5:4].id
    const slot=e.schedule.find(s=>s.scenarioId===sid && s.round===(i===2?2:1))
    const time=epoch+i*180000
    const run=labExternalRun(e,slot,new Date(time).toISOString(),new Date(time+120000).toISOString())
    run.summaries=values.map((value,j)=>({clientId:e.clients[j].id,metric:'receiver',
      value,unit:'Mbps',source:'sim-receiver-'+(j+1),start:run.start,end:run.end,time:null}))
    e.runs.push(run)
  }
  return e
}

function labLinkChanges(run) {
  const known={}, changes=[]
  for (const row of run.observer) {
    for (const key of ['bssid','channel','interface','band','status']) {
      if (row[key]==null) continue
      if (known[key]!=null && known[key]!==row[key])
        changes.push({time:row.time,key,from:known[key],to:row[key]})
      known[key]=row[key]
    }
  }
  return changes
}
async function labPassiveReading() {
  let row
  try { row=await api().connection(false) }
  catch { row={status:'unavailable'} }
  const {status,interface:adapter,bssid,channel,band,rssi,noise}=row
  return {time:clock(),status:status||'unavailable',interface:adapter??null,
    bssid:bssid??null,channel:channel??null,band:band??null,rssi:rssi??null,noise:noise??null}
}
async function labObserve(session) {
  if (session.reading || session!==labActive) return
  session.reading=true
  const row=await labPassiveReading()
  session.reading=false
  if (session!==labActive) return
  session.run.observer.push(row)
  const field=$('#lab-observer')
  if (field) field.textContent=labObserverStatus(session.run)
}
function labObserverStatus(run) {
  const last=run.observer.at(-1)
  if (!last && run.observe && !labActive) return 'No observer reading available'
  if (!last) return run.observe?'Waiting for the observer laptop…':'Observer readings off'
  return 'Observer laptop · '+[last.status,last.interface,last.bssid||'BSSID unavailable',
    last.channel && 'Ch '+last.channel,last.band && last.band+' GHz',last.rssi!=null && last.rssi+' dBm',
    labLinkChanges(run).length+' changes'].filter(Boolean).join(' · ')
}

// Derive both phases from a single monotonic origin, including delayed ticks.
// UTC timestamps anchor the window, even if the wall clock changes mid-run.
function labAdvance(run,seconds,stop=false) {
  const t=Math.max(0,seconds-run.config.warmup)
  if (seconds<run.config.warmup) return false
  const start=Date.parse(run.startedAt)+run.config.warmup*1000
  run.start=new Date(start).toISOString()
  run.status='measuring'
  run.elapsed=Math.min(run.config.duration,Math.floor(t*1000)/1000)
  if (!stop && t<run.config.duration) return false
  run.end=new Date(start+Math.round(run.elapsed*1000)).toISOString()
  return true
}
function labEnd({run,timer,poll},status,note) {
  clearInterval(timer)
  clearInterval(poll)
  run.status=status
  for (const text of [$('#lab-note').value.trim(),note]) if (text) run.notes.push({time:clock(),text})
  labActive=null
  setIntervalSeconds(run.scanPause)
  labCommit('runs')
}
function labTick(finish='') {
  const session=labActive
  if (!session) return
  const {run,origin,wall}=session
  const seconds=(performance.now()-origin)/1000
  // This clock stops while a Mac sleeps, so the measured window would be wrong.
  const drift=Math.round((Date.now()-wall)/1000-seconds)
  if (Math.abs(drift)>3 && finish!=='cancel') {
    const text=drift>0?`The laptop slept or its clock moved ${drift} s ahead.`:`The laptop clock moved ${-drift} s back.`
    labEnd(session,'interrupted',text+' Timing stopped, as the measured window is no longer reliable.')
    return toast('Run interrupted. '+text)
  }
  // On Windows both clocks keep running through sleep, so a long gap is the only sign.
  session.gap=Math.max(session.gap||0,Math.round(seconds-(session.last||0)))
  session.last=seconds
  const phase=run.status
  const done=labAdvance(run,seconds,!!finish)
  if (done || finish) return labEnd(session,finish==='cancel' || !run.elapsed?'cancelled':'completed',session.gap>=10?
    `Beacon’s timer stopped for up to ${session.gap} s. If the laptop slept, check the readings from that time.`:'')
  if (phase!==run.status || seconds-session.checkpoint>=10) {
    session.checkpoint=seconds
    changed()
  }
  const warming=run.status==='warmup'
  const target=warming?run.config.warmup:run.config.duration
  const elapsed=warming?seconds:run.elapsed
  $('#lab-phase').textContent=warming?'Warm-up':'Measuring'
  $('#lab-remaining').textContent=Math.ceil(target-elapsed)+' s left'
  $('#lab-progress').value=elapsed/target
  $('[data-action=labStop]').disabled=warming
}
async function labStart(e,slot,observe,prepared=null) {
  if (refreshing) throw Error('A scan is still in progress. Wait for it to finish before starting.')
  if (saveConflict) throw Error(conflictMessage)
  // Observe a prepared external attempt without gaining control over its traffic.
  const run=prepared?{...prepared,status:'warmup',external:false}:labAttempt(e,slot)
  const index=prepared?e.runs.indexOf(prepared):e.runs.length
  if (index<0 || prepared && (prepared.status!=='planned' || prepared.flow.managedStarted)) return
  run.scanPause=interval
  run.observe=desktop && !e.simulated && !prefs.training && observe
  busy('Preparing run','Save the workspace first so an interrupted run can be recovered.',false)
  try {
    if (desktop && !saved) {
      await save()
      if (!saved) return
    }
    e.runs[index]=run
    // Persist the pending attempt before arming any timers or device reads.
    await changed()
    if (desktop && dirty) {
      if (prepared) e.runs[index]=prepared
      else e.runs.pop()
      return
    }
  } finally { endBusy() }
  setIntervalSeconds(0)
  run.startedAt=clock()
  labActive={run,origin:performance.now(),wall:Date.now(),checkpoint:-10}
  labSelectRun(run)
  draw()
  window.scrollTo(0,0)
  labActive.timer=setInterval(()=>labTick(),200)
  if (run.observe) {
    labObserve(labActive)
    labActive.poll=setInterval(()=>labObserve(labActive),2000)
  }
  labTick()
}
