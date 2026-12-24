/** Header checklist, as Dify's: a count of nodes with problems and a list that selects the node when clicked. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import css from './Editor.module.css'
import { HeaderIcon } from './HeaderIcons.tsx'
import { NodeGlyph } from './NodeGlyph.tsx'
import { checklist, issueField, type ChecklistItem } from './checklist.ts'
import type { EditorKey } from './locales.ts'
import { documentScope, type EditorStore } from './store.ts'
import type { EditorNode } from './types.ts'

/** Props of the checklist button. */
export interface ChecklistButtonProps {
  store: EditorStore
  /** Check for running on the platform, where local-only nodes are problems. */
  platform?: boolean | undefined
  t: (key: EditorKey) => string
}

/**
 * Checklist button with its problem list.
 * @param props - store, run place and copy.
 * @returns the button and, while open, the list.
 */
export function ChecklistButton({ store, platform = false, t }: ChecklistButtonProps) {
  const validation = useSyncExternalStore(store.subscribe, store.getValidationDocument)
  const graph = validation.workflow.graph
  const items = useMemo(() => checklist(graph, documentScope(validation), platform), [validation, platform])
  const [open, setOpen] = useState(false)
  const byId = useMemo(() => open ? new Map(graph.nodes.map(node => [node.id, node])) : null, [open, graph])
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside, true)
    return () => { document.removeEventListener('pointerdown', outside, true) }
  }, [open])
  // A row opens the node and marks the field its first locatable problem lives in.
  const choose = (item: ChecklistItem, node: EditorNode) => {
    const field = item.issues.map(issue => issueField(issue, node)).find(target => target !== undefined) ?? ''
    if (field) store.focus(node.id, field)
    else store.select(node.id)
    setOpen(false)
  }
  return <div ref={root} className={css.headerMenu} onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false) }}>
    <button type="button" className={css.groupButton} aria-expanded={open} aria-label={`${t('checklist')} (${items.length})`} title={t('checklist')}
      onClick={() => { setOpen(!open) }}>
      <HeaderIcon name="checklist" />{items.length > 0 && <span className={css.badge}>{items.length}</span>}
    </button>
    {open && <div className={css.headerPopover} role="dialog" aria-label={t('checklist')}>
      <h4>{t('checklist')}</h4>
      {!items.length && <p className={css.hint}>{t('checklistEmpty')}</p>}
      {items.map(item => <CheckRow key={item.nodeId ?? ''} item={item} node={item.nodeId ? byId?.get(item.nodeId) : undefined}
        choose={choose} t={t} />)}
    </div>}
  </div>
}

interface CheckRowProps {
  item: ChecklistItem
  node: EditorNode | undefined
  choose: (item: ChecklistItem, node: EditorNode) => void
  t: (key: EditorKey) => string
}

function CheckRow({ item, node, choose, t }: CheckRowProps) {
  return <button type="button" className={css.option} disabled={!node} onClick={node && (() => { choose(item, node) })}>
    {node && <span className={css.glyph} data-kind={node.data.type}><NodeGlyph type={node.data.type} /></span>}
    <span className={css.checkItem}>
      <strong>{node?.data.title ?? t('workflow')}</strong>
      {item.issues.map(issue => <span key={issue}>{t(`issue.${issue}`)}</span>)}
    </span>
  </button>
}
