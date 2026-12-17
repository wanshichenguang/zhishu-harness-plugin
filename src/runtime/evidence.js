import { workflowTextReferences } from './workflow-node-registry.ts'

const key = item => [item?.dataset_id, item?.document_id, item?.segment_id].join('/')

/** Bind references to this run's own search results, never to arbitrary Markdown IDs. */
export function previewEvidence(graph, events, answer, enabled) {
  if (!enabled || graph.citationsEnabled === false || !answer || typeof answer !== 'string') return
  const nodes = new Map(graph.nodes.map(node => [node.id, node.data]))
  const finished = events.filter(event => event.name === 'NodeRunSucceededEvent')
  const appendices = new Set()
  const refs = new Set(finished.flatMap(({ data }) => {
    const node = nodes.get(data.node_id)
    if (node?.type !== 'answer') return []
    const footer = /\{\{#([^\s.#]+)\.references#\}\}\s*$/.exec(node.answer)
    if (footer && nodes.get(footer[1])?.type === 'code') appendices.add(footer[1])
    return workflowTextReferences(node.answer).map(([id]) => id)
  }))
  const hits = new Map()
  const sources = new Map()
  let appendix
  function include(rows, mapping = sources) {
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (Number.isInteger(row?.ref) && row.ref > 0 && row.ref <= 50 && row.dataset_id && row.document_id && row.segment_id)
        mapping.set(row.ref, key(row))
    }
  }
  function remember(hit) {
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
  }
  for (const { data } of finished) {
    const node = nodes.get(data.node_id)
    const result = data.node_run_result
    if (node?.type === 'knowledge-retrieval' && Array.isArray(result?.outputs?.result)) {
      result.outputs.result.forEach(remember)
    }
    if (!refs.has(data.node_id)) continue
    if (appendices.has(data.node_id)) {
      const { sources: rows, references } = result?.outputs ?? {}
      if (Array.isArray(rows) && rows.length && rows.length <= 50 && typeof references === 'string' &&
          references.trim() && answer.trimEnd().endsWith(references.trimEnd())) {
        const body = answer.trimEnd().slice(0, -references.trimEnd().length).trimEnd()
        const mapping = new Map()
        include(rows, mapping)
        if (body && mapping.size === rows.length) appendix = { body, mapping }
      }
    }
    if (node?.type === 'llm') include(result?.process_data?.citationSources)
    if (node?.type === 'dsh-agent') {
      for (const step of result?.outputs?.steps ?? []) {
        if (step.name !== 'knowledge_search' || !Array.isArray(step.result)) continue
        step.result.forEach(remember)
        include(step.sources)
      }
    }
  }
  const bindings = sources.size ? sources : appendix?.mapping
  if (!bindings) return
  const items = [...bindings].sort(([a],[b])=>a-b).flatMap(([ref,id])=>hits.has(id)?[{ ...hits.get(id), ref }]:[])
  if (items.length) return { items, ...(appendix && { body: appendix.body }) }
}
