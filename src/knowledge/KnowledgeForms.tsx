/** Shared knowledge form pieces: chunk settings, retrieval settings, status tags, images and pages. */
const randomUUID = () => crypto.randomUUID()
import type { ChunkSettings, DocumentStatus, KnowledgeConfig, Processing, RetrievalSettings } from './knowledge-api.ts'
import type { KnowledgeKey } from './knowledge-locales.ts'
import css from './KnowledgePage.module.css'

/** Copy lookup. */
export type Translate = (key: KnowledgeKey) => string

/** Short message of a failed operation. */
export function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * Previous / next pager.
 * @param props - current page, total items, page size and setter.
 * @returns the pager.
 */
export function Pager({ page, total, size = 20, setPage, t }: {
  page: number
  total: number
  size?: number
  setPage: (page: number) => void
  t: Translate
}) {
  if (total <= size) return null
  return <nav className={css.pager} aria-label={t('page')}>
    <span>{t('total')} {total} · {page} / {Math.ceil(total / size)}</span>
    <button disabled={page === 1} onClick={() => { setPage(page - 1) }}>{t('previous')}</button>
    <button disabled={page * size >= total} onClick={() => { setPage(page + 1) }}>{t('next')}</button>
  </nav>
}

/**
 * A document's display status.
 * @param props - status and copy.
 * @returns the tag.
 */
export function StatusTag({ status, t }: { status: DocumentStatus; t: Translate }) {
  return <span className={css.status} data-status={status}><i aria-hidden="true" />{t(status)}</span>
}

/** Asset references embedded in segment Markdown. */
export const ASSET = /!\[[^\]]*\]\(asset:\/\/([0-9a-f-]{36})\)/g

/** Segment text without its image references. */
export function plain(content: string): string {
  return content.replace(ASSET, '').trim()
}

function Number_({ label, value, min, max, step = 1, set, disabled }: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  set: (value: number) => void
  disabled?: boolean | undefined
}) {
  return <label className={css.field}>{label}
    <input type="number" min={min} max={max} step={step} value={value} disabled={disabled}
      onChange={(event) => {
        const next = event.target.valueAsNumber
        if (Number.isFinite(next) && next >= min && next <= max) set(next)
      }} />
  </label>
}

const MODES: { mode: ChunkSettings['mode']; title: KnowledgeKey; hint: KnowledgeKey }[] = [
  { mode: 'semantic', title: 'semantic', hint: 'semanticHint' },
  { mode: 'delimiter', title: 'delimiter', hint: 'delimiterHint' },
  { mode: 'fixed', title: 'fixed', hint: 'fixedHint' },
]

/**
 * Check chunk relationships and the deployment's semantic length bound.
 * @param settings - document settings to save or use for reprocessing.
 * @param semanticBodyLimit - current server limit supplied by the knowledge configuration.
 * @returns whether the settings must be corrected before submission.
 */
export function chunkProblem(settings: ChunkSettings, semanticBodyLimit: number): boolean {
  return settings.mode === 'semantic' && settings.max_chars > semanticBodyLimit
    || settings.overlap >= settings.max_chars
    || settings.mode === 'delimiter' && !settings.separator
}

/** Validate the optional image description model and selected prompt before submission.
 * @param processing - Image processing configuration.
 * @returns Whether the description configuration is incomplete.
 */
export function processingProblem(processing: Processing): boolean {
  if (processing.image_mode === 'embedding') return false
  const prompt = processing.description_prompts.find(p => p.id === processing.description_prompt_id)
  return !processing.description_model.trim() || !prompt?.name.trim() || !prompt.content.trim()
}

/**
 * Chunk mode cards with their parameters, cleaning rules, parser and image handling.
 * @param props - settings, processing, setters and whether the index is economical.
 * @returns the form.
 */
export function ChunkForm({ settings, processing, captionModels, semanticBodyLimit, set, setProcessing, t, disabled }: {
  settings: ChunkSettings
  processing: Processing
  captionModels: KnowledgeConfig['caption_models']
  semanticBodyLimit: number
  set: (settings: ChunkSettings) => void
  setProcessing: (processing: Processing) => void
  t: Translate
  disabled?: boolean | undefined
}) {
  const update = (patch: Partial<ChunkSettings>) => { set({ ...settings, ...patch }) }
  const updatePrompt = (patch: { name?: string; content?: string }) => {
    setProcessing({ ...processing, description_prompts: processing.description_prompts.map(prompt =>
      prompt.id === processing.description_prompt_id ? { ...prompt, ...patch } : prompt) })
  }
  return <div className={css.stack}>
    <div className={css.optionGrid} role="radiogroup" aria-label={t('chunkMode')}>
      {MODES.map((item) => {
        return <button key={item.mode} type="button" role="radio" aria-checked={settings.mode === item.mode} className={css.option}
          data-selected={settings.mode === item.mode} disabled={disabled} onClick={() => { update({ mode: item.mode }) }}>
          <strong>{t(item.title)}</strong><small>{t(item.hint)}</small>
        </button>
      })}
    </div>
    {settings.mode === 'delimiter' && <label className={css.field}>{t('separator')}
      <input value={settings.separator.replaceAll('\n', '\\n')} maxLength={20} disabled={disabled}
        onChange={(event) => { update({ separator: event.target.value.replaceAll('\\n', '\n') }) }} /></label>}
    <div className={css.row}>
      <Number_ label={t('maxChars')} value={settings.max_chars} min={50} max={settings.mode === 'semantic' ? semanticBodyLimit : 10000} set={(max_chars) => { update({ max_chars }) }} disabled={disabled} />
      <Number_ label={t('overlap')} value={settings.overlap} min={0} max={Math.min(2000, settings.max_chars - 1)} set={(overlap) => { update({ overlap }) }} disabled={disabled} />
    </div>
    {settings.mode === 'semantic' && <small>{t('semanticLimit')} {semanticBodyLimit}</small>}
    <fieldset className={css.checks}><legend>{t('cleaning')}</legend>
      <label><input type="checkbox" checked={settings.clean_whitespace} disabled={disabled} onChange={(event) => { update({ clean_whitespace: event.target.checked }) }} />{t('cleanWhitespace')}</label>
      <label><input type="checkbox" checked={settings.remove_urls_emails} disabled={disabled} onChange={(event) => { update({ remove_urls_emails: event.target.checked }) }} />{t('removeUrls')}</label>
    </fieldset>
    <p className={css.muted}>{t('adaptiveParser')}</p>
    <label className={css.field}>{t('imageMode')}
      <select value={processing.image_mode} disabled={disabled} onChange={(event) => { setProcessing({ ...processing, image_mode: event.target.value as Processing['image_mode'] }) }}>
        <option value="embedding">{t('imageEmbedding')}</option>
        <option value="description">{t('imageDescription')}</option>
        <option value="description_image">{t('imageDescriptionImage')}</option>
      </select>
    </label>
    {processing.image_mode !== 'embedding' && <>
      <label className={css.field}>{t('descriptionModel')}
        <select value={processing.description_model} disabled={disabled} required
          onChange={(event) => { setProcessing({ ...processing, description_model: event.target.value }) }}>
          <option value="">{t('selectModel')}</option>
          {captionModels.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
        </select>
      </label>
      {!processing.description_model && <small className={css.error}>{t('descriptionModelRequired')}</small>}
      <label className={css.field}>{t('descriptionBackground')}<textarea value={processing.background} maxLength={4000} disabled={disabled}
        onChange={(event) => { setProcessing({ ...processing, background: event.target.value }) }} /></label>
      <label className={css.field}>{t('descriptionPrompt')}
        <select value={processing.description_prompt_id} disabled={disabled}
          onChange={(event) => { setProcessing({ ...processing, description_prompt_id: event.target.value }) }}>
          {processing.description_prompts.map(prompt => <option key={prompt.id} value={prompt.id}>{prompt.name}</option>)}
        </select>
      </label>
      <button type="button" disabled={disabled || processing.description_prompts.length >= 20} onClick={() => {
        const id = randomUUID()
        setProcessing({ ...processing, description_prompt_id: id, description_prompts: [...processing.description_prompts,
          { id, name: t('customDescriptionPrompt'), content: processing.description_prompts.find(p => p.id === processing.description_prompt_id)?.content ?? '' }] })
      }}>{t('addDescriptionPrompt')}</button>
      <label className={css.field}>{t('promptName')}<input maxLength={100} disabled={disabled}
        value={processing.description_prompts.find(p => p.id === processing.description_prompt_id)?.name ?? ''}
        onChange={(event) => { updatePrompt({ name: event.target.value }) }} /></label>
      <label className={css.field}>{t('descriptionPromptText')}<textarea rows={6} maxLength={10000} disabled={disabled}
        value={processing.description_prompts.find(p => p.id === processing.description_prompt_id)?.content ?? ''}
        onChange={(event) => { updatePrompt({ content: event.target.value }) }} /></label>
      <small>{t('descriptionPromptVariables')}</small>
    </>}

  </div>
}

const SEARCH: { method: RetrievalSettings['search_method']; title: KnowledgeKey; hint: KnowledgeKey }[] = [
  { method: 'semantic_search', title: 'semanticSearch', hint: 'semanticSearchHint' },
  { method: 'full_text_search', title: 'fullText', hint: 'fullTextHint' },
  { method: 'hybrid_search', title: 'hybrid', hint: 'hybridHint' },
]

/**
 * Dify's retrieval setting: search method, rerank model or weights, Top K and score threshold.
 * @param props - settings, setter, models offered and whether the index is economical.
 * @returns the form.
 */
export function RetrievalForm({ settings, set, config, economy, t, disabled }: {
  settings: RetrievalSettings
  set: (settings: RetrievalSettings) => void
  config: KnowledgeConfig | null
  economy: boolean
  t: Translate
  disabled?: boolean | undefined
}) {
  const update = (patch: Partial<RetrievalSettings>) => { set({ ...settings, ...patch }) }
  const rerankModel = settings.reranking_model.reranking_model_name ?? config?.rerank_models[0] ?? ''
  const rerankBox = (
    <label className={css.inline}><input type="checkbox" checked={settings.reranking_enable && settings.reranking_mode === 'reranking_model'} disabled={disabled}
      onChange={(event) => { update({ reranking_enable: event.target.checked, reranking_mode: event.target.checked ? 'reranking_model' : 'weighted_score' }) }} />{t('rerankEnable')}
    {settings.reranking_enable && settings.reranking_mode === 'reranking_model' && <select aria-label={t('rerankModel')} value={rerankModel} disabled={disabled}
      onChange={(event) => { update({ reranking_model: { reranking_provider_name: 'platform', reranking_model_name: event.target.value } }) }}>
      {[...new Set([rerankModel, ...config?.rerank_models ?? []])].filter(Boolean)
        .map(name => <option key={name} value={name}>{name}</option>)}
    </select>}</label>
  )
  const vector = settings.weights.vector_setting.vector_weight
  return <div className={css.stack}>
    {economy ? <p className={css.muted}>{t('keywordOnly')}</p> : <div className={css.optionGrid} role="radiogroup" aria-label={t('retrieval')}>
      {SEARCH.map(item => <button key={item.method} type="button" role="radio" aria-checked={settings.search_method === item.method} className={css.option}
        data-selected={settings.search_method === item.method} disabled={disabled}
        onClick={() => { update({ search_method: item.method }) }}>
        <strong>{t(item.title)}</strong><small>{t(item.hint)}</small>
      </button>)}
    </div>}
    {!economy && settings.search_method === 'hybrid_search' && !(settings.reranking_enable && settings.reranking_mode === 'reranking_model') && <label className={css.field}>
      {t('weighted')} · {t('vectorWeight')} {vector.toFixed(1)} / {t('keywordWeight')} {(1 - vector).toFixed(1)}
      <input type="range" min={0} max={1} step={0.1} value={vector} disabled={disabled} onChange={(event) => {
        const value = Math.round(event.target.valueAsNumber * 10) / 10
        update({
          weights: { vector_setting: { vector_weight: value }, keyword_setting: { keyword_weight: Math.round((1 - value) * 10) / 10 } },
        })
      }} /></label>}
    {!economy && rerankBox}
    <div className={css.row}>
      <Number_ label={t('topK')} value={settings.top_k} min={1} max={20} set={(top_k) => { update({ top_k }) }} disabled={disabled} />
      <label className={css.field}>
        <span className={css.inline}><input type="checkbox" checked={settings.score_threshold_enabled} disabled={disabled}
          onChange={(event) => { update({ score_threshold_enabled: event.target.checked }) }} />{t('scoreThreshold')}</span>
        <input type="number" min={0} max={1} step={0.05} aria-label={t('scoreThreshold')} value={settings.score_threshold ?? 0.5}
          disabled={disabled || !settings.score_threshold_enabled}
          onChange={(event) => {
            const value = event.target.valueAsNumber
            if (value >= 0 && value <= 1) update({ score_threshold: value })
          }} />
      </label>
    </div>
  </div>
}
