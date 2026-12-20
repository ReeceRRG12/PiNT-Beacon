// Synthetic client observations on the same virtual clock as SpectrumLab.
// No controller, permissions, scanning, receiver or engine is involved.
function flowFourStations(e) {
  for (const [i,ap] of e.aps.entries()) {
    const group=e.clients.filter(c=>c.apId===ap.id)
    if (group.length===1) e.clients.push({...group[0],id:labId(),name:(i?'B':'A')+'2'})
  }
}
function flowTraining() {
  const e=labNew('standard','5',true)
  flowFourStations(e)
  Object.assign(e,{name:'WLAN-001 · Four stations with Flow',simulated:true,repetitions:4,
    warmup:4,duration:24,wiredMbps:1000,headroom:'SIMULATED wired baseline · 900 Mbps'})
  e.schedule=labSchedule(e)
  e.aps.forEach((ap,i)=>Object.assign(ap,{power:'15 dBm',bssid:'02:00:00:00:00:0'+(i+1)}))
  const labels=['Aligned · shared','Aligned · separate','Association changed','One station missing','Clock unverified']
  const endpoints=e.clients.map(()=>labId()),profile=labId()
  for (const [index,label] of labels.entries()) {
    const separate=index===1,s=e.scenarios[separate?5:4]
    const slot=e.schedule.find(x=>x.scenarioId===s.id&&x.round===Math.max(1,index))
    const run=flowAttempt(e,slot),f=run.flow
    const utc=t=>new Date(Date.UTC(2026,0,1,10,index,0)+Math.round(1000*t)).toISOString()
    Object.assign(run,{startedAt:utc(0),start:utc(4),end:utc(28),elapsed:24,status:'recorded',external:false})
    run.notes=[[4,'Traffic begins'],[16,index===2?'A1 changes association. Inspect the link trace.':'RTT spike. Check receiver rates and RF snapshots.'],
      [19,'Gap in simulated spectrum'],[28,'Traffic ends']].map(([t,text])=>({time:utc(t),text}))
    Object.assign(f,{training:true,annotation:label})
    const group=labId()
    e.clients.forEach((client,i)=>{
      if (index===3 && i===3) return
      const uncertain=index===4 && i===3,rate=separate?50:[40,45,40,45][i]
      const ap=e.aps.find(a=>a.id===client.apId)
      const link=[],intervals=[],samples=[]
      const metric={direction:'download',role:'receiver',repetition:1}
      for (let t=0;t<28;t++) {
        const bssid=index===2&&i===0&&t>=16?e.aps[1].bssid:ap.bssid
        link.push({time:t,bssid,rssi:-48-3*i-(t===16?9:0),noise:-94+i})
        samples.push({time:t,phase:t<4?'warm-up':'measured',status:'ok',rtt_ms:t===16?91+i:6+i+t%5})
        if (t<4) continue
        // The adjacent recovery sample preserves the fixture's mean rate.
        const mbps=rate+(t===16?-20:t===17?20:0)
        intervals.push({...metric,seconds:1,start:t,end:t+1,omitted:false,bytes:mbps*125000,mbps,
          start_utc:utc(t),end_utc:utc(t+1)})
      }
      const record={schema:'network.run/1',id:labId(),experiment_id:e.id,group_id:group,endpoint_id:endpoints[i],
        profile_revision:profile,source:'simulated',role:'client',engine:'SIMULATED',outcome:'completed',
        label:ap.name,profile:'SIMULATED TCP',beacon_code:f.code,started:utc(0),ended:utc(28),elapsed:28,
        clock:uncertain?{method:'unknown',samples:0,offset_ms:null,uncertainty_ms:null}:
          {method:'simulated',samples:5,offset_ms:0,uncertainty_ms:0},
        units:{rate:'Mbps',time:'s',rtt:'ms',transfer:'bytes'},
        config:{host:'192.0.2.10',port:5201+i,bind:'',duration:24,rate:0,direction:'download',protocol:'TCP',
          warmup:4,idle:0,recovery:0,interval:1,streams:1,repetitions:1,cooldown:1,payload:1200,dscp:-1,
          timeout:5,probe:'',probe_port:0},
        warnings:['SIMULATED training evidence.'],intervals,phases:[{name:'warm-up',at:0},{name:'measured',at:4},{name:'finalising',at:28}],
        latency:{method:'SIMULATED',interval_s:1,samples},summaries:[{...metric,seconds:24,bytes:rate*3000000,mbps:rate}]}
      f.records.push({clientId:client.id,record,link})
    })
    e.runs.push(run)
  }
  return e
}
