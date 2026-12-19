// A self-contained journal. No executable settings, device paths or instructions
// are read from a session. Replay always consumes stored observations.
const SpectrumTrace=(S=>{
  const size=text=>new TextEncoder().encode(text).length
  const line=value=>JSON.stringify(value)+'\n'
  const check=S.requireValue
  const MiB=1048576
  const mark=origin=>origin==='simulated'?S.training:'Recorded · Physical USB'
  const end=e=>Math.round((e.t+e.dt)*1e9)/1e9
  const finite=(k,v)=>{
    if (typeof v==='number') check(Number.isFinite(v))
    return v
  }
  function header(source,id,startedAt,lab=null,details={}) {
    return {format:'beacon-spectrum',version:1,id,origin:source.origin,receiver:source.receiver,
      startedAt,config:source instanceof S.Simulator?source.read(0).config:source.config,timing:'monotonic seconds',generator:source.generator||null,
      annotations:(source.scene?.cues||[]).map(([t,text])=>({origin:source.origin,t,text})),lab,details}
  }
  function validateHeader(h) {
    check(h?.format==='beacon-spectrum' && h.version===1,'Unsupported spectrum trace format or version.')
    check(['physical','simulated'].includes(h.origin) && typeof h.receiver==='string'
      && typeof h.startedAt==='string' && h.startedAt.endsWith('Z') && Number.isFinite(Date.parse(h.startedAt))
      && typeof h.id==='string' && /^[a-f0-9-]{36}$/i.test(h.id) && h.timing==='monotonic seconds'
      && (h.origin==='physical'?h.generator===null:typeof h.generator?.id==='string' && Number.isInteger(h.generator.seed))
      && Array.isArray(h.annotations) && h.annotations.every(a=>a.origin===h.origin && Number.isFinite(a.t)
        && a.t>=0 && typeof a.text==='string') && (!h.lab || h.lab.origin===h.origin),'Invalid trace metadata.')
    S.validateConfig(h.config)
    return h
  }

  class Writer {
    constructor(meta,limit,append) {
      this.meta=validateHeader(meta)
      this.head=line(meta)
      this.bytes=size(this.head)
      check(Number.isInteger(limit) && limit>=1 && limit<=16 && this.bytes<limit*MiB-1024,'Invalid trace size limit.')
      this.limit=limit*MiB
      this.append=append
      this.pending=''
      this.queue=Promise.resolve()
      this.last=null
      this.count=0
    }
    write(e) {
      if (this.status) return false
      if (this.error) throw this.error
      S.validate(e,this.last)
      check(e.origin===this.meta.origin && e.receiver===this.meta.receiver && (this.last || e.t===0))
      const text=line(e), bytes=size(text)
      if (this.bytes+bytes>this.limit-1024 || this.count>=100000) {
        this.finish('limit')
        return false
      }
      this.bytes+=bytes
      this.pending+=text
      this.last=e
      this.count++
      if (this.pending.length>=65536 || this.count%10===0 || this.count===1) this.flush()
      return true
    }
    flush() {
      const chunk=this.pending
      this.pending=''
      if (chunk) this.queue=this.queue.then(()=>{
        if (!this.error) return this.append(chunk)
      }).catch(e=>{this.error=e})
    }
    finish(status,reason='') {
      if (!this.status) {
        this.status=status
        this.pending+=line({type:'end',duration:this.last?end(this.last):0,origin:this.meta.origin,status,reason:reason.slice(0,160)})
        this.flush()
      }
      return this.queue
    }
  }

  class Replay extends S.Source {
    constructor(text) {
      check(typeof text==='string' && text.length<=16*MiB && size(text)<=16*MiB,'Choose a trace up to 16 MiB.')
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
      let last=null
      for (let start=split+1;start<text.length;) {
        const at=text.indexOf('\n',start)
        if (at<0) break // Interrupted final write. Only complete rows are evidence.
        const e=read(text.slice(start,at))
        start=at+1
        if (e.type==='end') {
          check(start===text.length && last && e.origin===h.origin && e.duration===end(last)
            && ['complete','interrupted','limit','stopped'].includes(e.status),'Invalid end of recording.')
          this.result=e.status
          this.reason=typeof e.reason==='string'?e.reason:''
          break
        }
        check(this.records.length<100000 && e.origin===h.origin && e.receiver===h.receiver &&
          (last || e.t===0 && S.compatible(h.config,e.config)),'Mixed origins, invalid time or incompatible trace.')
        last=S.validate(e,last)
        this.records.push(last)
      }
      check(last,'No complete samples in this recording.')
      this.duration=end(last)
    }
    read(i) {return this.records[i]}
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
          e.values?.join(' ')]))
      }
      return rows.join('')
    }
    const rows=[]
    let previous=null
    for (const e of trace.records) {
      if (!previous || !S.compatible(previous.config,e.config) || previous.type!==e.type || Math.floor(previous.t)!==Math.floor(e.t)) {
        rows.push({t:e.t,c:e.config,peak:-Infinity})
      }
      const row=rows.at(-1)
      if (e.values) row.peak=Math.max(row.peak,...e.values)
      row.end=end(e)
      previous=e
    }
    return `<!doctype html><html lang="en-GB"><meta charset="utf-8"><title>${esc(label)} · Spectrum</title>
      <style>body{font:15px system-ui;margin:6%;color:#123}td,th{text-align:left;padding:6px;border-bottom:1px solid #aaa}
      table{border-collapse:collapse;width:100%}thead{display:table-header-group}</style>
      <h1>${esc(label)} · Spectrum</h1><p>${esc(summary(trace))}</p>
      <p>${esc(h.startedAt)} · ${esc(name)} · ${esc(run)} · ${esc(trace.result)} · ${trace.duration} s</p>
      <p>${esc(note)} Ascending bins. Time relative to start on a monotonic clock.</p>
      ${h.lab?`<h2>Lab timeline</h2><p>${h.lab.offset===null?'Unaligned clocks':'Run offset '+h.lab.offset+' s · uncertainty '+h.lab.uncertainty+' s'}</p>
        ${h.lab.rows.map(row=>`<p>${esc(label)} · ${row.start} to ${row.end} s · ${esc(row.client)} · ${esc(row.metric)} · ${esc(row.value)} ${esc(row.unit)}</p>`).join('')}`:''}
      <table><thead><tr><th>${esc(label)}<br>Interval (s)</th><th>Channel · MHz / span</th><th>Gain (${trace.origin==='physical'?'PHY index':'dB'})</th><th>Peak</th></tr></thead><tbody>
      ${rows.map(r=>`<tr><td>${r.t} to ${r.end}</td><td>${r.c.channel} · ${r.c.centre} / ${r.c.span}</td><td>${r.c.gainMode==='AGC'?'AGC':r.c.gain}</td>
        <td>${r.peak===-Infinity?'No sample':r.peak.toFixed(2)+' '+r.c.units}</td></tr>`).join('')}</tbody></table></html>`
  }
  return {header,Writer,Replay,summary,compare,output,mark}
})(typeof module!=='undefined'?require('./spectrum.js'):Spectrum)
if (typeof module!=='undefined') module.exports=SpectrumTrace
