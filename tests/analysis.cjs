// No DOM, dependencies, Wi-Fi hardware or network access needed.
const fs = require('node:fs')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const survey = {}
vm.runInNewContext(fs.readFileSync(__dirname + '/../ui/radio.js','utf8'), survey)
const {assess, compare, overlaps, secondary, transitions} = survey
const limits={rssi:-67,snr:25,secondary:-67}
const r={status:'connected',bssid:'AA',ssid:'Lab',band:'5',rssi:-67,snr:25,frequency:5180,center:5210,width:80}
const first={link:r,radios:[r,{...r,bssid:'BB',rssi:-68},{...r,band:'2.4',bssid:'CC',rssi:-51}]}
const second={link:r,radios:[{...r,bssid:'aa',rssi:-62,width:20},{...r,bssid:'DD',rssi:-65}]}
assert.equal(assess({samples:[r]},limits).status,'Pass')
assert.equal(assess({samples:[{...r,snr:null}]},limits).status,'Incomplete')
assert.equal(assess({samples:[{...r,rssi:-72}]},limits).status,'Review')
assert.equal(transitions([{bssid:null}]),null)
assert.equal(transitions([{bssid:'aa'},r,{bssid:'BB'},{bssid:'bb'}]),1)
assert.equal(secondary(first,limits).status,'Review')
assert.equal(secondary(second,limits).best.bssid,'DD')
assert.equal(secondary({link:r,radios:[r]},limits).status,'Unseen')
assert.equal(secondary({},limits).status,'Unknown')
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
