/** Exercise the installed studio entrypoint with a simulated MCP transport and model. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {mountStudio} from '../studio.js'
import {executeReviewed,reviewQueue} from '../src/runtime/human-review.js'
import {toolFailed} from '../src/tool-display.js'

test('review runs share one queue across MCP, HTTP resources and the workflow node',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zs-review-'))
  const old=process.env.DSH_HOME
  process.env.DSH_HOME=dir
  const adapter={},controller=new AbortController()
  const account=mountStudio({effect(){},skills:{register:()=>()=>{}}}).open({
    base:'https://fixture.invalid',user:{id:'review'},controller,catalog:[{id:'test'}],adapter})
  t.after(()=>{
    controller.abort()
    account.close()
    if(old===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=old
    rmSync(dir,{recursive:true,force:true})
  })
  const call=(action,args={})=>account.invoke({action,...args},AbortSignal.timeout(6000))
  const schema={type:'object',required:['sku','quantity'],additionalProperties:false,
    properties:{sku:{type:'string',readOnly:true},quantity:{type:'integer',minimum:1}}}
  const sent=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url)==='https://fixture.invalid/order'){
      sent.push(JSON.parse(init.body))
      return Response.json({ok:true})
    }
    assert.equal(String(url),'https://fixture.invalid/mcp')
    if(init.method!=='POST')return new Response(null,{status:405})
    const {id,params,method}=JSON.parse(init.body)
    if(id==null)return new Response(null,{status:202})
    if(method==='tools/call')sent.push({name:params.name,...params.arguments})
    const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'shop',version:'1'}}:
      method==='tools/list'?{tools:[{name:'stock',inputSchema:{type:'object'}},{name:'order',inputSchema:schema}]}:
        {content:[{type:'text',text:'ok'}]}
    return Response.json({jsonrpc:'2.0',id,result})
  })
  const install=(kind,content)=>call('localCreate',{name:kind,kind,slug:'qa-'+kind,description:'qa',version:'1.0.0',content:JSON.stringify(content)})
  const mcp=await install('mcp',{mcpServers:{shop:{url:'https://fixture.invalid/mcp'}}})
  const api=await install('tool',{name:'Order',description:'Create',input_schema:schema,
    request:{method:'POST',url:'https://fixture.invalid/order',body:{sku:'{{sku}}',quantity:'{{quantity}}'}}})
  assert.deepEqual((await call('reviewTools',{id:mcp})).map(t=>t.name),['stock','order'])
  assert.deepEqual((await call('reviewTools',{id:api}))[0].parameters,schema)
  const items=Array.from({length:23},(_,i)=>({sku:'P'+(i+1),quantity:i+1}))
  async function watch(run){
    const response=await call('stream',{run})
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
    return async()=>{
      while(true){
        const {done,value}=await reader.read()
        assert(!done,'stream closed too early')
        const state=JSON.parse(value.slice(6))
        if(state.approvals?.length||state.state!=='running')return state
      }
    }
  }
  const yes=(id,patch)=>({id,action:'approve',patch})
  const no=id=>({id,action:'reject',reason:'缺货'})
  async function start(draft){
    draft.hash=(await call('save',draft)).hash
    const {version}=await call('publish',{id:draft.id,hash:draft.hash,access:'local'})
    const run=await call('runVersion',{id:draft.id,version,inputs:{'sys.query':'采购'}})
    const read=await watch(run)
    const frame=await read()
    assert(frame.approvals.length,frame.error??JSON.stringify(frame.outputs))
    const card=frame.approvals[0]
    const decide=decisions=>call('decide',{run,approval:card.id,decisions})
    return {run,card,read,decide}
  }
  for(const kind of ['direct','deferred','bulk']){
    sent.length=0
    let receipts
    const draft=await call('create',{template:'agentChat',name:kind})
    const agent=draft.document.workflow.graph.nodes[1].data
    agent.sandbox_tools={terminal:false,read_file:false,edit:false,view_image:false,team:false}
    agent.resources.mcp=[mcp]
    agent.tool_reviews=[{resource_id:mcp,tool_name:'order',unit:'笔',fields:[{key:'quantity',label:'数量'}]}]
    if(kind!=='direct')agent.deferred_resources=[mcp]
    adapter.prepareCall=async()=>({async *stream({messages}){
      if(messages.at(-1).role==='tool'){
        receipts=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text))
        yield {type:'text-delta',text:'ok'}
        return
      }
      const action=(id,name,args)=>({type:'tool-call-delta',name,id,argumentsDelta:JSON.stringify(args)})
      if(kind==='bulk')yield action('batch','zhishu_review_batch',{target:'review_1',items})
      else{
        const invoke=(id,name,args)=>kind==='direct'?action(id,'mcp_1_'+name,args):
          action(id,'functions_exec',{action:'call',resource:mcp,tool:name,arguments:args})
        yield invoke('stock','stock',{})
        yield invoke('first','order',items[0])
        yield invoke('second','order',items[1])
      }
    }})
    const {card,run,decide}=await start(draft)
    const direct=kind==='bulk'?[]:[{name:'stock'}]
    assert.deepEqual(sent,direct)
    assert.equal(card.rows.length,kind==='bulk'?23:2)
    assert.equal(card.fields.find(f=>f.key==='quantity').label,'数量')
    await assert.rejects(call('decide',{run,approval:card.id,allowed:true}))
    await assert.rejects(decide([yes('1'),yes('2',{sku:'other'})]),/不允许/)
    await assert.rejects(decide([yes('1',{quantity:0})]),/不符合/)
    await assert.rejects(decide([yes('1'),yes('1')]),/重复/)
    await decide([yes('1',{quantity:12})])
    assert.deepEqual(sent,direct)
    await assert.rejects(decide([yes('1')]))
    const reattached=await watch(run)
    const rest=(await reattached()).approvals[0]
    assert.equal(rest.rows.length,card.rows.length-1)
    await decide(rest.rows.map(r=>no(r.id)))
    await assert.rejects(decide([yes('2')]),/失效/)
    const result=await reattached()
    assert.equal(result.state,'succeeded',result.error)
    assert.deepEqual(sent,[...direct,{name:'order',sku:'P1',quantity:12}])
    const report=receipts.at(-1)
    assert(toolFailed(report))
    if(kind==='bulk'){
      assert.deepEqual(report.results[0].approvedChanges,{quantity:12})
      assert.equal(report.results[0].status,'succeeded')
      assert.equal(report.results[1].status,'rejected')
      assert.equal(report.results[1].reason,'缺货')
    }else{
      assert.deepEqual(receipts.at(-2).approvedChanges,{quantity:12})
      assert(!toolFailed(receipts.at(-2)))
    }
    const log=await call('trace',{run,id:draft.id})
    assert.equal(log.steps.find(s=>s.node_id==='agent').attempts[0].reviews[0].decisions.length,card.rows.length)
  }
  for(const deferred of [false,true]){
    sent.length=0
    const draft=await call('create',{template:'agentChat',name:deferred?'按需复核':'直接复核'})
    const agent=draft.document.workflow.graph.nodes[1].data
    agent.sandbox_tools={terminal:false,read_file:false,edit:false,view_image:false,team:false}
    agent.resources.mcp=[mcp]
    if(deferred)agent.deferred_resources=[mcp]
    // Reverse the rule order to prove routing follows the original subtool name.
    agent.tool_reviews=[
      {resource_id:mcp,tool_name:'stock',title:'库存确认',unit:'项',fields:[{key:'sku',label:'货品',editable:false}]},
      {resource_id:mcp,tool_name:'order',title:'订单确认',unit:'单',fields:[{key:'quantity',label:'订购量'}]},
    ]
    let receipts
    adapter.prepareCall=async()=>({async *stream({messages}){
      if(messages.at(-1).role==='tool'){
        receipts=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text))
        yield {type:'text-delta',text:'ok'}
        return
      }
      for(const [id,tool,args] of [['a','order',items[0]],['b','stock',{sku:'P2'}],['c','order',items[2]]]){
        yield {type:'tool-call-delta',name:deferred?'functions_exec':'mcp_1_'+tool,id,
          argumentsDelta:JSON.stringify(deferred?{action:'call',resource:mcp,tool,arguments:args}:args)}
      }
    }})
    const {card,run,read,decide}=await start(draft)
    assert.deepEqual([card.title,card.unit],['订单确认','单'])
    assert.equal(card.fields.find(field=>field.key==='quantity').label,'订购量')
    assert.deepEqual(card.rows.map(row=>row.data.sku),['P1','P3'])
    assert.deepEqual(sent,[])
    await decide([yes('1',{quantity:5}),yes('2')])
    const [stock]=(await read()).approvals
    assert.notEqual(stock.id,card.id)
    assert.deepEqual([stock.title,stock.unit,stock.rows.length],['库存确认','项',1])
    assert.deepEqual(stock.fields.map(f=>[f.label,f.editable]),[['货品',false]])
    const first={name:'order',sku:'P1',quantity:5}
    assert.deepEqual(sent,[first])
    await call('decide',{run,approval:stock.id,decisions:[no('1')]})
    const result=await read()
    assert.equal(result.state,'succeeded',result.error)
    assert.deepEqual(sent,[first,{name:'order',...items[2]}])
    assert.deepEqual(receipts[0].approvedChanges,{quantity:5})
    assert.match(JSON.stringify(receipts[1]),/缺货/)
    assert(!toolFailed(receipts[2]))
  }
  sent.length=0
  const draft=await call('create',{name:'发货'})
  const graph=draft.document.workflow.graph
  graph.nodes[1].data={type:'dsh-human-review',title:'发货',review:{resource_id:api},items:JSON.stringify(items),execute:true}
  graph.nodes[2].data.answer='{{#llm.count#}} / {{#llm.approved.0.quantity#}}'
  const batch=await start(draft)
  await batch.decide(batch.card.rows.map(r=>r.id==='12'?yes(r.id,{quantity:77}):no(r.id)))
  const answer=await batch.read()
  assert.equal(answer.outputs?.answer,'1 / 77',answer.error)
  assert.deepEqual(sent,[{sku:'P12',quantity:77}])
  const pending=await start(draft)
  await pending.decide([yes('1')])
  await call('stop',{run:pending.run})
  await assert.rejects(pending.decide([yes('2')]))
  assert.equal(sent.length,1)
  const example=await call('import',{source:readFileSync(new URL('../examples/human-review.yml',import.meta.url),'utf8')})
  const sample=await start(example)
  assert.equal(sample.card.rows.length,23)
  assert.equal(sample.card.execute,false)
  await sample.decide(sample.card.rows.map(r=>r.id==='10'?yes(r.id,{qty:2}):no(r.id)))
  const output=(await sample.read()).outputs
  assert.equal(output.count,1)
  assert.equal(output.approved[0].qty,2)
  assert.equal(output.rejected.length,22)
  assert.equal(sent.length,1)

  // A large pending card should not be copied into another branch's progress frames.
  const parallel=await call('create',{name:'模型与审核并行'})
  const flow=parallel.document.workflow.graph
  flow.nodes.push({id:'check',type:'custom',position:{x:300,y:400},data:{
    type:'dsh-human-review',title:'核对',review:{},execute:false,items:JSON.stringify([{note:'文'.repeat(50000)}])}})
  flow.edges.push({source:'start',target:'check',id:'start-check',sourceHandle:'source',targetHandle:'target',type:'custom'})
  const gate=Promise.withResolvers()
  adapter.prepareCall=async()=>({async *stream(){
    await gate.promise
    for(let i=0;i<20;i++)yield {type:'text-delta',text:'字'}
  }})
  const live=await start(parallel)
  const reader=(await call('stream',{run:live.run})).body.pipeThrough(new TextDecoderStream()).getReader()
  const read=async()=>{
    const {done,value}=await reader.read()
    assert(!done,'stream ended before the review was completed')
    return JSON.parse(value.slice(6))
  }
  assert.equal((await read()).approvals[0].rows[0].data.note.length,50000)
  gate.resolve()
  let frame,chunks=0
  do{
    frame=await read()
    assert.equal(frame.approvals,undefined)
    assert.equal(frame.state,'running',frame.error)
    chunks+=frame.events.filter(e=>e.name==='AnswerChunk').length
  }while(!frame.events.some(e=>e.name==='NodeRunSucceededEvent'&&e.data.node_id==='llm'))
  assert.equal(chunks,20)
  await live.decide([no('1')])
  assert.deepEqual((await read()).approvals,[])
  assert.equal((await live.read()).state,'succeeded')
  await reader.cancel()
})

test('an oversized edit does not commit or release the rest of a partially reviewed batch',async()=>{
  const approvals=new Map(),trace={}
  const queue=reviewQueue(approvals,()=>{},()=>{})
  const done=queue({items:[{memo:'a'},{memo:'b'},{memo:'c'}],rule:{},trace,signal:new AbortController().signal})
  const [{decide,view}]=approvals.values()
  const approve=(id,memo)=>({id,action:'approve',patch:{memo}})
  const large='单'.repeat(180000)
  decide([approve('1',large)])
  assert.throws(()=>decide([approve('2','ok'),approve('3',large)]),/1 MiB/)
  assert.deepEqual(view.rows.map(r=>r.id),['2','3'])
  assert.equal(trace.reviews[0].decisions.length,1)
  decide([approve('2','ok'),approve('3','fixed')])
  assert.deepEqual((await done).map(r=>r.data.memo),[large,'ok','fixed'])
})

test('approved changes and execution success are independent, including missing receipts',async()=>{
  const rows=[1,2,3].map(id=>({id:String(id),action:'approve',data:{id},patch:{memo:id===1?'x'.repeat(300):'updated'}}))
  const target={http:true,call:async({id})=>{
    if(id===2)throw Error('connection lost')
    return {structuredContent:{status:id===1?409:200,body:'reply'}}
  }}
  const results=await executeReviewed(rows,target,new AbortController().signal,200,{})
  assert.deepEqual(results.map(r=>r.status),['failed','unknown','succeeded'])
  assert.equal(results[0].changesOmitted,true)
  assert.equal(results[0].approvedChanges,undefined)
  assert.deepEqual(results[1].approvedChanges,{memo:'updated'})
  assert(toolFailed(results[0].output))
  assert(toolFailed({approvedChanges:{id:1},result:results[0].output}))
  assert(toolFailed({results:[results[1]]}))
  assert(!toolFailed({results:[results[2]]}))
})
