/** Environment variables panel, as Dify's: values shared by every node through `{{#env.NAME#}}`, with secrets kept out of exports. */
import { useState, useSyncExternalStore } from 'react'
import css from './Editor.module.css'
import { renameReferences } from './graph.ts'
import type { EditorKey } from './locales.ts'
import type { EditorStore } from './store.ts'
import type { EnvironmentVariable } from './types.ts'

const NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/

/** Props of the environment panel. */
export interface EnvironmentPanelProps {
  store: EditorStore
  readonly: boolean
  /** Secret names the Host already holds a value for; their value fields stay empty. */
  configuredSecrets: readonly string[]
  t: (key: EditorKey) => string
  close: () => void
}

/**
 * List, add, edit and delete environment variables.
 * @param props - store, secrets already set, copy and close callback.
 * @returns the panel.
 */
export function EnvironmentPanel({ store, readonly, configuredSecrets, t, close }: EnvironmentPanelProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const variables = snapshot.document.workflow.environment_variables
  const [editing, setEditing] = useState<{ index: number | null; variable: EnvironmentVariable } | null>(null)
  const save = (index: number | null, variable: EnvironmentVariable) => {
    const previous = index === null ? undefined : variables[index]
    store.updateDocument((document) => {
      const list = document.workflow.environment_variables
      const next = index === null ? [...list, variable] : list.map((item, at) => at === index ? variable : item)
      // Renaming rewrites every reference, as Dify does.
      const graph = previous && previous.name !== variable.name
        ? { ...document.workflow.graph, nodes: renameReferences(document.workflow.graph.nodes, ['env', previous.name], ['env', variable.name]) }
        : document.workflow.graph
      return { ...document, workflow: { ...document.workflow, environment_variables: next, graph } }
    })
    setEditing(null)
  }
  const remove = (index: number) => {
    store.updateDocument(document => ({ ...document, workflow: { ...document.workflow,
      environment_variables: document.workflow.environment_variables.filter((_item, at) => at !== index) } }))
  }
  return <aside className={css.panel} aria-label={t('environment')}>
    <div className={css.panelHeader}>
      <strong className={css.grow}>{t('environment')}</strong>
      <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button>
    </div>
    <div className={css.panelBody}>
      <p className={css.hint}>{t('environmentHint')}</p>
      {!readonly && <button type="button" className={css.button}
        onClick={() => { setEditing({ index: null, variable: { name: '', value_type: 'string', value: '', description: '' } }) }}>
        + {t('addEnvironment')}</button>}
      {variables.map((variable, index) => <div key={variable.name} className={css.envRow}>
        <span className={css.grow}><code>{variable.name}</code> <span className={css.hint}>{t(`envType.${variable.value_type}`)}</span>
          <span className={css.envValue}>{variable.value_type === 'secret'
            ? configuredSecrets.includes(variable.name) || variable.value ? '••••••' : t('secretUnset') : String(variable.value ?? '')}</span></span>
        {!readonly && <>
          <button type="button" className={css.iconButton} aria-label={`${t('edit')} ${variable.name}`}
            onClick={() => { setEditing({ index, variable: { ...variable, ...variable.value_type === 'secret' ? { value: '' } : {} } }) }}>✎</button>
          <button type="button" className={css.iconButton} aria-label={`${t('delete')} ${variable.name}`} onClick={() => { remove(index) }}>×</button>
        </>}
      </div>)}
    </div>
    {editing && <EnvironmentDialog editing={editing} taken={variables.filter((_item, at) => at !== editing.index).map(item => item.name)}
      secretSet={configuredSecrets.includes(editing.variable.name)} t={t} save={save} close={() => { setEditing(null) }} />}
  </aside>
}

interface EnvironmentDialogProps {
  editing: { index: number | null; variable: EnvironmentVariable }
  taken: readonly string[]
  secretSet: boolean
  t: (key: EditorKey) => string
  save: (index: number | null, variable: EnvironmentVariable) => void
  close: () => void
}

function EnvironmentDialog({ editing, taken, secretSet, t, save, close }: EnvironmentDialogProps) {
  const [variable, setVariable] = useState(editing.variable)
  const value = variable.value === undefined ? '' : String(variable.value)
  const error = !NAME.test(variable.name) ? t('issue.name-invalid') : taken.includes(variable.name) ? t('issue.name-duplicate')
    : variable.value_type === 'number' && (value.trim() === '' || Number.isNaN(Number(value))) ? t('envNumberInvalid') : ''
  const submit = () => {
    if (error) return
    save(editing.index, { ...variable, value: variable.value_type === 'number' ? Number(value) : value })
  }
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <form className={css.dialog} role="dialog" aria-modal="true" aria-label={editing.index === null ? t('addEnvironment') : t('editEnvironment')}
      onSubmit={(event) => { event.preventDefault(); submit() }}>
      <header><h3>{editing.index === null ? t('addEnvironment') : t('editEnvironment')}</h3>
        <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      <div className={css.segment}>{(['string', 'number', 'secret'] as const).map(type => <button key={type} type="button"
        aria-pressed={variable.value_type === type} onClick={() => { setVariable({ ...variable, value_type: type }) }}>{t(`envType.${type}`)}</button>)}</div>
      {variable.value_type === 'secret' && <p className={css.hint}>{t('secretHint')}</p>}
      <label className={css.field}>{t('variableName')}
        <input className={css.input} autoFocus value={variable.name}
          onChange={(event) => { setVariable({ ...variable, name: event.target.value }) }} /></label>
      <label className={css.field}>{t('value')}
        <input className={css.input} type={variable.value_type === 'secret' ? 'password' : 'text'} value={value}
          placeholder={variable.value_type === 'secret' && secretSet ? t('secretKeep') : ''}
          onChange={(event) => { setVariable({ ...variable, value: event.target.value }) }} /></label>
      <label className={css.field}>{t('description')}
        <textarea className={css.textarea} rows={2} value={variable.description ?? ''}
          onChange={(event) => { setVariable({ ...variable, description: event.target.value }) }} /></label>
      {error && variable.name !== '' && <p role="alert" className={css.error}>{error}</p>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} onClick={close}>{t('cancel')}</button>
        <button type="submit" className={`${css.button} ${css.primary}`} disabled={error !== ''}>{t('save')}</button>
      </div>
    </form>
  </div>
}
