/** Dify app DSL 0.7.0 with the 智枢 `dsh` extensions: parsing, hashing and export. */
import { createHash } from 'node:crypto'
import { chatModelDefaults } from '../chat-defaults.ts'
import { parseDocument, stringify } from 'yaml'
import { z } from 'zod'
type WorkflowAppMode = 'workflow' | 'advanced-chat'
type WorkflowDocument = z.infer<typeof documentSchema>

/** Current Dify app DSL format (`constants/dsl_version.py` in Dify 1.17). */
export const WORKFLOW_DSL_VERSION = '0.7.0'

/** Refusal raised while reading DSL text; `reason` is the Remote refusal code. */
export class WorkflowDslError extends Error {
  constructor(readonly reason: 'WORKFLOW_DSL_INVALID' | 'WORKFLOW_DSL_UNSUPPORTED_MODE', message: string) { super(message) }
}

const record = z.record(z.string(), z.unknown())
const environmentVariable = z.object({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(255),
  value_type: z.enum(['string', 'number', 'secret']), value: z.union([z.string(), z.number()]).optional() }).loose()
const documentSchema = z.object({
  version: z.literal(WORKFLOW_DSL_VERSION),
  kind: z.literal('app'),
  app: z.object({ name: z.string().max(255).default(''), mode: z.string(), description: z.string().max(2000).optional() }).loose(),
  workflow: z.object({
    graph: z.object({ nodes: z.array(z.object({ id: z.string().min(1), data: record }).loose()).default([]),
      edges: z.array(record).default([]) }).loose(),
    features: record.default({}),
    environment_variables: z.array(environmentVariable).default([]),
    conversation_variables: z.array(record).default([]),
  }).loose(),
  dependencies: z.array(z.unknown()).optional(),
  dsh: z.object({ dependencies: z.unknown().optional() }).loose().optional(),
}).loose()

/**
 * Validate the current workflow DSL document.
 * @param input - parsed DSL object.
 * @returns validated document.
 */
export function normalizeWorkflowDocument(input: unknown): WorkflowDocument {
  const parsed = documentSchema.safeParse(input)
  if (!parsed.success) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'The workflow DSL structure is invalid')
  const document = parsed.data
  if (document.app.mode !== 'workflow' && document.app.mode !== 'advanced-chat') {
    throw new WorkflowDslError('WORKFLOW_DSL_UNSUPPORTED_MODE', `App mode ${document.app.mode} is not a workflow`)
  }
  if ('public_dependencies' in document.workflow) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'Use dsh.dependencies for workflow dependencies')
  for (const { data } of document.workflow.graph.nodes) {
    if (data.type === 'code' && 'execution' in data) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'Use data.dsh.execution for code placement')
    if (data.type === 'code' && !z.object({ execution: z.enum(['local', 'sandbox']).optional() }).loose().optional().safeParse(data.dsh).success) {
      throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'Code data.dsh.execution must be local or sandbox')
    }
    if (data.type === 'start' && Array.isArray(data.variables) && data.variables.some(field =>
      typeof field === 'object' && field !== null && 'document_parser' in field)) {
      throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'Use variable.dsh.document_parser for file inputs')
    }
  }
  return document
}

/**
 * Read DSL text without normalizing it, so the version can be checked first.
 * @param text - YAML (JSON is valid YAML).
 * @returns the raw object and its declared version.
 */
export function readWorkflowDsl(text: string): { raw: Record<string, unknown>; version: string } {
  const parsed = parseDocument(text, { uniqueKeys: true })
  if (parsed.errors.length) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'The workflow DSL is not valid YAML')
  const raw = record.safeParse(parsed.toJS({ maxAliasCount: 0 }))
  if (!raw.success) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'The workflow DSL must be a mapping')
  if (raw.data.version !== WORKFLOW_DSL_VERSION) throw new WorkflowDslError('WORKFLOW_DSL_INVALID', 'Expected workflow DSL version ' + WORKFLOW_DSL_VERSION)
  return { raw: raw.data, version: raw.data.version }
}

/**
 * Starting graph of a new app: a Start node, plus an LLM and an Answer node for a chatflow.
 * @param mode - app mode.
 * @param name - app name copied into the document.
 * @returns a current-version document.
 */
export function blankWorkflowDocument(mode: WorkflowAppMode, name: string): WorkflowDocument {
  const node = (id: string, type: string, title: string, x: number, data: Record<string, unknown>) =>
    ({ id, type: 'custom', position: { x, y: 280 }, data: { type, title, ...data } })
  const nodes = [node('start', 'start', 'Start', 80, { variables: [] })]
  const edges: Record<string, unknown>[] = []
  if (mode === 'advanced-chat') {
    nodes.push(node('llm', 'llm', 'LLM', 400, { model: { provider: '', name: '', mode: 'chat', completion_params: { temperature: 0.7, max_tokens:20000 } },
      ...chatModelDefaults() }))
    nodes.push(node('answer', 'answer', 'Answer', 720, { answer: '{{#llm.text#}}', variables: [] }))
    const edge = (source: string, target: string) => ({ id: `${source}-source-${target}-target`, source, sourceHandle: 'source', target,
      targetHandle: 'target', type: 'custom', data: { sourceType: source, targetType: target } })
    edges.push(edge('start', 'llm'), edge('llm', 'answer'))
  }
  const graph = { nodes, edges, viewport: { x: 0, y: 0, zoom: 1 } }
  return normalizeWorkflowDocument({ version: WORKFLOW_DSL_VERSION, kind: 'app', app: { name, mode },
    workflow: { graph, features: mode === 'advanced-chat' ? { file_upload: { enabled:true, allowed_file_types:['image'],
      allowed_file_extensions:[], allowed_file_upload_methods:['local_file'], number_limits:3 } } : {}, environment_variables: [], conversation_variables: [] },
  })
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]))
  }
  return value
}

/**
 * Content identity of a document, independent of key order.
 * @param document - stored document.
 * @returns lowercase SHA-256 hex of its canonical JSON.
 */
export function workflowDocumentHash(document: WorkflowDocument): string {
  return createHash('sha256').update(JSON.stringify(canonical(document))).digest('hex')
}

/**
 * Split secret environment values out of a document; the stored document keeps empty values.
 * @param document - document as received from an editor or an import.
 * @returns the stored document and the non-empty secret values it carried, by variable name.
 */
export function extractWorkflowSecrets(document: WorkflowDocument): { document: WorkflowDocument; secrets: Map<string, string> } {
  const secrets = new Map<string, string>()
  const stored = structuredClone(document)
  for (const variable of stored.workflow.environment_variables) {
    if (variable.value_type !== 'secret') continue
    if (typeof variable.value === 'string' && variable.value) secrets.set(variable.name, variable.value)
    variable.value = ''
  }
  return { document: stored, secrets }
}

/**
 * Serialize a document as DSL YAML, as Dify's export does.
 * @param document - stored document (secret values empty).
 * @param secrets - values to write back into secret variables; omit to export them empty.
 * @returns YAML text.
 */
export function exportWorkflowDsl(document: WorkflowDocument, secrets?: ReadonlyMap<string, string>): string {
  const exported = structuredClone(document)
  for (const variable of exported.workflow.environment_variables) {
    if (variable.value_type === 'secret') variable.value = secrets?.get(variable.name) ?? ''
  }
  return stringify(exported, { aliasDuplicateObjects: false })
}

/**
 * Prepare chat prompts and effective memory settings for execution.
 * @param document - stored document.
 * @returns executable workflow YAML.
 */
export function workflowEngineSource(document: WorkflowDocument): string {
  if (document.app.mode !== 'advanced-chat') return stringify(document, { aliasDuplicateObjects: false })
  const engine = structuredClone(document)
  for (const node of engine.workflow.graph.nodes) {
    const data = node.data
    const memory = record.safeParse(data.memory)
    if (data.type === 'llm' && memory.success
      && typeof memory.data.query_prompt_template === 'string' && memory.data.query_prompt_template.trim() === '{{#sys.query#}}') {
      if (Array.isArray(data.prompt_template)) {
        const context = record.safeParse(data.context)
        const usesQuery = context.success && context.data.enabled === true &&
          Array.isArray(context.data.variable_selector) && context.data.variable_selector.join('.') === 'sys.query'
        const remaining = data.prompt_template.filter((value) => {
          const prompt = record.safeParse(value)
          return !prompt.success || prompt.data.role !== 'user' || prompt.data.edition_type === 'jinja2'
            || typeof prompt.data.text !== 'string' || (prompt.data.text.trim() !== '{{#sys.query#}}'
              && !(prompt.data.text.trim() === '{{#context#}}' && usesQuery))
        })
        if (remaining.length) data.prompt_template = remaining
      }
    }
  }
  return stringify(engine, { aliasDuplicateObjects: false })
}
