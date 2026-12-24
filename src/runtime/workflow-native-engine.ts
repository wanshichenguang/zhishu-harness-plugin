/** Executes validated workflow graphs, including nested scopes and conditional joins. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { JsonValue } from '../json.ts'
import type { WorkflowGraph } from './workflow-graph.ts'
import { WorkflowNodeFailure, WorkflowOutputLimitError, workflowRetrySchema } from './workflow-failure.ts'
import { executeNativeNode, nativeConditions } from './workflow-native-nodes.ts'

type Fields = Record<string, JsonValue>
type Node = WorkflowGraph['nodes'][number]
type Selector = readonly string[]
type Event = (name: string, data: Fields) => void | Promise<void>
type Position = { nodeId: string; index: number }

/** Inputs and callback services available to an individual graph node. */
export interface NativeNodeContext {
  citationNumbers?: Map<string, number>
  knowledgeChat?: boolean
  inputs: Fields
  signal: AbortSignal
  executionId: string
  attempt: number
  outputBytes: number
  workspace?: string
  files?: JsonValue[]
  conversation?: NativeGraphOptions['conversation']
  read(selector: Selector): JsonValue | undefined
  write(selector: Selector, value: JsonValue): void
  call(service: string, payload: Fields, onChunk?: (text: string) => void): Promise<JsonValue>
  publicText(text: string, field?: string): void
  event: Event
}

/** A node's named outputs, optional selected edge and recorded details. */
export interface NativeNodeResult {
  outputs: Fields
  route?: string
  inputs?: Fields
  processData?: Fields
}

/** Model, tool and record owners supplied by the platform runner. */
export interface NativeGraphOptions {
  citationNumbers?: Map<string, number>
  observeInput?: (execution: string, key: string, value: JsonValue | undefined) => void
  /** Parsed reasoning deltas, after the node has separated them from answer text. */
  observeReasoning?: (execution: string, text: string) => void
  inputs: Fields
  system?: Fields
  environment?: readonly { name: string; value: JsonValue }[]
  conversation?: {
    variables?: readonly { name: string; value: JsonValue }[]
    history: readonly { query: string; answer: string }[]
    summary?: string
    update?: (name: string, value: JsonValue) => void
  }
  node?: string
  pool?: readonly { selector: string[]; value: JsonValue }[]
  workspace?: string
  files?: JsonValue[]
  outputBytes: number
  iterationItems: number
  parallelism: number
  signal: AbortSignal
  event: Event
  call(nodeId: string, executionId: string, service: string, payload: Fields,
    onChunk?: (text: string) => void, signal?: AbortSignal): Promise<JsonValue>
  publicText?: ((text: string) => void) | undefined
}

const owner = (node: Node) => (node.data.iteration_id ?? node.data.loop_id) as string | undefined
const dict = (): Fields => Object.create(null) as Fields
/** A child iteration resolves upstream outputs from its parent but owns its node results. */
class Variables {
  private readonly values = new Map<string, Fields>()
  constructor(private readonly parent?: Variables) {}
  set(id: string, fields: Fields) { this.values.set(id, fields) }
  get(id: string): Fields | undefined { return this.values.get(id) ?? this.parent?.get(id) }
  read([id, ...path]: Selector): JsonValue | undefined {
    if (id === undefined) return
    let value: JsonValue | undefined = this.get(id)
    for (const key of path) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return
      value = (value as Fields)[key]
    }
    return value
  }
  write([id, key]: Selector, value: JsonValue) {
    if (!id || !key) throw new Error('A variable selector requires a node and field')
    const fields = this.get(id) ?? dict()
    Object.defineProperty(fields, key, { value, configurable: true, enumerable: true, writable: true })
    if (!this.get(id)) this.set(id, fields)
  }
}

class Slots {
  private waiting: (() => void)[] = []
  constructor(private free: number) {}
  async enter(): Promise<void> {
    if (this.free > 0) { this.free--; return }
    await new Promise<void>(resolve => this.waiting.push(resolve))
  }
  leave() {
    const next = this.waiting.shift()
    if (next) next()
    else this.free++
  }
}

/** Execute the graph after workflowGraph or workflowNodeGraph validates its source.
 * @param graph - selected workflow or debug node.
 * @param options - execution budgets, variable inputs and host callbacks.
 * @returns the completed graph's public outputs.
 */
export async function runNativeGraph(graph: WorkflowGraph, options: NativeGraphOptions): Promise<Fields> {
  options.signal.throwIfAborted()
  const citationNumbers = options.citationNumbers ?? new Map<string, number>()
  const knowledgeChat = graph.nodes.some(n => n.data.type === 'knowledge-retrieval' ||
    n.data.type === 'dsh-agent' && !!(n.data.resources as { knowledge?: unknown[] } | undefined)?.knowledge?.length)
  const root = new Variables()
  root.set('env', Object.fromEntries((options.environment ?? []).map(v => [v.name, v.value])))
  root.set('sys', { files: options.files ?? [], ...options.system })
  root.set('conversation', Object.fromEntries((options.conversation?.variables ?? []).map(v => [v.name, v.value])))
  for (const { selector, value } of options.pool ?? []) root.write(selector, value)
  const slots = new Slots(options.parallelism)
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  const groups = new Map<string | undefined, Node[]>()
  const incoming = new Map<string, WorkflowGraph['edges']>()
  const outgoing = new Map<string, WorkflowGraph['edges']>()
  for (const node of graph.nodes) {
    const parent = options.node ? undefined : owner(node)
    if (!groups.has(parent)) groups.set(parent, [])
    groups.get(parent)!.push(node)
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) throw new Error('Connection references a missing node')
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    incoming.get(edge.target)!.push(edge)
    outgoing.get(edge.source)!.push(edge)
  }
  let outputs: Fields = {}
  let partial = false
  let totalTextBytes = 0
  const streamed = new Map<string, string>()
  const responses = (groups.get(undefined) ?? []).filter(n => ['answer', 'end'].includes(n.data.type))
  const render = (node: Node, text: string) => {
    if (!text) return
    totalTextBytes += Buffer.byteLength(text)
    if (totalTextBytes > options.outputBytes) throw new WorkflowOutputLimitError('Workflow run exceeds the configured output budget')
    options.publicText?.(text)
    if (node.data.type === 'answer') return event('AnswerChunk', { text })
  }
  // A joined response waits for all branches before rendering its template.
  const streamTarget = (node: Node, field: string) => {
    const edges = outgoing.get(node.id)
    if (owner(node) || !edges || edges.length !== 1 || node.data.error_strategy === 'fail-branch') return
    const response = byId.get(edges[0]!.target)
    if (!response || owner(response) || incoming.get(response.id)?.length !== 1) return
    // A final Answer can replace partial text with the configured fallback. Structured results need validation first.
    if (node.data.error_strategy === 'default-value' && (response.data.type !== 'answer' ||
      !['llm', 'dsh-agent'].includes(node.data.type) || node.data.structured_output_enabled || field !== 'text')) return
    if (response.data.type === 'answer') {
      const marker = '{{#' + node.id + '.' + field + '#}}'
      const template = String(response.data.answer)
      const index = template.indexOf(marker)
      if (index >= 0) {
        const prefix = template.slice(0, index)
        if (!prefix.includes('{{#')) return { response, prefix }
      }
    } else if (response.data.type === 'end' && responses.length === 1) {
      const selected = response.data.outputs as { value_selector: string[] }[]
      if (selected.length === 1 && selected[0]?.value_selector.join('.') === node.id + '.' + field) return { response, prefix: '' }
    }
  }
  const rootAbort = new AbortController()
  const signal = AbortSignal.any([options.signal, rootAbort.signal])
  let eventTail = Promise.resolve()
  const event: Event = (name, data) => {
    eventTail = eventTail.then(() => options.event(name, data))
    return eventTail
  }
  const execution = async (node: Node, vars: Variables, path: Position[], nodeSignal: AbortSignal): Promise<string> => {
    if (node.data.type === 'iteration-start' || node.data.type === 'loop-start') return 'source'
    const executionId = randomUUID()
    const last = path.at(-1)
    const identity = { id: executionId, node_id: node.id, node_title: node.data.title ?? node.id,
      ...last ? { iteration: { ...last, path } } : {} }
    const isContainer = node.data.type === 'iteration' || node.data.type === 'loop'
    if (!isContainer) await slots.enter()
    try {
      nodeSignal.throwIfAborted()
      await event('NodeRunStartedEvent', identity)
      const retry = node.data.retry_config ? workflowRetrySchema.parse(node.data.retry_config) : undefined
      for (let attempt = 0; ; attempt++) {
        let exposed = false
        const ctx: NativeNodeContext = {
          knowledgeChat, ...(graph.citationsEnabled === false ? {} : { citationNumbers }),
          inputs: options.inputs, executionId, attempt, signal: nodeSignal, outputBytes: options.outputBytes,
          ...options.workspace !== undefined ? { workspace: options.workspace } : {},
          ...options.files ? { files: options.files } : {}, ...options.conversation ? { conversation: options.conversation } : {},
          read: selector => {
            const value = vars.read(selector)
            options.observeInput?.(executionId, selector.join('.'), value)
            return value
          },
          write: (selector, value) => {
            vars.write(selector, value)
            if (selector[0] === 'conversation' && selector[1]) {
              options.conversation?.update?.(selector[1], value)
              void event('ConversationVariableUpdated', { name: selector[1], value })
            }
          },
          call: async (service, payload, onChunk) => {
            try { return await options.call(node.id, executionId, service, payload, onChunk, nodeSignal) }
            catch (error) {
              if (!(error instanceof WorkflowNodeFailure)) rootAbort.abort(error)
              throw error
            }
          },
          publicText: (text, field = 'text') => {
            if (field === 'reasoning_content') options.observeReasoning?.(executionId, text)
            const target = streamTarget(node, field)
            if (!target || !text) return
            exposed = target.response.data.type === 'answer' || !!options.publicText
            const previous = streamed.get(target.response.id)
            const fragment = previous === undefined ? target.prefix + text : text
            streamed.set(target.response.id, (previous ?? '') + fragment)
            void render(target.response, fragment)?.catch(() => {}) // Subsequent lifecycle events await the same event queue.
          }, event,
        }
        let result: NativeNodeResult
        try {
          result = isContainer ? await container(node, vars, path, nodeSignal) : await executeNativeNode(node, ctx)
        } catch (error) {
          if (error instanceof WorkflowOutputLimitError) rootAbort.abort(error)
          nodeSignal.throwIfAborted()
          const message = error instanceof Error ? error.message : String(error)
          const failure = { ...identity, error: message, node_run_result: { outputs: {} } }
          if (error instanceof WorkflowNodeFailure && error.retryable && !exposed && retry?.retry_enabled && attempt < retry.max_retries) {
            await event('NodeRunRetryEvent', { ...failure, retry_index: attempt + 1 })
            await delay(retry.retry_interval, undefined, { signal: nodeSignal })
            continue
          }
          if (error instanceof WorkflowNodeFailure && ['fail-branch', 'default-value'].includes(String(node.data.error_strategy))) {
            const fallback = node.data.error_strategy === 'fail-branch' ? { error_message: message, error_type: error.name }
              : Object.fromEntries((node.data.default_value as { key: string; value: JsonValue }[]).map(v => [v.key, v.value]))
            if (node.data.type === 'dsh-agent' && node.data.error_strategy === 'default-value') {
              fallback.files = []
              fallback.images = []
            }
            vars.set(node.id, fallback)
            await event('NodeRunExceptionEvent', { ...failure, node_run_result: { outputs: fallback } })
            return node.data.error_strategy === 'fail-branch' ? 'fail-branch' : 'source'
          }
          await event('NodeRunFailedEvent', failure)
          throw error
        }
        nodeSignal.throwIfAborted()
        vars.set(node.id, result.outputs)
        if (['llm', 'dsh-agent'].includes(node.data.type) && result.outputs.__zhishu_partial === true) partial = true
        if (options.node) outputs = result.outputs
        if (node.data.type === 'end' || node.data.type === 'answer') {
          if (node.data.type === 'end') outputs = result.outputs
          const response = node.data.type === 'answer' ? result.outputs.answer : Object.values(result.outputs).map(v =>
            typeof v === 'string' ? v : JSON.stringify(v)).join('\n')
          if (typeof response === 'string') {
            const seen = streamed.get(node.id) ?? ''
            if (response.startsWith(seen)) await render(node, response.slice(seen.length))
            else if (seen.includes('<think>')) {
              const visibleText = seen.replace(/<think>[\s\S]*?<\/think>\n?/g, '')
              if (response.startsWith(visibleText)) await render(node, response.slice(visibleText.length))
            }
            if (node.data.type === 'answer') outputs = { answer: String(outputs.answer ?? '') + response }
          }
        }
        await event('NodeRunSucceededEvent', { ...identity, node_run_result: { outputs: result.outputs,
          ...result.inputs ? { inputs: result.inputs } : {}, ...result.processData ? { process_data: result.processData } : {} } })
        return result.route ?? 'source'
      }
    } finally { if (!isContainer) slots.leave() }
  }
  async function scope(parent: string | undefined, vars: Variables, path: Position[], runSignal: AbortSignal): Promise<Set<string>> {
    const nodes = groups.get(parent) ?? []
    const member = new Set(nodes.map(n => n.id))
    const abort = new AbortController()
    const localSignal = AbortSignal.any([runSignal, abort.signal])
    const decisions = new Map<string, Promise<string | null>>()
    const visiting = new Set<string>()
    const reached = new Set<string>()
    const schedule = (node: Node): Promise<string | null> => {
      const previous = decisions.get(node.id)
      if (previous) return previous
      if (visiting.has(node.id)) throw new Error('Workflow contains a cycle')
      visiting.add(node.id)
      const edges = (incoming.get(node.id) ?? []).filter(e => member.has(e.source))
      const upstream = edges.map(edge => schedule(byId.get(edge.source)!))
      visiting.delete(node.id)
      const running = Promise.all(upstream).then(async routes => {
        if (edges.length && !edges.some((edge, i) => routes[i] === (edge.sourceHandle ?? 'source'))) return null
        localSignal.throwIfAborted()
        reached.add(node.id)
        return execution(node, vars, path, localSignal)
      }).catch((error: unknown) => { abort.abort(error); throw error })
      decisions.set(node.id, running)
      return running
    }
    await Promise.allSettled(nodes.map(schedule))
    localSignal.throwIfAborted()
    return reached
  }
  async function container(node: Node, parent: Variables, path: Position[], runSignal: AbortSignal): Promise<NativeNodeResult> {
    const data = node.data
    if (data.type === 'iteration') {
      const items = parent.read(data.iterator_selector as string[])
      if (!Array.isArray(items) || items.length > options.iterationItems) throw new Error('Iteration input exceeds the item limit or is not an array')
      const result = new Map<number, JsonValue>()
      const abort = new AbortController()
      const itemSignal = AbortSignal.any([runSignal, abort.signal])
      let next = 0
      const work = async () => {
        while (next < items.length) {
          itemSignal.throwIfAborted()
          const index = next++
          const vars = new Variables(parent)
          vars.set(node.id, { index, item: items[index]!, total: items.length, length: items.length })
          try {
            await scope(node.id, vars, [...path, { nodeId: node.id, index }], itemSignal)
            result.set(index, vars.read(data.output_selector as string[]) ?? null)
          } catch (error) {
            itemSignal.throwIfAborted()
            if (data.error_handle_mode !== 'remove-abnormal-output') { abort.abort(error); throw error }
          }
        }
      }
      const count = Math.min(items.length, data.is_parallel ? Number(data.parallel_nums) : 1)
      await Promise.allSettled(Array.from({ length: count }, work))
      itemSignal.throwIfAborted()
      const values = Array.from({ length: items.length }, (_, i) => i).filter(i => result.has(i)).map(i => result.get(i)!)
      return { outputs: { output: data.flatten_output !== false && values.every(Array.isArray) ? values.flat(1) : values } }
    }
    const variables = new Variables(parent)
    const fields = dict()
    for (const v of (data.loop_variables ?? []) as { label: string; value_type: string; value: JsonValue }[]) {
      fields[v.label] = v.value_type === 'constant' ? v.value : parent.read(v.value as string[]) ?? null
    }
    variables.set(node.id, fields)
    const conditions = (data.break_conditions ?? []) as unknown[]
    for (let index = 0; index < Number(data.loop_count); index++) {
      const round = new Variables(variables)
      try {
        const reached = await scope(node.id, round, [...path, { nodeId: node.id, index }], runSignal)
        if ([...reached].some(id => byId.get(id)?.data.type === 'loop-end')) break
        if (conditions.length && nativeConditions(conditions, data.logical_operator, selector => round.read(selector))) break
      } catch (error) {
        runSignal.throwIfAborted()
        if (data.error_handle_mode !== 'continue-on-error') throw error
      }
    }
    return { outputs: fields }
  }
  try {
    await scope(undefined, root, [], signal)
    if (partial) outputs = { ...outputs, __zhishu_partial: true }
    await event('GraphRunSucceededEvent', { outputs })
    return outputs
  } finally { rootAbort.abort() }
}
