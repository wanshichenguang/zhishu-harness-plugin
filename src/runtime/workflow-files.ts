/** Workflow file inputs as Dify describes them: kinds by extension, Start input settings, and text formats read without a parser. */
import { extname } from 'node:path'
import { z } from 'zod'

/** Dify's file kinds and the extensions each accepts. */
export const WORKFLOW_FILE_KINDS = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'],
  document: ['txt', 'md', 'mdx', 'markdown', 'pdf', 'html', 'xlsx', 'xls', 'doc', 'docx', 'csv', 'eml', 'msg', 'pptx', 'ppt', 'xml', 'epub'],
  audio: ['mp3', 'm4a', 'wav', 'amr', 'mpga'],
  video: ['mp4', 'mov', 'mpeg', 'webm'],
} as const
/** A Dify file kind, or `custom` for a declared extension outside them. */
export type WorkflowFileKind = keyof typeof WORKFLOW_FILE_KINDS | 'custom'

/** Formats whose text is the file itself, read on this computer without the platform parser. */
const PLAIN_TEXT = new Set(['txt', 'md', 'mdx', 'markdown', 'csv', 'json', 'html', 'htm', 'xml', 'svg', 'yaml', 'yml', 'vtt', 'properties', 'log'])

/**
 * Extension of a file name, lower case and without the dot.
 * @param name - file name.
 * @returns the extension, or an empty string.
 */
export function workflowFileExtension(name: string): string {
  return extname(name).slice(1).toLowerCase()
}

/**
 * Kind of a file by its extension, as Dify classifies uploads.
 * @param name - file name.
 * @returns the kind; `custom` when no Dify kind lists the extension.
 */
export function workflowFileKind(name: string): WorkflowFileKind {
  const extension = workflowFileExtension(name)
  for (const [kind, extensions] of Object.entries(WORKFLOW_FILE_KINDS)) {
    if ((extensions as readonly string[]).includes(extension)) return kind as WorkflowFileKind
  }
  return 'custom'
}

/**
 * Whether a file's text can be read as is.
 * @param name - file name.
 * @returns true for plain-text formats.
 */
export function workflowPlainText(name: string): boolean {
  return PLAIN_TEXT.has(workflowFileExtension(name))
}

/** The file settings of one Start input, as Dify stores them. */
export const workflowFileSettings = z.object({
  type: z.enum(['file', 'file-list']),
  allowed_file_types: z.array(z.enum(['image', 'document', 'audio', 'video', 'custom'])).optional(),
  allowed_file_extensions: z.array(z.string()).optional(),
  max_length: z.number().int().positive().optional(),
}).loose()

/**
 * Check uploads against a Start input's settings.
 * @param settings - the Start input.
 * @param names - names of the files given for it.
 * @throws when a file's kind or extension is not accepted, or there are too many files.
 */
export function checkWorkflowFiles(settings: z.infer<typeof workflowFileSettings>, names: readonly string[]): void {
  const limit = settings.type === 'file' ? 1 : settings.max_length ?? Number.POSITIVE_INFINITY
  if (names.length > limit) throw new Error(`At most ${limit} file${limit === 1 ? '' : 's'} can be given here`)
  const kinds = settings.allowed_file_types
  // Inputs saved before V36 declare no kinds and accept any file.
  if (!kinds?.length) return
  const extensions = (settings.allowed_file_extensions ?? []).map(item => item.replace(/^\./, '').toLowerCase())
  for (const name of names) {
    const kind = workflowFileKind(name)
    if (kinds.includes(kind) && kind !== 'custom') continue
    if (kinds.includes('custom') && extensions.includes(workflowFileExtension(name))) continue
    throw new Error(`This input does not accept ${name}`)
  }
}
