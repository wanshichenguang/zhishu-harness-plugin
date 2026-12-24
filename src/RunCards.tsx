/** Shared between the desktop and hosted chat. Each adapter supplies only its visible data. */
import { useState, type ReactNode, type SyntheticEvent } from 'react'
import './run-cards.css'

/** Automatic expansion stops once a reader explicitly opens or closes the panel. */
export function useDisclosure(auto: boolean) {
  const [choice, choose] = useState<boolean>()
  const open = choice ?? auto
  return { open, onToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget.open !== open) choose(event.currentTarget.open)
  } }
}

const paths = {
  arrow: 'm9 6 6 6-6 6',
  pulse: 'M2 12h5l3-10 4 20 3-10h5',
  round: 'M12 5a3 3 0 0 0-6 0 4 4 0 0 0-2 6 4 4 0 0 0 1 7 3.5 3.5 0 0 0 7 0V5a3 3 0 0 1 6 0 4 4 0 0 1 2 6 4 4 0 0 1-1 7 3.5 3.5 0 0 1-7 0M8 12a4 4 0 0 0 4-4 4 4 0 0 0 4 4',
  tool: 'm2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5',
  time: 'M8 5h13M8 12h13M8 19h13M3 4h1v2M3 11h1v2M3 18h1v2',
}

function Glyph({ name, size = 15 }: { name: keyof typeof paths; size?: number }) {
  return <svg className={'zr-' + name} width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]}/>
  </svg>
}

type Status = { state: string; label: string }

function State({ state, label }: Status) {
  return <span className="step-status" data-state={state} role="img" aria-label={label} title={label}>
    {state === 'succeeded' ? '✓' : state === 'cancelled' ? '▪' : '!'}
  </span>
}

/** Step counts describe observed executions, including repeated loop iterations. */
export function StepsHeader({ title, state, label, children }: Status & { title: string; children: ReactNode }) {
  return <summary className="zr-header"><State state={state} label={label}/><strong>{title}</strong>{children}<Glyph name="arrow"/></summary>
}

/** Keep each running step and its elapsed time on one line, with an optional live phase. */
export function StepHeader({ title, state, label, elapsed, extra, children }: Status & {
  title: string; elapsed: ReactNode; extra?: ReactNode; children?: ReactNode
}) {
  return <summary className="zr-step">
    <State state={state} label={label}/><strong title={title}>{title}{extra}</strong>
    <span className="step-state" data-state={state}>{label}</span>{elapsed}<Glyph name="arrow" size={13}/>{children}
  </summary>
}

/** Round metadata never includes the answer body. */
export function RoundHeader({ title, name, state, label, elapsed, calls, retry }: Status & {
  title: string; name: string; elapsed?: ReactNode; calls?: string; retry?: string
}) {
  return <summary className="zr-round-header">
    <Glyph name="arrow" size={14}/><strong>{title}</strong>{retry && <span>{retry}</span>}
    <span className="zr-node" title={name}>{name}</span>{calls && <span className="zr-count">{calls}</span>}
    {elapsed}<span data-state={state} className="zr-phase">{label}</span>
  </summary>
}

export type View = 'round' | 'tool' | 'time'

/** Keep tool-only views visible but disabled for a model that did not call tools. */
export function ProcessHeader({ title, rounds, calls, failed, modes, view, choose, canInspect }: {
  title: string; rounds?: string; calls?: string; failed?: string
  modes?: Record<View | 'label', string>; view: View; choose: (view: View) => void; canInspect: boolean
}) {
  return <>
    <summary className="zr-header"><Glyph name="pulse" size={16}/><strong>{title}</strong>
      {rounds && <span>{rounds}</span>}{calls && <span>{calls}</span>}{failed && <span className="zr-errors">{failed}</span>}
      <Glyph name="arrow"/>
    </summary>
    {modes && <div className="zr-modes" role="group" aria-label={modes.label}>
      {(['round', 'tool', 'time'] as const).map(key => (key !== 'round' || rounds) &&
        <button key={key} type="button" disabled={key !== 'round' && !canInspect} aria-pressed={view === key}
          onClick={() => choose(key)}><Glyph name={key} size={13}/>{modes[key]}</button>)}
    </div>}
  </>
}
