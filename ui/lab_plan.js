// Each WLAN-001 plan covers a single band. The observer in timed runs
// is separate from the test clients. iPerf3 can designate this laptop as one.
const labModes = {standard:'Channel comparison', ofdma:'OFDMA comparison', wifi:'Wi-Fi mode comparison'}

function labNew(kind='standard',band='5',pilot=false) {
  const [primary,alternate] = band==='5' ? [36,44] : [1,11]
  const aps = ['A','B'].map(name=>({
    id:labId(), name:'AP '+name, model:'', firmware:'', ssid:'WLAN-001-'+name,
    bssid:'', position:'', power:'', width:20
  }))
  const clients = []
  for (let n=1;n<=(kind==='standard'?1:2);n++) {
    aps.forEach((ap,i)=>clients.push({
      id:labId(), name:(i?'B':'A')+n, apId:ap.id, model:'', os:'', position:''
    }))
  }
  const scenarios = []
  function add(name,loadA,loadB,channelB,profile='Bulk transfer',ofdma='unknown',wifiMode='') {
    scenarios.push({id:labId(), name, channelA:primary, channelB, loadA, loadB, ofdma, wifiMode, profile,
      offered:profile==='Small packets'?'128-byte UDP packets at 1,000 packets/s per client':'Saturated TCP per client',
      direction:'Downlink'})
  }
  if (kind==='standard') {
    add('A alone','loaded','off',primary)
    add('B alone · primary','off','loaded',primary)
    add('B alone · alternate','off','loaded',alternate)
    add('A loaded · B idle','loaded','idle',primary)
    add('Both · shared','loaded','loaded',primary)
    add('Both · separate','loaded','loaded',alternate)
  } else {
    const modes = kind==='wifi' ? [band==='5'?'802.11ac':'802.11n','802.11ax'] : ['off','on']
    for (const profile of ['Small packets','Bulk transfer']) {
      for (const mode of modes) {
        const label=kind==='wifi'?mode:'OFDMA '+mode
        for (const channel of [primary,alternate]) {
          add(`${profile} · ${label} · ${channel===primary?'shared':'separate'}`, 'loaded','loaded',channel,
            profile,kind==='wifi'?'unknown':mode,kind==='wifi'?mode:'802.11ax')
        }
      }
    }
  }
  const e = {
    id:labId(), name:`WLAN-001 · ${labModes[kind]} · ${band} GHz`, simulated:false, mode:kind, band,
    hypothesis:kind==='standard'?'Sharing a channel reduces combined receiver goodput.':
      `The shared-channel penalty changes with ${kind==='wifi'?'Wi-Fi mode':'the configured OFDMA setting'}.`,
    criteria:kind==='standard'?'Lower median combined goodput on the shared channel across matched repetitions. Review latency and loss alongside.':
      `A smaller matched penalty with ${kind==='wifi'?'802.11ax':'OFDMA enabled'} for each workload. Report differences in percentage points alongside latency and loss.`,
    layout:'Two independent APs and one wired server.', background:'', wiredMbps:null, headroom:'', aps, clients,
    warmup:pilot?2:10, duration:pilot?10:120, repetitions:pilot?1:5, seed:'WLAN-001', order:'counterbalanced',
    scenarios, baselineId:scenarios.at(-1).id, runs:[]
  }
  e.schedule=labSchedule(e)
  return e
}

// Preserve a repetition's identity across plan edits, even if its place in
// the order changes. Use only the seed, scenario order and round for ordering.
function labSchedule(e) {
  const previous=new Map((e.schedule||[]).map(slot=>[slot.scenarioId+':'+slot.round,slot]))
  let seed=2166136261
  for (const c of e.seed) seed=Math.imul(seed^c.codePointAt(0),16777619)
  const next=n=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return Math.floor(n*seed/4294967296)
  }
  const schedule=[], ids=e.scenarios.map(s=>s.id), n=ids.length
  const offset=next(n)
  for (let round=1;round<=e.repetitions;round++) {
    let order=ids.slice()
    if (e.order==='shuffled') {
      for (let i=n-1;i>0;i--) {
        const j=next(i+1)
        const item=order[i]
        order[i]=order[j]
        order[j]=item
      }
    } else {
      // Balanced Latin square. Reverse the next block for odd-sized plans.
      order=ids.map((_,i)=>ids[(offset+round-1+(i%2?(i+1)/2:n-i/2))%n])
      if (n%2 && Math.floor((round-1)/n)%2) order.reverse()
    }
    for (const scenarioId of order) {
      schedule.push(previous.get(scenarioId+':'+round) || {id:labId(), scenarioId, round})
    }
  }
  return schedule
}

function labDuplicate(e) {
  const {iperf,...plan}=e
  const copy=labCopy({...plan,runs:[],schedule:[]})
  copy.id=labId()
  copy.name=e.name+' · copy'
  for (const ap of copy.aps) {
    const id=labId()
    for (const client of copy.clients.filter(c=>c.apId===ap.id)) {
      client.id=labId()
      client.apId=id
    }
    ap.id=id
  }
  for (const scenario of copy.scenarios) {
    const id=labId()
    if (copy.baselineId===scenario.id) copy.baselineId=id
    scenario.id=id
  }
  copy.schedule=labSchedule(copy)
  return copy
}

function labLocked(e) { return e.runs.length>0 || e.iperf?.groups.length>0 }
// Ask before the first attempt of any kind, as that locks both fields.
function labMethodReady(e) {
  if (labLocked(e)) return
  if (!e.hypothesis.trim()) throw Error('Record a hypothesis under Edit method before testing.')
  if (!e.criteria.trim()) throw Error('Record success criteria under Edit method before testing.')
}

function labPlan(e) {
  const apName=id=>e.aps.find(ap=>ap.id===id).name
  const names=new Map(e.scenarios.map(s=>[s.id,s.name]))
  const rows=e.scenarios.map((s,i)=>`<tr>
    <td>${btn('lpScenario:'+i,'Edit','','',`aria-label="Edit ${esc(s.name)}"`)}</td>
    <td>${esc(s.name)} ${s.id===e.baselineId?'<span class="tag good">Baseline</span>':''}</td>
    <td>${esc(s.channelA)} · ${esc(s.loadA)}</td><td>${esc(s.channelB)} · ${esc(s.loadB)}</td>
    <td>${esc(s.ofdma)} · ${fmt(s.wifiMode)}</td><td>${esc(s.profile)} · ${esc(s.direction)}</td></tr>`).join('')
  return `<section class="panel lab-card">
    <div class="split"><h2>WLAN-001 · ${labModes[e.mode]} · ${esc(e.band)} GHz</h2>
      ${btn('lpMethod','Edit method','sliders')}</div>
    <p><b>Hypothesis</b> · ${fmt(e.hypothesis)}<br><b>Success criteria</b> · ${fmt(e.criteria)}</p>
    <details><summary>Set-up and checks</summary>
      <p>Use two independent APs with fixed settings and one wired server. Use distinct SSIDs or verified BSSID pinning. Check local channel permissions. Run one band at a time. Keep clients, positions, power, widths and traffic fixed within each comparison.</p>
      <p>${e.mode==='standard'?'Check B alone on both channels for background traffic on the control channel.':
        'Run multiple capable active clients on each AP with the same traffic mix in all four cells. Compare small packets and bulk transfers separately. Use Wi-Fi mode comparison for a whole-generation switch.'}
        A configured setting does not prove that OFDMA was scheduled. Record uplink and downlink evidence separately.</p>
      <p>Verify spare wired capacity before measuring. Record positions, background activity and any changes.</p>
      ${facts([['Layout',e.layout],['Background',e.background],['Wired (Mbps)',e.wiredMbps],['Headroom check',e.headroom]])}
    </details>
    ${labLocked(e)?'<p>Criteria are locked. Edits apply to future runs. Duplicate to start a fresh comparison.</p>':''}
  </section>
  <section class="panel lab-card">
    <div class="split"><h2>Scenarios <span>${e.scenarios.length}</span></h2>
    <div class="row">${btn('lpTiming','Baseline &amp; schedule','history')}${btn('lpScenario:new','Add scenario','plus')}</div></div>
    <p>${esc(e.warmup)} s warm-up · ${esc(e.duration)} s measured · ${esc(e.repetitions)} round${e.repetitions===1?'':'s'} · ${esc(e.order)} · ${e.schedule.length} planned runs</p>
    <div class="lab-scroll" tabindex="0" role="region" aria-label="Scenarios"><table><thead><tr><th>Edit</th><th>Scenario</th><th>A · channel</th><th>B · channel</th><th>OFDMA · mode</th><th>Traffic</th></tr></thead><tbody>${rows}</tbody></table></div>
    <details><summary>Planned order · seed ${esc(e.seed)}</summary><ol>${e.schedule.map(slot=>`<li>Round ${esc(slot.round)} · ${esc(names.get(slot.scenarioId))}</li>`).join('')}</ol></details>
  </section>
  <section class="panel lab-card">
    <div class="split"><h2>Access points and external clients</h2>${btn('lpClient:new','Add client','plus')}</div>
    <p>Use the stable client IDs below for CSV imports. The observer laptop records its own link separately.</p>
    <div class="lab-scroll" tabindex="0" role="region" aria-label="AP and client settings"><table><thead><tr><th>Edit</th><th>Device</th><th>Group</th><th>Model</th><th>Position</th><th>ID</th></tr></thead>
    <tbody>${[...e.aps,...e.clients].map((d,i)=>`<tr>
    <td>${btn(i<2?'lpAp:'+i:'lpClient:'+(i-2),'Edit','','',`aria-label="Edit ${esc(d.name)}"`)}</td>
    <td>${esc(d.name)}</td><td>${i<2?(i?'B':'A')+' · '+esc(d.width)+' MHz':esc(apName(d.apId))}</td>
    <td>${fmt(d.model)}</td><td>${fmt(d.position)}</td><td class="mono">${esc(d.id)}</td></tr>`).join('')}</tbody></table></div>
  </section>`
}

function labPlanDialog(e,kind,index) {
  const added=index==='new'
  const collection={Scenario:e.scenarios,Ap:e.aps,Client:e.clients}[kind]
  const item=collection ? collection[index] : e
  const data=item || (kind==='Scenario'?{...e.scenarios.find(s=>s.id===e.baselineId),name:''}:{apId:e.aps[0].id})
  const field=(key,label,attrs='')=>`<label>${label}<input id="lp-${key}" value="${esc(data[key])}" ${attrs}></label>`
  const area=(key,label,locked=false)=>`<label>${label}<textarea id="lp-${key}" ${locked?'disabled':''}>${esc(data[key])}</textarea></label>`
  const choice=(key,label,items)=>`<label>${label}${select('lp-'+key,items,data[key],label)}</label>`
  const number=(key,label,min,max)=>field(key,label,`type="number" min="${min}" max="${max}" required`)
  const name=field('name','Name','required')
  let title,body,canRemove=false
  if (kind==='Method') {
    title='Experiment method'
    const locked=labLocked(e)
    body=name+(locked?'<p>Hypothesis, criteria and band are locked after the first run.</p>':
      choice('band','Band',[['5','5 GHz'],['2.4','2.4 GHz']])+'<p>Changing band remaps the template channels and Wi-Fi modes. Check custom settings before testing.</p>')+
      '<div class="formgrid">'+area('hypothesis','Hypothesis',locked)+area('criteria','Success criteria',locked)+
      area('layout','Layout and wired server')+area('background','Background activity')+
      field('wiredMbps','Wired link capacity (Mbps)','type="number" min="0.001" step="any"')+
      field('headroom','How did you verify wired headroom?')+'</div>'
  } else if (kind==='Timing') {
    title='Baseline and schedule'
    const minimum=e.runs.reduce((n,r)=>Math.max(n,r.round),1)
    body=choice('baselineId','Compare against',e.scenarios.map(s=>[s.id,s.name]))+
      '<div class="lab-grid">'+number('warmup','Warm-up (s)',0,86400)+number('duration','Measured (s)',1,86400)+
      number('repetitions','Repetitions per scenario',minimum,100)+
      choice('order','Run order',[['counterbalanced','Counterbalanced'],['shuffled','Shuffled']])+
      field('seed','Seed','required')+'</div><p>Use the same seed, order and scenario list to repeat the sequence. Each round includes every scenario once.</p>'
  } else if (kind==='Scenario') {
    title=added?'Add scenario':'Edit scenario'
    canRemove=!added && e.baselineId!==item.id && !e.runs.some(r=>r.scenarioId===item.id)
    const loads=[['loaded','Loaded'],['idle','Present and idle'],['off','Off']]
    body=name+'<div class="formgrid">'+
      number('channelA','A · channel',1,233)+number('channelB','B · channel',1,233)+
      choice('loadA','Group A',loads)+choice('loadB','Group B',loads)+
      choice('ofdma','Configured OFDMA',[['unknown','Unknown'],['on','On'],['off','Off']])+
      field('wifiMode','Wi-Fi mode')+field('profile','Traffic profile')+field('direction','Direction')+'</div>'+
      field('offered','Offered load per client (include units)')+
      (added?'<p>Starts from the baseline settings. Check the permitted channels for this band.</p>':
      '<label class="check"><input type="checkbox" id="lp-apply">Apply this traffic profile, direction and load to all scenarios using the original profile</label>')
  } else {
    const ap=kind==='Ap'
    title=ap?'Edit access point':added?'Add external client':'Edit external client'
    canRemove=!ap && !added && e.clients.some(c=>c!==item && c.apId===item.apId)
    body='<div class="formgrid">'+name+
      (ap?field('firmware','Firmware'):choice('apId','Associated AP',e.aps.map((a,i)=>[a.id,(i?'B':'A')+' · '+a.name])))+
      field('model','Model')+field('position','Position')+
      (ap?field('ssid','SSID')+field('bssid','Expected BSSID')+field('power','Transmit power (include units)')+
        number('width','Width (MHz)',1,320):field('os','Operating system'))+'</div>'+
      (ap?'<p>Use distinct SSIDs or verify BSSID pinning. Keep settings fixed across each comparison.</p>':
        '<p>Record the observed BSSID with the run. The observer laptop is separate from these test clients.</p>')
  }
  const suffix=kind+':'+(index??'')
  modal((e.simulated?'SIMULATED · ':'')+title,body,(canRemove?btn('lpRemove'+suffix,'Remove'):'')+btn('close','Cancel')+
    btn('lpSave'+suffix,'Apply','check','primary'),true)
}

function labPlanAction(cmd,arg) {
  const e=labExperiment(), kind=cmd.replace(/^lp(Save|Remove)?/,'')
  const collection={Scenario:e.scenarios,Ap:e.aps,Client:e.clients}[kind]
  const item=collection ? collection[arg] : e
  if (cmd.startsWith('lpRemove')) {
    if (kind==='Scenario' && (item.id===e.baselineId || e.runs.some(r=>r.scenarioId===item.id))) return
    if (!confirm('Remove '+item.name+' from the plan?')) return
    collection.splice(+arg,1)
  } else if (cmd.startsWith('lpSave')) {
    const values={}
    for (const el of $$('dialog [id^="lp-"]:not(:disabled):not([type=checkbox])')) {
      if (!el.reportValidity()) return
      const value=el.value.trim()
      if (el.required && !value) {
        el.focus()
        throw Error('Enter a value for '+el.closest('label').textContent+'.')
      }
      // Browsers accept a whole number with a tiny fraction. Beacon's file doesn't.
      const number=el.step==='any'?Number(value):Math.round(Number(value))
      values[el.id.slice(3)]=el.type==='number'?(value?number:null):value
    }
    if (collection?.some(x=>x!==item && x.name===values.name)) throw Error('Choose a distinct name.')
    if (kind==='Client' && item && item.apId!==values.apId && !e.clients.some(c=>c!==item && c.apId===item.apId))
      throw Error('Keep at least one client on each AP. Add another client before moving this one.')
    if (kind==='Method' && values.band && values.band!==e.band) {
      const remap=values.band==='5'?{1:36,11:44}:{36:1,44:11}
      const [from,to]=values.band==='5'?['802.11n','802.11ac']:['802.11ac','802.11n']
      for (const s of e.scenarios) {
        s.channelA=remap[s.channelA]??s.channelA
        s.channelB=remap[s.channelB]??s.channelB
        if (e.mode==='wifi' && s.wifiMode===from) {
          s.wifiMode=to
          s.name=s.name.replace(from,to)
        }
      }
      values.name=values.name.replace(e.band+' GHz',values.band+' GHz')
    }
    if (kind==='Scenario' && $('#lp-apply')?.checked) {
      const {profile,offered,direction}=values
      const original=item.profile
      for (const s of e.scenarios) if (s.profile===original) Object.assign(s,{profile,offered,direction})
    }
    if (item) Object.assign(item,values)
    else collection.push({id:labId(),...values})
  } else return labPlanDialog(e,kind,arg)
  e.schedule=labSchedule(e)
  labCommit('plan')
}
