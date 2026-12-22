// Only this explicit hardware flow can enumerate or open a serial receiver.
const SpectrumUSB=(()=>{
  let device, running, session
  const button=(id,label,cls='',attrs='')=>btn('rf:'+id,label,'',cls,attrs)
  const warning='Experimental · Uncalibrated 20 MS/s snapshots. The usable passband is unverified. Check edges and DC suppression at the centre. A batch can include gaps of unknown position.'
  class Live extends Spectrum.Source {
    constructor(identity,config) {
      super('physical',identity.receiver,{seek:false,profiles:identity.profiles})
      this.config=config
      this.firmware=identity.firmware
      this.duration=0
      this.invalid=0
    }
  }
  function setup() {
    const e=labExperiment()
    const slots=e && !e.simulated && !isDemo() && saved && !dirty?e.schedule:[]
    let config=''
    if (device) {
      const [low,high,step]=device.gains
      const gains=[[-1,'Hardware AGC']]
      for (let i=low;i<=high;i+=step) gains.push([i,'Manual index '+i])
      config=`<p>${esc(device.firmware)} · USB · 20 MS/s · ${device.bandwidth?'20 MHz analogue setting':'Analogue setting unavailable'}</p>
        <div class="lab-grid">
        <label>Channel${select('usb-channel',Spectrum.channels.map(c=>[c,c+' · '+Spectrum.frequency(c)+' MHz']),6,'Fixed channel')}</label>
        <label>FFT${select('usb-bins',device.profiles.map(p=>[p.bins,p.bins+' bins']),256,'FFT bins')}</label>
        <label>Gain${select('usb-gain',gains,-1,'Receiver gain')}</label>
        <label>Location<input id="usb-location" maxlength="100"></label>
        <label>Antenna<input id="usb-antenna" maxlength="100"></label></div>
        ${slots.length?`<label>Time a run in ${esc(e.name)}${select('usb-slot',[['','No linked run'],...slots.map((slot,i)=>
          [i,'Round '+slot.round+' · '+e.scenarios.find(s=>s.id===slot.scenarioId).name])],'','Lab slot')}</label>`:''}
        <p>Start saves a local recording until Stop or the recording limit. Select a saved live Lab plan before entering Spectrum to time a run. Supply any traffic separately.</p>
        ${button('usbDisconnect','Disconnect')}${button('usbStart','Start and record','primary')}`
    } else {
      config=`<p>Select only a XIAO ESP32-C5 running ESPARGOS ESP-SDR burst firmware. Opening a port may reset the board. Other Espressif devices share this USB ID.</p>
        ${button('usbList','List USB ports')}<div id="usb-ports"></div>`
    }
    $('#rf-origin').textContent='USB · Experimental'
    $('#page').innerHTML=`<div class="rf">${heading('Spectrum','USB receiver · ESP32-C5',button('reference','Training')+button('history','History')+button('open','Open'))}
      <section class="panel lab-card lab-welcome"><h2>Receive only</h2><p>${warning}</p>${config}</section></div>`
    $('[data-action="rf:usbList"]')?.focus()
  }
  async function list() {
    const rows=await api().usb_ports()
    $('#usb-ports').innerHTML=rows.length?`<label>USB port${select('usb-port',[['','Select your receiver'],...rows.map(row=>[row.key,row.label])],'','Receiver')}</label>
      ${button('usbConnect','Connect and identify','primary')}`:'<p>No matching receiver. Check the USB-C data cable and permissions, then list ports again.</p>'
  }
  async function connect() {
    const key=$('#usb-port').value
    if (!key) throw Error('Select the port for your own receiver.')
    device=await api().usb_connect(key)
    setup()
  }
  async function disconnect() {
    if (!device) return
    const previous=device
    device=null
    await api().usb_stop(previous.ticket)
  }
  async function start() {
    const channel=+$('#usb-channel').value
    const details={firmware:device.firmware,antenna:$('#usb-antenna').value,location:$('#usb-location').value,
      bandwidth:device.bandwidth,reference:'dB relative to code 255. Step 0.5 dB.'}
    const slot=$('#usb-slot')?.value, e=labExperiment()
    if (slot && (channel<=13?'2.4':'5')!==e.band) throw Error('Match the selected Lab band first.')
    const run=slot?labAttempt(e,e.schedule[+slot]):null
    const origin=performance.now()
    const startedAt=clock()
    const ticket=device.ticket
    try {
      const config=await api().usb_start(ticket,channel,+$('#usb-bins').value,+$('#usb-gain').value)
      const source=new Live(device,config)
      // Bracket the firmware start with the host call. The first valid frame's
      // sample index is retained separately in case initial packets were lost.
      const uncertainty=(performance.now()-origin)/1000
      let lab=null
      if (run) {
        run.startedAt=startedAt
        const planned=labCopy(run)
        labAdvance(planned,planned.config.warmup+planned.config.duration)
        planned.status='completed'
        lab=SpectrumLab.bind(planned,'physical',{offset:uncertainty/2,uncertainty})
        e.runs.push(run)
        labSelectRun(run)
        await changed()
        if (dirty) throw Error('Could not save the pending Lab attempt.')
      }
      await SpectrumFiles.begin(source,lab,{...details,startedAt,uncertainty})
      session={source,ticket,run,origin}
      return {source,lab}
    } catch(err) {
      if (run && e.runs.includes(run)) {run.status='interrupted';await changed()}
      await disconnect().catch(()=>{})
      setup()
      throw err
    }
  }
  function read(model,refresh,finish) {
    const current=session, s=current.source
    current.token=s.start({measurement:e=>model.accept(e,SpectrumFiles.record)})
    let lastPaint=0
    async function poll() {
      if (current!==session || current.stopping) return
      try {
        running=api().usb_read(current.ticket)
        const batch=await running
        if (current!==session) return
        consume(current,batch)
        if (current.stopping) return
        const now=performance.now()
        if (now-lastPaint>=90) {refresh();lastPaint=now}
        if (batch.error || batch.ended || SpectrumFiles.update()) return finish()
        poll() // usb_read sets the pace. Windows runs a minimised page's timers about once a second.
      } catch(e) {current.error=e.message;finish()}
    }
    poll()
  }
  function consume(current,batch) {
    const source=current.source
    current.error=batch.error||current.error
    source.invalid=batch.invalid
    for (const {power,...e} of batch.events) {
      if (e.type==='frame') e.values=SpectrumTrace.levels(power)
      source.emit(e,current.token)
      source.duration=e.t+e.dt
    }
  }
  async function stop() {
    const current=session
    current.stopping=true
    current.stopTime=(performance.now()-current.origin)/1000
    try {
      await running?.catch(()=>{})
      consume(current,await api().usb_stop(current.ticket))
    } catch(e) {current.error=e.message}
    device=session=running=null
    const {source,run}=current
    source.stop(current.error?'Interrupted':'Stopped')
    if (run) {
      labAdvance(run,current.stopTime,true)
      run.status=current.error?'interrupted':run.elapsed?'completed':'cancelled'
      await changed()
    }
    await SpectrumFiles.finish(current.error?'interrupted':'stopped',current.error||'User stopped capture')
    if (current.error) throw Error(current.error)
  }
  function sidebar(source) {
    return `<aside class="panel rf-lesson"><h2>USB receiver</h2><p>${esc(source.receiver)}</p><p>${esc(source.firmware)}</p>
      <p>${warning}</p><p>0 dB relative is the quantiser ceiling. Gain metadata is a PHY index.</p>
      <p id="usb-errors"></p></aside>`
  }
  return {setup,list,connect,disconnect,start,read,stop,sidebar,get active(){return !!session},get connected(){return !!device}}
})()
