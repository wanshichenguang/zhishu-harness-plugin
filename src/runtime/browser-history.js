/** An account-local index of browser tool calls, not the extension's internal RPC traffic. */
import { z } from 'zod'
import { toolDetail, toolFailed } from '../tool-display.js'
import { browserDomain } from './browser-tools.js'

const hour = 3600000
const key = z.int().positive()
const filters = z.object({
  source:z.enum(['workflow','chat']).optional(), status:z.enum(['ok','failed']).optional(),
  workflowId:z.string().max(128).optional(), actionName:z.string().max(64).optional(),
  domain:z.string().trim().max(255).optional(), page:key.max(1000000).default(1), limit:key.max(100).default(30),
})
const removal = z.union([z.strictObject({ids:z.array(key).min(1).max(500)}),z.strictObject({all:z.literal(true)})])
const columns = 'started,elapsed,source,workflowId,workflowName,nodeName,runId,action,page,domain,ok,error'
const summary = 'id,'+columns
const clip = (s,n=256)=>typeof s==='string'?s.slice(0,n):''
const row = r=>({...r,ok:!!r.ok})

// Do not create a second copy of screenshots, page content, typed text, or URL credentials.
function paramsFor(args) {
  const {action,page,selector,region,offset,limit,replace,timeout_ms,format,checked,key} = args
  const params={action:clip(action,50),page:clip(page,48),selector:clip(selector,400)||undefined,
    region:clip(region,100)||undefined,offset,limit,replace,timeout_ms,format,checked,key}
  if (typeof args.url==='string') params.domain=browserDomain(args.url)
  if (typeof args.text==='string') params.textLength=args.text.length
  if (Array.isArray(args.values)) params.valuesCount=args.values.length
  if (Array.isArray(args.refs)) params.refsCount=args.refs.length
  if (args.full===true) params.full=true
  if (args.condition) params.condition={selector:clip(args.condition.selector,400)||undefined,
    state:clip(args.condition.state,40)||undefined,textLength:args.condition.text?.length,
    url:args.condition.url ? browserDomain(args.condition.url) || '…' : undefined}
  return params
}

function compactResult(result) {
  if (!result || typeof result!=='object') return {}
  const fields=['status','active','ready','found','closed','verified','matched','checked','enabled','inferredAction','count','total',
    'filled','format','mode','direction','elapsed_ms','textLength','valueLength','truncated','dialogs_total','frame_count']
  const out={}
  for (const name of fields) if (result[name]!=null) out[name]=result[name]
  if (Number.isInteger(result.failedCount)) {
    const {failedCount,offset,limit,total,next_offset}=result
    Object.assign(out,{failedCount,offset,limit,total,next_offset})
  }
  for (const name of ['pages','newTabs','blockedOpens','controls','regions','items']) {
    const items=result[name]
    if (items) out[name]=items.total??items.length??items.items?.length
  }
  if (result.wait) out.wait={reason:result.wait.reason,matched:result.wait.matched,settled:result.wait.settled}
  if (result.snapshot) out.nodes=result.snapshot.total
  if (result.title) out.title=clip(result.title,160)
  if (result.url) out.domain=browserDomain(result.url)
  return out
}

function findCall(attempts,id) {
  for (const attempt of attempts??[]) {
    for (const round of [attempt,...attempt.rounds??[]]) {
      const call=round.calls?.find(item=>item.browserRecord===id)
      if(call) return call
    }
    if(attempt.subtasks) {
      const child=findCall(attempt.subtasks,id)
      if(child) return child
    }
  }
}

export function browserHistory(db,runs) {
  // Optional, additive table: existing studio v3 databases retain their drafts and versions.
  db.exec('CREATE TABLE IF NOT EXISTS browser_calls ('+
    'id INTEGER PRIMARY KEY AUTOINCREMENT,started INTEGER NOT NULL,elapsed INTEGER NOT NULL,source TEXT NOT NULL,'+
    'workflowId TEXT,workflowName TEXT,nodeName TEXT,runId TEXT,nodeId TEXT,callId TEXT,action TEXT,page TEXT,'+
    'domain TEXT,ok INTEGER,error TEXT,params TEXT,result TEXT);'+
    'CREATE INDEX IF NOT EXISTS browser_recent ON browser_calls(started DESC,id DESC);'+
    'CREATE INDEX IF NOT EXISTS browser_workflow ON browser_calls(workflowId,started DESC,id DESC)')
  const prune=db.prepare('DELETE FROM browser_calls WHERE started < ?')
  const cutoff=()=>Date.now()-72*hour
  const insert=db.prepare('INSERT INTO browser_calls ('+columns+',nodeId,callId,params,result) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')

  const trim=()=>prune.run(cutoff())
  trim()
  const timer=setInterval(()=>{
    try { trim() } catch { /* Active calls and reads still apply the retention window. */ }
  },hour)
  timer.unref()
  return {
    close(){clearInterval(timer)},
    record({source,workflowId='',workflowName='',nodeName='',nodeId='',runId,callId='',started,args={},domain,result,error}){
      try {
        const failed=!!error || toolFailed(result)
        const detail=error || result?.error
        const reason=clip(detail?.message??detail,350)
        return insert.run(started,Math.max(0,Date.now()-started),source,workflowId,clip(workflowName),clip(nodeName),
          clip(runId),clip(args.action??result?.inferredAction,50),clip(args.page,48),browserDomain(result?.url)||browserDomain(args.url)||domain||'',
          failed?0:1,reason,clip(nodeId),clip(callId),JSON.stringify(paramsFor(args)),JSON.stringify(compactResult(result))).lastInsertRowid
      } catch {
        // After cancellation the account database may already be closed. Never replay an action for a log write.
        return undefined
      }
    },
    list(args) {
      const f=filters.parse(args)
      const conditions=['started>=?'], values=[cutoff()]
      for (const [column,value] of [['source',f.source],['workflowId',f.workflowId],['action',f.actionName]]) {
        if (value) {conditions.push(column+'=?');values.push(value)}
      }
      if (f.status) {conditions.push('ok=?');values.push(f.status==='ok'?1:0)}
      if (f.domain) {conditions.push('instr(domain,?)>0');values.push(f.domain.toLowerCase())}
      const where=' FROM browser_calls WHERE '+conditions.join(' AND ')
      const total=db.prepare('SELECT count(*) AS n'+where).get(...values).n
      const items=db.prepare('SELECT '+summary+where+' ORDER BY started DESC,id DESC LIMIT ? OFFSET ?')
        .all(...values,f.limit,(f.page-1)*f.limit).map(row)
      const workflows=db.prepare(`SELECT workflowId AS id,workflowName AS name FROM browser_calls WHERE id IN (
        SELECT max(id) FROM browser_calls WHERE source='workflow' AND started>=? GROUP BY workflowId
      ) ORDER BY name`).all(values[0])
      return {total,items,workflows}
    },
    detail(id) {
      const r=db.prepare('SELECT * FROM browser_calls WHERE id=? AND started>=?').get(key.parse(id),cutoff())
      if (!r) throw Error('调用记录已删除或过期')
      const detail={...row(r),params:JSON.parse(r.params),result:JSON.parse(r.result),fromTrace:false}
      if (r.source==='workflow') {
        const run=runs.get(r.runId)
        let tool=run?.toolCalls.find(item=>item.browserRecord===r.id)
        if (!tool && run?.result.state!=='running') {
          const trace=db.prepare('SELECT body FROM previews WHERE id=? AND draft=?').get(r.runId,r.workflowId)
          for (const step of trace ? JSON.parse(trace.body).steps??[] : []) {
            tool=findCall(step.attempts,r.id)
            if (tool) break
          }
        }
        if (tool) {
          const data=toolDetail(tool)
          detail.params=data.arguments
          if (data.result!==undefined) detail.result=data.result
          detail.fromTrace=true
        }
      }
      return detail
    },
    remove({action,...input}) {
      const f=removal.parse(input)
      const result=f.all ? db.prepare('DELETE FROM browser_calls').run()
        : db.prepare('DELETE FROM browser_calls WHERE id IN ('+f.ids.map(()=>'?').join(',')+')').run(...f.ids)
      return {deleted:result.changes}
    },
  }
}
