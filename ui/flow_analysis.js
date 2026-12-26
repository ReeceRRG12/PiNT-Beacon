// network.run/1 analysis is independent of manual/CSV and raw iPerf3 series.
// Keep microsecond precision through matching. Date.parse truncates fractions.
function flowMicros(text) {
  if (!text) return NaN
  const fraction=text.match(/\.(\d+)/)?.[1]||''
  const value=Date.parse(text.replace(/\.\d+/,''))*1000+
    Math.round(Number('0.'+(fraction||'0'))*1e6)
  return Number.isSafeInteger(value)?value:NaN
}
function flowClocked(r) {
  return r.clock.samples>0 && Number.isFinite(r.clock.offset_ms) &&
    Number.isFinite(r.clock.uncertainty_ms) && r.clock.uncertainty_ms>=0
}

function flowComplete(r) {
  // Beta 4 training used completed. Flow 0.4 gives its successful simulation a distinct outcome.
  return r.outcome==='completed' || (r.source==='simulated' && r.outcome==='simulated' &&
    r.engine==='PiNT Flow TCP/1' && r.summaries.length>0)
}

function flowLinkReadings(entry) {
  const {record:r}=entry
  // The first route is an untimed prediction. Each leg has a timed snapshot.
  let readings=(r.legs||[]).map(leg=>({time:leg.start,bssid:leg.path?.wifi?.bssid,
    rssi:leg.path?.wifi?.rssi_dbm,noise:leg.path?.wifi?.noise_dbm}))
  if (r.source==='simulated' && Array.isArray(entry.link)) readings=readings.concat(entry.link)
  return readings.filter(p=>Number.isFinite(p?.time)).sort((a,b)=>a.time-b.time)
}

function flowAssociationChanged(run,entry) {
  const {record,clientId}=entry
  const client=run.config.clients.find(c=>c.id===clientId)
  const ap=run.config.aps.find(a=>a.id===client?.apId)
  const observations=run.observations.filter(o=>o.clientId===clientId)
  const bssids=[ap?.bssid,record.path?.wifi?.bssid,...observations.map(p=>p.bssid),
    ...flowLinkReadings(entry).map(p=>p.bssid)]
  return new Set(bssids.filter(b=>typeof b==='string' && b).map(bssidKey)).size>1 ||
    record.warnings?.some(w=>/BSSID changed|route changed|differs from the predicted route/i.test(w))
}

// A shorter receiver window is partial. A longer one includes data still in
// transit, which Flow accepts for up to three seconds.
const flowDrainSeconds=3
const flowOver='The receiver window ran over three seconds past the plan.'
function flowCovers(seconds,planned,tolerance) {
  return seconds>=planned-tolerance && seconds<=planned+flowDrainSeconds+tolerance
}

// Profile revisions may legitimately differ by assigned port, bind or local probe.
function flowWorkload(c) {
  return [c.host,c.protocol,c.direction,c.duration,c.rate,c.streams,c.payload,c.interval,
    c.warmup,c.idle,c.recovery,c.repetitions,c.cooldown,c.dscp,c.timeout]
}

function flowAnalysis(run) {
  const entries=run.flow?.records||[], group=run.flow?.group
  if (!entries.length) {
    // A controller report can arrive before the individual records. Keep
    // its numbers visible in the audit and never use them as measurements.
    const protocol=['TCP','UDP'].includes(group?.settings?.protocol)?group.settings.protocol:'unknown'
    return Object.entries(group?.directions||{}).map(([direction,source])=>({
      direction,repetition:1,protocol,mbps:null,sourceMbps:source.mbps??null,partial:true,clients:[],aps:[],
      startUtc:null,endUtc:null,count:0,seconds:null,lossPercent:null,
      reason:'Import the individual client records to verify the controller summary.'}))
  }
  const {aps,clients,scenario}=run.config
  const loaded=aps.filter((a,i)=>(i?scenario.loadB:scenario.loadA)==='loaded')
  const expected=clients.filter(c=>loaded.some(a=>a.id===c.apId))
  const first=entries[0].record, config=first.config, protocol=config.protocol||'unknown'
  const byClient=new Map(entries.map(item=>[item.clientId,item]))
  const endpoints=new Set(entries.map(x=>x.record.endpoint_id))
  const key=r=>JSON.stringify([r.experiment_id,r.group_id,r.source,flowWorkload(r.config)])
  let issue=''
  if (run.exclusion) issue='Excluded by operator.'
  else if (!['recorded','completed'].includes(run.status)) issue='Incomplete Lab attempt.'
  else if (entries.some(({record:r})=>r.role!=='client'||r.redacted||
      r.source!==(run.config.simulated?'simulated':'live')))
    issue='A client has an unverified origin, identity or role.'
  else if (entries.some(({record:r})=>!flowComplete(r))) issue='Incomplete client evidence.'
  else if (entries.some(({record:r})=>r.engine==='PiNT Flow TCP/1') && entries.length>1)
    issue='Review native Flow tests as individual client records.'
  else if (endpoints.size!==entries.length || byClient.size!==entries.length ||
      new Set(entries.map(x=>x.record.id)).size!==entries.length) issue='Duplicate run, endpoint or station.'
  else if (!expected.length || expected.length!==entries.length || expected.some(c=>!byClient.has(c.id)))
    issue='Missing or unexpected station for this scenario.'
  else if (entries.some(x=>key(x.record)!==key(first)) || !config.host || !config.duration ||
      !config.streams || !config.direction || !config.protocol || !config.interval ||
      ![config.rate,config.warmup,config.idle,config.recovery].every(Number.isFinite))
    issue='Group, experiment, destination, load or phase settings differ or are incomplete.'
  else if (group && (group.group_id!==first.group_id || group.experiment_id!==first.experiment_id ||
      group.source!==first.source || group.missing?.length || group.expected?.length!==entries.length ||
      entries.some(({record:r})=>!group.expected.includes(r.endpoint_id) ||
        group.clients?.[r.endpoint_id]?.run_id!==r.id)))
    issue='The controller roster is incomplete or differs from these records.'
  else if (group && ['protocol','direction','duration','rate','streams','idle','warmup','recovery','interval','payload','dscp']
      .some(k=>group.settings?.[k]!=null && group.settings[k]!==config[k]))
    issue='Client profile differs from the controller report.'

  // Bucket once. Only compare explicitly matched repetitions. A missing number
  // is unambiguous for a single-repetition profile.
  const buckets=new Map()
  function bucket(direction,repetition) {
    const id=direction+'/'+repetition
    if (!buckets.has(id)) buckets.set(id,{direction,repetition,stations:entries.map(()=>({rows:[],summaries:[]}))})
    return buckets.get(id)
  }
  for (const [index,{record:r}] of entries.entries()) {
    for (const k of ['intervals','summaries']) for (const row of r[k]) {
      if (row.omitted) continue
      const rep=row.repetition??(r.config.repetitions===1?1:0)
      if (rep>10 || rep<1 || rep>r.config.repetitions) {
        issue||='Invalid or ambiguous repetition.'
        continue
      }
      const station=bucket(row.direction,rep).stations[index]
      if (row.role==='receiver') station[k==='summaries'?'summaries':'rows'].push(row)
    }
  }
  const directions=['bidir','sequential'].includes(config.direction)?['upload','download']:[config.direction]
  for (const d of directions) for (let n=1;n<=Math.min(config.repetitions||1,10);n++)
    bucket(d||'unknown',n)
  const changed=entries.some(item=>flowAssociationChanged(run,item))
  return [...buckets.values()].map(({direction,repetition,stations})=>{
    const source=group?.directions?.[direction]
    const result={direction,repetition,protocol,sourceMbps:source?.mbps??null,mbps:null,seconds:null,
      startUtc:null,endUtc:null,count:0,lossPercent:null,reason:issue,partial:true,aps:[],
      clients:entries.map(({clientId,record:r},i)=>{
        const summary=stations[i].summaries
        return {clientId,apId:clients.find(c=>c.id===clientId)?.apId,endpointId:r.endpoint_id,
          mbps:null,summaryMbps:summary.length===1?summary[0].mbps:null}
      })}
    if (!result.reason && !directions.includes(direction)) result.reason='Direction differs from profile.'
    if (!result.reason && stations.some(s=>s.summaries.length>1)) result.reason='Ambiguous receiver summaries.'
    if (result.reason) return result
    if (entries.length===1) {
      // Single AP controls need no cross-host timing. Never reuse their
      // whole-run summaries to form a multi-client total.
      const summary=stations[0].summaries[0]
      if (!summary) result.reason='No receiver summary for this client.'
      else {
        result.mbps=result.clients[0].mbps=summary.mbps
        result.seconds=summary.seconds
        result.partial=!flowCovers(summary.seconds,config.duration,.025)
        if (protocol==='UDP' && summary.packets>0 && summary.lost_packets!=null)
          result.lossPercent=100*summary.lost_packets/summary.packets
      }
    } else {
      result.reason=flowMatch(result,entries,stations,Math.min(25,group?.tolerance_ms??25))
    }
    if (result.mbps!=null) {
      result.aps=loaded.map(a=>({apId:a.id,mbps:result.clients.filter(c=>c.apId===a.id)
        .reduce((sum,c)=>sum+c.mbps,0)}))
      if (changed) result.reason='Association or route changed. Check AP assignments.'
      // The controller always calls a lone client partial, as it has nothing to match.
      // It can only leave one out for clock timing, which a single client doesn't need.
      else if (group && entries.length>1 && (source?.excluded?.length || source?.partial!==false))
        result.reason='Controller coverage is partial or unverified.'
      else if (result.partial) result.reason||=result.seconds>config.duration?flowOver:
        'Only a partial receiver window qualifies.'
      if (result.reason) result.partial=true
    }
    return result
  })
}

// Only whole intervals inside the guaranteed overlap count, as in
// beacon.iperf_results.common. They match by Flow's own rule: every two stations
// start and end within the limit, with both of their timing errors added.
function flowMatch(out,entries,stations,toleranceMs) {
  const limit=toleranceMs*1000
  let first=-Infinity, last=Infinity
  for (const [i,{record:r}] of entries.entries()) {
    if (!flowClocked(r)) return 'Missing measured clock offset or uncertainty.'
    const station=stations[i], offset=Math.round(r.clock.offset_ms*1000)
    const bins=station.bins=[]
    station.rows.sort((a,b)=>a.start-b.start)
    let prev=null
    for (const row of station.rows) {
      if (row.start_utc==null && row.end_utc==null) continue
      const a=flowMicros(row.start_utc)-offset,b=flowMicros(row.end_utc)-offset
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b<=a ||
          Math.abs((b-a)/1e6-row.seconds)>.0011) return 'Missing or inconsistent UTC boundaries.'
      if (prev && (prev.b>a || prev.row.end>row.start+1e-9)) return 'Overlapping receiver intervals.'
      const measured=Number.isFinite(row.timing_uncertainty_ms) &&
        (row.timing_source==='receiver-window' || (row.timing_source==='client-start' &&
          row.direction==='download' && !r.config.warmup))
      const error=Math.ceil(1000*(r.clock.uncertainty_ms+(row.timing_uncertainty_ms||0)))
      // Synthetic counters have known exact edges. Keep their declared
      // uncertainty when matching, never relax live edge containment.
      const edge=r.source==='simulated' && r.clock.method==='simulated' && !row.timing_source?0:error
      const valid=(r.source==='simulated'||measured) && error<=limit
      if (!prev) first=Math.max(first,a+edge)
      prev={a,b,error,edge,valid,row}
      bins.push(prev)
    }
    if (!prev) return 'Each loaded station needs receiver intervals. Whole-run averages cannot be added.'
    if (!bins.some(bin=>bin.valid)) return 'Missing engine timing bounds or excessive clock and engine uncertainty.'
    last=Math.min(last,prev.b-prev.edge)
  }
  if (last<=first) return 'No guaranteed overlap after clock and timing uncertainty.'
  let reason='No receiver intervals line up within '+toleranceMs+' ms, timing errors included.'
  let best=[], current=[]
  const length=block=>block.length?block.at(-1).reduce((us,r,i)=>us+r.b-block[0][i].a,0):0
  const queues=stations.map(s=>s.bins.filter(bin=>bin.valid)), next=queues.map(()=>0)
  // Compare each station's next interval. Every pass moves at least one station on.
  while (queues.every((q,i)=>next[i]<q.length)) {
    const rows=queues.map((q,i)=>q[next[i]])
    // Even at the clock limits there must be positive overlap, as in Flow.
    if (!rows.every((r,i)=>rows.slice(0,i).every(s=>{
      const error=r.error+s.error
      return Math.max(Math.abs(r.a-s.a),Math.abs(r.b-s.b))+error<=limit &&
        Math.min(r.b-s.a,s.b-r.a)>error
    }))) {
      // The one that ends first is over before any later interval starts.
      next[rows.indexOf(rows.reduce((x,y)=>y.b<x.b?y:x))]++
      continue
    }
    for (const i of next.keys()) next[i]++
    if (rows.some(r=>r.a-r.edge<first || r.b+r.edge>last)) {
      reason='No complete receiver interval inside the guaranteed overlap.'
      continue
    }
    if (current.length && rows.some((r,i)=>current.at(-1)[i].b!==r.a ||
        Math.abs(current.at(-1)[i].row.end-r.row.start)>1e-9)) current=[]
    current.push(rows)
    if (length(current)>length(best)) best=current
  }
  if (!best.length) return reason
  // Flow uses the mean corrected UTC duration of each matched window once.
  // Keep microseconds until division. The UI shows the mean boundaries in milliseconds.
  const mean=(rows,edge)=>new Date(Math.round(rows.reduce((us,r)=>us+r[edge],0)/rows.length/1000)).toISOString()
  out.count=best.length
  out.startUtc=mean(best[0],'a')
  out.endUtc=mean(best.at(-1),'b')
  const covered=best.reduce((sum,rows)=>sum+rows.reduce((us,r)=>us+(r.b-r.a),0),0)
  out.seconds=covered/stations.length/1e6
  let packets=0n,lost=0n,counts=out.protocol==='UDP',totalBytes=0n
  out.partial=false
  let over=false
  for (const [i,station] of stations.entries()) {
    let bytes=0n
    for (const rows of best) {
      const {row}=rows[i]
      bytes+=BigInt(row.bytes)
      if (row.packets==null || row.lost_packets==null || row.packets<=0) counts=false
      else {packets+=BigInt(row.packets);lost+=BigInt(row.lost_packets)}
    }
    // Clock and timing errors always put the outermost planned intervals outside
    // the guaranteed overlap, so a complete result can lack one at each end.
    // Exact simulated clocks have no such error, so none may be missing.
    // Data arriving after the plan need not match, as stations finish unevenly.
    const summary=station.summaries[0], {duration}=entries[i].record.config
    const {bins}=station, tolerance=toleranceMs/1000
    const measured=bins.reduce((us,r)=>us+(r.b-r.a),0)/1e6
    const final=bins.findLast((bin,j)=>!j || bin.a<bins[0].a+1e6*duration-limit)
    const [from,to]=bins.some(bin=>bin.edge)?[bins[0].b,final.a]:[bins[0].a,final.b]
    if (!summary || best[0][i].a>from || best.at(-1)[i].b<to || !flowCovers(measured,duration,tolerance) ||
        Math.abs(measured-summary.seconds)>tolerance) out.partial=true
    over||=measured>duration+flowDrainSeconds+tolerance
    out.clients[i].mbps=Number(bytes)*8/out.seconds/1e6
    totalBytes+=bytes
  }
  if (counts && packets) out.lossPercent=100*Number(lost)/Number(packets)
  out.mbps=Number(totalBytes)*8/out.seconds/1e6
  return over?flowOver:''
}

// Each repetition contributes at most once. Group IDs never identify a
// population across tests, while an endpoint and its AP assignment do.
function flowSeries(e) {
  const votes=new Map(), rows=[]
  for (const [index,run] of e.runs.entries()) {
    if (!run.flow) continue
    for (const result of flowAnalysis(run)) {
      const row={run,index,result,reason:result.reason}
      rows.push(row)
      if (run.config.simulated!==e.simulated) row.reason='Different data mode.'
      if (row.reason || result.partial || result.mbps==null) continue
      const vote=JSON.stringify([run.repetitionId,result.direction,result.repetition])
      const old=votes.get(vote)
      if (old) old.reason='Replaced by repeat.'
      votes.set(vote,row)
    }
  }
  const groups=new Map(), seen=new Set()
  for (const row of votes.values()) {
    const {run,result}=row, {records,group}=run.flow, {direction,repetition,protocol}=result
    const r=records[0].record, c=r.config
    const unique=JSON.stringify([r.group_id,direction,repetition])
    if (seen.has(unique)) {row.reason='Duplicate group evidence.';continue}
    seen.add(unique)
    const participants=records.map(({clientId,record:x})=>[clientId,x.endpoint_id,
      x.config.bind,x.config.probe,x.config.probe_port,x.engine,x.path?.kind,x.path?.interface])
      .sort((a,b)=>a[0].localeCompare(b[0]))
    const match=JSON.stringify([r.experiment_id,group?.server_id,participants,flowWorkload(c),
      direction,labConditions(run.config,true)])
    const key=JSON.stringify([match,run.scenarioId,run.config.scenario.channelB])
    if (!groups.has(key)) groups.set(key,{run,match,direction,protocol,values:[],rows:[]})
    groups.get(key).values.push(result.mbps)
    groups.get(key).rows.push(row)
  }
  const series=[...groups.values()], pairs=[]
  for (const item of series) {
    item.median=labMedian(item.values)
    item.min=Math.min(...item.values)
    item.max=Math.max(...item.values)
    item.count=item.values.length
  }
  for (const shared of series) {
    const s=shared.run.config.scenario
    if (s.loadA!=='loaded'||s.loadB!=='loaded'||s.channelA!==s.channelB) continue
    for (const separate of series) {
      if (shared.match!==separate.match || !labSeparated(separate.run.config)) continue
      const penalty=separate.median>0?100*(1-shared.median/separate.median):null
      pairs.push({shared,separate,penalty})
    }
  }
  return {rows,series,pairs}
}

// A redacted report passes the function that names everything else in it.
function flowCompare(e,redact=null) {
  const {rows,series,pairs}=flowSeries(e)
  if (!rows.length) return ''
  const label=(list,id,type)=>redact?redact(type,id):list.find(item=>item.id===id)?.name||type
  const name=r=>label([r.config.scenario],r.scenarioId,'Scenario')
  const value=(x,unit=' Mbps')=>Number.isFinite(x)?Number(x.toFixed(3))+unit:'Unavailable'
  const table=(title,headers,body)=>`<h3>${esc(title)}</h3><div class="lab-scroll" tabindex="0" role="region" aria-label="${esc(title)}">
    <table><thead><tr>${headers.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${body.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  const track=({run,direction,protocol})=>{
    const c=run.flow.records[0].record.config
    return [protocol,direction,c.rate?c.rate+' Mbps per client':'uncapped',c.streams+(c.streams===1?' stream':' streams'),c.duration+' s',
      c.protocol==='UDP'?c.payload+' B':null].filter(Boolean).join(' · ')
  }
  const source=item=>name(item.run)+' · '+(item.rows.length===1?'Run ':'Runs ')+
    item.rows.map(row=>'#'+(row.index+1)).join(', ')
  const summary=series.map(item=>[source(item),track(item),item.count,value(item.median),
    value(item.min,'')+' to '+value(item.max)])
  const penalty=pairs.map(({shared,separate,penalty:x})=>[source(shared),source(separate),track(shared),
    value(shared.median),value(separate.median),(x>0?'+':'')+value(x,'%')])
  const people=[], details=[]
  for (const {run,result,index,reason} of rows) {
    const {direction,protocol,repetition,mbps,sourceMbps,startUtc,endUtc,count,lossPercent}=result
    const id='#'+(index+1)+' · '+protocol+' '+direction+' · '+repetition
    const s=run.config.scenario
    const window=count?count+' intervals · '+startUtc+' to '+endUtc:
      mbps!=null?'Single receiver summary':'Unavailable'
    details.push([id,name(run),value(mbps),window,value(lossPercent,'%'),value(sourceMbps),
      reason||'Included',[s.ofdma,'UL '+run.ofdmaUL,'DL '+run.ofdmaDL,run.evidence?(redact?'Withheld':run.evidence):'No scheduling evidence'].join(' · ')])
    for (const a of result.aps)
      people.push([id,label(run.config.aps,a.apId,'AP'),'AP total',value(a.mbps),''])
    for (const c of result.clients)
      people.push([id,label(run.config.aps,c.apId,'AP'),label(run.config.clients,c.clientId,'Client'),
        value(c.mbps),value(c.summaryMbps)])
  }
  return `<section class="panel lab-card"><h2>Flow receiver evidence${e.simulated?' · SIMULATED':''}</h2>
    ${summary.length?table('Matched repetitions',['Scenario','Traffic','Valid','Median','Range'],summary):
      '<p>No complete eligible repetitions. Review the individual results below.</p>'}
    ${penalty.length?table('Shared-channel penalty',['Shared','Separate','Traffic','Shared median','Separate median','Penalty'],penalty):
      '<p>Penalty unavailable. Compare shared and separate channels using the same endpoints, AP assignments, phases and settings.</p>'}
    <p>100 × (1 − shared median / separate median). Positive values mean lower shared-channel goodput.
      A fixed load or a rate ceiling can conceal available capacity. Check wired headroom and verify associations.
      A configured OFDMA setting, RF energy or a throughput change cannot prove scheduling or identify an interferer.</p>
    ${table('Flow attempts',['Run · direction · repetition','Scenario','Beacon','Receiver window (UTC)','UDP loss','Flow source','Use','OFDMA setting · observed'],details)}
    <p>Flow source is the supplied group value only. Beacon uses the longest unbroken stretch of whole receiver intervals
      that start and end within Flow's limit of up to 25 ms on every station, clock and engine errors included.
      Clock uncertainty can leave out one interval at each end of a live test.
      A shorter window or different participants can change the result. Partial coverage stays outside medians.
      Single-station controls use their own receiver summary.</p>
    ${table('AP assignment and station results',['Run','Planned AP','Station','Beacon','Individual receiver summary'],people)}
    <p>AP totals use planned assignments. Check the recorded client observations and path warnings separately from the observer laptop.</p>
  </section>`
}
