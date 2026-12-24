/** Dify's three-step knowledge creation: choose files, set segmentation and indexing with a preview, then process. */
import { KnowledgeMarkdown } from './KnowledgeMarkdown.tsx'
import { useEffect, useRef, useState } from 'react'
import { InlineNotice, PageShell } from '../controls.jsx'
import { readUploadBatch } from './upload-batch.ts'
import { uploadBase64 } from './file-upload.ts'
import type { ChunkSettings, Dataset, KnowledgeApi, KnowledgeConfig, KnowledgeFile, Preview, Processing, RetrievalSettings, UploadInput } from './knowledge-api.ts'
import { ChunkForm, RetrievalForm, StatusTag, chunkProblem, processingProblem, message, plain, type Translate } from './KnowledgeForms.tsx'
import css from './KnowledgePage.module.css'

const MAX_FILE = 10 * 1024 * 1024
const ACCEPT = '.txt,.md,.markdown,.csv,.json,.log,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.rtf,.epub,.png,.jpg,.jpeg,.webp'

/** A file or pasted text waiting to be added. */
interface Source { key: string; name: string; file_name: string; file?: File; content: string; size: number }

/** What the wizard ends with: the knowledge base it created or added to. */
export interface CreateResult { dataset: Dataset }

/**
 * Create a knowledge base, or add files to one, in three steps.
 * @param props - API, platform config, copy, an existing dataset to add to, and callbacks.
 * @returns the wizard.
 */
export function KnowledgeCreate({ api, config, t, dataset, image, cancel, done }: {
  api: KnowledgeApi
  config: KnowledgeConfig
  t: Translate
  dataset?: Dataset | undefined
  image: (id: string) => Promise<string>
  cancel: () => void
  done: (dataset: Dataset) => void
}) {
  const [step, setStep] = useState(1)
  const [sources, setSources] = useState<Source[]>([])
  const [text, setText] = useState({ name: '', content: '', revision: 0 })
  const [name, setName] = useState('')
  const [technique, setTechnique] = useState<Dataset['indexing_technique']>(dataset?.indexing_technique ?? 'high_quality')
  const embedding = config.embedding_model
  const [settings, setSettings] = useState<ChunkSettings>(dataset?.chunk_settings ?? config.default_chunk_settings)
  const [processing, setProcessing] = useState<Processing>(dataset?.processing ?? config.default_processing)
  const [retrieval, setRetrieval] = useState<RetrievalSettings>(dataset?.retrieval_settings ?? config.default_retrieval)
  const [selected, setSelected] = useState('')
  const [preview, setPreview] = useState<{ key: string; value: Preview } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<Dataset | null>(null)
  const [files, setFiles] = useState<KnowledgeFile[]>([])
  const [pollError, setPollError] = useState('')
  const [retry, refresh] = useState(0)
  const posted = useRef(0)
  const batch = useRef(`b${Date.now().toString(36)}`)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const economy = technique === 'economy'

  const add = (list: FileList | File[]) => {
    setError('')
    const pending = new Map<string, File>()
    const known = new Set(sources.map(item => item.key))
    for (const file of list) {
      if (file.size > MAX_FILE) { setError(t('fileLarge')); continue }
      const key = `${file.name}:${file.size}:${file.lastModified}`
      if (!known.has(key)) pending.set(key, file)
    }
    const read = [...pending].map(([key, file]) => ({
      key, name: file.name, file_name: file.name, file, content: '', size: file.size }))
    setSources(current => {
      const keys = new Set(current.map(item => item.key))
      return [...current, ...read.filter(item => !keys.has(item.key))]
    })
  }
  const all = (): Source[] => [...sources, ...text.content.trim()
    ? [{ key: `text:${text.revision}`, name: text.name.trim() || t('textContent'), file_name: '', content: text.content, size: text.content.length }]
    : []]
  const input = async (source: Source, preparation?: string): Promise<UploadInput> => ({
    name: source.name, content: source.content, file_name: source.file_name, file_base64: source.file ? await uploadBase64(source.file, t('unavailable')) : '',
    processing, settings, batch: batch.current, ...preparation ? { preparation_id: preparation } : {} })
  const settingsKey = JSON.stringify([settings, processing])

  const runPreview = async () => {
    const source = all().find(item => item.key === selected) ?? all()[0]
    if (!source) return
    setBusy(true); setError('')
    try {
      const value = await api.preview({ ...await input(source), ...dataset ? { collection_id: dataset.id } : {} })
      if (alive.current) setPreview({ key: `${source.key}|${settingsKey}`, value })
    } catch (failure) { if (alive.current) setError(message(failure, t('unavailable'))) }
    finally { if (alive.current) setBusy(false) }
  }

  const createEmpty = async () => {
    setBusy(true); setError('')
    try {
      const value = await api.createDataset({ name: name.trim() || t('title') })
      if (alive.current) done(value)
    } catch (failure) { if (alive.current) setError(message(failure, t('unavailable'))) }
    finally { if (alive.current) setBusy(false) }
  }

  const process = async () => {
    setBusy(true); setError('')
    try {
      const target = dataset ?? await api.createDataset({
        name: name.trim() || all()[0]?.name.replace(/\.[^.]+$/, '') || t('title'),
        indexing_technique: technique, embedding_model: embedding, retrieval_settings: retrieval,
        chunk_settings: settings, processing,
      })
      if (!alive.current) return
      setCreated(target)
      setStep(3)
      for (const source of all()) {
        // The previewed file reuses the platform's parse instead of parsing it again.
        const reuse = preview && preview.key === `${source.key}|${settingsKey}` ? preview.value.preparation_id : undefined
        const data = await input(source, reuse)
        if (!alive.current) return
        const uploaded = await api.upload(target.id, data)
        if (!alive.current) return
        posted.current++
        setFiles(current => [...current, uploaded])
      }
    } catch (failure) { if (alive.current) setError(message(failure, t('unavailable'))) }
    finally { if (alive.current) setBusy(false) }
  }

  useEffect(() => {
    if (step !== 3 || !created || busy) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const snapshot = await readUploadBatch(api, created.id, batch.current, () => active)
        if (!active) return
        setPollError('')
        if (snapshot.items.length >= posted.current) {
          setFiles(snapshot.items)
          if (snapshot.complete) return
        }
      } catch (failure) {
        if (!active) return
        setPollError(message(failure, t('unavailable')))
      }
      timer = setTimeout(poll, 1500)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [api, busy, created, retry, step, t])

  const steps = [t('stepSource'), t('stepChunk'), t('stepProcess')]
  const count = all().length
  const current = preview?.key.startsWith(`${(all().find(item => item.key === selected) ?? all()[0])?.key ?? ''}|`) && preview.key.endsWith(settingsKey) ? preview.value : null
  return <PageShell title={dataset ? dataset.name : t('create')}
    back={{ label: dataset ? dataset.name : t('back'), onClick: cancel }}
    toolbar={<ol className={css.steps}>{steps.map((label, index) => <li key={label} data-state={index + 1 === step ? 'current' : index + 1 < step ? 'done' : 'todo'}>
      <span>{index + 1}</span>{label}</li>)}</ol>}>
    <div className={css.root}>
      {error !== '' && <InlineNotice>{error}</InlineNotice>}
      {step === 1 && <section className={css.wizardBody}>
        <label className={css.drop} onDragOver={(event) => { event.preventDefault() }}
          onDrop={(event) => { event.preventDefault(); void add(event.dataTransfer.files) }}>
          <strong>{t('dropFiles')}</strong><small>{t('fileHint')}</small>
          <input type="file" multiple accept={ACCEPT} aria-label={t('dropFiles')} onChange={(event) => { if (event.target.files) void add(event.target.files); event.target.value = '' }} />
        </label>
        {sources.length > 0 && <ul className={css.fileList}>{sources.map(source => <li key={source.key}>
          <span>▤ {source.name}</span><small>{Math.max(1, Math.round(source.size / 1024))} KB</small>
          <button aria-label={`${t('remove')} ${source.name}`} onClick={() => { setSources(list => list.filter(item => item.key !== source.key)) }}>×</button>
        </li>)}</ul>}
        <details className={css.paste}><summary>{t('pasteText')}</summary>
          <label className={css.field}>{t('textName')}<input maxLength={180} value={text.name} onChange={(event) => { setText({ ...text, revision: text.revision + 1, name: event.target.value }) }} /></label>
          <label className={css.field}>{t('textContent')}<textarea rows={6} maxLength={2_000_000} value={text.content} onChange={(event) => { setText({ ...text, revision: text.revision + 1, content: event.target.value }) }} /></label>
        </details>
        <div className={css.wizardActions}>
          {!dataset && <span className={css.inline}>
            <input aria-label={t('name')} placeholder={t('name')} maxLength={120} value={name} onChange={(event) => { setName(event.target.value) }} />
            <button disabled={busy} onClick={() => { void createEmpty() }}>{t('emptyDataset')}</button></span>}
          <button className={css.primary} disabled={count === 0} onClick={() => { setSelected(all()[0]?.key ?? ''); setStep(2) }}>{t('nextStep')}</button>
        </div>
      </section>}
      {step === 2 && <section className={css.split}>
        <div className={css.wizardBody}>
          {!dataset && <label className={css.field}>{t('name')}<input maxLength={120} value={name} placeholder={all()[0]?.name.replace(/\.[^.]+$/, '')}
            onChange={(event) => { setName(event.target.value) }} /></label>}
          <h3>{t('chunkMode')}</h3>
          <ChunkForm semanticBodyLimit={config.semantic_body_limit} settings={settings} processing={processing}
            captionModels={config.caption_models} set={setSettings}
            setProcessing={setProcessing} t={t} disabled={busy} />
          {!dataset && <>
            <h3>{t('indexMethod')}</h3>
            <div className={css.optionGrid} role="radiogroup" aria-label={t('indexMethod')}>
              {(['high_quality', 'economy'] as const).map(value => <button key={value} type="button" role="radio" aria-checked={technique === value} className={css.option}
                data-selected={technique === value} disabled={busy}
                onClick={() => { setTechnique(value) }}>
                <strong>{t(value === 'economy' ? 'economy' : 'highQuality')}</strong><small>{t(value === 'economy' ? 'economyHint' : 'highQualityHint')}</small>
              </button>)}
            </div>
            {!economy && <p>{t('embeddingModel')}: <strong>{embedding}</strong> · {config.dimensions}</p>}
            <h3>{t('retrieval')}</h3>
            <RetrievalForm settings={retrieval} set={setRetrieval} config={config} economy={economy} t={t} disabled={busy} />
          </>}
          <div className={css.wizardActions}>
            <button disabled={busy} onClick={() => { setStep(1) }}>{t('previousStep')}</button>
            <button className={css.primary} disabled={busy || (chunkProblem(settings, config.semantic_body_limit) || processingProblem(processing))} onClick={() => { void process() }}>{busy ? t('saving') : t('saveProcess')}</button>
          </div>
        </div>
        <aside className={css.previewPane}>
          <div className={css.inline}>
            <select aria-label={t('previewOf')} value={selected} onChange={(event) => { setSelected(event.target.value) }}>
              {all().map(source => <option key={source.key} value={source.key}>{source.name}</option>)}
            </select>
            <button disabled={busy || (chunkProblem(settings, config.semantic_body_limit) || processingProblem(processing))} onClick={() => { void runPreview() }}>{t('previewChunks')}</button>
          </div>
          {current ? <>
            <p className={css.muted}>{t('estimated')} {current.total}</p>
            {current.items.map(item => <article key={item.position} className={css.chunk}>
              <small>#{String(item.position + 1).padStart(3, '0')} · {plain(item.content).length} {t('characters')}</small>
              <KnowledgeMarkdown content={item.content} image={image} previews={current.asset_previews} t={t} />
            </article>)}
          </> : <p className={css.muted}>{t('previewEmpty')}</p>}
        </aside>
      </section>}
      {step === 3 && <section className={css.wizardBody}>
        <h2>{dataset ? t('processing') : t('processed')}</h2>
        <p className={css.muted}>{t('processedHint')}</p>
        {pollError && <InlineNotice>{pollError} <button onClick={() => refresh(x => x + 1)}>{t('retry')}</button></InlineNotice>}
        <ul className={css.fileList}>{files.map(file => <li key={file.id}>
          <span>▤ {file.name}</span><StatusTag status={file.display_status} t={t} />
          {file.error_code && <small className={css.error}>{file.error_code}</small>}
        </li>)}</ul>
        <div className={css.wizardActions}><button className={css.primary} disabled={!created || busy} onClick={() => { if (created) done(created) }}>{t('goDocuments')}</button></div>
      </section>}
    </div>
  </PageShell>
}
