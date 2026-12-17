import {useEffect,useMemo,useRef,useState} from 'react'
import {ArrowLeft,ArrowUpRight,FileText,Maximize2,Minimize2,Minus,Plus,Scan,Search} from 'lucide-react'
import {indexAtlas,layoutAtlas,MAX_DRAWN,type Point} from './atlas.ts'
import type {Translate} from './KnowledgeForms.tsx'
import type {KnowledgeApi,WikiMembership} from './knowledge-api.ts'
import css from './WikiAtlas.module.css'

declare const __ZHISHU_ATLAS_WORKER__: string
type Layout = ReturnType<typeof layoutAtlas>
type Props={id:string;api:KnowledgeApi;revision:number;pending:boolean;initialDoc:string;t:Translate;open:(name:string,doc:string)=>void}

/** Keep small graphs instantaneous. A superseded search cancels its worker and cannot replace newer results. */
function useAtlasLayout(points:Point[]) {
  const direct=useMemo(()=>points.length<=40 ? layoutAtlas(points) : undefined,[points])
  const [done,complete]=useState<{ points:Point[]; layout:Layout }>()
  useEffect(()=>{
    if (direct) return
    const visible=points.slice(0,MAX_DRAWN)
    const ids=new Set(visible.map(p=>p.id))
    const url=URL.createObjectURL(new Blob([__ZHISHU_ATLAS_WORKER__],{type:'text/javascript'}))
    let worker:Worker | undefined
    const fallback=()=>complete({points,layout:layoutAtlas(visible)})
    try {
      worker=new Worker(url)
      worker.onmessage=(event:MessageEvent<Layout>)=>{
        worker?.terminate()
        complete({points,layout:event.data})
      }
      worker.onerror=event=>{
        event.preventDefault()
        worker?.terminate()
        fallback()
      }
      worker.postMessage(visible.map(point=>({...point,links:new Map([...point.links].filter(([id])=>ids.has(id)))})))
    } catch {
      // Some hosts disallow workers created from a blob URL.
      worker?.terminate()
      fallback()
    }
    return ()=>{worker?.terminate();URL.revokeObjectURL(url)}
  },[direct,points])
  return direct ?? (done?.points===points ? done.layout : undefined)
}

export function WikiAtlas({id,api,revision,pending,initialDoc,t,open}:Props){
  const [rows,load]=useState<WikiMembership[]>()
  const [error,fail]=useState('')
  const [doc,filter]=useState(initialDoc)
  const [query,search]=useState('')
  const [selected,select]=useState('')
  const [local,focus]=useState(false)
  const [full,expand]=useState(false)
  useEffect(()=>{
    let active=true
    fail('')
    async function fetchGraph(){
      let cursor=''
      const all:WikiMembership[]=[]
      while(active){
        const page=await api.wikiGraph(id,cursor)
        if(!active)return
        all.push(...page.items)
        if(!page.more)break
        const next=page.items.at(-1)?.chunk_id
        if(!next||next===cursor)throw Error(t('graphFailed'))
        cursor=next
      }
      if(active)load(all)
    }
    void fetchGraph().catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  // Summaries can finish out of chunk order. Refresh the whole graph at batch completion, not on every progress poll.
  },[id,api,revision,pending,t])
  useEffect(()=>{
    if(!full)return
    function close(e:KeyboardEvent){if(e.key==='Escape')expand(false)}
    window.addEventListener('keydown',close)
    return ()=>window.removeEventListener('keydown',close)
  },[full])
  const docs=useMemo(()=>new Map(rows?.map(r=>[r.document_id,r.name])),[rows])
  const index=useMemo(()=>indexAtlas(rows??[],doc),[rows,doc])
  const current=index.byId.get(selected)
  const term=query.trim().toLowerCase()
  const matches=useMemo(()=>term?index.ranked.filter(n=>n.title.toLowerCase().includes(term)):index.ranked,[index,term])
  const shown=useMemo(()=>{
    if(local&&current)return [current,...index.ranked.filter(n=>current.links.has(n.id))]
    if(!term)return index.ranked
    const nearby=new Set(matches.slice(0,MAX_DRAWN).flatMap(n=>[...n.links.keys()]))
    return [...new Set([...matches,...index.ranked.filter(n=>nearby.has(n.id))])]
  },[index,matches,current,local,term])
  const layout=useAtlasLayout(shown)
  const links=useMemo(()=>current?index.ranked.filter(n=>current.links.has(n.id)).sort((a,b)=>
    current.links.get(b.id)!-current.links.get(a.id)!):matches,[index,current,matches])
  const reset=()=>{select('');focus(false);search('')}
  function pick(n:Point){
    select(n.id)
    if(!shown.slice(0,MAX_DRAWN).some(p=>p.id===n.id))focus(true)
  }
  if(error)return <p role="alert">{t('graphFailed')} · {error}</p>
  if(!rows)return <p>{t('graphLoading')}</p>
  if(!rows.length)return <p>{t('noResults')}</p>
  return <section className={css.atlas} data-expanded={full} aria-label={t('atlas')}>
    <header>
      <label><Search size={15}/><input type="search" aria-label={t('graphSearch')} placeholder={t('graphSearch')} value={query}
        onChange={e=>{select('');focus(false);search(e.target.value)}}/></label>
      <select value={doc} aria-label={t('allSources')} onChange={e=>{reset();filter(e.target.value)}}>
        <option value="">{t('allSources')} · {docs.size}</option>
        {Array.from(docs,([key,name])=><option key={key} value={key}>{name} · #{key}</option>)}
      </select>
      <button type="button" title={t(full?'graphExit':'graphFull')} aria-label={t(full?'graphExit':'graphFull')} onClick={()=>expand(!full)}>
        {full?<Minimize2 size={16}/>:<Maximize2 size={16}/>}
      </button>
    </header>
    <div className={css.body}>
      {layout?<NetworkView {...{layout,current,pick,t}} clear={reset}/>:<div className={css.map}><p role="status">{t('graphLoading')}</p></div>}
      <aside>
        {current?<div className={css.selection}>
          <button onClick={reset}><ArrowLeft size={14}/>{t('graphReturn')}</button>
          <h3>{current.title}</h3>
          <p>{t('wikiCount')} {current.count} · {current.doc?'#'+current.id.slice(2):t('wikiDocs')+' '+links.filter(n=>n.doc).length}</p>
          <button className={css.visit} onClick={()=>current.doc?(filter(current.id.slice(2)),reset()):open(current.title,doc)}>
            {t(current.doc?'graphFilter':'graphRead')}<ArrowUpRight size={15}/>
          </button>
          <label><input type="checkbox" checked={local} onChange={e=>focus(e.target.checked)}/>{t('graphFocus')}</label>
        </div>:null}
        <div className={css.index} key={selected+query}>
          {links.length===0&&<p>{t('noResults')}</p>}
          {[false,true].map(isDoc=>{
            const items=links.filter(n=>n.doc===isDoc)
            return items.length>0&&<section key={String(isDoc)}>
              <h4>{t(isDoc?'docNodes':current&&!current.doc?'linked':'topicIndex')} · {items.length}<small>{t(current?'graphEdges':'wikiCount')}</small></h4>
              {items.slice(0,MAX_DRAWN).map(n=><button key={n.id} title={n.title} onClick={()=>pick(n)}>
                {isDoc?<FileText size={14}/>:<i/>}<span>{n.title}</span>{isDoc&&<small>#{n.id.slice(2)}</small>}
                <small>{current?.links.get(n.id)??n.count}</small></button>)}
            </section>
          })}
        </div>
      </aside>
    </div>
    <footer><i/>{t('topicIndex')} {index.ranked.filter(n=>!n.doc).length}<FileText size={14}/>{t('docNodes')} {doc?1:docs.size}
      <small>{t('graphHint')} {shown.length>MAX_DRAWN&&t('graphLimited')+' '+MAX_DRAWN+' / '+shown.length}</small></footer>
  </section>
}

function NetworkView({layout,current,pick,t,clear}:{layout:Layout;current?:Point;pick:(p:Point)=>void;t:Translate;clear:()=>void}){
  const canvas=useRef<SVGSVGElement>(null)
  const [hover,mark]=useState('')
  const [view,move]=useState({x:0,y:0,k:1})
  const drag=useRef<{x:number;y:number;moved:boolean}|null>(null)
  const {nodes,edges,left,top,width,height}=layout
  const fit=()=>move({x:0,y:0,k:1})
  useEffect(fit,[layout])
  function zoom(factor:number,dx=0,dy=0){
    move(old=>{
      const k=Math.max(.35,Math.min(7,old.k*factor))
      return {k,x:dx+(old.x-dx)*k/old.k,y:dy+(old.y-dy)*k/old.k}
    })
  }
  useEffect(()=>{
    const el=canvas.current!
    const wheel=(e:WheelEvent)=>{
      e.preventDefault()
      const rect=el.getBoundingClientRect(),scale=Math.min(rect.width/width,rect.height/height)
      zoom(e.deltaY<0?1.15:1/1.15,(e.clientX-rect.left-rect.width/2)/scale,(e.clientY-rect.top-rect.height/2)/scale)
    }
    el.addEventListener('wheel',wheel,{passive:false})
    return ()=>el.removeEventListener('wheel',wheel)
  },[width,height])
  const active=nodes.find(n=>n.id===hover)??current
  const focus=active?.id
  const size=Math.max(10,width/53,height/31)/Math.pow(view.k,.55)
  const boxes:{x:number;y:number;w:number}[]=[]
  return <div className={css.map}>
    <svg ref={canvas} className={css.svg} viewBox={[-width/2,-height/2,width,height].join(' ')}
      onPointerDown={e=>{
        drag.current={x:e.clientX,y:e.clientY,moved:false}
        if(e.target===e.currentTarget)e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e=>{
        const start=drag.current
        if(!start||!e.buttons)return
        const dx=e.clientX-start.x,dy=e.clientY-start.y
        if(!start.moved&&Math.hypot(dx,dy)<4)return
        e.currentTarget.setPointerCapture(e.pointerId)
        const scale=e.currentTarget.getScreenCTM()?.a||1
        move(v=>({...v,x:v.x+dx/scale,y:v.y+dy/scale}))
        drag.current={x:e.clientX,y:e.clientY,moved:true}
      }}
      onPointerCancel={()=>{drag.current=null}}
      onClick={e=>{if(!drag.current?.moved&&e.target===e.currentTarget)clear();drag.current=null}}>
      <g transform={'translate('+view.x+' '+view.y+') scale('+view.k+') translate('+(-left-width/2)+' '+(-top-height/2)+')'}>
        {edges.map(({source,target,weight,doc},i)=>{
          const hit=focus===source.id||focus===target.id
          return <line key={i} x1={source.x} x2={target.x} y1={source.y} y2={target.y} pointerEvents="none"
            stroke={doc?'#678acf':'#329f92'} strokeDasharray={doc?'4 5':undefined} strokeWidth={(hit?2:1)*Math.min(4,Math.sqrt(weight))}
            opacity={hit?.95:active?.09:doc?.45:.55}/>
        })}
        {nodes.map((n,i)=>{
          const hit=n.id===focus,near=hit||active?.links.has(n.id)
          const title=n.title.length>13?n.title.slice(0,12)+'…':n.title
          const box={x:n.x,y:n.y+n.r+size*1.3,w:title.length*size*.48}
          const label=hit||(i<38*view.k||near)&&!boxes.some(b=>Math.abs(b.y-box.y)<size*1.35&&Math.abs(b.x-box.x)<box.w+b.w+6)
          if(label)boxes.push(box)
          return <g key={n.id} data-point={n.id} opacity={active&&!near?.19:1} transform={'translate('+n.x+' '+n.y+')'}
            onMouseEnter={()=>mark(n.id)} onMouseLeave={()=>mark('')} onClick={()=>{if(!drag.current?.moved)pick(n)}} style={{cursor:'pointer'}}>
            <title>{n.title+' · '+n.count}</title>
            <circle r={n.r+5} fill={n.doc?'#4c78d3':'#09897d'} fillOpacity={hit?.24:.09}/>
            <circle r={n.r} fill={n.doc?'#507cd2':hit?'#065b55':'#149586'} stroke="var(--zs-paper)" strokeWidth={1.8}/>
            {n.doc&&<FileText color="white" x={-n.r*.61} y={-n.r*.61} size={n.r*1.22}/>}
            {label&&<text textAnchor="middle" y={box.y-n.y} fontSize={size} fontWeight={near?650:500}
              fill="currentColor" stroke="var(--zs-paper)" strokeWidth={3} paintOrder="stroke">{title}</text>}
          </g>
        })}
      </g>
    </svg>
    {!nodes.length&&<p>{t('noResults')}</p>}
    <div className={css.controls}>
      <button title={t('graphZoomOut')} onClick={()=>zoom(.8)}><Minus size={15}/></button>
      <small>{Math.round(view.k*100)}%</small>
      <button title={t('graphZoomIn')} onClick={()=>zoom(1.25)}><Plus size={15}/></button>
      <button title={t('graphFit')} onClick={fit}><Scan size={15}/></button>
    </div>
  </div>
}
