/** Start node input fields, as Dify's: a field list with a read-only `sys.files`, and a dialog per field with type-specific settings. */
import { useState } from 'react'
import css from './Editor.module.css'
import { CodeField } from './CodeField.tsx'
import { Section, useField, usePanel } from './fields.tsx'
import { isChat } from './variables.ts'
import type { EditorKey } from './locales.ts'
import type { Json } from './types.ts'

/** Field types Dify offers on a workflow's Start node, in its order. */
export const INPUT_TYPES = ['text-input', 'paragraph', 'select', 'number', 'checkbox', 'file', 'file-list', 'json_object'] as const
/** File kinds a file input may accept, with Dify's extensions. */
export const FILE_KINDS = {
  document: ['TXT', 'MD', 'MDX', 'MARKDOWN', 'PDF', 'HTML', 'XLSX', 'XLS', 'DOC', 'DOCX', 'CSV', 'EML', 'MSG', 'PPTX', 'PPT', 'XML', 'EPUB'],
  image: ['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP', 'SVG'],
  audio: ['MP3', 'M4A', 'WAV', 'AMR', 'MPGA'],
  video: ['MP4', 'MOV', 'MPEG', 'WEBM'],
} as const
type FileKind = keyof typeof FILE_KINDS | 'custom'
type UploadMethod = 'local_file' | 'remote_url'

/** One Start input as Dify stores it. */
export interface InputField {
  variable: string
  label: string
  type: string
  required: boolean
  hide?: boolean | undefined
  max_length?: number | undefined
  default?: Json | undefined
  options?: string[] | undefined
  allowed_file_types?: FileKind[] | undefined
  allowed_file_extensions?: string[] | undefined
  allowed_file_upload_methods?: UploadMethod[] | undefined
  json_schema?: string | undefined
}

/** Dify's text-input length default. */
const TEXT_MAX_LENGTH = 48
const NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,59}$/
const fieldsOf = (value: Json | undefined): InputField[] =>
  Array.isArray(value) ? value.filter((item): item is Json & object => !!item && typeof item === 'object' && !Array.isArray(item))
    .map(item => item as unknown as InputField) : []

/**
 * A new field of a type, keeping what still applies from the previous one.
 * @param field - current field.
 * @param type - new type.
 * @returns the field with the type's defaults.
 */
function retype(field: InputField, type: string): InputField {
  const base: InputField = { variable: field.variable, label: field.label, type, required: field.required, hide: field.hide }
  if (type === 'text-input') return { ...base, max_length: TEXT_MAX_LENGTH }
  if (type === 'select') return { ...base, options: field.options ?? [] }
  if (type === 'file' || type === 'file-list') {
    return { ...base, allowed_file_types: ['document'], allowed_file_extensions: [], allowed_file_upload_methods: ['local_file', 'remote_url'],
      ...type === 'file-list' ? { max_length: 5 } : {} }
  }
  return base
}

const typeLabel = (type: string, t: (key: EditorKey) => string) =>
  (INPUT_TYPES as readonly string[]).includes(type) ? t(`input.${type as typeof INPUT_TYPES[number]}`) : type

/**
 * Start node settings: declared inputs and the built-in `sys.files`, with `sys.query` in a chatflow.
 * @returns the panel content.
 */
export function StartPanel() {
  const { node, environment, readonly, t } = usePanel()
  const chat = isChat(environment)
  const set = useField('variables')
  const fields = fieldsOf(node.data.variables)
  const [editing, setEditing] = useState<{ index: number | null; field: InputField } | null>(null)
  const save = (index: number | null, field: InputField) => {
    set((index === null ? [...fields, field] : fields.map((item, at) => at === index ? field : item)) as unknown as Json)
    setEditing(null)
  }
  return <Section title={t('inputFields')} field="inputs" actions={!readonly && <button type="button" className={css.iconButton} aria-label={t('addInput')}
    title={t('addInput')} onClick={() => { setEditing({ index: null, field: retype({ variable: '', label: '', type: 'text-input', required: true }, 'text-input') }) }}>+</button>}>
    {fields.map((field, index) => <div key={`${field.variable}:${index}`} className={css.inputRow}>
      <button type="button" className={css.inputRowMain} disabled={readonly} aria-label={`${t('edit')} ${field.variable}`}
        onClick={() => { setEditing({ index, field }) }}>
        <span className={css.varIcon}>{'{x}'}</span>
        <code>{field.variable}</code>
        {field.label && field.label !== field.variable && <span className={css.hint}>· {field.label}</span>}
        <span className={css.grow} />
        {field.required && <span className={css.badgeMuted}>{t('required')}</span>}
        <span className={css.hint}>{typeLabel(field.type, t)}</span>
      </button>
      {!readonly && <button type="button" className={css.iconButton} aria-label={`${t('removeItem')} ${field.variable}`}
        onClick={() => { set(fields.filter((_item, at) => at !== index) as unknown as Json) }}>×</button>}
    </div>)}
    {chat && <div className={css.inputRow} data-builtin>
      <span className={css.inputRowMain}>
        <span className={css.varIcon}>{'{x}'}</span><code>sys.query</code>
        <span className={css.grow} /><span className={css.hint}>String</span>
      </span>
    </div>}
    <div className={css.inputRow} data-builtin>
      <span className={css.inputRowMain}>
        <span className={css.varIcon}>{'{x}'}</span><code>sys.files</code>{!chat && <span className={css.badgeMuted}>LEGACY</span>}
        <span className={css.grow} /><span className={css.hint}>Array[File]</span>
      </span>
    </div>
    {editing && <InputDialog editing={editing} taken={fields.filter((_item, at) => at !== editing.index).map(item => item.variable)}
      t={t} save={save} close={() => { setEditing(null) }} />}
  </Section>
}

interface InputDialogProps {
  editing: { index: number | null; field: InputField }
  taken: readonly string[]
  t: (key: EditorKey) => string
  save: (index: number | null, field: InputField) => void
  close: () => void
}

function InputDialog({ editing, taken, t, save, close }: InputDialogProps) {
  const [field, setField] = useState(editing.field)
  const [extension, setExtension] = useState('')
  const update = (change: Partial<InputField>) => { setField({ ...field, ...change }) }
  const options = field.options ?? []
  const kinds = field.allowed_file_types ?? []
  const methods = field.allowed_file_upload_methods ?? []
  const extensions = field.allowed_file_extensions ?? []
  const isFile = field.type === 'file' || field.type === 'file-list'
  let schemaError = ''
  if (field.type === 'json_object' && field.json_schema?.trim()) {
    try {
      const schema = JSON.parse(field.json_schema) as { type?: unknown }
      if (schema.type !== 'object') schemaError = t('input.schemaObject')
    } catch { schemaError = t('invalidJson') }
  }
  const error = !NAME.test(field.variable) ? t('issue.name-invalid') : taken.includes(field.variable) ? t('issue.name-duplicate')
    : !field.label.trim() ? t('input.labelRequired')
      : field.type === 'select' && !options.filter(Boolean).length ? t('input.optionRequired')
        : field.type === 'select' && new Set(options).size !== options.length ? t('input.optionRepeat')
          : isFile && !kinds.length ? t('input.fileTypeRequired') : schemaError
  const toggleKind = (kind: FileKind, on: boolean) => {
    update({ allowed_file_types: on ? [...kinds, kind] : kinds.filter(item => item !== kind) })
  }
  const numeric = (value: number) => Number.isNaN(value) ? undefined : value
  const method = methods.length === 2 ? 'both' : methods[0] ?? 'both'
  const title = editing.index === null ? t('input.add') : t('input.edit')
  return <div className={css.backdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <form className={`${css.dialog} ${css.wideDialog}`} role="dialog" aria-modal="true" aria-label={title}
      onSubmit={(event) => { event.preventDefault(); if (!error) save(editing.index, { ...field, label: field.label.trim() }) }}>
      <header><h3>{title}</h3><button type="button" className={css.iconButton} aria-label={t('close')} onClick={close}>×</button></header>
      <div className={css.field}>{t('input.fieldType')}
        <div className={css.typeGrid} role="radiogroup" aria-label={t('input.fieldType')}>{INPUT_TYPES.map(type => <button key={type} type="button"
          role="radio" aria-checked={field.type === type} onClick={() => { setField(retype(field, type)) }}>{t(`input.${type}`)}</button>)}</div>
      </div>
      <label className={css.field}>{t('variableName')}
        <input className={css.input} autoFocus value={field.variable} placeholder={t('input.placeholder')}
          onChange={(event) => { update({ variable: event.target.value.replace(/\s/g, '_') }) }}
          onBlur={() => { if (!field.label && NAME.test(field.variable)) update({ label: field.variable }) }} /></label>
      <label className={css.field}>{t('input.label')}
        <input className={css.input} value={field.label} placeholder={t('input.placeholder')} onChange={(event) => { update({ label: event.target.value }) }} /></label>
      {(field.type === 'text-input' || field.type === 'paragraph') && <label className={css.field}>{t('input.maxLength')}
        <input className={css.input} type="number" min={1} value={field.max_length ?? ''}
          onChange={(event) => { update({ max_length: numeric(event.target.valueAsNumber) }) }} /></label>}
      {field.type === 'select' && <div className={css.field}>{t('input.options')}
        {options.map((option, index) => <div key={index} className={css.row}>
          <input className={`${css.input} ${css.grow}`} aria-label={`${t('input.options')} ${index + 1}`} value={option}
            onChange={(event) => { update({ options: options.map((item, at) => at === index ? event.target.value : item) }) }} />
          <button type="button" className={css.iconButton} aria-label={`${t('removeItem')} ${option}`}
            onClick={() => { update({ options: options.filter((_item, at) => at !== index) }) }}>×</button>
        </div>)}
        <button type="button" className={css.link} onClick={() => { update({ options: [...options, ''] }) }}>+ {t('input.addOption')}</button>
      </div>}
      {field.type === 'text-input' || field.type === 'paragraph' ? <label className={css.field}>{t('input.default')}
        <input className={css.input} value={typeof field.default === 'string' ? field.default : ''} placeholder={t('input.placeholder')}
          onChange={(event) => { update({ default: event.target.value || undefined }) }} /></label>
        : field.type === 'number' ? <label className={css.field}>{t('input.default')}
          <input className={css.input} type="number" value={typeof field.default === 'number' ? field.default : ''}
            onChange={(event) => { update({ default: numeric(event.target.valueAsNumber) }) }} /></label>
          : field.type === 'select' ? <label className={css.field}>{t('input.default')}
            <select className={css.select} value={typeof field.default === 'string' ? field.default : ''}
              onChange={(event) => { update({ default: event.target.value || undefined }) }}>
              <option value="">{t('input.noDefault')}</option>{options.filter(Boolean).map(option => <option key={option} value={option}>{option}</option>)}
            </select></label>
            : field.type === 'checkbox' && <label className={css.check}><input type="checkbox" checked={field.default === true}
              onChange={(event) => { update({ default: event.target.checked || undefined }) }} />{t('input.startChecked')}</label>}
      {isFile && <>
        <div className={css.field}>{t('input.fileTypes')}
          {(Object.keys(FILE_KINDS) as (keyof typeof FILE_KINDS)[]).map(kind => <label key={kind} className={css.fileKind}>
            <input type="checkbox" checked={kinds.includes(kind)} onChange={(event) => { toggleKind(kind, event.target.checked) }} />
            <span><strong>{t(`file.${kind}`)}</strong><span className={css.hint}>{FILE_KINDS[kind].join(', ')}</span></span>
          </label>)}
          <label className={css.fileKind}>
            <input type="checkbox" checked={kinds.includes('custom')} onChange={(event) => { toggleKind('custom', event.target.checked) }} />
            <span><strong>{t('file.custom')}</strong><span className={css.hint}>{t('file.customHint')}</span></span>
          </label>
          {kinds.includes('custom') && <div className={css.row}>
            {extensions.map(item => <span key={item} className={css.chip}>{item}
              <button type="button" className={css.chipRemove} aria-label={`${t('removeItem')} ${item}`} onClick={() => {
                update({ allowed_file_extensions: extensions.filter(value => value !== item) })
              }}>×</button></span>)}
            <input className={css.input} style={{ width: 160 }} aria-label={t('file.extension')} placeholder={t('file.extension')} value={extension}
              onChange={(event) => { setExtension(event.target.value) }} onKeyDown={(event) => {
                if (event.key !== 'Enter' || !extension.trim()) return
                event.preventDefault()
                const value = `.${extension.trim().replace(/^\./, '').toLowerCase()}`
                if (!extensions.includes(value)) update({ allowed_file_extensions: [...extensions, value] })
                setExtension('')
              }} />
          </div>}
        </div>
        <div className={css.field}>{t('input.uploadMethod')}
          <div className={css.segment}>{(['local_file', 'remote_url', 'both'] as const).map(item => <button key={item} type="button"
            aria-pressed={method === item} onClick={() => {
              update({ allowed_file_upload_methods: item === 'both' ? ['local_file', 'remote_url'] : [item] })
            }}>{t(`upload.${item}`)}</button>)}</div>
        </div>
        {field.type === 'file-list' && <label className={css.field}>{t('input.maxUploads')}
          <span className={css.row}>
            <input type="range" className={css.grow} min={1} max={10} value={field.max_length ?? 5} aria-label={t('input.maxUploads')}
              onChange={(event) => { update({ max_length: event.target.valueAsNumber }) }} />
            <span>{field.max_length ?? 5}</span>
          </span></label>}
      </>}
      {field.type === 'json_object' && <div className={css.field}>{t('input.jsonSchema')}
        <CodeField label={t('input.jsonSchema')} language="json" minHeight={120} value={field.json_schema ?? ''}
          change={(value) => { update({ json_schema: value || undefined }) }} /></div>}
      <div className={css.row}>
        <label className={css.check}><input type="checkbox" checked={field.required}
          onChange={(event) => { update({ required: event.target.checked, ...event.target.checked ? { hide: false } : {} }) }} />{t('required')}</label>
        <label className={css.check} title={t('input.hiddenHint')}><input type="checkbox" checked={field.hide === true}
          onChange={(event) => { update({ hide: event.target.checked, ...event.target.checked ? { required: false } : {} }) }} />{t('input.hidden')}</label>
      </div>
      {error && field.variable !== '' && <p role="alert" className={css.error}>{error}</p>}
      <div className={css.dialogActions}>
        <button type="button" className={css.button} onClick={close}>{t('cancel')}</button>
        <button type="submit" className={`${css.button} ${css.primary}`} disabled={error !== ''}>{t('save')}</button>
      </div>
    </form>
  </div>
}
