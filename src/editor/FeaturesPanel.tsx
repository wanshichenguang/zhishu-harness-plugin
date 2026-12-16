/**
 * Chatflow features: context management for the whole app, and from Dify's Features panel the conversation opener with its
 * suggested questions, file upload with messages, and citations of the knowledge an answer used.
 */
import { useSyncExternalStore } from 'react'
import css from './Editor.module.css'
import type { EditorKey } from './locales.ts'
import { type EditorDocument, type EditorStore } from './store.ts'
import type { ModelChoices } from './fields.tsx'
import { FILE_KINDS } from './StartInputs.tsx'
import type { Json } from './types.ts'

/** Most opening questions Dify offers. */
export const MAX_OPENING_QUESTIONS = 10
type FileKind = keyof typeof FILE_KINDS

/** The features the editor reads, with Dify's defaults for what a document leaves out. */
export interface ChatFeatures {
  opening: string
  questions: string[]
  upload: { enabled: boolean; kinds: string[]; limit: number }
  /** Dify's 引用和归属: answers list the knowledge chunks their LLM context used. */
  citations: boolean
}

const record = (value: unknown): Record<string, Json> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Json> : {}
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/**
 * Read a chatflow's features.
 * @param document - workflow document.
 * @returns the opener, its questions and the upload settings.
 */
export function chatFeatures(document: EditorDocument): ChatFeatures {
  const features = record(document.workflow.features), upload = record(features.file_upload)
  return { opening: typeof features.opening_statement === 'string' ? features.opening_statement : '',
    questions: strings(features.suggested_questions),
    upload: { enabled: upload.enabled === true, kinds: Array.isArray(upload.allowed_file_types) ? strings(upload.allowed_file_types) : ['image'],
      limit: typeof upload.number_limits === 'number' ? upload.number_limits : 3 },
    citations: record(features.retriever_resource).enabled !== false }
}

/** Props of the features panel. */
export interface FeaturesPanelProps {
  store: EditorStore
  /** Models offered for writing summaries; `null` while the catalog loads. */
  models: ModelChoices | null
  readonly: boolean
  t: (key: EditorKey) => string
  close: () => void
}

/**
 * Edit a chatflow's context management, opener, opening questions and file upload.
 * @param props - store, model catalog, copy and close callback.
 * @returns the panel.
 */
export function FeaturesPanel({ store, readonly, t, close }: FeaturesPanelProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const { opening, questions, upload, citations } = chatFeatures(snapshot.document)
  const set = (change: (features: Record<string, Json>) => Record<string, Json>) => {
    store.updateDocument(document => ({ ...document,
      workflow: { ...document.workflow, features: change(record(document.workflow.features)) } }))
  }
  const setQuestions = (next: string[]) => { set(features => ({ ...features, suggested_questions: next })) }
  const setUpload = (next: Partial<ChatFeatures['upload']>) => {
    const value = { ...upload, ...next }
    // Dify's shape; uploads from this computer are the only method the client offers.
    set(features => ({ ...features, file_upload: { ...record(features.file_upload), enabled: value.enabled, allowed_file_types: value.kinds,
      allowed_file_extensions: [], allowed_file_upload_methods: ['local_file'], number_limits: value.limit } }))
  }
  return <aside className={css.panel} aria-label={t('features')}>
    <div className={css.panelHeader}>
      <strong className={css.grow}>{t('features')}</strong>
      <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button>
    </div>
    <div className={css.panelBody}>
      <section className={css.section} aria-label={t('opener')}>
        <div className={css.fieldTitle}><span>{t('opener')}</span></div>
        <p className={css.hint}>{t('openerHint')}</p>
        <textarea className={css.textarea} rows={3} aria-label={t('opener')} readOnly={readonly} value={opening}
          onChange={(event) => { const text = event.target.value; set(features => ({ ...features, opening_statement: text })) }} />
        <div className={css.fieldTitle}><span>{t('openingQuestions')}</span>
          {!readonly && questions.length < MAX_OPENING_QUESTIONS && <button type="button" className={css.link}
            onClick={() => { setQuestions([...questions, '']) }}>+ {t('addQuestion')}</button>}</div>
        {questions.map((question, index) => <div key={index} className={css.row}>
          <input className={css.input} aria-label={`${t('openingQuestions')} ${index + 1}`} readOnly={readonly} value={question}
            onChange={(event) => { setQuestions(questions.map((item, at) => at === index ? event.target.value : item)) }} />
          {!readonly && <button type="button" className={css.iconButton} aria-label={`${t('removeItem')} ${index + 1}`}
            onClick={() => { setQuestions(questions.filter((_item, at) => at !== index)) }}>×</button>}
        </div>)}
      </section>
      <section className={css.section} aria-label={t('fileUpload')}>
        <div className={css.fieldTitle}><span>{t('fileUpload')}</span>
          <input type="checkbox" aria-label={t('fileUpload')} disabled={readonly} checked={upload.enabled}
            onChange={(event) => { setUpload({ enabled: event.target.checked }) }} /></div>
        <p className={css.hint}>{t('fileUploadHint')}</p>
        {upload.enabled && <>
          {(Object.keys(FILE_KINDS) as FileKind[]).map(kind => <label key={kind} className={css.check}>
            <input type="checkbox" disabled={readonly} checked={upload.kinds.includes(kind)} onChange={(event) => {
              setUpload({ kinds: event.target.checked ? [...upload.kinds, kind] : upload.kinds.filter(item => item !== kind) })
            }} />{t(`file.${kind}`)}</label>)}
          <label className={css.field}>{t('input.maxUploads')}
            <span className={css.row}><input type="range" className={css.grow} min={1} max={10} disabled={readonly} value={upload.limit}
              aria-label={t('input.maxUploads')} onChange={(event) => { setUpload({ limit: event.target.valueAsNumber }) }} />
            <span>{upload.limit}</span></span></label>
        </>}
      </section>
      <section className={css.section} aria-label={t('citations')}>
        <div className={css.fieldTitle}><span>{t('citations')}</span>
          <input type="checkbox" aria-label={t('citations')} disabled={readonly} checked={citations}
            onChange={(event) => {
              const enabled = event.target.checked
              set(features => ({ ...features, retriever_resource: { enabled } }))
            }} /></div>
        <p className={css.hint}>{t('citationsHint')}</p>
      </section>
    </div>
  </aside>
}
