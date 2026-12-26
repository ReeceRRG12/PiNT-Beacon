// Presentation only. Recalculate comparisons from the original observations
// whenever a position is opened, excluded or compared.
const AttViews=(()=>{
  const methods={sides:'Opposite sides',door:'Open vs closed',levels:'Between levels'}
  const sources={link:'Connected AP',scan:'BSSID scan',manual:'Manual readings',demo:'SIMULATED'}
  const num=(value,unit='',digits=1)=>Number.isFinite(value)?value.toFixed(digits)+unit:'–'
  const db=value=>num(value,' dB')
  const dbm=value=>num(value,' dBm')
  const quality=q=>`<span class="tag ${q==='Good'?'good':q==='Fair'?'':'warn'}">${esc(q)}</span>`
  const card=body=>`<section class="panel lab-card">${body}</section>`
  const target=t=>`${esc(sources[t.source])} · ${esc(t.ssid||'Hidden / withheld')} · <b class="mono">${esc(t.bssid)}</b> · ${esc(t.band)} GHz · Ch ${fmt(t.channel)}`
  const explain={
    sides:['Stand close to the AP-facing surface. Face the same way for both readings.',
      'Move directly across the obstruction. Stay close to its far surface at the same height.',
      'Keep the path perpendicular, clear of openings and as short as possible. Keep your body out of the path.'],
    door:['Fully open the door, hatch or partition. Mark the laptop position.',
      'Close the obstruction without moving the AP or laptop.',
      'A fixed receiver keeps distance and antenna angles consistent, making the change easier to attribute to the door.'],
    levels:['Stand on the AP side of the floor or deck. Record the level and height.',
      'Use the closest practical point directly above or below the reference position.',
      'Distance, antenna patterns, reflections and paths via stairs or openings can dominate this comparison. Record any offset.']
  }
  function placement(method,side) {
    const [a,b,note]=explain[method]
    const ap=(x,y)=>`<g transform="translate(${x} ${y})"><rect x="-19" y="-12" width="38" height="24" rx="5" fill="var(--control)" stroke="var(--muted)"/><text y="5">AP</text></g>`
    const marker=(x,y,label)=>`<g transform="translate(${x} ${y})"><circle r="14" fill="${label==='A'?'var(--radio-1)':'var(--radio-5)'}"/><text y="5" fill="var(--on-primary)">${label}</text></g>`
    const line=d=>`<path d="${d}" fill="none" stroke="var(--muted)" stroke-width="2" stroke-dasharray="5 4"/>`
    const wall=d=>`<path d="${d}" stroke="var(--soft)" stroke-width="8" fill="none"/>`
    const diagram=method==='door'?
      line('M38 32H264 M38 87H264')+wall('M146 13H180 M146 69V105')+ap(38,32)+ap(38,87)+marker(264,32,'A')+marker(264,87,'B') :
      method==='levels'?line('M42 26H196V90')+wall('M20 58H280')+ap(42,26)+marker(196,26,'A')+marker(196,90,'B') :
      line('M36 57H268')+wall('M186 12V102')+ap(36,57)+marker(157,57,'A')+marker(215,57,'B')
    return `<div class="at-place"><svg viewBox="0 0 300 114" role="img" aria-label="${methods[method]} · A reference, B obstruction" text-anchor="middle" fill="currentColor" font-weight="650">${diagram}</svg><div>
      <div class="${side==='obstructed'?'sub':''}"><b>A · </b>${a}</div><div class="${side==='reference'?'sub':''}"><b>B · </b>${b}</div>
      <p>${note} Keep orientation, height, AP settings and transmit power fixed.</p></div></div>`
  }
  function plot(a,b) {
    const rows=[a,b].map(c=>c?.samples.filter(s=>!s.reason && Number.isFinite(s.rssi))||[])
    const manual=rows.some(r=>r[0]?.source==='manual')
    let low=Infinity, high=-Infinity, span=0
    for (const list of rows) for (const [i,s] of list.entries()) {
      low=Math.min(low,s.rssi)
      high=Math.max(high,s.rssi)
      span=Math.max(span,manual?i:s.elapsed)
    }
    if (!Number.isFinite(low)) return '<div class="at-wait">No valid readings yet</div>'
    const middle=(high+low)/2, half=Math.max(5,Math.ceil((high-low)/2)+2)
    const y=v=>85-(v-middle)*65/half
    const guides=[middle+half,middle,middle-half].map(v=>
      `<path d="M45 ${y(v)}H584" stroke="var(--grid)"/><text x="40" y="${y(v)+4}" text-anchor="end">${Math.round(v)}</text>`).join('')
    const lines=rows.map((list,k)=>{
      // Bound SVG size for long manual series. Statistics always use all values.
      const step=Math.ceil(list.length/600)
      const xy=list.flatMap((s,i)=>i%step && i!==list.length-1?[]:[[45+539*(manual?i:s.elapsed)/(span||1),y(s.rssi)]])
      return `<g color="var(--radio-${k?5:1})"><polyline points="${xy.map(p=>p.join(',')).join(' ')}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
        ${xy.map(([x,v])=>`<circle cx="${x}" cy="${v}" r="${xy.length>50?1.5:3.5}" fill="currentColor"/>`).join('')}</g>`
    }).join('')
    return `<svg class="at-trace" viewBox="0 0 600 184" role="img" aria-label="RSSI in dBm by ${manual?'reading':'elapsed time'}" fill="var(--muted)">
      ${guides}${lines}<text x="5" y="177">dBm</text><text x="584" y="177" text-anchor="end">${manual?'Reading '+(span+1):'Elapsed · '+num(span,' s')}</text></svg>
      <div class="row at-key">${a?'<b>A · Reference</b>':''}${b?'<strong>B · Obstruction</strong>':''}${rows.some(r=>r.length>600)?'Trace sampled for display':''}</div>`
  }
  function points(pair) {
    const list=[pair.pointA,pair.pointB]
    const ids=[...new Set(list.filter(Boolean).map(p=>p.planId))]
    return ids.map(id=>{
      const floor=doc.plans.find(p=>p.id===id)
      if (!floor) return '<p>Original floor plan unavailable.</p>'
      const [a,b]=list
      const line=a && b && a.planId===b.planId?
        `<svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="${a.x*100}" y1="${a.y*100}" x2="${b.x*100}" y2="${b.y*100}" stroke="var(--marker)" stroke-width="3" vector-effect="non-scaling-stroke" stroke-dasharray="6 3"/></svg>`:''
      return `<div class="at-floor"><div class="at-map"><img alt="${esc(floor.name)}" src="${esc(floor.image)}">${line}
        ${list.map((p,i)=>p?.planId===id?`<b class="pin" style="left:${p.x*100}%;top:${p.y*100}%">${a && b && a.planId===b.planId && a.x===b.x && a.y===b.y?'AB':i?'B':'A'}</b>`:'').join('')}</div>
        <p>${esc(floor.name)} · ${list.flatMap((p,i)=>p?.planId===id?[(i?'B':'A')+(p.pinId!=null?' at pin #'+p.pinId:'')]:[]).join(' → ')}</p></div>`
    }).join(ids.length>1?'<b>→</b>':'')
  }
  function table(head,rows) {
    return `<div class="lab-scroll" tabindex="0"><table><thead><tr>${head.map(k=>`<th>${k}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  }
  function stats(a,b,widths) {
    return table(['Statistic','A · Reference','B · Obstruction'],[
      ['count','Valid readings'],['fresh','Verified fresh'],['missing','Missing / rejected'],
      ['median','Median',' dBm'],['min','Minimum',' dBm'],['max','Maximum',' dBm'],['mean','Mean',' dBm'],
      ['sd','Sample SD',' dB'],['iqr','Interquartile range',' dB'],['duration','Observation span',' s'],['cadence','Mean interval',' s']
    ].map(([key,name,unit])=>[name,...[a,b].map(s=>unit?num(s?.[key],unit,2):fmt(s?.[key]))])
      .concat([['Channel width',...widths.map(w=>fmt(AttModel.widthLabel(w)))]]))
  }
  function comparison(p,available) {
    const rows=bands.map(band=>{
      const pairs=p.pairs.filter(x=>x.target.band===band)
      const a=AttModel.aggregate(pairs), d=AttModel.aggregate(pairs,true)
      const status=pairs.length?a.count?a.quality:pairs.every(x=>x.exclusion)?'Excluded':a.quality:
        available && !available.has(band)?'Unavailable in snapshot':'Unmeasured'
      return {band,a,d,status,bssid:pairs[0]?.target.bssid}
    })
    const max=Math.max(1,...rows.map(r=>Math.abs(r.a.median||0)))
    return card(`<h2>Band comparison</h2>${table(['Band and BSSID','Observed','Adjusted','Pairs','Stability'],rows.map(({band,a,d,status,bssid})=>[
      band+' GHz'+(bssid?'<br><small>'+esc(bssid)+'</small>':''),db(a.median),db(d.median),a.count,esc(status)
    ]))}<div class="at-bars">${rows.map(({band,a})=>{
      const v=a.median,w=Math.abs(v||0)*49/max
      return `<div>${band} GHz <div><i style="width:${w}%;left:${v<0?50-w:50}%"></i></div><b>${db(v)}</b></div>`
    }).join('')}</div><p>Bars show median loss from zero. Negative results extend to the left. Check radio placement, power and geometry before comparing bands. A scan cannot establish hardware support.</p>`)
  }
  function repetitions(p,pair) {
    const same=p.pairs.filter(x=>x.target.band===pair.target.band)
    const summary=(adjusted)=>{
      const a=AttModel.aggregate(same,adjusted)
      return `<h3>${adjusted?'Distance-adjusted':'Observed'} · ${db(a.median)} ${quality(a.quality)}</h3>${facts([
        ['Minimum',db(a.min)],['Maximum',db(a.max)],['Spread',db(a.spread)],['Valid / excluded',a.count+' / '+a.excluded]
      ])}<p>${esc(a.reasons.join(' '))}</p>`
    }
    return card(`<h2>Overall median · ${pair.target.band} GHz</h2>${summary(false)}${same.some(x=>x.compensate)?summary(true):''}
      <h3>Individual pairs · all bands</h3>`+
      table(['Position','Band','Observed','Adjusted','Stability','Inclusion',''],p.pairs.map((x,i)=>{
        const r=AttModel.result(x)
        const excluded=x.exclusion || (!AttModel.included(x)?r.reasons.join(' ')||r.quality:'')
        return [btn('attPair:'+i,(i+1)+' · '+esc(x.position),'',x===pair?'chosen':''),x.target.band+' GHz',db(r.loss),db(r.adjusted),quality(r.quality),
          `<div class="at-reason">${esc(excluded||'Included')}</div>`, btn('attExclude:'+i,x.exclusion?'Restore':'Exclude')]
      })))
  }
  function results(p,x,available) {
    const r=AttModel.result(x), a=x.reference,b=x.obstructed
    const valid=r.loss!=null, change=valid?AttModel.widthChange(x):''
    const actions=btn('attRepeat','Repeat measurement','sync','primary')+btn('attPosition','Add position','plus')+
      btn('attBand','Measure another band','wifi')
    const detail=`<div class="at-summary"><div><div class="sub">${esc(p.material)} · ${esc(x.position)}</div>
      <h2>Observed signal loss</h2><div class="at-number">${valid?db(r.loss):'No estimate'}</div>
      <div class="row">${quality(r.quality)} <small>Measurement stability</small></div>
      <p>A · ${dbm(r.reference?.median)} reference<br>B · ${dbm(r.obstructed?.median)} obstructed</p>${change?alertBox(change):''}</div>
      <div>${plot(a,b)}</div></div>`
    const correction=x.compensate?`<p>Free-space correction ${db(r.correction)} · <b>Adjusted estimate ${db(r.adjusted)}</b>. This approximation cannot separate indoor multipath, diffraction or antenna effects.</p>`:''
    return card(`<div class="split"><b>${target(x.target)}</b><small>${esc(methods[p.method])} · ${esc(p.name)}</small></div>${detail}
      ${correction}${x.exclusion?alertBox('Excluded · '+x.exclusion):''}
      <p>${esc(r.reasons.filter(why=>why!==change).join(' '))} Stability describes repeatability. A laptop cannot establish calibrated material loss.</p>
      <div class="row">${actions}</div>`)+
      `<div class="at-columns">${card(`<h2>Reading comparison</h2>${stats(r.reference,r.obstructed,[a,b].map(AttModel.width))}
        <p>${x.target.source==='manual'?'Entry times':'Capture start times'} (UTC)<br>A · ${fmt(a?.started)}<br>B · ${fmt(b?.started)}</p>
        <div class="row">${btn('attRedo:reference',a?'Repeat A':'Capture A')}${btn('attRedo:obstructed',b?'Repeat B':'Capture B','','',a?'':'disabled')}</div>
        ${raw(x,'Raw evidence and retained attempts ('+x.history.length+')')}`)}
        ${comparison(p,available)}</div>`+repetitions(p,x)+
      card(`<h2>Material and geometry</h2>${facts([
        ['Project / site',p.location],['Category',p.category],['Material',p.material],['Thickness (mm)',p.thickness],
        ['AP power (dBm)',x.power],['AP distances A / B (m)',(x.dA??'–')+' / '+(x.dB??'–')],['AP mounting',x.mount],['Height (m)',x.height],
        ['Levels A / B',(x.floorA||'–')+' / '+(x.floorB||'–')],['Vertical separation (m)',x.vertical],['Horizontal offset (m)',x.offset],['Radios co-located',x.colocated]
      ])}<p>${[p.construction,x.geometry,p.notes].filter(Boolean).map(esc).join('<br>')}</p>
        <div class="row">${points(x)}</div>${placement(p.method)}`)
  }
  return {methods,sources,target,card,placement,plot,stats,dbm,db,points,results,comparison,table,num}
})()
