import {redactTrace} from '../tool-display.js'
import {chatRound,reasoningBudget} from './agent-rounds.js'

/** Re-read status and step rows in one SQLite snapshot: completion can race a second window's query. */
export function readLive(db,log) {
  if(log.state!=='running')return log
  const rows=db.prepare(`SELECT 0 AS pos,body FROM previews WHERE id=?
    UNION ALL SELECT rowid,snapshot FROM preview_progress WHERE run=? ORDER BY pos`).all(log.id,log.id)
  if(!rows.length)throw Error('运行记录已过期')
  const current=JSON.parse(rows[0].body)
  for(let i=1;i<rows.length;i++)current.steps.push(JSON.parse(rows[i].body))
  return current
}

/** Commit the count and only the nodes changed since the preceding checkpoint. */
export function progressWriter(db) {
  const header=db.prepare("UPDATE previews SET body=? WHERE id=? AND json_extract(body,'$.state')='running'")
  const node=db.prepare(`INSERT INTO preview_progress(run,node,snapshot) VALUES(?,?,?)
    ON CONFLICT(run,node) DO UPDATE SET snapshot=excluded.snapshot`)
  return function save(run,body,changes){
    db.exec('BEGIN IMMEDIATE')
    try{
      if(!header.run(body,run).changes)throw Error('运行已结束')
      for(const [id,step] of changes)node.run(run,id,step)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }
}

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
    db.exec('BEGIN IMMEDIATE')
    try{
      if(cancel.run(JSON.stringify(log),id).changes)db.prepare('DELETE FROM preview_progress WHERE run=?').run(id)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  for(const row of pending) {
    const log=JSON.parse(row.body)
    if (Date.now()-log.created_at<3600000) {
      if(!Number.isSafeInteger(log.ownerPid)||log.ownerPid<=0)continue
      // Signal 0 checks existence only. Another live Harness instance may share this account.
      try { process.kill(log.ownerPid,0); continue }
      catch(error){if(error.code!=='ESRCH')continue}
    }
    const saved=readLive(db,log)
    if(saved.state==='running')interrupted(row.id,saved)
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

export function liveLog(run,header,requests,save,progress) {
  const nodes=new Map()
  const active=new Set(),dirty=new Set()
  const owners=new WeakMap()
  const append=reasoningBudget()
  run.agentRounds=new Map()
  let saveTimer
  let revision=0,models=0,tools=0
  const counts=()=>({revision,modelCalls:models,toolCalls:tools})
  const base={...header,inputs:{'sys.query':String(header.inputs['sys.query']??header.inputs.query??'').slice(0,1200)}}
  const step=(node,now)=>({...node,elapsed:node.elapsed??now-node.start,attempts:requests.get(node.id)?.map(attemptView)})
  const snapshot=(updated,steps)=>({...base,...counts(),state:'running',steps,updated})
  const body=now=>JSON.stringify({...snapshot(now,[]),ownerPid:process.pid},redactTrace)
  function register(){
    revision++
    return save(body(Date.now()))
  }
  function checkpoint(execution,required=false) {
    if(execution)dirty.add(execution)
    else {
      // A single browser action does not flush other active nodes' model deltas.
      clearTimeout(saveTimer)
      saveTimer=undefined
      for(const id of active)dirty.add(id)
    }
    try {
      revision++
      const now=Date.now(),changes=[]
      for(const id of dirty){
        if(!requests.get(id)?.some(a=>['agent','llm','browser','review','http'].includes(a.service)))continue
        changes.push([id,JSON.stringify(step(nodes.get(id),now),redactTrace)])
      }
      progress(header.id,body(now),changes)
      dirty.clear()
    } catch(error) {
      run.result.warning='运行中日志写入失败，结束后将尝试保存完整记录'
      if(required)throw Error('浏览器动作未执行：无法保存运行进度',{cause:error})
    }
  }
  run.summary=()=>({...counts(),id:base.id,conversation_id:base.conversation_id,created_at:base.created_at,
    state:'running',version_id:base.version_id,node:base.node,question:base.inputs['sys.query']})
  run.snapshot=()=>{
    const now=Date.now()
    return JSON.parse(JSON.stringify(snapshot(now,Array.from(nodes.values(),node=>step(node,now))),redactTrace))
  }
  return {
    counts,checkpoint,register,
    model(trace,id,attempt){owners.set(trace,{id,attempt})},
    round(trace,item) {
      const owner=owners.get(trace)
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
      if(state==='running')active.add(data.id)
      else active.delete(data.id)
      dirty.add(data.id)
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
