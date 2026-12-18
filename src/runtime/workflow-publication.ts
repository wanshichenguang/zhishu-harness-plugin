/** Immutable publication captures resource definitions without resolving local credentials. */
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { PlatformError } from './errors.ts'
const toolboxId = z.uuid()
import type { ToolboxId, ToolboxResource, ToolboxMcpSettings, PlatformWorkflowApp, PlatformWorkflowAppId, PlatformWorkflowVersionId } from './types.ts'

const graphSchema = z.object({ app: z.object({ name: z.string().min(1) }), workflow: z.object({ graph: z.object({
  nodes: z.array(z.object({ data: z.object({ type: z.string() }).loose() })),
}) }) })
/** Wire parser discards server-only execution and resource details from the publication panel. */
export const workflowAppSchema = z.object({
  id: z.uuid().transform(value => value as PlatformWorkflowAppId), name: z.string(), description: z.string(),
  workflow_id: toolboxId, current_version_id: z.uuid().transform(value => value as PlatformWorkflowVersionId),
  version: z.object({ id: z.uuid().transform(value => value as PlatformWorkflowVersionId), number: z.number().int().positive() }),
  web_url: z.url().nullable(),
}) satisfies z.ZodType<PlatformWorkflowApp>

/** Captured resource bytes sent to the publishing platform. */
export interface WorkflowPublicationSnapshot {
  workflow_id: ToolboxId
  source: string
  resources: { source_version_id?: number; source_sha256?: string; studio?: true; id: ToolboxId; kind: 'tool' | 'mcp' | 'workflow' | 'prompt'; name: string; content: string; settings?: object }[]
  skills: { key: string; workflow_id: ToolboxId; asset_id: string; sha256: string; source_version_id: number }[]
}
/** Include agents in nested loop and iteration graphs, even on inactive branches. */
export function* publicationNodes(graph: z.infer<typeof graphSchema>['workflow']['graph'],
  prefix: (string | number)[] = ['workflow','graph']): Generator<{data: Record<string, unknown>; path: (string | number)[]}> {
  for (const [index, {data}] of graph.nodes.entries()) {
    const path = [...prefix, 'nodes', index, 'data']
    yield {data, path}
    if (data.graph && Array.isArray((data.graph as typeof graph).nodes)) {
      yield* publicationNodes(data.graph as typeof graph, [...path,'graph'])
    }
  }
}
/**
 * Convert execution destinations in a publication copy, leaving the local draft untouched.
 * @param source - saved workflow YAML.
 * @returns YAML whose executable nodes use the platform sandbox.
 */
export function platformWorkflowSource(source: string, hosted = true): string {
  const document = parseDocument(source, { uniqueKeys: true })
  const graph = graphSchema.parse(document.toJS({ maxAliasCount: 0 }))
  if (document.hasIn(['dsh','dependencies'])) document.deleteIn(['dsh', 'dependencies'])
  for (const {data,path} of publicationNodes(graph.workflow.graph)) {
    if (data.type === 'code' && hosted) {
      document.setIn([...path, 'dsh', 'execution'], 'sandbox')
    } else if (data.type === 'dsh-agent') {
      document.deleteIn([...path,'skill_assets'])
      if (hosted) document.setIn([...path, 'execution'], { environment: 'sandbox', sandbox: 'platform' })
      document.setIn([...path, 'approval'], 'allow')
      document.setIn([...path, 'ask_user'], false)
    }
  }
  return document.toString()
}
/**
 * Capture a workflow with versioned dependencies. Market templates require public versions.
 * @param id - root local workflow identity.
 * @param source - exact saved source reviewed by the user.
 * @param load - captures one local resource under the catalog lock.
 * @param prepare - uploads skill snapshots for a sandbox-only publication copy.
 * @param platform - converts executable nodes to platform execution when publishing an app.
 * @param privateCopy - allow the author's own uploaded dependencies for cloud storage.
 * @returns source and definitions pinned to immutable versions.
 */
export async function collectWorkflowPublication(id: ToolboxId, source: string,
  load: (id: ToolboxId) => Promise<{ kind: ToolboxResource['kind']; name: string; content: string; settings?: ToolboxMcpSettings | null | undefined; resource?: ToolboxResource['resource']; studio?: boolean; modified?: boolean }>,
  prepare: (id: ToolboxId, source: string) => Promise<string>, platform = true, privateCopy = platform): Promise<WorkflowPublicationSnapshot> {
  const resources = new Map<ToolboxId, WorkflowPublicationSnapshot['resources'][number]>()
  const skills = new Map<string, WorkflowPublicationSnapshot['skills'][number]>()
  const active = new Set<ToolboxId>()
  const visit = async (workflowId: ToolboxId, content: string): Promise<string> => {
    if (active.has(workflowId)) {
      throw new PlatformError(422, 'Published workflows cannot recursively reference themselves', 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
    }
    active.add(workflowId)
    try {
      const prepared = await prepare(workflowId, platformWorkflowSource(content, platform))
      const graph = graphSchema.parse(parseDocument(prepared).toJS({ maxAliasCount: 0 }))
      for (const { data } of publicationNodes(graph.workflow.graph)) {
        if (data.type !== 'dsh-agent') continue
        const selected = z.object({ resources: z.object({ skill: z.array(z.string()), tool: z.array(toolboxId),
          mcp: z.array(toolboxId), workflow: z.array(toolboxId), prompt: z.array(toolboxId) }),
        skill_assets: z.record(z.string(), z.object({
          id: z.uuid(), workflow_id: toolboxId, source_version_id: z.number().int().positive().nullable().optional(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        })).default({}),
        }).parse(data)
        for (const key of selected.resources.skill) {
          const asset = selected.skill_assets[key]
          if (!asset || asset.workflow_id !== workflowId) {
            throw new PlatformError(422,
              'Upload each selected skill into its workflow before publishing', 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          if (!asset.source_version_id) {
            throw new PlatformError(422,
              `Skill ${key} is private; select an approved public version before publishing`, 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          skills.set(asset.id, { key, workflow_id: workflowId, asset_id: asset.id, sha256: asset.sha256,
            source_version_id: asset.source_version_id })
        }
        for (const kind of ['tool', 'mcp', 'workflow', 'prompt'] as const) for (const resourceId of kind === 'prompt'
          ? [...selected.resources.prompt, ...z.array(toolboxId).parse(data.prompt_sources ?? [])] : selected.resources[kind]) {
          if (active.has(resourceId)) {
            throw new PlatformError(422, 'Published workflows cannot recursively reference themselves', 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          if (resources.has(resourceId)) continue
          const record = await load(resourceId)
          if (record.kind !== kind) {
            throw new PlatformError(422, `Selected ${kind} resource is unavailable`, 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          if (kind === 'workflow' && record.studio && platform) {
            if (active.size >= 5) throw new PlatformError(422, '子工作流嵌套超过限制')
            resources.set(resourceId, { id: resourceId, kind, studio: true, name: record.name,
              content: await visit(resourceId, record.content) })
            continue
          }
          if (!record.resource || !record.resource.id || !record.resource.sha256 ||
              (record.resource.state !== 'published' && !privateCopy) || record.modified) {
            throw new PlatformError(422,
              `Resource ${record.name} is private or modified; select an approved public version before publishing`, 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          if (record.settings?.credentialRef) {
            throw new PlatformError(422, `Resource ${record.name} uses a personal credential`, 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          let body = record.content
          if (kind === 'workflow') body = await visit(resourceId, body)
          const settings = record.settings
          if (kind === 'mcp' && !settings) {
            throw new PlatformError(422, 'Configure each selected MCP before publishing', 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED')
          }
          resources.set(resourceId, { source_version_id: Number(record.resource.id), source_sha256: record.resource.sha256,
            id: resourceId, kind, name: record.name, content: body, ...(settings ? { settings } : {}) })
        }
      }
      return prepared
    } finally { active.delete(workflowId) }
  }
  const prepared = await visit(id, source)
  return { workflow_id: id, source: prepared, resources: [...resources.values()], skills: [...skills.values()] }
}

/**
 * Store public dependency versions alongside the portable market workflow DSL.
 * @param snapshot - captured public definitions with original execution destinations.
 * @returns YAML retaining the fixed dependency manifest for import verification.
 */
export function sharedWorkflowSource(snapshot: WorkflowPublicationSnapshot): string {
  const document = parseDocument(snapshot.source, { uniqueKeys: true })
  const { source: _source, ...manifest } = snapshot
  document.setIn(['dsh', 'dependencies'], manifest)
  return document.toString()
}

/**
 * Rewrite portable catalog references after pulling their fixed public versions.
 * @param source - shared YAML containing its dependency manifest.
 * @param ids - original workflow and catalog IDs mapped to destination catalog IDs.
 * @returns imported YAML with equivalent public provenance and local catalog references.
 */
export function remapSharedWorkflow(source: string, ids: ReadonlyMap<string, ToolboxId>): string {
  const document = parseDocument(source, { uniqueKeys: true })
  const graph = graphSchema.parse(document.toJS({ maxAliasCount: 0 }))
  const remap = (id: string): string => ids.get(id) ?? id
  for (const {data,path} of publicationNodes(graph.workflow.graph)) {
    if (data.type === 'workflow-call' && typeof data.workflow_id === 'string') {
      document.setIn([...path, 'workflow_id'], remap(data.workflow_id))
    }
    if (data.type !== 'dsh-agent') continue
    const selected = z.record(z.string(), z.array(z.string())).parse(data.resources)
    for (const [kind, values] of Object.entries(selected)) {
      document.setIn([...path, 'resources', kind], values.map(remap))
    }
    if (data.deferred_resources !== undefined) {
      const deferred = z.array(z.string()).parse(data.deferred_resources)
      document.setIn([...path, 'deferred_resources'], [...new Set(deferred.map(remap))])
    }
    document.setIn([...path, 'prompt_sources'], z.array(z.string()).parse(data.prompt_sources ?? []).map(remap))
    document.deleteIn([...path, 'skill_assets'])
  }
  const raw = document.getIn(['dsh', 'dependencies'])
  if (raw !== undefined) {
    const manifest = z.object({ workflow_id: z.string(),
      resources: z.array(z.object({ id: z.string(), kind: z.string(), content: z.string() }).loose()),
      skills: z.array(z.object({ key: z.string(), workflow_id: z.string() }).loose()) }).parse(
      (document.toJS({ maxAliasCount: 0 }) as { dsh: { dependencies: unknown } }).dsh.dependencies,
    )
    document.setIn(['dsh', 'dependencies'], {
      ...manifest, workflow_id: remap(manifest.workflow_id),
      resources: manifest.resources.map(resource => ({ ...resource, id: remap(resource.id),
        content: resource.kind === 'workflow' ? remapSharedWorkflow(resource.content, ids) : resource.content })),
      skills: manifest.skills.map(skill => ({ ...skill, key: remap(skill.key), workflow_id: remap(skill.workflow_id) })),
    })
  }
  return document.toString()
}
