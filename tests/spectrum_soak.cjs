// One virtual hour, with explicit GC only between passes to sample retained heap.
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const S=require('../ui/spectrum.js'), T=require('../ui/spectrum_trace.js')
async function main() {
  const source=new S.Simulator()
  let text=''
  const w=new T.Writer(T.header(source,randomUUID(),new Date().toISOString()),1,chunk=>{text+=chunk})
  for (const e of source.events(30)) w.write(e)
  await w.finish('complete')
  const replay=new T.Replay(w.head+text)
  function repeat(n) {
    for (let i=0;i<n;i++) {
      const a=new S.Analyser(), p=new S.Player(replay,a)
      p.play()
      for (const step of [.3,5,6,9,1,4,4.7]) p.advance(step)
      assert.equal(p.elapsed,30)
      assert.equal(a.history.filter(e=>e.type==='gap').length,20)
      assert.equal(a.peak[96],-45)
      assert(!replay.sink)
      p.pause()
      p.advance(3600)
      assert(!p.playing)
    }
  }
  repeat(8)
  global.gc?.()
  const heap=process.memoryUsage().heapUsed, start=performance.now()
  repeat(120)
  global.gc?.()
  const delta=process.memoryUsage().heapUsed-heap
  console.log('120 complete passes, 36000 events, '+Math.round(performance.now()-start)+' ms'+
    (global.gc?', retained heap change '+delta+' bytes':' (add --expose-gc for retained heap)'))
}
main().catch(e=>{console.error(e);process.exitCode=1})
