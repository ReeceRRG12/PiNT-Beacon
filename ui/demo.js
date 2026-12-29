function blank(name) {
  return {name, version:1, mode:'live', measurements:[], scans:[], plans:[],
          limits:{rssi:-67,snr:25,secondary:-67}, case:{}}
}

function examplePlan() {
  const canvas = document.createElement('canvas')
  canvas.width = 1600; canvas.height = 560
  const c = canvas.getContext('2d')
  c.fillStyle = '#e1e9ec'
  c.fillRect(0,0,1600,560)
  c.fillStyle = '#f6fafb'
  c.fillRect(52,42,1496,476)
  c.strokeStyle = '#466377'; c.lineWidth = 6
  c.strokeRect(52,42,1496,476)
  c.beginPath()
  for (const [x,y,X,Y] of [[426,42,426,216],[426,276,426,518],[812,42,812,216],[812,276,812,518],
    [1170,42,1170,216],[1170,276,1170,518],[52,355,330,355],[388,355,426,355],[812,355,1050,355],[1110,355,1170,355]]) {
    c.moveTo(x,y); c.lineTo(X,Y)
  }
  c.stroke()
  c.lineWidth = 3; c.strokeStyle = '#b3c7d1'; c.fillStyle = '#526879'
  for (let x=0;x<4;x++) {
    const start = 90+x*370
    for (const y of [135,425]) {
      c.strokeRect(start,y,146,48)
      c.strokeRect(start+152,y,105,48)
    }
    c.font = 'bold 24px system-ui'
    c.fillText(['Studio A','Reception','Meeting room','West office'][x], start, 100)
  }
  return canvas.toDataURL()
}
function example() {
  const doc = blank('Meridian House')
  doc.mode = 'demo'
  doc.case = {symptom:'Calls break up near the meeting room door.', device:'Work laptop', expected:'Uninterrupted calls throughout Level 1.'}
  doc.plans = [{id:'level-1', name:'Level 1', image:examplePlan(), page:1}]
  const time = seconds => new Date(Date.now()-seconds*1000).toISOString()
  const rows = [
    ['Meridian',36,80,42,-46], ['Loft Guest',44,40,46,-65],
    ['Studio A',56,40,54,-53], ['Sonata',64,20,64,-73],
    ['Meridian',100,80,106,-58], ['Atrium',116,40,118,-70],
    ['Workshop',132,80,138,-49], ['Northstar',149,80,155,-55], ['Meridian IoT',161,20,161,-74],
    ['Meridian',1,20,1,-53], ['Meridian IoT',6,20,6,-59], ['Workshop',11,20,11,-66],
    ['Atrium',3,20,3,-69], ['Sonata',10,20,10,-47], ['',13,20,13,-71],
    ['Meridian',5,160,15,-49],['Studio A',37,80,39,-61],['Northstar',85,160,79,-54],
    ['Atrium',133,160,143,-65],['Meridian',181,80,183,-73]
  ]
  const radios = rows.map(([ssid,channel,width,centre,rssi],i) => {
    const band = i < 9 ? '5' : i < 15 ? '2.4' : '6'
    const base = band === '5' ? 5000 : band === '2.4' ? 2407 : 5950
    return {ssid, bssid:'02:4a:be:3c:8f:'+(32+i*5).toString(16), channel, width, band,
      rssi, noise:-93, snr:rssi+93, phy:i%3 === 1 && i<9 ? '802.11ac' : '802.11ax',
      frequency:base+5*channel, center:base+5*centre, station_count:3+i,
      security:i%2 && i<15 ? 'WPA2 Personal' : 'WPA3 Enterprise', beacon_interval_tu:100}
  })
  const link = {...radios[0], interface:'en0', ipv4:'192.0.2.32', tx_rate:960.8, mcs:9, nss:2,
    traffic_rx:2.4, traffic_tx:0.68, status:'connected'}
  const previous = radios.slice(0,-1).map((r,i) => ({...r,rssi:r.rssi-(i%5)*2,snr:r.snr-(i%5)*2}))
  Object.assign(previous[1], {channel:60, frequency:5300, center:5310})
  previous[3] = {...previous[3],bssid:'02:4a:be:3c:8f:fe',ssid:'Guest AP'}
  doc.scans = [{time:time(676),radios:previous,room:'Studio A',link},
               {time:time(12),radios,room:'Reception',link}]
  doc.measurements = ['Studio A','Meeting room','West office','Reception'].map((room,i) => ({
    id:i+1, room, note:i===1?'Door closed. Audio dropped during a call.':'',
    time:time(660-i*205), duration:10, tests:[], plan_id:'level-1',
    x:[.142,.615,.85,.405][i], y:[.45,.45,.62,.53][i],
    samples:Array.from({length:10},(_,j) => {
      const rssi = [-58,-72,-61,-47][i]+Math.round(Math.cos(j*1.3)*3)
      return {...link,...(i===1 && j>5?radios[4]:{}), rssi, snr:rssi+93,
        tx_rate:[720.6,288.2,576.5,960.8][i], mcs:[7,3,5,9][i], time:time(660-i*205-j)}
    })
  }))
  doc.walks=[exampleWalk(link,radios[4])]
  for (const snapshot of doc.scans) {
    for (const [i,fields] of Object.entries(demoBeacons)) Object.assign(snapshot.radios[i],fields)
  }
  return doc
}

// Unequal legs through the Level 1 doorways. All times, including taps, are simulated.
function exampleWalk(link,other) {
  const base=Date.now()-120000
  const stamp=ms=>({ms,time:new Date(base+ms).toISOString()})
  const taps=[[0,.15,.44],[10000,.675,.44],[30000,.675,.82]].map(([ms,x,y])=>({...stamp(ms),x,y}))
  const readings=Array.from({length:31},(_,i)=>{
    const at=stamp(i*1000), rssi=-50-Math.round(26*Math.sin(i*Math.PI/30))
    const radio={...link,...(i>=18?other:{}),rssi,snr:rssi-link.noise,time:at.time}
    return {...at,read_ms:0,radio}
  })
  const finish={...stamp(30000),reason:'finished'}
  return {version:1,plan_id:'level-1',simulated:true,finish,
    segments:[{start:stamp(0),taps,readings,dropouts:[stamp(14500)],end:finish}]}
}
