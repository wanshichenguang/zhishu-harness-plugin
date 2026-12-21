/** One knowledge base: documents, retrieval testing, metadata and settings, as Dify's dataset pages. */
import { KnowledgeMarkdown } from './KnowledgeMarkdown.tsx'
import { ArrowLeft, BookOpen, RefreshCw, Network, Search, ScanSearch, SlidersHorizontal, ChevronDown, History, FileSearch, FileText } from 'lucide-react'
import type { WikiPage, WikiOptions } from './knowledge-api.ts'
import { TopicMap } from './TopicMap.tsx'
import { WikiAtlas } from './WikiAtlas.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Menu, MenuItemButton, Modal, PageShell } from '../controls.jsx'
import type { BatchAction, ChunkSettings, Condition, Dataset, DocumentStatus, KnowledgeApi, KnowledgeConfig, KnowledgeFile, MetadataField, Page, Processing, QueryRecord, RetrievalHit, RetrievalSettings } from './knowledge-api.ts'
import { ChunkForm, Pager, RetrievalForm, StatusTag, chunkProblem, processingProblem, message, type Translate } from './KnowledgeForms.tsx'
import type { KnowledgeKey } from './knowledge-locales.ts'
import css from './KnowledgePage.module.css'

/** Tabs of a knowledge base. */
export type DatasetTab = 'documents' | 'wiki' | 'hit' | 'metadata' | 'settings'

const STATUSES: DocumentStatus[] = ['queuing', 'indexing', 'paused', 'error', 'available', 'disabled', 'archived']
const SOURCE_LABEL: Record<string, KnowledgeKey> = {
  hit_testing: 'sourceHitTesting', workflow: 'sourceWorkflow', agent: 'sourceAgent', skill: 'sourceSkill', api: 'sourceApi' }
const MODE_LABEL: Record<string, KnowledgeKey> = { semantic: 'semantic', delimiter: 'delimiter', fixed: 'fixed' }

interface Props {
  image: (id: string) => Promise<string>
  api: KnowledgeApi
  config: KnowledgeConfig
  dataset: Dataset
  editable: boolean
  tab: DatasetTab
  t: Translate
  setTab: (tab: DatasetTab) => void
  back: () => void
  open: (documentId: string) => void
  addFiles: () => void
  changed: (dataset: Dataset | null) => void
}

/**
 * Show a knowledge base's tab.
 * @param props - API, platform config, the dataset, current tab, copy and navigation.
 * @returns the dataset page.
 */
export function KnowledgeDataset(props: Props) {
  const { dataset, tab, setTab, t } = props
  const tabs: { key: DatasetTab; label: KnowledgeKey }[] = [
    { key: 'documents', label: 'tabDocuments' }, { key: 'wiki', label: 'wiki' }, { key: 'hit', label: 'tabHitTesting' },
    { key: 'metadata', label: 'tabMetadata' }, ...props.editable ? [{ key: 'settings' as const, label: 'tabSettings' as const }] : [],
  ]
  const description = dataset.description || (props.editable ? '' : t('readonly'))
  return <PageShell width="wide" title={dataset.icon ? `${dataset.icon} ${dataset.name}` : dataset.name}
    {...description ? { description } : {}}
    back={{ label: t('back'), onClick: props.back }}
    toolbar={<div className={css.chrome}>
      <nav className={css.tabs} role="tablist" aria-label={dataset.name}>
        {tabs.map(item => <button key={item.key} role="tab" aria-selected={tab === item.key} onClick={() => { setTab(item.key) }}>{t(item.label)}</button>)}
      </nav>
    </div>}>
    <div className={css.root}>
      {tab === 'documents' && <Documents {...props} />}
      {tab === 'wiki' && <Wiki key={dataset.id} {...props} />}
      {tab === 'hit' && <HitTesting key={dataset.id} {...props} />}
      {tab === 'metadata' && <Metadata {...props} />}
      {tab === 'settings' && <Settings {...props} />}
    </div>
  </PageShell>
}

function WikiSettings({page,t,busy,editable,save}:{
  page:WikiPage;t:Translate;busy:boolean;editable:boolean;save:(o:WikiOptions)=>void
}) {
  const [value,set]=useState(page.options??page.defaults)
  const valid=page.models.some(m=>m.id===value.model)&&value.summary.trim()&&value.overview.trim()
  return <section className={css.wikiSettings}>
    <div className={css.toolbar}><strong>{t('wikiSetup')}</strong>
      {editable&&<button disabled={busy} onClick={()=>set(page.defaults)}>{t('wikiReset')}</button>}</div>
    <p>{t(editable?'wikiCost':'wikiReadOnly')}</p>
    <label className={css.field}>{t('wikiModel')}
      <select disabled={!editable||busy} value={value.model} onChange={e=>set({...value,model:e.target.value})}>
        {!page.models.some(m=>m.id===value.model)&&<option value={value.model} disabled>{value.model} · {t('wikiMissing')}</option>}
        {page.models.map(m=><option key={m.id} value={m.id}>{m.name}{m.id===page.defaults.model?' · '+t('wikiDefault'):''}</option>)}
      </select><small>{t('wikiDefault')} · {page.defaults.model}</small>
    </label>
    <div className={css.wikiPrompts}>{(['summary','overview'] as const).map(k=><section key={k}>
      <label className={css.field}>{t(k==='summary'?'wikiSummaryPrompt':'wikiOverviewPrompt')}
        <textarea readOnly={!editable||busy} maxLength={4000} rows={6} value={value[k]} onChange={e=>set({...value,[k]:e.target.value})}/>
      </label>
      <small>{t('wikiFormat')} · <code>{page.formats[k]}</code></small>
      {value[k]!==page.defaults[k]?<details><summary>{t('wikiDefault')}</summary>{page.defaults[k]}</details>:<small>{t('wikiDefault')}</small>}
    </section>)}</div>
    {editable&&<>{page.enabled&&<small>{t('wikiChange')}</small>}
      <button className={css.primary} disabled={!valid||busy} onClick={()=>save(value)}>{t(page.enabled?'wikiSave':'wikiStart')}</button></>}
  </section>
}

function Wiki({ api, dataset, editable, t, image }: Props) {
  const [setup,setSetup]=useState(false)
  const [atlas,setAtlas]=useState(true)
  const [scope,scopeTo]=useState('')
  const [documentId, filterDocument] = useState('')
  const [data, setData] = useState<WikiPage>()
  const [topic, setTopic] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const open = (name: string) => { filterDocument(''); setTopic(name); setOffset(0); setData(undefined) }
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const page = await api.wiki(dataset.id, { topic, q, offset,document_id:topic?scope:undefined })
        if (!active) return
        setData(page)
        setError('')
        if (page.pending && page.configured) timer = setTimeout(load, 5000)
      } catch (failure) {
        if (active) { setData(undefined); setError(message(failure, t('unavailable'))) }
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [api, dataset.id, topic, q, offset, revision, t,scope])
  const configure = async (action: 'enable' | 'disable' | 'retry' | 'save', options?:WikiOptions) => {
    const rebuild=!!(options&&data?.enabled&&(options.model!==data.model||options.summary.trim()!==data.options?.summary))
    if (rebuild && !window.confirm(t('wikiRebuild'))) return
    if ((action==='enable'||action==='disable')&&!window.confirm(t(action==='enable'?'wikiEnable':'wikiDisable')))return
    setBusy(true)
    try {
      await api.configureWiki(dataset.id, action,options,rebuild)
      setSetup(false)
      open(''); refresh(n => n + 1)
    } catch (failure) { setError(message(failure, t('unavailable'))) }
    finally { setBusy(false) }
  }
  return <section className={css.stack}>
    <div className={css.toolbar}>
      {topic && <button title={t('wiki')} onClick={() => open('')}><ArrowLeft size={16} /></button>}
      <strong>{topic || t('wiki')}</strong>
      <button title={t('refresh')} onClick={() => refresh(n => n + 1)}><RefreshCw size={15} /></button>
      {data && <small className={css.muted}>{!data.configured ? t('wikiMissing') : data.enabled ? data.model : t('wikiOff')}</small>}
      {data?.enabled&&!topic&&<button onClick={()=>setSetup(!setup)}>{t(setup?'wikiBack':'wikiSetup')}</button>}
      {editable&&data?.enabled&&setup&&<button className={css.danger} disabled={busy} onClick={()=>void configure('disable')}>{t('disable')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>{t('loading')}</p>}
    {data&&(!data.enabled||setup)&&<WikiSettings key={revision} page={data} t={t} busy={busy} editable={editable}
      save={o=>void configure(data.enabled?'save':'enable',o)}/>}
    {data?.enabled && !setup && <>
      <div className={css.toolbar}>
        <span>{t('wikiReady')} {data.ready}</span>
        <span className={css.muted}>{t('wikiPending')} {data.pending}</span>
        {data.failed > 0 && <span>{t('wikiFailed')} {data.failed}</span>}
        {editable && data.failed > 0 && <button disabled={busy || !data.configured} onClick={() => void configure('retry')}>{t('retry')}</button>}
        {!topic&&<div className={css.views}>{[true,false].map(value=><button key={String(value)} aria-pressed={atlas===value}
          onClick={()=>{setAtlas(value);setOffset(0);setQ('');scopeTo('')}}>{value?<Network size={15}/>:<BookOpen size={15}/>}{t(value?'atlas':'topicList')}</button>)}</div>}
        {!topic && !atlas && <input type="search" maxLength={80} value={q} placeholder={t('search')} onChange={event => { setQ(event.target.value); setOffset(0) }} />}
        {topic&&scope&&<button onClick={()=>{setData(undefined);scopeTo('');setOffset(0)}}>{t('allSources')}</button>}
      </div>
      {!topic&&atlas&&<WikiAtlas key={dataset.id} api={api} id={dataset.id} t={t} revision={revision} pending={data.pending>0} initialDoc={scope}
        open={(name,doc)=>{scopeTo(doc);open(name)}}/>}
      {!atlas&&data.topics && data.topics.length > 0 && <div className={css.tableWrap}><table>
        <thead><tr><th>{t('name')}</th><th>{t('wikiDocs')}</th><th>{t('wikiCount')}</th></tr></thead>
        <tbody>{data.topics.map(row => <tr key={row.title}>
          <td><button className={css.inline} onClick={() => open(row.title)}><BookOpen size={15} />{row.title}</button></td>
          <td>{row.documents}</td><td>{row.citations}</td>
        </tr>)}</tbody>
      </table></div>}
      {!!data.sources?.length && <TopicMap topic={topic} sources={data.sources} open={open} t={t}
        documentId={documentId} filterDocument={filterDocument} />}
      {!scope && !documentId && offset === 0 && data.sources && data.sources.length > 1 && (data.claims ? <div>
        <strong>{t('wikiOverview')} · {data.sources.length}</strong>
        {data.claims.map((claim, i) => <p key={i}>
          {claim.conflict && <strong>{t('wikiConflict')} · </strong>}{claim.statement}
          {claim.sources.map((n, j) => <button key={j} title={data.sources?.[n - 1]?.name}
            onClick={() => document.getElementById('wiki-source-' + n)?.scrollIntoView({ block: 'center' })}>[{n}]</button>)}
        </p>)}
      </div> : editable && data.configured && <div><button className={css.primary} disabled={busy} onClick={async () => {
        setBusy(true)
        try { await api.overview(dataset.id, topic); refresh(n => n + 1) }
        catch (failure) { setError(message(failure, t('unavailable'))) }
        finally { setBusy(false) }
      }}>{busy ? t('loading') : t('wikiGenerate')} · {data.sources.length}</button></div>)}
      {data.sources?.map((source, i) => (!documentId || source.document_id === documentId) && <article id={'wiki-source-' + (i + 1)} key={source.chunk_id} className={css.panel}>
        <strong>[{offset + i + 1}] {source.name} · #{source.position}</strong>
        <p>{source.summary}</p>
        {source.topics.length > 1 && <div className={css.toolbar}><Network size={15} />{t('wikiRelated')}
          {source.topics.filter(name => name !== topic).map(name => <button key={name} onClick={() => open(name)}>{name}</button>)}
        </div>}
        <details><summary>{t('wikiSource')}</summary><KnowledgeMarkdown content={source.content} image={image} t={t} /></details>
      </article>)}
      {(topic||!atlas)&&(data.sources ?? data.topics)?.length === 0 && <p className={css.muted}>{t('noResults')}</p>}
      {(topic||!atlas)&&(data.more || offset > 0) && <div className={css.toolbar}>
        <button disabled={!offset} onClick={() => {filterDocument(''); setOffset(offset - 30)}}>{t('previous')}</button>
        <button disabled={!data.more} onClick={() => {filterDocument(''); setOffset(offset + 30)}}>{t('next')}</button>
      </div>}
    </>}
  </section>
}

function Documents({ api, dataset, editable, t, open, addFiles, config }: Props) {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('-created_at')
  const [result, setResult] = useState<Page<KnowledgeFile> | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [menuDocument, setMenuDocument] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ doc: KnowledgeFile; name: string } | null>(null)
  const [settings, setSettings] = useState<{ doc: KnowledgeFile; settings: ChunkSettings; processing: Processing } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    let active = true
    void api.documents(dataset.id, { page, q: search, status, sort })
      .then((value) => { if (active) { setResult(value); setSelected(list => list.filter(id => value.items.some(doc => doc.id === id))) } })
      .catch((failure: unknown) => { if (active) setError(message(failure, t('unavailable'))) })
    return () => { active = false }
  }, [api, dataset.id, page, search, status, sort, revision, t])
  const working = result?.items.some(doc => doc.display_status === 'queuing' || doc.display_status === 'indexing')
  useEffect(() => {
    if (!working) return
    const timer = setTimeout(() => { setRevision(value => value + 1) }, 2500)
    return () => { clearTimeout(timer) }
  }, [working, result])
  const run = useCallback(async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await operation(); if (alive.current) { setRenaming(null); setSettings(null); setRevision(value => value + 1) } }
    catch (failure) { if (alive.current) setError(message(failure, t('unavailable'))) }
    finally { if (alive.current) setBusy(false) }
  }, [t])
  const batch = (action: BatchAction, ids = selected) => {
    if (action === 'delete' && !window.confirm(t('deleteDocuments'))) return
    void run(async () => { await api.batch(ids, action); setSelected([]) })
  }
  const sortBy = (column: string) => { setSort(current => current === `-${column}` ? column : `-${column}`) }
  const arrow = (column: string) => sort === `-${column}` ? ' ↓' : sort === column ? ' ↑' : ''
  return <>
    <form className={css.toolbar} onSubmit={(event) => { event.preventDefault(); setSearch(query); setPage(1) }}>
      <input aria-label={t('search')} placeholder={t('search')} value={query} maxLength={120} onChange={(event) => { setQuery(event.target.value) }} />
      <select aria-label={t('status')} value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
        <option value="">{t('allStatus')}</option>{STATUSES.map(item => <option key={item} value={item}>{t(item)}</option>)}
      </select>
      <button>{t('search')}</button>
      {editable && <button type="button" className={css.primary} onClick={addFiles}>{t('addFiles')}</button>}
    </form>
    {error && <p role="alert" className={css.error}>{error}</p>}
    {selected.length > 0 && editable && <div className={css.batchBar} role="toolbar">
      <span>{selected.length} {t('selected')}</span>
      {(['enable', 'disable', 'archive', 'unarchive', 'retry'] as const).map(action => <button key={action} disabled={busy} onClick={() => { batch(action) }}>{t(action)}</button>)}
      <button className={css.danger} disabled={busy} onClick={() => { batch('delete') }}>{t('remove')}</button>
    </div>}
    {!result ? <div className={css.empty} role="status">{t('loading')}</div> : result.total === 0 ? <div className={css.empty}>
      <h2>{search || status ? t('noResults') : t('noDocuments')}</h2>{!search && !status && <p>{t('noDocumentsHint')}</p>}
    </div> : <div className={css.tableWrap}><table>
      <thead><tr>
        {editable && <th><input type="checkbox" aria-label={t('selected')} checked={result.items.length > 0 && selected.length === result.items.length}
          onChange={(event) => { setSelected(event.target.checked ? result.items.map(doc => doc.id) : []) }} /></th>}
        <th>#</th><th><button className={css.sort} onClick={() => { sortBy('name') }}>{t('name')}{arrow('name')}</button></th>
        <th>{t('chunkModeColumn')}</th><th><button className={css.sort} onClick={() => { sortBy('word_count') }}>{t('words')}{arrow('word_count')}</button></th>
        <th><button className={css.sort} onClick={() => { sortBy('hit_count') }}>{t('hits')}{arrow('hit_count')}</button></th>
        <th><button className={css.sort} onClick={() => { sortBy('created_at') }}>{t('uploaded')}{arrow('created_at')}</button></th>
        <th>{t('status')}</th>{editable && <th>{t('actions')}</th>}
      </tr></thead>
      <tbody>{result.items.map((doc, index) => <tr key={doc.id}>
        {editable && <td><input type="checkbox" aria-label={doc.name} checked={selected.includes(doc.id)}
          onChange={(event) => {
            setSelected(list => event.target.checked ? [...list, doc.id] : list.filter(id => id !== doc.id))
          }} /></td>}
        <td>{(page - 1) * 20 + index + 1}</td>
        <td>
          <button className={css.document} onClick={() => { open(doc.id) }}>▤ {doc.name}</button>
          {doc.error_code && <small className={css.error}>{doc.error_code}</small>}
        </td>
        <td>{t(MODE_LABEL[doc.chunk_settings.mode ?? 'semantic'] ?? 'semantic')}</td>
        <td>{doc.word_count}</td><td>{doc.hit_count ?? 0}</td><td>{new Date(doc.created_at).toLocaleString()}</td>
        <td><StatusTag status={doc.display_status} t={t} /></td>
        {editable && <td className={css.actions}>
          {['available', 'disabled'].includes(doc.display_status) && <label className={css.switch}><input type="checkbox" role="switch" aria-label={`${t('enabled')} ${doc.name}`}
            checked={doc.enabled} disabled={busy} onChange={(event) => { batch(event.target.checked ? 'enable' : 'disable', [doc.id]) }} /></label>}
          <Menu portal autoFocus align="end" open={menuDocument === doc.id} onClose={() => { setMenuDocument(null) }}
            anchor={<button type="button" className={css.menuTrigger} aria-label={`${t('actions')} ${doc.name}`}
              aria-haspopup="menu" aria-expanded={menuDocument === doc.id}
              onClick={() => { setMenuDocument(current => current === doc.id ? null : doc.id) }}>⋯</button>}>
            <MenuItemButton disabled={busy} onSelect={() => { setMenuDocument(null); setRenaming({ doc, name: doc.name }) }}>{t('rename')}</MenuItemButton>
            {!doc.archived_at && !['queuing', 'indexing', 'paused'].includes(doc.display_status) && <MenuItemButton disabled={busy} onSelect={() => {
              setMenuDocument(null)
              setSettings({
                doc,
                settings: { ...dataset.chunk_settings, ...doc.chunk_settings },
                processing: { ...dataset.processing, ...doc.processing },
              })
            }}>{t('reprocess')}</MenuItemButton>}
            {['queuing', 'indexing'].includes(doc.display_status) && <MenuItemButton disabled={busy} onSelect={() => { setMenuDocument(null); void run(() => api.pause(doc.id, doc.revision, true)) }}>{t('pause')}</MenuItemButton>}
            {doc.display_status === 'paused' && <MenuItemButton disabled={busy} onSelect={() => { setMenuDocument(null); void run(() => api.pause(doc.id, doc.revision, false)) }}>{t('resume')}</MenuItemButton>}
            {doc.display_status === 'error' && <MenuItemButton disabled={busy} onSelect={() => { setMenuDocument(null); batch('retry', [doc.id]) }}>{t('retry')}</MenuItemButton>}
            <MenuItemButton disabled={busy} onSelect={() => { setMenuDocument(null); batch(doc.archived_at ? 'unarchive' : 'archive', [doc.id]) }}>{t(doc.archived_at ? 'unarchive' : 'archive')}</MenuItemButton>
            <MenuItemButton danger disabled={busy} onSelect={() => { setMenuDocument(null); batch('delete', [doc.id]) }}>{t('remove')}</MenuItemButton>
          </Menu>
        </td>}
      </tr>)}</tbody>
    </table></div>}
    {result && <Pager page={page} total={result.total} setPage={setPage} t={t} />}
    <Modal open={renaming !== null} title={t('rename')} closeLabel={t('close')} onClose={() => { if (!busy) setRenaming(null) }} className={css.modal as string}>
      {renaming && <div className={css.form}>
        <label>{t('name')}<input maxLength={180} value={renaming.name} onChange={(event) => { setRenaming({ ...renaming, name: event.target.value }) }} /></label>
        <div className={css.actions}><button onClick={() => { setRenaming(null) }}>{t('cancel')}</button>
          <button className={css.primary} disabled={busy || !renaming.name.trim()} onClick={() => { void run(() => api.updateDocument(renaming.doc.id, renaming.doc.revision, { name: renaming.name.trim() })) }}>{t('save')}</button></div>
      </div>}
    </Modal>
    <Modal open={settings !== null} title={t('reprocess')} closeLabel={t('close')} onClose={() => { if (!busy) setSettings(null) }} className={css.modal as string}>
      {settings && <div className={css.form}>
        <ChunkForm semanticBodyLimit={config.semantic_body_limit} settings={settings.settings} processing={settings.processing}
          captionModels={config.caption_models} set={(value) => { setSettings({ ...settings, settings: value }) }}
          setProcessing={(value) => { setSettings({ ...settings, processing: value }) }} t={t} disabled={busy} />
        <div className={css.actions}><button onClick={() => { setSettings(null) }}>{t('cancel')}</button>
          <button className={css.primary} disabled={busy || chunkProblem(settings.settings, config.semantic_body_limit)
            || processingProblem(settings.processing)}
          onClick={() => { void run(() => api.reprocess(settings.doc.id, settings.doc.revision, settings.processing, settings.settings)) }}>{t('saveProcess')}</button></div>
      </div>}
    </Modal>
  </>
}

const OPERATORS: Record<MetadataField['type'], string[]> = {
  string: ['is', 'is not', 'contains', 'not contains', 'start with', 'end with', 'empty', 'not empty'],
  number: ['=', '≠', '>', '<', '≥', '≤', 'empty', 'not empty'],
  time: ['before', 'after', 'empty', 'not empty'],
}

/**
 * Metadata filter conditions over a dataset's fields.
 * @param props - fields, conditions, logic and setters.
 * @returns the editor.
 */
function Conditions({ fields, conditions, logic, set, setLogic, t }: {
  fields: { name: string; type: MetadataField['type'] }[]
  conditions: Condition[]
  logic: 'and' | 'or'
  set: (conditions: Condition[]) => void
  setLogic: (logic: 'and' | 'or') => void
  t: Translate
}) {
  const type = (name: string) => fields.find(field => field.name === name)?.type ?? 'string'
  return <div className={css.stack}>
    {conditions.length > 1 && <select aria-label={t('filterMode')} value={logic} onChange={(event) => { setLogic(event.target.value === 'or' ? 'or' : 'and') }}>
      <option value="and">{t('matchAll')}</option><option value="or">{t('matchAny')}</option></select>}
    {conditions.map((condition, index) => <div key={index} className={css.inline}>
      <select aria-label={t('fieldName')} value={condition.name} onChange={(event) => {
        const next = [...conditions]; next[index] = { name: event.target.value, comparison_operator: OPERATORS[type(event.target.value)][0] ?? 'is', value: '' }; set(next)
      }}>{fields.map(field => <option key={field.name} value={field.name}>{field.name}</option>)}</select>
      <select aria-label={t('fieldType')} value={condition.comparison_operator} onChange={(event) => {
        const next = [...conditions]; next[index] = { ...condition, comparison_operator: event.target.value }; set(next)
      }}>{OPERATORS[type(condition.name)].map(op => <option key={op} value={op}>{op}</option>)}</select>
      {!condition.comparison_operator.includes('empty') && <input aria-label={t('content')} type={type(condition.name) === 'number' ? 'number' : type(condition.name) === 'time' ? 'date' : 'text'}
        value={type(condition.name) === 'time' && typeof condition.value === 'number' ? new Date(condition.value * 1000).toISOString().slice(0, 10) : String(condition.value ?? '')}
        onChange={(event) => {
          const raw = event.target.value
          const next = [...conditions]
          next[index] = { ...condition, value: type(condition.name) === 'time' ? Math.floor(new Date(raw).getTime() / 1000) : type(condition.name) === 'number' ? Number(raw) : raw }
          set(next)
        }} />}
      <button aria-label={t('remove')} onClick={() => { set(conditions.filter((_, other) => other !== index)) }}>×</button>
    </div>)}
    <button disabled={fields.length === 0} onClick={() => {
      const first = fields[0]
      if (first) set([...conditions, { name: first.name, comparison_operator: OPERATORS[first.type][0] ?? 'is', value: '' }])
    }}>{t('addCondition')}</button>
  </div>
}

function HitTesting({ api, config, dataset, t, open, image }: Props) {
  const [scope, setScope] = useState<'auto' | 'original' | 'wiki'>('auto')
  const [query, setQuery] = useState('')
  const [settings, setSettings] = useState<RetrievalSettings>(dataset.retrieval_settings)
  const [editing, setEditing] = useState(false)
  const [mode, setMode] = useState<'disabled' | 'manual' | 'automatic'>('disabled')
  const [conditions, setConditions] = useState<Condition[]>([])
  const [logic, setLogic] = useState<'and' | 'or'>('and')
  const [hits, setHits] = useState<RetrievalHit[] | null>(null)
  const [records, setRecords] = useState<Page<QueryRecord> | null>(null)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [historyError, setHistoryError] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const fields = [...dataset.metadata ?? [], ...dataset.built_in_field_enabled ? config.built_in_fields : []]
    .map(field => ({ name: field.name, type: field.type as MetadataField['type'] }))
  useEffect(() => {
    let active = true
    setHistoryError('')
    setRecords(null)
    void api.queries(dataset.id, page).then(value => {
      if (active) setRecords(value)
    }, failure => { if (active) setHistoryError(message(failure, t('unavailable'))) })
    return () => { active = false }
  }, [api, dataset.id, page, revision, t])
  const test = async () => {
    const text = query.trim()
    if (busy || !text || text.length > 2000) return
    setBusy(true); setError(''); setHits(null); setSubmitted(text)
    const started = performance.now()
    try {
      const rows = await api.search(text, {
        ...scope === 'auto' ? {} : { scope },
        collection_ids: [dataset.id], retrieval_settings: settings, source: 'hit_testing', metadata_filtering_mode: mode,
        ...mode === 'manual' ? { metadata_filtering_conditions: { logical_operator: logic, conditions } } : {},
      })
      setElapsed(Math.round(performance.now() - started))
      setHits(rows)
      setPage(1)
      setRevision(value => value + 1)
    } catch (failure) { setError(message(failure, t('unavailable'))) }
    finally { setBusy(false) }
  }
  const method = { semantic_search:'semanticSearch', hybrid_search:'hybrid', full_text_search:'fullText', keyword_search:'keywordSearch' } as const
  return <div className={css.recall}>
    <div className={css.hitLayout}>
      <section className={css.hitForm} aria-label={t('hitTitle')}>
        <header className={css.hitHead}>
          <h3><ScanSearch size={18}/>{t('sourceText')}</h3>
          <select aria-label={t('searchScope')} value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
            <option value="auto">{t('wikiAuto')}</option><option value="original">{t('wikiOriginal')}</option><option value="wiki">{t('wikiOnly')}</option>
          </select>
        </header>
        <div className={css.queryBox}>
          <textarea ref={editor} aria-label={t('sourceText')} rows={5} maxLength={2000} value={query} placeholder={t('queryPlaceholder')}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void test()
              }
            }} />
          <div><small>{t('shortcut')}</small><small>{query.length} / 2000</small></div>
        </div>
        <div className={css.hitActions}>
          <button className={css.method} aria-expanded={editing} onClick={() => setEditing(!editing)}>
            <SlidersHorizontal size={15}/>{t(method[settings.search_method])} · {t('topK')} {settings.top_k}<ChevronDown size={14}/></button>
          <button className={css.primary} disabled={busy || !query.trim()} onClick={() => void test()}>
            <Search size={15}/>{busy ? t('searchingHits') : t('test')}
          </button>
        </div>
      </section>
      <section className={css.hitResults} aria-busy={busy} aria-live="polite" aria-label={t('hitResults')}>
        <header className={css.hitHead}><h3>{t('hitResults')}{hits && <span>{hits.length}</span>}</h3>
          {hits && <small>{elapsed} ms</small>}
        </header>
        {submitted && <div className={css.testedQuery} title={submitted}>{submitted}</div>}
        {busy ? <div className={css.hitEmpty}><ScanSearch size={24}/>{t('searchingHits')}</div>
          : error ? <p role="alert" className={css.error}>{error}</p>
          : !hits?.length ? <div className={css.hitEmpty}><FileSearch size={30} strokeWidth={1.55}/>
            <strong>{hits ? t('zeroResults') : t('awaitQuery')}</strong>
            <span>{hits ? t('noHits') : t('hitHint')}</span></div>
          : <div className={css.hitList}>{hits.map((hit, index) => <article key={hit.id} className={css.hitItem}>
              <header className={css.hitHead}>
                <button title={hit.name} onClick={() => open(hit.document_id)}><FileText size={15}/><span>{hit.name}</span></button>
                <span className={css.score}>{t('score')} {hit.score.toFixed(3)}</span>
              </header>
              <small>{t('rank')} {index + 1}{hit.metadata?.segment_position != null && <> · {t('segmentNumber')} {hit.metadata.segment_position}</>}</small>
              <KnowledgeMarkdown content={hit.content} image={image} t={t}/>
            </article>)}</div>}
      </section>
    </div>
    {editing && <div className={css.panel}><strong>{t('overrideSettings')}</strong>
      <RetrievalForm settings={settings} set={setSettings} config={config} economy={dataset.indexing_technique === 'economy'} t={t} />
      <label className={css.field}>{t('filterMode')}
        <select value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="disabled">{t('filterDisabled')}</option><option value="manual">{t('filterManual')}</option><option value="automatic">{t('filterAutomatic')}</option>
        </select></label>
      {mode === 'automatic' && <small className={css.muted}>{t('filterAutomaticHint')}</small>}
      {mode === 'manual' && <Conditions fields={fields} conditions={conditions} logic={logic} set={setConditions} setLogic={setLogic} t={t} />}
    </div>}
    <section className={css.history}>
      <header className={css.hitHead}><h3><History size={17}/>{t('records')}{records && <span>{records.total}</span>}</h3>
        <button aria-label={t('refresh')} title={t('refresh')} onClick={() => setRevision(value => value + 1)}><RefreshCw size={15}/></button>
      </header>
      {historyError ? <p role="alert">{historyError}</p> : !records ? <p>{t('loading')}</p>
        : !records.items.length ? <p>{t('noRecords')}</p> : <>
          <div className={css.queryTable}>
            <div className={css.queryLabels}><span>{t('queryContent')}</span><span>{t('source')}</span><span>{t('hitCount')}</span><span>{t('time')}</span></div>
            {records.items.map(record => {
              const when = new Date(record.created_at)
              const date = [when.getFullYear(), when.getMonth()+1, when.getDate()].map(value => String(value).padStart(2, '0')).join('-')
              return <button key={record.id} disabled={busy} className={css.queryRow} title={record.query}
                onClick={() => { setQuery(record.query); editor.current?.focus(); editor.current?.scrollIntoView({block:'nearest'}) }}>
                <span>{record.query}</span><span>{t(SOURCE_LABEL[record.source] ?? 'sourceApi')}</span>
                <span>{record.result_count}</span><time dateTime={record.created_at}>{date} {when.toTimeString().slice(0,8)}</time>
              </button>
            })}
          </div>
          <Pager page={page} total={records.total} setPage={setPage} t={t} />
        </>}
    </section>
  </div>
}

function Metadata({ api, dataset, editable, t, changed, config }: Props) {
  const [fields, setFields] = useState<MetadataField[]>(dataset.metadata ?? [])
  const [builtIn, setBuiltIn] = useState(dataset.built_in_field_enabled)
  const [draft, setDraft] = useState<{ id: string | null; name: string; type: MetadataField['type'] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reload = async () => {
    const value = await api.metadata(dataset.id)
    setFields(value.fields); setBuiltIn(value.built_in_field_enabled)
    changed(await api.dataset(dataset.id))
  }
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await operation(); setDraft(null); await reload() }
    catch (failure) { setError(message(failure, t('unavailable'))) }
    finally { setBusy(false) }
  }
  const typeLabel = (type: MetadataField['type']) => t(type === 'string' ? 'typeString' : type === 'number' ? 'typeNumber' : 'typeTime')
  return <div className={css.stack}>
    <p className={css.muted}>{t('metadataHint')}</p>
    {error && <p role="alert" className={css.error}>{error}</p>}
    <div className={css.panel}>
      <label className={css.inline}><input type="checkbox" role="switch" checked={builtIn} disabled={!editable || busy}
        onChange={(event) => { void run(() => api.updateDataset(dataset.id, dataset.revision, { built_in_field_enabled: event.target.checked })) }} /><strong>{t('builtIn')}</strong></label>
      <small className={css.muted}>{t('builtInHint')}</small>
      <ul className={css.fieldList}>{config.built_in_fields.map(field => <li key={field.name}><code>{field.name}</code><span>{typeLabel(field.type as MetadataField['type'])}</span></li>)}</ul>
    </div>
    <ul className={css.fieldList}>{fields.map(field => <li key={field.id}>
      <code>{field.name}</code><span>{typeLabel(field.type)}</span><small>{field.count ?? 0} {t('usedBy')}</small>
      {editable && <span className={css.actions}>
        <button disabled={busy} onClick={() => { setDraft({ id: field.id, name: field.name, type: field.type }) }}>{t('rename')}</button>
        <button className={css.danger} disabled={busy} onClick={() => { if (window.confirm(`${t('remove')} ${field.name}?`)) void run(() => api.deleteField(field.id)) }}>{t('remove')}</button>
      </span>}
    </li>)}</ul>
    {editable && <button className={css.primary} onClick={() => { setDraft({ id: null, name: '', type: 'string' }) }}>{t('addField')}</button>}
    <Modal open={draft !== null} title={draft?.id ? t('rename') : t('addField')} closeLabel={t('close')} onClose={() => { if (!busy) setDraft(null) }} className={css.modal as string}>
      {draft && <div className={css.form}>
        <label>{t('fieldName')}<input value={draft.name} maxLength={60} onChange={(event) => { setDraft({ ...draft, name: event.target.value }) }} />
          <small className={css.muted}>{t('fieldNameHint')}</small></label>
        {!draft.id && <label>{t('fieldType')}<select value={draft.type} onChange={(event) => { setDraft({ ...draft, type: event.target.value as MetadataField['type'] }) }}>
          <option value="string">{t('typeString')}</option><option value="number">{t('typeNumber')}</option><option value="time">{t('typeTime')}</option></select></label>}
        <div className={css.actions}><button onClick={() => { setDraft(null) }}>{t('cancel')}</button>
          <button className={css.primary} disabled={busy || !/^[a-z][a-z0-9_]{0,59}$/.test(draft.name)}
            onClick={() => { void run(() => draft.id ? api.renameField(draft.id, draft.name) : api.addField(dataset.id, draft.name, draft.type)) }}>{t('save')}</button></div>
      </div>}
    </Modal>
  </div>
}

function Settings({ api, config, dataset, t, changed }: Props) {
  const [form, setForm] = useState({ name: dataset.name, description: dataset.description, icon: dataset.icon })
  const [retrieval, setRetrieval] = useState<RetrievalSettings>(dataset.retrieval_settings)
  const [chunk, setChunk] = useState<ChunkSettings>(dataset.chunk_settings)
  const [processing, setProcessing] = useState<Processing>(dataset.processing)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const economy = dataset.indexing_technique === 'economy'
  const run = async (operation: () => Promise<Dataset | null>, done = t('settingsSaved')) => {
    setBusy(true); setError(''); setNotice('')
    try { const value = await operation(); changed(value); if (done) setNotice(done) }
    catch (failure) { setError(message(failure, t('unavailable'))) }
    finally { setBusy(false) }
  }
  const share = dataset.share_state
  const shareLabel: Record<Dataset['share_state'], KnowledgeKey> = {
    private: 'sharePrivate', pending: 'sharePending', published: 'sharePublished', rejected: 'shareRejected', withdrawn: 'shareWithdrawn' }
  return <div className={css.settings}>
    {notice && <p role="status" className={css.notice}>{notice}</p>}
    {error && <p role="alert" className={css.error}>{error}</p>}
    <section className={css.panel}>
      <div className={css.row}>
        <label className={css.field}>{t('icon')}<input maxLength={4} value={form.icon} placeholder="📚" onChange={(event) => { setForm({ ...form, icon: event.target.value }) }} /></label>
        <label className={css.field}>{t('name')}<input maxLength={120} value={form.name} onChange={(event) => { setForm({ ...form, name: event.target.value }) }} /></label>
      </div>
      <label className={css.field}>{t('description')}<textarea rows={3} maxLength={2000} value={form.description} onChange={(event) => { setForm({ ...form, description: event.target.value }) }} /></label>
      <h3>{t('indexMethod')}</h3>
      <p>{t(economy ? 'economy' : 'highQuality')} · <small className={css.muted}>{t(economy ? 'economyHint' : 'highQualityHint')}</small></p>
      {economy && <button disabled={busy} onClick={() => {
        if (window.confirm(t('upgradeHint'))) void run(() => api.updateDataset(dataset.id, dataset.revision, { indexing_technique: 'high_quality' }))
      }}>{t('highQuality')}</button>}
      {!economy && <div className={css.inline}><span>{t('embeddingModel')}: <strong>{dataset.embedding_model}</strong></span>
      </div>}
      <h3>{t('retrieval')}</h3>
      <RetrievalForm settings={retrieval} set={setRetrieval} config={config} economy={economy} t={t} disabled={busy} />
      <h3>{t('defaults')}</h3>
      <ChunkForm semanticBodyLimit={config.semantic_body_limit} settings={chunk} processing={processing}
        captionModels={config.caption_models} set={setChunk}
        setProcessing={setProcessing} t={t} disabled={busy} />
      <div className={css.actions}><button className={css.primary}
        disabled={busy || !form.name.trim() || (chunkProblem(chunk, config.semantic_body_limit) || processingProblem(processing))}
        onClick={() => {
          void run(() => api.updateDataset(dataset.id, dataset.revision, {
            name: form.name.trim(), description: form.description, icon: form.icon,
            retrieval_settings: retrieval, chunk_settings: chunk, processing,
            // The rerank model chosen in the retrieval setting is also the dataset's default.
            ...retrieval.reranking_model.reranking_model_name ? { rerank_model: retrieval.reranking_model.reranking_model_name } : {} }))
        }}>{busy ? t('saving') : t('save')}</button></div>
    </section>
    <section className={css.panel}>
      <h3>{t('sharing')}</h3>
      <p>{t(shareLabel[share])}{dataset.review_reason && share === 'rejected' && ` · ${dataset.review_reason}`}</p>
      <div className={css.actions}>
        {['private', 'rejected', 'withdrawn'].includes(share) && <button disabled={busy}
          onClick={() => { void run(async () => { await api.share(dataset.id, dataset.revision, true); return api.dataset(dataset.id) }) }}>{t('shareSubmit')}</button>}
        {['pending', 'published'].includes(share) && <button disabled={busy}
          onClick={() => { void run(async () => { await api.share(dataset.id, dataset.revision, false); return api.dataset(dataset.id) }) }}>{t('shareWithdraw')}</button>}
      </div>
    </section>
    <section className={css.panel}>
      <h3 className={css.error}>{t('danger')}</h3>
      <button className={css.danger} onClick={() => { setDeleting('') }}>{t('deleteDataset')}</button>
    </section>
    <Modal open={deleting !== null} title={t('deleteDataset')} closeLabel={t('close')} onClose={() => { if (!busy) setDeleting(null) }} className={css.modal as string}>
      {deleting !== null && <div className={css.form}>
        <p>{t('deleteDatasetHint')}</p>
        <label>{dataset.name}<input value={deleting} onChange={(event) => { setDeleting(event.target.value) }} /></label>
        <div className={css.actions}><button onClick={() => { setDeleting(null) }}>{t('cancel')}</button>
          <button className={css.danger} disabled={busy || deleting !== dataset.name} onClick={() => {
            void run(async () => { await api.deleteDataset(dataset.id, dataset.revision, deleting); return null })
          }}>{t('confirm')}</button></div>
      </div>}
    </Modal>
  </div>
}
