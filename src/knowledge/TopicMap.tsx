/** Show document evidence and topic co-occurrence for one page of citations. */
import ReactFlow, { Background, Controls, Position, type Node, type Edge } from 'reactflow'
import { FileText, Network, Tags } from 'lucide-react'
import type { WikiPage } from './knowledge-api.ts'
import type { Translate } from './KnowledgeForms.tsx'
import css from './KnowledgePage.module.css'

type Props = {
  topic: string
  sources: NonNullable<WikiPage['sources']>
  documentId: string
  filterDocument: (id: string) => void
  open: (topic: string) => void
  t: Translate
}

/** Keep document IDs separate even when file names coincide. */
export function TopicMap({ topic, sources, documentId, filterDocument, open, t }: Props) {
  const docs = new Map<string, string>()
  const related = new Map<string, number>()
  for (const row of sources) {
    docs.set(row.document_id, row.name)
    if (documentId && documentId !== row.document_id) continue
    for (const name of row.topics) {
      if (name !== topic) related.set(name, (related.get(name) ?? 0) + 1)
    }
  }
  const nodes: Node[] = []
  const edges: Edge[] = []
  function add(id: string, title: string, x: number, y: number, count: number) {
    const Glyph = x < 0 ? FileText : x > 0 ? Tags : Network
    const selected = x === 0 || id === 'doc:' + documentId
    nodes.push({ id, position: { x, y }, sourcePosition: Position.Right, targetPosition: Position.Left,
      type: x < 0 ? 'input' : x > 0 ? 'output' : 'default',
      style: { width: 192, borderRadius: 7, padding: 10, fontSize: 13,
        background: selected ? 'var(--zs-accent)' : 'var(--dsw-alias-bg-base,white)',
        borderColor: selected ? 'var(--zs-accent)' : 'var(--zs-line)',
        color: selected ? 'white' : x < 0 ? '#365b9b' : '#08756a' },
      data: { label: <span className={css.mapLabel} title={title}><Glyph size={16}/><span>{title}</span>{count}</span> } })
    if (x) edges.push({id, source: x < 0 ? id : 'hub', target: x < 0 ? 'hub' : id,
      style: {stroke: x < 0 ? '#89a4d1' : '#65aea6', strokeWidth: 1.5} })
  }
  const focus = (id: string) => filterDocument(documentId === id ? '' : id)
  add('hub', topic, 0, 0, sources.length)
  Array.from(docs).forEach(([id, name], i) => add('doc:' + id, '#' + id + ' · ' + name, -274, (i-(docs.size-1)/2)*66,
    sources.filter(s => s.document_id === id).length))
  Array.from(related).sort((a,b) => b[1]-a[1]).forEach(([name, count], i) =>
    add('topic:' + name, name, 274, (i-(related.size-1)/2)*66, count))
  return <section className={css.map}>
    <div className={css.toolbar}>
      <strong>{t('graph')}</strong>
      <span>{t('pageSources')} · {docs.size}</span><span>{t('linked')} · {related.size}</span>
      <select aria-label={t('pageSources')} value={documentId} onChange={e => filterDocument(e.target.value)}>
        <option value="">{t('allSources')}</option>
        {Array.from(docs, ([id,name]) => <option key={id} value={id}>{name} · #{id}</option>)}
      </select>
    </div>
    <div style={{height: Math.min(460, Math.max(245, 72 * Math.max(docs.size, related.size)))}}>
      <ReactFlow key={topic+documentId+sources[0]?.chunk_id} nodes={nodes} edges={edges}
        nodesConnectable={false} nodesDraggable={false} deleteKeyCode={null}
        fitView fitViewOptions={{padding:0.12,minZoom:0.55,maxZoom:1.1}} minZoom={0.1}
        onNodeClick={(_,node) => node.id.startsWith('doc:') ? focus(node.id.slice(4)) :
          node.id === 'hub' ? filterDocument('') : open(node.id.slice(6))}>
        <Background gap={18} color="#c5d6d6"/><Controls showInteractive={false}/>
      </ReactFlow>
    </div>
  </section>
}
