/** Workflow canvas on React Flow 11: cards, containers, notes, edges with "+", the node picker, menus and shortcuts. */
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import ReactFlow, { Background, BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MiniMap, NodeResizer, Position, ReactFlowProvider,
  SelectionMode, useReactFlow,
  type Connection, type EdgeProps, type NodeChange, type NodeProps, type Edge as FlowEdge, type Node as FlowNode } from 'reactflow'
import 'reactflow/dist/style.css'
import css from './Editor.module.css'
import { BlockSelector } from './BlockSelector.tsx'
import { pluginDefaults,type StudioPlugin } from './fields.tsx'
import { NodeGlyph } from './NodeGlyph.tsx'
import { availableTypes, connect, copyNodes, createNode, insertNode, NODE_WIDTH, pasteNodes, removeEdges, removeNodes, sourceHandles,
  type Clipboard, type InsertAt } from './graph.ts'
import { NodeSearch } from './NodeSearch.tsx'
import { nodeCentre, nodeVisible } from './navigation.ts'
import { layoutGraph } from './layout.ts'
import { selectorLabel } from './variables.ts'
import { nodeSpecs } from './specs.ts'
import { CHAT_MODE, type EditorDocument, type EditorSnapshot, type EditorStore } from './store.ts'
import type { EditorKey } from './locales.ts'
import type { EditorGraph, EditorNode, NodeData } from './types.ts'
import { text } from './values.ts'
import { chatModelDefaults } from '../chat-defaults.ts'

/** Live state of one node during a run, for canvas colors. */
export type NodeRunState = 'waiting' | 'running' | 'succeeded' | 'failed' | 'exception' | 'cancelled'

interface CanvasContext {
  graph: EditorGraph
  readonly: boolean
  run: ReadonlyMap<string, NodeRunState>
  paths?: ReadonlyMap<string, NodeRunState> | undefined
  t: (key: EditorKey) => string
  openPicker: (anchor: { x: number; y: number }, at: InsertAt) => void
  note: (id: string, text: string) => void
}
const Context = createContext<CanvasContext | null>(null)
const useCanvas = () => useContext(Context) as CanvasContext

const OFFERED = Object.keys(nodeSpecs)
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []

/** One-line facts a card shows under its title. */
function summaries(data: NodeData, graph: EditorGraph, t: CanvasContext['t']): { label?: string; text: string }[] {
  const chip = (value: unknown) => {
    const selector = list(value)
    return selector.length >= 2 ? selectorLabel(graph, selector as string[]) : ''
  }
  switch (data.type) {
    case 'start': return list(data.variables).map(item => ({ label: '{x}', text: text(record(item).variable, '') }))
    case 'end': return list(data.outputs).map(item => ({ label: text(record(item).variable, ''), text: chip(record(item).value_selector) }))
    case 'llm': case 'dsh-agent': return record(data.model).name ? [{ text: text(record(data.model).name) }] : []
    case 'code': return [{ text: data.code_language === 'javascript' ? 'JavaScript' : 'Python 3' }]
    case 'http-request': return data.url ? [{ label: text(data.method, 'get').toUpperCase(), text: text(data.url) }] : []
    case 'dsh-browser': return [{label:text(data.page,'main'),text:t('browserStepCount').replace('{n}',String(list(data.actions).length))}]
    case 'dsh-human-review': return [{label:text(record(data.review).tool_name),text:t(data.execute?'reviewExecute':'reviewReturn')}]
    case 'iteration': return chip(data.iterator_selector) ? [{ label: '[ ]', text: chip(data.iterator_selector) }] : []
    case 'loop': return [{ label: '≤', text: text(data.loop_count, '') }]
    case 'variable-aggregator': return list(data.variables).map(item => ({ text: chip(item) })).filter(item => item.text)
    case 'assigner': return list(data.items).map(item => ({ text: chip(record(item).variable_selector) })).filter(item => item.text)
    default: return []
  }
}

/** The port connects existing nodes. Its adjacent menu inserts a new successor. */
function SourcePort({ node, handle, top, isConnectable }: { node: string; handle: string; top?: number; isConnectable: boolean }) {
  const { openPicker, readonly, t } = useCanvas()
  const style = top === undefined ? undefined : { top }
  return <>
    <Handle type="source" position={Position.Right} id={handle} isConnectable={isConnectable}
      title={t('connectNodes')} aria-label={t('connectNodes')} className={`${css.handle} ${css.handleSource}`} style={style} />
    {!readonly && <button type="button" className={`${css.nextMenu} nodrag`} style={style}
      aria-label={t('addAfter')} title={t('addAfter')} onClick={event => {
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        openPicker({ x: rect.right + 12, y: rect.top }, { after: { node, handle } })
      }}>+</button>}
  </>
}

const NodeCard = memo(function NodeCard({ id, data, selected, isConnectable }: NodeProps<{ node: EditorNode }>) {
  const { graph, run, t } = useCanvas()
  const node = data.node
  const handles = sourceHandles(node.data)
  const state = run.get(id)
  const branches = node.data.type === 'if-else'
  const fail = node.data.error_strategy === 'fail-branch'
  const label = (handle: string, index: number) => handle === 'fail-branch' ? t('failBranch') : handle === 'false' ? t('elseCase')
    : !branches ? '' : index === 0 ? t('case') : t('elifCase')
  return <div className={`${css.node} ${selected ? css.selected : ''}`} data-kind={node.data.type} data-run-state={state === 'waiting' ? undefined : state}
    data-waiting={state === 'waiting'} aria-label={node.data.title}>
    {node.data.type !== 'start' && <Handle isConnectable={isConnectable} type="target" position={Position.Left} id="target" className={`${css.handle} ${css.handleTarget}`}
      style={{ top: 22 }} />}
    <div className={css.nodeHeader}>
      <span className={css.glyph}><NodeGlyph type={node.data.type} /></span>
      <span className={css.nodeTitle} title={node.data.title}>{node.data.title}</span>
      {state && state !== 'waiting' && <span className={css.runBadge} role="status">{t(`run.${state}`)}</span>}
    </div>
    <div className={css.nodeBody}>
      {summaries(node.data, graph, t).map((item, index) => <div key={index} className={css.summary}>
        {item.label && <span className={css.summaryLabel}>{item.label}</span>}<span title={item.text}>{item.text}</span>
      </div>)}
    </div>
    {(branches || fail) ? handles.map((handle, index) => <div key={handle} className={css.branchRow}>
      {label(handle, index)}
      <SourcePort isConnectable={isConnectable} node={id} handle={handle} top={12} />
    </div>) : handles.map(handle => <span key={handle}>
      <SourcePort isConnectable={isConnectable} node={id} handle={handle} top={22} />
    </span>)}
    {(record(node.data.retry_config).retry_enabled === true || fail) && <div className={css.markers}>
      {record(node.data.retry_config).retry_enabled === true && <span>{t('retry')}</span>}
    </div>}
    {node.data.desc && <div className={css.nodeDescription}>{node.data.desc}</div>}
  </div>
})

const ContainerNode = memo(function ContainerNode({ id, data, selected, isConnectable }: NodeProps<{ node: EditorNode }>) {
  const { graph, run, readonly, t } = useCanvas()
  const node = data.node
  const empty = !graph.nodes.some(item => item.parentId === id && item.data.type !== 'iteration-start' && item.data.type !== 'loop-start')
  const state = run.get(id)
  return <div className={`${css.container} ${selected ? css.selected : ''}`} data-kind={node.data.type}
    data-run-state={state === 'waiting' ? undefined : state} aria-label={node.data.title}>
    {!readonly && <NodeResizer isVisible={selected} minWidth={420} minHeight={200} />}
    <Handle isConnectable={isConnectable} type="target" position={Position.Left} id="target" className={`${css.handle} ${css.handleTarget}`} style={{ top: 22 }} />
    <div className={css.nodeHeader}>
      <span className={css.glyph}><NodeGlyph type={node.data.type} /></span>
      <span className={css.nodeTitle}>{node.data.title}</span>
      {summaries(node.data, graph, t).map((item, index) => <span key={index} className={css.summary}>
        {item.label && <span className={css.summaryLabel}>{item.label}</span>}<span>{item.text}</span></span>)}
    </div>
    <div className={css.containerArea} />
    {empty && <div className={css.containerHint}>{t('containerHint')}</div>}
    <SourcePort isConnectable={isConnectable} node={id} handle="source" top={22} />
  </div>
})

const EntryNode = memo(function EntryNode({ id, data, isConnectable }: NodeProps<{ node: EditorNode }>) {
  const { t } = useCanvas()
  return <div className={css.entry} data-kind={data.node.data.type} aria-label={t(`node.${data.node.data.type}` as EditorKey)}>
    <span className={css.glyph}><NodeGlyph type={data.node.data.type} /></span>
    <SourcePort isConnectable={isConnectable} node={id} handle="source" />
  </div>
})

const NoteNode = memo(function NoteNode({ id, data, selected }: NodeProps<{ node: EditorNode }>) {
  const { readonly, note, t } = useCanvas()
  return <div className={css.note} data-theme={text(data.node.data.theme, 'yellow')}>
    {!readonly && <NodeResizer isVisible={selected} minWidth={200} minHeight={100} />}
    <textarea className="nodrag" aria-label={t('addNote')} placeholder={t('notePlaceholder')} readOnly={readonly}
      value={text(data.node.data.text, '')} onChange={(event) => { note(id, event.target.value) }} />
  </div>
})

function InsertEdge(props: EdgeProps) {
  const { id, source, target, sourceHandleId, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected } = props
  const { openPicker, readonly, paths, t } = useCanvas()
  const [path, labelX, labelY] = getBezierPath({ sourceX: sourceX - 8, sourceY, targetX: targetX + 8, targetY,
    sourcePosition, targetPosition, curvature: 0.16 })
  const state=paths?.get(id)
  const stroke = selected || state==='running' ? 'var(--accent)' : state==='failed' ? '#f04438'
    : state==='exception' || (state && sourceHandleId==='fail-branch') ? '#f79009' : state==='succeeded' ? '#17b26a' : '#d0d5dd'
  return <>
    <BaseEdge id={id} path={path} style={{ stroke, strokeWidth: state ? 3 : 2 }} />
    {state==='running' && <path d={path} className={css.activePath} fill="none" stroke="var(--dsw-alias-bg-module-platform, #f2f4f7)" strokeWidth={3} pointerEvents="none"/>}
    {state && <path d="M-4,-5 L2,0 L-4,5" transform={`translate(${targetX-11},${targetY})`}
      fill="none" stroke={stroke} strokeWidth={2.5} strokeLinecap="round" pointerEvents="none" data-run-edge={state} />}
    {!readonly && <EdgeLabelRenderer>
      <div className={`${css.edgeLabel} ${css.edgePlus} nodrag nopan`} style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
        <button type="button" className={css.plus} aria-label={t('insertHere')} onClick={(event) => {
          event.stopPropagation()
          openPicker({ x: event.clientX + 12, y: event.clientY - 12 },
            { after: { node: source, handle: sourceHandleId as string }, before: target })
        }}>+</button>
      </div>
    </EdgeLabelRenderer>}
  </>
}

const nodeTypes = { 'custom': NodeCard, 'custom-container': ContainerNode, 'custom-iteration-start': EntryNode, 'custom-loop-start': EntryNode,
  'custom-note': NoteNode }
const edgeTypes = { custom: InsertEdge }

/** Props of the canvas. */
export interface CanvasProps {
  store: EditorStore
  snapshot: EditorSnapshot
  plugins:readonly StudioPlugin[]
  readonly: boolean
  /** Node states of the run being shown. */
  run?: ReadonlyMap<string, NodeRunState> | undefined
  paths?: ReadonlyMap<string, NodeRunState> | undefined
  preview?: boolean | undefined
  t: (key: EditorKey) => string
  /** "Run this step" from a node's menu; absent where single-step runs are unavailable. */
  runStep?: ((id: string) => void) | undefined
  /** Extra controls shown with the zoom tools. */
  children?: ReactNode
}

type Picker = { anchor: { x: number; y: number }; at: InsertAt | { free: { x: number; y: number } } }
type Menu = { x: number; y: number; flow: { x: number; y: number }; node?: string | undefined }

/**
 * Editable workflow canvas.
 * @param props - store, snapshot, run states and copy.
 * @returns the canvas with its tools.
 */
export function Canvas(props: CanvasProps) {
  return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>
}

function Inner({ store, snapshot, readonly, run, paths, preview, t, runStep, children, plugins }: CanvasProps) {
  const flow = useReactFlow()
  const graph = snapshot.document.workflow.graph
  const [measured, setMeasured] = useState<ReadonlyMap<string, { width: number; height: number }>>(new Map())
  const [picker, setPicker] = useState<Picker | null>(null)
  const [library, setLibrary] = useState(() => window.innerWidth >= 1100)
  useEffect(() => {
    if (snapshot.selected) setLibrary(false)
  }, [snapshot.selected])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [hand, setHand] = useState(true)
  const [minimap, setMinimap] = useState(true)
  const [search, setSearch] = useState(false)
  const clipboard = useRef<Clipboard | null>(null)
  const dragOrigin = useRef<EditorDocument | null>(null)
  const runStates = run ?? new Map<string, NodeRunState>()

  const nodes = useMemo((): FlowNode[] => graph.nodes.map((node) => {
    const container = node.data.type === 'iteration' || node.data.type === 'loop'
    const entry = node.type === 'custom-iteration-start' || node.type === 'custom-loop-start'
    const size = measured.get(node.id)
    return { id: node.id, type: container ? 'custom-container' : node.type, position: node.position, data: { node },
      selected: snapshot.selected === node.id, draggable: !readonly && !entry, selectable: !entry, connectable: !readonly,
      ...node.parentId ? { parentNode: node.parentId, extent: 'parent' as const } : {},
      ...container || node.type === 'custom-note' ? { style: { width: node.width ?? 420, height: node.height ?? 200 }, zIndex: 0 } : { zIndex: node.parentId ? 1002 : 1 },
      ...size ? { width: size.width, height: size.height } : {} }
  }), [graph.nodes, snapshot.selected, measured, readonly])
  const nestedIds = useMemo(()=>new Set(graph.nodes.filter(node=>node.parentId).map(node=>node.id)),[graph.nodes])
  const edges = useMemo((): FlowEdge[] => graph.edges.map(item => ({ id: item.id, source: item.source, target: item.target,
    sourceHandle: item.sourceHandle, targetHandle: item.targetHandle, type: 'custom', selected: item.id === selectedEdge,
    zIndex: nestedIds.has(item.source) ? 1002 : 0 })), [graph.edges,nestedIds,selectedEdge])

  const openPicker = useCallback((anchor: { x: number; y: number }, at: InsertAt) => { setMenu(null); setPicker({ anchor, at }) }, [])
  const note = useCallback((id: string, text: string) => { store.updateNode(id, data => ({ ...data, text })) }, [store])
  const context = useMemo((): CanvasContext => ({ graph, readonly, run: runStates, paths, t, openPicker, note }),
    [graph, readonly, runStates, paths, t, openPicker, note])

  const onNodesChange = (changes: NodeChange[]) => {
    const moved = new Map<string, { x: number; y: number }>()
    const sizes = new Map(measured)
    let resized = false
    for (const change of changes) {
      if (change.type === 'position' && change.position) moved.set(change.id, change.position)
      if (change.type === 'dimensions' && change.dimensions) {
        if (change.resizing !== undefined) {
          // A resizer drag changes the stored frame of a container or note.
          store.apply(current => ({ ...current, nodes: current.nodes.map(item => item.id === change.id
            ? { ...item, width: change.dimensions?.width, height: change.dimensions?.height } : item) }))
        } else { sizes.set(change.id, change.dimensions); resized = true }
      }
      if (change.type === 'select' && change.selected) store.select(change.id)
    }
    if (moved.size && !readonly) store.move(moved)
    if (resized) setMeasured(sizes)
  }
  const onConnect = (connection: Connection) => {
    // Read-only nodes are not connectable; React Flow fills every field from the handles, which all have ids.
    const { source, sourceHandle, target } = connection as { source: string; sourceHandle: string; target: string }
    store.apply(current => connect(current, source, sourceHandle, target) ?? current)
  }
  const place = (type: string, at: Picker['at'], pluginId?:string) => {
    const plugin=type==='workflow-call'?plugins.find(item=>item.id===pluginId&&!item.issue):undefined
    if(type==='workflow-call'&&!plugin)return
    const title = plugin?.name??t(`node.${type}` as EditorKey)
    let created = ''
    store.apply((current) => {
      const defaults = plugin?pluginDefaults(plugin):type === 'llm' && snapshot.document.app.mode === CHAT_MODE ? chatModelDefaults() : null
      if ('free' in at) {
        const made = createNode(current, type, title, at.free)
        created = (made[0] as EditorNode).id
        if (defaults && made[0]) Object.assign(made[0].data, defaults)
        return { ...current, nodes: [...current.nodes, ...made] }
      }
      const inserted = insertNode(current, type, title, at)
      created = inserted.id
      if (defaults) {
        const added = inserted.graph.nodes.find(n => n.id === created)
        if (added) Object.assign(added.data,defaults)
      }
      return inserted.graph
    })
    setPicker(null)
    store.select(created)
  }
  const pickerTypes = (at: Picker['at']) => {
    const anchor = 'free' in at ? undefined : graph.nodes.find(node => node.id === at.after?.node)
    const container = graph.nodes.find(node => node.id === anchor?.parentId)
    return availableTypes(OFFERED, container, graph, snapshot.document.app.mode === CHAT_MODE)
  }
  const removeSelected = () => {
    if (readonly) return
    if (selectedEdge) { store.apply(current => removeEdges(current, [selectedEdge])); setSelectedEdge(null) }
    else if (snapshot.selected) { store.apply(current => removeNodes(current, [snapshot.selected as string])); store.select(null) }
  }
  const paste = (at?: { x: number; y: number }) => {
    const copied = clipboard.current
    if (readonly || !copied?.nodes.length) return
    const first = copied.nodes.find(node => !node.parentId || !copied.nodes.some(item => item.id === node.parentId))
    const offset = at && first ? { x: at.x - first.position.x, y: at.y - first.position.y } : { x: 40, y: 40 }
    let pasted: string[] = []
    store.apply((current) => { const result = pasteNodes(current, copied, offset); pasted = result.pasted; return result.graph })
    if (pasted[0]) store.select(pasted[0])
  }
  const copy = (id = snapshot.selected) => { if (id) clipboard.current = copyNodes(graph, [id]) }
  const addNote = (position: { x: number; y: number }) => {
    store.apply(current => ({ ...current, nodes: [...current.nodes, { id: `${Date.now()}`, type: 'custom-note', position, width: 240, height: 120,
      data: { type: '', title: '', desc: '', text: '', theme: 'yellow', author: '', showAuthor: false } }] }))
  }
  const centre = () => {
    const box = (wrapper.current as HTMLDivElement).getBoundingClientRect()
    return flow.screenToFlowPosition({ x: box.left + box.width / 2 - 120, y: box.top + box.height / 2 - 40 })
  }
  const wrapper = useRef<HTMLDivElement>(null)
  // Ctrl/Cmd+K opens the node search wherever the editor has focus, except while typing in a field.
  useEffect(() => {
    const jump = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
      // A key event aimed at the window or the document has no field to respect.
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true]')) return
      event.preventDefault()
      setSearch(true)
    }
    window.addEventListener('keydown', jump)
    return () => { window.removeEventListener('keydown', jump) }
  }, [])
  useEffect(()=>{
    if(!preview) return
    setLibrary(false)
    let frame=requestAnimationFrame(()=>{
      frame=requestAnimationFrame(()=>{ void flow.fitView({padding:0.16,maxZoom:1}) })
    })
    return ()=>cancelAnimationFrame(frame)
  },[preview])
  // A node selected elsewhere — the checklist, the run panel, the search palette — scrolls into view when it is not.
  useEffect(() => {
    const id = snapshot.selected
    const box = wrapper.current?.getBoundingClientRect()
    const selected = graph.nodes.find(item => item.id === id)
    if (!selected || !box) return
    const size = measured.get(selected.id) ?? { width: selected.width ?? NODE_WIDTH, height: selected.height ?? 80 }
    const viewport = flow.getViewport()
    if (nodeVisible(viewport, { width: box.width, height: box.height }, selected, size)) return
    const centrePoint = nodeCentre(selected, size)
    flow.setCenter(centrePoint.x, centrePoint.y, { zoom: viewport.zoom, duration: 200 })
  }, [snapshot.selected])
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable=true]')) return
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    if (key === 'delete' || key === 'backspace') { event.preventDefault(); removeSelected() }
    else if (mod && key === 'z' && !event.shiftKey) { event.preventDefault(); if (!readonly) store.undo() }
    else if (mod && (key === 'y' || (key === 'z' && event.shiftKey))) { event.preventDefault(); if (!readonly) store.redo() }
    else if (mod && key === 'c') copy()
    else if (mod && key === 'v') { event.preventDefault(); paste() }
    else if (mod && key === 'd') { event.preventDefault(); copy(); paste() }
    else if (mod && key === 'o') { event.preventDefault(); if (!readonly) store.apply(layoutGraph) }
    else if (!mod && key === 'v') setHand(false)
    else if (!mod && key === 'h') setHand(true)
  }
  const contextMenu = (event: MouseEvent, node?: string) => {
    event.preventDefault()
    setPicker(null)
    setMenu({ x: event.clientX, y: event.clientY, node, flow: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }) })
  }
  const menuNode = graph.nodes.find(node => node.id === menu?.node)

  return <Context.Provider value={context}>
    <div ref={wrapper} className={css.canvas} tabIndex={0} onKeyDown={keyDown} aria-label={t('addNode')}>
      <div className={css.flowArea} data-library={library && !readonly}
        onDragOver={event=>{
          if(readonly || !event.dataTransfer.types.includes('application/x-zhishu-node')) return
          event.preventDefault()
          event.dataTransfer.dropEffect='copy'
        }}
        onDrop={event=>{
          if(readonly) return
          const type=event.dataTransfer.getData('application/x-zhishu-node')
          const free=flow.screenToFlowPosition({x:event.clientX,y:event.clientY})
          if(!pickerTypes({free}).includes(type)) return
          event.preventDefault()
          place(type,{free},event.dataTransfer.getData('application/x-zhishu-plugin'))
        }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange} onConnect={onConnect}
        onlyRenderVisibleElements={nodes.length>100}
        onNodeDragStart={() => { dragOrigin.current = store.getSnapshot().document }}
        onNodeDragStop={() => { store.commit(dragOrigin.current as EditorDocument); dragOrigin.current = null }}
        onNodeClick={(_event, node) => { setSelectedEdge(null); store.select(node.id) }}
        onEdgeClick={(_event, edge) => { setSelectedEdge(edge.id); store.select(null) }}
        onPaneClick={() => { setSelectedEdge(null); setMenu(null); store.select(null) }}
        onPaneContextMenu={(event) => { contextMenu(event) }} onNodeContextMenu={(event, node) => { contextMenu(event, node.id) }}
        onMoveEnd={(_event, viewport) => { if (!preview) store.setViewport(viewport) }}
        defaultViewport={graph.viewport ?? { x: 0, y: 0, zoom: 0.8 }} minZoom={0.25} maxZoom={2}
        deleteKeyCode={null} selectionKeyCode={null} multiSelectionKeyCode={null} selectNodesOnDrag={false}
        panOnDrag={hand ? true : [1, 2]} selectionOnDrag={!hand} selectionMode={SelectionMode.Partial} panOnScroll={!hand}
        nodesDraggable={!readonly} nodesConnectable={!readonly} elementsSelectable proOptions={{ hideAttribution: true }}>
        <Background gap={[14, 14]} size={2} color="#d0d5dd" />
        {minimap && <MiniMap pannable zoomable style={{ width: 120, height: 80 }} />}
      </ReactFlow>
      </div>
      {!readonly && <aside className={css.library}>
        <button type="button" className={css.addNodeTool} aria-label={t('addNode')} aria-expanded={library} onClick={() => setLibrary(value => !value)}>
          {t('addNode')} <span>{library ? '−' : '+'}</span>
        </button>
        {library && <BlockSelector docked types={pickerTypes({free:{x:0,y:0}})} anchor={{x:0,y:0}} t={t} close={() => setLibrary(false)}
          plugins={plugins} pick={(type,key) => {
            const point = centre()
            while (graph.nodes.some(node => Math.abs(node.position.x - point.x) < NODE_WIDTH && Math.abs(node.position.y - point.y) < 110)) point.y += 130
            place(type, {free:point},key)
            if ((wrapper.current?.clientWidth ?? 0) < 800) setLibrary(false)
          }}/>}
      </aside>}
      <div className={css.operator}>
        {!readonly && <div className={css.toolGroup}>
          <button type="button" className={css.tool} aria-label={t('addNote')} title={t('addNote')} onClick={() => { addNote(centre()) }}>✎</button>
        </div>}
        <div className={css.toolGroup}>
          {/* Searching is a reading aid, so it stays in a preview without editing. */}
          <button type="button" className={css.tool} aria-label={t('blockSearch')} title={`${t('blockSearch')} (Ctrl/⌘ K)`}
            onClick={() => { setSearch(true) }}>⌕</button>
        </div>
        <div className={css.toolGroup}>
          <button type="button" className={css.tool} aria-pressed={!hand} aria-label={t('pointer')} title={t('pointer')} onClick={() => { setHand(false) }}>↖</button>
          <button type="button" className={css.tool} aria-pressed={hand} aria-label={t('hand')} title={t('hand')} onClick={() => { setHand(true) }}>✋</button>
          {!readonly && <button type="button" className={css.tool} aria-label={t('layout')} title={t('layout')} onClick={() => { store.apply(layoutGraph) }}>⊞</button>}
        </div>
        <div className={css.toolGroup}>
          <button type="button" className={css.tool} aria-label={t('zoomOut')} title={t('zoomOut')} onClick={() => {  flow.zoomOut() }}>−</button>
          <button type="button" className={css.tool} aria-label={t('fitView')} title={t('fitView')} onClick={() => { void flow.fitView({ padding: 0.2 }) }}>⤢</button>
          <button type="button" className={css.tool} aria-label={t('zoomIn')} title={t('zoomIn')} onClick={() => {  flow.zoomIn() }}>+</button>
          <button type="button" className={css.tool} aria-pressed={minimap} aria-label={t('minimap')} title={t('minimap')} onClick={() => { setMinimap(!minimap) }}>▣</button>
        </div>
        {!readonly && <div className={css.toolGroup}>
          <button type="button" className={css.tool} disabled={!snapshot.canUndo} aria-label={t('undo')} title={t('undo')} onClick={() => { store.undo() }}>↶</button>
          <button type="button" className={css.tool} disabled={!snapshot.canRedo} aria-label={t('redo')} title={t('redo')} onClick={() => { store.redo() }}>↷</button>
        </div>}
        {children}
      </div>
      {search && <NodeSearch graph={graph} t={t} close={() => { setSearch(false) }}
        pick={(id) => { setSelectedEdge(null); store.select(id) }} />}
      {picker && <BlockSelector types={pickerTypes(picker.at)} anchor={picker.anchor} t={t} close={() => { setPicker(null) }}
        plugins={plugins} pick={(type,key) => { place(type, picker.at,key) }} />}
      {menu && <div className={css.contextMenu} role="menu" style={{ left: menu.x, top: menu.y }} onPointerLeave={() => { setMenu(null) }}>
        {menuNode ? <>
          {runStep && <button type="button" role="menuitem" onClick={() => { setMenu(null); runStep(menuNode.id) }}>{t('runStep')}</button>}
          <button type="button" role="menuitem" disabled={menuNode.data.type === 'start'} onClick={() => { copy(menuNode.id); setMenu(null) }}>{t('copy')}</button>
          {!readonly && <button type="button" role="menuitem" disabled={menuNode.data.type === 'start'}
            onClick={() => { copy(menuNode.id); paste(); setMenu(null) }}>{t('duplicate')}</button>}
          {!readonly && <button type="button" role="menuitem" disabled={menuNode.data.type === 'start'}
            onClick={() => { store.apply(current => removeNodes(current, [menuNode.id])); setMenu(null) }}>{t('delete')}</button>}
        </> : !readonly && <>
          <button type="button" role="menuitem" onClick={() => { setPicker({ anchor: { x: menu.x, y: menu.y }, at: { free: menu.flow } }); setMenu(null) }}>{t('addNode')}</button>
          <button type="button" role="menuitem" onClick={() => { addNote(menu.flow); setMenu(null) }}>{t('addNote')}</button>
          <button type="button" role="menuitem" disabled={!clipboard.current} onClick={() => { paste(menu.flow); setMenu(null) }}>{t('paste')}</button>
        </>}
      </div>}
    </div>
  </Context.Provider>
}
