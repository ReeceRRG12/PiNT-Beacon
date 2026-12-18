// Pure survey calculations. Missing signal, identities or channel geometry stay missing.
function mean(rows, key) {
  const values = rows.map(s => s[key]).filter(Number.isFinite)
  return values.length ? Math.round(values.reduce((a,b) => a+b, 0) / values.length * 10) / 10 : null
}
function address(r) {
  return typeof r?.bssid === 'string' ? r.bssid.toLowerCase() : ''
}
function transitions(samples) {
  const known = samples.map(address).filter(Boolean)
  return known.length ? known.slice(1).filter((v,i) => known[i] !== v).length : null
}
function mode(samples, key) {
  const counts = new Map()
  for (const sample of samples) if (sample[key] != null)
    counts.set(sample[key], (counts.get(sample[key]) || 0) + 1)
  return [...counts].sort((a,b) => b[1]-a[1])[0]?.[0] ?? null
}
function assess(m, limits) {
  const rssi = mean(m.samples,'rssi'), snr = mean(m.samples,'snr')
  const weak = [], missing = []
  for (const [name, value, target] of [['RSSI', rssi, limits.rssi], ['SNR',snr,limits.snr]]) {
    if (value === null) missing.push(name)
    else if (value < target) weak.push(name)
  }
  const gaps = m.samples.filter(s => s.status !== 'connected').length
  if (gaps) missing.push('link samples')
  return {rssi, snr, gaps, weak, missing, changes: transitions(m.samples),
          status: weak.length ? 'Review' : missing.length ? 'Incomplete' : 'Pass'}
}
function secondary(scan, limits) {
  const link = scan?.link
  if (!link?.ssid || !address(link) || !link.band) return {status:'Unknown'}
  const others = scan.radios.filter(r => r.ssid === link.ssid && link.band === r.band &&
    address(r) && address(r) !== address(link) && Number.isFinite(r.rssi))
  const best = others.sort((a,b) => b.rssi-a.rssi)[0]
  return best ? {best, status:best.rssi >= limits.secondary ? 'Pass' : 'Review'} : {status:'Unseen'}
}
function compare(before, after) {
  function index(scan) {
    return new Map(scan.radios.filter(address).map(r => [address(r),r]))
  }
  const a = index(before), b = index(after)
  return [...new Set([...a.keys(), ...b.keys()])].map(key => {
    const first = a.get(key), last = b.get(key)
    let change = !first ? 'Appeared' : !last ? 'No longer seen' : 'Stable'
    if (first && last) {
      const fields = ['ssid','channel','band','width','channel_layout','center','security']
      if (fields.some(k => first[k] !== last[k])) change = 'Changed'
    }
    const delta = [first?.rssi,last?.rssi].every(Number.isFinite) ? last.rssi-first.rssi : null
    return {first, last, change, delta}
  })
}
function segments(r) {
  if (r.channel_layout === '80+80' && r.segment_centers?.length === 2)
    return r.segment_centers.filter(Number.isFinite).map(c => [c-40, c+40])
  const width = Number.isFinite(r.width) && r.width > 0 ? r.width : null
  if (Number.isFinite(r.center) && width) return [[r.center-width/2, r.center+width/2]]
  if (Number.isFinite(r.frequency))
    return width === 20 ? [[r.frequency-10, r.frequency+10]] : [[r.frequency,r.frequency]]
  return []
}
function overlaps(r, other) {
  return other !== r && r.band === other.band && segments(r).some(([a,b]) =>
    segments(other).some(([c,d]) => Math.max(a,c) < Math.min(b,d)))
}
