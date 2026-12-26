// Visual alignment is deliberately separate from the receiver calculation.
// Every track carries either observations at points or whole measured spans.
function flowTraces(run,iperf=[]) {
  const groups=[], entries=run.flow?.records||[], r0=entries[0]?.record
  const training=run.config.simulated && run.flow?.training===true
  let labStart=flowMicros(run.startedAt||run.start)
  const anchored=Number.isFinite(labStart)
  // Retrospective notes and passive readings still have observation times.
  // Use the first purely as a display origin, never to align a measurement.
  if (!anchored) {
    let earliest=Infinity
    for (const items of [run.observer,run.notes]) for (const item of items) {
      const t=flowMicros(item.time)
      if (Number.isFinite(t)) earliest=Math.min(earliest,t)
    }
    labStart=earliest
  }
  function group(title,origin) {
    const data={title,origin,tracks:new Map(),lo:Infinity,hi:-Infinity,clocks:[]}
    groups.push(data)
    return data
  }
  // Keep the guard against unrelated dates. An external survey window
  // can legitimately span a weekend, beyond the ordinary two-day display.
  const externalEnd=run.external?(flowMicros(run.end)-labStart)/1e6:0
  const labLimit=Number.isFinite(externalEnd)?Math.max(172800,externalEnd):172800
  function add(g,name,units,station,start,end,value,kind='point',note='') {
    if (![start,end].every(Number.isFinite) || end<start || (start< -172800 || end>(g.lab?labLimit:172800)) ||
        !(Number.isFinite(value) || (kind==='event' && typeof value==='string' && value))) return
    // One track holds points or windows, never both. The cursor reads them differently.
    if (g.tracks.has(name) && g.tracks.get(name).kind!==kind) name+=kind==='interval'?' · windows':' · points'
    if (!g.tracks.has(name)) g.tracks.set(name,{name,units,kind,series:new Map(),min:Infinity,max:-Infinity})
    const track=g.tracks.get(name)
    if (!track.series.has(station)) track.series.set(station,[])
    track.series.get(station).push({start,end,value,note})
    if (kind!=='event') {
      track.min=Math.min(track.min,value)
      track.max=Math.max(track.max,value)
    }
    g.lo=Math.min(g.lo,start)
    g.hi=Math.max(g.hi,end)
  }
  function radio(g,station,t,p) {
    add(g,'BSSID','',station,t,t,p.bssid,'event')
    add(g,'Signal','dBm',station,t,t,p.rssi)
    add(g,'Noise','dBm',station,t,t,p.noise)
  }
  const sharedLab=anchored && (training||run.flow?.controllerLocal===true)
  let aligned, lab
  for (const [i,entry] of entries.entries()) {
    const {record:r,clientId}=entry
    const client=run.config.clients.find(c=>c.id===clientId)
    const station=(i+1)+' · '+(client?.name||'Station')
    const corrected=flowMicros(r.started)-Math.round(r.clock.offset_ms*1000)
    const shared=flowClocked(r) && Number.isSafeInteger(corrected) && !r.redacted &&
      r.group_id===r0.group_id && r.experiment_id===r0.experiment_id && r.source===r0.source &&
      r.source===(run.config.simulated?'simulated':'live')
    if (shared && !aligned) aligned=group(training?'Training · virtual clock':'Flow · controller clock',
      sharedLab?labStart:corrected)
    const g=shared?aligned:group('Flow · '+station+' · unaligned',null)
    const shift=shared?(corrected-g.origin)/1e6:0
    const timing=new Set()
    let maxError=null
    for (const row of r.intervals) {
      if (row.omitted) continue
      const a=shift+row.start,b=shift+row.end, label='R'+(row.repetition??'?')
      if (row.timing_source && row.role==='receiver') {
        timing.add(row.timing_source)
        maxError=Math.max(maxError??0,row.timing_uncertainty_ms)
      }
      add(g,row.direction+' · '+row.role,'Mbps',station,a,b,row.mbps,'interval',label)
      if (row.role==='receiver' && r.config.protocol==='UDP') {
        add(g,row.direction+' jitter','ms',station,a,b,row.jitter_ms,'interval')
        const loss=row.packets>0 && row.lost_packets!=null?100*row.lost_packets/row.packets:row.loss_percent
        add(g,row.direction+' loss','%',station,a,b,loss,'interval')
      }
    }
    for (const row of r.latency?.samples||[]) {
      const t=shift+row.time
      if (row.status==='ok') add(g,'RTT','ms',station,t,t,row.rtt_ms,'point',row.phase)
      else add(g,'Probe status','',station,t,t,row.status,'event',row.phase)
    }
    for (const p of flowLinkReadings(entry)) radio(g,station,shift+p.time,p)
    for (const p of r.phases||[]) add(g,'Phase','',station,shift+p.at,shift+p.at,p.name,'event')
    add(g,'Run','',station,shift,shift,'Start','event')
    if (Number.isFinite(r.elapsed)) add(g,'Run','',station,shift+r.elapsed,shift+r.elapsed,r.outcome,'event')
    const ms=x=>String(+x.toFixed(6))
    const clock=flowClocked(r)?r.clock.method+' · offset '+ms(r.clock.offset_ms)+' ms ± '+ms(r.clock.uncertainty_ms)+' ms':'clock unverified'
    const error=maxError==null?(r.source==='simulated'?'synthetic timing':'receiver timing unverified'):
      [...timing].join(', ')+' ± up to '+ms(maxError)+' ms'
    g.clocks.push(station+' · '+r.source.toUpperCase()+' · '+clock+' · '+error)
  }

  const onController=!anchored && run.flow?.controllerLocal===true && aligned
  if (onController) labStart=aligned.origin
  if (Number.isFinite(labStart)) {
    lab=(sharedLab || onController) && aligned?aligned:group(!anchored?'Beacon · observation timestamps only':
      'Beacon · '+(entries.length?'separate Lab clock':'Lab clock'),labStart)
    lab.lab=true
    if (!anchored && !onController) lab.clocks.push('Unaligned. Zero marks the first recorded note or observer reading.')
    const seconds=utc=>(flowMicros(utc)-labStart)/1e6
    const end=seconds(run.end)
    add(lab,'Run','','Lab',seconds(run.start),seconds(run.start),'Measurement','event')
    add(lab,'Run','','Lab',end,end,'End','event')
    for (const row of run.observer) {
      const t=seconds(row.time)
      radio(lab,'Observer laptop',t,row)
      add(lab,'Link','','Observer laptop',t,t,[row.status,row.interface,row.band?row.band+' GHz':'',
        row.channel?'Ch '+row.channel:''].filter(Boolean).join(' · '),'event')
    }
    for (const n of run.notes) {
      const t=seconds(n.time)
      const nearby=onController?t>=lab.lo-5 && t<=lab.hi+5:t>=0 && t<=labLimit && (!Number.isFinite(end)||t<=end+1)
      if (nearby) add(lab,'Notes','','Lab',t,t,n.text,'event')
      else lab.clocks.push('Note outside the run · '+n.time+' · '+n.text)
    }
    if (run.samples.length || run.summaries.length) {
      // Compare chooses CSV or manual evidence separately for loaded and
      // idle stations. An idle reading cannot displace a loaded one.
      const {aps,clients,scenario}=run.config
      const loaded=new Set(clients.filter(c=>scenario[c.apId===aps[0].id?'loadA':'loadB']==='loaded').map(c=>c.id))
      const key=s=>s.metric+':'+loaded.has(s.clientId)
      const raw=new Set(run.samples.filter(s=>s.value!=null).map(key))
      for (const rows of [run.samples,run.summaries]) for (const s of rows) {
        const csv=rows===run.samples
        if (!csv && raw.has(key(s)) || !s.time && !(s.start && s.end)) continue
        const station=run.config.clients.find(c=>c.id===s.clientId)?.name||'Station'
        const a=seconds(s.time||s.start),b=seconds(s.time||s.end)
        add(lab,(csv?'CSV':'Manual')+' · '+s.metric,s.unit,station,a,b,s.value,a===b?'point':'interval',s.source)
      }
    }
  }
  // A separate standard run code and its independently corrected receiver
  // windows cannot establish alignment to a Flow group or the observer.
  for (const test of iperf.filter(t=>t.runId===run.id)) {
    let synced
    for (const [i,entry] of test.entries.entries()) {
      const station=(i+1)+' · '+(run.config.clients.find(c=>c.id===entry.clientId)?.name||'Station')
      const title='iPerf3 · '+test.code
      const start=flowMicros(entry.startUtc), verified=Number.isFinite(start) && Number.isFinite(entry.uncertaintyMs)
      if (verified && !synced) synced=group(title+' · independent clock',start)
      if (entry.result?.intervals.length) {
        const g=verified?synced:group(title+' · '+station+' · unaligned',null)
        const shift=verified?(start-g.origin)/1e6:0
        g.clocks.push(station+' · '+(verified?entry.clockSource+' ± '+entry.uncertaintyMs+' ms':'measured UTC start unavailable'))
        for (const row of entry.result.intervals) {
          const a=shift+row.start,b=shift+row.end
          for (const role of ['receiver','sender'])
            add(g,entry.result.direction+' · '+role,'Mbps',station,a,b,row[role+'Mbps'],'interval')
          add(g,'UDP jitter','ms',station,a,b,row.jitterMs,'interval')
          add(g,'UDP loss','%',station,a,b,row.lossPercent,'interval')
        }
      }
      if (entry.probe?.samples.length) {
        const g=group(title+' · '+station+' · ICMP clock',null)
        g.clocks.push(entry.probe.timing||'Probe timing is approximate.')
        for (const row of entry.probe.samples) add(g,'RTT','ms',station,row.elapsed,row.elapsed,row.rttMs,'point',row.period)
      }
    }
  }
  for (const g of groups) {
    if (g.hi===g.lo) g.hi++
    for (const track of g.tracks.values())
      for (const points of track.series.values()) points.sort((a,b)=>a.start-b.start)
  }
  return groups.filter(g=>g.tracks.size || g.clocks.length)
}

// Point samples keep their own timestamp. Intervals are half-open, so the
// last reading can never be extended into a gap by the cursor.
function flowAt(points,time,kind) {
  let lo=0,hi=points.length
  while (lo<hi) {
    const mid=(lo+hi)>>1
    if (points[mid].start<=time) lo=mid+1
    else hi=mid
  }
  const p=points[lo-1]
  if (!p || kind==='interval' && time>=p.end) return null
  return p
}

function flowTimeline(run) {
  if (!run || run.status==='planned' && !run.flow?.records?.length && !run.notes.length && !run.observer.length) return ''
  const label=run.config.simulated?' · SIMULATED':''
  const windows=flowAnalysis(run).map(r=>{
    const text=r.count?r.startUtc+' to '+r.endUtc+' · '+r.count+' intervals':
      r.mbps!=null?'Single receiver summary':'No verified common window'
    const supplied=r.sourceMbps==null?'':'Flow source '+(+r.sourceMbps.toFixed(3))+' Mbps'
    return [r.direction+' R'+r.repetition,text,r.mbps==null?'':+r.mbps.toFixed(3)+' Mbps',supplied,r.reason].filter(Boolean).join(' · ')
  })
  return `<section class="panel lab-card flow-time" data-flow-timeline="${esc(run.id)}">
    <h2>Run timeline${label}</h2>
    ${windows.map(w=>'<p>'+esc(w)+'</p>').join('')}
    <p>Choose a point or use the cursor keys. Drag a range to zoom. Dots retain their sample times.
    Visual alignment is approximate. Only the checked receiver window contributes to a total.</p>
    <div class="ft-charts"></div><p class="ft-missing"></p><div class="ft-spectrum"></div>
  </section>`
}

function flowRecording(run,id,source) {
  const clock=SpectrumLab.validate(source.meta.lab,'physical')
  if (run.config.simulated || source.origin!=='physical' || source.meta.id!==id ||
      clock.runId!==run.id || clock.startedAt!==run.startedAt || source.meta.startedAt!==run.startedAt ||
      clock.band!==run.config.band || clock.offset==null || run.external ||
      !source.records.some(f=>f.type==='frame') ||
      !source.records.every(f=>Spectrum.compatible(source.config,f.config)))
    throw Error('No compatible fixed-channel snapshots with a verified Lab offset. Check Spectrum history.')
  return {frames:source.records,offset:clock.offset,uncertainty:clock.uncertainty}
}

function flowBindTimeline(run) {
  const root=$('[data-flow-timeline]')
  if (!root || root.dataset.bound) return
  const e=typeof labExperiment==='function'?labExperiment():null
  run??=e?.runs.find(r=>r.id===root.dataset.flowTimeline)
  if (!run || run.id!==root.dataset.flowTimeline) return
  root.dataset.bound='true'
  const groups=flowTraces(run,e?.iperf?.groups)
  const charts=root.querySelector('.ft-charts')
  const spectrum=root.querySelector('.ft-spectrum')
  const names=groups.flatMap(g=>[...g.tracks.keys()])
  const missing=[]
  if (!names.some(n=>n.includes('receiver'))) missing.push('receiver intervals')
  if (!names.includes('RTT')) missing.push('valid RTT samples')
  if (!names.includes('Noise')) missing.push('noise readings')
  if (!names.includes('BSSID')) missing.push('timed BSSID readings')
  if (missing.length) root.querySelector('.ft-missing').textContent='Unavailable for this attempt · '+missing.join(' · ')
  const lab=groups.find(g=>g.lab)
  if (lab && run.flow?.training && run.config.simulated) {
    const s=run.config.scenario
    const condition=s.channelA===s.channelB?2:3
    const {scene}=SpectrumLab.create(run.config.band,condition)
    const source=new Spectrum.Simulator({scene,bins:128})
    const frames=[]
    for (let i=0;i<source.duration*10;i++) frames.push(source.read(i))
    lab.rf={frames,offset:0,uncertainty:0}
    spectrum.textContent='SIMULATED RF · WLAN-001 Training. The scripted waterfall covers one channel. Energy alone cannot identify an emitter.'
  } else {
    spectrum.textContent='Spectrum unavailable. No aligned recording for this attempt.'
    const links=typeof doc!=='undefined' && doc.spectrum?.version===1?doc.spectrum.links:null
    const related=link=>link?.runId===run.id && link.origin==='physical' &&
      typeof link.id==='string' && /^[a-f0-9-]{36}$/i.test(link.id)
    const linked=Array.isArray(links)?links.filter(related).slice(0,100):[]
    if (lab && run.startedAt && !run.external && desktop && !isDemo() && !run.config.simulated) {
      const status=document.createElement('p')
      status.setAttribute('role','status')
      status.textContent=linked.length?'Linked in this workspace. Read the recording from local history.':
        'No linked recording. Check local Spectrum history for this attempt.'
      spectrum.replaceChildren(status)
      function show(link,i) {
        const button=document.createElement('button')
        button.type='button'
        button.textContent='Show linked waterfall '+(i+1)
        button.onclick=async()=>{
          button.disabled=true
          try {
            const text=await api().trace_read(link.id)
            if (!root.isConnected) return
            const source=new SpectrumTrace.Replay(text)
            lab.rf=flowRecording(run,link.id,source)
            render()
            status.textContent='Physical recording · '+source.result+' · '+source.receiver
          } catch (err) { status.textContent='Linked recording unavailable. '+err.message }
          finally {button.disabled=false}
        }
        spectrum.append(button)
      }
      if (linked.length) linked.forEach(show)
      else {
        const find=document.createElement('button')
        find.type='button'
        find.textContent='Find recording'
        find.onclick=async()=>{
          find.disabled=true
          try {
            const matches=(await api().trace_history()).filter(related)
            if (!root.isConnected) return
            if (matches.length) {matches.forEach(show);find.remove()}
            status.textContent=matches.length?'Matching recordings in local history.':'No Spectrum recording for this attempt in local history.'
          } catch (err) {status.textContent='History unavailable. '+err.message}
          finally {find.disabled=false}
        }
        spectrum.append(find)
      }
    }
  }

  function render() {
    charts.replaceChildren()
    for (const g of groups) {
      const container=document.createElement('div')
      charts.append(container)
      flowPlot(container,g)
    }
  }
  render()
}

function flowPlot(host,g) {
  const tracks=[...g.tracks.values()]
  const show=n=>String(+n.toFixed(4))
  const palette=new Map()
  for (const t of tracks) for (const id of t.series.keys())
    if (!palette.has(id)) palette.set(id,(palette.size%10)+1)
  const colour=id=>'var(--radio-'+palette.get(id)+')'
  const rf=g.rf, config=rf?.frames[0]?.config
  let left=g.lo,right=g.hi,time=left
  if (rf) {
    left=Math.min(left,rf.offset)
    const last=rf.frames.at(-1)
    right=Math.max(right,rf.offset+last.t+last.dt)
    tracks.push({name:'Spectrum · channel '+config.channel,units:config.units,kind:'rf',series:new Map()})
  }
  const from=left,to=right
  host.className='ft-group'
  if (!tracks.length) {
    host.innerHTML='<h3>'+esc(g.title)+'</h3>'+g.clocks.map(label=>'<small>'+esc(label)+'</small>').join('')
    return
  }
  host.innerHTML=`<h3>${esc(g.title)}</h3>
    ${g.clocks.map(label=>'<small>'+esc(label)+'</small>').join('')}
    ${rf?'<small>RF · '+show(config.first)+' to '+show(config.first+config.spacing*(config.bins-1))+' MHz · ± '+show(rf.uncertainty)+' s · dark to light '+(config.units==='dBFS'?-100:-128)+' to 0 '+esc(config.units)+'</small>':''}
    <div class="row ft-tools">
      <label>From (s)<input type="number" class="ft-start" step="any" min="${from}" max="${to}"></label>
      <label>To (s)<input type="number" class="ft-end" step="any" min="${from}" max="${to}"></label>
      <button type="button" class="ft-zoom">Zoom</button><button type="button" class="ft-reset">Full run</button>
    </div>
    <div class="ft-live" role="status"></div>
    <div class="ft-area" role="slider" tabindex="0" aria-label="${esc(g.title)} · cursor in seconds">
      <div class="ft-axis"><span></span><span>seconds</span><span></span></div>
      ${tracks.map(t=>`<div class="ft-track">
          <div class="ft-label"><b>${esc(t.name[0].toUpperCase()+t.name.slice(1))}${t.units?' · '+esc(t.units):''}</b>
          ${Number.isFinite(t.min)?'<small>'+show(t.min)+' to '+show(t.max)+'</small>':''}</div>
          <div class="ft-plot"><canvas class="ft-${t.kind}" aria-hidden="true"></canvas></div>
          <div class="ft-values"></div>
        </div>`).join('')}
    </div>`
  const area=host.querySelector('.ft-area')
  const canvases=[...area.querySelectorAll('canvas')]
  const labels=[...area.querySelectorAll('.ft-values')]
  const start=host.querySelector('.ft-start'),end=host.querySelector('.ft-end')
  const status=host.querySelector('.ft-live')
  const theme=()=>getComputedStyle(host)
  function cursor(next) {
    time=Math.max(left,Math.min(next,right))
    const relative=show(time)+' s'
    const utc=g.origin!=null?new Date((g.origin+time*1e6)/1000).toISOString():''
    area.style.setProperty('--ft-position',(time-left)/(right-left)*100+'%')
    area.setAttribute('aria-valuenow',String(time))
    const values=[]
    tracks.forEach((track,i)=>{
      const all=[]
      for (const [id,points] of track.series) {
        const p=flowAt(points,time,track.kind)
        const text=!p?'No sample':[(typeof p.value==='number'?show(p.value):p.value)+(track.units?' '+track.units:''),p.note,
          (p.end===p.start?'at ':'')+show(p.start)+(p.end===p.start?'':'–'+show(p.end))+' s'].filter(Boolean).join(' · ')
        all.push(`<span style="color:${colour(id)}">${esc(id+' · '+text)}</span>`)
        if (p) values.push(track.name+' '+id+' '+text)
      }
      if (track.kind==='rf') {
        // USB snapshots are far shorter than a pixel, so read the whole column under the cursor.
        const {event,bin,count}=SpectrumPlot.column(rf.frames,config,canvases[i].width||1,left-rf.offset,right-rf.offset,time-rf.offset)
        const text=!event?'No RF sample':'Peak '+show(event.values[bin])+' '+config.units+' at '+
          show(config.first+bin*config.spacing)+' MHz'+(count>1?' · highest of '+count+' snapshots':'')
        all.push(esc(text))
        values.push(text)
      }
      labels[i].innerHTML=all.join('')
    })
    status.textContent=[relative,utc].filter(Boolean).join(' · ')
    area.setAttribute('aria-valuetext',[relative,...values].join('. '))
  }

  function draw() {
    const style=theme(), px=key=>style.getPropertyValue('--'+key).trim()
    tracks.forEach((track,i)=>{
      const canvas=canvases[i], w=canvas.width=Math.min(1600,Math.ceil(canvas.clientWidth)), h=canvas.height=canvas.clientHeight
      if (!w || !h) return
      const ctx=canvas.getContext('2d')
      const x=t=>(t-left)*w/(right-left)
      if (track.kind==='rf') {
        // Shade only columns with no snapshot at all. USB always leaves short gaps, which get a thin line.
        const {holes,partial}=SpectrumPlot.strip(ctx,rf.frames,config,w,h,left-rf.offset,right-rf.offset,config.units==='dBFS'?-100:-128)
        ctx.fillStyle=px('warning-bg')
        for (const {y,height} of holes) ctx.fillRect(y,0,height,h)
        ctx.fillStyle=px('amber')
        for (const {y,height} of holes) ctx.fillRect(y,h-4,height,4)
        for (const y of partial.keys()) ctx.fillRect(y,h-1,1,1)
        return
      }
      const y=value=>track.max===track.min?h/2:4+(track.max-value)*(h-8)/(track.max-track.min)
      ctx.fillStyle=px('grid')
      for (let tick=1;tick<4;tick++) ctx.fillRect(Math.floor(w*tick/4),0,1,h)
      let index=0
      for (const [id,points] of track.series) {
        ctx.fillStyle=px('radio-'+palette.get(id))
        for (const point of points) {
          if (point.end<left || point.start>right) continue
          const at=x(point.start)
          if (track.kind==='event') ctx.fillRect(Math.min(w-2,at),index*h/track.series.size+1,2,h/track.series.size-2)
          else if (track.kind==='point') ctx.fillRect(at-2,y(point.value)-2,4,4)
          else ctx.fillRect(at,y(point.value)-1.5,Math.max(1,x(point.end)-at),3)
        }
        index++
      }
    })
  }
  function zoom(a,b) {
    if (![a,b].every(Number.isFinite) || a>=b || a<from || b>to || b-a<.000001) {
      status.textContent='Choose a range within the trace. The end must follow the start.'
      return
    }
    left=a;right=b
    start.value=String(a);end.value=String(b)
    area.setAttribute('aria-valuemin',String(a))
    area.setAttribute('aria-valuemax',String(b))
    area.querySelector('.ft-axis span').textContent=show(a)
    area.querySelector('.ft-axis span:last-child').textContent=show(b)
    draw()
    cursor(time)
  }
  host.querySelector('.ft-zoom').onclick=()=>zoom(start.valueAsNumber,end.valueAsNumber)
  host.querySelector('.ft-reset').onclick=()=>zoom(from,to)
  const position=(canvas,e)=>{
    const rect=canvas.getBoundingClientRect()
    return left+(right-left)*Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))
  }
  for (const [i,canvas] of canvases.entries()) {
    let drag
    canvas.onpointerdown=e=>{
      if (e.button!==0) return
      drag=position(canvas,e)
      canvas.setPointerCapture(e.pointerId)
      area.focus({preventScroll:true})
    }
    canvas.onpointercancel=()=>{drag=null}
    canvas.onpointermove=e=>{
      if (drag==null) return
      const at=position(canvas,e)
      start.value=String(Math.min(at,drag))
      end.value=String(Math.max(at,drag))
    }
    canvas.onpointerup=e=>{
      if (drag==null) return
      let at=position(canvas,e)
      const pixel=(right-left)/canvas.clientWidth
      if (Math.abs(at-drag)>5*pixel) zoom(Math.min(at,drag),Math.max(at,drag))
      else {
        const track=tracks[i]
        let distance=6*pixel
        if (track.kind==='point' || track.kind==='event') {
          const raw=at
          for (const points of track.series.values()) for (const p of points) {
            if (Math.abs(p.start-raw)<distance) {
              at=p.start
              distance=Math.abs(at-raw)
            }
          }
        }
        start.value=String(left);end.value=String(right)
        cursor(at)
      }
      drag=null
    }
  }
  area.onkeydown=e=>{
    const step=(right-left)/(e.shiftKey?20:200)
    const keys={ArrowRight:time+step,ArrowUp:time+step,ArrowLeft:time-step,ArrowDown:time-step,Home:left,End:right}
    if (!Object.hasOwn(keys,e.key)) return
    e.preventDefault()
    // Decimal keyboard steps must land on the selected edge, e.g. 15 + 10 × 0.1.
    cursor(+keys[e.key].toFixed(10))
  }
  const repaint=()=>{
    if (host.isConnected) draw()
    else for (const watcher of watchers) watcher.disconnect()
  }
  // The labels follow a theme change on their own. The canvases need drawing again.
  const watchers=[new ResizeObserver(repaint),new MutationObserver(repaint)]
  watchers[0].observe(area)
  watchers[1].observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
  zoom(left,right)
}
