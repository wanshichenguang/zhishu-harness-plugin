import { Chat, useChat, outputText, chatZh, chatEn } from './chat.jsx'
import { useEffect, useState } from 'react'
import { Play, Square, Search, RefreshCw, ArrowLeft, ExternalLink, ChevronRight, ChevronLeft, BookOpen, Plug, Wrench, TextQuote, Workflow, Check, X, Send, SkipForward } from 'lucide-react'
import { MarkdownText } from './controls.jsx'
import { LocalWorkflows, MarketInstall, AppIcon, RunLogs, Installed } from './studio.jsx'

export const businessZh = { ...chatZh,
  logs:'运行日志', logIn:'输入', logOut:'输出', manage:'管理已安装',
  usage: '使用记录', tokens: '输入 / 输出', cost: '实际费用', time: '时间', modelName: '模型', state: '状态',
  leaveRun: '任务仍在平台运行，离开会关闭当前进度页。确定离开？',
  gallery: '应用广场', market: '资源市场', plan: '方案起草', mine: '已托管工作流', search: '搜索',
  empty: '暂无符合条件的项目', run: '运行', cancel: '停止', back: '返回', open: '打开 Chatbot',
  loadingData: '正在读取…', offline: '请先在「平台账号」登录智枢。', previous: '上一页', next: '下一页',
  skill: '技能', mcp: 'MCP', tool: '工具', promptType: '提示词', download: '使用人数',
  queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已停止',
  needsChat: '请在 Chatbot 中上传文件。', again: '新对话', version: '版本',
  reviewCommand: 'Agent 请求执行以下命令', allowOnce: '允许一次', denyOnce: '拒绝', answerNow: '提交回答', skipQuestion: '跳过', enterAnswer: '输入回答',
}
export const businessEn = { ...chatEn,
  logs:'Run logs', logIn:'Input', logOut:'Output', manage:'Manage installed',
  usage: 'Usage', tokens: 'Input / output', cost: 'Cost', time: 'Time', modelName: 'Model', state: 'Status',
  leaveRun: 'The run will continue on the platform. Leave this progress view?',
  gallery: 'Apps', market: 'Marketplace', plan: 'Design', mine: 'Hosted workflows', search: 'Search',
  empty: 'No matching items', run: 'Run', cancel: 'Stop', back: 'Back', open: 'Open Chatbot',
  loadingData: 'Loading…', offline: 'Sign in to Zhishu under Platform account.', previous: 'Previous', next: 'Next',
  skill: 'Skills', mcp: 'MCP', tool: 'Tools', promptType: 'Prompts', download: 'Users',
  queued: 'Queued', running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Stopped',
  needsChat: 'Open Chatbot to upload files.', again: 'New chat', version: 'Version',
  reviewCommand: 'Agent requests permission to run', allowOnce: 'Allow once', denyOnce: 'Deny', answerNow: 'Submit answer', skipQuestion: 'Skip', enterAnswer: 'Answer',
}

export async function call(method, path, body, signal) {
  const response = await fetch('/api/zhishu/platform', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, path, body }), signal, redirect: 'error',
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw Object.assign(new Error(data.message || 'HTTP ' + response.status), { status: response.status })
  }
  return response.json()
}

export const knowledgeProps = {
  call,
  image: id => call('GET', '/knowledge/assets/' + id),
  account: async () => {
    const result = await fetch('/api/zhishu/account', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status' }) })
    if (!result.ok) throw new Error('HTTP ' + result.status)
    return result.json()
  },
  subscribeAccount: listener => {
    window.addEventListener('zhishu:account', listener)
    return () => window.removeEventListener('zhishu:account', listener)
  },
}

function useData(path, refresh) {
  const [state, set] = useState({})
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    call('GET', path, null, signal).then(data => {
      if (!signal.aborted) set({ path, refresh, data })
    }).catch(error => { if (!signal.aborted) set({ path, refresh, error }) })
    return () => controller.abort()
  }, [path, refresh])
  return state.path === path && state.refresh === refresh ? state : {}
}

export function Usage({ t }) {
  const [page, flip] = useState(1)
  const [revision, refresh] = useState(0)
  const { data, error } = useData('/model-requests?page=' + page, revision)
  return <section className="zs-page zs-usage">
    <div className="zs-row"><h2>{t('usage')}</h2>
      <button title={t('retry')} onClick={() => refresh(n => n + 1)}><RefreshCw size={14}/></button>
      <button disabled={!data || page === 1} title={t('previous')} onClick={() => flip(page-1)}><ChevronLeft size={14}/></button>
      <span>{page}</span>
      <button disabled={!data || page * 20 >= data.total} title={t('next')} onClick={() => flip(page+1)}><ChevronRight size={14}/></button>
    </div>
    {error ? <p role="alert">{t('error')}</p> : !data ? t('loadingData') : !data.items.length ? t('none') :
      <div style={{overflowX:'auto'}}><table>
        <thead><tr>{['time','modelName','state','tokens','cost'].map(key => <th key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{data.items.map(row => <tr key={row.id}>
          <td>{new Date(row.created_at).toLocaleString()}</td><td>{row.model_id}</td>
          <td>{['succeeded','failed','running','cancelled'].includes(row.state) ? t(row.state) : row.state}</td>
          <td data-label={t('tokens')}>{row.input_tokens ?? '-'} / {row.output_tokens ?? '-'}</td><td>{row.actual_cny == null ? '-' : '¥' + row.actual_cny}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>
}

function Question({ item, busy, respond, t }) {
  const [answer, edit] = useState('')
  const submit = value => respond('questions/' + item.question_id, { answer: value })
  return <form className="zs-fields zs-interaction" onSubmit={e => { e.preventDefault(); if (answer.trim()) submit(answer.trim()) }}>
    <label htmlFor={item.question_id}>{item.question}</label>
    {item.options?.length > 0 && <div className="zs-row">{item.options.map((text, i) =>
      <button type="button" key={i} disabled={busy} aria-pressed={answer === text} onClick={() => edit(text)}>{text}</button>)}</div>}
    <textarea id={item.question_id} value={answer} onChange={e => edit(e.target.value)} maxLength={16000} rows={3}
      disabled={busy} placeholder={t('enterAnswer')}/>
    <div className="zs-row">
      <button disabled={busy || !answer.trim()} className="zs-primary"><Send size={14}/>{t('answerNow')}</button>
      <button type="button" disabled={busy} onClick={() => submit(null)}><SkipForward size={14}/>{t('skipQuestion')}</button>
    </div>
  </form>
}

function Run({ app, t, setRunning, back }) {
  const conversations = '/workflow-apps/' + app.id + '/conversations'
  const [history, showHistory] = useState(false)
  const [offset, setOffset] = useState(0)
  const {data: threads, error: historyError} = useData(history ? conversations + '?offset=' + offset : null, offset)
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, refresh] = useState(0)
  const url = '/workflow-apps/' + app.id + '/runs'
  const active = ['queued','running'].includes(run?.state)
  useEffect(() => {
    setRunning(active || busy)
    return () => setRunning(false)
  }, [active, busy, setRunning])
  const fields = app.inputs ?? []
  const unsupported = fields.some(field => ['file','file-list'].includes(field.type))
  useEffect(() => {
    if (!active || busy) return
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      call('GET', url + '/' + run.id, null, ctrl.signal).then(value => {
        if (!ctrl.signal.aborted) { setRun(value); setError('') }
      })
        .catch(e => { if (!ctrl.signal.aborted) setError(e.message) })
    }, 1000)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [active, busy, run, retry, url])
  const chat = useChat()
  const query = fields.find(field=>field.variable==='sys.query')
  useEffect(() => {
    if (!run?.conversation_id || active || run.steps || run.activity) return
    const ctrl = new AbortController()
    call('GET', conversations + '/' + run.conversation_id, null, ctrl.signal).then(data => {
      const match = data.items.find(item => item.id === run.id)
      if (!ctrl.signal.aborted && match) setRun(last => last?.id === match.id ? match : last)
    }).catch(() => { if (!ctrl.signal.aborted) setError(t('traceUnavailable')) })
    return () => ctrl.abort()
  }, [run?.id, run?.conversation_id, active, conversations])
  async function restore(id) {
    setBusy(true); setError('')
    try {
      const {items} = await call('GET', conversations + '/' + id)
      if (!items.length) return
      chat.restore(items.map(row => ({...row, query:row.inputs?.['sys.query'] ?? row.inputs?.query, text:outputText(row.outputs)})))
      setRun(items.at(-1)); showHistory(false)
    } catch(e) { setError(e.message) }
    finally { setBusy(false) }
  }
  const current = {steps:run?.steps, activity:run?.activity,state:run?.state, text:outputText(run?.outputs), error:run?.error,
    waiting:(run?.questions?.length || 0)+(run?.approvals?.length || 0)}
  async function submit(inputs, files) {
    if (busy || active) return
    setBusy(true); setError('')
    try {
      const result = await call('POST', url, { request_key:crypto.randomUUID(), inputs, files,
        ...(run?.can_continue ? { previous_run_id:run.id } : {}) })
      chat.begin(inputs['sys.query'], current)
      setRun(result)
    } catch(e) { setError(e.message) }
    finally { setBusy(false) }
  }
  async function respond(path, body) {
    setBusy(true); setError('')
    const current = url + '/' + run.id
    try {
      try { await call('POST', current + '/' + path, body) }
      catch (error) { if (error.status !== 409) throw error }
      setRun(old => ({ ...old, approvals: [], questions: [] }))
      setRun(await call('GET', current))
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  return <section className="zs-hosted">
    <header>
      <button type="button" title={t('back')} aria-label={t('back')} onClick={back}><ArrowLeft size={16}/></button>
      <AppIcon value={app.icon} size={32}/><h2>{app.name}</h2>
      <button disabled={active || busy} aria-expanded={history} onClick={() => { setOffset(0);showHistory(!history) }}>{t('history')}</button>
      {/^https?:\/\//.test(app.web_url) && <a href={app.web_url} target="_blank" rel="noopener noreferrer" title={t('open')}>
        <ExternalLink size={15}/><span>{t('open')}</span></a>}
    </header>
    {history && <div className="zs-history">
      {historyError ? historyError.message : !threads ? t('loadingData') : !threads.items.length ? t('noChats') :
        threads.items.map(row => <button disabled={busy} key={row.id} onClick={() => restore(row.id)}>{row.title || t('again')}<small>{new Date(row.updated_at).toLocaleString()}</small></button>)}
      {offset > 0 && <button onClick={() => setOffset(offset - 50)}>{t('previous')}</button>}
      {threads?.more && <button onClick={() => setOffset(offset + 50)}>{t('moreChats')}</button>}
    </div>}
    {unsupported ? <p>{t('needsChat')}</p> : <Chat chat={chat} t={t} fields={fields.filter(field=>field!==query)}
      policy={app.chat_images} maxLength={query?.max_length} active={active} busy={busy || (active && run.cancel_requested)}
      send={submit} current={current} reset={()=>{setRun(null);setError('')}}
      intro={<div className="zs-welcome"><AppIcon value={app.icon} size={56}/><strong>{app.name}</strong>
        {app.description && <p>{app.description}</p>}</div>}
      error={error && <div role="alert">{error} {active && <button onClick={()=>{setError('');refresh(retry+1)}}>{t('retry')}</button>}</div>}
      stop={()=>respond('cancel',{})}>
    {active && !run.cancel_requested && run.approvals?.map(item => <section key={item.approval_id} className="zs-interaction">
      <strong>{t('reviewCommand')}</strong><pre>{item.command}</pre>
      <div className="zs-row">
        <button disabled={busy} onClick={() => respond('approvals/' + item.approval_id, { allowed:false })}><X size={14}/>{t('denyOnce')}</button>
        <button disabled={busy} onClick={() => respond('approvals/' + item.approval_id, { allowed:true })}><Check size={14}/>{t('allowOnce')}</button>
      </div>
    </section>)}
    {active && !run.cancel_requested && run.questions?.map(item =>
      <Question key={item.question_id} item={item} busy={busy} respond={respond} t={t}/>)}
    </Chat>}
  </section>
}

const categories = { skill:BookOpen, mcp:Plug, tool:Wrench, prompt:TextQuote, workflow:Workflow }

export function Business({ tab, t, running, setRunning, editorT }) {
  const [editing, setEditing] = useState(false)
  const market = tab === 'market'
  const [kind, choose] = useState('skill')
  const Category = categories[kind]
  const [query, search] = useState('')
  const [filter, filterBy] = useState('')
  const [page, go] = useState(1)
  const [selected, select] = useState(null)
  const [revision, refresh] = useState(0)
  const base = market ? '/resources' : '/workflow-apps'
  const path = selected ? base + '/' + selected.id : market ? base + '?' + new URLSearchParams({ kind, q: filter, page })
    : tab === 'gallery' ? base + '/catalog' : base
  const { data, error } = useData(path, revision)
  const rows = data?.items?.filter(row => market || [row.name,row.description,row.owner_name].join(' ').toLowerCase().includes(filter.toLowerCase()))
  const {data:catalog} = useData(tab === 'workflow' && !editing && !selected && data?.items?.some(row=>!row.icon)
    ? '/workflow-apps/catalog' : null,revision)
  const icons = new Map(catalog?.items?.map(row=>[row.id,row.icon]))
  return <>
    {tab === 'workflow' && !selected && <LocalWorkflows t={t} editorT={editorT} setEditing={setEditing}
      published={() => refresh(value => value + 1)}/>}
    {!editing && <div className="zs-page">
    {(!selected || market || !data) && <div className="zs-row">
      {selected ? <button onClick={() => { if (!running || window.confirm(t('leaveRun'))) select(null) }}><ArrowLeft size={15}/>{t('back')}</button> : <>
        <h2>{t(tab === 'workflow' ? 'mine' : tab)}</h2>
        {market && <Installed t={t}/>}
        <form className="zs-row" onSubmit={event => {event.preventDefault(); filterBy(query.trim()); go(1)}}>
          <input type="search" placeholder={t('search')} value={query} maxLength={120} onChange={e => search(e.target.value)}/>
          <button title={t('search')} aria-label={t('search')}><Search size={16}/></button>
        </form>
      </>}
      {!selected && <button title={t('retry')} aria-label={t('retry')} onClick={() => refresh(revision + 1)}><RefreshCw size={16}/></button>}
    </div>}
    {market && !selected && <nav className="zs-categories" aria-label={t('market')}>
      {Object.entries(categories).map(([key, Glyph]) => <button key={key} aria-pressed={key === kind}
        onClick={() => { choose(key); go(1); search(''); filterBy('') }}>
        <Glyph size={16}/>{t(key === 'prompt' ? 'promptType' : key)}
      </button>)}
    </nav>}
    {error ? <div role="alert">{error.status === 401 ? t('offline') : error.message}</div>
      : !data ? <p role="status">{t('loadingData')}</p>
      : selected ? market ? <><h2>{selected.name} · {selected.version}</h2><p>{selected.description}</p>
        <MarketInstall selected={selected} t={t}/>
        {data.files?.map(file => <div key={file}>{file}</div>)}<pre>{data.content}</pre></> : <Run app={data} t={t} setRunning={setRunning} back={()=>{if (!running || window.confirm(t("leaveRun"))) select(null)}}/>
      : <>{!rows?.length ? <p className="zs-empty">{t('empty')}</p> : <div className="zs-grid">{rows.map(row =>
        <div key={row.id} className={tab==='workflow'?'zs-log-card':'zs-plain-card'}>
        <button className="zs-item" onClick={() => select(row)}>
          {market ? <Category size={18}/> : <AppIcon value={row.icon ?? icons.get(row.id)}/>}
          <span><strong>{row.name}</strong><small>{row.description}</small></span>
          <small>{[row.owner_name, typeof row.version === 'object' ? row.version?.number && t('version')+' '+row.version.number : row.version, market ? t('download') + ' ' + row.download_users : ''].filter(Boolean).join(' · ')}</small>
          <ChevronRight size={15}/></button>
        {tab==='workflow' && <RunLogs hosted row={row} t={t}/>}</div>)}</div>}
        {market && (page > 1 || data.total > rows.length) && <div className="zs-row">
          <button aria-label={t('previous')} disabled={page === 1} onClick={() => go(page-1)}><ChevronLeft size={16}/></button>
          {page}<button aria-label={t('next')} disabled={page * 20 >= data.total} onClick={() => go(page+1)}><ChevronRight size={16}/></button>
        </div>}</>}
  </div>}</>
}
