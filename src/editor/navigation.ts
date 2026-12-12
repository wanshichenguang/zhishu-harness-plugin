/** Where the canvas must move to show a node: the node picked elsewhere in the editor. */
import type { EditorNode } from './types.ts'

/** Zoom and offset of the canvas, as React Flow reports it. */
export interface CanvasViewport { x: number; y: number; zoom: number }
/** Size of the canvas the reader sees. */
export interface CanvasBox { width: number; height: number }
/** Node size on the canvas, in graph units. */
export interface NodeSize { width: number; height: number }

/** Space a node may be off-screen by without the canvas moving to it. */
export const NODE_MARGIN = 24

/**
 * Whether a node is fully inside the visible part of the canvas.
 * @param viewport - canvas offset and zoom.
 * @param box - visible canvas size.
 * @param node - node with its position.
 * @param size - node size; containers carry their own frame.
 * @returns true when the node needs no scrolling.
 */
export function nodeVisible(viewport: CanvasViewport, box: CanvasBox, node: Pick<EditorNode, 'position'>, size: NodeSize): boolean {
  const left = viewport.x + node.position.x * viewport.zoom
  const top = viewport.y + node.position.y * viewport.zoom
  return left >= NODE_MARGIN && top >= NODE_MARGIN
    && left + size.width * viewport.zoom <= box.width - NODE_MARGIN
    && top + size.height * viewport.zoom <= box.height - NODE_MARGIN
}

/**
 * Centre of a node in graph units, for `setCenter`.
 * @param node - node with its position.
 * @param size - node size.
 * @returns the point the viewport should centre on.
 */
export function nodeCentre(node: Pick<EditorNode, 'position'>, size: NodeSize): { x: number; y: number } {
  return { x: node.position.x + size.width / 2, y: node.position.y + size.height / 2 }
}
