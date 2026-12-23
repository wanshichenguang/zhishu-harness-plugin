import {redactTrace} from '../tool-display.js'
import {chatRound,reasoningBudget} from './agent-rounds.js'

// Keep the last durable model checkpoint if Harness stopped before the final trace was saved.
export function recoverLiveLogs(db) {
  db.exec("CREATE INDEX IF NOT EXISTS running_previews ON previews(started) WHERE json_extract(body,'$.state')='running'")
  const pending=db.prepare("SELECT id,body FROM previews WHERE json_extract(body,'$.state')='running'").all()
  const cancel=db.prepare("UPDATE previews SET body=? WHERE id=? AND json_extract(body,'$.state')='running'")
  function interrupted(id,log) {
    log.state='cancelled'
    log.finished_at=log.updated
    log.warning='运行中断，仅保留最近一次模型调用或浏览器步骤的进度。'
    for (const step of log.steps) if (step.state==='running') step.state='cancelled'
    delete log.ownerPid
    cancel.run(JSON.stringify(log),id)
  }
  for(const row of pending) {
    const log=JSON.parse(row.body)
    if (Date.now()-log.created_at<3600000) {
      if(!Number.isSafeInteger(log.ownerPid)||log.ownerPid<=0)continue
      // Signal 0 checks existence only. Another live Harness instance may share this account.
      try { process.kill(log.ownerPid,0); continue }
      catch(error){if(error.code!=='ESRCH')continue}
    }
    interrupted(row.id,log)
  }
  return interrupted
}

// The running log is a compact projection. Large messages and tool results stay with the
// execution until the final trace replaces it. Expanded calls use toolCall(run, index).
function toolView({name,kind,started,elapsed,error,callIndex}) {
  return {name,kind,started,elapsed,error,callIndex}
}
function attemptView({service,model,started,elapsed,error,rounds,calls,subtasks,reviews}) {
  return {service,model,started,elapsed,error,calls:calls?.map(toolView),subtasks:subtasks?.map(attemptView),
    reviews:reviews?.map(({id,tool,started,finished,cancelled,total,decisions})=>({id,tool,started,finished,cancelled,total,decided:decisions.length})),
    rounds:rounds?.map(({started,elapsed,usage,text,calls,finish_reason,error,reasoning,reasoningTruncated})=>({
      started,elapsed,usage,finish_reason,error,reasoning,reasoningTruncated,text:text?.slice(0,512),
      calls:calls.map(toolView),
    }))}
}

export function liveLog(run,header,requests,save) {
  const nodes=new Map()
  const agents=new WeakMap()
  const append=reasoningBudget()
  run.agentRounds=new Map()
  let saveTimer
  let revision=0,models=0,tools=0
  const counts=()=>({revision,modelCalls:models,toolCalls:tools})
  const base={...header,inputs:{'sys.query':String(header.inputs['sys.query']??header.inputs.query??'').slice(0,1200)}}
  const snapshot=(persist=false)=>{
    const now=Date.now()
    const steps=[]
    for (const node of nodes.values()) {
      const attempts=requests.get(node.id)
      if(persist && !attempts?.some(a=>['agent','llm','browser','review'].includes(a.service)))continue
      steps.push({...node,elapsed:node.elapsed??now-node.start,attempts:attempts?.map(attemptView)})
    }
    return {...base,...counts(),state:'running',steps,updated:now}
  }
  function register(){
    revision++
    return save(JSON.stringify({...snapshot(true),ownerPid:process.pid},redactTrace))
  }
  function checkpoint() {
    clearTimeout(saveTimer)
    saveTimer=undefined
    try { register() }
    catch { run.result.warning='运行中日志写入失败，结束后将尝试保存完整记录' }
  }
  run.summary=()=>({...counts(),id:base.id,conversation_id:base.conversation_id,created_at:base.created_at,
    state:'running',version_id:base.version_id,node:base.node,question:base.inputs['sys.query']})
  run.snapshot=()=>JSON.parse(JSON.stringify(snapshot(),redactTrace))
  return {
    counts,checkpoint,register,
    agent(trace,id,attempt){agents.set(trace,{id,attempt})},
    round(trace,item) {
      const owner=agents.get(trace)
      const number=trace.rounds.length,index=run.agentRounds.size
      let timer
      // One replaceable view per round. Neither the event cap nor the retained
      // replay buffer should grow with the number of provider tokens.
      function publish() {
        clearTimeout(timer)
        timer=undefined
        if(!owner)return
        const view={id:owner.id,...chatRound(item,owner.attempt,number)}
        run.agentRounds.set(index,view)
        revision++
        for(const send of run.listeners)send(undefined,[view])
      }
      publish()
      return {
        push(delta) {
          if(!delta || item.reasoningTruncated)return
          const first=!item.reasoning
          append(item,delta)
          if(first)publish()
          else timer??=setTimeout(publish,160)
          saveTimer??=setTimeout(checkpoint,2000)
        },
        publish,
      }
    },
    node(name,data) {
      if(!data.id||!name.startsWith('NodeRun'))return
      const prior=nodes.get(data.id)
      const start=prior?.start??Date.now()
      const state=name==='NodeRunSucceededEvent'?'succeeded':name==='NodeRunFailedEvent'?'failed':
        name==='NodeRunExceptionEvent'?'exception':'running'
      nodes.set(data.id,{id:data.id,node_id:data.node_id,title:data.node_title,start,state,
        elapsed:state==='running'?undefined:Date.now()-start,error:data.error})
      revision++
    },
    startModel(){models++;checkpoint()},
    finishModel:checkpoint,
    tool(call,kind){
      if(call) {
        tools++
        call.kind=kind
        call.callIndex=run.toolCalls.push(call)-1
      }
      revision++
    },
    release(){
      clearTimeout(saveTimer)
      // Do not retain the request map and full trace via the live projection.
      delete run.snapshot
      delete run.summary
    },
  }
}
