// The plot consumes analyser output, or every event of a reopened recording.
// No lesson, source or decoder knowledge here.
const SpectrumPlot = (()=>{
  let canvas, ctx, observer, notify, choose, model, view, layout, cursor, shown
  let raster, scale, drawn
  const html=()=>`<div class="rf-graph">
    <canvas id="rf-plot" tabindex="0" role="group" aria-label="FFT power and waterfall. Left and right move one bin. Up and down move in time. Escape returns to now. In a whole recording, Enter goes to the snapshot shown." aria-describedby="rf-cursor rf-summary rf-merged"></canvas>
    <div class="rf-key">
      <span><b></b>Current FFT</span>
      <span title="Mean power of the latest samples. It starts again after a gap of 20 ms or more, lost data or a change of settings."><b class="rf-mean"></b><span id="rf-mean"></span></span>
      <span title="Highest level in each bin since reset"><b class="rf-held"></b>Peak hold</span>
      <span title="Missing observations give no evidence about power">▧ No sample</span>
      <span id="rf-merged" title="A row can hold many snapshots. Short bursts still show, but a signal that comes and goes can look continuous."></span>
    </div>
    <div class="rf-readouts"><span class="mono" id="rf-cursor"></span><span id="rf-summary"></span></div>
  </div>`
  const clamp=(n,max)=>Math.max(0,Math.min(n,max))
  const fixed=n=>+n.toFixed(3)
  const freq=(c,i)=>c.first+i*c.spacing
  const stops=['#071223','#143366','#126495','#08a8ad','#64e7a8','#ffe366','#ff7457','#fff1ed']

  // Use the exact same transfer function for the legend and the waterfall.
  function palette() {
    const strip=document.createElement('canvas')
    strip.width=256;strip.height=1
    const g=strip.getContext('2d'), grad=g.createLinearGradient(0,0,256,0)
    stops.forEach((s,i)=>grad.addColorStop(i/(stops.length-1),s))
    g.fillStyle=grad;g.fillRect(0,0,256,1)
    return new Uint32Array(g.getImageData(0,0,256,1).data.buffer)
  }

  // No more rows or bins than the screen has, or drawing to size would drop some of them.
  const fit=(c,W,H,ratio,start,end)=>({start,end,bins:c.bins,rows:Math.max(1,Math.floor(H*ratio)),
    cols:Math.max(1,Math.min(c.bins,Math.floor(W*ratio)))})
  const rowAt=(t,{start,end,rows})=>(t-start)*rows/(end-start)
  const timeAt=(row,{start,end,rows})=>start+row*(end-start)/rows
  // The rows a time range overlaps, from the first to one past the last. A millionth of a row is rounding.
  function covers(t,stop,cells) {
    const first=clamp(Math.floor(rowAt(t,cells)+1e-6),cells.rows-1)
    return [first,clamp(Math.max(first+1,Math.ceil(rowAt(stop,cells)-1e-6)),cells.rows)]
  }

  // Snapshots, and bins, that share a cell keep the highest level. Returns the gaps.
  function waterfall(history,cells,last,picture,{scale,floor,range}) {
    const {start,rows,cols,bins}=cells, gaps=[]
    if (picture.image?.width!==cols || picture.image.height!==rows) {
      picture.canvas.width=cols;picture.canvas.height=rows
      picture.image=new ImageData(cols,rows)
    }
    const colours=new Uint32Array(picture.image.data.buffer), highest=new Float64Array(cols)
    const column=Uint16Array.from({length:bins},(_,i)=>Math.floor((i+.5)*cols/bins)) // Where its centre frequency falls.
    colours.fill(0)
    let row=-1
    for (const e of history) {
      if (e.t+e.dt<=start || e.t>last) continue
      const stop=Math.min(e.t+e.dt,last)
      if (e.type==='gap') {
        const gap=gaps.at(-1)
        if (gap && Math.abs(e.t-gap.end)<1e-6) gap.end=stop
        else gaps.push({start:Math.max(start,e.t),end:stop})
        continue
      }
      const {values}=e // Some recordings decode their levels on every read.
      const [first,past]=covers(e.t,stop,cells)
      for (let y=first;y<past;y++) {
        if (y!==row) {highest.fill(-Infinity);row=y}
        for (let i=0;i<bins;i++) {
          const x=column[i]
          if (values[i]>highest[x]) {
            highest[x]=values[i]
            colours[y*cols+x]=scale[clamp(Math.round((values[i]-floor)*255/range),255)]
          }
        }
      }
    }
    picture.canvas.getContext('2d').putImageData(picture.image,0,0)
    return gaps
  }
  function place(target,picture,bins,L,W,top,H) {
    target.imageSmoothingEnabled=false
    target.drawImage(picture.canvas,L-W/(2*bins),top,W,H)
  }

  // The highest level between two bins in some rows, how many snapshots they hold and where it is.
  function highest(records,cells,row,past,low,high,now=Infinity) {
    const rows=i=>covers(records[i].t,records[i].t+records[i].dt,cells)
    const found={count:0,event:null,bin:low,row}
    let level=-Infinity, i=0
    for (let end=records.length;i<end;) {
      const middle=(i+end)>>1, {t,dt}=records[middle]
      if (t+dt<=cells.start || rows(middle)[1]<=row) i=middle+1
      else end=middle
    }
    for (;i<records.length && rows(i)[0]<past && records[i].t<now && records[i].t<=cells.end;i++) {
      if (records[i].type==='gap') continue
      const {values}=records[i]
      found.count++
      for (let j=low;j<=high;j++) if (values[j]>level) {
        level=values[j]
        found.event=records[i]
        found.bin=j
        found.row=Math.max(row,rows(i)[0])
      }
    }
    return found
  }

  // The Lab time axis goes left to right. Draw the same waterfall sideways, and return what it could not show.
  function strip(context,frames,config,width,height,start,end,floor) {
    const picture={canvas:document.createElement('canvas')}, cells=fit(config,height,width,1,start,end)
    const gaps=waterfall(frames,cells,end,picture,{scale:palette(),floor,range:-floor})
    context.save()
    context.transform(0,-1,1,0,0,height)
    place(context,picture,config.bins,0,height,0,width)
    context.restore()
    return coverage(gaps,cells,width)
  }
  // The highest level in the column of that strip at a time.
  function column(frames,config,width,start,end,t) {
    const cells=fit(config,1,width,1,start,end)
    return highest(frames,cells,...covers(t,t,cells),0,config.bins-1)
  }

  // Hatch only rows with no snapshot at all, so it cannot hide a level. Other gaps mark the left
  // margin, wider the more of a row they fill. A row can hold hundreds, one after each USB snapshot.
  function coverage(gaps,cells,H) {
    const holes=[], partial=new Map(), pitch=H/cells.rows
    let missing=0, longest=null
    for (const {start,end} of gaps) {
      const a=rowAt(start,cells), b=rowAt(end,cells), first=Math.ceil(a-1e-6), past=Math.floor(b+1e-6)
      const seconds=end-start
      missing+=seconds
      if (!longest || seconds>longest.seconds) longest={seconds,start}
      if (past>first) {
        holes.push({seconds,y:first*pitch,height:(past-first)*pitch})
        continue
      }
      const [from,to]=covers(start,end,cells)
      for (let row=from;row<to;row++) {
        const y=Math.floor(row*pitch), share=Math.min(b,row+1)-Math.max(a,row)
        partial.set(y,Math.max(share,partial.get(y)||0))
      }
    }
    return {holes,partial,missing,longest}
  }

  function line(x,y,u,v,colour,dashes=[],weight=1) {
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v)
    ctx.strokeStyle=colour;ctx.lineWidth=weight
    ctx.setLineDash(dashes);ctx.stroke()
  }
  function text(s,x,y,colour,align='center',bold=false) {
    ctx.font=(bold?'600 ':'')+'12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    ctx.fillStyle=colour;ctx.textAlign=align;ctx.textBaseline='middle'
    // Right-aligned text has x pixels of room. Squeeze a longer one, so it keeps its first digits.
    ctx.fillText(s,x,y,align==='right'?x:undefined)
  }
  function paint() {
    if (!canvas?.isConnected || !view || !model) return
    const w=canvas.clientWidth, h=canvas.clientHeight
    if (!w || !h) return
    const ratio=Math.min(2,window.devicePixelRatio||1)
    if (canvas.width!==Math.round(w*ratio) || canvas.height!==Math.round(h*ratio)) {
      canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio)
    }
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.clearRect(0,0,w,h)
    const theme=getComputedStyle(canvas)
    const colour=k=>theme.getPropertyValue('--'+k).trim()
    const muted=colour('muted'), ink=colour('ink'), amber=colour('amber'), grid=colour('grid')
    const {floor,range,elapsed,label,overlay,average}=view
    const {history,current,newest,averaged,peak}=model, c=current?.config||view.config
    const readout=document.querySelector('#rf-cursor'), summary=document.querySelector('#rf-summary')
    // USB snapshots cover about 2% of the time, so say how many are in the average as well as how long it spans.
    document.querySelector('#rf-mean').textContent='Average · '+(!view.snapshots?average:averaged.length+' snapshot'+
      (averaged.length===1?'':'s')+(averaged.length>1?' over '+(+(newest.t+newest.dt-averaged.at(-1).t).toPrecision(2))+' s':''))
    text(label,w-6,16,amber,'right',true)
    layout=null
    if (!c) {
      text('Waiting for samples',w/2,h/2,muted)
      summary.textContent=readout.textContent=''
      return
    }
    const L=54,W=Math.max(1,w-L-24),R=L+W,T=42,B=Math.round(h*.46)
    const top=B+34,H=h-top-34,all=view.whole,span=all?.duration??30,start=all?0:Math.max(0,elapsed-span),end=start+span
    const x=i=>L+i*W/c.bins, y=v=>B-(v-floor)*(B-T)/range
    const timeY=t=>top+(t-start)*H/span
    const last=all?end:Math.min(end,Math.max(elapsed,current?.t||0)), cells=fit(c,W,H,ratio,start,end)
    layout={L,W,top,H,cells}
    text(c.units,4,16,ink,'left',true)
    for (let j=0;j<=4;j++) {
      const value=floor+range*j/4,Y=y(value)
      line(L,Y,R,Y,grid);text(fixed(value),L-7,Y,muted,'right')
    }
    const divisions=W>640?8:W>290?4:2
    for (let i=0;i<=divisions;i++) {
      const bin=i*c.bins/divisions,X=x(bin)
      line(X,T,X,B,grid,[3,4]);text(fixed(freq(c,bin)),X,B+16,muted)
    }
    text('MHz',1,B+16,ink,'left')
    if (overlay) {
      const X=x((c.centre-c.first)/c.spacing)
      if (X>=L && X<=R) {
        line(X,T,X,B,colour('limit'),[5,4])
        text('Ch '+c.channel,X,T-9,muted)
      }
    }
    ctx.save()
    ctx.beginPath();ctx.rect(L,T,W,B-T);ctx.clip()
    function trace(values,stroke,dash,width) {
      if (!values) return
      ctx.beginPath()
      for (let i=0;i<values.length;i++) ctx.lineTo(x(i),y(clamp(values[i]-floor,range)+floor))
      ctx.strokeStyle=stroke;ctx.setLineDash(dash);ctx.lineWidth=width;ctx.stroke()
    }
    trace(peak,amber,[6,4],1.6)
    trace(model.average,colour('radio-5'),[2,3],1.8)
    trace(newest?.values,colour('mint'),[],1.6)
    ctx.restore()
    if (!newest || newest.type==='gap') text(newest?'No sample':'Waiting for samples',L+W/2,(B+T)/2,ink)
    ctx.fillStyle=colour('inset');ctx.fillRect(L,top,W,H)
    ctx.save()
    ctx.beginPath();ctx.rect(L,top,W,H);ctx.clip()
    // A whole recording takes a moment to draw. Keep it until its size or colours change.
    const events=all?all.records:history, key=[cells.rows,cells.cols,H,floor,range].join()
    if (!all || drawn?.events!==events || drawn.key!==key)
      drawn={events,key,...coverage(waterfall(events,cells,last,raster,{scale,floor,range}),cells,H)}
    const {holes,partial,missing,longest}=drawn
    place(ctx,raster,c.bins,L,W,top,H)
    for (const {seconds,y,height} of holes) {
      const Y=top+y
      ctx.save()
      ctx.beginPath();ctx.rect(L,Y,W,height);ctx.clip()
      ctx.fillStyle=colour('warning-bg');ctx.fillRect(L,Y,W,height)
      for (let j=L-height;j<R;j+=10) line(j,Y+height,j+height,Y,colour('warning-edge'))
      if (height>8) {
        ctx.fillStyle=colour('warning-bg')
        ctx.fillRect(L+W/2-66,Y+height/2-8,132,16)
        text('No sample · '+fixed(seconds)+' s',L+W/2,Y+height/2,amber,'center',true)
      }
      ctx.restore()
    }
    ctx.restore()
    ctx.fillStyle=amber
    for (const [y,share] of partial) {
      const width=1+Math.round(4*share)
      ctx.fillRect(L-1-width,top+y,width,1)
    }
    const unit=10**Math.floor(Math.log10(span)-1), tick=[1,2,5,10,20].find(n=>span<6*n*unit)*unit
    for (let i=0;i*tick<=span+1e-9;i++) {
      const t=start+i*tick
      text((all?+t.toPrecision(6):+t.toFixed(1))+' s',L-7,timeY(t),muted,'right')
    }
    if (all) {
      // Point at the current position from the margin. A line across would cover levels.
      const Y=timeY(elapsed)
      ctx.beginPath();ctx.moveTo(R+2,Y);ctx.lineTo(R+11,Y-5);ctx.lineTo(R+11,Y+5)
      ctx.fillStyle=colour('mint');ctx.fill()
    } else if (last>start && last<end) line(L,timeY(last),R,timeY(last),colour('mint'))
    text(c.units,4,h-13,ink,'left',true)
    const width=s=>ctx.measureText(s).width, from=Math.max(L+40,20+width(c.units)+width(floor))
    const gradient=ctx.createLinearGradient(from,0,R-40,0)
    stops.forEach((s,i)=>gradient.addColorStop(i/(stops.length-1),s))
    text(floor,from-8,h-13,muted,'right');text(floor+range,R-32,h-13,muted,'left')
    ctx.fillStyle=gradient;ctx.fillRect(from,h-17,R-40-from,8)

    if (cursor && (cursor.t<start || cursor.t>last || cursor.bin>=c.bins)) cursor=null
    const bin=cursor?.bin??Math.floor(c.bins/2), at=cursor?.historic?cursor.t:(newest?.t??0), near=cursor?.near
    const event=near?near.event:cursor?.historic?history.findLast(e=>e.t<=at && at<e.t+e.dt):newest
    shown=event
    if (cursor) {
      line(x(bin),T,x(bin),B,muted,[3,3])
      line(x(bin),top,x(bin),top+H,'#ffffffbb',[3,3])
      if (cursor.historic) line(L,timeY(at),R,timeY(at),'#ffffffbb',[3,3])
    }
    const value=event?.values?.[bin], held=peak?.[bin]
    const level=value==null?near?.gone?'No longer shown':'No sample':value.toFixed(1)+' '+c.units
    readout.textContent=(near?fixed(near.from)+' to '+fixed(near.to):fixed(at))+` s · ${+freq(c,bin).toFixed(6)} MHz · `+
      (near && event?`highest ${level} of ${near.count} snapshot${near.count>1?'s':''}`:level)+' · bin '+bin+
      (all && near && event?' · Click to go there':held!=null && !cursor?.historic?' · held '+held.toFixed(1):'')
    document.querySelector('#rf-merged').textContent='Waterfall · '+(all?'whole recording, ':'')+
      'highest level in each '+(+(span/cells.rows).toPrecision(2))+' s'
    const stats=[]
    if (!all && history.length && history[0].t>start+.001) stats.push('History from '+fixed(history[0].t)+' s')
    if (newest?.values) {
      const v=Math.max(...newest.values),k=newest.values.indexOf(v)
      stats.push('Peak '+v.toFixed(1)+' '+c.units+' at '+fixed(freq(c,k))+' MHz')
    } else if (newest) stats.push('No sample')
    if (partial.size) stats.push('Partial coverage · amber edge')
    if (longest) stats.push('Missing '+fixed(missing)+(all?' of '+fixed(span)+' s · longest gap '+fixed(longest.seconds)+' s at '+fixed(longest.start)+' s':' s in view'))
    summary.textContent=stats.join(' · ')
  }

  function show(next) {
    cursor=next
    paint()
    notify?.(cursor?.historic?cursor.t:view.elapsed,shown)
  }
  // Show the highest level between two bins in some rows. USB snapshots are so short that the exact time
  // under the pointer is nearly always in the gap after one.
  function look(row,past,low,high) {
    const {cells}=layout, records=view.whole?.records||model.history
    // In a capture the last row is still filling, more arrives between repaints and the oldest snapshots are not kept.
    const now=view.whole?Infinity:view.elapsed, oldest=records[0]?.t||0
    const near={from:timeAt(row,cells),to:Math.min(timeAt(past,cells),now)}
    near.gone=oldest>near.from && oldest>=near.to
    if (!near.gone) near.from=Math.max(near.from,oldest)
    const {bin,row:at,...found}=highest(records,cells,row,past,low,high,now)
    show({bin,t:Math.min(timeAt(at+.5,cells),now),historic:true,near:Object.assign(near,found)})
  }
  function position(bin,t,historic) {
    const {start,bins}=layout.cells
    bin=clamp(bin,bins-1)
    if (view.snapshots && historic) {
      const [row]=covers(t,t,layout.cells)
      return look(row,row+1,bin,bin)
    }
    show({bin,t:Math.max(start,Math.min(t,view.elapsed)),historic})
  }
  function pointer(e) {
    if (!layout) return
    const {L,W,top,H}=layout, {start,end,bins,cols}=layout.cells
    const rect=canvas.getBoundingClientRect(), x=e.clientX-rect.left,y=e.clientY-rect.top
    if (x<L || x>L+W || y>top+H) return reset()
    const time=y=>start+(end-start)*(y-top)/H
    if (!view.whole && time(y)>view.elapsed) return reset()
    if (view.snapshots && y>=top) {
      // One pixel of the page can hold several rows and bins on a sharp or narrow screen. Look at them all.
      const X=Math.floor(e.clientX)-rect.left, Y=Math.floor(e.clientY)-rect.top
      const column=x=>(x-L+W/(2*bins))*cols/W, first=col=>Math.ceil(col*bins/cols-.5)
      return look(...covers(time(Y),time(Y+1),layout.cells),
        first(clamp(Math.floor(column(X)),cols-1)),first(clamp(Math.ceil(column(X+1)),cols))-1)
    }
    position(Math.round((x-L)*bins/W),y<top?view.elapsed:time(y),y>=top)
  }
  function reset() {if (cursor) show(null)}
  // Go to the snapshot in the readout. A click can be reported a fraction of a pixel from it.
  function visit() {
    const {bin,near}=cursor||{}
    if (!view.whole || !near?.event) return
    choose(near.event.t)
    show({bin,t:near.event.t,historic:false})
  }
  function click(e) {
    if (!cursor?.near) pointer(e)
    visit()
  }
  function keyboard(e) {
    if (!layout || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Escape','Enter'].includes(e.key)) return
    e.preventDefault()
    if (e.key==='Escape') return reset()
    if (e.key==='Enter') return visit()
    const {cells}=layout
    let bin=cursor?.bin??Math.floor(cells.bins/2), t=cursor?.historic?cursor.t:view.elapsed
    if (e.key==='ArrowLeft' || e.key==='ArrowRight') {
      bin+=(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?10:1)
      position(bin,t,!!cursor?.historic)
    } else if (view.snapshots) {
      const row=covers(t,t,cells)[0]+(e.key==='ArrowUp'?-1:1)
      position(bin,timeAt(row+.5,cells),!!view.whole || timeAt(row,cells)<view.elapsed)
    } else {
      const {history}=model
      const next=e.key==='ArrowUp'?history.findLast(item=>item.t<t):history.find(item=>item.t>t)
      position(bin,next?.t??(e.key==='ArrowUp'?cells.start:view.elapsed),!!next || e.key==='ArrowUp')
    }
  }
  function dispose() {
    observer?.disconnect()
    if (canvas) {
      canvas.removeEventListener('pointermove',pointer)
      canvas.removeEventListener('pointerleave',reset)
      canvas.removeEventListener('click',click)
      canvas.removeEventListener('keydown',keyboard)
      canvas.removeEventListener('blur',reset)
    }
    canvas=observer=ctx=raster=drawn=notify=choose=model=view=cursor=shown=layout=null
  }
  function mount(onCursor,onChoose) {
    dispose()
    canvas=document.querySelector('#rf-plot')
    ctx=canvas.getContext('2d')
    raster={canvas:document.createElement('canvas')}
    scale=palette()
    notify=onCursor
    choose=onChoose
    canvas.addEventListener('pointermove',pointer)
    canvas.addEventListener('pointerleave',reset)
    canvas.addEventListener('click',click)
    canvas.addEventListener('keydown',keyboard)
    canvas.addEventListener('blur',reset)
    observer=new ResizeObserver(paint);observer.observe(canvas)
  }
  function draw(analyser,options) {
    if (!canvas) return
    if (model!==analyser || options.elapsed<view?.elapsed) cursor=null
    model=analyser;view={...options}
    paint()
  }
  return {html,mount,draw,dispose,strip,column}
})()
