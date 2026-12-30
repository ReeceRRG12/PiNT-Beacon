// Pure survey calculations. Missing signal, identities or channel geometry stay missing.
// To 0.1, or with enough decimals to show which side of the target the average fell.
function mean(rows, key, target) {
  const values = rows.map(s => s[key]).filter(Number.isFinite)
  if (!values.length) return null
  const exact = values.reduce((a,b) => a+b, 0) / values.length
  for (let scale = 10; scale < 1e9; scale *= 10) {
    const value = Math.round(exact * scale) / scale
    if (value < target === exact < target) return value
  }
  return exact
}
function address(r) {
  return typeof r?.bssid === 'string' ? r.bssid.toLowerCase() : ''
}
// Null means unknown. A reading with no reliable AP breaks the comparison. If the
// AP differs after a break, it changed at some point, but nobody can say how often.
function transitions(samples) {
  let last='',broken=false,changes=null
  for (const sample of samples) {
    const key=observedAP(sample)
    if (!key) {
      broken=true
      continue
    }
    changes??=0
    if (last && last!==key) {
      if (broken) return null
      changes++
    }
    last=key
    broken=false
  }
  return changes
}
function mode(samples, key) {
  const counts = new Map()
  for (const sample of samples) if (sample[key] != null)
    counts.set(sample[key], (counts.get(sample[key]) || 0) + 1)
  return [...counts].sort((a,b) => b[1]-a[1])[0]?.[0] ?? null
}
function assess(m, limits) {
  const rssi = mean(m.samples,'rssi',limits.rssi), snr = mean(m.samples,'snr',limits.snr)
  const weak = [], missing = []
  for (const [name, value, target] of [['RSSI', rssi, limits.rssi], ['SNR',snr,limits.snr]]) {
    if (value === null) missing.push(name)
    else if (value < target) weak.push(name)
  }
  const gaps = m.samples.filter(s => s.status !== 'connected').length
  if (gaps) missing.push('link samples')
  const aps = new Set(m.samples.map(observedAP).filter(Boolean))
  return {rssi, snr, gaps, weak, missing, changes: transitions(m.samples), roamed: aps.size > 1,
          status: weak.length ? 'Review' : missing.length ? 'Incomplete' : 'Pass'}
}
// Windows can also list radios it did not hear during the scan.
function heard(r) { return r.freshness !== 'cached' }
// The associated AP was there, even if Windows gave an earlier reading of it.
function present(scan) {
  return scan.radios.filter(r => heard(r) || address(r) && address(r) === address(scan.link))
}
function secondary(scan, limits) {
  const link = scan?.link
  if (!link?.ssid || !address(link) || !link.band) return {status:'Unknown'}
  const others = scan.radios.filter(r => heard(r) && r.ssid === link.ssid && link.band === r.band &&
    address(r) && address(r) !== address(link))
  const best = others.filter(r => Number.isFinite(r.rssi)).sort((a,b) => b.rssi-a.rssi)[0]
  if (best) return {best, status:best.rssi >= limits.secondary ? 'Pass' : 'Review'}
  return {status:others.length ? 'Unknown' : 'Unseen'}
}
function compare(before, after) {
  function index(scan) {
    return new Map(present(scan).filter(address).map(r => [address(r),r]))
  }
  const a = index(before), b = index(after)
  return [...new Set([...a.keys(), ...b.keys()])].map(key => {
    const first = a.get(key), last = b.get(key)
    let change = !first ? 'Appeared' : !last ? 'No longer seen' : 'Stable'
    if (first && last) {
      const [was,now] = [first,last].map(r => [r.ssid, r.channel, r.band, r.channel_layout || r.width,
        r.segment_centers || r.center, r.security].map(v => String(v ?? '')))
      // A detail missing from one scan is unknown, not a change.
      if (was.some((v,i) => v && now[i] && v !== now[i])) change = 'Changed'
      else if (was.some((v,i) => !v !== !now[i])) change = 'Stable where known'
    }
    const delta = [first,last].every(r => r && heard(r) && Number.isFinite(r.rssi)) ? last.rssi-first.rssi : null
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
