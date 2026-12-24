// Lab calculations use the configuration at the time of the run.
function labMedian(values) {
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b)
  const mid=Math.floor(sorted.length/2)
  if (!sorted.length) return null
  return sorted.length%2 ? sorted[mid] : sorted[mid-1]/2 + sorted[mid]/2
}

// Each client must contribute exactly one receiver observation to a window.
// Point samples, partial overlap and competing sources cannot establish a sum.
function labReceiver(clients) {
  if (clients.length===1) return clients[0].receiver.map(row=>row.value)
  const windows=new Map()
  for (const client of clients) {
    for (const row of client.receiver) {
      const start=Date.parse(row.start), end=Date.parse(row.end)
      if (!(end>start)) continue
      const key=start+'/'+end
      if (!windows.has(key)) windows.set(key,new Map())
      const values=windows.get(key)
      values.set(client.id, values.has(client.id) ? null : row.value)
    }
  }
  const totals=[]
  for (const values of windows.values()) {
    if (values.size===clients.length && [...values.values()].every(Number.isFinite))
      totals.push([...values.values()].reduce((a,b)=>a+b,0))
  }
  return totals
}

function labResults(run) {
  const {aps,scenario}=run.config
  const loaded=aps.filter((ap,i)=>(i===0?scenario.loadA:scenario.loadB)==='loaded')
  const metrics={receiver:'Mbps',latency:'ms',p95:'ms',loss:'%',retry:'%',utilisation:'%'}
  const raw=new Set()
  // Keep manual and imported series distinct. Never patch gaps in a series
  // with manual readings or treat a missing value as zero.
  function readings(clients,raw=new Set()) {
    const byClient=new Map(clients.map(c=>[c.id,{...c}]))
    for (const [metric,unit] of Object.entries(metrics)) {
      const usable=row=>row.metric===metric && row.unit===unit && byClient.has(row.clientId) &&
        Number.isFinite(row.value) && row.value>=0 && (unit!=='%' || row.value<=100)
      const samples=run.samples.filter(usable)
      if (samples.length) raw.add(metric)
      for (const c of byClient.values()) c[metric]=[]
      for (const row of samples.length?samples:run.summaries.filter(usable))
        byClient.get(row.clientId)[metric].push(row)
    }
    return [...byClient.values()]
  }
  const isLoaded=c=>loaded.some(ap=>ap.id===c.apId)
  const observed=readings(run.config.clients.filter(isLoaded),raw)
  // An idle AP carries no test traffic, but its latency, utilisation and other
  // readings still count. Keep them out of the loaded clients' figures.
  const quiet=readings(run.config.clients.filter(c=>!isLoaded(c)))
    .filter(c=>Object.keys(metrics).some(metric=>metric!=='receiver' && c[metric].length))
  for (const c of quiet) c.receiver=[]
  function result(group,subject) {
    const totals=group.length?labReceiver(group):[]
    const row={subject,total:labMedian(totals),count:totals.length}
    for (const metric of ['latency','p95','loss','retry','utilisation'])
      row[metric]=labMedian(group.map(c=>labMedian(c[metric].map(r=>r.value))))
    return row
  }
  const accessPoints=loaded.map(ap=>result(observed.filter(c=>c.apId===ap.id),ap))
  const combined=result(loaded.length?observed:quiet)
  if (accessPoints.some(ap=>ap.total===null)) {
    combined.total=null
    combined.count=0
  }
  const idle=aps.map(ap=>quiet.filter(c=>c.apId===ap.id)).filter(group=>group.length).map(group=>({
    ...result(group,aps.find(ap=>ap.id===group[0].apId)),clients:group.map(c=>result([c],c))}))
  return {...combined,aps:accessPoints,clients:observed.map(c=>result([c],c)),idle,raw}
}

function labConditions(config, omitChannelB=false, omitOfdma=false) {
  const s=config.scenario
  return JSON.stringify([
    config.band,config.layout,config.background,config.wiredMbps,config.headroom,
    config.warmup,config.duration,config.mode,
    config.aps.map(a=>[a.id,a.model,a.firmware,a.ssid,bssidKey(a.bssid),a.position,a.power,a.width]),
    config.clients.map(c=>[c.id,c.apId,c.model,c.os,c.position]),
    s.loadA,s.loadB,s.channelA,omitChannelB?null:s.channelB,
    omitOfdma?null:s.ofdma,s.wifiMode,s.profile,s.offered,s.direction
  ])
}

// As in beacon.ie.planned_center, wider primaries need a known block.
// Avoid treating two primaries in the same block as a separate-channel control.
function labSeparated({band,aps,scenario}) {
  function centre(ch,width) {
    if (band==='2.4' && width===20 && ch<=14) return ch===14 ? 2484 : 2407+5*ch
    if (band!=='5') return null
    if (width===20 && ch<=196) return (ch>=182?4000:5000)+5*ch
    if (![40,80].includes(width)) return null
    for (const [first,last] of [[36,64],[100,144],[149,177]]) {
      if (ch<first || ch>last || (ch-first)%4) continue
      const span=width/5, start=ch-(ch-first)%span
      if (start+span-4<=last) return 5000+5*(start+span/2-2)
    }
    return null
  }
  const a=centre(scenario.channelA,aps[0].width), b=centre(scenario.channelB,aps[1].width)
  return a!=null && b!=null && Math.abs(a-b)>=(aps[0].width+aps[1].width)/2
}

function labChanges(run) {
  const changes=[]
  for (const field of new Set(labLinkChanges(run).map(change=>change.key)))
    changes.push('Observer '+(field==='bssid'?'BSSID':field)+' changed')
  if (run.observations.some(o=>{
    const c=run.config.clients.find(c=>c.id===o.clientId)
    const ap=run.config.aps.find(a=>a.id===c?.apId)
    return o.bssid && ap?.bssid && bssidKey(o.bssid)!==bssidKey(ap.bssid)
  })) changes.push('Client BSSID differs from plan')
  if (!Number.isFinite(run.elapsed) || !Number.isFinite(run.config.duration)) changes.push('Duration unavailable')
  else if (Math.abs(run.elapsed-run.config.duration)>0.1)
    changes.push('Measured '+run.elapsed+' s instead of '+run.config.duration+' s')
  return changes
}

function labAnalysis(e) {
  const latest=new Map(), omitted=[], groups=new Map()
  for (const [index,run] of e.runs.entries()) {
    let reason=''
    if (run.config.simulated!==e.simulated) reason='Different data mode'
    else if (run.exclusion) reason='Excluded'
    else if (run.flow && !run.samples.length && !run.summaries.length) reason='Separate Flow evidence'
    else if (run.status!=='completed') reason='Incomplete'
    if (reason) omitted.push({index,run,reason})
    else {
      const previous=latest.get(run.repetitionId)
      if (previous) omitted.push({...previous,reason:'Replaced by repeat'})
      latest.set(run.repetitionId,{index,run})
    }
  }
  for (const {index,run} of latest.values()) {
    const scenario=e.scenarios.find(s=>s.id===run.scenarioId)
    const conditions=labConditions(run.config)
    // Preserve planned duration separately from the achieved window. Treat
    // clock jitter as immaterial but never pool a pilot with a full test.
    const measured=!Number.isFinite(run.elapsed) || !Number.isFinite(run.config.duration) ? null :
      Math.abs(run.elapsed-run.config.duration)<=0.1 ? run.config.duration :
      run.elapsed>=1 ? Math.round(run.elapsed) : run.elapsed
    const key=JSON.stringify([run.scenarioId,conditions,measured])
    if (!groups.has(key)) {
      const changed=!scenario || labConditions({...e,scenario})!==conditions
      groups.set(key,{config:run.config,changed,measured,rows:[],number:groups.size+1})
    }
    groups.get(key).rows.push({index,run,result:labResults(run),changes:labChanges(run)})
  }
  const series=[...groups.values()]
  for (const group of series) {
    const totals=group.rows.map(r=>r.result.total).filter(Number.isFinite)
    group.count=totals.length
    group.median=labMedian(totals)
    group.range=totals.length ? [Math.min(...totals),Math.max(...totals)] : []
    group.latency=labMedian(group.rows.map(r=>r.result.latency))
    group.loss=labMedian(group.rows.map(r=>r.result.loss))
  }
  const baseline=series.find(g=>g.config.scenario.id===e.baselineId && !g.changed && g.measured===g.config.duration)
  const pairs=[], differences=[]
  const both=series.filter(g=>{
    const s=g.config.scenario
    return g.measured>0 && s.loadA==='loaded' && s.loadB==='loaded' && s.channelA>0 && s.channelB>0
  })
  for (const shared of both) {
    const s=shared.config.scenario
    if (s.channelA!==s.channelB) continue
    for (const separate of both) {
      const alt=separate.config.scenario
      if (alt.channelA===alt.channelB || !labSeparated(separate.config) || shared.measured!==separate.measured ||
          labConditions(shared.config,true)!==labConditions(separate.config,true)) continue
      const penalty=shared.median!=null && separate.median>0 ? 100*(1-shared.median/separate.median) : null
      pairs.push({shared,separate,penalty})
    }
  }
  for (const on of pairs) {
    if (on.shared.config.mode==='wifi' || on.shared.config.scenario.ofdma!=='on') continue
    for (const off of pairs) {
      if (off.shared.config.scenario.ofdma!=='off' || on.shared.measured!==off.shared.measured ||
          labConditions(on.separate.config,false,true)!==labConditions(off.separate.config,false,true)) continue
      const delta=on.penalty!=null && off.penalty!=null ? on.penalty-off.penalty : null
      differences.push({on,off,delta})
    }
  }
  return {series,baseline,pairs,differences,omitted}
}

// A redacted report passes the function that names everything else in it.
function labCompare(e,redact=null) {
  const {series,baseline,pairs,differences,omitted}=labAnalysis(e)
  const show=(x,unit='')=>Number.isFinite(x)?Number(x.toFixed(2))+unit:'Unavailable'
  const signed=(x,unit)=> (x>0?'+':'')+show(x,unit)
  const label=(obj,type)=>redact?redact(type,obj?.id):obj?.name||type
  const scenario=g=>label(g.config.scenario,'Scenario')+(g.changed?' · earlier settings #'+g.number:'')+
    (g.measured!==g.config.duration?' · '+show(g.measured,' s'):'')
  const table=(title,headers,rows)=>`<div class="lab-scroll" tabindex="0" role="region" aria-label="${esc(title)}">
    <table><thead><tr>${headers.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(cells=>`<tr>${cells.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  const panel=(title,body)=>`<section class="panel lab-card"><h2>${esc(title)}</h2>${body}</section>`
  const summary=series.map(g=>{
    let change='Unavailable'
    if (g===baseline) change='Baseline'
    else if (baseline?.median!=null && g.median!=null && g.measured===baseline.measured) {
      const delta=g.median-baseline.median
      change=signed(delta,' Mbps')+' · '+signed(baseline.median?100*delta/baseline.median:null,'%')
    }
    const controls=baseline && labConditions(g.config,true)!==labConditions(baseline.config,true)
    return [scenario(g)+(controls?' · Other settings differ':''),show(g.median,' Mbps'),g.range.map(n=>show(n)).join(' to ')||'Unavailable',
      g.count+' / '+g.rows.length,change,show(g.latency,' ms'),show(g.loss,'%')]
  })
  let html=panel('Receiver goodput'+(e.simulated?' · SIMULATED':''),
    summary.length ? `<p>Baseline · ${esc(label(e.scenarios.find(s=>s.id===e.baselineId),'Scenario'))}.
      Medians across repetitions. Each repetition uses its latest completed, included run.
      Changes in plan or measured duration (nearest second) create separate rows. “Other settings differ” flags changes beyond AP B’s channel compared with the baseline.</p>`+
      table('Scenario medians',['Scenario','Combined','Range (Mbps)','Used / runs','Change','Latency','Loss'],summary) :
      '<p>Complete a run and add receiver results to compare scenarios.</p>')

  if (series.length) {
    const unverified=series.some(g=>g.rows.some(({run})=>!run.evidence?.trim() ||
      [run.ofdmaUL,run.ofdmaDL].some(value=>!['yes','no'].includes(value))))
    const penalties=pairs.map(({shared,separate,penalty})=>[
      scenario(shared),show(shared.median,' Mbps'),scenario(separate),show(separate.median,' Mbps'),show(penalty,'%')])
    html+=panel('Matched capacity penalty',
      (pairs.length ? table('Matched penalties',['Shared','Median','Separate','Median','Penalty'],penalties) :
        '<p>Unavailable. Measure both APs loaded with matching settings on shared and non-overlapping channels. Unknown channel geometry cannot establish separation.</p>')+
      differences.map(({on,off,delta})=>`<p>${esc(scenario(on.shared))} vs ${esc(scenario(off.shared))} ·
        OFDMA on minus off · <b>${signed(delta,' percentage points')}</b></p>`).join('')+
      `<p>100 × (1 − shared / separate median goodput). Check channel separation, background activity and wired headroom.
      ${e.mode==='wifi'?'This is a Wi-Fi mode comparison. ':''}${unverified?'OFDMA use is unverified for one or more runs or directions. ':''}
      Settings alone cannot verify scheduling. Check the recorded uplink and downlink evidence.
      RF energy alone cannot establish contention, retries or OFDMA use.</p>`)

    const runs=[], receivers=[]
    for (const group of series) {
      for (const {index,run,result,changes} of group.rows) {
        const id='Run '+(index+1)
        const metrics=r=>[show(r.total,' Mbps'),r.count,show(r.latency,' ms'),show(r.p95,' ms'),show(r.loss,'%'),show(r.retry,'%')]
        if (group.changed) changes.unshift('Plan changed')
        if (run.scanPause>0) changes.push('Auto scans paused')
        runs.push([id,scenario(group),...metrics(result),result.raw.has('receiver')?'CSV':result.clients.some(c=>c.count)?'Manual':'Unavailable',changes.join(' · ')||''])
        for (const ap of [...result.aps,...result.idle]) {
          const name=label(ap.subject,'AP')+(ap.clients?' · not loaded':'')
          receivers.push([id,name,'Total',...metrics(ap),show(ap.utilisation,'%')])
          for (const c of ap.clients||result.clients.filter(c=>c.subject.apId===ap.subject.id))
            receivers.push([id,name,label(c.subject,'Client'),...metrics(c),''])
        }
      }
    }
    const headers=['Receiver','n','Latency','P95','Loss','Retry']
    html+=panel('Run comparison',
      table('Run comparison',['Run','Scenario',...headers,'Receiver data','Conditions'],runs)+
      `<p>For each metric in a run, usable CSV samples take precedence over manual summaries.
      Each total uses one receiver value per loaded client with identical start and end times.
      Missing windows, point samples or ambiguous sources cannot establish a multi-client total.
      The receiver column shows the median across matching windows. For a single client it shows the median across readings. The count n refers to those windows or readings.</p>`)
    html+=panel('AP and client results',
      table('AP and client results',['Run','AP','Client',...headers,'AP utilisation'],receivers)+
      '<p>Other metrics show medians by client, then across clients. P95 summarises reported 95th percentiles. AP totals can cover different windows and should not be added. Readings from an AP with no test load have their own rows and stay out of the other tables, unless neither AP is loaded.</p>')
  }
  if (omitted.length) html+=panel('Outside comparison',
    table('Outside comparison',['Run','Reason'],omitted.map(({index,run,reason})=>{
      if (reason==='Excluded') reason+=' · '+(redact?'Redacted':run.exclusion)
      if (reason==='Incomplete' && ['cancelled','interrupted','warmup','measuring'].includes(run.status))
        reason+=' · '+run.status
      return ['Run '+(index+1),reason]
    })))
  return html
}
