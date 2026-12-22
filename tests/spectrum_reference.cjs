// Oracle in elapsed tenths of a second and MHz, independent of the generator.
const assert=require('node:assert/strict')
const deny=()=>assert.fail('Training attempted external access')
globalThis.fetch=deny
globalThis.pywebview={api:new Proxy({}, {get:deny})}
for (const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])
  require('node:child_process')[method]=deny
const {Simulator,Analyser,Player}=require('../ui/spectrum.js')

function near(actual,expected,tolerance=1e-8) {
  assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} outside ${expected} ± ${tolerance}`)
}
const level=(actual,expected)=>near(actual,expected,0.1) // dB, including floor contribution
const seed=42
const source=new Simulator({seed,bins:256})
const events=Array.from(source.events(30))
assert.equal(source.duration,30)
assert.equal(events.length,300)
assert.equal(events.filter(e=>e.type==='frame').length,280)
assert.deepEqual(Array.from(new Simulator({seed,bins:256}).events(30)),events)
assert.notDeepEqual(Array.from(new Simulator({seed:43}).events(0))[0].values,events[0].values)
const analyser=new Analyser(4)
for (const [i,e] of events.entries()) {
  const {config:c,values:v}=e
  assert.equal(e.seq,i)
  near(e.t,i/10)
  near(e.dt,0.1)
  assert.equal(c.channel,6)
  assert.equal(c.units,'dBFS')
  near(c.centre,2437)
  near(c.first,2427)
  near(c.spacing,0.078125)
  near(c.span,20)
  analyser.accept(e)
  if (i>=200 && i<220) {
    assert.equal(e.type,'gap')
    assert.ok(e.reason && !e.values)
    assert.equal(analyser.average,null)
    continue
  }
  assert.equal(e.type,'frame')
  assert.equal(v.length,256)
  assert.ok(v.every(Number.isFinite))
  const max=Math.max(...v), bin=v.indexOf(max)
  if (i<50 || i>=270) {
    near(v.reduce((a,b)=>a+b,0)/256,-90,3)
    assert.ok(max < -75)
  } else if (i<200) {
    assert.equal(bin,i<150?160:96)
    near(c.first+bin*c.spacing,i<150?2439.5:2434.5)
    level(max,i<100?-40:i<150?-55:-45)
  } else {
    assert.ok(v.filter(x=>x>-75).length>8)
    if (i===220) v.forEach((x,j)=>near(analyser.average[j],x,0.001))
  }
  if (i===100) level(events[99].values[160]-v[160],15)
  if (i===149 || i===199) level(analyser.peak[160],-40)
}
assert.ok(analyser.peak[160]>=-40.1 && analyser.peak[96]>=-45.1)
analyser.clearPeak()
assert.equal(analyser.peak,null)

// The average is of power, not decibels, over the latest samples. A discontinuity starts it again.
const mean=levels=>10*Math.log10(levels.reduce((sum,db)=>sum+10**(db/10),0)/levels.length)
for (const [index,window,levels] of [[99,4,[-40,-40,-40,-40]],[101,4,[-40,-40,-55,-55]],[101,2,[-55,-55]],[101,1,[-55]],[220,4,[-53]]]) {
  const recent=new Analyser(window)
  events.slice(0,index+1).forEach(e=>recent.accept(e))
  near(recent.average[index===220?128:160],mean(levels),index===220?3:.1)
}
const broken=new Analyser(8)
for (const e of [events[98],events[99],{...events[100],discontinuity:true}]) broken.accept(e)
events[100].values.forEach((level,i)=>near(broken.average[i],level))
broken.accept(events[101])
events[100].values.forEach((level,i)=>near(broken.average[i],mean([level,events[101].values[i]])))
broken.setWindow(1)
events[101].values.forEach((level,i)=>near(broken.average[i],level))

const half=Array.from(new Simulator({seed,bins:128}).events(16))
for (const [index,bin,mhz] of [[50,80,2439.5],[150,48,2434.5]]) {
  const {values,config}=half[index]
  assert.equal(values.length,128)
  assert.equal(values.indexOf(Math.max(...values)),bin)
  near(config.first+bin*config.spacing,mhz)
}
const retune=new Analyser(4)
retune.accept(events[50])
const tuned={...events[51],config:{...events[51].config,channel:1,first:2402,centre:2412},
  values:events[0].values}
retune.accept(tuned)
assert.ok(Math.max(...retune.peak)<-75 && Math.max(...retune.average)<-75)
assert.throws(()=>retune.accept(events[50]))
const invalid={...events[0],values:[...events[0].values]}
invalid.values[3]=NaN
assert.throws(()=>new Analyser().accept(invalid))

// Delayed and uneven paints must retain every observation, including gaps.
for (const steps of [[30],[5,0.5,0.5,14.875,9.125],Array(120).fill(0.25)]) {
  const view=new Analyser(), player=new Player(new Simulator({seed,bins:256}),view)
  player.play()
  for (const delta of steps) player.advance(delta)
  near(player.elapsed,30)
  assert.equal(player.playing,false)
  assert.deepEqual(view.history,events)
  player.seek(21)
  assert.equal(view.current.type,'gap')
  player.seek(2)
  assert.ok(Math.max(...view.peak)<-75)
  assert.ok(view.history.every(e=>e.t<=2))
  player.play()
  player.advance(0.5)
  player.pause()
  player.advance(100)
  near(player.elapsed,2.5)
  assert.equal(view.current.seq,25)
}
console.log('Spectrum reference, gap, retune, clock and isolation checks passed.')
