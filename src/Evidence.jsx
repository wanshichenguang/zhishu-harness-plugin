import { MarkdownText } from './controls.jsx'
import { SourceMap } from './SourceMap.tsx'
import { FileText, Network, X } from 'lucide-react'

const noImages = { allowRemote:false, resolve:() => undefined }

export function Evidence({evidence:{items},t,selected,select,used}) {
  const cited=items.filter(row=>used.has(row.ref))
  const others=items.filter(row=>!used.has(row.ref))
  const docs=Map.groupBy(cited,row=>row.document)
  const focus=items.find(row=>row.ref===selected)
  const related=used.has(selected)?cited:others
  const graph=cited.find(row=>row.topics.length) ?? others.find(row=>row.topics.length)
  return <section className="zs-evidence">
    {!!cited.length&&<header><b>{t('citeSources')}</b><span>{docs.size} {t('citeDocs')} · {cited.length} {t('citeChunks')}</span>
      {graph&&used.has(graph.ref)&&<button type="button" onClick={()=>select(graph.ref)}><Network size={14}/>{t('citeGraph')}</button>}</header>}
    {[...docs].map(([id,rows])=><div key={id} className="zs-cite-doc">
      <button type="button" title={rows[0].name} onClick={()=>select(rows[0].ref)}><FileText size={16}/><span>{rows[0].name}</span></button>
      {rows.map(row=><button type="button" key={row.ref} title={row.content.slice(0,120)} onClick={()=>select(row.ref)}>[{row.ref}]</button>)}
    </div>)}
    {graph&&!used.has(graph.ref)&&<button type="button" onClick={()=>select(graph.ref)}><Network size={14}/>{t('citeGraph')}</button>}
    {!!others.length&&<details className="zs-steps"><summary>{t(cited.length?'moreHits':'unusedSources')} · {others.length}</summary>
      {others.map(row=><button key={row.ref} type="button" onClick={()=>select(row.ref)}>[{row.ref}] {row.name} · {t('citeSegment')} {row.position ?? row.segment}</button>)}
    </details>}
    {focus&&<dialog className="zs-cite-panel" aria-label={t('citeView')} ref={el=>{if(el&&!el.open)el.showModal()}}
      onCancel={()=>select(null)} onClick={e=>{if(e.target===e.currentTarget)select(null)}}>
      <div>
        <header><strong>{t('citeView')}</strong><button type="button" aria-label={t('close')} onClick={()=>select(null)}><X size={16}/></button></header>
        <SourceMap focus={focus} items={related} select={select} labels={{
          viewSource:t('citeView'),sourceSegment:t('citeSegment'),sourceGraph:t('citeGraph'),sourceText:t('citeText'),
          noTopics:t('noTopics'),relatedSources:t('citeRelated'),topic:t('topic'),
        }}>
          <MarkdownText text={focus.content} pathImages={noImages}/>
        </SourceMap>
      </div>
    </dialog>}
  </section>
}
