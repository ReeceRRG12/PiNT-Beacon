// The CSV interchange format contains raw observations only. The audit export
// deliberately has a different header so summaries cannot be imported as samples.
const labColumns=['mode','run_id','client_id','start','end','time','metric','unit','source','value']
const labMetricUnits=new Map([
  ['receiver','Mbps'],['latency','ms'],['p95','ms'],['loss','%'],['retry','%'],['utilisation','%']
])
// Python counts U+0085 as a space and JavaScript doesn't, so refuse every control character.
function labSourceOk(text) { return !!text && text.length<=256 && !/[\x00-\x1f\x7f-\x9f]/.test(text) }
function labCSVLine(fields) {
  return fields.map(value=>{
    let text=String(value??'')
    // Quoting alone does not prevent spreadsheet formula evaluation.
    if (typeof value==='string' && /^[\s\u0000-\u001f]*[=+@＝＋－＠-]/u.test(text)) text="'"+text
    return '"'+text.replaceAll('"','""')+'"'
  }).join(',')+'\r\n'
}
function labSample(e,run) {
  let csv='\ufeff'+labCSVLine(labColumns)
  if (run?.status!=='completed' || run.config.simulated!==e.simulated) return csv
  const {aps,clients,scenario}=run.config
  for (const [i,c] of clients.entries()) {
    const side=c.apId===aps[0].id?'A':'B'
    if (scenario['load'+side]!=='loaded') continue
    csv+=labCSVLine([e.simulated?'SIMULATED':'LIVE',run.id,c.id,run.start,run.end,'','receiver','Mbps',
      e.simulated?'SIMULATED-'+(i+1):'',e.simulated?(side==='A'?80:90):null])
  }
  return csv
}

// Accept RFC-style quoted fields, including doubled quotes and embedded line
// breaks. Track physical line numbers even when a record spans several lines.
function* labRecords(text,maxColumns=32) {
  let line=1, first=1, row=[], field='', quoted=false, closed=false
  for (let i=text.charCodeAt(0)===0xfeff?1:0;i<=text.length;i++) {
    const c=text[i]??'\n'
    const newline=c==='\r'||c==='\n'
    if (newline && c==='\r' && text[i+1]==='\n') i++
    if (quoted) {
      if (c==='"' && text[i+1]==='"') {field+='"';i++}
      else if (c==='"') {quoted=false;closed=true}
      else {field+=newline?'\n':c;if (newline) line++}
    } else if (c===',' || newline) {
      if (row.length>=maxColumns) throw Error(`Row ${first} has too many columns.`)
      row.push(field.trim())
      if (newline) {
        if (row.length>1 || row[0]) yield {line:first,row}
        row=[]
        first=++line
      }
      field='';closed=false
    } else if (closed || c==='"' && field) throw Error(`Check the quotes on row ${first}.`)
    else if (c==='"') quoted=true
    else field+=c
  }
  if (quoted) throw Error(`Unclosed quote on row ${first}.`)
}

function labUTC(text) {
  if (!text) return null
  // Date.parse alone accepts e.g. 31 February and assumes a local zone.
  const parts=/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(text)
  const ms=Date.parse(text)
  const year=new Date(ms).getUTCFullYear()
  if (!parts || !(year>=1 && year<=9999) || new Date(parts[1]).toISOString().slice(0,10)!==parts[1])
    throw Error('Use an ISO date and time with seconds and a time zone, e.g. 2026-01-01T12:00:00Z.')
  return new Date(ms).toISOString()
}

function labParse(text,e) {
  const rows=[], errors=[], runs=new Map(e.runs.map(r=>[r.id,r]))
  const seen=new Set()
  function key(run,s) {
    const subject=s.metric==='utilisation'?run.config.clients.find(c=>c.id===s.clientId)?.apId:s.clientId
    return JSON.stringify([run.id,subject,s.metric,s.source,...[s.start,s.end,s.time].map(Date.parse)])
  }
  const columns=[]
  let heading, count=0
  try {
    if (text.length>8*1024*1024) throw Error('Select a CSV of at most 8 MiB.')
    for (const run of runs.values()) {
      for (const s of run.samples) seen.add(key(run,s))
    }
    for (const {line,row} of labRecords(text,labColumns.length)) {
      if (!heading) {
        heading=row
        for (const field of row) {
          const name=field.toLowerCase().replaceAll(' ','_')
          if (!labColumns.includes(name) || columns.includes(name))
            throw Error(`Row ${line} contains an unknown or repeated heading “${field.slice(0,80)}”.`)
          columns.push(name)
        }
        const required=['run_id','client_id','metric','unit','source','value']
        if (!columns.includes('time')) required.push('start','end')
        if (e.simulated) required.push('mode')
        const missing=required.filter(k=>!columns.includes(k))
        if (missing.length) throw Error(`Row ${line} is missing ${missing.join(', ')}.`)
        continue
      }
      if (++count>50000) throw Error('Limit imports to 50,000 samples per file.')
      try {
        if (row.length!==columns.length) throw Error('Column count differs from the header.')
        const data=Object.fromEntries(columns.map((name,i)=>[name,row[i]]))
        const {run_id:runId,client_id:clientId,metric,unit,source}=data
        const mode=e.simulated?'SIMULATED':'LIVE'
        if ((data.mode??'LIVE').toUpperCase()!==mode || !e.simulated && /^SIMULATED\b/i.test(source))
          throw Error(`Only ${mode} measurements belong in this experiment.`)
        const run=runs.get(runId)
        if (run?.status!=='completed' || run.config.simulated!==e.simulated) throw Error('Choose a completed run in this experiment.')
        if (!run.config.clients.some(c=>c.id===clientId)) throw Error('Unknown client for this run.')
        if (!labSourceOk(source)) throw Error('Supply a source ID of 1 to 256 characters on one line.')
        if (!labMetricUnits.has(metric)) throw Error('Unknown metric. Use '+[...labMetricUnits.keys()].join(', ')+'.')
        if (unit!==labMetricUnits.get(metric)) throw Error(`Use ${labMetricUnits.get(metric)} for ${metric}.`)
        const value=data.value===''?null:Number(data.value)
        if (value!==null && (!/^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(data.value) ||
            !Number.isFinite(value) || unit==='%' && value>100)) throw Error('Use a non-negative number, 0 to 100 for percentages, or leave blank.')
        const start=labUTC(data.start), end=labUTC(data.end), time=labUTC(data.time)
        if (time ? start||end : !start||!end||start>=end) throw Error('Supply either a sample time or a start and a later end.')
        if (Date.parse(start||time)<Date.parse(run.start) || Date.parse(end||time)>Date.parse(run.end))
          throw Error('Time falls outside the measured run window.')
        const result={runId,clientId,metric,unit,source,value,start,end,time}
        const id=key(run,result)
        if (seen.has(id)) throw Error('Duplicate sample for this client or AP, source, metric and time.')
        seen.add(id)
        rows.push(result)
      } catch(err) {errors.push(`Row ${line} · ${err.message}`)}
    }
    if (!count) errors.push('Include a header and at least one sample.')
  } catch(err) {errors.push(err.message)}
  return {valid:!errors.length,rows,errors,columns,heading}
}

function labPreview({rows,errors,columns,heading}) {
  const mapping=columns.map((k,i)=>esc(heading[i])+' → '+esc(k.replaceAll('_',' '))).join(' · ')
  const problems=errors.length?`<div class="notice" role="alert"><div><b>${errors.length} errors. No rows imported.</b>
    ${errors.slice(0,50).map(s=>`<div>${esc(s)}</div>`).join('')}${errors.length>50?'Showing first 50 errors.':''}</div></div>`:''
  return `<h3>Column mapping</h3><p>${mapping}</p>${problems}
    <p>${rows.length} valid samples · ${rows.filter(s=>s.value==null).length} missing values · Times in UTC</p>
    ${rows.length?`<div class="lab-scroll" tabindex="0"><table><thead><tr><th>Metric</th><th>Value</th><th>Source</th><th>Time or window</th><th>Client</th><th>Run</th></tr></thead><tbody>
      ${rows.slice(0,10).map(s=>`<tr><td>${esc(s.metric)}</td><td>${s.value==null?'Missing':esc(s.value)+' '+esc(s.unit)}</td>
        <td>${esc(s.source)}</td><td>${esc(s.time||s.start+' to '+s.end)}</td><td>${esc(s.clientId)}</td><td>${esc(s.runId)}</td></tr>`).join('')}
    </tbody></table></div>${rows.length>10?'<small>Showing the first ten valid samples.</small>':''}`:''}`
}

function undeliveredNote(r) {
  return `The last ${r.undelivered} of ${r.sentPackets} datagrams did not arrive before the test ended.`
}
// Project an explicit set of fields into both exports. Free text can contain
// names or addresses anywhere. Replace whole fields, never just known strings.
function labExport(e,kind,redact=false) {
  if (e.runs.some(r=>r.config.simulated!==e.simulated)) throw Error('Separate simulated and live results before exporting.')
  const aliases=new Map()
  function alias(type,value) {
    if (!redact || !value) return value
    if (!aliases.has(type)) aliases.set(type,new Map())
    const ids=aliases.get(type)
    if (!ids.has(value)) ids.set(value,type+' '+(ids.size+1))
    return ids.get(value)
  }
  const free=v=>!v?'Unrecorded':redact?'Redacted':v
  const choice=(v,allowed)=>!redact || allowed.includes(v)?v:'Redacted'
  const number=v=>Number.isFinite(v)?v:null
  const stamp=v=>v?labUTC(v):''
  const id=(type,x)=>alias(type,x.id)
  const label=(type,x)=>redact?id(type,x):kind==='html'?x.name:x.name+' ('+x.id+')'
  const mode=e.simulated?'SIMULATED':'LIVE'
  const title=mode+' · '+(redact?'Redacted experiment':e.name)
  const header=['mode','experiment_id','record','run_id','repetition_id','round','scenario_id','ap_id','client_id',
    'start','end','time','metric','unit','source','value','detail']
  const lines=[], html=[]
  function write(record,detail,fields={}) {
    if (kind==='html') {
      if (record==='Setup'||record==='Run') {
        const parts=detail.split(' · ')
        const heading=parts.splice(0,record==='Run'?4:2).join(' · ')
        html.push(`<h3>${record} ${esc(heading)}</h3><p>${esc(parts.join(' · '))}</p>`)
      } else html.push(`<p><b>${esc(record)}</b> ${esc(detail)}</p>`)
    } else {
      const row={mode,experiment_id:id('Experiment',e),record,detail,...fields}
      // Flow records may use an explicit offset. Keep relative seconds in detail.
      for (const key of ['start','end','time']) if (row[key]) row[key]=reportUTC(row[key]) ?? row[key]
      lines.push(labCSVLine(header.map(k=>row[k])))
    }
  }
  const method='Exported by '+exporter+'. Start, end and time are UTC. Flow interval and probe offsets are elapsed seconds. '+
    'Compare receiver goodput in decimal Mbps over identical windows. Keep manual summaries, timestamped CSV samples and iPerf3 results separate.'
  const limitations='Blank values mean unavailable. RSSI belongs to the observer laptop. Check client association, channel conditions and wired headroom. A configured feature does not prove OFDMA scheduling. Results alone cannot establish cause or determine success.'
  write('Experiment',title)
  write('Method',method)
  write('Limitations',limitations)
  // Number everything once, in plan order. Every table and line then agrees.
  for (const [type,items] of [['Scenario',e.scenarios],['AP',e.aps],['Client',e.clients],['Run',e.runs]])
    for (const item of items) id(type,item)
  function describe(s) {
    const state=v=>choice(v,['loaded','idle','off'])
    return [label('Scenario',s),`A ${state(s.loadA)} on ${number(s.channelA)}, B ${state(s.loadB)} on ${number(s.channelB)}`,
      'OFDMA '+choice(s.ofdma,['on','off','unknown']),s.wifiMode && 'Wi-Fi '+choice(s.wifiMode,['802.11ax','802.11n','802.11ac']),
      choice(s.profile,['Bulk transfer','Small packets']),choice(s.direction,['Uplink','Downlink','Bidirectional']),
      choice(s.offered,['Saturated TCP per client','128-byte UDP packets at 1,000 packets/s per client'])].filter(Boolean).join(' · ')
  }
  function setup(c) {
    const modeText=c.mode==='wifi'?'Wi-Fi mode comparison':c.mode==='ofdma'?'OFDMA comparison':'Channel comparison'
    const group=x=>x.apId===c.aps[0].id?'A':'B'
    return [
      ['Setup',`${modeText} · ${choice(c.band,['5','2.4'])} GHz · ${number(c.warmup)} s warm-up · ${number(c.duration)} s measured · ${number(c.repetitions)} repetitions · ${choice(c.order,['shuffled','counterbalanced'])} · Seed ${free(c.seed)}`],
      ['Hypothesis',free(c.hypothesis)],['Success criteria',free(c.criteria)],
      ['Layout',free(c.layout)],['Background activity',free(c.background)],
      ['Wired link',`${number(c.wiredMbps)??'Unknown'} Mbps · Headroom check · ${free(c.headroom)}`],
      ...c.aps.map((a,i)=>['AP '+(i?'B':'A'),`${label('AP',a)} · Model ${free(a.model)} · Firmware ${free(a.firmware)} · SSID ${free(a.ssid)} · BSSID ${free(a.bssid)} · Position ${free(a.position)} · Power ${free(a.power)} · ${number(a.width)} MHz`,{ap_id:id('AP',a)}]),
      ...c.clients.map(x=>['Client',`${label('Client',x)} · Group ${group(x)} · Model ${free(x.model)} · OS ${free(x.os)} · Position ${free(x.position)}`,{client_id:id('Client',x),ap_id:alias('AP',x.apId)}])
    ]
  }
  // Reference each distinct saved setup once, even for many repetitions.
  const setups=new Map()
  function setupNumber(config) {
    const {scenario,scenarios,schedule,runs,baselineId,iperf,...settings}=config
    const key=JSON.stringify(settings)
    if (!setups.has(key)) {
      const rows=setup(config)
      const n=setups.size+1
      setups.set(key,n)
      rows[0][1]=n+(n===1?' · Current plan':' · Run snapshot')+' · '+rows[0][1]
      for (const row of rows) write(...row)
    }
    return setups.get(key)
  }
  if (kind==='html') html.push('<h2>Configuration and scenarios</h2>')
  setupNumber(e)
  for (const s of e.scenarios)
    write('Scenario',describe(s)+(s.id===e.baselineId?' · Baseline':''),{scenario_id:id('Scenario',s)})
  const snapshots=e.runs.map(r=>setupNumber(r.config))
  // Export typed iPerf3 summaries. Raw logs and command arguments stay local.
  const pathDetail=test=>{
    const route=test.route||test.routes?.[test.profile?.address]
    const warnings=[...(route?.warnings||[]),...(test.before?.warnings||[]),...(test.after?.warnings||[])]
    return [route && 'Route '+choice(route.kind,['Wi-Fi','Ethernet','Loopback','VPN','Unknown']),
      (test.changed||test.routeChange)?'Route or association changed':test.changed===null && 'Link change not checked',
      test.result?.undelivered && undeliveredNote(test.result),
      warnings.length && 'Path warnings · '+free([...new Set(warnings)].join(' '))].filter(Boolean).join(' · ')
  }
  for (const g of e.iperf?.groups||[]) {
    const code=alias('Test',g.code)
    const original='Setup '+setupNumber(g.config)+' · '+(g.wired?'Wired':describe(g.config.scenario))
    const group={run_id:g.runId?alias('Run',g.runId):code,round:number(g.round),scenario_id:g.wired?'':id('Scenario',g.config.scenario)}
    const stations=g.wired?['wired']:g.config.clients.filter(c=>
      g.config.scenario[c.apId===g.config.aps[0].id?'loadA':'loadB']==='loaded').map(c=>c.id)
    const names=ids=>ids.map(v=>v==='wired'?'Wired':alias('Client',v)).join(', ')||'None'
    const complete=g.entries.filter(x=>x.status==='completed').map(x=>x.clientId)
    write('Standard iPerf3',[code,original,g.runId && 'Lab attempt '+group.run_id,'Planned '+names(stations),
      'Completed '+names(complete),'Missing '+names(stations.filter(v=>!complete.includes(v))),
      g.common?.reason && 'No combined window · '+free(g.common.reason)].filter(Boolean).join(' · '),group)
    for (const entry of g.entries) {
      const client=g.config.clients.find(c=>c.id===entry.clientId)
      const source=entry.source==='live'?'Beacon iPerf3':'Imported iPerf3 · origin unverified'
      const info={...group,source,client_id:g.wired?'Wired':alias('Client',entry.clientId),ap_id:g.wired?'':alias('AP',client.apId)}
      write('iPerf3 evidence',[code,info.client_id,source,choice(entry.status,['running','completed','stopped','interrupted','failed','timeout']),
        entry.error && free(entry.error),pathDetail(entry),
        entry.startUtc?'Measured zero '+stamp(entry.startUtc)+' ± '+number(entry.uncertaintyMs)+' ms · '+free(entry.clockSource):'Clock unverified'
      ].filter(Boolean).join(' · '),info)
      if (entry.status!=='completed') continue
      const r=entry.result, prefix=code+' · '+info.client_id+' · '+r.protocol+' '+r.direction
      const metric=(name,value,unit)=>{
        if (Number.isFinite(value)) write('iPerf3',prefix+' · '+name+' · '+value+' '+unit,
          {...info,metric:name,unit,value})
      }
      metric('Receiver',r.receiverMbps,'Mbps')
      if (r.targetBps>0) metric('Offered',r.targetBps*r.streams/1e6,'Mbps')
      metric('TCP retransmissions',r.retransmits,'count')
      metric('UDP receiver loss',r.lossPercent,'%')
      metric('UDP jitter',r.jitterMs,'ms')
      for (const [period,p] of Object.entries(entry.probe?.periods||{})) {
        metric('ICMP '+period+' valid',p.count,'count')
        for (const key of ['median','p95','p99']) metric('ICMP '+period+' '+key,p[key],'ms')
        metric('ICMP '+period+' timeouts',p.timeoutPercent,'%')
        if (p.warning) write('Probe warning',prefix+' · '+period+' · '+p.warning,info)
      }
    }
    const c=g.common
    if (Number.isFinite(c?.receiverMbps)) write('Matched iPerf3 receiver',
      code+' · '+c.receiverMbps+' Mbps · '+c.seconds+' s · '+c.count+' complete intervals',
      {...group,start:c.startUtc,end:c.endUtc,metric:'Receiver',value:c.receiverMbps,unit:'Mbps'})
  }
  if (e.runs.some(r=>r.flow)) {
    if (kind==='html') html.push(flowCompare(e,redact&&alias))
    flowExport(e,{kind,redact,alias,free,write})
  }
  if (kind==='html') html.push(labCompare(e,redact&&alias),'<h2>Run log and notes</h2>')
  for (const [i,r] of e.runs.entries()) {
    const info={run_id:id('Run',r),repetition_id:alias('Repetition',r.repetitionId),round:number(r.round),scenario_id:alias('Scenario',r.scenarioId)}
    const state=choice(r.status,['completed','cancelled','interrupted','warmup','measuring','recorded','planned'])
    const window=r.start?stamp(r.start)+' to '+(stamp(r.end)||'unknown end'):'No measured window'
    write('Run',[`${i+1} · ${state} · Round ${number(r.round)} · Setup ${snapshots[i]}`,describe(r.config.scenario),
      r.flow&&!r.start?'Flow evidence':r.external?'External timing':'Beacon timer',window,number(r.elapsed)+' s',
      r.scanPause>0 && `Automatic scans paused (previously every ${number(r.scanPause)} s)`,
      r.exclusion && 'Excluded · '+free(r.exclusion)].filter(Boolean).join(' · '),{...info,start:stamp(r.start),end:stamp(r.end),time:stamp(r.startedAt)})
    const observed=v=>choice(v,['yes','no','unknown'])
    for (const [index,test] of (r.quick||[]).entries()) {
      const time=reportUTC(test.end) || ''
      const prefix=[info.run_id,'Quick test '+(index+1),'This laptop',time || 'Time unverified',pathDetail(test)].filter(Boolean).join(' · ')
      if (test.error) write('OpenSpeedTest',prefix+' · '+free(test.error),{...info,source:'OpenSpeedTest',time})
      for (const [metric,value,unit] of [['Download',test.download,'Mbps'],['Upload',test.upload,'Mbps'],['Median HTTP RTT',test.latency,'ms']])
        if (value!=null) write('OpenSpeedTest',prefix+' · '+metric+' · '+number(value)+' '+unit,
          {...info,source:'OpenSpeedTest',metric,unit,value:number(value),time})
    }
    write('OFDMA observations',`Uplink ${observed(r.ofdmaUL)} · Downlink ${observed(r.ofdmaDL)} · Evidence ${free(r.evidence)}`,info)
    for (const o of r.observations) {
      const client=alias('Client',o.clientId)
      const name=r.config.clients.find(c=>c.id===o.clientId)?.name
      write('Association',`${redact?client:name} · BSSID ${free(o.bssid)}`,{...info,client_id:client})
    }
    for (const note of r.notes) write('Note',stamp(note.time)+' · '+free(note.text),{...info,time:stamp(note.time)})
    const sources=new Set()
    for (const [record,series] of [['Manual summary',r.summaries],['CSV sample',r.samples]]) {
      for (const x of series) {
        const source=alias('Source',x.source)
        sources.add(record+' · '+source)
        if (kind==='html') continue
        const client=r.config.clients.find(c=>c.id===x.clientId)
        write(record,'',{...info,client_id:alias('Client',x.clientId),ap_id:alias('AP',client?.apId),
          start:stamp(x.start),end:stamp(x.end),time:stamp(x.time),metric:choice(x.metric,[...labMetricUnits.keys()]),
          unit:choice(x.unit,['Mbps','ms','%']),source,value:number(x.value)})
      }
    }
    if (kind==='html' && sources.size) write('Sources',[...sources].join(' · '),info)
    if (kind==='csv') {
      for (const o of r.observer) {
        const detail=`${free(o.status)} · Interface ${free(o.interface)} · BSSID ${free(o.bssid)} · Channel ${number(o.channel)??'unknown'} · Band ${choice(o.band,['2.4','5','6',null])??'unknown'} GHz`
        write('Observer laptop',detail,{...info,time:stamp(o.time),metric:'RSSI',unit:'dBm',value:number(o.rssi)})
      }
    }
  }
  if (kind==='csv') {
    const {series,pairs,differences,omitted}=labAnalysis(e)
    const groupName=g=>id('Scenario',g.config.scenario)+' · Series '+g.number
    for (const g of series) {
      const scenario_id=id('Scenario',g.config.scenario)
      for (const {run,result} of g.rows)
        write('Combined receiver',`Series ${g.number} · n = ${result.count}`,{
          scenario_id,run_id:id('Run',run),metric:'goodput',unit:'Mbps',value:result.total})
      write('Median receiver',`Series ${g.number} · ${g.count} runs`,{scenario_id,metric:'goodput',unit:'Mbps',value:g.median})
    }
    for (const {run,reason} of omitted) write('Outside comparison',reason,{run_id:id('Run',run)})
    const match=({shared,separate})=>groupName(shared)+' vs '+groupName(separate)
    for (const pair of pairs) write('Capacity penalty',match(pair),{metric:'penalty',unit:'%',value:pair.penalty})
    for (const {on,off,delta} of differences)
      write('OFDMA on minus off',match(on)+' minus '+match(off),{metric:'difference',unit:'percentage points',value:delta})
    return '\ufeff'+labCSVLine(header)+lines.join('')
  }
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${esc(title)} | PiNT Beacon Lab</title>
    <style>body{max-width:1100px;margin:3% auto;padding:0 2%;font:15px/1.45 system-ui;color:#16283b;overflow-wrap:anywhere}
    h1{border-top:4px solid #007869;padding-top:.5em}b,h2,h3{color:#006758}h2,h3{break-after:avoid}p{white-space:pre-line;margin:.5em 0}
    h3{border-top:1px solid #aac5c6;padding-top:1em}table{width:100%;border-collapse:collapse;text-align:left;font-size:.9em}
    td,th{padding:.4em;border-bottom:1px solid #aac5c6;vertical-align:top}tr{break-inside:avoid}
    @page{size:landscape;margin:14mm}@media print{body{font-size:10pt;margin:0;padding:0}table{table-layout:fixed}}</style></head>
    <body><h1>PiNT Beacon Lab · ${esc(mode)}${redact?' · Redacted':''}</h1>${html.join('')}</body></html>`
}
