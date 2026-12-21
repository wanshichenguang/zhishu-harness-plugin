import {useEffect,useState,useMemo} from 'react'
import {createParser} from 'eventsource-parser'
import {History,Trash2,ChevronRight,ArrowLeft,MessageSquare,RefreshCw,Clock3,Search} from 'lucide-react'
import {Modal,MarkdownText} from './controls.jsx'
import {studio,call} from './requests.js'
import {Artifacts} from './artifacts.jsx'
import './logs.css'

export function RunLogs({row,hosted=false,t}){
  const [open,toggle]=useState(false)
  return <>
    <button className="zs-log-trigger" title={t('logs')} onClick={()=>toggle(true)}><History size={14}/>{t('logs')}</button>
    {open&&<RunLogDialog row={row} hosted={hosted} t={t} close={()=>toggle(false)}/>}
  </>
}

export function RunLogDialog({row,hosted=false,t,close}){
  return <Modal open className="zs-logs" title={row.name+' · '+t('logs')} closeLabel={t('close')} onClose={close}>
    <Viewer app={{id:row.id,hosted}} t={t}/>
  </Modal>
}
function Viewer({app,t}){
  const [page,load]=useState(null),[error,report]=useState(''),[revision,refresh]=useState(0)
  const [before,seek]=useState(null),[loading,wait]=useState(true)
  function reset(){seek(null);load(null);go(0);refresh(n=>n+1)}
  const [selected,choose]=useState(''),[query,search]=useState(''),[stage,go]=useState(0)
  useEffect(()=>{
    const ctrl=new AbortController()
    const params={limit:50,...(before&&{before})}
    report('');wait(true)
    const request=app.hosted?call('GET','/workflow-apps/'+app.id+'/runs?steps=1&'+new URLSearchParams(params),null,ctrl.signal)
      :studio('logs',{id:app.id,...params},ctrl.signal)
    request.then(({items,more,next})=>{
      if(ctrl.signal.aborted)return
      load(old=>{
        const rows=new Map(before&&old?old.rows:[])
        for(const item of items)rows.set(item.id,item)
        return {rows,groups:group(rows.values()),next:more?next:null}
      })
    },e=>{if(!ctrl.signal.aborted)report(e.message)}).finally(()=>{if(!ctrl.signal.aborted)wait(false)})
    return ()=>ctrl.abort()
  },[app.id,app.hosted,before,revision])
  const groups=page?.groups
  const visible=useMemo(()=>groups?.filter(g=>g.turns.some(row=>[row.id,g.id,row.question,row.answer].join(' ').toLowerCase().includes(query.trim().toLowerCase())))??[],[groups,query])
  const current=visible.find(g=>g.turns.some(r=>r.id===selected))??visible[0]
  const turn=current?.turns.find(r=>r.id===selected)??current?.latest
  return <div className="zl-layout" data-stage={stage}>
    <section className="zl-list">
      <div className="zl-top"><strong>{t(app.hosted?'logHosted':'logLocal')} · {visible.length}</strong>
        <button aria-label={t('retry')} onClick={reset}><RefreshCw size={14}/></button></div>
      <label><Search size={15}/><input type="search" placeholder={t('logSearch')} value={query} onChange={e=>search(e.target.value)}/></label>
      {error?<p role="alert">{error}</p>:!current&&<p>{t(groups?'empty':'loadingData')}</p>}
      <nav>{visible.map(g=><button key={g.id} aria-pressed={current===g} title={g.id} onClick={()=>{choose(g.turns[0].id);go(1)}}>
        <span><MessageSquare size={14}/><strong>{g.turns[0].question||g.id}</strong></span>
        <small>{date(g.latest.created_at)} · {g.turns.length} {t('turnCount')}</small>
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
        <button key={item.id} className="zl-message" aria-pressed={item===turn} onClick={()=>{choose(item.id);go(2)}}>
          <small>{date(item.created_at)} {item.node?t('logSingle'):''}</small>
          <span>{item.question||t('logIn')}</span>{item.answer?<MarkdownText text={item.answer}/>:<div>{pretty(item.error)||t(item.state)}</div>}
          <footer><State state={item.partial||item.outputs?.__zhishu_partial?'logPartial':item.state} t={t}/>{elapsed(duration(item.started_at??item.created_at,item.finished_at))}
            <small>{t('traceTab')} <ChevronRight size={13}/></small></footer>
        </button>)}</div>
    </section>}
    {turn&&<Details app={app} turn={turn} t={t} key={turn.id} back={()=>go(1)} reset={reset}/>}
  </div>
}

export const logZh={logPartial:'部分输出',logDelete:'删除预览日志',logDeleteConfirm:'永久删除这次本地预览的运行记录？',logOlder:'加载更早的记录',
  sessions:'会话',turnCount:'轮',logSearch:'搜索问题、回答或 ID',runInfo:'运行详情',traceTab:'执行追踪',rawLog:'原始记录',
  traceEmpty:'这次运行没有保留节点详情',sessionId:'对话 ID',runId:'运行 ID',logVersion:'运行版本',traceProcess:'处理过程',traceError:'错误',
  exception:'异常',cancelling:'停止中',logElapsed:'耗时',logExpired:'运行内容已清理',logSingle:'单节点调试',logLocal:'本地运行记录',logHosted:'托管运行'}
export const logEn={logPartial:'Partial output',logDelete:'Delete preview log',logDeleteConfirm:'Permanently delete this local preview log?',logOlder:'Load earlier runs',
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
  return [...groups].map(([id,turns])=>({id,turns:turns.reverse(),latest:turns.at(-1)}))
}

async function hostedTrace(app,run,signal,show){
  const body=await call('GET','/workflow-apps/'+app+'/runs/'+run.id+'/events',null,signal)
  const steps=new Map(), events=[]
  let status=run
  const parser=createParser({onEvent:({event,data})=>{
    const item=JSON.parse(data)
    if(event==='status'){status={...status,...item};return}
    if(event!=='workflow')return
    events.push(item)
    const payload=item.data?.event??item.data
    if(!payload)return
    const key=[item.data.run_id??run.id,payload.index??payload.node?.id??item.seq].join('/')
    const prior=steps.get(key)
    if(payload.messages&&Array.isArray(payload.messages)){
      steps.set(key,{...prior,messages:[...(payload.replace?[]:prior?.messages??[]),...payload.messages]})
      return
    }
    if(!payload.node)return
    const step={...prior,...payload.node}
    steps.set(key,{...step,elapsed:duration(step.startedAt,step.finishedAt)})
  }})
  for await(const chunk of body.pipeThrough(new TextDecoderStream())){
    parser.feed(chunk)
    if(signal.aborted)return
    show({...status,steps:steps.size?[...steps.values()]:run.steps,events})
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
function Attempts({step,t}){
  return <>
    {step.attempts?.map((trace,index)=><details className="zl-attempt" key={index} open={index===step.attempts.length-1}>
      <summary>{trace.service}{trace.environment&&' · '+t(trace.environment==='local'?'executionLocal':'executionSandbox')} · #{index+1} · {elapsed(trace.elapsed)}</summary>
      <Data title={t('workspacePath')} value={trace.cwd}/>
      <Data title="Logs" value={trace.logs}/>
      <Data title={t('traceError')} value={trace.error}/>
      <Data title={t('modelName')} value={trace.model}/>
      <Data title={t('parameters')} value={trace.parameters??trace.inputs}/>
      <Data title="System" value={trace.system}/>
      {trace.tools?.length>0&&<details><summary>{t('tool')} · {trace.tools.length}</summary><pre>{pretty(trace.tools)}</pre></details>}
      {!trace.rounds&&<Data title="Messages" value={trace.messages}/>}
      {trace.rounds?.map((round,i)=><Disclosure key={i} className="zl-attempt"
        title={<>#{i+1} · {elapsed(round.elapsed)} · {t('tool')} {round.calls.length}</>}>{()=><>
        <Data title="Messages" value={trace.messages.slice(0,round.messageCount)}/>
        <Data title={t('logOut')} value={round.text}/>
        <Data title="Tokens" value={round.usage}/>
        {round.calls.map((tool,j)=><details key={j}><summary>{tool.name} · {elapsed(tool.elapsed)}</summary>
          <Data title={t('parameters')} value={decoded(tool.arguments)}/>
          <Data title={t('traceError')} value={tool.error}/>
          <Data title={t('toolResult')} value={tool.result}/>
        </details>)}
      </>}</Disclosure>)}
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
function Details({app,turn,t,back,reset}){
  const [costs,bill]=useState([])
  const [files,setFiles]=useState([])
  const [detail,set]=useState(null),[issue,report]=useState(''),[tab,select]=useState('traceTab')
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal
    const show=data=>{if(!signal.aborted)set(data)}
    if(!turn.payload_deleted_at){
      const request=app.hosted?hostedTrace(app.id,turn,signal,show):studio('trace',{id:app.id,run:turn.id},signal).then(show)
      request.catch(e=>{if(!signal.aborted)report(e.message)})
      if(app.hosted && !turn.artifacts)call('GET','/workflow-apps/'+app.id+'/runs/'+turn.id+'/artifacts',null,signal)
        .then(result=>{if(!signal.aborted)setFiles(result.items)},e=>{if(!signal.aborted)report(t('generatedFiles')+' · '+e.message)})
      if(app.hosted)loadCosts(app.id,turn.id,signal).then(rows=>{if(!signal.aborted)bill(rows)},e=>{
        if(!signal.aborted)report(t('cost')+' · '+e.message)
      })
    }
    return ()=>controller.abort()
  },[app.id,app.hosted,turn.id])
  const run=detail??turn
  const steps=run.steps??[]
  return <section className="zl-detail">
    <div className="zl-top"><button className="zl-back" onClick={back} aria-label={t('back')}><ArrowLeft size={15}/></button>
      <State state={run.partial||run.outputs?.__zhishu_partial?'logPartial':run.state} t={t}/><Clock3 size={14}/>{elapsed(duration(run.started_at??run.created_at,run.finished_at))}
      <small>{date(run.created_at)}</small>
      {!app.hosted&&<button aria-label={t('logDelete')} title={t('logDelete')} onClick={async()=>{
        if(!window.confirm(t('logDeleteConfirm')+' · '+date(run.created_at)))return
        try{await studio('deletePreview',{id:app.id,run:turn.id});reset()}catch(e){report(e.message)}
      }}><Trash2 size={14}/></button>}</div>
    <div className="zl-tabs">{['traceTab','runInfo','rawLog'].map(key=><button key={key} aria-pressed={tab===key} onClick={()=>select(key)}>
      {t(key)} {key==='traceTab'&&steps.length>0&&steps.length}</button>)}</div>
    <div className="zl-content">
      {issue&&<p role="alert">{issue}</p>}
      {run.payload_deleted_at?<p>{t('logExpired')}</p>:!detail&&!issue&&<p>{t('loadingData')}</p>}
      {run.error&&<p role="alert">{pretty(run.error)}</p>}
      {run.warning&&<p role="status">{pretty(run.warning)}</p>}
      {tab!=='rawLog' && <Artifacts t={t} id={app.id} run={turn.id} hosted={app.hosted} files={app.hosted?turn.artifacts??files:run.artifacts}/>}
      {tab==='rawLog'?<pre>{pretty(run)}</pre>:tab==='runInfo'?<>
        <Data title={t('sessionId')} value={run.conversation_id}/><Data title={t('runId')} value={run.id}/>
        <Data title={t('logVersion')} value={run.version_id}/><Data title={t('logIn')} value={run.inputs}/>
        {costs.length>0&&<Data title={t('usage')} value={costs}/>}
        <Data title={t('history')} value={run.history?.length?run.history:null}/><Data title={t('logOut')} value={run.outputs}/>
      </>:<>
        {detail&&!steps.length&&<p>{t('traceEmpty')}</p>}
        {steps.map((step,index)=>{
          const result=step.node_run_result??step
          const ms=step.elapsed===0 && step.attempts?.length && ['failed','cancelled'].includes(step.state)
            ? step.attempts.reduce((sum,item)=>sum+(item.elapsed??0),0) : step.elapsed
          return <Disclosure className="zl-step" key={index} initial={step.state==='failed'}
            title={<><ChevronRight size={14}/><small>{index+1}</small><strong>{step.title??step.node_title}</strong>
              <small>{elapsed(ms??duration(step.startedAt,step.finishedAt))}</small><State state={step.state} t={t}/></>}>{()=>
            <div><small>{step.node_id||step.id}</small>
              <Data title={t('traceError')} value={step.error}/><Data title={t('logIn')} value={result.inputs??(index===0?run.inputs:null)}/>
              <Data title={t('parameters')} value={step.values}/>
              <Attempts step={step} t={t}/>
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
