/** Dify's knowledge retrieval over the run account's platform knowledge bases, shared by the node and the Agent tool. */
import { z } from 'zod'
import type { JsonValue } from '../json.ts'
import { WorkflowNodeFailure } from './workflow-failure.ts'
interface WorkflowCitation {
  datasetId: string
  datasetName: string
  documentId: string
  documentName: string
  segmentId: string
  segmentPosition: number | null
  score: number | null
  content: string
}

/** Platform call made as the run's captured account. */
export type KnowledgeRequest = (path: string, method: string, body: JsonValue | undefined, signal: AbortSignal) => Promise<JsonValue>

/** Dify's `multiple_retrieval_config`; omitted fields keep each knowledge base's own setting. */
const multipleConfig = z.object({
  top_k: z.number().int().min(1).max(20).nullish(),
  score_threshold: z.number().min(0).max(1).nullish(),
  reranking_enable: z.boolean().nullish(),
  reranking_mode: z.enum(['reranking_model', 'weighted_score']).nullish(),
  reranking_model: z.object({ provider: z.string().nullish(), model: z.string().max(200).nullish() }).loose().nullish(),
  weights: z.object({ vector_setting: z.object({ vector_weight: z.number().min(0).max(1) }).loose().nullish() }).loose().nullish(),
}).loose()

const condition = z.object({ name: z.string().min(1).max(60), comparison_operator: z.string().min(1).max(20),
  value: z.union([z.string().max(1000), z.number(), z.array(z.union([z.string().max(1000), z.number()])).max(50), z.null()]).optional() })

/** What the knowledge retrieval node sends: the query, its knowledge bases and Dify's retrieval and metadata settings. */
export const knowledgeCallSchema = z.object({
  scope: z.enum(['auto', 'wiki', 'original']).optional(),
  query: z.string().min(1).max(2000),
  dataset_ids: z.array(z.string()).max(50),
  config: multipleConfig.default({}),
  metadata_filtering_mode: z.enum(['disabled', 'automatic', 'manual']).default('disabled'),
  metadata_filtering_conditions: z.object({ logical_operator: z.enum(['and', 'or']).default('and'),
    conditions: z.array(condition).max(20).default([]) }).nullish(),
  metadata_model: z.string().max(200).nullish(),
  source: z.enum(['workflow', 'agent']).default('workflow'),
})

/** Knowledge retrieval request of a node or Agent tool. */
export type KnowledgeCall = z.input<typeof knowledgeCallSchema>

/**
 * The platform search body: every knowledge base keeps its own search method, the node's Top K, threshold and rerank
 * choice apply to all of them, as in Dify's multiple retrieval.
 * @param input - node or tool request.
 * @returns the `/knowledge/search` body.
 */
export function knowledgeSearchBody(input: KnowledgeCall): JsonValue {
  const parsed = knowledgeCallSchema.safeParse(input)
  // Condition values come from run variables, so a wrong one fails the node rather than the run.
  if (!parsed.success) throw new WorkflowNodeFailure(`Invalid knowledge retrieval settings: ${z.prettifyError(parsed.error)}`, false)
  const call = parsed.data
  const ids = call.dataset_ids.filter(id => /^\d{1,18}$/.test(id)).map(Number)
  if (!ids.length) throw new WorkflowNodeFailure('Choose platform knowledge bases for knowledge retrieval', false)
  const config = call.config
  const rerank = config.reranking_enable === true && config.reranking_mode !== 'weighted_score'
  const weight = config.weights?.vector_setting?.vector_weight
  const conditions = call.metadata_filtering_conditions?.conditions ?? []
  return {
    query: call.query, collection_ids: [...new Set(ids)], source: call.source,
    ...call.scope ? { scope: call.scope } : {},
    ...config.top_k ? { top_k: config.top_k } : {},
    ...typeof config.score_threshold === 'number' ? { score_threshold: config.score_threshold } : {},
    ...typeof config.reranking_enable === 'boolean' || config.reranking_mode ? { rerank } : {},
    ...rerank && config.reranking_model?.model ? { rerank_model: config.reranking_model.model } : {},
    ...!rerank && config.reranking_mode === 'weighted_score' && weight !== undefined ? { vector_weight: weight } : {},
    metadata_filtering_mode: call.metadata_filtering_mode === 'manual' && !conditions.length ? 'disabled' : call.metadata_filtering_mode,
    ...call.metadata_filtering_mode === 'manual' && conditions.length
      ? { metadata_filtering_conditions: { logical_operator: call.metadata_filtering_conditions?.logical_operator ?? 'and',
        conditions: conditions.map(item => ({ ...item, value: item.value ?? null })) } }
      : {},
    ...call.metadata_filtering_mode === 'automatic' && call.metadata_model ? { metadata_model: call.metadata_model } : {},
  }
}

/**
 * Search the platform and return Dify's `result` items.
 * @param input - node or tool request.
 * @param request - platform call as the run account, absent when nobody is signed in.
 * @param outputBytes - output bound of one node.
 * @param signal - run lifetime.
 * @returns hits with `content`, `title` and Dify's `metadata`.
 */
export async function searchKnowledge(input: KnowledgeCall, request: KnowledgeRequest | undefined, outputBytes: number,
  signal: AbortSignal): Promise<JsonValue[]> {
  const body = knowledgeSearchBody(input)
  if (!request) throw new WorkflowNodeFailure('Sign in to the platform to retrieve knowledge', false)
  let response: JsonValue
  try { response = await request('/knowledge/search', 'POST', body, signal) } catch (error) {
    signal.throwIfAborted()
    throw new WorkflowNodeFailure(`Knowledge retrieval failed: ${error instanceof Error ? error.message : String(error)}`, true)
  }
  const items = z.object({ items: z.array(z.json()) }).loose().parse(response).items
  if (Buffer.byteLength(JSON.stringify(items)) > outputBytes) throw new WorkflowNodeFailure('Retrieved chunks exceed the workflow output limit; lower Top K', false)
  return items
}

const resource = z.object({ dataset_id: z.coerce.string().nullish(), dataset_name: z.string().nullish(),
  document_id: z.coerce.string().nullish(),
  document_name: z.string().nullish(), segment_id: z.coerce.string().nullish(), segment_position: z.number().nullish(),
  score: z.number().nullish(), content: z.string().nullish() }).loose()

/**
 * Add the chunks one LLM context used to a run's citations: one entry per chunk, keeping its best score, at most 50.
 * @param previous - citations so far.
 * @param resources - Graphon's retriever resources of one context.
 * @returns the merged citations.
 */
export function workflowCitations(previous: readonly WorkflowCitation[], resources: unknown): WorkflowCitation[] {
  const merged = new Map(previous.map(item => [item.segmentId, item]))
  for (const item of z.array(resource).max(200).parse(resources)) {
    if (!item.segment_id) continue
    const citation: WorkflowCitation = { datasetId: item.dataset_id ?? '', datasetName: item.dataset_name ?? '', documentId: item.document_id ?? '',
      documentName: item.document_name ?? '', segmentId: item.segment_id, segmentPosition: item.segment_position ?? null,
      score: item.score ?? null, content: (item.content ?? '').slice(0, 4000) }
    const known = merged.get(citation.segmentId)
    if (!known || (citation.score ?? 0) > (known.score ?? 0)) merged.set(citation.segmentId, citation)
  }
  return [...merged.values()].slice(0, 50)
}
