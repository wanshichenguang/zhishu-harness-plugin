/** Node picker opened from a "+": node types grouped as Dify's block selector, with search and keyboard choice. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import css from './Editor.module.css'
import { NodeGlyph } from './NodeGlyph.tsx'
import { nodeSpec, type NodeClass, type NodeSpec } from './specs.ts'
import type { EditorKey } from './locales.ts'

const CLASSES: NodeClass[] = ['start', 'question-understand', 'logic', 'transform', 'utilities', 'agent']

/** Props of the node picker. */
export interface BlockSelectorProps {
  /** Types offered at this position. */
  types: readonly string[]
  docked?: boolean
  /** Screen point the popover opens at. */
  anchor: { x: number; y: number }
  pick: (type: string) => void
  close: () => void
  t: (key: EditorKey) => string
}

/**
 * Popover listing node types by classification.
 * @param props - offered types, anchor and callbacks.
 * @returns the picker.
 */
export function BlockSelector({ types, anchor, pick, close, t, docked }: BlockSelectorProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => CLASSES.map(group => ({ group, types: types.filter(type => nodeSpec(type)?.classification === group
    && t(`node.${type}` as EditorKey).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (nodeSpec(a) as NodeSpec).sort - (nodeSpec(b) as NodeSpec).sort) }))
    .filter(entry => entry.types.length), [types, query, t])
  const flat = groups.flatMap(entry => entry.types)
  useEffect(() => {
    if (docked) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close() }
    document.addEventListener('pointerdown', outside, true)
    return () => { document.removeEventListener('pointerdown', outside, true) }
  }, [close, docked])
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); close() }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(flat.length - 1, index + 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, index - 1)) }
    else if (event.key === 'Enter' && flat[active]) { event.preventDefault(); pick(flat[active]) }
  }
  const left = Math.min(anchor.x, window.innerWidth - 250), top = Math.min(anchor.y, window.innerHeight - 390)
  return <div ref={root} className={css.popover} style={docked ? undefined : { left, top }} role={docked ? 'region' : 'dialog'} aria-label={t('addNode')} onKeyDown={keyDown}>
    <input type="search" autoFocus={!docked} aria-label={t('blockSearch')} placeholder={t('blockSearch')} value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0) }} />
    <div role="listbox" aria-label={t('addNode')}>
      {groups.map(entry => <div key={entry.group} role="group" aria-label={t(`class.${entry.group}`)}>
        <h4>{t(`class.${entry.group}`)}</h4>
        {entry.types.map(type => <button key={type} type="button" role="option" aria-selected={flat[active] === type} className={css.option}
          draggable={!!docked} onDragStart={event=>{
            event.dataTransfer.setData('application/x-zhishu-node',type)
            event.dataTransfer.effectAllowed='copy'
          }} data-kind={type} onClick={() => { pick(type) }}>
          <span className={css.glyph}><NodeGlyph type={type} /></span>{t(`node.${type}` as EditorKey)}
        </button>)}
      </div>)}
      {!flat.length && <p className={css.empty}>{t('blockNone')}</p>}
    </div>
  </div>
}
