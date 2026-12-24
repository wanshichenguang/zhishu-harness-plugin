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

/** Index one immutable graph. The picker wants all variables; validation only needs referenced sources. */
function variableReader(graph: EditorGraph) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]))
  const incoming = Map.groupBy(graph.edges, edge => edge.target)
  const outputs = new Map<string, VariableGroup>()
  const containers = new Map<string, VariableGroup>()
  // Repeated long-distance references (for example every node reading Start) share one walk.
  const distant = new Map<string, Set<string> | null>()
  let outgoing: Map<string, EditorGraph['edges']> | undefined
  function upstream(levels: Set<string>, needed?: Set<string>): Set<string> {
    const found = new Set<string>()
    if (needed?.size === 0) return found
    if (needed) for (const level of levels) for (const {source} of incoming.get(level) ?? []) {
      if (needed.delete(source)) found.add(source)
    }
    if (needed) for (const source of needed) {
      let targets = distant.get(source)
      if (targets === undefined) {
        distant.set(source, null)
        continue
      }
      if (!targets) {
        outgoing ??= Map.groupBy(graph.edges, edge => edge.source)
        targets = new Set([source])
        for (const id of targets) for (const edge of outgoing.get(id) ?? []) targets.add(edge.target)
        distant.set(source, targets)
      }
      for (const level of levels) if (targets.has(level)) { found.add(source); break }
      needed.delete(source)
    }
    if (needed?.size === 0) return found
    const seen = new Set(levels)
    // The picker needs nearest nodes first, including the predecessors of enclosing containers.
    for (const level of levels) {
      const queue = [level]
      for (const current of queue) for (const { source } of incoming.get(current) ?? []) {
        if (seen.has(source)) continue
        seen.add(source)
        queue.push(source)
        if (!needed || needed.delete(source)) found.add(source)
        if (needed?.size === 0) return found
      }
    }
    return found
  }
  function container(owner: EditorNode): VariableGroup {
    const known = containers.get(owner.id)
    if (known) return known
    const group: VariableGroup = { source: owner.id, title: owner.data.title, kind: 'container', variables: [] }
    containers.set(owner.id, group)
    if (owner.data.type === 'iteration') {
      const selector = Array.isArray(owner.data.iterator_selector) ? owner.data.iterator_selector as string[] : []
      const source = selector[1] === 'rows' ? byId.get(selector[0]) : undefined
      const fields = source?.data.type === 'dsh-browser' ? browserRowFields(source.data) : undefined
      const type = selector.length >= 2 ? selectorType(read(owner.id, [], [selector]), selector) : undefined
      group.variables = [{ name: 'item', type: elementType(type), children: fields }, { name: 'index', type: 'number' }]
    } else group.variables = (nodeSpecs.loop as NodeSpec).outputs(owner.data)
    return group
  }
  function read(id: string, scope: VariableScope, references?: Selector[]): VariableGroup[] {
    const groups: VariableGroup[] = []
    const levels = new Set([id])
    for (const level of levels) {
      const owner = byId.get(ownerOf(byId.get(level)) ?? '')
      if (!owner || levels.has(owner.id)) break
      levels.add(owner.id)
      groups.push(container(owner))
    }
    const needed = references && new Set(references.map(ref => ref[0]).filter(key => byId.has(key) && !levels.has(key)))
    for (const source of upstream(levels, needed)) {
      const node = byId.get(source)
      if (!node) continue
      let group = outputs.get(source)
      if (!group) {
        const variables = [...nodeSpec(node.data.type)?.outputs(node.data) ?? []]
        if (node.data.error_strategy === 'fail-branch') variables.push(
          { name: 'error_message', type: 'string' }, { name: 'error_type', type: 'string' })
        group = { source, title: node.data.title, kind: 'node', variables }
        outputs.set(source, group)
      }
      if (group.variables.length) groups.push(group)
    }
    const environment = isChat(scope) ? scope.environment : scope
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
  return read
}

/**
 * Variables a node may read, grouped by source.
 * @param graph - current graph.
 * @param id - node that reads.
 * @param scope - the document's environment variables, with its conversation variables for a chatflow.
 * @returns containers first (their item, index and loop variables), then upstream nodes, conversation, environment and system.
 */
export function availableVariables(graph: EditorGraph, id: string, scope: VariableScope): VariableGroup[] {
  return variableReader(graph)(id, scope)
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
 * @param scope - the document's environment variables, with its conversation variables for a chatflow.
 * @returns a checker that reuses this graph's indexes across all active nodes.
 */
export function referenceChecker(graph: EditorGraph, scope: VariableScope): (node: EditorNode) => Selector[] {
  const read = variableReader(graph)
  const children = Map.groupBy(graph.nodes, ownerOf)
  return node => {
    const references = nodeSpec(node.data.type)?.references(node.data) ?? []
    if (!references.length) return []
    const groups = read(node.id, scope, references)
    // Loop break conditions can read the round that just finished.
    if (node.data.type === 'loop') {
      groups.push({ source: node.id, title: node.data.title, kind: 'container', variables: (nodeSpecs.loop as NodeSpec).outputs(node.data) })
      for (const child of children.get(node.id) ?? []) {
        groups.push({ source: child.id, title: child.data.title, kind: 'node', variables: nodeSpec(child.data.type)?.outputs(child.data) ?? [] })
      }
    }
    return references.filter(selector => selectorType(groups, selector) === undefined)
  }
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
