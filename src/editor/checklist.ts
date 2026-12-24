/** Dify's checklist: per-node problems and graph-level gaps; a non-empty list blocks running and publishing. */
import { ownerOf, sourceHandles } from './graph.ts'
import { agentTools, nodeSpec, type NodeIssue } from './specs.ts'
import { referenceChecker, isChat } from './variables.ts'
import type { EditorGraph, EditorNode, Selector, VariableScope } from './types.ts'

/** Problems found through the graph rather than in one node's own fields. */
export type GraphIssue = 'unsupported' | 'branch-unconnected' | 'reference-broken' | 'local-only' | 'wrong-mode'

/** Checklist entry for one node, or for the whole graph when `nodeId` is null. */
export interface ChecklistItem {
  nodeId: string | null
  issues: (NodeIssue | GraphIssue | 'start-required' | 'end-required' | 'answer-node-required')[]
  /** Unresolved selectors, for `reference-broken`. */
  references: Selector[]
}

/** Problems an item may hold, including the graph-level ones. */
export type AnyIssue = NodeIssue | GraphIssue | 'start-required' | 'end-required' | 'answer-node-required'

/**
 * Panel field an issue lives in, so the checklist can open it.
 * @param issue - problem to locate.
 * @param node - the node, for issues whose field depends on its type.
 * @returns a `Section` field name; `undefined` when the problem is not in one field.
 */
export function issueField(issue: AnyIssue, node: EditorNode | undefined): string | undefined {
  if (issue.startsWith('browser-')) return issue==='browser-page' ? 'page' : 'actions'
  switch (issue) {
    case 'model-required': return 'model'
    case 'prompt-required': return 'prompt'
    case 'code-required': return 'code'
    case 'outputs-required': return 'outputs'
    // A duplicated or malformed name is the list's, wherever that node keeps it.
    case 'name-invalid': case 'name-duplicate':
      return node?.data.type === 'start' ? 'inputs' : node?.data.type === 'code' ? 'variables'
        : node?.data.type === 'loop' ? 'loop-variables' : 'outputs'
    case 'url-required': return 'url'
    case 'api-key-required': return 'authorization'
    case 'template-required': return 'template'
    case 'condition-required': return 'conditions'
    case 'variables-required': return 'variables'
    case 'assignments-required': return 'assignments'
    case 'iterator-required': return 'iterator'
    case 'iteration-output-required': return 'iteration-output'
    case 'loop-count-invalid': return 'loop-count'
    case 'task-required': return 'task'
    case 'review-items': return 'items'
    case 'review-tool': return 'review'
    case 'file-required': return 'file'
    case 'vision-required': return 'vision'
    case 'answer-required': return 'answer'
    case 'memory-window-invalid': return 'memory'
    case 'query-required': return 'query'
    case 'dataset-required': return 'datasets'
    case 'branch-unconnected': return 'next'
    case 'local-only': return node?.data.type==='dsh-browser'?'page':node?.data.browser?'browser':'execution'
    case 'skill-reader-required': return 'execution'
    default: return undefined
  }
}

/**
 * Identify code, skills and terminal commands configured to use this computer.
 * @param data - node settings to inspect for local execution requirements.
 * @returns whether the node requires this computer.
 */
export const runsLocally = (data: Record<string, unknown>): boolean => {
  if (data.type==='dsh-browser') return true
  const record = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {}
  if (data.type === 'code') return record(data.dsh).execution !== 'sandbox'
  if (data.type !== 'dsh-agent') return false
  if (data.browser === true) return true
  const { local, enabled } = agentTools(data)
  return local && (enabled.terminal || enabled.edit || enabled.view_image || enabled.read_file)
}

/**
 * Check a graph.
 * @param graph - current graph.
 * @param scope - the document's environment variables, with its conversation variables for a chatflow.
 * @param platform - also refuse nodes that can run only on this computer.
 * @returns entries with at least one issue, graph-level first.
 */
export function checklist(graph: EditorGraph, scope: VariableScope, platform = false): ChecklistItem[] {
  const chat = isChat(scope)
  const items: ChecklistItem[] = []
  const global: ChecklistItem['issues'] = []
  const top = graph.nodes.filter(node => !ownerOf(node))
  if (!top.some(node => node.data.type === 'start')) global.push('start-required')
  const reachable = new Set(top.filter(node => node.data.type === 'start').map(node => node.id))
  const outgoing = Map.groupBy(graph.edges, edge => edge.source)
  const entries = Map.groupBy(graph.nodes.filter(node =>
    node.data.type === 'iteration-start' || node.data.type === 'loop-start'), ownerOf)
  for (const id of reachable) {
    for (const edge of outgoing.get(id) ?? []) reachable.add(edge.target)
    for (const child of entries.get(id) ?? []) reachable.add(child.id)
  }
  const active = { nodes: graph.nodes.filter(node => reachable.has(node.id)),
    edges: graph.edges.filter(edge => reachable.has(edge.source) && reachable.has(edge.target)) }
  if (chat ? !active.nodes.some(node => node.data.type === 'answer')
    : !active.nodes.some(node => !ownerOf(node) && node.data.type === 'end')) {
    global.push(chat ? 'answer-node-required' : 'end-required')
  }
  if (global.length) items.push({ nodeId: null, issues: global, references: [] })
  const brokenReferences = referenceChecker(active, scope)
  for (const node of active.nodes) {
    if (node.type === 'custom-note' || node.data.type === 'iteration-start' || node.data.type === 'loop-start') continue
    const spec = nodeSpec(node.data.type)
    const issues: ChecklistItem['issues'] = spec ? [...spec.validate(node.data)] : ['unsupported']
    if (spec?.mode && spec.mode !== (chat ? 'chat' : 'workflow')) issues.push('wrong-mode')
    // Every condition branch and failure route needs a next node; an ordinary node may end its branch.
    if (node.data.type === 'if-else' || node.data.error_strategy === 'fail-branch') {
      const connected = new Set(outgoing.get(node.id)?.map(edge => edge.sourceHandle))
      if (sourceHandles(node.data).some(handle => !connected.has(handle))) issues.push('branch-unconnected')
    }
    const references = spec ? brokenReferences(node) : []
    if (references.length) issues.push('reference-broken')
    if (platform && runsLocally(node.data)) issues.push('local-only')
    if (issues.length) items.push({ nodeId: node.id, issues, references })
  }
  return items
}
