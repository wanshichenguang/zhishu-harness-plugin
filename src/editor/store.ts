/** Editor state outside React: the document being edited, the selection, and undo/redo history. */
import { fitContainers } from './graph.ts'
import type { ConversationVariable, EditorGraph, EditorNode, EnvironmentVariable, Json, NodeData, VariableScope } from './types.ts'

/** The workflow document as the editor holds it; fields it does not edit round-trip untouched. */
export interface EditorDocument {
  version: string
  kind: 'app'
  app: { name: string; mode: string; [key: string]: unknown }
  workflow: {
    /** Other graph fields round-trip through spreads. */
    graph: EditorGraph & { viewport?: { x: number; y: number; zoom: number } }
    environment_variables: EnvironmentVariable[]
    /** Declared in chatflows; absent or empty in workflows. */
    conversation_variables?: ConversationVariable[]
    /** Dify's app features: opener, suggested questions and file upload of a chatflow. */
    features?: { [key: string]: Json }
    [key: string]: unknown
  }
  [key: string]: unknown
}

/** Dify's app mode of chatflows. */
export const CHAT_MODE = 'advanced-chat'

/**
 * What nodes of a document may read beside node outputs.
 * @param document - workflow document.
 * @returns the environment variables, with the conversation variables for a chatflow.
 */
export function documentScope(document: EditorDocument): VariableScope {
  const environment = document.workflow.environment_variables
  return document.app.mode === CHAT_MODE
    ? { environment, conversation: document.workflow.conversation_variables ?? [], managed: contextSettings(document).enabled }
    : environment
}

/** App-level context management of a chatflow (`dsh.context`): how much of the conversation its models see. */
export interface ContextSettings {
  enabled: boolean
  /** Most recent turns the models see. */
  turns: number
  /** Older turns are dropped, or folded into a summary by a model. */
  compression: 'drop' | 'summary'
  /** Model that writes the summary; the first model node's when `null`. */
  model: { provider: string; name: string } | null
}

/**
 * Read a document's context management settings.
 * @param document - workflow document.
 * @returns the settings, off when the document has none, as one imported from Dify.
 */
export function contextSettings(document: EditorDocument): ContextSettings {
  const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
  const context = record(record(document.dsh).context), model = record(context.model)
  return { enabled: context.enabled === true, turns: typeof context.turns === 'number' ? context.turns : 10,
    compression: context.compression === 'summary' ? 'summary' : 'drop',
    model: typeof model.provider === 'string' && typeof model.name === 'string' && model.provider && model.name
      ? { provider: model.provider, name: model.name } : null }
}

/** A node field the checklist pointed at, marked in its panel until another node is selected. */
export interface Attention {
  node: string
  field: string
}

/** What a render reads; a new object whenever anything changes. */
export interface EditorSnapshot {
  document: EditorDocument
  selected: string | null
  canUndo: boolean
  canRedo: boolean
  /** Field a checklist problem asked the reader to fix. */
  attention: Attention | null
  /** Increases with every change to the document, for autosave. */
  revision: number
}

const HISTORY = 50
/** Edits to one node's fields within this window merge into one undo step. */
const MERGE_MS = 1000

/** Editor state with history; structural changes and merged field edits are undoable. */
export class EditorStore {
  private past: EditorDocument[] = []
  private future: EditorDocument[] = []
  private listeners = new Set<() => void>()
  private snapshot: EditorSnapshot
  private merging: { node: string; at: number } | undefined

  /**
   * @param document - document to edit.
   * @param now - clock for merging field edits.
   */
  constructor(document: EditorDocument, private readonly now: () => number = Date.now) {
    this.snapshot = { document, selected: null, canUndo: false, canRedo: false, attention: null, revision: 0 }
  }

  /**
   * Current state, for `useSyncExternalStore`.
   * @returns the latest snapshot.
   */
  readonly getSnapshot = (): EditorSnapshot => this.snapshot

  /**
   * Listen for changes.
   * @param listener - called after each change.
   * @returns unsubscribe.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(next: Partial<EditorSnapshot>): void {
    const revision = next.document && next.document !== this.snapshot.document ? this.snapshot.revision + 1 : this.snapshot.revision
    this.snapshot = { ...this.snapshot, ...next, revision, canUndo: this.past.length > 0, canRedo: this.future.length > 0 }
    for (const listener of this.listeners) listener()
  }

  private record(document: EditorDocument, merge?: string): void {
    const at = this.now()
    const merged = merge !== undefined && this.merging?.node === merge && at - this.merging.at < MERGE_MS
    if (!merged) this.past = [...this.past.slice(1 - HISTORY), this.snapshot.document]
    this.merging = merge === undefined ? undefined : { node: merge, at }
    this.future = []
    this.publish({ document })
  }

  /** The graph being edited. */
  get graph(): EditorGraph { return this.snapshot.document.workflow.graph }

  /**
   * Change the graph as one undo step.
   * @param change - returns the new graph.
   */
  apply(change: (graph: EditorGraph) => EditorGraph): void {
    const next = change(this.graph)
    if (next === this.graph) return
    const document = this.snapshot.document
    const graph = { ...document.workflow.graph, nodes: next.nodes, edges: next.edges }
    this.record({ ...document, workflow: { ...document.workflow, graph } })
  }

  /**
   * Change one node's configuration; quick successive edits to the same node undo together.
   * @param id - node.
   * @param change - returns the new data.
   */
  updateNode(id: string, change: (data: NodeData) => NodeData): void {
    const document = this.snapshot.document
    const nodes = document.workflow.graph.nodes.map(node => node.id === id ? { ...node, data: change(node.data) } : node)
    this.record({ ...document, workflow: { ...document.workflow, graph: { ...document.workflow.graph, nodes } } }, id)
  }

  /**
   * Move nodes without an undo step for every pointer move; call `apply` at drag end to record it.
   * @param positions - new positions by id.
   */
  move(positions: ReadonlyMap<string, { x: number; y: number }>): void {
    const document = this.snapshot.document
    const nodes = document.workflow.graph.nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id) as EditorNode['position'] } : node)
    const graph = fitContainers({ ...document.workflow.graph, nodes })
    this.publish({ document: { ...document, workflow: { ...document.workflow, graph: { ...document.workflow.graph, ...graph } } } })
  }

  /**
   * Record a gesture made of unrecorded steps, such as a drag through `move`, as one undo step.
   * @param before - document when the gesture began.
   */
  commit(before: EditorDocument): void {
    if (before === this.snapshot.document) return
    this.past = [...this.past.slice(1 - HISTORY), before]; this.future = []; this.merging = undefined
    this.publish({})
  }

  /**
   * Change document fields outside the graph, such as environment variables, as one undo step.
   * @param change - returns the new document.
   */
  updateDocument(change: (document: EditorDocument) => EditorDocument): void {
    this.record(change(this.snapshot.document))
  }

  /**
   * Remember the viewport without an undo step.
   * @param viewport - canvas position and zoom.
   */
  setViewport(viewport: { x: number; y: number; zoom: number }): void {
    const document = this.snapshot.document
    this.publish({ document: { ...document, workflow: { ...document.workflow, graph: { ...document.workflow.graph, viewport } } } })
  }

  /**
   * Select a node, or clear the selection. Choosing another node drops a marked checklist field.
   * @param id - node id or `null`.
   */
  select(id: string | null): void {
    const attention = this.snapshot.attention?.node === id ? this.snapshot.attention : null
    if (id === this.snapshot.selected && attention === this.snapshot.attention) return
    this.publish({ selected: id, attention })
  }

  /**
   * Select a node and mark the field a checklist problem is about.
   * @param id - node to show.
   * @param field - field name the node panel knows, or empty for the whole panel.
   */
  focus(id: string, field: string): void {
    this.publish({ selected: id, attention: { node: id, field } })
  }

  /** Stop marking a checklist field. */
  clearAttention(): void {
    if (this.snapshot.attention) this.publish({ attention: null })
  }

  /** Step back. */
  undo(): void {
    const previous = this.past.at(-1)
    if (!previous) return
    this.past = this.past.slice(0, -1); this.future = [this.snapshot.document, ...this.future]; this.merging = undefined
    this.publish({ document: previous, selected: this.keepSelection(previous) })
  }

  /** Step forward again. */
  redo(): void {
    const next = this.future[0]
    if (!next) return
    this.future = this.future.slice(1); this.past = [...this.past, this.snapshot.document]; this.merging = undefined
    this.publish({ document: next, selected: this.keepSelection(next) })
  }

  private keepSelection(document: EditorDocument): string | null {
    const selected = this.snapshot.selected
    return selected && document.workflow.graph.nodes.some(node => node.id === selected) ? selected : null
  }

  /**
   * Load another document, such as the latest saved copy after a conflict; history starts over.
   * @param document - document to edit.
   */
  replace(document: EditorDocument): void {
    this.past = []; this.future = []; this.merging = undefined
    this.publish({ document, selected: this.keepSelection(document) })
  }
}

/**
 * Remove editor-only fields before saving, as Dify drops `data` keys starting with `_` and canvas selection state.
 * @param document - edited document.
 * @returns a copy fit for the DSL.
 */
export function savedDocument(document: EditorDocument): EditorDocument {
  const clean = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('_')))
  const graph = document.workflow.graph
  const nodes = graph.nodes.map(({ selected: _selected, dragging: _dragging, ...node }) =>
    ({ ...node, data: clean(node.data) as NodeData }))
  const edges = graph.edges.map(({ selected: _selected, ...item }) => ({ ...item, data: clean((item.data ?? {}) as Record<string, Json>) }))
  return { ...document, workflow: { ...document.workflow, graph: { ...graph, nodes, edges } } }
}
