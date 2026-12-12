/** Reading loosely typed DSL values in the editor's UI. */

/**
 * Text of a scalar value.
 * @param value - DSL value.
 * @param fallback - text for missing or non-scalar values.
 * @returns the string, number or boolean as text, otherwise `fallback`.
 */
export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}
