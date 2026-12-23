/** Node types the local runner executes: how each runs, what it reads and produces, and where it may run. */
import { z } from 'zod'
import { reviewSelector } from './workflow-review.ts'

/** Node configuration as stored in `node.data`. */
export type WorkflowNodeData = { type: string } & Record<string, unknown>

/** Where a configured node may execute: anywhere, only on the user's computer, or only in the platform sandbox. */
export type WorkflowNodePlacement = 'any' | 'local' | 'platform'

/** Host callbacks available to native workflow nodes. */
export type WorkflowNodeService = 'llm' | 'code' | 'http' | 'agent' | 'document' | 'knowledge' | 'browser' | 'review'

/** A Dify variable selector: `[node id, field, ...path]`, or `sys` / `env` / `conversation` and a name. */
export type WorkflowSelector = readonly string[]

/** Facts the validator, the runner and publication checks share about one node type. */
export interface WorkflowNodeDefinition {
  /** Host services the node may call. */
  readonly services: readonly WorkflowNodeService[]
  /** Allows error routes. Node validation can still forbid automatic retries of side effects. */
  readonly recoverable: boolean
  /**
   * Output fields other nodes may select.
   * @param data - node configuration.
   * @returns field names.
   */
  outputs(data: WorkflowNodeData): string[]
  /**
   * Variables the node reads, from selectors and from `{{#…#}}` references in its text.
   * @param data - node configuration.
   * @returns selectors in configuration order.
   */
  references(data: WorkflowNodeData): WorkflowSelector[]
  /**
   * Execution destination required by this configuration.
   * @param data - node configuration.
   * @returns `local` for browser control or workspace access, `platform` for sandboxed execution, `any` otherwise.
   */
  placement(data: WorkflowNodeData): WorkflowNodePlacement
}

const fields = (names: string[]) => () => names
const none = () => []
const selector = z.array(z.string()).min(2)
const mappings = (value: unknown): WorkflowSelector[] =>
  z.array(z.object({ value_selector: selector }).loose()).parse(value ?? []).map(item => item.value_selector)
/** Dify's text reference: `{{#node.field.path#}}`; `{{#context#}}` and other single-word markers are not variables. */
const REFERENCE = /\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}/g
/**
 * Variable references inside Dify text.
 * @param texts - prompt, URL, header or body text.
 * @returns selectors in order of appearance.
 */
export function workflowTextReferences(...texts: unknown[]): WorkflowSelector[] {
  return texts.filter(text => typeof text === 'string').flatMap(text => [...text.matchAll(REFERENCE)].map(match => (match[1] as string).split('.')))
}
/**
 * Output fields of a node that declares them as `variables`, as Start does.
 * @param data - node configuration.
 * @returns declared variable names.
 */
export function declaredWorkflowOutputs(data: WorkflowNodeData): string[] {
  return z.array(z.object({ variable: z.string() })).parse(data.variables).map(field => field.variable)
}
const anywhere = (): WorkflowNodePlacement => 'any'
const environment = (data: WorkflowNodeData): WorkflowNodePlacement =>
  z.object({ environment: z.enum(['local', 'sandbox']) }).loose().parse(data.execution).environment === 'local' ? 'local' : 'platform'
/** Resolve the location of a code node. Unqualified Dify code runs locally.
 * @param data - code node fields
 * @returns execution environment
 */
export function workflowCodeEnvironment(data: WorkflowNodeData): 'local' | 'sandbox' {
  if ('execution' in data) throw new Error('Use data.dsh.execution for code placement')
  return z.object({ execution: z.enum(['local', 'sandbox']).default('local') }).loose().parse(data.dsh ?? {}).execution
}
const conditions = (value: unknown): WorkflowSelector[] =>
  z.array(z.object({ variable_selector: selector }).loose()).parse(value ?? []).map(item => item.variable_selector)

const native = (outputs: (data: WorkflowNodeData) => string[], references: (data: WorkflowNodeData) => WorkflowSelector[] = none):
WorkflowNodeDefinition => ({ services: [], recoverable: false, outputs, references, placement: anywhere })

/**
 * The file variable an LLM node shows the model, when vision is on.
 * @param data - LLM node data.
 * @returns the selector, possibly empty when none was chosen; `undefined` with vision off.
 */
export function workflowVision(data: WorkflowNodeData): string[] | undefined {
  const vision = z.object({ enabled: z.boolean(),
    configs: z.object({ variable_selector: z.array(z.string()).nullish() }).loose().nullish() })
    .loose().optional().parse(data.vision)
  return vision?.enabled ? vision.configs?.variable_selector ?? [] : undefined
}

/** Every node type the runner accepts, keyed by Dify `data.type`. */
export const workflowNodes: Readonly<Record<string, WorkflowNodeDefinition>> = {
  'start': native(declaredWorkflowOutputs),
  'dsh-inputs': native(declaredWorkflowOutputs),
  'end': native(none, data => mappings(data.outputs)),
  // Dify's Answer node of chatflows: a template whose text is the reply.
  'answer': native(fields(['answer', 'files']), data => workflowTextReferences(data.answer)),
  'template-transform': native(fields(['output']), data => mappings(data.variables)),
  'if-else': native(fields(['result', 'selected_case_id']), data =>
    z.array(z.object({ conditions: z.unknown() }).loose()).parse(data.cases).flatMap(item => conditions(item.conditions))),
  'iteration': native(fields(['output']), data => [z.array(z.string()).parse(data.iterator_selector)]),
  'iteration-start': native(none),
  'loop': native(data => z.array(z.object({ label: z.string() }).loose()).parse(data.loop_variables ?? []).map(item => item.label), data => [
    ...z.array(z.object({ value_type: z.string(), value: z.unknown() }).loose()).parse(data.loop_variables ?? [])
      .flatMap(item => item.value_type === 'variable' ? [selector.parse(item.value)] : []),
    ...conditions(data.break_conditions)]),
  'loop-start': native(none),
  'loop-end': native(none),
  'variable-aggregator': native((data) => {
    const advanced = z.object({ group_enabled: z.boolean(), groups: z.array(z.object({ group_name: z.string() }).loose()) }).loose()
      .optional().parse(data.advanced_settings)
    return advanced?.group_enabled ? advanced.groups.map(group => group.group_name) : ['output']
  }, (data) => {
    const advanced = z.object({ group_enabled: z.boolean(), groups: z.array(z.object({ variables: z.array(selector) }).loose()) }).loose()
      .optional().parse(data.advanced_settings)
    return advanced?.group_enabled ? advanced.groups.flatMap(group => group.variables) : z.array(selector).parse(data.variables ?? [])
  }),
  'assigner': native(none, data => z.array(z.object({ variable_selector: selector, input_type: z.string(), value: z.unknown() }).loose())
    .parse(data.items).flatMap(item => [item.variable_selector, ...item.input_type === 'variable' ? [selector.parse(item.value)] : []])),
  'code': { services: ['code'], recoverable: true, placement: data => workflowCodeEnvironment(data) === 'sandbox' ? 'platform' : 'local',
    outputs: data => [...new Set([...Object.keys(z.record(z.string(), z.unknown()).parse(data.outputs)), 'files', 'images'])],
    references: data => mappings(data.variables) },
  'llm': { services: ['llm'], recoverable: true, placement: anywhere,
    outputs: data => ['text', 'reasoning_content', 'usage', ...data.structured_output_enabled === true ? ['structured_output'] : []],
    references: (data) => {
      const prompts = z.union([z.array(z.object({ text: z.string().optional(), jinja2_text: z.string().nullish() }).loose()),
        z.object({ text: z.string().optional() }).loose()]).parse(data.prompt_template)
      const context = z.object({ enabled: z.boolean(), variable_selector: z.array(z.string()).nullish() }).loose().optional()
        .parse(data.context)
      const memory = z.object({ query_prompt_template: z.string().nullish() }).loose().nullish().parse(data.memory)
      return [...workflowTextReferences(...[prompts].flat().map(prompt => prompt.text), memory?.query_prompt_template),
        ...mappings(z.object({ jinja2_variables: z.unknown() }).loose().optional().parse(data.prompt_config)?.jinja2_variables),
        ...context?.enabled && context.variable_selector?.length ? [context.variable_selector] : [],
        ...workflowVision(data)?.length ? [workflowVision(data) as WorkflowSelector] : []]
    } },
  // Dify's document extractor; the Host extracts text the way pre-V36 trial runs parsed documents.
  'document-extractor': { services: ['document'], recoverable: true, placement: anywhere, outputs: fields(['text']),
    references: data => [selector.parse(data.variable_selector)] },
  // Dify's knowledge retrieval over the run account's platform knowledge bases; manual metadata values may reference variables.
  'knowledge-retrieval': { services: ['knowledge'], recoverable: true, placement: anywhere, outputs: fields(['result', 'context', 'sources', 'diagnostics']),
    references: (data) => {
      const query = z.array(z.string()).optional().parse(data.query_variable_selector) ?? []
      const values = z.object({ conditions: z.array(z.object({ value: z.unknown() }).loose()).nullish() }).loose().nullish()
        .parse(data.metadata_filtering_conditions)?.conditions?.flatMap(item => [item.value].flat()) ?? []
      return [...query.length ? [selector.parse(query)] : [], ...workflowTextReferences(...values.filter(value => typeof value === 'string'))]
    } },
  'http-request': { services: ['http'], recoverable: true, placement: anywhere, outputs: fields(['body', 'status_code', 'headers', 'files']),
    references: (data) => {
      const field = z.object({ value: z.string().optional(), file: z.array(z.string()).optional() }).loose()
      const body = z.object({ data: z.union([z.string(), z.array(field)]) })
        .loose().optional().parse(data.body)
      const items = typeof body?.data === 'string' ? [{ value: body.data }] : body?.data ?? []
      const key = z.object({ config: z.object({ api_key: z.string() }).loose().nullish() }).loose().optional()
        .parse(data.authorization)?.config?.api_key
      return [...workflowTextReferences(data.url, data.headers, data.params, key, ...items.map(item => item.value)),
        ...items.flatMap(item => item.file?.length ? [item.file] : [])]
    } },
  'dsh-human-review': { services: ['review'], recoverable: false, placement: anywhere,
    outputs: fields(['approved', 'rejected', 'results', 'count']),
    references: data => {
      const selector = reviewSelector(data.items)
      return selector ? [selector] : []
    } },
  'dsh-browser': { services: ['browser'], recoverable: true, placement: () => 'local',
    outputs: data => ['success', 'page', 'url', 'text', 'data', 'rows', 'count', 'total', 'truncated', ...z.array(
      z.object({ action: z.string(), field: z.string().optional() })).parse(data.actions)
      .flatMap(step => step.action === 'read' && step.field ? [step.field] : [])],
    references: data => mappings(data.variables) },
  'dsh-agent': { services: ['agent'], recoverable: true, outputs: fields(['text', 'files', 'images']), references: data => mappings(data.variables),
    placement: data => {
      if (data.browser === true) return 'local'
      if (environment(data) === 'platform') return 'platform'
      const tools = z.record(z.string(), z.boolean()).optional().parse(data.local_tools)
      const skills = z.object({ skill: z.array(z.string()) }).loose().parse(data.resources).skill
      return skills.length || tools?.terminal || tools?.edit || tools?.view_image || tools?.read_file ? 'local' : 'any'
    } },
}

/**
 * Look up a node type.
 * @param type - Dify `data.type`.
 * @returns its definition, or `undefined` for a type the runner does not execute.
 */
export function workflowNode(type: string): WorkflowNodeDefinition | undefined {
  return Object.hasOwn(workflowNodes, type) ? workflowNodes[type] : undefined
}
