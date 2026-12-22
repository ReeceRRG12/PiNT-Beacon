// Offsets and durations in seconds, ascending bin centres in MHz. A gap
// occupies time but has no power. Sources never send pixels or held peaks.
const Spectrum = (()=>{
  const training='SIMULATED • TRAINING'
  const frequency=ch=>ch<=13?2407+5*ch:5000+5*ch
  const channels=[1,2,3,4,5,6,7,8,9,10,11,12,13,36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165]
  function requireValue(ok,why='Invalid spectrum measurement.') {
    if (!ok) throw Error(why)
  }
  function validateConfig(c) {
    requireValue(c && channels.includes(c.channel) && c.centre===frequency(c.channel)
      && Number.isInteger(c.bins) && c.bins>=2 && c.bins<=4096
      && [c.spacing,c.first,c.span,c.gain].every(Number.isFinite)
      && c.spacing>0 && c.span>0 && c.span<=20 && c.first>=c.centre-10.001
      && c.first+(c.bins-1)*c.spacing<=c.centre+10.001 && Math.abs(c.gain)<=150
      && ['dBFS','dB relative'].includes(c.units),'Invalid receiver settings.')
  }
  function validate(e,last) {
    requireValue(e && ['simulated','physical'].includes(e.origin) && typeof e.receiver==='string'
      && e.receiver.length>0 && e.receiver.length<=120 && Number.isSafeInteger(e.seq) && e.seq>=0
      && Number.isFinite(e.t) && e.t>=0 && Number.isFinite(e.dt) && e.dt>0 && e.t+e.dt<=86400
      && (!last || (e.receiver===last.receiver && e.origin===last.origin && e.seq>last.seq
        && e.t>last.t && Math.abs(e.t-last.t-last.dt)<1e-5)),'Invalid frame order, time or receiver. Mark missing intervals as gaps.')
    validateConfig(e.config)
    if (e.type==='gap') requireValue(!('values' in e) && typeof e.reason==='string' && e.reason.length<=160)
    else requireValue(e.type==='frame' && Array.isArray(e.values) && e.values.length===e.config.bins
      && e.values.every(v=>Number.isFinite(v) && v>=-400 && v<=200))
    requireValue(Array.isArray(e.flags) && e.flags.every(f=>typeof f==='string' && f.length<=80))
    return e
  }
  const compatible=(a,b)=>['channel','centre','first','spacing','span','bins','gain','units','profile'].every(k=>a[k]===b[k])
  const power=db=>10**(db/10)
  const level=p=>10*Math.log10(p)
  // USB levels come in half decibels. Looking up their powers is several times faster than working them out.
  const steps=Array.from({length:256},(_,i)=>power((i-255)/2))
  // A USB receiver stops listening after every snapshot, for up to 6.5 ms on the board measured. Training's
  // shortest gap is 100 ms. The latest level and the average carry on across the first, but not the second.
  const hole=.02
  class Analyser {
    // The average covers a number of frames, or of seconds.
    constructor(window=4,seconds=false) {
      this.seconds=seconds
      this.reset()
      this.setWindow(window)
    }
    reset() {
      this.current=this.peak=null
      this.history=[]
    }
    setWindow(window) {
      requireValue(window>0 && (this.seconds?window<=1:Number.isInteger(window) && window<=64))
      this.window=window
    }
    // The frames in the average, newest first. It starts again after a hole, or where data was lost or skipped.
    // Wire flag 8 only says that there are gaps. Every USB snapshot has it, so it does not count.
    get averaged() {
      const {history,window,seconds}=this, frames=[], last=history.at(-1)
      let next=last && last.t+last.dt // When the frame after this one starts, or now.
      for (let i=history.length-1;i>=0;i--) {
        const e=history[i]
        if (e.type==='gap') continue
        if (next-e.t-e.dt>=hole || frames.length && (seconds?frames[0].t-e.t:frames.length)>=window) break
        frames.push(e)
        next=e.t
        if (e.discontinuity || e.wireFlags & 6) break
      }
      return frames
    }
    // The latest frame, unless a hole follows it. The current event is nearly always a gap in a USB recording.
    get newest() {return this.averaged[0]||this.current}
    // Worked out when read, because doing it for every USB snapshot was most of the cost of a seek.
    get average() {
      const frames=this.averaged
      if (!frames.length) return null
      const total=frames[0].values.map(()=>0)
      for (const {values} of frames) for (let i=0;i<values.length;i++) total[i]+=steps[2*values[i]+255]??power(values[i])
      return total.map(sum=>level(Math.max(sum/frames.length,1e-40)))
    }
    clearPeak() {this.peak=null}
    accept(event,record) {
      const e=validate(event,this.current)
      record?.(e)
      if (this.current && !compatible(this.current.config,e.config)) this.reset()
      this.current=e
      this.history.push(e)
      const cap=Math.min(4096,Math.floor(1048576/e.config.bins))
      while (this.history.length>cap || e.t-this.history[0].t>30) this.history.shift()
      if (e.type==='frame') this.peak=this.peak?e.values.map((v,i)=>Math.max(this.peak[i],v)):e.values.slice()
    }
  }

  class Source {
    constructor(origin,receiver,capabilities) {
      this.origin=origin
      this.receiver=receiver
      this.capabilities=capabilities
      this.status='Paused'
      this.token=0
    }
    start(sink) {
      this.sink=sink
      this.status='Running'
      sink.status?.(this.status)
      return ++this.token
    }
    emit(event,token) {
      if (!this.sink || token!==this.token) return
      try {
        requireValue(event.receiver===this.receiver && event.origin===this.origin)
        this.sink.measurement(event)
      } catch (e) {
        this.sink.error?.(e)
        this.stop('Error')
        throw e
      }
    }
    stop(status='Paused') {
      this.token++
      this.status=status
      const sink=this.sink
      this.sink=null
      sink?.status?.(status)
    }
  }

  // The synthetic scene describes emitters independently of the sampling grid.
  function reference(t) {
    if (t>=5 && t<15) return [[2439.5,t<10?-40:-55,0.06]]
    if (t>=15 && t<20) return [[2434.5,-45,0.06]]
    if (t>=22 && t<27) return [[2437,-53,16]]
    return []
  }
  function sample(config,emitters,seed,seq,amplitude) {
    let state=(seed ^ Math.imul(seq+1,0x9e3779b1))>>>0
    function noise() {
      state=(Math.imul(state,1664525)+1013904223)>>>0
      return state/4294967296
    }
    let clipped=false
    const values=Array.from({length:config.bins},(_,i)=>{
      const f=config.first+i*config.spacing
      let sum=power(-90+Math.sin(seq/23)*.5+3*(noise()-.5))
      for (const [centre,db,width] of emitters) {
        const x=Math.abs(2*(f-centre)/width)
        if (x>1.7) continue
        const envelope=width<1?9*x*x:3*x**10+noise()*2
        sum+=power(db+amplitude-envelope)
      }
      const db=level(sum)+config.gain
      if (db>=0) clipped=true
      return Math.min(0,Math.round(db*100)/100)
    })
    return {values,flags:clipped?['Clipped']:[]}
  }
  const referenceScene={id:'reference',name:'Reference signal',duration:30,seed:42,channel:6,
    signal:reference,gap:t=>t>=20 && t<22?'No sample':''}
  class Simulator extends Source {
    constructor({scene=referenceScene,seed=scene.seed,bins=256,channel=scene.channel,amplitude=0,gain=0}={}) {
      super('simulated','virtual-01',{seek:true,channels,bins:[128,256,512],cadence:10})
      requireValue(this.capabilities.bins.includes(bins) && Number.isInteger(seed) && seed>=0 && seed<=4294967295
        && Number.isInteger(scene.duration) && scene.duration>0 && scene.duration<=600
        && Number.isFinite(amplitude) && Math.abs(amplitude)<=60,'Invalid simulator parameters.')
      Object.assign(this,{scene,seed,amplitude,duration:scene.duration})
      const centre=frequency(channel)
      this.config={channel,centre,first:centre-10,spacing:20/bins,bins,span:20,units:'dBFS',gain}
      validateConfig(this.config)
      this.generator={id:scene.id,version:1,seed,amplitude,changes:[]}
    }
    change(t,settings) {
      requireValue(Number.isFinite(t) && t>=0 && t<this.duration)
      const centre=frequency(settings.channel)
      const config={...this.config,...settings,centre,first:centre-10}
      requireValue(Number.isFinite(settings.amplitude) && Math.abs(settings.amplitude)<=60
        && Number.isFinite(settings.faultUntil))
      validateConfig(config)
      this.generator.changes=this.generator.changes.filter(e=>e.t<t)
      this.generator.changes.push({origin:this.origin,t,...settings})
    }
    read(seq) {
      if (seq>=this.duration*10) return null
      const t=seq/10, dt=.1
      const {origin,receiver,scene}=this
      let config=this.config, amplitude=this.amplitude, fault=0
      for (const change of this.generator.changes) {
        if (change.t>t) break
        const {channel,gain}=change
        const centre=frequency(channel)
        config={...config,gain,channel,centre,first:centre-10}
        amplitude=change.amplitude
        fault=change.faultUntil
      }
      if (scene.gain) config={...config,gain:config.gain+scene.gain(t)}

      const base={origin,receiver,seq,t,dt,config}
      const change=this.generator.changes.find(e=>e.t===t)
      if (change) base.change=change
      const reason=t<fault?'Injected disconnect':scene.gap?.(t)
      if (reason) return {...base,type:'gap',flags:[],reason}
      return {...base,type:'frame',...sample(config,scene.signal(t,this.seed),this.seed,seq,amplitude)}
    }
    events(seconds) {
      requireValue(Number.isFinite(seconds) && seconds>=0 && seconds<=this.duration)
      return Array.from({length:Math.min(this.duration*10,Math.floor(seconds*10)+1)},(_,i)=>this.read(i))
    }
  }

  // The caller supplies monotonic deltas. A delayed paint can consume many
  // observations. Seeking reconstructs state only up to the destination.
  class Player {
    constructor(source,analyser,record=()=>{}) {
      this.source=source
      this.analyser=analyser
      this.speed=1
      this.loop=false
      this.playing=false
      this.sink={measurement:e=>analyser.accept(e,record)}
      this.seek(0)
    }
    play() {
      if (this.elapsed>=this.source.duration) this.seek(0)
      this.playing=true
      this.token=this.source.start(this.sink)
    }
    pause() {this.playing=false;this.source.stop()}
    seek(t) {
      requireValue(Number.isFinite(t) && t>=0 && t<=this.source.duration,'Time outside this recording.')
      this.analyser.reset()
      this.index=0
      this.token=this.source.start(this.sink)
      this.move(t)
      if (!this.playing) this.source.stop()
    }
    step() {
      this.pause()
      const next=this.source.read(this.index)
      this.token=this.source.start(this.sink)
      this.move(next?next.t:this.source.duration)
      this.source.stop()
    }
    move(t) {
      while (true) {
        const e=this.source.read(this.index)
        if (!e || e.t>t+1e-8) break
        this.source.emit(e,this.token)
        this.index++
      }
      this.elapsed=t
    }
    advance(delta) {
      if (!this.playing) return
      requireValue(Number.isFinite(delta) && delta>=0 && this.speed>=.25 && this.speed<=4)
      const end=this.source.duration, t=Math.round((this.elapsed+delta*this.speed)*1e9)/1e9
      if (t>=end && this.loop) return this.seek(t%end)
      this.move(Math.min(t,end))
      if (t>=end) {this.playing=false;this.source.stop('Complete')}
    }
  }
  return {Simulator,Source,Analyser,Player,referenceScene,validate,validateConfig,requireValue,compatible,channels,frequency,training}
})()
if (typeof module!=='undefined') module.exports=Spectrum
