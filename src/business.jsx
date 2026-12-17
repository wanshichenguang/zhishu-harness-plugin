import { chatZh, chatEn } from './chat.jsx'
import { useEffect, useRef, useState } from 'react'
import { Search, RefreshCw, ArrowLeft, ExternalLink, ChevronRight, ChevronLeft, BookOpen, Plug, Wrench, TextQuote, Workflow } from 'lucide-react'
import { LocalWorkflows, MarketInstall, AppIcon } from './studio.jsx'
import {CloudResources,HostedActions,lifecycleZh,lifecycleEn} from './lifecycle.jsx'
import {call} from './requests.js'
import {ResourcePreview,LocalResources, resourceTitle, resourceZh, resourceEn} from './resources.jsx'
import {logZh,logEn} from './logs.jsx'
import {ResourcePager,marketPageSize,pageCount,pagerZh,pagerEn} from './resource-pager.jsx'

export const businessZh = { ...chatZh,...logZh,...pagerZh,
  docChat:'文档总结',webChat:'网页抓取整理',infoDescription:'描述',imageUrl:'图片地址',pickTemplate:'创建工作流',
  basicChatHint:'由模型直接回答用户的问题。',blankChatHint:'空白画布，只有开始节点。',agentChatHint:'由 Agent 回复消息，可挂载工具和技能。',
  knowledgeChatHint:'先检索知识库，再依据检索到的内容回答。',docChatHint:'上传文档，提取正文并整理成要点摘要。',webChatHint:'抓取一个网址的内容，整理成简短摘要。',
  streamLost:'预览连接已断开，请查看运行日志。', template:'选择模板', basicChat:'基础问答', agentChat:'智能助手', knowledgeChat:'知识库问答', blankChat:'空白对话',
  logs:'运行日志', logIn:'输入', logOut:'输出', manage:'管理已安装',
  usage: '使用记录', tokens: '输入 / 输出', cost: '实际费用', time: '时间', modelName: '模型', state: '状态',
  leaveRun: '任务仍在平台运行，离开会关闭当前进度页。确定离开？',
  ...resourceZh,...lifecycleZh, gallery: '应用广场', market: '资源管理', mine: '已托管工作流', search: '搜索',
  empty: '暂无符合条件的项目', run: '运行', cancel: '停止', back: '返回', open: '打开 Chatbot',
  loadingData: '正在读取…', offline: '请先在「平台账号」登录智枢。', previous: '上一页', next: '下一页',
  skill: '技能', mcp: 'MCP', tool: '工具', promptType: '提示词', download: '使用人数',
  queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已停止',
  needsChat: '请在 Chatbot 中上传文件。', again: '新对话', version: '版本',
  reviewCommand: '确认本次操作', executionLocal:'这台电脑', executionSandbox:'平台沙盒', workspacePath:'工作目录', allowOnce: '允许一次', denyOnce: '拒绝', answerNow: '提交回答', skipQuestion: '跳过', enterAnswer: '输入回答',
}
export const businessEn = { ...chatEn,...logEn,...pagerEn,
  docChat:'Document summary',webChat:'Web digest',infoDescription:'Description',imageUrl:'Image URL',pickTemplate:'Create workflow',
  basicChatHint:'Answer with a language model.',blankChatHint:'Start with a single Start node.',agentChatHint:'An Agent with tools and skills.',
  knowledgeChatHint:'Answer using retrieved passages.',docChatHint:'Extract and summarize an uploaded file.',webChatHint:'Fetch and summarize a web page.',
  streamLost:'Preview disconnected. Check run logs.', template:'Template', basicChat:'Basic chat', agentChat:'Agent', knowledgeChat:'Knowledge Q&A', blankChat:'Blank chat',
  logs:'Run logs', logIn:'Input', logOut:'Output', manage:'Manage installed',
  usage: 'Usage', tokens: 'Input / output', cost: 'Cost', time: 'Time', modelName: 'Model', state: 'Status',
  leaveRun: 'The run will continue on the platform. Leave this progress view?',
  ...resourceEn,...lifecycleEn, gallery: 'Apps', market: 'Resources', mine: 'Hosted workflows', search: 'Search',
  empty: 'No matching items', run: 'Run', cancel: 'Stop', back: 'Back', open: 'Open Chatbot',
  loadingData: 'Loading…', offline: 'Sign in to Zhishu under Platform account.', previous: 'Previous', next: 'Next',
  skill: 'Skills', mcp: 'MCP', tool: 'Tools', promptType: 'Prompts', download: 'Users',
  queued: 'Queued', running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Stopped',
  needsChat: 'Open Chatbot to upload files.', again: 'New chat', version: 'Version',
  reviewCommand: 'Confirm action', executionLocal:'This computer', executionSandbox:'Platform sandbox', workspacePath:'Working directory', allowOnce: 'Allow once', denyOnce: 'Deny', answerNow: 'Submit answer', skipQuestion: 'Skip', enterAnswer: 'Answer',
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

function Run({ app, t, setRunning, back }) {
  const frame = useRef(null)
  const [src, setSrc] = useState('')
  const [error, report] = useState('')
  const [thread, select] = useState('')
  const [revision, retry] = useState(0)
  const [opening, wait] = useState(false)
  const path = '/workflow-apps/' + app.id + '/chat-ticket'
  useEffect(() => {
    const ctrl = new AbortController()
    report(''); setSrc('')
    call('POST',path,{},ctrl.signal).then(({url})=>{
      if (!ctrl.signal.aborted) setSrc(url)
    },e=>{if(!ctrl.signal.aborted) report(e.message)})
    return ()=>ctrl.abort()
  },[path,revision])
  useEffect(()=>{
    if(!src) return
    function receive(event) {
      if(event.source!==frame.current?.contentWindow || event.origin!==new URL(src).origin ||
          event.data?.type!=='zhishu-chat' || event.data.id!==app.id) return
      setRunning(event.data.active===true)
      select(event.data.thread || '')
    }
    window.addEventListener('message',receive)
    return ()=>{window.removeEventListener('message',receive);setRunning(false)}
  },[app.id,src,setRunning])
  async function openChat() {
    wait(true); report('')
    try {
      const {url}=await call('POST','/workflow-apps/'+app.id+'/gallery-ticket',{})
      const link=document.createElement('a')
      link.href=url+(thread?'&thread='+encodeURIComponent(thread):'')
      link.target='_blank'; link.rel='noopener noreferrer'
      link.click()
    } catch(e) {report(e.message)} finally {wait(false)}
  }
  return <section className="zs-hosted">
    <header>
      <button type="button" title={t('back')} aria-label={t('back')} onClick={back}><ArrowLeft size={16}/></button>
      <h2>{app.name}</h2>
      <button disabled={opening} onClick={openChat}><ExternalLink size={15}/>{t('open')}</button>
    </header>
    {error && <div role="alert">{error} {!src && <button onClick={()=>retry(revision+1)}>{t('retry')}</button>}</div>}
    {src ? <iframe title={app.name} ref={frame} src={src} referrerPolicy="origin"
      sandbox="allow-forms allow-scripts allow-same-origin allow-downloads allow-popups" /> :
      !error && <p role="status">{t('loadingData')}</p>}
  </section>
}

const categories = { skill:BookOpen, mcp:Plug, tool:Wrench, prompt:TextQuote, workflow:Workflow }

export function Business({ harnessSkills, tab, t, running, setRunning, editorT }) {
  const [editing, setEditing] = useState(false)
  const [recovered,recover]=useState(null)
  const market = tab === 'market'
  const [source,setSource]=useState('localTab')
  const local=source==='localTab',cloud=source==='cloud'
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
  const { data, error } = useData(market&&(local||cloud)?null:path, revision)
  const lastPage=market&&!local&&!cloud&&!selected&&data?pageCount(data.total,marketPageSize):null
  useEffect(()=>{
    if(lastPage!==null&&page>lastPage)go(lastPage)
  },[lastPage,page])
  const rows = data?.items?.filter(row => market || [row.name,row.description,row.owner_name].join(' ').toLowerCase().includes(filter.toLowerCase()))
  const {data:catalog} = useData(tab === 'workflow' && !editing && !selected && data?.items?.some(row=>!row.icon)
    ? '/workflow-apps/catalog' : null,revision)
  const icons = new Map(catalog?.items?.map(row=>[row.id,row.icon]))
  const [shares,updateShares]=useState(0)
  const workspace=market&&local&&kind==='workflow'
  return <>
    {tab === 'workflow' && !selected && <LocalWorkflows t={t} editorT={editorT} setEditing={active=>{setEditing(active);if(!active)recover(null)}}
      hosted={data?.items} recovered={recovered} published={() => refresh(value => value + 1)}/>}
    {!editing && <div className="zs-page">
    {(!selected || market || !data) && <div className="zs-row">
      {selected ? <button onClick={() => { if (!running || window.confirm(t('leaveRun'))) select(null) }}><ArrowLeft size={15}/>{t('back')}</button> : <>
        <h2>{t(tab === 'workflow' ? 'mine' : tab)}</h2>
        {market && <div className="zs-switch">{['localTab','cloud','marketTab'].map(value=><button key={value} aria-pressed={source===value} onClick={()=>{setSource(value);search('');filterBy('');go(1)}}>{t(value)}</button>)}</div>}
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
    {market&&cloud?<CloudResources key={kind+'|'+filter} kind={kind} query={filter} revision={revision} t={t} Glyph={Category}/>:workspace?null:
      market && local ? <LocalResources harnessSkills={harnessSkills} key={kind} kind={kind} query={filter} revision={revision} t={t} Glyph={Category}/> : error ? <div role="alert">{error.status === 401 ? t('offline') : error.message}</div>
      : !data || (lastPage!==null&&page>lastPage) ? <p role="status">{t('loadingData')}</p>
      : selected ? market ? <section className="zs-market-detail"><div className="zs-market-head"><Category size={24}/><div><h2>{resourceTitle(selected)} · {selected.version}</h2><p>{selected.description}</p><small>{selected.owner_name} · {t("download")} {selected.download_users}</small></div></div>
        <MarketInstall selected={selected} t={t}/>
        <ResourcePreview data={data} kind={kind} marketId={selected.id} t={t}/></section> : <Run app={data} t={t} setRunning={setRunning} back={()=>{if (!running || window.confirm(t("leaveRun"))) select(null)}}/>
      : <>{!rows?.length ? <p className="zs-empty">{t('empty')}</p> : <div className="zs-grid">{rows.map(row =>
        <div key={row.id} className={tab==='workflow'?'zs-log-card zs-workflow-card':'zs-plain-card'}>
        <button className={market?"zs-item zs-market-item":"zs-item"} disabled={tab==='workflow'&&row.enabled===false} onClick={() => select(row)}>
          {market ? <Category size={18}/> : <AppIcon value={row.icon ?? icons.get(row.id)}/>}
          <span><strong title={row.name}>{market?resourceTitle(row):row.name}</strong>
            {tab==='workflow'?<small>{[row.owner_name,row.version?.number&&t('version')+' '+row.version.number].filter(Boolean).join(' · ')}</small>:<small>{row.description}</small>}
          </span>
          {tab==='workflow'?<>
            {row.description&&<small className="zs-workflow-summary">{row.description}</small>}
            <span className="zs-life-meta">
              <span>{t(row.access==='signed-in'?'hostedPublic':'hostedPrivate')}</span>
              {row.enabled===false&&<span>{t('paused')}</span>}
            </span>
          </>:<>
            <small>{[row.owner_name, typeof row.version === 'object' ? row.version?.number && t('version')+' '+row.version.number : row.version,market?t('download')+' '+row.download_users:''].filter(Boolean).join(' · ')}</small>
            <ChevronRight size={15}/>
          </>}</button>
        {tab==='workflow' && <HostedActions open={recover} row={row} t={t} reload={()=>refresh(n=>n+1)}/>}</div>)}</div>}
        {market&&<ResourcePager t={t} label={t(kind==='prompt'?'promptType':kind)}
          page={page} go={go} total={data.total} size={marketPageSize}/>}</>}
  </div>}
  {workspace&&<LocalWorkflows key={revision} t={t} editorT={editorT} setEditing={setEditing} published={()=>updateShares(n=>n+1)} shared={()=>updateShares(n=>n+1)} query={filter} paginate/>}
  {workspace&&!editing&&<LocalResources harnessSkills={harnessSkills} kind={kind} query={filter} revision={shares+revision} t={t} Glyph={Category}/>}
  </>
}
