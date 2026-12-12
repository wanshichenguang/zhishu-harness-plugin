/** Run records as the editor shows them: the Host's run events folded into one view, canvas states and the tracing tree. */
import type { NodeRunState } from './Canvas.tsx'
import type { EditorGraph, Json } from './types.ts'

/** Dify `workflow_runs.status`. */
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'partial-succeeded' | 'stopped' | 'paused' | 'unknown'
/** Dify `workflow_node_executions.status`. */
export type NodeStatus = 'running' | 'succeeded' | 'failed' | 'exception' | 'retry'

/** One run, as the Host records it. */
export interface RunRecord {
  id: string
  /** `null` when the editing copy ran. */
  versionId: string | null
  triggeredFrom: string
  status: RunStatus
  inputs: { [key: string]: Json }
  outputs: { [key: string]: Json }
  error: string | null
  totalTokens: number
  totalSteps: number
  elapsedMs: number
  exceptionsCount: number
  startedAt: string
  finishedAt: string | null
}

/** Where a node attempt ran inside iterations and loops. */
export interface RunPosition {
  nodeId: string
  index: number
  path?: { nodeId: string; index: number }[] | undefined
}

/** One node attempt. */
export interface NodeRecord {
  id: string
  index: number
  nodeId: string
  nodeType: string
  title: string
  status: NodeStatus
  inputs: { [key: string]: Json } | null
  processData: { [key: string]: Json } | null
  outputs: { [key: string]: Json } | null
  metadata: { [key: string]: Json }
  error: string | null
  elapsedMs: number
  createdAt: string
  finishedAt: string | null
}

/** A question or approval an Agent waits for. */
export interface PendingInput {
  nodeIndex: number
  kind: 'question' | 'approval'
  request: { [key: string]: Json }
}

/** One knowledge chunk a chatflow answer drew on, as Dify's retriever resource. */
export interface Citation {
  datasetId: string
  datasetName: string
  documentId: string
  documentName: string
  segmentId: string
  segmentPosition: number | null
  score: number | null
  content: string
}

/** Live run event with Dify's event names; `run_snapshot` opens every stream from the stored records. */
export type RunEvent = { sequence: number } & (
  | { event: 'run_snapshot'; detail: { run: RunRecord; nodes: NodeRecord[]; answer?: string | undefined; citations?: Citation[] | undefined } }
  | { event: 'workflow_started' | 'workflow_finished'; run: RunRecord }
  | { event: 'node_started' | 'node_finished' | 'node_retry'; node: NodeRecord }
  | {
    event: 'iteration_started' | 'iteration_next' | 'iteration_completed' | 'loop_started' | 'loop_next' | 'loop_completed'
    nodeId: string
    index: number
  }
  | { event: 'text_chunk'; nodeIndex: number; text: string; replace: boolean }
  /** Reply text of a chatflow turn, in the order its Answer nodes stream. */
  | { event: 'message'; text: string; replace: boolean }
  /** Every citation of the turn so far, replacing the previous list. */
  | { event: 'message_citations'; citations: Citation[] }
  | { event: 'agent_log'; nodeIndex: number; messages: Json[]; replace: boolean; processData: { [key: string]: Json } }
  | { event: 'human_input_required'; nodeIndex: number; kind: 'question' | 'approval'; request: { [key: string]: Json } }
)

/** Everything the run panel and canvas show of one run. */
export interface RunView {
  run: RunRecord | null
  /** Node attempts by their index in the run. */
  nodes: ReadonlyMap<number, NodeRecord>
  /** Streamed text by node attempt, until the attempt finishes with its outputs. */
  texts: ReadonlyMap<number, string>
  /** Rounds reached by iterations and loops, by node id. */
  rounds: ReadonlyMap<string, number>
  pending: readonly PendingInput[]
  /** The reply of a chatflow turn so far; empty for workflow runs. */
  answer: string
  /** Knowledge the reply drew on, with 引用和归属 on. */
  citations: readonly Citation[]
  /** Last event applied; older or repeated events are ignored. */
  sequence: number
}

/** A view with nothing in it yet. */
export const EMPTY_RUN: RunView = { run: null, nodes: new Map(), texts: new Map(), rounds: new Map(), pending: [], answer: '', citations: [], sequence: -1 }

/**
 * Fold one event into a run view.
 * @param view - current view.
 * @param event - next event from the Host.
 * @returns the new view; the same view for an event already applied.
 */
export function applyRunEvent(view: RunView, event: RunEvent): RunView {
  if (event.sequence <= view.sequence) return view
  const next = { ...view, sequence: event.sequence }
  switch (event.event) {
    case 'run_snapshot':
      return { ...EMPTY_RUN, sequence: event.sequence, run: event.detail.run, answer: event.detail.answer ?? '',
        citations: event.detail.citations ?? [],
        nodes: new Map(event.detail.nodes.map(node => [node.index, node])) }
    case 'workflow_started':
      return { ...next, run: event.run }
    case 'workflow_finished':
      return { ...next, run: event.run, pending: [] }
    case 'node_started':
    case 'node_finished':
    case 'node_retry': {
      const nodes = new Map(view.nodes).set(event.node.index, event.node)
      const settled = event.event !== 'node_started'
      const texts = settled ? without(view.texts, event.node.index) : view.texts
      const pending = settled ? view.pending.filter(item => item.nodeIndex !== event.node.index) : view.pending
      return { ...next, nodes, texts, pending }
    }
    case 'iteration_started':
    case 'iteration_next':
    case 'iteration_completed':
    case 'loop_started':
    case 'loop_next':
    case 'loop_completed':
      return { ...next, rounds: new Map(view.rounds).set(event.nodeId, event.index) }
    case 'text_chunk':
      return { ...next, texts: new Map(view.texts).set(event.nodeIndex, (event.replace ? '' : view.texts.get(event.nodeIndex) ?? '') + event.text) }
    case 'message':
      return { ...next, answer: (event.replace ? '' : view.answer) + event.text }
    case 'message_citations':
      return { ...next, citations: event.citations }
    case 'agent_log': {
      const node = view.nodes.get(event.nodeIndex)
      if (!node) return next
      const prior = node.processData?.messages
      const messages = event.replace || !Array.isArray(prior) ? event.messages : [...prior, ...event.messages]
      return { ...next, nodes: new Map(view.nodes).set(event.nodeIndex, { ...node, processData: { ...event.processData, messages } }) }
    }
    case 'human_input_required':
      return { ...next, pending: [...view.pending.filter(item => item.nodeIndex !== event.nodeIndex),
        { nodeIndex: event.nodeIndex, kind: event.kind, request: event.request }] }
  }
}

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  if (!map.has(key)) return map
  const copy = new Map(map)
  copy.delete(key)
  return copy
}

/**
 * Node states for the canvas: while a whole-graph run is going, nodes not reached yet wait; otherwise only nodes that ran
 * show a state.
 * @param view - run view.
 * @param graph - graph the run belongs to.
 * @returns state by node id.
 */
export function canvasStates(view: RunView, graph: EditorGraph): Map<string, NodeRunState> {
  const states = new Map<string, NodeRunState>()
  if (!view.run) return states
  // A single-step run touches one node; the rest of the graph is not waiting for it.
  if (view.run.status === 'running' && view.run.triggeredFrom !== 'single-step') {
    for (const node of graph.nodes) if (node.type !== 'custom-note') states.set(node.id, 'waiting')
  }
  // Later attempts of a node, such as another round or a retry, replace earlier ones.
  for (const node of [...view.nodes.values()].sort((a, b) => a.index - b.index)) {
    states.set(node.nodeId, node.status === 'retry' ? 'running' : node.status)
  }
  return states
}

/** One row of the tracing tree. */
export interface TraceItem {
  node: NodeRecord
  /** Attempts inside this iteration or loop, by round. */
  rounds: { index: number; items: TraceItem[] }[]
}

const position = (node: NodeRecord): RunPosition | undefined => {
  const value = node.metadata.iteration
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.nodeId === 'string' && typeof value.index === 'number'
    ? value as unknown as RunPosition : undefined
}

/**
 * Arrange node attempts as Dify's tracing panel does: top-level attempts in order, with each iteration's or loop's
 * attempts grouped under it by round.
 * @param view - run view.
 * @returns the tree.
 */
export function traceTree(view: RunView): TraceItem[] {
  const ordered = [...view.nodes.values()].sort((a, b) => a.index - b.index)
  const containers = new Map<string, TraceItem>()
  const roots: TraceItem[] = []
  for (const node of ordered) {
    const item: TraceItem = { node, rounds: [] }
    const where = position(node)
    // The newest attempt of a container collects children that follow it.
    if (node.nodeType === 'iteration' || node.nodeType === 'loop') containers.set(node.nodeId, item)
    const owner = where && containers.get(where.nodeId)
    if (!where || !owner) { roots.push(item); continue }
    let round = owner.rounds.find(entry => entry.index === where.index)
    if (!round) { round = { index: where.index, items: [] }; owner.rounds.push(round) }
    round.items.push(item)
  }
  return roots
}

/**
 * The latest attempt of each node, for the Last run tab.
 * @param view - run view.
 * @returns attempts by node id.
 */
export function latestAttempts(view: RunView): Map<string, NodeRecord> {
  const latest = new Map<string, NodeRecord>()
  for (const node of [...view.nodes.values()].sort((a, b) => a.index - b.index)) latest.set(node.nodeId, node)
  return latest
}
