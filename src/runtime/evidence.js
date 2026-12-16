import { workflowTextReferences } from './workflow-node-registry.ts'

const key = item => [item?.dataset_id, item?.document_id, item?.segment_id].join('/')

/** Bind references to this run's own search results, never to arbitrary Markdown IDs. */
export function previewEvidence(graph, events, answer, enabled) {
  if (!enabled || !answer || typeof answer !== 'string') return
  const nodes = new Map(graph.nodes.map(node => [node.id, node.data]))
  const finished = events.filter(event => event.name === 'NodeRunSucceededEvent')
  const refs = new Set(finished.flatMap(({ data }) => {
    const node = nodes.get(data.node_id)
    return node?.type === 'answer' ? workflowTextReferences(node.answer).map(([id]) => id) : []
  }))
  const hits = new Map()
  const context = new Set()
  let footer = '', numbered
  function remember(hit, used) {
    const meta = hit?.metadata
    if (!meta?.dataset_id || !meta.document_id || !meta.segment_id || typeof hit.content !== 'string') return
    const id = key(meta)
    const topics = meta.wiki?.topics
    hits.set(id, {
      dataset:String(meta.dataset_id), document:String(meta.document_id), segment:String(meta.segment_id),
      name:String(meta.document_name || hit.title || hit.name || meta.document_id),
      position:Number(meta.segment_position) || undefined, content:hit.content,
      topics:Array.isArray(topics) ? [...new Set(topics.filter(topic => typeof topic === 'string' && topic))].slice(0,4) : [],
    })
    if (used) context.add(id)
  }
  for (const { data } of finished) {
    const node = nodes.get(data.node_id)
    const out = data.node_run_result?.outputs
    if (node?.type === 'knowledge-retrieval' && Array.isArray(out?.result)) {
      for (const hit of out.result) remember(hit, false)
    }
    if (!refs.has(data.node_id)) continue
    if (node?.type === 'dsh-agent' && Array.isArray(out?.steps)) {
      for (const step of out.steps) {
        if (step.name === 'knowledge_search' && Array.isArray(step.result)) {
          for (const hit of step.result) remember(hit, true)
        }
      }
    }
    const suffix = typeof out?.references === 'string' && out.references.trim()
    if (suffix && answer.trimEnd().endsWith(suffix) && Array.isArray(out.sources)) {
      numbered = out.sources
      footer = suffix
    }
  }
  if (numbered?.length) {
    if (numbered.length > 50) return
    const items = new Map()
    for (const row of numbered) {
      const ref = row?.ref, hit = hits.get(key(row))
      if (!hit || !Number.isInteger(ref) || ref < 1 || ref > 50 || items.has(ref) || !footer.includes('['+ref+']')) return
      items.set(ref, { ...hit, ref, route:typeof row.route_labels === 'string' ? row.route_labels.slice(0,150) : '' })
    }
    return { items:[...items.values()].sort((a,b)=>a.ref-b.ref), footer }
  }
  for (const { name, data } of events) {
    if (name !== 'RetrieverResources' || !refs.has(data.node_id)) continue
    for (const resource of data.resources) {
      const id = key(resource)
      if (hits.get(id)?.content === resource.content && hits.has(id)) context.add(id)
    }
  }
  if (context.size) return { items:[...context].slice(0,50).map((id,index)=>({ ...hits.get(id), ref:index+1 })), footer:'' }
}
