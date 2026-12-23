/** Right-hand panel of the selected node: title, description, Settings / Last run, retry, error handling and next steps. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import css from './Editor.module.css'
import { NodeGlyph } from './NodeGlyph.tsx'
import { OutputVariables, PanelProvider, Section, type AgentResources, type ModelChoices, type PanelContext } from './fields.tsx'
import { nodePanels } from './nodePanels.tsx'
import { nodeSpec } from './specs.ts'
import { pruneHandles, sourceHandles } from './graph.ts'
import type { Attention, EditorStore } from './store.ts'
import type { EditorKey } from './locales.ts'
import type { EditorGraph, EditorNode, Json, NodeData, VariableScope } from './types.ts'
import { text } from './values.ts'

const record = (value: unknown): Record<string, Json> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Json> : {}

/** Props of the node panel. */
export interface NodePanelProps {
  store: EditorStore
  graph: EditorGraph
  node: EditorNode
  /** Environment variables, with the conversation variables in a chatflow. */
  environment: VariableScope
  models: ModelChoices | null
  agent: AgentResources | null
  readonly: boolean
  t: (key: EditorKey) => string
  /** Run only this node; absent where single-step runs are unavailable. */
  runStep?: ((id: string) => void) | undefined
  /** Content of the Last run tab. */
  lastRun?: ((id: string) => ReactNode) | undefined
  /** Field the checklist asked to fix for this node. */
  attention?: Attention | null | undefined
}

/**
 * Configuration panel of one node.
 * @param props - node, store and copy.
 * @returns the panel.
 */
export function NodePanel({ store, graph, node, environment, models, agent, readonly, t, runStep, lastRun,
  attention = null }: NodePanelProps) {
  const [tab, setTab] = useState<'settings' | 'last-run'>('settings')
  const panel = useRef<HTMLElement>(null)
  // A checklist problem opens its field: the settings tab, scrolled there, marked for a moment.
  useEffect(() => {
    if (!attention) return
    setTab('settings')
    const target = attention.field
      ? panel.current?.querySelector<HTMLElement>(`[data-field="${attention.field}"]`)
      : null
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
      const timer = setTimeout(() => { store.clearAttention() }, 5000)
      return () => { clearTimeout(timer) }
    }
    return undefined
  }, [attention?.node, attention?.field, store])
  const spec = nodeSpec(node.data.type)
  const Settings = nodePanels[node.data.type]
  // Changing branches (cases or the failure route) drops edges of handles that no longer exist.
  const update = useMemo(() => (change: (data: NodeData) => NodeData) => {
    store.updateNode(node.id, change)
    const current = store.graph
    const pruned = pruneHandles(current)
    if (pruned.edges.length !== current.edges.length) store.apply(() => pruned)
  }, [store, node.id])
  const context: PanelContext = { graph, node, environment, models, agent, readonly, t, update, attention: attention?.field }
  const retry = record(node.data.retry_config)
  const reviewedAgent = node.data.type === 'dsh-agent' && Array.isArray(node.data.tool_reviews) && node.data.tool_reviews.length > 0
  const strategy = typeof node.data.error_strategy === 'string' ? node.data.error_strategy : 'none'
  const next = sourceHandles(node.data).map(handle => ({ handle,
    targets: graph.edges.filter(item => item.source === node.id && item.sourceHandle === handle)
      .map(item => graph.nodes.find(candidate => candidate.id === item.target)).filter(item => item !== undefined) }))
  return <PanelProvider value={context}>
    <aside ref={panel} className={css.panel} aria-label={node.data.title} data-kind={node.data.type}>
      <div className={css.panelHeader}>
        <span className={css.glyph}><NodeGlyph type={node.data.type} /></span>
        <input aria-label={t('title')} value={node.data.title} readOnly={readonly}
          onChange={(event) => { const title = event.target.value; update(data => ({ ...data, title })) }} />
        {runStep && spec && !['start', 'end', 'iteration', 'loop', 'loop-end'].includes(node.data.type) && <button type="button" className={css.iconButton}
          aria-label={t('runStep')} title={t('runStep')} onClick={() => { runStep(node.id); if (lastRun) setTab('last-run') }}>▶</button>}
        <button type="button" className={css.iconButton} aria-label={t('close')} onClick={() => { store.select(null) }}>×</button>
      </div>
      <textarea className={css.panelDescription} rows={1} aria-label={t('description')} placeholder={t('description')} readOnly={readonly}
        value={node.data.desc ?? ''} onChange={(event) => { const desc = event.target.value; update(data => ({ ...data, desc })) }} />
      <div className={css.tabs} role="tablist">
        <button type="button" role="tab" className={css.tab} aria-selected={tab === 'settings'} onClick={() => { setTab('settings') }}>{t('settings')}</button>
        {lastRun && <button type="button" role="tab" className={css.tab} aria-selected={tab === 'last-run'} onClick={() => { setTab('last-run') }}>{t('lastRun')}</button>}
      </div>
      <div className={css.panelBody} role="tabpanel">
        {tab === 'last-run' && lastRun ? lastRun(node.id) : <>
          {Settings ? <Settings /> : <p className={css.hint}>{t('unsupported')}</p>}
          {spec && <OutputVariables outputs={spec.outputs(node.data)} />}
          {spec?.recoverable && <>
            {node.data.type !== 'dsh-browser' && node.data.type !== 'http-request' && !reviewedAgent && <Section title={t('retry')} actions={<input type="checkbox" aria-label={t('retry')} disabled={readonly} checked={retry.retry_enabled === true}
              onChange={(event) => {
                const enabled = event.target.checked
                update(data => ({ ...data,
                  retry_config: { max_retries: 3, retry_interval: 1000, ...record(data.retry_config), retry_enabled: enabled } }))
              }} />}>
              {retry.retry_enabled === true && <div className={css.row}>
                <input className={css.input} type="number" min="1" max="10" aria-label={t('retryTimes')} title={t('retryTimes')} readOnly={readonly}
                  value={Number(retry.max_retries ?? 3)} onChange={(event) => {
                    const count = Math.min(10, Math.max(1, event.target.valueAsNumber || 1))
                    update(data => ({ ...data, retry_config: { ...record(data.retry_config), max_retries: count } }))
                  }} />
                <input className={css.input} type="number" min="0" max="60000" step="100" aria-label={t('retryInterval')} title={t('retryInterval')}
                  readOnly={readonly} value={Number(retry.retry_interval ?? 1000)} onChange={(event) => {
                    const interval = Math.min(60000, Math.max(0, event.target.valueAsNumber || 0))
                    update(data => ({ ...data, retry_config: { ...record(data.retry_config), retry_interval: interval } }))
                  }} />
              </div>}
            </Section>}
            <Section title={t('errorHandling')} hint={t(strategy === 'fail-branch' ? 'errorBranchHint' : strategy === 'default-value' ? 'errorDefaultHint' : 'errorNoneHint')}>
              <select className={css.select} aria-label={t('errorHandling')} disabled={readonly} value={strategy} onChange={(event) => {
                const value = event.target.value
                update((data) => {
                  const { error_strategy: _strategy, default_value: _defaults, ...rest } = data
                  if (value === 'none') return rest
                  return { ...rest, error_strategy: value, ...value === 'default-value'
                    ? { default_value: spec.outputs(data).map(output => ({ key: output.name, type: output.type,
                        value: output.type === 'array[file]' ? [] : output.type === 'number' ? 0 : '' })) } : {} }
                })
              }}>
                <option value="none">{t('errorNone')}</option>
                {(node.data.type!=='dsh-browser'||strategy==='default-value')&&<option value="default-value">{t('errorDefault')}</option>}
                <option value="fail-branch">{t('errorBranch')}</option>
              </select>
              {strategy === 'default-value' && (Array.isArray(node.data.default_value) ? node.data.default_value : []).map((item, index) => {
                const entry = record(item)
                return <div key={index} className={css.row}>
                  <code className={css.grow}>{text(entry.key)}</code>
                  <input className={`${css.input} ${css.grow}`} aria-label={text(entry.key)} readOnly={readonly || entry.type === 'array[file]'}
                    value={entry.type === 'array[file]' ? '[]' : text(entry.value, '')}
                    onChange={(event) => {
                      const text = event.target.value
                      const defaults = (data: NodeData) => Array.isArray(data.default_value) ? data.default_value : []
                      update(data => ({ ...data, default_value: defaults(data).map((value, at) => at === index
                        ? { ...record(value), value: entry.type === 'number' && text !== '' && !Number.isNaN(Number(text)) ? Number(text) : text } : value) }))
                    }} />
                </div>
              })}
            </Section>
          </>}
          {next.length > 0 && <Section title={t('nextStep')} hint={t('nextStepHint')} field="next">
            {next.map(entry => <div key={entry.handle}>
              {next.length > 1 && <div className={css.caseLabel}>{entry.handle === 'fail-branch' ? t('failBranch') : entry.handle === 'false' ? t('elseCase')
                : entry.handle === 'source' ? '' : entry.handle === record((node.data.cases as Json[])[0]).case_id ? t('case') : t('elifCase')}</div>}
              {entry.targets.map(target => <button key={target.id} type="button" className={`${css.nextItem} ${css.option}`} data-kind={target.data.type}
                onClick={() => { store.select(target.id) }}>
                <span className={css.glyph}><NodeGlyph type={target.data.type} /></span>{target.data.title}
              </button>)}
            </div>)}
          </Section>}
        </>}
      </div>
    </aside>
  </PanelProvider>
}
