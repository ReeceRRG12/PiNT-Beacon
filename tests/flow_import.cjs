// Offline model, published fixtures and deterministic no-bridge Training.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const ui=vm.createContext({crypto:require('node:crypto').webcrypto,
  document:{querySelector:()=>({href:'',addEventListener(){}}),addEventListener(){}},desktop:false})
for (const name of ['core','lab_run','lab_plan','lab_compare','lab_io','lab_iperf','flow','flow_analysis','flow_training','flow_export'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),ui)
const e=ui.flowTraining(),a=e.runs[0],series=ui.flowSeries(e)
if (process.argv.includes('--workspace')) {
  fs.writeFileSync(1,JSON.stringify({version:1,experiments:[e]}))
  process.exit()
}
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
const newer={...files[1],group_id:ui.labId(),id:ui.labId()}
const suggestion=ui.flowStage([newer],[isolated],isolated,r)
assert.equal(suggestion.run,null)
assert.ok(suggestion.suggestions.get(newer.endpoint_id).has(r.flow.records[1].clientId))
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
console.log('Offline Flow mapping, reimport, Training and both redacted reports passed.')
