// A single player and plot. The survey document and its measurement settings
// are deliberately kept outside the training session.
const RF=(()=>{
  let view, player, source, model, timer, last
  // Training averages a number of frames. USB snapshots come hundreds of times a second, so theirs covers a time.
  const physical=()=>source?.origin==='physical'
  const display=()=>({...(physical()?{floor:-128,range:128,average:.5}:{floor:-100,range:80,average:4}),overlay:true})
  const analyser=()=>new Spectrum.Analyser(view.average,physical())
  const files=SpectrumFiles
  const usb=SpectrumUSB
  let lab=null, replay=false, hardware=false, answer
  const live=()=>hardware && !replay
  const blind=()=>!hardware && !lab && !replay && Training.hidden()
  const label=()=>source.origin==='simulated'?Spectrum.training+(replay?' · Recorded':''):(replay?'Recorded · Physical USB':'Physical USB · Experimental')
  const button=(key,label,cls='',attrs='')=>btn('rf:'+key,label,'',cls,attrs)
  function enter() {
    if (!player) selectSource(Training.source('reference'))
  }
  function selectSource(next,timeline=null) {
    pause()
    hardware=false
    const fresh=next.origin!==source?.origin
    source=next
    if (fresh) view=display()
    replay=next instanceof SpectrumTrace.Replay
    lab=replay?source.meta.lab:timeline
    model=analyser()
    const speed=player?.speed||1
    player=new Spectrum.Player(source,model,files.record)
    player.speed=speed
  }
  function pause() {
    clearInterval(timer)
    timer=null
    player?.pause()
  }
  // Another workspace must not inherit this one's recording, readings or links.
  function reset() {
    pause()
    SpectrumPlot.dispose()
    player=source=model=lab=null
    replay=hardware=false
  }
  function wlan(band,condition,retuned) {
    const data=SpectrumLab.create(band,condition,retuned)
    selectSource(new Spectrum.Simulator({scene:data.scene}),data.lab)
    render()
  }
  async function exclusive(fn) {
    if (files.locked) return
    files.locked=true
    try {await fn()} finally {files.locked=false}
  }
  // The question below is out of date once the recording has ended.
  function ended() {
    if (dlg.querySelector('[data-action="rf:stay"]')) dlg.close()
    render()
  }
  async function stopRecording(status) {
    pause()
    try {await files.finish(status)} finally {ended()}
  }
  // confirm() would stop the page reading the receiver, whose queue holds about 5 s.
  function askToStop() {
    modal('Recording in progress','<p>Leaving Spectrum stops the recording and saves it in History.</p>',
      button('stay','Keep recording')+button('go','Stop and leave','primary'))
    return new Promise(done=>{
      answer=done
      dlg.addEventListener('close',()=>done(false),{once:true})
    })
  }
  async function leave() {
    if (files.locked) return false
    if (files.active()) {
      if (!await askToStop()) return false
      while (files.locked) await wait(50) // It can end by itself while the question is open.
      if (files.active()) await exclusive(live()?stopUSB:()=>stopRecording('stopped'))
    }
    if (usb.connected) await usb.disconnect()
    if (hardware) {hardware=false;player=null;source=null}
    pause()
    SpectrumPlot.dispose()
    return true
  }
  function tick() {
    const now=performance.now()
    try {
      player.advance((now-last)/1000)
      last=now
      if (!player.playing) {clearInterval(timer);timer=null}
      const result=files.update()
      if (files.active() && (!player.playing || result))
        return exclusive(()=>stopRecording(result||'complete')).catch(failure)
      paint()
    } catch(e) {
      pause()
      if (files.active()) exclusive(()=>stopRecording('interrupted')).catch(failure)
      failure(e)
    }
  }
  async function stopUSB() {
    if (!usb.active) return
    try {await usb.stop()} finally {ended()}
  }
  async function hardwareAction(key) {
    return exclusive(async()=>{
      switch(key) {
        case 'usb':
          pause()
          SpectrumPlot.dispose()
          hardware=true
          player=source=null
          lab=null
          replay=false
          return usb.setup()
        case 'usbList': return usb.list()
        case 'usbConnect': return usb.connect()
        case 'usbDisconnect': await usb.disconnect();return usb.setup()
        case 'usbStart': {
          const next=await usb.start()
          source=next.source
          lab=next.lab
          view=display()
          model=analyser()
          player={source,analyser:model,get elapsed(){return source.duration},pause(){}}
          render()
          usb.read(model,paint,()=>exclusive(stopUSB).catch(failure))
          return
        }
      }
    })
  }
  // USB snapshots outnumber what the analyser keeps, so show a recording from its own events.
  // Training is slow enough to keep, and its exercises hide what has not played yet.
  function whole() {return replay && physical() && source.fixed}
  function controls() {
    if (live()) return `<div class="row rf-transport"><strong id="rf-time"></strong><span id="rf-status"></span>
      ${button('clear','Clear peak hold')}</div>`
    return `<div class="row rf-transport">
      ${button('play','Play','primary')}${button('restart','Restart')}${button('step','Step','','title="Step one frame"')}
      ${select('rf-speed',[.25,.5,1,2,4].map(n=>[n,n+'×']),player.speed,'Playback speed')}
      <label class="check"><input id="rf-loop" type="checkbox" ${player.loop?'checked':''}>Loop</label>
      <strong id="rf-time"></strong><span id="rf-status"></span>
      ${button('clear','Clear peak hold','','title="Clear the highest observed level in each bin"')}
    </div><input aria-label="Seek in seconds" id="rf-seek" type="range" min="0" max="${source.duration}" step="0.1" value="${player.elapsed}">`
  }
  function settings() {
    const averages=physical()?[.1,.5,1].map(n=>[n,n+' s']):[1,2,4,8,16,32].map(n=>[n,n+' frames'])
    return `<details class="rf-settings"><summary>Display settings</summary>
      <div class="row">
      <label>Floor (dB)<input type="number" min="-180" max="0" id="rf-floor" value="${view.floor}"></label>
      <label>Range (dB)<input type="number" min="10" max="180" id="rf-range" value="${view.range}"></label>
      <label>Average${select('rf-average',averages,view.average,'Average power')}</label>
      <label class="check"><input id="rf-overlay" type="checkbox" ${view.overlay?'checked':''}>Channel overlay</label>
      ${button('display','Reset display')}${files.limits()}</div></details>`
  }
  function render() {
    if (hardware && !source) return usb.setup()
    const target=document.activeElement||document.body
    SpectrumPlot.dispose()
    $('#rf-origin').textContent=label()
    const title=live()?'USB snapshots':replay?'Recorded spectrum':blind()?'Blind challenge':source.scene.name
    const menu=live()||replay||lab?button('reference','Training'):Training.menu()+button('reference',blind()?'Developer test':'Reference signal')
    const side=(live()?usb.sidebar(source):replay?files.replaySide(source):lab?'':Training.sidebar(player))+
      (lab?SpectrumLab.sidebar(lab,replay):'')
    $('#page').innerHTML=`<div class="rf${whole()?' rf-whole':live()?' rf-live':''}">
      ${heading('Spectrum',live()?'Experimental · ESP32-C5':replay?'Recorded · '+esc(source.receiver):'Training · Simulated receiver · No equipment required',menu+button('wlan','WLAN-001')+(liveTools()?button('usb','USB receiver'):''))}
      <div class="rf-grid"><section class="panel"><div class="rf-head split"><h2>${esc(title)}</h2>
      <span id="rf-tuning" title="dBFS measures power relative to digital full scale. It is uncalibrated."></span></div>
      ${controls()}${SpectrumPlot.html()}${live() && !usb.active?'<div class="row rf-files">'+button('recent','Replay last')+button('save','Save copy')+button('history','History')+'</div>':files.toolbar(source,replay,blind())}${settings()}</section><div class="rf-sides">${side}</div></div></div>`
    if (files.active()) {
      for (const el of $$('.rf .heading button,#rf-seek,#rf-lesson,#rf-loop,#rf-band,#rf-condition,#rf-retuned,[data-action="rf:restart"],[data-action="rf:reset"],[data-action="rf:second"],#rf-limit,#rf-retain')) el.disabled=true
    }
    SpectrumPlot.mount((t,event)=>{
      if (lab) SpectrumLab.update(lab,t,event)
    },seek)
    const focus=target.id?document.getElementById(target.id):target.dataset.action?$('[data-action="'+target.dataset.action+'"]'):null
    ;(focus||$('[data-action="rf:play"]')||$('#rf-plot')).focus({preventScroll:true})
    paint()
  }
  function paint() {
    if (page!=='spectrum' || !source) return
    const {current,newest}=model, c=current?.config||source.config, t=player.elapsed
    if (physical()) $('#rf-tuning').title='Power relative to the quantiser ceiling. The actual usable passband is unverified.'
    $('#rf-tuning').textContent=`${c.channel<=13?'2.4':'5'} GHz · Ch ${c.channel} · ${c.centre} MHz · ${c.span} MHz span · ${c.units}`
    $('#rf-time').textContent=t.toFixed(1)+(live()?'':' / '+(+source.duration.toFixed(4)))+' s'
    $('#rf-status').textContent=[source.status,newest?.reason,...(newest?.flags||[]),
      physical()?(c.gain===-1?'AGC':'Gain index '+c.gain):c.gain?c.gain+' dB gain':''].filter(Boolean).join(' · ')
    if (live()) {
      if ($('#usb-errors')) $('#usb-errors').textContent=source.invalid+' invalid records'
    } else $('#rf-seek').value=t
    if (lab) SpectrumLab.update(lab,t,newest)
    else if (replay) $('#rf-recorded-cue').textContent=source.meta.annotations.findLast(a=>a.t<=t)?.text||''
    else if (!live()) Training.update(player)
    if (!live()) {
      // Set only when it changes. WebKit loses a click if the text under it is replaced before the button is released.
      const play=$('[data-action="rf:play"]'), text=player.playing?'Pause':'Play'
      if (play.textContent!==text) play.textContent=text
    }
    SpectrumPlot.draw(model,{...view,label:label(),config:c,elapsed:t,whole:whole()?source:null,snapshots:physical()})
  }
  function seek(t) {
    pause()
    player.seek(t)
    paint()
  }
  // Saving a copy or reading History leaves a connected receiver and its typed details alone.
  async function release() {
    if (!hardware || !usb.connected || usb.active) return
    try {await usb.disconnect()} finally {usb.setup()}
  }
  async function action(key) {
    if (key==='stay' || key==='go') {
      answer?.(key==='go')
      return dlg.close()
    }
    if (files.locked) return
    if (files.active() && !['stop','play','step','clear','display','fault'].includes(key))
      return toast('Stop recording first. The session will stay in History.')
    if (key.startsWith('usb')) return liveTools()?hardwareAction(key):undefined
    if (key==='reference') await release()
    switch(key) {
      case 'wlan': return wlan()
      case 'flow':
        if (live() || !lab || lab.origin!=='simulated' || !await leave()) return
        page='lab'
        return flowAction('flowTraining')
      case 'record':
        if (replay || blind()) return
        pause()
        return exclusive(async()=>{
          await files.begin(source,lab)
          player.loop=false
          player.seek(0)
          render()
          player.play()
          last=performance.now()
          timer=setInterval(tick,80)
          paint()
        })
      case 'stop': return exclusive(live()?stopUSB:()=>stopRecording('stopped'))
      case 'play':
        if (player.playing) pause()
        else {player.play();last=performance.now();timer=setInterval(tick,80)}
        break
      case 'restart': pause();player.seek(0);break
      case 'guided': case 'blind': case 'sandbox': case 'reference': case 'second': case 'reset':
        if (key==='reset' || key==='reference') view=display()
        selectSource(Training.source(key))
        return render()
      case 'reveal': case 'submit': Training.reveal(key==='submit');return render()
      case 'step':
        pause()
        player.step()
        if (files.active() && player.elapsed>=source.duration) return exclusive(()=>stopRecording('complete'))
        break
      case 'fault': Training.modify(player,key,0,files.active());break
      case 'display': view=display();model.setWindow(view.average);return render()
      case 'clear': model.clearPeak();break
      default:
        if (!desktop || blind()) return
        pause()
        paint()
        return exclusive(async()=>{
          const next=await files.action(key,source)
          if (!next) return
          await release()
          selectSource(next)
          render()
        })
    }
    paint()
  }
  document.addEventListener('input',e=>{
    if (page==='spectrum' && e.target.id==='rf-seek') seek(+e.target.value)
  })
  document.addEventListener('change',e=>{
    if (page!=='spectrum') return
    const el=e.target, key=el.id.slice(3)
    if (files.locked) return
    if (['rf-band','rf-condition','rf-retuned'].includes(el.id))
      return wlan($('#rf-band').value,+$('#rf-condition').value,$('#rf-retuned').checked)
    if (el.id==='rf-speed') {if (player.playing) tick();player.speed=+el.value}
    if (el.id==='rf-loop') player.loop=el.checked
    if (el.id==='rf-lesson') {selectSource(Training.source('lesson',+el.value));return render()}
    if (['rf-channel','rf-gain','rf-amplitude'].includes(el.id)) {Training.modify(player,key,+el.value,files.active());return paint()}
    if (!el.id.startsWith('rf-') || !Object.hasOwn(view,key)) return
    if (!el.reportValidity() || !el.value) {el.value=view[key];return}
    view[key]=key==='overlay'?el.checked:+el.value
    if (key==='average') model.setWindow(view.average)
    paint()
  })
  return {enter,leave,reset,render,action,paint,get player(){return player}}
})()
