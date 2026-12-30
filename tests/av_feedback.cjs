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
}).then(async()=>{
  // A map scan can still be running when Review or Start is pressed. Neither may ignore the press.
  let reviews=0, runs=0
  const fields={'#av-scenario':{value:'healthy'},'#av-profile':{value:'fixed'},'#av-local':{value:'encoder'},
    '#av-authorise':{checked:true},'[data-action=avStart]':{disabled:false}}
  const blank={value:'',valueAsNumber:15,checked:false,disabled:false}
  const page=vm.createContext({avKit:{profiles:{fixed:'Fixed'},examples:{cases:{healthy:{label:'Healthy'}}}},
    desktop:true,page:'lab',refreshing:true,working:false,setInterval(){},clearInterval(){},
    $:s=>fields[s]||blank,esc:String,facts:JSON.stringify,btn:()=>'',alertBox:String,modal(){},
    dlg:{open:true,classList:{add(){}},querySelector:()=>({}),addEventListener(){}},
    api:()=>({av_review:async()=>{reviews++;return {ticket:'t',plan:{rates:[500],target:400}}},
      av_run:async()=>{runs++;return item}})})
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/av.js','utf8'),page)
  const action=name=>vm.runInContext(`AV.action('${name}')`,page)
  await assert.rejects(action('avReview'),/Wait for the current scan to finish/)
  assert.equal(reviews,0)
  page.refreshing=false
  await action('avReview')
  assert.equal(reviews,1)
  page.refreshing=true
  await assert.rejects(action('avStart'),/Wait for the current scan to finish/)
  assert.equal(runs,0)
  // The review is still there once the scan ends.
  page.refreshing=false
  await action('avStart')
  assert.equal(runs,1)
}).catch(e=>{console.error(e);process.exitCode=1})
