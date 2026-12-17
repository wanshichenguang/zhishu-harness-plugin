/** File and command tools shared by hosted runs and the desktop's platform sandbox. */
import { posix } from 'node:path'
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Defaults apply only in platform sandboxes. They never grant local file or shell access. */
export const sandboxToolsSchema = z.object({
  terminal: z.boolean().default(true), edit: z.boolean().default(true), view_image: z.boolean().default(true),
  read_file: z.boolean().default(false), team: z.boolean().default(false),
}).strict().prefault({})
/** Per-node switches parsed at workflow admission. */
export type SandboxTools = z.output<typeof sandboxToolsSchema>
/** Operations supplied by an account-bound sandbox. */
export interface SandboxIO<Image> {
  cwd: string
  command(command: string, signal: AbortSignal, cwd?: string, timeoutSeconds?: number): Promise<JsonValue>
  read(path: string, signal: AbortSignal): Promise<string>
  patch(path: string, content: string, original: string | null, signal: AbortSignal): Promise<void>
  image(path: string, signal: AbortSignal): Promise<Image>
}

/** Public tool names available to the task model. */
export const sandboxToolDefinitions = [
  { name: 'exec_command', description: 'Run one foreground Bash command in the sandbox. Optionally choose a workspace cwd and a shorter timeout in seconds.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' },
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 86400 } }, required: ['command'] } },
  { name: 'apply_patch', description: 'Create or update one UTF-8 file. To create it, omit old_text and pass all text in new_text. To edit, replace one exact, unique old_text with new_text. Use a relative path for a deliverable.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'new_text'] } },
  { name: 'view_image', description: 'View the actual PNG, JPEG, GIF or WebP image in a sandbox file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'read_file', description: 'Read a sandbox UTF-8 text file such as SKILL.md.',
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
const pathField = z.string().min(1).max(4096).regex(/^[^\\\0]+$/)
/**
 * Resolve sandbox paths, validate arguments and apply a single conditional write.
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
    if (!path.startsWith(io.cwd + '/') && !path.startsWith(io.cwd.replace('/outputs/', '/temp/') + '/'))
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
