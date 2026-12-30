// No DOM, dependencies, Wi-Fi hardware or network access needed.
const fs = require('node:fs')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const survey = vm.createContext({document:{querySelector:()=>({href:''})}})
for (const name of ['core','radio'])
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/'+name+'.js','utf8'),survey)
const {assess, compare, overlaps, secondary, transitions} = survey
const limits={rssi:-67,snr:25,secondary:-67}
const r={status:'connected',bssid:'AA',ssid:'Lab',band:'5',rssi:-67,snr:25,frequency:5180,center:5210,width:80}
const first={link:r,radios:[r,{...r,bssid:'BB',rssi:-68},{...r,band:'2.4',bssid:'CC',rssi:-51}]}
const second={link:r,radios:[{...r,bssid:'aa',rssi:-62,width:20},{...r,bssid:'DD',rssi:-65}]}
assert.equal(assess({samples:[r]},limits).status,'Pass')
assert.equal(assess({samples:[{...r,snr:null}]},limits).status,'Incomplete')
assert.equal(assess({samples:[{...r,rssi:-72}]},limits).status,'Review')
assert.equal(transitions([{bssid:null}]),null)
assert.equal(transitions([{bssid:'aa'},r,{bssid:'BB'},{bssid:'bb'}]),null)
const a={...r,bssid:'02:ab:00:00:00:01'},b={...r,bssid:'02:ab:00:00:00:02'}
assert.equal(transitions([a,{...a,bssid:'02AB.0000.0001'},{...a,bssid:'02-AB-00-00-00-01'},b]),1)
for (const uncertain of [{bssid:'00:00:00:00:00:00'},{bssid:'01:23:45:67:89:ab'},{bssid:'hidden'},
                          {bssid:null},{link_warning:'Uncertain'},{status:'disconnected'},{freshness:'cached'}]) {
  assert.equal(transitions([a,{...b,...uncertain},a]),0)
  // The AP changed during the break. Nobody can say how often, so give no count.
  assert.equal(transitions([a,{...b,...uncertain},b]),null)
  assert.equal(transitions([a,b,{...b,...uncertain},a]),null)
  const hidden=assess({samples:[a,{...b,...uncertain},b]},limits)
  assert.equal(hidden.changes,null)
  assert.equal(hidden.roamed,true)
}
assert.equal(assess({samples:[a,b]},limits).roamed,true)
assert.equal(assess({samples:[a,{...a,link_warning:'Uncertain'},a]},limits).roamed,false)
assert.equal(secondary(first,limits).status,'Review')
assert.equal(secondary(second,limits).best.bssid,'DD')
assert.equal(secondary({link:r,radios:[r]},limits).status,'Unseen')
assert.equal(secondary({},limits).status,'Unknown')
// Averages are judged unrounded, and shown with enough decimals to agree with the result.
const window=(key,usual,last)=>assess({samples:[...Array(29).fill(r),{...r,[key]:last}].map(s=>({...s,[key]:s[key]??usual}))},limits)
for (const [key,last,status,shown] of [['rssi',-68,'Review',-67.03],['rssi',-66,'Pass',-67],['snr',24,'Review',24.97],['snr',26,'Pass',25]]) {
  const checked=window(key,r[key],last)
  assert.equal(checked.status,status)
  assert.equal(checked[key],shown)
}
// A radio seen without a signal is not the same as no radio.
assert.equal(secondary({link:r,radios:[r,{...r,bssid:'BB',rssi:null}]},limits).status,'Unknown')
// Windows can list radios it did not hear in the scan. They neither cover the spot nor stay in place.
const old={link:r,radios:[r,{...r,bssid:'BB',rssi:-58,freshness:'cached'}]}
const seen=(a,b)=>compare(a,b).map(x=>x.change).join()
assert.equal(secondary(old,limits).status,'Unseen')
assert.equal(secondary({link:r,radios:[...old.radios,{...r,bssid:'DD',rssi:-70,freshness:'fresh'}]},limits).status,'Review')
assert.equal(seen(first,old),'Stable,No longer seen,No longer seen')
assert.equal(seen(old,first),'Stable,Appeared,Appeared')
assert.equal(seen(old,old),'Stable')
// The associated AP was there whatever the age of its entry, but that signal is from another time.
const linked={link:r,radios:[{...r,rssi:-80,freshness:'cached'},{...r,bssid:null,freshness:'cached'}]}
for (const pair of [[linked,{link:r,radios:[r]}],[{link:r,radios:[r]},linked]])
  assert.equal(JSON.stringify(compare(...pair).map(x=>[x.change,x.delta])),'[["Stable",null]]')
assert.equal(seen({...linked,link:{}},linked),'Appeared')
// A detail missing from one scan is not a change.
const alone=changes=>({link:r,radios:[{...r,security:'WPA3 Personal',...changes}]})
for (const [a,b,expected] of [
  [{},{},'Stable'],[{},{width:null,center:null},'Stable where known'],[{ssid:null},{},'Stable where known'],
  [{security:null},{width:20,center:5180},'Changed'],[{security:null},{security:undefined},'Stable']
]) assert.equal(seen(alone(a),alone(b)),expected)
const split=centers=>alone({width:null,center:null,channel_layout:'80+80',segment_centers:centers})
assert.equal(seen(split([5210,5775]),split([5210,5775])),'Stable')
assert.equal(seen(split([5210,5775]),split([5210,5690])),'Changed')
assert.equal(seen(split([5210,5775]),alone({})),'Changed')
const diff=compare(first,second)
assert.equal(diff.length,4)
assert.equal(diff[0].delta,5)
assert.equal(diff[0].change,'Changed')
assert.equal(diff[3].change,'Appeared')
assert.equal(overlaps(r,{...r,center:5260,width:20}),false)
assert.equal(overlaps(r,{...r,center:5240,width:20}),true)
assert.equal(overlaps(r,{...r,center:null,width:null}),false)
assert.equal(overlaps(r,{...r,channel_layout:'80+80',segment_centers:[5210,5775]}),true)
console.log('Survey calculations passed.')
