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

// USB snapshots leave a gap after every one, and wire flag 8 on all of them. Their average covers a time. It carries
// on across those gaps, and starts again at 20 ms without a snapshot, lost or skipped data, or a change of settings.
// The shortest and longest gaps in ms are from one board on 22 December 2026. The levels are constructed.
const sent={256:[.55,2],512:[1.1,2.17],1024:[2.21,3.44],2048:[4.44,6.51]}
function snapshots(bins,gaps,change=()=>({})) {
  const base={origin:'physical',receiver:'fixture',flags:[],config:{channel:6,centre:2437,first:2427,spacing:20/bins,bins,
    span:20,units:'dB relative',gain:-1}}, out=[]
  let t=0
  gaps.forEach((gap,i)=>{
    const values=Array.from({length:bins},(_,bin)=>((Math.imul(i*bins+bin+1,2654435761)>>>0)%200-240)/2)
    out.push({...base,type:'gap',seq:2*i,t,dt:gap/1000,reason:'No samples between receiver snapshots'})
    out.push({...base,type:'frame',seq:2*i+1,t:t+=gap/1000,dt:bins/2e7,wireFlags:8,discontinuity:false,values,...change(i)})
    t+=bins/2e7
  })
  return out
}
const board=(bins,seconds)=>{
  const [low,high]=sent[bins], gaps=[]
  for (let ms=0;ms<1000*seconds;ms+=gaps.at(-1)) gaps.push(low+(high-low)*((Math.imul(gaps.length+1,2654435761)>>>0)%1000)/999)
  return gaps
}
let restarts=0
for (const bins of [256,512,1024,2048]) for (const [window,seconds] of [[.1,true],[.5,true],[1,true],[4,false]]) {
  const gaps=board(bins,2.6), at=share=>Math.floor(gaps.length*share)
  // Just under 20 ms, then just over, then a board that stopped for a while.
  Object.assign(gaps,{[at(.3)]:19.9,[at(.4)]:20.1,[at(.5)]:350})
  const changes={[at(.6)]:{discontinuity:true},[at(.65)]:{wireFlags:10},[at(.7)]:{wireFlags:12}}
  const usb=new Analyser(window,seconds)
  let kept=[], end=0
  snapshots(bins,gaps,i=>changes[i]).forEach((e,i)=>{
    usb.accept(e)
    // The same rule read forwards. The analyser works back from the latest event.
    if (e.t+(e.type==='gap'?e.dt:0)-end>.02) {restarts+=!!kept.length;kept=[]}
    if (e.type==='frame') {
      if (e.discontinuity || e.wireFlags!==8) kept=[]
      kept.push(e)
      end=e.t+e.dt
    }
    const covered=seconds?kept.filter(({t})=>kept.at(-1).t-t<window):kept.slice(-window)
    assert.equal(usb.newest,covered.at(-1)||e)
    assert.equal(usb.averaged.length,covered.length)
    assert.ok(usb.averaged.every((frame,i)=>frame===covered.at(-1-i)))
    if (!covered.length) assert.equal(usb.average,null)
    else if (i%97===0) for (const bin of [0,bins/2,bins-1]) near(usb.average[bin],mean(covered.map(({values})=>values[bin])))
  })
}
assert.equal(restarts,32)
// Every choice of time fits in what the analyser keeps, at the rates that board sent.
for (const [bins,fps] of [[256,1612],[512,811],[1024,409],[2048,200]]) for (const window of [.1,.5,1]) {
  const usb=new Analyser(window,true)
  snapshots(bins,Array(Math.ceil(1.5*fps)).fill(1000/fps-bins/2e4)).forEach(e=>usb.accept(e))
  near(usb.averaged.length,fps*window,1)
  near(usb.averaged[0].t-usb.averaged.at(-1).t,window,1/fps+1e-9)
}
// New settings start everything again. The average says nothing about the old ones.
const moved=new Analyser(.5,true), [first,second,...later]=snapshots(256,board(256,.1))
for (const e of [first,second,...later.slice(0,40)]) moved.accept(e)
assert.equal(moved.averaged.length,21)
for (const e of later.slice(40,44)) moved.accept({...e,config:{...e.config,channel:1,centre:2412,first:2402}})
assert.equal(moved.averaged.length,2)
for (const [window,seconds] of [[0,true],[2,true],[NaN,true],[.5,false],[65,false],[0,false]]) assert.throws(()=>new Analyser(window,seconds))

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
