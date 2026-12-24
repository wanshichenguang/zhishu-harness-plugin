/** Knowledge and resource operations exposed to the signed-in Harness session. */
import {z} from 'zod'
import {knowledgeApi} from '../knowledge/knowledge-api.ts'
import {skillZipLimit} from '../skill-limits.js'

const decimal=z.string().regex(/^[1-9]\d{0,17}$/)
const revision=z.number().int().positive()
const kinds=z.enum(['skill','tool','prompt','mcp','workflow'])
const text=z.string().min(1)
const page=z.number().int().positive().max(100000).default(1)
const object=z.record(z.string(),z.json()).default({})
const done=async operation=>await operation??{ok:true}

export async function libraryOperation(input,{invoke,request,signal,approve,readFiles}){
  const api=knowledgeApi((method,path,body)=>request(path,method,body,signal))
  const collection=()=>decimal.parse(input.collection_id)
  const item=()=>decimal.parse(input.id)
  const rev=()=>revision.parse(input.revision)
  const options=object.parse(input.options)
  const q=input.query??''
  const num=page.parse(input.page)
  switch(input.action){
    case 'knowledge_config': return api.config()
    case 'collection': return api.dataset(collection())
    case 'collection_create': return api.createDataset({...options,name:text.parse(input.name)})
    case 'collection_update':{
      if('revision' in options)throw Error('revision 请单独传入')
      return done(api.updateDataset(collection(),rev(),options))
    }
    case 'collection_references':return invoke('localReferences',{id:collection(),knowledge:true})
    case 'collection_share':
    case 'collection_unshare':
    case 'collection_delete':{
      const id=collection()
      const row=await api.dataset(id)
      const remove=input.action==='collection_delete'
      const share=input.action==='collection_share'
      if(remove){
        const refs=await invoke('localReferences',{id,knowledge:true})
        if(refs.length)throw Error('请先解除引用：'+refs.join('、'))
      }
      if(row.revision!==rev())throw Error('知识库已变化，请重新读取')
      await approve((remove?'删除知识库及其文档':share?'公开共享知识库':'撤回知识库共享')+' · '+row.name+' #'+id)
      return done(remove?api.deleteDataset(id,rev(),row.name):api.share(id,rev(),share))
    }
    case 'wiki_configure':{
      const action=z.enum(['enable','disable','retry','save']).parse(input.operation)
      if(action!=='retry')await approve('知识百科 '+action+' · 知识库 #'+collection()+'，关闭或重新整理可能清除已有摘要并产生用量')
      const {rebuild,...settings}=options
      return done(api.configureWiki(collection(),action,Object.keys(settings).length?settings:undefined,rebuild===true))
    }
    case 'wiki_overview':return done(api.overview(collection(),text.parse(input.topic)))
    case 'documents':return api.documents(collection(),{page:num,q,status:input.status})
    case 'document':return api.document(item())
    case 'document_update':{
      if('revision' in options)throw Error('revision 请单独传入')
      return done(api.updateDocument(item(),rev(),options))
    }
    case 'document_action':{
      const op=z.enum(['enable','disable','archive','unarchive','delete','retry','pause','resume']).parse(input.operation)
      if(op==='pause'||op==='resume')return done(api.pause(item(),rev(),op==='pause'))
      if(op==='delete'){
        const row=await api.document(item())
        await approve('删除文档 '+row.name+' #'+item())
      }
      if(!Number.isSafeInteger(Number(item())))throw Error('文档编号超出范围')
      return done(api.batch([item()],op))
    }
    case 'segments':return api.segments(item(),{page:num,q})
    case 'segment_add':return done(api.addSegment(item(),{...options,content:text.parse(input.content)}))
    case 'segment_update':return done(api.updateSegment(item(),options))
    case 'segment_delete':
      await approve('删除知识库分段 #'+item())
      return done(api.deleteSegment(item()))
    case 'document_preview':
    case 'document_upload':{
      const id=collection()
      if(input.path&&input.content)throw Error('只能指定 path 或 content 其中一种')
      const file=input.path?(await readFiles([input.path],10*1024*1024,'知识库 #'+id))[0]:null
      const body={name:text.parse(input.name??file?.name),file_name:file?.name??'',file_base64:file?.bytes.toString('base64')??'',
        content:file?'':text.parse(input.content),processing:options.processing,settings:options.settings,preparation_id:options.preparation_id}
      return input.action==='document_preview'?api.preview({...body,collection_id:id}):api.upload(id,body)
    }
    case 'market':
    case 'cloud':{
      const kind=kinds.parse(input.kind)
      if(input.action==='cloud')return invoke('cloudList',{kind,page:num,query:q})
      return request('/resources?'+new URLSearchParams({kind,page:num,q}),'GET',null,signal)
    }
    case 'resource_detail':{
      const id=z.uuid().parse(input.id)
      const row=await invoke('resourceSummary',{id})
      if(!row)throw Error('找不到本地资源')
      return {...row,content:await invoke('resourceSource',{id}),versions:await invoke('resourceHistory',{id}),
        references:await invoke('localReferences',{id}),tools:await invoke('resourceTools',{id})}
    }
    case 'resource_create':{
      const kind=z.enum(['prompt','skill','tool','mcp']).parse(input.kind)
      const info={kind,name:input.name,slug:input.slug,version:input.version??'1.0.0',description:input.description??'',local:z.uuid().optional().parse(input.id)}
      if(kind==='skill'){
        const [file]=await readFiles([text.parse(input.path)],skillZipLimit,'本地技能',false)
        info.zip=file.bytes.toString('base64')
        const meta=await invoke('skillInfo',{zip:info.zip})
        info.name??=meta.slug
        info.slug??=meta.slug
        await approve('安装技能 '+info.slug+' · '+file.name)
      }else info.content=text.parse(input.content)
      return {id:await invoke('localCreate',info),kind,version:info.version}
    }
    case 'resource_test':return invoke('mcpTest',{id:z.uuid().parse(input.id),version:input.version})
    case 'resource_restore':
      return done(invoke('resourceRestore',{id:z.uuid().parse(input.id),version:text.parse(input.version)}))
    case 'resource_install':
    case 'cloud_restore':{
      const id=item()
      const row=await request('/resources/'+id,'GET',null,signal)
      await approve('下载到本地 · '+row.name+' v'+row.version+' #'+id+'，可能切换本地使用版本')
      const local=await invoke(input.action==='resource_install'?'install':'cloudRestore',{id})
      const installed=await invoke('resourceSummary',{id:local})
      return {local,draft_id:installed?.draftId,version:installed?.version}
    }
    case 'resource_upload':
    case 'resource_share':
    case 'resource_withdraw':
    case 'resource_delete':{
      const id=z.uuid().parse(input.id)
      const row=await invoke('resourceSummary',{id})
      if(!row||row.workflowOnly)throw Error('请选择独立的本地资源')
      const action={resource_upload:'cloudUpload',resource_share:'submitResource',resource_withdraw:'withdrawResource',resource_delete:'uninstall'}[input.action]
      if(row.kind==='workflow'&&['cloudUpload','submitResource'].includes(action))throw Error('请使用草稿 ID 调用 publish')
      const label={cloudUpload:'私有上传',submitResource:'公开分享到市场',withdrawResource:'撤回分享',uninstall:'移除本地资源及本地版本'}[action]
      await approve(label+' · '+row.name+' v'+row.version+' '+id)
      const current=await invoke('resourceSummary',{id})
      if(!current||current.version!==row.version||current.id!==row.id)throw Error('资源版本已变化')
      return done(invoke(action,{id}))
    }
    case 'cloud_references':return invoke('cloudReferences',{id:item()})
    case 'cloud_change':{
      const id=item()
      const operation=z.enum(['submit','unshare','delete']).parse(input.operation)
      const row=await request('/resources/'+id,'GET',null,signal)
      if(row.revision!==rev())throw Error('资源已变化，请重新获取')
      const plan=operation==='submit'&&row.kind==='workflow'?await invoke('cloudSharePlan',{id}):null
      const labels=[row,...(plan?.items??[])].map(r=>r.name+' v'+r.version+' #'+r.id)
      await approve(({submit:'发布到市场或设为当前版',unshare:'撤回公开分享',delete:'删除云端版本'})[operation]+' · '+labels.join('、'))
      for(const dep of plan?.items??[]){
        const state=await invoke('cloudChange',{id:dep.id,revision:dep.revision,operation})
        if(state!=='published')return {state,dependency:dep.id,template_submitted:false}
      }
      return done(invoke('cloudChange',{id,operation,revision:rev()}))
    }
    default: throw Error('无效的智枢操作')
  }
}
