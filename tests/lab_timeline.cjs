// Timeline selection follows the same loaded and idle populations as Compare.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const ui=vm.createContext({crypto:require('node:crypto').webcrypto,
  document:{querySelector:()=>({href:''}),addEventListener(){}}})
for (const name of ['core','lab_run','lab_plan','lab_compare','flow_analysis','flow_timeline'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),ui)
const e=ui.labExample(),r=e.runs[0], [a,b]=r.summaries
r.config.scenario=e.scenarios[3]
r.summaries=[{...a,metric:'latency',unit:'ms',value:4}]
r.samples=[{...b,metric:'latency',unit:'ms',value:8}]
assert.equal(ui.labResults(r).latency,4)
assert.equal(ui.labResults(r).idle[0].latency,8)
const tracks=ui.flowTraces(r)[0].tracks
assert.ok(tracks.has('CSV · latency'))
assert.ok(tracks.has('Manual · latency'))
r.samples.push({...r.summaries[0],value:5})
assert.ok(!ui.flowTraces(r)[0].tracks.has('Manual · latency'))
console.log('Loaded and idle CSV precedence matches Compare.')
// A weekend external window takes only two readings, regardless of duration.
const weekend=ui.labExternalRun(e,e.schedule[0],'2026-12-18T18:00:00Z','2026-12-21T06:00:00Z')
weekend.samples=['2026-12-18T19:00:00Z','2026-12-21T05:00:00Z'].map(time=>
  ({time,value:8,unit:'ms',metric:'latency',clientId:weekend.config.clients[0].id}))
const trace=ui.flowTraces(weekend)[0]
assert.equal(trace.hi,60*3600)
assert.equal([...trace.tracks.get('CSV · latency').series.values()][0].length,2)
