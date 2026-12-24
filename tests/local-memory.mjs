/** Desktop chat memory, review routing and bounded compaction, without a live model. */
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {mountStudio} from '../src/runtime/studio.js'
import {conversationHistory} from '../src/runtime/turn-memory.js'
import {agentContext} from '../src/runtime/agent-context.js'
import {workflowContextSchema} from '../src/runtime/workflow-context.ts'
import {openStudioDatabase,localTurns,savedStep} from '../src/runtime/studio-db.js'
import {liveLog,readLive,progressWriter,recoverLiveLogs} from '../src/runtime/live-log.js'

function fixture(t) {
  const before=process.env.DSH_HOME
  const dir=mkdtempSync(join(tmpdir(),'zs-memory-'))
  process.env.DSH_HOME=dir
  const controller=new AbortController(),adapter={}
  const account=mountStudio({effect(){},skills:{register:()=>()=>{}}}).open({
    base:'https://fixture.invalid',user:{id:'memory'},controller,
    catalog:[{id:'test',contextWindow:4096,maxTokens:1024}],adapter})
  t.after(()=>{
    controller.abort()
    account.close()
    if(before===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=before
    rmSync(dir,{recursive:true,force:true})
  })
  const call=(action,args={})=>account.invoke({action,...args},AbortSignal.timeout(3000))
  const create=async()=>{
    const draft=await call('create',{name:'test',template:'agentChat'})
    draft.document.workflow.graph.nodes[1].data.model.completion_params.max_tokens=1024
    draft.document.workflow.graph.nodes[1].data.sandbox_tools={terminal:false,edit:false,view_image:false,read_file:false,team:false}
    return draft
  }
  async function save(draft){
    const {hash}=await call('save',draft)
    draft.hash=hash
    const id=draft.id,{version}=await call('publish',{id,hash,access:'local'})
    return {id,hash,version}
  }
  async function run(target,conversation,extra={},onReview) {
    const run=await call(target.version?'runVersion':'debug',{...target,conversation,inputs:{'sys.query':'current'},...extra})
    const response=await call('stream',{run})
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
      const state=JSON.parse(chunk.slice(6))
      if(state.approvals?.length)await onReview(run,state.approvals[0].id)
      if(state.state!=='running')return call('trace',{id:target.id,run})
    }
    assert.fail('stream closed without result')
  }
  return {call,create,save,run,adapter}
}

test('only the answering LLM has a chat round, with reasoning separate from the reply and loaded on demand',async t=>{
  const {call,save,adapter}=fixture(t)
  const draft=await call('create',{name:'Rewrite and reply',template:'basicChat'})
  const {nodes,edges}=draft.document.workflow.graph
  nodes[1].data.model.completion_params.max_tokens=1024
  nodes.push({...structuredClone(nodes[1]),id:'rewrite'})
  edges[0].target='rewrite'
  edges.push({...edges[0],source:'rewrite',target:'llm',id:'rewrite-llm'})
  const target=await save(draft),conversation=randomUUID()
  let requests=0
  adapter.prepareCall=async()=>({async *stream(){
    if(++requests===1){
      yield {type:'reasoning-delta',text:'helper only'}
      yield {type:'text-delta',text:'new query'}
    }else{
      yield {type:'reasoning-delta',text:'note'}
      for(const text of ['<thi','nk>more</th','ink>reply'])yield {type:'text-delta',text}
    }
  }})
  const run=await call('runVersion',{...target,conversation,inputs:{'sys.query':'hello'}})
  const response=await call('stream',{run})
  const seen=new Set()
  let answer='',round
  for await(const packet of response.body.pipeThrough(new TextDecoderStream())){
    const frame=JSON.parse(packet.slice(6))
    for(const item of frame.agentRounds??[]){
      seen.add(item.id)
      assert.doesNotMatch(item.reasoning??'',/helper/)
      round=item
    }
    for(const e of frame.events)if(e.name==='AnswerChunk')answer+=e.data.text
    if(frame.state!=='running')assert.equal(frame.state,'succeeded',frame.error)
  }
  assert.equal(answer,'reply')
  assert.equal(requests,2)
  assert.match(round.reasoning,/^note\s*more$/)
  const {items:[turn]}=await call('localTurns',{id:draft.id,conversation})
  const step=turn.traces.find(s=>s.node_id==='llm')
  assert.deepEqual([...seen],[step.id])
  assert.equal(turn.traces.flatMap(s=>s.agentRounds??[]).length,1)
  assert.equal(step.agentRounds[0].hasContent,true)
  assert.equal(step.agentRounds[0].reasoning,undefined)
  assert.equal((await call('savedStep',{run,execution:step.id,attempt:1,round:1})).reasoning,round.reasoning)
})

test('only successful turns commit values; preview, published chats and new conversations are independent',async t=>{
  const {create,save,run,call}=fixture(t)
  const draft=await create(), {nodes,edges}=draft.document.workflow.graph
  draft.document.workflow.conversation_variables=[{id:randomUUID(),name:'counter',value_type:'number',value:0}]
  nodes[1].data={type:'assigner',title:'Increment',items:[{variable_selector:['conversation','counter'],input_type:'constant',operation:'+=',value:1}]}
  nodes[2].data.answer='Count: {{#conversation.counter#}}'
  const target=await save(draft),c=randomUUID()
  const preview={id:draft.id,hash:draft.hash}
  for(const spec of [target,preview]){
    assert.equal((await run(spec,c)).outputs.answer,'Count: 1')
    assert.equal((await run(spec,c)).outputs.answer,'Count: 2')
    assert.equal((await run(spec,randomUUID())).outputs.answer,'Count: 1')
  }
  nodes.push({...nodes[2],id:'post',data:{type:'http-request',title:'HTTP',url:'https://fixture.invalid/request',method:'post'}})
  edges.push({...edges[1],source:'post',id:'new'})
  edges[1].target='post'
  const reviewed=await save(draft)
  const stopped=await run(reviewed,c,{},run=>call('stop',{run}))
  assert.equal(stopped.state,'cancelled')
  const reject=(run,approval)=>call('decide',{run,approval,decisions:[{id:'1',action:'reject',reason:'请修改日期'}]})
  const failed=await run(reviewed,c,{},reject)
  assert.equal(failed.state,'failed')
  nodes[3].data.error_strategy='fail-branch'
  nodes.push({...nodes[2],id:'back',data:{...nodes[2].data,answer:'{{#conversation.counter#}} / {{#post.error_message#}}'}})
  edges.push({...edges[2],id:'branch',sourceHandle:'fail-branch',target:'back'})
  const handled=await run(await save(draft),c,{},reject)
  assert.equal(handled.state,'succeeded',handled.error)
  assert.equal(handled.outputs.answer,'3 / 用户已退回 HTTP 请求：请修改日期')
})

test('500 turns are accepted and compaction uses a separate no-tools summary without exposing it in the answer',async t=>{
  const {create,save,run,adapter}=fixture(t)
  const draft=await create(),node=draft.document.workflow.graph.nodes[1].data
  node.context={enabled:false,turns:500}
  const history=conversationHistory(Array.from({length:501},(_,i)=>({state:'succeeded',query:'query '+i,text:'reply '+i})))
  const calls=[]
  let truncate=false
  adapter.prepareCall=async()=>({async *stream(options){
    calls.push(options)
    yield {type:'text-delta',text:options.tools?'final':'summary'}
    yield {type:'finish',reason:{kind:truncate?'max-tokens':'stop'}}
  }})
  assert.equal((await run(await save(draft),randomUUID(),{history})).outputs.answer,'final')
  assert.equal(calls.length,1)
  assert.equal(calls[0].messages.length,1001)
  assert.equal(calls[0].messages[0].content[0].text,'query 1')
  node.context={enabled:true,turns:500,thresholdTokens:1000,retainRatio:0.08,maxSummaryTokens:128,outputReserveTokens:512}
  const compact=await save(draft)
  const recent={history:history.slice(-66)}
  const done=await run(compact,randomUUID(),recent)
  assert.equal(done.state,'succeeded',done.error)
  assert.equal(done.outputs.answer,'final')
  assert.equal(done.modelCalls,2)
  assert.equal(calls[1].maxTokens,128)
  assert.equal(calls[1].tools,undefined)
  assert.equal(calls[2].maxTokens,512)
  assert.match(calls[2].messages[0].content[0].text,/summary/)
  assert.match(calls[2].messages.at(-1).content[0].text,/current/)
  assert(calls[2].messages.some(m=>m.content[0].text==='query 500'))
  truncate=true
  const failure=await run(compact,randomUUID(),recent)
  assert.equal(failure.state,'failed')
  assert.match(failure.error,/摘要/)
  assert.equal(calls.length,4)
  assert.equal(failure.steps.find(s=>s.node_id==='agent').attempts[0].messages.length,133)
})

test('context keeps the latest tool group intact, preserves the original task and never discards failed summaries',async()=>{
  const model={contextWindow:4096,maxTokens:512}
  const text=(role,text)=>({role,content:[{type:'text',text}]})
  const pair=(id,result)=>[{role:'assistant',content:[{type:'tool-call',id,name:'book',arguments:'{}'}]},
    {...text('tool',result),toolCallId:id}]
  const task=text('user','current')
  const history=[task,...pair('first','a'.repeat(5000)),...pair('last','confirmed')]
  const policy=workflowContextSchema.parse({enabled:true,thresholdTokens:1000,retainRatio:0.05,maxSummaryTokens:128})
  const context=agentContext(policy,model,512,'',[])
  const trace={rounds:[{},{}],messages:history}
  const after=await context.prepare(history,task,trace,async input=>{
    assert.equal(input[0].content[0].id,'first')
    assert.equal(input[1].toolCallId,'first')
    return 'prior'
  })
  assert.deepEqual(after.slice(1),[task,...pair('last','confirmed')])
  assert.equal(trace.compactions[trace.rounds[0].messageEpoch].messages,history)
  await assert.rejects(context.prepare([text('user','x'.repeat(18000)),task],task,trace,()=>assert.fail()),/容量/)
  const long=text('user','x'.repeat(5000))
  await assert.rejects(context.prepare([long],long,trace,()=>assert.fail()),/早期轮次/)
})

test('v3 migration tags published turns once, keeps previews private, and reads up to 500 complete turns',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zs-memory-db-')),path=join(dir,'studio.sqlite')
  const id=randomUUID(),conversation=randomUUID(),version_id=randomUUID()
  let db=openStudioDatabase(path)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  db.exec('DROP TABLE preview_chat; DROP TABLE preview_progress; PRAGMA user_version=3; BEGIN')
  const add=db.prepare('INSERT INTO previews VALUES(?,?,?,?)')
  const body={state:'succeeded',conversation_id:conversation,version_id,outputs:{answer:'ok'}}
  for(let i=0;i<501;i++)add.run(randomUUID(),id,i,JSON.stringify({...body,inputs:{'sys.query':String(i)}}))
  add.run(randomUUID(),id,502,JSON.stringify({...body,version_id:'f'.repeat(64)}))
  add.run(randomUUID(),id,503,JSON.stringify({...body,local:false}))
  db.exec('COMMIT')
  db.close()
  db=openStudioDatabase(path)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,4)
  const history=localTurns(db,{id,conversation},500)
  assert.equal(history.length,500)
  assert.equal(history[0].query,'1')
  assert.equal(history.at(-1).query,'500')
  db.close()
  db=openStudioDatabase(path)
  assert.equal(localTurns(db,{id,conversation},10).length,10)
})

test('a parallel browser action keeps the scheduled model checkpoint and its exact execution',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const db=openStudioDatabase(':memory:')
  t.after(()=>db.close())
  const id=randomUUID(),run=randomUUID(),execution=randomUUID(),browser=randomUUID()
  const round={calls:[]},trace={service:'agent',rounds:[round]}
  const requests=new Map([[execution,[trace]],[browser,[{service:'browser',calls:[]}]]])
  const log=liveLog({result:{},listeners:[]},{id:run,inputs:{}},requests,
    body=>db.prepare('INSERT INTO previews VALUES(?,?,?,?)').run(run,id,Date.now(),body),progressWriter(db))
  log.register()
  log.node('NodeRunStartedEvent',{id:execution})
  log.model(trace,execution,1)
  log.startModel()
  log.round(trace,round).push('analysis')
  log.node('NodeRunStartedEvent',{id:browser})
  log.checkpoint(browser,true)
  t.mock.timers.tick(2001)
  const args={id,run,execution,attempt:1,round:1}
  assert.equal(savedStep(db,args).reasoning,'analysis')
  assert.throws(()=>savedStep(db,{...args,id:randomUUID()}),/已过期/)
  log.release()
})

test('independent readers see durable browser progress before dispatch and recover it after an interruption',t=>{
  const dir=mkdtempSync(join(tmpdir(),'zs-progress-')),path=join(dir,'studio.sqlite')
  const db=openStudioDatabase(path),second=openStudioDatabase(path)
  t.after(()=>{second.close();db.close();rmSync(dir,{recursive:true,force:true})})
  const id=randomUUID(),draft=randomUUID(),requests=new Map()
  const run={result:{},toolCalls:[]}
  const log=liveLog(run,{id,created_at:Date.now(),inputs:{}},requests,
    body=>db.prepare('INSERT INTO previews VALUES(?,?,?,?)').run(id,draft,Date.now(),body),progressWriter(db))
  log.register()
  const read=()=>readLive(second,JSON.parse(second.prepare('SELECT body FROM previews WHERE id=?').get(id).body))
  for(const key of ['a','b']){
    const identity={id:key,node_id:'fixed',node_title:'Read'}
    const call={name:'zhishu_browser',started:Date.now(),arguments:'private'}
    requests.set(key,[{service:'browser',calls:[call]}])
    log.node('NodeRunStartedEvent',identity)
    log.tool(call,'zhishu_browser.read')
    log.checkpoint(key,true)
    const pending=read()
    const saved=pending.steps.at(-1).attempts[0].calls[0]
    assert.equal(saved.callIndex,key==='a'?0:1)
    assert.equal(saved.arguments,undefined)
    assert.equal(saved.elapsed,undefined)
    if(key==='a'){
      call.elapsed=42
      log.checkpoint(key)
      log.node('NodeRunSucceededEvent',identity)
    }
  }
  recoverLiveLogs(second)
  assert.equal(read().state,'running')
  db.prepare("UPDATE previews SET body=json_set(body,'$.created_at',0) WHERE id=?").run(id)
  recoverLiveLogs(second)
  const restored=read()
  assert.equal(restored.state,'cancelled')
  assert.deepEqual(restored.steps.map(item=>item.state),['succeeded','cancelled'])
  assert.equal(restored.steps[0].attempts[0].calls[0].elapsed,42)
  assert.equal(restored.toolCalls,2)
  assert.equal(db.prepare('SELECT count(*) n FROM preview_progress').get().n,0)
  assert.throws(()=>log.checkpoint('b',true),/无法保存运行进度/)
  log.release()
})
