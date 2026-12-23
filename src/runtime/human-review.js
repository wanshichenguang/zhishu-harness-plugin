import {randomUUID} from 'node:crypto'
import Ajv from 'ajv'
import {z} from 'zod'
import {bindHttp} from './http.js'
import {withMcp} from './mcp.js'
import {fieldsFor} from '../review-fields.js'

const scalar=z.union([z.string(),z.number(),z.boolean()])
const reviewBytes=1024*1024
const jsonBytes=value=>Buffer.byteLength(JSON.stringify(value))
const decisions=z.array(z.discriminatedUnion('action',[
  z.strictObject({id:z.string(),action:z.literal('approve'),patch:z.record(z.string(),scalar).optional()}),
  z.strictObject({id:z.string(),action:z.literal('reject'),reason:z.string().trim().min(1).max(300)}),
])).min(1).max(100)

// No invocation is released until every row has an immutable decision. Only patches
// to visible scalar fields are accepted; bindings and original arguments stay here.
export function reviewQueue(approvals,notify,checkpoint,headless=false) {
  return function review({rule,items,tool,parameters,execute,signal,trace,validateRow}){
    signal.throwIfAborted()
    if(!items.length)return Promise.resolve([])
    if(headless)throw Error('此操作需要人机协作，请在智枢编辑器或本地运行界面启动')
    if(items.length>100)throw Error('每批最多 100 条，数据不能超过 1 MiB')
    let bytes=jsonBytes(items)
    if(bytes>reviewBytes)throw Error('每批最多 100 条，数据不能超过 1 MiB')
    const fields=fieldsFor(rule,parameters,items)
    const validate=parameters&&new Ajv({strict:false,ownProperties:true,logger:false,
      formats:{email:/^[^@\s,;<>]+@[^@\s,;<>]+$/}}).compile(parameters)
    const id=randomUUID()
    const rows=items.map((data,i)=>({id:String(i+1),data}))
    const pending=new Map(rows.map(row=>[row.id,row]))
    const completed=new Map()
    const entry={id,tool,started:Date.now(),total:rows.length,decisions:[]}
    trace.reviews??=[]
    trace.reviews.push(entry)
    const view={id,tool,fields,execute,title:rule.title||'确认'+tool,unit:rule.unit||'条',rows}
    return new Promise((resolve,reject)=>{
      function finish(){
        signal.removeEventListener('abort',cancel)
        approvals.delete(id)
        entry.finished=Date.now()
      }
      function cancel(){
        entry.cancelled=true
        finish()
        reject(signal.reason)
        notify()
      }
      function decide(input){
        signal.throwIfAborted()
        if(!approvals.has(id))throw Error('该审核已结束')
        const seen=new Set()
        let nextBytes=bytes
        const changes=decisions.parse(input).map(({id,action,reason,patch={}})=>{
          const row=pending.get(id)
          if(!row||seen.has(id))throw Error('记录不存在、已处理或重复提交')
          seen.add(id)
          if(action==='reject')return {...row,action,reason}
          for(const [key,value] of Object.entries(patch)){
            const field=fields.find(f=>f.key===key)
            if(!field?.editable)throw Error('不允许修改该字段：'+key)
            if(field.type==='integer'?!Number.isSafeInteger(value):typeof value!==field.type)throw Error(field.label+' 类型无效')
          }
          const data={...row.data,...patch}
          if(validate&&!validate(data)){
            const error=validate.errors[0]
            throw Error('第 '+id+' 条参数不符合工具要求：'+error.instancePath+' '+error.message)
          }
          validateRow?.(data)
          nextBytes+=jsonBytes(data)-jsonBytes(row.data)
          return {id,action,data,patch}
        })
        if(nextBytes>reviewBytes)throw Error('修改后整批数据不能超过 1 MiB')
        bytes=nextBytes
        for(const change of changes){
          pending.delete(change.id)
          completed.set(change.id,change)
          const {data,...log}=change
          entry.decisions.push({...log,at:Date.now()})
        }
        view.rows=[...pending.values()]
        if(!pending.size){
          finish()
          resolve(rows.map(row=>completed.get(row.id)))
        }
        checkpoint()
        notify()
      }
      approvals.set(id,{view,decide})
      signal.addEventListener('abort',cancel,{once:true})
      checkpoint()
      notify()
    })
  }
}

export function checkBinding(rule,resource) {
  if(!rule.resource_id)return
  const record=resource(rule.resource_id)
  if(record.kind==='mcp'&&!rule.tool_name)throw Error('请选择 MCP 子工具')
  if(record.kind!==(rule.tool_name?'mcp':'tool'))throw Error('人机协作需要绑定对应的工具或 MCP 子工具')
  return record
}

export async function deferredTarget(resource,toolName,signal){
  const matches=(await resource.list(signal)).filter(t=>!toolName||t.name===toolName)
  if(matches.length!==1)throw Error('审核工具不存在或已更名，请重新选择')
  const definition=matches[0]
  return {definition,label:resource.name+(toolName?' · '+toolName:''),call:args=>resource.call(definition.name,args,signal)}
}

export async function executeReviewed(rows,target,signal,limit,trace){
  const results=[]
  let remaining=limit
  function include(result,key,value,omitted){
    const size=jsonBytes(value)
    if(size>remaining)result[omitted]=true
    else {result[key]=value;remaining-=size}
  }
  trace.results=results
  for(const row of rows){
    signal.throwIfAborted()
    if(row.action==='reject'){
      results.push({id:row.id,status:'rejected',reason:row.reason})
      continue
    }
    const result={id:row.id}
    if(row.patch&&Object.keys(row.patch).length)include(result,'approvedChanges',row.patch,'changesOmitted')
    try{
      const reply=await target.call(row.data)
      const output=reply.structuredContent??reply.content??null
      result.status=reply.isError||target.http&&output?.status>=400?'failed':'succeeded'
      include(result,'output',output,'omitted')
    }catch(error){
      result.status='unknown'
      result.error=String(error?.message??error).slice(0,350)
    }
    results.push(result)
    signal.throwIfAborted()
  }
  return results
}

export async function reviewNode(node,items,{review,resource,grant,request,signal,limit,trace}) {
  const {review:rule,execute}=node
  if(!items.length)return {approved:[],rejected:[],results:[],count:0}
  async function run(target){
    const rows=await review({rule,items,tool:target?.label||node.title||'数据',parameters:target?.definition.parameters,execute,signal,trace})
    const approved=rows.filter(r=>r.action==='approve').map(r=>r.data)
    const rejected=rows.filter(r=>r.action==='reject').map(({id,data,reason})=>({id,data,reason}))
    const results=execute?await executeReviewed(rows,target,signal,Math.floor(limit/4),trace):[]
    return {approved,rejected,results,count:approved.length}
  }
  const record=checkBinding(rule,resource)
  if(!record){
    if(execute)throw Error('请先选择要执行的工具')
    return run()
  }
  if(record.kind==='tool')return run({...bindHttp(record,'tool',signal,limit),http:true})
  const key=rule.resource_id
  return withMcp([key],()=>record,grant,request,signal,async (_,resources)=>
    run(await deferredTarget(resources[0],rule.tool_name,signal)),new Set([key]))
}
