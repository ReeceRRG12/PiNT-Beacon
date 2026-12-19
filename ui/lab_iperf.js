// Selection, command previews and the one-use launch ticket never come from a file.
let ipSelected, ipPending
function ipReset() { ipSelected=ipPending=null }
function ipGroup(e) { return e.iperf?.groups.find(g=>g.id===ipSelected) }
function ipStore(e) { return e.iperf??={version:1,groups:[]} }
function ipClients(config,wired) {
  if (wired) return [{id:'wired',name:'Wired client',apId:null}]
  const {scenario:s,aps,clients}=config
  return clients.filter(c=>(c.apId===aps[0].id?s.loadA:s.loadB)==='loaded')
}
function ipName(config,client) {
  const ap=config.aps.find(a=>a.id===client.apId)
  return client.name+(ap?' · '+ap.name:'')
}
function ipSubject(group,id) {
  return ipName(group.config,ipClients(group.config,group.wired).find(c=>c.id===id))
}
function ipChoices(e,group) {
  const s=e.schedule.find(s=>s.id===$('#ip-slot')?.value)
  const wired=group?.wired??($('#ip-preset').value==='wired')
  const config=group?.config || labAttempt(e,s).config
  const clients=ipClients(config,wired)
  $('#ip-assignment').innerHTML=select('ip-station',clients.map((c,i)=>[c.id,ipName(config,c)+' · port +'+i]),null,'Station')
}
function ipPage(e) {
  if (!desktop || isDemo() || e.simulated) return `<section class="panel lab-card"><h2>iPerf3 · Offline</h2>
    <p>This example stays simulated. For imports or live tests, open a live Lab experiment on the desktop. No executable, network access or radio is needed here.</p></section>`
  const groups=e.iperf?.groups||[]
  if (ipSelected==null) ipSelected=groups.at(-1)?.id||''
  const group=ipGroup(e), windows=prefs.platform==='win32'
  const p=group?.planned || e.iperf?.profile || {port:5201,preset:'tcp',direction:'download',streams:1,
    warmup:Math.min(e.warmup,60),duration:Math.min(e.duration,600),size:1200,rate:10}
  const wired=group?.wired??(p.preset==='wired')
  const slot=e.schedule.find(s=>s.scenarioId===e.scenarios.find(s=>s.loadA==='loaded'&&s.loadB==='loaded')?.id)||e.schedule[0]
  const config=group?.config || labAttempt(e,slot).config
  const clients=ipClients(config,wired)
  const next=clients.find(c=>!group?.entries.some(x=>x.clientId===c.id && x.status==='completed'))
  const number=(key,label,min,max,step=1)=>`<label>${label}<input id="ip-${key}" type="number" min="${min}" max="${max}" step="${step}" required value="${esc(p[key])}"></label>`
  const presets=[['tcp','TCP saturation'],['udp','UDP fixed load'],['wired','Wired baseline · TCP']].filter(([id])=>!group || (id==='wired')===wired)
  const preset=presets.some(([id])=>id===p.preset)?p.preset:presets[0][0]
  return `<section class="panel lab-card">
    <div class="split"><h2>Client measurements</h2>${select('ip-group',[['','New run code'],...groups.map(g=>[g.id,g.code+' · '+(g.wired?'Wired':g.config.scenario.name)]).reverse()],group?.id||'','Run history')}</div>
    <p>One code per simultaneous test. Assign this laptop or an external file to one station. Multiple streams still count as one station.</p>
    <div class="lab-grid">
      <label>Run code<input id="ip-code" maxlength="64" value="${esc(group?.code||labId().slice(0,8))}" ${group?'disabled':''}></label>
      <label id="ip-scenario" ${wired?'hidden':''}>Planned repetition${group?`<input disabled value="${esc(config.scenario.name)} · Round ${group.round}">`:
        select('ip-slot',e.schedule.map(s=>[s.id,e.scenarios.find(x=>x.id===s.scenarioId).name+' · Round '+s.round]),slot.id,'Planned repetition')}</label>
      <label>Station and AP<span id="ip-assignment">${select('ip-station',clients.map((c,i)=>[c.id,ipName(config,c)+' · port +'+i]),next?.id,'Station')}</span></label>
    </div>
    <div class="row">${btn('ipImport','Import JSON','folder','primary')}<small>Mac or Windows · No executable needed</small></div>
    </section>
    <section class="panel lab-card">
    <div class="split"><h2>Local server</h2><small>Only use an authorised wired host</small></div>
    <div class="lab-grid">
      <label>Profile${select('ip-preset',presets,preset,'Protocol and profile')}</label>
      <label>Server IPv4<input id="ip-address" value="${esc(p.address)}" placeholder="192.0.2.10"></label>
      ${number('port','First port',1,65535)}
      <label>Wireless client direction${select('ip-direction',[['upload','Upload to server'],['download','Download from server']],p.direction,'Client direction')}</label>
      ${number('streams','Streams per station',1,16)}${number('duration','Measured seconds',1,600)}${number('warmup','Warm-up seconds',0,60)}
      <label>Wired ICMP target · optional<input id="ip-probe" value="${esc(p.probe)}" placeholder="Blank to disable"></label>
    </div>
    <div id="ip-udp" ${preset==='udp'?'':'hidden'}><div class="lab-grid">${number('rate','Offered Mbps per station',.001,10000,'any')}${number('size','UDP datagram bytes',16,65507)}</div>
      <p>Beacon divides the offered rate across streams. Large datagrams can fragment, especially above 1,472 bytes on a 1,500-byte path.</p></div>
    <p>Each station uses the first port plus its offset. For a wired check, connect via Ethernet and verify spare capacity before testing Wi-Fi. Start the server separately.</p>
    <div class="row">${btn('ipCommands','Save profile and show commands','sliders')}</div>
    <div class="lab-item">
      ${windows?'<label class="check"><input id="ip-experimental" type="checkbox">Enable experimental Windows live test with my selected iPerf3 EXE</label>':''}
      <p>Review checks the installed tool and route. Only Start sends traffic. ICMP adds 10 s idle and 10 s recovery. Select only a trusted iPerf3 executable outside the workspace. iPerf2 is incompatible.</p>
      <div class="row">${windows?'':btn('ipReview','Detect and review','search','primary')}${btn('ipSelect','Select executable and review','folder')}</div>
    </div></section>
    ${group?ipHistory(group):''}${ipSummary(e)}`
}

function ipValue(x,suffix='') { return Number.isFinite(x)?Number(x.toFixed(3))+suffix:'Unavailable' }
function ipTable(label,head,rows) {
  return `<div class="lab-scroll" role="region" aria-label="${esc(label)}" tabindex="0"><table><thead><tr>${head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}
function ipOffered(entry) {
  const r=entry.result
  if (r?.targetBps>0) return ipValue(r.targetBps*r.streams/1e6,' Mbps')
  if (entry.profile?.protocol==='UDP') return ipValue(entry.profile.rate,' Mbps')
  return r?.protocol==='TCP' && (entry.profile || r.targetBps===0)?'Saturation':'Unreported'
}
function ipWired(group,entry,route) {
  const capacity=group.config.wiredMbps, goodput=entry.result.receiverMbps
  const verified=route?.kind==='Ethernet' && route.verified===true
  const check=capacity && goodput!=null
    ?ipValue(100*goodput/capacity,'%')+' of the recorded '+capacity+' Mbps wired link.'
    :'Record the wired link capacity in Plan before testing.'
  return alertBox((verified?'Ethernet route observed. ':'Ethernet route unverified. ')+check+
    ' Check spare capacity against combined load and record the evidence under Plan.')
}
function ipSummary(e) {
  if (!e.iperf?.groups.length) return ''
  const rows=[]
  for (const g of e.iperf.groups) for (const entry of g.entries) {
    if (entry.status!=='completed') continue
    const r=entry.result, loaded=entry.probe?.periods.loaded
    rows.push([g.code,g.wired?'Wired baseline':g.config.scenario.name,ipSubject(g,entry.clientId),
      r.protocol+' '+r.direction,ipOffered(entry),ipValue(r.receiverMbps),ipValue(loaded?.median),
      ipValue(loaded?.p95),ipValue(r.lossPercent),ipValue(loaded?.timeoutPercent)])
  }
  return `<section class="panel lab-card"><h2>iPerf3 · Application impact</h2>
    <p>Station summaries cover each full test. Check the matched window under the run code before comparing groups. Wired checks and iPerf3 results stay separate from timer and CSV calculations.</p>
    ${rows.length?ipTable('iPerf3 results',['Code','Scenario','Station','Traffic','Offered','Rx Mbps','Loaded ms','p95 ms','UDP loss %','ICMP timeout %'],rows):'<p>No complete tests yet.</p>'}</section>`
}
function ipProbe(probe) {
  const rows=Object.entries(probe.periods).map(([phase,p])=>[phase,p.count,ipValue(p.median),ipValue(p.p95),ipValue(p.p99),
    p.timeouts,ipValue(p.timeoutPercent),p.warning])
  return `<h3>${esc(probe.type)} · ${esc(probe.target)}</h3>
    ${ipTable('ICMP latency',['Period','Valid','Median ms','p95 ms','p99 ms','Timeouts','Timeout %','Sample checks'],rows)}
    <p>${esc(probe.timing)} ${esc(probe.limitations)}</p>${raw(probe.samples,'Raw probe attempts')}`
}
function ipHistory(group) {
  const c=group.common
  const overlap=c?.overlapSeconds>0?`<p>Conservative overlap · ${esc(c.overlapStartUtc)} to ${esc(c.overlapEndUtc)} · ${ipValue(c.overlapSeconds,' s')}</p>`:''
  const matched=c?.receiverMbps!=null?`<p>${esc(c.startUtc)} to ${esc(c.endUtc)} · ${ipValue(c.seconds,' s')} · ${esc(c.count)} matched intervals</p>`:''
  const totals=ipClients(group.config,group.wired).length>1?`<h3>Common receiver goodput · ${ipValue(c?.receiverMbps,' Mbps')}</h3>
    ${overlap}${matched}${c?.reason?alertBox(c.reason):''}`:''
  return `<section class="panel lab-card"><h2>Run ${esc(group.code)}</h2>
    <p>${group.wired?'Wired baseline':esc(group.config.scenario.name)+' · Round '+group.round}</p>${totals}
    ${group.entries.map((entry,i)=>ipDetail(group,entry,i)).reverse().join('')}
    ${raw(group.config,'Plan at first measurement')}</section>`
}
function ipDetail(group,entry,i) {
  const {result:r,raw:output,probe,...meta}=entry
  const title=`<h3>${esc(ipSubject(group,entry.clientId))} · ${esc(entry.source)} · ${esc(entry.status)}</h3>`
  const evidence=`${raw(meta,'Settings, routes and timing')}<details><summary>Original iPerf3 output</summary><pre>${esc(output)}</pre></details>`
  if (entry.status!=='completed') return `<div class="lab-item">${title}${alertBox((entry.error||'Interrupted capture.')+' Partial evidence only. Excluded from calculations.')}
    ${probe?raw(probe,'Partial probe evidence'):''}${evidence}</div>`
  const metrics=x=>[ipValue(x.receiverMbps),ipValue(x.senderMbps),ipValue(x.retransmits),ipValue(x.lossPercent),ipValue(x.jitterMs)]
  const intervals=r.intervals.map(x=>[ipValue(x.start)+' to '+ipValue(x.end),...metrics(x)])
  const route=entry.routes?.[entry.profile?.address]
  return `<div class="lab-item">${title}<p>${esc(r.version)} · ${esc(r.protocol)} ${esc(r.direction)} · ${r.streams} streams · ${ipValue(r.measuredSeconds,' s')} measured · ${ipValue(r.omit,' s')} omitted · Offered ${ipOffered(entry)}</p>
    ${group.wired?ipWired(group,entry,route):''}
    ${ipTable('Test summary',['Window','Receiver Mbps','Sender Mbps','TCP retransmits','UDP loss %','UDP jitter ms'],[['Full test',...metrics(r)]])}
    <details><summary>Intervals · ${intervals.length} after warm-up</summary>
      <p>Client uploads normally show sender intervals. Only receiver intervals qualify for a group total.</p>
      ${ipTable('Measured intervals',['Seconds','Receiver Mbps','Sender Mbps','TCP retransmits','UDP loss %','UDP jitter ms'],intervals)}</details>
    ${probe?ipProbe(probe):''}
    ${!group.wired?`<p>${entry.startUtc?'Measured zero · '+esc(entry.startUtc)+' ± '+ipValue(entry.uncertaintyMs,' ms'):'No independent measured start.'} ${btn('ipClock:'+i,'Set clock evidence','history')}</p>`:''}
    ${evidence}</div>`
}

function ipSetup(e,commands=false) {
  let group=ipGroup(e)
  if (!group) {
    const code=$('#ip-code').value.trim()
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) throw Error('Use letters, digits, hyphens or underscores for the run code.')
    if (e.iperf?.groups.some(g=>g.code===code)) throw Error('Select that run code in history or choose a new code.')
    const slot=e.schedule.find(s=>s.id===$('#ip-slot').value)
    group={id:labId(),code,config:labAttempt(e,slot).config,round:slot.round,
      wired:$('#ip-preset').value==='wired',entries:[],common:null}
  }
  const clients=ipClients(group.config,group.wired), clientId=$('#ip-station').value
  const index=clients.findIndex(c=>c.id===clientId)
  if (index<0) throw Error('Select a scenario with a loaded station.')
  if (!commands && group.entries.some(x=>x.clientId===clientId && x.status==='completed'))
    throw Error('This station already has a result. Select another station or a new run code.')
  return {group,clients,index,clientId}
}
function ipProfile() {
  const field=k=>$('#ip-'+k).value.trim()
  const preset=field('preset'), udp=preset==='udp'
  const profile={preset,protocol:udp?'UDP':'TCP',direction:field('direction'),address:field('address'),probe:field('probe')}
  for (const key of ['port','duration','warmup','streams',...(udp?['rate','size']:[])]) {
    const el=$('#ip-'+key)
    if (!el.reportValidity()) throw Error('Check the highlighted setting.')
    profile[key]=el.valueAsNumber
  }
  return profile
}
function ipRoute(address,r) {
  return `<h3>${esc(address)} · ${esc(r.kind)}</h3>
    ${facts([['Interface',r.interface],['Client IP',r.client],['Via',r.gateway||'Direct or unknown'],['BSSID',r.bssid]])}
    ${r.warnings.map(alertBox).join('')}`
}
async function ipReview(e,manual) {
  const context=ipSetup(e), {group,clients,index}=context
  const p=ipProfile(), experimental=$('#ip-experimental')?.checked||false
  if (prefs.platform==='win32' && (!manual || !experimental)) throw Error('Opt in to experimental Windows tests and choose your own executable.')
  if (!e.hypothesis.trim() || !e.criteria.trim()) throw Error('Record the hypothesis and criteria under Plan first.')
  const ap=group.config.aps.find(a=>a.id===clients[index].apId)
  let review
  busy('Review client','Save your live workspace and check iPerf3 and the local route. No test traffic yet.',false)
  try {
    if (!saved || dirty) await save()
    if (!saved || dirty) return
    review=await api().iperf_review({...p,port:p.port+index},manual,experimental,ap?.bssid||'')
  } finally { endBusy() }
  if (!review) return
  const {evidence:r}=review
  ipPending={...context,review,profile:{...r.profile,port:p.port}}
  const differs=group.planned && Object.keys(ipPending.profile).some(k=>group.planned[k]!==ipPending.profile[k])
  modal('Review iPerf3 test',`<h3>${esc(group.code)} · ${esc(ipName(group.config,clients[index]))}</h3>
    <p>${esc(p.protocol)} ${esc(p.direction)} · ${p.streams} streams · ${p.warmup} s omitted + ${p.duration} s measured
    · ${p.protocol==='UDP'?ipValue(p.rate,' Mbps offered')+' · '+p.size+' bytes':'TCP saturation'}</p>
    <p>iPerf3 ${esc(r.toolVersion)} · ${r.streaming?'Streaming JSON':'Final JSON'}</p>
    <pre>${esc(review.path)} ${esc(r.arguments.join(' '))}</pre>
    ${differs?alertBox('Settings differ from the original profile for this code. Check the target and load before continuing.'):''}
    ${Object.entries(r.routes).map(([a,v])=>ipRoute(a,v)).join('')}
    ${group.wired && r.routes[p.address].kind!=='Ethernet'?alertBox('Wired baseline unverified. Check the Ethernet path before starting.'):''}
    <p>Automatic scanning will pause. ${p.probe?'ICMP to '+esc(p.probe)+' at up to one echo per second, including 10 seconds before and after. The OS selects the interface.':'ICMP off.'}</p>
    <label class="check"><input type="checkbox" id="ip-authorise">I authorise traffic to the displayed server${p.probe?' and wired ICMP target':''} on these routes.</label>`,
    btn('close','Back')+btn('ipStart','Start','right','primary'),true)
}
async function ipAlign(group) {
  const n=ipClients(group.config,group.wired).length
  const entries=group.entries.filter(x=>x.status==='completed')
  group.common=null
  if (n<2) return
  if (entries.length!==n) {
    group.common={receiverMbps:null,reason:'Awaiting one completed result for every loaded station.'}
    return
  }
  group.common=await api().iperf_common(entries.map(({clientId,startUtc,uncertaintyMs,result})=>({clientId,startUtc,uncertaintyMs,result})))
}
function ipAdd(e,group,entry) {
  if (!ipStore(e).groups.includes(group)) e.iperf.groups.push(group)
  group.entries.push(entry)
  ipSelected=group.id
  ipPending=null
}
function ipTimer(s) {
  return `<section class="panel lab-card"><h2>${esc(s.group.code)} · ${esc(ipSubject(s.group,s.entry.clientId))}</h2>
    <h3 id="ip-progress" role="status">Preparing iPerf3…</h3>
    <p>Automatic scans paused through cleanup. Stop keeps partial evidence outside the results.</p>
    ${btn('ipStop','Stop test','close','primary')}</section>`
}
async function ipProgress(s) {
  if (s.polling || s!==labActive) return
  s.polling=true
  try {
    const elapsed=Math.floor((performance.now()-s.origin)/1000)
    const update=await api().iperf_progress(s.ticket,elapsed>=s.next)
    if (!update || labActive!==s || s.finished) return
    $('#ip-progress').textContent=(s.stopping?'Stopping':update.phase)+' · '+elapsed+' s'+
      (s.entry.streaming?' · '+update.intervals+' interval events':' · Final JSON')
    if ('raw' in update) {
      s.next=elapsed+10
      Object.assign(s.entry,{raw:update.raw,stderr:update.stderr})
      await changed()
    }
  } catch (err) { if (s===labActive) failure(err) }
  finally { s.polling=false }
}
async function ipStart(e) {
  if (!$('#ip-authorise').checked) throw Error('Confirm authorisation for the displayed destinations.')
  if (refreshing) throw Error('A scan is still in progress. Wait for it to finish.')
  const {review,group,profile,clientId}=ipPending
  const entry={...review.evidence,clientId,scanPause:interval}
  const s={iperf:true,ticket:review.ticket,group,entry,next:5}
  setIntervalSeconds(0)
  busy('Preparing test','Saving a recovery checkpoint.',false)
  try {
    ipStore(e).profile=profile
    group.planned??=profile
    ipAdd(e,group,entry)
    await changed()
    if (dirty) throw Error('Save the workspace before starting.')
    endBusy()
    labActive=s
    s.origin=performance.now()
    draw()
    window.scrollTo(0,0)
    s.timer=setInterval(()=>ipProgress(s),500)
    const outcome=await api().iperf_run(s.ticket,true)
    clearInterval(s.timer)
    s.finished=true
    Object.assign(entry,outcome)
    await ipAlign(group)
  } catch (err) {
    if (entry.status==='running') entry.status='interrupted'
    entry.error=err.message
  } finally {
    clearInterval(s.timer)
    labActive=null
    setIntervalSeconds(entry.scanPause)
    if (working) endBusy()
    labCommit('iperf')
  }
}
async function ipImport(e) {
  const context=ipSetup(e)
  let entry
  busy('Import iPerf3','Choose one completed iPerf3 JSON or JSON lines file.',false)
  try { entry=await api().iperf_import() } finally { endBusy() }
  if (!entry) return
  const r=entry.result, {group,clientId}=context
  if (group.wired && r.protocol!=='TCP') throw Error('Use TCP for the wired baseline or select a wireless scenario.')
  if (group.entries.some(x=>x.status==='completed' && (x.raw===entry.raw || r.cookie && r.cookie===x.result.cookie)))
    throw Error('This test is already assigned to a station.')
  ipPending={...context,entry:{...entry,clientId}}
  modal('Confirm assignment',`<h3>${esc(group.code)} · ${esc(ipSubject(group,clientId))}</h3>
    <p>${esc(r.version)} · ${esc(r.protocol)} ${esc(r.direction)} · ${r.streams} streams · Receiver ${ipValue(r.receiverMbps,' Mbps')}</p>
    <p>Endpoint · ${esc(r.host||'Unreported')} ${esc(r.port)} · Measured ${ipValue(r.measuredSeconds,' s')} · Omitted ${ipValue(r.omit,' s')}</p>
    <p>Confirm this is the correct station and run. Supply verified clock evidence separately for overlapping measurements.</p>`,
    btn('close','Cancel')+btn('ipAccept','Import result','check','primary'))
}
async function ipAction(cmd,arg) {
  const e=labExperiment(), group=ipGroup(e)
  if (!desktop || !e || isDemo() || e.simulated) return
  switch(cmd) {
    case 'ipReview': case 'ipSelect': return ipReview(e,cmd==='ipSelect')
    case 'ipStart': return ipStart(e)
    case 'ipStop':
      labActive.stopping=true
      return api().iperf_stop(labActive.ticket)
    case 'ipCommands': {
      const {group,clients}=ipSetup(e,true)
      const settings=ipProfile()
      let preview
      busy('Checking commands','Validating the local profile.',false)
      try { preview=await api().iperf_commands(settings,clients.length) }
      finally { endBusy() }
      const {commands,profile}=preview
      ipStore(e).profile=profile
      if (!e.iperf.groups.includes(group)) e.iperf.groups.push(group)
      if (!group.entries.length || !group.planned) group.planned=profile
      ipSelected=group.id
      changed()
      draw()
      modal('External client commands',`<p>Code ${esc(group.code)} · Use a separate server process for each port. Save each command’s JSON output on that client. The optional probe runs only inside Beacon.</p>
        ${commands.map((command,i)=>`<label>${esc(ipName(group.config,clients[i]))}
        <input readonly class="mono" id="ip-command-${i}" value="${esc(command)}"></label>${btn('ipCopy:'+i,'Copy command')}`).join('')}`,btn('close','Done'),true)
      return
    }
    case 'ipCopy': {
      const field=$('#ip-command-'+arg)
      field.focus()
      field.select()
      if (!document.execCommand('copy')) toast('Command selected. Use the system Copy shortcut.')
      else toast('Command copied.')
      return
    }
    case 'ipImport': return ipImport(e)
    case 'ipAccept': {
      const {group:g,entry}=ipPending
      busy('Checking run','Matching complete receiver intervals.',false)
      try {
        ipAdd(e,g,entry)
        await ipAlign(g)
      } finally { endBusy();labCommit() }
      return
    }
    case 'ipClock': {
      const x=group.entries[arg]
      modal('Independent clock evidence',`<p>Use the corrected UTC instant of measured zero after warm-up. Include clock error and uncertainty locating that boundary. The tool’s connection timestamp cannot establish it. Clear both fields if unknown.</p>
        <label>Measured zero<input id="ip-start" value="${esc(x.startUtc)}" placeholder="2026-01-01T12:00:00.000Z"></label>
        <label>Maximum uncertainty (ms)<input type="number" min="0" step="any" id="ip-error" value="${esc(x.uncertaintyMs)}"></label>
        <label>Timing source<input id="ip-source" maxlength="256" value="${esc(x.clockSource)}"></label>`,
        btn('close','Cancel')+btn('ipSet:'+arg,'Apply','check','primary'))
      return
    }
    case 'ipSet': {
      const startUtc=labUTC($('#ip-start').value.trim()), field=$('#ip-error')
      const uncertaintyMs=field.value===''?null:field.valueAsNumber
      const clockSource=$('#ip-source').value.trim()
      if (!field.reportValidity() || !!startUtc!==(uncertaintyMs!=null) || startUtc && !clockSource)
        throw Error('Supply the measured start, uncertainty and timing source together.')
      Object.assign(group.entries[arg],{startUtc,uncertaintyMs,clockSource})
      busy('Checking overlap','Matching complete receiver intervals.',false)
      try { await ipAlign(group) } finally { endBusy();labCommit() }
      return
    }
  }
}
document.addEventListener('change',event=>{
  const e=labExperiment(), {id,value}=event.target
  if (!e) return
  if (id==='ip-group') { ipSelected=value;ipPending=null;draw() }
  if (id==='ip-preset' || id==='ip-slot') {
    $('#ip-udp').hidden=$('#ip-preset').value!=='udp'
    $('#ip-scenario').hidden=$('#ip-preset').value==='wired'
    ipChoices(e,ipGroup(e))
  }
})
