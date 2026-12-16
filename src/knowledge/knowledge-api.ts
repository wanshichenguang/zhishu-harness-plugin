/** Typed knowledge operations over the Host's platform knowledge call (V36 P3). */
type KnowledgeMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'
type JsonValue = string | boolean | number | null | JsonValue[] | { [key: string]: JsonValue }

/** Raw call to the platform's client knowledge API. */
export type KnowledgeCall = (method: KnowledgeMethod, path: string, body: JsonValue) => Promise<unknown>

/** A dataset's retrieval settings, with Dify's `retrieval_model` field names. */
export interface RetrievalSettings {
  search_method: 'semantic_search' | 'full_text_search' | 'hybrid_search' | 'keyword_search'
  top_k: number
  score_threshold_enabled: boolean
  score_threshold: number | null
  reranking_enable: boolean
  reranking_mode: 'reranking_model' | 'weighted_score' | null
  reranking_model: { reranking_provider_name: string; reranking_model_name: string | null }
  weights: { vector_setting: { vector_weight: number }; keyword_setting: { keyword_weight: number } }
}

/** Structural semantic splitting, explicit separators or fixed character windows. */
export interface ChunkSettings {
  mode: 'semantic' | 'delimiter' | 'fixed'
  separator: string
  max_chars: number
  overlap: number
  clean_whitespace: boolean
  remove_urls_emails: boolean
}

/** Parser and image handling of uploaded files. */
export interface Processing {
  image_mode: 'embedding' | 'description' | 'description_image'
  description_model: string
  description_prompt_id: string
  description_prompts: { id: string; name: string; content: string }[]
  background: string
}

/** A metadata field of a dataset. */
export interface MetadataField { id: string; name: string; type: 'string' | 'number' | 'time'; count?: number }

/** A knowledge base. */
export interface Dataset {
  id: string
  name: string
  description: string
  icon: string
  owner_id: string
  owner_name?: string
  revision: number
  indexing_technique: 'high_quality' | 'economy'
  embedding_model: string
  rerank_model: string
  retrieval_settings: RetrievalSettings
  chunk_settings: ChunkSettings
  processing: Processing
  share_state: 'private' | 'pending' | 'published' | 'rejected' | 'withdrawn'
  review_reason: string
  built_in_field_enabled: boolean
  document_count?: number
  word_count?: number
  updated_at: string
  metadata?: MetadataField[]
  editable?: boolean
}

/** Dify's single display status of a document. */
export type DocumentStatus = 'queuing' | 'indexing' | 'paused' | 'error' | 'available' | 'disabled' | 'archived' | 'deleting'

/** A document of a dataset. */
export interface KnowledgeFile {
  id: string
  name: string
  owner_id: string
  revision: number
  index_state: string
  display_status: DocumentStatus
  is_paused: boolean
  enabled: boolean
  archived_at: string | null
  chunk_count: number
  word_count: number
  hit_count?: number
  error_code: string | null
  chunk_settings: Partial<ChunkSettings>
  processing: Partial<Processing>
  doc_metadata: Record<string, string | number>
  batch: string | null
  created_at: string
  updated_at: string
  processing_started_at: string | null
  parsing_completed_at: string | null
  cleaning_completed_at: string | null
  splitting_completed_at: string | null
  completed_at: string | null
  indexed_units?: number
  total_units?: number
}

/** A child chunk of a parent-child segment. */
export interface ChildChunk { id: string; position: number; content: string; word_count: number; type: 'automatic' | 'customized'; score?: number }

/** Character offsets into the saved, cleaned document Markdown; empty for manual or older chunks. */
export type ChunkSource = Record<string, never> | {
  version: 1
  kind: string
  pages: number[]
  sheets: string[]
  source_blocks: number[]
  heading_path: string[]
  source_spans: { start: number; end: number }[]
  heading_source_spans: { start: number; end: number }[]
  repeated_context: { kind: string; text: string; start?: number; end?: number }[]
}

/** A segment of a document. */
export interface Segment {
  id: string
  position: number
  content: string
  answer: string | null
  keywords: string[]
  enabled: boolean
  hit_count: number
  word_count: number
  asset_ids: string[]
  indexed_at: string | null
  edited_at: string | null
  children: ChildChunk[]
  source_metadata: ChunkSource
}

/** One retrieval hit, also the `result` item of the workflow Knowledge Retrieval node. */
export interface RetrievalHit {
  id: string
  document_id: string
  collection_id: string
  name: string
  score: number
  content: string
  matched_text: string
  asset_ids: string[]
  child_chunks: ChildChunk[]
}

/** A metadata filter condition. */
export interface Condition { name: string; comparison_operator: string; value: string | number | string[] | null }

/** Retrieval request options. */
export interface SearchOptions {
  scope?: 'auto' | 'wiki' | 'original'
  collection_ids: string[]
  retrieval_settings?: RetrievalSettings
  metadata_filtering_mode?: 'disabled' | 'manual' | 'automatic'
  metadata_filtering_conditions?: { logical_operator: 'and' | 'or'; conditions: Condition[] }
  source?: 'hit_testing' | 'workflow' | 'agent' | 'skill' | 'api'
}

/** Models and defaults the platform offers. */
export interface KnowledgeConfig {
  embedding_model: string
  dimensions: number
  rerank_models: string[]
  embedding_configured: boolean
  rerank_configured: boolean
  mineru_configured: boolean
  caption_models: { id: string; name: string }[]
  default_processing: Processing
  semantic_body_limit: number
  default_retrieval: RetrievalSettings
  default_chunk_settings: ChunkSettings
  built_in_fields: { name: string; type: string }[]
}

/** Account storage. */
export interface Storage {
  documents: number
  used_bytes: number
  pending_cleanup_bytes: number
  limits: { max_documents: number | null; max_bytes: number | null }
}

/** A page of items. */
export interface Page<T> { items: T[]; total: number; page: number }

/** File or text to add as a document. */
export interface UploadInput {
  name: string
  content: string
  file_name: string
  file_base64: string
  batch?: string
  processing: Processing
  settings: ChunkSettings
  preparation_id?: string
}

/** A chunk preview computed by the platform. */
export interface Preview {
  total: number
  items: { position: number; content: string; answer?: string; children?: string[]; asset_ids?: string[] }[]
  asset_previews: Record<string, string>
  preparation_id: string
}

/** A recorded retrieval. */
export interface QueryRecord { id: string; query: string; source: string; result_count: number; created_at: string }

/** Document batch actions. */
export type BatchAction = 'enable' | 'disable' | 'archive' | 'unarchive' | 'delete' | 'retry'

const query = (values: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') search.set(key, String(value))
  const text = search.toString()
  return text ? `?${text}` : ''
}

/**
 * Typed knowledge client.
 * @param call - the Host's knowledge call.
 * @returns operations used by the knowledge pages.
 */
export function knowledgeApi(call: KnowledgeCall): KnowledgeApi {
  const get = <T>(path: string) => call('GET', path, null) as Promise<T>
  // Request bodies are plain data built here; JSON serialization keeps them JSON values.
  const json = (body: unknown) => body as JsonValue
  const post = <T>(path: string, body: unknown = {}) => call('POST', path, json(body)) as Promise<T>
  const patch = <T>(path: string, body: unknown) => call('PATCH', path, json(body)) as Promise<T>
  const remove = <T>(path: string, body: unknown = null) => call('DELETE', path, json(body)) as Promise<T>
  return {
    config: () => get<KnowledgeConfig>('/knowledge/config'),
    storage: () => get<Storage>('/storage'),
    datasets: (q: string, page: number) => get<Page<Dataset>>(`/knowledge/collections${query({ q, page, page_size: 30 })}`),
    dataset: (id: string) => get<Dataset>(`/knowledge/collections/${id}`),
    wiki: (id, options) => get<WikiPage>(`/knowledge/collections/${id}/wiki${query(options)}`),
    wikiGraph: (id, after) => get<{items:WikiMembership[];more:boolean}>(`/knowledge/collections/${id}/wiki/graph${query({after})}`),
    configureWiki: (id, action, options, rebuild) => post<{ action: string }>(`/knowledge/collections/${id}/wiki`, { action, options, rebuild }),
    overview: (id, topic) => post<null>(`/knowledge/collections/${id}/wiki/overview${query({ topic })}`),
    createDataset: (input: Partial<Dataset> & { name: string }) => post<Dataset>('/knowledge/collections', input),
    updateDataset: (id: string, revision: number, changes: Partial<Dataset>) =>
      patch<Dataset>(`/knowledge/collections/${id}`, { revision, ...changes }),
    deleteDataset: (id: string, revision: number, confirmation: string) =>
      remove<null>(`/knowledge/collections/${id}`, { revision, confirmation_name: confirmation }),
    share: (id: string, revision: number, on: boolean) => post<null>(`/knowledge/collections/${id}/${on ? 'share' : 'unshare'}`, on ? { revision, publish_if_allowed:true } : {revision}),
    documents: (id: string, options: { q?: string; status?: string; page: number; sort?: string; batch?: string }) =>
      get<Page<KnowledgeFile>>(`/knowledge/documents${query({ collection_id: id, page_size: 20, ...options })}`),
    document: (id: string) => get<KnowledgeFile>(`/knowledge/documents/${id}`),
    updateDocument: (
      id: string,
      revision: number,
      changes: { name?: string; enabled?: boolean; archived?: boolean; doc_metadata?: Record<string, string | number | null> },
    ) =>
      patch<null>(`/knowledge/documents/${id}`, { revision, ...changes }),
    batch: (ids: string[], action: BatchAction) => post<null>('/knowledge/documents/batch', { ids: ids.map(Number), action }),
    pause: (id: string, revision: number, on: boolean) => post<null>(`/knowledge/documents/${id}/${on ? 'pause' : 'resume'}`, { revision }),
    reprocess: (id: string, revision: number, processing: Processing, settings: ChunkSettings) =>
      post<KnowledgeFile>(`/knowledge/documents/${id}/reprocess`, { revision, processing, settings }),
    preview: (input: UploadInput & { collection_id?: string }) => post<Preview>('/knowledge/preview', input),
    upload: (id: string, input: UploadInput) => post<KnowledgeFile>(`/knowledge/collections/${id}/documents`, input),
    segments: (id: string, options: { page: number; enabled?: boolean; q?: string }) =>
      get<Page<Segment> & { document: KnowledgeFile }>(`/knowledge/documents/${id}/chunks${query({ page_size: 20, ...options })}`),
    addSegment: (documentId: string, input: { content: string; keywords?: string[] }) =>
      post<null>(`/knowledge/documents/${documentId}/chunks`, input),
    updateSegment: (
      id: string,
      changes: { content?: string; keywords?: string[]; enabled?: boolean },
    ) =>
      patch<null>(`/knowledge/chunks/${id}`, changes),
    deleteSegment: (id: string) => remove<null>(`/knowledge/chunks/${id}`),
    metadata: (id: string) => get<{ fields: MetadataField[]; built_in_field_enabled: boolean; built_in_fields: { name: string; type: string }[] }>(`/knowledge/collections/${id}/metadata`),
    addField: (id: string, name: string, type: MetadataField['type']) => post<MetadataField>(`/knowledge/collections/${id}/metadata`, { name, type }),
    renameField: (id: string, name: string) => patch<null>(`/knowledge/metadata/${id}`, { name }),
    deleteField: (id: string) => remove<null>(`/knowledge/metadata/${id}`),
    setMetadata: (datasetId: string, items: { document_id: string; values: Record<string, string | number | null> }[]) =>
      post<null>(`/knowledge/collections/${datasetId}/documents/metadata`, { items: items.map(item => ({ ...item, document_id: Number(item.document_id) })) }),
    search: (q: string, options: SearchOptions) =>
      post<{ items: RetrievalHit[] }>('/knowledge/search', { query: q, ...options }).then(result => result.items),
    queries: (id: string, page: number) => get<Page<QueryRecord>>(`/knowledge/collections/${id}/queries${query({ page })}`),
  }
}

export type WikiMembership = {document_id:string; name:string; chunk_id:string; topics:string[]}
/** Topics and evidence are paged separately. */
export type WikiOptions = {model:string;summary:string;overview:string}
export interface WikiPage {
  defaults: WikiOptions
  options: WikiOptions | null
  formats: {summary:string;overview:string}
  models: {id:string;name:string}[]
  claims?: { statement: string; sources: number[]; conflict: boolean }[] | null
  enabled: boolean
  configured: boolean
  model: string
  pending: number
  failed: number
  ready: number
  more: boolean
  topics?: { title: string; citations: number; documents: number }[]
  sources?: { summary: string; content: string; topics: string[]; chunk_id: string; document_id: string; name: string; position: number }[]
}

/** The typed knowledge client. */
export type KnowledgeApi = {
  overview: (id: string, topic: string) => Promise<null>
  wiki: (id: string, options: { topic: string; q: string; offset: number; document_id?:string }) => Promise<WikiPage>
  wikiGraph: (id:string, after:string)=>Promise<{items:WikiMembership[];more:boolean}>
  configureWiki: (id: string, action: 'enable' | 'disable' | 'retry' | 'save', options?: WikiOptions, rebuild?: boolean) => Promise<{ action: string }>
  config: () => Promise<KnowledgeConfig>
  storage: () => Promise<Storage>
  datasets: (q: string, page: number) => Promise<Page<Dataset>>
  dataset: (id: string) => Promise<Dataset>
  createDataset: (input: Partial<Dataset> & { name: string }) => Promise<Dataset>
  updateDataset: (id: string, revision: number, changes: Partial<Dataset>) => Promise<Dataset>
  deleteDataset: (id: string, revision: number, confirmation: string) => Promise<null>
  share: (id: string, revision: number, on: boolean) => Promise<null>
  documents: (id: string, options: {
    q?: string
    status?: string
    page: number
    sort?: string
    batch?: string
  }) => Promise<Page<KnowledgeFile>>
  document: (id: string) => Promise<KnowledgeFile>
  updateDocument: (id: string, revision: number, changes: {
    name?: string
    enabled?: boolean
    archived?: boolean
    doc_metadata?: Record<string, string | number | null>
  }) => Promise<null>
  batch: (ids: string[], action: BatchAction) => Promise<null>
  pause: (id: string, revision: number, on: boolean) => Promise<null>
  reprocess: (id: string, revision: number, processing: Processing, settings: ChunkSettings) => Promise<KnowledgeFile>
  preview: (input: UploadInput & { collection_id?: string }) => Promise<Preview>
  upload: (id: string, input: UploadInput) => Promise<KnowledgeFile>
  segments: (id: string, options: { page: number; enabled?: boolean; q?: string }) => Promise<Page<Segment> & { document: KnowledgeFile }>
  addSegment: (documentId: string, input: { content: string; keywords?: string[] }) => Promise<null>
  updateSegment: (id: string, changes: {
    content?: string
    answer?: string | null
    keywords?: string[]
    enabled?: boolean
  }) => Promise<null>
  deleteSegment: (id: string) => Promise<null>
  metadata: (id: string) => Promise<{
    fields: MetadataField[]
    built_in_field_enabled: boolean
    built_in_fields: { name: string; type: string }[]
  }>
  addField: (id: string, name: string, type: MetadataField['type']) => Promise<MetadataField>
  renameField: (id: string, name: string) => Promise<null>
  deleteField: (id: string) => Promise<null>
  setMetadata: (datasetId: string, items: { document_id: string; values: Record<string, string | number | null> }[]) => Promise<null>
  search: (q: string, options: SearchOptions) => Promise<RetrievalHit[]>
  queries: (id: string, page: number) => Promise<Page<QueryRecord>>
}
