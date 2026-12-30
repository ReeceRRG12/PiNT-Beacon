const assert=require('node:assert/strict')
const S=require('../ui/spectrum.js'), T=require('../ui/spectrum_trace.js')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs'), vm=require('node:vm')
const id=randomUUID(), utc='2026-12-19T12:00:00Z'
const sim=new S.Simulator()
const meta=T.header(sim,id,utc)
async function run() {
  const rows=[]
  const w=new T.Writer(meta,1,text=>rows.push(text))
  for (const e of sim.events(30)) w.write(e)
  await w.finish('complete')
  const text=w.head+rows.join('')
  const source=new T.Replay(text)
  assert.equal(source.result,'complete')
  assert.equal(source.origin,'simulated')
  assert.equal(source.receiver,'virtual-01')
  assert.equal(source.duration,30)
  assert.equal(source.records.length,300)
  for (const speed of [.25,1,4]) {
    const a=new S.Analyser(), p=new S.Player(source,a)
    assert(!p.playing)
    p.speed=speed;p.play()
    for (let i=0;i<120/speed;i++) p.advance(.25)
    assert.deepEqual(a.history,sim.events(30))
    assert.equal(a.peak[160],-40)
    assert.equal(a.peak[96],-45)
    p.seek(21)
    assert.equal(a.current.type,'gap')
    p.seek(2)
    assert(Math.max(...a.peak)<-75)
  }
  assert.equal(new T.Replay(text.slice(0,-5)).result,'interrupted')
  for (const invalid of [text.replace('"version":1','"version":99'),text.replace('"t":0','"t":-1'),
    text.replace('"origin":"simulated"','"origin":"physical"'),text.replace('"values":[','"values":[1e999,'),
    text.replace('"duration":30','"duration":31'),text.slice(0,130)+'xx\n',' '.repeat(32*1048576+1)])
    assert.throws(()=>new T.Replay(invalid))
  assert.throws(()=>T.compare(source,{origin:'physical'}))
  assert.equal(T.compare(source,source).length,2)
  const tuned=new S.Simulator()
  tuned.change(0,{channel:8,gain:10,amplitude:0,faultUntil:0})
  const chunks=[]
  const writer=new T.Writer(T.header(tuned,id,utc),1,text=>chunks.push(text))
  for (const e of tuned.events(1)) writer.write(e)
  await writer.finish('stopped')
  const reopened=new T.Replay(writer.head+chunks.join(''))
  assert.equal(reopened.config.channel,8)
  assert.equal(reopened.config.gain,10)
  const limit=new T.Writer(meta,1,()=>{})
  for (let i=0;i<1000;i++) if (!limit.write({...sim.read(0),t:i/10,seq:i})) break
  assert.equal(limit.status,'limit')
  assert(limit.bytes<1048576)
  console.log('Spectrum journal, recovery, provenance, limits and all replay speeds passed.')
}

// USB events shaped like the decoder's. The levels are constructed. The frame rates, the
// single FFT per frame and the share of frames holding a floor code are what one board
// sent on 22 December 2026.
const rate=20000000, sent={256:[1612,.13],512:[811,.27],1024:[409,.6],2048:[200,.93]}
const usbConfig=bins=>({channel:6,centre:2437,first:2427,spacing:20/bins,bins,span:20,units:'dB relative',gain:-1,
  profile:'SPC1 C5 snapshot 20 MS/s '+bins,rate,detector:'mean',gainMode:'AGC'})
function usbEvents(bins,seconds) {
  const [frames,floor]=sent[bins], events=[], step=Math.round(rate/frames)
  const base={origin:'physical',receiver:'C5-fixture',config:usbConfig(bins)}
  let random=1, next=0
  const draw=()=>(random=(Math.imul(random,1664525)+1013904223)>>>0)/4294967296
  for (let i=0;i<seconds*frames;i++) {
    const index=401+i*step, lost=i%500===7
    const codes=Array.from({length:bins},(_,bin)=>i?40+Math.floor(draw()*160):bin%256)
    if (i && draw()<floor) codes[5]=0
    const flags=['Mean detector',...(lost?['Prior output drop']:[]),'Snapshot gaps within batch, timing unknown',
      ...(codes.includes(0)?['Quantised floor']:[]),...(codes.includes(255)?['Quantiser ceiling']:[])]
    events.push({...base,type:'gap',seq:events.length,t:next/rate,dt:(index-next)/rate,flags:[],reason:'No samples between receiver snapshots'})
    events.push({...base,type:'frame',seq:events.length,t:index/rate,dt:bins/rate,flags,values:codes.map(code=>(code-255)/2),
      wireSeq:i,sampleIndex:index,sampleSpan:bins,fftCount:1,wireFlags:lost?12:8,gainMetadata:93+(i%40===3),
      dropCount:Math.floor((i+493)/500),discontinuity:lost})
    next=index+bins
  }
  return events
}
async function record(events,limit=32) {
  const chunks=[], w=new T.Writer(T.header(events[0],randomUUID(),utc),limit,text=>{chunks.push(text)})
  for (const e of events) {
    if (!w.write(e)) break
    await w.queue // Each write finishes before more samples arrive, as it normally does.
  }
  await w.finish('stopped','User stopped capture')
  assert(!w.error,w.error?.message)
  return {text:w.head+chunks.join(''),chunks,writer:w}
}
// The journal exactly as 0.7.2 and earlier wrote it, one whole event per row.
const older=(meta,events)=>[{...meta,version:1},...events,{type:'end',duration:Math.round((events.at(-1).t+events.at(-1).dt)*1e9)/1e9,
  origin:meta.origin,status:'stopped',reason:'User stopped capture'}].map(row=>JSON.stringify(row)+'\n').join('')
const lines=text=>text.trimEnd().split('\n').map(row=>JSON.parse(row))
// Leave some snapshots out, as a stalled connection would.
function without(events,from,to) {
  const [gap]=events, kept=[]
  let next=0
  for (const e of events) if (e.type==='frame' && !(e.t>=from && e.t<to)) {
    kept.push({...gap,seq:kept.length,t:next,dt:e.t-next},{...e,seq:kept.length+1})
    next=e.t+e.dt
  }
  return kept
}

// If the disk or computer is slow, samples wait together for the next write. A queue of small
// writes would fall further behind, and lose more if Beacon closed.
async function slowSaves() {
  const events=usbEvents(256,1), writes=[], turn=()=>new Promise(setImmediate)
  const w=new T.Writer(T.header(events[0],randomUUID(),utc),1,text=>new Promise((done,fail)=>{writes.push({text,done,fail})}))
  w.write(events[0])
  await turn()
  events.slice(1,-1).forEach(e=>w.write(e))
  await turn()
  assert.equal(writes.length,1,'Only one write at a time')
  writes[0].done()
  await turn()
  assert.deepEqual(writes.map(x=>lines(x.text).length),[1,events.length-2])
  w.write(events.at(-1))
  let saved=false
  const finished=w.finish('stopped').then(()=>{saved=true})
  await turn()
  assert(writes.length===2 && !saved,'Finishing waits for every sample to be saved')
  writes[1].done()
  await turn()
  assert.equal(writes.length,3)
  writes[2].done()
  await finished
  assert.deepEqual(new T.Replay(w.head+writes.map(x=>x.text).join('')).records,events)
  // A failed write stops the recording and nothing is written after it.
  const failed=new T.Writer(T.header(events[0],randomUUID(),utc),1,async()=>{writes.push('failed');throw Error('Disk full')})
  failed.write(events[0])
  await turn()
  assert.throws(()=>failed.write(events[1]),/Disk full/)
  await failed.finish('interrupted')
  assert.deepEqual([writes.length,failed.error.message],[4,'Disk full'])
}

async function usb() {
  for (const bins of [256,512,1024,2048]) {
    const events=usbEvents(bins,1), {text,chunks}=await record(events), replay=new T.Replay(text)
    // Every value, time and flag comes back, whichever way a caller reads the recording.
    assert.equal(replay.records.length,events.length)
    events.forEach((e,i)=>assert.deepEqual(replay.read(i),e))
    assert.deepEqual(replay.records,events)
    assert.equal(replay.result,'stopped')
    assert.equal(replay.origin,'physical')
    // Settings are stored once. Every gap keeps a row of its own.
    const [head,...rows]=lines(text)
    assert.equal(head.version,2)
    assert.deepEqual(head.config,events[0].config)
    assert.equal(rows.length,events.length+1)
    assert(rows.every(row=>!('config' in row) && !('values' in row)))
    events.forEach((e,i)=>assert.deepEqual([rows[i].type,rows[i].seq,rows[i].t,rows[i].dt],[e.type,e.seq,e.t,e.dt]))
    // The default limit holds the 20 s hardware check, with room to double it.
    const each=(text.length-text.indexOf('\n'))/replay.duration
    assert(16*1048576/each>20,bins+' bins, '+(16*1048576/each).toFixed(1)+' s in 16 MiB')
    assert(32*1048576/each>40)
    // Hand over little and often enough that a crash costs about 0.1 s, not hundreds of calls a second.
    assert.equal(lines(chunks[0]).length,1)
    assert(chunks.length<20,chunks.length+' writes in a second')
    for (const chunk of chunks) {
      const part=lines(chunk).filter(row=>row.type!=='end')
      if (part.length) assert(part.at(-1).t-part[0].t<.12)
    }
    // A capture cut off mid-row keeps every whole row before it.
    const cut=new T.Replay(text.slice(0,text.lastIndexOf('"power"')+40))
    assert.equal(cut.result,'interrupted')
    assert.deepEqual(cut.records,events.slice(0,-1))
    const old=new T.Replay(older(replay.meta,events))
    assert.deepEqual(old.records,events)
    assert.equal(T.summary(old),T.summary(replay))
    assert.match(T.summary(replay),/ s missing/)
    assert.equal(new Set(T.compare(old,replay)).size,1)
  }

  // Written by 0.7.2 itself, from constructed packets with a drop, a lost frame and bad data.
  const file=fs.readFileSync(__dirname+'/fixtures/spectrum/usb-0.7.2.jsonl','utf8'), old=new T.Replay(file)
  const before=lines(file).slice(1,-1)
  assert.equal(old.meta.version,1)
  assert.deepEqual(old.records,before)
  assert.equal(before.length,10)
  const {text}=await record(before), replay=new T.Replay(text)
  assert.deepEqual(replay.records,before)

  // Exports and playback cannot tell the formats apart.
  const page=vm.createContext({module:{exports:{}},require:()=>S,TextEncoder,atob,btoa,esc:String,exporter:'PiNT Beacon fixture',
    labCSVLine:row=>row.map(value=>String(value??'')).join()+'\n'})
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/spectrum_trace.js','utf8'),page)
  const output=(source,kind,redact)=>{
    page.source=source
    return vm.runInContext('module.exports',page).output(new (vm.runInContext('module.exports',page).Replay)(source),kind,redact)
  }
  for (const kind of ['csv','html']) for (const redact of [true,false]) {
    const [a,b]=[older(replay.meta,before),text].map(source=>output(source,kind,redact))
    assert.equal(a,b)
    assert(a.includes('Physical USB') && a.length>1000)
  }

  // The real CSV writer quotes text a spreadsheet could take for a formula, which used to spoil the first level.
  const csvLine=vm.createContext({})
  vm.runInContext(fs.readFileSync(__dirname+'/../ui/lab_io.js','utf8'),csvLine)
  const plain=page.labCSVLine
  page.labCSVLine=csvLine.labCSVLine
  const exported=output(text,'csv',true).trim().split('\r\n').slice(1), frames=before.filter(e=>e.type==='frame')
  const levels=exported.map(row=>row.match(/\[([^\]]*)\]"?$/)?.[1]).filter(Boolean)
  assert.deepEqual(levels.map(row=>row.split(' ').map(Number)),frames.map(e=>e.values))
  assert(frames.length && exported.length===before.length)
  page.labCSVLine=plain
  assert.match(output(text,'html',true),/Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"/)

  // A printed report has a row a second. A gap that runs into the next second counts in both.
  const table=html=>[...html.matchAll(/<tr><td>(.*?)<\/tr>/gs)].map(([,row])=>row.split(/<\/td>\s*(?:<td>)?/).slice(0,-1))
  const stalled=without(usbEvents(512,3.5),1.7,2.2), third=n=>String(+n.toFixed(3))
  const printed=output((await record(stalled)).text,'html',true)
  assert(printed.includes('grouped by second') && printed.includes('Export CSV for every snapshot'))
  assert.deepEqual(table(printed).map(([interval,,,...rest])=>[interval,...rest]),[0,1,2,3].map(second=>{
    const frames=stalled.filter(e=>e.type==='frame' && Math.floor(e.t)===second), last=stalled.at(-1)
    const gaps=stalled.filter(e=>e.type==='gap').map(e=>Math.min(e.t+e.dt,second+1)-Math.max(e.t,second)).filter(s=>s>0)
    return [second+' to '+third(Math.min(second+1,last.t+last.dt)),Math.max(...frames.map(e=>Math.max(...e.values))).toFixed(2)+' dB relative',
      String(frames.length),third(gaps.reduce((a,b)=>a+b)),String(+Math.max(...gaps).toFixed(4))]
  }))
  // Settings that change part way through a second start a row. Training gaps come in tenths of a second.
  const retuned=new S.Simulator()
  retuned.change(1.5,{channel:8,gain:10,amplitude:0,faultUntil:0})
  const journal=[], w=new T.Writer(T.header(retuned,id,utc),32,row=>journal.push(row))
  for (const e of retuned.events(29.9)) w.write(e)
  await w.finish('complete')
  const training=table(output(w.head+journal.join(''),'html',false))
  assert.equal(training.length,31)
  assert.deepEqual(training.slice(0,4).map(row=>row.slice(0,3)),[['0 to 1','6 · 2437 / 20','0'],['1 to 1.5','6 · 2437 / 20','0'],
    ['1.5 to 2','8 · 2447 / 20','10'],['2 to 3','8 · 2447 / 20','10']])
  assert.deepEqual(training[21],['20 to 21','8 · 2447 / 20','10','No sample','0','1','1'])
  assert.deepEqual(training[23].slice(3).filter((_,i)=>i),['10','0','0'])

  const [a,b]=[old,replay].map(source=>{
    const analyser=new S.Analyser(), player=new S.Player(source,analyser)
    player.play()
    player.advance(1)
    return analyser
  })
  assert.deepEqual(a.history,b.history)
  assert.deepEqual([a.peak,a.average],[b.peak,b.average])
  assert.equal(b.history.filter(e=>e.type==='gap').length,5)

  // The writer refuses anything it could not give back exactly.
  const events=usbEvents(256,.01), [,frame]=events
  for (const change of [{values:frame.values.map((v,i)=>i===9?-30.2:v)},{values:frame.values.map((v,i)=>i===9?.5:v)},
    {config:{...frame.config,detector:'maximum'}},{config:{...frame.config,channel:1,centre:2412,first:2402}},{sampleIndex:402},{sampleSpan:512},
    {wireSeq:undefined},{gainMetadata:undefined},{flags:[],values:frame.values.map(()=>1)}]) {
    let written=''
    const w=new T.Writer(T.header(frame,randomUUID(),utc),1,text=>{written+=text})
    w.write(events[0])
    assert.throws(()=>w.write({...frame,...change}),undefined,Object.keys(change).join())
    // The next good row must not lean on the refused one.
    w.write(frame)
    await w.finish('stopped')
    assert.deepEqual(new T.Replay(w.head+written).records,events.slice(0,2))
  }

  // Reopening checks each row, including those that lean on an earlier one.
  const good=lines((await record(events)).text), build=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('')
  assert.equal(new T.Replay(build(good)).records.length,events.length)
  const row=(n,change)=>good.map((line,i)=>i===n?{...line,...change}:line)
  const power=good[2].power
  for (const [why,rows] of Object.entries({
    'simulated USB':row(0,{origin:'simulated',generator:{id:'reference',seed:1}}),
    'no sample rate':row(0,{config:{...good[0].config,rate:undefined}}),
    'other units':row(0,{config:{...good[0].config,units:'dBFS'}}),
    'newer version':row(0,{version:3}),
    'no power':row(2,{power:undefined}), 'power of another type':row(2,{power:7}), 'short power':row(2,{power:power.slice(4)}),
    'long power':row(2,{power:power.slice(0,-4)+'AAAAAA=='}), 'spaced power':row(2,{power:power.slice(0,-1)+' '}),
    'not base64':row(2,{power:'*'+power.slice(1)}),
    'nothing to repeat':row(2,{fftCount:undefined}), 'no flags to repeat':row(2,{flags:undefined}), 'bad count':row(4,{dropCount:-1}),
    'bad discontinuity':row(4,{discontinuity:'yes'}), 'no reason to repeat':row(1,{reason:undefined}),
    'unknown row':row(3,{type:'sample'}), 'inherited type':row(3,{type:'constructor'}),
    'other origin':row(2,{origin:'simulated'}), 'late row':row(4,{t:good[4].t+.001}), 'missing gap':good.filter((_,i)=>i!==3),
  })) assert.throws(()=>new T.Replay(build(rows)),Error,why)

  // Room for a full 32 MiB at the fastest rate, and still a ceiling.
  const gaps=count=>Array.from({length:count},(_,i)=>({type:'gap',seq:i,t:i/1000,dt:.001,...(i?{}:{flags:[],reason:'No sample'})}))
  assert.equal(new T.Replay(build([good[0],...gaps(200000)])).records.length,200000)
  assert.throws(()=>new T.Replay(build([good[0],...gaps(200001)])))
  assert.throws(()=>new T.Writer(T.header(frame,randomUUID(),utc),33,()=>{}))
  const short=await record(usbEvents(2048,2),1)
  assert.equal(short.writer.status,'limit')
  assert(short.text.length<1048576)
  assert.equal(new T.Replay(short.text).result,'limit')
  // Damaged records leave no row, so the end of a USB recording gives their number, however it ended.
  for (const [status,reason,expected] of [['limit','','3 invalid records'],['stopped','User stopped capture','User stopped capture · 3 invalid records'],
    ['interrupted','x'.repeat(200),'x'.repeat(140)+' · 3 invalid records'],['interrupted','x'.repeat(200),'x'.repeat(160)]]) {
    let written=''
    const w=new T.Writer(T.header(frame,randomUUID(),utc),1,text=>{written+=text})
    if (expected.endsWith('records')) w.note=()=>'3 invalid records'
    for (const e of events.slice(0,2)) w.write(e)
    await w.finish(status,reason)
    assert.equal(new T.Replay(w.head+written).reason,expected)
  }
  console.log('Compact USB rows, 0.7.2 recordings, exports, reports and recording lengths passed.')
}
run().then(slowSaves).then(usb).catch(e=>{console.error(e);process.exitCode=1})
