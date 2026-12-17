/** Authenticated task polling. Commands are submitted once; interrupted callers cancel and await settlement. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { PlatformError } from './errors.ts'

const contextSchema = z.object({ id: z.uuid(), revision: z.number().int(), pending: z.boolean(),
  desired_state: z.string(), observed_state: z.string(), policy: z.object({ command_seconds: z.number().int().positive() }) })
const taskSchema = z.object({ id: z.uuid(), state: z.enum(['queued', 'running', 'finished', 'cancelled', 'unknown']),
  uncertain: z.boolean(), result: z.unknown() })
/**
 * Host-private request closure, permanently bound to the captured login.
 * @param path - client API path.
 * @param signal - HTTP request lifetime.
 * @param body - optional POST fields.
 * @returns platform envelope data.
 */
export type SandboxRequest = (path: string, signal: AbortSignal, body?: unknown) => Promise<unknown>

/** A transport failure for which task completion or cleanup cannot be confirmed. */
export class SandboxUncertainError extends Error {}

/** One conversation's serialized task queue; never retries command submission. */
export class SandboxTransport {
  private context?: z.infer<typeof contextSchema>
  private tail: Promise<unknown> = Promise.resolve()
  /**
   * @param call - captured account HTTP operation.
   * @param conversation - durable Agent conversation identity for filesystem and subprocess operations.
   * @param pollMs - configured polling interval.
   * @param cleanupMs - bound for cancellation confirmation after caller cancellation.
   */
  constructor(private readonly call: SandboxRequest, private readonly conversation: string,
    private readonly pollMs: number, private readonly cleanupMs: number) {}

  /**
   * Serialize one file or command operation with the conversation's existing tasks.
   * @param body - validated provider operation, without a request key.
   * @param signal - caller/account lifetime.
   * @returns confirmed task result; unknown outcomes reject and are never replayed.
   */
  execute(body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const pending = this.tail.then(() => this.perform(body, signal))
    this.tail = pending.catch(() => {})
    return pending
  }

  /** Remove the workspace owned exclusively by this preview. */
  async release() {
    await this.tail
    if (!this.context) return
    await this.call(`/sandboxes/${this.context.id}/state`, AbortSignal.timeout(this.cleanupMs),
      { revision:this.context.revision, desired_state:'deleted' })
    this.context = undefined
  }

  private async acquire(signal: AbortSignal) {
    if (this.context?.observed_state === 'running' && !this.context.pending && this.context.desired_state === 'running') return this.context
    while (true) {
      const context = contextSchema.parse(await this.call('/sandboxes/acquire', signal, { conversation_id: this.conversation }))
      this.context = context
      if (context.observed_state === 'error' || context.desired_state === 'deleted') throw new Error('Sandbox allocation failed')
      if (!context.pending) {
        if (context.desired_state === 'running' && context.observed_state === 'running') return context
        if (context.desired_state === 'stopped' && context.observed_state === 'stopped') {
          try {
            await this.call(`/sandboxes/${context.id}/state`, signal, { revision: context.revision, desired_state: 'running' })
          } catch (error) {
            if (!(error instanceof PlatformError)
              || !['SANDBOX_REVISION', 'SANDBOX_BUSY'].includes(error.code ?? '')) throw error
          }
        }
      }
      await delay(this.pollMs, undefined, { signal })
    }
  }

  private async perform(body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    const context = await this.acquire(signal)
    const base = `/sandboxes/${context.id}/tasks`
    const requestKey = randomUUID()
    const payload = { ...body, request_key: requestKey,
      ...(body.kind === 'command' ? { timeout_seconds: typeof body.timeout_seconds==='number'
        ? Math.min(body.timeout_seconds,context.policy.command_seconds) : context.policy.command_seconds } : {}) }
    let task: z.infer<typeof taskSchema> | undefined
    try {
      task = taskSchema.parse(await this.call(base, signal, payload))
      while (task.state === 'queued' || task.state === 'running') {
        await delay(this.pollMs, undefined, { signal })
        task = taskSchema.parse(await this.call(`${base}/${task.id}`, signal))
      }
    } catch (error) {
      // A lost POST response can hide an accepted command. Look up its key; never resubmit it.
      const cleanup = AbortSignal.timeout(this.cleanupMs)
      try {
        if (!task) {
          const found = await this.call(`${base}?request_key=${requestKey}`, cleanup)
          if (found !== null) task = taskSchema.parse(found)
        }
        if (task && (task.state === 'queued' || task.state === 'running')) {
          await this.call(`${base}/${task.id}/cancel`, cleanup, {})
          do {
            await delay(this.pollMs, undefined, { signal: cleanup })
            task = taskSchema.parse(await this.call(`${base}/${task.id}`, cleanup))
          } while (task.state === 'queued' || task.state === 'running')
        }
      } catch (cleanupError) {
        throw new SandboxUncertainError(`Sandbox result is uncertain (${context.id}, ${requestKey}); execution was not retried`,
          { cause: new AggregateError([error, cleanupError]) })
      }
      if (!task && !(error instanceof PlatformError)) {
        throw new SandboxUncertainError(`Sandbox submission is uncertain (${context.id}, ${requestKey}); execution was not retried`, { cause: error })
      }
      if (signal.aborted && body.kind === 'command' && task && !task.uncertain) {
        if (task.state === 'finished') return task.result
        if (task.state === 'cancelled') return { exit_code: null, timed_out: false, cancelled: true,
          truncated: false, stdout: '', stderr: '' }
      }
      throw error
    }
    if (task.uncertain || task.state === 'unknown') throw new SandboxUncertainError(`Sandbox result is uncertain (${context.id}, ${requestKey}); execution was not retried`)
    if (task.state === 'cancelled') throw new Error('Sandbox task cancelled')
    return task.result
  }
}

/**
 * Decode a file task result without treating a task failure as an empty file.
 * @param value - untrusted task result.
 * @returns file response fields.
 */
export function fileResult(value: unknown): Record<string, unknown> {
  const result = z.object({ file: z.record(z.string(), z.unknown()) }).parse(value).file
  if (typeof result.error === 'string') throw new PlatformError(409, String(result.message), `SANDBOX_FILE_${result.error}`)
  return result
}

/** Decoded platform command result shared by workflow nodes and the subprocess provider. */
export const commandResultSchema = z.object({ exit_code: z.number().int().nullable(), timed_out: z.boolean(), cancelled: z.boolean(),
  truncated: z.boolean(), stdout: z.base64(), stderr: z.base64() })
