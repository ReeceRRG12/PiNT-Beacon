// The plot consumes analyser output only. No lesson, source or decoder knowledge here.
const SpectrumPlot = (()=>{
  let canvas, ctx, observer, notify, model, view, layout, cursor
  let raster, pixels, scale, lines
  const html=()=>`<div class="rf-graph">
    <canvas id="rf-plot" tabindex="0" role="group" aria-label="FFT power and waterfall. Left and right move one bin. Up and down move in time. Escape returns to now." aria-describedby="rf-cursor rf-summary"></canvas>
    <div class="rf-key">
      <span><b></b>Current FFT</span>
      <span title="Mean power of consecutive samples, reset after a gap"><b class="rf-mean"></b><span id="rf-mean"></span></span>
      <span title="Highest level in each bin since reset"><b class="rf-held"></b>Peak hold</span>
      <span title="Missing observations give no evidence about power">▧ No sample</span>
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

  // Sample strength is cached per immutable frame. A change of display scale
  // invalidates only the colours. When time is compressed retain short peaks.
  function waterfall(history,c,L,W,top,H,start,end,last,strip) {
    const {floor,range}=strip||view, rows=Math.max(300,Math.round(H*2)), n=c.bins
    const buffer=strip?.raster||raster, target=strip?.ctx||ctx, colourscale=strip?.scale||scale
    let image=strip?null:pixels
    if (!image || image.width!==n || image.height!==rows) {
      buffer.width=n;buffer.height=rows
      image=new ImageData(n,rows)
      if (!strip) pixels=image
    }
    const colours=new Uint32Array(image.data.buffer)
    colours.fill(0)
    const mapY=t=>(t-start)/(end-start)
    let previous=-1, previousValues, merged
    const gaps=[]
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
      const a=clamp(Math.round(mapY(e.t)*rows),rows-1)
      const b=clamp(Math.max(a+1,Math.round(mapY(stop)*rows)),rows)
      let row=strip?null:lines.get(e)
      if (!row) {
        row=new Uint32Array(n)
        for (let i=0;i<n;i++) row[i]=colourscale[clamp(Math.round((values[i]-floor)*255/range),255)]
        if (!strip) lines.set(e,row)
      }
      if (a===previous) {
        if (!merged) merged=previousValues.slice()
        for (let i=0;i<n;i++) {
          if (values[i]>merged[i]) {
            merged[i]=values[i]
            colours[a*n+i]=row[i]
          }
        }
      } else {
        colours.set(row,a*n)
        previousValues=values
        merged=null
      }
      for (let y=a+1;y<b;y++) colours.set(row,y*n)
      previous=a
    }
    buffer.getContext('2d').putImageData(image,0,0)
    target.imageSmoothingEnabled=false
    target.drawImage(buffer,L-W/(2*n),top,W,H)
    return gaps
  }

  // The Lab time axis goes left to right. Render the same peak-preserving
  // waterfall sideways, without retaining a cache for the full recording.
  function strip(context,frames,config,width,height,start,end,floor) {
    context.save()
    context.transform(0,-1,1,0,0,height)
    const gaps=waterfall(frames,config,0,height,0,width,start,end,end,{
      ctx:context,raster:document.createElement('canvas'),scale:palette(),floor,range:-floor})
    context.restore()
    return gaps
  }

  function line(x,y,u,v,colour,dashes=[],weight=1) {
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v)
    ctx.strokeStyle=colour;ctx.lineWidth=weight
    ctx.setLineDash(dashes);ctx.stroke()
  }
  function text(s,x,y,colour,align='center',bold=false) {
    ctx.font=(bold?'600 ':'')+'12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    ctx.fillStyle=colour;ctx.textAlign=align;ctx.textBaseline='middle'
    ctx.fillText(s,x,y)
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
    const {history,current,peak}=model, c=current?.config||view.config
    const readout=document.querySelector('#rf-cursor'), summary=document.querySelector('#rf-summary')
    document.querySelector('#rf-mean').textContent='Average · '+average
    text(label,w-6,16,amber,'right',true)
    layout=null
    if (!c) {
      text('Waiting for samples',w/2,h/2,muted)
      summary.textContent=readout.textContent=''
      return
    }
    const L=54,W=Math.max(1,w-L-24),R=L+W,T=42,B=Math.round(h*.46)
    const top=B+34,H=h-top-34,start=Math.max(0,elapsed-30),end=start+30
    const x=i=>L+i*W/c.bins, y=v=>B-(v-floor)*(B-T)/range
    const timeY=t=>top+(t-start)*H/30
    const last=Math.min(end,Math.max(elapsed,current?.t||0))
    layout={L,W,top,H,start,c}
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
    trace(current?.values,colour('mint'),[],1.6)
    ctx.restore()
    if (!current || current.type==='gap') text(current?'No sample':'Waiting for samples',L+W/2,(B+T)/2,ink)
    ctx.fillStyle=colour('inset');ctx.fillRect(L,top,W,H)
    ctx.save()
    ctx.beginPath();ctx.rect(L,top,W,H);ctx.clip()
    const gaps=waterfall(history,c,L,W,top,H,start,end,last)
    // A row can include many microsecond snapshots and holes. Use the
    // left margin for partial coverage so hatching cannot erase the peaks.
    const partial=new Set()
    for (const gap of gaps) {
      const Y=timeY(gap.start),height=timeY(gap.end)-Y
      if (height<1) {partial.add(Math.floor(Y));continue}
      ctx.fillStyle=colour('warning-bg');ctx.fillRect(L,Y,W,height)
      for (let j=L-height;j<R;j+=10) line(j,Y+height,j+height,Y,colour('warning-edge'))
      if (height>8) {
        ctx.fillStyle=colour('warning-bg')
        ctx.fillRect(L+W/2-66,Y+height/2-8,132,16)
        text('No sample · '+fixed(gap.end-gap.start)+' s',L+W/2,Y+height/2,amber,'center',true)
      }
    }
    ctx.restore()
    ctx.fillStyle=amber
    for (const y of partial) ctx.fillRect(L-5,y,4,1)
    for (let i=0;i<=3;i++) text(+((start+10*i).toFixed(1))+' s',L-7,timeY(start+i*10),muted,'right')
    if (last>start && last<end) line(L,timeY(last),R,timeY(last),colour('mint'))
    const gradient=ctx.createLinearGradient(L+40,0,R-40,0)
    stops.forEach((s,i)=>gradient.addColorStop(i/(stops.length-1),s))
    text(c.units,4,h-13,ink,'left',true)
    text(floor,L+32,h-13,muted,'right');text(floor+range,R-32,h-13,muted,'left')
    ctx.fillStyle=gradient;ctx.fillRect(L+40,h-17,W-80,8)

    if (cursor && (cursor.t<start || cursor.t>last || cursor.bin>=c.bins)) cursor=null
    const bin=cursor?.bin??Math.floor(c.bins/2), at=cursor?.historic?cursor.t:(current?.t??0)
    const event=cursor?.historic?history.findLast(e=>e.t<=at && at<e.t+e.dt):current
    if (cursor) {
      line(x(bin),T,x(bin),B,muted,[3,3])
      line(x(bin),top,x(bin),top+H,'#ffffffbb',[3,3])
      if (cursor.historic) line(L,timeY(at),R,timeY(at),'#ffffffbb',[3,3])
    }
    const value=event?.values?.[bin], held=peak?.[bin]
    const level=value==null?'No sample':value.toFixed(1)+' '+c.units
    readout.textContent=`${fixed(at)} s · ${+freq(c,bin).toFixed(6)} MHz · ${level} · bin ${bin}`+
      (held!=null && !cursor?.historic?' · held '+held.toFixed(1):'')
    const stats=[]
    if (history.length && history[0].t>start+.001) stats.push('History from '+fixed(history[0].t)+' s')
    if (current?.values) {
      const v=Math.max(...current.values),k=current.values.indexOf(v)
      stats.push('Peak '+v.toFixed(1)+' '+c.units+' at '+fixed(freq(c,k))+' MHz')
    } else if (current) stats.push('No sample')
    if (partial.size) stats.push('Partial coverage · amber edge')
    if (gaps.length) stats.push('Missing '+fixed(gaps.reduce((sum,g)=>sum+g.end-g.start,0))+' s in view')
    summary.textContent=stats.join(' · ')
  }

  function position(bin,t,historic) {
    cursor={bin:clamp(bin,layout.c.bins-1),t:Math.max(layout.start,Math.min(t,view.elapsed)),historic}
    paint()
    notify?.(cursor?.historic?cursor.t:view.elapsed)
  }
  function pointer(e) {
    if (!layout) return
    const {L,W,top,H,start,c}=layout
    const rect=canvas.getBoundingClientRect(), x=e.clientX-rect.left,y=e.clientY-rect.top
    if (x<L || x>L+W || y>top+H) return reset()
    const time=start+30*(y-top)/H
    if (time>view.elapsed) return reset()
    position(Math.round((x-L)*c.bins/W),y<top?view.elapsed:time,y>=top)
  }
  function reset() {
    if (!cursor) return
    cursor=null
    paint()
    notify?.(view.elapsed)
  }
  function keyboard(e) {
    if (!layout || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Escape'].includes(e.key)) return
    e.preventDefault()
    if (e.key==='Escape') return reset()
    let bin=cursor?.bin??Math.floor(layout.c.bins/2), t=cursor?.historic?cursor.t:view.elapsed
    if (e.key==='ArrowLeft' || e.key==='ArrowRight') {
      bin+=(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?10:1)
      position(bin,t,!!cursor?.historic)
    } else {
      const {history}=model
      const next=e.key==='ArrowUp'?history.findLast(item=>item.t<t):history.find(item=>item.t>t)
      position(bin,next?.t??(e.key==='ArrowUp'?layout.start:view.elapsed),!!next || e.key==='ArrowUp')
    }
  }
  function dispose() {
    observer?.disconnect()
    if (canvas) {
      canvas.removeEventListener('pointermove',pointer)
      canvas.removeEventListener('pointerleave',reset)
      canvas.removeEventListener('keydown',keyboard)
      canvas.removeEventListener('blur',reset)
    }
    canvas=observer=ctx=raster=pixels=lines=notify=model=view=cursor=layout=null
  }
  function mount(onCursor) {
    dispose()
    canvas=document.querySelector('#rf-plot')
    ctx=canvas.getContext('2d')
    raster=document.createElement('canvas')
    scale=palette()
    notify=onCursor
    canvas.addEventListener('pointermove',pointer)
    canvas.addEventListener('pointerleave',reset)
    canvas.addEventListener('keydown',keyboard)
    canvas.addEventListener('blur',reset)
    observer=new ResizeObserver(paint);observer.observe(canvas)
  }
  function draw(analyser,options) {
    if (!canvas) return
    if (!lines || view?.floor!==options.floor || view?.range!==options.range) lines=new WeakMap()
    if (model!==analyser || options.elapsed<view?.elapsed) cursor=null
    model=analyser;view={...options}
    paint()
  }
  return {html,mount,draw,dispose,strip}
})()
