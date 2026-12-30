// Render the AV result through the import action, with no window or peer.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const result=JSON.parse(fs.readFileSync(__dirname+'/../ui/av/edge-result.json','utf8'))
const item={key:'fixture',document:{result,samples:[],reserve_percent:15}}
let html=''
const ui=vm.createContext({avKit:{profiles:{}},desktop:true,page:'lab',
  api:()=>({av_import:async()=>item}),$:()=>({value:''}),esc:String,
  facts:JSON.stringify,btn:()=>'',alertBox:String,dlg:{classList:{add(){}}},
  modal:(title,body)=>{html=body}})
vm.runInContext(fs.readFileSync(__dirname+'/../ui/av.js','utf8'),ui)
vm.runInContext("AV.action('avImport')",ui).then(()=>{
  assert.ok(html.includes('Confirmed rate (30 s)'))
  assert.match(html,/Flow v1.*redaction.*free text/i)
  assert.doesNotMatch(html,/exports the original simulation/)
  assert.match(html,/Redacted Beacon JSON removes timestamps, ports and location/)
  assert.match(html,/keeps trial measurements/)
}).catch(e=>{console.error(e);process.exitCode=1})
