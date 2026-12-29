const palette = Array.from({length:10},(_,i)=>'var(--radio-'+(i+1)+')')
const radioColours = new Map()
const bands=['2.4','5','6']
const widthText = r => r.channel_layout || r.width
const label = r => r.ssid || 'Hidden / withheld'
const unheard='Not heard in this scan. Windows returned an earlier reading.'
const connected = r => address(r) && address(r)===address(scan()?.link)
function preferredBand(snapshot) {
  if (prefs.band!=='auto') return prefs.band
  const available=bands.filter(b=>snapshot?.radios.some(r=>r.band===b))
  return [snapshot?.link?.band,'5',...available].find(b=>available.includes(b)) ||
    (snapshot?.radios.length?'all':'5')
}
function radioColour(r) {
  if (connected(r)) return palette[0]
  // Signal order changes from scan to scan. Keep each radio's colour stable.
  const key=address(r) || JSON.stringify([r.band,r.channel,r.ssid])
  if (!radioColours.has(key)) radioColours.set(key,1+radioColours.size%(palette.length-1))
  return palette[radioColours.get(key)]
}
function radios() {
  return (scan()?.radios || []).map((r,id)=>({...r,id,ap_identity:r.ap_identity,apName:apTitle(r)})).filter(r=>band==='all' || r.band===band)
    .map(r=>({...r,colour:radioColour(r)}))
    .filter(r=>prefs.minRssi==null || (Number.isFinite(r.rssi) && r.rssi>=prefs.minRssi))
    .filter(r=>searchText([r.ssid,r.bssid,r.channel,r.security,r.phy,r.frequency,apSearch(r)].join(' ')).includes(searchText(search)))
}
function mapPage() {
  if (isDemo() && !recent()) return heading('Frequency map',demoNotice,btn('demo','Load demo','map','primary'))
  const rows = scan()?.radios||[]
  const n = new Set(rows.map(r=>r.ssid).filter(Boolean)).size
  const count = b=>rows.filter(r=>r.band===b).length
  const unknown = rows.filter(r=>!bands.includes(r.band)).length
  return heading('Frequency map', scan()?`${rows.length} beacons <em>·</em> ${n} named networks <em>·</em> ${esc(scan().room || 'Scan')} at ${dateTime(scan().time)}`:
    'Scan here to record nearby beacons and their advertised channels.',
    `${doc.scans.length?btn('history','Scans','history'):''}
     ${select('auto', [[0,'Manual'],[15,'Every 15 s'],[30,'Every 30 s'],[60,'Every 60 s']],interval,'Scan interval')}
     ${btn('scan','Scan now','scan','primary')}`)+
    (error?alertBox(error)+btn('permission','Wi-Fi permissions','gear'):'')+
    `<section class="panel spectrum">
      <div class="split bandrow">
        <div class="segmented">${[...bands,...(unknown?['all']:[])].map(b=>btn('band:'+b,
          `${b==='all'?'All bands':b+' GHz'} <span>${b==='all'?rows.length:count(b)}</span>`, '',band===b?'chosen':'')).join('')}</div>
        <label class="check"><input type="checkbox" id="threshold" ${threshold?'checked':''}>Show target <b>${doc.limits.rssi} dBm</b></label>
      </div>
      <div id="chart"></div>
      <div class="legend split"><div class="row"><span class="key">${icon('wifi',15)} Associated AP</span>
      <span class="key"><span class="range"></span> Channel width</span>
      <span class="key"><span class="unknown"></span> Primary only</span></div>
      ${btn('mapinfo','How to read','info','text')}</div>
    </section>
    <section class="panel list">
      <div class="split listhead"><h2>Visible beacons <span id="count"></span></h2>
      <div class="row">${prefs.minRssi==null?'':btn('settings','≥ '+prefs.minRssi+' dBm','sliders')}
      <label class="search">${icon('search')}<input id="search" type="search" autocomplete="off" placeholder="Find network, AP or model" aria-label="Find SSID, BSSID, channel, AP name, make, model or OUI owner" value="${esc(search)}"></label>
      ${btn('export:csv','CSV','export')}</div></div>
      <div class="scroll" id="beacons"></div>
    </section>`
}
function drawMap() {
  if (!$('#chart')) return
  const rows = radios()
  const shown = rows.slice().sort((a,b)=>{
    const A=a[sortBy], B=b[sortBy]
    if (A==null||B==null) return Number(A==null)-Number(B==null)
    return (typeof A==='number'?A-B:String(A).localeCompare(String(B)))*(descending?-1:1)
  })
  $('#count').textContent=rows.length
  const cols=[['ssid','SSID'],['apName','Access point'],['bssid','BSSID'],['rssi','RSSI'],['channel','Channel'],['width','Width'],['frequency','Primary'],['snr','SNR'],['phy','PHY'],['security','Security']]
  $('#beacons').innerHTML = shown.length ? `<table><thead><tr>${cols.map(([key,name])=>`<th>${btn('sort:'+key,name+(key===sortBy?icon(descending?'arrow':'up',14):''),'','sort')}</th>`).join('')}<th></th></tr></thead><tbody>
    ${shown.map(r=>`<tr data-radio="${r.id}" data-action="radio:${r.id}" style="--accent:${r.colour}">
    <td><button class="cell"><i></i><span>${esc(label(r))}</span>${connected(r)?icon('wifi',15):''}</button></td>
    <td>${apCell(r)}</td><td class="mono">${fmt(r.bssid)}</td>
    <td><div class="signal" ${heard(r)?'':`title="${unheard}"`}>${signalBars(r.rssi)} ${fmt(r.rssi,` <small>dBm${heard(r)?'':' · older'}</small>`)}</div></td>
    <td>${fmt(r.channel)}${band==='all'?' / '+fmt(r.band,' GHz'):''}</td><td>${fmt(widthText(r),' <small>MHz</small>')}</td>
    <td>${fmt(r.frequency,' <small>MHz</small>')}</td><td>${fmt(r.snr,' <small>dB</small>')}</td>
    <td>${fmt(r.phy)}</td><td>${fmt(r.security)}</td><td>${icon('right',14)}</td></tr>`).join('')}
    </tbody></table>` : empty(search||prefs.minRssi!=null?'No beacons match the filters.':'No beacons in this band.')
  plot(rows)
}
const usableLevel=v=>Number.isFinite(v) && Math.abs(v)<=200
function signalBars(rssi) {
  return `<span class="bars">${[-92,-78,-67,-55].map(t=>`<s class="${Number.isFinite(rssi)&&rssi>=t?'lit':''}"></s>`).join('')}</span>`
}
function plot(rows) {
  const chart=$('#chart')
  if (!chart) return
  if (band==='all' || !rows.length) {
    chart.innerHTML=empty(band==='all'?'Choose one band to see its channel map.':scan()&&(search||prefs.minRssi!=null)?'No beacons match the filters.':scan()?'No readings for this band in the selected scan.':'No scan recorded yet.',
    !scan()?btn('scan','Scan now','scan','primary')+btn('page:spectrum','Training','spectrum'):'')
    return
  }
  const w=Math.max(580,chart.clientWidth), h=chart.clientHeight||325
  const L=54, R=w-26, top=34, base=h-39, gap=26
  const freqs=rows.flatMap(r=>segments(r).flat())
  const [lo,hi]=band==='2.4'?[2398,2498]:band==='5'?[5160,5845]:[5925,7135]
  const min=Math.min(lo,...freqs), max=Math.max(hi,...freqs)
  // The unused interval between channels 64 and 100 is visibly broken, never silently compressed.
  const split=band==='5' && !freqs.some(f=>f>5330 && f<5490)
  const scale=(R-L-(split?gap:0))/(max-min-(split?160:0))
  const x=f=>L+(f-min)*scale+(split&&f>=5490 ? gap-160*scale : 0)
  // A damaged file can hold any number. Leave impossible levels off, or the grid never ends.
  const levels=rows.map(r=>r.rssi).filter(usableLevel)
  const bottom=Math.min(-90,...levels.map(v=>Math.floor(v/10)*10))
  const peak=Math.max(-30,...levels.map(v=>Math.ceil(v/10)*10))
  const y=rssi=>base-((rssi-bottom)/(peak-bottom))*(base-top)
  const ticks=band==='2.4'?Array.from({length:14},(_,i)=>i+1):band==='5'?
    [36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165,169,173,177].filter(c=>5000+c*5<=max):
    Array.from({length:15},(_,i)=>1+i*16)
  let grid='', defs='', paths='', labels='', omitted=0
  for (let r=peak;r>=bottom;r-=10) {
    grid+=`<path d="M${L} ${y(r)}H${R}"/><text x="${L-13}" y="${y(r)+4}" text-anchor="end">${r}</text>`
  }
  grid+=`<text x="${L-13}" y="15" text-anchor="end">dBm</text><text x="${L-13}" y="${base+23}" text-anchor="end">Ch</text>`
  ticks.forEach((c,i)=>{
    const X=x(band==='2.4'?(c===14?2484:2407+c*5):(band==='5'?5000:5950)+c*5)
    if (w<900 && band==='5' && i%2) return
    grid+=`<path d="M${X} ${top}V${base}" class="vertical"/><text x="${X}" y="${base+23}" text-anchor="middle">${c}</text>`
  })
  if (split) grid+=`<rect x="${x(5330)+2}" y="${top}" width="22" height="${base-top}" fill="var(--panel)"/><text x="${x(5330)+13}" y="${base+23}" text-anchor="middle">//</text>`
  if (threshold && doc.limits.rssi>=bottom && doc.limits.rssi<=peak) grid+=`<path d="M${L} ${y(doc.limits.rssi)}H${R}" class="limit"/>`
  const boxes=[]
  for (const r of rows.slice().sort((a,b)=>b.rssi-a.rssi)) {
    const parts=segments(r)
    if (!parts.length || !usableLevel(r.rssi)) {omitted++;continue}
    const c=r.colour, Y=y(r.rssi), id=r.id
    defs+=`<linearGradient id="ink${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${c}" stop-opacity=".33"/><stop offset="100%" stop-color="${c}" stop-opacity=".035"/></linearGradient>`
    const text=label(r).length>17?label(r).slice(0,15)+'…':label(r)
    const hint=esc([label(r),...apLines(r),r.bssid||'Unknown BSSID',`Ch ${r.channel} · ${widthText(r)||'?'} MHz · ${r.rssi} dBm${heard(r)?'':' · '+unheard}`].join(' · '))
    for (const [a,b] of parts) {
      const A=x(a),B=x(b),mid=(A+B)/2,rad=Math.min((B-A)*.22,28)
      const d=A===B?`M${A} ${base}V${Y}`:
        `M${A} ${base} C${A+rad*.45} ${base-5} ${A+rad*.35} ${Y} ${A+rad} ${Y} H${B-rad} C${B-rad*.35} ${Y} ${B-rad*.45} ${base-5} ${B} ${base}`
      const attrs=`data-radio="${id}" data-action="radio:${id}"`
      paths+=`<g ${attrs} ${heard(r)?'':'opacity=".4"'}><title>${hint}</title><path d="${d}" fill="url(#ink${id})" stroke="${c}" stroke-width="${connected(r)?2.8:2}" ${A===B?'stroke-dasharray="4 3"':''}/>
        ${A===B?`<circle cx="${A}" cy="${Y}" r="4" fill="${c}"/>`:''}</g>`
      const radius=text.length*3.7+12,X=Math.max(L+radius,Math.min(R-radius,mid))
      if (!boxes.some(box=>Math.abs(box.Y-Y)<20 && Math.abs(box.X-X)<box.radius+radius)) {
        boxes.push({X,Y,radius})
        labels+=`<text ${attrs} x="${X}" y="${Y-10}" fill="${c}" text-anchor="middle"><title>${hint}</title>${connected(r)?'● ':''}${esc(text)}</text>`
      }
    }
  }
  chart.innerHTML=`<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%"><defs>${defs}</defs><g class="grid">${grid}</g>${paths}${labels}</svg>${omitted?`<small class="omitted">${omitted} without a usable signal or frequency</small>`:''}`
}
function radioDetails(id) {
  const r=scan().radios[id]
  const common=scan().radios.filter(o=>overlaps(r,o))
  const section=common.length?`<h3>Overlapping channel ranges</h3><p>${common.map(o=>esc(label(o))+' (ch '+fmt(o.channel)+')').join(', ')}</p>`:''
  modal(label(r),`<p class="mono">${fmt(r.bssid)} ${connected(r)?' · Associated AP':''}</p>${heard(r)?'':alertBox(unheard)}`+
    facts([['Signal',fmt(r.rssi,' dBm')],['Noise',fmt(r.noise,' dBm')],['SNR',fmt(r.snr,' dB')],['Band',fmt(r.band,' GHz')],
      ['Channel',r.channel],['Width',fmt(widthText(r),' MHz')],['Primary',fmt(r.frequency,' MHz')],['Centre',fmt(r.center??r.segment_centers?.join(' / '),' MHz')],
      ['PHY',r.phy],['Security',r.security],['AP load',fmt(r.channel_utilisation,' %')],['Clients',r.station_count]])+
      apDetails(r)+section+raw(r),'',true)
}
