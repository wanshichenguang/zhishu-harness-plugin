/** Variables a node may read: upstream outputs, its containers' item and loop variables, environment and system values. */
import { ownerOf } from './graph.ts'
import { browserRowFields } from './browserNode.ts'
import { nodeSpec, nodeSpecs, type NodeSpec } from './specs.ts'
import type { EditorGraph, EditorNode, Selector, VarType, VariableDescriptor, VariableScope } from './types.ts'

/** Variables of one source shown as a group in the picker. */
export interface VariableGroup {
  /** Node id, or `env` / `sys`. */
  source: string
  title: string
  kind: 'node' | 'container' | 'environment' | 'conversation' | 'system'
  variables: VariableDescriptor[]
}

/** System variables of workflow mode, as Dify lists them. */
export const SYSTEM_VARIABLES: VariableDescriptor[] = [
  { name: 'user_id', type: 'string' }, { name: 'app_id', type: 'string' }, { name: 'workflow_id', type: 'string' },
  { name: 'workflow_run_id', type: 'string' }, { name: 'timestamp', type: 'number' }, { name: 'files', type: 'array[file]' }]
/** System variables of a chatflow: the user's message and its place in the conversation; no timestamp, as in Dify. */
export const CHAT_SYSTEM_VARIABLES: VariableDescriptor[] = [
  { name: 'query', type: 'string' }, { name: 'files', type: 'array[file]' }, { name: 'conversation_id', type: 'string' },
  { name: 'dialogue_count', type: 'number' }, { name: 'user_id', type: 'string' }, { name: 'app_id', type: 'string' },
  { name: 'workflow_id', type: 'string' }, { name: 'workflow_run_id', type: 'string' }]

/**
 * Whether a scope belongs to a chatflow.
 * @param scope - variable scope.
 * @returns true when the scope carries conversation variables.
 */
export function isChat(scope: VariableScope): scope is Exclude<VariableScope, readonly unknown[]> {
  return !Array.isArray(scope)
}

const elementType = (type: VarType | undefined): VarType => {
  const match = type?.match(/^array\[(.+)\]$/)
  return match ? match[1] as VarType : 'any'
}

/**
 * Nodes that run before a node on some route of its own level, nearest first; container contents look outside through their containers.
 * @param graph - current graph.
 * @param id - node.
 * @returns upstream nodes, each once.
 */
export function upstreamNodes(graph: EditorGraph, id: string): EditorNode[] {
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  const incoming = Map.groupBy(graph.edges, edge => edge.target)
  const found: EditorNode[] = []
  const seen = new Set<string>([id])
  let frontier = [id]
  while (frontier.length) {
    const next: string[] = []
    for (const current of frontier) for (const item of incoming.get(current) ?? []) {
      if (seen.has(item.source)) continue
      seen.add(item.source); next.push(item.source)
      const node = byId.get(item.source)
      if (node) found.push(node)
    }
    frontier = next
  }
  const owner = byId.get(ownerOf(byId.get(id)) ?? '')
  return owner ? [...found, ...upstreamNodes(graph, owner.id)] : found
}

/**
 * Variables a node may read, grouped by source.
 * @param graph - current graph.
 * @param id - node that reads.
 * @param scope - the document's environment variables, with its conversation variables for a chatflow.
 * @returns containers first (their item, index and loop variables), then upstream nodes, conversation, environment and system.
 */
export function availableVariables(graph: EditorGraph, id: string, scope: VariableScope): VariableGroup[] {
  const environment = isChat(scope) ? scope.environment : scope
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  const groups: VariableGroup[] = []
  for (let owner = byId.get(ownerOf(byId.get(id)) ?? ''); owner; owner = byId.get(ownerOf(owner) ?? '')) {
    const selector = owner.data.iterator_selector
    const source = Array.isArray(selector) && selector[1]==='rows' ? byId.get(String(selector[0])) : undefined
    const fields = source?.data.type==='dsh-browser' ? browserRowFields(source.data) : undefined
    const variables = owner.data.type === 'iteration'
      ? [{ name: 'item', type: elementType(iteratorType(graph, owner)), children:fields }, { name: 'index', type: 'number' as const }]
      : (nodeSpecs.loop as NodeSpec).outputs(owner.data)
    groups.push({ source: owner.id, title: owner.data.title, kind: 'container', variables })
  }
  for (const node of upstreamNodes(graph, id)) {
    const variables = nodeSpec(node.data.type)?.outputs(node.data) ?? []
    const failure = node.data.error_strategy === 'fail-branch'
      ? [{ name: 'error_message', type: 'string' as const }, { name: 'error_type', type: 'string' as const }] : []
    if (variables.length || failure.length) groups.push({ source: node.id, title: node.data.title, kind: 'node', variables: [...variables, ...failure] })
  }
  if (isChat(scope) && scope.conversation.length) {
    groups.push({ source: 'conversation', title: 'CONVERSATION', kind: 'conversation',
      variables: scope.conversation.map(variable => ({ name: variable.name, type: variable.value_type })) })
  }
  if (environment.length) {
    groups.push({ source: 'env', title: 'ENVIRONMENT', kind: 'environment',
      variables: environment.map(variable => ({ name: variable.name, type: variable.value_type })) })
  }
  groups.push({ source: 'sys', title: 'SYSTEM', kind: 'system', variables: isChat(scope) ? CHAT_SYSTEM_VARIABLES : SYSTEM_VARIABLES })
  return groups
}

/**
 * The nearest variable of an accepted type, leaving out system values.
 * @param groups - available variables, nearest first.
 * @param accept - accepted types.
 * @returns its selector, or an empty selector when none fits.
 */
export function firstVariable(groups: readonly VariableGroup[], accept: (type: VarType) => boolean): Selector {
  for (const group of groups) {
    const found = group.kind === 'system' ? undefined : group.variables.find(item => accept(item.type))
    if (found) return [group.source, found.name]
  }
  return []
}

/**
 * Type of the array an iteration walks over.
 * @param graph - current graph.
 * @param iteration - iteration node.
 * @returns the iterator's type, `array[any]` when unknown.
 */
export function iteratorType(graph: EditorGraph, iteration: EditorNode): VarType {
  const selector = Array.isArray(iteration.data.iterator_selector) ? iteration.data.iterator_selector as string[] : []
  return selector.length >= 2 ? selectorType(availableVariables(graph, iteration.id, []), selector) ?? 'array[any]' : 'array[any]'
}

/**
 * Resolve a selector against the groups a node may read.
 * @param groups - available variables.
 * @param selector - selector to resolve.
 * @returns its type, or `undefined` when the variable is not available.
 */
export function selectorType(groups: readonly VariableGroup[], selector: Selector): VarType | undefined {
  const group = groups.find(item => item.source === selector[0])
  let variables = group?.variables, type: VarType | undefined
  for (const name of selector.slice(1)) {
    const found = variables?.find(item => item.name === name)
    if (!found) return type === 'object' || type === 'any' ? 'any' : undefined
    type = found.type; variables = found.children
  }
  return type
}

/**
 * Variables a node reads that it cannot reach: deleted nodes, renamed outputs, or nodes that are not upstream.
 * @param graph - current graph.
 * @param node - node to check.
 * @param scope - the document's environment variables, with its conversation variables for a chatflow.
 * @returns the unresolved selectors.
 */
export function brokenReferences(graph: EditorGraph, node: EditorNode, scope: VariableScope): Selector[] {
  const references = nodeSpec(node.data.type)?.references(node.data) ?? []
  if (!references.length) return []
  const groups = availableVariables(graph, node.id, scope)
  // A loop's break conditions read its own variables and its children's outputs from the round that just finished.
  if (node.data.type === 'loop') {
    groups.push({ source: node.id, title: node.data.title, kind: 'container', variables: (nodeSpecs.loop as NodeSpec).outputs(node.data) })
    for (const child of graph.nodes.filter(item => ownerOf(item) === node.id)) {
      groups.push({ source: child.id, title: child.data.title, kind: 'node', variables: nodeSpec(child.data.type)?.outputs(child.data) ?? [] })
    }
  }
  return references.filter(selector => selectorType(groups, selector) === undefined)
}

/**
 * Nodes whose configuration refers to a node, for warning before deleting it.
 * @param graph - current graph.
 * @param id - referenced node.
 * @returns ids of the nodes that read it.
 */
export function referencingNodes(graph: EditorGraph, id: string): string[] {
  const reads = (node: EditorNode) => (nodeSpec(node.data.type)?.references(node.data) ?? []).some(selector => selector[0] === id)
  return graph.nodes.filter(node => node.id !== id && reads(node))
    .map(node => node.id)
}

/**
 * Short display of a selector: the source node's title and the field path.
 * @param graph - current graph.
 * @param selector - variable selector.
 * @returns text such as `LLM.text` or `sys.app_id`.
 */
export function selectorLabel(graph: EditorGraph, selector: Selector): string {
  const source = graph.nodes.find(node => node.id === selector[0])
  return [source?.data.title || selector[0], ...selector.slice(1)].join('.')
}
