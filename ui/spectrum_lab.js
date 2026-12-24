// A Lab projection, never a command or an active experiment. RF and client
// readings share a clock, but neither is calculated from the other.
const SpectrumLab=(()=>{
  const requireLab=ok=>Spectrum.requireValue(ok,'Incompatible Lab timeline or data origin.')
  const metrics=[['receiver','Mbps'],['latency','ms'],['loss','%']]
  const names=['A alone','A loaded · B idle','Both · shared','Both · separate']
  const conditions=[0,3,4,5] // WLAN-001 scenario indices in the standard Lab plan
  const origin='simulated'
  const longest=172800 // The longest run Lab accepts, in seconds.
  // Each condition contains independent light and bulk windows. Within each
  // window A1 and B1 have [receiver goodput, latency, loss]. Idle clients
  // have no fixture observation, distinct from a measurement of zero.
  const fixtures=[
    [[[12,3,0]],[[212,8,0.1]]],
    [[[12,3,0]],[[207,9,0.1]]],
    [[[12,4,0],[11,4,0]],[[114,39,0.8],[96,46,1.2]]],
    [[[12,3,0],[11,4,0]],[[209,10,0.1],[181,12,0.2]]]
  ]
  function create(band='5',condition=0,retuned=false) {
    requireLab(['5','2.4'].includes(band) && Number.isInteger(condition) && !!fixtures[condition])
    retuned=condition===3 && retuned===true
    const experiment=labNew('standard',band,true)
    Object.assign(experiment,{simulated:true,warmup:4,duration:24,wiredMbps:1000,
      hypothesis:'Compare these scripted runs without assuming a real outcome.'})
    const scenario=experiment.scenarios[conditions[condition]]
    const run=labAttempt(experiment,experiment.schedule.find(s=>s.scenarioId===scenario.id))
    labAdvance(run,28)
    run.status='completed'
    const utc=seconds=>new Date(Date.parse(run.startedAt)+1000*seconds).toISOString()
    run.notes=[[0,'Warm-up'],[4,'Light traffic'],[16,'Bulk traffic'],[28,'Recovery']]
      .map(([t,text])=>({origin,time:utc(t),text}))
    fixtures[condition].forEach((clients,phase)=>clients.forEach((values,i)=>{
      metrics.forEach(([metric,unit],j)=>run.samples.push({
        origin,runId:run.id,clientId:experiment.clients[i].id,metric,unit,value:values[j],
        start:utc(4+12*phase),end:utc(16+12*phase),time:null,source:'SIMULATED fixture '+(i+1)
      }))
    }))
    const lab={...bind(run,origin,{offset:0,uncertainty:0}),condition,retuned}
    const {channelA,channelB,loadB}=scenario
    const scene={
      id:'wlan-001-'+band+'-'+condition+(retuned?'-B':'-A'),name:'WLAN-001 · '+names[condition],
      seed:101,duration:30,channel:retuned?channelB:channelA,
      cues:run.notes.map(note=>[(Date.parse(note.time)-Date.parse(run.startedAt))/1000,note.text]),
      gap:t=>t>=19 && t<20?'Missing RF snapshots':'',
      signal(t,seed) {
        const out=[]
        if (t<4 || t>=28) return out
        const slot=Math.round(t*10)
        if ((slot*37+seed)%101<(t<16?12:72)) out.push([Spectrum.frequency(channelA),-48,17])
        if (loadB!=='off' && (slot*23+seed)%89<(loadB==='idle'?2:t<16?9:55))
          out.push([Spectrum.frequency(channelB),-56,17])
        return out
      }
    }
    return {scene,lab}
  }

  // Offset = capture origin minus Lab origin on the same monotonic clock,
  // in seconds. UTC alone cannot establish this offset, especially for
  // imported intervals. Preserve an explicit unaligned state in that case.
  function bind(run,source,clock={}) {
    requireLab(run?.config?.simulated===(source===origin) && run.status==='completed' && !run.exclusion)
    const base=Date.parse(run.startedAt||run.start)
    const elapsed=utc=>(Date.parse(utc)-base)/1000
    const start=elapsed(run.start),end=elapsed(run.end)
    const aligned=!run.external && run.startedAt && Number.isFinite(clock.offset)
      && Number.isFinite(clock.uncertainty) && clock.uncertainty>=0
      && Math.abs(end-start-run.elapsed)<.002 && Math.abs(start-run.config.warmup)<.002
    const lab={origin:source,runId:run.id,band:run.config.band,startedAt:run.startedAt||run.start,
      start,end,offset:aligned?clock.offset:null,uncertainty:aligned?clock.uncertainty:null,
      // A note can be added days later. It says nothing about the time around this recording.
      notes:run.notes.map(n=>({origin:source,t:elapsed(n.time),text:n.text})).filter(n=>Math.abs(n.t)<=longest),rows:[]}
    const raw=new Set(run.samples.filter(row=>row.value!=null).map(row=>row.metric))
    for (const r of [...run.samples,...run.summaries.filter(r=>!raw.has(r.metric))]) {
      if (!metrics.some(([metric,unit])=>metric===r.metric && unit===r.unit)) continue
      const client=run.config.clients.find(c=>c.id===r.clientId)
      requireLab(client && (!r.origin || r.origin===source))
      const group=run.config.aps.findIndex(ap=>ap.id===client.apId)
      const index=run.config.clients.filter(c=>c.apId===client.apId).indexOf(client)
      lab.rows.push({origin:source,clientId:r.clientId,client:(group?'B':'A')+(index+1),
        metric:r.metric,unit:r.unit,value:r.value,
        start:elapsed(r.time||r.start||run.start),end:elapsed(r.time||r.end||run.end)})
    }
    return validate(lab,source)
  }
  function validate(lab,source) {
    const text=(s,max)=>typeof s==='string' && s.length<=max
    const time=t=>Number.isFinite(t) && Math.abs(t)<=longest
    requireLab(lab && [origin,'physical'].includes(source) && lab.origin===source
      && text(lab.runId,128) && /^[\w-]+$/.test(lab.runId) && ['2.4','5'].includes(lab.band)
      && text(lab.startedAt,40) && lab.startedAt.endsWith('Z') && Number.isFinite(Date.parse(lab.startedAt))
      && time(lab.start) && time(lab.end) && lab.start>=0 && lab.end>lab.start
      && ((lab.offset===null && lab.uncertainty===null)
        || (time(lab.offset) && time(lab.uncertainty) && lab.uncertainty>=0))
      // A recording's header is at most 1 MiB. Rows read from the workspace have no limit of their own.
      && Array.isArray(lab.notes) && Array.isArray(lab.rows))
    if (lab.condition!==undefined) requireLab(source===origin && Number.isInteger(lab.condition)
      && !!fixtures[lab.condition] && typeof lab.retuned==='boolean' && (!lab.retuned || lab.condition===3))
    for (const n of lab.notes) requireLab(n?.origin===source && time(n.t) && typeof n.text==='string')
    for (const r of lab.rows) requireLab(r?.origin===source && text(r.clientId,128) && text(r.client,16)
      && time(r.start) && time(r.end) && r.start>=lab.start && r.start<=r.end && r.end<=lab.end
      && metrics.some(([metric,unit])=>metric===r.metric && unit===r.unit)
      && (r.value===null || (Number.isFinite(r.value) && r.value>=0 && (r.metric!=='loss' || r.value<=100))))
    return lab
  }
  function at(lab,t) {
    const result={origin:lab.origin,runId:lab.runId,phase:'Unaligned clocks',rows:[],note:null}
    if (lab.offset===null || !Number.isFinite(t)) return result
    const seconds=t+lab.offset
    result.phase=seconds<0?'Before run':seconds<lab.start?'Warm-up':seconds<lab.end?'Measurement':'After run'
    result.note=lab.notes.findLast(n=>n.t<=seconds)
    if (result.phase!=='Measurement') return result
    // A single reading stays until the next one, as on the Lab timeline. The page shows its time.
    const latest=new Map(), key=r=>r.clientId+' '+r.metric, point=r=>r.start===r.end
    for (const r of lab.rows)
      if (point(r) && r.start<=seconds+.0005 && !(latest.get(key(r))>=r.start)) latest.set(key(r),r.start)
    result.rows=lab.rows.filter(r=>point(r)?r.start===latest.get(key(r)):seconds>=r.start && seconds<r.end)
    return result
  }
  function sidebar(lab,replay=false) {
    validate(lab,lab.origin)
    const lesson=lab.condition!==undefined
    const [a,b]=lab.band==='5'?[36,44]:[1,11]
    const config=lesson && !replay?`
      <label>Band${select('rf-band',[['5','5 GHz'],['2.4','2.4 GHz']],lab.band,'WLAN-001 band')}</label>
      <label>Run${select('rf-condition',names.map((name,i)=>[i,name]),lab.condition,'WLAN-001 run')}</label>
      <label class="check"><input type="checkbox" id="rf-retuned" ${lab.retuned?'checked':''}
        ${lab.condition===3?'':'disabled'}>Separate capture on channel ${b}</label>`:''
    return `<aside class="panel rf-lesson"><h2>Lab timeline</h2>
      ${config}
      ${lesson?`<p>Scripted WLAN-001 · Two groups, one wired server. AP A on ${a}, B ${['off','idle on '+a,'on '+a,'on '+b][lab.condition]}.
        Fixed 20 MHz view of ${lab.retuned?b:a} only.</p>`:''}
      <small>Run ${esc(lab.runId.slice(0,8))} · ${lab.offset===null?'Unaligned external or unknown clock':
        (lab.origin===origin?'Virtual clock':'Same host')+' ± '+(+lab.uncertainty.toFixed(4))+' s'}</small>
      <div id="rf-cue"></div><div id="rf-metrics"></div>
      ${lesson?`<p>Compare 4–16 s with 16–28 s across shared and separate runs. What changed? Which measurement supports it?</p>
      <details><summary>How would you rule out a wired bottleneck?</summary><p>Check wired capacity under matched load. Hold A steady and move B to another channel. In this script light load changes little. With bulk traffic, shared-channel latency rises. Your lab may differ.</p></details>
      <label>Does this establish active OFDMA?${select('rf-ofdma',[['','Choose an answer'],['yes','Yes'],['no','No scheduling occurred'],['unknown','Cannot determine OFDMA use from this evidence']],'','OFDMA evidence')}</label>
      <p id="rf-answer" role="status"></p>
      <button type="button" data-action="rf:flow">Flow Training · four stations</button>`:''}</aside>`
  }
  function update(lab,t,event) {
    const cue=$('#rf-cue'), field=$('#rf-metrics')
    if (!cue || !field) return
    const {phase,note,rows}=at(lab,t)
    cue.textContent=[t.toFixed(2)+' s',phase,note?.text===phase?'':note?.text,
      event?.type==='frame'?'':'No RF sample'].filter(Boolean).join(' · ')
    const summary=new Map()
    // Limit rendered text even for very large imported Lab windows. Keep
    // missing readings distinct from measured zero, and use a stable order.
    for (const r of rows.slice(0,96)) {
      if (!summary.has(r.client)) summary.set(r.client,new Map())
      const values=summary.get(r.client)
      const text=(r.value===null?'Missing':r.value+' '+r.unit)+
        (r.start===r.end?' at '+(+(r.start-lab.offset).toFixed(2))+' s':'')
      values.set(r.metric,values.has(r.metric)?values.get(r.metric)+', '+text:text)
    }
    const lines=[...summary].map(([client,values])=>client+' · '+
      metrics.map(([metric])=>values.get(metric)??'–').join(' / '))
    if (rows.length>96) lines.push('Showing the first 96 readings in this interval.')
    const content=lines.length?'<small>Receiver goodput · latency · loss</small>'+lines.map(s=>'<p>'+esc(s)+'</p>').join(''):
      '<p>No aligned client readings here.</p>'
    if (field.innerHTML!==content) field.innerHTML=content
  }
  if (typeof document!=='undefined') document.addEventListener('change',e=>{
    if (e.target.id!=='rf-ofdma') return
    $('#rf-answer').textContent=!e.target.value?'':(e.target.value==='unknown'?'Correct. ':'Insufficient evidence. ')+
      'Cannot determine OFDMA use from this evidence. Enabling a setting does not prove scheduling. Check AP scheduling counters or a capable wireless capture.'
  })
  return {create,bind,validate,at,sidebar,update}
})()
