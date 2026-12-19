const assert=require('node:assert/strict')
const S=require('../ui/spectrum.js'), T=require('../ui/spectrum_trace.js')
const {randomUUID}=require('node:crypto')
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
    text.replace('"duration":30','"duration":31'),text.slice(0,130)+'xx\n',' '.repeat(16*1048576+1)])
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
run().catch(e=>{console.error(e);process.exitCode=1})
