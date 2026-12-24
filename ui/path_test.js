// Workspace server hints carry no authorisation. Only an explicit selection copies
// one into an editable form, and approval is checked again by the actual owner.
function pathProfiles(host,port,approvedId='') {
  const rows=doc.endpoints||[]
  return `<details id="path-profiles" data-host="${host}" data-port="${port}" data-peer="${esc(approvedId)}">
    <summary>Saved endpoints · ${rows.length}</summary>
    <p>Save the server address and first port from this form in the local workspace. Check the device again before use. A saved address or UUID cannot authorise a test.</p>
    <div class="lab-grid">
      <label>Choose endpoint${select('path-profile',[['','New endpoint'],...rows.map((r,i)=>[i,r.alias])],'','Saved endpoints')}</label>
      <label>Friendly name<input id="path-alias" maxlength="64" placeholder="Wired Pi"></label>
      <label>Expected client path${select('path-expected',[['Wi-Fi','Wi-Fi'],['Ethernet','Ethernet']],'Wi-Fi','Expected client path')}</label>
    </div>
    <p id="path-identity" role="status">${approvedId?'Current approved server · '+esc(approvedId):'No authenticated server selected.'}</p>
    <div class="row">${btn('pathSaveProfile','Save endpoint','save')}${btn('pathForgetProfile','Forget selected','minus')}</div>
  </details>`
}
function pathSelectedProfile(address,port) {
  const profile=doc.endpoints?.[$('#path-profile')?.value]
  return profile?.address===address && profile?.port===port?profile:null
}
document.addEventListener('change',event=>{
  if (event.target.id!=='path-profile') return
  const {host,port,peer}=$('#path-profiles').dataset
  const row=doc.endpoints?.[event.target.value]
  $('#path-alias').value=row?.alias||''
  $('#path-expected').value=row?.expected||'Wi-Fi'
  if (row) {
    $('#'+host).value=row.address
    $('#'+port).value=row.port
  }
  const mismatch=row?.endpointId && peer && peer!==row.endpointId
  $('#path-identity').textContent=(mismatch?'Different approved server. Check identity before continuing. ':'')+
    (row?.endpointId?'Saved Flow ID · '+row.endpointId:'No saved Flow identity.')+
    (peer?' Current approved server · '+peer:'')
})
async function pathSaveProfile(forget) {
  const el=$('#path-profiles'), {host,port,peer}=el.dataset
  const rows=[...(doc.endpoints||[])], index=$('#path-profile').value
  const row=rows[index]
  if (forget) {
    if (!row) throw Error('Choose a saved endpoint first.')
    rows.splice(Number(index),1)
  } else {
    const address=$('#'+host).value.trim(), number=Number($('#'+port).value)
    const same=row && row.address===address && row.port===number
    rows[row?index:rows.length]={address,port:number,alias:$('#path-alias').value.trim(),expected:$('#path-expected').value,
      endpointId:peer || (same?row.endpointId:null)}
  }
  const checked=await api().check_endpoints(rows)
  if (!el.isConnected) return
  doc.endpoints=checked
  changed()
  el.outerHTML=pathProfiles(host,port,peer)
  $('#path-profiles').open=true
  const choice=$('#path-profile')
  if (!forget) {
    choice.value=row?index:rows.length-1
    choice.dispatchEvent(new Event('change',{bubbles:true}))
  }
  choice.focus()
  toast(forget?'Endpoint removed from this workspace.':'Endpoint added to this workspace. Save the workspace to keep it.')
}
function pathCheck(route,bssid,endpoint,wired=false) {
  const expected=wired?'Ethernet':endpoint?.expected||'Wi-Fi'
  const warnings=[]
  if (route.kind!==expected) warnings.push('Expected '+expected+'. Check the selected interface and VPN.')
  if (expected==='Wi-Fi' && (!bssid || !route.bssid)) warnings.push('AP association unverified.')
  return (endpoint?'<p>Saved endpoint · '+esc(endpoint.alias)+' · Expected '+esc(expected)+'</p>':'')+
    (warnings.length?alertBox(warnings.join(' ')):'')+
    '<p>Confirm this laptop is on the intended network. A Pi management hotspot can bypass the AP under test. A route does not prove reachability.</p>'
}
function pathWarnings(entry) {
  const warnings=[...(entry.routes?.[entry.profile?.address]?.warnings||[]),
    ...(entry.before?.warnings||[]),...(entry.after?.warnings||[])]
  if (entry.changed) warnings.push('Local link or route changed during this test.')
  else if (entry.changed===null) warnings.push('Beacon could not check whether the link changed during this test.')
  if (entry.result?.undelivered) warnings.push(undeliveredNote(entry.result)+' iPerf3 cannot count them as lost, so Beacon leaves the loss blank.')
  return warnings.length?alertBox([...new Set(warnings)].join(' ')):''
}

function pathSummary(entry) {
  const r=entry.result
  return {provider:'iPerf3',attemptId:entry.id,target:entry.profile.address,start:entry.startedAt,end:entry.finishedAt,
    download:r.direction==='download'?r.receiverMbps:null,upload:r.direction==='upload'?r.receiverMbps:null,
    latency:entry.probe?.periods.loaded.median??null,loss:r.lossPercent,jitter:r.jitterMs,
    changed:entry.changed,before:entry.before,after:entry.after,
    raw:{protocol:r.protocol,direction:r.direction,port:entry.profile.port,offered:ipOffered(entry),measuredSeconds:r.measuredSeconds}}
}
function pathPinHistory(pin) {
  const attempts=(pin.iperf||[]).map(entry=>{
    const label=entry.profile.protocol+' '+entry.profile.direction+' · '+entry.status
    return `<details><summary>iPerf3 · ${esc(label)} · ${dateTime(entry.reviewedAt,true)}</summary>
      <p>Offer · ${esc(ipOffered(entry))} · Receiver ${ipValue(entry.result?.receiverMbps,' Mbps')} · Loss ${ipValue(entry.result?.lossPercent,'%')}
      · Loaded ICMP ${ipValue(entry.probe?.periods?.loaded?.median,' ms')}</p>
      ${pathWarnings(entry)}${raw(entry,'Local evidence and engine output')}</details>
      ${entry.status!=='completed'?alertBox(entry.error||'Interrupted. Partial evidence retained.'):''}`
  }).reverse()
  for (const e of doc.lab?.experiments||[]) for (const r of e.runs) {
    if (r.flow?.pinId!==pin.id) continue
    const rows=r.flow.records.map(entry=>{
      const {record,clientId}=entry, station=r.config.clients.find(c=>c.id===clientId)
      const loaded=(record.latency?.samples||[]).filter(x=>x.phase==='measured' && x.status==='ok').map(x=>x.rtt_ms)
      const association=flowAssociationChanged(r,entry)?alertBox('Review the client association or route change.'):''
      return flowParticipant(record,station?.name)+association+
        (loaded.length?'<p>Loaded median RTT · '+ipValue(labMedian(loaded),' ms')+'</p>':'')
    })
    attempts.push(`<details><summary>Flow · ${esc(r.flow.code)} · ${r.flow.records.length} records</summary>
      ${rows.join('')}${btn('pathFlowView:'+e.id+'.'+r.id,'Open in Lab','lab')}</details>`)
  }
  return attempts.join('')
}

function pathRunTests(e,run) {
  if (!desktop || prefs.training || isDemo() || e.simulated) return ''
  const groups=(e.iperf?.groups||[]).filter(group=>group.runId===run.id)
  return `<div class="lab-item">${btn('pathRun:'+run.id,'Test path','scan')}
    ${groups.map(g=>btn('pathGroup:'+g.id,'iPerf3 · '+esc(g.code)+' · '+g.entries.length+' entries','history')).join('')}
    ${(run.quick||[]).map(t=>`<p>OpenSpeedTest · This laptop · ${dateTime(t.end,true)} · ${fmt(t.download,' Mbps')} ↓ / ${fmt(t.upload,' Mbps')} ↑ · HTTP ${fmt(t.latency,' ms')}${esc(testNotes(t))}</p>`).join('')}
    ${run.quick?.length?raw(run.quick,'Quick tests · separate windows'):''}</div>`
}
function pathPinFlow(pin) {
  // A single loaded client in a Lab pilot. The second AP is a disabled plan
  // position and a survey snapshot never proves association during testing.
  const observed=pin.samples.at(-1)
  const band=$('#path-band').value
  const e=labNew('standard',band,true)
  e.name='Survey #'+pin.id+' · '+pin.room
  e.hypothesis='Measure this client at the selected survey position.'
  e.criteria='Review receiver goodput, latency and path warnings at this pin.'
  e.layout='One wireless client at pin #'+pin.id+' and an authorised wired server.'
  e.clients[0].name='Survey laptop'
  e.clients[0].position=pin.room
  e.aps[0].ssid=observed.ssid||''
  const scenario=e.scenarios[0]
  // A BSSID and channel belong to one radio. Another band needs its own.
  if (band===observed.band) {
    e.aps[0].bssid=observed.bssid||''
    if (Number.isInteger(observed.channel) && observed.channel>=1 && observed.channel<=233) scenario.channelA=observed.channel
  }
  page='lab'
  labAdd(e,'flow')
  flowPrepare(e,e.schedule.find(slot=>slot.scenarioId===scenario.id),pin.id)
}
function pathRunPrompt(run) {
  modal('Test path · '+run.config.scenario.name,`<p>Run ${esc(run.id)}. Quick and standard tests have their own measurement windows. No receiver totals will be combined with earlier measurements.</p>
    <div class="lab"><div class="row">
    ${btn('pathQuick:'+run.id,'Quick · OpenSpeedTest')}
    ${btn('pathStandard:'+run.id,'Standard iPerf3','scan')}
    ${btn('pathFlow:'+run.id,'Flow · Managed or external','lab')}</div></div>`,'',true)
}
async function pathAction(cmd,arg) {
  if (!desktop || prefs.training || isDemo()) return
  const e=labExperiment(), run=e?.runs.find(r=>r.id===arg)
  if (page==='lab' && e?.simulated) return
  const pin=measure(arg)
  switch (cmd) {
    case 'pathSaveProfile': case 'pathForgetProfile': return pathSaveProfile(cmd==='pathForgetProfile')
    case 'pathPin': {
      if ($('#fieldnote').value!==pin.note) {pin.note=$('#fieldnote').value;changed()}
      const p=pin.iperf?.at(-1)?.profile || {port:5201,preset:'tcp',direction:'download',streams:1,warmup:2,duration:10,size:1200,rate:10}
      return modal('Standard iPerf3 · #'+pin.id+' · '+pin.room,
        '<div class="lab">'+ipControls(p,true,false,pin)+'</div>',btn('pin:'+pin.id,'Back'),true)
    }
    case 'pathReview': case 'pathSelect': return ipReview(null,cmd==='pathSelect',pin)
    case 'pathFlowPin':
      if ($('#fieldnote').value!==pin.note) {pin.note=$('#fieldnote').value;changed()}
      return modal('Flow · #'+pin.id,`<p>Create a fresh Lab pilot with one loaded station on AP A. Verify the planned AP before testing. Use Flow control when available or import results from Flow.</p>
        <label>Planned band${select('path-band',[['5','5 GHz'],['2.4','2.4 GHz']],pin.samples.at(-1).band,'Planned band')}</label>
        <p>WLAN-001 covers 2.4 and 5 GHz. Use standard iPerf3 for a 6 GHz survey.</p>`,
        btn('pin:'+pin.id,'Back')+btn('pathPrepare:'+pin.id,'Prepare Lab attempt','lab','primary'))
    case 'pathPrepare': return pathPinFlow(pin)
    case 'pathFlowView': {
      const [experimentId,runId]=arg.split('.')
      const experiment=doc.lab.experiments.find(item=>item.id===experimentId)
      page='lab'
      labChoose(experiment,'flow')
      labRunId=runId
      draw()
      return
    }
    case 'pathRun': return pathRunPrompt(run)
    case 'pathQuick': return speedPrompt(null,run)
    case 'pathQuickReview': return speedReview(null,run)
    case 'pathStart': return speed()
    case 'pathStandard': case 'pathGroup':
      ipSelected=cmd==='pathGroup'?arg:''
      ipRunId=run?.id
      labTab='iperf'
      break
    case 'pathReturn': case 'pathFlow':
      labSelectRun(run)
      if (cmd==='pathFlow') labTab='flow'
      break
  }
  dlg.close()
  draw()
  window.scrollTo(0,0)
}
