/** A compact run summary and a searchable, windowed execution list. */
import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {useVirtualizer} from '@tanstack/react-virtual'
import {Check,ChevronRight,CircleAlert,CircleStop,LoaderCircle,Search,ListFilter} from 'lucide-react'
import {Modal} from './controls.jsx'
import {duration,Elapsed,useDisclosure} from './tool-activity.jsx'
import './step-timeline.css'

export {Elapsed}

export const timelineZh={
  allSteps:'全部步骤',viewSteps:'查看全部执行记录',filterSteps:'搜索节点名称、ID 或错误信息',noSteps:'没有匹配的步骤',
  hiddenSteps:'已折叠 {n} 个步骤',iterationProgress:'迭代',loopProgress:'循环',roundNumber:'第 {n} 轮',
  groupSteps:'展开或收起子步骤',stepFailures:'失败',stepIssues:'失败或异常',
}
export const timelineEn={
  allSteps:'All steps',viewSteps:'View all executions',filterSteps:'Search by name, ID or error',noSteps:'No matching steps',
  hiddenSteps:'{n} steps hidden',iterationProgress:'Iteration',loopProgress:'Loop',roundNumber:'Round {n}',
  groupSteps:'Toggle child steps',stepFailures:'Failed',stepIssues:'Failed or handled',
}

const failure=row=>row.state==='failed'||row.state==='exception'
const previewSize=5

function summarize(steps){
  const children=Map.groupBy(steps,row=>row.parentExecution)
  const byId=new Map(steps.map(row=>[row.id,row]))
  const counts={succeeded:0,running:0,failed:0,cancelled:0}
  const completed=[],active=[],issues=[]
  let start=Infinity,end=0,handled=false
  for(const row of steps){
    const alert=failure(row)
    counts[alert?'failed':row.state]++
    if(row.state==='exception')handled=true
    if(row.start!=null){
      start=Math.min(start,row.start)
      end=Math.max(end,row.start+row.elapsed)
    }
    if(row.container){
      const members=children.get(row.id)??[]
      members.sort((a,b)=>a.iteration.index-b.iteration.index)
      const rounds=new Set(members.map(child=>child.iteration.index)).size
      byId.set(row.id,{...row,rounds})
    }
    if(alert)issues.push(row.id)
    else if(row.state==='running')active.push(row.id)
    else if(!byId.has(row.parentExecution))completed.push(row.id)
  }
  // Reserve room for active work even if many earlier iterations failed.
  const failedSlots=Math.min(issues.length,Math.max(1,previewSize-active.length))
  const recent=[...issues.slice(0,failedSlots),...active].slice(0,previewSize)
  if(recent.length<previewSize)recent.unshift(...completed.slice(recent.length-previewSize))
  return {steps,children,byId,counts,handled,recent:recent.map(id=>byId.get(id)),start,end}
}

function StepFilters({model,t,select,selected}){
  const counts=model.counts
  return <div className="zs-step-filters">
    {Object.entries(counts).map(([key,count])=>count>0&&
      <button key={key} type="button" data-state={key} aria-pressed={selected===key} onClick={()=>select(selected===key?'':key)}>
        {t(key==='failed'?(model.handled?'stepIssues':'stepFailures'):key)} <b>{count}</b>
      </button>)}
  </div>
}

function StepBrowser({model,t,trace,initial,close}){
  const [filter,select]=useState(initial)
  const [query,search]=useState('')
  const [collapsed,fold]=useState(new Set())
  const viewport=useRef(null)
  const term=query.trim().toLowerCase()
  const filtered=!!(term||filter)
  const rows=useMemo(()=>{
    const result=[]
    function visit(item,depth,parent){
      const row=model.byId.get(item.id)
      const nested=model.children.get(row.id)
      const matches=!filter||(filter==='failed'?failure(row):row.state===filter)
      if(matches && (!term || [row.node_title,row.node_id,row.error,parent].some(value=>value?.toLowerCase().includes(term))))
        result.push({row,depth,parent,nested})
      if(nested && (filtered||!collapsed.has(row.id))){
        for(const child of nested)visit(child,depth+1,row.node_title)
      }
    }
    for(const row of model.steps)if(!model.byId.has(row.parentExecution))visit(row,0,'')
    return result
  },[model,term,filter,filtered,collapsed])
  const list=useVirtualizer({count:rows.length,getScrollElement:()=>viewport.current,estimateSize:()=>52,
    getItemKey:i=>rows[i].row.id,overscan:5})
  useLayoutEffect(()=>{if(viewport.current)viewport.current.scrollTop=0},[term,filter])
  return <Modal open title={t('allSteps')+' · '+model.steps.length} closeLabel={t('close')} onClose={close} className="zs-step-browser">
    <div className="zs-step-search"><Search size={16}/><input type="search" aria-label={t('filterSteps')} placeholder={t('filterSteps')}
      value={query} onChange={e=>search(e.target.value)}/></div>
    <div className="zs-step-options">
      <button type="button" aria-pressed={!filter} onClick={()=>select('')}>{t('allSteps')}</button>
      <StepFilters model={model} t={t} select={select} selected={filter}/>
    </div>
    <div className="zs-step-viewport" ref={viewport}>
      {!rows.length&&<p>{t('noSteps')}</p>}
      <div style={{height:list.getTotalSize(),position:'relative'}}>
        {list.getVirtualItems().map(item=>{
          const {row,depth,parent,nested}=rows[item.index]
          const previous=rows[item.index-1]?.row
          const heading=parent&&(previous?.parentExecution!==row.parentExecution || previous?.iteration?.index!==row.iteration.index)
          return <div className="zs-step-row" key={item.key} data-index={item.index} ref={list.measureElement}
            style={{transform:'translateY('+item.start+'px)',paddingInlineStart:filtered?0:depth*14}}>
            {nested&&!filtered&&<button type="button" aria-label={t('groupSteps')+' · '+row.node_title} aria-expanded={!collapsed.has(row.id)}
              onClick={()=>fold(prev=>{
                const next=new Set(prev)
                if(!next.delete(row.id))next.add(row.id)
                return next
              })}><ChevronRight size={15}/></button>}
            <div>{heading&&<small>{parent} · {t('roundNumber').replace('{n}',row.iteration.index+1)}</small>}{trace(row)}</div>
          </div>
        })}
      </div>
    </div>
  </Modal>
}

export function StepTimeline({steps,state,waiting,t,trace}){
  const model=useMemo(()=>summarize(steps),[steps])
  const [filter,show]=useState(null)
  const panel=useDisclosure(state==='running'||state==='failed')
  if(!steps.length)return null
  const Icon=state==='succeeded'?Check:state==='failed'?CircleAlert:state==='cancelled'?CircleStop:LoaderCircle
  const hidden=steps.length-model.recent.length
  const large=steps.length>previewSize || hidden>0
  return <>
    <details className="zs-steps zs-timeline" data-state={state} {...panel}>
      <summary><Icon size={15}/><strong>{t('steps')} · {steps.length}</strong>
        {waiting>0 && state==='running' && <span>{t('awaitingApproval')}</span>}
        {model.counts.failed>0&&<span className="zs-step-issue">{t(model.handled?'stepIssues':'stepFailures')} {model.counts.failed}</span>}
        {Number.isFinite(model.start)&&<time>{state==='running'?<Elapsed start={model.start}/>:duration(model.end-model.start)}</time>}
        <ChevronRight size={15}/>
      </summary>
      {large&&<StepFilters model={model} t={t} select={show}/>}
      <div className="zs-step-recent">
        {model.recent.map(trace)}
      </div>
      {large&&<footer>
        {hidden>0&&<small>{t('hiddenSteps').replace('{n}',hidden)}</small>}
        <button type="button" onClick={()=>show('')}><ListFilter size={14}/>{t('viewSteps')}</button>
      </footer>}
    </details>
    {filter!==null&&<StepBrowser initial={filter} model={model} t={t} trace={trace} close={()=>show(null)}/>}
  </>
}
