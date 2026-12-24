// Collectors share a clock and strict evidence gate. A pending native call can
// finish after cancellation, but can never write into another window or pair.
const AttCapture=(()=>{
  const cases=[
    ['Plasterboard partition','Partition','sides',4],
    ['Concrete wall','Wall','sides',18],
    ['Steel bulkhead','Bulkhead','sides',31],
    ['Fire door','Door','door',13],
    ['Between decks','Deck','levels',22],
    ['Unstable RSSI','Window','sides',9],
    ['BSSID change','Partition','sides',12],
    ['Signal disappears','Bulkhead','sides',0],
    ['Stronger behind the wall','Wall','sides',-4]
  ]
  function replay(index,side,n,t) {
    const b=side==='obstructed'
    const drift=[0,1,-1,0,2,0,-1,0,1,-1,0,0,-2,1,0]
    if (b && index===7) return null
    return {...t, status:'connected', freshness:'fresh',
      bssid:b && index===6 && n>=3?'02:aa:00:00:01:cc':t.bssid,
      rssi:-47-(b?cases[index][3]:0)+drift[n%15]*(index===5?8:1)}
  }
  function capture(started,timeLimit) {
    return {started,timeLimit,elapsed:0,status:'complete',reason:'',samples:[]}
  }
  function observation(t,row,elapsed,time) {
    return {time,elapsed,observedAt:row?.observed_at??null,source:t.source,
      bssid:address(row),channel:row?.channel??null,band:row?.band||'',interface:row?.interface||'',
      rssi:row?.rssi??null,token:String(row?.observation_id??''),
      freshness:row?.freshness||'unknown',reason:'',...(row?.width>0?{width:row.width}:{})}
  }
  function example(index,side,t) {
    const epoch=Date.UTC(2026,0,12,11,side==='reference'?0:1)
    const iso=sec=>new Date(epoch+sec*1000).toISOString()
    const c=capture(iso(0),15), seen=new Set()
    for (let n=0;n<15;n++) {
      c.elapsed=n
      AttModel.record(c,t,observation(t,replay(index,side,n,t),n,iso(n)),seen)
      if (c.status==='invalid') return c
    }
    c.elapsed=15
    return c
  }
  function manual(t,text) {
    const values=text.split(/[\s,;]+/).filter(Boolean)
    if (!values.length || values.length>10000 || !values.every(s=>/^-\d+(?:\.\d+)?$/.test(s) && +s>=-200 && +s<0))
      throw Error('Enter 1 to 10,000 negative readings in dBm, from −200 to below zero. Separate values with spaces or commas.')
    const c=capture(clock(),0), seen=new Set()
    for (const value of values)
      AttModel.record(c,t,observation(t,{...t,rssi:Number(value),freshness:'manual'},0,c.started),seen)
    return c
  }
  function scanRow(radios,t) {
    const matches=radios.filter(r=>address(r)===t.bssid)
    const current=matches.filter(r=>r.freshness!=='cached')
    // Do not silently select the old channel from an ambiguous result.
    return current.find(r=>r.channel!==t.channel || r.band!==t.band) || current[0] || matches[0]
  }
  function session({pair,limit,read,seen,finish,paint,now=()=>performance.now(),wall=()=>Date.now()}) {
    const t=pair.target, origin=now(), start=origin+pair.settle*1000, epoch=wall()
    const c=capture(new Date(epoch+pair.settle*1000).toISOString(),limit)
    let closed=false, pending=false, next=start, previous=origin
    function end(status,reason) {
      if (closed) return
      closed=true
      if (status) Object.assign(c,{status,reason:String(reason).slice(0,2000)})
      finish(c)
    }
    function interrupt() {
      end('interrupted','Capture interrupted or laptop asleep. Keep the laptop awake and repeat this side.')
    }
    function advance() {
      if (closed) return false
      const n=now()
      if (n-previous>3000 || Math.abs((wall()-epoch)-(n-origin))>3000) {
        interrupt()
        return false
      }
      previous=n
      c.elapsed=Math.max(0,Math.min(c.timeLimit,(n-start)/1000))
      if (c.elapsed>=c.timeLimit) {
        // Keep a missed request count without inventing a radio observation.
        if (pending) c.pendingAtEnd=true
        end()
        return false
      }
      return true
    }
    async function poll() {
      pending=true
      next=previous+(t.source==='scan'?5000:1000)
      try {
        const row=await read(c.samples.length)
        if (!advance()) return
        const sample=observation(t,row,c.elapsed,new Date(wall()).toISOString())
        if (t.source==='link' && (row?.link_warning || row?.status!=='connected')) {
          const reason=row?.link_warning || row?.message || 'Selected AP no longer observed on the current link. Check association and permissions.'
          c.samples.push({...sample,reason:String(reason).slice(0,2000)})
          return end('invalid',reason)
        }
        AttModel.record(c,t,sample,seen)
        if (c.status==='invalid') end()
      } catch (e) {
        end('interrupted','Radio read failed. Check access and the adapter. '+String(e.message||e))
      } finally {pending=false}
    }
    function tick() {
      if (!advance()) return
      if (previous>=next && !pending) poll()
      paint(c,Math.max(0,(start-previous)/1000))
    }
    return {tick,interrupt,cancel:()=>end('cancelled','Capture cancelled by operator.'),
      extend:()=>{if (advance()) c.timeLimit=Math.min(900,c.timeLimit+15)}}
  }
  return {cases,replay,example,manual,session,scanRow}
})()
