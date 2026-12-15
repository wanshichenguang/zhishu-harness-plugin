/** A document's chunks, as Dify's document detail: processing progress, then chunks to edit, switch off, add and delete. */
import { KnowledgeMarkdown } from './KnowledgeMarkdown.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { InlineNotice, Modal, PageShell } from '../controls.jsx'
import type { Dataset, KnowledgeApi, KnowledgeFile, MetadataField, Segment } from './knowledge-api.ts'
import { Pager, StatusTag, message, type Translate } from './KnowledgeForms.tsx'
import css from './KnowledgePage.module.css'

const STAGES = [
  { key: 'parsing_completed_at', label: 'stageParse' },
  { key: 'cleaning_completed_at', label: 'stageClean' },
  { key: 'splitting_completed_at', label: 'stageSplit' },
  { key: 'completed_at', label: 'stageIndex' },
] as const

/** Segment being edited, or a new one. */
interface Draft { id: string | null; content: string; keywords: string }

/**
 * Show and edit one document's chunks.
 * @param props - API, the document's dataset and identity, copy and navigation.
 * @returns the document page.
 */
export function KnowledgeDocument({ api, dataset, documentId, fields, editable, t, image, back }: {
  api: KnowledgeApi
  dataset: Dataset
  documentId: string
  fields: MetadataField[]
  editable: boolean
  t: Translate
  image: (id: string) => Promise<string>
  back: () => void
}) {
  const [doc, setDoc] = useState<KnowledgeFile | null>(null)
  const [segments, setSegments] = useState<Segment[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState<'all' | 'on' | 'off'>('all')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState(true)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [metadata, setMetadata] = useState<Record<string, string> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const mode = doc?.chunk_settings.mode ?? dataset.chunk_settings.mode
  const reload = () => { setRevision(value => value + 1) }

  useEffect(() => {
    let active = true
    void Promise.all([
      api.document(documentId),
      api.segments(documentId, { page, q: search, ...filter === 'all' ? {} : { enabled: filter === 'on' } }),
    ]).then(([detail, list]) => {
      if (!active) return
      setDoc(detail); setSegments(list.items); setTotal(list.total)
    }).catch((failure: unknown) => { if (active) setError(message(failure, t('unavailable'))) })
    return () => { active = false }
  }, [api, documentId, page, filter, search, revision, t])

  // Follow processing until the document settles.
  const settled = doc && !['queuing', 'indexing'].includes(doc.display_status)
  useEffect(() => {
    if (!doc || settled) return
    const timer = setTimeout(reload, 2000)
    return () => { clearTimeout(timer) }
  }, [doc, settled])

  const run = useCallback(async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await operation(); if (alive.current) { setDraft(null); setMetadata(null); reload() } }
    catch (failure) { if (alive.current) setError(message(failure, t('unavailable'))) }
    finally { if (alive.current) setBusy(false) }
  }, [t])

  const saveDraft = () => {
    if (!draft) return
    const keywords = draft.keywords.split(/[,，]/).map(word => word.trim()).filter(Boolean)
    void run(() => draft.id
      ? api.updateSegment(draft.id, {
        content: draft.content, keywords,
      })
      : api.addSegment(documentId, { content: draft.content, keywords }))
  }

  if (!doc) return <PageShell width="wide" title={dataset.name} back={{ label: dataset.name, onClick: back }}>
    <div className={css.empty} role="status">{error || t('loading')}</div>
  </PageShell>
  const processing = ['queuing', 'indexing', 'paused'].includes(doc.display_status) || doc.display_status === 'error' && !doc.splitting_completed_at
  return <PageShell width="wide" title={doc.name}
    back={{ label: dataset.name, onClick: back }}
    actions={<div className={`${css.chrome} ${css.actions}`}>
      <StatusTag status={doc.display_status} t={t} />
      {editable && ['queuing', 'indexing'].includes(doc.display_status) && <button disabled={busy} onClick={() => { void run(() => api.pause(doc.id, doc.revision, true)) }}>{t('pause')}</button>}
      {editable && doc.display_status === 'paused' && <button disabled={busy} onClick={() => { void run(() => api.pause(doc.id, doc.revision, false)) }}>{t('resume')}</button>}
      {editable && doc.display_status === 'error' && <button disabled={busy} onClick={() => { void run(() => api.batch([doc.id], 'retry')) }}>{t('retry')}</button>}
    </div>}
    {...processing ? {} : {
      toolbar: <div className={css.chrome}>
        <form className={css.toolbar} onSubmit={(event) => { event.preventDefault(); setSearch(query); setPage(1) }}>
          <select aria-label={t('status')} value={filter} onChange={(event) => { setFilter(event.target.value as typeof filter); setPage(1) }}>
            <option value="all">{t('allSegments')}</option><option value="on">{t('enabledOnly')}</option><option value="off">{t('disabledOnly')}</option>
          </select>
          <input aria-label={t('searchSegments')} placeholder={t('searchSegments')} value={query} maxLength={200} onChange={(event) => { setQuery(event.target.value) }} />
          <button>{t('search')}</button>
          <label className={css.inline}><input type="checkbox" checked={expanded} onChange={(event) => { setExpanded(event.target.checked) }} />{t('expandAll')}</label>
          {editable && !doc.archived_at && <button type="button" className={css.primary} onClick={() => { setDraft({ id: null, content: '', keywords: '' }) }}>{t('addSegment')}</button>}
        </form>
      </div>,
    }}>
    <div className={css.root}>
      {error !== '' && <InlineNotice tone="error">{error}</InlineNotice>}
      {processing ? <section className={css.progress} aria-label={t('progress')}>
        <ol>{STAGES.map(stage => <li key={stage.key} data-done={Boolean(doc[stage.key])}>{t(stage.label)}</li>)}</ol>
        {doc.total_units
          ? <>
            <progress max={doc.total_units} value={doc.indexed_units ?? 0} /><small>{doc.indexed_units ?? 0} / {doc.total_units}</small>
          </>
          : null}
        {doc.error_code && <p className={css.error}>{doc.error_code}</p>}
      </section> : <div className={css.documentPage}>
        <div className={css.documentMain}>
          <p className={css.muted}>{total} {t('segments')}</p>
          <div className={css.segmentList}>{segments.map(segment => <article
            key={segment.id} className={css.segment} data-enabled={segment.enabled}>
            <header>
              <span>
                #{String(segment.position + 1).padStart(3, '0')} · {segment.word_count} {t('characters')} · {t('hits')} {segment.hit_count}
                {segment.edited_at && ` · ${t('edited')}`}
              </span>
              {editable && !doc.archived_at && <span className={css.actions}>
                <label className={css.switch}><input type="checkbox" role="switch" aria-label={t('enabled')} checked={segment.enabled} disabled={busy}
                  onChange={(event) => { void run(() => api.updateSegment(segment.id, { enabled: event.target.checked })) }} /></label>
                <button disabled={busy} onClick={() => { setDraft({ id: segment.id, content: segment.content, keywords: segment.keywords.join(', ') }) }}>{t('editSegment')}</button>
                <button className={css.danger} disabled={busy} onClick={() => { if (window.confirm(t('deleteSegment'))) void run(() => api.deleteSegment(segment.id)) }}>{t('remove')}</button>
              </span>}
            </header>
            <div className={expanded ? undefined : css.clamp}><KnowledgeMarkdown content={segment.content} image={image} t={t} /></div>
            {segment.keywords.length > 0 && <footer className={css.keywords}>
              {segment.keywords.map(word => <span key={word}>#{word}</span>)}
            </footer>}
          </article>)}</div>
          <Pager page={page} total={total} setPage={setPage} t={t} />
        </div>
        <aside className={css.documentSide}>
          <h3>{t('documentInfo')}</h3>
          <dl className={css.facts}>
            <dt>{t('chunkModeColumn')}</dt><dd>{t(mode)}</dd>
            <dt>{t('segments')}</dt><dd>{doc.chunk_count}</dd>
            <dt>{t('words')}</dt><dd>{doc.word_count}</dd>
            <dt>{t('segmentLength')}</dt><dd>{doc.chunk_count ? Math.round(doc.word_count / doc.chunk_count) : 0}</dd>
            <dt>{t('hits')}</dt><dd>{doc.hit_count ?? 0}</dd>
            <dt>{t('created')}</dt><dd>{new Date(doc.created_at).toLocaleString()}</dd>
          </dl>
          <h3>{t('metadataValues')}</h3>
          {fields.length === 0 ? <p className={css.muted}>{t('noMetadata')}</p> : <dl className={css.facts}>
            {fields.map(field => <div key={field.id} className={css.factRow}><dt>{field.name}</dt><dd>{field.type === 'time' && typeof doc.doc_metadata[field.name] === 'number'
              ? new Date(Number(doc.doc_metadata[field.name]) * 1000).toLocaleDateString() : String(doc.doc_metadata[field.name] ?? '—')}</dd></div>)}
          </dl>}
          {editable && fields.length > 0 && <button onClick={() => {
            setMetadata(Object.fromEntries(fields.map(field => [field.name, field.type === 'time' && typeof doc.doc_metadata[field.name] === 'number'
              ? new Date(Number(doc.doc_metadata[field.name]) * 1000).toISOString().slice(0, 10) : String(doc.doc_metadata[field.name] ?? '')])))
          }}>{t('editValues')}</button>}
        </aside>
        <Modal open={draft !== null} title={draft?.id ? t('editSegment') : t('addSegment')} closeLabel={t('close')} onClose={() => { if (!busy) setDraft(null) }} className={css.modal as string}>
          {draft && <div className={css.form}>
            <label>{t('content')}<textarea rows={10} maxLength={20000} value={draft.content} onChange={(event) => { setDraft({ ...draft, content: event.target.value }) }} /></label>
            <label>{t('keywords')}<input value={draft.keywords} onChange={(event) => { setDraft({ ...draft, keywords: event.target.value }) }} /><small className={css.muted}>{t('keywordsHint')}</small></label>
            <div className={css.actions}>
              <button disabled={busy} onClick={() => { setDraft(null) }}>{t('cancel')}</button>
              <button className={css.primary} disabled={busy || !draft.content.trim()} onClick={() => { saveDraft() }}>{busy ? t('saving') : t('save')}</button>
            </div>
          </div>}
        </Modal>
        <Modal open={metadata !== null} title={t('editValues')} closeLabel={t('close')} onClose={() => { if (!busy) setMetadata(null) }} className={css.modal as string}>
          {metadata && <div className={css.form}>
            {fields.map(field => <label key={field.id}>{field.name}<input type={field.type === 'number' ? 'number' : field.type === 'time' ? 'date' : 'text'}
              value={metadata[field.name] ?? ''} onChange={(event) => { setMetadata({ ...metadata, [field.name]: event.target.value }) }} /></label>)}
            <div className={css.actions}>
              <button disabled={busy} onClick={() => { setMetadata(null) }}>{t('cancel')}</button>
              <button className={css.primary} disabled={busy} onClick={() => {
                const values = Object.fromEntries(fields.map((field) => {
                  const value = metadata[field.name] ?? ''
                  return [field.name, value === '' ? null : field.type === 'time' ? Math.floor(new Date(value).getTime() / 1000) : field.type === 'number' ? Number(value) : value]
                }))
                void run(() => api.updateDocument(doc.id, doc.revision, { doc_metadata: values }))
              }}>{t('save')}</button>
            </div>
          </div>}
        </Modal>
      </div>}
    </div>
  </PageShell>
}
