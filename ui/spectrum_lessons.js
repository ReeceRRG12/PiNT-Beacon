// Illustrative sources, independent of the receiver grid. Each component is
// [centre MHz, relative peak dBFS, width MHz]. Only observable samples reach the plot.
const SpectrumLessons=(S=>{
  // Index a separate sequence for each workload so seeks need no saved RNG state.
  function random(seed,stream,slot) {
    let x=seed^Math.imul(stream,0x9e3779b1)^Math.imul(slot,0x85ebca6b)
    x=Math.imul(x^(x>>>16),0x7feb352d)
    x=Math.imul(x^(x>>>15),0x846ca68b)
    return ((x^(x>>>16))>>>0)/4294967296
  }
  function burst(t,seed,id,period,chance,centre=2437,db=-49) {
    const slot=Math.floor(t*1000/period)
    return random(seed,id,slot)<chance?[[centre,db-3*random(seed,id+100,slot),17]]:[]
  }
  function busy(t,seed,light=false) {
    if (t<3 || t>=26) return []
    const load=light?.09:t<10?.2:t<17?.5:.93
    return burst(t,seed,5,153,load,5180,-43)
  }
  return [
    {...S.referenceScene,pattern:'Several changes',
      objective:'Check the frequency axis, level changes and capture clock.',
      watch:'Compare the current trace with peak hold. Inspect the waterfall with the cursor.',
      cues:[[0,'Start with the floor.'],[5,'Find the peak right of centre.'],[10,'Compare the two levels.'],
        [15,'The peak moves left.'],[20,'No samples for two seconds.'],[22,'Many bins rise together.'],[27,'Check peak hold after recovery.']],
      observation:'2439.5 MHz falls from −40 to −55 dBFS. A −45 dBFS tone follows at 2434.5 MHz, then a gap and a broad burst.',
      alternative:'A change in gain could also shift levels across the trace.',
      test:'Check bin 160 against bin 96, then clear peak hold at 30 s.',
      limit:'The gap contains no evidence about activity.'},
    {id:'quiet',name:'Quiet room',seed:11,channel:6,pattern:'Quiet floor',
      signal:()=>[],
      objective:'Recognise a quiet, working receiver.',
      watch:'Try a narrower display range around −90 dBFS. Keep an eye on the clock.',
      cues:[[0,'Look for small fluctuations.'],[10,'Inspect the level at one frequency.'],[20,'Restore the display range.']],
      observation:'The floor varies gently and every sample has a level.',
      alternative:'Weak signals could be buried in the floor.',
      test:'Compare with a known transmission at the same gain.',
      limit:'A quiet floor cannot rule out brief activity between samples.'},
    {id:'wifi',name:'Normal Wi-Fi traffic',seed:23,channel:6,pattern:'Broad bursts',
      signal:(t,seed)=>t<4 || t>=25?[]:burst(t,seed,1,187,t<13?.24:.87),
      objective:'Distinguish isolated bursts from sustained traffic.',
      watch:'Compare the current trace, rolling average and peak hold during recovery.',
      cues:[[0,'Establish the idle floor.'],[4,'Watch for occasional wide bursts.'],[13,'The scripted load increases.'],[25,'Which trace stays high?']],
      observation:'Intermittent wide bands become denser. The average falls after the load stops, while held peaks remain.',
      alternative:'Several overlapping sources could produce similar energy.',
      test:'Align a controlled traffic interval with a packet capture.',
      limit:'Power alone cannot identify a protocol or measure throughput.'},
    {id:'cochannel',name:'Co-channel activity',seed:37,channel:6,pattern:'Broad bursts',
      signal(t,seed) {
        if (t<3 || t>=27) return []
        if (t<13) return burst(t,seed,1,173,.86)
        return [...burst(t,seed,1,173,.62),...burst(t,seed,2,231,.61)]
      },
      objective:'Can the waterfall tell you how many APs are active?',
      watch:'Compare the occupied width and density before and after the second workload starts.',
      cues:[[0,'Both workloads are idle.'],[3,'A alone, heavily loaded on channel 6.'],
        [13,'A reduces load. B starts independently on channel 6.'],[27,'A and B stop.']],
      observation:'A alone and A plus B occupy the same band with similar burst density.',
      alternative:'A single heavily loaded AP can resemble several sharing a channel.',
      test:'Pause B while holding A steady. Compare per-AP counters and client latency.',
      limit:'Insufficient evidence to count APs or establish contention from the waterfall.'},
    {id:'overlap',name:'Partially overlapping channels',seed:47,channel:6,pattern:'Overlapping edges',
      signal:(t,seed)=>[...(t>=3 && t<18?burst(t,seed,1,217,.69):[]),
        ...(t>=11 && t<27?burst(t,seed,2,183,.78,2447,-45):[])],
      objective:'Distinguish partial overlap from two workloads centred together.',
      watch:'Follow the upper edge of channel 6, then retune to channel 8 and repeat.',
      cues:[[0,'Two 20 MHz channels, 10 MHz apart.'],[3,'Channel 6 starts.'],[11,'Channel 8 joins.'],
        [18,'Channel 8 continues alone.'],[27,'Both stop.']],
      observation:'Only the lower part of channel 8 appears at the right of the channel 6 view.',
      alternative:'An off-centre wide source could also raise one edge.',
      test:'Retune between channels 6 and 8 with the same seed. Compare where each edge falls.',
      limit:'Overlap describes frequency. Contention requires evidence about access to the medium.'},
    {id:'hopping',name:'Bluetooth-like activity',seed:53,channel:6,pattern:'Hopping peaks',
      signal(t,seed) {
        if (t<2 || t>=28) return []
        const ms=Math.round(t*1000), hop=Math.floor(ms/37)
        if (ms%37>=24) return []
        return [[2402+Math.floor(random(seed,3,hop)*79),-46-9*random(seed,4,hop),.7]]
      },
      objective:'Find brief peaks that change frequency.',
      watch:'Look for separated spots across the waterfall. Compare them with peak hold.',
      cues:[[0,'Watch one 20 MHz window.'],[2,'Short hops start across 2.4 GHz.'],
        [15,'Some hops occur outside this window or between snapshots.'],[28,'Hopping stops.']],
      observation:'Occasional narrow peaks appear at different frequencies, with many quiet samples.',
      alternative:'Independent narrow sources could produce similar spots.',
      test:'Repeat on another channel or use a faster, wider capture.',
      limit:'Snapshots cannot prove Bluetooth use or reconstruct every hop.'},
    {id:'microwave',name:'Microwave-like activity',seed:61,channel:9,pattern:'Broad bursts',
      signal(t,seed) {
        if (t<3 || t>=27 || (t-3)%4>=2.5) return []
        const pulse=5*Math.cos(2*Math.PI*t/.7)
        return [[2450,-51+pulse-10*random(seed,7,Math.floor(t*5)),14]]
      },
      objective:'Identify repeating, broad changes in energy.',
      watch:'Compare the width, strength and spacing of successive bands near 2450 MHz.',
      cues:[[0,'Note the baseline.'],[3,'The first broad pulse starts.'],[11,'Compare the spacing with earlier pulses.'],[27,'Return to the floor.']],
      observation:'Broad energy varies in strength and repeats in groups.',
      alternative:'Scheduled traffic or another cycling device could look similar.',
      test:'Switch the suspected appliance off safely and repeat in the same position.',
      limit:'This synthetic pattern cannot identify an appliance.'},
    {id:'narrow',name:'Intermittent narrowband source',seed:71,channel:6,pattern:'Narrow peaks',
      signal(t,seed) {
        const slot=Math.floor(t/4)
        const start=4*slot+1.5+random(seed,9,slot)
        return t>=start && t<start+.16?[[2433.25,-47,.16]]:[]
      },
      objective:'Locate a short-lived peak in frequency and time.',
      watch:'Use peak hold to find the frequency, then follow that column down the waterfall.',
      cues:[[0,'Wait for a brief peak.'],[8,'Check whether the peak moves.'],[20,'Clear peak hold and watch for its return.']],
      observation:'Brief peaks recur around 2433.25 MHz. The current trace often misses what peak hold retains.',
      alternative:'A receiver spur could mimic a narrow emission.',
      test:'Retune slightly. Check whether the peak tracks the receiver centre or stays at the same frequency.',
      limit:'Peak hold cannot tell you when or how often a source appeared.'},
    {id:'busy',name:'Busy 5 GHz channel',seed:83,channel:36,pattern:'Broad bursts',
      signal:(t,seed)=>busy(t,seed),secondSignal:(t,seed)=>busy(t,seed,true),
      objective:'Separate peak level from frequency of activity.',
      watch:'Compare the main and lighter runs with identical gain and display settings.',
      cues:[[0,'Observe channel 36 at 20 MHz.'],[3,'Both runs start with sparse bursts.'],
        [10,'Only the main run ramps up.'],[17,'Compare burst density against peak hold.'],[26,'Both runs recover.']],
      observation:'The main run becomes much busier than the lighter repeat. Their strongest peaks are similar.',
      alternative:'A strong nearby transmitter might be idle much of the time.',
      test:'Compare packet counts and client goodput over matching intervals.',
      limit:'The fraction of active snapshots is not airtime.'},
    {id:'faults',name:'Receiver problems',seed:97,channel:6,pattern:'Receiver artefacts',
      signal:t=>t>=3 && t<27?[[2437,t>=20 && t<24?-12:-50,13]]:[],
      gap:t=>t>=5 && t<6?'Missing snapshots':t>=10 && t<12?'Disconnected':'',
      gain:t=>t>=15 && t<25?20:0,
      objective:'Check the measurement chain before blaming the network.',
      watch:'Compare missing rows, shifts of the whole floor and peaks at full scale.',
      cues:[[0,'Check the initial gain.'],[5,'One second of samples is missing.'],[10,'The receiver disconnects.'],
        [12,'Capture reconnects.'],[15,'Gain rises by 20 dB.'],[20,'The receiver clips.'],[24,'The input level falls.'],
        [25,'Original gain restored.'],[27,'Source stops.']],
      observation:'Gaps have no power readings. A gain change lifts the floor as well as the signal. Clipped bins flatten at 0 dBFS.',
      alternative:'A real rise in received energy could also push the input into clipping.',
      test:'Check the connection and repeat at lower fixed gain.',
      limit:'Clipped peaks and missing samples cannot recover the original level.'}
  ].map(scene=>({duration:30,gap:()=>'',...scene}))
})(typeof module!=='undefined'?require('./spectrum.js'):Spectrum)
if (typeof module!=='undefined') module.exports=SpectrumLessons
