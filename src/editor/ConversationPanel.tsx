/** Conversation variables panel of chatflows, as Dify's: values kept for the whole conversation and written by the variable assigner. */
import { useState, useSyncExternalStore } from 'react'
const randomUUID = () => crypto.randomUUID()
import css from './Editor.module.css'
import { renameReferences } from './graph.ts'
import type { EditorKey } from './locales.ts'
import type { EditorStore } from './store.ts'
import type { ConversationVariable, Json } from './types.ts'

const NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/
/** Dify's conversation variable types, in its order. */
export const CONVERSATION_TYPES = ['string', 'number', 'boolean', 'object', 'array[string]', 'array[number]', 'array[boolean]',
  'array[object]'] as const
type ValueType = ConversationVariable['value_type']

const parse = (text: string): unknown => { try { return JSON.parse(text) } catch { return undefined } }
const isObject = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value)
const ELEMENT: Record<string, (value: unknown) => boolean> = { string: value => typeof value === 'string',
  number: value => typeof value === 'number', boolean: value => typeof value === 'boolean', object: isObject }
/** Starting text of a default value for a type. */
const blank = (type: ValueType) => type === 'string' ? '' : type === 'number' ? '0' : type === 'boolean' ? 'false' : type === 'object' ? '{}' : '[]'
const show = (variable: ConversationVariable) => typeof variable.value === 'string' ? variable.value : JSON.stringify(variable.value)

/**
 * Read a default value typed as text.
 * @param type - variable type.
 * @param text - what the user typed.
 * @returns the value, or `undefined` when the text does not fit the type.
 */
export function conversationValue(type: ValueType, text: string): Json | undefined {
  if (type === 'string') return text
  const value = parse(text)
  if (type === 'number') return typeof value === 'number' ? value : undefined
  if (type === 'boolean') return typeof value === 'boolean' ? value : undefined
  if (type === 'object') return isObject(value) ? value as Json : undefined
  const element = ELEMENT[type.slice(6, -1)] as (value: unknown) => boolean
  return Array.isArray(value) && value.every(element) ? value as Json : undefined
}

/** Props of the conversation variable panel. */
export interface ConversationPanelProps {
  store: EditorStore
  readonly: boolean
  t: (key: EditorKey) => string
  close: () => void
}

/**
 * List, add, edit and delete conversation variables.
 * @param props - store, copy and close callback.
 * @returns the panel.
 */
export function ConversationPanel({ store, readonly, t, close }: ConversationPanelProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const variables = snapshot.document.workflow.conversation_variables ?? []
  const [editing, setEditing] = useState<{ index: number | null; variable: ConversationVariable } | null>(null)
  const save = (index: number | null, variable: ConversationVariable) => {
    const previous = index === null ? undefined : variables[index]
    store.updateDocument((document) => {
      const list = document.workflow.conversation_variables ?? []
      const next = index === null ? [...list, variable] : list.map((item, at) => at === index ? variable : item)
      // Renaming rewrites every reference, as Dify does.
      const graph = previous && previous.name !== variable.name ? { ...document.workflow.graph,
        nodes: renameReferences(document.workflow.graph.nodes, ['conversation', previous.name], ['conversation', variable.name]) }
        : document.workflow.graph
      return { ...document, workflow: { ...document.workflow, conversation_variables: next, graph } }
    })
    setEditing(null)
  }
  const remove = (index: number) => {
    store.updateDocument(document => ({ ...document, workflow: { ...document.workflow,
      conversation_variables: (document.workflow.conversation_variables ?? []).filter((_item, at) => at !== index) } }))
  }
  return <aside className={css.panel} aria-label={t('conversationVariables')}>
    <div className={css.panelHeader}>
      <strong className={css.grow}>{t('conversationVariables')}</strong>
      <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button>
    </div>
    <div className={css.panelBody}>
      <p className={css.hint}>{t('conversationHint')}</p>
      {!readonly && <button type="button" className={css.button} onClick={() => {
        setEditing({ index: null, variable: { id: randomUUID(), name: '', value_type: 'string', value: '', description: '' } })
      }}>+ {t('addConversationVariable')}</button>}
      {variables.map((variable, index) => <div key={variable.id} className={css.envRow}>
        <span className={css.grow}><code>{variable.name}</code> <span className={css.hint}>{variable.value_type}</span>
          <span className={css.envValue}>{show(variable)}</span></span>
        {!readonly && <>
          <button type="button" className={css.iconButton} aria-label={`${t('edit')} ${variable.name}`}
            onClick={() => { setEditing({ index, variable }) }}>✎</button>
          <button type="button" className={css.iconButton} aria-label={`${t('delete')} ${variable.name}`} onClick={() => { remove(index) }}>×</button>
        </>}
      </div>)}
    </div>
    {editing && <ConversationDialog editing={editing} taken={variables.filter((_item, at) => at !== editing.index).map(item => item.name)}
      t={t} save={save} close={() => { setEditing(null) }} />}
  </aside>
}

interface ConversationDialogProps {
  editing: { index: number | null; variable: ConversationVariable }
  taken: readonly string[]
  t: (key: EditorKey) => string
  save: (index: number | null, variable: ConversationVariable) => void
  close: () => void
}

function ConversationDialog({ editing, taken, t, save, close }: ConversationDialogProps) {
  const [variable, setVariable] = useState(editing.variable)
  const [value, setValue] = useState(show(editing.variable))
  const parsed = conversationValue(variable.value_type, value)
  const error = !NAME.test(variable.name) ? t('issue.name-invalid') : taken.includes(variable.name) ? t('issue.name-duplicate')
    : parsed === undefined ? t('conversationValueInvalid') : ''
  const title = editing.index === null ? t('addConversationVariable') : t('editConversationVariable')
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <form className={css.dialog} role="dialog" aria-modal="true" aria-label={title}
      onSubmit={(event) => {
        event.preventDefault()
        if (parsed !== undefined && !error) save(editing.index, { ...variable, value: parsed })
      }}>
      <header><h3>{title}</h3>
        <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      <label className={css.field}>{t('variableName')}
        <input className={css.input} autoFocus value={variable.name}
          onChange={(event) => { setVariable({ ...variable, name: event.target.value }) }} /></label>
      <label className={css.field}>{t('variableType')}
        <select className={css.select} value={variable.value_type} onChange={(event) => {
          const type = event.target.value as ValueType
          setVariable({ ...variable, value_type: type }); setValue(blank(type))
        }}>{CONVERSATION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}</select></label>
      <label className={css.field}>{t('defaultValue')}
        {variable.value_type === 'boolean'
          ? <select className={css.select} value={value} onChange={(event) => { setValue(event.target.value) }}>
            <option value="false">false</option><option value="true">true</option></select>
          : variable.value_type === 'number'
            ? <input className={css.input} inputMode="decimal" value={value} onChange={(event) => { setValue(event.target.value) }} />
            : <textarea className={css.textarea} rows={variable.value_type === 'string' ? 2 : 4} value={value}
              onChange={(event) => { setValue(event.target.value) }} />}</label>
      <label className={css.field}>{t('description')}
        <textarea className={css.textarea} rows={2} value={variable.description}
          onChange={(event) => { setVariable({ ...variable, description: event.target.value }) }} /></label>
      {error && variable.name !== '' && <p role="alert" className={css.error}>{error}</p>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} onClick={close}>{t('cancel')}</button>
        <button type="submit" className={`${css.button} ${css.primary}`} disabled={error !== ''}>{t('save')}</button>
      </div>
    </form>
  </div>
}
