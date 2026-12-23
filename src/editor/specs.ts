/** What the editor knows about each node type: defaults, outputs, the variables it reads, and its own checks. */
import type { Json, NodeData, Selector, VarType, VariableDescriptor } from './types.ts'
import {browserIssues, browserOutputs, browserTexts, newAction, type BrowserIssue} from './browserNode.ts'
import {textReference} from './values.ts'
import {reviewItems} from './reviewItems.ts'

/** Problems a node definition finds in its own configuration; the checklist adds graph-level ones. */
export type NodeIssue = 'model-required' | 'prompt-required' | 'code-required' | 'outputs-required' | 'name-invalid' | 'name-duplicate'
  | 'url-required' | 'api-key-required' | 'template-required' | 'condition-required' | 'variables-required' | 'assignments-required'
  | 'iterator-required' | 'iteration-output-required' | 'loop-count-invalid' | 'task-required' | 'skill-reader-required' | 'file-required' | 'vision-required'
  | 'answer-required' | 'memory-window-invalid' | 'query-required' | 'dataset-required' | 'review-items' | 'review-tool' | BrowserIssue

/** Groups in the node picker, as Dify's block classifications. */
export type NodeClass = 'start' | 'question-understand' | 'logic' | 'transform' | 'utilities' | 'agent'

/** One node type in the editor. */
export interface NodeSpec {
  type: string
  classification: NodeClass
  /** Order inside its classification. */
  sort: number
  /** At most one per graph. */
  singleton?: boolean
  /** Runs a child graph; the child entry node type is created with it. */
  container?: { entry: string }
  /** Offered only inside a loop. */
  loopOnly?: boolean
  /** The one mode the node belongs to: Answer in chatflows, End in workflows. */
  mode?: 'workflow' | 'chat'
  /** Accepts `retry_config` and `error_strategy`. */
  recoverable: boolean
  /** Has no outgoing connection. */
  terminal?: boolean
  /**
   * Fresh configuration, without `type` and `title`.
   * @returns default data.
   */
  defaults(): Record<string, Json>
  /**
   * Variables later nodes may select.
   * @param data - node configuration.
   * @returns outputs.
   */
  outputs(data: NodeData): VariableDescriptor[]
  /**
   * Variables this node reads.
   * @param data - node configuration.
   * @returns selectors in configuration order.
   */
  references(data: NodeData): Selector[]
  /**
   * Problems in the node's own configuration.
   * @param data - node configuration.
   * @returns issue codes; empty when valid.
   */
  validate(data: NodeData): NodeIssue[]
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const string = (value: unknown): string => typeof value === 'string' ? value : ''
const selectorOf = (value: unknown): Selector | undefined => {
  const items = list(value)
  return items.length >= 2 && items.every(item => typeof item === 'string') ? items : undefined
}
const selectors = (values: unknown[]): Selector[] => values.flatMap((value) => {
  const selector = selectorOf(value)
  return selector ? [selector] : []
})
const mappings = (value: unknown): Selector[] => selectors(list(value).map(item => record(item).value_selector))
const conditions = (value: unknown): Selector[] => selectors(list(value).map(item => record(item).variable_selector))

/**
 * Variable references inside Dify text.
 * @param texts - prompts, URLs, headers or bodies.
 * @returns selectors in order of appearance.
 */
export function textReferences(...texts: unknown[]): Selector[] {
  return texts.flatMap(text => typeof text === 'string' ? [...text.matchAll(textReference)].map(match => (match[1] as string).split('.')) : [])
}

const START_TYPES: Record<string, VarType> = { 'text-input': 'string', 'paragraph': 'string', 'select': 'string', 'number': 'number',
  'checkbox': 'boolean', 'array': 'array[any]', 'file': 'file', 'file-list': 'array[file]', 'json_object': 'object' }
const VALUE_TYPES = new Set<string>(['string', 'number', 'boolean', 'object', 'array[string]', 'array[number]', 'array[object]', 'array[boolean]'])
const varType = (value: unknown, fallback: VarType = 'any'): VarType => typeof value === 'string' && (VALUE_TYPES.has(value) || value === 'any'
  || value === 'array[any]' || value === 'array[file]' || value === 'file' || value === 'secret') ? value as VarType : fallback
const named = (names: [string, VarType][]) => (): VariableDescriptor[] => names.map(([name, type]) => ({ name, type }))
const fileOutputs = named([['files', 'array[file]'], ['images', 'array[file]']])
/** Sandbox tool selection for a fresh node and for drafts saved before the controls existed. */
const sandboxTools = { terminal:true, edit:true, view_image:true, read_file:false, team:false } as const
type AgentTool = keyof typeof sandboxTools
/** Shared order for the local and sandbox controls. */
export const agentToolKeys = Object.keys(sandboxTools) as AgentTool[]
/**
 * Resolve active tools without writing skill-dependent defaults back into the draft.
 * @param data - current Agent settings.
 * @returns the storage key, explicit overrides, and effective settings.
 */
export function agentTools(data: Record<string, unknown>) {
  const local = record(data.execution).environment === 'local'
  const field = local ? 'local_tools' : 'sandbox_tools'
  const configured = record(data[field])
  const skills = list(record(data.resources).skill).length > 0
  const enabled: Record<AgentTool, boolean> = local
    ? { ...sandboxTools, terminal:skills, read_file:skills } : { ...sandboxTools }
  for (const key of agentToolKeys) {
    const value = configured[key]
    if (typeof value === 'boolean') enabled[key] = value
  }
  return { local, field, configured, enabled }
}
/**
 * Check whether the selected skills have a tool for reading their instructions.
 * @param data - current Agent settings.
 * @returns true when both readers are unavailable in the active environment.
 */
export function skillNeedsReader(data: NodeData): boolean {
  if (!list(record(data.resources).skill).length) return false
  const { enabled } = agentTools(data)
  return !enabled.terminal && !enabled.read_file
}
const nothing = () => []
const declared = (data: NodeData) => list(data.variables).map(item => record(item))
const duplicates = (names: string[]) => new Set(names).size !== names.length
const nameIssues = (names: string[]): NodeIssue[] => [
  ...names.some(name => !NAME.test(name)) ? ['name-invalid' as const] : [], ...duplicates(names) ? ['name-duplicate' as const] : []]
/** JSON Schema properties as variable descriptors, for structured output and object fields. */
const schemaFields = (schema: unknown): VariableDescriptor[] => Object.entries(record(record(schema).properties)).map(([name, field]) => {
  const type = string(record(field).type)
  const items = string(record(record(field).items).type)
  const children = type === 'object' ? schemaFields(field) : []
  return { name, type: type === 'array' ? varType(`array[${items}]`, 'array[any]') : varType(type === 'integer' ? 'number' : type),
    ...children.length ? { children } : {} }
})
const model = (data: NodeData) => string(record(data.model).provider) && string(record(data.model).name)
/** Whether an LLM's memory window, when on, keeps a whole number of turns between 1 and 500. */
const memoryWindow = (data: NodeData) => {
  const window = record(record(data.memory).window)
  return window.enabled !== true || (Number.isInteger(window.size) && (window.size as number) >= 1 && (window.size as number) <= 500)
}
/** The file variable an LLM shows the model, or `null` when vision is on without one; `undefined` with vision off. */
const vision = (data: NodeData): Selector | null | undefined => record(data.vision).enabled === true
  ? selectorOf(record(record(data.vision).configs).variable_selector) ?? null : undefined

/** Node types the editor offers, keyed by Dify `data.type`. */
export const nodeSpecs: Readonly<Record<string, NodeSpec>> = {
  'start': { type: 'start', classification: 'start', sort: 0, singleton: true, recoverable: false,
    defaults: () => ({ variables: [] }),
    outputs: data => declared(data).map(item => ({ name: string(item.variable), type: START_TYPES[string(item.type)] ?? 'string' })),
    references: nothing,
    validate: data => nameIssues(declared(data).map(item => string(item.variable))) },
  'answer': { type: 'answer', classification: 'start', sort: 1, mode: 'chat', recoverable: false,
    defaults: () => ({ answer: '', variables: [] }), outputs: nothing, references: data => [...textReferences(data.answer),...mappings(data.outputs)],
    validate: data => [...string(data.answer).trim()?[]:['answer-required' as const],...nameIssues(['answer',...list(data.outputs).map(o=>string(record(o).variable))]),
      ...mappings(data.outputs).length===list(data.outputs).length?[]:['variables-required' as const]] },
  'end': { type: 'end', classification: 'start', sort: 2, mode: 'workflow', terminal: true, recoverable: false,
    defaults: () => ({ outputs: [] }), outputs: nothing, references: data => mappings(data.outputs),
    validate: data => [...list(data.outputs).length ? [] : ['outputs-required' as const],
      ...nameIssues(list(data.outputs).map(item => string(record(item).variable)))] },
  'llm': { type: 'llm', classification: 'transform', sort: 1, recoverable: true,
    defaults: () => ({ model: { provider: '', name: '', mode: 'chat', completion_params: { temperature: 0.7, max_tokens:20000 } },
      prompt_template: [{ role: 'system', text: '' }], context: { enabled: false, variable_selector: [] }, vision: { enabled: false } }),
    outputs: data => [{ name: 'text', type: 'string' }, { name: 'reasoning_content', type: 'string' }, { name: 'usage', type: 'object' },
      ...data.structured_output_enabled === true
        ? [{ name: 'structured_output', type: 'object' as const, children: schemaFields(record(data.structured_output).schema) }] : []],
    references: (data) => {
      const context = record(data.context)
      return [...textReferences(...[data.prompt_template].flat().map(prompt => record(prompt).text)),
        ...mappings(record(data.prompt_config).jinja2_variables),
        ...context.enabled === true && selectorOf(context.variable_selector) ? [selectorOf(context.variable_selector) as Selector] : [],
        ...vision(data) ? [vision(data) as Selector] : [], ...textReferences(record(data.memory).query_prompt_template)]
    },
    validate: data => [...model(data) ? [] : ['model-required' as const],
      ...[data.prompt_template].flat().some(prompt => string(record(prompt).text).trim()) ? [] : ['prompt-required' as const],
      ...vision(data) === null ? ['vision-required' as const] : [],
      ...memoryWindow(data) ? [] : ['memory-window-invalid' as const]] },
  'if-else': { type: 'if-else', classification: 'logic', sort: 1, recoverable: false,
    defaults: () => ({ cases: [{ case_id: 'true', logical_operator: 'and', conditions: [] }] }),
    outputs: named([['result','boolean'],['selected_case_id','string']]), references: data => list(data.cases).flatMap(item => conditions(record(item).conditions)),
    validate: data => list(data.cases).every(item => list(record(item).conditions).length
      && list(record(item).conditions).every(condition =>
        selectorOf(record(condition).variable_selector) && string(record(condition).comparison_operator)))
      ? [] : ['condition-required'] },
  'iteration': { type: 'iteration', classification: 'logic', sort: 2, container: { entry: 'iteration-start' }, recoverable: false,
    defaults: () => ({ start_node_id: '', iterator_selector: [], output_selector: [], is_parallel: false, parallel_nums: 10,
      error_handle_mode: 'terminated', flatten_output: true }),
    outputs: data => [{ name: 'output', type: varType(data.output_type, 'array[any]') }],
    references: data => selectorOf(data.iterator_selector) ? [selectorOf(data.iterator_selector) as Selector] : [],
    validate: data => [...selectorOf(data.iterator_selector) ? [] : ['iterator-required' as const],
      ...selectorOf(data.output_selector) ? [] : ['iteration-output-required' as const]] },
  'loop': { type: 'loop', classification: 'logic', sort: 3, container: { entry: 'loop-start' }, recoverable: false,
    defaults: () => ({ start_node_id: '', loop_count: 10, logical_operator: 'and', break_conditions: [], loop_variables: [],
      error_handle_mode: 'terminated' }),
    outputs: data => list(data.loop_variables).map(item => ({ name: string(record(item).label), type: varType(record(item).var_type) })),
    references: data => [...selectors(list(data.loop_variables).flatMap(item => record(item).value_type === 'variable' ? [record(item).value] : [])),
      ...conditions(data.break_conditions)],
    validate: data => [...Number.isInteger(data.loop_count) && (data.loop_count as number) >= 1 ? [] : ['loop-count-invalid' as const],
      ...nameIssues(list(data.loop_variables).map(item => string(record(item).label)))] },
  'loop-end': { type: 'loop-end', classification: 'logic', sort: 4, loopOnly: true, terminal: true, recoverable: false,
    defaults: () => ({}), outputs: nothing, references: nothing, validate: nothing },
  'code': { type: 'code', classification: 'transform', sort: 1.5, recoverable: true,
    defaults: () => ({ code_language: 'python3', code: 'def main(arg1: str) -> dict:\n    return {"result": arg1}\n',
      variables: [{ variable: 'arg1', value_selector: [] }], outputs: { result: { type: 'string', children: null } }, dsh: { execution: 'local' } }),
    outputs: data => {
      const outputs = record(data.outputs)
      return [...Object.entries(outputs).map(([name, output]) => ({ name, type: varType(record(output).type) })),
        ...fileOutputs().filter(field => !Object.hasOwn(outputs, field.name))]
    },
    references: data => mappings(data.variables),
    validate: data => [...string(data.code).trim() ? [] : ['code-required' as const],
      ...Object.keys(record(data.outputs)).length ? [] : ['outputs-required' as const],
      ...nameIssues([...declared(data).map(item => string(item.variable)), ...Object.keys(record(data.outputs))])] },
  'workflow-call': { type:'workflow-call',classification:'agent',sort:2,recoverable:false,
    defaults:()=>({workflow_id:'',inputs:[],outputs:[]}),
    outputs:data=>list(data.outputs).map(o=>({name:string(record(o).name),type:varType(record(o).type)})),
    references:data=>mappings(data.inputs),
    validate:data=>!string(data.workflow_id)?['template-required']:list(data.inputs).some(v=>record(v).required&&!selectorOf(record(v).value_selector))?['variables-required']:[] },
  'template-transform': { type: 'template-transform', classification: 'transform', sort: 2, recoverable: false,
    defaults: () => ({ template: '{{ arg1 }}', variables: [{ variable: 'arg1', value_selector: [] }] }),
    outputs: named([['output', 'string']]), references: data => mappings(data.variables),
    validate: data => [...string(data.template).trim() ? [] : ['template-required' as const],
      ...nameIssues(declared(data).map(item => string(item.variable)))] },
  'variable-aggregator': { type: 'variable-aggregator', classification: 'transform', sort: 3, recoverable: false,
    defaults: () => ({ output_type: 'any', variables: [] }),
    outputs: (data) => {
      const advanced = record(data.advanced_settings)
      return advanced.group_enabled === true
        ? list(advanced.groups).map(group => ({ name: string(record(group).group_name), type: 'object' as const,
          children: [{ name: 'output', type: varType(record(group).output_type) }] }))
        : [{ name: 'output', type: varType(data.output_type) }]
    },
    references: (data) => {
      const advanced = record(data.advanced_settings)
      return advanced.group_enabled === true ? list(advanced.groups).flatMap(group => selectors(list(record(group).variables)))
        : selectors(list(data.variables))
    },
    validate: (data) => {
      const advanced = record(data.advanced_settings)
      if (advanced.group_enabled !== true) return list(data.variables).length ? [] : ['variables-required']
      const groups = list(advanced.groups).map(group => record(group))
      return [...groups.length && groups.every(group => list(group.variables).length) ? [] : ['variables-required' as const],
        ...nameIssues(groups.map(group => string(group.group_name)))]
    } },
  // Every knowledge base keeps its own search method; an empty `multiple_retrieval_config` keeps their Top K and rerank too.
  'knowledge-retrieval': { type: 'knowledge-retrieval', classification: 'question-understand', sort: 1, recoverable: true,
    defaults: () => ({ query_variable_selector: [], dataset_ids: [], retrieval_mode: 'multiple', multiple_retrieval_config: {},
      metadata_filtering_mode: 'disabled', metadata_filtering_conditions: { logical_operator: 'and', conditions: [] } }),
    outputs: () => [{ name: 'result', type: 'array[object]', children: [{ name: 'content', type: 'string' }, { name: 'title', type: 'string' },
      { name: 'metadata', type: 'object', children: ['dataset_id','document_id','document_name','segment_id'].map(name=>({name,type:'string' as const})) }] }, { name: 'context', type: 'string' }, { name: 'sources', type: 'array[object]' }, { name: 'diagnostics', type: 'array[object]' }],
    references: data => [...selectors([data.query_variable_selector]),
      ...textReferences(...list(record(data.metadata_filtering_conditions).conditions).flatMap(item => [record(item).value].flat()))],
    // Imported Dify documents carry their own dataset ids; only platform knowledge bases run.
    validate: data => [...selectorOf(data.query_variable_selector) ? [] : ['query-required' as const],
      ...list(data.dataset_ids).length && list(data.dataset_ids).every(id => typeof id === 'string' && /^\d{1,18}$/.test(id))
        ? [] : ['dataset-required' as const]] },
  'document-extractor': { type: 'document-extractor', classification: 'transform', sort: 4, recoverable: true,
    defaults: () => ({ variable_selector: [], is_array_file: false, parser: 'anydoc' }),
    outputs: data => [{ name: 'text', type: data.is_array_file === true ? 'array[string]' : 'string' }],
    references: data => selectorOf(data.variable_selector) ? [selectorOf(data.variable_selector) as Selector] : [],
    validate: data => selectorOf(data.variable_selector) ? [] : ['file-required'] },
  'assigner': { type: 'assigner', classification: 'transform', sort: 5, recoverable: false,
    defaults: () => ({ version: '2', items: [] }), outputs: nothing,
    references: data => list(data.items).flatMap((item) => {
      const entry = record(item)
      return selectors([entry.variable_selector, ...entry.input_type === 'variable' ? [entry.value] : []])
    }),
    validate: data => list(data.items).length && list(data.items).every(item => selectorOf(record(item).variable_selector))
      ? [] : ['assignments-required'] },
  'http-request': { type: 'http-request', classification: 'utilities', sort: 1, recoverable: true,
    defaults: () => ({ method: 'get', url: '', authorization: { type: 'no-auth', config: null }, headers: '', params: '',
      body: { type: 'none', data: [] }, timeout: { max_connect_timeout: 0, max_read_timeout: 0, max_write_timeout: 0 },
      dsh: { review: true } }),
    outputs: named([['body', 'string'], ['status_code', 'number'], ['headers', 'object'], ['files', 'array[file]']]),
    references: (data) => {
      const body = record(data.body)
      const items = typeof body.data === 'string' ? [{ value: body.data }] : list(body.data).map(item => record(item))
      return [...textReferences(data.url, data.headers, data.params, record(record(data.authorization).config).api_key,
        ...items.map(item => item.value)), ...selectors(items.map(item => item.file))]
    },
    validate: (data) => {
      const authorization = record(data.authorization)
      return [...string(data.url).trim() ? [] : ['url-required' as const],
        ...authorization.type === 'api-key' && !string(record(authorization.config).api_key) ? ['api-key-required' as const] : []]
    } },
  'dsh-browser': { type:'dsh-browser', classification:'utilities', sort:2, recoverable:true,
    defaults:()=>({page:'main',actions:[newAction('open_tab')]}),
    outputs:browserOutputs, references:data=>textReferences(...browserTexts(data)), validate:browserIssues },
  'dsh-human-review': { type:'dsh-human-review', classification:'agent', sort:2, recoverable:false,
    defaults:()=>({items:'', review:{}, execute:false}),
    outputs:named([['approved','array[object]'],['rejected','array[object]'],['results','array[object]'],['count','number']]),
    references:data=>textReferences(data.items),
    validate:data=>[
      ...reviewItems(data.items) ? [] : ['review-items' as const],
      ...data.execute && !record(data.review).resource_id ? ['review-tool' as const] : [],
    ] },
  'dsh-agent': { type: 'dsh-agent', classification: 'agent', sort: 1, recoverable: true,
    defaults: () => ({ model: { provider: '', name: '', completion_params:{temperature:0.7,max_tokens:20000} }, context:{enabled:false,turns:10}, instructions: '', task: '{{#sys.query#}}', variables: [], max_steps: 20, timeout_seconds: 3600,
      execution: { environment: 'sandbox', sandbox: 'platform' },
      sandbox_tools: { ...sandboxTools },
      resources: { skill: [], tool: [], mcp: [], prompt: [], workflow: [], knowledge: [] } }),
    outputs: () => [{ name: 'text', type: 'string' }, ...fileOutputs()],
    references: data => [...mappings(data.variables), ...textReferences(data.task, data.instructions)],
    validate: data => [...model(data) ? [] : ['model-required' as const], ...string(data.task).trim() ? [] : ['task-required' as const],
      ...skillNeedsReader(data) ? ['skill-reader-required' as const] : [],
      ...nameIssues(declared(data).map(item => string(item.variable)))] },
}

/**
 * Look up a node type.
 * @param type - Dify `data.type`.
 * @returns its definition, or `undefined` for types the editor does not offer.
 */
export function nodeSpec(type: string): NodeSpec | undefined {
  return Object.hasOwn(nodeSpecs, type) ? nodeSpecs[type] : undefined
}
