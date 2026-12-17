/** File and command tools shared by hosted runs and the desktop's platform sandbox. */
import { randomUUID } from 'node:crypto'
import { join, posix } from 'node:path'
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { commandResultSchema } from './sandbox-transport.ts'

/** Defaults apply only in platform sandboxes. They never grant local file or shell access. */
export const sandboxToolsSchema = z.object({
  terminal: z.boolean().default(true), edit: z.boolean().default(true), view_image: z.boolean().default(true),
  read_file: z.boolean().default(false), team: z.boolean().default(false),
}).strict().prefault({})
/** Per-node switches parsed at workflow admission. */
export type SandboxTools = z.output<typeof sandboxToolsSchema>
/** An absent terminal or text switch follows the selected skills until explicitly configured. */
export const localToolsSchema = z.strictObject({
  terminal: z.boolean().optional(), edit: z.boolean().optional(), view_image: z.boolean().optional(),
  read_file: z.boolean().optional(), team: z.boolean().optional(),
}).optional()

/**
 * Resolve the five local switches without changing the stored follow-skill settings.
 * @param settings - explicit overrides from the local tab.
 * @param skillCount - number of selected local skills.
 * @returns tools available after workspace consent and model capability checks.
 */
export function resolveLocalTools(settings: z.infer<typeof localToolsSchema>, skillCount: number): SandboxTools {
  return {
    terminal: settings?.terminal ?? skillCount > 0, edit: settings?.edit ?? true, view_image: settings?.view_image ?? true,
    read_file: settings?.read_file ?? skillCount > 0, team: settings?.team ?? false,
  }
}
/** Operations supplied by the selected workspace. Local adapters enforce their own native path policy. */
export interface SandboxIO<Image> {
  cwd: string
  scratch?: string | undefined
  /** Resolve local native paths, including the per-run write scope for apply_patch. */
  resolvePath?: (path: string, operation: string) => string
  command(command: string, signal: AbortSignal, cwd?: string, timeoutSeconds?: number): Promise<JsonValue>
  read(path: string, signal: AbortSignal): Promise<string>
  patch(path: string, content: string | Buffer, original: string | null, signal: AbortSignal): Promise<void>
  image(path: string, signal: AbortSignal): Promise<Image>
}

/**
 * Keep short command output inline. Save larger captures byte-for-byte outside deliverables.
 * @param command - validated sandbox result, possibly already truncated by the platform.
 * @param io - node output directory and conditional file writer, independent of command cwd.
 * @param signal - node lifetime, including any writes after command completion.
 * @returns command outcome with a bounded preview and confirmed capture paths.
 */
export async function sandboxCommandOutput(command: z.output<typeof commandResultSchema>,
  io: Pick<SandboxIO<unknown>, 'cwd' | 'patch' | 'scratch'>, signal: AbortSignal): Promise<JsonValue> {
  const { timed_out, cancelled, truncated } = command
  const result: Record<string, JsonValue> = { exitCode: command.exit_code }
  if (timed_out || cancelled) {
    Object.assign(result, { timed_out, cancelled, error: cancelled ? 'Command cancelled' : 'Command timed out' })
  }
  if (truncated) {
    result.truncated = true
    result.warning = 'Output was truncated. A prefix or suffix may be missing, including in saved files.'
  }
  for (const stream of ['stdout', 'stderr'] as const) {
    const bytes = Buffer.from(command[stream], 'base64')
    if (bytes.length <= 4096) {
      result[stream] = bytes.toString('utf8')
      continue
    }
    const head = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, 1024), { stream: true })
    let tail = bytes.length - 1024
    while (tail < bytes.length && (bytes[tail]! & 0xc0) === 0x80) tail++
    result[stream] = head + '\n…\n' + bytes.toString('utf8', tail)
    result.truncated = truncated
    const capture: Record<string, JsonValue> = { bytes: bytes.length }
    result[stream + '_capture'] = capture
    if (!io.scratch && (!io.cwd.startsWith('/workspace/outputs/') || posix.resolve(io.cwd) !== io.cwd)) {
      capture.error = 'Temporary directory unavailable'
      continue
    }
    const file = randomUUID() + '.' + stream + '.log'
    const path = io.scratch ? join(io.scratch, file) : io.cwd.replace('/outputs/', '/temp/') + '/' + file
    try {
      await io.patch(path, bytes, null, signal)
    } catch {
      // A failed or uncertain file write must not discard the command outcome or replay the command.
      signal.throwIfAborted()
      capture.error = 'Could not confirm saving this capture. Only the preview is available.'
      continue
    }
    capture.path = path
  }
  return result
}

/** Public tool names available to the task model. */
export const sandboxToolDefinitions = [
  { name: 'exec_command', description: 'Run one foreground command using the current workspace shell. Optionally choose a workspace cwd and a shorter timeout in seconds. Long streams return a preview. Inspect stdout_capture.path or stderr_capture.path with shell commands. If truncated, the capture is incomplete.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' },
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 86400 } }, required: ['command'] } },
  { name: 'apply_patch', description: 'Create or update one UTF-8 file. To create it, omit old_text and pass all text in new_text. To edit, replace one exact, unique old_text with new_text. Use a relative path for a deliverable.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'new_text'] } },
  { name: 'view_image', description: 'View the actual PNG, JPEG, GIF or WebP image in a workspace file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'read_file', description: 'Read a workspace UTF-8 text file such as SKILL.md.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
]
/**
 * Map a public tool name to its switch.
 * @param options - validated node settings.
 * @param name - model tool name.
 * @returns whether the configured tool may run.
 */
export function sandboxToolEnabled(options: SandboxTools, name: string): boolean {
  switch (name) {
    case 'exec_command': return options.terminal
    case 'apply_patch': return options.edit
    case 'view_image': return options.view_image
    case 'read_file': return options.read_file
    default: return false
  }
}
const pathField = z.string().min(1).max(4096).refine(path => !path.includes('\0'))
/**
 * Resolve workspace paths, validate arguments and apply a single conditional write.
 * @param name - tool already approved for the current task.
 * @param args - untrusted model arguments.
 * @param io - bound sandbox operations and the delivery directory.
 * @param signal - node lifetime.
 * @returns text/JSON result and an optional native image attachment.
 */
export async function executeSandboxTool<Image>(name: string, args: unknown, io: SandboxIO<Image>,
  signal: AbortSignal): Promise<{ result: JsonValue; image?: Image }> {
  signal.throwIfAborted()
  const resolve = (path: string) => {
    if (io.resolvePath) return io.resolvePath(path, name)
    if (path.includes('\\')) throw new Error('Use POSIX paths in the sandbox')
    const absolute = posix.resolve(io.cwd, path)
    if (absolute !== '/workspace' && !absolute.startsWith('/workspace/')) throw new Error('Outside the sandbox workspace')
    return absolute
  }
  if (name === 'exec_command') {
    const value = z.strictObject({ command: z.string().trim().min(1).max(16000), cwd: pathField.optional(),
      timeout_seconds: z.number().int().positive().max(86400).optional() }).parse(args)
    return { result: await io.command(value.command, signal, resolve(value.cwd ?? '.'), value.timeout_seconds) }
  }
  if (name === 'apply_patch') {
    const value = z.strictObject({ path: pathField, old_text: z.string().min(1).optional(), new_text: z.string() }).parse(args)
    const path = resolve(value.path)
    if (!io.resolvePath && !path.startsWith(io.cwd + '/') && !path.startsWith(io.cwd.replace('/outputs/', '/temp/') + '/'))
      throw new Error('Save changes to the current output or temporary directory')
    const original = value.old_text === undefined ? null : await io.read(path, signal)
    let next = value.new_text
    if (original !== null && value.old_text !== undefined) {
      const at = original.indexOf(value.old_text)
      if (at === -1 || original.lastIndexOf(value.old_text) !== at) throw new Error('old_text must match exactly once')
      next = original.slice(0, at) + next + original.slice(at + value.old_text.length)
    }
    await io.patch(path, next, original, signal)
    return { result: { path, action: original === null ? 'created' : 'updated' } }
  }
  const path = resolve(z.strictObject({ path: pathField }).parse(args).path)
  if (name === 'view_image') return { result: { path }, image: await io.image(path, signal) }
  if (name === 'read_file') return { result: await io.read(path, signal) }
  throw new Error('Unknown sandbox tool')
}
