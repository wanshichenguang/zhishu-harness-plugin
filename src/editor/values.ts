/** Reading loosely typed DSL values in the editor's UI. */

/** Dify text reference, including nested object paths. */
export const textReference = /\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}/g

/**
 * Text of a scalar value.
 * @param value - DSL value.
 * @param fallback - text for missing or non-scalar values.
 * @returns the string, number or boolean as text, otherwise `fallback`.
 */
export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}
