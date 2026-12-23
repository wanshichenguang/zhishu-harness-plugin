import {z} from 'zod'
import {parseDeferredRequest} from './workflow-deferred-tools.ts'
import {deferredTarget,executeReviewed} from './human-review.js'

const batchName='zhishu_review_batch'
const batchArgs=z.strictObject({target:z.string(),items:z.array(z.record(z.string(),z.json())).min(1).max(100)})

// Pause only this Agent's time budget while a human is deciding. The workflow's
// stop button, account lifetime and overall deadline remain in force.
export function agentClock(seconds,review){
  const controller=new AbortController()
  let remaining=seconds*1000,started,timer,waiting=0
  function resume(){
    started=performance.now()
    timer=setTimeout(()=>controller.abort(),Math.max(0,remaining))
    timer.unref()
  }
  resume()
  return {signal:controller.signal,close:()=>clearTimeout(timer),async review(input){
    if(waiting++===0){
      clearTimeout(timer)
      remaining-=performance.now()-started
    }
    try{return await review(input)}
    finally{if(--waiting===0&&!input.signal.aborted)resume()}
  }}
}

// Direct tool aliases are temporary. Match the resource and original name instead.
// Each loop (including team members) gets its own round-local decision cache.
export function agentReviews(rules,available,indirect,review,limit){
  if(!rules?.length)return
  const bindings=rules.map((rule,i)=>{
    const source=indirect.find(r=>r.id===rule.resource_id)
    const direct=[...available.values()].filter(t=>t.resourceId===rule.resource_id&&t.toolName===rule.tool_name)
    if(!source&&!direct.length)throw Error('已配置审核的工具不可用，请核对工具名称：'+(rule.tool_name||rule.resource_id))
    const label=source?source.name+(rule.tool_name?' · '+rule.tool_name:''):direct[0].label
    return {rule,source,direct,label,key:'review_'+(i+1),resolve:signal=>
      source?deferredTarget(source,rule.tool_name,signal):direct[0]}
  })
  const definition={name:batchName,
    description:'For multiple independent calls of one tool submit a single human-review request. Each item uses the original tool parameters. Do not repeat rejected or uncertain calls. Targets: '+
      JSON.stringify(bindings.map(b=>[b.key,b.label,b.source?b.source.id:b.direct[0].definition.name])),
    parameters:{type:'object',additionalProperties:false,required:['target','items'],properties:{
      target:{type:'string',enum:bindings.map(b=>b.key)},
      items:{type:'array',minItems:1,maxItems:100,items:{type:'object'}},
    }}}
  available.set(batchName,{definition,label:'批量审核'})
  function match(name,args){
    if(name===batchName){
      const {target,items}=batchArgs.parse(args)
      const binding=bindings.find(b=>b.key===target)
      if(!binding)throw Error('批量审核只能调用已配置的工具')
      return {binding,items}
    }
    if(name==='functions_exec'){
      const input=parseDeferredRequest(args)
      if(input.action!=='call')return
      const binding=bindings.find(b=>b.source?.id===input.resource&&
        (b.source.kind!=='mcp'||b.rule.tool_name===input.tool))
      if(binding)return {binding,items:[input.arguments],name:input.tool}
      return
    }
    const target=available.get(name)
    const binding=bindings.find(b=>b.direct.includes(target))
    if(binding)return {binding,items:[z.record(z.string(),z.json()).parse(args)]}
  }
  return function round(calls,signal,trace){
    const groups=new Map(),plans=new Map()
    for(const call of calls){
      try{
        const plan=match(call.name,JSON.parse(call.arguments))
        if(!plan)continue
        const key=call.name===batchName?call:plan.binding
        const group=groups.get(key)??{items:[],binding:plan.binding}
        groups.set(key,group)
        plans.set(call,{group,index:group.items.length})
        if(plan.name){
          group.expected??=new Set()
          group.expected.add(plan.name)
        }
        group.items.push(...plan.items)
      }catch(error){plans.set(call,{error})}
    }
    async function prepare(group){
      const {binding,items}=group
      const target=await binding.resolve(signal)
      if(group.expected&&(group.expected.size!==1||!group.expected.has(target.definition.name)))throw Error('按需工具名称与绑定不匹配')
      const rule=binding.rule
      const rows=await review({rule,items,tool:binding.label,parameters:target.definition.parameters,execute:true,signal,trace})
      return {target:{...target,http:!rule.tool_name},rows}
    }
    return async function invoke(call,invoked,fallback){
      const plan=plans.get(call)
      if(!plan)return fallback()
      if(plan.error)throw plan.error
      const {group,index}=plan
      group.review??=prepare(group)
      const {target,rows}=await group.review
      signal.throwIfAborted()
      if(call.name===batchName){
        const results=await executeReviewed(rows,target,signal,Math.floor(limit/2),invoked)
        const failed=results.some(row=>row.status!=='succeeded')
        if(failed)invoked.error='部分操作未成功，请逐条核对结果，不要自动重试'
        return {structuredContent:{results,...(failed&&{isError:true,notice:invoked.error})}}
      }
      const row=rows[index]
      invoked.review={id:row.id,action:row.action,patch:row.patch,reason:row.reason}
      if(row.action==='reject'){
        invoked.error='用户已退回，未执行，请勿自行重试：'+row.reason
        return {isError:true,content:invoked.error}
      }
      const reply=await target.call(row.data)
      if(reply.isError)invoked.error='工具返回错误'
      else if(target.http&&reply.structuredContent?.status>=400)invoked.error='HTTP '+reply.structuredContent.status
      if(!Object.keys(row.patch).length)return reply
      return {structuredContent:{approvedChanges:row.patch,...(reply.isError?{error:reply.content}:{result:reply.structuredContent??reply.content})}}
    }
  }
}
