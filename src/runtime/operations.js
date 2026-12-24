/** Independent capabilities for the main Harness agent. No workflow-node tool registration. */
import {basename} from 'node:path'
import {z} from 'zod'
import {runOperation} from './operation-runs.js'
import {libraryOperation} from './operation-library.js'
import {exportWorkflowDsl} from './workflow-dsl.ts'

const runActions=['run','result','logs','trace','costs','cancel','evaluate']
const actions=[
  'nodes','node_schema','workflow_guide','collections','wiki','search','models','workflows','hosted','interface','template','resources','read','create',
  'draft','update','patch_node','patch_nodes','validate','copy','versions','version_read','version_delete','restore','delete','publish_plan','publish','host_history','host_read','host_restore','host_change',
  ...runActions,'knowledge_config','collection','collection_create','collection_update','collection_references','collection_share',
  'collection_unshare','collection_delete','wiki_configure','wiki_overview','documents','document','document_preview',
  'document_upload','document_update','document_action','segments','segment_add','segment_update','segment_delete',
  'market','cloud','resource_detail','resource_create','resource_test','resource_restore','resource_install','resource_upload',
  'resource_share','resource_withdraw','resource_delete','cloud_references','cloud_restore','cloud_change',
]
const string={type:'string'}, integer={type:'integer'}, object={type:'object'}, rows={type:'array',items:object}
export const parameters={type:'object',additionalProperties:false,required:['action'],properties:{
  action:{type:'string',enum:actions},id:{type:'string',description:'Local UUID, hosted app UUID or remote decimal ID, as specified by zhishu-platform'},
  target:{type:'string',enum:['local','hosted']},hash:string,source:{type:'string',description:'Complete workflow YAML or JSON'},
  scope:{type:'string',enum:['auto','wiki','original']},collection_id:string,topic:string,page:integer,
  collection_ids:{type:'array',items:string},query:string,inputs:object,history:rows,node:string,pool:rows,
  request_key:string,conversation_id:string,run_id:string,previous_run_id:string,wait_ms:integer,checks:rows,
  files:{type:'array',items:{type:'object',properties:{variable:string,path:string},required:['variable','path']}},
  access:{type:'string',enum:['local','owner','signed-in','cloud','market']},share:{type:'boolean'},
  patches:{type:'array',minItems:1,maxItems:100,items:{type:'object',additionalProperties:false,required:['node','options'],properties:{node:string,options:object}}},
  operation:string,version_id:string,version:string,before:{anyOf:[integer,string]},revision:integer,kind:string,name:string,
  slug:string,description:string,path:string,content:string,options:object,status:string,offset:integer,limit:integer,
}}

const uuid=z.uuid()
const summary=({id,name,hash,local_version_id,published_hash,hasUnpublishedChanges})=>
  ({id,name,hash,state:'draft',local_version_id,published_hash,hasUnpublishedChanges})
const text=z.string().min(1)
const patchList=z.array(z.strictObject({node:text,options:z.record(z.string(),z.json())})).min(1).max(100)
const scrub=(key,value)=>/^(?:password|secret|authorization|cookie|api[_-]?key|token|access[_-]?token|refresh[_-]?token|file_base64|zip_base64)$/i.test(key)?'…':value

export function toolResult(data,input){
  const output=typeof data==='string'?data:JSON.stringify(data??{ok:true},scrub)
  if(output.length<=160000&&input.offset===undefined)return output
  const offset=z.number().int().nonnegative().default(0).parse(input.offset)
  const part=output.slice(offset,offset+48000)
  return JSON.stringify({id:data?.run_id??data?.id,offset,next:offset+part.length<output.length?offset+part.length:null,part})
}

function permissions(ctx,exec,signal){
  async function approve(reason){
    signal.throwIfAborted()
    const approval=ctx.get?.('approval')
    const outcome=approval&&exec?.agent
      ?await approval.request({agent:exec.agent,toolName:'zhishu_platform',callId:exec.callId,reason,signal})
      :'unavailable'
    signal.throwIfAborted()
    if(outcome!=='allowed-once'){
      const code=outcome==='rejected'?'CONFIRMATION_REJECTED':outcome==='cancelled'?'CONFIRMATION_CANCELLED':'CONFIRMATION_UNAVAILABLE'
      const detail=outcome==='rejected'?'确认请求被拒绝':outcome==='cancelled'?'确认已取消':'当前会话无法发起确认'
      throw Object.assign(Error(code+'：未获用户确认，'+detail+'，未执行'),{code})
    }
    return true
  }
  async function readFiles(paths,maxBytes,destination,upload=true){
    const fs=ctx.get?.('fs'),cwd=exec?.agent?.session.header.cwd
    if(!fs?.readBytes||!cwd)throw Error('请在有文件访问能力的 Harness 工作区中操作')
    const root=await fs.resolve(cwd,{signal})
    const files=[]
    for(const path of paths){
      const target=await fs.resolve(path,{cwd,signal})
      if(!fs.contains(root,target))throw Error('文件必须位于当前工作区内')
      const name=basename(path)
      if(!name||name.startsWith('.')||/\.(pem|key|pfx|p12|env)$/i.test(name))throw Error('不支持此文件')
      const bytes=Buffer.from(await fs.readBytes(target,signal,maxBytes))
      maxBytes-=bytes.length
      if(maxBytes<0||!bytes.length)throw Error('文件为空或超出大小限制')
      files.push({name,bytes})
    }
    if(upload)await approve('发送文件到'+destination+' · '+paths.join('、'))
    return files
  }
  return {approve,readFiles}
}

export async function operate(input,context,exec){
  const {ctx,signal,invoke,request,edit,plan}=context
  const {approve,readFiles}=permissions(ctx,exec,signal)
  const tools={...context,approve,readFiles}
  if(runActions.includes(input.action))return runOperation(input,tools)
  const id=input.id
  const hosted=async()=>{
    const items=(await request('/workflow-apps','GET',null,signal)).items
    const row=items.find(r=>r.id===uuid.parse(id))
    if(!row)throw Error('未找到本人托管的应用')
    return row
  }
  switch(input.action){
    case 'draft':{
      const row=await invoke('open',{id})
      if(input.node){
        const node=row.document.workflow.graph.nodes.find(n=>n.id===input.node)
        if(!node)throw Error('未找到主画布节点')
        return {...summary(row),node}
      }
      return {...summary(row),source:exportWorkflowDsl(row.document)}
    }
    case 'patch_node':
    case 'patch_nodes':{
      const patches=patchList.parse(input.action==='patch_node'?[{node:input.node,options:input.options}]:input.patches)
      const row=await invoke('open',{id})
      if(row.hash!==input.hash)throw Error('请核对最新草稿 hash')
      const nodes=new Map(row.document.workflow.graph.nodes.map(node=>[node.id,node]))
      for(const {node:key,options} of patches){
        const node=nodes.get(key)
        if(!node)throw Error('主画布节点不存在或重复：'+key)
        if(Object.hasOwn(options,'type'))throw Error('修改节点类型请使用 update')
        node.data={...node.data,...options}
        nodes.delete(key)
      }
      return edit({...input,source:exportWorkflowDsl(row.document)})
    }
    case 'validate':{
      try{return edit(input)}
      catch(error){return {valid:false,saveable:false,runnable:false,issues:[error.message],unchecked:[]}}
    }
    case 'update':
    case 'restore':return edit(input)
    case 'copy':return summary(await invoke('copyDraft',{id}))
    case 'versions':return invoke('versions',{id})
    case 'version_read':{
      const version_id=uuid.parse(input.version_id)
      const document=await invoke('version',{id,version:version_id})
      if(input.node){
        const node=document.workflow.graph.nodes.find(n=>n.id===input.node)
        if(!node)throw Error('未找到历史版本中的主画布节点')
        return {id,version_id,node}
      }
      return {id,version_id,source:exportWorkflowDsl(document)}
    }
    case 'version_delete':{
      const version=uuid.parse(input.version_id)
      const row=await invoke('open',{id})
      await approve('删除本地历史版本 · '+row.name+' · '+version+'。若为当前发布，本地运行入口将停用。当前草稿与线上应用不受影响。')
      return invoke('deleteVersion',{id,version})
    }
    case 'delete':{
      const local=await invoke('open',{id})
      if(input.hash!==local.hash)throw Error('请核对最新草稿 hash')
      await approve('删除本地草稿及历史和预览记录 · '+local.name+' '+id)
      return invoke('remove',{id,hash:local.hash})
    }
    case 'publish_plan':
    case 'publish':{
      const args={id,hash:text.parse(input.hash),access:z.enum(['local','owner','signed-in','cloud','market']).parse(input.access),
        share:z.boolean().default(false).parse(input.share)}
      if(input.action==='publish'&&args.access==='local'){
        const result=await invoke('publish',args)
        return {id,access:'local',local_version_id:result.version,
          published_hash:result.published_hash,verified:true,hasUnpublishedChanges:false}
      }
      const {local,plan:publication,review,validation}=plan(args)
      const {confirmation,...preview}=publication?.preview??{}
      const remote=['owner','signed-in'].includes(args.access)
      const existing=remote&&(await request('/workflow-apps','GET',null,signal)).items.find(row=>row.workflow_id===id)
      if(existing)args.current=existing.current_version_id
      const access=existing?.access??args.access
      if(input.action==='publish'&&existing&&args.access!==access)throw Error('原应用访问范围为 '+access+'，请沿用原范围。单独调整权限请使用 host_change')
      if(input.action==='publish_plan')return {...preview,...validation,id,hash:args.hash,access,current:args.current,app:existing?.id,
        requires_confirmation:args.access!=='local',review,local_version_id:local.local_version_id,
        published_hash:local.published_hash,hasUnpublishedChanges:local.hasUnpublishedChanges}
      if(args.access!=='local'){
        const destination={owner:'仅本人运行', 'signed-in':'登录用户可运行',cloud:'私有云端',market:'公开市场'}[access]
        const deps=[preview.template,...(preview.items??[])].filter(Boolean).map(r=>r.name+' v'+r.version)
        await approve((existing?'更新原应用':'发布工作流')+' · '+local.name+' '+id+' · '+destination+
          (preview.review&&remote?' · 需要登录并人工审核，不能使用应用密钥发起':'')+
          (preview.browser?' · 需要本机浏览器，不支持托管':'')+
          (preview.market?' · 公开模板及依赖':' · 不公开模板')+' '+deps.join('、'))
      }
      return invoke('publish',{...args,confirmation})
    }
    case 'host_history':return invoke('hostHistory',{app:id,before:input.before})
    case 'host_read':{
      const row=await hosted()
      const version=uuid.parse(input.version_id??row.current_version_id)
      const data=await request('/workflow-apps/'+row.id+'/versions/'+version,'GET',null,signal)
      const {workflow_id,editor_sources,source,resources,skills}=data.snapshot
      return {id,version_id:version,current:data.current_version_id,workflow_id,
        source:editor_sources?.[workflow_id]??source,original:!!editor_sources,
        resources:resources.map(({id,name,kind,source_version_id})=>({id,name,kind,source_version_id})),skills}
    }
    case 'host_restore':{
      const row=await hosted()
      const mode=z.enum(['copy','pull','edit']).default('edit').parse(input.operation)
      if(mode==='edit'&&input.version_id)throw Error('指定历史版本时使用 copy 或 pull')
      const version=uuid.parse(input.version_id??row.current_version_id)
      if(mode==='pull'&&input.hash)await approve('保存本地版本并替换当前草稿 · '+row.name+' · '+version)
      return summary(await invoke('hostRestore',{app:id,workflow:row.workflow_id,current:row.current_version_id,
        name:row.name,hash:input.hash,mode,version}))
    }
    case 'host_change':{
      const row=await hosted()
      const op=z.enum(['pause','enable','remove','owner','signed-in']).parse(input.operation)
      const label={pause:'停用',enable:'恢复运行',remove:'删除托管应用并撤销密钥',owner:'仅本人可运行','signed-in':'开放给登录用户'}
      await approve(label[op]+' · '+row.name+' '+id)
      return await invoke('hostChange',{id,revision:row.revision,operation:op})??{ok:true}
    }
    default:return libraryOperation(input,tools)
  }
}
