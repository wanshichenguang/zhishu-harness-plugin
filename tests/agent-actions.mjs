/** Exercise the registered Harness tool against a temporary studio and a client API fixture. */
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {parse,stringify} from 'yaml'
import {mountStudio} from '../studio.js'

const cwd=mkdtempSync(join(tmpdir(),'zs-actions-'))
process.env.DSH_HOME=cwd
const original=globalThis.fetch
let tool,approved=false,uploads=0,publications=0,submitted=0
const approval={request:async req=>{
  assert(req.reason&&req.callId)
  return approved?'allowed-once':'rejected'
}}
const fs={resolve:async path=>resolve(cwd,path),contains:(root,file)=>file.startsWith(root),
  readBytes:async()=>Buffer.from('hello attachment')}
const ctx={effect(fn){fn()},get:key=>({approval,fs})[key],tools:{register(t){tool=t}},connection:{fetch:{register(){}}}}
const grant={user:{id:'1'},controller:new AbortController(),base:'http://test.invalid',catalog:[{id:'test'}]}
grant.studio=mountStudio(ctx,async()=>grant).open(grant)
const call=async(action,args={})=>{
  const text=await tool.execute({action,...args},{agent:{session:{header:{cwd}}},signal:AbortSignal.timeout(8000),callId:randomUUID()})
  return ['template','read'].includes(action)?text:JSON.parse(text)
}
const app=randomUUID(),version=randomUUID(),run=randomUUID(),partial=randomUUID(),marked=randomUUID()
const ok=data=>Response.json({code:0,data})
globalThis.fetch=async(url,options)=>{
  const path=new URL(url).pathname
  const body=JSON.parse(options.body??'{}')
  if(path==='/workflow-apps'){
    if(options.method==='GET')return ok({items:[]})
    assert.equal(body.access,'owner')
    assert(body.snapshot.editor_sources)
    publications++
    return ok({id:app,current_version_id:version,web_url:'https://example.test/chatbot/'+app})
  }
  if(path==='/workflow-apps/'+app+'/runs'){
    if(options.method==='GET'){
      const params=new URL(url).searchParams
      assert.equal(params.get('limit'),'1')
      assert.equal(params.get('before'),run)
      assert.equal(params.get('conversation_id'),app)
      return ok({items:[{id:partial,conversation_id:app,partial:true}],more:false,next:null})
    }
    assert.equal(body.files[0].variable,'document')
    assert.equal(Buffer.from(body.files[0].data,'base64').toString(),'hello attachment')
    submitted++
    return ok({id:run,state:'queued'})
  }
  if(path.endsWith('/'+run+'/events')){
    const frame=(event,data)=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'
    return new Response(frame('workflow',{seq:1,data:{event:{index:0,node:{id:'abc',outputs:{answer:'OK'}}}}})+
      frame('status',{id:run,state:'succeeded',outputs:{answer:'OK'}}))
  }
  if(path.endsWith('/'+marked))return ok({id:marked,state:'succeeded',outputs:{answer:'unfinished',__zhishu_partial:true}})
  if(path.endsWith('/'+partial))return ok({id:partial,state:'succeeded',outputs:{answer:'unfinished'},partial:true})
  if(path.endsWith('/'+run))return ok({id:run,state:'succeeded',outputs:{answer:'OK'}})
  if(path==='/knowledge/collections/12/documents'){
    assert.equal(body.name,'notes.md')
    assert.equal(Buffer.from(body.file_base64,'base64').toString(),'hello attachment')
    ++uploads
    return ok({id:'13',name:body.name})
  }
  throw Error('unexpected '+path)
}
try{
  assert.equal(tool.name,'zhishu_platform')
  const catalog=await call('nodes')
  for(const {type} of catalog){
    const spec=await call('node_schema',{kind:type})
    assert.equal(spec.type,type)
    assert.ok(spec.usage && spec.defaults)
    if (type==='dsh-agent') {
      assert(spec.configurable.includes('deferred_resources'))
      assert.match(spec.usage,/functions_exec/)
    }
  }
  assert((await call('workflow_guide')).guide.includes('knowledge-retrieval'))
  const custom=await call('node_schema',{kind:'code',options:{outputs:{amount:{type:'number'}}}})
  assert.deepEqual(custom.outputs,[{name:'amount',type:'number'},{name:'files',type:'array[file]'},{name:'images',type:'array[file]'}])
  const kb=parse(await call('template',{kind:'knowledgeChat'}))
  assert(kb.workflow.graph.nodes.some(n=>n.data.type==='knowledge-retrieval'))
  const branch=parse(await call('template',{kind:'blankChat',name:'Route'}))
  const route=branch.workflow.graph
  const add=(id,data)=>route.nodes.push({id,position:{x:300,y:100},type:'custom',data:{title:id,...data}})
  add('check',{type:'if-else',cases:[{case_id:'yes',logical_operator:'and',conditions:[
    {variable_selector:['sys','query'],comparison_operator:'contains',value:'invoice'}]}]})
  add('match',{type:'answer',answer:'invoice'})
  add('fallback',{type:'answer',answer:'other'})
  route.edges=[['start','source','check'],['check','yes','match'],['check','false','fallback']].map(([source,sourceHandle,target])=>
    ({id:source+target,type:'custom',source,sourceHandle,target,targetHandle:'target'}))
  const routeDraft=await call('create',{source:stringify(branch)})
  const localVersion=await grant.studio.invoke({action:'publish',id:routeDraft.id,hash:routeDraft.hash,access:'local'})
  const savedRun=await call('run',{id:routeDraft.id,version_id:localVersion.version,inputs:{'sys.query':'invoice'}})
  assert.equal(savedRun.version_id,localVersion.version)
  assert.equal(savedRun.outputs.answer,'invoice')
  const routeSchema=await call('node_schema',{id:routeDraft.id,node:'check'})
  assert.equal(routeSchema.inputs[0].type,'string')
  assert(routeSchema.outputs.some(v=>v.name==='selected_case_id'))
  for(const query of ['invoice','other']){
    const response=await call('run',{id:routeDraft.id,inputs:{'sys.query':query}})
    assert.equal(response.outputs.answer,query)
  }
  const doc=parse(await call('template'))
  const graph=doc.workflow.graph
  graph.nodes.splice(1,1)
  graph.edges=[{...graph.edges[0],target:'answer'}]
  graph.nodes.at(-1).data.answer='Echo {{#sys.query#}}'
  const {id,hash}=await call('create',{source:stringify(doc)})
  const sample=await call('run',{id,inputs:{'sys.query':'alpha'}})
  assert.equal(sample.outputs.answer,'Echo alpha')
  const args={id,run_id:sample.run_id}
  const checks=[{path:['outputs','answer'],op:'equals',value:'Echo alpha'}]
  assert.equal((await call('evaluate',{...args,checks})).passed,true)
  assert.equal((await call('evaluate',{...args,checks:[{...checks[0],value:'wrong'}]})).passed,false)
  assert.equal((await call('logs',{id})).length,1)
  assert((await call('trace',args)).steps.length>=2)
  doc.app.name='Revised'
  const changes={id,hash,source:stringify(doc)}
  const invalidInput=structuredClone(doc)
  invalidInput.workflow.graph.nodes[0].data.variables=[{variable:'amount',type:'number',required:true}]
  const invalidReport=await call('validate',{source:stringify(invalidInput)})
  assert.equal(invalidReport.saveable,true)
  assert.equal(invalidReport.runnable,false)
  assert(invalidReport.issues.length)
  assert.equal((await call('validate',{source:stringify(invalidInput),inputs:{amount:12}})).runnable,true)
  assert.equal((await call('validate',changes)).valid,true)
  const edit=await call('update',changes)
  await assert.rejects(call('update',changes),/hash/)
  await call('restore',{id,hash:edit.hash,version_id:edit.backup_version_id})
  assert.equal((await call('draft',{id})).hash,hash)
  const changed=await call('patch_node',{id,hash,node:'answer',options:{answer:'Revised {{#sys.query#}}'}})
  assert.equal((await call('run',{id,inputs:{'sys.query':'alpha'}})).outputs.answer,'Revised alpha')
  assert.equal((await call('evaluate',{...args,checks})).passed,true)
  await call('restore',{id,hash:changed.hash,version_id:changed.backup_version_id})
  const publish={id,hash,access:'owner'}
  await call('publish_plan',publish)
  await assert.rejects(call('publish',publish),/未获用户确认/)
  await assert.rejects(call('delete',{id,hash}),/未获用户确认/)
  const first=await call('logs',{id,limit:1})
  assert.equal(first.more,true)
  const second=await call('logs',{id,limit:1,before:first.next})
  assert.equal(second.items[0].id,sample.run_id)
  assert.equal(second.more,false)
  assert.equal((await call('logs',{id,limit:1,conversation_id:sample.conversation_id})).items[0].id,sample.run_id)
  await assert.rejects(call('version_delete',{id,version_id:edit.backup_version_id}),/未获用户确认/)
  assert.equal(publications,0)
  const file={collection_id:'12',path:'notes.md'}
  await assert.rejects(call('document_upload',file),/未获用户确认/)
  approved=true
  await assert.rejects(call('document_upload',{...file,path:'../outside.md'}),/工作区/)
  assert.equal(uploads,0)
  await call('document_upload',file)
  assert.equal(uploads,1)
  assert.equal((await call('publish',publish)).current,version)
  assert.equal(publications,1)
  const target={id:app,target:'hosted'}
  assert.equal((await call('run',{...target,files:[{variable:'document',path:'notes.md'}]})).outputs.answer,'OK')
  assert.equal((await call('trace',{...target,run_id:run})).steps[0].outputs.answer,'OK')
  assert.equal(submitted,1)
  const earlier=await call('logs',{...target,limit:1,before:run,conversation_id:app})
  assert.equal(earlier.items[0].partial,true)
  for(const run_id of [partial,marked]){
    const evaluation=await call('evaluate',{...target,run_id,checks:[{path:['outputs','answer'],op:'exists'}]})
    assert.equal(evaluation.results[0].passed,true)
    assert.equal(evaluation.passed,false)
    assert.equal(evaluation.partial,true)
    assert.equal(evaluation.outputs.answer,'unfinished')
  }
  await call('version_delete',{id,version_id:edit.backup_version_id})
  assert(!(await call('versions',{id})).some(ver=>ver.id===edit.backup_version_id))
  const local=await call('resource_create',{kind:'prompt',name:'QA',slug:'qa',content:'test'})
  assert.equal((await call('resource_detail',local)).content,'test')
  const resources=await call('resources',{query:'qa',page:1,limit:2})
  assert.equal(resources.items[0].id,local.id)
  assert.equal(resources.total,1)
  assert.equal(resources.more,false)
  assert.equal((await call('resources',{page:2,limit:1})).items.length,0)
  const fileDraft=await grant.studio.invoke({action:'create',template:'docChat',name:'File'})
  const g=fileDraft.document.workflow.graph
  g.nodes=g.nodes.filter(n=>n.id!=='llm')
  g.edges=g.edges.filter(e=>e.source!=='llm')
  g.edges.at(-1).target='answer'
  g.nodes.at(-1).data.answer='{{#extract.text#}}'
  await grant.studio.invoke({action:'save',...fileDraft})
  const textRun=await call('run',{id:fileDraft.id,files:[{variable:'document',path:'notes.md'}]})
  assert.equal(textRun.outputs?.answer,'hello attachment',textRun.error)
  console.log('Harness tool ran workflow edits, rollback, assertions, trace, file inputs, publication controls, knowledge and resources')
}finally{
  grant.studio.close()
  globalThis.fetch=original
  rmSync(cwd,{recursive:true,force:true})
}
