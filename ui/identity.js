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

// Select only evidence available at the time. Missing and ambiguous readings
// never inherit an identity from another BSSID, SSID, band or earlier scan.
function apAt(link,time) {
  const key=address(link)
  if (typeof time!=='string' || link?.status!=='connected' || link.link_warning || !/^[\da-f][02468ace](?::[\da-f]{2}){5}$/.test(key) ||
      key==='00:00:00:00:00:00') return ''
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
  const matches=selected.radios.filter(r=>address(r)===key)
  const r=matches[0]
  if (matches.length!==1 || !heard(r) || r.link_warning || r.ap_identity?.conflicts) return ''
  for (const field of ['band','channel','ssid','interface']) {
    if (link[field] && r[field] && link[field]!==r[field]) return ''
  }
  const lines=apLines(r)
  if (!lines.length) return ''
  return `<div class="ap-reading"><bdi>${esc(lines.join(' · '))}</bdi> <small>From scan ${esc(dateTime(selected.time,true))}</small></div>`
}
