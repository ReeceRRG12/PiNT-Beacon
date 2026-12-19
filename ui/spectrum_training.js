// Only the instructor and sandbox have access to the scenario script.
const Training=(()=>{
  let mode='guided', index=0, second=false, feedback='', revealed=false, order=[]
  const hidden=()=>mode==='blind' && !revealed
  const button=(id,label,cls='',attrs='')=>btn('rf:'+id,label,'',cls,attrs)
  const choices=['Narrow peaks','Broad bursts','Overlapping edges','Hopping peaks','Quiet floor','Receiver artefacts','Several changes']
  const pick=(id,items,label)=>select(id,items.map(x=>[x,x]),'',label)
  function source(key,number) {
    if (key==='reference') {mode='guided';index=0}
    if (key==='sandbox') {mode=key;index=0}
    if (key==='guided') mode=key
    if (key==='blind') {
      mode='blind'
      order=SpectrumLessons.map((_,i)=>i)
      for (let i=order.length-1;i>0;i--) {
        const j=Math.floor(Math.random()*(i+1))
        ;[order[i],order[j]]=[order[j],order[i]]
      }
      index=order[0]
    }
    if (key==='lesson') index=mode==='blind'?order[number]:number
    if (key==='reset') index=0
    second=key==='second'?!second:false
    const scene=SpectrumLessons[index]
    revealed=false
    feedback=''
    return new Spectrum.Simulator({scene:second?{...scene,signal:scene.secondSignal,id:scene.id+'-sparse'}:scene})
  }
  function menu() {
    return `<div class="segmented">${[['guided','Guided'],['blind','Blind challenge'],['sandbox','Sandbox']].map(
      ([id,name])=>button(id,name,mode===id?'chosen':'',`aria-pressed="${mode===id}"`)).join('')}</div>`
  }
  function reveal(submit) {
    if (submit) {
      const match=$('#rf-pattern').value===SpectrumLessons[index].pattern
      const cautious=$('#rf-cause').value==='Insufficient evidence'
      const next=$('#rf-next').value.trim()
      if (!next) {$('#rf-next').focus();throw Error('Suggest a follow-up test or choose Reveal.')}
      feedback=(match?'Pattern matches. ':'Compare your observation with the debrief. ')+
        (cautious?'Good restraint. Power alone cannot establish a cause.':'Treat the suspected cause as a hypothesis.')+' Your next test was “'+next+'”.'
    }
    revealed=true
  }
  function sidebar(player) {
    const scene=player.source.scene
    const entries=SpectrumLessons.map((s,i)=>[i,mode==='blind'?'Challenge '+(i+1):(i+1)+'. '+s.name])
    const picker=select('rf-lesson',entries,mode==='blind'?order.indexOf(index):index,'Exercise')
    let body
    if (hidden()) {
      body=`<p>Inspect the trace and waterfall. Decide how much the observations can tell you.</p>
        <label>What did you observe?${pick('rf-pattern',choices,'Observed pattern')}</label>
        <label>What do you suspect?${pick('rf-cause',['Insufficient evidence','A particular transmitter','A faulty network'],'Suspected cause')}</label>
        <label>What would you check next?<textarea id="rf-next" maxlength="320"></textarea></label>
        <div class="row">${button('submit','Submit','primary')}${button('reveal','Reveal')}</div>`
    } else if (mode==='sandbox') {
      const {config,generator}=player.source
      const settings=generator.changes.findLast(e=>e.t<=player.elapsed)||config
      const levels=(key,current,values,name)=>select(key,values.map(v=>[v,v+' dB']),current,name)
      body=`<p>Change one setting, then restart to repeat the same sequence. Editing earlier in time replaces later changes.</p>
        <label>Receiver gain${levels('rf-gain',settings.gain,[-10,0,10,20,40,60],'Gain')}</label>
        <label>Source level offset${levels('rf-amplitude',settings.amplitude??0,[-30,-15,0,10,20],'Signal level')}</label>
        ${button('fault','Disconnect for 2 s')}${button('reset','Reset sandbox','text')}
        <p id="rf-changes"></p>`
    } else {
      body=`<h3>${esc(scene.objective)}</h3><p>${esc(scene.watch)}</p>
        ${scene.secondSignal?button('second',second?'Return to busy run':'Try the lighter run'):''}
        <div id="rf-cue"></div>
        <section id="rf-debrief" hidden><h3>Debrief</h3>
          ${feedback?`<p>${esc(feedback)}</p>`:''}
          <p>${esc(scene.observation)}</p><p><b>Alternative</b> · ${esc(scene.alternative)}</p>
          <p><b>Next test</b> · ${esc(scene.test)}</p><p>${esc(scene.limit)}</p></section>`
    }
    const tune=(mode==='sandbox' || (!hidden() && scene.id==='overlap'))?
      `<label>Tune to channel${select('rf-channel',Spectrum.channels.map(ch=>[ch,ch+' · '+Spectrum.frequency(ch)+' MHz']),player.analyser.current.config.channel,'Tune to channel')}</label>`:''
    return `<aside class="panel rf-lesson"><label>Exercise${picker}</label>${tune+body}
      <small>Illustrative signals only. Snapshots can miss bursts and cannot measure airtime.</small></aside>`
  }
  function update(player) {
    const t=player.elapsed, s=player.source
    if ($('#rf-cue')) {
      const [at,note]=s.scene.cues.findLast(([at])=>at<=t)||[0,'Press Play to begin.']
      $('#rf-cue').textContent=at+' s · '+note
      $('#rf-debrief').hidden=!revealed && t<s.duration
    }
    const changes=s.generator.changes.filter(e=>e.t<=t)
    if ($('#rf-changes')) $('#rf-changes').textContent=changes.length?'Last change at '+changes.at(-1).t.toFixed(1)+' s':'Default settings'
    for (const field of ['channel','gain','amplitude']) {
      const el=$('#rf-'+field)
      if (el) el.value=changes.at(-1)?.[field]??s.config[field]??0
    }
  }
  function modify(player,key,value,recording=false) {
    const s=player.source
    const t=recording?player.index/10:player.analyser.current.t
    if (t>=s.duration) return
    const prev=s.generator.changes.findLast(e=>e.t<=t)
    const options={channel:s.config.channel,gain:s.config.gain,amplitude:0,faultUntil:0,...prev}
    if (key==='fault') options.faultUntil=t+2
    else options[key]=value
    const {channel,gain,amplitude,faultUntil}=options
    s.change(t,{channel,gain,amplitude,faultUntil})
    if (!recording) player.seek(player.elapsed)
  }
  return {source,menu,sidebar,hidden,reveal,update,modify}
})()
