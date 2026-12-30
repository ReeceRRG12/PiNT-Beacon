// Journal writes are serialised and bounded independently of paint cadence.
const SpectrumFiles=(()=>{
  let writer, recent, owner, limit=16, retention=30, rows=[], locked=false
  const button=(key,label,cls='',attrs='')=>btn('rf:'+key,label,'',cls,attrs)
  const active=()=>!!writer
  function toolbar(source,replay,blind) {
    if (!desktop || blind) return ''
    const recording=active()
    return `<div class="row rf-files">
      ${replay?'':recording?button('stop','Stop recording','primary'):button('record','Record','','title="Record from the start on the original timebase"')}
      ${recording?'<b id="rf-bytes"></b>':(recent && owner===source && !replay?button('save','Save recording')+button('recent','Replay last'):'')+
        button('open','Open')+button('history','History')+(replay?button('exportTrace','Export')+button('compare','Compare')+button('link','Link workspace'):'')}
      </div>`
  }
  function limits() {
    return !desktop?'':`<label>Recording (MiB)<input id="rf-limit" type="number" min="1" max="${SpectrumTrace.maxMiB}" required value="${limit}"></label>
      <label>History limit<input id="rf-retain" type="number" min="1" max="100" required value="${retention}"></label>
      <p>At the size limit recording stops. A full history blocks new recordings. Existing files stay in place.</p>`
  }
  document.addEventListener('change',e=>{
    const el=e.target
    if (['rf-limit','rf-retain'].includes(el.id) && el.reportValidity()) {
      if (el.id==='rf-limit') limit=+el.value
      else retention=+el.value
    }
  })
  async function begin(source,lab,details) {
    const meta=SpectrumTrace.header(source,labId(),lab?.origin==='simulated'?lab.startedAt:details?.startedAt||clock(),lab,details)
    const sink=new SpectrumTrace.Writer(meta,limit,lines=>api().trace_append(meta.id,lines))
    // The rows can't show how many damaged USB records were dropped, so the end of the recording says.
    if (source.invalid!==undefined) sink.note=()=>source.invalid+' invalid record'+(source.invalid===1?'':'s')
    await api().trace_begin(sink.head,limit,retention)
    owner=source
    writer=sink
  }
  function record(e) {writer?.write(e)}
  async function finish(status,reason) {
    const w=writer
    if (!w) return
    await w.finish(status,reason)
    writer=null
    recent=w.last?w.meta:null
    if (w.error) throw Error('Recording interrupted. Open History to recover complete samples. '+w.error.message)
    if (!w.last) return toast('No complete samples received. History contains the interrupted header.')
    toast(w.status==='limit'?'Size limit reached. Earlier samples are saved in History.':'Recording saved in local History.')
  }
  function update() {
    if (writer && $('#rf-bytes')) $('#rf-bytes').textContent=(writer.bytes/1048576).toFixed(2)+' MiB'
    return writer?.status || writer?.error && 'interrupted'
  }
  async function open(id) {
    const text=await api().trace_read(id||null)
    if (!text) return
    const source=new SpectrumTrace.Replay(text)
    if (source.meta.lab) {
      const timeline=SpectrumLab.validate(source.meta.lab,source.origin)
      if (source.origin==='physical') {
        const run=doc.lab?.experiments.flatMap(e=>e.runs).find(r=>r.id===timeline.runId && !r.config.simulated)
        if (run?.status==='completed' && !run.exclusion) {
          const clock=run.startedAt===timeline.startedAt?timeline:{}
          source.meta.lab=SpectrumLab.bind(run,source.origin,clock)
        } else if (run) {
          Object.assign(timeline,{offset:null,uncertainty:null,rows:[]})
        }
      }
    }
    return source
  }
  async function history(compare) {
    rows=await api().trace_history()
    const links=doc.spectrum?.version===1 && Array.isArray(doc.spectrum.links)?doc.spectrum.links.slice(0,100):[]
    const linked=r=>links.some(link=>link?.id===r.id && link.origin===r.origin)
    const missing=links.filter(link=>!rows.some(r=>r.id===link?.id && r.origin===link?.origin))
    modal(compare?'Compare with a recording':'Spectrum history',
      (doc.spectrum && doc.spectrum.version!==1?alertBox('Unsupported spectrum index. Survey data is unchanged.'):'')+
      (missing.length?alertBox(missing.length+' workspace recordings are unavailable here. Use Open to find a saved copy.'):'')+
      (rows.length?rows.map((r,i)=>`<div class="split lab-item"><div>
        <b>${linked(r)?'Workspace · ':''}${r.origin?esc(SpectrumTrace.mark(r.origin)):'Unavailable'}</b> · ${esc(r.receiver)} · ${esc(r.status)}
        <p>${r.channel==null?'File '+esc(r.id):`${esc(r.startedAt)} · ${r.duration==null?'Length unknown':r.duration.toFixed(2)+' s'} · ${r.channel<=13?'2.4':'5'} GHz · Ch ${esc(r.channel)}`} ·
        ${Math.ceil(r.size/1024)} KiB${r.channel==null?'':' · Run '+esc(r.runId||'unlinked')}</p></div>
        ${button((compare?'pair':'read')+i,compare?'Compare':'Replay')}${button('copy'+i,'Save copy')}</div>`).join(''):'<p>Record a session to see it here.</p>'),
      button(compare?'pairFile':'open','Open file'),true)
  }
  function replaySide(source) {
    const h=source.meta
    return `<aside class="panel rf-lesson"><h2>Recorded · ${esc(source.result)}</h2>
       <p>${esc(source.reason)}</p><p>${esc(h.startedAt)} · ${esc(source.receiver)}</p><p>${esc(SpectrumTrace.summary(source))}</p>
       ${h.lab?'':'<div id="rf-recorded-cue"></div>'}
       ${raw({settings:h.config,generator:h.generator,details:h.details},'Original settings')}
       <p>Uncalibrated snapshots. Missing intervals contain no evidence.</p></aside>`
  }
  async function action(key,source) {
    const row=rows[+key.replace(/^\D+/,'')]
    if ((key==='save' || key==='recent') && (!recent || owner!==source))
      return toast('Use History to choose a recording to save.')
    if (key==='link') {
      if (isDemo()!==(source.origin==='simulated')) throw Error('Training links belong in demo workspaces only. Physical links require a live workspace.')
      if (doc.spectrum && (doc.spectrum.version!==1 || !Array.isArray(doc.spectrum.links)))
        throw Error('This workspace uses an unsupported spectrum index. It has been preserved.')
      const {id,origin}=source.meta
      const history=await api().trace_history()
      if (!history.some(r=>r.id===id && r.origin===origin)) throw Error('Only a recording in this local History can be linked.')
      doc.spectrum??={version:1,links:[]}
      if (!doc.spectrum.links.some(r=>r?.id===id)) {
        doc.spectrum.links.push({id,origin,runId:source.meta.lab?.runId||null})
        await changed()
        if (!saved) await save()
      }
      toast(dirty?'Link held in memory. Save the workspace to keep it.':'Recording linked in this workspace.')
    } else if (key==='save' || key.startsWith('copy')) {
      const item=key==='save'?recent:row
      if (item && await api().trace_save(item.id,item.origin==='simulated')) {dlg.close();toast('Recording copy saved.')}
    } else if (key==='history' || key==='compare') await history(key==='compare')
    else if (key==='open' || key==='recent' || key.startsWith('read')) {
      const next=await open(key==='recent'?recent.id:key==='open'?null:row.id)
      if (next) {dlg.close();return next}
    } else if (key.startsWith('pair')) {
      const next=await open(key==='pairFile'?null:row.id)
      if (next) modal('Matched settings',SpectrumTrace.compare(source,next).map((s,i)=>
        `<h3>${i?'Comparison':'Current'} · ${esc([source,next][i].meta.startedAt)}</h3><p>${esc(s)}</p>`).join(''),button('history','History'),true)
    } else if (key==='exportTrace') {
      modal(SpectrumTrace.mark(source.origin),'<p>CSV keeps every snapshot. HTML groups peaks by second. Both keep the UTC start time, elapsed times and measurements even when IDs are hidden.</p><label class="check"><input type="checkbox" id="rf-redact" checked>Hide receiver and run IDs and detailed flags</label>',
        button('csv','CSV')+button('html','Printable HTML'))
    } else if (key==='csv' || key==='html') {
      const data=SpectrumTrace.output(source,key,$('#rf-redact').checked)
      if (await api().lab_export('spectrum-'+key,data,source.origin==='simulated')) {dlg.close();toast('Export saved.')}
    }
  }
  return {active,toolbar,limits,begin,record,finish,update,replaySide,action,get locked(){return locked},set locked(x){locked=x}}
})()
