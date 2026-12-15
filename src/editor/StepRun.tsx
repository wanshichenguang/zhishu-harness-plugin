/** Single-step runs, as Dify's: the inputs one node reads, prefilled from last-run values. */
import { useState } from 'react'
import css from './Editor.module.css'
import { runsLocally } from './checklist.ts'
import { nodeSpec } from './specs.ts'
import { availableVariables, selectorLabel, selectorType } from './variables.ts'
import type { EditorKey } from './locales.ts'
import type { EditorGraph, Json, VarType, VariableScope } from './types.ts'

/** A last-run value of one node output (Dify's draft variable). */
export interface DraftValue {
  nodeId: string
  name: string
  value: Json
  /** Set by the user rather than by a run. */
  edited: boolean
}

/** One input of a single-step run: `[node id, field]` and its value. */
export interface StepVariable {
  selector: [string, string]
  value: Json
}

interface StepField {
  selector: [string, string]
  type: VarType | undefined
}

/**
 * Inputs a node reads from other nodes, one per `[node, field]`; environment and system values come from the Host.
 * @param graph - workflow graph.
 * @param id - node to run.
 * @param environment - environment variables.
 * @returns the fields with their types where known.
 */
export function stepFields(graph: EditorGraph, id: string, environment: VariableScope): StepField[] {
  const node = graph.nodes.find(item => item.id === id)
  const references = node ? nodeSpec(node.data.type)?.references(node.data) ?? [] : []
  const groups = availableVariables(graph, id, environment)
  const seen = new Set<string>()
  return references.flatMap((selector) => {
    const [source, field] = selector
    if (source === undefined || field === undefined || source === 'env' || source === 'sys' || seen.has(`${source}.${field}`)) return []
    seen.add(`${source}.${field}`)
    return [{ selector: [source, field], type: selectorType(groups, [source, field]) }]
  })
}

const scalar = (type: VarType | undefined) => type === 'string' || type === 'number'
const show = (value: Json | undefined, type: VarType | undefined) =>
  value === undefined ? '' : scalar(type) && (typeof value === 'string' || typeof value === 'number') ? String(value) : JSON.stringify(value, null, 2)

/** Props of the single-step dialog. */
export interface StepRunDialogProps {
  graph: EditorGraph
  nodeId: string
  environment: VariableScope
  /** Last-run values, used as defaults. */
  values: readonly DraftValue[]
  t: (key: EditorKey) => string
  run: (variables: StepVariable[], allowLocal: boolean) => void
  close: () => void
}

/**
 * Ask for the inputs of a single-step run.
 * @param props - graph, node, defaults, copy and callbacks.
 * @returns the dialog.
 */
export function StepRunDialog({ graph, nodeId, environment, values, t, run, close }: StepRunDialogProps) {
  const fields = stepFields(graph, nodeId, environment)
  const node = graph.nodes.find(item => item.id === nodeId)
  const local = node !== undefined && runsLocally(node.data)
  const [texts, setTexts] = useState(() => Object.fromEntries(fields.map(({ selector, type }) => [selector.join('.'),
    show(values.find(item => item.nodeId === selector[0] && item.name === selector[1])?.value, type)])))
  const [allowLocal, setAllowLocal] = useState(false)
  // Empty inputs reach the node as null, as the Host passes missing ones; only text that does not parse blocks the run.
  const value = (text: string, type: VarType | undefined): Json | undefined => {
    if (type === 'string') return text
    if (text.trim() === '') return null
    if (type === 'number') return Number.isNaN(Number(text)) ? undefined : Number(text)
    try { return JSON.parse(text) as Json } catch { return type === undefined || type === 'any' ? text : undefined }
  }
  const parsed = fields.map(({ selector, type }): [StepField['selector'], Json | undefined] => [selector, value(texts[selector.join('.')] ?? '', type)])
  const invalid = parsed.filter(([, value]) => value === undefined).map(([selector]) => selector.join('.'))
  const blocked = invalid.length > 0 || (local && !allowLocal)
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <form className={css.dialog} role="dialog" aria-modal="true" aria-label={`${t('runStep')} · ${node?.data.title ?? nodeId}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (!blocked) run(parsed.map(([selector, value]) => ({ selector, value: value as Json })), allowLocal)
      }}>
      <header><h3>{t('runStep')} · {node?.data.title ?? nodeId}</h3>
        <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      {!fields.length && <p className={css.hint}>{t('noInputs')}</p>}
      {fields.map(({ selector, type }) => {
        const key = selector.join('.')
        const label = selectorLabel(graph, selector)
        return <label key={key} className={css.field}>
          <span>{label} <span className={css.hint}>{type ?? 'any'}</span></span>
          {scalar(type)
            ? <input className={css.input} aria-label={label} value={texts[key]}
              onChange={(event) => { setTexts({ ...texts, [key]: event.target.value }) }} />
            : <textarea className={css.textarea} rows={3} aria-label={label} value={texts[key]}
              onChange={(event) => { setTexts({ ...texts, [key]: event.target.value }) }} />}
          {invalid.includes(key) && <span className={css.error}>{t(type === 'number' ? 'envNumberInvalid' : 'invalidJson')}</span>}
        </label>
      })}
      {local && <label className={css.check}><input type="checkbox" checked={allowLocal} onChange={(event) => { setAllowLocal(event.target.checked) }} />
        {t('allowLocal')}</label>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} onClick={close}>{t('cancel')}</button>
        <button type="submit" className={`${css.button} ${css.primary}`} disabled={blocked}>{t('startRun')}</button>
      </div>
    </form>
  </div>
}
