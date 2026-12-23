import { textReference } from './values.ts'
import type { Json } from './types.ts'

/** Only whole input references are resolved. A literal is never interpolated. */
export function reviewItems(value: unknown): {rows?: Record<string, Json>[]; path?: string[]} | null {
  if (typeof value !== 'string' || value.length > 262144) return null
  const raw = value.trim()
  if (!raw) return null
  if (raw.includes('{{#')) {
    const ref = raw.matchAll(textReference).next().value
    return ref && ref[0] === raw ? { path: ref[1]!.split('.') } : null
  }
  try {
    const data = JSON.parse(raw)
    const rows = Array.isArray(data) ? data : [data]
    if (rows.length > 100 || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return null
    return { rows }
  } catch { return null }
}
