// Only portable summaries cross the material-library boundary. A .beacon file
// remains the authoritative copy of each linked profile and its observations.
const AttFiles=(()=>{
  const bands=['2.4','5','6']
  const methods={sides:'Opposite sides',door:'Open vs closed',levels:'Between levels'}
  const schema='PiNT Beacon material library/1'
  const limit=8*1024*1024
  const csv=rows=>'\ufeff'+labCSVLine(Object.keys(rows[0]))+rows.map(row=>labCSVLine(Object.values(row))).join('')
  const optional=(v,unit='')=>v==null?'Unavailable':Number(v.toFixed(2))+unit

  function fieldOnly(profile) {
    const mismatch=row=>(row.source==='demo')!==profile.simulated
    const mixed=pair=>mismatch(pair.target) || [pair.reference,pair.obstructed,...pair.history.map(h=>h.capture)]
      .some(c=>c?.samples.some(mismatch))
    if (typeof profile?.simulated!=='boolean' || profile.pairs.some(mixed))
      throw Error('Keep field measurements and simulations separate.')
    return !profile.simulated
  }

  function summaries(material,profiles) {
    const linked=new Set(material.profileIds)
    const selected=profiles.filter(p=>linked.has(p.id))
    if (selected.length!==linked.size || !selected.every(fieldOnly))
      throw Error('Check the links to field measurements in the material library.')
    const pairs=selected.flatMap(p=>p.pairs)
    const local=[], assessments=[]
    for (const band of bands) {
      const rows=pairs.filter(p=>p.target.band===band)
      if (!rows.length) continue
      const {median,count,spread,quality,reasons}=AttModel.aggregate(rows,false,true)
      assessments.push({band,quality,reasons,count})
      if (!count) continue
      const sources=new Set(rows.filter(AttModel.included).map(p=>p.target.source))
      const source=sources.size===1?[...sources][0]:'mixed'
      local.push({band,source,median,count,spread,quality})
    }
    return {local,imported:material.imported,assessments}
  }

  // Reject unknown keys, including attempted links, identifiers and actions.
  // No data is applied until the entire candidate workspace passes preflight.
  function validate(file) {
    const shape=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) &&
      Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k))
    const string=(s,n=200)=>typeof s==='string' && s.length<=n &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)
    if (!shape(file,['schema','origin','materials']) || file.schema!==schema || file.origin!=='field' ||
        !Array.isArray(file.materials) || !file.materials.length || file.materials.length>2000)
      throw Error('Choose a Beacon version 1 field material library with 1 to 2,000 entries.')
    for (const [index,m] of file.materials.entries()) {
      const fail=()=>{throw Error('Invalid material or observed loss in entry '+(index+1)+'. No materials imported.')}
      if (!shape(m,['name','category','thickness','method','construction','description','summaries']) ||
          !string(m.name) || !m.name.trim() || !string(m.category) || !string(m.description,2000) ||
          !string(m.construction,2000) || !Object.keys(methods).includes(m.method) ||
          !(m.thickness===null || Number.isFinite(m.thickness) && m.thickness>0) ||
          !Array.isArray(m.summaries) || m.summaries.length>300) fail()
      for (const s of m.summaries) {
        if (!shape(s,['band','source','median','count','spread','quality']) || !bands.includes(s.band) ||
            !['link','manual','scan','mixed'].includes(s.source) || !['Good','Fair','Poor'].includes(s.quality) ||
            !Number.isFinite(s.median) || Math.abs(s.median)>200 ||
            !Number.isInteger(s.count) || s.count<1 || s.count>1e6 ||
            !Number.isFinite(s.spread) || s.spread<0 || s.spread>400 ||
            s.count===1 && s.spread!==0) fail()
      }
    }
  }

  function parse(text,existing=0) {
    if (typeof text!=='string' || new TextEncoder().encode(text).length>limit)
      throw Error('Choose a UTF-8 JSON file up to 8 MiB.')
    let file
    try {file=JSON.parse(text)} catch {throw Error('Cannot read this material library. Check the JSON syntax.')}
    validate(file)
    if (existing+file.materials.length>2000) throw Error('A workspace can hold up to 2,000 materials.')
    const now=clock()
    return file.materials.map(({summaries,...fields})=>({...fields,id:labId(),created:now,modified:now,
      location:'',notes:'',profileIds:[],imported:summaries}))
  }

  function library(materials,profiles,kind,redact=true) {
    const rows=[], file={schema,origin:'field',materials:[]}
    for (const [i,m] of materials.entries()) {
      const {local,imported,assessments}=summaries(m,profiles)
      const name=redact?'Material '+(i+1):m.name, category=redact?'':m.category
      const {thickness,method}=m
      const values=[...local,...imported]
      if (kind==='json') {
        if (values.length>300) throw Error('A portable material can hold up to 300 summaries. Export local profiles separately.')
        file.materials.push({name,category,thickness,method,description:redact?'':m.description,
          construction:redact?'':m.construction,summaries:values})
      } else {
        for (const s of values.length?values:[null]) rows.push({
          material_number:i+1,material:name,category,thickness_mm:thickness,method:methods[method],
          evidence:s?(local.includes(s)?'Workspace':'Imported summary (unverified)'):
            assessments.length?'No included measurements':'Unmeasured',
          source:s?.source,band_GHz:s?.band,observed_median_dB:s?.median,pairs:s?.count,spread_dB:s?.spread,quality:s?.quality
        })
      }
    }
    if (kind!=='json') return csv(rows)
    validate(file)
    const text=JSON.stringify(file)
    if (new TextEncoder().encode(text).length>limit) throw Error('Select fewer materials to stay within 8 MiB.')
    return text
  }

  function profile(p,kind,redact=true) {
    const mode=fieldOnly(p)?'FIELD':'SIMULATED'
    const free=value=>redact?'':value
    const stamp=value=>redact?'':(reportUTC(value) ?? value)
    const aliases=new Map()
    function alias(type,value) {
      if (!value || !redact) return value
      if (!aliases.has(type)) aliases.set(type,new Map())
      const ids=aliases.get(type)
      if (!ids.has(value)) ids.set(value,type+' '+(ids.size+1))
      return ids.get(value)
    }
    const reason=value=>value && redact?'Redacted':value
    const rows=[], html=[]
    const details={mode,profile:redact?'Redacted profile':p.name,created_UTC:stamp(p.created),location:free(p.location),
      material:free(p.material),category:free(p.category),thickness_mm:p.thickness,
      method:methods[p.method],construction:free(p.construction),notes:free(p.notes)}
    const results=new Map()
    for (const band of bands) {
      const pairs=p.pairs.filter(pair=>pair.target.band===band)
      if (pairs.length) results.set(band,[AttModel.aggregate(pairs),AttModel.aggregate(pairs,true)])
    }
    for (const [index,pair] of p.pairs.entries()) {
      const t=pair.target, r=AttModel.result(pair)
      const [observed,adjusted]=results.get(t.band)
      const use=AttModel.included(pair) && observed.count>0
      const base={mode,profile:details.profile,pair:index+1,position:free(pair.position),
        source:t.source,interface:alias('Adapter',t.interface),ssid:alias('Network',t.ssid),bssid:alias('Radio',t.bssid),
        band_GHz:t.band,channel:t.channel,observed_included:use?'yes':'no',exclusion:reason(pair.exclusion)}
      if (kind==='raw') {
        const attempts=[...pair.history,...['reference','obstructed'].map(side=>({side,capture:pair[side]}))]
        for (const [n,{side,capture:c}] of attempts.entries()) {
          if (!c) continue
          for (const s of c.samples.length?c.samples:[null]) rows.push({...base,
            condition:side,capture:n<pair.history.length?'Retained attempt '+(n+1):'Current',
            status:c.status,capture_reason:reason(c.reason),started_UTC:stamp(c.started),limit_s:c.timeLimit,capture_s:c.elapsed,
            pending_at_deadline:c.pendingAtEnd?'yes':'no',
            received_UTC:stamp(s?.time),observed_UTC:stamp(s?.observedAt),elapsed_s:s?.elapsed,
            sample_source:s?.source,sample_interface:alias('Adapter',s?.interface),sample_bssid:alias('Radio',s?.bssid),
            sample_band_GHz:bands.includes(s?.band)?s.band:free(s?.band),sample_channel:s?.channel,sample_width_MHz:s?.width,rssi_dBm:s?.rssi,freshness:s?.freshness,
            observation_key:alias('Reading',s?.token),sample_state:!s?'No samples':s.reason?'Rejected':'Accepted',
            used_in_band_median:use && n>=pair.history.length && s && !s.reason?'yes':'no',
            rejected_reason:reason(s?.reason)})
        }
        continue
      }
      if (kind==='html') {
        html.push(pairReport(pair,r,base,redact))
        continue
      }
      const row={...details,...base,width_MHz:t.width,centre_MHz:t.center,frequency_MHz:t.frequency,
        vendor:free(t.vendor),settle_s:pair.settle,duration_s:pair.duration,repetitions:pair.repetitions,
        power_dBm:pair.power,co_located:pair.colocated,vertical_m:pair.vertical,offset_m:pair.offset,
        height_m:pair.height,mount:free(pair.mount),geometry:free(pair.geometry),
        reference_distance_m:pair.dA,obstructed_distance_m:pair.dB,distance_compensation:pair.compensate,
        observed_loss_dB:r.loss,distance_difference_dB:r.correction,distance_adjusted_dB:r.adjusted,
        quality:r.quality,assessment:r.reasons.join(' ')}
      for (const [side,suffix] of [['reference','A'],['obstructed','B']]) {
        const point=pair['point'+suffix], c=pair[side], s=r[side]
        const width=AttModel.width(c)
        if (width==='mixed' && r.loss==null) row.assessment+=' Mixed channel widths in the '+side+' capture.'
        const fields={floor:free(pair['floor'+suffix]),plan:free(point?.planId),pin:free(point?.pinId),
          x:free(point?.x),y:free(point?.y),started_UTC:stamp(c?.started),status:c?.status,reason:reason(c?.reason),
          limit_s:c?.timeLimit,captured_s:c?.elapsed,width_MHz:width==='mixed'?null:width,count:s.count,missing:s.missing,fresh:s.fresh,
          min_dBm:s.min,max_dBm:s.max,mean_dBm:s.mean,median_dBm:s.median,sd_dB:s.sd,iqr_dB:s.iqr,
          observation_span_s:s.duration,cadence_s:s.cadence}
        for (const [k,v] of Object.entries(fields)) row[side+'_'+k]=v
      }
      if (t.width!=null) row.assessment+=' width_MHz records the channel width at selection.'
      for (const [metric,a] of [['observed',observed],['adjusted',adjusted]]) {
        for (const k of ['median','min','max','spread']) row['band_'+metric+'_'+k+'_dB']=a[k]
        row['band_'+metric+'_count']=a.count
        row['band_'+metric+'_excluded']=a.excluded
        row['band_'+metric+'_quality']=a.quality
        row['band_'+metric+'_assessment']=a.reasons.join(' ')
      }
      rows.push(row)
    }
    if (kind==='html') return report(details,results,html)
    if (!rows.length) throw Error('Capture a measurement before exporting this file.')
    return csv(rows)
  }

  function table(head,rows) {
    const cells=(values,tag)=>values.map(v=>`<${tag}>${esc(v)}</${tag}>`).join('')
    return `<table><thead><tr>${cells(head,'th')}</tr></thead><tbody>${rows.map(row=>`<tr>${cells(row,'td')}</tr>`).join('')}</tbody></table>`
  }

  function pairReport(pair,r,base,redact) {
    const t=pair.target
    const details=[base.ssid,base.bssid,base.interface,t.band+' GHz',t.channel && 'Ch '+t.channel,
      t.width && 'Width at selection '+t.width+' MHz',t.center && 'Centre at selection '+t.center+' MHz',base.source,
      pair.power!=null && 'Power '+pair.power+' dBm','Co-located radios · '+pair.colocated]
    const geometry=[pair.height!=null && 'Height '+pair.height+' m',pair.vertical!=null && 'Separation '+pair.vertical+' m',
      pair.offset!=null && 'Offset '+pair.offset+' m']
    if (!redact) geometry.push(pair.floorA,pair.floorB,pair.mount,pair.geometry)
    const lines=['reference','obstructed'].map((side,i)=>{
      const c=pair[side], s=r[side]
      return [i?'Obstructed':'Reference',c?.status||'Absent',s.count,s.fresh,s.missing,
        ...[s.min,s.median,s.max,s.mean,s.sd,s.iqr,s.duration,s.cadence].map(n=>optional(n))]
    })
    const timing=['reference','obstructed'].map((side,i)=>{
      const c=pair[side]
      if (!c) return ''
      const notes=redact?'':[reportUTC(c.started) ?? c.started,c.reason].filter(Boolean).join(' · ')
      const duration=t.source==='manual'?'Entered manually':optional(c.elapsed,' s')+' of '+c.timeLimit+' s'
      const width=AttModel.widthLabel(AttModel.width(c))
      return [i?'Obstructed':'Reference',duration,width && 'Channel width '+width,notes].filter(Boolean).join(' · ')
    })
    const loss=[`Observed ${optional(r.loss,' dB')}`,base.observed_included==='no'?'Excluded':'Included',base.exclusion,r.quality]
    if (pair.dA!=null || pair.dB!=null || pair.compensate) {
      loss.push('dA '+optional(pair.dA,' m'),'dB '+optional(pair.dB,' m'))
      if (pair.compensate) loss.push('Correction '+optional(r.correction,' dB'),'Adjusted '+optional(r.adjusted,' dB'))
    }
    const change=r.loss==null?'':AttModel.widthChange(pair)
    const text=items=>esc(items.filter(Boolean).join(' · '))
    return `<section>
      <h2>${base.mode} · Pair ${base.pair} ${esc(base.position)}</h2>
      <p>${text(details)}<br>${text(geometry)}</p>
      <b>${text(loss)}</b>${change?`<p><b>${esc(change)}</b></p>`:''}
      ${table(['Condition','State','Used','Fresh','Missed','Min','Median','Max','Mean','SD','IQR','Span','Interval'],lines)}
      <p>${text(timing)}<br>${esc(r.reasons.filter(why=>why!==change).join(' '))}</p>
    </section>`
  }

  function report(details,results,pairs) {
    const {mode,profile,created_UTC,location,material,category,thickness_mm,method,construction,notes}=details
    const context=[created_UTC,location,material,category,thickness_mm && thickness_mm+' mm',method,construction,notes]
    const lines=[]
    for (const [band,metrics] of results) {
      metrics.forEach((s,i)=>{
        if (i && !s.count) return
        lines.push([band,i?'Adjusted':'Observed',s.count,s.excluded,
          ...[s.median,s.min,s.max,s.spread].map(n=>optional(n)),s.quality])
      })
    }
    return `<!doctype html><html lang="en-GB"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
      <title>${mode} · PiNT Beacon · ${esc(profile)}</title>
      <style>
        body{margin:3em auto;padding:0 3%;max-width:1000px;color:#172c3d;font:15px/1.5 system-ui;overflow-wrap:anywhere}
        h1{margin:0 0 .4em}h2{font-size:1.2em;color:#096556;margin:0}p{margin:.6em 0}
        section{border-top:2px solid #82aaa4;margin-top:1.6em;padding-top:1em;break-inside:avoid}
        table{margin-top:.7em;border-collapse:collapse;width:100%;font-size:.85em}
        th,td{text-align:right;padding:.4em;border-bottom:1px solid #c0cdd6}th{color:#096556}
        th:first-child,td:first-child{text-align:left}
        @page{margin:14mm}@media print{body{margin:0;padding:0;font-size:10pt}table{font-size:8pt}th,td{padding:.22em}}
      </style>
      <h2>PiNT Beacon · Attenuation Profiler · ${mode}</h2>
      <p>Exported by ${esc(exporter)}</p>
      <h1>${esc(profile)}</h1><p>${esc(context.filter(Boolean).join(' · '))}</p>
      ${table(['GHz','Loss (dB)','Pairs','Excluded','Median','Min','Max','Spread','Stability'],lines)}
      ${[...results].map(([band,metrics])=>metrics.map((s,i)=>i&&!s.count?'':
        `<p>${esc(band)} GHz · ${i?'Adjusted':'Observed'} · ${esc(s.reasons.join(' '))}</p>`).join('')).join('')}
      <p>Observed loss is the median reference RSSI minus the median obstructed RSSI. Each band uses the
      median of included paired losses. Negative loss means a stronger obstructed signal.
      Check reflections, orientation and geometry.</p>
      <p>Adjusted estimates subtract 20 × log₁₀(dB / dA) for three-dimensional receiver distances in metres.
      This free-space approximation cannot correct for diffraction, multipath or antenna patterns.
      Stability reflects repeatability. These estimates are uncalibrated.</p>
      <p>Signal levels are in dBm. Sample standard deviation (SD) and interquartile range (IQR) are in dB.
      Span and mean interval are in seconds. Missed includes rejected readings. Fresh counts confirmed fresh readings only.
      Manual times record entry. For individual observations and retained attempts see the raw CSV.</p>
      ${pairs.join('')}</html>`
  }
  return {methods,bands,parse,library,summaries,profile}
})()
