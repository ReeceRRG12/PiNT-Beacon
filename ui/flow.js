// Only approved evidence lives on the Lab attempt. A file is never a test plan.
let flowPending=null
function flowSelected(e) { return e?.runs.find(r=>r.id===labRunId)||e?.runs.at(-1) }
function flowBlank(pinId=null) {
  return {version:1,code:'B-'+labId().slice(0,8).toUpperCase(),pinId,records:[],group:null}
}
function flowAttempt(e,slot,pinId) {
  const run=labAttempt(e,slot)
  return {...run,status:'planned',startedAt:null,external:true,flow:flowBlank(pinId)}
}
function flowPrepare(e,slot,pinId=null) {
  const run=flowAttempt(e,slot,pinId)
  if (!ipClients(run.config,false).length) throw Error('Choose a scenario with at least one loaded station.')
  e.runs.push(run)
  labSelectRun(run)
  labCommit('flow')
  return run
}
function flowSheet(e,run) {
  const f=run.flow,c=run.config,s=c.scenario,clients=ipClients(c,false)
  return [
    (e.simulated?'SIMULATED · ':'')+'Beacon '+f.code+' · '+e.name+' · '+s.name+' · round '+run.round,
    'Experiment '+e.id+' · attempt '+run.id+(f.pinId!=null?' · survey pin '+f.pinId:''),
    'Use the same experiment code in Flow. Include '+f.code+' in the operator notes.',
    'Owner: external PiNT Flow. Start and stop there. Check a wired endpoint and one port per station.',
    c.band+' GHz · '+s.profile+' · '+s.offered+' · '+s.direction+' relative to client',
    c.warmup+' s warm-up · '+c.duration+' s measured. Keep positions, power, stream count and rate fixed.',
    ...clients.map(x=>{
      const i=c.aps.findIndex(a=>a.id===x.apId),ap=c.aps[i]
      return ipName(c,x)+' · Ch '+(i?s.channelB:s.channelA)+' · '+ap.width+' MHz · power '+(ap.power||'verify')+
        ' · position '+(x.position||'verify')+' · expected BSSID '+(ap.bssid||'verify on client')
    }),
    'OFDMA setting '+s.ofdma+'. Verify actual scheduling separately. Avoid the Pi management hotspot and unintended VPN or Ethernet routes.',
    'Wired capacity '+(c.wiredMbps?c.wiredMbps+' Mbps':'unknown')+' · '+(c.headroom||'check spare capacity first'),
    'Confirm the roster. Save group JSON and one network.run/1 per station. Record actual measured UTC boundaries and clock uncertainty.'
  ].join('\n')
}
function flowSlots(e) {
  return e.schedule.map(slot=>[slot.id,e.scenarios.find(s=>s.id===slot.scenarioId).name+' · round '+slot.round])
}
function flowPilot(e) {
  return e.schedule.find(slot=>slot.scenarioId===e.scenarios.find(s=>s.loadA==='loaded'&&s.loadB==='loaded')?.id)||e.schedule[0]
}
function flowPins(e,current,id='flow-pin') {
  if (e.simulated!==isDemo() || !doc.measurements.length) return ''
  return `<label>Survey pin${select(id,[['','No pin'],...doc.measurements.map(m=>[m.id,'#'+m.id+' · '+m.room])],current??'','Survey pin')}</label>`
}
function flowOrigin(r) {
  return r.source==='simulated'?'SIMULATED':r.source==='live'?'Flow live':'Unverified · '+r.source
}
function flowStatus(r) {
  return flowOrigin(r)+' · '+(flowComplete(r)?'completed':r.outcome)
}
function flowWarnings(r) {
  const list=[...(r.warnings||[])]
  if (r.redacted) list.push('Redacted IDs cannot link separate exports.')
  if (!flowClocked(r)) list.push('Clock unverified. Keep separate from cross-host calculations.')
  if (!r.intervals.some(i=>i.role==='receiver'&&!i.omitted)) list.push('No measured receiver intervals.')
  if (r.source==='live' && r.intervals.some(i=>i.role==='receiver'&&!i.omitted&&!i.timing_source))
    list.push('Receiver timing bounds missing.')
  if (!flowComplete(r)) list.push('Outcome '+r.outcome+'. Retained outside comparisons.')
  if (!['simulated','live'].includes(r.source)) list.push('Origin unverified. Use only as individual evidence.')
  return list
}
function flowParticipant(r,station='') {
  const c=r.config,p=r.path||{},clock=r.clock
  const timing=[...new Set(r.intervals.filter(i=>i.role==='receiver'&&!i.omitted).map(i=>i.timing_source).filter(Boolean))]
  const seconds=n=>n==null?'unknown':n+' s'
  const summary=r.summaries.map(m=>[m.repetition??'?',m.direction,m.role,ipValue(m.seconds),ipValue(m.mbps),
    ipValue(m.jitter_ms),ipValue(m.loss_percent)])
  return `<article class="flow-client">
    <div class="split"><b>${esc(station||r.label||r.endpoint_id)}</b><span class="tag">${esc(flowStatus(r))}</span></div>
    <p class="mono">${esc(r.endpoint_id)} · ${esc(r.role)}</p>
    <p>${esc([r.profile,c.protocol,c.direction,c.streams!=null?c.streams+(c.streams===1?' stream':' streams'):'',c.rate===0?'Uncapped':c.rate!=null?c.rate+' Mbps target':'',
        c.host?c.host+':'+(c.port??'?'):'Unknown server',r.engine].filter(Boolean).join(' · '))}</p>
    <p>${esc(r.started||'Unknown start')} · ${esc(seconds(r.elapsed))} elapsed · ${r.intervals.length} intervals</p>
    <small>Idle ${seconds(c.idle)} · warm-up ${seconds(c.warmup)} · planned ${seconds(c.duration)} · recovery ${seconds(c.recovery)}
      · ${esc(clock.method)} · offset ${fmt(clock.offset_ms,' ms')} ± ${fmt(clock.uncertainty_ms,' ms')} · ${esc(timing.join(', ')||'No engine bounds')}</small>
    ${summary.length?ipTable('Measurement summaries',['Rep','Client direction','Role','Actual s','Mbps','Jitter ms','Loss %'],summary):'<p>No measured summary supplied.</p>'}
    ${flowWarnings(r).map(alertBox).join('')}
    <details><summary>IDs, path, phases and original units</summary>
      <p>${esc([p.interface,p.kind,p.source,p.destination,p.wifi?.bssid].filter(Boolean).join(' · ')||'No measured client path')}</p>
      ${raw({...r,intervals:r.intervals.slice(0,10),latency:r.latency&&{...r.latency,samples:r.latency.samples?.slice(0,10)}},'Native evidence · first 10 intervals and probe samples')}
    </details></article>`
}
function flowSimilar(r,entry) {
  const m=entry.result
  return m && m.protocol===r.config.protocol && r.summaries.some(s=>s.direction===m.direction &&
    Number.isFinite(m.receiverMbps) && s.role==='receiver' && Math.abs(s.mbps-m.receiverMbps)<.001 &&
    Math.abs(s.seconds-m.measuredSeconds)<.01)
}
function flowPossibleDuplicate(e,r) {
  return e.iperf?.groups.some(g=>g.entries.some(entry=>flowSimilar(r,entry))) ||
    doc.measurements.some(m=>m.iperf?.some(entry=>flowSimilar(r,entry))) ||
    e.runs.some(run=>run.flow?.records.some(({record:o})=>o.id!==r.id && r.started && r.started===o.started &&
      (r.endpoint_id===o.endpoint_id || flowSame(r.summaries,o.summaries))))
}
function flowEvidence(e,run) {
  const f=run.flow,c=run.config,group=f?.group
  if (!f) return ''
  const expected=ipClients(c,false)
  const missing=expected.filter(x=>!f.records.some(r=>r.clientId===x.id))
  return `<section class="panel lab-card flow-card">
    <div class="split"><h2>${esc(f.annotation||c.scenario.name)} · ${esc(f.code)}</h2>
    ${f.pinId==null?'':'<span class="tag">Pin '+f.pinId+'</span>'}</div>
    <p>${esc(f.retrospective?'Retrospective mapping':run.status)} · ${esc(run.id)} · round ${run.round}
      ${run.exclusion?' · Excluded · '+esc(run.exclusion):''}</p>
    ${f.window?'<p>Operator window · '+esc(f.window.join(' to '))+' · reference only</p>':''}
    ${f.training?alertBox('SIMULATED · Use the time cursor at 16 s to inspect the change. Compare all five attempts.'):''}
    <details ${!flowControlOpen()&&!f.records.length&&!group?'open':''}><summary>External run sheet · owner PiNT Flow</summary>
      <textarea id="flow-sheet" aria-label="Run sheet" readonly rows="7">${esc(flowSheet(e,run))}</textarea>
      <div class="row">${btn('flowCopy','Copy run sheet')}${btn('flowWindow','Mark measured window')}
      ${run.status==='planned'&&!f.managedStarted?btn('flowObserve','Observe external test','history'):''}</div></details>
    <div class="row">${btn('labTab:runs','Notes and observations')}${btn('labTab:compare','Compare')}${btn('flowRepeat','Repeat with fresh code','sync')}</div>
    ${missing.length?alertBox('Awaiting evidence · '+missing.map(x=>ipName(c,x)).join(', ')):''}
    ${group?`<p>Flow group ${esc(group.group_id)} · ${group.expected.length} expected · ${group.missing.length} missing</p>
      ${(group.warnings||[]).map(alertBox).join('')}${raw(group,'Controller report · source values only')}`:''}
    ${flowAnalysis(run).map(row=>`<p><b>${esc(row.protocol+' '+row.direction)} · ${ipValue(row.mbps,' Mbps')}</b>
      · ${row.count?esc(row.startUtc+' to '+row.endUtc+' · '+row.count+' intervals'):'No verified common window'}
      ${row.reason?' · '+esc(row.reason):''}</p>`).join('')}
    ${f.records.map(({clientId,record:r})=>{
      const name=ipName(c,c.clients.find(x=>x.id===clientId))
      return (flowPossibleDuplicate(e,r)?alertBox('Possible duplicate measurement. Check the raw iPerf3 and Flow sources before reporting. These series stay separate.'):'')+
        `<details><summary>${esc(name)} · ${esc(flowStatus(r))}</summary>${flowParticipant(r,name)}</details>`
    }).join('')}
  </section>`
}
// A direct LAN test stays in this dialogue. Only the optional iPerf3 setup
// below creates a Lab experiment.
function flowServerDialog(stock=false) {
  const modes=`<div class="segmented" role="group" aria-label="Server mode">
    ${btn('flowServer','PiNT Flow','',stock?'':'chosen',stock?'aria-pressed="false"':'aria-pressed="true" disabled')}
    ${btn('flowServerStock','iPerf3','',stock?'chosen':'',stock?'aria-pressed="true" disabled':'aria-pressed="false"')}</div>`
  modal('Test a PiNT Flow server',`<div class="lab flow-card">${modes}${stock?flowServerForm():flowNativeForm()}</div>`,'',true)
  if (!stock && !prefs.flowOffline) return flowNativeSources()
}
function flowNativeForm() {
  if (prefs.flowOffline) return alertBox('LAN tests are disabled in offline mode.')
  return `<p>On the other computer, open PiNT Flow → Server. Choose <b id="fn-mode">LAN speed test</b>, select its LAN address and start the server.</p>
    <div class="lab-grid">
      <label>Server IPv4<input id="fn-address" type="text" autocomplete="off" placeholder="192.168.1.20"></label>
      <label>Local interface<select id="fn-source" disabled><option value="">Loading local addresses…</option></select></label>
    </div>
    <div class="row">${btn('flowNativeSources','Refresh')}<small>Choose the Wi-Fi or Ethernet address to test.</small></div>
    <details><summary>More settings · TCP <span id="fn-settings">5202</span></summary>
      <div class="lab-grid">
        <label>Server port<input id="fn-port" type="number" min="1" max="65535" step="1" value="5202"></label>
        <label class="check"><input id="fn-limited" type="checkbox">Limited test</label>
        <label id="fn-limit" hidden>Cap per direction (Mbps)<input id="fn-rate" type="number" min="1" max="100" step="1" value="1" disabled></label>
      </div>
      <small>A limited test uses 1 to 100 Mbps for two seconds each way. Select Limited test on the server and stay within its limit.</small>
    </details>
    <p><span id="fn-plan">Upload for 10 seconds, then download for 10 seconds.</span> This may slow other traffic.</p>
    <p>Use a trusted network. Flow does not verify the other computer’s identity.</p>
    <label class="check"><input id="fn-authorise" type="checkbox">I am authorised to send traffic between these computers.</label>
    ${prefs.platform==='win32'?'<label class="check"><input id="fn-experimental" type="checkbox">Enable experimental Windows live test</label>':''}
    <div class="row">${btn('flowNativeStart','<span id="fn-start">Start speed test</span>','right','primary')}<span id="fn-error" role="alert"></span></div>`
}
async function flowNativeSources() {
  const button=$('[data-action=flowNativeSources]'), source=$('#fn-source'), error=$('#fn-error')
  if (!dlg.open || !button || button.disabled || prefs.flowOffline) return
  button.disabled=source.disabled=true
  $('#fn-authorise').checked=false
  source.innerHTML='<option value="">Choose a source</option>'
  error.textContent=''
  try {
    const rows=await api().flow_native_sources()
    if (!dlg.open || source!==$('#fn-source')) return
    if (!rows.length) {
      error.textContent='No eligible local IPv4 addresses. Check your connection and reload sources.'
      return
    }
    for (const row of rows) source.add(new Option(row.interface+' · '+row.address,row.address))
    if (rows.length===1) source.value=rows[0].address
    $('#fn-authorise').checked=false
    source.disabled=false
  } catch {
    error.textContent='Could not load sources. Check your connection and that PiNT Flow supports LAN speed tests.'
  } finally { button.disabled=false }
}
function flowNativeResult(record,rate) {
  const status={completed:'Test completed',partial:'Partial result · confirmation incomplete',
    cancelled:'Test stopped',failed:'Test failed'}
  if (record?.schema!=='network.run/1' || record.source!=='live' || record.engine!=='PiNT Flow TCP/1' ||
      !Object.hasOwn(status,record.outcome)) throw Error('Invalid LAN test result.')
  const receiver=direction=>{
    const row=record.summaries.find(x=>x.direction===direction && x.role==='receiver' && !x.omitted)
    return ipValue(row?.mbps,' Mbps')
  }
  const up=receiver('upload'), down=receiver('download')
  if (record.outcome==='completed' && [up,down].includes('Unavailable')) throw Error('Missing receiver result.')
  return `<p role="status"><b>${status[record.outcome]}</b></p>
    <div class="flow-rates">${facts([['Upload received',up],['Download received',down]])}</div>`+
    (rate==='auto'?'':`<p>Limited to ${rate} Mbps per direction. Maximum link speed is unknown.</p>`)+
    (record.outcome==='failed'?alertBox('Check the local interface, server address, mode and port.'):'')
}
async function flowNativeStart() {
  const source=$('#fn-source'), error=$('#fn-error')
  if (!dlg.open || !source || prefs.flowOffline || working) return
  const host=$('#fn-address').value.trim(), port=$('#fn-port').valueAsNumber
  const rate=$('#fn-limited').checked?$('#fn-rate').valueAsNumber:'auto'
  const authorised=$('#fn-authorise').checked, experimental=!!$('#fn-experimental')?.checked
  if (source.disabled || !source.value) return error.textContent='Choose a local IPv4 address.'
  const parts=host.split('.')
  if (parts.length!==4 || parts.some(p=>!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p)>255) ||
      parts[0]==='127' || [...source.options].some(o=>o.value===host))
    return error.textContent='Enter the other computer’s LAN IPv4 address.'
  if (!Number.isInteger(port) || port<1 || port>65535 || port===5201)
    return error.textContent='Check the server port in More settings. Port 5201 is reserved for iPerf3.'
  if (rate!=='auto' && (!Number.isInteger(rate) || rate<1 || rate>100))
    return error.textContent='Set a whole number from 1 to 100 Mbps in More settings.'
  if (!authorised || prefs.platform==='win32' && !experimental)
    return error.textContent='Confirm authorisation'+(prefs.platform==='win32'?' and Windows opt-in':'')+'.'
  if (refreshing) return error.textContent='Wait for the scan to finish.'
  working=true
  const address=source.value, title=rate==='auto'?'LAN speed test':'Limited test'
  const timing=rate==='auto'?'10 s per direction':rate+' Mbps · 2 s per direction'
  let result
  try {
    modal(title,`<p id="fn-status" role="status">Testing ${esc(address)} to ${esc(host)} · TCP ${port} · ${timing}</p>
      <progress aria-label="Testing"></progress>`,btn('flowNativeStop','Stop'))
    dlg.querySelector('[data-action=close]').disabled=true
    const record=await api().flow_native_run(address,host,port,rate,authorised,experimental)
    result=`<small>${esc(address)} to ${esc(host)} · TCP ${port}</small>`+flowNativeResult(record,rate)
  } catch {
    result=alertBox('No confirmed result. Check the local interface, server address, mode and port.')
  } finally { working=false }
  modal(title,result,btn('close','Done')+btn('flowServer','New test','right','primary'))
}
async function flowNativeStop() {
  const button=$('[data-action=flowNativeStop]'), status=$('#fn-status')
  if (!working || !button || button.disabled) return
  button.disabled=true
  status.textContent='Stopping test…'
  try { await api().flow_native_stop() }
  catch {
    status.textContent='Could not confirm Stop. Wait for the test to finish or try again.'
    button.disabled=false
  }
}
// A single loaded station makes the first port unambiguous.
function flowServerForm() {
  return `<p>On the other PC, open PiNT Flow → Server. Choose <b>iPerf3</b>, select its LAN IPv4 address, choose Timed and select <b>Start server</b>.
    Enter that address here. 127.0.0.1 points back to this laptop.</p>
    <div class="lab-grid">
      <label>Server IPv4<input id="fs-address" type="text" required maxlength="15" autocomplete="off" placeholder="192.168.1.20"></label>
      <label>Server port<input id="fs-port" type="number" min="1" max="65535" required value="5201"></label>
      <label>Client direction${select('fs-direction',[['download','Download from PC'],['upload','Upload to PC']],'download','Client direction')}</label>
      <label>Planned band${select('fs-band',[['5','5 GHz'],['2.4','2.4 GHz']],'5','Planned band')}</label>
    </div>
    ${prefs.platform==='win32'&&prefs.iperfBundled?'<label class="check"><input id="fs-experimental" type="checkbox">Enable experimental Windows live test</label>':''}
    <div class="row">${prefs.iperfBundled?
      btn('flowServerReview','Review test','right','primary')+btn('flowServerSetup','Customise','sliders'):
      btn('flowServerSetup','Set up test','right','primary')}
      <small>${prefs.iperfBundled?'Built-in iPerf3 · TCP saturation · 1 stream · 2 s warm-up + 10 s measured':'One client · Standard iPerf3 · Review and authorise before Start'}</small></div>
    <div id="fs-error" role="alert"></div>`
}
async function flowServerSetup(review) {
  const address=$('#fs-address'), port=$('#fs-port'), buttons=$$('[data-action=flowServerSetup],[data-action=flowServerReview]')
  if (!buttons.length || buttons[0].disabled || !address.reportValidity() || !port.reportValidity()) return
  const experimental=!!$('#fs-experimental')?.checked
  if (review && prefs.platform==='win32' && !experimental) {
    $('#fs-error').textContent='Opt in to experimental Windows live tests before review.'
    return
  }
  const direction=$('#fs-direction').value
  const e=labNew('standard',$('#fs-band').value,true)
  buttons.forEach(b=>{b.disabled=true})
  let profile
  try {
    // Use Beacon's existing destination and argument checks. No discovery,
    // engine inspection, listener or remote connection during setup.
    profile=(await api().iperf_commands({address:address.value.trim(),port:port.valueAsNumber,
      direction,preset:'tcp',protocol:'TCP',streams:1,warmup:e.warmup,duration:e.duration},1)).profile
  } catch (err) {
    if (address.isConnected) $('#fs-error').textContent=err.message
    return
  } finally { buttons.forEach(b=>{b.disabled=false}) }
  if (!address.isConnected || address.closest('dialog') && !dlg.open) return
  const scenario=e.scenarios[0]
  Object.assign(scenario,{name:'Flow server test',direction:direction==='download'?'Downlink':'Uplink'})
  Object.assign(e,{name:'Flow server · '+profile.address+' · '+profile.port,
    hypothesis:'This laptop can exchange traffic with the selected PiNT Flow server.',
    criteria:'Check receiver goodput and verify the route and association before interpreting the result.',
    layout:'One client and a standard iPerf3 server. Check the planned band and channel independently.',
    scenarios:[scenario],baselineId:scenario.id})
  e.aps.forEach(ap=>{ap.ssid=''})
  e.clients[0].name='This laptop'
  e.schedule=labSchedule(e)
  ipStore(e).profile=profile
  labAdd(e,'iperf')
  if (review) return ipReview(e,false,null,experimental)
  $('#ip-address').focus()
}
function flowPage(e) {
  const run=flowSelected(e), open=flowControlOpen()
  const options=e.runs.map((r,i)=>[r.id,'#'+(i+1)+' · '+(r.flow?.annotation||r.config.scenario.name)+' · '+(r.flow?.code||r.status)]).reverse()
  return `${open?'':`<section class="panel lab-card flow-card">
    <div class="split"><h2>PiNT Flow ${labBadge(e)}</h2><div class="row">
      ${desktop&&!prefs.training&&!isDemo()&&!e.simulated?btn('flowServer','Test Flow server','right'):''}
      ${desktop?btn('flowImport','Import Flow results','folder','primary'):''}${btn('flowTraining','Four-station Training','spectrum')}</div></div>
    ${desktop && (prefs.training || e.simulated) ? '<p>For a real server, '+(prefs.training||isDemo()?'open Beacon normally and choose Lab':'choose Experiments')+' → <b>Test a PiNT Flow server</b>. The walkthrough stays simulated.</p>':''}
    <p>Open participant JSON and an optional group report offline. For external tests, prepare a run sheet or use authenticated control. Standard iPerf3 remains separate.</p>
    <div class="row flow-options"><label>New attempt${select('flow-slot',flowSlots(e),run?.repetitionId||flowPilot(e).id,'Planned repetition')}</label>
      ${flowPins(e,run?.flow?.pinId)}${btn('flowPrepare','Prepare attempt','plus')}</div>
    ${options.length?`<label>Review attempt${select('flow-run',options,run?.id,'Review attempt')}</label>`:''}
    ${run&&!run.flow?'<p>Import to this attempt or prepare a new one before starting a managed test.</p>':''}
    ${!e.simulated&&desktop?btn('labTab:iperf','Standard iPerf3 or raw JSON','right'):''}
    </section>`}
    ${flowControlPanel(e,run)}
    ${run?flowEvidence(e,run)+flowTimeline(run):''}`
}

function flowSame(a,b) {
  if (a===b) return true
  if (!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b)) return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&flowSame(a[k],b[k]))
}
function flowStage(files,experiments,e,run,mapping) {
  const first=files[0],simulated=first.source==='simulated',groupId=first.group_id
  if (!files.every(r=>r.source===first.source&&r.group_id===groupId&&r.experiment_id===first.experiment_id))
    throw Error('Choose records from one experiment, source and group at a time.')
  let existing,group,prior,duplicates=0
  const known=new Map(),suggestions=new Map(),rows=[],targets=new Set()
  for (const exp of experiments) for (const attempt of exp.runs) {
    const f=attempt.flow
    if (!f) continue
    for (const {clientId,record:r} of f.records) {
      known.set(r.id,r)
      if (exp===e&&!r.redacted) {
        if (!suggestions.has(r.endpoint_id)) suggestions.set(r.endpoint_id,new Set())
        suggestions.get(r.endpoint_id).add(clientId)
      }
    }
    if (f.group?.group_id===groupId||f.records.some(x=>x.record.group_id===groupId)) {
      existing={exp,attempt}
      prior=f.group
    }
    if (exp===e && files.some(r=>!r.redacted && (r.beacon_code===f.code || r.beacon_code===attempt.id)))
      targets.add(attempt)
  }
  for (const r of files) {
    if (r.schema==='network.group/1') {
      if (group&&!flowSame(group,r)) throw Error('Choose only one version of the group report.')
      group=r
      continue
    }
    if (r.schema!=='network.run/1') throw Error('Choose a network.run/1 export.')
    if (known.has(r.id)) {
      if (!flowSame(known.get(r.id),r)) throw Error('Conflicting evidence for '+r.id+'. Original retained. Review the corrected export separately.')
      duplicates++
      continue
    }
    known.set(r.id,r)
    rows.push(r)
  }
  if (existing&&existing.exp!==e) throw Error('This group already belongs to '+existing.exp.name+'. Open that experiment to review it.')
  if (group&&flowSame(prior,group)) group=null
  const recovery=!!(prior&&group)
  if (recovery && !(flowSame(prior.expected,group.expected)&&prior.server_id===group.server_id&&
      flowSame(prior.settings,group.settings)&&group.missing.length<prior.missing.length&&
      group.missing.every(id=>prior.missing.includes(id))&&prior.expected.every(id=>
        !prior.clients[id].run_id||prior.clients[id].run_id===group.clients[id].run_id)))
    throw Error('Conflicting group report. The original remains attached. Check the roster and recovery IDs.')
  if (!rows.length&&!group) return null
  const initial=existing?.attempt??(targets.size===1?[...targets][0]:run)
  const attached=existing?.attempt.flow.records||[]
  const all=[...attached.map(x=>x.record),...rows],report=group||prior
  if (new Set(all.map(r=>r.endpoint_id)).size!==all.length || all.length>4)
    throw Error('Each endpoint counts once. Check duplicate or corrected participants.')
  if (report && all.some(r=>report.clients[r.endpoint_id]?.run_id!==r.id))
    throw Error('Participant run IDs differ from the group report. Include the recovered report if available.')
  if (all.some(r=>r.redacted)&&(all.length>1||report))
    throw Error('Redacted exports have regenerated IDs. Review each separately.')
  if (e.simulated&&!simulated) throw Error('Choose a live experiment to review non-simulated evidence.')
  const isolated=simulated&&!e.simulated
  const plan=isolated?{...labDuplicate(e),simulated:true,name:e.name+' · SIMULATED Flow'}:e
  const target=!isolated&&initial && (existing || !initial.flow?.records.length&&!initial.flow?.group)?initial:null
  const slot=plan.schedule.find(s=>s.id===target?.repetitionId) || flowPilot(plan)
  return {plan,isolated,run:target,rows,group,first,slot,duplicates,recovery,mapping,suggestions,
    fixed:!!(existing||mapping),ambiguous:targets.size>1}
}
function flowReview(files,e,run,mapping) {
  if (!files?.length) return
  if (isDemo() && files.some(r=>r.source!=='simulated')) throw Error('Demo accepts simulated evidence only.')
  flowPending=null
  const p=flowStage(files,doc.lab.experiments,e,run,mapping)
  if (!p) return modal('Already imported','<p>These source IDs and records match the saved evidence. No changes made.</p>',btn('close','Done'))
  flowPending=p
  flowMapping(p)
}
function flowMapping(p) {
  const {plan,run,rows,first,group,slot}=p
  const c=run?.config||{...plan,scenario:plan.scenarios.find(s=>s.id===slot.scenarioId)}
  const assigned=new Set(run?.flow?.records.map(x=>x.clientId))
  const clients=ipClients(c,false).filter(x=>!assigned.has(x.id))
  const attempts=plan.runs.filter(r=>r===run||(!r.flow?.records.length&&!r.flow?.group))
    .map(r=>[r.id,'#'+(plan.runs.indexOf(r)+1)+' · '+r.config.scenario.name+' · round '+r.round+' · '+(r.flow?.code||r.status)])
  const target=run?.id||'new-'+slot.id
  const options=p.fixed?attempts.filter(([id])=>id===target):[...attempts,...flowSlots(plan).map(([id,name])=>['new-'+id,'Retrospective · '+name])]
  const participants=rows.map((r,i)=>{
    const candidates=p.suggestions.get(r.endpoint_id)
    const guess=r.redacted?'':p.mapping?.[r.endpoint_id]||(candidates?.size===1?[...candidates][0]:'')
    const choices=[['','Choose the station and AP'],...clients.map(x=>[x.id,ipName(c,x)])]
    return `<div class="flow-map">
      <label>Station for ${esc(r.endpoint_id)}${select('flow-client-'+i,choices,guess,'Participant '+(i+1))}</label>
      ${flowPossibleDuplicate(plan,r)?alertBox('Possible duplicate. Check timestamps and any raw iPerf3 import. This record stays in the Flow series only.'):''}
      ${flowParticipant(r)}</div>`
  })
  modal('Import Flow results',`<div class="flow-card">
    <p><b>${esc(plan.name)}</b> · ${esc(flowOrigin(first))} · ${rows.length} new · ${p.duplicates} already attached</p>
    <p>Experiment ${esc(first.experiment_id)} · group ${esc(first.group_id)} · code ${esc(first.beacon_code||'not supplied')}</p>
    ${p.isolated?alertBox('This creates a separate SIMULATED copy of the plan. Live measurements remain unchanged.'):''}
    ${p.ambiguous?alertBox('Several run codes match. Confirm the exact attempt.'):''}
    ${p.recovery?alertBox('Recovered group report. The earlier report will remain in the workspace.'):''}
    <label>Scenario and repetition${select('flow-target',options,target,'Map to Lab attempt')}</label>
    ${!run?'<label>Retrospective label<input id="flow-label" maxlength="256" value="Retrospective · '+esc(c.scenario.name)+'"></label>':''}
    ${run?.flow?.pinId!=null?'<p>Survey pin #'+run.flow.pinId+'</p>':flowPins(plan,null,'flow-map-pin')}
    ${group?`<p>Group report · ${group.expected.length} expected · ${group.missing.length} missing. Only individual exports provide receiver evidence.</p>
      ${(group.warnings||[]).map(alertBox).join('')}${raw(group,'Controller roster and source totals')}`:''}
    ${participants.join('')}
    <label class="check"><input type="checkbox" id="flow-confirm">I checked the attempt, identities and AP assignments. Keep existing evidence separate.</label>
    <p role="alert" id="flow-error"></p></div>`,
    btn('close','Cancel')+btn('flowAccept','Attach evidence','check','primary'),true)
}
async function flowAccept() {
  const p=flowPending
  if (!p || working) return
  if (!$('#flow-confirm').checked) throw Error('Confirm the mapping and evidence source first.')
  const pin=$('#flow-map-pin')?.value
  const current=p.run||flowAttempt(p.plan,p.slot)
  const f={...(current.flow||flowBlank())}
  if (pin) f.pinId=Number(pin)
  if (!p.run) {
    f.retrospective=true
    f.annotation=$('#flow-label').value.trim()
    if (!f.annotation) throw Error('Give this retrospective attempt a label.')
  }
  if (p.mapping) f.controllerLocal=true
  if (p.recovery) f.history=[...(f.history||[]),f.group]
  if (p.group) f.group=p.group
  const rows=p.rows.map((record,i)=>({record,clientId:$('#flow-client-'+i).value}))
  f.records=[...f.records,...rows]
  if (f.records.some(x=>!x.clientId)||new Set(f.records.map(x=>x.clientId)).size!==f.records.length)
    throw Error('Choose a different loaded station for each participant. Check the scenario and number of clients.')
  const next={...current,flow:f,status:current.status==='planned'?'recorded':current.status}
  const runs=p.run?p.plan.runs.map(r=>r===p.run?next:r):p.plan.runs.concat(next)
  const experiment={...p.plan,runs}
  const experiments=p.isolated?doc.lab.experiments.concat(experiment):doc.lab.experiments.map(e=>e===p.plan?experiment:e)
  working=true
  try {
    if (desktop) await api().flow_check({...doc,lab:{...doc.lab,experiments}})
    if (p!==flowPending) return
    Object.assign(current,next)
    if (!p.run) p.plan.runs.push(current)
    if (p.isolated) doc.lab.experiments.push(p.plan)
    labSelected=p.plan.id
    labRunId=current.id
    flowPending=null
    labCommit('flow')
  } finally { working=false }
}
function flowWindow(run) {
  const [start,end]=run.flow.window||[]
  modal('External measured window',`<p>Flow owns the test. Mark actual UTC evidence only, excluding warm-up. This window never grants clock alignment.</p>
    <label>Measured start<input id="flow-begin" value="${esc(start)}" placeholder="2026-01-01T00:00:00Z"></label>
    <label>Measured end<input id="flow-end" value="${esc(end)}" placeholder="2026-01-01T00:00:10Z"></label>`,
    btn('close','Cancel')+btn('flowSaveWindow','Record window','check','primary'))
}
async function flowAction(cmd,arg) {
  const e=labExperiment(),run=flowSelected(e)
  if (cmd.startsWith('flowControl')) return flowControlAction(cmd,arg,e,run)
  switch (cmd) {
    case 'flowServer': case 'flowServerStock': case 'flowServerSetup': case 'flowServerReview':
    case 'flowNativeSources': case 'flowNativeStart':
      if (!desktop || prefs.training || isDemo() || e?.simulated || page!=='lab') return
      if (cmd==='flowNativeSources') return flowNativeSources()
      if (cmd==='flowNativeStart') return flowNativeStart()
      if (cmd==='flowServerReview') return prefs.iperfBundled && flowServerSetup(true)
      if (cmd==='flowServerSetup') return flowServerSetup(false)
      return flowServerDialog(cmd==='flowServerStock')
    case 'flowTraining': {
      const plan=flowTraining()
      labAdd(plan,'flow')
      labRunId=plan.runs[0].id
      draw()
      return
    }
    case 'flowPrepare': case 'flowFromSlot': {
      const id=$(cmd==='flowFromSlot'?'#lab-slot':'#flow-slot').value
      return flowPrepare(e,e.schedule.find(s=>s.id===id),Number($('#flow-pin')?.value)||null)
    }
    case 'flowRepeat': return flowPrepare(e,e.schedule.find(s=>s.id===run.repetitionId),run.flow.pinId)
    case 'flowCopy':
      $('#flow-sheet').select()
      return toast(document.execCommand('copy')?'Run sheet copied.':'Run sheet selected. Copy with ⌘C or Ctrl+C.')
    case 'flowObserve':
      return modal('Observe external test',`<p>Flow owns the traffic. Start and stop it there. Beacon pauses active scans and records local notes for ${run.config.warmup} s warm-up and ${run.config.duration} s of measurement. These markers do not establish a common receiver window.</p>
        ${!e.simulated&&!prefs.training?'<label class="check"><input type="checkbox" id="flow-passive" checked>Record passive link readings from this laptop</label>':''}`,
        btn('close','Back')+btn('flowObserveStart','Start observation','history','primary'))
    case 'flowObserveStart':
      return labStart(e,e.schedule.find(s=>s.id===run.repetitionId),!!$('#flow-passive')?.checked,run)
    case 'flowWindow': return flowWindow(run)
    case 'flowSaveWindow': {
      const a=labUTC($('#flow-begin').value.trim()),b=labUTC($('#flow-end').value.trim())
      if (!a||!b||b<=a) throw Error('Give the actual start and a later end in UTC.')
      run.flow.window=[a,b]
      return labCommit('flow')
    }
    case 'flowImport': {
      if (!desktop) return needApp()
      busy('Import Flow results','Choose participant JSON and an optional group report from the same run.',false)
      let files
      try { files=await api().flow_import() } finally { endBusy() }
      return flowReview(files,e,run)
    }
    case 'flowAccept':
      try { await flowAccept() }
      catch (err) {
        const el=$('#flow-error')
        if (!el) throw err
        el.textContent=err.message
        el.scrollIntoView({block:'nearest'})
      }
      return
  }
}
document.addEventListener('input',event=>{
  const id=event.target.id
  if (!['fn-source','fn-address','fn-port','fn-limited','fn-rate'].includes(id)) return
  $('#fn-authorise').checked=false
  $('#fn-error').textContent=''
  const limited=$('#fn-limited').checked, seconds=limited?2:10
  $('#fn-limit').hidden=$('#fn-rate').disabled=!limited
  $('#fn-mode').textContent=limited?'Limited test':'LAN speed test'
  $('#fn-plan').textContent=`Upload for ${seconds} seconds, then download for ${seconds} seconds.`
  $('#fn-start').textContent=limited?'Start limited test':'Start speed test'
  $('#fn-settings').textContent=($('#fn-port').value||'?')+(limited?' · '+($('#fn-rate').value||'?')+' Mbps per direction':'')
})
document.addEventListener('change',event=>{
  const {id,value}=event.target
  if (id==='flow-run' && !flowControlOpen()) {
    labRunId=value
    draw()
    $('#flow-run').focus({preventScroll:true})
  }
  if (id==='flow-target' && flowPending && !flowPending.fixed) {
    const p=flowPending
    p.run=p.plan.runs.find(r=>r.id===value)
    p.slot=p.plan.schedule.find(s=>s.id===(p.run?.repetitionId||value.slice(4)))
    flowMapping(p)
  }
})
dlg.addEventListener('close',()=>{if (!dlg.open) flowPending=null})
