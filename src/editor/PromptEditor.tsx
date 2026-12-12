/** Prompt text with variable chips, as Dify's prompt editor: `{{#node.var#}}` shows as an atomic chip and saves unchanged. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { registerPlainText } from '@lexical/plain-text'
import {
  $createLineBreakNode, $createParagraphNode, $createTextNode, $getNodeByKey, $getRoot, $getSelection, $isLineBreakNode,
  $isRangeSelection, $isTextNode, COMMAND_PRIORITY_HIGH, createEditor, DecoratorNode, KEY_ENTER_COMMAND, type EditorConfig,
  type ElementNode, type LexicalEditor, type LexicalNode, type NodeKey, type SerializedLexicalNode, type Spread, type TextNode,
} from 'lexical'
import css from './Editor.module.css'
import { NodeGlyph } from './NodeGlyph.tsx'
import { usePanel, VariableMenu } from './fields.tsx'
import { availableVariables, selectorLabel, selectorType } from './variables.ts'
import type { Selector } from './types.ts'

/** Dify's variable reference syntax. */
/** Also matches Dify's `{{#context#}}`, the LLM's single-word context marker. */
export const VARIABLE_PATTERN = /\{\{#((?:[a-zA-Z0-9_]{1,50}(?:\.[a-zA-Z_][a-zA-Z0-9_]{0,29}){1,10})|context)#\}\}/g

/** A run of prompt text: plain text or one variable reference. */
export type PromptRun = { text: string } | { selector: Selector }

/**
 * Split prompt text into plain runs and variable references.
 * @param value - prompt text.
 * @returns runs in order.
 */
export function promptRuns(value: string): PromptRun[] {
  const runs: PromptRun[] = []
  let at = 0
  for (const match of value.matchAll(VARIABLE_PATTERN)) {
    if (match.index > at) runs.push({ text: value.slice(at, match.index) })
    runs.push({ selector: (match[1] as string).split('.') })
    at = match.index + match[0].length
  }
  if (at < value.length) runs.push({ text: value.slice(at) })
  return runs
}

type SerializedVariableNode = Spread<{ selector: string[] }, SerializedLexicalNode>

/** One variable reference as an inline chip. */
export class VariableNode extends DecoratorNode<JSX.Element> {
  __selector: Selector

  /** Lexical node type. */
  static override getType(): string { return 'workflow-variable' }

  /**
   * Copy with the same key.
   * @param node - node to copy.
   * @returns the copy.
   */
  static override clone(node: VariableNode): VariableNode { return new VariableNode(node.__selector, node.__key) }

  /**
   * Restore from JSON.
   * @param json - serialized node.
   * @returns the node.
   */
  static override importJSON(json: SerializedVariableNode): VariableNode { return new VariableNode(json.selector) }

  /**
   * @param selector - referenced variable.
   * @param key - Lexical key when cloning.
   */
  constructor(selector: Selector, key?: NodeKey) {
    super(key)
    this.__selector = selector
  }

  /** Serialize. */
  override exportJSON(): SerializedVariableNode {
    return { ...super.exportJSON(), type: 'workflow-variable', version: 1, selector: [...this.__selector] }
  }

  /** Host element of the chip. */
  override createDOM(_config: EditorConfig): HTMLElement {
    const element = document.createElement('span')
    element.setAttribute('contenteditable', 'false')
    element.dataset.variable = this.__selector.join('.')
    return element
  }

  /** The host never changes. */
  override updateDOM(): boolean { return false }

  /** Chips sit in the line. */
  override isInline(): boolean { return true }

  /** Arrows step over a chip and Backspace removes it whole. */
  override isKeyboardSelectable(): boolean { return false }

  /** The saved form. */
  override getTextContent(): string { return `{{#${this.__selector.join('.')}#}}` }

  /** React face. */
  override decorate(): JSX.Element { return <VariableChip selector={this.__selector} /> }
}

function VariableChip({ selector }: { selector: Selector }) {
  const { graph, node, environment, t } = usePanel()
  const groups = useMemo(() => availableVariables(graph, node.id, environment), [graph, node.id, environment])
  const source = graph.nodes.find(item => item.id === selector[0])
  // The context marker is filled from the node's context variable, not from the pool.
  if (selector.length === 1) return <span className={css.chip} data-kind="context" title="{{#context#}}">{t('context')}</span>
  const broken = selectorType(groups, selector) === undefined
  return <span className={css.chip} data-kind={source?.data.type ?? selector[0]} data-broken={broken} title={selector.join('.')}>
    {source && <NodeGlyph type={source.data.type} />}{selectorLabel(graph, selector)}
  </span>
}

/**
 * Write prompt text into the editor.
 * @param value - prompt text.
 */
function $fill(value: string) {
  const root = $getRoot()
  root.clear()
  const paragraph = $createParagraphNode()
  for (const run of promptRuns(value)) {
    if ('selector' in run) { paragraph.append(new VariableNode(run.selector)); continue }
    run.text.split('\n').forEach((line, index) => {
      if (index) paragraph.append($createLineBreakNode())
      if (line) paragraph.append($createTextNode(line))
    })
  }
  root.append(paragraph)
}

const NEWLINE = String.fromCharCode(10)
const lineText = (item: LexicalNode) => $isLineBreakNode(item) ? NEWLINE : item.getTextContent()

/**
 * Read prompt text back; paragraphs a paste may create join with a newline.
 * Lexical wraps inline nodes at the root in a paragraph, and no block decorators are registered, so every root child is an element.
 * @returns prompt text.
 */
function $read(): string {
  return $getRoot().getChildren().map(child => (child as ElementNode).getChildren().map(lineText).join('')).join(NEWLINE)
}

/** Props of the prompt editor. */
export interface PromptEditorProps {
  value: string
  change: (text: string) => void
  label: string
  /** Visible lines; one line refuses Enter. */
  rows?: number
  placeholder?: string | undefined
  /** Open the variable menu at a caret rectangle; `insert` puts the chosen variable in place of the trigger. */
  openMenu: (anchor: DOMRect, insert: (selector: Selector) => void) => void
}

/**
 * Text with variable chips: typing `{{` or `/` opens the variable menu.
 * @param props - text, change callback, label, size and menu opener.
 * @returns the editor.
 */
export function PromptEditor({ value, change, label, rows = 4, placeholder, openMenu }: PromptEditorProps): ReactNode {
  const { readonly } = usePanel()
  const host = useRef<HTMLDivElement>(null)
  const emitted = useRef(value)
  const latest = useRef({ change, openMenu, single: rows === 1 })
  latest.current = { change, openMenu, single: rows === 1 }
  const [empty, setEmpty] = useState(!value)
  const editor = useMemo(() => createEditor({
    namespace: 'workflow-prompt', nodes: [VariableNode], editable: !readonly,
    onError: (error) => { throw error },
  }), [])
  const [decorators, setDecorators] = useState<Record<NodeKey, JSX.Element>>({})

  /** Open the menu when the text before the caret ends with `{{`, or with `/` at a word start. */
  const trigger = (current: LexicalEditor) => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return
    const anchor = selection.anchor.getNode()
    if (!$isTextNode(anchor)) return
    const offset = selection.anchor.offset
    const before = anchor.getTextContent().slice(0, offset)
    const length = before.endsWith('{{') ? 2 : /(^|\s)\/$/.test(before) ? 1 : 0
    if (!length) return
    const key = anchor.getKey()
    const typedTrigger = before.slice(-length)
    const caret = window.getSelection()
    const rect = caret?.rangeCount ? caret.getRangeAt(0).getBoundingClientRect() : undefined
    const box = rect && (rect.width || rect.height) ? rect : (host.current as HTMLDivElement).getBoundingClientRect()
    latest.current.openMenu(box, (selector) => {
      current.update(() => {
        const text = $getNodeByKey(key)
        // The trigger may have been edited away while the menu was open; then there is nothing to replace.
        if (!$isTextNode(text) || text.getTextContent().slice(offset - length, offset) !== typedTrigger) return
        const parts = text.splitText(offset - length, offset)
        const typed = parts[offset - length === 0 ? 0 : 1] as TextNode
        const chip = new VariableNode(selector)
        typed.replace(chip)
        chip.selectNext(0, 0)
      })
      current.focus()
    })
  }

  useLayoutEffect(() => {
    editor.setRootElement(host.current)
    editor.update(() => { $fill(emitted.current) }, { discrete: true, tag: 'external' })
    const stop = [
      registerPlainText(editor),
      registerHistory(editor, createEmptyHistoryState(), 300),
      editor.registerDecoratorListener<JSX.Element>((next) => { setDecorators(next) }),
      editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
        if (!latest.current.single) return false
        event?.preventDefault()
        return true
      }, COMMAND_PRIORITY_HIGH),
      editor.registerUpdateListener(({ editorState, tags, dirtyElements, dirtyLeaves }) => {
        if (tags.has('external') || (!dirtyElements.size && !dirtyLeaves.size)) return
        const text = editorState.read($read)
        setEmpty(!text)
        if (text !== emitted.current) { emitted.current = text; latest.current.change(text) }
        editorState.read(() => { trigger(editor) })
      }),
    ]
    setDecorators(editor.getDecorators<JSX.Element>())
    return () => { for (const dispose of stop) dispose(); editor.setRootElement(null) }
  }, [editor])
  useEffect(() => { editor.setEditable(!readonly) }, [editor, readonly])
  useEffect(() => {
    if (value === emitted.current) return
    emitted.current = value
    setEmpty(!value)
    editor.update(() => { $fill(value) }, { tag: 'external' })
  }, [editor, value])

  return <div className={css.prompt}>
    <div ref={host} className={css.promptInput} contentEditable={!readonly} suppressContentEditableWarning role="textbox"
      aria-multiline={rows > 1} aria-label={label} aria-readonly={readonly} data-single={rows === 1}
      style={rows === 1 ? undefined : { minHeight: `${rows * 1.5}em` }} />
    {empty && placeholder && <div className={css.promptPlaceholder} aria-hidden="true">{placeholder}</div>}
    {Object.entries(decorators).map(([key, face]) => {
      const element = editor.getElementByKey(key)
      return element ? createPortal(face, element, key) : null
    })}
  </div>
}

/** Props of text with variable insertion. */
export interface TextWithVariablesProps {
  value: string
  change: (text: string) => void
  label: string
  rows?: number
  placeholder?: string | undefined
}

/**
 * Text that may contain `{{#node.var#}}` references, shown as chips; typing `{{` or `/` opens the variable menu.
 * @param props - text, change callback, label, size and placeholder.
 * @returns the prompt editor with its variable menu.
 */
export function TextWithVariables(props: TextWithVariablesProps) {
  const { graph, node, environment } = usePanel()
  const groups = useMemo(() => availableVariables(graph, node.id, environment), [graph, node.id, environment])
  const [menu, setMenu] = useState<{ anchor: DOMRect; insert: (selector: Selector) => void } | null>(null)
  return <>
    <PromptEditor {...props} openMenu={(anchor, insert) => { setMenu({ anchor, insert }) }} />
    {menu && <VariableMenu groups={groups} anchor={menu.anchor} close={() => { setMenu(null) }}
      pick={(selector) => { menu.insert(selector); setMenu(null) }} />}
  </>
}
