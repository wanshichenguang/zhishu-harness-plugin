import { useEffect, useState } from 'react'
import { Play, Square, Search, RefreshCw, ArrowLeft, ExternalLink, ChevronRight, ChevronLeft, Blocks, Check, X, Send, SkipForward } from 'lucide-react'
import { MarkdownText } from './controls.jsx'
import { LocalWorkflows, MarketInstall, AppIcon } from './studio.jsx'

export const businessZh = {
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
export const businessEn = {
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

function Run({ app, t, setRunning }) {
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
  async function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const inputs = Object.fromEntries(fields.flatMap(field => {
      const value = form.get(field.variable)
      if (field.type === 'checkbox') return [[field.variable, value === 'on']]
      return value ? [[field.variable, field.type === 'number' ? Number(value) : value]] : []
    }))
    setBusy(true); setError('')
    try {
      const result = await call('POST', url, { request_key: crypto.randomUUID(), inputs,
        ...(run?.can_continue ? { previous_run_id: run.id } : {}) })
      setRun(result)
    } catch (e) { setError(e.message) }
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
  const answer = run?.outputs?.answer ?? run?.outputs?.text ?? run?.outputs
  return <div className="zs-page">
    <div className="zs-row"><AppIcon value={app.icon}/><h2>{app.name}</h2>
      {/^https?:\/\//.test(app.web_url) && <a href={app.web_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>{t('open')}</a>}
    </div>
    <p>{app.description}</p>
    {unsupported && <p>{t('needsChat')}</p>}
    {!unsupported && <form className="zs-fields" onSubmit={submit}>
      {fields.map(field => {
        const props = { name: field.variable, required: !!field.required, disabled: active || busy,
          defaultValue: field.default ?? '', maxLength: field.max_length || undefined }
        return <label key={field.variable}>{field.label || field.variable}
          {field.type === 'paragraph' ? <textarea rows={4} {...props}/> : field.type === 'select'
            ? <select {...props}>{field.options?.map(option => <option key={option}>{option}</option>)}</select>
            : field.type === 'checkbox' ? <input type="checkbox" disabled={active || busy} name={field.variable} defaultChecked={field.default === true}/>
            : <input type={field.type === 'number' ? 'number' : 'text'} {...props}/>}</label>
      })}
      <div className="zs-row">
        {active ? <button type="button" onClick={() => respond('cancel', {})} disabled={busy || run.cancel_requested}><Square size={14}/>{t('cancel')}</button>
          : <button className="zs-primary" disabled={busy}><Play size={14}/>{t('run')}</button>}
        {run && <span role="status">{t(run.state)}</span>}
        {run?.can_continue && !active && <button type="reset" disabled={busy} onClick={() => setRun(null)}>{t('again')}</button>}
      </div>
    </form>}
    {error && <div role="alert">{error} {active && <button onClick={() => {setError(''); refresh(retry + 1)}}>{t('retry')}</button>}</div>}
    {active && !run.cancel_requested && run.approvals?.map(item => <section key={item.approval_id} className="zs-interaction">
      <strong>{t('reviewCommand')}</strong><pre>{item.command}</pre>
      <div className="zs-row">
        <button disabled={busy} onClick={() => respond('approvals/' + item.approval_id, { allowed:false })}><X size={14}/>{t('denyOnce')}</button>
        <button disabled={busy} onClick={() => respond('approvals/' + item.approval_id, { allowed:true })}><Check size={14}/>{t('allowOnce')}</button>
      </div>
    </section>)}
    {active && !run.cancel_requested && run.questions?.map(item =>
      <Question key={item.question_id} item={item} busy={busy} respond={respond} t={t}/>)}
    {run?.error && <div role="alert">{typeof run.error === 'string' ? run.error : JSON.stringify(run.error)}</div>}
    {answer != null && <MarkdownText text={typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2)}/>}
  </div>
}

export function Business({ tab, t, running, setRunning, editorT }) {
  const [editing, setEditing] = useState(false)
  const market = tab === 'market'
  const [kind, choose] = useState('skill')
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
    {tab === 'workflow' && <LocalWorkflows t={t} editorT={editorT} setEditing={setEditing}
      published={() => refresh(value => value + 1)}/>}
    {!editing && <div className="zs-page">
    <div className="zs-row">
      {selected ? <button onClick={() => { if (!running || window.confirm(t('leaveRun'))) select(null) }}><ArrowLeft size={15}/>{t('back')}</button> : <>
        <h2>{t(tab === 'workflow' ? 'mine' : tab)}</h2>
        <form className="zs-row" onSubmit={event => {event.preventDefault(); filterBy(query.trim()); go(1)}}>
          {market && <select aria-label={t('market')} value={kind} onChange={event => { choose(event.target.value); go(1) }}>
            {['skill','mcp','tool','prompt','workflow'].map(key => <option key={key} value={key}>{t(key === 'prompt' ? 'promptType' : key)}</option>)}
          </select>}
          <input type="search" placeholder={t('search')} value={query} maxLength={120} onChange={e => search(e.target.value)}/>
          <button title={t('search')} aria-label={t('search')}><Search size={16}/></button>
        </form>
      </>}
      {!selected && <button title={t('retry')} aria-label={t('retry')} onClick={() => refresh(revision + 1)}><RefreshCw size={16}/></button>}
    </div>
    {error ? <div role="alert">{error.status === 401 ? t('offline') : error.message}</div>
      : !data ? <p role="status">{t('loadingData')}</p>
      : selected ? market ? <><h2>{selected.name} · {selected.version}</h2><p>{selected.description}</p>
        <MarketInstall selected={selected} t={t}/>
        {data.files?.map(file => <div key={file}>{file}</div>)}<pre>{data.content}</pre></> : <Run app={data} t={t} setRunning={setRunning}/>
      : <>{!rows?.length ? <p className="zs-empty">{t('empty')}</p> : <div className={tab === 'workflow' ? 'zs-list':'zs-grid'}>{rows.map(row =>
        <button className="zs-item" key={row.id} onClick={() => select(row)}>
          {market ? <Blocks size={18}/> : <AppIcon value={row.icon ?? icons.get(row.id)}/>}
          <span><strong>{row.name}</strong><small>{row.description}</small></span>
          <small>{[row.owner_name, row.version, market ? t('download') + ' ' + row.download_users : ''].filter(Boolean).join(' · ')}</small>
          <ChevronRight size={15}/></button>)}</div>}
        {market && (page > 1 || data.total > rows.length) && <div className="zs-row">
          <button aria-label={t('previous')} disabled={page === 1} onClick={() => go(page-1)}><ChevronLeft size={16}/></button>
          {page}<button aria-label={t('next')} disabled={page * 20 >= data.total} onClick={() => go(page+1)}><ChevronRight size={16}/></button>
        </div>}</>}
  </div>}</>
}
