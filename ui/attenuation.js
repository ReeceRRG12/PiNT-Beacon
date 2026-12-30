// Only accepted evidence belongs in the workspace. All selection, countdown,
// device access and unaccepted drafts are local to this Lab window.
const AttUI=(()=>{
  const V=AttViews, M=AttModel, C=AttCapture
  const stages={target:'Select target',configure:'Configure',reference:'Reference',obstructed:'Obstruction',review:'Review',finish:'Save or repeat'}
  const steps=Object.keys(stages)
  const bandItems=bands.map(b=>[b,b+' GHz'])
  const profiles=()=>doc.attenuation?.profiles||[]
  const store=()=>doc.attenuation ||= {version:1,profiles:[],materials:[]}
  const running=()=>!!session
  const active=()=>!!stage
  const simulated=()=>active() && !!profile?.simulated
  let stage='',profile,pair,trial,session,snapshot,connected,seen,manualText='',limit
  let filter='',network='',frequency='',message=''
  let lastScan=-Infinity, reading=false
  // The plan chosen for each position. The pair holds it only once the point is marked.
  let floors={}
  function show(next) {
    stage=next
    dlg.close()
    draw()
    window.scrollTo(0,0)
  }
  function leave() {
    stage=''
    profile=pair=trial=null
    manualText=message=filter=network=frequency=''
  }
  function reset() {
    leave()
    snapshot=connected=null
    AttLibrary.reset()
  }
  function home() { leave(); show('target') }
  function library() { leave(); show('library') }
  function review(id) {
    profile=profiles().find(p=>p.id===id)
    if (!profile) return home()
    pair=profile.pairs.at(-1)
    show('review')
  }
  const saveState=()=>simulated() && !profiles().includes(profile)?'Example only':labSaveStatus()
  function render() {
    if (stage==='library') return `<div class="lab at">${AttLibrary.render()}</div>`
    const n=steps.indexOf(stage)
    const progress=steps.map((key,i)=>`<li class="${i<=n?'at-on':''}" ${i===n?'aria-current="step"':''}><b>${i+1}</b> ${stages[key]}</li>`).join('')
    const simulatedBadge=simulated()||isDemo()?'<span class="tag warn">SIMULATED</span> ':''
    const controls=session?'':btn('labHome','Lab','lab')+
      (stage==='target'&&!profile?'':btn('attHome','New profile','plus'))+
      (!isDemo()&&!simulated()?btn('attLibrary','Material library','folder'):'')
    const title=heading('Attenuation Profiler',simulatedBadge+`<span id="lab-saved">${saveState()}</span>`,controls)
    const body=stage==='target'?targets():stage==='configure'?configure():stage==='review'||stage==='finish'?reviewPage():capturePage()
    return `<div class="lab at">${title}<ol class="at-progress">${progress}</ol>${body}</div>`
  }
  function reviewPage() {
    const regular=profiles().includes(profile)
    const available=profile.simulated||!snapshot?null:new Set(snapshot.radios.map(r=>r.band))
    const controls=btn('attExport','Export results','export')+
      (profile.simulated?'':btn('attLink','Save to material library','folder'))+
      (stage==='review'?btn('attFinish','Save or repeat','right','primary'):btn('attReview','Back to results','history'))
    const count=profile.pairs.filter(p=>M.sameTarget(pair.target,p.target) && M.included(p)).length
    const next=count<pair.repetitions && pair.obstructed?btn('attRepeat','Next pair · '+(count+1)+' of '+pair.repetitions,'right','primary'):''
    const resume=pair.obstructed?'':usable(pair.reference)?
      btn('attRedo:obstructed','Capture obstruction','right','primary'):btn('attRedo:reference','Retry reference','sync','primary')
    const bar=`<div class="split at-controls"><div class="row">${next}${resume}${!regular?btn('attExample','Other examples','history'):''}</div><div class="row">${controls}</div></div>`
    if (stage==='finish') return V.card(`<h2>${esc(profile.name)} · ${esc(pair.position)}</h2>
      <p>${regular?'Save the full evidence in this workspace. Exports can hide identifying details.':'This fictional example is separate from your field library. Keep it only as simulated evidence.'}</p>
      <div class="row">${btn('attSave',regular?'Save workspace':'Keep simulated example','save','primary')}${btn('attRepeat','Repeat measurement','sync')}${btn('attPosition','Add position','plus')}${btn('attBand','Measure another band','wifi')}</div>`)+bar+V.comparison(profile,available)
    return bar+V.results(profile,pair,available)
  }
  function radios() {
    if (profile?.simulated) return bands.map((band,i)=>({
      ssid:'Test vessel',bssid:'02:aa:00:00:01:0'+(i+1),band,channel:[1,44,37][i],
      width:20,frequency:[2412,5220,6135][i],center:[2412,5220,6135][i],rssi:-47
    }))
    return (snapshot||recent())?.radios||[]
  }
  const mac=/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/
  function identifiable(r) {
    return mac.test(address(r)) && !['00:00:00:00:00:00','ff:ff:ff:ff:ff:ff'].includes(address(r)) &&
      bands.includes(r.band) && Number.isInteger(r.channel) && r.channel>=1 && r.channel<=233
  }
  function radioTable() {
    const known=connected || (snapshot||recent())?.link
    const rows=radios().flatMap((r,i)=>{
      if ((frequency && r.band!==frequency) || (network && (r.ssid||'')!==network.slice(1)) ||
        !searchText([r.ssid,r.bssid,r.channel,r.vendor,apSearch(r)].join(' ')).includes(searchText(filter))) return []
      const associated=!profile?.simulated && known?.status==='connected' && address(r) && address(r)===address(known) && r.band===known.band
      const canSelect=identifiable(r) && (liveTools() || isDemo() || profile?.simulated)
      const controls=canSelect?btn('attPick:'+i,isDemo()||profile?.simulated?'Simulate':'Use scan','right'):'Identity missing'
      return [[esc(r.ssid||'Hidden / withheld'),fmt(r.bssid),fmt(r.band,' GHz'),fmt(r.channel),fmt(r.width,' MHz'),
        fmt(r.center,' MHz'),fmt(r.rssi,' dBm'),associated?'Associated':known?.status==='connected'?'Other':'Unknown',
        r.ap_identity?apCell(r):fmt(r.vendor),controls]]
    })
    return rows.length?V.table(['SSID','BSSID','Band','Ch','Width','Centre','RSSI','Link','Access point',''],rows):empty('No matching radios in this snapshot.')
  }
  function targets() {
    const other=!!profile
    const found=radios()
    const list=[...new Set(found.map(r=>r.ssid||''))].sort()
    const savedProfiles=profiles().map((p,i)=>`<div class="split lab-item"><div>${p.simulated?'<span class="tag warn">SIMULATED</span> ':''}<b>${esc(p.name)}</b> · ${esc(p.material)}
      <div class="sub">${dateTime(p.created,true)} · ${p.pairs.length} ${p.pairs.length===1?'pair':'pairs'} · ${[...new Set(p.pairs.map(x=>x.target.band+' GHz'))].join(', ')}</div></div>
      ${btn('attOpen:'+i,'Review','right')}</div>`).reverse().join('')
    const live=liveTools()&&!simulated()
    const buttons=(live?btn('attConnected','Use connected AP','wifi','primary')+btn('attRefresh','Refresh scan','scan'):'')+
      (!isDemo()&&!simulated()?btn('attManual','Manual readings','plus'):'')+
      (!other?btn('attExample','Simulated examples','history',live?'':'primary'):btn('attReview','Back to results'))
    return V.card(`<h2>${other?'Select another band · '+esc(profile.material):'Choose one transmitting radio'}</h2>
      <p>${live?'Use the connected link for frequent readings or scan for an unassociated radio. Active scans may briefly disrupt traffic. Access is requested only on a live action.':isDemo()||simulated()?'Offline simulation. All readings are fictional and cannot enter the field library.':'Offline session. Enter external measurements or try a simulation.'}</p>
      <div class="row">${buttons}</div>${message?alertBox(message):''}
      ${found.length?`<h3>${profile?.simulated?'Fictional radios':'Scan snapshot · '+dateTime((snapshot||recent()).time,true)}</h3>
        <div class="lab-grid"><label>Network${select('at-network',[['','All SSIDs'],...list.map(n=>['#'+n,n||'Hidden / withheld'])],network,'Network')}</label>
        <label>Band${select('at-filter-band',[['','All bands'],...bandItems],frequency,'Frequency band')}</label>
        <label>Search<input id="at-search" placeholder="SSID, BSSID, channel or vendor" value="${esc(filter)}"></label></div><div id="at-rows">${radioTable()}</div>`:''}
      <p>Selection locks the comparison to a BSSID, band, channel, adapter and source. The operating system can still roam.</p>`)+
      (!other && savedProfiles?V.card('<h2>Profiles in this workspace</h2>'+savedProfiles):'')
  }
  async function access() {
    if (prefs.platform==='darwin') {
      const answer=await api().permission()
      if (answer.permission!=='authorised') throw Error(answer.message)
    }
  }
  async function refresh(linkOnly) {
    if (!liveTools() || simulated()) return
    if (reading || refreshing) return toast('A radio query is still in progress. Wait for it to finish.')
    if (!linkOnly && performance.now()<lastScan+5000) return toast('Allow at least five seconds between scans.')
    busy('Reading Wi-Fi',linkOnly?'Checking the current link…':'Scanning nearby radios…',false)
    let row
    try {
      message=''
      await access()
      if (!linkOnly) {
        lastScan=performance.now()
        snapshot=await api().scan()
        filter=network=frequency=''
      }
      connected=await api().connection(false)
      if (linkOnly) {
        if (connected.status!=='connected' || connected.link_warning || !identifiable(connected) || !(connected.rssi<0))
          throw Error(connected.link_warning||connected.message||'The link did not report a usable BSSID, channel and RSSI. Try a scan or manual entry.')
        row=connected
      } else if (!snapshot.radios.length) message='No radios observed. Check Wi-Fi and location access.'
    } catch(e) { message=String(e.message||e) }
    finally { endBusy() }
    if (row) choose(row,'link')
    else draw()
  }
  function input(key,name,value,attributes='') {
    return `<label>${name}<input id="at-${key}" value="${esc(value)}" maxlength="200" ${attributes}></label>`
  }
  const text=key=>$('#at-'+key).value.trim()
  const number=key=>text(key)===''?null:Number(text(key))
  function manualDialog() {
    modal('External radio identity',`<p>Confirm the same radio and instrument for both positions. Keep unknown details blank.</p>
      ${input('ssid','SSID','')}${input('bssid','BSSID','','required placeholder="aa:bb:cc:dd:ee:ff"')}
      <div class="formgrid"><label>Band${select('at-band',bandItems,'5','Measurement band')}</label>
      ${input('channel','Channel','','type="number" min="1" max="233"')}</div>${input('instrument','Instrument (optional)','')}`,
      btn('close','Cancel')+btn('attUseManual','Use manual readings','right','primary'))
  }
  function manualTarget() {
    const bssid=bssidKey(text('bssid'))
    if (!mac.test(bssid) || /^(00:){5}00$|^(ff:){5}ff$/.test(bssid)) throw Error('Enter the transmitting BSSID with colons, dashes or dots, such as 02aa.0000.010b.')
    if (!$('#at-channel').reportValidity()) return
    choose({bssid,ssid:text('ssid'),band:text('band'),channel:number('channel'),interface:text('instrument')},'manual')
  }
  function newProfile(sim=false) {
    return {id:labId(),created:clock(),name:'Profile '+(profiles().length+1),location:'',category:'Wall',material:'',
      thickness:null,construction:'',method:'sides',notes:'',simulated:sim,pairs:[]}
  }
  function newPair(target) {
    return {id:labId(),position:'Position 1',target,duration:15,settle:3,repetitions:1,power:null,dA:null,dB:null,
      compensate:false,floorA:'',floorB:'',vertical:null,offset:null,mount:'',height:null,geometry:'',colocated:'unknown',
      pointA:null,pointB:null,reference:null,obstructed:null,history:[],exclusion:''}
  }
  function repeat(target,position=false) {
    const {summary,...old}=pair
    pair={...old,id:labId(),target,reference:null,obstructed:null,history:[],exclusion:''}
    if (position) {
      pair.position='Position '+(new Set(profile.pairs.map(p=>p.position)).size+1)
      pair.pointA=pair.pointB=null
      pair.dA=pair.dB=null
    }
    if (!profile.pairs.some(x=>x.target.band===target.band)) {
      pair.colocated='unknown'
      pair.power=null
    }
    show('configure')
  }
  function choose(row,source) {
    if (profile?.pairs.some(p=>p.target.band===row.band)) throw Error('This band already has a target. Repeat that radio or start a separate profile.')
    if (source!=='manual' && !identifiable(row)) throw Error('A BSSID, band and channel are required.')
    const t={source,ssid:row.ssid||'',bssid:address(row),band:row.band,channel:row.channel,
      width:row.width||null,center:row.center||null,frequency:row.frequency||null,vendor:row.vendor||'',interface:row.interface||''}
    if (profile?.pairs.length) return repeat(t)
    profile=newProfile(source==='demo')
    pair=newPair(t)
    show('configure')
  }
  function examples() {
    modal('Simulated examples',`<p>View a completed pair or practise both captures. These scripted examples use no radio and stay outside the material library.</p>
      ${C.cases.map(([name],i)=>`<div class="lab-item split"><div>${esc(name)}</div>${btn('attDemo:'+i,'View')+btn('attPractise:'+i,'Practise','right')}</div>`).join('')}`,'',true)
  }
  function example(index,practise) {
    const [name,category,method]=C.cases[index]
    profile={...newProfile(true),example:index,name,material:name,category,method,location:'Training vessel',created:'2026-01-12T11:00:00.000Z'}
    const r=radios()[1]
    pair=newPair({...r,source:'demo',interface:'simulator',vendor:''})
    delete pair.target.rssi
    if (method==='levels') Object.assign(pair,{floorA:'Lower deck',floorB:'Upper deck',vertical:3,offset:0.5})
    if (practise) return show('configure')
    for (const side of ['reference','obstructed']) pair[side]=C.example(index,side,pair.target)
    pair.summary=M.result(pair)
    profile.pairs.push(pair)
    show('review')
  }
  function configure() {
    const x=pair,p=profile
    const field=(key,name,attrs='')=>input(key,name,x[key],attrs)
    const metres='type="number" min="0" step="any"'
    const areas=(key,title,value)=>`<label>${title}<textarea id="at-${key}" maxlength="2000">${esc(value)}</textarea></label>`
    const presets=[10,15,30,60].map(n=>[n,n+' seconds'])
    const manual=x.target.source==='manual'
    const first=!p.pairs.length
    const t=x.target
    const atSelection=connected && t.source==='link' && address(connected)===t.bssid?connected:null
    return `<div id="at-config">${V.card(`<div class="split"><b>${V.target(x.target)}</b>${btn('attBack',first?'Change target':'Back to results')}</div>
      ${manual?'':`<p>At selection · ${atSelection?'Associated · '+V.dbm(atSelection.rssi)+' · ':''}Width ${fmt(t.width,' MHz')} · Centre ${fmt(t.center,' MHz')} · ${esc(t.interface)} ${esc(t.vendor)}</p>`}
      ${first?`<div class="lab-grid">${input('name','Measurement name',p.name,'required')}${input('location','Project or location',p.location)}
        <label>Method${select('at-method',Object.entries(V.methods),p.method,'Measurement method')}</label>
        ${input('category','Obstruction category',p.category,'required list="at-categories"')}
        <datalist id="at-categories">${['Wall','Partition','Window','Door','Shutter','Deck','Hatch','Floor','Ceiling','Bulkhead','Other'].map(s=>`<option>${s}</option>`).join('')}</datalist>
        ${input('material','Material name',p.material,'required placeholder="e.g. Steel partition"')}
        ${input('thickness','Thickness (mm)',p.thickness,metres)}</div>`:`<h3>${esc(p.name)} · ${esc(p.material)} · ${V.methods[p.method]}</h3>`}
      <div id="at-instructions">${V.placement(p.method)}</div>
      <div class="lab-grid">${field('position','Position name','required')}
      ${manual?'':`<label>Duration${select('at-preset',[...presets,['custom','Custom']],presets.some(([n])=>n===x.duration)?x.duration:'custom','Capture per condition')}</label>
      ${field('duration','Capture (s)','type="number" required min="1" max="600"')}
      ${field('settle','Settling (s)','type="number" required min="0" max="60"')}`}
      ${field('repetitions','Planned pairs on this band','type="number" required min="1" max="50"')}</div>
      <p>${sourceNote(x.target)}</p>`)}
      ${V.card(`<h2>Geometry and conditions</h2>
      <div id="at-levels" class="lab-grid" ${p.method==='levels'?'':'hidden'}>${field('floorA','Reference floor / deck')}${field('floorB','Opposite floor / deck')}
      ${field('vertical','Vertical separation (m)',metres)}${field('offset','Horizontal offset (m)',metres)}</div>
      <div class="lab-grid">${field('height','Measurement height (m)',metres)}${field('mount','AP mounting position')}
        ${field('power','AP power (dBm)','type="number" step="any"')}
        <label>Radios co-located?${select('at-colocated',[['unknown','Unconfirmed'],['yes','Yes'],['no','No']],x.colocated,'Are the radios co-located?')}</label></div>
      <div class="lab-grid">${areas('geometry','AP, obstacle and receiver positions or changes',x.geometry)}
        ${first?areas('construction','Construction notes',p.construction)+areas('notes','Other notes',p.notes):''}</div>
      <details ${x.compensate?'open':''} id="at-distances"><summary>Advanced · AP distances and free-space correction</summary>
        <div class="lab-grid">${field('dA','Reference distance (m)',metres)}${field('dB','Obstructed distance (m)',metres)}</div>
        <label class="check"><input id="at-compensate" type="checkbox" ${x.compensate?'checked':''}>Also show a distance-adjusted estimate</label>
        <p>Use actual three-dimensional distances. Subtracting 20 × log₁₀(dB / dA) approximates free-space loss only. Indoor multipath, antenna patterns and diffraction remain. The observed loss is preserved.</p></details>
      ${doc.plans.length && (!p.simulated||isDemo())?`<details ${floorOf('A')||floorOf('B')?'open':''}><summary>Link positions to survey plans and pins</summary>
        <p>Choose a plan for each position, then click the drawing or choose an existing pin. No survey pins will move.</p>
        <div class="at-columns">${['A','B'].map(k=>`<div><label>${k==='A'?'A · Reference':'B · Obstructed'}${select('at-plan'+k,[['','No plan'],...doc.plans.map(q=>[q.id,q.name])],floorOf(k),'Floor or deck '+k)}</label><div id="at-point${k}">${planView(k,floorOf(k))}</div></div>`).join('')}</div></details>`:''}`)}
      <div class="row">${btn('attReady','Prepare reference','right','primary at-big')}</div></div>`
  }
  function sourceNote(t) {
    return {link:'Connected AP reads can share a driver update. Hardware freshness is unknown. Roaming invalidates the comparison.',
      scan:'Each active scan takes time and may disrupt traffic. Allow longer captures. Repeated cached readings are rejected. With no timestamps, distinct scan levels have uncertain freshness.',
      manual:'Use genuine dBm readings from the same instrument and radio. Timing and freshness cannot be inferred from typed values.',
      demo:'SIMULATED · Scripted readings from a fictional radio. No Wi-Fi access.'}[t.source]
  }
  function floorOf(k) {
    return pair['point'+k]?.planId || (floors.pair===pair.id && floors[k]) || ''
  }
  function planView(k,id) {
    const floor=doc.plans.find(f=>f.id===id)
    if (!floor) return ''
    const pins=doc.measurements.filter(m=>m.plan_id===id)
    const pt=pair['point'+k]
    return `<label>Survey pin${select('at-pin'+k,[['','Place on drawing'],...pins.map(m=>[m.id,'#'+m.id+' · '+m.room])],pt?.pinId,'Survey pin '+k)}</label>
      <div class="at-map"><img id="at-draw${k}" src="${esc(floor.image)}" alt="${esc(floor.name)}" data-action="attMark:${k}" draggable="false">
      ${pt?`<b class="pin" style="left:${pt.x*100}%;top:${pt.y*100}%">${k}</b>`:''}</div>`
  }
  function mark(k,coords=null) {
    const planId=text('plan'+k)
    floors={...floors.pair===pair.id?floors:{pair:pair.id},[k]:planId}
    pair['point'+k]=coords?{planId,...coords}:null
    $('#at-point'+k).innerHTML=planView(k,planId)
  }
  // Any redraw builds this page from the draft, so the draft has to hold whatever has been typed.
  function keep() {
    if (stage!=='configure' || !$('#at-config')) return
    if (!profile.pairs.length) {
      for (const key of ['name','location','material','category','construction','method','notes']) profile[key]=text(key)
      profile.thickness=number('thickness')
    }
    for (const key of ['duration','settle','power','height','offset','vertical','repetitions','dA','dB'])
      if ($('#at-'+key)) pair[key]=number(key)
    for (const key of ['position','mount','floorA','floorB','geometry','colocated']) pair[key]=text(key)
    pair.compensate=$('#at-compensate').checked
  }
  function ready() {
    for (const el of $$('#at-config input')) {
      if (el.closest('#at-levels[hidden]')) continue
      if (!el.checkValidity() || (el.required && !el.value.trim())) {
        if (el.closest('details')) el.closest('details').open=true
        el.focus()
        el.reportValidity()
        return
      }
    }
    if ($('#at-compensate').checked || ['dA','dB'].some(k=>number(k)!=null && number(k)<=0)) {
      $('#at-distances').open=true
      M.distance(number('dA'),number('dB'))
    }
    if (!profile.pairs.length && number('thickness')===0) throw Error('Enter a positive thickness or leave it blank.')
    for (const k of ['A','B']) {
      const chosen=$('#at-plan'+k)?.value
      if (chosen && !pair['point'+k]) throw Error('Choose a pin or mark position '+k+' on its plan.')
      if (!chosen) pair['point'+k]=null // Its plan may have been removed since.
    }
    keep()
    // Hidden for the other methods, so they must not reach the evidence.
    if (profile.method!=='levels') Object.assign(pair,{floorA:'',floorB:'',vertical:null,offset:null})
    prepare('reference')
  }
  function prepare(side) {
    trial=null
    manualText=''
    limit=pair.duration
    seen=new Set()
    for (const cap of [pair.reference,pair.obstructed,...pair.history.map(h=>h.capture)])
      for (const row of cap?.samples||[]) if (row.token && !row.reason && !row.token.startsWith('unverified:')) seen.add(row.token)
    show(side)
  }
  function usable(c) {
    return c?.status==='complete' && c.samples.at(-1)?.freshness!=='cached' && M.stats(c).count>0
  }
  function capturePage() {
    const x=pair, t=x.target, manual=t.source==='manual', b=stage==='obstructed', prior=x[stage]
    const first=M.stats(x.reference)
    const title=`<h2>${b?'B · Obstruction':'A · Reference'} · ${esc(x.position)}</h2>`
    const ref=b?`<b>Reference · ${V.dbm(first.median)} · ${first.count} readings</b>`:''
    const progress=`<div class="split">${title}${ref}</div><p>${V.target(t)}</p>`
    if (session) return V.card(progress+`<div class="split"><h2 id="at-phase" role="status">Preparing…</h2><b id="at-left" role="timer"></b></div>
      <progress id="at-time" aria-label="Capture phase" max="1"></progress>
      <div class="at-summary"><div><small>Current RSSI</small><div class="at-number" id="at-live">–</div><b id="at-state"></b>
        <p id="at-count"></p><p id="at-sd"></p></div><div id="at-history"></div></div>
      <div class="row">${btn('attCancel','Cancel','','at-big')}${btn('attExtend','Extend +15 s','plus','primary at-big')}</div>
      <p>Stay still. Automatic scans paused. Esc cancels. ${sourceNote(t)}</p>`)
    if (trial) {
      const s=M.stats(trial),ok=usable(trial)
      const advice=trial.reason || (trial.samples.at(-1)?.freshness==='cached'?'Last scan returned cached data only. Check the AP and repeat.':
        trial.pendingAtEnd?'A radio read missed the deadline and was excluded. Try a longer window.':
        !s.count?'No valid readings. Check the selected radio and repeat.':
        s.count<5?'Few readings. Repeat with a longer window or use an alternative source in a new profile.':'')
      return V.card(progress+`<div class="at-summary"><div><small>Median RSSI</small><div class="at-number">${V.dbm(s.median)}</div>
        <b>${s.count} valid · ${s.missing} missing or rejected</b><p>${s.fresh} verified fresh · SD ${V.db(s.sd)} · interval ${V.num(s.cadence,' s')}</p></div>
        ${V.plot(b?x.reference:trial,b?trial:null)}</div>
        ${advice?alertBox(advice):''}${prior?alertBox(!ok && usable(prior)?'The previous capture stays in use. Keeping this attempt adds it to the evidence history.':
          'Accepting moves the previous capture into the evidence history.'):''}
        <div class="row">${btn('attRetry','Retry','sync')}${!manual && trial.timeLimit<900?btn('attLonger','Retry +15 s','plus'):''}
        ${btn('attAccept',ok?'Accept capture':'Keep as unusable','check',ok?'primary at-big':'')}${btn('attBack','Discard trial')}</div>${raw(trial,'Inspect trial readings')}`)
    }
    return V.card(progress+V.placement(profile.method,stage)+
      (prior?alertBox('This side has accepted evidence. A replacement will keep the original in history.'):'')+
      (manual?`<label>RSSI values (dBm) · separate readings with spaces, commas or new lines<textarea id="at-readings" placeholder="−47, −46, −48" maxlength="120000">${esc(manualText)}</textarea></label>`:
      `<p>Settle for ${x.settle} s, then hold still for ${limit} s. Space starts the countdown.</p>`)+
      `<div class="row">${btn('attStart',manual?'Check readings':'Start capture','scan','primary at-big')}
      ${btn('attBack',profile.pairs.length?'Back to results':'Configure')}</div><p>${sourceNote(t)}</p>`)
  }
  function paint(c,settling) {
    const last=c.samples.at(-1), s=M.stats(c)
    $('#at-phase').textContent=settling?'Settling · readings excluded':'Measuring · '+V.num(c.elapsed,' s elapsed')
    $('#at-left').textContent=Math.ceil(settling||c.timeLimit-c.elapsed)+' s left'
    $('#at-time').value=settling?1-settling/pair.settle:c.elapsed/c.timeLimit
    $('#at-live').textContent=last?.reason?'–':V.dbm(last?.rssi)
    $('#at-state').textContent=last?.reason || (last?'Target observed · '+(last.freshness==='fresh'?'fresh':'freshness unknown'):'Waiting for target')
    $('#at-count').textContent=s.count+' valid · '+s.fresh+' verified fresh · '+s.missing+' missing / rejected'
    $('#at-sd').textContent='Sample SD '+V.db(s.sd)+' · interval '+V.num(s.cadence,' s')+(s.count<5?' · Consider extending':'')
    $('[data-action="attExtend"]').disabled=c.timeLimit>=900
    const history=$('#at-history')
    if (history.dataset.count!==String(c.samples.length)) {
      history.dataset.count=String(c.samples.length)
      history.innerHTML=stage==='reference'?V.plot(c):V.plot(pair.reference,c)
    }
  }
  async function read(index) {
    const t=pair.target
    if (t.source==='demo') return C.replay(profile.example??1,stage,index,t)
    if (!liveTools()) throw Error('Live Wi-Fi unavailable in this workspace.')
    reading=true
    try {
      if (t.source==='link') return await api().connection(false)
      lastScan=performance.now()
      return C.scanRow((await api().scan()).radios,t)
    } finally { reading=false }
  }
  async function startCapture() {
    if (session || trial) return
    const src=pair.target.source
    if (src==='manual') {
      manualText=text('readings').replaceAll('−','-')
      trial=C.manual(pair.target,manualText)
      return show(stage)
    }
    if (src!=='demo') {
      if (!liveTools()) return toast('Reopen this workspace outside offline training to capture live Wi-Fi.')
      if (refreshing || reading) return toast('A radio query is still in progress. Wait for it to finish.')
      if (src==='scan' && performance.now()+pair.settle*1000<lastScan+5000) return toast('Allow five seconds between scans.')
      busy('Preparing capture','Checking Wi-Fi access…',false)
      try { await access() }
      finally { endBusy() }
    }
    const prior=interval
    let handle
    const finish=c=>{
      clearInterval(handle)
      session=null
      trial=c
      setIntervalSeconds(prior)
      show(stage)
    }
    setIntervalSeconds(0)
    try {
      session=C.session({pair,limit,seen,read,finish,paint})
      draw()
      handle=setInterval(session.tick,200)
      session.tick()
    } catch(e) {
      clearInterval(handle)
      session=null
      setIntervalSeconds(prior)
      draw()
      throw e
    }
  }
  // Preflight a new immutable pair before replacing anything in the document.
  // This protects an existing capture on validation or file-size failure.
  async function commit(next) {
    const pairs=profile.pairs.filter(p=>p.id!==next.id)
    const updated={...profile,pairs:pairs.length===profile.pairs.length?[...pairs,next]:
      profile.pairs.map(p=>p.id===next.id?next:p)}
    const all=profiles().some(p=>p.id===profile.id)?profiles().map(p=>p.id===profile.id?updated:p):[...profiles(),updated]
    const section={version:1,profiles:all,materials:(doc.attenuation?.materials||[]).map(m=>
      m.profileIds.includes(profile.id)?{...m,modified:clock()}:m)}
    working=true
    try {
      if (desktop) await api().flow_check({...doc,attenuation:section})
      doc.attenuation=section
      profile=updated
      pair=next
      await changed()
    } finally { working=false }
  }
  async function accept() {
    if (!trial) return
    const prior=pair[stage], ok=usable(trial)
    // A failed retake is evidence too, but a good reading keeps its place.
    const kept=!ok && usable(prior)
    const next={...pair,[stage]:kept?prior:trial,history:pair.history.slice()}
    if (prior) next.history.push({side:stage,capture:kept?trial:prior})
    next.summary=M.result(next)
    await commit(next)
    trial=null
    if (ok && stage==='reference' && !pair.obstructed) return prepare('obstructed')
    show('review')
  }
  function exclude(i) {
    const x=profile.pairs[i]
    if (x.exclusion) return markExcluded(i,'')
    modal('Exclude position',`<p>Keep all readings for ${esc(x.position)} outside the medians. Record why.</p>${input('reason','Reason','','required')}`,
      btn('close','Cancel')+btn('attReason:'+i,'Exclude','check','primary'))
  }
  async function markExcluded(i,reason) {
    const next={...profile.pairs[i],exclusion:reason}
    if (profiles().includes(profile)) await commit(next)
    else { // An example stays out of the workspace until it is kept.
      profile={...profile,pairs:profile.pairs.map((p,n)=>n===i?next:p)}
      pair=next
    }
    show('review')
  }
  function back() {
    if (trial) {
      trial=null
      return show(stage)
    }
    if (profile.pairs.length) {
      pair=profile.pairs.find(x=>x.id===pair.id)||profile.pairs.at(-1)
      return show('review')
    }
    if (stage==='configure') return home()
    show('configure')
  }
  async function action(cmd,arg,event) {
    switch(cmd) {
      case 'attHome': return home()
      case 'attLibrary': return library()
      case 'attOpen': return review(profiles()[+arg].id)
      case 'attExample': return examples()
      case 'attDemo': case 'attPractise': return example(+arg,cmd==='attPractise')
      case 'attConnected': case 'attRefresh': return refresh(cmd==='attConnected')
      case 'attManual': return manualDialog()
      case 'attUseManual': return manualTarget()
      case 'attPick': return choose(radios()[+arg],isDemo()||simulated()?'demo':'scan')
      case 'attBack': return back()
      case 'attMark': {
        const r=event.target.getBoundingClientRect()
        const bound=n=>Math.max(0,Math.min(1,n))
        return mark(arg,{x:bound((event.clientX-r.left)/r.width),y:bound((event.clientY-r.top)/r.height),pinId:null})
      }
      case 'attReady': return ready()
      case 'attStart': return startCapture()
      case 'attCancel': return session?.cancel()
      case 'attExtend': return session?.extend()
      case 'attAccept': return accept()
      case 'attRetry': case 'attLonger':
        // The trial may already have been extended.
        if (cmd==='attLonger') limit=Math.min(trial.timeLimit+15,900)
        trial=null
        return show(stage)
      case 'attReview': return show('review')
      case 'attPair': pair=profile.pairs[+arg];return show('review')
      case 'attFinish': return show('finish')
      case 'attSave':
        if (!profiles().includes(profile)) await commit(pair)
        // The profile is in the survey now, so Save As will include it.
        if (saveConflict) toast(conflictMessage)
        else if (!saved || dirty) await save()
        return show('review')
      case 'attLink': return AttLibrary.save(profile)
      case 'attExport': return AttLibrary.export(profile)
      case 'attRepeat': case 'attPosition': return repeat(pair.target,cmd==='attPosition')
      case 'attRedo': return prepare(arg)
      case 'attBand':
        filter=frequency=network=message=''
        return show('target')
      case 'attExclude': return exclude(+arg)
      case 'attReason':
        if (!text('reason')) throw Error('Enter an exclusion reason.')
        return markExcluded(+arg,text('reason'))
    }
  }
  document.addEventListener('input',event=>{
    const {id,value}=event.target
    if (id==='at-search') { filter=value; $('#at-rows').innerHTML=radioTable() }
    if (id==='at-duration') $('#at-preset').value='custom'
    if (id==='at-readings') manualText=value
    keep()
  })
  document.addEventListener('change',event=>{
    const {id,value}=event.target
    if (id==='at-method') {
      const category=$('#at-category')
      if (['Wall','Door','Floor'].includes(category.value))
        category.value={sides:'Wall',door:'Door',levels:'Floor'}[value]
      $('#at-levels').hidden=value!=='levels'
      $('#at-instructions').innerHTML=V.placement(value)
    }
    if (id==='at-network' || id==='at-filter-band') {
      network=$('#at-network').value
      frequency=$('#at-filter-band').value
      $('#at-rows').innerHTML=radioTable()
    }
    if (id==='at-duration') $('#at-preset').value=['10','15','30','60'].includes(value)?value:'custom'
    if (id==='at-preset') {
      if (value!=='custom') $('#at-duration').value=value
      else $('#at-duration').select()
    }
    if (/^at-plan[AB]$/.test(id)) mark(id.at(-1))
    if (/^at-pin[AB]$/.test(id)) {
      const pin=value?measure(value):null
      mark(id.at(-1),pin?{x:pin.x,y:pin.y,pinId:pin.id}:null)
    }
    if (id==='at-readings') manualText=value
    keep()
  })
  document.addEventListener('keydown',event=>{
    if (page!=='lab' || dlg.open || working || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key==='Escape' && session) session.cancel()
    if (event.code==='Space' && event.target===document.body && ['reference','obstructed'].includes(stage) &&
        !session && !trial && pair.target.source!=='manual') {
      event.preventDefault()
      perform('attStart',event).catch(failure)
    }
  })
  document.addEventListener('visibilitychange',()=>{if (document.hidden) session?.interrupt()})
  window.addEventListener('pagehide',()=>session?.interrupt())
  return {active,running,simulated,saveState,reset,leave,render,home,library,store,review,action}
})()
