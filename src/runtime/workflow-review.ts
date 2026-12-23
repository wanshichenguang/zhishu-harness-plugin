/** The graph owns the review policy; upstream values can only supply tool arguments. */
import { z } from 'zod'
import { workflowRetrySchema } from './workflow-failure.ts'

const nonblank = (max: number) => z.string().min(1).max(max).refine(value => !!value.trim(), '不能留空')
const resource = nonblank(200)
const field = z.strictObject({
  key: nonblank(200).refine(key => !['__proto__', 'prototype', 'constructor'].includes(key), '不支持该字段名'),
  label: nonblank(80).optional(), editable: z.boolean().optional(), widget: z.enum(['text', 'textarea']).optional(),
})
const review = z.strictObject({
  resource_id: resource.optional(), tool_name: nonblank(200).optional(),
  title: nonblank(80).optional(), unit: nonblank(8).optional(),
  fields: z.array(field).max(100).refine(fields => new Set(fields.map(f => f.key)).size === fields.length,
    '审核字段不能重复').optional(),
})
/** Tool policies keyed by the mounted resource and the original MCP tool name. */
export const toolReviewsSchema = z.array(review.extend({ resource_id: resource })).max(100).optional()

/**
 * Check that the requested reviews correspond to the Agent's actual tools.
 * @param node - Agent bindings and retry settings.
 * @returns The first binding problem, or undefined for a valid configuration.
 */
export function agentReviewIssue(node: {
  tool_reviews?: z.infer<typeof toolReviewsSchema>
  resources: { mcp: string[]; tool: string[] }
  retry_config?: unknown
}): string | undefined {
  if (!node.tool_reviews?.length) return
  if (workflowRetrySchema.optional().parse(node.retry_config)?.retry_enabled) return '含工具审核的 Agent 不能自动重试'
  const seen = new Set<string>()
  for (const { resource_id, tool_name } of node.tool_reviews) {
    const mcp = node.resources.mcp.includes(resource_id)
    if (mcp === node.resources.tool.includes(resource_id)) return '人机协作只能绑定已挂载的工具或 MCP'
    if (mcp && !tool_name) return '请选择需要审核的 MCP 子工具'
    if (!mcp && tool_name) return '普通工具不能指定 MCP 子工具'
    const key = JSON.stringify([resource_id, tool_name])
    if (seen.has(key)) return '同一工具不能重复配置审核'
    seen.add(key)
  }
}

const agentSettings = z.object({
  tool_reviews: toolReviewsSchema, retry_config: z.unknown().optional(),
  resources: z.object({ mcp: z.array(z.string()), tool: z.array(z.string()) }),
})
/**
 * Reject invalid policies before publication or single-node execution.
 * @param data - Agent configuration from the workflow document.
 * @param draft - Permit incomplete selections while saving a draft.
 */
export function validateAgentReviews(data: Record<string, unknown>, draft = false): void {
  if (data.tool_reviews === undefined) return
  if (draft) {
    z.array(review.partial()).max(100).parse(data.tool_reviews)
    return
  }
  const issue = agentReviewIssue(agentSettings.parse(data))
  if (issue) throw Error(issue)
}

/**
 * Select a whole input so arrays and objects retain their types.
 * @param items - A selector or a literal JSON string.
 * @returns The variable path, or undefined for a non-selector.
 */
export function reviewSelector(items: unknown): string[] | undefined {
  if (typeof items !== 'string') return
  return /^\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}$/.exec(items.trim())?.[1]?.split('.')
}

const rows = z.array(z.record(z.string(), z.json())).max(100)
/**
 * Parse raw or already decoded review input without interpreting any row as a template.
 * @param value - A JSON object or an array of up to 100 objects.
 * @returns The ordered rows; an empty array requires no interaction.
 */
export function reviewRows(value: unknown) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) }
    catch { throw Error('人机协作需要 JSON 对象或对象数组') }
  }
  const list = Array.isArray(value) ? value : [value]
  if (list.length > 100) throw Error('人机协作每批最多 100 条')
  if (list.some(row => row && typeof row === 'object' && Object.hasOwn(row, '__proto__'))) throw Error('不支持该字段名')
  const result = rows.safeParse(list)
  if (!result.success) throw Error('人机协作需要 JSON 对象或对象数组')
  return result.data
}

const settings = z.object({ items: z.string().max(256 * 1024), review, execute: z.boolean() })
/**
 * Validate the fixed policy separately from the variable that supplies its inputs.
 * @param data - Human review node configuration.
 * @param draft - Permit incomplete references or missing tool selections when saving.
 * @returns The selected tool policy, input expression and execution flag.
 */
export function parseReviewNode(data: unknown, draft = false) {
  const node = settings.parse(data)
  if (draft) return node
  if (node.execute && !node.review.resource_id) throw Error('审核通过后执行工具需要绑定资源')
  if (node.review.tool_name && !node.review.resource_id) throw Error('请先选择 MCP 资源')
  if (!reviewSelector(node.items)) {
    if (node.items.includes('{{#')) throw Error('审核数据请使用单个完整变量引用，不支持嵌入模板')
    reviewRows(node.items)
  }
  return node
}
