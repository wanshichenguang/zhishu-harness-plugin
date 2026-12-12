/** Left-to-right layered layout: longest-path layers, barycentre ordering, containers sized to their contents. */
import { NODE_WIDTH, ownerOf } from './graph.ts'
import type { EditorGraph, EditorNode } from './types.ts'

const LAYER_GAP = 100
const NODE_GAP = 80
const NODE_HEIGHT = 90
const PADDING = { top: 65, right: 16, bottom: 20, left: 16 }

const size = (node: EditorNode) => ({ width: node.width ?? NODE_WIDTH, height: node.height ?? NODE_HEIGHT })

/**
 * Lay out one level: each node in the layer after its longest incoming path, ordered to keep edges short.
 * @param nodes - nodes of the level.
 * @param graph - whole graph, for edges.
 * @param origin - top-left corner of the level.
 * @returns new positions by node id.
 */
function layoutLevel(nodes: EditorNode[], graph: EditorGraph, origin: { x: number; y: number }): Map<string, { x: number; y: number }> {
  const ids = new Set(nodes.map(node => node.id))
  const edges = graph.edges.filter(item => ids.has(item.source) && ids.has(item.target))
  const layer = new Map<string, number>()
  const visit = (id: string, trail: Set<string>): number => {
    const known = layer.get(id)
    if (known !== undefined) return known
    // A cycle cannot be placed in layers; its back edge is ignored.
    const incoming = edges.filter(item => item.target === id && !trail.has(item.source))
    const value = incoming.length ? Math.max(...incoming.map(item => visit(item.source, new Set([...trail, id])) + 1)) : 0
    layer.set(id, value)
    return value
  }
  for (const node of nodes) visit(node.id, new Set())
  const layers: EditorNode[][] = []
  for (const node of nodes) (layers[layer.get(node.id) as number] ??= []).push(node)
  const order = new Map<string, number>()
  const positions = new Map<string, { x: number; y: number }>()
  let x = origin.x
  for (const column of layers) {
    // Barycentre of the predecessors keeps branches in the order their handles appear.
    const weight = (node: EditorNode) => {
      const sources = edges.filter(item => item.target === node.id).map(item => order.get(item.source) ?? 0)
      return sources.length ? sources.reduce((sum, value) => sum + value, 0) / sources.length : node.position.y
    }
    column.sort((a, b) => weight(a) - weight(b) || a.position.y - b.position.y)
    let y = origin.y
    for (const [index, node] of column.entries()) {
      order.set(node.id, index)
      positions.set(node.id, { x, y })
      y += size(node).height + NODE_GAP
    }
    x += Math.max(...column.map(node => size(node).width)) + LAYER_GAP
  }
  return positions
}

/**
 * Arrange the whole graph, innermost containers first so each container fits its laid-out children.
 * @param graph - current graph.
 * @returns the graph with new positions and container sizes.
 */
export function layoutGraph(graph: EditorGraph): EditorGraph {
  let nodes = graph.nodes
  const depth = (node: EditorNode): number => {
    const owner = nodes.find(item => item.id === ownerOf(node))
    return owner ? depth(owner) + 1 : 0
  }
  const containers = nodes.filter(node => node.data.type === 'iteration' || node.data.type === 'loop').sort((a, b) => depth(b) - depth(a))
  for (const container of containers) {
    const children = nodes.filter(node => node.parentId === container.id)
    const positions = layoutLevel(children, { nodes, edges: graph.edges }, { x: PADDING.left, y: PADDING.top })
    nodes = nodes.map(node => positions.has(node.id) ? { ...node, position: positions.get(node.id) as { x: number; y: number } } : node)
    const placed = nodes.filter(node => node.parentId === container.id)
    const width = Math.max(...placed.map(node => node.position.x + size(node).width)) + PADDING.right
    const height = Math.max(...placed.map(node => node.position.y + size(node).height)) + PADDING.bottom
    nodes = nodes.map(node => node.id === container.id ? { ...node, width: Math.max(width, 420), height: Math.max(height, 200) } : node)
  }
  const top = nodes.filter(node => !node.parentId && node.type !== 'custom-note')
  const positions = layoutLevel(top, { nodes, edges: graph.edges }, { x: 80, y: 282 })
  const placed = (node: EditorNode) =>
    positions.has(node.id) ? { ...node, position: positions.get(node.id) as { x: number; y: number } } : node
  return { nodes: nodes.map(placed),
    edges: graph.edges }
}
