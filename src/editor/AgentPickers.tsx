/** Agent node toolbox fields: the capabilities it may use and saved prompts inserted into its instructions. */
import { useEffect, useState, type ReactNode } from 'react'
import css from './Editor.module.css'
import { AgentSkills } from './AgentSkills.tsx'
import { Section, usePanel, type AgentChoice } from './fields.tsx'
import type { Json, NodeData } from './types.ts'

const KINDS = ['skill', 'tool', 'mcp', 'workflow', 'knowledge'] as const
type Kind = typeof KINDS[number]
const supportsDeferred = (kind: Kind) => kind === 'mcp' || kind === 'tool' || kind === 'workflow'

function setDeferred(data: NodeData, id: string, enabled: boolean): NodeData {
  const ids = new Set(Array.isArray(data.deferred_resources) ? data.deferred_resources : [])
  if (enabled) ids.add(id)
  else ids.delete(id)
  const next = { ...data }
  if (ids.size) next.deferred_resources = [...ids]
  else delete next.deferred_resources
  return next
}

/**
 * A modal dialog over the editor; Escape or the backdrop closes it.
 * @param props - title, close callback and content.
 * @returns the dialog.
 */
function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { t } = usePanel()
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <div className={css.dialog} role="dialog" aria-modal="true" aria-label={title}>
      <header><h3>{title}</h3><button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      {children}
    </div>
  </div>
}

/**
 * Capabilities of an Agent node, saved as ids per kind in `resources`.
 * @returns the selected capabilities and the picker.
 */
export function AgentResourcesField() {
  const { node, agent, readonly, t, update } = usePanel()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>('skill')
  const [query, setQuery] = useState('')
  const resources = node.data.resources && typeof node.data.resources === 'object' && !Array.isArray(node.data.resources)
    ? node.data.resources as Record<string, Json> : {}
  const selected = (category: Kind): string[] => Array.isArray(resources[category])
    ? resources[category].filter((id): id is string => typeof id === 'string') : []
  const deferred = new Set(Array.isArray(node.data.deferred_resources) ? node.data.deferred_resources : [])
  const toggle = (category: Kind, id: string, on: boolean) => {
    const next = on ? [...selected(category), id] : selected(category).filter(value => value !== id)
    update(data => {
      const changed: NodeData = { ...(!on && supportsDeferred(category) ? setDeferred(data, id, false) : data),
        resources: { ...resources, [category]: next } }
      if (!on && (category === 'mcp' || category === 'tool') && Array.isArray(data.tool_reviews)) {
        const rules = data.tool_reviews.filter(rule => !rule || typeof rule !== 'object' || Array.isArray(rule) || rule.resource_id !== id)
        if (rules.length) changed.tool_reviews = rules
        else delete changed.tool_reviews
      }
      return changed
    })
  }
  // Knowledge bases come from the platform account; the rest from the toolbox.
  const choices: { id: string; name: string; kind: Kind; source?: AgentChoice['source'] }[] = [
    ...(agent?.choices ?? []).flatMap(item => item.kind === 'prompt' ? [] : [{ ...item, kind: item.kind }]),
    ...(agent?.knowledge?.datasets ?? []).map(item => ({ id: item.id, name: item.name, kind: 'knowledge' as const,
      source: item.shared ? 'platform' as const : undefined })),
  ]
  const matches = choices.filter(item => item.kind === kind && item.name.toLowerCase().includes(query.trim().toLowerCase()))
  const chosen = KINDS.flatMap(category => selected(category).map(id => ({ category, id,
    item: choices.find(value => value.kind === category && value.id === id) })))
  const hint = chosen.some(({ category }) => supportsDeferred(category)) ? t('agentCallHint') : t('agentResourcesHint')
  return <Section title={t('agentResources')} hint={hint} actions={!readonly && <button type="button" className={css.link}
    onClick={() => { setKind('skill'); setOpen(true); setQuery('') }}>+ {t('addCapability')}</button>}>
    {chosen.map(({ category, id, item }) => <div key={`${category}:${id}`} className={css.row}>
      <span className={`${css.chip} ${css.capabilityName}`} title={item?.name ?? id} data-broken={agent !== null && !item}>{t(`resource.${category}`)} · {item?.name ?? id}</span>
      {agent !== null && !item && <span className={css.hint}>{t('resourceMissing')}</span>}
      {supportsDeferred(category) && <select className={`${css.select} ${css.callMode}`} disabled={readonly}
        aria-label={`${t('agentCallMode')} · ${item?.name ?? id}`} value={deferred.has(id) ? 'deferred' : 'direct'}
        onChange={event => {
          const enabled = event.target.value === 'deferred'
          update(data => setDeferred(data, id, enabled))
        }}>
        <option value="direct">{t('agentCallDirect')}</option>
        <option value="deferred">{t('agentCallDeferred')}</option>
      </select>}
      {!readonly && <button type="button" className={css.iconButton} aria-label={`${t('removeResource')} ${item?.name ?? id}`}
        onClick={() => { toggle(category, id, false) }}>×</button>}
    </div>)}
    {open && <Dialog title={t('addCapability')} close={() => { setOpen(false) }}>
      <div className={css.segment}>{KINDS.map(category => <button key={category} type="button" aria-pressed={kind === category}
        onClick={() => { setKind(category); setQuery('') }}>{t(`resource.${category}`)}</button>)}</div>
      {kind === 'knowledge' && <p className={css.hint}>{agent?.knowledge ? t('resourceKnowledgeHint') : agent?.knowledgeStatus ?? t('knowledgeSignIn')}</p>}
      <input type="search" className={css.input} aria-label={t('searchResource')} placeholder={t('searchResource')} value={query}
        onChange={(event) => { setQuery(event.target.value) }} />
      {kind==='skill'?<AgentSkills query={query} selected={selected(kind)} toggle={(id,on)=>toggle(kind,id,on)}/>:
      <div className={css.dialogList}>
        {agent === null ? <p className={css.hint}>{t('resourcesLoading')}</p> : matches.length ? matches.map(item =>
          <label key={item.id} className={css.check}><input type="checkbox" checked={selected(kind).includes(item.id)}
            onChange={(event) => { toggle(kind, item.id, event.target.checked) }} />
          <span className={css.grow}>{item.name}</span><span className={css.hint}>{sourceLabel(item, t)}</span></label>)
          : <p className={css.hint}>{t('noResources')}</p>}
      </div>}
    </Dialog>}
  </Section>
}

const sourceLabel = (item: Pick<AgentChoice, 'source'>, t: (key: 'resourcePlatform' | 'resourceLocal') => string) =>
  item.source === undefined ? '' : t(item.source === 'platform' ? 'resourcePlatform' : 'resourceLocal')

/**
 * Pick a saved prompt, preview it, then append it to or replace the Agent's instructions.
 * @param props - insertion callback receiving the prompt text, whether it replaces, and its id.
 * @returns the trigger and its dialog.
 */
export function PromptPicker({ insert }: { insert: (content: string, replace: boolean, id: string) => void }) {
  const { agent, t } = usePanel()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || !selected || !agent) return
    let active = true
    agent.readPrompt(selected).then((value) => { if (active) setContent(value) },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { active = false }
  }, [open, selected, agent])
  const prompts = (agent?.choices ?? []).filter(item => item.kind === 'prompt' && item.name.toLowerCase().includes(query.trim().toLowerCase()))
  // Append and Replace stay disabled until the preview has loaded.
  const apply = (replace: boolean) => { insert(content as string, replace, selected); setOpen(false) }
  return <>
    <button type="button" className={css.link} onClick={() => { setOpen(true); setSelected(''); setContent(null); setError(''); setQuery('') }}>
      {t('choosePrompt')}</button>
    {open && <Dialog title={t('choosePrompt')} close={() => { setOpen(false) }}>
      <input type="search" className={css.input} aria-label={t('searchResource')} placeholder={t('searchResource')} value={query}
        onChange={(event) => { setQuery(event.target.value) }} />
      <div className={css.dialogList}>
        {agent === null ? <p className={css.hint}>{t('resourcesLoading')}</p> : prompts.length ? prompts.map(item =>
          <button key={item.id} type="button" className={css.option} aria-pressed={selected === item.id}
            onClick={() => { if (selected !== item.id) { setContent(null); setError(''); setSelected(item.id) } }}>{item.name}</button>)
          : <p className={css.hint}>{t('noResources')}</p>}
      </div>
      {error && <p role="alert" className={css.error}>{error}</p>}
      {content !== null && <pre className={css.preview}>{content}</pre>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} disabled={content === null} onClick={() => { apply(false) }}>{t('appendPrompt')}</button>
        <button type="button" className={`${css.button} ${css.primary}`} disabled={content === null} onClick={() => { apply(true) }}>
          {t('replacePrompt')}</button>
      </div>
    </Dialog>}
  </>
}
