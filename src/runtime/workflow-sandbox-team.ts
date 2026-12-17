import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Each invocation starts at most three independent tasks with a shared sandbox. */
export const sandboxTeamTool = {
  name: 'run_team',
  description: 'Delegate 1–3 independent tasks in parallel. Children share your files and available tools but cannot delegate further. Give each a self-contained task and distinct output names. Review their results.',
  parameters: { type:'object', required:['tasks'], additionalProperties:false, properties:{
    tasks:{ type:'array', minItems:1, maxItems:3, items:{ type:'string', minLength:1, maxLength:8192 } },
  } },
}

/**
 * Run sibling tasks concurrently, keeping successful results if another task fails.
 * @param args - Untrusted model tool input.
 * @param signal - Parent cancellation and deadline.
 * @param run - Node-owned child loop with delegation disabled.
 * @returns Ordered results or per-task errors. Cancellation terminates the entire team.
 */
export async function runSandboxTeam(args: unknown, signal: AbortSignal,
  run: (task: string, signal: AbortSignal) => Promise<string>): Promise<JsonValue> {
  const { tasks } = z.strictObject({ tasks:z.array(z.string().trim().min(1).max(8192)).min(1).max(3) }).parse(args)
  signal.throwIfAborted()
  const results = await Promise.allSettled(tasks.map(async task => run(task, signal)))
  signal.throwIfAborted()
  return results.map((result, index): JsonValue => {
    if (result.status === 'rejected') return { task:index+1, error: String(result.reason instanceof Error ? result.reason.message : result.reason).slice(0,1024) }
    return { task:index+1, text: result.value.slice(0,16384), truncated: result.value.length>16384 }
  })
}
