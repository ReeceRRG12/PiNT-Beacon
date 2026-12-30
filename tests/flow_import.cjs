// Offline model, published fixtures and deterministic no-bridge Training.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const ui=vm.createContext({exporter:'PiNT Beacon fixture',crypto:require('node:crypto').webcrypto,
  document:{querySelector:()=>({href:'',addEventListener(){}}),addEventListener(){}},desktop:false})
for (const name of ['core','lab_run','lab_plan','lab_compare','lab_io','lab_iperf','flow','flow_analysis','flow_training','flow_export'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),ui)
const e=ui.flowTraining(),a=e.runs[0],series=ui.flowSeries(e)
const native=JSON.parse(fs.readFileSync(__dirname+'/fixtures/flow-04-offline-example.json'))
const live=ui.labNew(), imported=ui.flowStage([native],[live],live), copy=imported.plan
assert.ok(imported.isolated && copy.simulated && !live.simulated)
const single=copy.schedule.find(s=>s.scenarioId===copy.scenarios[0].id)
const attempt=ui.flowAttempt(copy,single)
attempt.status='recorded'
attempt.flow.records=[{record:imported.rows[0],clientId:copy.clients[0].id}]
copy.runs.push(attempt)
assert.equal(live.runs.length,0)
if (process.argv.includes('--workspace')) {
  fs.writeFileSync(1,JSON.stringify({version:1,experiments:[e,copy]}))
  process.exit()
}
assert.equal(ui.flowStatus(native),'SIMULATED · completed')
assert.ok(!ui.flowWarnings(native).some(w=>w.includes('outside comparisons')))
const results=ui.flowAnalysis(attempt)
assert.equal(results.length,2)
for (const result of results) {
  assert.equal(result.reason,'')
  assert.equal(result.mbps,native.summaries.find(s=>s.direction===result.direction).mbps)
}
assert.equal(native.outcome,'simulated')
assert.match(ui.flowCompare(copy),/SIMULATED/)
assert.equal(ui.flowComplete({...native,source:'live'}),false)
assert.equal(ui.flowComplete({...native,summaries:[]}),false)
for (const outcome of ['partial','cancelled','failed']) {
  const interrupted=ui.labCopy(attempt),record=interrupted.flow.records[0].record
  record.outcome=outcome
  assert.equal(ui.flowStatus(record),'SIMULATED · '+outcome)
  assert.ok(ui.flowWarnings(record).some(w=>w.includes('outside comparisons')))
  assert.ok(ui.flowAnalysis(interrupted).every(row=>row.mbps===null && row.reason.includes('Incomplete')))
}
const mismatched=ui.labCopy(attempt)
mismatched.config.simulated=false
assert.ok(ui.flowAnalysis(mismatched).every(row=>row.mbps===null && row.reason.includes('origin')))
assert.equal(a.flow.records.length,4)
assert.equal(series.pairs.length,1)
assert.ok(Math.abs(series.pairs[0].penalty-15)<1e-8)
assert.equal(series.rows[0].result.mbps,170)
assert.equal(series.rows[1].result.mbps,200)
for (const [i,s] of [[2,'Association'],[3,'Missing'],[4,'clock']]) assert.ok(series.rows[i].reason.includes(s))
const files=['a','b'].map(n=>JSON.parse(fs.readFileSync(__dirname+'/fixtures/flow/simulated-client-'+n+'.json')))
const plan=ui.labNew(),stage=ui.flowStage(files,[plan],plan)
assert.equal(stage.isolated,true)
assert.equal(plan.runs.length,0)
assert.equal(plan.simulated,false)
const isolated=stage.plan,r=ui.flowAttempt(isolated,stage.slot)
r.status='recorded'
r.flow.records=files.map((record,i)=>({record,clientId:isolated.clients[i].id}))
isolated.runs.push(r)
assert.equal(ui.flowStage(files,[isolated],isolated,r),null)
assert.equal(ui.flowStage([files[0],files[0]],[plan],plan).duplicates,1)
assert.throws(()=>ui.flowStage([{...files[0],notes:'change'}],[isolated],isolated,r),/Conflicting/)
assert.throws(()=>ui.flowStage([{...files[0],id:ui.labId()}],[isolated],isolated,r),/endpoint/)
assert.throws(()=>ui.flowStage([{...files[0],group_id:ui.labId()},files[1]],[plan],plan),/one experiment/)
assert.equal(ui.flowAnalysis(r)[0].mbps,170)
const mixed=ui.labCopy(r)
mixed.flow.records[0].record.engine=native.engine
assert.match(ui.flowAnalysis(mixed)[0].reason,/individual client/)
const newer={...files[1],group_id:ui.labId(),id:ui.labId()}
const suggestion=ui.flowStage([newer],[isolated],isolated,r)
assert.equal(suggestion.run,null)
assert.ok(suggestion.suggestions.get(newer.endpoint_id).has(r.flow.records[1].clientId))

// The run sheet asks for the attempt code in Flow's notes. A code in Flow's own
// box is often shared, so it only counts when the notes name no attempt.
const field=ui.labNew(), [one,two]=[0,1].map(n=>ui.flowAttempt(field,field.schedule[n]))
field.runs.push(one,two)
const elsewhere=ui.labNew()
elsewhere.name='Second floor'
elsewhere.runs.push(ui.flowAttempt(elsewhere,elsewhere.schedule[0]))
const result=changes=>({...native,source:'live',outcome:'completed',group_id:ui.labId(),id:ui.labId(),...changes})
const stage2=changes=>ui.flowStage([result(changes)],[field,elsewhere],field,two)
for (const changes of [{notes:'Door shut. '+one.flow.code.toLowerCase()+', repeat'},{notes:'Beacon '+one.id+' · x'},
  {notes:one.flow.code+'_repeat'},{notes:'run-'+one.flow.code+'-rerun'},
  {beacon_code:one.flow.code,notes:'Door shut'},{beacon_code:two.flow.code,notes:one.flow.code}]) {
  const p=stage2(changes)
  assert.equal(p.run,one)
  assert.equal(p.ambiguous,false)
  assert.equal(ui.flowMismatch(p),'')
  p.run=two
  assert.ok(ui.flowMismatch(p).includes('#1') && ui.flowMismatch(p).includes(one.flow.code))
}
assert.equal(stage2({notes:one.flow.code+' then '+two.flow.code}).ambiguous,true)
assert.equal(stage2({notes:one.flow.code+','+two.flow.code}).ambiguous,true)
assert.equal(stage2({notes:'x'+one.flow.code+' '+one.flow.code+'9'}).targets.size,0)
for (const other of ['B-00000000',elsewhere.runs[0].flow.code,elsewhere.runs[0].id]) {
  const p=stage2({notes:one.flow.code+' then '+other})
  assert.equal(p.ambiguous,true)
  assert.equal(p.run,two)
  p.run=one
  assert.match(ui.flowMismatch(p),/another experiment|unknown/)
}
assert.equal(stage2({notes:'No code'}).run,two)
assert.equal(ui.flowMismatch(stage2({notes:'No code'})),'')
assert.match(ui.flowMismatch(stage2({notes:'B-00000000'})),/B-00000000, which is not an attempt/)
assert.match(ui.flowMismatch(stage2({notes:elsewhere.runs[0].flow.code})),/name B-[0-9A-F]{8}, from the experiment “Second floor”/)
assert.match(ui.flowMismatch(stage2({notes:'Beacon '+elsewhere.runs[0].id})),/name an attempt from the experiment “Second floor”/)
// Flow's box can't hide notes that name something else.
for (const [notes,warning] of [['B-00000000',/not an attempt/],[elsewhere.runs[0].flow.code,/Second floor/],[elsewhere.runs[0].id,/Second floor/]]) {
  const p=stage2({beacon_code:two.flow.code,notes})
  assert.equal([p.run===two,p.targets.size].join(),'true,0')
  assert.match(ui.flowMismatch(p),warning)
}
assert.equal(ui.flowMismatch(stage2({notes:one.flow.code.slice(0,-1)})),'')

// Results attached to the wrong attempt can be detached, then imported again.
const wrong=result({notes:one.flow.code})
Object.assign(two,{status:'recorded'})
two.flow.records=[{record:wrong,clientId:field.clients[0].id}]
two.flow.history=[]
two.flow.controllerLocal=true
assert.match(ui.flowMismatch(ui.flowStage([{...wrong,id:ui.labId(),endpoint_id:ui.labId()}],[field],field,one)),/already attached elsewhere/)
ui.labCommit=()=>{}
ui.flowDetach(two)
assert.equal(JSON.stringify([two.status,two.flow.records,two.flow.group,two.flow.history]),'["planned",[],null,null]')
assert.ok(!('controllerLocal' in two.flow)) // what comes next may be from outside Beacon
assert.equal(ui.flowStage([wrong],[field],field,two).run,one)

vm.runInContext('doc={measurements:[]}',ui)
// Matching stations in one group are not duplicates. The same test under a new ID is.
assert.equal(e.runs.flatMap(run=>run.flow.records).filter(x=>ui.flowPossibleDuplicate(e,x.record)).length,0)
assert.ok(ui.flowPossibleDuplicate(e,{...a.flow.records[0].record,id:ui.labId(),group_id:ui.labId()}))

// Two recorded setups can legitimately share a scenario ID and rate.
const variations=ui.labCopy(e)
const again=ui.labCopy(variations.runs[0])
const repeated=variations.runs[2]
Object.assign(again,{id:ui.labId(),repetitionId:repeated.repetitionId,round:repeated.round})
again.flow.code='B-99999999'
again.config.aps[0].width=again.config.aps[0].width===20?40:20
const newGroup=ui.labId()
for (const {record} of again.flow.records) Object.assign(record,{id:ui.labId(),group_id:newGroup})
variations.runs.push(again)
assert.equal(ui.flowSeries(variations).series.length,3)
const exported=ui.labExport(variations,'csv',true)
const medians=[...ui.labRecords(exported)].filter(({row})=>row[2]==='Flow median')
assert.equal(medians.length,3)
assert.equal(new Set(medians.map(({row})=>row.join('|'))).size,3)
assert.equal(medians.every(({row})=>row.at(-1).includes('Run ')),true)
assert.ok(!exported.includes(again.id))
assert.ok(ui.flowCompare(variations).includes('Run #'+variations.runs.length))
assert.ok([...ui.labRecords(exported)].some(({row})=>row[2]==='Flow penalty' &&
  row.at(-1).includes('Run 1') && row.at(-1).includes('Run 2')))

// Preparing a run locks the method, so it needs one first.
const blank=ui.labNew()
blank.criteria=' '
assert.throws(()=>ui.flowPrepare(blank,blank.schedule[0]),/success criteria/)
assert.equal(blank.runs.length,0)
assert.rejects(()=>ui.ipImport(blank),/success criteria/)
blank.runs.push(one)
ui.labMethodReady(blank) // already locked, so timed runs must stay possible
const src=a.flow.records[0].record
src.notes='=INJECT(<script>bad()</script>)'
src.engine='private engine'
src.warnings.push('switch port PROTECTED')
src.path={wifi:{bssid:'protected-bssid'},source:'192.0.2.70',interface:'SECRET'}
src.clock.method='secret clock'
src.profile='sensitive name'
src.label='sensitive label'
src.config.host='192.0.2.22'
for(const kind of ['html','csv']) {
  const redacted=ui.labExport(e,kind,true),original=ui.labExport(e,kind,false)
  assert.match(redacted,/SIMULATED/)
  for (const word of ['INJECT','PROTECTED','private engine','secret clock','sensitive name','sensitive label','SECRET','protected-bssid','192.0.2.',src.id,src.endpoint_id,a.id,e.id]) assert.ok(!redacted.includes(word),word)
  assert.match(original,/INJECT/)
  if (kind==='html') assert.ok(!original.includes('<script>'))
  else for (const row of ui.labRecords(original)) assert.ok(!row.row.some(field=>field.startsWith('=INJECT')))
  assert.match(redacted,/Flow roster/)
  assert.match(redacted,/Flow timing/)
}
// Flow writes 0 when no wired baseline was given.
const managed=ui.labCopy(e)
managed.runs[0].flow.group={expected:[],missing:[],server_id:'server',target_mbps:40,baseline_mbps:0,warnings:[]}
assert.match(ui.labExport(managed,'csv',true),/Target 40 Mbps · Baseline unknown/)
// Re-saving a local archive can remove its warning, without changing the
// measured group. Never relax conflict checks on an ordinary file import.
const local=ui.labCopy(field), own=local.runs[0]
const prior={schema:'network.group/1',group_id:ui.labId(),source:'live',expected:[],missing:[],warnings:['Save failed']}
Object.assign(own.flow,{controllerLocal:true,group:prior})
const archived={...prior,warnings:[]}
assert.equal(ui.flowStage([archived],[local],local,own,{}),null)
assert.equal(ui.flowStage([{...archived,warnings:['Retry failed']}],[local],local,own,{}),null)
assert.equal(prior.warnings[0],'Save failed')
assert.throws(()=>ui.flowStage([archived],[local],local,own),/Conflicting group/)
assert.throws(()=>ui.flowStage([{...archived,server_id:'different'}],[local],local,own,{}),/Conflicting group/)
console.log('Offline Flow mapping, reimport, Training and both redacted reports passed.')
