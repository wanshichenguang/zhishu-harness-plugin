/** Panel fields shared by node panels: variable picker and menu, conditions, model choice, output list. */
const randomUUID = () => crypto.randomUUID()
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import css from './Editor.module.css'
import { NodeGlyph } from './NodeGlyph.tsx'
import { availableVariables, selectorLabel, selectorType, type VariableGroup } from './variables.ts'
import type { EditorKey } from './locales.ts'
import type { EditorGraph, EditorNode, Json, NodeData, Selector, VarType, VariableDescriptor, VariableScope } from './types.ts'
import { text } from './values.ts'

/** One selectable model. */
export interface ModelChoice {
  readonly id: string
  readonly name: string
  readonly input?: readonly string[]
  readonly maxTokens?: number
  readonly reasoning?: { defaultEffort?: string; efforts: readonly {id:string;name:string}[] }
  readonly reasoningAliases?: Record<string,string>
}
/** Models the LLM and Agent nodes may select, grouped by provider. */
export interface ModelChoices {
  readonly groups: readonly { readonly id: string; readonly name: string; readonly models: readonly ModelChoice[] }[]
}

/** A toolbox entry an Agent node may use; skills are pinned to account-local resource IDs. */
export interface AgentChoice {
  readonly id: string
  readonly name: string
  readonly kind: 'mcp' | 'prompt' | 'tool' | 'skill' | 'workflow'
  readonly source?: 'platform' | 'local' | undefined
  readonly slug?: string
  readonly description?: string
  readonly version?: string
  readonly uploaded?: boolean
}
/** A platform knowledge base the signed-in account may retrieve from. */
export interface KnowledgeChoice {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly documents: number
  readonly economy: boolean
  /** Shared by another account and published by an administrator. */
  readonly shared: boolean
}
/** Metadata field of a knowledge base, built-in fields included when the knowledge base enables them. */
export interface KnowledgeField { readonly name: string; readonly type: 'string' | 'number' | 'time' }
/** Platform knowledge offered to Knowledge Retrieval nodes and Agent knowledge resources. */
export interface KnowledgeChoices {
  readonly datasets: readonly KnowledgeChoice[]
  readonly rerankModels: readonly string[]
  readonly fields: (ids: readonly string[]) => Promise<KnowledgeField[]>
}
/** Toolbox entries offered to Agent nodes, how to read a saved prompt, and the account's platform knowledge. */
export type StudioPlugin = {id:string;name:string;issue?:string;inputs:{name:string;label:string;type:string;required:boolean}[];outputs:{name:string;type:string}[]}
export function pluginDefaults(plugin:StudioPlugin) {
  return {workflow_id:plugin.id,title:plugin.name,outputs:plugin.outputs,inputs:plugin.inputs.map(field=>({...field,
    value_selector:field.name.startsWith('sys.')?field.name.split('.'):[] as string[]}))}
}
export interface SkillPlan {
  slug: string
  name: string
  description: string
  files: string[]
  bytes: number
  skipped: number
  digest: string
}
export interface AgentResources {
  readonly skillPicker: {
    load(signal: AbortSignal): Promise<{name:string;description:string;discoveredOnly?:boolean;source:string}[]>
    plan(name: string): Promise<SkillPlan>
    mount(source: {name: string; digest?:string; local?:string}, upload: boolean): Promise<string>
  }
  readonly plugins: readonly StudioPlugin[]
  readonly choices: readonly AgentChoice[]
  readonly readPrompt: (id: string) => Promise<string>
  /** Absent when not signed in to the platform. */
  readonly knowledge?: KnowledgeChoices | undefined
  readonly knowledgeStatus?: string
}

/** What every field of a node panel reads. */
export interface PanelContext {
  graph: EditorGraph
  node: EditorNode
  /** Environment variables, with the conversation variables in a chatflow. */
  environment: VariableScope
  models: ModelChoices | null
  /** Toolbox entries for Agent nodes; `null` while loading or where the host has none. */
  agent: AgentResources | null
  readonly: boolean
  t: (key: EditorKey) => string
  /** Change the node's data. */
  update: (change: (data: NodeData) => NodeData) => void
  /** Field the checklist asked to fix, marked while it is being looked at. */
  attention?: string | undefined
}
const Panel = createContext<PanelContext | null>(null)
/** Provide panel context to fields. */
export const PanelProvider = Panel.Provider
/**
 * Read panel context.
 * @returns the node, graph and editing callbacks.
 */
export function usePanel(): PanelContext { return useContext(Panel) as PanelContext }

/**
 * Change one field of the node's data.
 * @param key - data field.
 * @returns a setter.
 */
export function useField(key: string): (value: Json | undefined) => void {
  const { update } = usePanel()
  return (value) => { update(data => ({ ...data, [key]: value })) }
}

/** Props of a panel section. */
export interface SectionProps {
  title: string
  hint?: string | undefined
  actions?: ReactNode
  children?: ReactNode
  /** Name the field, so a checklist problem can scroll here and mark it. */
  field?: string | undefined
}

/**
 * A titled panel section.
 * @param props - title, optional hint, actions, content and the field it holds.
 * @returns the section.
 */
export function Section({ title, hint, actions, children, field }: SectionProps) {
  const attention = useContext(Panel)?.attention
  return <section className={css.section} aria-label={title} data-field={field}
    data-attention={field !== undefined && attention === field ? true : undefined}>
    <div className={css.fieldTitle}><span>{title}</span>{actions}</div>
    {hint && <p className={css.hint}>{hint}</p>}
    {children}
  </section>
}

const flatten = (variables: readonly VariableDescriptor[], prefix: string[] = []): { path: string[]; type: VarType }[] =>
  variables.flatMap(variable => [{ path: [...prefix, variable.name], type: variable.type },
    ...flatten(variable.children ?? [], [...prefix, variable.name])])

/** Props of the variable menu. */
export interface VariableMenuProps {
  groups: readonly VariableGroup[]
  accept?: ((type: VarType) => boolean) | undefined
  anchor: DOMRect
  pick: (selector: Selector) => void
  close: () => void
}
/**
 * Popover listing the variables a node may read.
 * @param props - variable groups, type filter, anchor and callbacks.
 * @returns the menu.
 */
export function VariableMenu({ groups, accept, anchor, pick, close }: VariableMenuProps) {
  const { t } = usePanel()
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close() }
    document.addEventListener('pointerdown', outside, true)
    return () => { document.removeEventListener('pointerdown', outside, true) }
  }, [close])
  const shown = groups.map(group => ({ group, items: flatten(group.variables)
    .filter(item => (!accept || accept(item.type)) && `${group.title}.${item.path.join('.')}`.toLowerCase().includes(query.trim().toLowerCase())) }))
    .filter(entry => entry.items.length)
  const top = Math.min(anchor.bottom + 4, window.innerHeight - 390)
  const place = { left: Math.min(anchor.left, window.innerWidth - 250), top, width: Math.max(240, anchor.width) }
  return <div ref={root} className={css.popover} style={place}
    role="dialog" aria-label={t('selectVariable')} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <input type="search" autoFocus aria-label={t('searchVariable')} placeholder={t('searchVariable')} value={query} onChange={(event) => { setQuery(event.target.value.replace(/^[/{}]+/, '')) }} />
    {shown.map(({ group, items }) => <div key={group.source} role="group" aria-label={group.title}>
      <h4>{group.title}</h4>
      {items.map(item => <button key={item.path.join('.')} type="button" className={css.option}
        onClick={() => { pick([group.source, ...item.path]) }}>
        <span>{'{x}'}</span><span>{item.path.join('.')}</span><span className={css.optionType}>{item.type}</span>
      </button>)}
    </div>)}
    {!shown.length && <p className={css.empty}>{t('noVariables')}</p>}
  </div>
}

/** Props of the variable picker. */
export interface VariablePickerProps {
  value: Selector | undefined
  change: (selector: Selector) => void
  /** Offer only variables of matching types. */
  accept?: ((type: VarType) => boolean) | undefined
  label?: string | undefined
}

/**
 * Pick one variable the node may read.
 * @param props - current selector, change callback, optional type filter and label.
 * @returns a trigger showing the chosen variable.
 */
export function VariablePicker({ value, change, accept, label }: VariablePickerProps) {
  const { graph, node, environment, readonly, t } = usePanel()
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const groups = useMemo(() => availableVariables(graph, node.id, environment), [graph, node.id, environment])
  const chosen = value && value.length >= 2 ? value : undefined
  const broken = chosen !== undefined && selectorType(groups, chosen) === undefined
  const source = chosen && graph.nodes.find(item => item.id === chosen[0])
  return <>
    <button type="button" className={css.varTrigger} disabled={readonly} data-broken={broken} aria-label={label ?? t('selectVariable')}
      onClick={(event) => { setAnchor(event.currentTarget.getBoundingClientRect()) }}>
      {chosen ? <span className={css.chip} data-kind={source?.data.type}>
        {source && <NodeGlyph type={source.data.type} />}{selectorLabel(graph, chosen)}
      </span> : <span className={css.placeholder}>{t('selectVariable')}</span>}
    </button>
    {anchor && <VariableMenu groups={groups} accept={accept} anchor={anchor} close={() => { setAnchor(null) }}
      pick={(selector) => { change(selector); setAnchor(null) }} />}
  </>
}

/**
 * Named variable mappings (`variables: [{ variable, value_selector }]`) used by code, templates and Agents.
 * @param props - field key.
 * @returns rows of name and variable.
 */
export function VariableMappings({ field = 'variables' }: { field?: string }) {
  const { node, readonly, t } = usePanel()
  const set = useField(field)
  const items = Array.isArray(node.data[field]) ? node.data[field] as { variable: string; value_selector: string[] }[] : []
  const replace = (index: number, item: { variable: string; value_selector: string[] } | null) => {
    set(item === null ? items.filter((_value, at) => at !== index) : items.map((value, at) => at === index ? item : value))
  }
  return <Section title={t('variables')} field={field} actions={!readonly && <button type="button" className={css.link}
    onClick={() => { set([...items, { variable: `arg${items.length + 1}`, value_selector: [] }]) }}>+ {t('addVariable')}</button>}>
    {items.map((item, index) => <div key={index} className={css.row}>
      <input className={`${css.input} ${css.grow}`} style={{ maxWidth: 120 }} aria-label={t('variableName')} value={item.variable} readOnly={readonly}
        onChange={(event) => { replace(index, { ...item, variable: event.target.value }) }} />
      <div className={css.grow}><VariablePicker value={item.value_selector} label={item.variable}
        change={(selector) => { replace(index, { ...item, value_selector: [...selector] }) }} /></div>
      {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { replace(index, null) }}>×</button>}
    </div>)}
  </Section>
}

/** Comparison operators Dify offers per variable type. */
export function operatorsFor(type: VarType | undefined): string[] {
  if (type === 'number' || type === 'integer') return ['=', '≠', '>', '<', '≥', '≤', 'empty', 'not empty']
  if (type === 'boolean') return ['is', 'is not']
  if (type?.startsWith('array')) return ['contains', 'not contains', 'empty', 'not empty']
  if (type === 'object' || type === 'file') return ['empty', 'not empty']
  return ['contains', 'not contains', 'start with', 'end with', 'is', 'is not', 'empty', 'not empty']
}
const valueless = new Set(['empty', 'not empty', 'null', 'not null', 'exists', 'not exists'])

/** One Dify condition: variable, operator and value. */
export interface Condition {
  id: string
  varType: string
  variable_selector: string[]
  comparison_operator: string
  value: string
}

/** Props of the condition list. */
export interface ConditionListProps {
  conditions: Condition[]
  operator: string
  change: (conditions: Condition[]) => void
  changeOperator: (operator: 'and' | 'or') => void
}

/**
 * Condition rows joined by AND or OR, for IF/ELSE cases and loop stop conditions.
 * @param props - conditions, logical operator and change callbacks.
 * @returns the condition editor.
 */
export function ConditionList({ conditions, operator, change, changeOperator }: ConditionListProps) {
  const { graph, node, environment, readonly, t } = usePanel()
  const groups = useMemo(() => availableVariables(graph, node.id, environment), [graph, node.id, environment])
  const replace = (index: number, item: Condition | null) => {
    change(item === null ? conditions.filter((_value, at) => at !== index) : conditions.map((value, at) => at === index ? item : value))
  }
  return <div>
    {conditions.map((condition, index) => {
      const type = selectorType(groups, condition.variable_selector) ?? (condition.varType as VarType)
      return <div key={condition.id}>
        {index > 0 && <button type="button" className={css.link} disabled={readonly} onClick={() => { changeOperator(operator === 'and' ? 'or' : 'and') }}>
          {t(operator === 'or' ? 'or' : 'and')}</button>}
        <div className={css.row}>
          <div className={css.grow}><VariablePicker value={condition.variable_selector}
            change={(selector) => { replace(index, { ...condition, variable_selector: [...selector], varType: selectorType(groups, selector) ?? 'string',
              comparison_operator: operatorsFor(selectorType(groups, selector))[0] as string }) }} /></div>
          <select className={css.select} style={{ width: 110 }} aria-label={t('operator')} disabled={readonly} value={condition.comparison_operator}
            onChange={(event) => { replace(index, { ...condition, comparison_operator: event.target.value }) }}>
            {operatorsFor(type).map(item => <option key={item} value={item}>{t(`comparison.${item}` as EditorKey)}</option>)}
          </select>
          {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} onClick={() => { replace(index, null) }}>×</button>}
        </div>
        {!valueless.has(condition.comparison_operator) && <input className={css.input} aria-label={t('value')} placeholder={t('value')}
          value={condition.value} readOnly={readonly}
          onChange={(event) => { replace(index, { ...condition, value: event.target.value }) }} />}
      </div>
    })}
    {!readonly && <button type="button" className={css.link} onClick={() => {
      change([...conditions, { id: randomUUID(), varType: 'string', variable_selector: [], comparison_operator: 'contains', value: '' }])
    }}>+ {t('addCondition')}</button>}
  </div>
}

/**
 * Model choice for LLM and Agent nodes.
 * @returns a select over the model catalog.
 */
export function ModelField() {
  const { node, models, readonly, t, update } = usePanel()
  const current = node.data.model && typeof node.data.model === 'object' && !Array.isArray(node.data.model) ? node.data.model : {}
  const value = current.provider && current.name ? `${text(current.provider)}\u0000${text(current.name)}` : ''
  const selected = models?.groups.find(group=>group.id===current.provider)?.models.find(item=>item.id===current.name)
  return <Section title={t('model')} field="model" actions={selected?.input &&
    <span className={css.hint}>{t(selected.input.includes('image') ? 'visionAvailable' : 'visionUnavailable')}</span>}>
    <select className={css.select} aria-label={t('model')} disabled={readonly} value={value} onChange={(event) => {
      const [provider = '', name = ''] = event.target.value.split('\u0000')
      const choice = models?.groups.find(g=>g.id===provider)?.models.find(m=>m.id===name)
      const saved=current.completion_params
      const params=saved && typeof saved==='object' && !Array.isArray(saved) ? {...saved} : {}
      const level=params.reasoning_effort
      if (typeof level==='string') {
        const effective=choice?.reasoningAliases?.[level] ?? level
        if (choice?.reasoning?.efforts.some(item=>item.id===effective)) params.reasoning_effort=effective
        else delete params.reasoning_effort
      }
      if (choice?.maxTokens && typeof params.max_tokens==='number') params.max_tokens=Math.min(params.max_tokens,choice.maxTokens)
      update(data => ({ ...data, model: { ...current, provider, name, completion_params:params, ...data.type === 'llm' ? { mode: 'chat' } : {} } }))
    }}>
      <option value="">{t('selectModel')}</option>
      {value && !models?.groups.some(group => group.id === current.provider && group.models.some(item => item.id === current.name))
        && <option value={value}>{text(current.name)}</option>}
      {models?.groups.map(group => <optgroup key={group.id} label={group.name}>
        {group.models.map(item => <option key={item.id} value={`${group.id}\u0000${item.id}`}>{item.name}</option>)}
      </optgroup>)}
    </select>
  </Section>
}

/**
 * Read-only list of what the node outputs.
 * @param props - output descriptors.
 * @returns the output variables section.
 */
export function OutputVariables({ outputs }: { outputs: readonly VariableDescriptor[] }) {
  const { t } = usePanel()
  if (!outputs.length) return null
  return <Section title={t('outputs')}>
    <div className={css.outputList}>
      {flatten(outputs).map(item => <div key={item.path.join('.')} className={css.outputItem}>
        <code style={{ paddingLeft: (item.path.length - 1) * 12 }}>{item.path.at(-1)}</code>
        <span className={css.placeholder}>{item.type}</span>
      </div>)}
    </div>
  </Section>
}
