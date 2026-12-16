/** Knowledge application (V36 P3): knowledge bases, creation, documents, chunks, retrieval testing and settings. */
import {studio} from '../requests.js'
import {LibraryBig, Settings2, Network, ScanSearch} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Modal, Button, EmptyState, fileSizeText, IconPlusOutlineRegular, InlineNotice, Input, PageShell,
} from '../controls.jsx'
type PlatformAccount = { user: { id: string } | null }
import { knowledgeApi, type Dataset, type KnowledgeCall, type KnowledgeConfig, type Page, type Storage } from './knowledge-api.ts'
import { KnowledgeCreate } from './KnowledgeCreate.tsx'
import { KnowledgeDataset, type DatasetTab } from './KnowledgeDataset.tsx'
import { KnowledgeDocument } from './KnowledgeDocument.tsx'
import { Pager, message } from './KnowledgeForms.tsx'
import type { KnowledgeKey } from './knowledge-locales.ts'
import css from './KnowledgePage.module.css'

/** Authenticated knowledge operations supplied by the plugin. */
export interface KnowledgeInjected {
  account: () => Promise<PlatformAccount>
  call: KnowledgeCall
  image: (id: string) => Promise<string>
  subscribeAccount: (listener: () => void) => () => void
  t: (key: KnowledgeKey) => string
}

/** Where the page is. */
type View =
  | { kind: 'list' }
  | { kind: 'create'; dataset?: Dataset }
  | { kind: 'dataset'; id: string; tab: DatasetTab }
  | { kind: 'document'; datasetId: string; documentId: string }

const SHARE_TAG: Partial<Record<Dataset['share_state'], KnowledgeKey>> = { pending: 'sharePending', published: 'sharePublished' }

/**
 * Render knowledge bases and their pages without changing conversation selection.
 * @param props - page runtime and authenticated operations.
 * @returns the knowledge application.
 */
export function KnowledgePage(props: KnowledgeInjected) {
  const { t, call, image, account: readAccount, subscribeAccount } = props
  const api = useMemo(() => knowledgeApi(call), [call])
  const [account, setAccount] = useState<PlatformAccount | null>(null)
  const [config, setConfig] = useState<KnowledgeConfig | null>(null)
  const [storage, setStorage] = useState<Storage | null>(null)
  const [datasets, setDatasets] = useState<Page<Dataset> | null>(null)
  const [dataset, setDataset] = useState<Dataset | null>(null)
  const [view, setView] = useState<View>({ kind: 'list' })
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [target,manage]=useState<{item:Dataset;deleting:boolean}|null>(null)
  const [references,showReferences]=useState<string[]|null>(null)
  useEffect(()=>{
    showReferences(null)
    if(!target)return
    const controller=new AbortController()
    studio('localReferences',{id:target.item.id,knowledge:true},controller.signal).then((items:string[])=>{
      if(!controller.signal.aborted)showReferences(items)
    },(e:Error)=>{if(!controller.signal.aborted)warn(e.message)})
    return ()=>controller.abort()
  },[target])
  const [confirmation,confirm]=useState('')
  const [saving,save]=useState(false)
  const [problem,warn]=useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const generation = useRef(0)
  const refresh = () => { setRevision(value => value + 1) }

  useEffect(() => subscribeAccount(() => {
    generation.current++
    manage(null);setAccount(null); setConfig(null); setDatasets(null); setDataset(null); setStorage(null); setView({ kind: 'list' }); refresh()
  }), [subscribeAccount])

  useEffect(() => {
    const token = ++generation.current
    setLoading(true); setError('')
    void (async () => {
      const current = await readAccount()
      if (token !== generation.current) return
      setAccount(current)
      if (!current.user) return
      const [platform, usage, list] = await Promise.all([api.config(), api.storage(), api.datasets(filter, page)])
      if (token !== generation.current) return
      setConfig(platform); setStorage(usage); setDatasets(list)
    })().catch((failure: unknown) => { if (token === generation.current) setError(message(failure, t('unavailable'))) })
      .finally(() => { if (token === generation.current) setLoading(false) })
  }, [api, readAccount, filter, page, revision, t])

  // The dataset shown by the dataset and document views, with its metadata fields.
  const datasetId = view.kind === 'dataset' ? view.id : view.kind === 'document' ? view.datasetId : null
  useEffect(() => {
    if (!datasetId) { setDataset(null); return }
    let active = true
    void api.dataset(datasetId).then((value) => { if (active) setDataset(value) })
      .catch((failure: unknown) => { if (active) setError(message(failure, t('unavailable'))) })
    return () => { active = false }
  }, [api, datasetId, t])

  const editable = Boolean(dataset && (dataset.editable ?? dataset.owner_id === account?.user?.id))
  const openDataset = (id: string, tab: DatasetTab = 'documents') => { setError(''); setView({ kind: 'dataset', id, tab }) }
  const toList = () => { setView({ kind: 'list' }); refresh() }

  let body
  if (loading && !datasets) body = <p className={css.loading} role="status">{t('loading')}</p>
  else if (!account?.user) body = <EmptyState title={t('login')} description={t('loginHint')} />
  else if (!config) body = error
    ? <InlineNotice tone="error">{error}</InlineNotice>
    : <p className={css.loading} role="status">{t('loading')}</p>
  else if (view.kind === 'create') {
    body = <KnowledgeCreate api={api} config={config} t={t} dataset={view.dataset} image={image}
      cancel={() => { if (view.dataset) openDataset(view.dataset.id); else toList() }}
      done={(created) => { refresh(); openDataset(created.id) }} />
  } else if (view.kind === 'dataset' && dataset?.id === view.id) {
    body = <KnowledgeDataset image={image} api={api} config={config} dataset={dataset} editable={editable} tab={view.tab} t={t}
      setTab={(tab) => { setView({ ...view, tab }) }}
      back={toList}
      open={(documentId) => { setView({ kind: 'document', datasetId: dataset.id, documentId }) }}
      addFiles={() => { setView({ kind: 'create', dataset }) }}
      changed={(value) => { if (value) setDataset(value); else toList() }} />
  } else if (view.kind === 'document' && dataset?.id === view.datasetId) {
    body = <KnowledgeDocument key={view.documentId} api={api} dataset={dataset} documentId={view.documentId} fields={dataset.metadata ?? []}
      editable={editable} t={t} image={image} back={() => { openDataset(dataset.id) }} />
  } else if (view.kind !== 'list') body = <div className={css.empty} role="status">{error || t('loading')}</div>
  else {
    body = <>
      {storage && <section className={css.metrics}>
        <div><span>{t('documents')}</span><strong>{storage.documents}<small> / {storage.limits.max_documents ?? t('unlimited')}</small></strong></div>
        <div><span>{t('storage')}</span><strong>{fileSizeText(storage.used_bytes)}<small> / {storage.limits.max_bytes === null ? t('unlimited') : fileSizeText(storage.limits.max_bytes)}</small></strong>
          <progress max={storage.limits.max_bytes ?? Math.max(storage.used_bytes, 1)} value={storage.used_bytes} /></div>
        <div><span>{t('cleanup')}</span><strong>{fileSizeText(storage.pending_cleanup_bytes)}</strong></div>
      </section>}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      {datasets && datasets.items.length === 0 && !filter
        ? <EmptyState title={t('empty')} description={t('emptyHint')}
          primaryAction={<Button variant="primary" size="sm" onClick={() => { setView({ kind: 'create' }) }}>{t('create')}</Button>} />
        : <section className={css.cards}>
          {datasets?.items.map(item => <article key={item.id} className={css.library}>
            <button className={css.card} key={item.id} onClick={() => { openDataset(item.id) }}>
            <span className={css.book} aria-hidden="true">{item.icon || <LibraryBig size={20}/>}</span>
            <strong>{item.name}</strong>
            <p>{item.description || '—'}</p>
            <footer>
              <span>{item.document_count ?? 0} {t('documents')} · {item.word_count ?? 0} {t('words')}</span>
              <span>{item.owner_id === account.user?.id ? t('mine') : item.owner_name}{SHARE_TAG[item.share_state] && ` · ${t(SHARE_TAG[item.share_state] as KnowledgeKey).split(/[:：]/)[0]}`}</span>
            </footer>
            <small className={css.cardMeta}>{t(item.indexing_technique === 'economy' ? 'economy' : 'highQuality')}{item.indexing_technique === 'high_quality' && item.embedding_model && ` · ${item.embedding_model}`}</small>
          </button>
          <div className={css.quick}>
            <button onClick={()=>openDataset(item.id,'wiki')}><Network size={14}/>{t('wiki')}</button>
            <button onClick={()=>openDataset(item.id,'hit')}><ScanSearch size={14}/>{t('tabHitTesting')}</button>
            {item.owner_id===account.user?.id?<button className={css.manage} onClick={()=>{manage({item,deleting:false});confirm('');warn('')}}><Settings2 size={14}/>{t('tabSettings')}</button>:<small>{t('readonly')}</small>}
          </div></article>)}
        </section>}
      {target&&<Modal open title={target.item.name} closeLabel={t('close')} onClose={()=>{if(!saving)manage(null)}} className={css.modal}>
        <div className={css.form}>
          <div className={css.toolbar}><span>{target.item.document_count} {t('documents')} · {target.item.word_count} {t('words')}</span>
          <small>{target.item.embedding_model}</small></div>
          {problem&&<p role="alert">{problem}</p>}
          {references&&references.length>0&&<p>{t('workflowUsage')} · {references.join('、')}</p>}
          {!target.deleting?<><div className={css.toolbar}>
            <button onClick={()=>{manage(null);openDataset(target.item.id,'settings')}}>{t('tabSettings')}</button>
            <button onClick={()=>{manage(null);openDataset(target.item.id,'wiki')}}>{t('wikiSetup')}</button></div>
            <section className={css.panel}><strong>{t('sharing')}</strong>
              <p>{t(SHARE_TAG[target.item.share_state]??({rejected:'shareRejected',withdrawn:'shareWithdrawn'} as const)[target.item.share_state as 'rejected'|'withdrawn']??'sharePrivate')}</p>
              <button disabled={saving} onClick={async()=>{
                if(!window.confirm(target.item.name+'\n\n'+t(SHARE_TAG[target.item.share_state]?'shareStop':'shareScope')))return
                save(true)
                try{await api.share(target.item.id,target.item.revision,!SHARE_TAG[target.item.share_state]);manage(null);refresh()}
                catch(e){warn(message(e,t('unavailable')))}finally{save(false)}
              }}>{t(SHARE_TAG[target.item.share_state]?'shareWithdraw':'shareSubmit')}</button>
            </section>
            <button disabled={saving} className={css.danger} onClick={()=>manage({...target,deleting:true})}>{t('deleteDataset')}</button>
          </>:<>
            <p>{t('deleteDatasetHint')}</p>
            <input value={confirmation} placeholder={target.item.name} onChange={e=>confirm(e.target.value)}/>
            <div className={css.actions}><button disabled={saving} onClick={()=>manage(null)}>{t('cancel')}</button>
              <button className={css.danger} disabled={saving||!references||references.length>0||confirmation!==target.item.name} onClick={async()=>{
                save(true)
                try{await api.deleteDataset(target.item.id,target.item.revision,confirmation);manage(null);refresh()}
                catch(e){warn(message(e,t('unavailable')))}finally{save(false)}
              }}>{t('deleteDataset')}</button></div>
          </>}
        </div>
      </Modal>}
      {filter && datasets?.total === 0 && <EmptyState title={t('noResults')} />}
      {datasets && <Pager page={page} total={datasets.total} size={30} setPage={setPage} t={t} />}
    </>
  }
  if (view.kind === 'list' || !account?.user) {
    return <PageShell title={t('title')} description={t('intro')} width="wide"
      actions={account?.user ? <>
        <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>{t('refresh')}</Button>
        <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13} />}
          onClick={() => { setView({ kind: 'create' }) }}>{t('create')}</Button>
      </> : undefined}
      toolbar={account?.user ? (
        <form className={css.searchForm} onSubmit={(event) => { event.preventDefault(); setFilter(query); setPage(1) }}>
          <Input aria-label={t('search')} placeholder={t('search')} value={query} maxLength={120}
            onChange={(event) => { setQuery(event.target.value) }} />
          <Button variant="outline" size="sm" onClick={() => { setFilter(query); setPage(1) }}>{t('search')}</Button>
        </form>
      ) : undefined}>
      {body}
    </PageShell>
  }
  // Each sub-view owns its own PageShell: the dataset name or wizard step as the
  // title, the tab strip or step list in its toolbar, and the list as the back
  // target. Until the dataset a sub-view needs has loaded, the fallback below
  // keeps the shell and reports why it could not open.
  const subview = config !== null && (view.kind === 'create'
    || view.kind === 'dataset' && dataset?.id === view.id
    || view.kind === 'document' && dataset?.id === view.datasetId)
  if (subview) return <>{body}</>
  return <PageShell title={t('title')} width="wide" back={{ label: t('back'), onClick: toList }}>
    {body}
  </PageShell>
}
