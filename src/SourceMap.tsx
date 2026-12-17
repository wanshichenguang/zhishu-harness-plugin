import { useState, type ReactNode } from 'react'
import './source-map.css'

export type Source = {
  ref: number; document: string; name: string; segment: string; position?: number
  dataset: string; route?: string; content: string; topics: string[]
}

type Labels = {
  sourceGraph: string; sourceText: string; sourceSegment: string; relatedSources: string
  viewSource: string; noTopics: string; topic: string
}

/** The graph and the excerpt share one focused source. Switching sources retains a selected topic when applicable. */
export function SourceMap({ focus, items, select, labels, children }: {
  focus: Source; items: Source[]; select: (ref: number) => void; labels: Labels; children: ReactNode
}) {
  const [chosen, choose] = useState<{ dataset: string; title: string }>()
  const topics = [...new Set(focus.topics)].slice(0, 4).map(title => ({
    title, related: items.filter(item => item.dataset === focus.dataset && item.topics.includes(title)),
  })).sort((a, b) => b.related.length - a.related.length)
  const current = topics.find(topic => chosen?.dataset === focus.dataset && chosen.title === topic.title) ?? topics[0]
  const selectRelated = (ref: number) => {
    choose({dataset:focus.dataset, title:current.title})
    select(ref)
  }
  const position = (i: number) => {
    if (topics.length === 1) return [76, 50]
    if (topics.length === 2) return [i ? 82 : 18, 50]
    if (topics.length === 3) return [[19, 50], [79, 24], [79, 76]][i]
    return [i % 2 ? 79 : 21, i < 2 ? 24 : 76]
  }
  const center = topics.length === 1 ? 24 : 50
  return <div className="evidence-body">
    <nav aria-label={labels.viewSource}>
      {items.map(item => <button key={item.ref} type="button" aria-pressed={item.ref === focus.ref}
        title={item.name + ' · ' + labels.sourceSegment + ' ' + (item.position ?? item.segment)}
        onClick={() => select(item.ref)}>[{item.ref}]</button>)}
    </nav>
    <div className="evidence-origin">
      <span aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H5v20h14V7zM14 2v5h5M8 12h8m-8 4h6"/></svg></span>
      <div aria-live="polite">
        <h3>{focus.name}</h3>
        <div className="evidence-meta">{labels.sourceSegment} {focus.position ?? focus.segment}
          <span>ID {focus.segment}</span>{focus.route && <span>{focus.route}</span>}
        </div>
      </div>
    </div>
    <h4>{labels.sourceGraph}</h4>
    {!current ? <p className="evidence-empty">{labels.noTopics}</p> : <div className="evidence-canvas">
      <div className="evidence-legend"><span>{labels.sourceSegment}</span><span>{labels.topic} · {topics.length}</span></div>
      <div className="evidence-graph zs-topic-tree" data-count={topics.length}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {topics.map((topic, i) => {
            const [x, y] = position(i)
            return <path key={topic.title} d={'M' + center + ' 50 L' + x + ' ' + y}
              className={current === topic ? 'active' : undefined} vectorEffect="non-scaling-stroke"/>
          })}
        </svg>
        <div className="evidence-center" style={{left: center + '%'}}>
          <b>{focus.position ?? focus.segment}</b><span>{labels.sourceSegment}</span>
        </div>
        {topics.map((topic, i) => {
          const [x, y] = position(i)
          return <button key={topic.title} type="button" title={topic.title} style={{left:x+'%',top:y+'%'}}
            aria-pressed={current === topic} onClick={() => choose({dataset:focus.dataset, title:topic.title})}>
            <i aria-hidden="true"/><span>{topic.title}</span>
          </button>
        })}
      </div>
      <div className="evidence-related zs-cite-links">
        <strong>{current.title}</strong><span>{labels.relatedSources}</span>
        {current.related.map(item => <button key={item.ref} type="button" title={item.name}
          aria-pressed={item.ref === focus.ref} onClick={() => selectRelated(item.ref)}>[{item.ref}]</button>)}
      </div>
    </div>}
    <h4>{labels.sourceText}</h4>
    <blockquote>{children}</blockquote>
  </div>
}
