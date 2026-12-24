import {useEffect,useState,useMemo,useRef} from 'react'
import {readEvents,reconnectAfter} from './run-stream.js'
import {History,Trash2,ChevronRight,ArrowLeft,MessageSquare,RefreshCw,Clock3,Search} from 'lucide-react'
import {Modal,MarkdownText} from './controls.jsx'
import {studio,call} from './requests.js'
import {Artifacts} from './artifacts.jsx'
import {Elapsed} from './step-timeline.jsx'
import {CallBody,toolTitle} from './tool-activity.jsx'
import {toolSummary} from './tool-display.js'
import {followLiveContent} from './workflow-chat-shared.ts'
import './logs.css'

export function RunLogs({row,hosted=false,t,onClose,conversation,onDeleted}){
  const [open,toggle]=useState(false)
  return <>
    <button className="zs-log-trigger" title={t('logs')} onClick={()=>toggle(true)}><History size={14}/>{t('logs')}</button>
    {open&&<RunLogDialog row={row} hosted={hosted} conversation={conversation} onDeleted={onDeleted} t={t} close={()=>{toggle(false);onClose?.()}}/>}
  </>
}

export function RunLogDialog({row,hosted=false,t,close,conversation,onDeleted}){
  return <Modal open className="zs-logs" title={row.name+' · '+t('logs')} closeLabel={t('close')} onClose={close}>
    <Viewer app={{id:row.id,hosted,conversation}} t={t} onDeleted={onDeleted}/>
  </Modal>
}

// A selected conversation can be older than the first page. Keep the global cursor for "load earlier".
async function localLogs(id,conversation,params,signal){
  const page=await studio('logs',{id,...params},signal)
  if(params.before || !conversation || page.items.some(row=>row.conversation_id===conversation))return page
  const turns=await studio('logs',{id,conversation_id:conversation,limit:params.limit},signal)
  return {...page,items:[...page.items,...turns.items]}
}

// Pages can overlap with the selected conversation and live runs, so merge by ID and restore order.
function mergeLocal(page,items,finished=[]){
  if(!page)return page
  const rows=new Map(page.rows)
  for(const id of finished)rows.delete(id)
  for(const item of items)rows.set(item.id,item)
  const sorted=[...rows.values()].sort((a,b)=>b.created_at-a.created_at||b.id.localeCompare(a.id))
  return {...page,rows:new Map(sorted.map(row=>[row.id,row])),groups:group(sorted)}
}

function useLiveLogs(app,page,load,report){
  const active=page&&!app.hosted?[...page.rows.values()].filter(row=>row.state==='running').map(r=>r.id).join(','):null
  useEffect(()=>{
    if(active==null)return
    const ctrl=new AbortController(),{signal}=ctrl
    const watching=active?active.split(','):[]
    let timer,pending=false
    const schedule=()=>{
      if(!signal.aborted&&!document.hidden)timer=setTimeout(poll,2000)
    }
    async function poll(){
      clearTimeout(timer)
      if(document.hidden||pending)return
      pending=true
      try{
        const {items}=await studio('liveLogs',{id:app.id},signal)
        const finished=watching.filter(id=>!items.some(item=>item.id===id))
        const latest=finished.length?await localLogs(app.id,app.conversation,{limit:50},signal):null
        if(signal.aborted)return
        report('')
        load(old=>!finished.length&&items.every(item=>old?.rows.get(item.id)?.revision===item.revision&&old?.rows.has(item.id))
          ?old:mergeLocal(old,latest?.items??items,finished))
      }catch(e){if(!signal.aborted)report(e.message)}
      finally{pending=false;schedule()}
    }
    schedule()
    document.addEventListener('visibilitychange',poll)
    return ()=>{ctrl.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',poll)}
  },[app.id,app.conversation,active,load,report])
}

function Viewer({app,t,onDeleted}){
  const [page,load]=useState(null),[error,report]=useState(''),[revision,refresh]=useState(0)
  const [before,seek]=useState(null),[loading,wait]=useState(true)
  function reset(){seek(null);load(null);go(0);refresh(n=>n+1)}
  const [selected,choose]=useState(''),[query,search]=useState(''),[stage,go]=useState(0)
  useEffect(()=>{
    const ctrl=new AbortController()
    const params={limit:50,...(before&&{before})}
    report('');wait(true)
    const request=app.hosted?call('GET','/workflow-apps/'+app.id+'/runs?steps=1&'+new URLSearchParams(params),null,ctrl.signal)
      :localLogs(app.id,app.conversation,params,ctrl.signal)
    request.then(({items,more,next})=>{
      if(ctrl.signal.aborted)return
      load(old=>{
        const previous=before&&old?old.rows:[]
        if(!app.hosted)return mergeLocal({rows:previous,next:more?next:null},items)
        const rows=new Map(previous)
        for(const item of items)rows.set(item.id,item)
        return {rows,groups:group(rows.values()),next:more?next:null}
      })
    },e=>{if(!ctrl.signal.aborted)report(e.message)}).finally(()=>{if(!ctrl.signal.aborted)wait(false)})
    return ()=>ctrl.abort()
  },[app.id,app.hosted,app.conversation,before,revision])
  useLiveLogs(app,page,load,report)
  const groups=page?.groups
  const visible=useMemo(()=>groups?.filter(g=>g.turns.some(row=>[row.id,g.id,row.question,row.answer].join(' ').toLowerCase().includes(query.trim().toLowerCase())))??[],[groups,query])
  const current=visible.find(g=>g.turns.some(r=>r.id===selected))??visible.find(g=>g.id===app.conversation)??visible.find(g=>g.live)??visible[0]
  const turn=current?.turns.find(r=>r.id===selected)??current?.live??current?.latest
  function terminal(next){
    load(old=>{
      const prior=old?.rows.get(next.id)
      if(!prior||prior.state===next.state)return old
      const rows=new Map(old.rows)
      rows.set(next.id,{...prior,...next})
      return {...old,rows,groups:group(rows.values())}
    })
  }
  const activeTurn=useRef(null)
  useEffect(()=>{activeTurn.current?.scrollIntoView({block:'nearest'})},[turn?.id,stage])
  return <div className="zl-layout" data-stage={stage}>
    <section className="zl-list">
      <div className="zl-top"><strong>{t(app.hosted?'logHosted':'logLocal')} · {visible.length}</strong>
        <button aria-label={t('retry')} onClick={reset}><RefreshCw size={14}/></button></div>
      <label><Search size={15}/><input type="search" placeholder={t('logSearch')} value={query} onChange={e=>search(e.target.value)}/></label>
      {error?<p role="alert">{error}</p>:!current&&<p>{t(groups?'empty':'loadingData')}</p>}
      <nav>{visible.map(g=><button key={g.id} aria-pressed={current===g} title={g.id} onClick={()=>{choose((g.live??g.latest).id);go(1)}}>
        <span><MessageSquare size={14}/><strong>{g.turns[0].question||g.id}</strong></span>
        <small>{date(g.latest.created_at)} · {g.turns.length} {t('turnCount')} {g.live&&<State state="running" t={t}/>}</small>
      </button>)}
        {page?.next&&<button className="zl-more" disabled={loading} onClick={()=>{
          if(before===page.next)refresh(n=>n+1)
          else seek(page.next)
        }}>{t(loading?'loadingData':'logOlder')}</button>}
      </nav>
    </section>
    {current&&<section className="zl-turns">
      <div className="zl-top"><button className="zl-back" onClick={()=>go(0)} aria-label={t('back')}><ArrowLeft size={15}/></button>
        <strong>{t('history')} · {current.turns.length}</strong><small title={current.id}>{current.id.slice(0,8)}</small></div>
      <div key={current.id} className="zl-content">{current.turns.map(item=>
        <button key={item.id} className="zl-message" ref={item===turn?activeTurn:null} aria-pressed={item===turn} onClick={()=>{choose(item.id);go(2)}}>
          <small>{date(item.created_at)} {item.node?t('logSingle'):''}</small>
          <span>{item.question||t('logIn')}</span>{item.answer?<MarkdownText text={item.answer}/>:item.error?<div>{pretty(item.error)}</div>:null}
          {item.modelCalls!=null&&<Counts models={item.modelCalls} tools={item.toolCalls} t={t}/>}
          <footer><State state={displayState(item)} t={t}/><RunDuration run={item}/>
            <small>{t('traceTab')} <ChevronRight size={13}/></small></footer>
        </button>)}</div>
    </section>}
    {turn&&<Details app={app} turn={turn} t={t} key={turn.id} back={()=>go(1)} reset={reset} onDeleted={onDeleted} terminal={terminal}/>}
  </div>
}

export const logZh={logPartial:'部分输出',logDelete:'删除运行记录',logDeleteConfirm:'永久删除这次运行记录及其生成的文件快照？对话历史也会移除这一轮。',logOlder:'加载更早的记录',
  logModelCalls:'{n} 次模型调用',logModelRound:'模型第 {n} 轮',logMessages:'输入消息',
  logReasoning:'思考内容',logReasoningTruncated:'已截断',
  sessions:'会话',turnCount:'轮',logSearch:'搜索问题、回答或 ID',runInfo:'运行详情',traceTab:'执行追踪',rawLog:'原始记录',
  traceEmpty:'这次运行没有保留节点详情',sessionId:'对话 ID',runId:'运行 ID',logVersion:'运行版本',traceProcess:'处理过程',traceError:'错误',
  exception:'异常',cancelling:'停止中',logElapsed:'耗时',logExpired:'运行内容已清理',logSingle:'单节点调试',logLocal:'本地运行记录',logHosted:'托管运行'}
export const logEn={logPartial:'Partial output',logDelete:'Delete run',logDeleteConfirm:'Permanently delete this run and its saved file snapshots? This also removes the turn from chat history.',logOlder:'Load earlier runs',
  logModelCalls:'Model calls: {n}',logModelRound:'Model round {n}',logMessages:'Input messages',
  logReasoning:'Reasoning',logReasoningTruncated:'Truncated',
  sessions:'Conversations',turnCount:'turns',logSearch:'Search messages or IDs',runInfo:'Run details',traceTab:'Tracing',rawLog:'Raw record',
  traceEmpty:'No node details retained',sessionId:'Conversation ID',runId:'Run ID',logVersion:'Version',traceProcess:'Process',traceError:'Error',
  exception:'Exception',cancelling:'Stopping',logElapsed:'Duration',logExpired:'Run data expired',logSingle:'Single node',logLocal:'Local runs',logHosted:'Hosted runs'}

const pretty=value=>typeof value==='string'?value:JSON.stringify(value,null,2)
function decoded(value){
  if(typeof value!=='string')return value
  try{return JSON.parse(value)}catch{return value}
}
const date=value=>new Date(value).toLocaleString()
const duration=(start,end)=>start!=null&&end!=null?new Date(end)-new Date(start):null
const elapsed=ms=>ms==null?'':ms<1000?ms+' ms':(ms/1000).toFixed(2)+' s'
const displayState=run=>run.state==='succeeded'&&(run.partial||run.outputs?.__zhishu_partial)?'logPartial':run.state

function RunDuration({run}){
  const start=run.started_at??run.created_at
  return run.state==='running'&&start!=null?<Elapsed start={+new Date(start)}/>:elapsed(duration(start,run.finished_at))
}

function Counts({models,tools,t}){
  return <small className="zl-counts">{t('logModelCalls').replace('{n}',models)} · {t('callCount').replace('{n}',tools??0)}</small>
}

function totals(steps){
  let models=0,tools=0
  function count(trace){
    if(trace.service==='llm' && !trace.rounds?.length)models++
    tools+=trace.calls?.length??0
    for(const round of trace.rounds??[]){models++;tools+=round.calls?.length??0}
    trace.subtasks?.forEach(count)
  }
  for(const step of steps)step.attempts?.forEach(count)
  return {models,tools}
}

function group(rows){
  const groups=new Map()
  for(const row of rows){
    const id=row.conversation_id||row.id
    const turns=groups.get(id)??[]
    const inputs=decoded(row.inputs),outputs=decoded(row.outputs)
    turns.push({...row,inputs,outputs,question:row.question??pretty(inputs?.['sys.query']||inputs?.query||inputs),
      answer:row.answer??pretty(outputs?.answer??outputs)})
    groups.set(id,turns)
  }
  return [...groups].map(([id,turns])=>({id,live:turns.find(r=>r.state==='running'),latest:turns[0],turns:turns.reverse()}))
}

const finished=state=>['succeeded','failed','cancelled'].includes(state)

async function hostedTrace(app,run,signal,show,terminal,reconnecting){
  const path='/workflow-apps/'+app+'/runs/'+run.id
  const steps=new Map(),events=[]
  let status=run,after=0,done=false,delay=500
  function receive(event,item) {
    if(event==='status'){
      status={...status,...item}
      done=finished(item.state)
      return
    }
    if(event!=='workflow'||item.seq<=after)return
    after=item.seq
    delay=500
    events.push(item)
    const payload=item.data?.event??item.data
    if(!payload)return
    const key=[item.data.run_id??run.id,payload.index??payload.node?.id??item.seq].join('/')
    const prior=steps.get(key)
    if(Array.isArray(payload.messages)){
      steps.set(key,{...prior,messages:[...(payload.replace?[]:prior?.messages??[]),...payload.messages]})
    }else if(payload.node){
      const step={...prior,...payload.node}
      steps.set(key,{...step,elapsed:duration(step.startedAt,step.finishedAt)})
    }
  }
  function publish(){
    if(!signal.aborted)show({...status,steps:steps.size?[...steps.values()]:run.steps,events})
    return done
  }
  while(!signal.aborted){
    try{
      await readEvents(s=>call('GET',path+'/events'+(after?'?after='+after:''),null,s),signal,receive,publish)
    }catch(error){
      if(signal.aborted)return
      if(error.status>=400 && error.status<500 && ![408,429].includes(error.status))throw error
    }
    if(signal.aborted)return
    if(done){terminal(status);return}
    // A terminal detail response restores the answer; the resumed stream still has to drain unread steps.
    reconnecting()
    try{
      const detail=await call('GET',path,null,signal)
      if(signal.aborted)return
      status={...status,...detail}
      publish()
      if(finished(detail.state)){
        terminal(status)
        if(detail.payload_deleted_at)return
      }
    }catch(error){
      if(error.status>=400 && error.status<500 && ![408,429].includes(error.status))throw error
    }
    await reconnectAfter(delay,signal)
    delay=Math.min(8000,delay*2)
  }
}

function Data({title,value}){
  return value==null?null:<section className="zl-field"><h4>{title}</h4><pre>{pretty(value)}</pre></section>
}
function State({state,t}){
  return <span className="zl-state" data-state={state}>{t(state)}</span>
}
function Disclosure({className,initial=false,title,children}){
  const [open,setOpen]=useState(initial)
  return <details className={className} open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{title}</summary>{open&&children()}
  </details>
}
function ReasoningText({text,live}){
  const view=useRef(null)
  useEffect(()=>{
    if(live)return followLiveContent(view.current)
  },[live])
  return <pre ref={view}><span>{text}</span></pre>
}
function Tool({tool,run,t}){
  const kind=tool.kind??toolSummary(tool.name,tool.arguments).kind
  const pending=tool.elapsed==null && run.state==='running'
  const state=pending?'running':tool.error?'failed':'succeeded'
  const call={callIndex:tool.callIndex,state,step:tool.arguments==null&&tool.callIndex!=null?null:tool}
  return <Disclosure title={<>{toolTitle(kind,t)} · {pending?t('running'):elapsed(tool.elapsed)} {tool.error&&<State state="failed" t={t}/>}</>}>
    {()=><CallBody run={run.id} call={call} t={t}/>}
  </Disclosure>
}

function Attempts({step,t,run}){
  return <>
    {step.attempts?.map((trace,index)=><details className="zl-attempt" key={index} open={index===step.attempts.length-1}>
      <summary>{trace.service}{trace.environment&&' · '+t(trace.environment==='local'?'executionLocal':'executionSandbox')} · #{index+1} · {trace.elapsed==null?t(step.state):elapsed(trace.elapsed)}</summary>
      <Data title={t('workspacePath')} value={trace.cwd}/>
      <Data title="Logs" value={trace.logs}/>
      <Data title={t('traceError')} value={trace.error}/>
      {trace.calls?.map((tool,j)=><Tool key={j} tool={tool} run={run} t={t}/>)}
      {trace.rounds?.map((round,i)=><Disclosure key={i} className="zl-attempt zl-round"
        title={<>{t('logModelRound').replace('{n}',i+1)} · {round.elapsed==null?t(step.state):elapsed(round.elapsed)} · {t('callCount').replace('{n}',round.calls?.length??0)}</>}>{()=><>
        {round.started!=null&&<small>{date(round.started)}</small>}
        {round.error&&<p role="alert">{round.error}</p>}
        {(trace.compactions?.[round.messageEpoch]?.messages ?? trace.messages) && <Disclosure title={t('logMessages')}>
          {()=><pre>{pretty((trace.compactions?.[round.messageEpoch]?.messages ?? trace.messages).slice(0,round.messageCount))}</pre>}
        </Disclosure>}
        {(round.reasoning||round.reasoningTruncated)&&<Disclosure className="zl-reasoning" initial
          title={<>{t('logReasoning')}{round.reasoningTruncated&&<small> · {t('logReasoningTruncated')}</small>}</>}>
          {()=><ReasoningText text={round.reasoning} live={round.elapsed==null&&run.state==='running'}/>}
        </Disclosure>}
        <Data title={t('logOut')} value={round.text||undefined}/>
        <Data title="Tokens" value={round.usage}/>
        {round.calls?.map((tool,j)=><Tool key={j} tool={tool} run={run} t={t}/>)}
      </>}</Disclosure>).reverse()}
      <Data title={t('modelName')} value={trace.model}/>
      <Data title={t('parameters')} value={trace.parameters??trace.inputs}/>
      {trace.system&&<Disclosure title="System">{()=><pre>{pretty(trace.system)}</pre>}</Disclosure>}
      {trace.tools?.length>0&&<Disclosure title={t('tool')+' · '+trace.tools.length}>{()=><pre>{pretty(trace.tools)}</pre>}</Disclosure>}
      {!trace.rounds&&<Data title="Messages" value={trace.messages}/>}
    </details>)}
    {(step.messages??step.agent?.messages)?.map((message,i)=><details key={i} className="zl-attempt">
      <summary>#{i+1} · {message.role} {message.toolCallId}</summary><pre>{pretty(message)}</pre>
    </details>)}
  </>
}

async function loadCosts(app,id,signal){
  const rows=[]
  for(let page=1;;page++){
    const result=await call('GET','/workflow-apps/'+app+'/runs/'+id+'/costs?page='+page,null,signal)
    rows.push(...result.items)
    if(result.items.length<20||rows.length>=result.summary.requests)return rows
  }
}
function Details({app,turn,t,back,reset,onDeleted,terminal}){
  const [costs,bill]=useState([])
  const [reconnecting,retry]=useState(false)
  const [files,setFiles]=useState(null)
  const [detail,set]=useState(null),[issue,report]=useState(''),[tab,select]=useState('traceTab')
  const run=detail??turn
  const final=finished(run.state)
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal
    const show=data=>{if(!signal.aborted){set(data);if(!app.hosted)report('')}}
    if(!turn.payload_deleted_at){
      const request=app.hosted?hostedTrace(app.id,turn,signal,data=>{show(data);retry(false)},terminal,
        ()=>retry(true)):studio('trace',{id:app.id,run:turn.id},signal).then(show)
      request.catch(e=>{if(!signal.aborted){retry(false);report(e.message)}})
    }
    return ()=>controller.abort()
  },[app.id,app.hosted,turn.id,app.hosted?null:turn.state,turn.revision])
  useEffect(()=>{
    if(!app.hosted || run.payload_deleted_at)return
    const controller=new AbortController(),signal=controller.signal
    if(!turn.artifacts || !finished(turn.state) || !turn.artifacts.length && final)
      call('GET','/workflow-apps/'+app.id+'/runs/'+turn.id+'/artifacts',null,signal)
        .then(result=>{if(!signal.aborted)setFiles(result.items)},e=>{if(!signal.aborted)report(t('generatedFiles')+' · '+e.message)})
    loadCosts(app.id,turn.id,signal).then(rows=>{if(!signal.aborted)bill(rows)},e=>{
      if(!signal.aborted)report(t('cost')+' · '+e.message)
    })
    return ()=>controller.abort()
  },[app.id,app.hosted,turn.id,final,run.payload_deleted_at])
  const steps=run.steps??[]
  const counts=useMemo(()=>totals(steps),[steps])
  const live=run.state==='running'
  return <section className="zl-detail">
    <div className="zl-top"><button className="zl-back" onClick={back} aria-label={t('back')}><ArrowLeft size={15}/></button>
      <State state={displayState(run)} t={t}/><Clock3 size={14}/><RunDuration run={run}/>
      <small>{date(run.created_at)}</small>
      {!app.hosted&&!live&&<button aria-label={t('logDelete')} title={t('logDelete')} onClick={async()=>{
        if(!window.confirm(t('logDeleteConfirm')+' · '+date(run.created_at)))return
        try{
          const removed=await studio('deletePreview',{id:app.id,run:turn.id})
          reset()
          if(removed)onDeleted?.(turn.conversation_id??run.conversation_id,turn.id)
        }catch(e){report(e.message)}
      }}><Trash2 size={14}/></button>}</div>
    <div className="zl-tabs">{['traceTab','runInfo','rawLog'].map(key=><button key={key} aria-pressed={tab===key} onClick={()=>select(key)}>
      {t(key)} {key==='traceTab'&&steps.length>0&&steps.length}</button>)}</div>
    <div className="zl-content">
      {issue&&<p role="alert">{issue}</p>}
      {reconnecting&&<p role="status">{t('reconnecting')}</p>}
      {run.payload_deleted_at?<p>{t('logExpired')}</p>:!detail&&!issue&&<p>{t('loadingData')}</p>}
      {run.error&&<p role="alert">{pretty(run.error)}</p>}
      {run.warning&&<p role="status">{pretty(run.warning)}</p>}
      {tab!=='rawLog' && <Artifacts t={t} id={app.id} run={turn.id} hosted={app.hosted} files={app.hosted?files??turn.artifacts:run.artifacts}/>}
      {tab==='rawLog'?<pre>{pretty(run)}</pre>:tab==='runInfo'?<>
        <Data title={t('sessionId')} value={run.conversation_id}/><Data title={t('runId')} value={run.id}/>
        <Data title={t('logVersion')} value={run.version_id}/><Data title={t('logIn')} value={run.inputs}/>
        {costs.length>0&&<Data title={t('usage')} value={costs}/>}
        <Data title={t('history')} value={run.history?.length?run.history:null}/><Data title={t('logOut')} value={run.outputs}/>
      </>:<>
        {!app.hosted&&(live||counts.models>0)&&<Counts t={t} models={run.modelCalls??counts.models} tools={run.toolCalls??counts.tools}/>}
        {detail&&!steps.length&&!live&&<p>{t('traceEmpty')}</p>}
        {steps.map((step,index)=>{
          const result=step.node_run_result??step
          const ms=step.elapsed===0 && step.attempts?.length && ['failed','cancelled'].includes(step.state)
            ? step.attempts.reduce((sum,item)=>sum+(item.elapsed??0),0) : step.elapsed
          return <Disclosure className="zl-step" key={step.executionId??(app.hosted?index:step.id)} initial={step.state==='failed'||(!app.hosted&&step.state==='running'&&!!step.attempts?.length)}
            title={<><ChevronRight size={14}/><small>{index+1}</small><strong>{step.title??step.node_title}</strong>
              <small>{elapsed(ms??duration(step.startedAt,step.finishedAt))}</small><State state={step.state} t={t}/></>}>{()=>
            <div><small>{step.node_id||step.id}</small>
              <Data title={t('traceError')} value={step.error}/><Data title={t('logIn')} value={result.inputs??(index===0?run.inputs:null)}/>
              <Data title={t('parameters')} value={step.values}/>
              <Attempts step={step} t={t} run={run}/>
              {costs.filter(r=>r.workflow_execution_id&&r.workflow_execution_id===step.executionId&&
                (r.workflow_attempt==null||r.workflow_attempt===(step.attempt??0))).map(item=>
                <details key={item.id} className="zl-attempt"><summary>{item.model} · {item.input_tokens??'–'} / {item.output_tokens??'–'} tokens · ¥ {item.actual_cny??'–'}</summary>
                  <pre>{pretty(item)}</pre></details>)}
              <Data title={t('traceProcess')} value={result.process_data??result.processData}/>
              <Data title={t('logOut')} value={result.outputs}/>
              <Disclosure title={t('rawLog')}>{()=><pre>{pretty(step)}</pre>}</Disclosure>
            </div>
          }</Disclosure>
        })}
      </>}
    </div>
  </section>
}
