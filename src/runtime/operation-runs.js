/** Individual run, trace and assertion operations for the Harness tool. */
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {createParser} from 'eventsource-parser'
import {z} from 'zod'
import {workflowPlainText,workflowFileKind,workflowFileSettings,checkWorkflowFiles} from './workflow-files.ts'

const uuid=z.uuid()
const imageTypes={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'}
const partialRun=run=>run.partial===true||run.outputs?.__zhishu_partial===true
const active=state=>['queued','running','cancelling'].includes(state)
const check=z.strictObject({
  path:z.array(z.union([z.string(),z.number().int().nonnegative()])).min(1).max(20),
  op:z.enum(['equals','contains','exists','absent','min','max','excludes']),
  value:z.json().optional(),
})

/** Compare recorded public results without re-running a workflow or executing test code. */
function evaluate(run,checks){
  if(active(run.state))throw Error('运行尚未结束，请稍后读取同一个 run_id')
  const results=z.array(check).min(1).max(100).parse(checks).map(({path,op,value})=>{
    const actual=path.reduce((v,k)=>v!=null&&Object.hasOwn(v,k)?v[k]:undefined,run)
    if(value===undefined&&!['exists','absent'].includes(op))throw Error('该断言缺少 value')
    const contains=typeof actual==='string'&&typeof value==='string'?actual.includes(value):
      Array.isArray(actual)?actual.some(v=>isDeepStrictEqual(v,value)):undefined
    const passed=op==='equals'?isDeepStrictEqual(actual,value):op==='exists'?actual!==undefined:
      op==='absent'?actual===undefined:op==='contains'?contains===true:op==='excludes'?contains===false:
      typeof actual==='number'&&typeof value==='number'&&(op==='min'?actual>=value:actual<=value)
    return {path,op,passed,...(!passed&&{actual:JSON.stringify(actual)?.slice(0,800)??'missing'})}
  })
  const partial=partialRun(run)
  return {run_id:run.id,version_id:run.version_id,state:run.state,
    ...(partial&&{partial,outputs:run.outputs,warning:run.warning}),
    passed:!partial&&run.state==='succeeded'&&results.every(r=>r.passed),results}
}

async function filesForRun(input,readFiles,local,inputs){
  const refs=z.array(z.strictObject({path:z.string().min(1),variable:z.string().regex(/^[a-zA-Z_]\w*$/)})).max(100).parse(input.files??[])
  const files=[],documents=new Map()
  if(!refs.length)return {files,documents}
  const buffers=await readFiles(refs.map(f=>f.path),8*1024*1024,'工作流 '+input.id)
  const fields=local?.document.workflow.graph.nodes.find(n=>n.data.type==='start')?.data.variables??[]
  for(const [i,{variable}] of refs.entries()){
    const {name,bytes}=buffers[i]
    const image=variable==='sys_files'
    const mediaType=image?imageTypes[name.split('.').at(-1).toLowerCase()]:undefined
    if(image&&!mediaType)throw Error('sys_files 只支持 PNG、JPEG、GIF 和 WebP')
    if(!local||image){
      files.push({variable,name,data:bytes.toString('base64'),mediaType})
      continue
    }
    if(!workflowPlainText(name))throw Error('本地预览只解析纯文本文件，Office、PDF 等请使用 hosted 运行')
    const field=workflowFileSettings.parse(fields.find(f=>f.variable===variable))
    checkWorkflowFiles(field,refs.flatMap((f,j)=>f.variable===variable?[buffers[j].name]:[]))
    const file={name,path:'attachments/'+i,size:bytes.length,type:workflowFileKind(name),mime_type:'text/plain'}
    documents.set(file.path,new TextDecoder('utf-8',{fatal:true}).decode(bytes))
    if(field.type==='file-list')inputs[variable]=[...(inputs[variable]??[]),file]
    else inputs[variable]=file
  }
  return {files,documents}
}

async function waitLocal(run,wait,signal){
  if(!active(run.result.state)||!wait)return
  await new Promise((resolve,reject)=>{
    const end=()=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      run.listeners.delete(changed)
      resolve()
    }
    const abort=()=>{reject(signal.reason);end()}
    const changed=()=>{if(!active(run.result.state))end()}
    const timer=setTimeout(end,wait)
    run.listeners.add(changed)
    signal.addEventListener('abort',abort,{once:true})
    if(signal.aborted)abort()
  })
}

async function remoteTrace(path,request,signal,wait,detail){
  const deadline=AbortSignal.timeout(wait)
  const combined=AbortSignal.any([signal,deadline])
  const steps=new Map()
  let status,bytes=0
  const parser=createParser({onEvent({event,data}){
    if(event==='status'){status=JSON.parse(data);return}
    if(!detail||event!=='workflow')return
    const item=JSON.parse(data)
    const payload=item.data?.event??item.data
    if(!payload?.node&&!Array.isArray(payload?.messages))return
    const key=[item.data.run_id??path,payload.index??payload.node?.id??item.seq].join('/')
    const old=steps.get(key)
    const step={...old,...payload.node}
    if(Array.isArray(payload.messages))step.messages=[...(payload.replace?[]:old?.messages??[]),...payload.messages]
    steps.set(key,step)
  }})
  try{
    const stream=await request(path+'/events','GET',null,combined,true)
    for await(const text of stream.pipeThrough(new TextDecoderStream())){
      bytes+=text.length
      if(bytes>16000000)throw Error('事件记录过大，请按运行 ID 在运行日志查看')
      parser.feed(text)
    }
  }catch(e){
    signal.throwIfAborted()
    if(!deadline.aborted)throw e
  }
  if(!status||active(status.state))status=await request(path,'GET',null,signal)
  return {...status,...(detail&&{steps:[...steps.values()],trace_incomplete:deadline.aborted})}
}

export async function runOperation(input,{invoke,request,signal,readFiles,runs,approve}){
  const id=uuid.parse(input.id)
  const hosted=z.enum(['local','hosted']).default('local').parse(input.target)==='hosted'
  const path='/workflow-apps/'+id+'/runs'
  const wait=z.number().int().min(0).max(45000).default(input.action==='run'?15000:input.action==='trace'?10000:0).parse(input.wait_ms)
  if(input.action==='logs'){
    const limit=z.number().int().min(1).max(100).default(20).parse(input.limit)
    const before=uuid.optional().parse(input.before)
    const conversation=uuid.optional().parse(input.conversation_id)
    const params={limit,...(before&&{before}),...(conversation&&{conversation_id:conversation})}
    const page=hosted?await request(path+'?'+new URLSearchParams(params),'GET',null,signal):await invoke('logs',{id,...params})
    const items=page.items.map(row=>{
      const {id,state,conversation_id,created_at,finished_at,error,version_id,inputs,outputs,question,answer}=row
      return {id,state,conversation_id,created_at,finished_at,error,version_id,partial:partialRun(row),
        question:JSON.stringify(question??inputs)?.slice(0,600),answer:JSON.stringify(answer??outputs)?.slice(0,600)}
    })
    return input.limit===undefined&&!before?items:{items,more:page.more,next:page.next}
  }
  let runId=input.run_id, result
  if(input.action==='run'){
    const local=hosted?null:await invoke('open',{id})
    if(local&&input.hash!==undefined&&input.hash!==local.hash)throw Error('草稿已改变，请核对最新版本')
    const inputs=z.record(z.string(),z.json()).parse(input.inputs??{})
    const {files,documents}=await filesForRun(input,readFiles,local,inputs)
    if(hosted){
      if(input.node||input.history||input.pool)throw Error('托管运行按完整工作流执行，续聊请传 previous_run_id')
      const key=uuid.parse(input.request_key??randomUUID())
      result=await request(path,'POST',{inputs,files,request_key:key,
        previous_run_id:uuid.optional().parse(input.previous_run_id),version_id:uuid.optional().parse(input.version_id)},signal)
      runId=uuid.parse(result.id)
    }else{
      if(input.previous_run_id||input.version_id)throw Error('本地运行请使用草稿 hash 和 history')
      runId=await invoke('debug',{id,hash:local.hash,inputs,files,history:input.history,node:input.node,pool:input.pool,
        conversation:input.conversation_id},{documents,approve})
    }
  }
  runId=uuid.parse(runId)
  const endpoint=path+'/'+runId
  const run=hosted?null:runs.get(runId)
  if(run&&run.draft!==id)throw Error('运行记录不属于该工作流')
  if(input.action==='cancel'){
    if(hosted)return request(endpoint+'/cancel','POST',{},signal)
    if(!run||!active(run.result.state))throw Error('没有正在运行的预览')
    await invoke('stop',{run:runId})
    return {run_id:runId,cancel_requested:true}
  }
  if(input.action==='costs'){
    if(!hosted)throw Error('费用明细仅适用于托管运行')
    return request(endpoint+'/costs?page='+z.number().int().positive().default(1).parse(input.page),'GET',null,signal)
  }
  const detail=input.action==='trace'
  if(hosted){
    try{
      if(wait&&(detail||!result||active(result.state)))result=await remoteTrace(endpoint,request,signal,wait,detail)
      else result??=await request(endpoint,'GET',null,signal)
    }catch(e){
      if(input.action!=='run'||signal.aborted)throw e
      return {run_id:runId,state:result.state,warning:'运行已提交，查询时请使用此 run_id。'+e.message}
    }
  }else{
    if(run)await waitLocal(run,wait,signal)
    if(run&&active(run.result.state))return {run_id:runId,state:'running',version_id:run.hash}
    result=await invoke('trace',{id,run:runId})
  }
  if(partialRun(result))result={...result,partial:true}
  if(input.action==='evaluate')return evaluate(result,input.checks)
  if(detail){
    if(input.node)result.steps=result.steps?.filter(s=>[s.node_id,s.nodeId,s.id,s.title].includes(input.node))
    return result
  }
  const {id:run_id,conversation_id,version_id,state,outputs,error,warning,questions,approvals}=result
  return {run_id,conversation_id,version_id,state,outputs,error,warning,questions,approvals,...(result.partial&&{partial:true})}
}
