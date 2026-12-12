import css from './Editor.module.css'

/** Props of a code field. */
export interface CodeFieldProps {
  value: string
  change: (code: string) => void
  label: string
  /** Highlighting language; unknown languages show plain monospace text. */
  language?: string | undefined
  readonly?: boolean | undefined
  minHeight?: number | undefined
}

/**
 * A code editor field; Tab indents by four spaces.
 * @param props - code, change callback, label, language and size.
 * @returns the field.
 */
export function CodeField({ value, change, label, language, readonly = false, minHeight = 120 }: CodeFieldProps) {
  return <div className={css.codeField} style={{ minHeight }}>
    <pre aria-hidden="true">{value}{' '}</pre>
    <textarea aria-label={label} readOnly={readonly} spellCheck={false} value={value}
      onChange={(event) => { change(event.target.value) }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || readonly) return
        event.preventDefault()
        const element = event.currentTarget, start = element.selectionStart
        change(`${element.value.slice(0, start)}    ${element.value.slice(element.selectionEnd)}`)
        requestAnimationFrame(() => { element.setSelectionRange(start + 4, start + 4) })
      }} />
  </div>
}
