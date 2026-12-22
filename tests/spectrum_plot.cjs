// The real plot code on a stand-in canvas, so every cell of a waterfall can be read back.
const assert=require('node:assert/strict'), fs=require('node:fs')

// A cell holds its place in the 256 colours plus one, or 0 for no sample.
class ImageData {
  constructor(width,height) {Object.assign(this,{width,height,data:new Uint8ClampedArray(width*height*4)})}
}
function context(canvas,log=[]) {
  const state={}
  return new Proxy(state,{get:(_,key)=>key in state?state[key]:(...args)=>{
    log.push({key,args,fill:state.fillStyle,smooth:state.imageSmoothingEnabled,align:state.textAlign})
    if (key==='createLinearGradient') return {addColorStop() {}}
    if (key==='getImageData') return {data:new Uint8ClampedArray(Uint32Array.from({length:256},(_,i)=>i+1).buffer)}
    if (key==='putImageData') {canvas.image=args[0];canvas.draws=(canvas.draws||0)+1}
  }})
}
const log=[], text={}, listeners={}, window={devicePixelRatio:1}
const plot={isConnected:true,clientWidth:833,clientHeight:427,getContext:()=>context(plot,log),
  addEventListener(type,run) {listeners[type]=run},removeEventListener() {},getBoundingClientRect:()=>({left:57.75,top:378.6875})}
const page={ImageData,window,ResizeObserver:class {observe() {} disconnect() {}},
  getComputedStyle:()=>({getPropertyValue:name=>name}),document:{querySelector:id=>id==='#rf-plot'?plot:text[id]??={},
    createElement() {const canvas={};canvas.getContext=()=>context(canvas);return canvas}}}
const Plot=new Function(...Object.keys(page),fs.readFileSync(__dirname+'/../ui/spectrum_plot.js','utf8')+'\nreturn SpectrumPlot')(...Object.values(page))
const readout=()=>text['#rf-cursor'].textContent, summary=()=>text['#rf-summary'].textContent
const fixed=n=>+n.toFixed(3), end=e=>e.t+e.dt

// Snapshots like the USB receiver's, with a gap after each. An event lasts for one snapshot.
function recording(bins,fps,seconds,holes=[],events=0) {
  const config={channel:6,centre:2437,first:2427,spacing:20/bins,bins,span:20,units:'dB relative',gain:-1}
  const records=[], planted=[]
  let next=0, last=-1
  for (let i=0;i<seconds*fps;i++) {
    const t=(i+.3)/fps, slot=Math.floor(t*events/seconds-.5)
    if (holes.some(([from,to])=>t>=from && t<to)) continue
    const e={type:'frame',t,dt:bins/2e7,config,flags:[],values:Array.from({length:bins},(_,bin)=>-100+(i*7+bin*13)%11)}
    if (slot>last) {
      last=slot
      const bin=1+(Math.imul(planted.length+1,2654435761)>>>0)%(bins-1), level=-20-planted.length%40/2
      if (planted.length%2) e.values.fill(level)
      else e.values[bin]=level
      planted.push({e,bin,level})
    }
    records.push({type:'gap',t:next,dt:t-next,config,flags:[]},e)
    next=end(e)
  }
  return {records,config,planted,duration:next}
}
// Each cell the slow way: the highest level of every snapshot and bin that shares it.
function expected(records,start,stop,last,{width,height}) {
  const cells=new Float64Array(width*height).fill(-Infinity), step=(stop-start)/height
  for (const e of records) if (e.type==='frame') for (let row=0;row<height;row++) {
    if (Math.min(end(e),last,start+(row+1)*step)-Math.max(e.t,start+row*step)<=step*1e-6) continue
    e.values.forEach((level,bin)=>{
      const cell=row*width+Math.floor((bin+.5)*width/e.values.length)
      cells[cell]=Math.max(cells[cell],level)
    })
  }
  return cells
}
const colour=(level,floor)=>level===-Infinity?0:1+Math.max(0,Math.min(255,Math.round((level-floor)*255/-floor)))
function verify(records,start,stop,last,floor,[picture,,,W,H],ratio) {
  // With no more rows or columns than pixels, and no smoothing, drawing it to size keeps every cell.
  assert(picture.width<=W*ratio && picture.height<=H*ratio && picture.height>H*ratio-1)
  const cells=expected(records,start,stop,last,picture), drawn=new Uint32Array(picture.image.data.buffer)
  assert.equal(drawn.length,cells.length)
  assert.equal(cells.findIndex((level,i)=>drawn[i]!==colour(level,floor)),-1)
  return cells
}

const seen=[], chosen=[]
let view
function draw(source,elapsed=0,options={}) {
  log.length=0
  const current=source.records.findLast(e=>e.t<=elapsed)
  view={floor:-128,range:128,overlay:true,average:4,label:'Recorded',config:source.config,elapsed,whole:source,...options}
  Plot.draw(source.model??={history:[],peak:null,average:null,current},view)
  // Seven pixels a character. A label that runs off the left edge loses its first digits.
  for (const {key,align,args:[label,x,,room=Infinity]} of log)
    if (key==='fillText' && align==='right') assert(Math.min(String(label).length*7,room)<=x,label)
  return log.findLast(call=>call.key==='drawImage')
}
const mount=()=>Plot.mount((t,event)=>seen.push([t,event]),t=>{chosen.push(t);draw(shown,t,{floor:view.floor})})
let shown
mount()

// Whole recordings: every event, gap, pixel and click, on standard, scaled and sharp screens.
for (const [bins,fps,width] of [[256,200,833],[2048,60,833],[2048,60,440]]) for (const ratio of [1,1.25,1.5,2]) {
  const name=[bins,width,ratio].join(' / ')
  window.devicePixelRatio=ratio
  plot.clientWidth=width
  const source=shown=recording(bins,fps,20,[[8,8.01],[12,12.5],[16.02,16.19]],60)
  const {records,duration,planted}=source, {args,smooth}=draw(source), [picture,x,y,W,H]=args
  assert.equal(smooth,false)
  assert(planted.length>55)
  const cells=verify(records,0,duration,duration,-128,args,ratio)
  for (const {e,bin,level} of planted)
    assert(cells[Math.floor(e.t/duration*picture.height)*picture.width+Math.floor((bin+.5)*picture.width/bins)]>=level,name)

  // Hatching covers the rows with no snapshot at all, and only those.
  const hatched=log.filter(({key,args,fill})=>key==='fillRect' && fill==='--warning-bg' && args[2]===W)
    .map(({args})=>[args[1]-y,args[1]-y+args[3]].map(at=>Math.round(at*picture.height/H)))
  for (let row=0;row<picture.height;row++) {
    const empty=cells.subarray(row*picture.width,(row+1)*picture.width).every(level=>level===-Infinity)
    assert.equal(hatched.some(([from,to])=>row>=from && row<to),empty,name+' row '+row)
  }
  // A long gap with no row to itself still stands out in the margin.
  const edge=log.filter(({key,args,fill})=>key==='fillRect' && fill==='--amber' && args[3]===1).map(({args})=>[args[1]-y,args[2]])
  const near=t=>Math.max(...edge.filter(([at])=>Math.abs(at-t*H/duration)<=1.5).map(([,size])=>size))
  if (ratio===1 && bins===256) assert(near(16.1)>=4 && near(5)===1)
  const longest=records.reduce((a,b)=>b.type==='gap' && b.dt>a.dt?b:a), missing=records.reduce((sum,e)=>sum+(e.type==='gap'?e.dt:0),0)
  assert(summary().includes(`Missing ${fixed(missing)} of ${fixed(duration)} s · longest gap ${fixed(longest.dt)} s at ${fixed(longest.t)} s`),summary())
  assert.equal(text['#rf-merged'].textContent,'Waterfall · whole recording, highest level in each '+(+(duration/picture.height).toPrecision(2))+' s')

  // Point at an event and the readout names it. A click, reported in whole pixels, goes to that snapshot.
  // Point where the axes put a time and frequency, not where the cell happens to be drawn.
  const at=(t,bin)=>({clientX:57.75+54+bin*(width-78)/bins,clientY:378.6875+y+H*t/duration})
  for (const {e,bin,level} of planted) for (const move of [true,false]) {
    const {clientX,clientY}=at(e.t,bin), count=chosen.length
    if (move) {
      listeners.pointermove({clientX,clientY})
      assert(readout().includes('highest '+level.toFixed(1)+' dB relative of ') && readout().endsWith('Click to go there'),name+' '+readout())
      const [from,to]=readout().match(/^([\d.]+) to ([\d.]+) s/).slice(1).map(Number)
      // One pixel of the page, and the rest of the row at each end of it.
      assert(from-.001<=e.t && to+.001>=e.t && to-from<duration/H+2*duration/picture.height+.001,name+' '+readout())
      assert.equal(seen.at(-1)[1],e)
    }
    listeners.click({clientX:Math.floor(clientX),clientY:Math.floor(clientY)})
    assert.deepEqual(chosen.slice(count),[e.t],name)
    listeners.keydown({key:'Escape',preventDefault() {}})
  }
  const count=chosen.length
  listeners.pointermove(at(12.25,40))
  assert(readout().includes('No sample') && seen.at(-1)[1]===null)
  listeners.click(at(12.25,40))
  assert.equal(chosen.length,count)
  listeners.pointerleave()

  // The picture is drawn once, whatever moves over it, until its scale, size or recording changes.
  const {draws}=picture
  draw(source,10);draw(source,3)
  listeners.pointermove(at(6,20))
  assert.equal(picture.draws,draws)
  verify(records,0,duration,duration,-90,draw(source,3,{floor:-90,range:90}).args,ratio)
  plot.clientHeight=520
  verify(records,0,duration,duration,-90,draw(source,3,{floor:-90,range:90}).args,ratio)
  plot.clientHeight=427
  verify(records.slice(0,200),0,1,1,-128,draw(shown={...source,records:records.slice(0,200),duration:1}).args,ratio)
}

// A receiver unplugged at once can leave a single snapshot, with a very fine time axis.
const brief=recording(256,1612,1/1612)
assert.equal(brief.records.length,2)
verify(brief.records,0,brief.duration,brief.duration,-128,draw(brief).args,2)
assert(log.some(({key,args})=>key==='fillText' && args[0]==='0.00005 s'))

// The keyboard reaches every row and bin.
window.devicePixelRatio=2
plot.clientWidth=833
shown=recording(256,200,5,[[2,2.4]],10)
draw(shown)
const press=(key,shiftKey=false)=>listeners.keydown({key,shiftKey,preventDefault() {}})
const rows=log.findLast(call=>call.key==='drawImage').args[0].height, starts=[]
press('ArrowDown');press('ArrowUp')
for (let i=0;i<rows;i++) {starts.push(parseFloat(readout()));press('ArrowDown')}
assert.deepEqual(starts,starts.map((_,i)=>fixed(i*shown.duration/rows)))
assert.equal(parseFloat(readout()),starts.at(-1))
press('ArrowUp')
assert.equal(parseFloat(readout()),starts.at(-2))
const [{e,bin}]=shown.planted
while (parseFloat(readout())>e.t) press('ArrowUp')
const from=+readout().match(/bin (\d+)/)[1]
for (let i=0;i<Math.abs(bin-from);i++) press(bin>from?'ArrowRight':'ArrowLeft')
assert(readout().includes('highest -20.0 dB relative') && readout().includes('bin '+bin),readout())
press('Enter')
assert.equal(chosen.at(-1),e.t)

// Live and Training keep the 30 s axis, show nothing later than now and have nowhere to jump to.
for (const elapsed of [12.05,41.05]) {
  mount()
  const source=recording(256,10,50), history=source.records.filter(e=>e.t<=elapsed), start=Math.max(0,elapsed-30), count=chosen.length
  source.model={history,peak:null,average:null,current:history.at(-1)}
  const {args}=draw(source,elapsed,{whole:null}), [,x,y,W,H]=args
  verify(history,start,start+30,elapsed,-128,args,2)
  assert.equal(text['#rf-merged'].textContent,'Waterfall · highest level in each 0.092 s')
  assert(summary().includes(' s in view') && !summary().includes('longest'))
  const shot=history.findLast(e=>e.type==='frame' && e.t<elapsed-1)
  const place={clientX:57.75+x+100.5*W/256,clientY:378.6875+y+(shot.t+shot.dt/2-start)*H/30}
  listeners.pointermove(place);listeners.click(place);press('Enter')
  assert.equal(seen.at(-1)[1],shot)
  assert(readout().startsWith(fixed(shot.t+shot.dt/2)+' s') && readout().endsWith(shot.values[100].toFixed(1)+' dB relative · bin 100'),readout())
  assert.equal(chosen.length,count)
}

// The Flow timeline draws the same waterfall sideways.
for (const bins of [256,2048]) {
  const {records,config,duration}=recording(bins,100,20,[[12,12.5]],60), calls=[], target={}
  const gaps=Plot.strip(context(target,calls),records,config,800,105,3,duration-2,-128)
  const {args,smooth}=calls.find(call=>call.key==='drawImage')
  assert.equal(smooth,false)
  assert.deepEqual(args.slice(1),[-105/(2*bins),0,105,800])
  assert.deepEqual([args[0].width,args[0].height],[105,800])
  verify(records,3,duration-2,duration-2,-128,args,1)
  const inside=records.filter(e=>e.type==='gap').map(e=>Math.min(end(e),duration-2)-Math.max(e.t,3)).filter(seconds=>seconds>0)
  assert(Math.abs(gaps.reduce((sum,g)=>sum+g.end-g.start,0)-inside.reduce((a,b)=>a+b))<1e-9)
}
console.log('Whole recordings, live and Flow waterfalls keep every level and gap, and clicks land on the exact snapshot.')
