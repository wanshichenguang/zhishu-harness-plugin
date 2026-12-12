/** Confirmed node failures eligible for configured retry or error routing. */
import { z } from 'zod'

/** Bounded Dify retry settings; omission leaves a single attempt. */
export const workflowRetrySchema = z.object({ retry_enabled: z.boolean(), max_retries: z.number().int().min(0).max(10),
  retry_interval: z.number().int().min(0).max(60000) }).strict().refine(value => !value.retry_enabled || value.max_retries > 0,
  'Enabled retries require at least one retry')

/** Completion is known; callers must not use this for lost, cancelled or unauthorized operations. */
export class WorkflowNodeFailure extends Error {
  /**
   * @param message - recorded failure explanation.
   * @param retryable - whether explicit node retry settings may repeat this operation.
   */
  constructor(message: string, readonly retryable: boolean) { super(message); this.name = 'WorkflowNodeFailure' }
}

/** Run-wide output budget exhaustion also stops sibling executions. */
export class WorkflowOutputLimitError extends Error {}
