/** Graph edits with Dify's placement rules: insert at a handle or on an edge, connect, delete, copy and paste. */
import { nodeSpec } from './specs.ts'
import type { EditorEdge, EditorGraph, EditorNode, Json, NodeData, Selector } from './types.ts'

/** Card width; container children sit inside their container's frame. */
export const NODE_WIDTH = 240
/** Gap between a node and one placed after it. */
export const X_OFFSET = 60
/** Gap between stacked siblings. */
export const Y_OFFSET = 39
/** How far an insertion pushes the nodes after it. */
export const INSERT_SHIFT = NODE_WIDTH + X_OFFSET
const NODE_HEIGHT = 80
/** Default container frame and the entry node's place inside it. */
export const CONTAINER_SIZE = { width: 420, height: 200 }
const ENTRY_POSITION = { x: 24, y: 68 }
/** Size of a container's entry node, as Dify draws it. */
const ENTRY_SIZE = { width: 44, height: 48 }
/** Space a container keeps around its children, as Dify's `ITERATION_PADDING`. */
const CONTAINER_PADDING = { top: 65, right: 16, bottom: 20, left: 16 }

const entryTypes = new Map([['iteration-start', 'custom-iteration-start'], ['loop-start', 'custom-loop-start']])
const widthOf = (node: EditorNode) => node.width ?? (entryTypes.has(node.data.type) ? ENTRY_SIZE.width : NODE_WIDTH)
const heightOf = (node: EditorNode) => node.height ?? (entryTypes.has(node.data.type) ? ENTRY_SIZE.height : NODE_HEIGHT)

/**
 * Container a node belongs to.
 * @param node - canvas node.
 * @returns the iteration or loop id, or `undefined` at the top level.
 */
export function ownerOf(node: EditorNode | undefined): string | undefined {
  const owner = node?.data.iteration_id ?? node?.data.loop_id
  return typeof owner === 'string' ? owner : undefined
}

/**
 * Outgoing branch handles of a node.
 * @param data - node configuration.
 * @returns handle ids: condition cases then `false`, or `source` plus `fail-branch` when failures route.
 */
export function sourceHandles(data: NodeData): string[] {
  if (nodeSpec(data.type)?.terminal) return []
  if (data.type === 'if-else') {
    const cases = Array.isArray(data.cases) ? data.cases : []
    return [...cases.flatMap(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.case_id === 'string' ? [item.case_id] : []), 'false']
  }
  return data.error_strategy === 'fail-branch' ? ['source', 'fail-branch'] : ['source']
}

/** Generator for node ids; Dify uses millisecond timestamps, made unique within one graph. */
export type IdSource = () => string
const timestamps: IdSource = () => String(Date.now())
const unique = (graph: EditorGraph, next: IdSource) => {
  const taken = new Set(graph.nodes.map(node => node.id))
  let id = next()
  for (let suffix = 1; taken.has(id); suffix++) id = `${next()}${suffix}`
  return id
}
const edgeId = (source: string, handle: string, target: string) => `${source}-${handle}-${target}-target`
const edge = (source: string, handle: string, target: string): EditorEdge =>
  ({ id: edgeId(source, handle, target), source, target, sourceHandle: handle, targetHandle: 'target' })

/**
 * Create a node, and for containers the entry node inside it.
 * @param graph - graph the node joins, for unique ids.
 * @param type - Dify `data.type`.
 * @param title - display title.
 * @param position - top-left corner, relative to the parent container when there is one.
 * @param parent - container the node goes into.
 * @param ids - id source.
 * @returns the new nodes, the requested one first.
 */
export function createNode(graph: EditorGraph, type: string, title: string, position: { x: number; y: number },
  parent?: EditorNode, ids: IdSource = timestamps): EditorNode[] {
  const spec = nodeSpec(type)
  if (!spec) throw new Error(`Unknown node type: ${type}`)
  const id = unique(graph, ids)
  const scope: Record<string, Json> = parent
    ? parent.data.type === 'loop' ? { isInLoop: true, loop_id: parent.id } : { isInIteration: true, iteration_id: parent.id } : {}
  const node: EditorNode = { id, type: 'custom', position, data: { ...spec.defaults(), ...scope, type, title, desc: '' },
    ...parent ? { parentId: parent.id, zIndex: 1002 } : {} }
  if (!spec.container) return [node]
  const entry = spec.container.entry
  const child: EditorNode = { id: `${id}start`, type: entryTypes.get(entry) as string, position: ENTRY_POSITION, parentId: id,
    draggable: false, selectable: false, zIndex: 1002,
    data: { type: entry, title: '', desc: '', ...type === 'loop' ? { isInLoop: true, loop_id: id } : { isInIteration: true, iteration_id: id } } }
  node.data.start_node_id = child.id
  return [{ ...node, ...CONTAINER_SIZE }, child]
}

/** Where a new node goes: after a node's handle, before a node, or onto the edge between two. */
export interface InsertAt {
  after?: { node: string; handle: string } | undefined
  before?: string | undefined
}

/**
 * Nodes reachable forward from a node inside its own level.
 * @param graph - graph.
 * @param id - first node.
 * @returns ids including `id`.
 */
export function downstream(graph: EditorGraph, id: string): Set<string> {
  const found = new Set([id])
  for (const current of found) for (const item of graph.edges) if (item.source === current) found.add(item.target)
  return found
}

/**
 * Insert a node at a handle or on an edge and connect it, shifting the nodes after it as Dify does.
 * @param graph - current graph.
 * @param type - Dify `data.type`.
 * @param title - display title.
 * @param at - insertion point.
 * @param ids - id source.
 * @returns the new graph and the inserted node's id.
 */
export function insertNode(graph: EditorGraph, type: string, title: string, at: InsertAt,
  ids: IdSource = timestamps): { graph: EditorGraph; id: string } {
  const previous = at.after ? graph.nodes.find(node => node.id === at.after?.node) : undefined
  const next = at.before === undefined ? undefined : graph.nodes.find(node => node.id === at.before)
  const anchor = previous ?? next
  if (!anchor) throw new Error('Insertion needs an existing node')
  const parent = graph.nodes.find(node => node.id === anchor.parentId)
  let nodes = graph.nodes, edges = graph.edges
  let position: { x: number; y: number }
  if (previous && !next) {
    const handle = at.after?.handle as string
    const siblings = edges.filter(item => item.source === previous.id && item.sourceHandle === handle)
      .map(item => nodes.find(node => node.id === item.target)).filter(node => node !== undefined)
    const below = Math.max(...siblings.map(node => node.position.y + heightOf(node) + Y_OFFSET))
    position = { x: previous.position.x + widthOf(previous) + X_OFFSET, y: siblings.length ? below : previous.position.y }
  } else {
    const target = next as EditorNode
    position = { ...target.position }
    const moved = downstream(graph, target.id)
    nodes = nodes.map(node => moved.has(node.id) ? { ...node, position: { x: node.position.x + INSERT_SHIFT, y: node.position.y } } : node)
    const replaced = (item: EditorEdge) =>
      item.source === previous?.id && item.sourceHandle === at.after?.handle && item.target === target.id
    if (previous) edges = edges.filter(item => !replaced(item))
  }
  const created = createNode(graph, type, title, position, parent, ids)
  const node = created[0] as EditorNode
  const handles = sourceHandles(node.data)
  if (previous) edges = [...edges, edge(previous.id, at.after?.handle as string, node.id)]
  if (next && handles.length) edges = [...edges, edge(node.id, handles[0] as string, next.id)]
  return { graph: fitContainers({ nodes: [...nodes, ...created], edges }), id: node.id }
}

/**
 * Keep children inside their container as Dify does: a child stays below the header and right of the left edge,
 * and the container grows to hold its rightmost and lowest child.
 * @param graph - current graph.
 * @returns the graph with children clamped and containers grown; the same graph when nothing changes.
 */
export function fitContainers(graph: EditorGraph): EditorGraph {
  const clamped = graph.nodes.map((node) => {
    if (!node.parentId || entryTypes.has(node.data.type)) return node
    const x = Math.max(node.position.x, CONTAINER_PADDING.left), y = Math.max(node.position.y, CONTAINER_PADDING.top)
    return x === node.position.x && y === node.position.y ? node : { ...node, position: { x, y } }
  })
  const nodes = clamped.map((node) => {
    const children = clamped.filter(child => child.parentId === node.id)
    if (!children.length) return node
    const right = Math.max(...children.map(child => child.position.x + widthOf(child))) + CONTAINER_PADDING.right
    const bottom = Math.max(...children.map(child => child.position.y + heightOf(child))) + CONTAINER_PADDING.bottom
    const width = node.width ?? CONTAINER_SIZE.width, height = node.height ?? CONTAINER_SIZE.height
    return right <= width && bottom <= height ? node : { ...node, width: Math.max(width, right), height: Math.max(height, bottom) }
  })
  return nodes.some((node, index) => node !== graph.nodes[index]) ? { nodes, edges: graph.edges } : graph
}

/**
 * Connect two nodes when Dify would allow it: same level, no self or duplicate link, nothing into a start, and no cycle.
 * @param graph - current graph.
 * @param source - source node id.
 * @param handle - source handle.
 * @param target - target node id.
 * @returns the new graph, or `undefined` when the connection is refused.
 */
export function connect(graph: EditorGraph, source: string, handle: string, target: string): EditorGraph | undefined {
  const from = graph.nodes.find(node => node.id === source), to = graph.nodes.find(node => node.id === target)
  if (!from || !to || source === target || ownerOf(from) !== ownerOf(to)) return undefined
  if (to.data.type === 'start' || entryTypes.has(to.data.type) || !sourceHandles(from.data).includes(handle)) return undefined
  if (graph.edges.some(item => item.source === source && item.sourceHandle === handle && item.target === target)) return undefined
  if (downstream(graph, target).has(source)) return undefined
  return { nodes: graph.nodes, edges: [...graph.edges, edge(source, handle, target)] }
}

/**
 * Delete nodes with the nodes inside them and every edge they touch; Start and container entries stay.
 * @param graph - current graph.
 * @param ids - nodes to delete.
 * @returns the new graph.
 */
export function removeNodes(graph: EditorGraph, ids: Iterable<string>): EditorGraph {
  const removed = new Set([...ids].filter((id) => {
    const node = graph.nodes.find(item => item.id === id)
    return node && node.data.type !== 'start' && !entryTypes.has(node.data.type)
  }))
  for (const current of removed) for (const node of graph.nodes) if (node.parentId === current) removed.add(node.id)
  return { nodes: graph.nodes.filter(node => !removed.has(node.id)),
    edges: graph.edges.filter(item => !removed.has(item.source) && !removed.has(item.target)) }
}

/**
 * Remove edges.
 * @param graph - current graph.
 * @param ids - edge ids.
 * @returns the new graph.
 */
export function removeEdges(graph: EditorGraph, ids: Iterable<string>): EditorGraph {
  const removed = new Set(ids)
  return { nodes: graph.nodes, edges: graph.edges.filter(item => !removed.has(item.id)) }
}

/**
 * Drop edges whose source handle no longer exists, for example after removing a condition case.
 * @param graph - current graph.
 * @returns the graph without dangling branch edges.
 */
export function pruneHandles(graph: EditorGraph): EditorGraph {
  const handles = new Map(graph.nodes.map(node => [node.id, sourceHandles(node.data)]))
  return { nodes: graph.nodes, edges: graph.edges.filter(item => handles.get(item.source)?.includes(item.sourceHandle)) }
}

/** Nodes and the edges between them, as copied. */
export interface Clipboard {
  nodes: EditorNode[]
  edges: EditorEdge[]
}

/**
 * Copy nodes, their container contents and the edges among them.
 * @param graph - current graph.
 * @param ids - selected nodes.
 * @returns a detached copy; Start and container entries are not copied on their own.
 */
export function copyNodes(graph: EditorGraph, ids: Iterable<string>): Clipboard {
  const chosen = new Set([...ids].filter(id => graph.nodes.some(node => node.id === id && node.data.type !== 'start' && !entryTypes.has(node.data.type))))
  for (const current of chosen) for (const node of graph.nodes) if (node.parentId === current) chosen.add(node.id)
  return structuredClone({ nodes: graph.nodes.filter(node => chosen.has(node.id)),
    edges: graph.edges.filter(item => chosen.has(item.source) && chosen.has(item.target)) })
}

/**
 * Replace a selector prefix everywhere in node data: in selector arrays and in `{{#…#}}` text.
 * @param value - node data or part of it.
 * @param from - old selector prefix.
 * @param to - new selector prefix.
 * @returns the rewritten value.
 */
export function renameReferences<T>(value: T, from: Selector, to: Selector): T {
  const source = `{{#${from.join('.')}`
  const target = `{{#${to.join('.')}`
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') return item.split(`${source}#}}`).join(`${target}#}}`).split(`${source}.`).join(`${target}.`)
    if (Array.isArray(item)) {
      const isSelector = item.length >= from.length && item.every(part => typeof part === 'string')
      if (isSelector && from.every((part, index) => item[index] === part)) return [...to, ...item.slice(from.length)]
      return item.map(visit)
    }
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, visit(entry)]))
    return item
  }
  return visit(value) as T
}

/**
 * Paste copied nodes with fresh ids, rewriting references among them; top-level nodes move by `offset`.
 * @param graph - current graph.
 * @param clipboard - copied nodes.
 * @param offset - shift for top-level pasted nodes.
 * @param ids - id source.
 * @returns the new graph and the pasted top-level node ids.
 */
export function pasteNodes(graph: EditorGraph, clipboard: Clipboard, offset: { x: number; y: number },
  ids: IdSource = timestamps): { graph: EditorGraph; pasted: string[] } {
  const mapping = new Map<string, string>()
  let working: EditorGraph = graph
  for (const node of clipboard.nodes) {
    // A container entry is always copied with its container, which comes first.
    const id = entryTypes.has(node.data.type) && node.parentId ? `${mapping.get(node.parentId) as string}start` : unique(working, ids)
    mapping.set(node.id, id)
    working = { nodes: [...working.nodes, { ...node, id }], edges: working.edges }
  }
  const rename = (value: Json): Json => [...mapping].reduce((current, [from, to]) => renameReferences(current, [from], [to]), value)
  const pasted = clipboard.nodes.map((node): EditorNode => {
    const parentId = node.parentId === undefined ? undefined : mapping.get(node.parentId) ?? node.parentId
    const data = rename(node.data as Json) as NodeData
    for (const key of ['iteration_id', 'loop_id', 'start_node_id'] as const) {
      const value = data[key]
      if (typeof value === 'string') data[key] = mapping.get(value) ?? value
    }
    const top = !node.parentId || !mapping.has(node.parentId)
    return { ...node, id: mapping.get(node.id) as string, data, ...parentId === undefined ? {} : { parentId },
      position: top ? { x: node.position.x + offset.x, y: node.position.y + offset.y } : node.position }
  })
  const edges = clipboard.edges.map((item) => {
    const source = mapping.get(item.source) as string, target = mapping.get(item.target) as string
    return { ...item, id: edgeId(source, item.sourceHandle, target), source, target }
  })
  const tops = clipboard.nodes.filter(node => !node.parentId || !mapping.has(node.parentId)).map(node => mapping.get(node.id) as string)
  return { graph: fitContainers({ nodes: [...graph.nodes, ...pasted], edges: [...graph.edges, ...edges] }), pasted: tops }
}

/**
 * Node types offered at a position, as Dify's block selector does.
 * @param types - candidate types.
 * @param container - container the new node goes into, if any.
 * @param graph - current graph, for singletons.
 * @param chat - the document is a chatflow, which answers instead of ending.
 * @returns the offered types.
 */
export function availableTypes(types: readonly string[], container: EditorNode | undefined, graph: EditorGraph, chat = false): string[] {
  return types.filter((type) => {
    const spec = nodeSpec(type)
    if (!spec || entryTypes.has(type)) return false
    if (spec.mode && spec.mode !== (chat ? 'chat' : 'workflow')) return false
    if (spec.singleton && graph.nodes.some(node => node.data.type === type)) return false
    if (type === 'start') return false
    if (spec.loopOnly) return container?.data.type === 'loop'
    return !container || (!spec.container && type !== 'end' && type !== 'answer')
  })
}
