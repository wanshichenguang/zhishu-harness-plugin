/** Expose only the node's selected resources through one model function. */
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Omission preserves direct tool registration in existing workflows. */
export const deferredResourcesSchema = z.array(z.string().min(1).max(200)).max(300).optional()

/**
 * Check the selection against this node before any resource discovery.
 * @param node - parsed Agent configuration.
 * @param ctx - workflow parser issues.
 */
export function validateDeferredResources(node: {
  deferred_resources?: string[] | undefined
  resources: { mcp: string[]; tool: string[]; workflow: string[] }
}, ctx: z.RefinementCtx): void {
  if (!node.deferred_resources?.length) return
  const allowed = new Set([...node.resources.mcp, ...node.resources.tool, ...node.resources.workflow])
  for (const id of node.deferred_resources) {
    if (!allowed.delete(id)) {
      ctx.addIssue({ code: 'custom', path: ['deferred_resources'], message: '按需调用只能选择已挂载的 MCP、工具或工作流，且不能重复。' })
      break
    }
  }
}

/** One current tool definition. The model receives its parameters only on request. */
export interface DeferredTool {
  name: string
  description?: string | undefined
  parameters: unknown
}

/** Runtime bindings retain credentials and resource access in the host. */
export interface DeferredResource {
  id: string
  name: string
  kind: 'mcp' | 'tool' | 'workflow'
  list: (signal: AbortSignal) => Promise<readonly DeferredTool[]>
  call: (tool: string, args: Record<string, JsonValue>, signal: AbortSignal) => Promise<unknown>
}

/** Safe discovery errors can guide the model without disclosing transport details. */
export class DeferredToolError extends Error {}

const selection = z.string().min(1).max(200)
const pagination = { query: z.string().trim().max(256).optional(), offset: z.number().int().nonnegative().default(0) }
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), ...pagination }),
  z.strictObject({ action: z.literal('search'), resource: selection, ...pagination }),
  z.strictObject({ action: z.literal('schema'), resource: selection, tool: selection.optional() }),
  z.strictObject({ action: z.literal('call'), resource: selection, tool: selection.optional(), arguments: z.record(z.string(), z.json()) }),
])

const definition = {
  name: 'functions_exec' as const,
  description: 'Access additional MCP servers, HTTP tools and workflows selected for this task. Start with list to find resource IDs. Use search with one resource ID for live tool names, schema for its current input parameters, then call with arguments. Use the exact tool name for MCP. Only call executes a tool. Use next_offset to page results.',
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['list', 'search', 'schema', 'call'] },
    resource: { type: 'string', description: 'Resource ID from list. Required except for list.' },
    tool: { type: 'string', description: 'MCP tool name from search for schema or call.' },
    arguments: { type: 'object', description: 'Input object for call. Use {} for no inputs.' },
    query: { type: 'string', description: 'Optional substring for list or search.' },
    offset: { type: 'integer', minimum: 0 },
  } },
}

function page<T>(matches: T[], offset: number) {
  const items = matches.slice(offset, offset + 20)
  const end = offset + items.length
  return { items, total: matches.length, ...(end < matches.length ? { next_offset: end } : {}) }
}

/**
 * Bind discovery to one Agent. Each lookup checks the live catalog of exactly one resource.
 * @param resources - the subset configured for deferred invocation.
 * @returns the model definition and request handler.
 */
export function createDeferredTools(resources: readonly DeferredResource[]) {
  const selected = new Map(resources.map(item => [item.id, item]))
  if (selected.size !== resources.length) throw new Error('Duplicate deferred resource')
  return { definition, async call(input: unknown, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    const args = request.parse(input)
    if (args.action === 'list') {
      const query = args.query?.toLowerCase() ?? ''
      return page(resources.filter(item => (item.name + ' ' + item.kind).toLowerCase().includes(query))
        .map(item => ({ resource: item.id, name: item.name, kind: item.kind })), args.offset)
    }
    const resource = selected.get(args.resource)
    if (!resource) throw new DeferredToolError('Unknown resource. Use list to find a selected resource ID.')
    if (resource.kind === 'mcp' && args.action !== 'search' && !args.tool) {
      throw new DeferredToolError('Specify an MCP tool name from search.')
    }
    const tools = await resource.list(signal)
    signal.throwIfAborted()
    if (args.action === 'search') {
      const query = args.query?.toLowerCase() ?? ''
      const hits = tools.filter(tool => (tool.name + ' ' + (tool.description ?? '')).toLowerCase().includes(query))
      return page(hits.map(tool => ({ resource: resource.id, tool: tool.name, description: tool.description?.slice(0, 240) ?? '' })), args.offset)
    }
    const matches = args.tool ? tools.filter(tool => tool.name === args.tool) : tools
    if (matches.length !== 1) throw new DeferredToolError('Tool unavailable or ambiguous. Use search to check the current catalog.')
    const tool = matches[0]!
    if (args.action === 'schema') {
      return { resource: resource.id, tool: tool.name, description: tool.description ?? '', parameters: tool.parameters }
    }
    return resource.call(tool.name, args.arguments, signal)
  } }
}

/**
 * Derive model parameters from the child workflow's Start fields.
 * @param fields - variables declared by the selected workflow.
 * @param chat - whether the child expects a user question.
 * @returns the input JSON schema shared by both execution hosts.
 */
export function deferredWorkflowParameters(fields: unknown, chat: boolean) {
  const variables = z.array(z.object({
    variable: z.string(), type: z.string(), required: z.boolean().optional(), label: z.string().nullish(),
    default: z.json().optional(), options: z.array(z.string()).nullish(),
  })).parse(fields ?? [])
  const types = new Map(Object.entries({ number: 'number', checkbox: 'boolean', array: 'array', json_object: 'object', file: 'object', 'file-list': 'array' }))
  const properties: Record<string, unknown> = Object.fromEntries(variables.map(field => [field.variable, {
    type: types.get(field.type) ?? 'string', description: field.label ?? field.variable,
    ...(field.default != null ? { default: field.default } : {}),
    ...(field.type === 'select' && field.options?.length ? { enum: field.options } : {}),
  }]))
  const required = variables.filter(field => field.required && field.default == null).map(field => field.variable)
  if (chat) {
    properties['sys.query'] = { type: 'string', description: 'User question' }
    required.push('sys.query')
  }
  return { type: 'object', properties, required, additionalProperties: false }
}
