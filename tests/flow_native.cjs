// Exercise the real Lab action dispatcher with a fake DOM and bridge.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const calls=[], input=[], api={}, close={}, listeners={}
let expiry
const dialog={addEventListener(name,fn){(listeners[name]??=[]).push(fn)},showModal(){this.open=true},
  close(){this.open=false; for (const fn of listeners.close) fn()},
  querySelector:s=>s==='[data-action=close]'?close:null}
const source={options:[],set innerHTML(html){this.options=[]; this.value=""},disabled:true,add(o){this.options.push(o)},focus(){}}
const fields={
  '#dialog':dialog,'link[rel="icon"]':{href:''},
  '#fn-address':{value:'192.0.2.51',focus(){}},'#fn-port':{valueAsNumber:5202,value:'5202'},
  '#fn-rate':{valueAsNumber:1,value:'1',disabled:true},'#fn-source':source,
  '#fn-limit':{hidden:true},'#fn-mode':{value:'speed'},'#fn-plan':{},'#fn-start':{},
  '#fn-authorise':{checked:false},'#fn-experimental':{checked:false},
  '#fn-error':{},'#fn-status':{},'#fn-search':{},'#fn-review':{hidden:true},'#fn-stock':{},
  '#fn-message':{},'#fn-servers':{querySelector(){}},'#fn-find':{},
  '[data-action=flowNativeSources]':{},'[data-action=flowNativeStop]':{},
  '[data-action=flowNativeFind]':{focus(){}},'[data-action=flowNativeManual]':{},
  '[data-action=flowNativeStart]':{},'[data-action=flowNativeBack]':{focus(){}},'[data-action=flowServerStock]':{}
}
const ui=vm.createContext({desktop:true,window:{pywebview:{api},addEventListener(){}},
  setTimeout(fn,delay){assert.ok(delay>0 && delay<=30000); return expiry=fn},
  clearTimeout(id){if (id===expiry) expiry=null},
  document:{querySelector:s=>fields[s],addEventListener(name,fn){if(name==='input') input.push(fn)}},
  Option:class {constructor(text,value){this.text=text; this.value=value}}})
const evaluate=js=>vm.runInContext(js,ui)
for (const name of ['core','map','lab_run','lab_iperf','lab','flow_control','flow_native','flow',
    'attenuation_model','attenuation_capture','attenuation_views','attenuation','actions'])
  evaluate(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'))
const click=action=>{
  if (action==='flowServer') {
    fields['#fn-search'].hidden=false
    fields['#fn-review'].hidden=true
    fields['#fn-mode'].value='speed'
    fields['#fn-rate'].valueAsNumber=1
    fields['#fn-authorise'].checked=fields['#fn-experimental'].checked=false
  }
  return ui.perform(action)
}
const edit=id=>input.forEach(fn=>fn({target:{id,dataset:{}}}))
function limited(enabled) {
  fields['#fn-mode'].value=enabled?'limited':'speed'
  edit('fn-mode')
  assert.equal(fields['#fn-rate'].disabled,!enabled)
  assert.equal(fields['#fn-limit'].hidden,!enabled)
  assert.equal(fields['#fn-authorise'].checked,false)
  assert.equal(fields['#fn-start'].textContent,enabled?'Start limited test':'Start speed test')
  assert.match(fields['#fn-plan'].textContent,enabled?/2 s each/:/10 s each/)
}
const up={direction:'upload',role:'receiver',mbps:0.95}
const down={direction:'download',role:'receiver',mbps:0.98}
const record={schema:'network.run/1',engine:'PiNT Flow TCP/1',source:'live',outcome:'completed',
  summaries:[up,down],warnings:['private text']}
async function test() {
  let resolve
  const searches=[]
  const servers=[{address:'192.0.2.54',port:5203,mode:'speed',maxMbps:null},
    {address:'192.0.2.16',port:6000,mode:'limited',maxMbps:5}]
  api.flow_native_discover=async address=>{searches.push(address); return servers}
  api.flow_native_sources=async()=>{
    calls.push('sources')
    return [{address:'192.0.2.50',interface:'Wi-Fi'},{address:'192.0.2.49',interface:'Ethernet'}]
  }
  api.flow_native_run=(...args)=>{calls.push(args); throw Error('Unexpected Start')}
  api.flow_native_stop=async()=>{calls.push('stop')}
  evaluate("page='lab'; doc={mode:'demo',measurements:[]}; prefs.platform='win32'")
  assert.doesNotMatch(ui.labHome(),/data-action="flowServer"/)
  await click('flowServer')
  evaluate("doc.mode='live'; prefs.training=true")
  await click('flowServer')
  assert.ok(!dialog.open)
  evaluate('prefs.training=false; prefs.flowOffline=true')
  await click('flowServer')
  assert.match(dialog.innerHTML,/offline mode/)
  await click('flowNativeSources')
  await click('flowNativeFind')
  await click('flowNativeStart')
  evaluate('prefs.flowOffline=false')
  assert.match(ui.labHome(),/data-action="flowServer"/)
  await click('flowServer')
  assert.match(dialog.innerHTML,/Find servers.*Enter IP manually/s)
  assert.doesNotMatch(dialog.innerHTML,/fn-authorise|fn-start|fs-address|invitation|password/i)
  await click('flowServerStock')
  assert.match(dialog.innerHTML,/choose <b>iPerf3<\/b>/)
  assert.match(dialog.innerHTML,/value="5201"/)
  await click('flowServer')
  assert.deepEqual(calls,['sources','sources'])
  calls.shift()
  assert.deepEqual(source.options.map(o=>o.text),['Wi-Fi · 192.0.2.50','Ethernet · 192.0.2.49'])
  const list=api.flow_native_sources
  for (const [reason,shown] of [['Wait for the current scan to finish.',/^Wait for the current scan to finish\.$/],
                                ['private text',/^Could not load interfaces\./]]) {
    api.flow_native_sources=async()=>{throw Error(reason)}
    await click('flowNativeSources')
    assert.match(fields['#fn-error'].textContent,shown)
  }
  api.flow_native_sources=list
  await click('flowNativeSources')
  calls.pop()
  // A paused autosave must explain itself before Lab replaces the open window.
  evaluate('saveConflict=true')
  const before=dialog.innerHTML
  await assert.rejects(ui.labStart({runs:[]},'A',false),/Autosave paused/)
  await assert.rejects(ui.ipReview({},false),/Autosave paused/)
  assert.equal(dialog.innerHTML,before)
  assert.ok(evaluate('!working'))
  evaluate('saveConflict=false')
  await click('flowNativeFind')
  assert.deepEqual(searches,[])
  source.value='192.0.2.50'
  edit('fn-source')
  await click('flowNativeFind')
  assert.deepEqual(searches,['192.0.2.50'])
  assert.match(fields['#fn-servers'].innerHTML,/192.0.2.54.*5203.*LAN speed test.*6000.*5 Mbps/s)
  expiry()
  assert.match(fields['#fn-message'].textContent,/expired/)
  await click('flowNativeChoose:0')
  assert.ok(fields['#fn-review'].hidden)
  await click('flowNativeFind')
  await click('flowNativeChoose:1')
  assert.match(fields['#fn-review'].innerHTML,/192.0.2.16.*6000.*max="5"/s)
  assert.doesNotMatch(fields['#fn-review'].innerHTML,/id="fn-address"/)
  fields['#fn-rate'].valueAsNumber=6
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.match(fields['#fn-error'].textContent,/1 to 5/)
  source.value='192.0.2.49'
  edit('fn-source')
  assert.equal(expiry,null)
  assert.equal(fields['#fn-servers'].innerHTML,'')
  assert.ok(fields['#fn-review'].hidden)
  await click('flowNativeChoose:1')
  assert.ok(fields['#fn-review'].hidden)
  source.value='192.0.2.50'
  edit('fn-source')
  await click('flowNativeManual')
  const form=fields['#fn-review'].innerHTML
  assert.match(form,/LAN speed test/)
  assert.match(form,/may slow other traffic/)
  assert.match(form,/fn-port[^>]*value="5202"/)
  assert.match(form,/id="fn-limit" hidden/)
  assert.match(form,/id="fn-rate"[^>]*disabled/)
  assert.match(form,/fn-experimental/)
  await click('flowNativeStart')
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.match(fields['#fn-error'].textContent,/Windows/)
  fields['#fn-experimental'].checked=true
  fields['#fn-address'].value='192.0.2.49'
  await click('flowNativeStart')
  fields['#fn-address'].value='192.0.2.51'
  limited(true)
  fields['#fn-authorise'].checked=true
  for(const invalid of [0,101,1.5,NaN]) {
    fields['#fn-rate'].valueAsNumber=invalid
    await click('flowNativeStart')
    assert.match(fields['#fn-error'].textContent,/whole number/)
  }
  limited(false)
  fields['#fn-authorise'].checked=true
  fields['#fn-rate'].valueAsNumber=1
  fields['#fn-port'].valueAsNumber=5201
  await click('flowNativeStart')
  fields['#fn-port'].valueAsNumber=5202
  edit('fn-port')
  assert.equal(fields['#fn-authorise'].checked,false)
  assert.deepEqual(calls,['sources'])
  fields['#fn-authorise'].checked=true
  api.flow_native_run=(...args)=>{calls.push(args); return new Promise(done=>{resolve=done})}
  const pending=click('flowNativeStart')
  assert.match(dialog.innerHTML,/flowNativeStop/)
  assert.match(dialog.innerHTML,/10 s per direction/)
  assert.doesNotMatch(dialog.innerHTML,/auto Mbps|0 Mbps/)
  assert.ok(evaluate('working') && close.disabled)
  const duplicate=click('flowNativeStart')
  assert.equal(calls.length,2)
  await duplicate
  await click('flowNativeStop')
  await click('flowNativeStop')
  assert.deepEqual(calls,['sources',['192.0.2.50','192.0.2.51',5202,'auto',true,true],'stop'])
  resolve({...record,outcome:'cancelled',summaries:[up]})
  await pending
  assert.match(dialog.innerHTML,/Test stopped.*0\.95 Mbps.*Unavailable/s)
  assert.doesNotMatch(dialog.innerHTML,/completed|private text|iPerf3|Limited to|capped/)
  assert.ok(evaluate('!working && !dirty && !doc.lab'))
  assert.match(ui.flowNativeResult(record,1),/Test completed.*0\.95 Mbps.*0\.98 Mbps.*1 Mbps/s)
  assert.match(ui.flowNativeResult({...record,outcome:'partial',summaries:[up]},1),/Partial result.*Unavailable/s)
  const timing=ui.flowNativeResult({...record,warnings:['private text',
    'Upload timing may have started late. The rate may be too high.',
    'Download data arrived over a second late. The rate includes that wait.',
    'Upload timing may have started late. <script>private text</script>']},'auto')
  assert.match(timing,/Upload timing may have started late.*rate may be too high/s)
  assert.match(timing,/Download data arrived over a second late.*includes that wait/s)
  assert.doesNotMatch(timing,/private text|<script>/)
  assert.throws(()=>ui.flowNativeResult({...record,source:'simulated'},1))
  assert.throws(()=>ui.flowNativeResult({...record,summaries:[up,{...down,role:'sender'}]},1))
  api.flow_native_sources=async()=>[{address:'192.0.2.50',interface:'Wi-Fi'}]
  await click('flowServer')
  assert.equal(source.value,'192.0.2.50')
  api.flow_native_run=async(...args)=>{calls.push(args); return record}
  await click('flowNativeFind')
  await click('flowNativeChoose:0')
  fields['#fn-authorise'].checked=true
  edit('fn-authorise')
  assert.ok(fields['[data-action=flowNativeStart]'].disabled)
  fields['#fn-experimental'].checked=true
  edit('fn-experimental')
  assert.ok(!fields['[data-action=flowNativeStart]'].disabled)
  await click('flowNativeStart')
  assert.deepEqual(calls.at(-1),['192.0.2.50','192.0.2.54',5203,'auto',true,true])
  assert.match(dialog.innerHTML,/Test completed.*0\.95 Mbps.*0\.98 Mbps/s)
  assert.doesNotMatch(dialog.innerHTML,/auto Mbps|Limited to|capped|Maximum link speed/)
  await click('flowServer')
  await click('flowNativeManual')
  limited(true)
  fields['#fn-rate'].valueAsNumber=100
  fields['#fn-rate'].value='100'
  edit('fn-rate')
  fields['#fn-experimental'].checked=true
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.deepEqual(calls.at(-1),['192.0.2.50','192.0.2.51',5202,100,true,true])
  assert.match(dialog.innerHTML,/Limited to 100 Mbps/)
  assert.ok(evaluate('!working && !dirty && !doc.lab'))
  api.flow_native_run=async()=>{throw Error('private text')}
  await click('flowServer')
  api.flow_native_discover=async()=>[]
  await click('flowNativeFind')
  assert.match(fields['#fn-message'].textContent,/No compatible servers/)
  api.flow_native_discover=async()=>{throw Error('private text')}
  await click('flowNativeFind')
  assert.match(fields['#fn-message'].textContent,/Search unavailable/)
  assert.doesNotMatch(fields['#fn-message'].textContent,/private text/)
  await click('flowNativeManual')
  limited(false)
  fields['#fn-experimental'].checked=true
  fields['#fn-authorise'].checked=true
  await click('flowNativeStart')
  assert.match(dialog.innerHTML,/No confirmed result/)
  assert.doesNotMatch(dialog.innerHTML,/private text|iPerf3/)
  await click('flowServer')
  api.flow_native_discover=()=>new Promise(done=>{resolve=done})
  const search=click('flowNativeFind')
  assert.ok(source.disabled && fields['[data-action=flowNativeFind]'].disabled)
  await click('close')
  assert.equal(calls.at(-1),'stop')
  resolve(servers)
  await search
  assert.equal(fields['#fn-servers'].innerHTML,'')
}
test().catch(e=>{console.error(e); process.exitCode=1})
