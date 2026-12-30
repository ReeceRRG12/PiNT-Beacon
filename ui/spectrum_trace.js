// A self-contained journal. No executable settings, device paths or instructions
// are read from a session. Replay always consumes stored observations.
const SpectrumTrace=(S=>{
  const size=text=>new TextEncoder().encode(text).length
  const line=value=>JSON.stringify(value)+'\n'
  const check=S.requireValue
  const MiB=1048576, maxMiB=32, maxEvents=200000
  const mark=origin=>origin==='simulated'?S.training:'Recorded · Physical USB'
  const end=e=>Math.round((e.t+e.dt)*1e9)/1e9
  const finite=(k,v)=>{
    if (typeof v==='number') check(Number.isFinite(v))
    return v
  }
  // Version 2 is for USB snapshots, over a thousand a second. A row is the version 1 row
  // without what the header already says, or any field below that matches the last row of
  // its type. Power is the receiver's own 0.5 dB codes. Every value and gap is kept.
  const repeats={frame:['fftCount','wireFlags','gainMetadata','dropCount','discontinuity','flags'],gap:['flags','reason']}
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  // 0.5 dB per code relative to the quantiser ceiling. Code 0 is a floor.
  const levels=power=>{
    const codes=atob(power), values=[]
    for (let i=0;i<codes.length;i++) values.push((codes.charCodeAt(i)-255)/2)
    return values
  }
  // Refuse anything that restore could not give back exactly, before noting what to repeat.
  function compact(e,h,last) {
    const {type,seq,t,dt,wireSeq}=e, {rate}=h.config, row={type,seq,t,dt}
    check(same(e.config,h.config),'Receiver settings changed during the recording.')
    check(repeats[type].every(key=>e[key]!==undefined),'Incomplete receiver sample.')
    if (type==='frame') {
      check(Number.isInteger(wireSeq) && e.sampleIndex===Math.round(t*rate) && e.sampleSpan===Math.round(dt*rate),
        'Unexpected receiver timing.')
      Object.assign(row,{wireSeq,power:btoa(String.fromCharCode(...e.values.map(level=>{
        const code=2*level+255
        check(Number.isInteger(code) && code>=0 && code<=255,'Level outside the receiver scale.')
        return code
      })))})
    }
    for (const key of repeats[type]) if (!same(e[key],last[type][key])) row[key]=last[type][key]=e[key]
    return row
  }
  function restore(row,h,last) {
    const {type,seq,t,dt,wireSeq,power}=row, {rate,bins}=h.config
    check(Object.hasOwn(repeats,type) && !['origin','receiver','config','values'].some(key=>key in row),'Invalid spectrum row.')
    for (const key of repeats[type]) if (key in row) last[type][key]=row[key]
    const {flags,reason,fftCount,wireFlags,gainMetadata,dropCount,discontinuity}=last[type]
    const e={type,origin:h.origin,receiver:h.receiver,seq,t,dt,config:h.config,flags}
    if (type==='gap') return {...e,reason}
    check([wireSeq,fftCount,wireFlags,gainMetadata,dropCount].every(n=>Number.isSafeInteger(n) && n>=0)
      && typeof discontinuity==='boolean' && typeof power==='string' && power.length===4*Math.ceil(bins/3)
      && /^[A-Za-z0-9+/]+={0,2}$/.test(power),'Invalid spectrum row.')
    return {...e,wireSeq,sampleIndex:Math.round(t*rate),sampleSpan:Math.round(dt*rate),
      fftCount,wireFlags,gainMetadata,dropCount,discontinuity,
      // Decoded on each read. Holding every level would add hundreds of megabytes.
      get values() {return levels(power)}}
  }
  function header(source,id,startedAt,lab=null,details={}) {
    return {format:'beacon-spectrum',version:source.origin==='physical'?2:1,id,origin:source.origin,receiver:source.receiver,
      startedAt,config:source instanceof S.Simulator?source.read(0).config:source.config,timing:'monotonic seconds',generator:source.generator||null,
      annotations:(source.scene?.cues||[]).map(([t,text])=>({origin:source.origin,t,text})),lab,details}
  }
  function validateHeader(h) {
    check(h?.format==='beacon-spectrum' && [1,2].includes(h.version),'Unsupported spectrum trace format or version.')
    check(['physical','simulated'].includes(h.origin) && typeof h.receiver==='string'
      && typeof h.startedAt==='string' && h.startedAt.endsWith('Z') && Number.isFinite(Date.parse(h.startedAt))
      && typeof h.id==='string' && /^[a-f0-9-]{36}$/i.test(h.id) && h.timing==='monotonic seconds'
      && (h.origin==='physical'?h.generator===null:typeof h.generator?.id==='string' && Number.isInteger(h.generator.seed))
      && Array.isArray(h.annotations) && h.annotations.every(a=>a.origin===h.origin && Number.isFinite(a.t)
        && a.t>=0 && typeof a.text==='string') && (!h.lab || h.lab.origin===h.origin)
      && (h.version===1 || h.origin==='physical' && Number.isInteger(h.config?.rate) && h.config.rate>0
        && h.config.units==='dB relative'),'Invalid trace metadata.')
    S.validateConfig(h.config)
    return h
  }

  class Writer {
    constructor(meta,limit,append) {
      this.meta=validateHeader(meta)
      this.head=line(meta)
      this.bytes=size(this.head)
      check(Number.isInteger(limit) && limit>=1 && limit<=maxMiB && this.bytes<limit*MiB-1024,'Invalid trace size limit.')
      this.limit=limit*MiB
      this.append=append
      this.pending=''
      this.waiting=false
      this.queue=Promise.resolve()
      this.last=null
      this.repeated={frame:{},gap:{}}
      this.count=0
      this.flushed=0
    }
    write(e) {
      if (this.status) return false
      if (this.error) throw this.error
      S.validate(e,this.last)
      check(e.origin===this.meta.origin && e.receiver===this.meta.receiver && (this.last || e.t===0))
      const text=line(this.meta.version===2?compact(e,this.meta,this.repeated):e), bytes=size(text)
      if (this.bytes+bytes>this.limit-1024 || this.count>=maxEvents) {
        this.finish('limit')
        return false
      }
      this.bytes+=bytes
      this.pending+=text
      this.last=e
      this.count++
      // USB rows wait up to about 0.1 s, or the bridge would see hundreds of calls a second.
      if (this.pending.length>=65536 || this.count===1 || this.count%10===0 && e.t-this.flushed>=.1) {
        this.flush()
        this.flushed=e.t
      }
      return true
    }
    // One write at a time. If the computer is busy, the next takes everything that has built up.
    flush() {
      if (this.waiting) return
      this.waiting=true
      this.queue=this.queue.then(()=>{
        const chunk=this.pending
        this.pending=''
        this.waiting=false
        if (!this.error) return this.append(chunk)
      }).catch(e=>{this.error=e})
    }
    finish(status,reason='') {
      if (!this.status) {
        this.status=status
        const note=this.note?.()
        reason=[reason.slice(0,note?157-note.length:160),note].filter(Boolean).join(' · ')
        this.pending+=line({type:'end',duration:this.last?end(this.last):0,origin:this.meta.origin,status,reason:reason.slice(0,160)})
        this.flush()
      }
      return this.queue
    }
  }

  class Replay extends S.Source {
    constructor(text) {
      check(typeof text==='string' && text.length<=maxMiB*MiB && size(text)<=maxMiB*MiB,'Choose a trace up to '+maxMiB+' MiB.')
      const read=s=>{
        check(s.length<=131072,'Oversized spectrum row.')
        return JSON.parse(s,finite)
      }
      const split=text.indexOf('\n')
      check(split>0 && split<=MiB,'Incomplete spectrum header.')
      const h=validateHeader(read(text.slice(0,split)))
      super(h.origin,h.receiver,{seek:true})
      this.meta=h
      this.config=h.config
      this.records=[]
      this.result='interrupted'
      const repeated={frame:{},gap:{}}
      let last=null
      for (let start=split+1;start<text.length;) {
        const at=text.indexOf('\n',start)
        if (at<0) break // Interrupted final write. Only complete rows are evidence.
        let e=read(text.slice(start,at))
        start=at+1
        if (e.type==='end') {
          check(start===text.length && last && e.origin===h.origin && e.duration===end(last)
            && ['complete','interrupted','limit','stopped'].includes(e.status),'Invalid end of recording.')
          this.result=e.status
          this.reason=typeof e.reason==='string'?e.reason:''
          break
        }
        if (h.version===2) e=restore(e,h,repeated)
        check(this.records.length<maxEvents && e.origin===h.origin && e.receiver===h.receiver &&
          (last || e.t===0 && S.compatible(h.config,e.config)),'Mixed origins, invalid time or incompatible trace.')
        last=S.validate(h.version===2?{...e}:e,last)
        this.records.push(e)
      }
      check(last,'No complete samples in this recording.')
      this.fixed=this.records.every(e=>S.compatible(h.config,e.config))
      this.duration=end(last)
    }
    // Playback and the waterfall use the same levels many times, so give them a copy that holds them.
    read(i) {
      const e=this.records[i]
      return e && this.meta.version===2?{...e}:e
    }
  }
  function summary(trace) {
    let highest=-Infinity, frequency, t, missing=0, frames=0
    for (const e of trace.records) {
      if (e.type==='gap') {missing+=e.dt;continue}
      frames++
      const peak=Math.max(...e.values)
      if (peak>highest) {
        highest=peak
        frequency=e.config.first+e.values.indexOf(peak)*e.config.spacing
        t=e.t
      }
    }
    return [mark(trace.origin),frames+' frames',missing.toFixed(3)+' s missing',
      frames?highest.toFixed(2)+' '+trace.config.units+' at '+(+frequency.toFixed(6))+' MHz, '+t+' s':'No measured peak'].join(' · ')
  }
  function compare(a,b) {
    check(a.origin===b.origin,'Training and physical evidence cannot be compared.')
    check([a,b].every(trace=>trace.records.every(e=>S.compatible(a.config,e.config))),
      'Choose recordings with the same fixed tuning, gain, units and layout.')
    return [summary(a),summary(b)]
  }
  function output(trace,kind,redact) {
    const h=trace.meta, label=mark(trace.origin)
    const note='Uncalibrated snapshots. Missing intervals are unknown. Power cannot identify a transmitter, airtime or OFDMA.'
    const run=redact?'':h.lab?.runId||''
    const name=redact?'Redacted':h.receiver
    if (kind==='csv') {
      const rows=['\ufeff'+labCSVLine(['origin','view','receiver','start_utc','run_id','seq','offset_s','duration_s','status',
        'channel','centre_MHz','span_MHz','first_MHz','step_MHz','gain_dB_or_PHY_index','unit','quality','limitations','bins_ascending'])]
      for (const e of trace.records) {
        const c=e.config
        rows.push(labCSVLine([label,'Recorded',name,h.startedAt,run,e.seq,e.t,e.dt,e.type,c.channel,c.centre,c.span,
          c.first,c.spacing,c.gainMode==='AGC'?'AGC':c.gain,c.units,redact?e.type:[e.reason,...e.flags].filter(Boolean).join(' / '),note,
          // In brackets, or a spreadsheet could take the first negative level for a formula.
          e.values?'['+e.values.join(' ')+']':'']))
      }
      return rows.join('')
    }
    // One row a second, or sooner if the settings change. A gap counts in each second it covers.
    const rows=[], time=t=>+t.toFixed(3)
    for (const e of trace.records) {
      const {values}=e, stop=end(e)
      let t=e.t
      do {
        const next=values?stop:Math.min(stop,Math.floor(t)+1)
        let row=rows.at(-1)
        if (!row || !S.compatible(row.c,e.config) || Math.floor(row.t)!==Math.floor(t)) {
          row={t,c:e.config,peak:-Infinity,snapshots:0,missing:0,gap:0,longest:0}
          rows.push(row)
        }
        if (values) {
          row.peak=Math.max(row.peak,...values)
          row.snapshots++
          row.gap=0
        } else {
          row.missing+=next-t
          row.gap+=next-t
          row.longest=Math.max(row.longest,row.gap)
        }
        row.end=t=next
      } while (t<stop)
    }
    return `<!doctype html><html lang="en-GB"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(label)} · Spectrum</title>
      <style>body{font:15px system-ui;margin:6%;color:#123}td,th{text-align:left;padding:6px;border-bottom:1px solid #aaa}
      table{border-collapse:collapse;width:100%}thead{display:table-header-group}</style>
      <h1>${esc(label)} · Spectrum</h1><p>Exported by ${esc(exporter)} · Recorded data${redact?' · Redacted':''}</p>
      <p>${esc(summary(trace))}</p>
      <p>Recording started ${esc(h.startedAt)} · ${esc(name)} · ${esc(run)} · ${esc(trace.result)} · ${trace.duration} s</p>
      <p>${esc(note)} Ascending bins. Time relative to start on a monotonic clock.</p>
      <p>Snapshots are grouped by second. Each row gives the highest level in any bin during that time, however briefly it was there. Export CSV for every snapshot.</p>
      ${h.lab?`<h2>Lab timeline</h2><p>${h.lab.offset===null?'Unaligned clocks':'Run offset '+h.lab.offset+' s · uncertainty '+h.lab.uncertainty+' s'}</p>
        ${h.lab.rows.map(row=>`<p>${esc(label)} · ${row.start} to ${row.end} s · ${esc(row.client)} · ${esc(row.metric)} · ${esc(row.value)} ${esc(row.unit)}</p>`).join('')}`:''}
      <table><thead><tr><th>${esc(label)}<br>Interval (s)</th><th>Channel · MHz / span</th><th>Gain (${trace.origin==='physical'?'PHY index':'dB'})</th>
        <th>Highest level</th><th>Snapshots</th><th>Missing (s)</th><th>Longest gap (s)</th></tr></thead><tbody>
      ${rows.map(r=>`<tr><td>${time(r.t)} to ${time(r.end)}</td><td>${r.c.channel} · ${r.c.centre} / ${r.c.span}</td><td>${r.c.gainMode==='AGC'?'AGC':r.c.gain}</td>
        <td>${r.snapshots?r.peak.toFixed(2)+' '+r.c.units:'No sample'}</td><td>${r.snapshots}</td><td>${time(r.missing)}</td><td>${+r.longest.toFixed(4)}</td></tr>`).join('')}</tbody></table></html>`
  }
  return {header,Writer,Replay,summary,compare,output,mark,maxMiB,levels}
})(typeof module!=='undefined'?require('./spectrum.js'):Spectrum)
if (typeof module!=='undefined') module.exports=SpectrumTrace
