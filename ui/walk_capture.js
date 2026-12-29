// A session exists only in memory. An open-ended segment in a file is a
// checkpoint for review, never a request to start polling the laptop.
class WalkCapture {
  constructor({plan,simulated,walks,bytes,ready,read,update}) {
    this.walk={version:1,plan_id:plan,simulated,segments:[]}
    this.counts=WalkModel.counts(walks)
    this.limit=WalkModel.limits
    // Allow for end stamps, separators and Python number formatting. Charge
    // each new record once, without serialising the plan on each sample.
    this.space=96*1024*1024-bytes-512*1024-this.size(this.walk)
    if (this.space<65536 || this.full())
      throw Error('Too little space for a walk. Save this survey and start a new one.')
    this.ready=ready
    this.read=read
    this.update=update
    this.state='armed'
    this.pending=false
    this.elapsed=0
    this.samples=0
    this.next=0
  }
  get part() {return this.walk.segments.at(-1)}
  get running() {return this.state==='recording' || this.state==='final'}
  size(row) {return new Blob([JSON.stringify(row)]).size+128}
  full() {
    return this.space<32768 || this.elapsed>=this.limit.ms ||
      Object.keys(this.counts).some(k=>this.counts[k]>=this.limit[k])
  }
  stamp() {return {ms:this.elapsed,time:new Date(this.wall).toISOString()}}
  // Check on user input and completion as well as the heartbeat. Some
  // monotonic clocks stop during sleep, others include the time asleep.
  advance() {
    if (this.state==='done') return false
    const now=performance.now(),wall=Date.now()
    if (this.origin===undefined) {
      this.origin=this.last=now
      this.wall=wall
    }
    const delta=now-this.last
    const interrupted=delta>WalkModel.gapMs || Math.abs(wall-this.wall-delta)>1500
    if (now-this.origin>this.limit.ms) {
      this.stop('limit')
      return false
    }
    this.elapsed=Math.round(now-this.origin)
    this.last=now
    this.wall=wall
    if (interrupted && this.running) {
      this.pause('gap')
      return false
    }
    return true
  }
  record(row,key) {
    this.space-=this.size(row)
    this.counts[key]++
    if (this.full()) this.stop('limit')
    else this.update('evidence')
  }
  tap(x,y) {
    if (this.state==='paused' || !this.advance()) return
    const at=this.stamp(),tap={...at,x,y}
    if (!this.running) {
      const part={start:at,taps:[tap],readings:[],dropouts:[]}
      this.walk.segments.push(part)
      this.state='recording'
      this.next=this.elapsed
      this.counts.marks++
      this.record(part,'segments')
      if (this.running) this.tick()
    } else {
      this.part.taps.push(tap)
      this.record(tap,'marks')
      if (this.state==='final') this.stop()
    }
  }
  undo() {
    if (!this.running || !this.advance() || !this.part.taps.length) return
    this.part.taps.pop()
    this.counts.marks--
    this.update('evidence')
  }
  dropout() {
    if (!this.running || !this.advance()) return
    const mark=this.stamp()
    this.part.dropouts.push(mark)
    this.record(mark,'marks')
  }
  pause(reason='pause') {
    if (!this.running || (reason==='pause' && !this.advance())) return
    this.part.end={...this.stamp(),reason}
    this.state='paused'
    this.update('pause')
  }
  resume() {
    if (this.state==='paused' && this.advance()) {
      this.state='resuming'
      this.update('state')
    }
  }
  finish() {
    if (this.running) {
      if (!this.advance()) return
      this.state='final'
      this.update('state')
    } else if (this.state!=='done') {
      if (this.part && !this.advance()) return
      this.stop()
    }
  }
  stop(reason='finished') {
    if (this.state==='done') return
    if (this.part) {
      const end={...this.stamp(),reason}
      if (!this.part.end) this.part.end=end
      this.walk.finish=end
    }
    this.state='done'
    this.update('done')
  }
  tick() {
    if (!this.part || !this.advance()) return
    if (this.running && !this.pending && this.elapsed>=this.next && this.ready()) this.sample()
    this.update('clock')
  }
  async sample() {
    const part=this.part,requested=this.elapsed
    this.pending=true
    this.next=requested+1000
    let radio
    try {radio=await this.read()}
    catch (e) {radio={status:'unavailable',message:String(e.message||e).slice(0,2048)}}
    finally {this.pending=false}
    // The bridge cannot cancel an OS query. Keep the lock until it returns,
    // then discard replies from a paused, replaced or finished segment.
    if (!this.running || part!==this.part || !this.advance()) return
    if (!WalkModel.validRadio(radio)) radio={status:'unavailable',message:'Invalid radio response.'}
    const row={...this.stamp(),read_ms:this.elapsed-requested,radio}
    if (this.size(row)>this.space) return this.stop('limit')
    part.readings.push(row)
    this.samples++
    this.record(row,'readings')
  }
}
