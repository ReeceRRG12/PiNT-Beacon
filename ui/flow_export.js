// Project validated values only. Neither report ever embeds the native JSON.
function flowExport(e,{kind,redact,alias,free,write}) {
  const {rows,series,pairs}=flowSeries(e)
  const val=(x,suffix='')=>Number.isFinite(x)?Number(x.toFixed(6))+suffix:'unknown'
  const station=id=>alias('Client',id)
  for (const run of e.runs) {
    const f=run.flow
    if (!f) continue
    const info={run_id:alias('Run',run.id),scenario_id:alias('Scenario',run.scenarioId),
      repetition_id:alias('Repetition',run.repetitionId),round:run.round,source:'PiNT Flow'}
    const actual=f.records.map(r=>r.clientId)
    const expected=ipClients(run.config,false).map(x=>x.id)
    const missing=expected.filter(id=>!actual.includes(id))
    const list=ids=>ids.map(station).join(', ')||'none'
    const g=f.group
    write('Flow roster',[info.run_id,alias('Code',f.code),f.training?'SIMULATED Training':
      f.controllerLocal?'Beacon with Flow controller':'External Flow',
      'Planned '+list(expected),'Recorded '+list(actual),'Omitted '+list(missing),
      f.pinId!=null&&'Survey '+alias('Pin',String(f.pinId)),f.retrospective&&free(f.annotation),
      f.window&&'External reference only '+f.window.join(' to '),
      g&&'Server '+alias('Endpoint',g.server_id),g&&g.missing.length+' missing from controller',
      g&&'Target '+val(g.target_mbps,' Mbps'),g&&'Baseline '+val(g.baseline_mbps||null,' Mbps'),
      f.history?.length&&'Recovered group reports '+f.history.length].filter(Boolean).join(' · '),info)
    if (g?.warnings?.length) write('Controller warnings',g.warnings.length+' · '+free(g.warnings.join(' · ')),info)
    const load=f.records.reduce((total,x)=>total+(x.record.config.rate||0)*(x.record.config.direction==='bidir'?2:1),0)
    if (!run.config.wiredMbps||!run.config.headroom||load>=run.config.wiredMbps*.85)
      write('Capacity warning','Check wired headroom and host limits for this load.',info)
    for (const item of f.records) {
      const {record:r,clientId}=item,c=r.config,clock=r.clock
      const id=station(clientId),ap=alias('AP',run.config.clients.find(x=>x.id===clientId).apId)
      const row={...info,client_id:id,ap_id:ap,source:flowOrigin(r)}
      const field=v=>v==null?'unknown':v
      const label=id+' · '+ap+' · '+row.source+' · '+r.outcome
      write('Flow participant',[label,r.role,'Endpoint '+alias('Endpoint',r.endpoint_id),'Record '+alias('Record',r.id),
        'Group '+alias('Group',r.group_id),'Experiment '+alias('Source experiment',r.experiment_id),
        'Revision '+alias('Profile',r.profile_revision),free(r.profile),free(r.engine),'Target '+free(c.host),
        field(c.protocol),field(c.direction),c.rate===0?'Uncapped':val(c.rate,' Mbps per direction'),
        val(c.streams,' streams'),val(c.payload,' B payload'),'Interval '+val(c.interval,' s'),
        'Idle / warm-up / measured / recovery (s) '+[c.idle,c.warmup,c.duration,c.recovery].map(v=>val(v)).join(' / '),
        'Elapsed '+val(r.elapsed,' s'),r.redacted&&'Redacted source IDs'].filter(Boolean).join(' · '),
        {...row,start:r.started,end:r.ended})
      const timing=new Set()
      let omitted=0,max=null
      for (const i of r.intervals) {
        if (i.omitted) {omitted++;continue}
        if (i.role==='receiver') {
          timing.add(i.timing_source||'unknown')
          if (i.timing_source) max=Math.max(max??0,i.timing_uncertainty_ms)
        }
      }
      write('Flow timing',[id,flowClocked(r)?'Measured clock':'Clock unverified',free(clock.method),
        val(clock.samples,' samples'),'Offset '+val(clock.offset_ms,' ms')+' ± '+val(clock.uncertainty_ms,' ms'),
        'Receiver timing '+([...timing].join(', ')||'unavailable')+' ± up to '+val(max,' ms'),
        omitted+' omitted intervals'].join(' · '),row)
      const changed=flowAssociationChanged(run,item)
      const warnings=flowWarnings(r)
      const path=r.path||{}
      write('Flow path',[id,changed?'Association or path change':'No change established',
        'Client BSSID '+free(path.wifi?.bssid),'Interface '+free(path.interface),
        'Predicted '+free(path.source),'Observed '+free(r.observed?.source),
        warnings.length+' warnings',warnings.length&&free(warnings.join(' · ')),r.notes&&free(r.notes)].filter(Boolean).join(' · '),row)
      for (const m of r.summaries) {
        const measurement=m.direction+' '+m.role+' · repetition '+field(m.repetition)
        write('Flow summary',id+' · '+measurement+' · '+val(m.mbps,' Mbps')+' over '+val(m.seconds,' s')+
          (m.jitter_ms!=null?' · jitter '+val(m.jitter_ms,' ms'):'')+
          (m.packets>0&&m.lost_packets!=null?' · '+m.lost_packets+'/'+m.packets+' lost':''),
          {...row,metric:measurement,unit:'Mbps',value:m.mbps})
      }
      if (kind==='csv') {
        for (const m of r.intervals) {
          const detail=[m.omitted?'Omitted':'Measured','Repetition '+field(m.repetition),
            val(m.start,' s')+' to '+val(m.end,' s'),m.bytes+' bytes',m.timing_source,
            m.timing_source&&'± '+val(m.timing_uncertainty_ms,' ms'),m.jitter_ms!=null&&'Jitter '+val(m.jitter_ms,' ms'),
            m.packets!=null&&'Lost '+field(m.lost_packets)+'/'+m.packets].filter(Boolean).join(' · ')
          write('Flow interval',detail,{...row,start:m.start_utc,end:m.end_utc,
            metric:m.direction+' '+m.role,unit:'Mbps',value:m.mbps})
        }
        for (const m of r.latency?.samples||[])
          write('Flow probe',m.phase+' · '+m.status+' · '+val(m.time,' s'),{...row,metric:'RTT',unit:'ms',value:m.rtt_ms})
      }
    }
  }
  if (kind!=='csv') return
  for (const {run,result:r,reason} of rows) {
    const info={run_id:alias('Run',run.id),scenario_id:alias('Scenario',run.scenarioId),
      start:r.startUtc,end:r.endUtc,source:'PiNT Flow',unit:'Mbps'}
    const detail=r.protocol+' '+r.direction+' · repetition '+r.repetition+' · '+r.count+' intervals · '+(reason||'Included')
    write('Flow comparison',detail,{...info,metric:'Receiver',value:r.mbps})
    if (r.sourceMbps!=null) write('Flow supplied total','Source value only · '+detail,{...info,start:null,end:null,value:r.sourceMbps})
    if (r.lossPercent!=null) write('Flow receiver loss',detail,{...info,unit:'%',metric:'Loss',value:r.lossPercent})
    for (const a of r.aps) write('Flow AP',detail,{...info,ap_id:alias('AP',a.apId),value:a.mbps})
    for (const c of r.clients) write('Flow station',detail,{...info,client_id:station(c.clientId),value:c.mbps})
  }
  const sources=s=>s.rows.map(row=>alias('Run',row.run.id)).join(', ')
  for (const s of series) write('Flow median',sources(s)+' · '+s.protocol+' '+s.direction+' · n='+s.count+' · '+s.min+' to '+s.max,
    {scenario_id:alias('Scenario',s.run.scenarioId),unit:'Mbps',value:s.median})
  for (const p of pairs) write('Flow penalty',[p.shared.protocol,p.shared.direction,
    alias('Scenario',p.shared.run.scenarioId),sources(p.shared),'vs',alias('Scenario',p.separate.run.scenarioId),sources(p.separate)].join(' '),
    {metric:'Penalty',unit:'%',value:p.penalty})
}
