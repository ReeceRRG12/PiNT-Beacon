// A test is a single, reviewed action in Lab. No survey timers or stored permissions.
const AV = (() => {
  let last, review, active
  const examples=avKit.examples, profiles=avKit.profiles
  const canMeasure=()=>liveTools() && !prefs.flowOffline
  const pick=(id,items,value,label)=>`<label>${label}${select('av-'+id,items,value,label)}</label>`
  const check=(id,label,checked=false)=>`<label class="check"><input type="checkbox" id="av-${id}" ${checked?'checked':''}>${label}</label>`
  const numeric=(id,label,value,min,max)=>`<label>${label}<input id="av-${id}" type="number" min="${min}" max="${max}" step="1" value="${esc(value)}"></label>`
  const value=id=>$('#av-'+id).value
  const number=id=>$('#av-'+id).valueAsNumber
  const checked=id=>!!$('#av-'+id)?.checked
  const direction=r=>r.direction==='encoder_to_decoder'?'Encoder → decoder':'Decoder → encoder'
  const format=(n,unit='')=>n==null || n===''?'Unavailable':(typeof n==='number'?String(+n.toFixed(6)):String(n))+unit
  const mbps=n=>format(n,' Mbps')
  const routeText=p=>`${p.kind} · ${p.interface} · ${p.client} ↔ ${p.peer}${p.port?':'+p.port:''}${p.gateway?' via '+p.gateway:''}`

  function setup(previous) {
    review=null
    const scenario=previous?previous.scenario:(canMeasure()?null:'edge')
    const live=scenario===null
    const modes=Object.entries(examples.cases).map(([key,item])=>[key,'Simulate · '+item.label])
    if (canMeasure()) modes.unshift(['live','Measure a live path'])
    const s=previous?.settings||{...examples.defaults,...examples.cases[scenario]?.settings,...(live?{local:'decoder'}:{})}
    modal('AV video path',`<div class="lab av" id="av-setup">
      <div class="split"><span class="tag ${live?'':'warn'}">${live?'LIVE · Requires review':'SIMULATED · No traffic'}</span>
      <div class="row">${last?btn('avLast','Last result','history'):''}${btn('avImport','Import AV JSON','folder')}</div></div>
      <div class="lab-grid">
        ${pick('scenario',modes,scenario||'live','Test source')}
        <label>Location<input id="av-location" maxlength="120" placeholder="e.g. Stage left, row 4" value="${esc(previous?.location)}"></label>
      </div>
      ${live?`<div class="lab-grid">
        <label>Local interface<select id="av-source"><option value="">Loading…</option></select></label>
        <label>Peer IPv4<input id="av-peer" placeholder="192.168.1.20" value="${esc(previous?.peer)}"></label>
        ${numeric('port','Peer port',previous?.port??5201,1,65535)}
        ${numeric('control','Flow AV control port',previous?.control??5212,1,65535)}</div>
        <div class="row">${btn('avRefresh','Refresh interfaces','sync','plain')}
        ${check('manual','Choose another iPerf3 executable',previous?.manual)}</div>
        ${prefs.platform==='win32'?check('windows','Enable experimental Windows live test'):''}
        <p>Use a supervised Flow AV peer with matching settings and the opposite laptop position. Paste its one-use invitation at review. Ordinary iPerf3 servers lack the required supervision.</p>`:''}
      <h3>Video budget</h3>
      <div class="lab-grid">
        ${pick('profile',Object.entries(profiles),s.profile,'DM-NVX-363 pair or custom')}
        ${numeric('rate','Bitrate (Mbps)',s.bitrate_mbps??400,1,950)}
        ${pick('mode',[['quick','Quick profile check'],['search','Stepped search']],s.mode,'Method')}
        ${numeric('reserve','Headroom (%)',previous?.reserve??15,1,90)}
        ${numeric('ceiling','UDP ceiling (Mbps)',s.ceiling_mbps,1,940)}
        ${pick('local',[['decoder','Decoder end'],['encoder','Encoder end']],s.local,'Laptop position')}
        ${pick('direction',[['forward','Encoder → decoder'],['reverse','Decoder → encoder']],s.reverse?'reverse':'forward','Direction')}
      </div>
      <p id="av-hint" role="status"></p>
      <small>One paced UDP stream · 5 s probes · 30 s confirmation · 5% extra AV allowance. Stop is available throughout. Reserve 15% for Flow v1 examples.</small>
    </div>`,btn('close','Cancel')+btn('avReview',live?'Review test':'Review simulation','right','primary'),true)
    $('#av-scenario').onchange=()=>{
      const name=value('scenario')
      setup({location:value('location'),scenario:name==='live'?null:name})
    }
    $('#av-setup').oninput=update
    update()
    if (live) sources(previous?.source).catch(failure)
  }

  async function sources(selected) {
    const list=$('#av-source')
    if (!list || !canMeasure()) return
    list.disabled=true
    list.innerHTML='<option value="">Choose Wi-Fi or Ethernet</option>'
    try {
      const items=await api().av_sources()
      if (!dlg.open || list!==$('#av-source')) return
      for (const item of items) {
        const option=new Option(item.interface+' · '+item.address,item.address)
        option.dataset.adapter=item.interface
        list.add(option)
      }
      if (selected) list.value=selected
      else if (items.length===1) list.value=items[0].address
      if (!items.length) throw Error('No eligible interface. Check the adapter and refresh.')
    } finally { list.disabled=false }
  }

  function update() {
    const profile=value('profile'),fixed=profile==='fixed'
    $('#av-rate').parentElement.hidden=!fixed && profile!=='custom'
    $('#av-rate').min=fixed?200:1
    const upload=(value('local')==='encoder')===(value('direction')==='forward')
    const hint=$('#av-hint')
    hint.textContent=(upload?'iPerf3 upload':'iPerf3 download (−R)')+' · '+(value('direction')==='reverse'?'Reverse evidence gives no forward recommendation.':
        fixed?'Choose 200 to 950 Mbps. Below 350 Mbps, fixed 4K60 can go black.':
        profile==='custom'?'Generic 1 to 950 Mbps. No device recommendation.':'Only the measured path is assessed.')
  }

  function request() {
    const named=value('scenario'), live=named==='live', profile=value('profile')
    return {location:value('location').trim(),scenario:live?null:named,reserve:number('reserve'),
      settings:{profile,bitrate_mbps:['fixed','custom'].includes(profile)?number('rate'):null,
        mode:value('mode'),ceiling_mbps:number('ceiling'),local:value('local'),reverse:value('direction')==='reverse'},
      ...(live?{source:value('source'),interface:$('#av-source').selectedOptions[0]?.dataset.adapter,
                peer:value('peer').trim(),port:number('port'),control:number('control'),
                experimental:checked('windows'),manual:checked('manual')}:{})}
  }

  async function prepare() {
    if (!$('#av-setup')) return
    if (refreshing) throw Error('Wait for the current scan to finish.')
    const config=request()
    if (!config.scenario && !Number.isInteger(config.control)) throw Error('Enter a control port.')
    if (!config.scenario && (!canMeasure() || !config.source)) throw Error('Choose an available local interface.')
    const form=$('#av-setup'), button=$('[data-action=avReview]')
    button.disabled=true
    try {
      const result=await api().av_review(config)
      if (!result || !dlg.open || form!==$('#av-setup') || JSON.stringify(config)!==JSON.stringify(request())) return
      review={...result,config}
      const {plan:p,route,engine}=result, settings=config.settings, peak=p.rates.at(-1)
      const rates=p.rates.join(' → ')
      const warnings=route && (route.unstable || route.kind==='Wi-Fi' && (!route.bssid || !route.channel))
      const approval=check('authorise',route?'I authorise this load on an isolated network or during a maintenance window.':'I understand the isolated network or maintenance window requirement. Replay offline only.')
      modal('Review AV video path',`<div class="lab av">
        <span class="tag warn">${route?'LIVE · Network load':'SIMULATED · No traffic'}</span>
        <h3>${esc(config.location||'Unlabelled location')} · ${direction(p)}</h3>
        <p>${esc(profiles[settings.profile])} · ${p.target} Mbps target · ${config.reserve}% reserve + 5% AV allowance</p>
        ${config.control?`<p>Supervised Flow AV · TCP control ${config.control} · Shared probes use 15% reserve. Beacon applies ${config.reserve}% locally.</p>`:''}
        <p>Laptop at ${settings.local} · iPerf3 ${p.transfer} · ${route?esc(routeText(route)):esc(examples.cases[config.scenario].label)}</p>
        ${route?.kind==='Wi-Fi'?radio(route):''}
        ${engine?`<small>iPerf3 ${esc(engine.version)} · ${esc(engine.path)}</small>`:''}
        ${facts([['Peak UDP',mbps(peak)],['Tagged Ethernet estimate',mbps(p.wire)],['Maximum load time',p.seconds+' s'],['Hard deadline',p.wall+' s']])}
        <p>One paced UDP stream · 1,200 B payload · ${settings.ceiling_mbps} Mbps ceiling</p>
        <p>5 s at ${rates} Mbps. Confirm for 30 s. Up to ${p.trials} trials including repeats. Stop on sustained loss, missing feedback or a path change.</p>
        ${peak*.99*(100-config.reserve)<p.target*105?alertBox('At 99% delivery this plan cannot cover the chosen headroom. Check the ceiling or use a stepped search.'):''}
        ${warnings?alertBox('Cannot verify a single AP and channel. Check radio permissions and review again.'):''}
        ${route?alertBox('This load can disrupt existing traffic. Confirm peer capacity and permission first.'):''}
        ${config.control?'<label>Private Flow AV invitation<input id="av-invite" type="password" maxlength="110" autocomplete="off" spellcheck="false" placeholder="Paste once from the approved peer"></label>':''}
      </div>`,approval+btn('avEdit','Edit')+btn('avStart',route?'Start AV test':'Start simulation','right','primary','disabled'),true)
      $('#av-authorise').onchange=()=>{
        const valid=!config.control || /^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/.test(value('invite').trim())
        $('[data-action=avStart]').disabled=!!warnings || !checked('authorise') || !valid
      }
      if (config.control) {
        const invite=$('#av-invite')
        dlg.addEventListener('close',()=>{invite.value=''}, {once:true})
        invite.oninput=()=>{
          $('#av-authorise').checked=false
          $('[data-action=avStart]').disabled=true
        }
      }
    } finally { button.disabled=false }
  }

  async function start() {
    if (!review || !checked('authorise') || $('[data-action=avStart]').disabled) return
    if (refreshing) throw Error('Wait for the current scan to finish.')
    const {ticket,route,plan}=review
    const invitation=$('#av-invite')?.value.trim()||null
    review=null
    active=ticket
    working=true
    modal(route?'AV video path':'SIMULATED · AV video path',`<p id="av-progress" role="status">Preparing · Up to ${plan.rates.at(-1)} Mbps</p>
      <progress aria-label="Testing"></progress>`,btn('avStop','Stop','close','primary'))
    dlg.querySelector('[data-action=close]').disabled=true
    let pending=false
    const poll=setInterval(async()=>{
      if (pending || !$('#av-progress')) return
      pending=true
      try {
        const message=await api().av_progress(ticket)
        if (message && active===ticket && !$('#av-progress')?.dataset.stopping) $('#av-progress').textContent=message
      } catch {} finally { pending=false }
    },200)
    try {
      last=await api().av_run(ticket,true,invitation)
      show(last)
    } catch (e) {
      modal('AV test unavailable',alertBox(e.message||e),btn('close','Done')+btn('avOpen','New review'))
    } finally {
      clearInterval(poll)
      active=null
      working=false
    }
  }

  async function stop() {
    if (!active || !$('#av-progress')) return
    $('#av-progress').dataset.stopping='1'
    $('#av-progress').textContent='Stopping…'
    await api().av_stop(active)
  }

  function radio(row) {
    const items=[['SSID',row.ssid],['BSSID',row.bssid],['Channel',row.channel],['Band',row.band,' GHz'],
      ['Signal',row.rssi,' dBm'],['Noise',row.noise,' dBm'],['Tx',row.tx_rate,' Mbps'],['Rx',row.rx_rate,' Mbps']]
    return `<div class="av-radio">${items.map(([k,v,u])=>`<span><small>${k}</small> ${esc(format(v,u))}</span>`).join('')}</div>`
  }

  function readings(sample) {
    const rows=[sample.before,...sample.during,sample.after]
    const wifi=rows.some(r=>r.kind==='Wi-Fi')
    const flag=sample.flags.map(k=>avKit.changes[k]).join(' ')
    return `<details class="av-samples"><summary>${sample.socket?'Socket verified':'Socket unverified'} · ${wifi?'Radio and route':'Route'} · ${rows.length} observations</summary>
      ${flag?alertBox(flag):''}${rows.map((row,i)=>`<p><b>${i===0?'Before':i===rows.length-1?'After':'During'}</b>
        · ${esc(row.time||'Time withheld')} · ${esc(row.kind)} · ${esc(row.interface||'Unavailable')} · ${esc(row.client||'Unavailable')}</p>
        ${row.kind==='Wi-Fi'?radio(row):''}`).join('')}</details>`
  }

  function pathSummary(doc) {
    const p=doc.path
    if (!p) return '<p>No interface or radio readings accompany this report.</p>'
    const flags=[...new Set(doc.samples.flatMap(s=>s.flags))]
    const warning=flags.map(k=>avKit.changes[k]).join(' ')
    const observations=doc.samples.flatMap(s=>[s.before,...s.during,s.after])
    const first=observations[0], end=observations.at(-1)
    const wireless=p.kind==='Wi-Fi'
    const summary=wireless && first && end?`<div class="av-radio">${[
      ['Signal','rssi',' dBm'],['Noise','noise',' dBm'],['Channel','channel',''],['Band','band',' GHz'],
      ['Tx','tx_rate',' Mbps'],['Rx','rx_rate',' Mbps'],['AP','bssid','']].map(([name,k,u])=>
        `<span><small>${name}</small> ${esc(format(first[k],u))} → ${esc(format(end[k],u))}</span>`).join('')}</div>`:''
    return `<h3>${esc(routeText(p))}</h3>
      ${warning?alertBox(warning):observations.length?'<p>No path change observed in the samples.</p>':''}
      ${wireless?'<p>First → last observation. Link rates are PHY readings. Changes between samples can be missed.</p>':''}
      ${summary}`
  }

  function profilesFit(r) {
    if (r.settings.profile==='custom') return '<p>Custom load only. No NVX profile is inferred.</p>'
    if (r.recommended_mbps==null) return ''
    const rows=Object.entries(profiles).filter(([k])=>!['custom','fixed'].includes(k))
    return `<h3>DM-NVX-363 · Pixel Perfect Processing</h3>
      <div class="av-fit">
        <div><b>Fixed</b><span>${r.fixed_range_mbps.join(' to ')} Mbps</span></div>
        ${rows.map(([key,name])=>`<div><span>${esc(name)}</span>${r.eligible_profiles.includes(key)?'<b>Fits</b>':'<small>Over budget</small>'}</div>`).join('')}
      </div><p>Adaptive rates follow the input format. Variable uses its peak. Fixed 4K60 below 350 Mbps can go black.</p>`
  }

  function trials(doc) {
    const items=doc.result.trials
    if (!items.length) return '<p>No trials recorded.</p>'
    return `<h3>Trial evidence</h3><div class="lab-scroll" tabindex="0" aria-label="UDP trials">
      <table><thead><tr><th>Trial</th><th>Request</th><th>Sent</th><th>Received</th><th>Lost</th><th>Loss</th><th>Jitter</th><th>Verdict</th></tr></thead>
      <tbody>${items.map((t,i)=>{
        const w=t.worst_interval
        const showReason=t.status!=='clean'||!['All receiver checks passed.','Free text withheld.'].includes(t.reason)
        return `<tr><td>${t.phase} · ${format(t.observed_s)}/${t.duration_s} s</td>
          <td>${t.requested_mbps}</td><td>${format(t.sender_mbps)}</td><td>${format(t.receiver_mbps)}</td>
          <td>${format(t.lost_packets)}</td><td>${format(t.loss_percent,'%')}</td><td>${format(t.jitter_ms,' ms')}</td>
          <td class="${t.status==='clean'?'av-good':'av-warn'}">${t.status}</td></tr>
          <tr><td colspan="8" class="av-detail">${w?`Worst ${format(w.start_s)} to ${format(w.end_s)} s · ${mbps(w.receiver_mbps)} received · ${format(w.lost_packets)} lost · ${format(w.loss_percent,'%')} loss · ${format(w.jitter_ms,' ms')} jitter`:'Worst interval unavailable'}
          ${showReason?`<br>${esc(t.reason)}`:''}${doc.samples[i]?readings(doc.samples[i]):''}</td></tr>`
      }).join('')}</tbody></table></div>`
  }

  function show(item) {
    const doc=item.document,r={...doc.result,...item.budget},s=r.settings,sim=r.source==='simulated'
    const verdict={fits:'Target fits',insufficient_headroom:'Insufficient headroom',failed:'No clean confirmation',
      inconclusive:'No recommendation',reverse_only:'Reverse only · No forward recommendation'}[r.profile_verdict]
    const shared=r.schema==='pint.av.result/1'
    const origin=sim?'SIMULATED · No network measurement':item.imported?'Imported measurement · Source unverified':'Measured by Beacon'
    modal('AV video path result',`<div class="lab av">
      <div class="split"><span class="tag ${sim?'warn':''}">${origin}</span>
        <small>${doc.redacted?'Redacted · ':''}${esc(doc.location||'Location unavailable')}</small></div>
      <h3 class="av-verdict">${verdict} · ${r.target_mbps} Mbps</h3>
      <p>${esc(profiles[s.profile])} · ${direction(r)} · Laptop at ${s.local} · iPerf3 ${r.iperf_direction}</p>
      <div class="av-stats">${facts([['Working bitrate',mbps(r.recommended_mbps)],['Confirmed rate (30 s)',mbps(r.highest_clean_mbps)],
        ['Clean 5 s probe',mbps(r.highest_clean_probe_mbps)],['Target headroom',format(r.headroom_percent,'%')]])}</div>
      <p>${esc(r.outcome)} · ${esc(r.reason)} ${r.ceiling_reached_cleanly?'Ceiling clean. The true limit remains unknown.':''}</p>
      <p>${s.mode==='quick'?'Quick check':'Stepped search'} · ${s.ceiling_mbps} Mbps ceiling · ${format(r.load_s,' s')} observed · ${mbps(r.confirmed_payload_mbps)} confirmed payload floor</p>
      <small>Allow 5% extra for AV and reserve ${doc.reserve_percent}% of the lowest confirmed rate. Round down to whole Mbps.</small>
      ${item.budget?`<p>Flow’s original 15% budget · ${mbps(doc.result.recommended_mbps)}. The figures above use Beacon’s ${doc.reserve_percent}% reserve.</p>`:''}
      ${r.measurement?`<p>Flow AV · ${esc(r.measurement.started_utc)} · ${esc(r.measurement.client_ip)} ↔ ${esc(r.measurement.peer_ip)} · Port ${r.measurement.port} · Control ${r.measurement.control_port} · Receiver at ${r.measurement.supervised_by}</p>`:''}
      ${pathSummary(doc)}
      ${profilesFit(r)}
      ${alertBox('Only this path and direction are assessed. A Wi-Fi test cannot qualify a separate wired NVX installation. Unicast cannot certify an encoder, decoder, multicast delivery or picture quality.')}
      ${item.key?`<div class="av-share">
        ${check('redact','Redact location, addresses, ports, AP identity, timestamps and free text',true)}
        <div class="row">${btn('avBeacon','Export Beacon JSON','export')}${shared?btn('avFlow','Export Flow AV v1','export','',sim?'':'disabled'):''}</div>
        <small>${shared?(sim?'Flow v1 keeps the simulated measurements. Redaction removes free text and replaces custom scenario names.':'Live Flow v1 requires the original addresses, ports and timestamp. Clear redaction to export it.'):'This plan uses Beacon JSON.'} Redacted Beacon JSON removes timestamps, ports and location, replaces addresses and radio identifiers with aliases and keeps trial measurements. Export before replacing this result or closing Beacon.</small></div>`:''}
      ${trials(doc)}
      <p>Rates in decimal Mbps. Clean requires ≥99% sent and received overall, ≥95% received per full interval, zero loss and ≤1 ms jitter. A final fragment under 50 ms counts with the last full interval for throughput. Its loss and jitter still count separately. Worst interval puts a second with no packets first, then ranks loss, jitter and lowest throughput.</p>
    </div>`,btn('close','Done')+(desktop?btn('avOpen','New test','right','primary'):''),true)
    dlg.classList.add('av-result')
    if (!sim && shared) $('#av-redact').onchange=()=>{$('[data-action=avFlow]').disabled=checked('redact')}
  }

  async function action(cmd) {
    if (cmd==='avExample') return show({document:avKit.sample})
    if (!desktop || page!=='lab') return
    if (cmd==='avOpen') return setup()
    if (cmd==='avLast' && last) return show(last)
    if (cmd==='avEdit' && review) return setup(review.config)
    if (cmd==='avRefresh') return sources()
    if (cmd==='avReview') return prepare()
    if (cmd==='avStart') return start()
    if (cmd==='avImport') {
      const imported=await api().av_import(value('location').trim())
      if (imported) {
        review=null
        last={...imported,imported:true}
        show(last)
      }
    }
    if ((cmd==='avFlow' || cmd==='avBeacon') && last && $('#av-redact')) {
      if (await api().av_export(last.key,cmd==='avFlow',checked('redact'))) toast('AV report saved.')
    }
  }
  return {action,stop,reset(){last=review=null}}
})()
