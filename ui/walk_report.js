// Use the same placement and gap decisions for review, handover and CSV.
// The handover deliberately omits embedded plans, SSIDs and radio identifiers.
const WalkReport=(()=>{
  const columns=['Source','Walk','Walk state','Floor','Segment','Event','Time (UTC)','Elapsed (ms)',
    'Gap from (ms)','Gap reason','Placement','Tap X','Tap Y','Estimated X','Estimated Y',
    'Read duration (ms)','Radio time (UTC)','Reported state','SSID','BSSID','Observed AP change',
    'RSSI (dBm)','Noise (dBm)','SNR (dB)','Band (GHz)','Channel','Width (MHz)','Frequency (MHz)',
    'Tx PHY (Mbps)','Rx PHY (Mbps)','Interface','Permission','Message','Link warning']
  const csvNote='Walk CSV includes network identifiers and floor positions. A blank AP change means the BSSID stayed the same or there was no reliable comparison.'
  const state=w=>w.finish?.reason||'interrupted'
  function csv() {
    const lines=['\ufeff',labCSVLine(columns)]
    // Also guard spreadsheet clients that split a quoted field on semicolons.
    const safe=x=>typeof x==='string'?x.replace(/[;\r\n\t](?=[\s\x00-\x1f]*[-=+@－＝＋＠])/gu,"$&'"):x
    for (const [i,w] of doc.walks.entries()) {
      const floor=doc.plans.find(p=>p.id===w.plan_id).name
      if (floor.length>512) throw Error('The floor name is too long for the Walk CSV.')
      const source=w.simulated?'SIMULATED':'LIVE'
      for (const e of WalkModel.derive(w).events) {
        const row=e.row,reading=e.kind==='Reading',r=reading?row.radio:{}
        const tap=e.placement==='Tapped' || e.placement==='At tap time'?e.pos:null
        const estimate=e.placement==='Estimated'?e.pos:null
        lines.push(labCSVLine([source,i+1,state(w),floor,e.part+1,e.kind,row.time,row.ms,
          e.from,e.reason,e.placement,tap?.x,tap?.y,estimate?.x,estimate?.y,
          reading?row.read_ms:null,reportUTC(r.time) ?? r.time,r.status,r.ssid,r.bssid,e.change?'Yes':null,
          r.rssi,r.noise,r.snr,r.band,r.channel,r.width,r.frequency,r.tx_rate,r.rx_rate,
          r.interface,r.permission,r.message,r.link_warning].map(safe)))
      }
    }
    return lines.join('')
  }
  async function exportCSV() {
    if (!doc.walks?.length) return
    const content=csv()
    if (!desktop) {
      const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}))
      const a=document.createElement('a')
      a.href=url
      a.download='SIMULATED - Survey walks '+clock().replaceAll(':','-')+' - '+exporter+'.csv'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(url),1000)
      return
    }
    busy('Saving all walks',csvNote,false)
    try {if (await api().lab_export('walk-csv',content,isDemo())) toast('Walk CSV saved.')}
    finally {endBusy()}
  }
  function comparisonSummary(samples) {
    const compared=samples.filter(e=>e.comparable).length
    if (!compared) return 'No reliable AP comparisons'
    const changes=samples.filter(e=>e.change).length
    return changes+' AP change'+(changes===1?'':'s')+' in '+compared+' comparison'+(compared===1?'':'s')
  }
  function handover() {
    const at=e=>e.row.ms/1000+' s'
    const position=e=>e.pos?'('+[e.pos.x,e.pos.y].map(n=>(100*n).toFixed(1)+'%').join(', ')+')':'unplaced'
    const below=(rows,key)=>{
      const measured=rows.map(e=>e.row.radio[key]).filter(Number.isFinite)
      return measured.length?measured.filter(n=>n<doc.limits[key]).length+' of '+measured.length:'unreported'
    }
    return `<h2>Walking surveys</h2>
      <p>Tap coordinates are percentages from the top left of each floor plan. Between taps, positions assume a straight line at constant speed. Gaps break the route. Unplaced readings count towards the walk total. Each target applies to individual readings with that field available.</p>
      <p>AP changes compare consecutive reliable connected BSSIDs within a segment. Gaps break the comparison. Dropout marks are operator observations. Neither establishes roam duration or cause. Walk CSV uses fractions from 0 to 1 for positions. ${csvNote}</p>`+
      doc.walks.map((walk,i)=>{
        const v=WalkModel.derive(walk),start=walk.segments[0].start
        const plan=doc.plans.find(p=>p.id===walk.plan_id)
        const notes=v.events.filter(e=>e.change || ['Marked dropout','Pause','Resume','Gap','Auto-pause'].includes(e.kind) ||
          e.kind==='Reading' && e.row.radio.status==='disconnected')
        return `<article><h3>${walk.simulated?'SIMULATED · ':''}Walk ${i+1} · ${esc(plan.name)} · ${state(walk)}</h3>
          <small>${esc(start.time)} · ${walk.segments.length} segments · ${v.samples.length} readings · ${v.samples.filter(e=>!e.pos).length} unplaced</small>
          <p>Below target · RSSI ${below(v.samples,'rssi')} · SNR ${below(v.samples,'snr')}<br>
          ${v.gaps.length} gaps · ${v.samples.filter(e=>e.row.radio.status==='disconnected').length} disconnected readings · ${comparisonSummary(v.samples)} · ${walk.segments.reduce((n,s)=>n+s.dropouts.length,0)} marked dropouts</p>
          <details open><summary>Route by segment</summary>
          ${walk.segments.map((s,n)=>`<p>Segment ${n+1} · ${s.start.ms/1000} s to ${s.end?s.end.ms/1000+' s':'interruption'} · ${s.readings.length} readings<br>
            ${s.taps.map(t=>at({row:t})+' '+position({pos:t})).join(' · ')||'No taps retained'}</p>`).join('')}
          ${v.legs.map(l=>`<div>${at(l.a)} to ${at(l.b)} · ${l.broken?'No interpolation':l.rows.length?
            'Below target between taps · RSSI '+below(l.rows,'rssi')+' · SNR '+below(l.rows,'snr'):'No readings between taps'}</div>`).join('')}
          </details>${notes.length?`<details><summary>Events and interruptions</summary>
            ${notes.map(e=>`<div>${at(e)} · ${e.change?'Observed AP change':e.kind==='Reading'?'Disconnected':e.kind}
            ${e.reason?' · '+e.reason+' since '+e.from/1000+' s':''}${e.placement?' · '+e.placement+' '+position(e):''}</div>`).join('')}</details>`:''}</article>`
      }).join('')
  }
  return {csv,exportCSV,handover,csvNote,comparisonSummary}
})()
