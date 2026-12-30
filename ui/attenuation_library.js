// This page reads summaries from the current workspace. A new material takes
// explicit links to evidence, never a best guess based on the name.
const AttLibrary=(()=>{
  const materials=()=>doc.attenuation?.materials || []
  const profiles=()=>doc.attenuation?.profiles || []
  const {methods,bands}=AttFiles
  const selected=new Set()
  // The search and sort controls only change the view. Cache derived values
  // until the next page render, when the underlying profiles may have changed.
  const summaries=new Map()
  let options,pending

  function reset() {
    options={query:'',category:'',sort:'modified',band:''}
    selected.clear()
    summaries.clear()
    pending=null
  }
  reset()

  function label(m) {
    return [m.name,m.category,m.thickness && m.thickness+' mm',methods[m.method]].filter(Boolean).join(' · ')
  }
  function rows(m) {
    if (!summaries.has(m)) {
      const {local,imported,assessments}=AttFiles.summaries(m,profiles())
      const values=[...local.map(s=>({...s,origin:'Linked'})),...imported.map(s=>({...s,origin:'Imported'}))]
      summaries.set(m,{values,assessments})
    }
    return summaries.get(m)
  }
  function median(s) { return s.median.toFixed(1)+' dB' }

  function comparison(list) {
    const lines=list.map(({m,values})=>{
      const title=`<tr><th scope="row">${esc(m.name)}</th><td>${fmt(m.thickness,' mm')}</td><td>${esc(methods[m.method])}</td>`
      if (!values.length) return title+'<td colspan="6">No included measurements</td></tr>'
      return values.map(s=>`${title}<td>${esc(s.band)} GHz</td><td><b>${median(s)}</b></td>
        <td>${s.count}</td><td>${s.spread.toFixed(1)} dB</td>
        <td>${esc(s.quality)}</td><td>${esc(s.origin)} · ${esc(s.source)}</td></tr>`).join('')
    }).join('')
    return `<div class="lab-scroll" tabindex="0"><table><thead><tr>
      <th>Material</th><th>Thickness</th><th>Method</th><th>Band</th><th>Median</th><th>Pairs</th><th>Spread</th><th>Stability</th><th>Source</th>
      </tr></thead><tbody>${lines}</tbody></table></div>`
  }

  function entry({m,i,values,assessments}) {
    const links=m.profileIds.map((id,n)=>{
      const p=profiles().findIndex(x=>x.id===id), profile=profiles()[p]
      return `<div class="split al-evidence"><span>${esc(label(profile))} · ${esc(profile.location)} · ${esc(profile.created)}</span>
        <div class="row">${btn('alView:'+p,'Open profile','right')}${btn('alUnlink:'+i+','+n,'Unlink')}</div></div>`
    }).join('')
    return `<article class="panel lab-card">
      <div class="al-entry">
        <div>
          <label class="check"><input type="checkbox" data-al-check="${i}" ${selected.has(m.id)?'checked':''}>
            <strong>${esc(m.name)}</strong></label>
          <div class="sub">${esc([m.category,m.thickness && m.thickness+' mm',methods[m.method],m.location].filter(Boolean).join(' · '))}</div>
        </div>
        ${bands.map(b=>{
          const linked=values.find(s=>s.band===b && s.origin==='Linked')
          const imported=values.filter(s=>s.band===b && s.origin==='Imported')
          const main=linked || (imported.length===1 && imported[0])
          const status=assessments.find(s=>s.band===b)?.quality || 'Unmeasured'
          return `<div class="al-band"><small>${b} GHz</small><strong>${main?median(main):'–'}</strong>
            <small>${linked?linked.count+' linked · '+esc(linked.quality):imported.length?imported.length+' imported':esc(status)}</small>
            ${imported.length && linked?'<small>'+imported.length+' imported below</small>':''}</div>`
        }).join('')}
      </div>
      <details class="al-info"><summary>Details and evidence · ${m.profileIds.length} linked · ${m.imported.length} imported</summary>
        <p>${esc([m.description,m.construction,m.notes].filter(Boolean).join(' · '))}</p>
        <small>Created ${esc(m.created)} · Modified ${esc(m.modified)} · ${esc(m.id)}</small>
        ${comparison([{m,values}])}
        ${assessments.map(s=>`<p>Linked · ${esc(s.band)} GHz · ${esc(s.quality)} · ${esc(s.reasons.join(' '))}</p>`).join('')}
        ${links}
      </details>
      <div class="row">${btn('alEdit:'+i,'Edit','sliders')}${btn('alDuplicate:'+i,'Duplicate','plus')}${btn('alDelete:'+i,'Delete','','text')}</div>
    </article>`
  }
  function list() {
    const needle=searchText(options.query.trim())
    const all=materials().map((m,i)=>({m,i})).filter(({m})=>
      (!options.category || m.category===options.category) &&
      searchText([label(m),m.location,m.construction,m.description,m.notes].join(' ')).includes(needle))
      .map(item=>({...item,...rows(item.m)}))
      .filter(({values})=>!options.band || values.some(s=>s.band===options.band))
    all.sort(({m:a},{m:b})=>options.sort==='name'?a.name.localeCompare(b.name,'en-GB'):
      options.sort==='thickness'?(a.thickness??Infinity)-(b.thickness??Infinity):b.modified.localeCompare(a.modified))
    const chosen=all.filter(({m})=>selected.has(m.id))
    const compare=chosen.length>=2 ? `<section class="panel lab-card"><h2>Compare selected materials</h2>
      ${comparison(chosen)}<p>Check method, construction and radio settings before comparing. Only measured bands are listed.</p></section>` : ''
    return `<div class="split al-count"><small role="status">${all.length} of ${materials().length} materials · ${selected.size} selected</small>
      ${selected.size?btn('alClear','Clear selection','','text'):''}</div>`+compare+
      (all.length?all.map(entry).join(''):empty('No matches. Change the filters to show more materials.'))
  }
  function render() {
    summaries.clear()
    const items=materials()
    const categories=[...new Set(items.map(m=>m.category).filter(Boolean))].sort()
    if (!categories.includes(options.category)) options.category=''
    const tools=btn('alBack','Profiler','arrow')+(isDemo()?'':btn('save','Save workspace','save')+btn('alImport','Import JSON','folder')+
      btn('alExport','Export','export','',items.length?'':'disabled')+btn('alNew','New material','plus','primary'))
    const title=heading('Material library','Attenuation Profiler · '+esc(doc.name)+' · <span id="lab-saved">'+labSaveStatus()+'</span>',tools)
    if (isDemo()) return title+alertBox('Simulated evidence stays outside the field library. Open a field workspace or start Beacon with --lab to manage materials.')
    if (!items.length) return title+`<section class="panel lab-card"><h2>Keep observed losses with their evidence</h2>
      <p>Choose Save to material library in a field profile, create a material here or import a portable JSON library. Each workspace starts with an empty library.</p></section>`
    return `<div class="lab al-library">${title}
      <section class="panel lab-card"><div class="lab-grid">
        <label>Find material<input id="al-query" placeholder="Name, construction or location" value="${esc(options.query)}"></label>
        <label>Category${select('al-filter-category',[['','All categories'],...categories.map(c=>[c,c])],options.category,'Category')}</label>
        <label>Band${select('al-band',[['','All bands'],...bands.map(b=>[b,b+' GHz'])],options.band,'Band')}</label>
        <label>Sort by${select('al-sort',[['modified','Last modified'],['name','Name'],['thickness','Thickness']],options.sort,'Sort by')}</label>
      </div><p>Tick materials to compare visible entries or export your selection. Each band shows the median observed loss of included pairs from linked profiles.
      Imported summaries are unverified and stay separate. Expand an entry to inspect the evidence.</p></section>
      <div id="al-list">${list()}</div></div>`
  }

  document.addEventListener('input',event=>{
    const {id,value,dataset,checked}=event.target
    if (!$('#al-list')) return
    if (dataset.alCheck!=null) {
      const m=materials()[dataset.alCheck]
      if (checked) selected.add(m.id)
      else selected.delete(m.id)
    } else if (['al-query','al-filter-category','al-band','al-sort'].includes(id)) options[id.split('-').at(-1)]=value
    else return
    $('#al-list').innerHTML=list()
    if (dataset.alCheck!=null) $('#al-list [data-al-check="'+dataset.alCheck+'"]')?.focus({preventScroll:true})
  })

  function edit(m={},original=null,profile=null) {
    pending={original,profile}
    const field=(key,title,attrs='')=>`<label>${title}<input id="al-${key}" maxlength="200" ${attrs} value="${esc(m[key])}"></label>`
    const text=(key,title)=>`<label>${title}<textarea id="al-${key}" maxlength="2000">${esc(m[key])}</textarea></label>`
    const evidence=profile?`<p>Link this new material to ${esc(profile.name)}. Future measurements and exclusions in this profile will update its estimates.</p>`:
      original?'<p>Edits apply to this library entry. The original profile details and measurements stay unchanged.</p>':
      m.id?'<p>This copies material details only. Link fresh evidence from a profile.</p>':''
    modal(original?'Edit material':m.id?'Duplicate material':'New material',evidence+
      `<div class="lab-grid">${field('name','Material name','required')}${field('category','Category','required')}
        ${field('thickness','Thickness (mm)','type="number" min="0" step="any"')}
        <label>Method${select('al-method',Object.entries(methods),m.method || 'sides','Method')}</label>
        ${field('location','Location')}</div>
        ${text('description','Description')}${text('construction','Construction notes')}${text('notes','Notes')}`,
      btn('close','Cancel')+btn('alApply',original?'Apply changes':'Create material','check','primary'),true)
  }

  async function commit(next,message) {
    if (isDemo()) throw Error('Open a field workspace to edit materials.')
    const owner=doc
    const extension={version:1,profiles:profiles(),materials:next}
    working=true
    try {
      if (desktop) await api().flow_check({...doc,attenuation:extension})
      if (doc!==owner) return
      AttUI.store().materials=next
      pending=null
      dlg.close()
      changed()
      draw()
      toast(message)
    } finally {working=false}
  }
  function apply() {
    const {original,profile}=pending
    const now=clock()
    const m={...(original || {id:labId(),created:now,profileIds:profile?[profile.id]:[],imported:[]}),modified:now}
    for (const el of $$('dialog [id^="al-"]')) {
      if (!el.reportValidity()) return
      const value=el.value.trim()
      if (el.required && !value) throw Error('Enter a material name and category.')
      m[el.id.slice(3)]=el.type==='number'?(value?Number(value):null):value
    }
    if (m.thickness!=null && !(m.thickness>0)) throw Error('Use a positive thickness or leave it blank.')
    const next=original?materials().map(item=>item===original?m:item):[...materials(),m]
    return commit(next,original?'Material updated.':'Material added to this workspace.')
  }
  function save(profile) {
    if (isDemo() || profile.simulated) throw Error('Only field profiles can be linked to materials.')
    pending={profile}
    const choices=materials().map((m,i)=>[i,m]).filter(([,m])=>!m.profileIds.includes(profile.id))
    modal('Save to material library',`<p>${esc(label({...profile,name:profile.material}))}</p>
      <p>Create a separate entry or choose an existing material. Link only matching construction, thickness and geometry.
      All included measurements in this profile will contribute. Later changes update the library.</p>`+
      (choices.length?`<label>Existing material${select('al-existing',[['','Choose a material'],...choices.map(([i,m])=>
        [i,label(m)+' · '+m.location+' · '+m.id.slice(0,8)])],'','Existing material')}</label>`:''),
      btn('close','Cancel')+(choices.length?btn('alLink','Link profile','check'):'')+btn('alCreate','New material','plus','primary'),true)
  }
  function relink(m,ids) {
    const next=materials().map(item=>item===m?{...m,profileIds:ids,modified:clock()}:item)
    return commit(next,'Material evidence updated.')
  }

  async function load() {
    if (!desktop || isDemo()) return needApp()
    busy('Import material library','Choose a Beacon JSON library up to 8 MiB.',false)
    let text
    try {text=await api().attenuation_import()}
    finally {endBusy()}
    if (text==null) return
    const items=AttFiles.parse(text,materials().length)
    pending={items}
    modal('Review imported materials',`<p>Add ${items.length} new entries with fresh IDs. Identical names stay separate.
      These summaries have no local source evidence. Their values and stability ratings are unverified.</p>
      <div class="al-preview">${items.map(m=>`<p><b>${esc(label(m))}</b> · ${m.imported.length} summaries</p>`).join('')}</div>`,
      btn('close','Cancel')+btn('alConfirm','Import materials','check','primary'),true)
  }
  function exportDialog(profile=null) {
    const items=materials().filter(m=>!selected.size || selected.has(m.id))
    pending=profile?{profile}:{items}
    const subject=profile?labBadge(profile)+`<p>${esc(profile.name)} · ${profile.pairs.length} pairs. The raw CSV includes retained attempts and rejected observations.
      Open the HTML report in a browser to print or save as PDF.</p>`:
      `<p>Export ${items.length} ${selected.size?'selected':'workspace'} materials, including entries hidden by filters.
        JSON carries observed summaries between projects. CSV gives one row per band and evidence source for manual entry into a design tool.
        The original readings stay in this workspace.</p>`
    const privacy=profile?'Replace network and adapter identifiers and omit names, dates, timestamps, places, notes and other free text':
      'Replace material names and omit categories, descriptions and construction notes'
    const controls=profile?btn('alWrite:csv','Summary CSV','export')+btn('alWrite:raw','Raw CSV','export')+btn('alWrite:html','Printable HTML','export','primary'):
      btn('alWrite:materials','Material summary CSV','export')+btn('alWrite:json','Portable JSON','export','primary')
    modal(profile?'Export profile':'Export material library',subject+
      `<label class="check"><input id="al-redact" type="checkbox" checked>${privacy}</label>
      <p>Review before sharing. ${profile?'Redacted profiles keep durations and measurements. Unredacted files may identify customers and networks.':
        'Even without redaction, library files omit project and radio identifiers, location fields and general notes. Check remaining text for customer details.'}</p>`,controls,true)
  }
  async function write(kind) {
    const {profile,items}=pending
    const redact=$('#al-redact').checked
    const content=profile?AttFiles.profile(profile,kind,redact):AttFiles.library(items,profiles(),kind,redact)
    const format=kind==='materials'?'material-csv':'attenuation-'+kind
    dlg.close()
    pending=null
    if (!desktop) return labWrite(profile,kind==='html'?'html':'csv',content)
    busy('Export file','Choose where to save the file.',false)
    try { if (await api().lab_export(format,content,!!profile?.simulated)) toast('Export saved.') }
    finally {endBusy()}
  }
  function action(cmd,arg) {
    const items=materials(), m=items[arg]
    if (cmd==='alBack') return AttUI.home()
    if (cmd==='alWrite') return write(arg)
    if (isDemo()) return
    switch (cmd) {
      case 'alClear': selected.clear();draw();return
      case 'alView': return AttUI.review(profiles()[arg].id)
      case 'alNew': return edit()
      case 'alEdit': return edit(m,m)
      case 'alDuplicate': return edit({...m,name:(m.name+' copy').slice(0,200)})
      case 'alCreate': {
        const p=pending.profile
        return edit({name:p.material,category:p.category,thickness:p.thickness,construction:p.construction,
          method:p.method,location:p.location,notes:p.notes},null,p)
      }
      case 'alApply': return apply()
      case 'alLink': {
        const item=items[$('#al-existing').value], p=pending.profile
        if (!item) throw Error('Choose an existing material or create a new entry.')
        if (item.profileIds.includes(p.id)) throw Error('This profile is already linked.')
        if ((item.method!==p.method || item.thickness!==p.thickness || item.construction!==p.construction) &&
            !confirm('Method, thickness or construction differs. Combine the linked field measurements anyway?')) return
        return relink(item,[...item.profileIds,p.id])
      }
      case 'alUnlink': {
        const [i,n]=arg.split(',').map(Number)
        if (confirm('Unlink this profile? Its measurements will remain in the workspace.'))
          return relink(items[i],items[i].profileIds.filter((_,index)=>index!==n))
        return
      }
      case 'alDelete':
        if (!confirm('Delete “'+m.name+'” and its imported summaries? Linked profiles will stay in the workspace.')) return
        selected.delete(m.id)
        return commit(items.filter(item=>item!==m),'Material removed.')
      case 'alExport': return exportDialog()
      case 'alImport': return load()
      case 'alConfirm': return commit([...items,...pending.items],'Imported materials added separately.')
    }
  }
  return {render,action,reset,save,export:exportDialog}
})()
