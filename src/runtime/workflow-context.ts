import { z } from 'zod'
import { historyLimit } from '../chat-defaults.ts'
export const workflowContextSchema = z.object({
  safetyRatio: z.number().min(0).max(0.25).default(0.05),
  turns: z.number().int().min(1).max(historyLimit).optional(),
  enabled: z.boolean().default(false),
  thresholdRatio: z.number().min(0.1).max(0.95).default(0.8),
  retainRatio: z.number().min(0.01).max(0.5).default(0.16),
  maxSummaryTokens: z.number().int().min(128).max(32768).default(4096),
  thresholdTokens: z.number().int().positive().optional(),
  outputReserveTokens: z.number().int().positive().optional(),
}).strict().prefault({})
