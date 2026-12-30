const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const fmt = (v,unit='') => v == null || v === '' ? '–' : esc(v)+unit
// Normalise for search only. Original SSIDs and notes remain distinct.
const searchText = value => value.normalize('NFC').toLowerCase()
// Match beacon.reports._survey_time. Date.parse alone assumes local time
// for unzoned strings, normalises invalid days and loses sub-ms precision.
function reportUTC(value) {
  if (typeof value!=='string') return null
  const parts=/^(\d{4}-\d\d-\d\d)[T ]([01]\d|2[0-3]):([0-5]\d:[0-5]\d)(\.\d{1,9})?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.exec(value)
  if (!parts) return null
  const [,date,hour,rest,fraction='',zone]=parts
  const offset=zone.length===5?zone.slice(0,3)+':'+zone.slice(3):zone
  const instant=new Date(date+'T'+hour+':'+rest+offset)
  if (date.startsWith('0000') || !(instant.getUTCFullYear()>=1 && instant.getUTCFullYear()<=9999) ||
      new Date(date).toISOString().slice(0,10)!==date) return null
  return instant.toISOString().slice(0,19)+fraction+'Z'
}
function dateTime(value,full=false) {
  const utc=reportUTC(value)
  if (!utc) return 'Time unverified'
  return new Date(utc.slice(0,19)+'Z').toLocaleString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'short',
    ...(full?{day:'numeric',month:'short',year:'numeric'}:{})})
}
const wait = n => new Promise(resolve => setTimeout(resolve,n))
const clock = () => new Date().toISOString()
// Compare typed and observed BSSIDs in one form. Keep the original text for display.
function bssidKey(text) {
  const key=text.toLowerCase()
  if (/^[0-9a-f]{4}(?:\.[0-9a-f]{4}){2}$/.test(key)) return key.match(/[0-9a-f]{2}/g).join(':')
  return key.replaceAll('-',':')
}
// A locally administered unicast address is still usable for comparison.
// Keep this rule in step with _observed_ap in beacon/reports.py.
function radioBssid(r) {
  const raw=r?.bssid
  if (typeof raw!=='string' || (raw.includes(':') && raw.includes('-'))) return ''
  const key=bssidKey(raw)
  return /^[\da-f][02468ace](?::[\da-f]{2}){5}$/.test(key) && key!=='00:00:00:00:00:00'?key:''
}
function observedAP(r) {
  return r?.status==='connected' && !r.link_warning && r.freshness!=='cached'?radioBssid(r):''
}
const api = () => window.pywebview.api
const icons = {
 video:"M3 5h12v14H3zM15 10l6-4v12l-6-4",
 signalLoss:'M3 18V6m4 9V9m5-6v18m5-8v-2m4 3v-4',
 spectrum:'M3 19h18M4 15v-2m4 2V7m4 8V4m4 11V9m4 6v-4',
 lab:'M9 3h6m-5 0v7L4 19a1.3 1.3 0 0 0 1 2h14a1.3 1.3 0 0 0 1-2l-6-9V3M8 14h8',
 survey:'M12 22s7-7 7-13a7 7 0 1 0-14 0c0 6 7 13 7 13Z M15 9a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
 map:'M2 19h20M3 16q4 0 5-8t5 0 4 8M11 16q1-6 4-6t4 6h2',
 review:'M9 4H5v17h14V4h-4M9 2h6v4H9zM8 11l1 1 2-2m2 1h3m-8 5 1 1 2-2m2 1h3',
 folder:'M2 6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20',
 down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6', up:'M12 20V4l-5 5m5-5 5 5',
 arrow:'M12 4v16l-5-5m5 5 5-5', plus:'M5 12h14M12 5v14', minus:'M5 12h14',
 gear:'M9 5l1-3h4l1 3 3 1 2-1 2 4-2 2v2l2 2-2 4-2-1-3 1-1 3h-4l-1-3-3-1-2 1-2-4 2-2v-2L2 9l2-4 2 1zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
 scan:'M4.5 4.5a10.6 10.6 0 0 0 0 15m15 0a10.6 10.6 0 0 0 0-15M8 8a5.7 5.7 0 0 0 0 8m8 0a5.7 5.7 0 0 0 0-8M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 sync:'M20 4v6h-6m6 0A8 8 0 0 0 5 7m-1 13v-6h6m-6 0a8 8 0 0 0 15 3',
 search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 6 5 5',
 wifi:'M2 8a16 16 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 16a4.5 4.5 0 0 1 6 0m-3 4h.01',
 close:'m6 6 12 12M6 18 18 6', save:'M4 3h12l5 5v13H3V3zM8 3v6h7V3M7 21v-8h10v8',
 export:'M12 3v12l-5-5m5 5 5-5M4 15v5h16v-5', info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10v.2',
 sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z',
 pin:'M12 21V10m4-4a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 history:'M3 5v5h5m-5 0a9 9 0 1 1 1 7m8-10v5l3 2',
 check:'M4 12l5 5L20 6', image:'M3 4h18v16H3zM3 18l6-6 4 4 3-3 5 5M16 9a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
}
function icon(name, size=17) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="${icons[name]}"/></svg>`
}
function btn(action,label='',symbol='',cls='',attrs='') {
  return `<button type="button" data-action="${action}" class="${cls}" ${attrs}>${symbol?icon(symbol):''}${label}</button>`
}
function select(id, items, value, title) {
  return `<select id="${id}" aria-label="${esc(title)}" title="${esc(title)}">${items.map(([k,v])=>`<option value="${esc(k)}" ${String(k)===String(value)?'selected':''}>${esc(v)}</option>`).join('')}</select>`
}
const logo = `<img src="${$('link[rel="icon"]').href}" width="36" height="36" alt="">`
const dlg = $('#dialog')
let doc, page='map', reviewTab='checks', band='5', sortBy='rssi', descending=true, search='', threshold=true
let link={}, planId, zoom=1, duration=10, saved=false, dirty=false, working=false, cancelled=false
let scanIndex=0, interval=0, timer, pollTimer, nextToast, focused=null, prefs={}, generation=0, error=''
let fromIndex=0, toIndex=1, polling=false, saveQueue=Promise.resolve(), revision=0, saveConflict=false
let walkMode=false, walkSession=null
const isDemo = () => doc.mode === 'demo'
const scan = () => doc.scans[scanIndex]
const recent = () => doc.scans.at(-1)
const demoNotice = 'This demo has no recorded scan with a Wi-Fi link. Choose Load demo in Survey files to practise.'
const plan = () => doc.plans.find(p=>p.id===planId)
const measure = id => doc.measurements.find(m=>m.id===+id)

function header() {
  const banner=$('#save-conflict')
  banner.hidden=!saveConflict
  if (saveConflict) {
    const inSpectrum=page==='spectrum'
    for (const button of banner.querySelectorAll('button'))
      button.hidden=inSpectrum || (!!walkSession && button.dataset.action==='reopen')
    $('#conflict-hint').textContent=inSpectrum?'Leave Spectrum to use Save As or Reopen.':
      walkSession?'Save As keeps a copy. Finish the walk before reopening.':
      'Save As keeps a copy. Reopen discards your edits and loads the file from disk.'
  }
  const spectrumLabel=$('#rf-origin')?.textContent||''
  if ($('#lab-saved')) $('#lab-saved').textContent=AttUI.active()?AttUI.saveState():labSaveStatus()
  $('header').innerHTML = `<div class="brand">${logo}<span>PiNT <b>Beacon</b></span></div>
    <nav>${[['survey','Survey'],['map','Frequency map'],['review','Review'],['lab','Lab'],['spectrum','Spectrum']].map(([id,label])=>
      btn('page:'+id,label,id,page===id?'active':'')).join('')}</nav>
    <div class="row tools">
      ${page==='spectrum'?'<span class="tag warn" id="rf-origin"></span>':page==='lab' && (isDemo() || labExperiment()?.simulated || AttUI.simulated()) ? '<span class="tag warn">SIMULATED</span>' :
        prefs.training?`<span class="tag warn">${isDemo()?'SIMULATED':'Offline training'}</span>`:
        isDemo()?btn('live','<i></i>Demo data'+(desktop?'<span class="startlive">Go live</span>':''),'','demo','title="Start a live survey"'):`<span class="status"><i></i>Live mode</span>`}
      ${page==='spectrum'?'':btn('project',`<span>${esc(doc.name)}${dirty?' *':''}</span>${icon('down',14)}`,'folder','plain project','title="Survey files"')}
      ${btn('settings','','gear','square plain','aria-label="Settings" title="Settings"')}
    </div>`
  if ($('#rf-origin')) $('#rf-origin').textContent=spectrumLabel
}
function draw() {
  header()
  if (page==='spectrum') return RF.render()
  $('#page').innerHTML = page==='map' ? mapPage() : page==='survey' ? surveyPage() : page==='lab' ? labPage() : reviewPage()
  if (page==='map') drawMap()
  if (page==='survey') enablePan()
  if (page==='lab' && $('[data-flow-timeline]')) flowBindTimeline(flowSelected(labExperiment()))
}
function heading(title, subtitle, controls='') {
  return `<div class="heading split"><div><h1>${title}</h1><div class="sub">${subtitle}</div></div><div class="row">${controls}</div></div>`
}
function modal(title, content, buttons='',wide=false) {
  dlg.className = wide?'wide':''
  dlg.innerHTML = `<div class="split"><h2>${esc(title)}</h2>${btn('close','','close','square plain','aria-label="Close"')}</div>
    <div class="body">${content}</div>${buttons?`<footer>${buttons}</footer>`:''}`
  if (!dlg.open) dlg.showModal()
  dlg.scrollTop=0
  dlg.querySelector('input:not([type=checkbox])')?.focus()
}
function toast(text) {
  const box=$('#toast')
  let copy
  if (box.showPopover) {
    // Reopen above any modal that was shown more recently.
    if (box.matches(':popover-open')) box.hidePopover()
    box.showPopover()
  } else {
    // Before WebKit 17, a modal covers even fixed elements outside it.
    $('.dialog-toast')?.remove()
    if (dlg.open) {
      copy=document.createElement('div')
      copy.className='dialog-toast show'
      copy.setAttribute('role','status')
      dlg.append(copy)
      copy.textContent=text
    }
  }
  // A busy dialogue can close immediately after reporting its result.
  box.textContent = text
  box.classList.add('show')
  clearTimeout(nextToast)
  nextToast = setTimeout(()=>{box.classList.remove('show');copy?.remove()},4900)
}
function alertBox(message) {
  return `<div class="notice">${icon('info')}<span>${esc(message)}</span></div>`
}
function facts(items) {
  return `<div class="facts">${items.map(([label,value])=>`<div><small>${esc(label)}</small><strong>${fmt(value)}</strong></div>`).join('')}</div>`
}
function raw(value,label='All reported fields') {
  return `<details><summary>${label}</summary><pre>${esc(JSON.stringify(value,null,2))}</pre></details>`
}
function empty(message,action='') {
  return `<div class="empty">${esc(message)} ${action}</div>`
}
function busy(title, message, cancel=true) {
  working=true; cancelled=false
  modal(title,`<p id="message">${esc(message)}</p><progress max="1"></progress>`,cancel?btn('cancel','Cancel'):'')
  dlg.querySelector('[data-action=close]').disabled=true
}
function endBusy() {
  working=false
  dlg.close()
}
// Run a check behind an open form. Without a result, put the form back as typed.
async function checking(title,message,work) {
  const form=dlg.open && [...dlg.childNodes], shape=dlg.className, top=dlg.scrollTop, focus=document.activeElement
  let result
  busy(title,message,false)
  try { return result=await work() }
  finally {
    if (form && !result) {
      working=false
      dlg.className=shape
      dlg.replaceChildren(...form)
      focus.focus({preventScroll:true})
      dlg.scrollTop=top
    } else endBusy()
  }
}
let saveAgain=false
function changed(autoSave=true) {
  revision++
  dirty=true
  header()
  if (!autoSave) return
  if (saved) return save()
  // There's no file yet, but the first Save may already be open with an older copy.
  saveAgain=true
}
const conflictMessage='Autosave paused. Use Save As or Reopen in Survey files.'
function manualSave(as=false) {
  if (saveConflict && !as) return toast(conflictMessage)
  return save(as)
}
function saveStatus() {
  header()
  if (dlg.open && $('#survey-files')) fileMenu()
}
function save(as=false) {
  const rev=revision, current=generation
  saveAgain=false
  const snapshot=JSON.parse(JSON.stringify(doc))
  saveQueue = saveQueue.then(async()=>{
    // A queued autosave must not retry a stale write or cross a document switch.
    if (current!==generation || (saveConflict && !as)) return
    if (!desktop) {
      const blob = new Blob([JSON.stringify(snapshot)],{type:'application/json'})
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href=url; a.download='Demo.beacon'; a.click()
      setTimeout(()=>URL.revokeObjectURL(url),1000)
      if (revision===rev) dirty=false
    } else {
      const result=await api().save(snapshot,as,current)
      if (current!==generation) return
      if (result?.conflict) {
        dirty=true
        saveConflict=true
        toast(as?'Choose a different file to keep your edits.':conflictMessage)
      } else if (result===true) {
        saved=true
        saveConflict=false
        if (revision===rev) dirty=false
        else if (saveAgain) save()
      }
    }
    saveStatus()
  }).catch(e=>{
    if (current!==generation) return
    dirty=true
    saveStatus();toast('Save failed. '+e.message)
  })
  return saveQueue
}
