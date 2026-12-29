const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
const ui=vm.createContext({document:{querySelector:()=>({href:''})}})
for (const name of ['core','radio','identity','map'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),ui)
// Equivalent Unicode spellings match, but keep the two distinct SSID values.
ui.names=['Café','Cafe\u0301','Cafe']
vm.runInContext("doc={scans:[{radios:names.map(ssid=>({band:'5',ssid}))}]}",ui)
for (const term of ['Café','CAFE\u0301']) {
  ui.term=term
  const matches=vm.runInContext('search=term; radios()',ui)
  assert.deepEqual(Array.from(matches,r=>r.ssid),ui.names.slice(0,2))
}
