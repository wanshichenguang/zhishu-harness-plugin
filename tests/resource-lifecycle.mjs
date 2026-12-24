import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {strToU8,zipSync} from 'fflate'
import {mountStudio} from '../src/runtime/studio.js'

const folder=mkdtempSync(join(tmpdir(),'zs-resource-tests-'))
const originalHome=process.env.DSH_HOME, originalFetch=globalThis.fetch
process.env.DSH_HOME=folder
const registry=new Map(),headers=new Map()
const grant={base:'https://example.invalid',controller:new AbortController(),user:{id:'fixture'},catalog:[{id:'qa'}]}
const ctx={effect(){},skills:{register(skill){
  if(skill.content.includes('refuse'))throw Error('registration refused')
  assert(!registry.has(skill.name))
  registry.set(skill.name,skill)
  return ()=>registry.delete(skill.name)
}},credentials:{
  async modifyRecord(key,fn){headers.set(key,await fn())},
  async readRecord(key){return headers.get(key)},
  async deleteRecord(key){headers.delete(key)},
}}
const studio=mountStudio(ctx).open(grant)
const call=(action,args={})=>studio.invoke({action,...args})
const hash=value=>createHash('sha256').update(value).digest('hex')
const db=new DatabaseSync(join(folder,'zhishu',hash(grant.base+':'+grant.user.id),'studio.sqlite'))
const server=new Map()
const mcp=url=>JSON.stringify({mcpServers:{qa:{url}}})
const record=(id,kind,content)=>({id,resource_id:id,slug:kind,name:kind,kind,description:'',version:'1.0.0',
  state:'published',sha256:hash('{"content": '+JSON.stringify(content)+'}'),payload:{content}})
globalThis.fetch=async(url,init)=>{
  const path=new URL(url).pathname
  if(path==='/mcp'){
    if(init.method==='GET')return new Response(null,{status:405})
    const {id,method,params}=JSON.parse(init.body)
    if(!id&&id!==0)return new Response(null,{status:202})
    assert.equal(new Headers(init.headers).get('x-fixture'),'test')
    const result=method==='initialize'
      ?{protocolVersion:params.protocolVersion,serverInfo:{name:'QA',version:'1'},capabilities:{tools:{}}}
      :{tools:[{name:'lookup',inputSchema:{type:'object'}}]}
    return Response.json({jsonrpc:'2.0',id,result})
  }
  if(path==='/resources'){
    const body=JSON.parse(init.body)
    const entry=record(String(server.size+10),body.kind,body.content)
    server.set(entry.id,entry)
    return Response.json({code:0,data:entry})
  }
  const entry=server.get(path.split('/')[2])
  assert(entry,path)
  return Response.json({code:0,data:entry})
}
try{
  const skill=(version,local,body)=>call('localCreate',{name:'Skill',kind:'skill',slug:'unit',version,description:'Test',local,
    zip:Buffer.from(zipSync({'SKILL.md':strToU8('---\nname: unit\ndescription: Test\n---\n'+body)})).toString('base64')})
  const key=await skill('1.0.0',undefined,'active')
  const old=registry.get('zs-unit')
  db.exec("CREATE TRIGGER prevent_switch BEFORE UPDATE ON installed BEGIN SELECT RAISE(ABORT,'switch failed'); END")
  await assert.rejects(skill('2.0.0',key,'new'),/switch failed/)
  db.exec('DROP TRIGGER prevent_switch')
  await assert.rejects(skill('2.0.0',key,'refuse'),/registration refused/)
  // Fail commit after the new skill was registered, not just before the UPDATE.
  db.exec(`CREATE TABLE block_commit(id TEXT REFERENCES installed(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER UPDATE ON installed BEGIN INSERT INTO block_commit VALUES('missing'); END`)
  await assert.rejects(skill('2.0.0',key,'new'),/FOREIGN KEY/)
  db.exec('DROP TRIGGER fail_commit')
  assert.equal(registry.get('zs-unit'),old)
  assert(existsSync(old.path))
  assert.equal((await call('resourceSummary',{id:key})).version,'1.0.0')
  await skill('2.0.0',key,'new')
  assert(!existsSync(old.path))
  assert.equal(registry.get('zs-unit').content,'new')
  await call('resourceRestore',{id:key,version:'1.0.0'})
  assert.equal(registry.get('zs-unit').content,'active')

  const create=(version,local,name)=>call('localCreate',{name,kind:'mcp',slug:'unit-mcp',version,description:'Test',local,
    content:mcp('https://example.invalid/mcp'),headers:[{name:'X-Fixture',value:name}]})
  const local=await create('1.0.0',undefined,'first')
  const edits=await Promise.allSettled([create('1.0.1',local,'second'),create('1.0.1',local,'third')])
  assert.equal(edits.filter(r=>r.status==='fulfilled').length,1)
  assert.match(edits.find(r=>r.status==='rejected').reason.message,/版本号已存在/)
  assert.equal(headers.size,2)
  assert.deepEqual((await call('resourceHistory',{id:local})).map(v=>v.version),['1.0.0'])
  await call('uninstall',{id:local})
  assert.equal(headers.size,0)

  const root=await call('create',{name:'Template',template:'agentChat'})
  for(const patch of [0,1]){
    root.document.app.name='Template '+patch
    const updated=await call('save',root)
    root.hash=updated.hash
    const args={id:root.id,access:'market',hash:root.hash}
    const plan=await call('publicationDependencies',args)
    assert.equal(plan.template.version,'1.0.'+patch)
    await call('publish',{...args,confirmation:plan.confirmation})
  }
  const template=(await call('list')).installed.find(item=>item.draftId===root.id)
  await call('resourceRestore',{id:template.local,version:'1.0.0'})
  await call('uninstall',{id:template.local})
  assert.equal((await call('publicationDependencies',{...root,access:'market'})).template.version,'1.0.2')

  const pinned=randomUUID(),content=mcp('https://example.invalid/mcp')
  const definition=record('1','mcp',content)
  root.document.workflow.graph.nodes[1].data.resources.mcp=[pinned]
  root.document.dsh={dependencies:{workflow_id:root.id,resources:[
    {id:pinned,kind:'mcp',source_version_id:1,source_sha256:definition.sha256,content}],skills:[]}}
  server.set('1',definition)
  server.set('2',record('2','workflow',JSON.stringify(root.document)))
  const snapshot=await call('install',{id:'2'})
  const manual=await call('install',{id:'1'})
  const opened=await call('open',{id:(await call('resourceSummary',{id:snapshot})).draftId})
  const bound=opened.document.workflow.graph.nodes[1].data.resources.mcp[0]
  assert.notEqual(bound,manual)
  assert.equal((await studio.operate({action:'resources'})).find(r=>r.id===bound).workflowOnly,true)
  await assert.rejects(call('reviewTools',{id:bound}),/工作流依赖/)
  await call('mcpTest',{id:bound,version:'1.0.0',headers:[{name:'X-Fixture',value:'test'}]})
  assert.equal((await call('reviewTools',{id:bound}))[0].name,'lookup')
  await assert.rejects(call('reviewTools',{id:manual}),/测试并确认/)
  await assert.rejects(call('uninstall',{id:bound}),/独立/)
  await call('uninstall',{id:snapshot})
  const published=await call('publish',{id:opened.id,hash:opened.hash,access:'local'})
  opened.document.workflow.graph.nodes[1].data.resources.mcp=[]
  await call('save',opened)
  assert((await call('list')).installed.some(i=>i.local===bound))
  await call('deleteVersion',{id:opened.id,version:published.version})
  assert(!(await call('list')).installed.some(i=>i.local===bound))
  assert((await call('list')).installed.some(i=>i.local===manual))
  assert.equal(headers.size,0)
  console.log('Skill rollback, concurrent MCP versions, template numbering, pinned approvals and dependency cleanup verified')
}finally{
  db.close()
  studio.close()
  globalThis.fetch=originalFetch
  if(originalHome===undefined)delete process.env.DSH_HOME
  else process.env.DSH_HOME=originalHome
  rmSync(folder,{recursive:true,force:true})
}
