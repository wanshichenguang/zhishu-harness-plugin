import { createElement as h, useState, useEffect } from 'react'
import { Workflow } from 'lucide-react'
import { KnowledgePage } from './knowledge/KnowledgePage.tsx'
import * as knowledge from './knowledge/knowledge-locales.ts'
import { Business, Usage, businessZh, businessEn, knowledgeProps } from './business.jsx'
import './style.css'
import * as editorCopy from './editor/locales.ts'
import { studioEn, studioZh } from './studio.jsx'
const id = 'zhishu-platform'
const zh = { ...businessZh, ...studioZh,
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

const Mark = () => <Workflow size={17} aria-hidden="true"/>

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
  function Account() {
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
        else show(await response.json())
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
    const box = { font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid #8886',
      borderRadius: 6, padding: '8px 12px', minWidth: 0 }
    const control = { ...box, cursor: busy ? 'wait' : 'pointer' }
    const label = (key, type) => h('label', { style: { display: 'grid', gap: 6 } }, t(key),
      h('input', { name: key, type, required: true, autoComplete: key === 'email' ? 'username' : 'current-password',
        disabled: busy, style: box }))
    const refresh = h('button', { type: 'button', disabled: busy, style: control,
      onClick: () => send('status') }, t('retry'))
    return h('div', { style: { marginTop: 24, display: 'grid', gap: 16, maxWidth: 680, overflowWrap: 'anywhere' } },
      account && h('small', { style: { opacity: 0.7 } }, account.server),
      error && h('div', { role: 'alert' }, t(error)),
      busy && h('div', { role: 'status' }, t('loading')),
      !account ? !busy && refresh : !account.user
        ? h('form', { style: { display: 'grid', gap: 16, maxWidth: 360 }, onSubmit(event) {
          event.preventDefault()
          const form = event.currentTarget
          const fields = Object.fromEntries(new FormData(form))
          form.elements.namedItem('password').value = ''
          void send('login', fields)
        } }, label('email', 'email'), label('password', 'password'),
        h('button', { type: 'submit', disabled: busy, style: { ...control, color: 'white', background: '#245dc4' } }, t('signIn')))
        : h('div', { style: { display: 'grid', gap: 16 } },
          h('strong', null, account.user.name || account.user.email),
          account.user.name && h('span', null, account.user.email),
          h('div', { style: { display: 'flex', gap: 10 } }, refresh,
            h('button', { type: 'button', disabled: busy, style: control, onClick: () => send('logout') }, t('signOut'))),
          h('strong', null, t('quota')),
          !account.windows ? t('error') : !account.windows.length ? t('none') : account.windows.map(row =>
            h('section', { key: row.seconds, style: { display: 'flex', flexWrap: 'wrap', gap: 12, paddingBottom: 12, borderBottom: '1px solid #8884' } },
              h('span', null, t(row.seconds === 18000 ? 'short' : 'week')),
              ...['remaining', 'used', 'reserved', 'limit'].map(key => h('span', { key }, t(key) + ' ' + row[key])))),
          h('strong', null, t('models')), h('div', null, account.models.join(' · ') || t('none')),
          <Usage key={account.user.email} t={t}/>))
  }
  function Panel() {
    const [kind, select] = useState('workflow')
    const [tab, setTab] = useState('workflow')
    const [running, setRunning] = useState(false)
    const [drafts, update] = useState({ workflow: '', knowledge: '' })
    const value = drafts[kind]
    const disabled = !value?.trim()
    const button = { font: 'inherit', cursor: 'pointer', background: 'transparent', color: 'inherit', border: 0 }
    return h('section', { className: 'zs-main' },
      h('h1', { style: { fontSize: 20, margin: '0 0 18px' } }, t('title')),
      <nav className="zs-nav" aria-label={t('title')}>
        {['workflow','knowledge','gallery','market','plan','account'].map(key =>
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => {
            if (tab !== key && (!running || window.confirm(t('leaveRun')))) setTab(key)
          }}>{t(key)}</button>)}
      </nav>,
      tab === 'account' ? h(Account) : tab === 'knowledge' ? <KnowledgePage {...knowledgeProps} t={kt}/> :
      tab !== 'plan' ? <Business key={tab} tab={tab} t={t} editorT={editorT} running={running} setRunning={setRunning}/> :
      h('div', null, h('nav', { className: 'zs-nav' },
        ...['workflow', 'knowledge'].map(key => h('button', {
          key, type: 'button', 'aria-pressed': kind === key, onClick: () => select(key),
          style: { ...button, padding: '8px 0', borderBottom: kind === key ? '2px solid currentColor' : '2px solid transparent',
            opacity: kind === key ? 1 : 0.7 },
        }, t(key)))),
      h('form', { style: { maxWidth: 760, marginTop: 24, display: 'grid', gap: 12 },
        onSubmit(event) {
          event.preventDefault()
          if (!disabled) ctx.uiWorkspace.startSession(undefined, {
            prompt: [t('prompt'), t(kind + 'Label'), value.trim()].join('\n'), whenDraftExists: 'append',
          })
        } },
      h('label', { htmlFor: id }, t(kind + 'Label')),
      h('textarea', { id, rows: 7, value, placeholder: t(kind + 'Example'),
        onChange: event => update({ ...drafts, [kind]: event.target.value }),
        style: { width: '100%', boxSizing: 'border-box', font: 'inherit', color: 'inherit', background: 'transparent',
          resize: 'vertical', padding: 14, borderRadius: 8, border: '1px solid #8887', lineHeight: 1.6 } }),
      h('button', { type: 'submit', disabled, style: { ...button, justifySelf: 'end', background: '#245dc4',
        color: 'white', padding: '9px 16px', borderRadius: 6, opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'default' : 'pointer' } }, t('draft')))))
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id, locale: id }, Panel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, order: 20, locale: id, label: () => t('title'),
  }, Mark))
}
