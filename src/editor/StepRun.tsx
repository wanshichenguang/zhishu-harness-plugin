/** Single-step runs, as Dify's: the inputs one node reads, prefilled from last-run values. */
import { useState } from 'react'
import css from './Editor.module.css'
import { nodeSpec } from './specs.ts'
import { availableVariables, selectorLabel, selectorType } from './variables.ts'
import { fileTypes, pictureTypes, readUploads, type PreviewUpload } from './previewUploads.ts'
import type { InputField } from './StartInputs.tsx'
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
  upload?: InputField | undefined
}

/**
 * Inputs read from earlier nodes, plus message attachments. The host supplies other system values.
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
    if (source === undefined || field === undefined || source === 'env' || (source === 'sys' && field !== 'files') || seen.has(`${source}.${field}`)) return []
    seen.add(`${source}.${field}`)
    const type = selectorType(groups, [source, field])
    const start = graph.nodes.find(item => item.id === source && item.data.type === 'start')
    const upload = start ? (start.data.variables as unknown as InputField[] | undefined)?.find(item => item.variable === field)
      : field === 'files' || field === 'images' ? { variable: source === 'sys' ? 'sys_files' : `${source}.${field}`,
        type: 'file-list', label: field, required: false } : undefined
    return [{ selector: [source, field], type, upload: type === 'file' || type === 'array[file]' ? upload : undefined }]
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
  run: (variables: StepVariable[], files: PreviewUpload[]) => Promise<void>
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
  const [issue, report] = useState('')
  const [busy, wait] = useState(false)
  const [texts, setTexts] = useState(() => Object.fromEntries(fields.map(({ selector, type }) => [selector.join('.'),
    show(values.find(item => item.nodeId === selector[0] && item.name === selector[1])?.value, type)])))
  // Empty inputs reach the node as null, as the Host passes missing ones; only text that does not parse blocks the run.
  const value = (text: string, type: VarType | undefined): Json | undefined => {
    if (type === 'string') return text
    if (text.trim() === '') return null
    if (type === 'number') return Number.isNaN(Number(text)) ? undefined : Number(text)
    try { return JSON.parse(text) as Json } catch { return type === undefined || type === 'any' ? text : undefined }
  }
  const parsed = fields.filter(field => !field.upload).map(({ selector, type }): [StepField['selector'], Json | undefined] =>
    [selector, value(texts[selector.join('.')] ?? '', type)])
  const invalid = parsed.filter(([, value]) => value === undefined).map(([selector]) => selector.join('.'))
  const blocked = busy || invalid.length > 0
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <form className={css.dialog} role="dialog" aria-modal="true" aria-label={`${t('runStep')} · ${node?.data.title ?? nodeId}`}
      onSubmit={async (event) => {
        event.preventDefault()
        if (blocked) return
        const data = new FormData(event.currentTarget)
        wait(true); report('')
        try {
          const files = await readUploads(fields.flatMap(({selector, upload}) => upload ? [{ field: upload,
            files: data.getAll(selector.join('.')).filter((file): file is File => file instanceof File && !!file.name) }] : []), t)
          await run(parsed.map(([selector, value]) => ({ selector, value: value as Json })), files)
        } catch (error) { report(error instanceof Error ? error.message : t('fileReadError')) }
        finally { wait(false) }
      }}>
      <header><h3>{t('runStep')} · {node?.data.title ?? nodeId}</h3>
        <button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      {!fields.length && <p className={css.hint}>{t('noInputs')}</p>}
      {fields.map(({ selector, type, upload }) => {
        const key = selector.join('.')
        const label = selectorLabel(graph, selector)
        return <label key={key} className={css.field}>
          <span>{label} <span className={css.hint}>{type ?? 'any'}</span></span>
          {upload ? <input className={css.input} type="file" name={key} multiple={upload.type === 'file-list'}
            required={upload.required} aria-label={label} disabled={busy}
            accept={upload.variable === 'sys_files' || upload.variable.endsWith('.images') ? pictureTypes.join(',') : fileTypes(upload)} />
            : scalar(type)
            ? <input className={css.input} aria-label={label} value={texts[key]}
              onChange={(event) => { setTexts({ ...texts, [key]: event.target.value }) }} />
            : <textarea className={css.textarea} rows={3} aria-label={label} value={texts[key]}
              onChange={(event) => { setTexts({ ...texts, [key]: event.target.value }) }} />}
          {invalid.includes(key) && <span className={css.error}>{t(type === 'number' ? 'envNumberInvalid' : 'invalidJson')}</span>}
        </label>
      })}
      {issue && <p role="alert" className={css.error}>{issue}</p>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} onClick={close}>{t('cancel')}</button>
        <button type="submit" className={`${css.button} ${css.primary}`} disabled={blocked}>{t('startRun')}</button>
      </div>
    </form>
  </div>
}
