// Transient scan metadata. Only the original radio evidence goes into a survey.
function prepareIdentities(snapshot) {
  for (const r of snapshot.radios) {
    if (r.ap_identity) Object.defineProperty(r,'ap_identity',{enumerable:false})
  }
}
function apTitle(r) {
  const a=r.ap_identity
  return a?.name || a?.device || null
}
function apSearch(r) {
  const a=r.ap_identity
  return a ? [a.name,a.device,a.make,a.model,a.number,a.oui].filter(Boolean).join(' ') : ''
}
function apLines(r) {
  const a=r.ap_identity || {}
  const title=a.name || (a.device?'WPS · '+a.device:'')
  const model=[...new Set([a.make,a.model,a.number].filter(Boolean))].join(' ')
  const detail=model || (a.oui?'OUI · '+a.oui:'')
  return [title,detail].filter(Boolean)
}
function apCell(r) {
  const lines=apLines(r)
  if (!lines.length) return r.ap_identity?.conflicts?'<small>Conflicting data</small>':'<small>–</small>'
  return `<div class="ap-cell" title="${esc(lines.join(' · '))}"><bdi>${esc(lines[0])}</bdi>${lines[1]?`<small><bdi>${esc(lines[1])}</bdi></small>`:''}</div>`
}
function apDetails(r) {
  const a=r.ap_identity || {}
  const field=(label,key)=>{
    const source=a.sources?.[key]
    return [label+(source?' · '+source:''),a.conflicts?.includes(key)?'Conflicting values':a[key]||'Unknown']
  }
  return `<section class="ap-details"><h3>Access point</h3>${facts([
    field('AP name','name'),field('Device name','device'),field('Make','make'),
    field('Model','model'),field('Model number','number'),['BSSID prefix (OUI)',a.oui||'Unknown']
  ])}<p>Names, make and model are advertised by the device. The OUI identifies the registered address owner and can differ from the make.</p></section>`
}

// Compare scans keeps an associated cached row for presence. Its old name
// and any name chosen by duplicate row order must not look like fresh evidence.
function comparisonAP(snapshot) {
  const seen=new Set(),duplicates=new Set()
  for (const r of snapshot.radios) {
    const key=radioBssid(r)
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return r=>{
    const key=radioBssid(r)
    if (!key) return '<small>Uncertain BSSID</small>'
    if (duplicates.has(key)) return '<small>Ambiguous BSSID</small>'
    if (r.link_warning) return '<small>Uncertain BSSID</small>'
    if (!heard(r)) return '<small>Older reading</small>'
    if (r.ap_identity?.conflicts) return '<small>Conflicting data</small>'
    return apCell(r)
  }
}

// Select only evidence available at the time. Missing and ambiguous readings
// never inherit an identity from another BSSID, SSID, band or earlier scan.
function apAt(link,time) {
  const key=observedAP(link)
  if (typeof time!=='string' || !key) return ''
  const when=Date.parse(time)
  let selected, latest=-Infinity, tied=false
  for (const snapshot of doc.scans) {
    const t=Date.parse(snapshot.time)
    if (!(t<=when) || t<latest) continue
    tied=t===latest
    selected=snapshot
    latest=t
  }
  if (!selected || tied) return ''
  const matches=selected.radios.filter(r=>radioBssid(r)===key)
  const r=matches[0]
  if (matches.length!==1 || !heard(r) || r.link_warning || r.ap_identity?.conflicts) return ''
  for (const field of ['band','channel','ssid','interface']) {
    if (link[field] && r[field] && link[field]!==r[field]) return ''
  }
  const lines=apLines(r)
  if (!lines.length) return ''
  return `<div class="ap-reading"><bdi>${esc(lines.join(' · '))}</bdi> <small>From scan ${esc(dateTime(selected.time,true))}</small></div>`
}
