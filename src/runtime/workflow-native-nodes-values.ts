/** JSON variables, selectors, and text references used by native workflow nodes. */
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { NativeNodeContext } from './workflow-native-engine.ts'

type Read = NativeNodeContext['read']
type Data = Record<string, JsonValue>

const recordSchema = z.record(z.string(), z.json())
export function nodeRecord(value: unknown): Data { return recordSchema.parse(value) }
export function nodeRecords(value: unknown): Data[] { return recordSchema.array().parse(value ?? []) }
export function selection(value: unknown): string[] { return z.array(z.string()).parse(value) }
export function display(value: JsonValue | undefined): string {
  return value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value)
}
export const reference = /\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g
export function substitute(value: unknown, read: Read): string {
  return String(value ?? '').replace(reference, (_token, path: string) => {
    const selected = read(path.split('.'))
    return path === 'sys.files' && Array.isArray(selected) && !selected.length ? '' : display(selected)
  })
}
export function dynamic(value: JsonValue, read: Read): JsonValue {
  if (Array.isArray(value)) return value.map(v => dynamic(v, read))
  if (typeof value !== 'string') return value
  const m = /^\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}$/.exec(value.trim())
  return m ? read(m[1]!.split('.')) ?? null : substitute(value, read)
}
export function mapped(value: unknown, read: Read): Data {
  return Object.fromEntries(nodeRecords(value).map(item => [String(item.variable), read(selection(item.value_selector)) ?? null]))
}
