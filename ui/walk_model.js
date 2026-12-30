// Original evidence stays on the walk. The page and exports share this projection.
const WalkModel=(()=>{
  const limits={walks:64,segments:256,marks:3000,readings:18000,ms:7200000}
  const gapMs=2500
  // Older demos admitted arbitrary link objects. Do not copy an unusable
  // fixture into a new walk that would subsequently fail workspace validation.
  function validRadio(r) {
    if (!['connected','disconnected','unavailable'].includes(r?.status)) return false
    const strings=['ssid','bssid','band','message','link_warning','permission','time','interface']
    const numbers=['channel','rssi','noise','snr','tx_rate','rx_rate','frequency','width']
    return strings.every(k=>r[k]==null || (typeof r[k]==='string' && r[k].length<=2048)) &&
      numbers.every(k=>r[k]==null || (Number.isFinite(r[k]) && Math.abs(r[k])<=1e12))
  }
  function counts(walks) {
    const total={walks:walks.length,segments:0,marks:0,readings:0}
    for (const walk of walks) for (const s of walk.segments) {
      total.segments++
      total.marks+=s.taps.length+s.dropouts.length
      total.readings+=s.readings.length
    }
    return total
  }
  function derive(walk,active=false) {
    const events=[],legs=[],taps=[],samples=[],gaps=[]
    for (const [part,s] of walk.segments.entries()) {
      const add=(kind,row,more={})=>{
        const e={kind,row,part,...more}
        events.push(e)
        return e
      }
      add(part?'Resume':'Start',s.start)
      const points=s.taps.map((row,index)=>add('Tap',row,{index,pos:row,placement:'Tapped'}))
      taps.push(...points)
      const local=[]
      let last=s.start,previousAP='',lastAP=''
      // Interpolation requires both taps to be on the same uninterrupted stretch.
      // Leave the whole affected leg unplaced if either side lacks a second anchor.
      function gap(row,reason) {
        const g=add('Gap',row,{reason,from:last.ms})
        gaps.push(g)
        local.push(g)
        previousAP=''
      }
      const rows=s.readings.map(row=>{
        const r=row.radio
        if (row.ms-last.ms>gapMs) gap(row,'No readings')
        else if (r.status==='unavailable') gap(row,'Link unavailable')
        const ap=observedAP(r)
        const comparable=!!(ap && previousAP), differs=!!(ap && lastAP && ap!==lastAP)
        // After a break the change is certain, but not when or how often it happened.
        const e=add('Reading',row,{comparable,change:comparable && differs,unseen:differs && !comparable})
        previousAP=ap
        if (ap) lastAP=ap
        last=row
        return e
      })
      const marks=s.dropouts.map(mark=>add('Marked dropout',mark))
      // An interrupted autosave may end with taps but no stop stamp or reply.
      const tail=[s.end,s.taps.at(-1),s.dropouts.at(-1)].reduce((a,b)=>b?.ms>a.ms?b:a,last)
      if (tail.ms-last.ms>gapMs || s.end?.reason==='gap') gap(tail,'Sampling interrupted')
      if (s.end) {
        add({pause:'Pause',gap:'Auto-pause',finished:'Stop',limit:'Limit'}[s.end.reason],s.end)
      }
      let i=0,j=0
      const between=[]
      for (const [k,b] of points.entries()) {
        if (!k) continue
        const a=points[k-1]
        while (i<local.length && local[i].row.ms<=a.row.ms) i++
        const missing=local[i] && local[i].from<b.row.ms
        const leg={a,b,broken:!!missing || a.row.ms===b.row.ms,rows:[]}
        if (missing) a.gap=true
        legs.push(leg)
        between.push(leg)
      }
      // A gap in the untapped tail has no invented plan coordinate.
      if (local.length && points.length && local.at(-1).row.ms>points.at(-1).row.ms)
        points.at(-1).gap=true
      function locate(e) {
        const ms=e.row.ms
        while (j<points.length && points[j].row.ms<=ms) j++
        const a=points[j-1]?.row,b=points[j]?.row,leg=between[j-1]
        if (a?.ms===ms) {
          if (points[j-2]?.row.ms===ms) e.placement='Unplaced · simultaneous taps'
          else {e.pos={x:a.x,y:a.y};e.placement='At tap time'}
        } else if (leg && !leg.broken) {
          const f=(ms-a.ms)/(b.ms-a.ms)
          e.pos={x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f}
          e.placement='Estimated'
          if (e.kind==='Reading') leg.rows.push(e)
        } else if (leg) e.placement='Unplaced · gap'
        else e.placement=!b && active && !s.end?'Pending':'Unplaced'
      }
      for (const e of rows) locate(e)
      j=0
      for (const e of marks) locate(e)
      samples.push(...rows)
    }
    if (walk.finish) events.push({kind:walk.finish.reason==='limit'?'Safe finish':'Finish',part:walk.segments.length-1,row:walk.finish})
    events.sort((a,b)=>a.row.ms-b.row.ms)
    return {events,legs,taps,samples,gaps}
  }
  return {limits,gapMs,counts,derive,validRadio}
})()
