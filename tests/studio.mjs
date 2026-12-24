import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mountStudio } from '../studio.js'
import { zipSync, strToU8 } from 'fflate'
import { randomUUID } from 'node:crypto'
import { parse } from 'yaml'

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
    assert(tools.some(tool=>tool.name==='knowledge_search'))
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
async function readRun(run){
  const stream=await studio.invoke({action:'stream',run},AbortSignal.timeout(8000))
  for await(const frame of stream.body.pipeThrough(new TextDecoderStream())){
    const result=JSON.parse(frame.slice(6))
    assert.deepEqual(result.approvals,[])
    if(result.state!=='running')return result
  }
  throw Error('stream closed before completion')
}
try {
  {
    const base='https://isolated.example.test'
    const location=join(folder,'zhishu',createHash('sha256').update(base+':'+grant.user.id).digest('hex'))
    const path=join(location,'studio.sqlite')
    const account=factory.open({...grant,base})
    const draft=randomUUID(), conversation=randomUUID()
    let key
    try{
      for(const version of ['1.0.0','2.0.0']){
        const content='---\nname: report\ndescription: Test\n---\nSkill '+version
        const zip=Buffer.from(zipSync({'SKILL.md':strToU8(content)})).toString('base64')
        key=await account.invoke({action:'localCreate',kind:'skill',local:key,name:'Report',slug:'report',description:'Test',version,zip})
      }
      const resourceId=await account.invoke({action:'localCreate',kind:'mcp',name:'Catalog',slug:'catalog',
        description:'Test',version:'1.0.0',tools:[{name:'echo',inputSchema:{type:'object'}}],
        content:JSON.stringify({mcpServers:{qa:{url:'https://example.test/mcp'}}})})
      const db=new DatabaseSync(path)
      try{
        assert.equal(db.prepare('PRAGMA user_version').get().user_version,4)
        const add=db.prepare('INSERT INTO drafts VALUES(?,?,?,?,?)')
        const log=db.prepare('INSERT INTO previews VALUES(?,?,?,?)')
        for(let n=0;n<103;n++){
          add.run(n?randomUUID():draft,'draft '+n,'hash','{"app":{},"workflow":{"graph":{"nodes":[]}}}',n)
          log.run(randomUUID(),draft,1,JSON.stringify({
            conversation_id:conversation,inputs:{query:'message '+n},outputs:{answer:'partial answer',__zhishu_partial:true}}))
        }
      }finally{db.close()}
      const info=(await account.invoke({action:'list'})).installed.find(r=>r.local===key)
      assert(!info.issue&&!info.zip)
      assert.equal((await account.invoke({action:'resourceTools',id:resourceId}))[0].name,'echo')
      const storage=new DatabaseSync(path)
      try{
        const versions=()=>storage.prepare('SELECT version FROM resource_versions WHERE local=?').all(key).map(v=>v.version)
        storage.exec("CREATE TRIGGER prevent_switch BEFORE UPDATE ON installed BEGIN SELECT RAISE(ABORT,'forced switch failure'); END")
        await assert.rejects(account.invoke({action:'resourceRestore',id:key,version:'1.0.0'}),/forced switch failure/)
        assert.deepEqual(versions(),['1.0.0'])
        assert.match(await account.invoke({action:'resourceSource',id:key}),/Skill 2\.0\.0/)
        storage.exec('DROP TRIGGER prevent_switch')
        await account.invoke({action:'resourceRestore',id:key,version:'1.0.0'})
        assert.deepEqual(versions(),['2.0.0'])
      }finally{storage.close()}
      assert.match(await account.invoke({action:'resourceSource',id:key}),/Skill 1\.0\.0/)
      assert.deepEqual((await account.invoke({action:'resourceHistory',id:key})).map(v=>v.version),['2.0.0'])
      await assert.rejects(account.invoke({action:'deleteResourceVersion',id:key,version:'1.0.0'}),/非当前版本/)
      assert(await account.invoke({action:'deleteResourceVersion',id:key,version:'2.0.0'}))
      assert.deepEqual(await account.invoke({action:'resourceHistory',id:key}),[])
      const page=await account.operate({action:'workflows',query:'DRAFT',page:2,limit:100})
      assert.equal(page.total,103)
      assert.equal(page.items.length,3)
      assert.equal(page.more,false)
      const rows=[]
      let before
      do{
        const part=await account.invoke({action:'logs',id:draft,limit:50,before,conversation_id:conversation})
        rows.push(...part.items)
        before=part.next
      }while(before)
      assert.equal(new Set(rows.map(r=>r.id)).size,103)
      assert.equal(rows.length,103)
      assert(rows.every(row=>row.partial))
      await account.invoke({action:'deletePreview',id:draft,run:rows[0].id})
      await assert.rejects(account.invoke({action:'trace',id:draft,run:rows[0].id}))
    }finally{account.close()}
    const reopened=factory.open({...grant,base})
    try{
      assert.match(await reopened.invoke({action:'resource',id:key}),/Skill 1\.0\.0/)
    }finally{reopened.close()}
    const otherUser=factory.open({...grant,base,user:{id:'other'}})
    try{
      assert.equal((await otherUser.invoke({action:'list'})).drafts.length,0)
      assert.equal((await call('list')).drafts.length,0)
    }finally{otherUser.close()}
    console.log('Account isolation, ZIP, MCP, 103 drafts and equal-timestamp previews verified')
  }
  {
    // Old v3 databases mixed local snapshots and hosted releases with no current pointer.
    const base='https://legacy-local.example.test'
    const path=join(folder,'zhishu',createHash('sha256').update(base+':'+grant.user.id).digest('hex'),'studio.sqlite')
    const original=factory.open({...grant,base})
    let id
    try{
      id=(await original.invoke({action:'create',template:'agentChat',name:'Legacy agent'})).id
    }finally{original.close()}
    const [latest,older]=[randomUUID(),randomUUID()].sort() // UUID order disagrees with insertion order.
    const db=new DatabaseSync(path)
    try{
      assert.equal(db.prepare('PRAGMA user_version').get().user_version,4)
      db.exec('DROP TABLE local_publications; DROP TABLE preview_chat; DROP TABLE preview_progress; PRAGMA user_version=3')
      const insert=db.prepare('INSERT INTO versions SELECT ?,id,hash,doc,?,? FROM drafts WHERE id=?')
      insert.run(older,1000,null,id)
      insert.run(latest,1000,null,id)
      insert.run(randomUUID(),1001,'https://example.test/hosted',id)
    }finally{db.close()}
    const migrated=factory.open({...grant,base})
    try{
      assert.equal((await migrated.invoke({action:'openLocal',id})).version,latest)
      await migrated.invoke({action:'deleteVersion',id,version:latest})
    }finally{migrated.close()}
    const reopened=factory.open({...grant,base})
    try{
      assert.equal(await reopened.invoke({action:'openLocal',id}),null)
      assert.equal((await reopened.invoke({action:'version',id,version:older})).app.name,'Legacy agent')
    }finally{reopened.close()}
  }
  {
    const base='https://incompatible.example.test'
    const location=join(folder,'zhishu',createHash('sha256').update(base+':'+grant.user.id).digest('hex'))
    mkdirSync(location,{recursive:true})
    const path=join(location,'studio.sqlite')
    const db=new DatabaseSync(path)
    try{
      db.exec('CREATE TABLE existing_data(id INTEGER); INSERT INTO existing_data VALUES(42)')
      for(const version of [0,2,5]){
        db.exec('PRAGMA user_version='+version)
        assert.throws(()=>factory.open({...grant,base}),version>4?/更新智枢/:/版本过旧/)
        assert.equal(db.prepare('PRAGMA user_version').get().user_version,version)
        assert.equal(db.prepare('SELECT id FROM existing_data').get().id,42)
        assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table'").get().n,1)
      }
    }finally{db.close()}
  }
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
  report=await readRun(run)
  assert.equal(report.state, 'succeeded', report.error)
  assert.equal(report.outputs.answer, '42')
  assert.equal(count, 2)
  const selectedAdapter = adapter.prepareCall
  adapter.prepareCall = async () => ({ async *stream({system, messages, tools}) {
    assert.doesNotMatch(JSON.stringify({system,messages,tools}), /knowledge|知识库/i)
    yield {type:'text-delta', text:'No retrieval'}
  } })
  const detached = structuredClone(document)
  detached.workflow.graph.nodes.find(n=>n.id==='llm').data.resources.knowledge=[]
  const detachedVersion = await call('save',{id,document:detached,hash:saved.hash})
  const withoutKnowledge = await readRun(await call('debug',{id,...detachedVersion,inputs:{'sys.query':'question'}}))
  assert.equal(withoutKnowledge.outputs?.answer, 'No retrieval', withoutKnowledge.error)
  await call('save',{id,document,hash:detachedVersion.hash})
  adapter.prepareCall = selectedAdapter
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
    {id:'merge',type:'custom',position:{x:600,y:200},data:{type:'code',title:'Merge',code_language:'python3',dsh:{execution:'sandbox'},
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
  adapter.prepareCall = async () => ({async *stream(){
    yield { type:'reasoning-delta', text:'separate notes' }
    for (const text of ['<th','ink>private notes</thi','nk>\nrew','rite']) yield {type:'text-delta',text}
  }})
  const parallelRun = await call('debug',{id:parallel.id,...version,inputs:{'sys.query':'original'}})
  report=await readRun(parallelRun)
  assert.equal(report.state,'succeeded',report.error)
  assert.deepEqual([...seen].sort(), ['original','rewrite'])
  assert.equal(report.outputs.answer,'originalrewrite')
  const detail = await call('trace',{id:parallel.id, run:parallelRun})
  const rewrite = detail.steps.map(step=>step.node_run_result?.outputs).find(output=>output?.text==='rewrite')
  assert.match(rewrite.reasoning_content,/separate notes/)
  assert.match(rewrite.reasoning_content,/private notes/)
  assert.equal(report.evidence,undefined)
  console.log('Parallel retrieval and code join verified')
  const content = JSON.stringify({mcpServers:{qa:{url:'platform://qa',authentication:'platform'}}})
  let requests=0, published
  globalThis.fetch = async (address, init) => {
    const url = String(address)
    const ok = data => Response.json({code:0,data})
    if (url.endsWith('/resources/5/pull')) return ok({
      id:'5', resource_id:'5',slug:'qa',name:'QA',kind:'mcp',state:'published',version:'1.0',description:'月度报表查询',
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
    if (rpc.method==='tools/call') {
      requests++
      await delay(3000,null,{signal:init.signal})
      return respond({content:[{type:'text',text:'late response'}]})
    }
    return new Response(null,{status:202})
  }
  const key=await call('install',{id:'5'})
  node.data.resources.mcp=[key]
  node.data.resources.knowledge=[]
  const revised=await call('save',{id,document,hash:saved.hash})
  await call('publish',{id,...revised,access:'owner'})
  assert.equal(published.resources[0].settings.url,'http://example.test/qa/mcp/')
  assert.equal(published.resources[0].settings.platformIdentity,true)
  assert.equal(published.resources[0].settings.timeoutMs,180000)
  const timeout=value=>call('saveMcpTimeout',{id:key,version:'1.0',timeoutMs:value})
  for(const value of [0,1001,3601000])await assert.rejects(timeout(value))
  await assert.rejects(call('saveMcpTimeout',{id:key,version:'stale',timeoutMs:5000}),/已更改/)
  assert.equal(await timeout(3600000),3600000)
  assert.equal((await call('list')).installed.find(row=>row.local===key).mcpTimeoutMs,3600000)
  assert.equal(await call('resource',{id:key}),content)
  await timeout(1000)
  assert.match(published.source,/ask_user: false/)
  assert.match(published.source,/approval: allow/)
  adapter.prepareCall=async()=>({async *stream({messages,tools}) {
    if(messages.at(-1).role==='user') yield {type:'tool-call-delta',id:'qa',name:tools[0].name,argumentsDelta:'{}'}
    else yield {type:'text-delta',text:JSON.parse(messages.at(-1).content[0].text).error}
  }})
  {
    const run=await call('debug',{id,...revised,inputs:{'sys.query':'question'}})
    report=await readRun(run)
    assert.equal(report.state,'succeeded',report.error)
    assert.equal(requests,1)
    assert.match(report.outputs.answer,/lookup 调用超时（1 秒）/)
  }
  await timeout(180000)
  console.log('MCP binding, automatic execution and timeout recovery verified')
  // The same tool can change between lookups. Opening a resource directory must not contact its server.
  {
    const draft=await call('create',{name:'Deferred',template:'agentChat'})
    const agent=draft.document.workflow.graph.nodes[1].data
    agent.resources.mcp=[key]
    agent.deferred_resources=[key]
    agent.max_steps=9
    const saved=await call('save',draft)
    let lists=0,connections=0,calls=0,routerSize=0
    const sample=Array.from({length:100},(_,i)=>({name:'metric_'+i,description:'Find a monthly value for this report',
      inputSchema:{type:'object',properties:{unit:{type:'string',description:'metric unit'},month:{type:'integer'}},required:['unit']}}))
    globalThis.fetch=async(url,init)=>{
      if(String(url).endsWith('/mcp'))return Response.json({code:0,data:[{id:'qa'}]})
      const {id,method,params}=JSON.parse(init.body)
      const json=result=>Response.json({jsonrpc:'2.0',id,result})
      if(method==='initialize'){
        connections++
        return json({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'QA',version:'1'}})
      }
      if(method==='tools/list'){
        lists++
        const items=structuredClone(sample)
        if(lists>=3)items[95].inputSchema.required=['month']
        if(lists===5)items.splice(95,1)
        return json({tools:items})
      }
      if(method==='tools/call'){
        calls++
        assert.deepEqual(params,{name:'metric_95',arguments:{month:8}})
        return json({content:[{type:'text',text:'delivered'}]})
      }
      return new Response(null,{status:202})
    }
    const steps=[
      {action:'search',resource:key,offset:80},
      {action:'list',query:'报表'},
      {action:'schema',resource:key,tool:'metric_95'},
      {action:'schema',resource:key,tool:'metric_95'},
      {action:'call',resource:key,tool:'metric_95',arguments:{month:8}},
      {action:'call',resource:key,tool:'metric_95',arguments:{month:8}},
      {action:'search',resource:randomUUID()},
    ]
    let round=0
    adapter.prepareCall=async()=>({async *stream({messages,tools,system}) {
      assert.equal(tools.filter(t=>t.name==='functions_exec').length,1)
      assert.doesNotMatch(JSON.stringify({tools,system}),/metric_|mcp_1_|metric unit/)
      const directory=system.split('\n\n').find(text=>text.startsWith('functions_exec directory'))
      assert(directory)
      assert.doesNotMatch(directory,/platform:\/\/|example\.test|Bearer|mcpServers/)
      routerSize=Buffer.byteLength(JSON.stringify(tools.find(t=>t.name==='functions_exec')))+Buffer.byteLength(directory)
      const last=round?JSON.parse(messages.at(-1).content[0].text):null
      if(round===0){
        assert.equal(connections,0)
        const rows=JSON.parse(directory.split('\n')[1])
        assert.deepEqual(rows,[[key,'mcp','QA','月度报表查询']])
        steps[0].resource=rows[0][0]
      }
      if(round===2)assert.deepEqual(last.items,[{resource:key,kind:'mcp',name:'QA',description:'月度报表查询'}])
      if(round===1){
        assert.equal(last.items.length,20)
        assert.equal(last.items[15].tool,'metric_95')
        assert.doesNotMatch(JSON.stringify(last),/metric unit/)
      }
      if(round===3)assert.deepEqual(last.parameters.required,['unit'])
      if(round===4)assert.deepEqual(last.parameters.required,['month'])
      if(round===5)assert.equal(last[0].text,'delivered')
      if(round===6)assert.match(last.error,/unavailable/)
      if(round===7)assert.match(last.error,/Unknown resource/)
      if(round===steps.length)yield {type:'text-delta',text:'done'}
      else yield {type:'tool-call-delta',id:'action-'+round,name:'functions_exec',argumentsDelta:JSON.stringify(steps[round++])}
    }})
    const run=await call('debug',{id:draft.id,...saved,inputs:{'sys.query':'chart'}})
    const result=await readRun(run)
    assert.equal(result.state,'succeeded',result.error)
    assert.equal(result.outputs.answer,'done')
    assert.deepEqual([connections,lists,calls],[1,5,1])
    const direct=sample.map(({name,description,inputSchema})=>({name:'mcp_1_'+name,description,parameters:inputSchema}))
    console.log('100 MCP definitions: '+Buffer.byteLength(JSON.stringify(direct))+' bytes. Deferred tool with directory: '+routerSize+' bytes.')
  }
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
    operations.push(args.action ?? args.argv[0])
    if(args.action==='list'){
      assert.match(args.path,/^\/workspace\/outputs\/[\da-f-]+\/[\da-f-]+$/)
      return ok({id:randomUUID(),state:'finished',uncertain:false,result:{file:{
        entries:[{name:'成果.csv',kind:'file',size:3},{name:'link',kind:'symlink',size:10}],
      }}})
    }
    if(args.action==='read'){
      assert.match(args.path,/\/成果\.csv$/)
      return ok({id:randomUUID(),state:'finished',uncertain:false,result:{file:{data:'MzQy'}}})
    }
    return ok({id:randomUUID(),state:'finished',uncertain:false,result:args.kind==='command'
      ? {stdout:'MzQy',stderr:'',exit_code:0,timed_out:false,truncated:false,cancelled:false}
      : {file:{}}})
  }
  node.data.resources.skill=[await call('install',{id:'6'})]
  node.data.resources.mcp=[]
  node.data.approval='allow'
  const config=await call('save',{id,document,hash:revised.hash})
  adapter.prepareCall=async()=>({async *stream({messages}) {
    if(messages.at(-1).role==='user') yield {type:'tool-call-delta',id:'sum',name:'exec_command',argumentsDelta:'{"command":"echo 342"}'}
    else yield {type:'text-delta',text:JSON.parse(messages.at(-1).content[0].text).stdout}
  }})
  const sandboxRun=await call('debug',{id,...config,inputs:{'sys.query':'question'}})
  report=await readRun(sandboxRun)
  assert.equal(report.state,'succeeded',report.error)
  assert.equal(report.outputs.answer,'342')
  assert.deepEqual(operations,['acquire','mkdir','write','bash','list','read','deleted'])
  assert.equal(report.artifacts.length,1)
  assert.equal(report.artifacts[0].name,'成果.csv')
  const selected={id,run:sandboxRun,file:report.artifacts[0].id}
  assert.equal((await call('artifact',selected)).data,'MzQy')
  assert.deepEqual((await call('trace',selected)).artifacts,report.artifacts)
  await assert.rejects(call('artifact',{...selected,id:randomUUID()}),/文件不存在/)
  await assert.rejects(call('artifact',{...selected,file:randomUUID()}),/文件不存在/)
  await call('deletePreview',selected)
  await assert.rejects(call('artifact',selected),/文件不存在/)
  assert.equal(report.warning,undefined)
  console.log('Sandbox upload, command execution and release request verified')
  const child = await call('create',{name:'Child',description:'整理每月报告'})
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
  report=await readRun(parent)
  assert.equal(report.state,'succeeded',report.error)
  assert(lookedUp)
  assert.equal(report.outputs.answer,'Child: verified')
  const [summary]=await call('logs',{id})
  assert.equal(summary.question,'question')
  assert.equal(summary.answer,'Child: verified')
  assert(!('steps' in summary))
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
  {
    const indirect=structuredClone(document)
    const agent=indirect.workflow.graph.nodes.find(n=>n.id==='llm').data
    const apiId=agent.resources.tool[0]
    agent.deferred_resources=[apiId,childId]
    agent.max_steps=5
    const deferred=await call('save',{id,document:indirect,hash:final.hash})
    adapter.prepareCall=async()=>({async *stream({messages,tools,system}){
      assert(!tools.some(t=>/^(http_tool_|workflow_)/.test(t.name)))
      assert(system.includes(apiId)&&system.includes(childId))
      assert(system.includes('整理每月报告'))
      assert.doesNotMatch(system,/example\.test|input_schema/)
      const last=messages.at(-1)
      const previous=last.role==='user'?null:JSON.parse(last.content[0].text)
      const action=(id,params)=>({type:'tool-call-delta',id,name:'functions_exec',argumentsDelta:JSON.stringify(params)})
      if(!previous)yield action('http-schema',{action:'schema',resource:apiId})
      else if(last.toolCallId==='http-schema'){
        assert.deepEqual(previous.parameters.required,['key'])
        yield action('http',{action:'call',resource:apiId,arguments:{key:'QA/1'}})
      }else if(last.toolCallId==='http'){
        assert.equal(previous.body,'verified')
        yield action('child-schema',{action:'schema',resource:childId})
      }else if(last.toolCallId==='child-schema'){
        assert(previous.parameters.required.includes('sys.query'))
        yield action('child',{action:'call',resource:childId,arguments:{'sys.query':'deferred'}})
      }else yield {type:'text-delta',text:previous.answer}
    }})
    const result=await readRun(await call('debug',{id,...deferred,inputs:{'sys.query':'report'}}))
    assert.equal(result.state,'succeeded',result.error)
    assert.equal(result.outputs.answer,'Child: deferred')
  }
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
  graphDirect.nodes[1].data=await studio.operate({action:'interface',id:child.id})
  graphDirect.nodes[2].data.answer='{{#llm.answer#}}'
  const editDirect=await call('save',direct)
  const directRun=await call('debug',{id:direct.id,...editDirect,inputs:{'sys.query':'direct'}})
  report=await readRun(directRun)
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
  report=await readRun(typedRun)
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
  {
    const appId=randomUUID(), versionId=randomUUID(), newerId=randomUUID()
    const live={id:appId,workflow_id:direct.id,current_version_id:versionId,access:'signed-in',web_url:'http://example.test/chatbot/'+appId}
    const captured=published
    const restoreArgs={app:appId,workflow:direct.id,version:versionId,current:versionId,mode:'edit'}
    let posts=0
    globalThis.fetch=async(url,init)=>{
      const path=new URL(url).pathname
      const ok=data=>Response.json({code:0,data})
      if(path==='/workflow-apps'){assert.equal(init.method,'GET');return ok({items:[live]})}
      if(path.endsWith('/versions/'+versionId))return ok({...live,id:versionId,snapshot:captured,next_patch:4})
      assert.equal(path,'/workflow-apps/'+appId+'/versions')
      const body=JSON.parse(init.body)
      assert.equal(body.snapshot.workflow_id,direct.id)
      assert.equal(body.expected_version_id,versionId)
      assert.equal(body.access,undefined)
      posts++
      live.current_version_id=newerId
      return ok({id:newerId,number:2})
    }
    await call('remove',{id:direct.id,...bound})
    const recovered=await call('hostRestore',restoreArgs)
    assert.equal(recovered.id,direct.id)
    assert.equal((await call('publicationDependencies',{id:direct.id,hash:recovered.hash,access:'market'})).template.version,'1.0.4')
    const restoredCall=recovered.document.workflow.graph.nodes[1].data
    assert.equal(restoredCall.type,'workflow-call')
    assert.notEqual(restoredCall.workflow_id,child.id)
    const runAfterRestore=await call('debug',{id:recovered.id,hash:recovered.hash,inputs:{amount:42,'sys.query':'test'}})
    assert.equal((await readRun(runAfterRestore)).outputs.answer,'Count: 42 / 42')
    const fork=await call('hostRestore',{...restoreArgs,mode:'copy'})
    assert.notEqual(fork.id,recovered.id)
    recovered.document.app.name='Edited offline'
    const edited=await call('save',recovered)
    assert.equal((await call('hostRestore',restoreArgs)).name,'Edited offline')
    await assert.rejects(call('hostRestore',{...restoreArgs,mode:'pull',hash:recovered.hash}),/草稿已变化/)
    const pulled=await call('hostRestore',{...restoreArgs,mode:'pull',...edited})
    assert.equal(pulled.document.workflow.graph.nodes[1].data.workflow_id,restoredCall.workflow_id)
    const original=(await call('versions',{id:direct.id}))[0]
    assert.equal((await call('version',{id:direct.id,version:original.id})).app.name,'Edited offline')
    const update={id:direct.id,hash:pulled.hash,access:'owner',current:versionId}
    assert.equal((await call('publish',update)).url,live.web_url)
    await assert.rejects(call('publish',update),/线上版本已更新/)
    assert.equal(posts,1)
    console.log('Recover after removal, typed child, copy, local backup, stable URL and stale updates verified')
  }
  const callable=await studio.operate({action:'interface',id:child.id})
  assert.deepEqual(callable.outputs,plugin.outputs)
  assert.deepEqual(callable.inputs[0].value_selector,[])
  const copied=await studio.operate({action:'create',source:await studio.operate({action:'read',id:direct.id})})
  assert.equal((await call('open',copied)).document.workflow.graph.nodes[1].data.workflow_id,(await call('open',{id:direct.id})).document.workflow.graph.nodes[1].data.workflow_id)
  const mcpLocal=await call('localCreate',{name:'MCP test',kind:'mcp',slug:'example',description:'QA',version:'1.0.0',
    content:JSON.stringify({mcpServers:{example:{url:'https://example.test/mcp',transport:'streamable-http'}}})})
  const submissions=[]
  const inventory=await studio.operate({action:'resources'})
  assert.equal(inventory.find(i=>i.id===mcpLocal).source,'local')
  assert(!JSON.stringify(inventory).includes('example.test'))
  globalThis.fetch=async(url,init)=>{
    submissions.push(url)
    if(url.endsWith('/resources?reuse=true'))return Response.json({code:0,data:{id:'25',revision:1,state:'ready'}})
    assert.deepEqual(JSON.parse(init.body),{revision:1})
    return Response.json({code:0,data:{state:'pending',revision:2}})
  }
  assert.equal(await call('submitResource',{id:mcpLocal}),'pending')
  assert.deepEqual(submissions,['http://example.test/resources?reuse=true','http://example.test/resources/25/submit'])
  globalThis.fetch=async(url,init)=>{
    assert.equal(init.method,'GET')
    return Response.json({code:0,data:{id:'25',state:'rejected',revision:3}})
  }
  assert.equal(await call('reviewStatus',{id:mcpLocal}),'rejected')
  console.log('Direct chatbot result and local resource review submission verified')
  const makeResource = (kind,slug,fields) => call('localCreate',{kind,slug,name:slug,description:'',version:'1.0.0',...fields})
  const promptId=await makeResource('prompt','public-instructions',{content:'First version'})
  const skillId=await makeResource('skill','qa',{zip})
  const nested=await call('create',{template:'agentChat',name:'Nested agent'})
  const nestedAgent=nested.document.workflow.graph.nodes[1].data
  nestedAgent.prompt_sources=[promptId]
  nestedAgent.resources.prompt=[promptId]
  nestedAgent.resources.skill=[skillId]
  await call('save',nested)
  const main=await call('create',{template:'agentChat',name:'Hosted agent'})
  const mainAgent=main.document.workflow.graph.nodes[1].data
  mainAgent.resources.workflow=[nested.id]
  mainAgent.deferred_resources=[nested.id]
  const publishArgs={id:main.id,...await call('save',main),access:'owner'}
  const sent=[], server=new Map()
  let pending=true, failTemplate=false
  globalThis.fetch=async(url,init)=>{
    const ok=data=>Response.json({code:0,data})
    const path=new URL(url).pathname
    const body=JSON.parse(init.body??'{}')
    sent.push({path,body})
    if(path==='/resources'){
      const id=String(server.size+31)
      const payload=body.kind==='skill'?{content:skillText,zip_base64:body.zip_base64}:{content:body.content}
      const sha256=body.kind==='skill'?digest:createHash('sha256').update('{"content": '+JSON.stringify(body.content)+'}').digest('hex')
      const record={...body,payload,id,owner_id:'test',state:'ready',revision:1,resource_id:id,sha256}
      server.set(id,record)
      return ok(record)
    }
    if(path.startsWith('/resources/')){
      const record=server.get(path.split('/')[2])
      if(init.method==='GET'||path.endsWith('/pull'))return ok(record)
      if(failTemplate && record.slug.startsWith('studio-'))return Response.json({code:409,message:'稍后重试'},{status:409})
      assert.equal(body.revision,record.revision)
      record.revision++
      record.state=pending?'pending':'published'
      return ok({state:record.state,revision:record.revision})
    }
    if(path.endsWith('/skills'))return ok({id:randomUUID(),workflow_id:path.split('/')[2],sha256:digest,source_version_id:body.source_version_id})
    assert.equal(path,'/workflow-apps')
    if(init.method==='GET')return ok({items:[]})
    published=body.snapshot
    return ok({review_state:'ready'})
  }
  const firstPlan=await call('publicationDependencies',publishArgs)
  assert.deepEqual(firstPlan.items.map(i=>i.kind),['skill','prompt'])
  assert.doesNotMatch(JSON.stringify(firstPlan),/First version|zip_base64/)
  await assert.rejects(call('publish',publishArgs),/确认/)
  await makeResource('prompt','public-instructions',{local:promptId,content:'Updated version',version:'1.0.1'})
  await assert.rejects(call('publish',{...publishArgs,confirmation:firstPlan.confirmation}),/确认/)
  assert.equal(sent.length,0)
  const publishWithConsent=async()=>call('publish',{...publishArgs,confirmation:(await call('publicationDependencies',publishArgs)).confirmation})
  await publishWithConsent()
  assert.equal(sent.some(req=>req.path.endsWith('/submit')),false)
  assert.equal(server.get('31').state,'ready')
  await assert.rejects(call('uninstall',{id:skillId}),/Nested agent/)
  await assert.rejects(call('remove',{id:nested.id,hash:(await call('open',{id:nested.id})).hash}),/Hosted agent/)
  assert.deepEqual([...server.values()].map(r=>r.kind),['skill','prompt'])
  assert.equal(server.get('32').content,'Updated version')
  assert.equal(sent.at(-1).path,'/workflow-apps')
  pending=false
  await publishWithConsent()
  assert.equal(server.size,2)
  assert.equal(published.resources.find(r=>r.kind==='workflow').studio,true)
  assert.equal(published.resources.find(r=>r.kind==='prompt').source_version_id,32)
  assert.equal(published.skills[0].source_version_id,31)
  const hostedCopyId=randomUUID(),hostedVersion=randomUUID()
  const originalFetch=globalThis.fetch
  globalThis.fetch=async(url,init)=>url.endsWith('/versions/'+hostedVersion)
    ?Response.json({code:0,data:{id:hostedVersion,workflow_id:main.id,current_version_id:hostedVersion,snapshot:published}})
    :originalFetch(url,init)
  const restoredAgent=await call('hostRestore',{app:hostedCopyId,workflow:main.id,version:hostedVersion,current:hostedVersion,mode:'copy'})
  const restoredData=restoredAgent.document.workflow.graph.nodes[1].data
  assert.notEqual(restoredData.resources.workflow[0],nested.id)
  assert.deepEqual(restoredData.deferred_resources,restoredData.resources.workflow)
  const restoredChild=await call('open',{id:restoredData.resources.workflow[0]})
  const restoredRefs=restoredChild.document.workflow.graph.nodes[1].data.resources
  assert.equal(await call('resource',{id:restoredRefs.prompt[0]}),'Updated version')
  assert.equal(await call('resource',{id:restoredRefs.skill[0]}),skillText)
  globalThis.fetch=originalFetch
  const marketId=await makeResource('workflow','agent-snapshot',{draftId:main.id})
  const marketPlan=await call('publicationDependencies',{id:marketId})
  assert.deepEqual(marketPlan.items.map(row=>row.kind),['skill','prompt','workflow'])
  assert.equal(await call('submitResource',{id:marketId,confirmation:marketPlan.confirmation}),'published')
  const manifest=parse(server.get('34').content).dsh.dependencies
  assert.equal(manifest.resources.find(r=>r.kind==='workflow').source_version_id,33)
  assert.equal(manifest.skills[0].source_version_id,31)
  assert.equal(manifest.resources.some(item=>item.studio),false)
  const shareArgs={...publishArgs,share:true}
  const approveShare=async()=>call('publish',{...shareArgs,confirmation:(await call('publicationDependencies',shareArgs)).confirmation})
  const templatePlan=await call('publicationDependencies',shareArgs)
  assert.equal(templatePlan.share,true)
  assert.equal(templatePlan.template.version,'1.0.0')
  assert.deepEqual(templatePlan.items,[])
  const beforeShare=sent.length
  await assert.rejects(call('publish',shareArgs),/确认/)
  await assert.rejects(call('publish',{...shareArgs,access:'local'}),/托管/)
  await assert.rejects(call('publish',{...publishArgs,confirmation:templatePlan.confirmation}),/确认/)
  assert.equal(sent.length,beforeShare)
  failTemplate=true
  const partial=await approveShare()
  assert.equal(partial.state,'ready')
  assert.equal(partial.template.state,'failed')
  assert.match(partial.template.error,/稍后重试/)
  failTemplate=false
  assert.deepEqual((await approveShare()).template,{state:'published',version:'1.0.0'})
  assert.equal(published.resources.find(r=>r.kind==='workflow').studio,true)
  assert.equal(server.size,5)
  const installedTemplate=await call('install',{id:'35'})
  const linkedCatalog=(await call('list')).installed
  const linked=kind=>linkedCatalog.find(row=>row.workflowOnly&&row.kind===kind)
  const copiedDraft=await call('open',{id:linkedCatalog.find(row=>row.local===installedTemplate).draftId})
  assert.deepEqual(copiedDraft.document.workflow.graph.nodes[1].data.resources.workflow,[linked('workflow').local])
  assert.deepEqual(copiedDraft.document.workflow.graph.nodes[1].data.deferred_resources,[linked('workflow').local])
  const childSource=parse(await call('resource',{id:linked('workflow').local}))
  const childData=childSource.workflow.graph.nodes[1].data
  assert.deepEqual(childData.resources.skill,[linked('skill').local])
  assert.deepEqual(childData.prompt_sources,[linked('prompt').local])
  assert.equal(childData.skill_assets,undefined)
  main.document.app.description='Updated template'
  Object.assign(shareArgs,await call('save',{...main,hash:shareArgs.hash}))
  pending=true
  assert.deepEqual((await approveShare()).template,{state:'pending',version:'1.0.1'})
  assert.equal(server.get('35').slug,server.get('36').slug)
  assert.equal(server.size,6)
  const directShare={...shareArgs,access:'market',share:undefined}
  const beforeDirect=sent.length
  pending=false
  const standalone=await call('publicationDependencies',directShare)
  assert.equal(standalone.template.version,'1.0.1')
  assert.deepEqual(await call('publish',{...directShare,confirmation:standalone.confirmation}),{template:{state:'published',version:'1.0.1'}})
  assert.equal(sent.slice(beforeDirect).some(row=>row.path.startsWith('/workflow-apps')),false)
  assert.equal(server.size,6)
  console.log('Opt-in templates, version reuse on retry and linked resource installation verified')
  const backup=await call('create',{template:'agentChat',name:'My private workflow'})
  const library=await makeResource('prompt','private-prompt',{content:'private user example'})
  backup.document.workflow.graph.nodes[1].data.resources.prompt=[library]
  const cloudArgs={id:backup.id,...await call('save',backup),access:'cloud'}
  const cloudPlan=await call('publicationDependencies',cloudArgs)
  const earlier=sent.length
  await call('publish',{...cloudArgs,confirmation:cloudPlan.confirmation})
  assert.deepEqual(sent.slice(earlier).map(r=>r.path),['/resources','/resources'])
  assert.equal(server.get('38').state,'ready')
  const restored=await call('cloudRestore',{id:'38'})
  const copy=(await call('list')).installed.find(row=>row.local===restored)
  assert.notEqual(copy.draftId,backup.id)
  const again=await call('publicationDependencies',{...cloudArgs,access:'market'})
  assert.equal(again.template.version,cloudPlan.template.version)
  assert.deepEqual(again.items.map(row=>row.kind),['prompt'])
  const linkedPrompt=(await call('open',{id:copy.draftId})).document.workflow.graph.nodes[1].data.resources.prompt[0]
  assert.equal(await call('resource',{id:linkedPrompt}),'private user example')
  await call('localCreate',{kind:'prompt',name:'Private',slug:'private-prompt',version:'1.0.1',local:library,
    description:'',content:'A newer version'})
  assert.equal(await call('cloudRestore',{id:'37'}),library)
  assert.equal(await call('resource',{id:library}),'private user example')
  assert.equal((await call('resourceHistory',{id:library}))[0].version,'1.0.1')
  assert.equal((await call('open',{id:backup.id})).hash,cloudArgs.hash)
  const localOnly=await makeResource('mcp','private-transport',{content:JSON.stringify({mcpServers:{test:{url:'https://example.test/mcp',transport:'sse'}}})})
  mainAgent.resources.mcp=[localOnly]
  const calls=sent.length
  const external=await call('publicationDependencies',{...publishArgs,...await call('save',{...main,hash:shareArgs.hash})})
  assert.ok(external.items.some(row=>row.id===localOnly))
  assert.equal(sent.length,calls)
  console.log('Hosted and market dependencies, consent invalidation, review retry and private MCP verified')
  for(const [template,expected] of [['docChat','document-extractor'],['webChat','http-request'],['knowledgeChat','knowledge-retrieval'],['blankChat',null]]) {
    const item=await call('create',{template,name:template})
    const {nodes,edges}=item.document.workflow.graph
    assert.equal(nodes[1]?.data.type??null,expected)
    assert.equal(edges.length,nodes.length-1)
    assert.equal(nodes.at(-1).data.type,expected?'answer':'start')
    if(expected) assert.equal(nodes.at(-2).data.memory.window.size,10)
  }
  {
    // Nested drafts restore in dependency order even with arbitrary snapshot ordering.
    const root=await call('create',{name:'Recovery root'}), parent=await call('create',{name:'Recovery parent'})
    const leaf=await call('create',{name:'Recovery leaf'})
    const standalone=structuredClone(root.document)
    for(const [item,next] of [[parent,leaf],[root,parent]]){
      item.document.workflow.graph.nodes[1].data=await studio.operate({action:'interface',id:next.id})
      item.document.workflow.graph.nodes.at(-1).data.answer='{{#llm.answer#}}'
      Object.assign(item,await call('save',item))
    }
    const sources=new Map()
    for(const item of [root,parent,leaf])sources.set(item.id,await call('export',{id:item.id}))
    const revision=randomUUID(), application=randomUUID()
    let order=[root,parent,leaf], previous
    globalThis.fetch=async()=>Response.json({code:0,data:{id:revision,workflow_id:root.id,current_version_id:revision,
      snapshot:{workflow_id:root.id,resources:[],skills:[],source:sources.get(root.id),
        editor_sources:Object.fromEntries(order.map(r=>[r.id,sources.get(r.id)]))}}})
    for(const keys of [[root,parent,leaf],[root,leaf,parent],[leaf,parent,root]]){
      order=keys
      const restored=await call('hostRestore',{app:application,workflow:root.id,current:revision,version:revision,mode:'pull',hash:root.hash})
      root.hash=restored.hash
      const child=await call('open',{id:restored.document.workflow.graph.nodes[1].data.workflow_id})
      const end=await call('open',{id:child.document.workflow.graph.nodes[1].data.workflow_id})
      assert.equal(end.name,leaf.name)
      assert.notEqual(leaf.id,end.id)
      if(previous)assert.deepEqual([child.id,end.id],previous)
      previous=[child.id,end.id]
    }
    const versions=await call('versions',root)
    assert.equal(versions.length,1)
    await assert.rejects(call('remove',parent),/历史版本/)
    await assert.rejects(call('deleteVersion',{id:leaf.id,version:versions[0].id}))
    await call('deleteVersion',{id:root.id,version:versions[0].id})
    await call('remove',parent)
    assert.equal((await call('open',root)).hash,root.hash)
    assert.equal((await call('versions',root)).length,0)
    const published=await call('publish',{id:root.id,hash:root.hash,access:'local'})
    Object.assign(root,await call('save',{...root,document:standalone}))
    const historical=await call('version',{id:root.id,version:published.version})
    assert.equal(historical.workflow.graph.nodes[1].data.workflow_id,previous[0])
    const db=new DatabaseSync(join(folder,'zhishu',createHash('sha256').update(grant.base+':'+grant.user.id).digest('hex'),'studio.sqlite'))
    try{
      const links=()=>db.prepare('SELECT count(*) n FROM restored_children WHERE parent=?').get(root.id).n
      assert.equal(links(),2)
      db.exec("CREATE TRIGGER prevent_delete BEFORE DELETE ON drafts BEGIN SELECT RAISE(ABORT,'forced delete failure'); END")
      await assert.rejects(call('remove',root),/forced delete failure/)
      assert.equal(links(),2)
      assert.equal((await call('versions',root)).length,1)
      db.exec('DROP TRIGGER prevent_delete')
      await call('remove',root)
      assert.equal(links(),0)
      assert.equal((await call('versions',root)).length,0)
      assert.equal((await call('open',{id:previous[0]})).name,'Recovery parent')
    }finally{db.close()}
    console.log('Repeated three-level restoration, immutable history and single version removal verified')
  }
} finally {
  studio.close()
  globalThis.fetch = original
  rmSync(folder, {recursive:true, force:true})
}
