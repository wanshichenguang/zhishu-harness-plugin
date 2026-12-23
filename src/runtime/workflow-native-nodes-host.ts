import { answerMemory, citationRule, answerBody, knowledgeFields } from './workflow-citation-text.ts'
/** Prompt rendering, model and HTTP calls for native workflow nodes. */
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { NativeNodeContext, NativeNodeResult } from './workflow-native-engine.ts'
import { WorkflowNodeFailure, WorkflowOutputLimitError } from './workflow-failure.ts'
import { display, mapped, nodeRecord, nodeRecords, selection, substitute } from './workflow-native-nodes-values.ts'
import { workflowVision, type WorkflowNodeData } from './workflow-node-registry.ts'

type Fields = Record<string, JsonValue>
const templateModule = createRequire(import.meta.url).resolve('@huggingface/jinja')
const render = `
const {parentPort, workerData} = require('node:worker_threads')
try {
  const {Template, Interpreter} = require(workerData.module)
  const evaluate = Interpreter.prototype.evaluate
  Interpreter.prototype.evaluate = function(node, env) {
    if (node?.type === 'BinaryExpression' && node.operator.value === '*') {
      const left = this.evaluate(node.left, env), right = this.evaluate(node.right, env)
      const string = typeof left.value === 'string' ? left.value : right.value
      const count = typeof left.value === 'string' ? right.value : left.value
      if (typeof string === 'string' && Number.isSafeInteger(count)) {
        if (Buffer.byteLength(string) * Math.max(count, 0) > workerData.limit) {
          const error = Error('Template output exceeds limit'); error.overLimit = true; throw error
        }
        return evaluate.call(this, {type:'StringLiteral', value:string.repeat(Math.max(count, 0))}, env)
      }
      if (typeof left.value === 'number' && typeof right.value === 'number') {
        const product = left.value * right.value
        if (!Number.isFinite(product)) throw Error('Non-finite template arithmetic')
        return evaluate.call(this, {type: Number.isInteger(product) ? 'IntegerLiteral' : 'FloatLiteral', value: product}, env)
      }
    }
    const result = evaluate.call(this, node, env)
    if (typeof result?.value === 'number' && !Number.isFinite(result.value)) throw Error('Non-finite template arithmetic')
    return result
  }
  const output = new Template(workerData.template).render(workerData.inputs)
  if (Buffer.byteLength(output) > workerData.limit) parentPort.postMessage({overLimit:true})
  else parentPort.postMessage({output})
} catch (error) { parentPort.postMessage({error: error.message, overLimit: error.overLimit === true}) }`

/** Render Jinja with JSON-only variables, output limits and workflow cancellation. */
export async function renderTemplate(template: string, inputs: Fields, ctx: NativeNodeContext): Promise<string> {
  ctx.signal.throwIfAborted()
  if (template === '{{ "" }}') return ''
  const plain = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\}\}/g
  if (!/\{[%#{]/.test(template.replace(plain, ''))) {
    let bytes = Buffer.byteLength(template.replace(plain, ''))
    const output = template.replace(plain, (_marker: string, path: string) => {
      let value: JsonValue = inputs
      for (const part of path.split('.')) {
        if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, part)) throw new Error(`Undefined template variable: ${path}`)
        value = value[part]!
      }
      const rendered = display(value)
      bytes += Buffer.byteLength(rendered)
      if (bytes > ctx.outputBytes) throw new WorkflowOutputLimitError('Template output exceeds limit')
      return rendered
    })
    if (Buffer.byteLength(output) > ctx.outputBytes) throw new WorkflowOutputLimitError('Template output exceeds limit')
    return output
  }
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(render, { eval: true, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 64 },
      workerData: { module: templateModule, template, inputs, limit: ctx.outputBytes } })
    const abort = () => { void worker.terminate(); reject(ctx.signal.reason) }
    worker.once('message', (message: { output?: string; error?: string; overLimit?: boolean }) => {
      if (message.output !== undefined) resolve(message.output)
      else if (message.overLimit) reject(new WorkflowOutputLimitError('Template output exceeds limit'))
      else reject(new Error(message.error))
    })
    worker.once('error', reject)
    worker.once('exit', code => { ctx.signal.removeEventListener('abort', abort); if (code) reject(new Error(`Template worker exited with code ${code}`)) })
    ctx.signal.addEventListener('abort', abort, { once: true })
    if (ctx.signal.aborted) abort()
  })
}

/** Render LLM prompt variables and deliver streamed fields to the active response node. */
export async function modelNode(nodeId: string, d: WorkflowNodeData, ctx: NativeNodeContext): Promise<NativeNodeResult> {
  const model = nodeRecord(d.model), parameters = nodeRecord(model.completion_params ?? {})
  const promptConfig = nodeRecord(d.prompt_config ?? {}), context = nodeRecord(d.context ?? {})
  const resources = new Map<string, Fields>()
  const sourceRefs = new Map<string, Fields>()
  const promptRead: NativeNodeContext['read'] = selector => {
    const value = ctx.read(selector)
    const [id, key] = selector
    if (!id || !ctx.citationNumbers || selector.length !== 2) return value
    const hits = key === 'context' && typeof value === 'string' ? ctx.read([id, 'result']) : value
    if (!Array.isArray(hits) || !hits.length) return value
    const fields = knowledgeFields(hits, ctx.citationNumbers)
    if (!fields.sources.length) return value
    for (const row of fields.sources) sourceRefs.set(String(row.segment_id), row)
    for (const item of hits) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const meta = nodeRecord(item.metadata ?? {})
      if (meta.segment_id) resources.set(String(meta.segment_id), { ...meta, content:item.content ?? '', title:item.title ?? '' })
    }
    return fields.context
  }
  const source = context.enabled ? promptRead(selection(context.variable_selector)) : null
  const knowledge = Array.isArray(source) ? source.map(item => typeof item === 'object' && item && !Array.isArray(item) ? display(item.content) : display(item)).join('\n') : display(source)
  const prompts = nodeRecords(Array.isArray(d.prompt_template) ? d.prompt_template : [d.prompt_template])
  const messages: Fields[] = []
  for (const prompt of prompts) {
    const text = prompt.edition_type === 'jinja2'
      ? await renderTemplate(String(prompt.jinja2_text || prompt.text || ''), mapped(promptConfig.jinja2_variables, ctx.read), ctx)
      : substitute(prompt.text, promptRead).replaceAll('{{#context#}}', () => knowledge)
    messages.push({ role: prompt.role ?? 'user', content: text })
  }
  if (resources.size) await ctx.event('RetrieverResources', { node_id: nodeId, resources: [...resources.values()] })
  if (sourceRefs.size && !d.structured_output_enabled) {
    const system = messages.find(message => message.role === 'system')
    if (system) system.content = display(system.content) + '\n' + citationRule
    else messages.unshift({ role: 'system', content: citationRule })
  }
  if (ctx.conversation && d.memory) {
    const memory = nodeRecord(d.memory), window = nodeRecord(memory.window ?? {})
    const turns = ctx.conversation.history.slice(-Number(window.size ?? 10))
    const history = turns.flatMap(turn => [{ role: 'user', content: turn.query }, { role: 'assistant', content: answerMemory(turn.answer, !!ctx.knowledgeChat) }])
    if (ctx.conversation.summary) history.unshift({ role: 'user', content: 'Summary of the earlier conversation:\n' + ctx.conversation.summary }, { role: 'assistant', content: 'Understood.' })
    const first = messages.findIndex(m => m.role !== 'system')
    messages.splice(first < 0 ? messages.length : first, 0, ...history)
    const query = memory.query_prompt_template ? substitute(memory.query_prompt_template, ctx.read) : display(ctx.read(['sys', 'query']))
    const last = messages.at(-1)
    if (query && !(last?.role === 'user' && last.content === query)) messages.push({ role: 'user', content: query })
  }
  const vision = workflowVision(d)
  if (vision) {
    const referenced = ctx.read(vision), files = Array.isArray(referenced) ? referenced : referenced ? [referenced] : []
    let user = messages.findLast(message => message.role === 'user')
    if (!user) { user = { role: 'user', content: '' }; messages.push(user) }
    user.content = [{ type: 'text', data: display(user.content) }, ...files.map(file => {
      const upload = nodeRecord(file)
      return { type: 'image', url: 'dsh-file:' + String(upload.path) }
    })]
  }
  const stop = Array.isArray(parameters.stop) ? parameters.stop : []
  let tail = '', thinking = false
  const fields = { text: { value: '', trailing: '' }, reasoning_content: { value: '', trailing: '' } }
  function accept(part: string) {
    const field = thinking ? 'reasoning_content' : 'text'
    const selected = fields[field]
    const piece = selected.value ? part : part.trimStart()
    if (!piece) return
    const content = piece.trimEnd()
    if (!content) { selected.trailing += piece; return }
    const value = selected.trailing + content
    selected.trailing = piece.slice(content.length)
    selected.value += value
    ctx.publicText(value, field)
  }
  function consume(part: string, final = false) {
    tail += part
    while (tail) {
      const tag = thinking ? '</think>' : '<think>', lower = tail.toLowerCase(), boundary = lower.indexOf(tag)
      if (boundary >= 0) {
        accept(tail.slice(0, boundary)); tail = tail.slice(boundary + tag.length); thinking = !thinking
      } else {
        let keep = 0
        if (!final) for (let n = 1; n < tag.length; n++) if (lower.endsWith(tag.slice(0, n))) keep = n
        accept(keep ? tail.slice(0, -keep) : tail)
        tail = keep ? tail.slice(-keep) : ''
        break
      }
    }
  }
  const result = nodeRecord(await ctx.call('llm', { model: { provider: String(model.provider), name: String(model.name) }, messages,
    parameters, stop, json_schema: d.structured_output_enabled ? nodeRecord(d.structured_output).schema ?? null : null }, consume))
  consume('', true)
  const body = fields.text.value
  const text = sourceRefs.size && !d.structured_output_enabled ? answerBody(body) : body
  const partial = result.finish_reason === 'max-tokens'
  if (partial && (!text || d.structured_output_enabled)) throw new WorkflowNodeFailure('Model reached its output limit', true)
  if (!text) throw new WorkflowNodeFailure('Model returned no answer', true)
  let structured: Fields | undefined
  if (d.structured_output_enabled) {
    const reply = body.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try { structured = nodeRecord(JSON.parse(reply)) } catch {
      throw new WorkflowNodeFailure('Model output is not a JSON object for the structured output schema', true)
    }
  }
  return { inputs: { model_provider: model.provider ?? '', model_name: model.name ?? '' },
    outputs: { text, reasoning_content: fields.reasoning_content.value, ...(partial ? { __zhishu_partial: true } : {}),
    usage: result.usage ?? {}, ...(structured ? { structured_output: structured } : {}) },
    processData: { model_provider: model.provider ?? '', model_name: model.name ?? '', model_mode: model.mode ?? 'chat',
      prompts: messages, parameters, ...(result.finish_reason ? { finish_reason: result.finish_reason } : {}),
      ...(sourceRefs.size ? { citationSources: [...sourceRefs.values()] } : {}) } }
}

function pairs(value: unknown, ctx: NativeNodeContext): [string, string][] {
  return String(value ?? '').split(/\r?\n/).filter(line => line.trim()).map(line => {
    const sep = line.indexOf(':')
    if (sep < 1) throw new Error('HTTP header or parameter requires a name and value')
    return [line.slice(0, sep).trim(), substitute(line.slice(sep + 1).trim(), ctx.read)]
  })
}

/** Build a validated HTTP request for the Host and project its raw response to workflow fields. */
export async function httpNode(d: WorkflowNodeData, ctx: NativeNodeContext): Promise<NativeNodeResult> {
  const url = new URL(substitute(d.url, ctx.read)), headers = new Headers(pairs(d.headers, ctx))
  // Mark substituted environment values before they become ordinary strings. Do not
  // send the original templates, secret values or header data to the review panel.
  const hasEnvironment = (value: string) => value.includes('{{#env.')
  const privateUrl = hasEnvironment(String(d.url))
  const privateDestination = hasEnvironment(String(d.url).split('?')[0]!)
  const params = String(d.params ?? '').split(/\r?\n/).filter(line => line.trim())
  const privateParams: number[] = []
  for (const [i, [key, value]] of pairs(d.params, ctx).entries()) {
    if (hasEnvironment(params[i]!)) privateParams.push(url.searchParams.size)
    url.searchParams.append(key, value)
  }
  const auth = nodeRecord(d.authorization ?? {})
  if (auth.type === 'api-key') {
    const config = nodeRecord(auth.config), token = substitute(config.api_key, ctx.read)
    headers.set(String(config.header || 'Authorization'), config.type === 'bearer' ? 'Bearer ' + token : config.type === 'basic' ? 'Basic ' + token : token)
  }
  const method = String(d.method).toUpperCase(), bodyConfig = nodeRecord(d.body ?? {})
  let body = Buffer.alloc(0) as Buffer<ArrayBufferLike>
  if (bodyConfig.type && bodyConfig.type !== 'none') {
    const fields = typeof bodyConfig.data === 'string' ? [{ value: bodyConfig.data }] : nodeRecords(bodyConfig.data)
    if (bodyConfig.type === 'form-data') {
      const form = new FormData()
      for (const f of fields) form.append(String(f.key ?? ''), substitute(f.value, ctx.read))
      const encoded = new Response(form)
      body = Buffer.from(await encoded.arrayBuffer())
      headers.set('Content-Type', encoded.headers.get('Content-Type')!)
    } else if (bodyConfig.type === 'x-www-form-urlencoded') {
      body = Buffer.from(new URLSearchParams(fields.map(f => [String(f.key ?? ''), substitute(f.value, ctx.read)])).toString())
      headers.set('Content-Type', 'application/x-www-form-urlencoded')
    } else {
      const source = substitute(fields[0]?.value, ctx.read)
      try { body = Buffer.from(bodyConfig.type === 'json' ? JSON.stringify(JSON.parse(source)) : source) }
      catch { throw Error('HTTP 请求体不是有效 JSON') }
      if (bodyConfig.type === 'json') headers.set('Content-Type', 'application/json')
    }
  }
  const timeouts = Object.values(nodeRecord(d.timeout ?? {})).filter((v): v is number => typeof v === 'number')
  const result = nodeRecord(await ctx.call('http', { url: url.href, method, headers: [...headers], body: body.toString('base64'),
    bodyType: bodyConfig.type ?? 'none', privateBody: hasEnvironment(JSON.stringify(bodyConfig)),
    privateDestination, privateUrl, privateParams,
    timeout: timeouts.length ? timeouts : null, ssl_verify: d.ssl_verify !== false }))
  const status = Number(result.status)
  if (status >= 400) throw new WorkflowNodeFailure(`HTTP request failed with status code ${status}`, status !== 401 && status !== 403 && ['GET', 'HEAD'].includes(method))
  const safe = [...headers.keys()].map(k => `${k.replace(/(^|-)[a-z]/g, c => c.toUpperCase())}: ******`).join('\r\n')
  // The pre-review query may contain credentials or have been changed by the reviewer.
  const target = privateDestination || url.search ? '[redacted]' : url.pathname
  return { outputs: { status_code: status, body: Buffer.from(String(result.body), 'base64').toString('utf8'),
    headers: Object.fromEntries(result.headers as [string, string][]), files: [] },
    processData: { request: `${method} ${target} HTTP/1.1\r\n${safe}\r\n` } }
}
