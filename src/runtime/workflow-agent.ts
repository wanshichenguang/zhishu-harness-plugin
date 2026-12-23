import { deferredResourcesSchema, validateDeferredResources } from './workflow-deferred-tools.ts'
import { z } from 'zod'
import { workflowContextSchema } from './workflow-context.ts'
import { agentReviewIssue, toolReviewsSchema } from './workflow-review.ts'
import { maxReadBatchSize } from '../browser-limits.js'
import { sandboxToolsSchema, localToolsSchema, resolveLocalTools } from './workflow-sandbox-tools.ts'
export const agentNodeSchema = z.object({
  tool_reviews: toolReviewsSchema,
  browser: z.boolean().optional(),
  browser_settings: z.object({
    keep_tabs_open: z.boolean().optional(),
    read_batch_size: z.int().min(1).max(maxReadBatchSize).optional(),
  }).optional(),
  deferred_resources: deferredResourcesSchema,
  sandbox_tools: sandboxToolsSchema,
  local_tools: localToolsSchema,
  context: workflowContextSchema,
  instructions: z.string().max(64000).optional(),
  task: z.string().trim().min(1).max(64000),
  model: z.object({ provider: z.string().min(1), name: z.string().min(1), completion_params: z.object({
    temperature:z.number().min(0).max(2).optional(), max_tokens:z.number().int().positive().optional(),
    reasoning_effort:z.string().optional(),
  }).optional() }),
  max_steps: z.number().int().min(1).max(100),
  timeout_seconds: z.number().int().min(1).max(3600),
  approval: z.enum(['ask', 'allow']),
  ask_user: z.boolean().optional(),
  execution: z.object({ environment: z.enum(['sandbox', 'local']), sandbox: z.enum(['platform', 'configured']).optional() }),
  resources: z.object({ skill: z.array(z.string()).max(100), tool: z.array(z.string()).max(100),
    mcp: z.array(z.string()).max(100), prompt: z.array(z.string()).max(0), workflow: z.array(z.string()).max(100),
    // Platform knowledge bases searched with each one's own settings, through the knowledge_search tool.
    knowledge: z.array(z.string().regex(/^\d{1,18}$/)).max(50).optional() }),
  skill_assets: z.record(z.string(), z.object({ id: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    workflow_id: z.uuid() })).optional(),
}).loose().superRefine((node, ctx) => {
  validateDeferredResources(node, ctx)
  const issue = agentReviewIssue(node)
  if (issue) ctx.addIssue({ code: 'custom', path: ['tool_reviews'], message: issue })
  if (node.mode) ctx.addIssue({ code: 'custom', message: 'Workflow Agents do not use chat modes; remove mode' })
  const tools = node.execution.environment === 'sandbox' ? node.sandbox_tools : resolveLocalTools(node.local_tools, node.resources.skill.length)
  if (node.resources.skill.length && !tools.terminal && !tools.read_file) {
    ctx.addIssue({ code: 'custom', message: '使用技能需要开启终端或读取文件工具' })
  }
  if (node.execution.environment === 'sandbox' && node.execution.sandbox !== 'platform') ctx.addIssue({ code: 'custom', message: 'Only platform sandbox is available' })
})
