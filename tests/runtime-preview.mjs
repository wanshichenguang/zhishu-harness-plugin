/** Exercise the preview stream, stored traces and compiled child defaults through the studio API. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mountStudio } from '../studio.js'
import { parse } from 'yaml'

const folder = mkdtempSync(join(tmpdir(), 'zhishu-preview-'))
const originalFetch = globalThis.fetch
process.env.DSH_HOME = folder
const factory = mountStudio({ effect() {}, skills: { register: () => () => {} } })
const adapter = {}
const studio = factory.open({ base: 'http://example.test', controller: new AbortController(), user: { id: 'test' },
  catalog: [{ id: 'fixture' }], adapter })
const call = (action, args) => studio.invoke({ action, ...args })
async function readRun(draft, inputs, observe) {
  const run = await call('debug', { ...draft, inputs })
  const stream = await studio.invoke({ action: 'stream', run }, AbortSignal.timeout(5000))
  for await (const frame of stream.body.pipeThrough(new TextDecoderStream())) {
    const result = JSON.parse(frame.slice(6))
    if (result.state !== 'running') return { run, result }
    observe?.(result)
  }
  throw Error('Preview ended before reaching a terminal state')
}

try {
  for (const template of ['basicChat', 'agentChat']) {
    const draft = await call('create', { name: template, template })
    const node = draft.document.workflow.graph.nodes[1]
    node.data.error_strategy = 'default-value'
    node.data.default_value = [{ key: 'text', type: 'string', value: 'fallback' }]
    const saved = { id: draft.id, ...await call('save', draft) }
    const gate = Promise.withResolvers()
    let observed = false
    adapter.prepareCall = async () => ({ async *stream() {
      yield { type: 'text-delta', text: 'first' }
      await gate.promise
      yield { type: 'text-delta', text: ' part' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } })
    const { run, result } = await readRun(saved, { 'sys.query': 'show text' }, state => {
      if (state.events.some(event => event.name === 'AnswerChunk' && event.data.text === 'first')) {
        observed = true
        gate.resolve()
      }
    })
    assert.equal(observed, true, result.error)
    assert.equal(result.state, 'succeeded')
    assert.equal(result.outputs.answer, 'first part')
    assert.equal(result.partial, true)
    const trace = await call('trace', { id: draft.id, run })
    assert.equal(trace.partial, true)
    assert.equal(trace.outputs.__zhishu_partial, true)
    adapter.prepareCall = async () => ({ async *stream() {
      yield { type: 'reasoning-delta', text: 'not a visible answer' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } })
    const fallback = await readRun(saved, { 'sys.query': 'empty' })
    assert.equal(fallback.result.outputs?.answer, 'fallback', fallback.result.error)
    assert.equal(fallback.result.partial, undefined)
  }

  const child = await call('create', { name: 'Child' })
  const graph = child.document.workflow.graph
  graph.nodes.splice(1, 1)
  graph.edges = [{ ...graph.edges[0], target: 'answer' }]
  graph.nodes[0].data.variables = [{ variable: 'n', type: 'number', label: 'N', default: 0, required: true }]
  graph.nodes[1].data.answer = 'Count: {{#start.n#}}'
  graph.nodes[1].data.outputs = [{ variable: 'score', value_selector: ['start', 'n'] }]
  await call('save', child)
  const parent = await call('create', { name: 'Parent' })
  const [start, invoke, answer] = parent.document.workflow.graph.nodes
  start.data.variables = [{ variable: 'n', type: 'number', label: 'N', default: 99, required: true }]
  invoke.data = await studio.operate({ action: 'interface', id: child.id })
  assert.equal(invoke.data.inputs[0].required, false)
  answer.data.answer = '{{#llm.answer#}} / {{#llm.score#}} / {{#start.n#}}'
  const saved = { id: parent.id, ...await call('save', parent) }
  const { result } = await readRun(saved, {})
  assert.equal(result.outputs?.answer, 'Count: 0 / 0 / 99', result.error)
  console.log('Preview first chunk, partial text, fallback, history and typed child defaults passed')
  const machine = await call('create',{name:'Legacy Python placement'})
  machine.document.workflow.graph.nodes[1].data={type:'code',title:'Local',code_language:'python3',
    code:'def main():\n    return {"text":"hello"}',variables:[],outputs:{text:{type:'string'}}}
  machine.hash=(await call('save',machine)).hash
  let observed
  globalThis.fetch=async(url,{method,body})=>{
    assert.equal(url,'http://example.test/workflow-apps')
    if(method==='GET')return Response.json({code:0,data:{items:[]}})
    observed=JSON.parse(body).snapshot
    return Response.json({code:0,data:{id:randomUUID(),current_version_id:randomUUID()}})
  }
  const run=await call('debug',{id:machine.id,hash:machine.hash,inputs:{'sys.query':'hi'},allowLocal:true})
  const stream=await studio.invoke({action:'stream',run},AbortSignal.timeout(5000))
  let denied=false
  for await(const frame of stream.body.pipeThrough(new TextDecoderStream())){
    const turn=JSON.parse(frame.slice(6))
    if(turn.approvals?.length){
      assert.match(turn.approvals[0].command,/def main/)
      await call('decide',{run,approval:turn.approvals[0].id,allowed:false})
    }
    if(turn.state==='failed')denied=/已拒绝/.test(turn.error)
  }
  assert(denied)
  await call('publish',{id:machine.id,hash:machine.hash,access:'owner'})
  assert.equal(parse(observed.source).workflow.graph.nodes[1].data.dsh.execution,'sandbox')
  assert.equal((await call('open',{id:machine.id})).document.workflow.graph.nodes[1].data.dsh,undefined)
  const published = await call('create', { name: 'Layout changes' })
  globalThis.fetch = async (url,{method})=>{
    assert.equal(url,'http://example.test/workflow-apps')
    return Response.json({code:0,data:method==='GET'?{items:[]}:{id:randomUUID(),current_version_id:randomUUID()}})
  }
  await call('publish',{id:published.id,hash:published.hash,access:'owner'})
  const changed = async () => (await call('list')).drafts.find(item => item.id === published.id).changedSinceHosting
  assert.equal(await changed(), false)
  const canvas = published.document.workflow.graph
  canvas.viewport = { x: 20, y: 35, zoom: 1.5 }
  canvas.nodes[0].position.x += 50
  published.hash = (await call('save',published)).hash
  assert.equal(await changed(), false)
  const original = canvas.nodes[2].data.answer
  canvas.nodes[2].data.answer += ' new text'
  published.hash = (await call('save',published)).hash
  assert.equal(await changed(), true)
  canvas.nodes[2].data.answer = original
  await call('save',published)
  assert.equal(await changed(), false)
  console.log('Draft changes ignore layout, detect content edits and clear on revert')
} finally {
  globalThis.fetch = originalFetch
  studio.close()
  rmSync(folder, { recursive: true, force: true })
}
