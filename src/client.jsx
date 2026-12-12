import { useState, useEffect } from 'react'
import { Workflow, Database, LayoutGrid, Blocks, PenLine, CircleUserRound, Mail, LockKeyhole, Eye, EyeOff, ArrowRight, Network, RefreshCw, LogOut, Server, Cpu, Clock3, CalendarDays, MessageSquarePlus } from 'lucide-react'
import { KnowledgePage } from './knowledge/KnowledgePage.tsx'
import * as knowledge from './knowledge/knowledge-locales.ts'
import { Business, Usage, businessZh, businessEn, knowledgeProps } from './business.jsx'
import './style.css'
import * as editorCopy from './editor/locales.ts'
import { studioEn, studioZh } from './studio.jsx'
const id = 'zhishu-platform'
const zh = { ...businessZh, ...studioZh,
  welcome: '登录智枢平台', emailHint: '请输入邮箱地址', passwordHint: '请输入密码', reveal: '显示密码', conceal: '隐藏密码',
  connected:'已连接', accountTitle:'账号与用量', serverLabel:'平台地址', compose:'起草方案',
  account: '平台账号', email: '邮箱', password: '密码', signIn: '登录智枢', signOut: '退出登录',
  retry: '刷新', loading: '正在连接…', rejected: '登录失败，请检查邮箱和密码。',
  error: '暂时无法连接智枢平台，请重试。', quota: '额度', short: '5 小时', week: '7 天',
  reserved: '预占', remaining: '剩余', used: '已用', limit: '上限', models: '可用模型', none: '暂无数据',
  title: '智枢', workflow: '工作流', knowledge: '知识库', draft: '在对话中起草',
  workflowLabel: '工作流需求', knowledgeLabel: '检索需求',
  workflowExample: '例如：并行检索原问题和改写问题，合并去重后总结答案并标明来源。',
  knowledgeExample: '例如：为含有图表的检修文档设计分段策略和召回测试。',
  prompt: '请使用 zhishu-platform 技能设计以下方案，列出需要确认的配置和验收用例。',
}
const en = { ...businessEn, ...studioEn,
  welcome:'Sign in to Zhishu', emailHint:'Email address', passwordHint:'Password', reveal:'Show password', conceal:'Hide password',
  connected:'Connected', accountTitle:'Account and usage', serverLabel:'Server', compose:'Draft a plan',
  account: 'Platform account', email: 'Email', password: 'Password', signIn: 'Sign in to Zhishu', signOut: 'Sign out',
  retry: 'Refresh', loading: 'Connecting…', rejected: 'Sign-in failed. Check your email and password.',
  error: 'Cannot reach Zhishu. Try again.', quota: 'Quota', short: '5 hours', week: '7 days',
  reserved: 'Reserved', remaining: 'Remaining', used: 'Used', limit: 'Limit', models: 'Available models', none: 'No data',
  title: 'Zhishu', workflow: 'Workflows', knowledge: 'Knowledge', draft: 'Draft in chat',
  workflowLabel: 'Workflow requirements', knowledgeLabel: 'Retrieval requirements',
  workflowExample: 'Search the original and rewritten questions in parallel, remove duplicates and cite sources.',
  knowledgeExample: 'Plan chunking and retrieval tests for maintenance documents with diagrams.',
  prompt: 'Use the zhishu-platform skill to design this solution. Include configuration decisions and test cases.',
}

const Mark = () => <Network size={17} aria-hidden="true"/>
const tabs = { workflow:Workflow, knowledge:Database, gallery:LayoutGrid, market:Blocks, plan:PenLine, account:CircleUserRound }

export const inject = ['slots', 'locale', 'uiWorkspace']
export function apply(ctx) {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = zhishuStyles
    document.head.appendChild(style)
    return () => style.remove()
  })
  ctx.effect(() => ctx.locale.register('zhishu-knowledge', knowledge))
  const kt = ctx.locale.bind('zhishu-knowledge')
  ctx.effect(() => ctx.locale.register('zhishu-editor', { en: editorCopy.en, zh: editorCopy.zh }))
  const editorT = ctx.locale.bind('zhishu-editor')
  ctx.effect(() => ctx.locale.register(id, { en, zh }))
  const t = ctx.locale.bind(id)
  function Panel() {
    const [tab, setTab] = useState('workflow')
    const [running, setRunning] = useState(false)
    const [visible, reveal] = useState(false)
    const [kind, select] = useState('workflow')
    const [drafts, update] = useState({ workflow: '', knowledge: '' })
    const [account, show] = useState(null)
    const [busy, wait] = useState(true)
    const [error, report] = useState('')
    async function send(action, fields, signal) {
      wait(true)
      report('')
      try {
        const response = await fetch('/api/zhishu/account', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ...fields }), signal, redirect: 'error',
        })
        if (!response.ok) report(response.status === 401 ? 'rejected' : 'error')
        else {
          const next = await response.json()
          if (signal?.aborted) return
          show(next)
          if (action === 'login' || !next.user) { reveal(false); setTab('account') }
          if (!next.user) update({ workflow:'', knowledge:'' })
        }
      } catch {
        if (!signal?.aborted) report('error')
      } finally {
        if (!signal?.aborted) wait(false)
      }
    }
    useEffect(() => {
      const controller = new AbortController()
      void send('status', undefined, controller.signal)
      return () => controller.abort()
    }, [])
    const value = drafts[kind]
    const online = !!account?.user
    const display = account?.user?.name || account?.user?.email
    const alert = error && <div role="alert">{t(error)}</div>
    const refresh = <button type="button" disabled={busy} title={t('retry')} aria-label={t('retry')}
      onClick={() => send('status')}><RefreshCw size={16}/></button>
    const server = account && <span className="zs-server" title={t('serverLabel')}><Server size={14}/>{account.server}</span>
    return <section className="zs-main">
      <nav className="zs-nav" aria-label={t('title')}>
        <span className="zs-brand"><span><Mark/></span>{t('title')}</span>
        {Object.entries(tabs).map(([key, Icon]) =>
          <button type="button" key={key} className={'zs-nav-' + key} disabled={!online && !['account','plan'].includes(key)}
            aria-pressed={tab === key} onClick={() => {
              if (tab !== key && (!running || window.confirm(t('leaveRun')))) setTab(key)
            }}><Icon size={16}/>{t(key)}</button>)}
      </nav>
      {tab === 'plan' ? <section className="zs-page zs-plan">
        <h2>{t('compose')}</h2>
        <div className="zs-choice">{['workflow','knowledge'].map(key =>
          <button key={key} type="button" aria-pressed={kind === key} onClick={() => select(key)}>{t(key)}</button>)}</div>
        <form className="zs-fields" onSubmit={event => {
          event.preventDefault()
          if (value.trim()) ctx.uiWorkspace.startSession(undefined, {
            prompt: [t('prompt'), t(kind + 'Label'), value.trim()].join('\n'), whenDraftExists:'append',
          })
        }}>
          <label htmlFor={id}>{t(kind + 'Label')}</label>
          <textarea id={id} rows={8} value={value} placeholder={t(kind + 'Example')}
            onChange={e => update({ ...drafts, [kind]:e.target.value })}/>
          <button className="zs-primary" disabled={!value.trim()}><MessageSquarePlus size={16}/>{t('draft')}</button>
        </form>
      </section> : !online ?
        <div className="zs-entry">
          <form className="zs-login" onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const fields = Object.fromEntries(new FormData(form))
            form.elements.namedItem('password').value = ''
            reveal(false)
            void send('login',fields)
          }}>
            <div className="zs-sign"><Network size={28}/></div>
            <h1>{t('welcome')}</h1>
            {account && <>
              <label htmlFor="zs-email">{t('email')}</label>
              <div className="zs-input"><Mail size={17}/>
                <input id="zs-email" name="email" type="email" autoComplete="username" placeholder={t('emailHint')} required disabled={busy}/>
              </div>
              <label htmlFor="zs-secret">{t('password')}</label>
              <div className="zs-input"><LockKeyhole size={17}/>
                <input id="zs-secret" name="password" type={visible?'text':'password'} autoComplete="current-password"
                  placeholder={t('passwordHint')} disabled={busy} required/>
                <button type="button" aria-label={t(visible?'conceal':'reveal')} title={t(visible?'conceal':'reveal')}
                  aria-pressed={visible} onClick={() => reveal(!visible)}>{visible?<EyeOff size={17}/>:<Eye size={17}/>}</button>
              </div>
            </>}
            {alert}
            {account ? <button type="submit" className="zs-primary" disabled={busy}>{t(busy?'loading':'signIn')}<ArrowRight size={17}/></button>
              : busy ? <p role="status">{t('loading')}</p> : refresh}
            {server}
          </form>
        </div> : tab === 'account' ? <section className="zs-page zs-account">
          <div className="zs-identity">
            <span className="zs-avatar">{Array.from(display)[0]?.toUpperCase()}</span>
            <div><h1>{display}</h1>{account.user.name && <small>{account.user.email}</small>}</div>
            <span className="zs-connected">{t('connected')}</span>
            <div className="zs-row">{refresh}<button type="button" disabled={busy} onClick={() => send('logout')}>
              <LogOut size={15}/>{t('signOut')}</button></div>
          </div>
          {server}
          {alert}
          <div className="zs-account-body">
            <section className="zs-balance"><h2>{t('quota')}</h2>
              {!account.windows ? t('error') : !account.windows.length ? t('none') : account.windows.map(row => {
                const WindowIcon = row.seconds === 18000 ? Clock3 : CalendarDays
                const period = t(row.seconds === 18000 ? 'short' : 'week')
                const amount = Math.max(0,Math.min(100,Number(row.remaining)/Number(row.limit)*100 || 0))
                return <div key={row.seconds} className="zs-period">
                  <div><WindowIcon size={16}/>{period}<strong>{t('remaining')} {row.remaining}</strong></div>
                  <meter aria-label={period + ' ' + t('remaining')} min={0} max={100} value={amount}/>
                  <div>{['used','reserved','limit'].map(key => <small key={key}>{t(key)} {row[key]}</small>)}</div>
                </div>
              })}
            </section>
            <section className="zs-models"><h2>{t('models')} <small>{account.models.length}</small></h2>
              {account.models.length ? <ul>{account.models.map(model=><li key={model}><Cpu size={15}/>{model}</li>)}</ul> : t('none')}
            </section>
          </div>
          <Usage key={account.user.email} t={t}/>
        </section> : tab === 'knowledge' ? <div className="zs-content"><KnowledgePage {...knowledgeProps} t={kt}/></div> :
        <Business key={tab} tab={tab} t={t} editorT={editorT} running={running} setRunning={setRunning}/>}
    </section>
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale: id }, Panel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, order: 20, locale: id, label: () => t('title'),
  }, Mark))
}
