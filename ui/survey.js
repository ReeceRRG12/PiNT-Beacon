function surveyPage() {
  const modes='<div class="segmented">'+btn('walk:stationary','Stationary','pin',walkMode?'':'chosen')+
    btn('walk:mode','Walk','survey',walkMode?'chosen':'')+'</div>'
  if (walkMode) return Walk.page(modes)
  const options = doc.plans.map(p=>[p.id,p.name])
  return heading('Site survey', 'Stand at the measurement point, then capture a sample or click the floor plan.',
    modes+select('duration',[5,10,15,30].map(v=>[v,v+' seconds']),duration,'Sampling window')+btn('capture','Capture sample','pin','primary'))+
    `<section class="panel link" id="link">${connectionDetails()}</section>
    <section class="panel plan">
      <div class="split listhead"><h2>Floor plan</h2><div class="row">
      ${plan()?select('floor',options,planId,'Select floor')+btn('minus','','minus','square','aria-label="Zoom out"')+
        btn('fit','Fit')+btn('plus','','plus','square','aria-label="Zoom in"')+btn('dropPlan','Remove plan'):''}
      ${btn('import','Import plan','image')}</div></div>
      ${plan()?`<div class="viewport"><div id="drawing" style="width:${zoom*100}%">
        <img draggable="false" src="${esc(plan().image)}" alt="${esc(plan().name)}">
        ${doc.measurements.filter(m=>m.plan_id===planId).map(m=>btn('pin:'+m.id,m.id,'','pin '+(assess(m,doc.limits).weak.length?'warn':''),
          `style="left:${m.x*100}%;top:${m.y*100}%" title="${esc(m.room)} · Shift-click to repeat"`)).join('')}
      </div></div><div class="legend">Click to sample · Select a pin to inspect · Shift-click to repeat · Right-drag to pan</div>`:
        empty(`Add a ${prefs.pdfImportLimit?'PNG or JPEG':'PDF page, PNG or JPEG'} to place numbered pins. You can also capture by room alone.`)}
    </section>
    <section class="panel list"><div class="split listhead"><h2>Measurements <span>${doc.measurements.length}</span></h2>
    <div class="row">${btn('export:csv','CSV','export')}${btn('export:xlsx','Excel','export')}</div></div>
    ${doc.measurements.length?`<div class="scroll"><table><thead><tr><th>#</th><th>Room</th><th>Local time</th><th>SSID</th><th>Avg RSSI</th><th>Avg SNR</th><th>MCS mode</th><th>Avg Tx PHY</th><th>AP changes</th><th>Down / up</th><th></th></tr></thead>
      <tbody>${[...doc.measurements].reverse().map(m=>{
        const stats=assess(m,doc.limits), t=m.tests.at(-1)
        return `<tr data-action="pin:${m.id}"><td>${m.id}</td><td><button class="cell">${esc(m.room)}</button></td>
        <td>${dateTime(m.time)}</td><td>${fmt(m.samples.at(-1).ssid)}</td><td>${fmt(stats.rssi,' dBm')}</td>
        <td>${fmt(stats.snr,' dB')}</td><td>${fmt(mode(m.samples,'mcs'))}</td><td>${fmt(mean(m.samples,'tx_rate'),' Mbps')}</td>
        <td>${fmt(stats.changes)}</td><td>${t?fmt(t.download)+' / '+fmt(t.upload)+' Mbps':'–'}</td><td>${icon('right')}</td></tr>`
      }).join('')}</tbody></table></div>`:empty('Your first completed sample will appear here.')}
      <div class="legend">CSV and Excel include network identifiers and raw readings. Check before sharing.</div>
    </section>`
}
// Redrawing the page rebuilds the plan, so remember where it was scrolled to.
let planView={}
function enablePan() {
  const viewport=$('.viewport')
  if (!viewport) return
  const kept=planView
  let shown=false
  const image=$('#drawing img')
  const remember=()=>{planView={id:planId,zoom,left:viewport.scrollLeft,top:viewport.scrollTop}}
  const gestures=walkMode && Walk.bind(viewport,image)
  const fit=()=>{
    if (!image.naturalWidth || !image.naturalHeight || !image.isConnected) return
    // Fit both very tall and very wide plans before applying the zoom factor.
    const width=Math.min(viewport.clientWidth, window.innerHeight*.48*image.naturalWidth/image.naturalHeight)
    image.parentElement.style.width=width*zoom+'px'
    if (gestures) gestures.fit()
    if (!shown && kept.id===planId) viewport.scrollTo(kept.left*zoom/kept.zoom,kept.top*zoom/kept.zoom)
    shown=true
    remember()
  }
  viewport.onscroll=()=>{if (shown) remember();if (gestures) gestures.cancel()}
  image.onload=fit
  viewport.fit=fit
  if (image.complete) fit()
  viewport.oncontextmenu=e=>e.preventDefault()
  if (gestures) return
  viewport.onpointerdown=e=>{
    if (e.button!==2) return
    viewport.setPointerCapture(e.pointerId)
    viewport.onpointermove=event=>viewport.scrollBy(-event.movementX,-event.movementY)
  }
  viewport.onlostpointercapture=()=>viewport.onpointermove=null
}
function connectionDetails() {
  if (prefs.training && !isDemo()) return alertBox(trainingNotice)
  if (isDemo() && !recent()?.link) return alertBox(demoNotice)
  const live = link.status==='connected'
  return `<div class="split"><div><h2>${icon('wifi',19)} ${live?esc(link.ssid||'Associated AP'):link.status==='disconnected'?'Disconnected':'Waiting for Wi-Fi'}</h2>
    <div class="sub">${live?`${fmt(link.bssid)} <em>·</em> ${fmt(link.band,' GHz')} <em>·</em> Ch ${fmt(link.channel)} <em>·</em> ${fmt(link.width,' MHz')}`:esc(link.status)}</div></div>
    <div class="row">${isDemo()?'':btn('refresh','Refresh','sync')}${btn('link','Connection details','info')}</div></div>
    ${apAt(link,link.time??(isDemo()?recent()?.time:null))}
    ${link.message?alertBox(link.message)+btn('permission','Wi-Fi permissions','gear','text'):''}
    <div class="metrics">${[['Signal',link.rssi,'dBm'],['SNR',link.snr,'dB'],['Noise',link.noise,'dBm'],['Tx PHY',link.tx_rate,'Mbps'],['MCS',link.mcs,''],['Streams',link.nss,'']].map(([k,v,u])=>
      `<div><small>${k}</small><strong>${fmt(v)} <small>${u}</small></strong></div>`).join('')}</div>`
}
function connectionModal() {
  modal('Connection details', facts([['SSID',link.ssid],['BSSID',link.bssid],['Interface',link.interface],['IPv4',link.ipv4],
    ['PHY',link.phy],['Security',link.security],['Channel',link.channel],['Country',link.country],
    ['Tx PHY (Mbps)',link.tx_rate],['Rx PHY (Mbps)',link.rx_rate],['Traffic Rx (Mbps)',link.traffic_rx],['Traffic Tx (Mbps)',link.traffic_tx]])+
    alertBox('PHY rates are negotiated link speeds. Traffic rates use adapter counters. MCS and streams are best effort during a timed capture.')+
    apAt(link,link.time??(isDemo()?recent()?.time:null))+raw(link),'',true)
}
function prepareSample(point={}) {
  if (working || walkSession) return
  if (requestingPermission) return toast('Wait for the Wi-Fi access request to finish.')
  if (prefs.training && !isDemo()) return toast(trainingNotice)
  if (isDemo() && !recent()?.link) return toast(demoNotice)
  const m = point.id?point:null
  const pos = {plan_id:point.plan_id??null,x:point.x??null,y:point.y??null}
  modal('Capture sample',`<p>Stay at this position for ${duration} seconds.${isDemo()?' This will generate a simulated reading.':''}</p>
    <label>Room or location<input id="room" value="${esc(m?.room||'')}" placeholder="e.g. Boardroom, door" maxlength="120"></label>
    <label>Field notes<textarea id="note" placeholder="Optional observations"></textarea></label>`,
    btn('close','Cancel')+btn('begin','Start capture','scan','primary'))
  $('[data-action=begin]').onclick=()=>capture(pos)
}
async function readLink(sampling=false) {
  if (prefs.training && !isDemo()) throw Error(trainingNotice)
  if (!isDemo()) return api().connection(sampling)
  const base=recent()?.link
  if (!base) return {status:'unavailable'}
  if (base.status!=='connected') return {...base,time:clock()}
  const rssi=-48+Math.round(3*Math.cos(Date.now()/1250))
  return {...base,rssi,snr:Number.isFinite(base.noise)?rssi-base.noise:null,time:clock()}
}
async function refresh(answered=false) {
  // Walk has no connection panel, so there it only needs to replace an old permission message.
  const held=()=>working || (answered?walkSession:walkMode)
  if (held() || polling || refreshing || requestingPermission) return
  const current=generation
  polling=true
  try {
    const latest=await readLink()
    if (current!==generation || held()) return
    link=latest
    const section=$('#link')
    if (section) {
      // This runs every two seconds, so put keyboard focus back on the same button.
      const focus=section.contains(document.activeElement)?document.activeElement.dataset.action:''
      section.innerHTML=connectionDetails()
      if (focus) section.querySelector(`[data-action="${focus}"]`)?.focus({preventScroll:true})
    }
  } finally {polling=false}
}
async function capture(point) {
  const room=$('#room').value.trim(),note=$('#note').value.trim()
  if (!room) {$('#room').focus();return}
  const samples=[]
  busy('Capturing '+room,'Hold position while Beacon reads the associated radio.')
  // A scan or reading already under way holds the radio. Start the clock once it's free.
  while ((refreshing || polling) && !cancelled) {
    $('#message').textContent='Waiting for the current radio reading to finish…'
    await wait(50)
  }
  const start=performance.now(), span=duration*1000, time=clock()
  const tick=setInterval(()=>{
    const elapsed=performance.now()-start
    $('progress').value=Math.min(elapsed/span,1)
    $('#message').textContent=`${Math.max(Math.ceil((span-elapsed)/1000),0)} s left · ${samples.length} readings · ${samples.at(-1)?.rssi??'–'} dBm`
  },125)
  try {
    while (performance.now()-start<span && !cancelled) {
      const target=performance.now()+1000
      const sample=await readLink(true)
      samples.push(sample)
      link=sample
      await wait(Math.max(0,Math.min(target,start+span)-performance.now()))
    }
    if (cancelled) return
    if (!samples.some(s=>s.status==='connected')) throw Error(link.message||'No associated radio observed. No measurement saved.')
    const id=1+Math.max(0,...doc.measurements.map(m=>m.id))
    doc.measurements.push({id,room,note,samples,time,duration,tests:[],...point})
    changed()
    toast('Captured #'+id+' · '+room)
  } catch(e) {toast(e.message)}
  finally {clearInterval(tick);endBusy();draw()}
}
function keepFieldNote(autoSave=true) {
  const field=dlg.open && $('#fieldnote')
  const pin=field && measure(field.dataset.pin)
  if (pin && pin.note!==field.value) {
    pin.note=field.value
    changed(autoSave)
  }
}
function pinDetails(m) {
  const stats=assess(m,doc.limits)
  const samples=m.samples, last=samples.at(-1)
  const rates=m.tests.map((t,i)=>`<p>${i+1}. ${esc(t.provider)} · ${dateTime(t.end,true)} · ${fmt(t.download)} ↓ / ${fmt(t.upload)} ↑ Mbps · ${t.provider==='iPerf3'?'Loaded ICMP':'HTTP'} ${fmt(t.latency,' ms')}${esc(testNotes(t))}</p>`).join('')
  const {iperf,...sample}=m
  modal('#'+m.id+' · '+m.room,`<p>${dateTime(m.time,true)} · ${fmt(m.duration,' s')} · ${samples.length} samples · ${fmt(last.ssid)} · ${fmt(last.bssid)}</p>`+
    facts([['Avg RSSI',fmt(stats.rssi,' dBm')],['Avg SNR',fmt(stats.snr,' dB')],['Avg Tx PHY',fmt(mean(samples,'tx_rate'),' Mbps')],
      ['AP changes',stats.changes],['MCS mode',mode(samples,'mcs')],['MCS readings',samples.filter(s=>s.mcs!=null).length+' / '+samples.length],
      ['Streams',mode(samples,'nss')],['Width',fmt(last.width,' MHz')]])+
    apAt(last,last.time||m.time)+
    `<label>Field notes<textarea id="fieldnote" data-pin="${m.id}"></textarea></label>
    <h3>Test path at this pin</h3>
    ${desktop&&!prefs.training&&!isDemo()?`<div class="lab"><div class="row">
      ${btn('speed:'+m.id,'Quick · OpenSpeedTest','scan')}
      ${btn('pathPin:'+m.id,iperf?.length?'Repeat iPerf3':'Standard iPerf3','scan')}
      ${btn('pathFlowPin:'+m.id,'Flow · Managed or external','lab')}</div></div>`:'<p>Simulated example. Live path testing is off.</p>'}
    <h3>Throughput history</h3>${rates||'<p>No completed local tests.</p>'}
    ${pathPinHistory(m)}${raw(sample,'Sample trace and test data')}`,btn('repeat:'+m.id,'Repeat sample','sync')+btn('note:'+m.id,'Save note','save','primary'),true)
  // HTML parsing would drop a leading newline in textarea content.
  $('#fieldnote').value=m.note??''
}
let quickPending
function speedPrompt(m,run=null) {
  quickPending=null
  const tests=m?.tests||run?.quick||[]
  const target=tests.slice().reverse().find(t=>t.provider==='OpenSpeedTest')?.target
  modal(m?'Quick test at #'+m.id:'Quick test · '+run.config.scenario.name,
    alertBox('Use the original position. Verify the wired OpenSpeedTest server and your permission to test it.')+
    `<label>OpenSpeedTest server<input id="target" type="url" placeholder="http://192.168.1.20:3000" value="${esc(target)}"></label>
    <p>One HTTP stream. Latency is the median HTTP round trip.</p>`,
    btn(m?'pin:'+m.id:'pathRun:'+run.id,'Back')+btn(m?'test:'+m.id:'pathQuickReview:'+run.id,'Review path','scan','primary'))
}
async function speedReview(m,run=null) {
  const target=$('#target').value.trim()
  if (!target) return $('#target').focus()
  const expected=m?.samples.at(-1).bssid||''
  const route=await checking('Reviewing local route','No HTTP requests yet.',()=>api().speed_review(target,expected))
  quickPending={target,m,run,route,generation}
  modal('Review OpenSpeedTest',`<p>Beacon · This laptop · ${m?'Pin #'+m.id+' · '+esc(m.room):'Lab attempt '+esc(run.id)}</p>
    <p>Single HTTP stream. Six latency checks then download and upload at full load, up to 128 MiB or about 5 s per direction. No omitted warm-up.</p>
    ${ipRoute(target,route)}${pathCheck(route,expected)}
    <label class="check"><input type="checkbox" id="quick-authorise">I authorise this test against the displayed server.</label>`,
    btn('close','Cancel')+btn('pathStart','Start test','scan','primary'),true)
}
async function speed() {
  if (!quickPending || quickPending.generation!==generation || !$('#quick-authorise')?.checked)
    throw Error('Review the route and authorise this test first.')
  if (refreshing) throw Error('Wait for the current scan to finish.')
  const {m,run,target,route}=quickPending, previous=interval
  quickPending=null
  setIntervalSeconds(0)
  busy('Measuring throughput','OpenSpeedTest · '+target)
  try {
    const result=await api().speed(target)
    if (result && !cancelled) {
      const tests=m?m.tests:(run.quick??=[])
      tests.push({...result,route,id:labId()})
      changed()
    }
  } finally {
    setIntervalSeconds(previous)
    endBusy()
    draw()
    if (m) pinDetails(m)
  }
}
// Leave room for readings under the 96 MiB file limit. Every save writes the whole survey.
const planLimit=88*1024*1024
function planPins(id) {
  return doc.measurements.filter(m=>m.plan_id===id)
}
function removePlanDialog() {
  if (doc.walks?.some(w=>w.plan_id===planId))
    return toast('A recorded walk needs this floor plan. Keep it with the survey or start a new survey.')
  const pins=planPins(planId).length
  const pairs=(doc.attenuation?.profiles||[]).flatMap(p=>p.pairs).filter(x=>[x.pointA,x.pointB].some(p=>p?.planId===planId)).length
  modal('Remove '+plan().name,`<p>${pins?`${pins} ${pins===1?'measurement keeps its':'measurements keep their'} readings and room name but ${pins===1?'loses its':'lose their'} place on this plan.`:
    pairs?'':'No measurements are placed on this plan.'}
    ${pairs?`${pairs} attenuation ${pairs===1?'pair keeps its':'pairs keep their'} readings but can no longer show this plan.`:''}
    You can import the drawing again, but Beacon won't put the pins back.</p>`,
    btn('close','Cancel')+btn('dropPlanNow','Remove plan','','primary'))
}
function removePlan() {
  if (walkSession || doc.walks?.some(w=>w.plan_id===planId)) return
  for (const m of planPins(planId)) m.plan_id=m.x=m.y=null
  doc.plans=doc.plans.filter(p=>p.id!==planId)
  planId=doc.plans[0]?.id
  zoom=1
  dlg.close()
  changed()
  draw()
}
async function importPlan() {
  const pageNo=Number($('#pdfpage')?.value ?? 1)
  const name=$('#planname').value.trim()
  busy('Importing plan','Rendering the drawing locally…',false)
  try {
    const image=await api().import_plan(pageNo)
    if (!image) return
    const added={...image,id:String(Date.now()),name:name||image.name}
    if (new Blob([JSON.stringify(doc),JSON.stringify(added)]).size>planLimit)
      throw Error('This plan would leave no room for more readings in the survey file. Remove another plan, or start a new survey for this one.')
    planId=added.id
    doc.plans.push(added)
    if (walkMode) Walk.select()
    zoom=1
    changed()
  } finally {endBusy();draw()}
}
