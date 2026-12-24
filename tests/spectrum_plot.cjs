// The real plot code on a stand-in canvas, so every cell of a waterfall can be read back.
const assert=require('node:assert/strict'), fs=require('node:fs')
const {Analyser}=require('../ui/spectrum.js')

// A cell holds its place in the 256 colours plus one, or 0 for no sample.
class ImageData {
  constructor(width,height) {Object.assign(this,{width,height,data:new Uint8ClampedArray(width*height*4)})}
}
function context(canvas,log=[]) {
  const state={}
  return new Proxy(state,{get:(_,key)=>key in state?state[key]:(...args)=>{
    log.push({key,args,fill:state.fillStyle,stroke:state.strokeStyle,smooth:state.imageSmoothingEnabled,align:state.textAlign})
    if (key==='createLinearGradient') return {addColorStop() {}}
    if (key==='measureText') return {width:String(args[0]).length*7}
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
const readout=()=>text['#rf-cursor'].textContent, summary=()=>text['#rf-summary'].textContent, averaged=()=>text['#rf-mean'].textContent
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
// What the analyser has kept by a time. For USB that is about the last 1.3 seconds.
const held=({records,config},elapsed)=>records.filter(e=>e.t<=elapsed).slice(-Math.min(4096,1048576/config.bins))
function draw(source,elapsed=0,options={}) {
  log.length=0
  const history=held(source,elapsed)
  view={floor:-128,range:128,overlay:true,average:.5,label:'Recorded',config:source.config,elapsed,whole:source,snapshots:true,...options}
  Plot.draw(Object.assign(source.model??=new Analyser(view.average,view.snapshots),{history,current:history.at(-1)}),view)
  // Seven pixels a character. A label that runs off the left edge loses its first digits.
  for (const {key,align,args:[label,x,,room=Infinity]} of log)
    if (key==='fillText' && align==='right') assert(Math.min(String(label).length*7,room)<=x,label)
  // On the colour key, the unit, the lowest level and the colours must not touch.
  const base=plot.clientHeight-13, [unit,lowest]=log.filter(({key,args})=>key==='fillText' && args[2]===base).map(({args})=>args)
  const strip=log.find(({key,args})=>key==='fillRect' && args[1]===base-4 && args[3]===8).args
  assert(unit[1]+unit[0].length*7<lowest[1]-String(lowest[0]).length*7 && lowest[1]<strip[0] && strip[2]>100,String([unit,lowest,strip]))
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

// Training keeps the 30 s axis, shows nothing later than now and has nowhere to jump to. Its samples are long enough
// for the exact time under the pointer.
for (const elapsed of [12.05,41.05]) {
  mount()
  const source=recording(256,10,50), history=source.records.filter(e=>e.t<=elapsed), start=Math.max(0,elapsed-30), count=chosen.length
  const {args}=draw(source,elapsed,{whole:null,snapshots:false,average:4}), [,x,y,W,H]=args
  assert.equal(averaged(),'Average · 4')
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

// A live USB capture. The slow way to read the pixel of the page under a point: every snapshot and bin in the cells it
// touches, from what is still held and no later than now.
function under(kept,elapsed,{clientX,clientY},[{width,height},x,y,W,H],bins) {
  const touched=(at,size,cells)=>Array.from({length:cells},(_,i)=>i).filter(i=>Math.min(i+1,(at+1)*cells/size)-Math.max(i,at*cells/size)>1e-6)
  const rows=touched(Math.floor(clientY)-378.6875-y,H,height), columns=touched(Math.floor(clientX)-57.75-x,W,width)
  const start=Math.max(0,elapsed-30), step=30/height, from=start+rows[0]*step, to=start+(rows.at(-1)+1)*step
  const inside=kept.filter(e=>e.type==='frame' && e.t<elapsed && Math.min(end(e),to)-Math.max(e.t,from)>step*1e-6)
  const levels=inside.flatMap(e=>e.values.filter((_,bin)=>columns.includes(Math.floor((bin+.5)*width/bins))))
  return {from,to,inside,highest:Math.max(...levels),gone:kept[0].t>=Math.min(to,elapsed)}
}
for (const [bins,fps,ratio] of [[256,1612,1],[256,1612,2],[2048,200,1.5]]) for (const later of [0,39]) {
  window.devicePixelRatio=ratio
  mount()
  const source=recording(bins,fps,3,[[1.9,2.5]],20), name=[bins,ratio,later].join(' / '), count=chosen.length
  for (const e of source.records) e.t+=later
  const elapsed=end(source.records.findLast(e=>e.type==='frame' && e.t<later+2.85)), start=Math.max(0,elapsed-30)
  const {args}=draw(source,elapsed,{whole:null}), [picture,x,y,W,H]=args, {model}=source
  verify(model.history,start,start+30,elapsed,-128,args,ratio)
  assert.equal(text['#rf-merged'].textContent,'Waterfall · highest level in each '+(+(30/picture.height).toPrecision(2))+' s')
  // More arrives before the next repaint. It is not in the range the readout gives, so it must not count.
  const kept=model.history=held(source,elapsed+.05), answers=new Set()
  const filled=[kept[0].t,elapsed].map(t=>(t-start)*H/30)
  for (let row=0;row<H;row++) for (const share of row>filled[0]-2 && row<filled[1]+2?[0,.13,.31,.5,.62,.87,.999]:row%4?[]:[.5]) {
    const place={clientX:57.75+54+share*W,clientY:378.6875+y+row}, now=row>filled[1]
    listeners.pointermove(place)
    const [,event]=seen.at(-1), got=readout(), {from,to,inside,highest,gone}=under(kept,elapsed,place,args,bins)
    if (now) {
      assert(got.startsWith(fixed(model.newest.t)+' s · ') && event===model.newest,name+' '+got)
      answers.add('now')
      continue
    }
    assert(got.startsWith(fixed(gone?from:Math.max(from,kept[0].t))+' to '+fixed(Math.min(to,elapsed))+' s · '),name+' '+got)
    if (inside.length) {
      const bin=+got.match(/bin (\d+)$/)[1]
      assert(got.includes(` MHz · highest ${highest.toFixed(1)} dB relative of ${inside.length} snapshot`),name+' '+got+' '+highest+' '+inside.length)
      assert(inside.includes(event) && event.values[bin]===highest && got.includes(+(2427+bin*20/bins).toFixed(6)+' MHz'),name+' '+got)
      answers.add('highest')
    } else {
      assert(event===null && got.includes(gone?'No longer shown':'No sample'),name+' '+got)
      answers.add(gone?'gone':'gap')
    }
    listeners.click(place);press('Enter')
    assert.equal(readout(),got)
  }
  assert.equal([...answers].sort().join(),'gap,gone,highest'+(later?'':',now'),name) // After 30 s, now is the bottom edge.
  assert.equal(chosen.length,count)

  // The keyboard steps back a row at a time from now, and returns to it.
  press('Escape')
  const back=[]
  for (press('ArrowUp');!readout().includes('No longer shown');press('ArrowUp')) back.push(readout().match(/^[\d.]+/)[0])
  const step=30/picture.height, last=Math.ceil((elapsed-start)/step-1e-6)-1, first=Math.floor((kept[0].t-start)/step+1e-6)
  assert.deepEqual(back,Array.from({length:last-first},(_,i)=>String(fixed(Math.max(start+(last-1-i)*step,kept[0].t)))),name)
  for (let i=0;i<=last-first;i++) press('ArrowDown')
  assert(readout().includes(' to '+fixed(elapsed)+' s'),name+' '+readout())
  press('ArrowRight')
  assert(readout().endsWith('bin '+(bins/2+1)) && readout().includes(' to '+fixed(elapsed)+' s'))
  press('ArrowDown')
  assert(readout().startsWith(fixed(model.newest.t)+' s · ') && readout().endsWith('bin '+(bins/2+1)),name+' '+readout())
  press('Enter')
  assert.equal(chosen.length,count)
}

// The top chart, read back from what was drawn. It carries the latest snapshot and the average across the usual gaps,
// and has neither in a hole. Playback of a recording stops in a gap nearly every time.
function drawnLine(colour) {
  const axis=label=>log.find(({key,args})=>key==='fillText' && args[0]===label).args[2], floor=axis(-128), ceiling=axis(0)
  let points=[], line=null
  for (const {key,args,stroke} of log) {
    if (key==='beginPath') points=[]
    else if (key==='lineTo') points.push(128*(floor-args[1])/(floor-ceiling)-128)
    else if (key==='stroke' && stroke===colour && points.length>200) line=points
  }
  return line
}
const same=(line,levels)=>assert(line.length===levels.length && line.every((level,i)=>Math.abs(level-levels[i])<1e-6))
window.devicePixelRatio=1
mount()
const played=recording(256,1612,4,[[1.5,1.51],[2,2.03],[3,3.4]],9)
let between=0, holes=0, full=0
for (let i=0;i<250;i++) {
  const elapsed=((Math.imul(i+1,2654435761)>>>0)%4000)/1000, now=played.records.findLast(e=>e.t<=elapsed)
  draw(played,elapsed)
  // The rule again, forwards from the start.
  let kept=[], stop=0
  for (const e of played.records) {
    if (e.t>elapsed) break
    if ((e.type==='gap'?end(e):e.t)-stop>.02) kept=[]
    if (e.type==='frame') {kept.push(e);stop=end(e)}
  }
  kept=kept.filter(e=>kept.at(-1).t-e.t<.5)
  const newest=kept.at(-1), missing=log.some(({key,args})=>key==='fillText' && args[0]==='No sample')
  assert.equal(missing,!newest)
  if (newest) {
    between+=now.type==='gap'
    same(drawnLine('--mint'),newest.values)
    if (i%10===0 || kept.length<20) same(drawnLine('--radio-5'),
      newest.values.map((_,bin)=>10*Math.log10(kept.reduce((sum,{values})=>sum+10**(values[bin]/10),0)/kept.length)))
    const span=end(newest)-kept[0].t
    assert.equal(averaged(),`Average · ${kept.length} snapshot`+(kept.length>1?`s over ${+span.toPrecision(2)} s`:''))
    assert(readout().startsWith(`${fixed(newest.t)} s · 2437 MHz · ${newest.values[128].toFixed(1)} dB relative · bin 128`),readout())
    assert(summary().startsWith('Peak '+Math.max(...newest.values).toFixed(1)+' dB relative at '))
    full+=/^Average · 80[67] snapshots over 0.5 s$/.test(averaged())
  } else {
    holes++
    assert(!drawnLine('--mint') && !drawnLine('--radio-5'))
    assert.equal(averaged(),'Average · 0 snapshots')
    assert(readout().includes(' MHz · No sample · bin 128') && summary().startsWith('No sample'))
  }
}
assert(between>180 && holes>20 && full>60,[between,holes,full].join())

// The Flow timeline draws the same waterfall sideways.
for (const bins of [256,2048]) {
  const {records,config,duration}=recording(bins,100,20,[[12,12.5]],60), calls=[], target={}
  const {missing}=Plot.strip(context(target,calls),records,config,800,105,3,duration-2,-128)
  const {args,smooth}=calls.find(call=>call.key==='drawImage')
  assert.equal(smooth,false)
  assert.deepEqual(args.slice(1),[-105/(2*bins),0,105,800])
  assert.deepEqual([args[0].width,args[0].height],[105,800])
  verify(records,3,duration-2,duration-2,-128,args,1)
  const inside=records.filter(e=>e.type==='gap').map(e=>Math.min(end(e),duration-2)-Math.max(e.t,3)).filter(seconds=>seconds>0)
  assert(Math.abs(missing-inside.reduce((a,b)=>a+b))<1e-9)
}
// Its readout has to match what it draws, column by column, and only a column with no snapshot is a gap.
{
  const linked=recording(256,200,20,[[8,8.01],[12,12.5],[16.02,16.19]],60), frames=linked.records.filter(e=>e.type==='frame')
  for (const [width,start,stop] of [[1000,0,20],[1000,-2,25],[701,11.9,12.7],[1600,4.2,5]]) {
    const calls=[], target={}, name=[width,start,stop].join(' / ')
    const {holes,partial}=Plot.strip(context(target,calls),linked.records,linked.config,width,105,start,stop,-128)
    const {args}=calls.find(call=>call.key==='drawImage'), [picture]=args, step=(stop-start)/width
    const cells=verify(linked.records,start,stop,stop,-128,args,1)
    let shown=0
    for (let i=0;i<width;i++) {
      const level=Math.max(...cells.subarray(i*picture.width,(i+1)*picture.width)), from=start+i*step
      const {event,bin,count}=Plot.column(linked.records,linked.config,width,start,stop,from+step/2)
      const inside=frames.filter(e=>Math.min(end(e),from+step)-Math.max(e.t,from)>step*1e-6).length
      assert.equal(event?event.values[bin]:-Infinity,level,name+' column '+i)
      assert.equal(count,inside,name+' column '+i)
      // Before and after the recording there is no evidence either way, so nothing is marked.
      const covered=from+step>0 && from<linked.duration
      if (covered) assert.equal(holes.some(({y,height})=>i>=y && i<y+height),!event,name+' column '+i)
      shown+=!!event
    }
    assert(shown>20,name)
    // Across the whole run only the outages of 0.5 and 0.17 s stand out. The gap after every snapshot gets a thin line.
    if (stop-start>1) assert(shown>width*.7 && partial.size===shown && Math.abs(holes.reduce((sum,{height})=>sum+height,0)*step-.67)<4*step,name)
  }
}
console.log('Whole recordings, live and Flow waterfalls keep every level and gap. Readings say what they cover, and clicks land on the exact snapshot.')
