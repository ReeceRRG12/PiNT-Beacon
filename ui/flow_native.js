// A picker belongs to one open dialogue. Nothing found or authorised is saved.
let flowPicker=null, flowSearch=null

function flowServerDialog(stock=false) {
  clearTimeout(flowPicker?.expiry)
  flowPicker=null
  if (stock) {
    modal('iPerf3 server test',`<div class="lab flow-card">
      ${btn('flowServer','Back to PiNT Flow','','plain')}${flowServerForm()}</div>`,'',true)
    return
  }
  const offline=prefs.flowOffline
  modal('Test a PiNT Flow server',`<div class="lab fn-picker">
    ${offline?alertBox('LAN tests are disabled in offline mode.'):flowNativeForm()}
    <div id="fn-stock">${btn('flowServerStock','Use iPerf3 instead','','plain')}</div></div>`)
  dlg.className='flow-picker'
  if (!offline) {
    flowPicker={servers:[],target:null}
    return flowNativeSources()
  }
}

function flowNativeForm() {
  return `<div class="fn-interface">
      <label>Local interface<select id="fn-source" disabled><option value="">Loading local addresses…</option></select></label>
      ${btn('flowNativeSources','','sync','square','aria-label="Refresh interfaces" title="Refresh interfaces"')}
    </div>
    <div id="fn-search">
      <p id="fn-message" role="status"></p>
      <div id="fn-servers"></div>
      <div class="row fn-actions">
        ${btn('flowNativeFind','<span id="fn-find">Find servers</span>','scan','primary','disabled')}
        ${btn('flowNativeManual','Enter IP manually')}
      </div>
    </div>
    <div id="fn-review" hidden></div>
    <div id="fn-error" role="alert"></div>`
}

function flowNativeClear() {
  clearTimeout(flowPicker.expiry)
  flowPicker.servers=[]
  $('#fn-servers').innerHTML=''
  $('#fn-message').textContent='In PiNT Flow, tick “Advertise via mDNS” and start the server.'
  $('#fn-find').textContent='Find servers'
  $('[data-action=flowNativeFind]').disabled=!$('#fn-source').value
  $('#fn-error').textContent=''
  if (flowPicker.target) flowNativeBack()
  else if (!$('#fn-review').hidden) flowNativeUpdate()
}

async function flowNativeSources() {
  const button=$('[data-action=flowNativeSources]'), source=$('#fn-source'), error=$('#fn-error')
  if (!flowPicker || !dlg.open || !button || button.disabled || prefs.flowOffline) return
  button.disabled=source.disabled=true
  source.innerHTML='<option value="">Choose Wi-Fi or Ethernet</option>'
  flowNativeClear()
  try {
    // A recently closed picker may still be releasing the native operation slot.
    if (flowSearch) await flowSearch.catch(()=>{})
    if (!dlg.open || source!==$('#fn-source')) return
    const rows=await api().flow_native_sources()
    if (!dlg.open || source!==$('#fn-source')) return
    if (!rows.length) {
      error.textContent='No local IPv4 address. Check your connection and refresh the interfaces.'
      return
    }
    for (const row of rows) source.add(new Option(row.interface+' · '+row.address,row.address))
    if (rows.length===1) source.value=rows[0].address
    source.disabled=false
    flowNativeClear()
  } catch (e) {
    error.textContent=/^Wait for /.test(e.message)?e.message:
      'Could not load interfaces. Check your connection and the installed PiNT Flow client.'
  } finally { button.disabled=false }
}

function flowNativeEndpoint(server) {
  return `<span class="fn-endpoint">${esc(server.address)}<small>:${esc(server.port)}</small></span>`
}

async function flowNativeFind() {
  const picker=flowPicker, source=$('#fn-source'), find=$('[data-action=flowNativeFind]')
  if (!picker || !dlg.open || prefs.flowOffline || flowSearch || !source?.value || source.disabled ||
      find.disabled || $('#fn-search').hidden) return
  flowNativeClear()
  const message=$('#fn-message'), list=$('#fn-servers'), label=$('#fn-find')
  const controls=[find,source,$('[data-action=flowNativeSources]'),$('[data-action=flowNativeManual]'),$('[data-action=flowServerStock]')]
  for (const control of controls) control.disabled=true
  const address=source.value
  const started=Date.now()
  label.textContent='Searching…'
  message.textContent='Looking for PiNT Flow servers on this network…'
  try {
    flowSearch=api().flow_native_discover(address)
    const rows=await flowSearch
    if (!dlg.open || picker!==flowPicker || source.value!==address) return
    picker.servers=rows
    message.textContent=rows.length ? `Choose a server · ${rows.length} found` :
      'No compatible servers found. Check the interface and “Advertise via mDNS” in Flow, or enter the IP manually.'
    list.innerHTML=rows.map((row,i)=>{
      const mode=row.mode==='limited'?`Limited · up to ${esc(row.maxMbps)} Mbps`:'LAN speed test'
      return btn('flowNativeChoose:'+i,flowNativeEndpoint(row)+`<span>${mode}</span>`+icon('right'),'','fn-server')
    }).join('')
    // Age the list from the start of the browse using Flow's 30 s TTL.
    // Keep a chosen endpoint visible while the operator reviews it.
    if (rows.length) picker.expiry=setTimeout(()=>{
      picker.servers=[]
      list.innerHTML=''
      message.textContent='Results expired. Search again to see available servers.'
    },Math.max(0,started+30000-Date.now()))
    list.querySelector('button')?.focus()
  } catch {
    message.textContent='Search unavailable. Check local network access or enter the IP manually.'
  } finally {
    flowSearch=null
    label.textContent='Search again'
    for (const control of controls) control.disabled=false
  }
}

function flowNativeChoose(index) {
  if (!flowPicker || !dlg.open || prefs.flowOffline || flowSearch || $('#fn-search').hidden) return
  const server=index==null?null:flowPicker.servers[index]
  if (index!=null && !server) return
  flowPicker.target=server
  const max=server?.maxMbps??100, review=$('#fn-review')
  $('#fn-error').textContent=''
  $('#fn-search').hidden=$('#fn-stock').hidden=true
  review.hidden=false
  review.innerHTML=`<div class="fn-destination split">
      ${server?flowNativeEndpoint(server):'<b>Manual setup</b>'}
      ${btn('flowNativeBack','Change server','','plain')}
    </div>
    ${server?'':`<div class="fn-address">
      <label>Server IPv4<input id="fn-address" maxlength="15" autocomplete="off" placeholder="192.168.1.20"></label>
      <label>TCP port<input id="fn-port" type="number" min="1" max="65535" value="5202"></label>
    </div>`}
    <div class="fn-options">
      ${server?'':`<label>Test mode${select('fn-mode',[['speed','LAN speed test'],['limited','Limited test']],'speed','Test mode')}</label>`}
      <label id="fn-limit" hidden>Rate (1 to ${esc(max)} Mbps)
        <input id="fn-rate" type="number" min="1" max="${esc(max)}" value="1" disabled></label>
    </div>
    <div class="fn-plan"><div>${icon('up')}Upload${icon('right',14)}${icon('arrow')}Download</div>
      <span id="fn-plan"></span></div>
    <p>Use a trusted network. Flow cannot verify the server’s identity. This test may slow other traffic.</p>
    <label class="check"><input id="fn-authorise" type="checkbox">I am authorised to test between these computers.</label>
    ${prefs.platform==='win32'?'<label class="check"><input id="fn-experimental" type="checkbox">Enable experimental Windows live test</label>':''}
    ${btn('flowNativeStart','<span id="fn-start"></span>','right','primary','disabled')}`
  flowNativeUpdate()
  const focus=server?$('[data-action=flowNativeBack]'):$('#fn-address')
  focus.focus()
}

function flowNativeBack() {
  flowPicker.target=null
  $('#fn-review').hidden=true
  $('#fn-review').innerHTML=''
  $('#fn-search').hidden=$('#fn-stock').hidden=false
  $('#fn-error').textContent=''
  $('[data-action=flowNativeFind]').focus()
}

function flowNativeLimited() {
  return (flowPicker.target?.mode??$('#fn-mode').value)==='limited'
}

function flowNativeUpdate() {
  const limited=flowNativeLimited()
  const fixed=flowPicker.target?.maxMbps===1
  $('#fn-authorise').checked=false
  $('#fn-error').textContent=''
  $('#fn-limit').hidden=$('#fn-rate').disabled=!limited||fixed
  $('#fn-plan').textContent=fixed?'1 Mbps · 2 s each':limited?'Limited test · 2 s each':'Uncapped · 10 s each'
  $('#fn-start').textContent=limited?'Start limited test':'Start speed test'
  $('[data-action=flowNativeStart]').disabled=true
}

document.addEventListener('input',event=>{
  const id=event.target.id
  if (!flowPicker) return
  if (id==='fn-source') return flowNativeClear()
  if (['fn-address','fn-port','fn-mode','fn-rate'].includes(id)) flowNativeUpdate()
  if (id==='fn-authorise'||id==='fn-experimental') {
    $('[data-action=flowNativeStart]').disabled=!$('#fn-authorise').checked ||
      (prefs.platform==='win32'&&!$('#fn-experimental').checked)
  }
})
dlg.addEventListener('close',()=>{
  if (!dlg.open && flowPicker) {
    clearTimeout(flowPicker.expiry)
    flowPicker=null
    if (flowSearch) api().flow_native_stop().catch(()=>{})
  }
})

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
  // Only show the fixed timing messages produced by the native bridge.
  const timing=['Upload','Download'].flatMap(direction=>[
    `${direction} timing may have started late. The rate may be too high.`,
    `${direction} data arrived over a second late. The rate includes that wait.`
  ]).filter(message=>record.warnings?.includes(message))
  return `<p role="status"><b>${status[record.outcome]}</b></p>
    <div class="flow-rates">${facts([['Upload received',up],['Download received',down]])}</div>`+
    timing.map(message=>alertBox(message)).join('')+
    (rate==='auto'?'':`<p>Limited to ${rate} Mbps per direction. Maximum link speed is unknown.</p>`)+
    (record.outcome==='failed'?alertBox('Check the local interface, server address, mode and port.'):'')
}
async function flowNativeStart() {
  const source=$('#fn-source'), error=$('#fn-error')
  if (!flowPicker || !dlg.open || !source || prefs.flowOffline || working || flowSearch || $('#fn-review').hidden) return
  const target=flowPicker.target, max=target?.maxMbps??100
  const host=target?.address??$('#fn-address').value.trim(), port=target?.port??$('#fn-port').valueAsNumber
  const rate=flowNativeLimited()?$('#fn-rate').valueAsNumber:'auto'
  const authorised=$('#fn-authorise').checked, experimental=!!$('#fn-experimental')?.checked
  if (source.disabled || !source.value) return error.textContent='Choose a local IPv4 address.'
  const parts=host.split('.')
  if (parts.length!==4 || parts.some(p=>!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p)>255) ||
      parts[0]==='127' || [...source.options].some(o=>o.value===host))
    return error.textContent='Enter the other computer’s LAN IPv4 address.'
  if (!Number.isInteger(port) || port<1 || port>65535 || port===5201)
    return error.textContent='Check the server port. Port 5201 is reserved for iPerf3.'
  if (rate!=='auto' && (!Number.isInteger(rate) || rate<1 || rate>max))
    return error.textContent=`Set a whole number from 1 to ${max} Mbps.`
  if (!authorised || prefs.platform==='win32' && !experimental)
    return error.textContent='Confirm authorisation'+(prefs.platform==='win32'?' and Windows opt-in':'')+'.'
  if (refreshing) return error.textContent='Wait for the scan to finish.'
  clearTimeout(flowPicker.expiry)
  flowPicker=null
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
