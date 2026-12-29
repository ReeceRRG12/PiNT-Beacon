// Actual scan search, ephemeral fields, untrusted labels and historical matches.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm')
const context=vm.createContext({document:{querySelector:()=>({href:''})}})
const run=code=>vm.runInContext(code,context)
for (const file of ['radio','core','identity','map']) run(fs.readFileSync(__dirname+'/../ui/'+file+'.js','utf8'))
run(`
  const identity={name:'Café <img src=x> "Display"',device:'WPS name',make:'MakeCo',model:'A20',number:'N1',
    sources:{name:'Ruckus',device:'WPS',make:'WPS',model:'WPS',number:'WPS'},oui:'RegisteredCo'}
  const row={ap_identity:identity,interface:'en0',ssid:'Network',bssid:'02:ab:cd:00:01:02',band:'5',channel:36,ie_hex:'dd00'}
  const peer={...row,bssid:'02:ab:cd:00:02:03'}
  const current={...row,bssid:row.bssid.toUpperCase(),status:'connected'}
  const earlier='2026-12-01T10:00:00Z', observation='2026-12-01T10:00:01Z', later='2026-12-01T10:00:02Z'
  const history={time:earlier,radios:[row,peer]}
  const future={time:later,radios:[{...row,ap_identity:{name:'Future'}}]}
  doc={scans:[history,future]}
  prepareIdentities(history)
`)
assert.equal(run('JSON.stringify(history).includes("ap_identity")'),false)
assert.equal(run('JSON.parse(JSON.stringify(history)).radios[0].ie_hex'),'dd00')
for (const query of ['cafe\u0301','WPS NAME','makeco','A20 N1','RegisteredCo','Network','36']) {
  context.query=query
  assert.equal(run('search=query; radios().length'),2)
}
assert.equal(run("search=peer.bssid; radios().length"),1)
assert.equal(run("search='Future'; radios().length"),0)
for (const view of ['apCell(row)','apDetails(row)','apAt(current,observation)']) {
  assert.match(run(view),/&lt;img src=x&gt; &quot;Display&quot;/)
  assert.doesNotMatch(run(view),/<img|Future/)
}
assert.match(run('apDetails({})'),/Unknown/)
assert.match(run("apDetails({ap_identity:{conflicts:['name']}})"),/Conflicting values/)
assert.match(run('apCell({ap_identity:{oui:"RegisteredCo"}})'),/OUI · RegisteredCo/)
assert.equal(run("apAt(current,'invalid')"),'')
assert.equal(run("apAt(current,'2026-12-01T09:59:59Z')"),'')
for (const override of [{bssid:'02:ab:cd:00:03:04'},{status:'disconnected'},{channel:40},{band:'6'},
    {interface:'en1'},{ssid:'Other'},{bssid:''},{link_warning:'Uncertain'}]) {
  context.override=override
  assert.equal(run('apAt({...current,...override},observation)'),'')
}
assert.match(run('doc.scans.reverse(); apAt(current,later)'),/Future/)
for (const rows of ['[]','[peer]','[row,row]',"[{...row,freshness:'cached'}]",
    "[{...row,ap_identity:{conflicts:['name'],make:'X'}}]"]) {
  assert.equal(run('doc.scans=[history,{time:observation,radios:'+rows+'}]; apAt(current,later)'),'')
}
assert.equal(run('doc.scans=[history,history]; apAt(current,observation)'),'')
for (const bssid of ['00:00:00:00:00:00','01:23:45:67:89:ab','ff:ff:ff:ff:ff:ff','foo']) {
  context.key=bssid
  assert.equal(run("doc.scans=[{time:earlier,radios:[{...row,bssid:key,ap_identity:identity}]}]; apAt({...current,bssid:key},observation)"),'')
}
