// London repeats 01:30 on the final Sunday of October.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict')
process.env.TZ='Europe/London'
const ui=vm.createContext({document:{querySelector:()=>({href:''})}})
vm.runInContext(fs.readFileSync(__dirname+'/../ui/core.js','utf8'),ui)
const full=vm.runInContext('time=>dateTime(time,true)',ui)
assert.notEqual(full('2026-10-25T00:30:00Z'),full('2026-10-25T01:30:00Z'))
assert.notEqual(full('2026-01-01T09:00:00Z'),full('2027-01-01T09:00:00Z'))
