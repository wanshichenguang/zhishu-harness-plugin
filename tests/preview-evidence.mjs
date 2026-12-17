import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewEvidence } from '../src/runtime/evidence.js'

const graph = {
  nodes: [
    { id: 'lookup', data: { type: 'knowledge-retrieval' } },
    { id: 'compose', data: { type: 'code' } },
    { id: 'model', data: { type: 'llm' } },
    { id: 'reply', data: { type: 'answer', answer: '{{#model.text#}}\n{{#compose.references#}}' } },
  ],
}
const metadata = { dataset_id: 10, document_id: 7, segment_id: 450, wiki: { topics: ['A','B','A'] } }
const footer = 'References:\n[1] Example'
const answer = 'Example [1].\n' + footer
function events(sources, bindings) {
  return [
    ['lookup', { result: [{ content: 'Primary text', metadata }] }],
    ['compose', { sources, references: footer }],
    ['model', { text: 'Example [1].' }, { citationSources: bindings }],
    ['reply', { answer }],
  ].map(([node_id, outputs, process_data]) => ({
    name: 'NodeRunSucceededEvent', data: { node_id, node_run_result: { outputs, process_data } },
  }))
}

test('Preview resolves an explicit appendix to a single source section with the actual retrieved passage', () => {
  const rows = [{ ...metadata, ref: 1 }]
  const result = previewEvidence(graph, events(rows), answer, true)
  assert.equal(result.body, 'Example [1].')
  assert.equal(result.items[0].content, 'Primary text')
  assert.deepEqual(result.items[0].topics, ['A','B'])
  assert.equal(previewEvidence(graph, events(rows), answer, false), undefined)
  assert.equal(previewEvidence({ ...graph, citationsEnabled:false }, events(rows), answer, true), undefined)
  assert.equal(previewEvidence(graph, events(rows), answer + ' continued', true), undefined)
  assert.equal(previewEvidence(graph, events([...rows,...rows]), answer, true), undefined)
  assert.equal(previewEvidence(graph, events([{ ...rows[0], segment_id: 451 }]), answer, true), undefined)
})

test('Native bindings take priority over appendix numbering, and a model-authored footer remains intact', () => {
  const native = [{ ...metadata, ref: 2 }]
  const explicit = events([{ ...metadata, ref:1 }], native)
  assert.deepEqual(previewEvidence(graph, explicit, answer, true).items.map(row=>row.ref), [2])
  const plain = { nodes: [...graph.nodes.slice(0,-1), { id: 'reply', data: { type:'answer', answer:'{{#model.text#}}' } }] }
  assert.equal(previewEvidence(plain, explicit, answer, true).body, undefined)
})
