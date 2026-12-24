import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Activity, BookOpen, Brain, Check, ChevronRight, CircleAlert, FilePenLine, FileText, Globe, Image, Layers, ListOrdered, LoaderCircle, Search, Terminal, Users, Wrench } from 'lucide-react'
import { followLiveContent, toolOutput } from './workflow-chat-shared.ts'
import { toolDetail, toolFailed, toolSummary } from './tool-display.js'
import { browserActionTitle } from './browser-actions.js'
import { studio } from './requests.js'

const tools=new Map([
  ['web_search',[Search,'findWeb']],['web_fetch',[Globe,'fetchWeb']],
  ['generate_image',[Image,'makeImage']],['view_image',[Image,'showImage']],
  ['exec_command',[Terminal,'commandTool']],['read_file',[FileText,'fileTool']],
  ['apply_patch',[FilePenLine,'editTool']],['knowledge_search',[BookOpen,'knowledgeTool']],
  ['run_team',[Users,'teamTool']],['functions_exec',[Wrench,'directoryTool']],
])

export function toolTitle(kind,t) {
  if(kind.startsWith('zhishu_browser.'))return browserActionTitle(kind.split('.')[1],t)
  return tools.has(kind)?t(tools.get(kind)[1]):kind.replaceAll('_',' ')
}

export function duration(ms) {
  return ms<1000?ms+' ms':ms<60000?(ms/1000).toFixed(1)+' s':Math.floor(ms/60000)+' min '+Math.floor(ms%60000/1000)+' s'
}

export function Elapsed({start}) {
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return duration(Math.max(0,now-start))
}

// A fixed browser node and an Agent can use the same tool. Only the Agent owns a model round.
export function hasAgentActivity(row) {
  return !!row.agentRounds?.length || row.activity?.some(item=>item.phase==='callingTool' && Number.isInteger(item.round))
}

// Calls within one node run serially. Only an Agent's outputs.steps contains tool results.
function callsFor(row,steps) {
  const events=[]
  let offset=0
  for(const item of row.activity??[]) {
    if(item.phase==='retryNode'){
      if(row.agentRounds?.length)offset=events.length
      else events.length=0
    }
    if(item.phase==='callingTool')events.push({...item,state:row.state==='running'?'running':row.state==='cancelled'?'cancelled':'failed'})
    if((item.phase==='toolDone'||item.phase==='toolError') && events.length)
      Object.assign(events.at(-1),{elapsed:item.elapsed,kind:item.kind??events.at(-1).kind,state:item.phase==='toolError'?'failed':'succeeded'})
  }
  const completed=Array.isArray(steps)?steps.filter(step=>typeof step?.name==='string'):[]
  return Array.from({length:Math.max(offset+completed.length,events.length)},(_,index)=>{
    const step=completed[index-offset],event=events[index]
    const info=step?toolSummary(step.name,step.arguments,step.result):event.kind?event:toolSummary(event.tool)
    return {id:row.id+':'+(event?.callIndex??index),node:row.id,kind:info.kind,hint:info.hint,step,callIndex:event?.callIndex,
      round:event?.round,state:step?(toolFailed(step.result)?'failed':'succeeded'):event.state,
      started:event?.started??row.toolTimes?.[index]?.started,
      elapsed:event?.elapsed??row.toolTimes?.[index]?.elapsed}
  })
}

function groupedCalls(steps) {
  const calls=[],timeline=[]
  let rounds=0
  for(const row of steps) {
    if(!hasAgentActivity(row))continue
    const indexed=new Map(),byRound=new Map()
    for(const round of row.agentRounds??[]) {
      const entry={id:row.id+':round:'+round.attempt+':'+round.round,row,round,latest:round===row.agentRounds.at(-1),started:round.started,calls:[]}
      for(const index of round.callIndices??[])indexed.set(index,entry)
      byRound.set(round.round,entry)
      timeline.push(entry)
      rounds++
    }
    for(const call of callsFor(row,row.node_run_result?.outputs?.steps)) {
      calls.push(call)
      const entry=indexed.get(call.callIndex)??byRound.get(call.round)
      if(entry)entry.calls.push(call)
      else timeline.push({id:call.id,started:call.started,calls:[call]})
    }
  }
  if(rounds)timeline.sort((a,b)=>a.started-b.started)
  if(calls.every(call=>call.started!=null))calls.sort((a,b)=>a.started-b.started)
  const groups=[],buckets=new Map()
  for(const call of calls){
    const key=JSON.stringify([call.node,call.kind])
    if(call.state==='failed'||call.state==='cancelled')groups.push([call])
    else {
      if(!buckets.has(key)){
        const group=[]
        buckets.set(key,group)
        groups.push(group)
      }
      buckets.get(key).push(call)
    }
  }
  return {groups,sequence:calls.map(call=>[call]),count:calls.length,failed:calls.filter(call=>call.state==='failed').length,rounds,timeline}
}

function pretty(value) {
  if(value==null)return '—'
  if(Array.isArray(value)&&value.some(item=>item?.type==='text'))value={content:value}
  return toolOutput(typeof value==='string'?value:JSON.stringify(value))
}

export function CallBody({call,run,t}) {
  const [detail,show]=useState(null)
  const saved=useMemo(()=>call.step && toolDetail(call.step),[call.step])
  const index=call.callIndex
  const lookup=!saved && run && index!=null
  // Only an expanded call needs its inputs. Refresh it once when the tool returns.
  useEffect(()=>{
    if(!lookup)return
    const ctrl=new AbortController()
    studio('toolCall',{run,index},ctrl.signal).then(value=>{
      if(!ctrl.signal.aborted)show(value)
    },()=>{if(!ctrl.signal.aborted)show(false)})
    return ()=>ctrl.abort()
  },[lookup,run,index,call.state])
  const step=saved || detail
  if(!step)return <div className="zs-call-data">{call.hint && <pre>{call.hint}</pre>}
    <span>{t(lookup && detail===null?'loadingData':call.state==='running' && !lookup?'running':'traceUnavailable')}</span></div>
  const {name,arguments:args,result}=step
  return <div className="zs-call-data">
    <div><strong>{t('logIn')}</strong><code>{name}</code></div>
    <pre>{pretty(args)}</pre>
    <strong>{t('toolResult')}</strong>
    {result===undefined && call.state==='running'?<span>{t('resultPending')}</span>:<pre>{pretty(result)}</pre>}
  </div>
}

function CallRow({calls,t,position,run}) {
  const [open,setOpen]=useState(false)
  const call=calls.at(-1)
  const Icon=call.kind.startsWith('zhishu_browser.')?Globe:tools.get(call.kind)?.[0]??Wrench
  const group=calls.length>1
  const Status=call.state==='running'?LoaderCircle:call.state==='succeeded'?Check:CircleAlert
  const elapsed=calls.every(item=>item.elapsed!=null)?calls.reduce((sum,item)=>sum+item.elapsed,0):null
  return <details className="zs-call" data-state={call.state} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>
      {position?<span className="zs-call-index">{position}</span>:<span className="zs-call-icon"><Icon size={15}/></span>}
      <span className="zs-call-description">
        {(!position||!call.hint)&&<strong>{toolTitle(call.kind,t)}</strong>}
        {group&&<span className="zs-call-count">× {calls.length}</span>}
        {call.hint&&(!group||!open)&&<span className="zs-call-hint" title={call.hint}>{call.hint}</span>}
      </span>
      <span className="zs-call-status" title={t(call.state)}>
        {elapsed!=null&&<time>{duration(elapsed)}</time>}
        {call.state!=='succeeded'&&<span>{t(call.state)}</span>}
        <Status aria-label={t(call.state)} size={14}/>
      </span>
      <ChevronRight className="zs-call-arrow" size={14}/>
    </summary>
    {open && (group?<div className="zs-call-list">{calls.map((item,i)=>
      <CallRow calls={[item]} key={item.id} run={run} t={t} position={i+1}/>)}</div>:<CallBody call={call} run={run} t={t}/>)}
  </details>
}

/** Render fixed node operations in their own step, keeping indexed detail requests lazy. */
export function StepCalls({row,run,t}) {
  return <div className="zs-step-calls">{callsFor(row).map(call=>
    <CallRow key={call.id} calls={[call]} run={run} t={t}/>)}</div>
}

// Follow the run until the user explicitly opens or closes this disclosure.
export function useDisclosure(auto) {
  const [choice,choose]=useState(null)
  const open=choice??auto
  return {open,onToggle(event){
    if(event.currentTarget.open!==open)choose(event.currentTarget.open)
  }}
}

/** A closed disclosure never loads node outputs, model reasoning or notes from history. */
export function useSavedStep(enabled,run,execution,{attempt,round}={}) {
  const [data,show]=useState()
  useEffect(()=>{
    if(!enabled)return
    const ctrl=new AbortController()
    show(undefined)
    studio('savedStep',{run,execution,attempt,round},ctrl.signal).then(value=>{
      if(!ctrl.signal.aborted)show(value)
    },()=>{if(!ctrl.signal.aborted)show(null)})
    return ()=>ctrl.abort()
  },[enabled,run,execution,attempt,round])
  return data
}

function AgentRound({entry,t,run}) {
  const {round:summary,row,latest,calls}=entry
  const state=summary.error || (latest && row.state==='exception')?'failed':latest?row.state:'succeeded'
  const live=state==='running'
  const details=useDisclosure(live)
  const content=useSavedStep(details.open&&summary.hasContent,run,row.id,summary)
  const round=summary.hasContent?{...summary,...content}:summary
  const phase=live && row.activity?.at(-1)?.phase
  const status=['waitingModel','thinkingModel','writingModel','callingTool'].includes(phase)?phase:state
  return <details className="zs-agent-round" data-state={state} {...details}>
    <summary>
      <ChevronRight size={14}/>
      <strong>{t('roundNumber').replace('{n}',round.round)}</strong>
      {round.attempt>1&&<span>{t('retryNode')} {round.attempt-1}</span>}
      <span className="zs-agent-node" title={row.node_title}>{row.node_title}</span>
      {calls.length>0&&<span className="zs-agent-count">{t('callCount').replace('{n}',calls.length)}</span>}
      <time>{round.elapsed!=null?duration(round.elapsed):live&&round.started!=null?<Elapsed start={round.started}/>:null}</time>
      <span className="zs-agent-state">{t(status)}</span>
    </summary>
    {details.open&&<div className="zs-agent-body">
      {(round.reasoning||round.reasoningTruncated)&&<div className="zs-agent-reasoning">
        <strong><Brain size={14}/>{t('agentThinking')}</strong>
        {round.reasoning&&<pre>{round.reasoning}</pre>}
        {round.reasoningTruncated&&<small>{t('agentTruncated')}</small>}
      </div>}
      {round.text&&<div className="zs-agent-note"><strong>{t('agentNote')}</strong><pre>{round.text}</pre></div>}
      {round.error&&<div role="alert">{round.error}</div>}
      {round.hasContent&&!content&&<small>{t(content===null?'traceUnavailable':'loadingData')}</small>}
      {!round.hasContent && !round.reasoning && !round.reasoningTruncated && !round.text && !round.error && !calls.length && <small>{t(live?status:'noThinking')}</small>}
      {calls.map(call=><CallRow key={call.id} calls={[call]} run={run} t={t}/>)}
    </div>}
  </details>
}

/** Follow the newest operation inside the panel, independently of the answer viewport. */
export function ToolActivity({steps,active,t,run}) {
  const {groups,sequence,count,failed,timeline,rounds}=useMemo(()=>groupedCalls(steps),[steps])
  const [mode,choose]=useState(null)
  const view=mode??(rounds?'round':active?'time':'tool')
  const body=useRef(null)
  // A run can cross many tool, model and non-tool nodes before its final reply.
  const panel=useDisclosure(active)
  const visible=panel.open&&(count>0||rounds>0)
  useLayoutEffect(()=>{
    if(active && visible && body.current)return followLiveContent(body.current)
  },[active,visible,view])
  if(!count && !rounds)return null
  return <details className="zs-process" {...panel}>
    <summary><Activity size={16}/><strong>{t('activity')}</strong>
      {rounds>0&&<span>{t('agentRoundCount').replace('{n}',rounds)}</span>}
      <span>{t('callCount').replace('{n}',count)}</span>
      {failed>0&&<span className="zs-call-errors">{t('failedCalls').replace('{n}',failed)}</span>}
      <ChevronRight size={15}/>
    </summary>
    {(rounds>0 || groups.length<count)&&<div className="zs-process-mode" role="group" aria-label={t('callView')}>
      {rounds>0&&<button type="button" aria-pressed={view==='round'} onClick={()=>choose('round')}><Brain size={13}/>{t('byRound')}</button>}
      <button type="button" disabled={!count} aria-pressed={view==='tool'} onClick={()=>choose('tool')}><Layers size={13}/>{t('byTool')}</button>
      <button type="button" disabled={!count} aria-pressed={view==='time'} onClick={()=>choose('time')}><ListOrdered size={13}/>{t('byTime')}</button>
    </div>}
    {panel.open&&<div ref={body} className="zs-process-scroll"><div>
      {view==='round'?timeline.map(entry=>entry.round?<AgentRound key={entry.id} entry={entry} run={run} t={t}/>:
        <CallRow key={entry.id} calls={entry.calls} run={run} t={t}/>):
        (view==='time'?sequence:groups).map(calls=><CallRow key={view+':'+calls[0].id} calls={calls} run={run} t={t}/>)}
    </div></div>}
  </details>
}
