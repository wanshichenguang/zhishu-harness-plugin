/** Preflight the executable DSL subset before any node can produce side effects. */
import { parseDocument } from 'yaml'
import { Script } from 'node:vm'
import { z } from 'zod'
import { historyLimit } from '../chat-defaults.ts'
import { workflowRetrySchema } from './workflow-failure.ts'
import { agentNodeSchema } from './workflow-agent.ts'
import { browserNodeReferences } from './workflow-browser.ts'
import { parseReviewNode, validateAgentReviews } from './workflow-review.ts'
import { PlatformError } from './errors.ts'
import { declaredWorkflowOutputs, workflowCodeEnvironment, workflowNode, workflowTextReferences, workflowVision } from './workflow-node-registry.ts'
import { checkWorkflowFiles, workflowFileSettings } from './workflow-files.ts'

/** Limits for a local executable graph, including the nodes brought in by workflow calls. */
export const localGraphLimits = { nodes: 1000, edges: 3000 } as const
const node = z.object({
  id: z.string().min(1), data: z.object({ type: z.string(), title: z.string().max(200).optional() }).loose() }).loose()
const VALUE_TYPES = ['string', 'number', 'boolean', 'object', 'array[string]', 'array[number]', 'array[object]', 'array[boolean]'] as const
/** A conversation variable as Dify declares it; `value` is the default a new conversation starts with. */
const conversationVariable = z.object({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(255), value_type: z.enum(VALUE_TYPES),
  value: z.json().optional() }).loose()
const schema = z.object({ kind: z.literal('app'), version: z.literal('0.7.0'), app: z.object({ mode: z.enum(['workflow', 'advanced-chat']) }),
  workflow: z.object({ features: z.object({ retriever_resource: z.object({ enabled:z.boolean().optional() }).nullish() }).nullish(), conversation_variables: z.array(conversationVariable).max(100).optional(),
    graph: z.object({ nodes: z.array(node).min(2).max(localGraphLimits.nodes,'本地工作流最多支持 1000 个节点'),
      edges: z.array(z.object({ source: z.string(), target: z.string(), sourceHandle: z.string().nullish() }).loose()).max(localGraphLimits.edges,'本地工作流最多支持 3000 条连线') }) }) })
/** Validated graph, frozen into the run's durable source snapshot. */
export type WorkflowGraph = z.infer<typeof schema>['workflow']['graph'] & { citationsEnabled?: boolean }
type GraphNode = WorkflowGraph['nodes'][number]
function bindBrowserText(item: GraphNode, draft: boolean): void {
  if (item.data.type !== 'dsh-browser') return
  item.data.variables = browserNodeReferences(item.data, draft).map(path => ({ variable: path.join('.'), value_selector: path }))
}
function bindAgentText(item: GraphNode): void {
  const data = item.data
  if (data.type !== 'dsh-agent') return
  const bindings = z.array(z.object({ variable: z.string(), value_selector: z.array(z.string()) }).loose()).parse(data.variables ?? [])
  const selectors = new Set(bindings.map(binding => binding.value_selector.join('.')))
  for (const selector of workflowTextReferences(data.task, data.instructions)) {
    const path = selector.join('.')
    if (selectors.has(path)) continue
    // User-defined aliases are identifiers. A dotted selector is a distinct internal input key.
    bindings.push({ variable: path, value_selector: [...selector] })
    selectors.add(path)
  }
  data.variables = bindings
}
function outputFields(producer: GraphNode['data'] | undefined): string[] {
  if (!producer) throw new Error('Unknown output node')
  // Saving still accepts types the runner refuses; their declared variables stay selectable.
  return workflowNode(producer.type)?.outputs(producer) ?? declaredWorkflowOutputs(producer)
}
/** Container a node belongs to: its iteration or loop. */
function ownerOf(item: GraphNode | undefined): string | undefined {
  const owner = item?.data.iteration_id ?? item?.data.loop_id
  return typeof owner === 'string' ? owner : undefined
}
const CONTAINERS: Record<string, string> = { 'iteration': 'iteration-start', 'loop': 'loop-start' }
const COMPARISONS = z.enum(['contains', 'not contains', 'start with', 'end with', 'is', 'is not', 'empty', 'not empty', 'in', 'not in',
  'all of', '=', '≠', '>', '<', '≥', '≤', 'null', 'not null', 'exists', 'not exists'])
const conditionSchema = z.array(z.object({ variable_selector: z.array(z.string()).min(2), comparison_operator: COMPARISONS,
  value: z.union([z.string(), z.array(z.string()), z.boolean(), z.number(), z.null()]).optional() }).loose())
const WRITE_MODES = z.enum(['over-write', 'clear', 'append', 'extend', 'set', '+=', '-=', '*=', '/=', 'remove-first', 'remove-last'])
const HTTP_METHODS = z.enum(['get', 'post', 'put', 'patch', 'delete', 'head'])
type ActivationData = { kind: 'always' | 'all' | 'any'; terms: Activation[] }
  | { kind: 'route'; terms: Activation[]; decision: string; route: string }
type Activation = ActivationData & { id: number }

/** Prove availability without enumerating combinations of independent condition outcomes. */
function activationProof(routes: Map<string, string[]>) {
  const interned = new Map<string, Activation>()
  const intern = (key: string, value: ActivationData): Activation => {
    let result = interned.get(key)
    if (!result) { result = { ...value, id: interned.size }; interned.set(key, result) }
    return result
  }
  const always = intern('always', { kind: 'always', terms: [] })
  const combine = (kind: 'all' | 'any', inputs: Activation[]): Activation => {
    let terms = [...new Map(inputs.flatMap(input => input.kind === kind ? input.terms : [input]).map(term => [term.id, term])).values()]
    if (kind === 'all') terms = terms.filter(term => term !== always)
    else if (terms.includes(always)) return always
    if (!terms.length) return always
    if (kind === 'any') {
      // All outcomes of one decision restore the common activation before that decision.
      const groups = new Map<string, { base: Activation[]; decision: string; members: Map<string, Activation> }>()
      for (const term of terms) {
        const factors = term.kind === 'all' ? term.terms : [term]
        for (const factor of factors) if (factor.kind === 'route') {
          const base = factors.filter(item => item !== factor)
          const key = JSON.stringify([factor.decision, base.map(item => item.id).sort((a, b) => a - b)])
          const group = groups.get(key) ?? { base, decision: factor.decision, members: new Map() }
          group.members.set(factor.route, term); groups.set(key, group)
        }
      }
      for (const group of groups.values()) if (routes.get(group.decision)?.every(route => group.members.has(route))) {
        const members = new Set(group.members.values())
        return combine('any', [...terms.filter(term => !members.has(term)), combine('all', group.base)])
      }
    }
    if (terms.length === 1) return terms[0] as Activation
    terms.sort((a, b) => a.id - b.id)
    return intern(`${kind}:${terms.map(term => term.id).join(',')}`, { kind, terms })
  }
  const proofs = new Map<string, boolean>()
  const implies = (source: Activation, target: Activation): boolean => {
    if (source === target || target === always) return true
    const key = `${source.id}:${target.id}`, known = proofs.get(key)
    if (known !== undefined) return known
    const result = source.kind === 'any' ? source.terms.every(term => implies(term, target))
      : target.kind === 'all' ? target.terms.every(term => implies(source, term))
        : source.kind === 'all' && source.terms.some(term => implies(term, target))
          || target.kind === 'any' && target.terms.some(term => implies(source, term))
    proofs.set(key, result)
    return result
  }
  return { always, implies, merge: (terms: Activation[]) => combine('any', terms),
    branch: (source: Activation, decision: string, route: string) => combine('all', [source,
      intern(JSON.stringify([decision, route]), { kind: 'route', terms: [], decision, route })]) }
}
/**
 * File inputs a workflow's Start node declares, read before the run's inputs are assembled.
 * @param content - workflow YAML.
 * @returns the input names with their file type.
 */
export function workflowFileInputs(content: string): Map<string, 'file' | 'file-list'> {
  const document = parseDocument(z.string().max(2 * 1024 * 1024).parse(content), { uniqueKeys: true })
  if (document.errors.length) throw new Error('Invalid workflow YAML')
  const start = schema.parse(document.toJS({ maxAliasCount: 0 })).workflow.graph.nodes
    .find(item => item.data.type === 'start' && ownerOf(item) === undefined)
  const fields = z.array(z.object({ variable: z.string(), type: z.string() }).loose()).catch([]).parse(start?.data.variables)
  return new Map(fields.flatMap(field => field.type === 'file' || field.type === 'file-list' ? [[field.variable, field.type] as const] : []))
}

/**
 * Validate an acyclic parallel and conditional graph and its inputs, collecting node compatibility errors before execution.
 * @param content - captured YAML source.
 * @param inputs - user-supplied start values.
 * @param allowLocal - whether this runtime supports local code and Agent workspace access.
 * @param purpose - Save accepts drafts. Publish checks static configuration without runtime input. Preflight checks support, consent and inputs before skill upload. Run also requires uploaded skill bindings.
 * @param limits - admission limits for iteration items and loop rounds, container nesting, and parallel branches.
 * @returns the executable graph reachable from Start; disconnected canvas nodes remain only in the source.
 */
export function workflowGraph(content: string, inputs: Record<string, unknown>, allowLocal: boolean, purpose: 'save' | 'publish' | 'preflight' | 'run' = 'run',
  limits: { iterationItems: number; iterationDepth: number; parallelism: number } =
    { iterationItems: 1000, iterationDepth: 3, parallelism: 4 },
): WorkflowGraph {
  const document = parseDocument(z.string().max(2 * 1024 * 1024).parse(content), { uniqueKeys: true })
  if (document.errors.length) throw new Error('Invalid workflow YAML')
  const parsed = schema.parse(document.toJS({ maxAliasCount: 0 }))
  const saved = parsed.workflow.graph, chat = parsed.app.mode === 'advanced-chat'
  const savedIds = new Set(saved.nodes.map(item => item.id))
  if (savedIds.size !== saved.nodes.length) throw new Error('Duplicate node identifiers')
  if (saved.edges.some(edge => !savedIds.has(edge.source) || !savedIds.has(edge.target))) {
    throw new Error('Connection references a missing node')
  }
  const successors = Map.groupBy(saved.edges, edge => edge.source)
  const entries = Map.groupBy(saved.nodes.filter(item => Object.values(CONTAINERS).includes(item.data.type)), ownerOf)
  const active = new Set(saved.nodes.filter(item => item.data.type === 'start' && !ownerOf(item)).map(item => item.id))
  for (const id of active) {
    for (const edge of successors.get(id) ?? []) active.add(edge.target)
    for (const child of entries.get(id) ?? []) active.add(child.id)
  }
  const graph = { ...(parsed.workflow.features?.retriever_resource?.enabled === false ? { citationsEnabled:false } : {}), nodes: saved.nodes.filter(item => active.has(item.id)),
    edges: saved.edges.filter(edge => active.has(edge.source) && active.has(edge.target)) }
  const conversation = new Set((parsed.workflow.conversation_variables ?? []).map(item => item.name))
  const errors: string[] = []
  if (conversation.size !== (parsed.workflow.conversation_variables ?? []).length) errors.push('Duplicate conversation variable names')
  const byId = new Map(graph.nodes.map(item => [item.id, item]))
  const nested = graph.nodes.filter(item => ownerOf(item) !== undefined)
  const topLevel = graph.nodes.filter(item => ownerOf(item) === undefined && !Object.values(CONTAINERS).includes(item.data.type))
  const starts = topLevel.filter(item => item.data.type === 'start'), ends = topLevel.filter(item => item.data.type === 'end')
  if (chat) {
    // A chatflow replies through Answer nodes and ends when nothing is left to run.
    if (starts.length !== 1 || !graph.nodes.some(item => item.data.type === 'answer')) errors.push('A chatflow requires one start and at least one answer')
  } else if (starts.length !== 1 || ends.length !== 1) errors.push('Exactly one start and one end are required')
  if (new Set(graph.edges.map(edge => JSON.stringify([edge.source, edge.sourceHandle ?? 'source', edge.target]))).size !== graph.edges.length) errors.push('Duplicate connections')
  const incomingEdges = Map.groupBy(graph.edges, edge => edge.target)
  const outgoingEdges = Map.groupBy(graph.edges, edge => edge.source)
  const incoming = (id: string) => incomingEdges.get(id) ?? []
  const outgoing = (id: string) => outgoingEdges.get(id) ?? []
  const guaranteed = new Map<string, Set<string>>()
  /** Nodes that may have run before each node on some route; a variable aggregator reads whichever branch ran. */
  const upstream = new Map<string, Set<string>>()
  const fieldRoutes = new Map<string, Map<string, Set<string>>>()
  /** Order one graph level; an iteration needs a single terminal for its output, a loop round ends wherever a branch stops. */
  const validateScope = (nodes: GraphNode[], entry: string | undefined, ancestors: Set<string>,
    inheritedFields = new Map<string, Set<string>>(), single = true) => {
    const localIds = new Set(nodes.map(item => item.id))
    const localIncoming = (id: string) => incoming(id).filter(edge => localIds.has(edge.source))
    const localOutgoing = (id: string) => outgoing(id).filter(edge => localIds.has(edge.target))
    const pending = nodes.filter(item => !localIncoming(item.id).length).map(item => item.id)
    const degrees = new Map(nodes.map(item => [item.id, localIncoming(item.id).length]))
    const order: string[] = []
    const routeChoices = new Map(nodes.filter(item => item.data.type === 'if-else' || item.data.error_strategy === 'fail-branch').map((item) => {
      const cases = z.array(z.object({ case_id: z.string() })).safeParse(item.data.cases)
      return [item.id, item.data.error_strategy === 'fail-branch' ? ['source', 'fail-branch']
        : cases.success ? [...cases.data.map(value => value.case_id), 'false'] : []]
    }))
    const proof = activationProof(routeChoices)
    const failures = nodes.filter(item => item.data.error_strategy === 'fail-branch')
    const activations = new Map<string, Activation>()
    const predecessors = new Map<string, Set<string>>()
    while (pending.length) {
      const id = pending.shift() as string
      order.push(id)
      const edges = localIncoming(id)
      const before = new Set(edges.flatMap(edge => [...predecessors.get(edge.source) ?? [], edge.source]))
      const activation = edges.length ? proof.merge(edges.map((edge) => {
        const source = activations.get(edge.source) ?? proof.always
        return routeChoices.has(edge.source)
          ? proof.branch(source, edge.source, edge.sourceHandle ?? 'source') : source
      })) : proof.always
      activations.set(id, activation); predecessors.set(id, before); upstream.set(id, new Set([...ancestors, ...before]))
      guaranteed.set(id, new Set([...ancestors, id, ...[...before].filter(source =>
        proof.implies(activation, activations.get(source) ?? proof.always))]))
      const available = new Map(inheritedFields)
      for (const producer of failures) {
        const active = activations.get(producer.id)
        if (!active) continue
        available.set(producer.id, new Set(['source', 'fail-branch'].filter(route =>
          proof.implies(activation, proof.branch(active, producer.id, route)))))
      }
      fieldRoutes.set(id, available)
      for (const edge of localOutgoing(id)) {
        const remaining = (degrees.get(edge.target) ?? 0) - 1
        degrees.set(edge.target, remaining)
        if (!remaining) pending.push(edge.target)
      }
    }
    if (order.length !== nodes.length) errors.push('Graph contains a cycle')
    const terminals = nodes.filter(item => !localOutgoing(item.id).length)
    if (single && terminals.length !== 1) errors.push('Each graph requires one common output node')
    for (const item of nodes) {
      if (item.id === entry ? localIncoming(item.id).length : !localIncoming(item.id).length) errors.push(`${item.id}: invalid incoming connections`)
      const edges = localOutgoing(item.id)
      if (item.data.type === 'if-else') {
        const cases = z.array(z.object({ case_id: z.string() })).safeParse(item.data.cases)
        const handles = cases.success ? [...cases.data.map(value => value.case_id), 'false'] : []
        if (new Set(handles).size !== handles.length || edges.length !== handles.length
          || handles.some(handle => edges.filter(edge => edge.sourceHandle === handle).length !== 1)) {
          errors.push(`${item.id}: each condition case and false route requires exactly one connection`)
        }
      } else if (item.data.error_strategy === 'fail-branch') {
        if (!['source', 'fail-branch'].every(handle => edges.some(edge => (edge.sourceHandle ?? 'source') === handle))
          || edges.some(edge => !['source', 'fail-branch'].includes(edge.sourceHandle ?? 'source'))) {
          errors.push(`${item.id}: connect both success and failure routes`)
        }
      } else if (edges.some(edge => (edge.sourceHandle ?? 'source') !== 'source')) {
        errors.push(`${item.id}: remove connections for disabled error routes`)
      } else if ((item.data.type === 'end' || item.data.type === 'loop-end') && edges.length) {
        errors.push(`${item.id}: ${item.data.type === 'end' ? 'end' : 'loop end'} nodes cannot have outgoing connections`)
      }
    }
    return terminals.length === 1 ? terminals[0] : undefined
  }
  validateScope(topLevel, starts[0]?.id, new Set(), new Map(), !chat)
  for (const edge of graph.edges) {
    if (ownerOf(byId.get(edge.source)) !== ownerOf(byId.get(edge.target))) errors.push('Connections cannot cross a container boundary')
  }
  const owners = new Map<string, Set<string>>()
  for (const item of graph.nodes) {
    const chain = new Set<string>()
    let owner = ownerOf(item)
    while (owner !== undefined) {
      if (chain.has(owner) || owner === item.id) { errors.push(`${item.id}: cyclic container ownership`); break }
      chain.add(owner)
      const parent = byId.get(owner)
      if (!parent || !(parent.data.type in CONTAINERS)) { errors.push(`${item.id}: unknown container owner`); break }
      owner = ownerOf(parent)
    }
    owners.set(item.id, chain)
    if (chain.size + (item.data.type in CONTAINERS ? 1 : 0) > limits.iterationDepth) errors.push(`${item.id}: container nesting exceeds limit`)
  }
  const loopLabels = (id: string) => z.array(z.object({ label: z.string() }).loose()).catch([])
    .parse(byId.get(id)?.data.loop_variables ?? []).map(item => item.label)
  /** Variables a container offers its children: an iteration's item, index and total, or a loop's variables. */
  const containerFields = (id: string) => byId.get(id)?.data.type === 'iteration' ? ['item', 'index', 'total'] : loopLabels(id)
  const containers = graph.nodes.filter(item => item.data.type in CONTAINERS)
    .sort((a, b) => (owners.get(a.id)?.size ?? 0) - (owners.get(b.id)?.size ?? 0))
  for (const container of containers) {
    const children = nested.filter(item => ownerOf(item) === container.id)
    for (const child of children) if (['start', 'end'].includes(child.data.type)) errors.push(`${child.id}: unsupported container child`)
    const iteration = container.data.type === 'iteration'
    const terminal = validateScope(children, typeof container.data.start_node_id === 'string' ? container.data.start_node_id : undefined,
      new Set(guaranteed.get(container.id)), fieldRoutes.get(container.id), iteration)
    const output = z.array(z.string()).safeParse(container.data.output_selector)
    if (iteration && terminal && output.success) {
      const producer = output.data[0] as string
      if (!guaranteed.get(terminal.id)?.has(producer)) errors.push(`${container.id}: iteration output must run on every branch`)
      if (byId.get(producer)?.data.error_strategy === 'fail-branch'
        && !fieldRoutes.get(terminal.id)?.get(producer)?.has('source')) errors.push(`${container.id}: iteration output requires a guaranteed success route`)
    }
  }
  const reference = (item: GraphNode, selector: readonly string[]) => {
    const [source = '', field = ''] = selector
    if (source === 'conversation') {
      if (!chat) throw new Error('Conversation variables are available in chatflows')
      if (!conversation.has(field)) throw new Error(`Unknown conversation variable: ${field}`)
      return
    }
    if (source === 'sys' || source === 'env') return
    if (owners.get(item.id)?.has(source) && containerFields(source).includes(field)) return
    const producer = byId.get(source)
    // A loop's break conditions read its own variables and the outputs of the round that just finished.
    if (item.data.type === 'loop' && (source === item.id ? loopLabels(item.id).includes(field)
      : ownerOf(producer) === item.id && outputFields(producer?.data).includes(field))) return
    const reachable = item.data.type === 'variable-aggregator' ? upstream : guaranteed
    if (source === item.id || !reachable.get(item.id)?.has(source)) throw new Error(`Reference ${selector.join('.')} must point to an upstream node`)
    const routes = fieldRoutes.get(item.id)?.get(source)
    const fields = producer?.data.error_strategy === 'fail-branch'
      ? [...routes?.has('source') ? outputFields(producer.data) : [], ...routes?.has('fail-branch') ? ['error_message', 'error_type'] : []]
      : outputFields(producer?.data)
    if (!fields.includes(field)) throw new Error(`Unknown upstream output: ${selector.join('.')}`)
  }
  const namedMappings = (value: unknown) => {
    const mappings = z.array(z.object({ variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }).loose()).parse(value ?? [])
    if (new Set(mappings.map(item => item.variable)).size !== mappings.length) throw new Error('Duplicate variable names')
    return mappings
  }
  const childStart = (item: GraphNode, container: 'iteration' | 'loop') => {
    const label = container === 'loop' ? 'Loop' : 'Iteration'
    const owner = byId.get(ownerOf(item) ?? '')
    if (owner?.data.type !== container || owner.data.start_node_id !== item.id) throw new Error(`${label} start must belong to its ${container}`)
    if (incoming(item.id).length || outgoing(item.id).length !== 1) throw new Error(`${label} start requires one child successor`)
  }
  for (const item of graph.nodes) {
    try {
      const data = item.data
      const definition = workflowNode(data.type)
      if (purpose !== 'save' && !definition) throw new Error(`Unsupported node type: ${data.type}`)
      if (data.retry_config !== undefined) workflowRetrySchema.parse(data.retry_config)
      const strategy = data.error_strategy === 'none' ? undefined : data.error_strategy ?? undefined
      if (strategy !== undefined) {
        z.enum(['fail-branch', 'default-value']).parse(strategy)
        if (strategy === 'default-value') z.array(z.object({ key: z.string(), type: z.string(), value: z.unknown() })).min(1).parse(data.default_value)
      }
      if ((data.retry_config || strategy) && !definition?.recoverable) throw new Error('This node does not support retries or error routes')
      if (['dsh-agent', 'llm'].includes(data.type) && !agentNodeSchema.shape.model.safeParse(data.model).success) {
        throw new Error('Select a model for this node before saving or running')
      }
      switch (data.type) {
        case 'start': case 'dsh-inputs': {
          const fields = z.array(z.object({ variable: z.string().min(1),
            type: z.enum(['text-input', 'paragraph', 'select', 'number', 'checkbox', 'array', 'file', 'file-list', 'json_object']),
            required: z.boolean().optional(), document_parser: z.never().optional(), dsh: z.object({ document_parser: z.enum(['anydoc', 'mineru', 'none']).optional() }).loose().optional() }).loose()).parse(data.variables)
          if (new Set(fields.map(field => field.variable)).size !== fields.length) throw new Error('Duplicate input names')
          for (const field of fields) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field.variable)) throw new Error('Invalid input name')
            const uploaded = field.type === 'file-list' || field.type === 'file'
            if (uploaded && field.default != null) throw new Error(`File inputs cannot have a default: ${field.variable}`)
            const supplied = data.type === 'start' && purpose !== 'save' && Object.hasOwn(inputs, field.variable)
            const value = (supplied ? inputs[field.variable] : undefined) ?? field.default
            if (value == null && (!field.required || purpose === 'save' || purpose === 'publish')) continue
            if (field.type === 'file-list' || field.type === 'file') {
              const file = z.object({ name: z.string(), size: z.number().int().min(0), path: z.string().regex(/^(attachments|inputs)\//) }).loose()
              const files = field.type === 'file' ? value === undefined || value === null ? [] : [file.parse(value)] : z.array(file).parse(value ?? [])
              if (field.required && !files.length) throw new Error(`Files are required: ${field.variable}`)
              checkWorkflowFiles(workflowFileSettings.parse(field), files.map(item => item.name))
            } else if (field.type === 'json_object') z.record(z.string(), z.json()).parse(value)
            else if (field.type === 'number') z.number().parse(value)
            else if (field.type === 'checkbox') z.boolean().parse(value)
            else if (field.type === 'array') z.array(z.json()).max(limits.iterationItems).parse(value)
            else z.string().parse(value)
          }
          continue
        }
        case 'iteration-start': childStart(item, 'iteration'); continue
        case 'loop-start': childStart(item, 'loop'); continue
        case 'iteration': {
          const config = z.object({
            start_node_id: z.string().min(1),
            iterator_selector: z.array(z.string()).min(2), output_selector: z.array(z.string()).min(2),
            is_parallel: z.boolean().optional(), parallel_nums: z.number().int().positive().optional(),
            flatten_output: z.boolean().optional(),
            error_handle_mode: z.enum(['terminated', 'remove-abnormal-output']).optional(),
          }).parse(data)
          if (config.is_parallel && (config.parallel_nums === undefined || config.parallel_nums > limits.parallelism)) {
            throw new Error('Parallel iteration concurrency must be explicit and within the configured limit')
          }
          const [inputId = '', inputField = ''] = config.iterator_selector
          if (config.iterator_selector.length !== 2 || inputId === item.id || !guaranteed.get(item.id)?.has(inputId)) throw new Error('Iteration input must reference an upstream node')
          const child = byId.get(config.start_node_id)
          if (child?.data.type !== 'iteration-start' || child.data.iteration_id !== item.id) throw new Error('Iteration start node is missing')
          const output = byId.get(config.output_selector[0] as string)
          if (output?.data.iteration_id !== item.id) throw new Error('Iteration output must reference a child node')
          if (!outputFields(output.data).includes(config.output_selector[1] as string)) throw new Error('Unknown iteration output')
          const input = byId.get(inputId)
          if (input?.data.error_strategy === 'fail-branch' && !fieldRoutes.get(item.id)?.get(input.id)?.has('source')) {
            throw new Error('Iteration input requires a guaranteed success route')
          }
          if (!(owners.get(item.id)?.has(inputId) ? containerFields(inputId) : outputFields(input?.data)).includes(inputField)) throw new Error('Unknown iteration input')
          if (config.output_selector.length !== 2) throw new Error('Iteration output selector must name one field')
          continue
        }
        case 'loop': {
          const config = z.object({ start_node_id: z.string().min(1), loop_count: z.number().int().min(1).max(limits.iterationItems),
            logical_operator: z.enum(['and', 'or']).optional(), break_conditions: conditionSchema.optional(),
            error_handle_mode: z.enum(['terminated', 'continue-on-error']).optional(),
            loop_variables: z.array(z.object({ label: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), var_type: z.enum(VALUE_TYPES),
              value_type: z.enum(['variable', 'constant']), value: z.unknown() }).loose()).optional() }).parse(data)
          const child = byId.get(config.start_node_id)
          if (child?.data.type !== 'loop-start' || child.data.loop_id !== item.id) throw new Error('Loop start node is missing')
          const labels = (config.loop_variables ?? []).map(variable => variable.label)
          if (new Set(labels).size !== labels.length) throw new Error('Duplicate loop variable names')
          break
        }
        case 'loop-end':
          if (![...owners.get(item.id) ?? []].some(owner => byId.get(owner)?.data.type === 'loop')) throw new Error('Loop end must be inside a loop')
          break
        case 'if-else':
          z.array(z.object({ case_id: z.string().min(1), logical_operator: z.enum(['and', 'or']), conditions: conditionSchema })).min(1).parse(data.cases)
          break
        case 'variable-aggregator': {
          const config = z.object({ output_type: z.string(), variables: z.array(z.array(z.string()).min(2)),
            advanced_settings: z.object({ group_enabled: z.boolean(), groups: z.array(z.object({
              group_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), output_type: z.string(),
              variables: z.array(z.array(z.string()).min(2)).min(1) }).loose()) }).loose().nullish() }).loose().parse(data)
          if (config.advanced_settings?.group_enabled) {
            const names = config.advanced_settings.groups.map(group => group.group_name)
            if (!names.length || new Set(names).size !== names.length) throw new Error('Variable groups need distinct names')
          } else if (!config.variables.length) throw new Error('Choose at least one variable to aggregate')
          break
        }
        case 'assigner':
          for (const assignment of z.array(z.object({ variable_selector: z.array(z.string()).min(2), input_type: z.enum(['variable', 'constant']),
            operation: WRITE_MODES, value: z.unknown() }).loose()).min(1).parse(data.items)) {
            const [target = '', label = ''] = assignment.variable_selector
            if (chat && target === 'conversation') continue
            if (!owners.get(item.id)?.has(target) || byId.get(target)?.data.type !== 'loop' || !loopLabels(target).includes(label)) {
              throw new Error(chat ? 'Variable assigners write conversation variables or the variables of an enclosing loop'
                : 'Variable assigners write the variables of an enclosing loop')
            }
          }
          break
        case 'end':
          if (chat) throw new Error('End nodes belong to workflows; a chatflow replies through Answer nodes')
          if (!namedMappings(data.outputs).length) throw new Error('Declare at least one output')
          break
        case 'answer':
          if (!chat) throw new Error('Answer nodes belong to chatflows')
          if (!z.string().parse(data.answer).trim()) throw new Error('Write the answer')
          break
        case 'template-transform':
          z.string().min(1).parse(data.template); namedMappings(data.variables)
          break
        case 'code': {
          z.enum(['python3', 'javascript']).parse(data.code_language); const code = z.string().min(1).parse(data.code)
          if (data.code_language === 'javascript') new Script(code)
          namedMappings(data.variables)
          if (workflowCodeEnvironment(data) === 'local' && purpose !== 'save' && !allowLocal) throw new Error('本机代码节点需要在本机运行')
          if (!Object.keys(z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.unknown()).parse(data.outputs)).length) throw new Error('Declare at least one code output')
          z.record(z.string(), z.object({ type: z.enum(VALUE_TYPES) }).loose()).parse(data.outputs)
          break
        }
        case 'llm':
          z.union([z.array(z.object({ role: z.enum(['system', 'user', 'assistant']), text: z.string(),
            edition_type: z.enum(['basic', 'jinja2']).optional() }).loose()).min(1), z.object({ text: z.string() }).loose()]).parse(data.prompt_template)
          if (data.memory && !chat) throw new Error('Conversation memory is available in chatflows')
          z.object({ window: z.object({ enabled: z.boolean(), size: z.number().int().min(1).max(historyLimit).nullish() }).loose(),
            query_prompt_template: z.string().nullish() }).loose().nullish().parse(data.memory)
          {
            const vision = workflowVision(data)
            if (vision && vision.length < 2) throw new Error('Choose the file variable the model sees')
          }
          if (data.structured_output_enabled === true) {
            z.object({ schema: z.object({ type: z.literal('object'), properties: z.record(z.string(), z.unknown()) }).loose() }).loose().parse(data.structured_output)
          }
          break
        case 'http-request': {
          z.string().transform(method => method.toLowerCase()).pipe(HTTP_METHODS).parse(data.method)
          z.string().min(1).parse(data.url)
          const body = z.object({ type: z.enum(['none', 'form-data', 'x-www-form-urlencoded', 'raw-text', 'json', 'binary']),
            data: z.union([z.string(), z.array(z.object({ type: z.enum(['text', 'file']).optional() }).loose())]).optional() }).loose().optional().parse(data.body)
          if (body?.type === 'binary' || (Array.isArray(body?.data) && body.data.some(field => field.type === 'file'))) {
            throw new Error('Sending files arrives with workflow files')
          }
          const authorization = z.object({ type: z.enum(['no-auth', 'api-key']), config: z.object({ type: z.enum(['basic', 'bearer', 'custom']),
            api_key: z.string(), header: z.string().nullish() }).loose().nullish() }).loose().optional().parse(data.authorization)
          if (authorization?.type === 'api-key' && !authorization.config?.api_key) throw new Error('Enter the API key, preferably as a secret environment variable')
          if (data.ssl_verify === false) throw new Error('Certificate verification cannot be disabled')
          break
        }
        case 'document-extractor':
          z.array(z.string()).min(2).parse(data.variable_selector)
          break
        case 'knowledge-retrieval':
          // Imported Dify documents keep their dataset ids until the user picks platform knowledge bases.
          if (purpose !== 'save') {
            z.array(z.string()).min(2, 'Knowledge retrieval needs a query variable').parse(data.query_variable_selector ?? [])
            z.array(z.string().regex(/^\d{1,18}$/, 'Choose platform knowledge bases for knowledge retrieval'))
              .min(1, 'Choose platform knowledge bases for knowledge retrieval').max(50).parse(data.dataset_ids ?? [])
          }
          break
        case 'dsh-human-review':
          parseReviewNode(data, purpose === 'save')
          break
        case 'dsh-browser':
          if (purpose !== 'save' && !allowLocal) throw new Error('浏览器控制需要本机 Chrome 和智枢浏览器助手')
          bindBrowserText(item, purpose === 'save')
          break
        case 'dsh-agent': {
          namedMappings(data.variables)
          if (purpose === 'save') {
            agentNodeSchema.shape.task.parse(data.task); agentNodeSchema.shape.model.parse(data.model)
            agentNodeSchema.shape.max_steps.parse(data.max_steps); agentNodeSchema.shape.timeout_seconds.parse(data.timeout_seconds)
            agentNodeSchema.shape.approval.parse(data.approval)
            agentNodeSchema.shape.local_tools.parse(data.local_tools)
            agentNodeSchema.shape.browser.parse(data.browser)
            agentNodeSchema.shape.browser_settings.parse(data.browser_settings)
            validateAgentReviews(data, true)
          }
          const agent = purpose !== 'save' ? agentNodeSchema.parse(data) : undefined
          if (agent && !allowLocal && definition?.placement(data) === 'local') throw new Error('本机 Agent 节点需要在本机运行')
          if (purpose === 'run' && agent && agent.execution.environment === 'sandbox' && agent.resources.skill.some(key => !agent.skill_assets?.[key])) throw new Error('Upload selected remote skills before running')
          break
        }
      }
      if (data.type === 'dsh-agent') bindAgentText(item)
      for (const selector of definition?.references(data) ?? []) reference(item, selector)
    } catch (error) { errors.push(`${item.data.title || item.id}: ${error instanceof Error ? error.message : String(error)}`) }
  }
  if (errors.length) throw new PlatformError(422, errors.join('\n'), 'WORKFLOW_INVALID')
  return graph
}

/** Node types a single-step run refuses: entry and exit points, and containers that run a child graph. */
const NOT_SINGLE_STEP = new Set(['start', 'dsh-inputs', 'end', 'answer', 'iteration', 'iteration-start', 'loop', 'loop-start', 'loop-end'])
/**
 * Cut one node out of the editing copy for a single-step run, as Dify's "run this step" does.
 * @param content - captured YAML source of the editing copy.
 * @param nodeId - node to run.
 * @param allowLocal - whether this runtime supports local code or Agent workspace access.
 * @returns a graph containing only the selected node.
 */
export function workflowNodeGraph(content: string, nodeId: string, allowLocal: boolean): WorkflowGraph {
  const document = parseDocument(z.string().max(2 * 1024 * 1024).parse(content), { uniqueKeys: true })
  if (document.errors.length) throw new Error('Invalid workflow YAML')
  const item = schema.parse(document.toJS({ maxAliasCount: 0 })).workflow.graph.nodes.find(candidate => candidate.id === nodeId)
  if (!item) throw new PlatformError(404, 'The node is not in this workflow', 'WORKFLOW_INVALID')
  const definition = workflowNode(item.data.type)
  if (!definition || NOT_SINGLE_STEP.has(item.data.type)) {
    throw new PlatformError(422, `${item.data.type} nodes run only as part of the whole workflow`, 'WORKFLOW_INVALID')
  }
  if (definition.placement(item.data) === 'local' && !allowLocal) throw new PlatformError(422, '此节点需要在本机运行', 'WORKFLOW_INVALID')
  if (item.data.type === 'dsh-human-review') {
    if (item.data.retry_config || (item.data.error_strategy && item.data.error_strategy !== 'none')) throw Error('人机协作不支持自动重试或错误分支')
    parseReviewNode(item.data)
  }
  if (item.data.type === 'dsh-agent') validateAgentReviews(item.data)
  bindAgentText(item)
  bindBrowserText(item, false)
  return { nodes: [item], edges: [] }
}
