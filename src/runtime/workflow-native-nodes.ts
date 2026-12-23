import { knowledgeFields } from './workflow-citation-text.ts'
/** Dify node execution over an isolated workflow variable pool. */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WorkflowGraph } from './workflow-graph.ts'
import type { NativeNodeContext, NativeNodeResult } from './workflow-native-engine.ts'
import { modelNode, httpNode, renderTemplate } from './workflow-native-nodes-host.ts'
import { WorkflowNodeFailure } from './workflow-failure.ts'
import { reviewRows, reviewSelector } from './workflow-review.ts'

import { display, dynamic, mapped, nodeRecord, nodeRecords, reference, selection } from './workflow-native-nodes-values.ts'

type Read = NativeNodeContext['read']
type Data = Record<string, JsonValue>
function contains(haystack: JsonValue | undefined, needle: JsonValue | undefined): boolean {
  return typeof haystack === 'string' ? haystack.includes(display(needle))
    : Array.isArray(haystack) ? haystack.some(item => isDeepStrictEqual(item, needle))
    : haystack !== null && typeof haystack === 'object' && Object.hasOwn(haystack, String(needle))
}
function matches(item: Data, read: Read): boolean {
  const actual = read(selection(item.variable_selector))
  let expected = dynamic(item.value ?? null, read)
  if (typeof actual === 'boolean' && typeof expected === 'string') {
    const parsed: unknown = JSON.parse(expected)
    if (typeof parsed !== 'boolean' && typeof parsed !== 'number') throw new Error('Invalid boolean condition value')
    expected = Boolean(parsed)
  }
  const empty = !actual || (typeof actual === 'object' && Object.keys(actual).length === 0)
  switch (item.comparison_operator) {
    case 'empty': return empty
    case 'not empty': return !empty
    case 'null': return actual == null
    case 'not null': return actual != null
    case 'exists': return actual != null
    case 'not exists': return actual == null
    case 'contains': return contains(actual, expected)
    case 'not contains': return !contains(actual, expected)
    case 'in': return contains(expected, actual)
    case 'not in': return !contains(expected, actual)
    case 'all of': return Array.isArray(expected) && expected.every(value => contains(actual, value))
    case 'start with': return typeof actual === 'string' && actual.startsWith(display(expected))
    case 'end with': return typeof actual === 'string' && actual.endsWith(display(expected))
    case 'is': return isDeepStrictEqual(actual, expected)
    case 'is not': return actual != null && !isDeepStrictEqual(actual, expected)
    case '=': return Number(actual) === Number(expected)
    case '≠': return Number(actual) !== Number(expected)
    case '>': return Number(actual) > Number(expected)
    case '≥': return Number(actual) >= Number(expected)
    case '<': return Number(actual) < Number(expected)
    case '≤': return Number(actual) <= Number(expected)
    default: throw new Error('Unsupported workflow comparison')
  }
}
/** Evaluate the branch or loop's configured comparison group. */
export function nativeConditions(conditions: unknown, logic: unknown, read: Read): boolean {
  const group = nodeRecords(conditions)
  return logic === 'or' ? group.some(item => matches(item, read)) : group.every(item => matches(item, read))
}
function assign(item: Data, ctx: NativeNodeContext): void {
  const selector = selection(item.variable_selector), old = ctx.read(selector)
  const value = item.input_type === 'variable' ? ctx.read(selection(item.value)) : item.value
  const array = () => { if (!Array.isArray(old)) throw new Error('Expected an array assignment target'); return old }
  let next: JsonValue
  switch (item.operation) {
    case 'clear': next = Array.isArray(old) ? [] : typeof old === 'number' ? 0 : typeof old === 'boolean' ? false : typeof old === 'string' ? '' : {}; break
    case 'append': next = [...array(), value ?? null]; break
    case 'extend': if (!Array.isArray(value)) throw new Error('Expected an array to extend'); next = [...array(), ...value]; break
    case 'remove-first': next = array().slice(1); break
    case 'remove-last': next = array().slice(0, -1); break
    case 'set': case 'over-write':
      next = typeof old === 'number' ? Number(value) : typeof old === 'boolean' && typeof value === 'string' ? value === 'true'
        : (Array.isArray(old) || old !== null && typeof old === 'object') && typeof value === 'string' ? z.json().parse(JSON.parse(value)) : value ?? null
      break
    case '+=': next = Number(old) + Number(value); break
    case '-=': next = Number(old) - Number(value); break
    case '*=': next = Number(old) * Number(value); break
    case '/=': next = Number(old) / Number(value); break
    default: throw new Error('Unsupported variable assignment')
  }
  if (typeof next === 'number' && !Number.isFinite(next)) throw new Error('Invalid numeric assignment')
  ctx.write(selector, next)
}
/** Execute one configured node and return the fields addressable through its output selectors. */
export async function executeNativeNode(node: WorkflowGraph['nodes'][number], ctx: NativeNodeContext): Promise<NativeNodeResult> {
  ctx.signal.throwIfAborted()
  const d = node.data, read = ctx.read
  switch (d.type) {
    case 'start': case 'dsh-inputs': {
      // An expanded child has its own unbound fields, even when the parent uses the same names.
      const supplied = d.type === 'start' ? ctx.inputs : {}
      const values = nodeRecords(d.variables).map(field => {
        const name = String(field.variable)
        const empty = field.type === 'array' || field.type === 'file-list' ? [] : field.type === 'checkbox' ? false
          : field.type === 'number' || field.type === 'file' || field.type === 'json_object' ? null : ''
        return [name, (Object.hasOwn(supplied, name) ? supplied[name] : undefined) ?? field.default ?? empty]
      })
      return { outputs: { ...supplied, ...Object.fromEntries(values) } }
    }
    case 'loop-start': case 'iteration-start': case 'loop-end': return { outputs: {} }
    case 'end': return { outputs: mapped(d.outputs, read) }
    case 'answer': {
      const files: JsonValue[] = []
      const answer = String(d.answer).replace(reference, (_token, path: string) => {
        const value = read(path.split('.')), candidates = Array.isArray(value) ? value : [value]
        const uploads = candidates.filter((file): file is Data => !!file && typeof file === 'object' && !Array.isArray(file)
          && typeof file.name === 'string' && typeof file.path === 'string' && typeof file.size === 'number'
          && /^(attachments|inputs|outputs)\//.test(file.path))
        if (uploads.length || path === 'sys.files') {
          files.push(...uploads)
          // Generated files have their own delivery cards. Keep uploaded-file links for existing replies.
          return uploads.filter(file => !String(file.path).startsWith('outputs/')).map(file =>
            `${String(file.mime_type ?? '').startsWith('image/') ? '!' : ''}[${String(file.name)}](dsh-file:${String(file.path)})`).join('\n')
        }
        if (Array.isArray(value)) return value.map(item => '- ' + display(item)).join('\n')
        return display(value)
      })
      return { outputs: { answer, files } }
    }
    case 'template-transform': {
      const inputs = mapped(d.variables, read)
      return { inputs, outputs: { output: await renderTemplate(String(d.template), inputs, ctx) } }
    }
    case 'if-else': {
      const found = nodeRecords(d.cases).find(c => nativeConditions(c.conditions, c.logical_operator, read))
      const route = found ? String(found.case_id) : 'false'
      return { outputs: { result: !!found, selected_case_id: found?.case_id ?? null }, route }
    }
    case 'assigner': for (const i of nodeRecords(d.items)) assign(i, ctx); return { outputs: {} }
    case 'variable-aggregator': {
      const first = (selectors: unknown) => z.array(z.array(z.string())).parse(selectors).map(s => read(s)).find(v => v != null)
      const advanced = nodeRecord(d.advanced_settings ?? {})
      if (advanced.group_enabled) return { outputs: Object.fromEntries(nodeRecords(advanced.groups).map(g => [String(g.group_name), { output: first(g.variables) ?? null }])) }
      return { outputs: { output: first(d.variables) ?? null } }
    }
    case 'llm': return modelNode(node.id, d, ctx)
    case 'http-request': return httpNode(d, ctx)
    case 'code': {
      const inputs = mapped(d.variables, read)
      const outputs = nodeRecord(await ctx.call('code', { language: String(d.code_language), code: String(d.code), inputs }))
      for (const [key, rule] of Object.entries(nodeRecord(d.outputs))) {
        const type = String(nodeRecord(rule).type), value = outputs[key]
        const valid = (v: JsonValue | undefined, t: string) => t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : typeof v === t
        const array = /^array\[(\w+)\]$/.exec(type)
        if (!(array ? Array.isArray(value) && value.every(v => valid(v, array[1]!)) : valid(value, type))) {
          throw new WorkflowNodeFailure(`Invalid code output: ${key}`, true)
        }
      }
      return { inputs, outputs }
    }
    case 'dsh-human-review': {
      const selector = reviewSelector(d.items)
      const items = reviewRows(selector ? read(selector) : d.items)
      const outputs = items.length ? nodeRecord(await ctx.call('review', { items }))
        : { approved: [], rejected: [], results: [], count: 0 }
      return { inputs: { items }, outputs }
    }
    case 'dsh-browser': {
      const inputs = mapped(d.variables, read)
      return { inputs, outputs: nodeRecord(await ctx.call('browser', { inputs })) }
    }
    case 'dsh-agent': {
      const inputs = mapped(d.variables, read)
      return { inputs, outputs: nodeRecord(await ctx.call('agent', { inputs }, text => ctx.publicText(text))) }
    }
    case 'document-extractor': {
      const raw = read(selection(d.variable_selector)), files = Array.isArray(raw) ? raw : [raw]
      const result = nodeRecord(await ctx.call('document', { files: files.map(v => nodeRecord(v)), parser: String(d.parser ?? 'anydoc') }))
      const texts = z.array(z.string()).parse(result.texts)
      return { inputs: { variable_selector: raw ?? null }, outputs: { text: Array.isArray(raw) ? texts : texts[0] ?? '' } }
    }
    case 'knowledge-retrieval': {
      const query = display(read(selection(d.query_variable_selector)))
      if (!query.trim()) throw new Error('The query is empty')
      const filter = nodeRecord(d.metadata_filtering_conditions ?? {})
      const result = nodeRecord(await ctx.call('knowledge', { query, dataset_ids: z.array(z.string()).parse(d.dataset_ids ?? []),
        config: nodeRecord(d.multiple_retrieval_config ?? {}), metadata_filtering_mode: String(d.metadata_filtering_mode ?? 'disabled'),
        metadata_filtering_conditions: { logical_operator: filter.logical_operator ?? 'and', conditions: nodeRecords(filter.conditions).map(i => ({ ...i, value: dynamic(i.value ?? null, read) })) },
        metadata_model: nodeRecord(d.metadata_model_config ?? {}).name ?? null }))
      const hits = Array.isArray(result.result) ? result.result : []
      const fields = ctx.citationNumbers ? knowledgeFields(hits) : {
        context: hits.map(hit => hit && typeof hit === 'object' && !Array.isArray(hit) ? display(hit.content) : '').join('\n\n'),
        sources: [], diagnostics: [],
      }
      return { inputs: { query }, outputs: { result: hits, ...fields } }
    }
    default: throw new Error(`Unsupported workflow node: ${d.type}`)
  }
}
