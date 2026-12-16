import { useState } from 'react'
import { FileText, Network, X } from 'lucide-react'

function Subgraph({focus,items,t,select}) {
  const [topic,choose]=useState('')
  const nodes=focus.topics.map(title=>({title,links:items.filter(row=>row.dataset===focus.dataset && row.topics.includes(title))}))
    .sort((a,b)=>b.links.length-a.links.length)
  const active=nodes.find(row=>row.title===topic)??nodes[0]
  if(!active)return <p>{t('noTopics')}</p>
  const h=nodes.length*48
  return <>
    <div className="zs-topic-tree" style={{height:h}}>
      <svg viewBox={'0 0 100 '+h} preserveAspectRatio="none" aria-hidden="true">
        {nodes.map((row,i)=><path key={row.title} d={'M28 '+h/2+' C43 '+h/2+' 35 '+(24+i*48)+' 50 '+(24+i*48)}
          fill="none" stroke={row===active?'var(--zs-accent)':'var(--zs-line)'} strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
      </svg>
      <strong>{t('citeSegment')} {focus.position??focus.segment}</strong>
      <div>{nodes.map(row=><button type="button" key={row.title} title={row.title} aria-pressed={active===row}
        onClick={()=>choose(row.title)}>{row.title}</button>)}</div>
    </div>
    <div className="zs-cite-links">{active.title} · {t('citeRelated')}
      {active.links.map(row=><button type="button" key={row.ref} aria-pressed={row===focus} onClick={()=>select(row.ref)}>[{row.ref}]</button>)}
    </div>
  </>
}

export function Evidence({evidence:{items},t,selected,select,used}) {
  const cited=items.filter(row=>used.has(row.ref))
  const others=items.filter(row=>!used.has(row.ref))
  const docs=Map.groupBy(cited,row=>row.document)
  const focus=items.find(row=>row.ref===selected)
  const related=used.has(selected)?cited:others
  const graph=cited.find(row=>row.topics.length)
  return <section className="zs-evidence">
    {!!cited.length&&<header><b>{t('citeSources')}</b><span>{docs.size} {t('citeDocs')} · {cited.length} {t('citeChunks')}</span>
      {graph&&<button type="button" onClick={()=>select(graph.ref)}><Network size={14}/>{t('citeGraph')}</button>}</header>}
    {[...docs].map(([id,rows])=><div key={id} className="zs-cite-doc">
      <button type="button" title={rows[0].name} onClick={()=>select(rows[0].ref)}><FileText size={16}/><span>{rows[0].name}</span></button>
      {rows.map(row=><button type="button" key={row.ref} title={row.content.slice(0,120)} onClick={()=>select(row.ref)}>[{row.ref}]</button>)}
    </div>)}
    {!!others.length&&<details className="zs-steps"><summary>{t('moreHits')} · {others.length}</summary>
      {others.map(row=><button key={row.ref} type="button" onClick={()=>select(row.ref)}>[{row.ref}] {row.name}</button>)}
    </details>}
    {focus&&<dialog className="zs-cite-panel" aria-label={t('citeView')} ref={el=>{if(el&&!el.open)el.showModal()}}
      onCancel={()=>select(null)} onClick={e=>{if(e.target===e.currentTarget)select(null)}}>
      <div>
        <header><strong>{t('citeView')}</strong><button type="button" aria-label={t('close')} onClick={()=>select(null)}><X size={16}/></button></header>
        <div className="zs-cite-links">{related.map(row=><button type="button" key={row.ref} aria-pressed={row===focus}
          onClick={()=>select(row.ref)}>[{row.ref}]</button>)}</div>
        <h3>{focus.name}</h3>
        <small>{t('citeSegment')} {focus.position} · ID {focus.segment}{focus.route && ' · '+focus.route}</small>
        <h4>{t('citeGraph')}</h4>
        <Subgraph key={focus.ref} focus={focus} items={related} t={t} select={select}/>
        <h4>{t('citeText')}</h4>
        <blockquote key={focus.ref}>{focus.content}</blockquote>
      </div>
    </dialog>}
  </section>
}
