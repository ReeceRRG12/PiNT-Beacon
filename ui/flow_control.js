// A managed session belongs only to this window. No restored file can create
// a controller, approve an endpoint or supply a launch ticket.
let flowSession=null, flowControlBusy=false
function flowControlOpen() { return !!flowSession }
function flowControlBlocked(cmd) {
  if ((!flowControlOpen() && !flowControlBusy) || cmd.startsWith('flowControl') || ['close','save'].includes(cmd)) return false
  if (flowSession?.state.final && ['flowAccept','flowTarget'].includes(cmd)) return false
  if (!flowSession?.state.started && ['pathSaveProfile','pathForgetProfile'].includes(cmd)) return false
  return true
}
function fcAllowed(e) {
  return desktop && !prefs.training && page==='lab' && !isDemo() && e && !e.simulated && !labActive
}
function fcFresh(run) {
  return run?.status==='planned' && run.flow && !run.flow.managedStarted &&
    !run.flow.records.length && !run.flow.group && !run.exclusion
}
function fcButton(name,label,primary=false) {
  return btn('flowControl'+name,label,'',primary?'primary':'')
}
function fcConsent(label) {
  return `<label class="check"><input id="fc-consent" type="checkbox">${esc(label)}</label>
    ${prefs.platform==='win32'?'<label class="check"><input id="fc-windows" type="checkbox">Enable experimental Windows live control for this action</label>':''}`
}
function fcPermission() {
  const authorised=$('#fc-consent')?.checked, experimental=$('#fc-windows')?.checked||false
  if (!authorised || (prefs.platform==='win32' && !experimental)) throw Error('Confirm permission and any required Windows opt-in.')
  return {authorised,experimental}
}
function fcSetup(s) {
  if (!fcFresh(s.run))
    return alertBox('A Start request was recorded. Check the endpoints, then close the controller. Use a fresh attempt for any repeat.')
  const {state,run}=s, config=run.config, clients=ipClients(config,false)
  const ready=state.peers.filter(p=>p.state==='Ready')
  const servers=ready.filter(p=>p.role==='server')
  const options=[['','Missing or unassigned'],...ready.filter(p=>p.role==='client').map(p=>[p.id,p.name+' · '+p.id])]
  const plan=s.plan
  const field=(k,label,min,max,step=1)=>`<label>${label}<input id="fc-${k}" type="number" required
      min="${min}" max="${max}" step="${step}" value="${esc(plan[k])}"></label>`
  return `<h3>Assign ${clients.length} planned stations · ${esc(config.scenario.name)}</h3>
    <div class="lab-grid">${clients.map((c,i)=>`<label>${esc(ipName(config,c))}${select('fc-client-'+i,options,s.assignments[i],ipName(config,c))}</label>`).join('')}</div>
    <p>Pair one authorised wired server and up to four clients. Match their locally approved settings. Keep probe and source choices on each endpoint.</p>
    ${typeof pathProfiles==='function'?pathProfiles('fc-host','fc-port',servers.length===1?servers[0].id:''):''}
    <div class="lab-grid"><label>Wired server IPv4<input id="fc-host" required value="${esc(plan.host)}" placeholder="192.0.2.10"></label>
      ${field('port','First test port',1024,65535)}
      <label>Protocol${select('fc-protocol',[['TCP','TCP · capped'],['UDP','UDP · fixed']],plan.protocol,'Protocol')}</label>
      <label>Client direction${select('fc-direction',[['upload','Upload'],['download','Download'],['bidir','Both simultaneously']],plan.direction,'Direction')}</label>
      ${field('rate','Mbps per client per direction',0.001,10000,'any')}${field('streams','Streams per client',1,16)}
      ${field('idle','Idle seconds',0,120)}${field('warmup','Warm-up seconds',0,60)}${field('duration','Measured seconds',1,600)}${field('recovery','Recovery seconds',0,120)}
      ${field('payload','UDP payload bytes',16,65507)}${field('interval','Interval seconds',0.25,10,'any')}${field('dscp','DSCP (−1 unset)',-1,63)}
      <label>Wired baseline Mbps<input id="fc-baseline" type="number" min="0" step="any" placeholder="Unknown" value="${esc(s.baseline||'')}"></label>
    </div>
    ${fcButton('Review','Review group',true)}`
}
function fcRead(s) {
  if (!$('#fc-host')) return
  for (const key of Object.keys(s.plan)) {
    const field=$('#fc-'+key)
    s.plan[key]=field.type==='number'?field.valueAsNumber:field.value.trim()
  }
  s.baseline=Number($('#fc-baseline').value)
  s.assignments=ipClients(s.run.config,false).map((_,i)=>$('#fc-client-'+i).value)
}
function fcRoster(s) {
  const {state}=s
  const pending=state.peers.filter(p=>p.state==='Pending').length
  const rows=state.peers.map(p=>{
    const identity=esc(p.name)+' · '+esc(p.role)+' · '+esc(p.id)
    const path=[p.address,p.interface,p.kind,p.label,p.engine].filter(Boolean).join(' · ')
    const recover=state.final && state.missing.includes(p.id) && ['Ready','Stopped'].includes(p.state)
    return `<div class="lab-item"><b>${identity}</b>
      <p>${esc(path)} · ${esc(p.state)} · ${esc(p.progress)} · Clock ± ${ipValue(p.uncertainty_ms,' ms')}</p>
      ${state.active?'':`<div class="row">
        ${p.state==='Pending'?fcButton('Verify:'+p.id,'Compare code'):''}
        ${recover?fcButton('Recover:'+p.id,'Recover this group'):''}
        ${fcButton('Revoke:'+p.id,'Revoke')}</div>`}</div>`
  })
  return `<div role="status"><strong>Flow · ${esc(state.state)}</strong>
    · ${state.peers.filter(p=>p.role==='client'&&p.state==='Ready').length} ready clients · ${pending} pending
    ${state.group?`<p>Group ${esc(state.group)} · ${state.missing.length} missing</p>`:''}</div>
    ${state.active&&state.cancelled?alertBox('Cancellation requested. Wait for the final client results.'):''}
    ${state.final&&!state.missing.length?'<p>Flow received final results from all selected clients. Check the wired server separately.</p>':
      state.started&&!state.active?alertBox('Review partial evidence. A controller stop or timeout cannot confirm remote termination. Check the endpoints locally.'):''}
    ${state.warnings.map(text=>alertBox(text.replace('Select it and use Recover last group to try again.',
      'Review and attach the evidence, then save the workspace.').replace('Select it and use Recover last group.',
      'Wait a moment, then choose Recover this group.'))).join('')}
    ${(state.archive||[]).map(id=>`<p>${esc(id)} · ${fcButton('Archive:'+id,'Retry archive save')}</p>`).join('')}
    ${rows.join('')}`
}
function flowControlPanel(e,run) {
  if (!fcAllowed(e)) return ''
  const s=flowSession
  if (!s) return `<section class="panel lab-card"><h2>Managed Flow</h2>
    <p>Authenticated controller · Requires a compatible PiNT Flow library. A check opens no listener and starts no test.</p>
    ${fcFresh(run)?fcButton('Check','Check managed control'):'<p>Prepare a fresh attempt for managed testing.</p>'}</section>`
  const {state}=s
  return `<section class="panel lab-card" id="fc-panel"><div class="split"><h2>Managed Flow · ${esc(s.run.flow.code)}</h2>
      <small>${esc(state.bind)}:${esc(state.port)} · network.control/1</small></div>
    <div id="fc-roster">${fcRoster(s)}</div>
    ${s.lost?alertBox('Status unavailable. Reconcile this session explicitly. Do not retry Start.'):''}
    <div class="row">
      ${state.active?fcButton('Cancel','Request managed cancellation'):fcButton('Invite','New private invitation')}
      ${!state.active||s.lost?fcButton('Refresh',state.started||s.lost?'Reconcile group':'Refresh roster'):''}
      ${state.final?fcButton('Results','Review Flow evidence',true):''}
      ${state.active?'':fcButton('Close','Close controller')}</div>
    ${state.active?`<label>Observer note<input id="fc-note" maxlength="2000" value="${esc(s.note)}"></label>${fcButton('Note','Add timestamped note')}`:''}
    ${state.started||s.lost?'':fcSetup(s)}
    ${state.missing.length?'<p>To recover a missing result, choose Recover this group beside the client. If it shows Missing, invite it again, check it has the same ID and approve it first. Recovery requests only this group.</p>':''}
    </section>`
}

function fcReview(s) {
  const {plan:p,review:r,state,run}=s, c=run.config
  const server=state.peers.find(x=>x.id===r.server)
  const rows=ipClients(c,false).map((client,i)=>{
    const peer=state.peers.find(x=>x.id===s.assignments[i])
    return [ipName(c,client),peer?.name||'Omitted',peer?.id,peer?.address,peer?.interface,peer?.kind]
  })
  const warnings=['Check the test path on each endpoint. Peer addresses are for control. Data source addresses and BSSIDs are unverified. Avoid Ethernet or VPN routing on wireless clients and the Pi management hotspot.']
  const profile=typeof pathSelectedProfile==='function'?pathSelectedProfile(p.host,p.port):null
  if (profile?.endpointId && profile.endpointId!==server.id)
    warnings.push('The approved server identity differs from this saved profile. Verify the device and address.')
  if (server.kind!=='Ethernet') warnings.push('Wired server path unconfirmed.')
  if (!s.baseline || r.total>=s.baseline*0.85 || (server.speed_mbps && r.total>=server.speed_mbps*0.85))
    warnings.push('Wired headroom uncertain. Verify link and server capacity before testing.')
  if (rows.some(row=>row[2]&&row[5]!=='Wi-Fi')) warnings.push('A selected client has an unexpected or unknown network path.')
  modal('Review managed Flow group',`<p>Owner · PiNT Flow · Run ${esc(run.flow.code)} · One finite repetition</p>
    <p>Approved server · ${esc(server.name)} · ${esc(server.id)} · ${esc(server.interface)} · ${esc(server.kind)}</p>
    ${ipTable('Reviewed participants',['Station and AP','Client','Endpoint ID','Control address','Interface','Path'],rows)}
    ${facts([['Destination',p.host+':'+p.port+' (first port)'],['Traffic',p.protocol+' '+p.direction],['Streams',p.streams],
      ['Mbps per direction',p.rate],['Total Mbps',r.total],['Baseline Mbps',s.baseline||'Unknown'],['Receiver interval',p.interval+' s'],
      ['Payload',p.payload+' B'],['DSCP',p.dscp],['Idle',p.idle+' s'],['Warm-up',p.warmup+' s'],['Measured',p.duration+' s'],['Recovery',p.recovery+' s']])}
    ${warnings.map(alertBox).join('')}
    ${r.reduced?'<label class="check"><input id="fc-reduced" type="checkbox">Proceed with the reduced group and retain the omissions</label>':''}
    <label class="check"><input id="fc-observe" type="checkbox">Record this controller laptop’s passive link before and after the test</label>
    ${fcConsent('I authorise this exact test on the reviewed endpoints and ports.')}`,
    btn('close','Back')+fcButton('Start','Start managed test'),true)
}
function fcNote(s,text) {
  s.run.notes.push({time:clock(),text:'Managed Flow · '+text})
  return changed()
}
function fcUpdate(s,state) {
  const prior=s.state
  s.state=state
  s.lost=false
  clearTimeout(s.poll)
  // Keep a note that was still being typed when the group finished.
  if (prior.active && !state.active && s.note?.trim()) {
    fcNote(s,s.note.trim())
    s.note=''
  }
  if (state.started && (state.group!==prior.group || state.cancelled!==prior.cancelled ||
      state.final!==prior.final || state.missing.length!==prior.missing.length)) {
    fcNote(s,state.group+' · '+state.state+(state.active&&state.cancelled?' · Cancellation requested':'')+
      (state.final?' · '+state.missing.length+' missing':''))
  }
  if (s.observe && state.final && !prior.final) {
    labPassiveReading().then(row=>{
      if (s.run===flowSelected(labExperiment())) {
        s.run.observer.push(row)
        changed()
      }
    })
  }
  if (state.active) {
    s.poll=setTimeout(async()=>{
      if (s!==flowSession) return
      if (flowControlBusy) return fcUpdate(s,s.state)
      try {
        const next=await api().flow_control('status',{})
        if (s!==flowSession || !s.state.active) return
        if (flowControlBusy) return fcUpdate(s,s.state)
        fcUpdate(s,next)
        if (next.active && $('#fc-roster')) $('#fc-roster').innerHTML=fcRoster(s)
        else draw()
      } catch {
        if (s===flowSession) { s.lost=true;draw() }
      }
    },750)
  } else if (s.scanPause!=null) {
    setIntervalSeconds(s.scanPause)
    s.scanPause=null
  }
}
async function fcReconcile(s,request) {
  const ticket=s.pendingStart
  const state=await request('status',ticket?{reconcile:ticket}:{})
  fcUpdate(s,state)
  if (!ticket) return
  if (state.started===false && !state.active && !state.group && !state.final) {
    delete s.run.flow.managedStarted
    await fcNote(s,'Start refused. Nothing was sent. Review the plan again.')
  }
  delete s.pendingStart
}
async function flowControlAction(cmd,arg,e,run) {
  if (!fcAllowed(e) || flowControlBusy) return
  const s=flowSession, request=(action,data={})=>api().flow_control(action,data)
  flowControlBusy=true
  try {
    if (cmd==='flowControlCheck' && !s && fcFresh(run)) {
      const check=await request('check')
      if (!check.available) return modal('Managed control unavailable',alertBox(check.reason),btn('close','Back to run sheet'))
      return modal('Open authenticated controller',`<p>Flow ${esc(check.version)} · ${esc(check.protocol)}. Bind an assigned local IPv4 address on the authorised lab network. Pairing protects control only. Restrict traffic ports separately.</p>
        <label>Local control IPv4<input id="fc-bind" required placeholder="192.0.2.20"></label>
        <label>Control port<input id="fc-control" type="number" min="1024" max="65535" required value="5210"></label>
        ${fcConsent('I authorise this temporary Flow controller and its listener.')}`,
        btn('close','Back')+fcButton('Open','Open controller'))
    }
    if (cmd==='flowControlOpen' && !s && fcFresh(run)) {
      const data={bind:$('#fc-bind').value.trim(),port:$('#fc-control').valueAsNumber,...fcPermission()}
      if (!saved || dirty) await save()
      if (!saved || dirty) throw Error('Save the live workspace before creating a session.')
      const state=await request('open',data)
      const c=run.config
      flowSession={state,run,assignments:[],baseline:0,plan:{
        host:'',port:5201,protocol:'TCP',direction:'download',streams:1,rate:20,
        duration:c.duration,warmup:c.warmup,idle:0,recovery:0,interval:1,payload:1200,dscp:-1}}
      dlg.close()
      draw()
      return
    }
    if (!s) return
    fcRead(s)
    const {state}=s, group=state.group
    const peer=state.peers.find(p=>p.id===arg)
    switch (cmd) {
      case 'flowControlInvite': {
        const invite=await request('invite')
        modal('Private invitation','<p>Transfer privately to one intended peer. Expires in two minutes. Close this dialogue and refresh the roster once the peer joins.</p><label>One-time invitation<input id="fc-invite" readonly></label>',btn('close','Hide invitation'))
        const input=$('#fc-invite')
        input.value=invite
        input.select()
        const timer=setTimeout(()=>{input.value=''},120000)
        dlg.addEventListener('close',()=>{clearTimeout(timer);input.value=''},{once:true})
        return
      }
      case 'flowControlVerify': {
        modal('Verify the peer',`<p>${esc(peer.name)} · ${esc(peer.role)} · ${esc(peer.id)}</p>
          <label>Enter the six digits displayed on the intended endpoint<input id="fc-code" autocomplete="off" inputmode="numeric" maxlength="6"></label>`,
          btn('close','Back')+fcButton('Approve:'+arg,'Approve matching code'))
        const input=$('#fc-code')
        dlg.addEventListener('close',()=>{input.value=''},{once:true})
        return
      }
      case 'flowControlApprove':
        fcUpdate(s,await request('approve',{id:arg,code:$('#fc-code').value}))
        dlg.close()
        break
      case 'flowControlRevoke':
        if (!confirm('Revoke this peer and stop its Flow participation?')) return
        fcUpdate(s,await request('revoke',{id:arg}))
        break
      case 'flowControlRefresh':
        if (group && !confirm('Reconcile Flow group '+group+' without starting traffic?')) return
        await fcReconcile(s,request)
        break
      case 'flowControlReview':
        if (!fcFresh(s.run) || !$$('#fc-panel input').every(x=>x.reportValidity())) return
        s.review=await request('review',{plan:s.plan,assignments:s.assignments,baseline:s.baseline,
          experiment:e.id,run:s.run.id,code:s.run.flow.code})
        return fcReview(s)
      case 'flowControlStart': {
        if (refreshing || !fcFresh(s.run) || dirty || !saved) throw Error('Wait for scanning and saving to finish before Start.')
        const data={ticket:s.review.ticket,reduced:!!$('#fc-reduced')?.checked,...fcPermission()}
        if (s.review.reduced && !data.reduced) throw Error('Confirm the reduced group before starting.')
        s.review=null
        s.observe=!!$('#fc-observe')?.checked
        dlg.close()
        const reading=s.observe?await labPassiveReading():null
        if (reading) s.run.observer.push(reading)
        // Even if the bridge reply is lost or Beacon exits, this attempt
        // cannot be started again after opening its checkpoint.
        s.run.flow.managedStarted=true
        await fcNote(s,'Start requested for '+s.assignments.filter(Boolean).length+' of '+s.assignments.length+' planned clients.')
        if (dirty || !saved) {
          s.run.notes.pop()
          if (reading && s.run.observer.at(-1)===reading) s.run.observer.pop()
          delete s.run.flow.managedStarted
          throw Error('Could not save the checkpoint. No test started.')
        }
        s.scanPause=interval
        setIntervalSeconds(0)
        try { fcUpdate(s,await request('start',data)) }
        catch (err) {
          // The reply could have been lost after dispatch. Never resubmit, unless
          // Beacon itself confirms that it refused before sending anything.
          s.pendingStart=data.ticket
          try { await fcReconcile(s,request) } catch { s.lost=true }
          draw()
          throw err
        }
        break
      }
      case 'flowControlNote': {
        const field=$('#fc-note')
        if (!state.active || !field?.value.trim()) return
        await fcNote(s,field.value.trim())
        field.value=s.note=''
        return
      }
      case 'flowControlCancel':
        fcUpdate(s,await request('cancel',{group}))
        break
      case 'flowControlRecover':
        if (!confirm('Request the missing result for '+group+' from '+arg+'? No test will start.')) return
        fcUpdate(s,await request('recover',{group,id:arg}))
        break
      case 'flowControlArchive':
        fcUpdate(s,await request('archive',{group,id:arg}))
        break
      case 'flowControlResults': {
        const clients=ipClients(s.run.config,false)
        const mapping=Object.fromEntries(s.assignments.map((id,i)=>[id,clients[i].id]).filter(([id])=>id))
        return await flowReview(await request('results',{group}),e,s.run,mapping)
      }
      case 'flowControlClose':
        if (!confirm('Close the controller? Review and attach any results first. Closing ends recovery for this session.')) return
        await request('close')
        clearTimeout(s.poll)
        if (s.scanPause!=null) setIntervalSeconds(s.scanPause)
        flowSession=null
        break
      default: return
    }
    draw()
  } finally { flowControlBusy=false }
}
document.addEventListener('input',event=>{
  if (event.target.id==='fc-note' && flowSession) flowSession.note=event.target.value
})
