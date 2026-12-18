function surveyPage() {
  const options = doc.plans.map(p=>[p.id,p.name])
  return heading('Site survey', 'Stand at the measurement point, then capture a sample or click the floor plan.',
    select('duration',[5,10,15,30].map(v=>[v,v+' seconds']),duration,'Sampling window')+btn('capture','Capture sample','pin','primary'))+
    `<section class="panel link" id="link">${connectionDetails()}</section>
    <section class="panel plan">
      <div class="split listhead"><h2>Floor plan</h2><div class="row">
      ${plan()?select('floor',options,planId,'Select floor')+btn('minus','','minus','square','aria-label="Zoom out"')+
        btn('fit','Fit')+btn('plus','','plus','square','aria-label="Zoom in"'):''}
      ${btn('import','Import plan','image')}</div></div>
      ${plan()?`<div class="viewport"><div id="drawing" style="width:${zoom*100}%">
        <img draggable="false" src="${esc(plan().image)}" alt="${esc(plan().name)}">
        ${doc.measurements.filter(m=>m.plan_id===planId).map(m=>btn('pin:'+m.id,m.id,'','pin '+(assess(m,doc.limits).weak.length?'warn':''),
          `style="left:${m.x*100}%;top:${m.y*100}%" title="${esc(m.room)} · Shift-click to repeat"`)).join('')}
      </div></div><div class="legend">Click to sample · Select a pin to inspect · Shift-click to repeat · Right-drag to pan</div>`:
        empty('Add a PDF page, PNG or JPEG to place numbered pins. You can also capture by room alone.')}
    </section>
    <section class="panel list"><div class="split listhead"><h2>Measurements <span>${doc.measurements.length}</span></h2>
    <div class="row">${btn('export:csv','CSV','export')}${btn('export:xlsx','Excel','export')}</div></div>
    ${doc.measurements.length?`<div class="scroll"><table><thead><tr><th>#</th><th>Room</th><th>Time</th><th>SSID</th><th>Avg RSSI</th><th>Avg SNR</th><th>MCS mode</th><th>Avg Tx</th><th>AP changes</th><th>Down / up</th><th></th></tr></thead>
      <tbody>${[...doc.measurements].reverse().map(m=>{
        const stats=assess(m,doc.limits), t=m.tests.at(-1)
        return `<tr data-action="pin:${m.id}"><td>${m.id}</td><td><button class="cell">${esc(m.room)}</button></td>
        <td>${dateTime(m.time)}</td><td>${fmt(m.samples.at(-1).ssid)}</td><td>${fmt(stats.rssi,' dBm')}</td>
        <td>${fmt(stats.snr,' dB')}</td><td>${fmt(mode(m.samples,'mcs'))}</td><td>${fmt(mean(m.samples,'tx_rate'),' Mbps')}</td>
        <td>${fmt(stats.changes)}</td><td>${t?fmt(t.download)+' / '+fmt(t.upload)+' Mbps':'–'}</td><td>${icon('right')}</td></tr>`
      }).join('')}</tbody></table></div>`:empty('Your first completed sample will appear here.')}
    </section>`
}
function enablePan() {
  const viewport=$('.viewport')
  if (!viewport) return
  const image=$('#drawing img')
  const fit=()=>{
    if (!image.naturalWidth || !image.naturalHeight || !image.isConnected) return
    // Fit both very tall and very wide plans before applying the zoom factor.
    const width=Math.min(viewport.clientWidth, window.innerHeight*.48*image.naturalWidth/image.naturalHeight)
    image.parentElement.style.width=width*zoom+'px'
  }
  image.onload=fit
  viewport.fit=fit
  if (image.complete) fit()
  viewport.oncontextmenu=e=>e.preventDefault()
  viewport.onpointerdown=e=>{
    if (e.button!==2) return
    viewport.setPointerCapture(e.pointerId)
    viewport.onpointermove=event=>viewport.scrollBy(-event.movementX,-event.movementY)
  }
  viewport.onlostpointercapture=()=>viewport.onpointermove=null
}
function connectionDetails() {
  const live = link.status==='connected'
  return `<div class="split"><div><h2>${icon('wifi',19)} ${live?esc(link.ssid||'Associated AP'):link.status==='disconnected'?'Disconnected':'Waiting for Wi-Fi'}</h2>
    <div class="sub">${live?`${fmt(link.bssid)} <em>·</em> ${fmt(link.band,' GHz')} <em>·</em> Ch ${fmt(link.channel)} <em>·</em> ${fmt(link.width,' MHz')}`:esc(link.status)}</div></div>
    <div class="row">${isDemo()?'':btn('refresh','Refresh','sync')}${btn('link','Connection details','info')}</div></div>
    ${link.message?alertBox(link.message)+btn('permission','Wi-Fi permissions','gear','text'):''}
    <div class="metrics">${[['Signal',link.rssi,'dBm'],['SNR',link.snr,'dB'],['Noise',link.noise,'dBm'],['Tx PHY',link.tx_rate,'Mbps'],['MCS',link.mcs,''],['Streams',link.nss,'']].map(([k,v,u])=>
      `<div><small>${k}</small><strong>${fmt(v)} <small>${u}</small></strong></div>`).join('')}</div>`
}
function connectionModal() {
  modal('Connection details', facts([['SSID',link.ssid],['BSSID',link.bssid],['Interface',link.interface],['IPv4',link.ipv4],
    ['PHY',link.phy],['Security',link.security],['Channel',link.channel],['Country',link.country],
    ['Tx PHY (Mbps)',link.tx_rate],['Rx PHY (Mbps)',link.rx_rate],['Traffic Rx (Mbps)',link.traffic_rx],['Traffic Tx (Mbps)',link.traffic_tx]])+
    alertBox('PHY rates are negotiated link speeds. Traffic rates use adapter counters. MCS and streams are best effort during a timed capture.')+
    raw(link),'',true)
}
function prepareSample(point={}) {
  if (working) return
  const m = point.id?point:null
  const pos = {plan_id:point.plan_id??null,x:point.x??null,y:point.y??null}
  modal('Capture sample',`<p>Stay at this position for ${duration} seconds.${isDemo()?' This will generate a simulated reading.':''}</p>
    <label>Room or location<input id="room" value="${esc(m?.room||'')}" placeholder="e.g. Boardroom, door" maxlength="120"></label>
    <label>Field notes<textarea id="note" placeholder="Optional observations"></textarea></label>`,
    btn('close','Cancel')+btn('begin','Start capture','scan','primary'))
  $('[data-action=begin]').onclick=()=>capture(pos)
}
async function readLink(sampling=false) {
  if (!isDemo()) return api().connection(sampling)
  const base=recent().link
  const rssi=-48+Math.round(3*Math.cos(Date.now()/1250))
  return {...base,rssi,snr:rssi-base.noise,time:clock()}
}
async function refresh() {
  if (working || polling) return
  const current=generation
  polling=true
  try {
    const latest=await readLink()
    if (current!==generation || working) return
    link=latest
    if ($('#link')) $('#link').innerHTML=connectionDetails()
  } finally {polling=false}
}
async function capture(point) {
  const room=$('#room').value.trim(),note=$('#note').value.trim()
  if (!room) {$('#room').focus();return}
  const samples=[], time=clock()
  busy('Capturing '+room,'Hold position while Beacon reads the associated radio.')
  const start=performance.now(), span=duration*1000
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
function pinDetails(m) {
  const stats=assess(m,doc.limits)
  const samples=m.samples, last=samples.at(-1)
  const rates=m.tests.map((t,i)=>`<p>${i+1}. ${esc(t.provider)} · ${dateTime(t.end,true)} · ${fmt(t.download)} ↓ / ${fmt(t.upload)} ↑ Mbps · ${fmt(t.latency)} ms${t.changed?' · Link changed':''}</p>`).join('')
  modal('#'+m.id+' · '+m.room,`<p>${dateTime(m.time,true)} · ${fmt(m.duration,' s')} · ${samples.length} samples · ${fmt(last.ssid)} · ${fmt(last.bssid)}</p>`+
    facts([['Avg RSSI',fmt(stats.rssi,' dBm')],['Avg SNR',fmt(stats.snr,' dB')],['Avg Tx PHY',fmt(mean(samples,'tx_rate'),' Mbps')],
      ['AP changes',stats.changes],['MCS mode',mode(samples,'mcs')],['MCS readings',samples.filter(s=>s.mcs!=null).length+' / '+samples.length],
      ['Streams',mode(samples,'nss')],['Width',fmt(last.width,' MHz')]])+
    `<label>Field notes<textarea id="fieldnote">${esc(m.note)}</textarea></label>
    <h3>Throughput history</h3>${rates||'<p>No throughput tests recorded.</p>'}
    ${raw(m,'Sample trace and test data')}`,btn('repeat:'+m.id,'Repeat','sync')+btn('speed:'+m.id,'Speed test','scan')+btn('note:'+m.id,'Save note','save','primary'),true)
}
function speedPrompt(m) {
  modal('Speed test at #'+m.id,
    alertBox('Run this at the original position. Beacon sends up to 128 MiB each way using the current route, which may include Ethernet or VPN. Only use a server you are authorised to test.')+
    `<label>OpenSpeedTest server<input id="target" type="url" placeholder="http://192.168.1.20:3000" value="${esc(m.tests.at(-1)?.target||'')}"></label>
    <p>Single HTTP stream. No overhead adjustment. Latency is the median HTTP round trip.</p>`,
    btn('pin:'+m.id,'Back')+btn('test:'+m.id,'Start test','scan','primary'))
}
async function speed(m) {
  const target=$('#target').value.trim()
  if (!target) return $('#target').focus()
  busy('Measuring throughput','Running against '+target)
  try {
    const result=await api().speed(target)
    if (result && !cancelled) {m.tests.push(result);changed()}
  } finally {endBusy();draw();pinDetails(m)}
}
async function importPlan() {
  const pageNo=Number($('#pdfpage').value)
  const name=$('#planname').value.trim()
  busy('Importing plan','Rendering the drawing locally…',false)
  try {
    const image=await api().import_plan(pageNo)
    if (!image) return
    planId=String(Date.now())
    doc.plans.push({...image,id:planId,name:name||image.name})
    zoom=1
    changed()
  } finally {endBusy();draw()}
}
