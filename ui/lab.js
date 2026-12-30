// Selection and CSV staging are local to this window, never restored as actions.
let labSelected, labRunId, labTab, labPending
function labExperiment() { return doc.lab?.experiments.find(e=>e.id===labSelected) }
function labReset(opened) {
  AttUI.reset()
  AV.reset()
  flowPending=null
  ipReset()
  labSelected=labRunId=labPending=null
  labTab='plan'
  if (opened && doc.lab) labRecover(doc.lab.experiments)
}
function labSelectRun(run) {
  labRunId=run?.id
  labTab='runs'
}
function labCommit(tab) {
  if (tab) labTab=tab
  dlg.close()
  changed()
  draw()
}
function labChoose(e,tab) {
  AttUI.leave()
  ipReset()
  labSelected=e?.id
  labRunId=e?.runs.at(-1)?.id
  labTab=tab || (labRunId?'runs':'plan')
  labPending=null
  dlg.close()
  draw()
  window.scrollTo(0,0)
}
function labAdd(e,tab) {
  if (!doc.lab) doc.lab={version:1,experiments:[]}
  if (isDemo()) e.simulated=true
  doc.lab.experiments.push(e)
  labChoose(e,tab)
  changed()
}
function labAttemptCount(e) {
  const count=e.iperf?.groups.reduce((n,g)=>n+g.entries.length,0)||0
  return [e.runs.length || !count ? e.runs.length+' Lab attempts':'',count?count+' iPerf3 '+(count===1?'test':'tests'):''].filter(Boolean).join(' · ')
}
function labHome() {
  const all=doc.lab?.experiments || []
  return heading('Lab','Measure signal loss, test a server or compare wireless experiments.')+
    (desktop && !isDemo() && !prefs.training ?
      `<section class="panel lab-card flow-card"><div class="split"><div><h2>${icon('lab',22)} LAN speed test</h2>
        <p>Find a PiNT Flow server or enter its IP to measure upload and download.</p></div>
        ${btn('flowServer','Test a PiNT Flow server','right','primary')}</div></section>`:'')+
    `<section class="panel lab-card"><div class="split"><div><h2>${icon('video',22)} AV video path</h2>
      <p>Check a DM-NVX-363 or custom bitrate with headroom at one location. Compare Wi-Fi readings during the test.</p></div>
      <div class="row">${btn('avExample','Example result','history')}${desktop?btn('avOpen','AV video path','right','primary'):''}</div>
      </div></section>
    <section class="panel lab-card"><div class="split"><div><h2>${icon('signalLoss',22)} Attenuation Profiler</h2>
      <p>Compare one Wi-Fi radio on either side of a wall, door or deck. Keep the readings with your survey.</p></div>
      <div class="row">${btn('attExample','Simulated examples','history')}${btn('attHome','Attenuation Profiler','right','primary')}</div>
      </div></section>`+
    `<section class="panel lab-card lab-welcome">
      <h2>${icon('lab',24)} WLAN-001 · Two access points</h2>
      <p>Compare shared and separate channels, then test OFDMA settings or Wi-Fi modes. Time external traffic, enter a measured window or use the optional iPerf3 client. Live traffic needs review and Start.</p>
      <div class="row">${btn('labNew','New experiment','plus','primary')}${btn(all.length?'labResume':'open','Resume','folder')}${btn('labExample','Load simulated example','history')+btn('labTraining','WLAN-001 Training','spectrum')+btn('flowTraining','Flow Training','lab')}</div>
    </section>`+
    (all.length?`<section class="panel lab-card"><div class="split"><h2>Experiments in this workspace</h2>${btn('open','Open workspace','folder')}</div>
      ${all.map((e,i)=>`<div class="lab-item split"><div><b>${esc(e.name)}</b> ${labBadge(e)}
        <div class="sub">${esc(e.band)} GHz · ${e.scenarios.length} ${e.scenarios.length===1?'scenario':'scenarios'} · ${labAttemptCount(e)}
        ${e.runs.some(r=>r.status==='interrupted')?' · Interrupted run':''}</div></div>
        ${btn('labResume:'+i,'Resume','right','',`aria-label="Resume ${esc(e.name)}"`)}</div>`).join('')}
    </section>`:'')
}
function labBadge(e) { return e.simulated?'<span class="tag warn">SIMULATED</span>':'' }
function labSaveStatus() {
  return saved ? (dirty?'Pending changes':'Saved locally') : 'Save to a .beacon workspace'
}
function labPage() {
  if (AttUI.active()) return AttUI.render()
  const e=labExperiment()
  if (!e) return '<div class="lab">'+labHome()+'</div>'
  if (labActive) return '<div class="lab">'+(labActive.iperf?ipTimer(labActive):labTimer(e,labActive.run))+'</div>'
  const tabs=[['plan','Plan'],['runs','Runs'],['iperf','iPerf3'],['flow','Flow'],['compare','Compare']]
  return `<div class="lab">${heading(esc(e.name),`${labBadge(e)} ${esc(e.band)} GHz · ${labAttemptCount(e)} · <span id="lab-saved">${labSaveStatus()}</span>`,
    btn('labHome','Experiments','folder')+btn('labDuplicate','Duplicate','plus')+btn('save','Save','save'))}
    <div class="split reviewnav"><div class="segmented">${tabs.map(([key,label])=>btn('labTab:'+key,label,'',labTab===key?'chosen':'',`aria-pressed="${labTab===key}"`)).join('')}</div>
      ${btn('labExport','Export','export')}</div>
    ${labTab==='plan'?labPlan(e):labTab==='runs'?labRuns(e):labTab==='iperf'?ipPage(e):labTab==='flow'?flowPage(e):flowCompare(e)+labCompare(e)+ipSummary(e)}
  </div>`
}
function labNewDialog() {
  modal('New experiment',`<p>Start with WLAN-001. Run each band separately and check local channel permissions before testing.</p>
    <label>Comparison${select('lab-kind',Object.entries(labModes),'standard','Comparison')}</label>
    <label>Band${select('lab-band',[['5','5 GHz · 36 / 44'],['2.4','2.4 GHz · 1 / 11']],'5','Band')}</label>
    <label>Stations per AP for channel comparison${select('lab-stations',[[1,'One · two-client pilot'],[2,'Two · four stations']],1,'Stations per AP')}</label>
    <label>Schedule${select('lab-length',[['full','5 rounds · 10 s warm-up + 120 s'],['pilot','Pilot · 1 round · 2 s warm-up + 10 s']],'full','Schedule')}</label>
    ${isDemo()?alertBox('SIMULATED workspace. Start a live survey or launch with --lab for real measurements.'):''}`,
    btn('close','Cancel')+btn('labCreate','Create experiment','plus','primary'))
}

function labTimer(e,run) {
  const s=run.config.scenario
  return heading(esc(s.name),`${labBadge(e)} Round ${run.round} · ${esc(s.profile)} · ${esc(s.direction)}`)+
    `<section class="panel lab-card">
      <div class="split"><h2 id="lab-phase" role="status">Warm-up</h2><strong id="lab-remaining" role="timer"></strong></div>
      <progress id="lab-progress" aria-label="Current phase" value="0" max="1"></progress>
      <p>${run.flow?'Flow owns traffic. Stop ends local observation only. ':''}Automatic scans paused · ${run.scanPause?'Restores '+run.scanPause+' s refresh':'Manual refresh retained'} · No traffic generated</p>
      <p id="lab-observer">${esc(labObserverStatus(run))}</p>
      <div class="row">${btn('labStop',run.flow?'Stop observation':'Stop and keep','','primary')}${btn('labCancel','Cancel run','close')}${btn('save','Save','save')}</div>
    </section>
    <section class="panel lab-card"><h2>Run notes</h2>${labNoteField()}<div id="lab-log">${labLog(run)}</div></section>`
}
function labNoteField() {
  return `<label>Timestamped note<input id="lab-note" maxlength="2000" placeholder="Record a change or interruption"></label>${btn('labNote','Add note','plus')}`
}
function labLog(run) {
  return run.notes.map(n=>`<p><small>${esc(n.time)}</small> · ${esc(n.text)}</p>`).join('')
}
function labRuns(e) {
  const complete=new Set(e.runs.filter(r=>r.status==='completed'&&!r.exclusion).map(r=>r.repetitionId))
  const names=new Map(e.scenarios.map(s=>[s.id,s.name]))
  const slots=e.schedule.map((s,i)=>[s.id,`${i+1}. Round ${s.round} · ${names.get(s.scenarioId)}${complete.has(s.id)?' · Done':''}`])
  const next=e.schedule.find(s=>!complete.has(s.id))
  const r=e.runs.find(r=>r.id===labRunId) || e.runs.at(-1)
  return `<section class="panel lab-card">
    <div class="split"><h2>Run schedule</h2><small>${complete.size} of ${slots.length} completed</small></div>
    <p>Use external traffic for timed and manual attempts. The iPerf3 tab records separate client tests and imports.</p>
    <div class="row">${select('lab-slot',slots,next?.id,'Planned repetition')}
      ${btn('labPrepare','Time a run','history','primary')}${btn('labExternal','Enter measured window','plus')}${desktop?btn('flowImport','Import Flow results','folder'):''}${btn('flowFromSlot','Prepare Flow run')}</div>
    </section>
    ${r?labRunDetail(e,r):empty('No attempts yet. Choose a planned repetition to begin.')}`
}
function labRunDetail(e,r) {
  const {config:c}=r
  const options=e.runs.map((run,i)=>[run.id,`#${i+1} · ${run.config.scenario.name} · Round ${run.round} · ${run.status}${run.exclusion?' · Excluded':''}`]).reverse()
  const completed=r.status==='completed'
  const changes=labLinkChanges(r)
  const result=labResults(r)
  const active=result.clients.map(item=>item.subject)
  const clients=active.length?active:c.clients
  return `<section class="panel lab-card">
    <div class="split"><h2>Recorded attempts</h2>${select('lab-run',options,r.id,'Recorded attempt')}</div>
    <h3>${esc(c.scenario.name)} · Round ${r.round} · ${esc(r.status)}</h3>
    ${!completed&&!r.flow?alertBox('This attempt is retained for review and left out of calculations. Repeat starts a new attempt.'):''}
    ${r.exclusion?alertBox('Excluded · '+r.exclusion):''}
    <p class="mono">Run ID · ${esc(r.id)}</p>
    <p>${r.flow&&!r.start?'Flow · '+esc(r.flow.code):r.external?'External window':'Beacon timer'} · ${esc(r.start||'No measured start')} to ${esc(r.end||'No measured end')} · ${r.elapsed} s
    ${r.external?'':'<br>Automatic scans paused during timing · Previous setting '+(r.scanPause?r.scanPause+' s':'Manual')}</p>
    <div class="row">${r.flow?btn('flowRepeat','Repeat','sync')+btn('labTab:flow','Flow evidence','lab'):btn('labRepeat','Repeat','sync')}${btn('labObserve','Observations','wifi')}${btn('labExclude',r.exclusion?'Review exclusion':'Exclude','minus')}</div>
    ${pathRunTests(e,r)}
    ${completed?`<h3>Receiver results</h3>
      <p>${r.summaries.length} manual summaries · ${r.samples.length} CSV samples · Combined goodput · ${result.total==null?'Unavailable':Number(result.total.toFixed(2))+' Mbps'}</p>
      <div class="row">${select('lab-client',clients.map(client=>[client.id,client.name+' · '+c.aps.find(a=>a.id===client.apId).name]),null,'External client')}
        ${btn('labManual','Edit summaries','plus','primary')}${btn('labSample','Sample CSV','export')}${btn('labImport','Import CSV','folder')}</div>
      <p>${e.simulated?'Download the SIMULATED sample and import it here to try the comparison.':'The CSV template includes active clients and this window. Supply the source ID and receiver values.'}</p>
      ${raw(r.summaries,'Manual summaries')}${raw(r.samples.slice(0,100),'CSV samples · first 100')}`:''}
    <details><summary>Observer laptop · ${r.observer.length} readings · ${changes.length} changes</summary>
      <p>${esc(labObserverStatus(r))}. RSSI belongs to the observer laptop only.</p>${raw(changes,'Link changes')}${raw(r.observer,'Passive readings')}</details>
    ${raw(c,'Configuration at start')}
    ${labNoteField()}<div id="lab-log">${labLog(r)}</div></section>${flowTimeline(r)}`
}
function labStartDialog(e,slot,external) {
  const s=e.scenarios.find(s=>s.id===slot.scenarioId)
  const warnings=[]
  if (refreshing) warnings.push('A scan is in progress. Wait for it to finish.')
  if (s.loadA!=='loaded' && s.loadB!=='loaded') warnings.push('No loaded clients. Receiver totals will be unavailable.')
  if (s.loadA==='loaded' && s.loadB==='loaded' && s.channelA!==s.channelB && !labSeparated({...e,scenario:s}))
    warnings.push('Channel separation is unknown or the configured widths overlap. No matched penalty will be calculated.')
  if (e.mode==='ofdma' && e.aps.some(a=>e.clients.filter(c=>c.apId===a.id).length<2))
    warnings.push('Use multiple capable active clients per AP for OFDMA comparisons.')
  if (!e.headroom || !e.wiredMbps) warnings.push('Wired headroom check incomplete.')
  if (e.aps[0].ssid===e.aps[1].ssid && (!e.aps.every(a=>a.bssid) || bssidKey(e.aps[0].bssid)===bssidKey(e.aps[1].bssid)))
    warnings.push('Verify distinct BSSID pinning or configure distinct SSIDs.')
  labMethodReady(e)
  modal(external?'Enter measured window':'Ready to time',`
    ${labBadge(e)}<h3>${esc(s.name)} · Round ${slot.round}</h3>
    <p>A · Ch ${s.channelA} · ${esc(s.loadA)}<br>B · Ch ${s.channelB} · ${esc(s.loadB)}<br>
    ${esc(s.direction)} · ${esc(s.offered)} · OFDMA ${esc(s.ofdma)}</p>
    <p>Criteria · ${esc(e.criteria)}</p>
    ${warnings.length?alertBox(warnings.join(' ')):''}
    ${external?`<p>Enter the actual receiver window, excluding warm-up. Use ISO timestamps with seconds and a zone.</p>
      <label>Measured start<input id="lab-start" placeholder="2026-01-01T12:00:00Z"></label>
      <label>Measured end<input id="lab-end" placeholder="2026-01-01T12:02:00Z"></label>`:
    `<p>${e.warmup} s warm-up · ${e.duration} s measured. Start traffic separately. Automatic scans pause until the run ends.</p>
      ${e.simulated?'':'<label class="check"><input type="checkbox" id="lab-read" checked>Record the observer laptop’s passive link</label>'}
      ${!saved && desktop?'<p>Choose a workspace file before the timer starts.</p>':''}`}`,
    btn('close','Back')+btn((external?'labWindow:':'labStart:')+slot.id,external?'Record window':'Start','','primary'))
}

function labObservationDialog(r) {
  const states=[['unknown','Unverified'],['yes','Observed'],['no','Verified absent']]
  modal((r.config.simulated?'SIMULATED · ':'')+'Observed conditions',`<p>Record external client associations separately from the observer laptop.</p>
    <div class="lab-grid">${r.config.clients.map((c,i)=>`<label>${esc(c.name)} · BSSID<input id="lab-bssid-${i}" value="${esc(r.observations.find(o=>o.clientId===c.id)?.bssid)}"></label>`).join('')}</div>
    <h3>OFDMA use · configured ${esc(r.config.scenario.ofdma)}</h3>
    <p>Leave unverified unless you have direct evidence. A setting or RF energy alone cannot establish scheduling.</p>
    <div class="lab-grid">${['UL','DL'].map((k,i)=>`<label>${i?'Downlink':'Uplink'}${select('lab-'+k,states,r['ofdma'+k],k+' OFDMA use')}</label>`).join('')}</div>
    <label>Evidence source and scope<textarea id="lab-evidence">${esc(r.evidence)}</textarea></label>`,
    btn('close','Cancel')+btn('labObserved','Save observations','check','primary'),true)
}
function labSaveObservations(r) {
  const evidence=$('#lab-evidence').value.trim(), ofdmaUL=$('#lab-UL').value, ofdmaDL=$('#lab-DL').value
  if (!evidence && (ofdmaUL!=='unknown'||ofdmaDL!=='unknown')) throw Error('Record the evidence source or leave OFDMA use unverified.')
  const observations=r.config.clients.map((c,i)=>({clientId:c.id,bssid:$('#lab-bssid-'+i).value.trim()}))
  Object.assign(r,{observations,evidence,ofdmaUL,ofdmaDL})
  labCommit()
}
function labSummaryDialog(r,clientId) {
  const c=r.config.clients.find(x=>x.id===clientId)
  const ap=r.config.aps.find(a=>a.id===c.apId)
  const names={receiver:'Receiver goodput',latency:'Median latency',p95:'95th percentile latency',retry:'Retry rate',loss:'Packet loss',utilisation:ap.name+' utilisation'}
  const rows=[...labMetricUnits].map(([metric,unit])=>{
    const row=r.summaries.find(s=>s.metric===metric && s.clientId===clientId)
    return `<div class="lab-grid">
      <label>${esc(names[metric])} (${unit})<input type="number" min="0" ${unit==='%'?'max="100"':''} step="any" id="v-${metric}" value="${esc(row?.value)}"></label>
      <label>Source ID<input id="s-${metric}" maxlength="256" value="${esc(row?.source)}" list="lab-sources" aria-label="${esc(names[metric])} source ID"></label></div>`
  })
  const sources=new Set(labExperiment().runs.flatMap(run=>[...run.summaries,...run.samples].map(s=>s.source)))
  const confirmed=r.summaries.some(s=>s.clientId===clientId && s.start && s.end)
  modal((r.config.simulated?'SIMULATED · ':'')+c.name+' · Manual summaries',`<p>Use a consistent source ID for each instrument or log. Enter AP utilisation once per AP. Leave missing measurements blank.</p>
    <datalist id="lab-sources">${[...sources].slice(0,100).map(s=>`<option value="${esc(s)}"></option>`).join('')}</datalist>
    ${rows.join('')}<p>Measured window · ${esc(r.start)} to ${esc(r.end)}</p>
    <label class="check"><input id="lab-match" type="checkbox" ${confirmed?'checked':''}>These values cover the entire measured window</label>
    <p>Without a confirmed window, multi-client totals are unavailable.</p>`,
    btn('close','Cancel')+btn('labSummarise:'+clientId,'Save summaries','check','primary'),true)
}
function labSaveSummaries(r,clientId) {
  const next=r.summaries.filter(s=>s.clientId!==clientId)
  const confirmed=$('#lab-match').checked
  for (const [metric,unit] of labMetricUnits) {
    const input=$('#v-'+metric)
    if (!input.reportValidity()) return
    if (!input.value) continue
    const source=$('#s-'+metric).value.trim()
    if (!labSourceOk(source) || !r.config.simulated && /^SIMULATED\b/i.test(source)) {
      $('#s-'+metric).focus()
      throw Error('Supply the measurement source ID for '+metric+'.')
    }
    if (metric==='utilisation') {
      const ap=id=>r.config.clients.find(c=>c.id===id).apId
      if (next.some(s=>s.metric===metric && ap(s.clientId)===ap(clientId)))
        throw Error('AP utilisation already recorded. Edit it on the original client.')
    }
    next.push({clientId,metric,unit,source,value:input.valueAsNumber,
      start:confirmed?r.start:null,end:confirmed?r.end:null,time:null})
  }
  r.summaries=next
  labCommit()
}
async function labWrite(e,kind,content) {
  if (!desktop) {
    const url=URL.createObjectURL(new Blob([content],{type:kind==='html'?'text/html':'text/csv'}))
    const a=document.createElement('a')
    a.href=url
    a.download='SIMULATED Lab '+kind+' - '+exporter+(kind==='html'?'.html':'.csv')
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
    return
  }
  busy('Saving Lab file','Choose a local destination.',false)
  try { if (await api().lab_export(kind,content,e.simulated)) toast('Lab file saved.') }
  finally { endBusy() }
}
async function labImport(e) {
  if (!desktop) return needApp()
  busy('Import CSV','Choose a UTF-8 file with timestamped results.',false)
  let text
  try { text=await api().lab_csv() }
  finally { endBusy() }
  if (text==null) return
  labPending=labParse(text,e)
  modal('Preview CSV',labBadge(e)+labPreview(labPending),btn('close','Cancel')+
    (labPending.valid?btn('labAccept','Import samples','check','primary'):btn('labImport','Choose another file','folder')),true)
}
async function labAction(cmd,arg) {
  const e=labExperiment()
  const r=e?.runs.find(run=>run.id===labRunId) || e?.runs.at(-1)
  const slot=e?.schedule.find(s=>s.id===(arg||$('#lab-slot')?.value))
  switch (cmd) {
    case 'labTraining':
      await perform('page:spectrum')
      return RF.action('wlan')
    case 'labHome': return labChoose(null)
    case 'labResume': return labChoose(doc.lab.experiments[arg??doc.lab.experiments.length-1])
    case 'labNew': return labNewDialog()
    case 'labCreate': {
      const plan=labNew($('#lab-kind').value,$('#lab-band').value,$('#lab-length').value==='pilot')
      if ($('#lab-stations').value==='2') flowFourStations(plan)
      return labAdd(plan)
    }
    case 'labDuplicate': return labAdd(labDuplicate(e))
    case 'labExample': return labAdd(labExample(),'compare')
    case 'labTab':
      labTab=arg
      draw()
      $('[data-action="labTab:'+arg+'"]').focus({preventScroll:true})
      return
    case 'labExternal': case 'labPrepare': return labStartDialog(e,slot,cmd==='labExternal')
    case 'labRepeat': return labStartDialog(e,e.schedule.find(s=>s.id===r.repetitionId),!!r.external)
    case 'labWindow': {
      const run=labExternalRun(e,slot,labUTC($('#lab-start').value.trim()),labUTC($('#lab-end').value.trim()))
      e.runs.push(run)
      labSelectRun(run)
      return labCommit()
    }
    case 'labStart': return labStart(e,slot,$('#lab-read')?.checked || false)
    case 'labStop': return labTick('stop')
    case 'labCancel': return labTick('cancel')
    case 'labNote': {
      const text=$('#lab-note').value.trim()
      if (!text) return $('#lab-note').focus()
      r.notes.push({time:clock(),text})
      $('#lab-note').value=''
      $('#lab-log').innerHTML=labLog(r)
      changed()
      return
    }
    case 'labObserve': return labObservationDialog(r)
    case 'labObserved': return labSaveObservations(r)
    case 'labExclude':
      return modal((e.simulated?'SIMULATED · ':'')+'Exclude attempt',`<label>Reason<textarea id="lab-reason">${esc(r.exclusion)}</textarea></label>`,
        (r.exclusion?btn('labInclude','Include again'):'')+btn('labOmit','Exclude','','primary'))
    case 'labOmit': case 'labInclude': {
      const reason=$('#lab-reason').value.trim()
      if (cmd==='labOmit' && !reason) throw Error('Record a reason to exclude this attempt.')
      r.exclusion=cmd==='labInclude'?'':reason
      return labCommit()
    }
    case 'labManual': return labSummaryDialog(r,$('#lab-client').value)
    case 'labSummarise':
      labSaveSummaries(r,arg)
      if (!dlg.open) $('#lab-client').value=arg
      return
    case 'labSample': return labWrite(e,'sample',labSample(e,r))
    case 'labImport': return labImport(e)
    case 'labAccept': {
      if (working || !labPending?.valid) return
      const pending=labPending, additions=new Map()
      for (const {runId,...row} of pending.rows) {
        if (!additions.has(runId)) additions.set(runId,[])
        additions.get(runId).push(row)
      }
      const runs=e.runs.map(r=>additions.has(r.id)?{...r,samples:r.samples.concat(additions.get(r.id))}:r)
      const experiments=doc.lab.experiments.map(item=>item===e?{...e,runs}:item)
      working=true
      try {
        if (desktop) await api().flow_check({...doc,lab:{...doc.lab,experiments}})
        if (labPending!==pending || e!==labExperiment()) return
        runs.forEach((r,i)=>{ e.runs[i].samples=r.samples })
        labSelectRun(e.runs.find(r=>r.id===pending.rows[0].runId))
        labPending=null
        return labCommit()
      } finally { working=false }
    }
    case 'labExport':
      return modal('Export experiment',`${labBadge(e)}<p>Redacted CSV and HTML still include UTC timestamps, elapsed times and measurements. Review the file before sharing.</p>
        <label class="check"><input type="checkbox" id="lab-redact" checked>Redact names, identifiers, addresses and free text</label>`,
        btn('labWrite:csv','CSV','export')+btn('labWrite:html','Printable HTML','export','primary'))
    case 'labWrite': {
      const content=labExport(e,arg,$('#lab-redact').checked)
      dlg.close()
      return labWrite(e,arg,content)
    }
  }
}
document.addEventListener('keydown',event=>{
  if (event.key==='Enter' && event.target.id==='lab-note' && !event.isComposing)
    $('[data-action=labNote]').click()
})
document.addEventListener('change',event=>{
  if (event.target.id==='lab-run') {
    labRunId=event.target.value
    draw()
    $('#lab-run').focus({preventScroll:true})
  }
})
