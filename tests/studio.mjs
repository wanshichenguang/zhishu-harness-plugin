import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mountStudio } from '../studio.js'
import { zipSync, strToU8 } from 'fflate'
import { randomUUID } from 'node:crypto'

const folder = mkdtempSync(join(tmpdir(), 'zs-studio-'))
process.env.DSH_HOME = folder
const factory = mountStudio({ effect() {}, skills:{ register:()=>()=>{} } })
const original = globalThis.fetch
let count = 0
globalThis.fetch = async (url, {body}) => {
  assert.equal(url, 'http://example.test/knowledge/search')
  assert.deepEqual(JSON.parse(body).collection_ids, [12])
  return Response.json({ code:0, data:{ items:[{ content:'Answer is 42' }] } })
}
const adapter = { prepareCall: async () => ({
  async *stream({messages, tools}) {
    count++
    assert.equal(tools[0].name, 'knowledge_search')
    assert.match(messages[0].content[0].text, /Find question/)
    if (messages.at(-1).role === 'user') {
      yield { type:'tool-call-delta', name:'knowledge_search', id:'lookup', argumentsDelta:'{"query":"question"}' }
    } else {
      assert.equal(messages.at(-1).toolCallId, 'lookup')
      assert.match(messages.at(-1).content[0].text, /Answer is 42/)
      yield { type:'text-delta', text:'42' }
    }
  },
}) }
const grant = { base:'http://example.test', controller:new AbortController(), user:{id:'test'}, catalog:[{id:'qa'}], adapter }
const studio = factory.open(grant)
const call = (action, args = {}) => studio.invoke({action, ...args})
try {
  const previous = factory.open({ ...grant, base: 'https://103.47.80.86:18080/api/v1/client' })
  const oldDraft = await previous.invoke({ action: 'create', name: 'Migration' })
  previous.close()
  const base = 'https://175.178.235.165:18080/api/v1/client'
  const otherUser = factory.open({ ...grant, base, user: { id: 'other' } })
  assert.equal((await otherUser.invoke({ action: 'list' })).drafts.length, 0)
  otherUser.close()
  const migrated = factory.open({ ...grant, base })
  assert.equal((await migrated.invoke({ action: 'list' })).drafts[0].id, oldDraft.id)
  migrated.close()
  const {id, document, hash} = await call('create', { name:'Agent test' })
  const node = document.workflow.graph.nodes.find(n => n.id === 'llm')
  node.data = { type:'dsh-agent', title:'Agent', model:node.data.model, task:'Find {{#sys.query#}}',
    variables:[{variable:'input', value_selector:['sys','query']}], max_steps:3, timeout_seconds:5,
    resources:{skill:[],tool:[],mcp:[],workflow:[],prompt:[],knowledge:['12']}, approval:'ask', ask_user:true,
    execution:{environment:'sandbox',sandbox:'platform'} }
  const saved = await call('save', {id, document, hash})
  assert.doesNotMatch(await call('export',{id}),/ask_user:|approval:/)
  await assert.rejects(call('save', {id, document, hash}), error => error.status === 409)
  const run = await call('debug', {id, ...saved, inputs:{'sys.query':'question'}})
  let report
  for (let i=0;i<100;i++) {
    report = await call('progress', {run, offset:0})
    if (report.state !== 'running') break
    await delay(10)
  }
  assert.equal(report.state, 'succeeded', report.error)
  assert.equal(report.outputs.answer, '42')
  assert.equal(count, 2)
  const snapshot = await call('publish', {id, ...saved, access:'local'})
  assert.equal((await call('version', {id,version:snapshot.version})).app.name, 'Agent test')
  const imported = await call('import', { source:await call('export', {id}) })
  const created = await studio.operate({action:'create',source:await studio.operate({action:'read',id})})
  assert.equal(created.state, 'draft')
  assert.equal((await studio.operate({action:'workflows'})).length, 3)
  const normalFetch = globalThis.fetch
  globalThis.fetch = async (url, {body}) => {
    if (url === 'http://example.test/workflow-apps') return Response.json({code:0,data:{items:[{name:'Hosted',snapshot:'private'}]}})
    if (url === 'http://example.test/knowledge/collections/12/wiki?topic=QA&offset=30')
      return Response.json({code:0,data:{sources:[{document_id:'42',summary:'Fact',content:'long passage'}]}})
    assert.equal(JSON.parse(body).scope,'wiki')
    return Response.json({code:0,data:{items:[{content:'Evidence'}]}})
  }
  assert.deepEqual(JSON.parse(JSON.stringify(await studio.operate({action:'hosted'}))),[{name:'Hosted'}])
  const article = await studio.operate({action:'wiki',collection_id:'12',topic:'QA',page:2})
  assert.deepEqual(article.sources,[{document_id:'42',summary:'Fact'}])
  assert.deepEqual(await studio.operate({action:'search',collection_ids:['12'],query:'QA',scope:'wiki'}),[{content:'Evidence'}])
  globalThis.fetch = normalFetch
  assert.equal(imported.document.app.name, 'Agent test')
  assert.notEqual(imported.id, id)
  console.log('Agent retrieval, draft conflicts, local versions and YAML verified')
  const parallel = await call('create', { name:'Parallel retrieval' })
  const graph = parallel.document.workflow.graph
  const lookup = (id, selector) => ({ id, type:'custom', position:{x:300,y:200},
    data:{type:'knowledge-retrieval', title:id, dataset_ids:['12'], query_variable_selector:selector,
      retrieval_mode:'multiple', multiple_retrieval_config:{}, metadata_filtering_mode:'disabled'} })
  graph.nodes.push(lookup('raw', ['sys','query']), lookup('rewritten', ['llm','text']),
    {id:'merge',type:'custom',position:{x:600,y:200},data:{type:'code',title:'Merge',code_language:'python3',
      code:'def main(raw, rewritten):\n    return {"result": raw[0]["content"] + rewritten[0]["content"]}',
      outputs:{result:{type:'string'}}, variables:['raw','rewritten'].map(variable => ({variable,value_selector:[variable,'result']}))}})
  graph.nodes.find(n=>n.id==='answer').data.answer = '{{#merge.result#}}'
  graph.edges = [['start','llm'],['start','raw'],['llm','rewritten'],['raw','merge'],['rewritten','merge'],['merge','answer']]
    .map(([source,target])=>({source,target,id:source+'-'+target,sourceHandle:'source',targetHandle:'target',type:'custom'}))
  const version = await call('save',{id:parallel.id,hash:parallel.hash,document:parallel.document})
  const seen = new Set()
  const both = Promise.withResolvers()
  globalThis.fetch = async (url, {body}) => {
    const data = JSON.parse(body)
    if (url.endsWith('/knowledge/search')) {
      seen.add(data.query)
      if (seen.size === 2) both.resolve()
      await Promise.race([both.promise,delay(500,undefined,{ref:false}).then(()=>assert.fail('Retrieval serialized'))])
      return Response.json({code:0,data:{items:[{content:data.query}]}})
    }
    assert(url.endsWith('/code/execute'))
    assert.equal(data.language,'python3')
    assert.equal(data.inputs.raw[0].content,'original')
    assert.equal(data.inputs.rewritten[0].content,'rewrite')
    return Response.json({code:0,data:{outputs:{result:'originalrewrite'},logs:''}})
  }
  adapter.prepareCall = async () => ({async *stream(){yield {type:'text-delta',text:'rewrite'}}})
  const parallelRun = await call('debug',{id:parallel.id,...version,inputs:{'sys.query':'original'}})
  for (let i=0;i<100;i++) {
    report = await call('progress',{run:parallelRun,offset:0})
    if (report.state !== 'running') break
    await delay(10)
  }
  assert.equal(report.state,'succeeded',report.error)
  assert.equal(report.outputs.answer,'originalrewrite')
  console.log('Parallel retrieval and code join verified')
  const content = JSON.stringify({mcpServers:{qa:{url:'platform://qa',authentication:'platform'}}})
  let requests=0, published
  globalThis.fetch = async (address, init) => {
    const url = String(address)
    const ok = data => Response.json({code:0,data})
    if (url.endsWith('/resources/5/pull')) return ok({
      id:'5', resource_id:'5',slug:'qa',name:'QA',kind:'mcp',state:'published',version:'1.0',description:'QA',
      sha256:createHash('sha256').update('{"content": '+JSON.stringify(content)+'}').digest('hex'),payload:{content},
    })
    if (url.endsWith('/workflow-apps')) {
      if (init.method==='GET') return ok({items:[]})
      published = JSON.parse(init.body).snapshot
      return ok({review_state:'private'})
    }
    if (url.endsWith('/mcp')) return ok([{id:'qa'}])
    assert.equal(String(url),'http://example.test/qa/mcp/')
    assert.equal(init.redirect,'error')
    const rpc=JSON.parse(init.body)
    const respond = result=>Response.json({jsonrpc:'2.0',id:rpc.id,result})
    if (rpc.method==='initialize') return respond({protocolVersion:rpc.params.protocolVersion, capabilities:{tools:{}},serverInfo:{name:'QA',version:'1.0'}})
    if (rpc.method==='tools/list') return respond({tools:[{name:'lookup',inputSchema:{type:'object',properties:{}}}]})
    if (rpc.method==='tools/call') { requests++; throw new DOMException('QA timeout','TimeoutError') }
    return new Response(null,{status:202})
  }
  const key=await call('install',{id:'5'})
  node.data.resources.mcp=[key]
  node.data.resources.knowledge=[]
  const revised=await call('save',{id,document,hash:saved.hash})
  await call('publish',{id,...revised,access:'owner'})
  assert.equal(published.resources[0].settings.url,'http://example.test/qa/mcp/')
  assert.equal(published.resources[0].settings.platformIdentity,true)
  assert.match(published.source,/ask_user: false/)
  assert.match(published.source,/approval: allow/)
  adapter.prepareCall=async()=>({async *stream({messages,tools}) {
    if(messages.at(-1).role==='user') yield {type:'tool-call-delta',id:'qa',name:tools[0].name,argumentsDelta:'{}'}
    else yield {type:'text-delta',text:JSON.parse(messages.at(-1).content[0].text).error}
  }})
  {
    const run=await call('debug',{id,...revised,inputs:{'sys.query':'question'}})
    for(let i=0;i<150;i++) {
      report=await call('progress',{run,offset:0})
      if(report.state!=='running') break
      assert.deepEqual(report.approvals,[])
      await delay(10)
    }
    assert.equal(report.state,'succeeded',report.error)
    assert.equal(requests,1)
    assert.match(report.outputs.answer,/timeout/i)
  }
  console.log('MCP binding, automatic execution and timeout recovery verified')
  const skillText='---\nname: qa\ndescription: test\n---\nQA skill'
  const zip=Buffer.from(zipSync({'SKILL.md':strToU8(skillText)})).toString('base64')
  const digest=createHash('sha256').update('{"content": '+JSON.stringify(skillText)+', "zip_base64": "'+zip+'"}').digest('hex')
  const sandboxId=randomUUID(), assetId=randomUUID(), operations=[]
  globalThis.fetch=async(url, {body})=>{
    const ok=data=>Response.json({code:0,data})
    const args=JSON.parse(body??'{}')
    if(url.endsWith('/resources/6/pull')) return ok({id:'6',resource_id:'6',slug:'qa',name:'QA skill',
      kind:'skill',state:'published',version:'1',description:'QA',sha256:digest,payload:{content:skillText,zip_base64:zip}})
    if(url.includes('/skills')) return ok({id:assetId,workflow_id:id,sha256:digest,source_version_id:6,
      files:[{path:'SKILL.md',data:Buffer.from(skillText).toString('base64')}]})
    if(url.endsWith('/sandboxes/acquire')) {
      operations.push('acquire')
      return ok({id:sandboxId,pending:false,revision:2,desired_state:'running',observed_state:'running',policy:{command_seconds:5}})
    }
    assert(url.includes('/sandboxes/'+sandboxId+'/'))
    if(url.endsWith('/state')) {
      operations.push(args.desired_state)
      assert.equal(args.revision,2)
      return ok({})
    }
    operations.push(args.kind)
    return ok({id:randomUUID(),state:'finished',uncertain:false,result:args.kind==='command'
      ? {stdout:'MzQy',stderr:'',exit_code:0,timed_out:false,truncated:false,cancelled:false}
      : {file:{}}})
  }
  node.data.resources.skill=[await call('install',{id:'6'})]
  node.data.resources.mcp=[]
  node.data.approval='allow'
  const config=await call('save',{id,document,hash:revised.hash})
  adapter.prepareCall=async()=>({async *stream({messages}) {
    if(messages.at(-1).role==='user') yield {type:'tool-call-delta',id:'sum',name:'run_command',argumentsDelta:'{"command":"echo 342"}'}
    else yield {type:'text-delta',text:JSON.parse(messages.at(-1).content[0].text).stdout}
  }})
  const sandboxRun=await call('debug',{id,...config,inputs:{'sys.query':'question'}})
  for(let i=0;i<100;i++) {
    report=await call('progress',{run:sandboxRun,offset:0})
    if(report.state!=='running') break
    await delay(10)
  }
  assert.equal(report.state,'succeeded',report.error)
  assert.equal(report.outputs.answer,'342')
  assert.deepEqual(operations,['acquire','file','command','deleted'])
  assert.equal(report.warning,undefined)
  console.log('Sandbox upload, command execution and release request verified')
  const child = await call('create',{name:'Child'})
  const childGraph = child.document.workflow.graph
  childGraph.nodes=childGraph.nodes.filter(n=>n.id!=='llm')
  childGraph.nodes.find(n=>n.id==='answer').data.answer='Child: {{#sys.query#}}'
  childGraph.edges=[{id:'start-answer',source:'start',target:'answer',type:'custom',sourceHandle:'source',targetHandle:'target'}]
  await call('save',child)
  const yaml=await call('export',child)
  const api=JSON.stringify({name:'Lookup',description:'Get value',input_schema:{type:'object',required:['key'],properties:{key:{type:'string'}}},
    request:{url:'https://example.test/items/{{key}}',method:'POST',query:{q:'{{key}}'},body:{value:'{{key}}'}}})
  let lookedUp=false
  globalThis.fetch=async(url, init)=>{
    if(String(url).startsWith('http://example.test/resources/')) {
      const id=String(url).split('/').at(-2), isTool=id==='7'
      const content=isTool ? api : yaml
      const sha256=createHash('sha256').update('{"content": '+JSON.stringify(content)+'}').digest('hex')
      return Response.json({code:0,data:{id,resource_id:id,slug:'qa-'+id,name:'QA '+id,kind:isTool?'tool':'workflow',
        state:'published',version:'1',description:'QA',sha256,payload:{content}}})
    }
    assert.equal(url.href,'https://example.test/items/QA%2F1?q=QA%2F1')
    assert.equal(init.headers.has('Authorization'),false)
    assert.deepEqual(JSON.parse(init.body),{value:'QA/1'})
    lookedUp=true
    return new Response('verified')
  }
  node.data.resources.skill=[]
  node.data.resources.tool=[await call('install',{id:'7'})]
  const pulled=await call('install',{id:'8'})
  const catalog=await call('list')
  const childId=catalog.installed.find(row=>row.local===pulled).draftId
  assert(catalog.drafts.some(row=>row.id===childId))
  node.data.resources.workflow=[childId]
  const final=await call('save',{id,document,hash:config.hash})
  adapter.prepareCall=async()=>({async *stream({messages}) {
    const last=messages.at(-1)
    if(last.role==='user') yield {type:'tool-call-delta',id:'http',name:'http_tool_1',argumentsDelta:'{"key":"QA/1"}'}
    else if(last.toolCallId==='http') yield {type:'tool-call-delta',id:'child',name:'workflow_1',
      argumentsDelta:JSON.stringify({'sys.query':JSON.parse(last.content[0].text).body})}
    else yield {type:'text-delta',text:JSON.parse(last.content[0].text).answer}
  }})
  const parent=await call('debug',{id,...final,inputs:{'sys.query':'question'}})
  for(let i=0;i<100;i++) {
    report=await call('progress',{run:parent,offset:0})
    if(report.state!=='running') break
    await delay(10)
  }
  assert.equal(report.state,'succeeded',report.error)
  assert(lookedUp)
  assert.equal(report.outputs.answer,'Child: verified')
  const [summary]=await call('logs',{id})
  const log=await call('trace',{id,run:summary.id})
  assert.equal(log.id,parent)
  assert.match(log.outputs.answer,/Child: verified/)
  assert(log.steps.some(step=>step.node_run_result?.outputs))
  const agentTrace=log.steps.flatMap(step=>step.attempts??[]).find(item=>item.service==='agent')
  assert(agentTrace.rounds.length>=2)
  assert.equal(agentTrace.rounds[0].calls[0].name,'http_tool_1')
  assert.equal(agentTrace.rounds[1].calls[0].result.answer,'Child: verified')
  assert(agentTrace.rounds[1].messageCount>agentTrace.rounds[0].messageCount)
  assert(log.steps.length>=3)
  console.log('HTTP tool and nested workflow verified')
  const bot=await call('create',{name:'Chat',template:'agentChat'})
  const agent=bot.document.workflow.graph.nodes[1].data
  agent.model.completion_params.reasoning_effort='high'
  const changed=await call('save',bot)
  const gate=Promise.withResolvers()
  adapter.prepareCall=async()=>({async *stream(args) {
    assert.equal(args.messages.length,21)
    assert.equal(args.messages[0].content[0].text,'turn2')
    assert.equal(args.reasoningEffort,'high')
    assert.equal(args.temperature,0.7)
    assert.equal(args.maxTokens,20000)
    yield {type:'text-delta',text:'first'}
    await gate.promise
    yield {type:'text-delta',text:' second'}
  }})
  const live=await call('debug',{id:bot.id,...changed,inputs:{'sys.query':'hello'},
    history:Array.from({length:12},(_,i)=>({query:'turn'+i,answer:'answer'}))})
  const controller=new AbortController()
  const response=await studio.invoke({action:'stream',run:live},controller.signal)
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  for(;;){
    const {value,done}=await reader.read()
    assert(!done)
    const state=JSON.parse(value.slice(6))
    if(state.events.some(e=>e.name==='AnswerChunk' && e.data.text==='first')) gate.resolve()
    if(state.state!=='running'){
      assert.equal(state.outputs?.answer,'first second',state.error)
      break
    }
  }
  console.log('Agent first chunk, latest ten turns and model parameters verified')
  const direct=await call('create',{name:'Direct'})
  const graphDirect=direct.document.workflow.graph
  graphDirect.nodes[1].data={title:'Direct',type:'workflow-call',workflow_id:child.id,query_variable_selector:['sys','query']}
  graphDirect.nodes[2].data.answer='{{#llm.output#}}'
  const editDirect=await call('save',direct)
  const directRun=await call('debug',{id:direct.id,...editDirect,inputs:{'sys.query':'direct'}})
  for(let i=0;i<100;i++){
    report=await call('progress',{run:directRun,offset:0})
    if(report.state!=='running')break
    await delay(10)
  }
  assert.equal(report.outputs?.answer,'Child: direct',report.error)
  const typed=await call('open',{id:child.id})
  const [entry,reply]=typed.document.workflow.graph.nodes
  entry.data.variables=[{variable:'count',label:'Count',type:'number',required:true}]
  reply.data.answer='Count: {{#start.count#}}'
  reply.data.outputs=[{variable:'score',value_selector:['start','count']}]
  await call('save',typed)
  const choices=await call('plugins',{id:direct.id})
  assert(!choices.some(row=>row.id===direct.id))
  const plugin=choices.find(row=>row.id===child.id)
  assert.deepEqual(plugin.outputs,[{name:'answer',type:'string'},{name:'score',type:'number'}])
  assert.deepEqual(plugin.inputs.map(i=>i.name),['count'])
  const typedParent=await call('open',{id:direct.id})
  const [begin,invoke,finish]=typedParent.document.workflow.graph.nodes
  begin.data.variables=[{variable:'amount',type:'number',label:'Amount',required:true}]
  invoke.data={type:'workflow-call',title:'Child',workflow_id:child.id,inputs:plugin.inputs,outputs:plugin.outputs}
  finish.data.answer='{{#llm.answer#}} / {{#llm.score#}}'
  const missing=await call('save',typedParent)
  await assert.rejects(call('debug',{id:direct.id,...missing,inputs:{amount:42}}),/Count/)
  typedParent.hash=missing.hash
  invoke.data.inputs[0].value_selector=['start','amount']
  const bound=await call('save',typedParent)
  const typedRun=await call('debug',{id:direct.id,...bound,inputs:{amount:42,'sys.query':'unused'}})
  for(let i=0;i<100;i++){
    report=await call('progress',{run:typedRun,offset:0})
    if(report.state!=='running')break
    await delay(10)
  }
  assert.equal(report.outputs?.answer,'Count: 42 / 42',report.error)
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,'http://example.test/workflow-apps')
    if(init.method==='GET')return Response.json({code:0,data:{items:[]}})
    published=JSON.parse(init.body).snapshot
    return Response.json({code:0,data:{review_state:'ready'}})
  }
  await call('publish',{id:direct.id,...bound,access:'owner'})
  assert.doesNotMatch(published.source,/workflow-call/)
  assert.match(published.source,/group_name: score/)
  assert.match(published.source,/llm\.score\.output/)
  const callable=await studio.operate({action:'interface',id:child.id})
  assert.deepEqual(callable.outputs,plugin.outputs)
  assert.deepEqual(callable.inputs[0].value_selector,[])
  const copied=await studio.operate({action:'create',source:await studio.operate({action:'read',id:direct.id})})
  assert.equal((await call('open',copied)).document.workflow.graph.nodes[1].data.workflow_id,child.id)
  const mcpLocal=await call('localCreate',{name:'MCP test',kind:'mcp',slug:'example',description:'QA',version:'1.0.0',
    content:JSON.stringify({mcpServers:{example:{url:'https://example.test/mcp',transport:'streamable-http'}}})})
  const submissions=[]
  const inventory=await studio.operate({action:'resources'})
  assert.equal(inventory.find(i=>i.id===mcpLocal).source,'local')
  assert(!JSON.stringify(inventory).includes('example.test'))
  globalThis.fetch=async(url,init)=>{
    submissions.push(url)
    if(url.endsWith('/resources'))return Response.json({code:0,data:{id:'25',revision:1,state:'ready'}})
    assert.deepEqual(JSON.parse(init.body),{revision:1})
    return Response.json({code:0,data:null})
  }
  assert.equal(await call('submitResource',{id:mcpLocal}),'pending')
  assert.deepEqual(submissions,['http://example.test/resources','http://example.test/resources/25/submit'])
  globalThis.fetch=async(url,init)=>{
    assert.equal(init.method,'GET')
    return Response.json({code:0,data:{id:'25',state:'rejected',revision:3}})
  }
  assert.equal(await call('reviewStatus',{id:mcpLocal}),'rejected')
  console.log('Direct chatbot result and local resource review submission verified')
  for(const [template,expected] of [['docChat','document-extractor'],['webChat','http-request'],['knowledgeChat','knowledge-retrieval'],['blankChat',null]]) {
    const item=await call('create',{template,name:template})
    const {nodes,edges}=item.document.workflow.graph
    assert.equal(nodes[1]?.data.type??null,expected)
    assert.equal(edges.length,nodes.length-1)
    assert.equal(nodes.at(-1).data.type,expected?'answer':'start')
    if(expected) assert.equal(nodes.at(-2).data.memory.window.size,10)
  }
} finally {
  studio.close()
  globalThis.fetch = original
  rmSync(folder, {recursive:true, force:true})
}
