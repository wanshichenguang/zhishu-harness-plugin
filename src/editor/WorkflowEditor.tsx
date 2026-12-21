/** The workflow editor: canvas, selected node panel and the host's header controls, over one editor store. */
import { useSyncExternalStore, type ReactNode } from 'react'
import css from './Editor.module.css'
import { Canvas, type NodeRunState } from './Canvas.tsx'
import { NodePanel } from './NodePanel.tsx'
import type { AgentResources, ModelChoices } from './fields.tsx'
import { documentScope, type EditorStore } from './store.ts'
import type { EditorKey } from './locales.ts'

/** Props of the editor. */
export interface WorkflowEditorProps {
  store: EditorStore
  models: ModelChoices | null
  /** Toolbox entries for Agent nodes. */
  agent?: AgentResources | null | undefined
  readonly: boolean
  t: (key: EditorKey) => string
  /** Node states of the run being shown. */
  run?: ReadonlyMap<string, NodeRunState> | undefined
  paths?: ReadonlyMap<string, NodeRunState> | undefined
  preview?: boolean | undefined
  /** Run only one node; absent where single-step runs are unavailable. */
  runStep?: ((id: string) => void) | undefined
  /** Content of a node's Last run tab. */
  lastRun?: ((id: string) => ReactNode) | undefined
  /** Panels the host shows beside the canvas, such as the run panel. */
  aside?: ReactNode
  /** Extra tools beside the canvas zoom controls, such as the variable inspector toggle. */
  tools?: ReactNode
}

/**
 * Edit a workflow graph.
 * @param props - store, models, copy and run state.
 * @returns the canvas with the selected node's panel.
 */
export function WorkflowEditor({ store, models, agent = null, readonly, t, run, paths, preview, runStep, lastRun, aside, tools }: WorkflowEditorProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const graph = snapshot.document.workflow.graph
  const node = graph.nodes.find(item => item.id === snapshot.selected && item.type !== 'custom-note'
    && item.type !== 'custom-iteration-start' && item.type !== 'custom-loop-start')
  return <div className={css.editor}>
    <Canvas store={store} snapshot={snapshot} plugins={agent?.plugins??[]} readonly={readonly} run={run} paths={paths} preview={preview} t={t} runStep={runStep}>{tools}</Canvas>
    {node && <NodePanel key={node.id} store={store} graph={graph} node={node} environment={documentScope(snapshot.document)}
      models={models} agent={agent} readonly={readonly} t={t} runStep={runStep} lastRun={lastRun}
      attention={snapshot.attention?.node === node.id ? snapshot.attention : null} />}
    {aside}
  </div>
}
