// Exercise the real Lab action dispatcher with a fake DOM and bridge.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const calls=[], input=[], api={}, close={}
const dialog={addEventListener(){},showModal(){this.open=true},
  querySelector:s=>s==='[data-action=close]'?close:null}
const source={options:[],set innerHTML(html){this.options=[]; this.value=""},disabled:true,add(o){this.options.push(o)},focus(){}}
const fields={
  '#dialog':dialog,'link[rel="icon"]':{href:''},
  '#fn-address':{value:'192.0.2.51'},'#fn-port':{valueAsNumber:5202,value:'5202'},
  '#fn-rate':{valueAsNumber:1,value:'1'},'#fn-source':source,
  '#fn-authorise':{checked:false},'#fn-experimental':{checked:false},
  '#fn-error':{},'#fn-settings':{},'#fn-status':{},
  '[data-action=flowNativeSources]':{},'[data-action=flowNativeStop]':{}
}
const ui=vm.createContext({desktop:true,window:{pywebview:{api},addEventListener(){}},
  document:{querySelector:s=>fields[s],addEventListener(name,fn){if(name==='input') input.push(fn)}},
  Option:class {constructor(text,value){this.text=text; this.value=value}}})
const evaluate=js=>vm.runInContext(js,ui)
for (const name of ['core','lab_run','lab_iperf','lab','flow_control','flow','actions'])
  evaluate(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'))
const click=action=>ui.perform(action)
const up={direction:'upload',role:'receiver',mbps:0.95}
const down={direction:'download',role:'receiver',mbps:0.98}
const record={schema:'network.run/1',engine:'PiNT Flow TCP/1',source:'live',outcome:'completed',
  summaries:[up,down],warnings:['private text']}
async function test() {
  let resolve
  api.flow_native_sources=async()=>{
    calls.push('sources')
    return [{address:'192.0.2.50',interface:'Wi-Fi'},{address:'192.0.2.49',interface:'Ethernet'}]
  }
  api.flow_native_run=(...args)=>{calls.push(args); throw Error('Unexpected Start')}
  api.flow_native_stop=async()=>{calls.push('stop')}
  evaluate("page='lab'; doc={mode:'demo'}; prefs.platform='win32'")
  assert.doesNotMatch(ui.labHome(),/data-action="flowServer"/)
  await click('flowServer')
  evaluate("doc.mode='live'; prefs.training=true")
  await click('flowServer')
  assert.ok(!dialog.open)
  evaluate('prefs.training=false; prefs.flowOffline=true')
  await click('flowServer')
  assert.match(dialog.innerHTML,/offline mode/)
  await click('flowNativeSources')
  await click('flowNativeStart')
  evaluate('prefs.flowOffline=false')
  assert.match(ui.labHome(),/data-action="flowServer"/)
  await click('flowServer')
  assert.match(dialog.innerHTML,/5202 · 1 Mbps per direction/)
  assert.match(dialog.innerHTML,/fn-experimental/)
  assert.doesNotMatch(dialog.innerHTML,/fs-address|invitation|password/i)
  await click('flowServerStock')
  assert.match(dialog.innerHTML,/Choose <b>iPerf3<\/b>/)
  assert.match(dialog.innerHTML,/value="5201"/)
  await click('flowServer')
  assert.deepEqual(calls,['sources','sources'])
  calls.shift()
  assert.deepEqual(source.options.map(o=>o.text),['Wi-Fi · 192.0.2.50','Ethernet · 192.0.2.49'])
  source.value='192.0.2.50'
  await click('flowNativeStart')
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.match(fields['#fn-error'].textContent,/Windows/)
  fields['#fn-experimental'].checked=true
  fields['#fn-address'].value='192.0.2.49'
  await click('flowNativeStart')
  fields['#fn-address'].value='192.0.2.51'
  fields['#fn-rate'].valueAsNumber=101
  await click('flowNativeStart')
  fields['#fn-rate'].valueAsNumber=1
  fields['#fn-port'].valueAsNumber=5201
  await click('flowNativeStart')
  fields['#fn-port'].valueAsNumber=5202
  input.forEach(fn=>fn({target:{id:'fn-port',dataset:{}}}))
  assert.equal(fields['#fn-authorise'].checked,false)
  assert.deepEqual(calls,['sources'])
  fields['#fn-authorise'].checked=true
  api.flow_native_run=(...args)=>{calls.push(args); return new Promise(done=>{resolve=done})}
  const pending=click('flowNativeStart')
  assert.match(dialog.innerHTML,/flowNativeStop/)
  assert.ok(evaluate('working') && close.disabled)
  const duplicate=click('flowNativeStart')
  assert.equal(calls.length,2)
  await duplicate
  await click('flowNativeStop')
  await click('flowNativeStop')
  assert.deepEqual(calls,['sources',['192.0.2.50','192.0.2.51',5202,1,true,true],'stop'])
  resolve({...record,outcome:'cancelled',summaries:[up]})
  await pending
  assert.match(dialog.innerHTML,/Test stopped.*0\.95 Mbps.*Unavailable/s)
  assert.doesNotMatch(dialog.innerHTML,/completed|private text|iPerf3/)
  assert.ok(evaluate('!working && !dirty && !doc.lab'))
  assert.match(ui.flowNativeResult(record,1),/Test completed.*0\.95 Mbps.*0\.98 Mbps.*1 Mbps/s)
  assert.match(ui.flowNativeResult({...record,outcome:'partial',summaries:[up]},1),/Partial result.*Unavailable/s)
  assert.throws(()=>ui.flowNativeResult({...record,source:'simulated'},1))
  assert.throws(()=>ui.flowNativeResult({...record,summaries:[up,{...down,role:'sender'}]},1))
  api.flow_native_run=async()=>{throw Error('private text')}
  api.flow_native_sources=async()=>[{address:'192.0.2.50',interface:'Wi-Fi'}]
  await click('flowServer')
  assert.equal(source.value,'192.0.2.50')
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.match(dialog.innerHTML,/No confirmed result/)
  assert.doesNotMatch(dialog.innerHTML,/private text|iPerf3/)
}
test().catch(e=>{console.error(e); process.exitCode=1})
