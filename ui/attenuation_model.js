// The profile owns the observations. Saved summaries are snapshots only:
// display, comparison and export always work from the two original series.
const AttModel = (() => {
  const validRSSI = n => Number.isFinite(n) && n >= -200 && n < 0
  const accepted = s => !s.reason && s.freshness !== 'cached' && validRSSI(s.rssi)
  const qualities = ['Good','Fair','Poor','Inconclusive','Invalid']
  const worse = (a,b) => qualities.indexOf(a) >= qualities.indexOf(b) ? a : b
  // Binary arithmetic can leave an exact 3 dB a hair over 3, or no loss a hair under 0.
  const over = (n,limit) => n > limit+1e-9

  // Linear interpolation between ordered observations, including the median.
  function quantile(sorted,p) {
    if (!sorted.length) return null
    const index=(sorted.length-1)*p, left=Math.floor(index)
    return sorted[left]+(index-left)*(sorted[Math.ceil(index)]-sorted[left])
  }

  function stats(capture) {
    const samples=capture?.samples || [], rows=samples.filter(accepted)
    const sorted=rows.map(s=>s.rssi).sort((a,b)=>a-b)
    const count=sorted.length, mean=count ? sorted.reduce((a,b)=>a+b)/count : null
    let duration=null
    if (count && rows[0].source!=='manual') {
      const times=rows.map(s=>Date.parse(s.observedAt))
      const timed=times.every((v,i)=>Number.isFinite(v) && (!i || v>times[i-1]))
      const span=timed ? (times.at(-1)-times[0])/1000 : rows.at(-1).elapsed-rows[0].elapsed
      if (Number.isFinite(span) && (span>0 || count===1)) duration=span
    }
    return {count,min:sorted[0]??null,max:sorted.at(-1)??null,mean,median:quantile(sorted,.5),
      sd:count>1 ? Math.sqrt(sorted.reduce((a,v)=>a+(v-mean)**2,0)/(count-1)) : null,
      iqr:count ? quantile(sorted,.75)-quantile(sorted,.25) : null,
      duration,cadence:count>1 && duration!=null ? duration/(count-1) : null,
      missing:samples.length-count+(capture?.pendingAtEnd?1:0),fresh:rows.filter(s=>s.freshness==='fresh').length}
  }

  function distance(dA,dB) {
    if (![dA,dB].every(d=>Number.isFinite(d) && d>0))
      throw Error('Enter both three-dimensional distances in metres, greater than zero.')
    // A difference of logs also works for ratios whose division would overflow.
    const ratio=dB/dA
    return 20*(ratio>0 && Number.isFinite(ratio) ? Math.log10(ratio) : Math.log10(dB)-Math.log10(dA))
  }

  function mismatch(target,row) {
    if (row.source!==target.source) return 'Measurement source changed. Repeat both captures using the same source.'
    if (!row.bssid) return 'The selected signal was no longer observed. Check the AP and Wi-Fi access.'
    if (row.bssid!==target.bssid) return 'BSSID changed. Check the selected AP and repeat.'
    if (row.band!==target.band) return 'Band changed or unavailable. Check the selected radio.'
    if (row.channel!==target.channel) return 'Channel changed or unavailable. Verify the AP settings and repeat.'
    if (row.interface!==target.interface) return 'Wi-Fi interface changed or unavailable. Check the adapter.'
    return ''
  }
  function sameTarget(a,b) { return !!a && !!b && !mismatch(a,b) }

  // Only accepted readings with a reported width vote. A tie must not depend on reading order.
  function width(capture) {
    const counts=new Map()
    for (const s of capture?.samples || []) if (accepted(s) && s.width!=null)
      counts.set(s.width,(counts.get(s.width)||0)+1)
    let usual=null, most=0
    for (const [value,count] of counts) {
      if (count>most) { usual=value; most=count }
      else if (count===most) usual='mixed'
    }
    return usual
  }
  const widthLabel=w=>w==='mixed'?'Mixed':w==null?null:w+' MHz'
  function widthChange(pair) {
    const a=width(pair.reference), b=width(pair.obstructed)
    if (a==='mixed' || b==='mixed') {
      const where=a===b?'both captures':a==='mixed'?'the reference capture':'the obstructed capture'
      return `Mixed channel widths in ${where}. No single width was most common. This can affect the loss. Set a fixed width on the AP and repeat.`
    }
    if (a==null || b==null || a===b) return ''
    return `Channel width was ${a} MHz for the reference and ${b} MHz for the obstruction. A different width can change the signal level, so this loss may be wrong. Set a fixed width on the AP and repeat.`
  }

  // Native frame IDs span all attempts. Without a timestamp only collapse
  // matching levels within this capture. Removing A's levels from B would
  // systematically bias the difference when their ranges overlap.
  function record(capture,target,sample,seen) {
    const row={observedAt:null,reason:'',token:'',...sample}
    const failure=mismatch(target,row)
    if (failure) {
      capture.status='invalid'
      capture.reason=row.reason || failure
      row.reason=capture.reason
    } else if (!row.reason) {
      if (!validRSSI(row.rssi)) row.reason='RSSI unavailable or out of range.'
      else if (row.freshness==='cached') row.reason='Cached observation.'
      else {
        if (row.source==='scan') {
          if (row.observedAt && !row.token) row.token=row.observedAt
          if (!row.observedAt && !row.token) {
            row.freshness='unknown'
            row.token='unverified:'+row.rssi
            if (capture.samples.some(s=>accepted(s) && s.token===row.token))
              row.reason='Repeated scan level without a fresh timestamp.'
          }
          if (row.observedAt && Date.parse(row.observedAt)<Date.parse(capture.started))
            row.reason='Observation predates the capture.'
          if (row.observedAt && Date.parse(row.observedAt)>Date.parse(row.time))
            row.reason='Observation timestamp is ahead of the receiver clock.'
        }
        if (row.token && !row.reason && !row.token.startsWith('unverified:')) {
          if (seen.has(row.token)) row.reason='Repeated observation.'
          else seen.add(row.token)
        }
      }
    }
    capture.samples.push(row)
    return row
  }

  // Recheck identity and observation provenance even for restored workspaces.
  // Only generated explanations are returned here, so a redacted report need
  // not echo customer notes, hardware errors or user-supplied exclusion text.
  function invalidReason(capture,target,seen,levels) {
    if (!capture) return ''
    if (capture.status==='cancelled') return 'Capture cancelled. Repeat the measurement.'
    if (capture.status==='interrupted') return 'Capture interrupted. Check the adapter and repeat.'
    for (const row of capture.samples) {
      const failure=mismatch(target,row)
      if (failure) return failure
      if (row.reason) continue
      if (!accepted(row) || (target.source==='manual')!==(row.freshness==='manual'))
        return 'Unusable reading. Check the measurement source.'
      if (row.token?.startsWith('unverified:')) {
        if (levels.has(row.rssi)) return 'Repeated scan level without a fresh timestamp.'
        levels.add(row.rssi)
      } else if (row.token) {
        if (seen.has(row.token)) return 'Repeated observation. Repeat with fresh readings.'
        seen.add(row.token)
      } else if (target.source==='scan') return 'Scan provenance unavailable. Repeat the measurement.'
    }
    return capture.status==='complete' ? '' : 'Invalid capture. Check the selected AP and repeat.'
  }

  function result(pair) {
    const reference=stats(pair.reference), obstructed=stats(pair.obstructed)
    const out={reference,obstructed,loss:null,correction:null,adjusted:null,quality:'Good',reasons:[]}
    function flag(status,why) {
      out.quality=worse(out.quality,status)
      out.reasons.push(why)
    }
    if (pair.compensate) {
      try { out.correction=distance(pair.dA,pair.dB) }
      catch { out.reasons.push('Distance correction unavailable. Check both distances.') }
    }
    const seen=new Set(), a=new Set(), b=new Set()
    const failure=invalidReason(pair.reference,pair.target,seen,a) || invalidReason(pair.obstructed,pair.target,seen,b)
    if (failure) flag('Invalid',failure)
    else if ([...a].some(v=>b.has(v)))
      flag('Inconclusive','Both sides contain the same untimed scan level. Cached readings cannot be ruled out. Repeat using the connected link or an external instrument.')
    else if (pair.target.source==='scan' && [pair.reference,pair.obstructed].some(c=>c?.samples.at(-1)?.freshness==='cached'))
      flag('Inconclusive','The last scan only returned a cached entry. Check the AP and extend or repeat until it is observed again.')
    else if (!reference.count || !obstructed.count)
      flag('Inconclusive','Both positions need observed signal readings. Check the AP and extend or repeat the capture.')
    else {
      out.loss=Math.round((reference.median-obstructed.median)*1e9)/1e9
      if (out.correction!=null) out.adjusted=out.loss-out.correction
      if (out.loss<0) out.reasons.push('The obstructed signal was stronger. Check reflections, geometry and changes in the surroundings.')
      const change=widthChange(pair)
      if (change) flag('Poor',change)
      const n=Math.min(reference.count,obstructed.count)
      if (n<2) flag('Inconclusive','A single reading cannot show stability. Collect more readings at each position.')
      else if (n<10) flag(n<5?'Poor':'Fair','Fewer than '+(n<5?'five':'ten')+' readings in at least one capture. Collect more readings.')
      const sd=Math.max(reference.sd??0,obstructed.sd??0)
      if (sd>2) flag(sd>5?'Poor':'Fair','Signal variation exceeds '+(sd>5?5:2)+' dB SD. Keep the laptop still and away from openings.')
      const rejected=Math.max(...[reference,obstructed].map(s=>s.missing/(s.count+s.missing)))
      if (rejected>.1) flag(rejected>.25?'Poor':'Fair','More than '+(rejected>.25?25:10)+'% of readings were rejected in a capture. Check availability and extend.')
      if (pair.target.source==='manual') flag('Fair','Manual readings. Verify the target, timing and instrument independently.')
      else if (reference.fresh<reference.count || obstructed.fresh<obstructed.count) {
        if (pair.target.source==='scan') flag('Poor','Scan freshness is uncertain. Filtering repeated unverified levels can bias the median. Prefer the connected AP if available.')
        else flag('Fair','Separate link reads may share a driver update. Hardware freshness is unknown.')
      }
      if (out.quality==='Good') out.reasons.push('At least ten fresh readings per capture, SD at most 2 dB and at most 10% rejected.')
    }
    return out
  }

  function usable(pair,summary) {
    return !pair.exclusion && ['Good','Fair','Poor'].includes(summary.quality) && summary.loss!=null
  }

  function included(pair) { return usable(pair,result(pair)) }

  // A profile has one locked radio per band. A material can deliberately link
  // several profiles. Even then, never pool bands or mix training and field data.
  function aggregate(pairs,adjusted=false,acrossProfiles=false) {
    const values=[], reasons=[]
    let quality='Good', first=null, invalid=false, mixedTarget=false, mixedSource=false
    for (const pair of pairs) {
      const summary=result(pair), value=adjusted ? summary.adjusted : summary.loss
      if (summary.quality==='Invalid') invalid=true
      if (!usable(pair,summary) || value==null) continue
      first ||= pair.target
      const target=pair.target
      if (first.band!==target.band || (first.source==='demo')!==(target.source==='demo') ||
          (!acrossProfiles && !sameTarget(first,target))) {
        return {median:null,min:null,max:null,spread:null,count:0,excluded:pairs.length,quality:'Invalid',
          reasons:['Incompatible measurement targets. Compare the profiles separately.']}
      }
      mixedTarget ||= !sameTarget(first,target)
      mixedSource ||= first.source!==target.source
      quality=worse(quality,summary.quality)
      values.push(value)
    }
    values.sort((a,b)=>a-b)
    const count=values.length, excluded=pairs.length-count
    const min=values[0]??null, max=values.at(-1)??null, spread=count ? max-min : null
    if (!count) {
      quality=invalid?'Invalid':'Inconclusive'
      reasons.push(adjusted?'No usable distance-adjusted pairs.':'No usable pairs. Check each capture and exclusion.')
    } else {
      reasons.push('Lowest included stability rating is '+quality+'.')
      if (mixedTarget) {
        quality=worse(quality,mixedSource?'Poor':'Fair')
        reasons.push(mixedSource?'Measurement sources differ. Check comparability.':'Radio settings or adapters differ. Check comparability.')
      }
      if (count===1) reasons.push('One pair only. Repeat to check agreement.')
      else if (over(spread,3)) {
        quality=worse(quality,over(spread,6)?'Poor':'Fair')
        reasons.push('Results differ by more than '+(over(spread,6)?6:3)+' dB. Check orientation, openings and transmit power.')
      } else reasons.push('Included pairs agree within 3 dB.')
    }
    return {median:quantile(values,.5),min,max,spread,count,excluded,quality,reasons}
  }
  return {stats,distance,sameTarget,width,widthLabel,widthChange,record,result,included,aggregate}
})()
