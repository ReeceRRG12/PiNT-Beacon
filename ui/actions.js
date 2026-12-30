function failure(e) {
  const message=String(e.message||e)
  if (dlg.open) {
    dlg.querySelector('.failure')?.remove()
    dlg.querySelector('.body')?.insertAdjacentHTML('beforeend',`<div class="failure">${alertBox(message)}</div>`)
    dlg.querySelector('.failure')?.scrollIntoView({block:'nearest'})
  } else toast(message)
}
function needApp() {
  modal('Open the desktop app', '<p>This offline preview uses simulated data. Launch PiNT Beacon on macOS or Windows for native Wi-Fi readings, file access and reports.</p>',btn('close','OK','','primary'))
}
// Training stays offline even when reviewing a saved live workspace.
function liveTools() {
  return desktop && !prefs.training && !isDemo()
}
const trainingNotice='Training is offline. Load demo for simulated readings or open Beacon normally for live tools.'
let requestingPermission=false
function permissionDialog() {
  if (requestingPermission) return toast('A Wi-Fi access request is still pending.')
  modal('Wi-Fi permissions',`<p>${prefs.platform==='darwin'?
    'Allow PiNT Beacon Radio in Location Services so macOS can return the SSID, BSSID and nearby beacons. Beacon does not request coordinates.':
    'Enable Location services and desktop app access in Windows Settings to read network identifiers.'}</p>
    <p id="permissionStatus">${esc(link.message)}</p>`,btn('settingsOS','System settings')+(prefs.platform==='darwin'?btn('request','Request access','wifi','primary'):''))
}
async function requestWifiAccess() {
  const status=$('#permissionStatus'),owner=generation,origin=page
  if (requestingPermission || !dlg.open || !status) return
  // Each modal replaces the status node. A dismissed prompt must never take
  // over a later dialogue, even if it is another request in the same survey.
  const active=()=>dlg.open && $('#permissionStatus')===status && generation===owner &&
    page===origin && liveTools() && !working && !walkSession
  const button=dlg.querySelector('[data-action="request"]')
  if (!button) return
  requestingPermission=true
  button.disabled=true
  let access
  try {
    access=await api().permission()
  } catch (e) {
    if (active()) throw e
    return
  } finally {
    requestingPermission=false
    button.disabled=false
  }
  if (!active()) return
  status.textContent=access.message
  if (access.permission==='authorised' && page==='map' && error) {
    dlg.close()
    if (!doc.scans.length) setIntervalSeconds(15)
    await scanNow()
  } else await refresh(true)
}
const defaults={theme:'midnight',band:'auto',minRssi:null,duration:10}
let preferenceQueue=Promise.resolve()
function themeTiles() {
  return [['midnight','Midnight'],['daylight','Daylight'],['dusk','Dusk']].map(([key,name])=>
    btn('theme:'+key,`<span class="swatch" aria-hidden="true"><i></i><i></i><i></i></span>${name}${prefs.theme===key?icon('check',16):''}`,
      '','theme-tile',`data-theme="${key}" aria-pressed="${prefs.theme===key}"`)).join('')
}
function settingsDialog() {
  const signals=[['','All signals'],...[-90,-85,-80,-75,-70,-67,-65,-60,-55,-50].map(n=>[n,'≥ '+n+' dBm'])]
  modal('Settings',`<section class="preference-block"><h3>Appearance</h3>
    <div class="theme-options">${themeTiles()}</div></section>
    <section class="preference-block"><h3>Survey defaults</h3>
    <div class="preference-grid">
      <label>Opening band${select('preferred-band',[['auto','Auto · connected band'],...bands.map(b=>[b,b+' GHz'])],prefs.band,'Opening band')}</label>
      <label>Minimum signal${select('min-signal',signals,prefs.minRssi??'','Minimum signal')}</label>
      <label>Sample duration${select('default-duration',[5,10,15,30].map(n=>[n,n+' seconds']),prefs.duration,'Default sample duration')}</label>
    </div>
    <p>Minimum signal filters the map and beacon list. All readings stay in the survey and exports.</p>
    <div class="row">${btn('limits','Survey targets','sliders')}${liveTools()?btn('permission','Wi-Fi permissions','wifi'):''}</div></section>
    <section class="preference-block"><h3>PiNT Beacon ${version}</h3>
    <div class="split">${liveTools()?`<label class="check"><input type="checkbox" id="startup" ${prefs.updates?'checked':''}>Check GitHub for updates on launch</label>
    ${btn('updates','Check for updates','sync')}`:desktop?'Offline · Update checks disabled':'Offline preview · Session settings only'}</div></section>`,
    btn('reset-settings','Restore defaults')+btn('close','Done','check','primary'),true)
}
function updatePreferences(changes) {
  Object.assign(prefs,changes)
  document.documentElement.dataset.theme=prefs.theme
  if ('band' in changes) band=preferredBand(scan())
  if ('duration' in changes) duration=prefs.duration
  if ('theme' in changes && $('.theme-options')) {
    $('.theme-options').innerHTML=themeTiles()
    $('.theme-tile[aria-pressed="true"]').focus({preventScroll:true})
  }
  if (page==='map' || page==='survey' && 'duration' in changes) draw()
  if (!desktop) return
  const {theme,band:openingBand,minRssi,duration:sampleSeconds}=prefs
  // Serialise writes so rapid theme changes cannot finish out of order.
  preferenceQueue=preferenceQueue.then(()=>api().save_preferences({
    theme,band:openingBand,minRssi,duration:sampleSeconds
  })).catch(()=>failure(Error('Could not save settings. Changes will last for this session only.')))
}
function releaseDialog(release) {
  if (!release) return toast('No newer compatible verified release found.')
  modal('PiNT Beacon '+release.tag,`<p>${esc(release.name)} · ${Math.ceil(release.size/1048576)} MiB</p><pre>${esc(release.notes)}</pre>
    <p>Beacon verifies GitHub’s file size and SHA-256. Installation is manual. Save your survey before installing.</p>`,
    btn('close','Not now')+btn('download','Download update','export','primary'))
}
async function download() {
  busy('Downloading update','Choose a folder for the verified package.')
  const tick=setInterval(async()=>{
    const fraction=await api().progress()
    if (dlg.open && $('progress')) $('progress').value=fraction
  },500)
  try {
    const path=await api().download()
    if (path) toast('Verified download saved to '+path)
  } finally {clearInterval(tick);endBusy()}
}
let refreshing=false
let timedScans=[]
function mayRefresh() {
  return !requestingPermission && !walkSession && !labActive && interval>0 && !working && !dlg.open && page==='map' &&
    (!doc.scans.length || scanIndex===doc.scans.length-1)
}
function setIntervalSeconds(seconds) {
  clearInterval(timer)
  interval=prefs.training&&!isDemo()?0:seconds
  timer=interval?setInterval(()=>{
    if (mayRefresh() && !refreshing) scanNow(true).catch(failure)
  },interval*1000):null
}
function useWorkspace(next, opened=false, startOnMap=false) {
  if (walkMode) Walk.reset()
  generation++
  doc=next
  for (const snapshot of doc.scans) prepareIdentities(snapshot)
  labReset(opened)
  quickPending=null
  RF.reset()
  if (opened) for (const m of doc.measurements) for (const test of m.iperf||[])
    if (test.status==='running') test.status='interrupted'
  saved=opened; dirty=false; saveConflict=false; revision=0; error=''; search=''
  timedScans=[];radioColours.clear()
  planId=doc.plans[0]?.id; zoom=1; duration=prefs.duration
  scanIndex=Math.max(doc.scans.length-1,0)
  fromIndex=Math.max(0,scanIndex-1); toIndex=scanIndex
  link=isDemo()?(recent()?.link || {}):{}
  band=preferredBand(recent())
  page=startOnMap || isDemo() || opened && recent()?'map':'survey'
  if (opened && (doc.lab?.experiments.length || doc.attenuation)) page='lab'
  reviewTab='checks'
  clearInterval(pollTimer)
  // Opening evidence for review must never start writing to that file.
  setIntervalSeconds(!opened && !isDemo()?15:0)
  dlg.close()
  draw()
  if (!isDemo() && !opened && !startOnMap) pollSurvey()
}
function pollSurvey() {
  if (!liveTools()) return
  refresh().catch(failure)
  clearInterval(pollTimer)
  pollTimer=setInterval(()=>{if (page==='survey' && !dlg.open) refresh().catch(failure)},2000)
}
function addSnapshot(snapshot, timed) {
  prepareIdentities(snapshot)
  if (timed) {
    // Bound unattended map history without deleting manual or imported scans.
    timedScans.push(snapshot)
    if (timedScans.length>60) {
      const oldest=doc.scans.indexOf(timedScans.shift())
      if (oldest>=0) doc.scans.splice(oldest,1)
    }
  }
  doc.scans.push(snapshot)
  fromIndex=Math.max(0,doc.scans.length-2)
  scanIndex=toIndex=doc.scans.length-1
}
function redrawAfterScan() {
  const field=$('#search')
  const selection=field && field===document.activeElement?[field.selectionStart,field.selectionEnd]:null
  const left=$('#beacons')?.scrollLeft||0
  draw()
  if (selection) {
    $('#search').focus({preventScroll:true})
    $('#search').setSelectionRange(...selection)
  }
  $('#beacons').scrollLeft=left
}
async function scanNow(auto=false, requestAccess=false) {
  if (requestingPermission) return toast('Wait for the Wi-Fi access request to finish.')
  if (walkSession || polling) {
    if (!auto) toast('Wait for the current radio reading or walk to finish.')
    return
  }
  if (prefs.training && !isDemo()) return toast(trainingNotice)
  if (isDemo() && !recent()) return toast(demoNotice)
  if (labActive) return toast('Scanning is paused during a Lab run.')
  if (working || refreshing) return
  const workspaceId=generation, schedule=timer
  const stale=()=>workspaceId!==generation || (auto && (timer!==schedule || !mayRefresh()))
  const room=auto?'':($('#scanroom')?.value.trim()||'')
  const button=$('[data-action=scan]')
  if (auto) {
    refreshing=true
    if (button) {button.disabled=true;button.textContent='Scanning…'}
  } else busy('Scanning channels','Stay in place until the scan completes.',false)
  let repaint=false
  try {
    let result
    if (isDemo()) {
      await wait(550)
      if (stale()) return
      result={time:clock(),radios:recent().radios.map((r,i)=>{
        const rssi=Math.round(Math.max(-90,Math.min(-30,r.rssi+3*Math.sin(i+doc.scans.length))))
        return {...r,rssi,snr:rssi-r.noise,ap_identity:r.ap_identity}
      })}
    } else {
      if (requestAccess && prefs.platform==='darwin') {
        $('#message').textContent='Allow PiNT Beacon Radio to identify nearby networks if macOS asks.'
        const access=await api().permission()
        if (access.permission!=='authorised') {
          setIntervalSeconds(0)
          throw Error(access.message)
        }
        $('#message').textContent='Scanning nearby channels…'
      }
      result=await api().scan()
    }
    if (stale()) return
    const association=await readLink()
    if (stale()) return
    link=association
    const snapshot={...result,link,room}
    if (!doc.scans.length || (band==='all' && !result.radios.some(r=>!bands.includes(r.band))))
      band=preferredBand(snapshot)
    addSnapshot(snapshot,auto)
    error=''; repaint=true
    changed()
  } catch(e) {
    if (stale()) return
    error='Scan failed. '+e.message+(recent()?' The previous scan is still shown.':'')
    repaint=true
  } finally {
    if (auto) {
      refreshing=false
      if (button?.isConnected) {button.disabled=false;button.innerHTML=icon('scan')+'Scan now'}
    } else endBusy()
    if (repaint && page==='map') redrawAfterScan()
  }
}
function fileMenu() {
  modal('Survey files',`<p>${esc(doc.name)} · ${isDemo()?'Simulated data':'Live data'} · ${saved&&!dirty?'Saved':dirty?'Unsaved changes':'In memory'}</p>
    <div id="survey-files" class="files">${prefs.training?'':btn('live','New live survey','plus','primary')}${btn('open','Open survey','folder')+(saveConflict?btn('reopen','Reopen…','sync'):btn('save','Save','save'))+btn('saveas','Save As…','save')+btn('rename','Rename survey','pin')+btn('demo','Load demo','map')}</div>
    <p>${saveConflict?'Autosave is paused. Use Save As to keep a copy, or Reopen to discard your changes and read the survey from disk.':'After the first save, Beacon automatically saves new measurements, scans, notes and tests.'}</p>`)
}
function newSurvey() {
  modal('New live survey',`<label>Survey name<input id="name" placeholder="Site or project name" maxlength="100"></label>
    <p>Your adapter will start reporting its current connection. Use the Frequency map to scan nearby channels. macOS and Windows may require location permission for Wi-Fi details.</p>`,
    btn('close','Cancel')+btn('new','Start live survey','wifi','primary'))
}
async function perform(action, event) {
  const [cmd,arg] = action.split(':')
  if (cmd==='flowNativeStop') return flowNativeStop()
  if (cmd==='avStop') return AV.stop()
  if (cmd==='cancel') {
    cancelled=true
    if (liveTools()) await api().cancel()
    return
  }
  if (working) return
  if (walkSession && !['walk','minus','plus','fit','save','saveas','close'].includes(cmd))
    return toast('Finish the walk first. Your readings stay on this floor.')
  if (AttUI.running() && !['attCancel','attExtend'].includes(cmd))
    return toast('Finish or cancel the capture first. Automatic scanning is paused.')
  if (flowControlBlocked(cmd)) return toast('Finish or close the managed Flow session first.')
  if (action==='page:spectrum' && labActive) {
    if (!confirm('Stop and save the active Lab attempt first? Cancel keeps it running.')) return
    if (labActive.iperf) {
      await ipAction('ipStop')
      while (labActive) await wait(100)
    } else labTick('stop')
    await saveQueue
    if (dirty) return toast('Save the attempt before entering Training.')
  }
  if (labActive && !(labActive.iperf?['ipStop']:['labStop','labCancel','labNote','save','close']).includes(cmd))
    return toast('Stop or cancel the Lab run first. Scanning is paused.')
  if (page==='spectrum') {
    if (cmd==='rf') return RF.action(arg)
    if (cmd==='settings') return modal('Appearance','<div class="theme-options">'+themeTiles()+'</div>',btn('close','Done'))
    if (cmd==='theme') {updatePreferences({theme:arg});RF.paint();return}
    if (!['close','page'].includes(cmd)) return
    if (cmd==='page' && !await RF.leave()) return
  }
  if (cmd.startsWith('att')) return AttUI.action(cmd,arg,event)
  if (cmd.startsWith('av')) return AV.action(cmd)
  if (cmd.startsWith('al')) return AttLibrary.action(cmd,arg)
  if (cmd.startsWith('flow')) return flowAction(cmd,arg)
  if (cmd.startsWith('path')) return pathAction(cmd,arg)
  if (cmd.startsWith('ip')) return ipAction(cmd,arg)
  if (cmd.startsWith('lp')) return labPlanAction(cmd,arg)
  if (cmd.startsWith('lab')) return labAction(cmd,arg)
  if (cmd==='walk') return Walk.action(arg)
  if (!desktop && ['live','open','reopen','permission','updates','import','settingsOS','request'].includes(cmd)) return needApp()
  if (prefs.training && (['live','new','speed','test'].includes(cmd) || cmd==='scan'&&!isDemo())) return toast(trainingNotice)
  if (!liveTools() && ['permission','request','settingsOS','updates','download'].includes(cmd)) return
  if (['live','open','demo','reopen'].includes(cmd)) {
    const current=generation
    await saveQueue
    if (working || walkSession || current!==generation) return
    if (cmd==='reopen') {
      if (!saveConflict || labActive || AttUI.running() || flowControlBlocked(cmd)) return
      if (refreshing) return toast('Wait for the current scan to finish before reopening.')
      if (!confirm('Reopen the survey from disk? This discards all unsaved changes in this window.')) return
    } else if (dirty && !confirm('Discard unsaved changes in the current workspace?')) return
  }
  const m=measure(arg)
  switch(cmd) {
    case 'close': dlg.close();break
    case 'page':
      if (arg==='spectrum') {
        setIntervalSeconds(0)
        clearInterval(pollTimer)
        RF.enter()
      }
      page=arg;draw();window.scrollTo(0,0);if(page==='survey'&&!isDemo()) pollSurvey();break
    case 'band': band=arg;search='';draw();break
    case 'sort': descending=sortBy===arg?!descending:false;sortBy=arg;drawMap();break
    case 'radio': radioDetails(+arg);break
    case 'mapinfo': modal('Reading the map',`<p>Height shows received signal in dBm. Wider shapes use the advertised or reported channel width around the segment centre. The channel axis is in frequency order. A double slash skips the gap between channels 64 and 100.</p>
      <p>A dashed upright marker shows a known primary frequency when width or placement is uncertain. Rows with no frequency or signal stay in the list. The dashed horizontal line is your editable RSSI target.</p>
      <p>On Windows, a faded beacon marked older was not heard in that scan. Its signal is from an earlier one, so Secondary coverage and Compare scans leave it out. The connected AP still appears in Compare scans, but without a signal change.</p>
      <p>Overlaps show shared frequency ranges. They cannot measure airtime, non-Wi-Fi interference or how busy an AP is. Click any beacon to inspect the reported fields.</p>`,btn('limits','Edit targets','sliders'));break
    case 'history': modal('Recorded scans',scanChoices().reverse().map(([i,name])=>btn('show:'+i,esc(name)+' · '+doc.scans[i].radios.length+' beacons','history','history')).join(''));break
    case 'show': scanIndex=+arg;page='map';search='';dlg.close();draw();break
    case 'scan': if (refreshing) return toast('A scan is in progress.');modal('Scan nearby beacons',`<label>Location (optional)<input id="scanroom" maxlength="120" placeholder="e.g. Main entrance" value="${esc(recent()?.room)}"></label><p>${isDemo()?'This scan simulates a change in signal strength.':'An active scan can briefly interrupt Wi-Fi traffic.'}</p>`,btn('close','Cancel')+btn('runscan','Start scan','scan','primary'));break
    case 'runscan': return scanNow()
    case 'project': fileMenu();break
    case 'live': newSurvey();break
    case 'new': {
      const name=$('#name').value.trim()
      if (!name) return $('#name').focus()
      await api().reset_file('live'); useWorkspace(blank(name));break
    }
    case 'demo': if (desktop) await api().reset_file('demo');useWorkspace(example());break
    case 'open': case 'reopen': {
      // Nothing may save until the page holds the new survey.
      const reopen=cmd==='reopen'
      busy('Opening survey',reopen?'Reading the survey from disk…':'Choose a file. A large survey takes a moment to load.',false)
      let found
      try {found=reopen?await api().reopen_file(generation):await api().open_file(generation+1)}
      finally {endBusy()}
      if (found) useWorkspace(found,true)
      break
    }
    case 'rename': modal('Rename survey',`<label>Survey name<input id="name" value="${esc(doc.name)}" maxlength="100"></label>`,btn('renamed','Apply','check','primary'));break
    case 'renamed': if (!$('#name').value.trim()) return;doc.name=$('#name').value.trim();dlg.close();changed();draw();break
    case 'save': case 'saveas': dlg.close();await manualSave(cmd==='saveas');break
    case 'export': {
      if (!desktop) return needApp()
      busy('Preparing report',arg==='html'?'Check names, notes and locations before sharing.':
        'Includes network identifiers and raw readings. Check before sharing.',false)
      try { if (await api().export(doc,arg,arg==='html'?handover():'')) toast('Report saved.') }
      finally {endBusy()}
      break
    }
    case 'settings': settingsDialog();break
    case 'theme': updatePreferences({theme:arg});break
    case 'reset-settings': updatePreferences(defaults);settingsDialog();break
    case 'permission': permissionDialog();break
    case 'request': return requestWifiAccess()
    case 'settingsOS': await api().settings();break
    case 'updates': {
      busy('Checking releases','Looking for a compatible stable version…',false)
      let release
      try {release=await api().check_updates()} finally {endBusy()}
      releaseDialog(release);break
    }
    case 'download': return download()
    case 'capture': prepareSample();break
    case 'link': connectionModal();break
    case 'refresh': await refresh();break
    case 'pin': if(event.shiftKey) prepareSample(m);else pinDetails(m);break
    case 'repeat':
      keepFieldNote()
      prepareSample(m);break
    case 'note': m.note=$('#fieldnote').value;changed();dlg.close();break
    case 'speed': {
      if (isDemo()) return modal('Live survey required','<p>Speed tests send real traffic to a server. Start a live survey and capture a measurement to attach the results.</p>',btn('live','New live survey','plus','primary'))
      keepFieldNote()
      speedPrompt(m);break
    }
    case 'test': if (desktop && !isDemo()) return speedReview(m); break
    case 'import':
      modal('Import floor plan',`<label>Floor name<input id="planname" placeholder="Use filename" maxlength="100"></label>
        ${prefs.pdfImportLimit?alertBox(prefs.pdfImportLimit):
          '<label>PDF page<input type="number" id="pdfpage" min="1" value="1"></label><p>Choose a PDF, PNG or JPEG. A rendered copy of this page stays with the survey.</p>'}`,
        btn('choose','Choose file','folder','primary'))
      break
    case 'choose': return importPlan()
    case 'minus': case 'plus': case 'fit': zoom=cmd==='fit'?1:Math.min(5,Math.max(.5,zoom+(cmd==='plus' ? .25 : -.25)));$('.viewport').fit();break
    case 'dropPlan': if (plan()) removePlanDialog();break
    case 'dropPlanNow': removePlan();break
    case 'review': reviewTab=arg;draw();break
    case 'diff': modal('Beacon comparison',raw(compare(doc.scans[fromIndex],doc.scans[toIndex])[arg],'Both readings'));dlg.querySelector('details').open=true;break
    case 'limits': modal('Survey targets',`<p>Set the minimums for this client and application. These are editable starting points.</p>
      ${[['rssi','Signal (dBm)',-100,-10],['snr','SNR (dB)',0,80],['secondary','Secondary signal (dBm)',-100,-10]].map(([k,title,min,max])=>
        `<label>${title}<input type="number" id="target-${k}" min="${min}" max="${max}" required value="${doc.limits[k]}"></label>`).join('')}`,btn('targets','Apply','check','primary'));break
    case 'targets': {
      const inputs=$$('dialog input')
      if (!inputs.every(el=>el.reportValidity())) return
      for (const el of inputs) doc.limits[el.id.slice(7)]=Number(el.value)
      dlg.close();changed();draw();break
    }
  }
}
document.addEventListener('click',event=>{
  const action=event.target.closest('[data-action]')?.dataset.action
  if (action) perform(action,event).catch(failure)
  else if (!walkMode && event.target.matches('#drawing img')) {
    const rect=event.target.getBoundingClientRect()
    // A click on the outermost pixel can land just outside the image.
    const at=(from,size)=>Math.min(1,Math.max(0,from/size))
    prepareSample({plan_id:planId,x:at(event.clientX-rect.left,rect.width),y:at(event.clientY-rect.top,rect.height)})
  }
})
document.addEventListener('input',e=>{
  if (e.target.id==='search') {search=e.target.value;drawMap()}
  if (e.target.dataset.case) {
    doc.case[e.target.dataset.case]=e.target.value
    dirty=true;revision++;header()
  }
})
document.addEventListener('change',e=>{
  const {id,value,checked}=e.target
  if (id==='preferred-band') updatePreferences({band:value})
  if (id==='min-signal') updatePreferences({minRssi:value===''?null:Number(value)})
  if (id==='default-duration') updatePreferences({duration:Number(value)})
  if (id==='threshold') {threshold=checked;drawMap()}
  if (id==='duration') duration=+value
  if (id==='floor' && !walkSession) {planId=value;zoom=1;if(walkMode) Walk.select();draw()}
  if (id==='auto') {
    setIntervalSeconds(+value)
    if (+value!==interval) {e.target.value=interval;toast(trainingNotice)}
  }
  if (id==='from') {fromIndex=+value;draw()}
  if (id==='to') {toIndex=+value;draw()}
  if (id==='startup') {prefs.updates=checked;api().auto_updates(checked).catch(failure)}
  if (e.target.dataset.case && saved) save()
})
document.addEventListener('mouseover',e=>{
  const id=e.target.closest('[data-radio]')?.dataset.radio
  if (id===focused) return
  focused=id
  $$('[data-radio]').forEach(el=>el.classList.toggle('highlight',el.dataset.radio===id))
  $('#chart')?.classList.toggle('focus',id!=null)
})
document.addEventListener('keydown',e=>{
  if ((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='s'&&!working && !labActive?.iperf) {
    e.preventDefault()
    if (AttUI.running()) return toast('Finish or cancel the capture before saving.')
    if (page==='spectrum') return RF.action('save').catch(failure)
    if (!e.shiftKey || (!labActive && !flowControlBlocked('saveas'))) {
      keepFieldNote(false)
      manualSave(e.shiftKey)
    }
  }
  if (e.key==='Enter' && dlg.open && e.target.nodeName==='INPUT'&&!working && !$('#ip-authorise') && !$('#quick-authorise') && !$('#av-authorise')) dlg.querySelector('footer .primary')?.click()
})
// A page can refuse only the first Esc on a dialog, so stop the key itself. If the
// dialog closes in another way, bring back the only view with progress and Stop.
const heldDialog=()=>working || labActive?.pin
document.addEventListener('keydown',e=>{if (e.key==='Escape' && dlg.open && heldDialog()) e.preventDefault()},true)
dlg.addEventListener('cancel',e=>{if (heldDialog()) e.preventDefault()})
dlg.addEventListener('close',()=>{if (heldDialog() && !dlg.open) dlg.showModal()})
window.addEventListener('resize',()=>{if ($('#chart')) plot(radios());$('.viewport')?.fit()})
async function start() {
  // A screen reader can miss a message in a box that only just appeared, so show it empty and invisible.
  $('#toast').showPopover?.()
  prefs={...defaults,...(desktop?await api().preferences():{})}
  document.documentElement.dataset.theme=prefs.theme
  if (desktop && prefs.training) {
    useWorkspace(blank('Offline session'),false,true)
    await perform('page:spectrum')
    return
  }
  if (desktop && prefs.lab) {
    useWorkspace(blank('Lab'),false,true)
    setIntervalSeconds(0)
    page='lab'
    draw()
  } else if (desktop && prefs.liveMap) {
    useWorkspace(blank('Nearby Wi-Fi'),false,true)
    await scanNow(false,true)
  } else useWorkspace(example())
  if (prefs.updates && page!=='spectrum' && !prefs.lab && !isDemo()) {
    try {
      const release=await api().check_updates()
      if (release && page!=='spectrum' && !walkSession && !working && !dlg.open && !labActive && !AttUI.running()) releaseDialog(release)
    } catch {}
  }
}
if (desktop) window.addEventListener('pywebviewready',()=>start().catch(failure),{once:true})
else start()
