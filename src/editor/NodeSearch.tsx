/** Palette that jumps to a node by name, as Dify's Ctrl/Cmd+K node search. */
import { useEffect, useMemo, useRef, useState } from 'react'
import css from './Editor.module.css'
import { NodeGlyph } from './NodeGlyph.tsx'
import type { EditorKey } from './locales.ts'
import type { EditorGraph, EditorNode } from './types.ts'

/** Entry nodes and notes are not things a reader jumps to. */
const skip = (node: EditorNode) => node.type === 'custom-note' || node.type === 'custom-iteration-start' || node.type === 'custom-loop-start'

/** Props of the node search palette. */
export interface NodeSearchProps {
  graph: EditorGraph
  t: (key: EditorKey) => string
  /** Jump to a node. */
  pick: (id: string) => void
  close: () => void
}

/**
 * Search box over the list of nodes.
 * @param props - graph, copy and callbacks.
 * @returns the palette.
 */
export function NodeSearch({ graph, t, pick, close }: NodeSearchProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  const nodes = useMemo(() => graph.nodes.filter(node => !skip(node)), [graph.nodes])
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term ? nodes.filter(node => `${node.data.title} ${t(`node.${node.data.type}` as EditorKey)}`.toLowerCase().includes(term)) : nodes
  }, [nodes, query, t])
  // The selection follows the list, so a filter that shortens it never leaves no row active.
  const index = Math.min(active, Math.max(shown.length - 1, 0))
  const choose = (node: EditorNode | undefined) => { if (!node) return; pick(node.id); close() }
  return <div className={css.searchOverlay} role="presentation"
    onPointerDown={(event) => { if (event.target === event.currentTarget) close() }}>
    <div className={css.searchPalette} role="dialog" aria-label={t('blockSearch')}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
      <input ref={input} className={css.searchInput} type="search" aria-label={t('blockSearch')} placeholder={t('blockSearch')}
        value={query} onChange={(event) => { setQuery(event.target.value); setActive(0) }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive(Math.min(index + 1, shown.length - 1)) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(Math.max(index - 1, 0)) }
          else if (event.key === 'Enter') { event.preventDefault(); choose(shown[index]) }
          else if (event.key !== 'Escape') setActive(0)
        }} />
      {shown.length === 0 ? <p className={css.searchEmpty}>{t('blockNone')}</p>
        : <ul className={css.searchList} role="listbox" aria-label={t('blockSearch')}>
          {shown.map((node, row) => <li key={node.id}>
            <button type="button" role="option" aria-selected={row === index} className={css.searchItem}
              onPointerEnter={() => { setActive(row) }} onClick={() => { choose(node) }}>
              <span className={css.glyph} data-kind={node.data.type}><NodeGlyph type={node.data.type} /></span>
              <strong>{node.data.title}</strong>
              <span className={css.searchType}>{t(`node.${node.data.type}` as EditorKey)}</span>
            </button>
          </li>)}
        </ul>}
    </div>
  </div>
}
