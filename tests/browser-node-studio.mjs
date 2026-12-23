import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mountStudio } from '../studio.js'
import { launch } from './fixtures/browser-chrome.mjs'

test('Published browser nodes, log details and editor trials use the packaged extension without a model',{timeout:60000},async t=>{
  const folder=mkdtempSync(join(tmpdir(),'zhishu-node-'))
  const old=process.env.DSH_HOME
  process.env.DSH_HOME=folder
  const grant={base:'https://example.test',controller:new AbortController(),user:{id:'local-test'},catalog:[]}
  const disposals=[]
  const tools=new Map(),skills=new Map()
  const registry=store=>({register(item){store.set(item.name,item);return ()=>store.delete(item.name)}})
  const ctx={effect(fn){disposals.push(fn())},skills:registry(skills),tools:registry(tools),connection:{fetch:{register(){}}}}
  const example=ext=>readFileSync(new URL('../examples/schedules.'+ext,import.meta.url),'utf8')
  const html=example('html')
  const server=createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
    res.end(html)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{
    server.close()
    grant.studio?.close()
    for(const dispose of disposals.reverse())dispose?.()
    if(old===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=old
  })
  grant.studio=mountStudio(ctx,async()=>grant).open(grant)
  const invoke=(action,params)=>grant.studio.invoke({action,...params},t.signal)
  const {path}=await invoke('browserSetup')
  try { await launch(join(folder,'chrome'),path,{status:()=>invoke('browserStatus')},t) }
  finally { t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:5})) }
  const source=example('yml').replace(':8765/',':'+server.address().port+'/')
  // Harness main chat can use the skill and tool without creating an Agent workflow.
  assert.match(skills.get('zhishu-browser').content,/zhishu_browser/)
  const session={id:randomUUID()}
  const chat=async args=>JSON.parse((await tools.get('zhishu_browser').execute({page:'main',...args},
    {agent:{session},signal:t.signal,callId:randomUUID()})).text)
  await chat({action:'open_tab',url:'http://127.0.0.1:'+server.address().port+'/schedules.html'})
  assert.equal((await chat({action:'read',selector:'h1'})).text,'船期查询')
  await chat({action:'close_tab'})
  const direct=await invoke('browserHistory',{source:'chat'})
  assert.equal(direct.total,3)
  assert(direct.items.every(r=>r.runId===session.id && r.ok))
  const draft=await invoke('import',{source})
  const {id,hash}=draft
  const actions=draft.document.workflow.graph.nodes[1].data.actions
  const {version}=await invoke('publish',{id,hash,access:'local'})
  const run=await invoke('runVersion',{id,version,inputs:{port:'上海'}})
  const stream=await invoke('stream',{run})
  let last
  for await(const frame of stream.body.pipeThrough(new TextDecoderStream()))last=JSON.parse(frame.slice(6))
  assert.equal(last.state,'succeeded',last.error)
  assert.equal(last.outputs.count,2)
  assert.deepEqual(last.outputs.rows.map(r=>r.days),[6,2])
  assert.match(last.outputs.summary,/上海/)
  const trace=await invoke('trace',{id,run})
  assert.equal(trace.modelCalls,0)
  assert.equal(trace.toolCalls,6)
  assert.equal(trace.steps[1].attempts[0].calls.length,6)
  assert.equal((await invoke('toolCall',{run,index:5})).result.total,2)
  const history=await invoke('browserHistory',{workflowId:id})
  assert.equal(history.items.filter(r=>r.ok&&r.runId===run).length,6)
  const table=history.items.find(row=>row.action==='extract_table')
  assert.equal((await invoke('browserHistoryDetail',{id:table.id})).fromTrace,true)
  const trial=randomUUID()
  const testStep=(step,op='step',extra={})=>invoke('browserTrial',{op,trial,step,page:'main',values:{'start.port':'宁波'},...extra})
  await assert.rejects(testStep(actions[1]),/测试页面/)
  await testStep(actions[0])
  assert.equal((await testStep(undefined,'match',{selector:'#origin'})).visibleCount,1)
  await testStep(actions[1])
  await testStep(actions[2])
  await testStep({action:'assert',selector:'#summary',text:'宁波'})
  await assert.rejects(testStep({action:'assert',selector:'#absent'}),/断言/)
  assert.equal((await testStep(actions[5])).rows[0].days,8)
  await testStep(undefined,'close')
  await assert.rejects(testStep(actions[5]),/测试页面/)
  assert.equal((await invoke('browserHistory',{workflowId:id})).total,6)
})
