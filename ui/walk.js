// The Survey plan owns the viewport. Only its transparent overlay and readout
// change as evidence arrives, so a slow radio or autosave cannot move a tap.
const Walk=(()=>{
  let current,view,selected,correcting,heartbeat,lastSave,pending=0,metric='rssi'
  const walks=()=>doc.walks||[]
  const seconds=ms=>(ms/1000).toFixed(3).replace(/\.?0+$/,'')+' s'
  function reset() {
    clearInterval(heartbeat)
    walkMode=false
    walkSession=current=view=selected=correcting=null
  }
  function selectWalk(walk) {
    current=walk||walks().filter(w=>w.plan_id===planId).at(-1)
    view=current?WalkModel.derive(current):null
    selected=view?.samples[0]||view?.taps[0]||view?.events[0]
    correcting=null
  }
  function title(w) {
    const end=w.finish?.reason
    return '#'+(walks().indexOf(w)+1)+' · '+dateTime(w.segments[0].start.time,true)+
      (!end?' · Interrupted':end==='limit'?' · Limit reached':'')
  }
  function legend() {
    const target=doc.limits[metric],unit=metric==='rssi'?' dBm':' dB'
    return `<div class="legend walk-key">
      <span><i class="above"></i> ≥ ${target}${unit}</span><span><i class="below"></i> &lt; ${target}${unit}</span>
      <span><i></i> Unreported</span><span>■ Tap</span><span>○ Estimated</span>
      <span>× Disconnected</span><span>‖ Data gap</span><span>◆ AP change</span><span>▲ Marked dropout</span>
    </div>`
  }
  function pageHTML(modes) {
    const active=!!walkSession
    const start=plan() && !active?btn('walk:start','Start walk','survey','primary'):''
    const headingHTML=heading('Site survey','Tap at every turn. Estimates assume constant speed in a straight line between taps.',modes+start)
    if (!plan()) return headingHTML+empty('Choose a floor plan to record a walk.',btn('import','Import plan','image'))
    const choices=walks().map((w,i)=>[i,w]).filter(([,w])=>w.plan_id===planId).map(([i,w])=>[i,title(w)])
    const picker=!active && choices.length?select('walk-choice',choices,walks().indexOf(current),'Review walk'):''
    return headingHTML+`
      ${active?'<div class="walk-live"><div id="walk-status"></div><div class="row" id="walk-actions"></div></div>':''}
      <section class="panel plan walking">
        <div class="split listhead"><div class="row">
          ${active?'<h2>'+esc(plan().name)+'</h2>':select('floor',doc.plans.map(p=>[p.id,p.name]),planId,'Select floor')+btn('import','Import plan','image')}
          ${picker}</div>
          <div class="row">${select('walk-metric',[['rssi','RSSI'],['snr','SNR']],metric,'Route colour')}
          ${btn('minus','','minus','square','aria-label="Zoom out"')+btn('fit','Fit')+btn('plus','','plus','square','aria-label="Zoom in"')}</div>
        </div>
        <div class="viewport"><div id="drawing" style="width:${zoom*100}%">
          <img draggable="false" src="${esc(plan().image)}" alt="${esc(plan().name)}">
          <canvas id="walk-route" aria-hidden="true"></canvas>
        </div></div>
        ${legend()}
        ${!active && current?'<div id="walk-readout"></div>':''}
        <div class="walk-help">Drag to pan · ${active?'Only taps confirm your position. Readings after the last tap wait for another position.':
          'Choose Start walk to record. Select a point or use the timeline to inspect a walk.'}</div>
      </section>${!active && current?review():''}`
  }
  function actions() {
    const c=walkSession
    if (!c) return
    const box=$('#walk-actions')
    if (box.dataset.state===c.state) return
    box.dataset.state=c.state
    const finish=btn('walk:finish','Finish','check','primary')
    box.innerHTML=c.state==='armed'?btn('walk:finish','Cancel'):
      c.state==='paused'?btn('walk:resume','Resume')+finish:
      c.state==='resuming'?finish:
      c.state==='final'?btn('walk:continue','Keep recording')+btn('walk:tail','Finish unplaced','check','primary'):
      btn('walk:pause','Pause')+btn('walk:undo','Undo last position')+btn('walk:mark','Mark dropout')+finish
  }
  function status() {
    const c=walkSession,el=$('#walk-status')
    if (!c || !el) return
    const part=c.part,last=part?.readings.at(-1),r=last?.radio
    const state={armed:'Tap your starting position',recording:'Recording',
      paused:part?.end?.reason==='gap'?'Auto-paused · sampling interrupted':'Paused',
      resuming:'Tap a fresh starting position',final:'Recording · tap your final position or leave the tail unplaced'}[c.state]
    const stale=c.running && c.elapsed-(last||part.start).ms>WalkModel.gapMs
    const signal=stale?'No recent data':!r?'Waiting for link':r.status!=='connected'?esc(r.status):
      r.rssi==null?'RSSI unavailable':fmt(r.rssi,' dBm')
    const elapsed=Math.floor(c.elapsed/1000)
    const remaining=Math.min(c.limit.readings-c.counts.readings,Math.floor((c.limit.ms-c.elapsed)/1000))
    const warning=remaining<60 || c.space<262144 || c.limit.marks-c.counts.marks<10?' · Near limit, finish soon':''
    const info=r?.message||r?.link_warning
    const html=`<strong>${isDemo()?'SIMULATED · ':''}${state}</strong> · ${Math.floor(elapsed/60)}:${String(elapsed%60).padStart(2,'0')} · ${c.samples} sample${c.samples===1?'':'s'} · ${signal}${pending?' · '+pending+' pending':''}${warning}
      ${info?'<small title="'+esc(info)+'">'+esc(info)+'</small>':''}`
    if (el.innerHTML!==html) el.innerHTML=html
  }
  async function start() {
    if (walkSession || !plan() || !walkMode) return
    if (requestingPermission) return toast('Wait for the Wi-Fi access request to finish.')
    if (!isDemo() && !liveTools()) return toast(trainingNotice)
    if (isDemo() && !WalkModel.validRadio(recent()?.link)) return toast(demoNotice)
    busy('Preparing walk','Checking space for readings in this survey…',false)
    try {
      const bytes=desktop?await api().workspace_size(doc):new Blob([JSON.stringify(doc)]).size
      const session=new WalkCapture({plan:planId,simulated:isDemo(),walks:walks(),bytes,
        ready:()=>!polling && !refreshing && !working,
        read:async()=>{
          polling=true
          try {return await readLink(false)}
          finally {polling=false}
        },
        update:what=>update(session,what)})
      walkSession=session
      header()
      current=session.walk
      view=selected=correcting=null
      lastSave=0
      pending=0
      heartbeat=setInterval(()=>session.tick(),100)
    } finally {endBusy()}
    draw()
  }
  async function checkpoint(c) {
    // Coalesce evidence while a write or Save As is pending. Snapshot only
    // once the destination is settled, including any intervening pause.
    if (c.checkpointWaiting) return
    c.checkpointWaiting=true
    const owner=generation
    let tail
    do {
      tail=saveQueue
      await tail
    } while (owner===generation && tail!==saveQueue)
    c.checkpointWaiting=false
    if (owner!==generation || !saved || !dirty || saveConflict) return
    if (walkSession!==c) {
      // Only a first Save As can leave Finish without a queued snapshot.
      // Arming another walk doesn't change the document until its first tap.
      if (c.unsavedFinish===revision && !walkSession?.part) save()
      return
    }
    lastSave=c.elapsed
    save()
  }
  function update(c,what) {
    if (walkSession!==c) return
    const ended=what==='done'
    if (c.part && !doc.walks?.includes(c.walk)) (doc.walks??=[]).push(c.walk)
    if (ended) {
      clearInterval(heartbeat)
      walkSession=null
      selectWalk(c.part?c.walk:null)
      if (c.part) {
        changed()
        if (!saved) {
          c.unsavedFinish=revision
          checkpoint(c)
        }
        toast(c.walk.finish.reason==='limit'?'Walk ended safely at the capture limit. Save and start another survey.':
          'Walk finished. '+(saved?'Check the save status before closing.':'Save the survey to keep it.'))
      }
      draw()
      return
    }
    if (what==='pause' || what==='evidence') {
      revision++
      if (!dirty) {dirty=true;header()}
      if (what==='pause' || (saved && !saveConflict && c.elapsed-lastSave>=15000)) checkpoint(c)
      view=WalkModel.derive(c.walk,true)
      pending=view.samples.filter(e=>e.placement==='Pending').length
      paint()
    }
    actions()
    status()
  }
  async function action(arg) {
    const c=walkSession
    if (c) {
      switch (arg) {
        case 'pause': return c.pause()
        case 'resume': return c.resume()
        case 'finish': return c.finish()
        case 'tail': if (c.state==='final' && c.advance()) c.stop();return
        case 'continue': if (c.state==='final') {c.state='recording';actions();status()} return
        case 'undo': return c.undo()
        case 'mark': c.dropout();if (c.running) toast('Dropout marked at '+seconds(c.elapsed));return
        default: return toast('Finish this walk before changing modes.')
      }
    }
    switch (arg) {
      case 'stationary': reset();draw();if (liveTools()) pollSurvey();return
      case 'mode': walkMode=true;selectWalk();draw();return
      case 'start': return start()
      case 'earlier': return choose(view.events.indexOf(selected)-1)
      case 'later': return choose(view.events.indexOf(selected)+1)
      case 'correct':
        if (selected?.kind==='Tap') correcting=correcting?null:selected
        inspect()
        if (correcting) toast('Tap the corrected position. The time stays the same.')
        return
      case 'csv': return WalkReport.exportCSV()
    }
  }
  // Keep the displaced symbols selectable at their painted coordinates.
  function marker(e) {
    if (e.change) return ['◆','#5341cf',17,-12]
    if (e.kind==='Reading' && e.row.radio.status==='disconnected') return ['×','#8e2664',0,14]
    if (e.kind==='Marked dropout') return ['▲','#942a33',-17,12]
  }
  function position(x,y,w,h) {
    if (walkSession) return walkSession.tap(x,y)
    if (correcting) {
      const row=correcting.row
      Object.assign(row,{x,y})
      selectWalk(current)
      selected=view.events.find(e=>e.row===row)
      changed()
      inspect()
      return
    }
    if (!view) return
    let best,distance=16
    for (const event of view.events) if (event.pos) {
      const dx=(event.pos.x-x)*w,dy=(event.pos.y-y)*h,m=marker(event)
      const d=Math.min(Math.hypot(dx,dy),m?Math.hypot(dx+m[2],dy+m[3]):Infinity)
      if (d<distance) {best=event;distance=d}
    }
    if (best) choose(view.events.indexOf(best))
  }
  function bind(v,img) {
    let down=null
    function cancel() {if (down) down.moved=true}
    v.onpointerdown=e=>{
      if (e.isPrimary===false || down) {cancel();return}
      if (![0,2].includes(e.button) || e.target!==img) return
      down={id:e.pointerId,x:e.clientX,y:e.clientY,left:v.scrollLeft,top:v.scrollTop,
        rect:img.getBoundingClientRect(),moved:e.button!==0}
      if (e.isTrusted) v.setPointerCapture(e.pointerId)
    }
    v.onpointermove=e=>{
      if (down?.id!==e.pointerId) return
      const dx=e.clientX-down.x,dy=e.clientY-down.y
      if (Math.hypot(dx,dy)>6) cancel()
      if (down.moved && e.pointerType!=='touch') v.scrollTo(down.left-dx,down.top-dy)
    }
    v.onpointercancel=v.onlostpointercapture=e=>{if (down?.id===e.pointerId) down=null}
    v.onwheel=cancel
    v.onpointerup=e=>{
      if (down?.id!==e.pointerId) return
      const d=down
      down=null
      const r=img.getBoundingClientRect()
      if (d.moved || e.button!==0 || Math.hypot(e.clientX-d.x,e.clientY-d.y)>6 ||
          ['width','height','left','top'].some(k=>r[k]!==d.rect[k]) || !r.width || !r.height) return
      const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height
      if (x>=0 && x<=1 && y>=0 && y<=1) position(x,y,r.width,r.height)
    }
    $('#walk-metric').onchange=e=>{
      metric=e.target.value
      $('.walk-key').outerHTML=legend()
      paint()
    }
    if ($('#walk-choice')) $('#walk-choice').onchange=e=>{selectWalk(walks()[+e.target.value]);draw()}
    if ($('#walk-seek')) {
      $('#walk-seek').oninput=e=>choose(+e.target.value)
      inspect()
    }
    actions()
    status()
    return {cancel,fit(){cancel();paint()}}
  }
  function review() {
    const unplaced=view.samples.filter(e=>!e.pos).length
    const marks=view.events.filter(e=>e.kind==='Marked dropout').length
    const count=(n,label)=>n+' '+label+(n===1?'':'s')
    return `<section class="panel content walk-review">
      <div class="split"><h2>${current.simulated?'SIMULATED · ':''}Walk timeline</h2>
        <div class="row">${btn('limits','Edit targets','sliders')+btn('walk:csv','Walk CSV','export')}</div></div>
      <div class="sub">${count(view.samples.length,'sample')} · ${unplaced} unplaced · ${count(view.gaps.length,'gap')} · ${WalkReport.comparisonSummary(view.samples)} · ${count(marks,'marked dropout')}
        ${current.finish?'':' · Interrupted checkpoint, review only'}</div>
      <div class="row walk-seek">${btn('walk:earlier','Previous')}
        <input id="walk-seek" type="range" aria-label="Readings and events in time order" min="0" max="${view.events.length-1}" value="0">
        ${btn('walk:later','Next')}</div>
      <div id="walk-inspect"></div>
      <p>Radio times are query completions. An AP change or a marked dropout cannot establish roam duration or cause.</p>
      <p>${WalkReport.csvNote}</p>
    </section>`
  }
  function choose(index) {
    if (!view.events[index]) return
    correcting=null
    selected=view.events[index]
    inspect()
  }
  function inspect() {
    const e=selected,r=e.row.radio,slider=$('#walk-seek'),index=view.events.indexOf(e)
    const label=event=>event.kind+(event.change?' · AP change':'')+
      (event.reason?' · '+event.reason:'')+(event.row.radio?' · '+event.row.radio.status:'')
    const nearby=view.events.filter(v=>v!==e && Math.abs(v.row.ms-e.row.ms)<=2000 &&
      (v.kind!=='Reading' || v.change || v.row.radio.status!=='connected'))
    slider.value=index
    slider.setAttribute('aria-valuetext',seconds(e.row.ms)+' · '+label(e))
    $('#walk-readout').textContent=[seconds(e.row.ms),label(e),e.placement,
      r && fmt(r.rssi,' dBm'),r && fmt(r.snr,' dB'),correcting?'Tap the corrected position':''].filter(Boolean).join(' · ')
    $('[data-action="walk:earlier"]').disabled=index===0
    $('[data-action="walk:later"]').disabled=index===view.events.length-1
    $('#walk-inspect').innerHTML=`
      <div class="split"><strong>${seconds(e.row.ms)} · ${esc(label(e))} · Segment ${e.part+1}</strong>
        ${e.kind==='Tap'?btn('walk:correct',correcting?'Cancel correction':'Correct position','pin'):''}</div>
      <div class="sub">${esc(e.row.time)}${e.placement?' · '+e.placement:''}
        ${e.pos?' · '+(100*e.pos.x).toFixed(1)+'%, '+(100*e.pos.y).toFixed(1)+'%':''}
        ${e.kind==='Gap'?' · since '+seconds(e.from):''}</div>
      ${r?facts([['RSSI (dBm)',r.rssi],['SNR (dB)',r.snr],['Noise (dBm)',r.noise],['Read (ms)',e.row.read_ms],
        ['AP comparison',e.comparable?(e.change?'Changed':'Unchanged'):e.unseen?'Changed during a break':'Unavailable'],
        ['Radio time (UTC)',reportUTC(r.time) || (r.time?'Time unverified':null)],
        ['SSID',r.ssid],['BSSID',r.bssid],['Channel',r.channel],['Band (GHz)',r.band],
        ['Tx PHY (Mbps)',r.tx_rate],['Rx PHY (Mbps)',r.rx_rate],['Access',r.permission],['Interface',r.interface]])+
        apAt(r,e.row.time)+(r.message?alertBox(r.message):'')+(r.link_warning?alertBox(r.link_warning):'')+raw(r,'Reported connection') : ''}
      ${nearby.length?'<p>Within 2 s · '+nearby.slice(0,8).map(v=>esc(label(v))+' at '+seconds(v.row.ms)).join(' · ')+'</p>':''}`
    paint()
  }
  function paint() {
    const canvas=$('#walk-route')
    if (!canvas) return
    const {width:w,height:h}=canvas.getBoundingClientRect()
    if (!w || !h) return
    const scale=Math.min(window.devicePixelRatio||1,4096/Math.max(w,h))
    const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale))
    if (canvas.width!==width || canvas.height!==height) {canvas.width=width;canvas.height=height}
    const ctx=canvas.getContext('2d')
    ctx.setTransform(width/w,0,0,height/h,0,0)
    ctx.clearRect(0,0,w,h)
    if (!view) return
    const ink='#172e48',neutral='#68758a'
    function colour(e) {
      const r=e.row.radio
      if (r.status==='disconnected') return '#8e2664'
      if (r.status!=='connected' || !Number.isFinite(r[metric])) return neutral
      return r[metric]>=doc.limits[metric]?'#007d64':'#c54b09'
    }
    function line(a,b,stroke,size) {
      ctx.strokeStyle=stroke;ctx.lineWidth=size
      ctx.beginPath();ctx.moveTo(a.x*w,a.y*h);ctx.lineTo(b.x*w,b.y*h);ctx.stroke()
    }
    function dot(pos,fill,size,ring='white') {
      ctx.fillStyle=fill;ctx.strokeStyle=ring;ctx.lineWidth=1.6
      ctx.beginPath();ctx.arc(pos.x*w,pos.y*h,size,0,2*Math.PI);ctx.fill();ctx.stroke()
    }
    function symbol(pos,text,colour,dx=0,dy=0) {
      ctx.font='bold 18px system-ui';ctx.textAlign='center';ctx.textBaseline='middle'
      ctx.lineWidth=3;ctx.strokeStyle='white';ctx.fillStyle=colour
      ctx.strokeText(text,pos.x*w+dx,pos.y*h+dy)
      ctx.fillText(text,pos.x*w+dx,pos.y*h+dy)
    }
    for (const {a,b,broken,rows} of view.legs) {
      if (broken) continue
      line(a.pos,b.pos,'white',8)
      if (!rows.length) {
        ctx.setLineDash([5,4]);line(a.pos,b.pos,neutral,3);ctx.setLineDash([])
      }
      let from=a.pos
      for (const [i,row] of rows.entries()) {
        const next=rows[i+1]?.pos
        const to=next?{x:(row.pos.x+next.x)/2,y:(row.pos.y+next.y)/2}:b.pos
        line(from,to,colour(row),5)
        from=to
      }
    }
    for (const e of view.samples) if (e.pos) dot(e.pos,colour(e),4)
    for (const [i,t] of view.taps.entries()) {
      const {x,y}=t.pos
      ctx.fillStyle=ink;ctx.fillRect(x*w-10,y*h-10,20,20)
      ctx.strokeStyle='white';ctx.lineWidth=1.5;ctx.strokeRect(x*w-10,y*h-10,20,20)
      ctx.fillStyle='white';ctx.font='bold '+(i<99?12:8)+'px system-ui';ctx.textAlign='center';ctx.textBaseline='middle'
      ctx.fillText(i+1,x*w,y*h,19)
      if (t.gap) symbol(t.pos,'‖','#95294b',15,-12)
    }
    for (const e of view.events) if (e.pos) {
      const m=marker(e)
      if (m) symbol(e.pos,...m)
    }
    if (selected?.pos) dot(selected.pos,'transparent',16,correcting?'#c54b09':ink)
  }
  return {page:pageHTML,action,bind,reset,select:selectWalk}
})()
