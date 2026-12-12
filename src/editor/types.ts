/** Shapes the workflow editor works on: Dify DSL graph nodes and edges, variable types and selectors. */

/** JSON value as stored in the DSL. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

/** Dify `data` of one node: `type` and `title` always, everything else per node type. */
export type NodeData = { type: string; title: string; desc?: string } & { [key: string]: Json | undefined }

/** One canvas node as Dify stores it in `workflow.graph.nodes`. */
export interface EditorNode {
  id: string
  /** `custom` for workflow nodes, `custom-note` for notes, `custom-iteration-start` / `custom-loop-start` for container entries. */
  type: string
  position: { x: number; y: number }
  data: NodeData
  /** Container owning this node. */
  parentId?: string | undefined
  width?: number | undefined
  height?: number | undefined
  zIndex?: number | undefined
  /** Other DSL fields round-trip untouched. */
  [key: string]: unknown
}

/** One connection; `sourceHandle` names the branch for conditions and failure routes. */
export interface EditorEdge {
  id: string
  source: string
  target: string
  sourceHandle: string
  targetHandle: string
  [key: string]: unknown
}

/** The editable part of a workflow document. */
export interface EditorGraph {
  nodes: EditorNode[]
  edges: EditorEdge[]
}

/** Dify variable type names. */
export type VarType = 'string' | 'number' | 'integer' | 'secret' | 'boolean' | 'object' | 'file' | 'array' | 'array[string]'
  | 'array[number]' | 'array[object]' | 'array[boolean]' | 'array[file]' | 'array[any]' | 'any'

/** A variable a node offers to later nodes; objects may describe their fields. */
export interface VariableDescriptor {
  name: string
  type: VarType
  description?: string | undefined
  children?: VariableDescriptor[] | undefined
}

/** `[node id or sys/env/conversation, field, ...path]`. */
export type Selector = readonly string[]

/** A conversation variable of a chatflow, as Dify declares it; `value` is the default of a new conversation. */
export interface ConversationVariable {
  id: string
  name: string
  value_type: 'string' | 'number' | 'boolean' | 'object' | 'array[string]' | 'array[number]' | 'array[boolean]' | 'array[object]'
  value: Json
  description: string
}

/**
 * Values a node may read beside node outputs. A bare list of environment variables means workflow mode; a chatflow adds its
 * conversation variables.
 */
export type VariableScope = readonly EnvironmentVariable[]
  | { environment: readonly EnvironmentVariable[]
    conversation: readonly ConversationVariable[]
    /** The app manages context for all its LLM nodes, which then remember the conversation unless they opt out. */
    managed: boolean }

/** An environment variable of the document. */
export interface EnvironmentVariable {
  name: string
  value_type: 'string' | 'number' | 'secret'
  value?: string | number
  description?: string
}
