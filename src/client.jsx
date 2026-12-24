import { useState, useEffect } from 'react'
import { Workflow, Database, LayoutGrid, Blocks, Monitor, CircleUserRound, Mail, LockKeyhole, Eye, EyeOff, ArrowRight, RefreshCw, LogOut, Server, Cpu, Clock3, CalendarDays } from 'lucide-react'
import { KnowledgePage } from './knowledge/KnowledgePage.tsx'
import * as knowledge from './knowledge/knowledge-locales.ts'
import { CurrentSession, studio } from './requests.js'
import { Business, Usage, businessZh, businessEn, knowledgeProps } from './business.jsx'
import './style.css'
import * as editorCopy from './editor/locales.ts'
import { studioEn, studioZh } from './studio.jsx'
import { BrowserHistory, browserHistoryZh, browserHistoryEn } from './browser-history.jsx'
const id = 'zhishu-platform'
const zh = { ...businessZh, ...studioZh, ...browserHistoryZh,
  welcome: '登录智枢平台', emailHint: '请输入邮箱地址', passwordHint: '请输入密码', reveal: '显示密码', conceal: '隐藏密码',
  connected:'已连接', accountTitle:'账号与用量', serverLabel:'平台地址',
  account: '平台账号', email: '邮箱', password: '密码', signIn: '登录智枢', signOut: '退出登录',
  retry: '刷新', loading: '正在连接…', rejected: '登录失败，请检查邮箱和密码。',
  error: '暂时无法连接智枢平台，请重试。', quota: '额度', short: '5 小时', week: '7 天',
  reserved: '预占', remaining: '剩余', used: '已用', limit: '上限', models: '可用模型', none: '暂无数据',
  title: '智枢', workflow: '工作流', knowledge: '知识库',
}
const en = { ...businessEn, ...studioEn, ...browserHistoryEn,
  welcome:'Sign in to Zhishu', emailHint:'Email address', passwordHint:'Password', reveal:'Show password', conceal:'Hide password',
  connected:'Connected', accountTitle:'Account and usage', serverLabel:'Server',
  account: 'Platform account', email: 'Email', password: 'Password', signIn: 'Sign in to Zhishu', signOut: 'Sign out',
  retry: 'Refresh', loading: 'Connecting…', rejected: 'Sign-in failed. Check your email and password.',
  error: 'Cannot reach Zhishu. Try again.', quota: 'Quota', short: '5 hours', week: '7 days',
  reserved: 'Reserved', remaining: 'Remaining', used: 'Used', limit: 'Limit', models: 'Available models', none: 'No data',
  title: 'Zhishu', workflow: 'Workflows', knowledge: 'Knowledge',
}

const Mark = ({size=18}) => <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32" fill="none">
  <rect x="1" y="1" width="30" height="30" rx="9" fill="#4b59ed"/>
  <path d="M1 21 23 1a8 8 0 0 1 8 8v10L18 31h-8a9 9 0 0 1-9-10Z" fill="#7955ef"/>
  <path d="M8 10.5h12l-12 11h12" stroke="white" strokeWidth="3.3" strokeLinejoin="round" strokeLinecap="round"/>
  <path d="m23 13 1.3 3.2L27.5 18l-3.2 1.3L23 23l-1.4-3.7-3.1-1.3 3.1-1.8Z" fill="#a8f5ff"/>
</svg>
const tabs = { workflow:Workflow, knowledge:Database, gallery:LayoutGrid, market:Blocks, browserHistory:Monitor, account:CircleUserRound }

export const inject = ['slots', 'locale','sessions','remote','remote.skills']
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
  function currentSession(){
    const current=ctx.sessions.list.getSnapshot().current
    return current&&ctx.sessions.subagentAddress(current)===undefined?current:undefined
  }
  async function harnessSkills(signal){
    const sessionId=currentSession()
    const [catalog,active]=await Promise.allSettled([
      studio('globalSkills',{sessionId},signal),
      sessionId&&ctx.remote.skills.list({sessionId},signal),
    ])
    const list=active.status==='fulfilled'&&active.value?.ok?active.value.value.skills:null
    if(!list&&catalog.status==='rejected')throw catalog.reason
    const rows=new Map()
    for(const skill of catalog.status==='fulfilled'?catalog.value:[]){
      rows.set(skill.name,{...skill,sessionId,discoveredOnly:sessionId?true:skill.discoveredOnly})
    }
    for(const skill of list??[]){
      rows.set(skill.name,{...rows.get(skill.name),...skill,sessionId,discoveredOnly:false})
    }
    const error=catalog.status==='rejected'?catalog.reason.message:active.status==='rejected'?active.reason.message:active.value?.error?.message
    return {skills:[...rows.values()].sort((a,b)=>Number(!!a.discoveredOnly)-Number(!!b.discoveredOnly)||a.name.localeCompare(b.name)),error}
  }
  function Panel() {
    const [tab, setTab] = useState('workflow')
    const [running, setRunning] = useState(false)
    const [visible, reveal] = useState(false)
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
    const online = !!account?.user
    const display = account?.user?.name || account?.user?.email
    const alert = error && <div role="alert">{t(error)}</div>
    const refresh = <button type="button" disabled={busy} title={t('retry')} aria-label={t('retry')}
      onClick={() => send('refresh')}><RefreshCw size={16}/></button>
    const server = account && <span className="zs-server" title={t('serverLabel')}><Server size={14}/>{account.server}</span>
    return <section className="zs-main">
      <nav className="zs-nav" aria-label={t('title')}>
        <span className="zs-brand"><Mark size={33}/>{t('title')}</span>
        {Object.entries(tabs).map(([key, Icon]) =>
          <button type="button" key={key} className={'zs-nav-' + key} disabled={!online && key !== 'account'}
            aria-pressed={tab === key} onClick={() => {
              if (tab !== key && (!running || window.confirm(t('leaveRun')))) setTab(key)
            }}><Icon size={16}/>{t(key)}</button>)}
      </nav>
      {!online ?
        <div className="zs-entry">
          <form className="zs-login" onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const fields = Object.fromEntries(new FormData(form))
            form.elements.namedItem('password').value = ''
            reveal(false)
            void send('login',fields)
          }}>
            <div className="zs-sign"><Mark size={46}/></div>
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
        </section> : tab === 'knowledge' ? <div className="zs-content"><KnowledgePage {...knowledgeProps} key={account.user.id} account={account} t={kt}/></div> :
        tab === 'browserHistory' ? <BrowserHistory t={t}/> :
        <CurrentSession.Provider value={currentSession}>
          <Business harnessSkills={harnessSkills} key={tab} tab={tab} t={t} editorT={editorT} running={running} setRunning={setRunning}/>
        </CurrentSession.Provider>}
    </section>
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale: id }, Panel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, order: 20, locale: id, label: () => t('title'),
  }, Mark))
}
