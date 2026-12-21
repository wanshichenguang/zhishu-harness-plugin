/** Run with a disposable DSH_HOME, a packaged plugin already installed, and the official CLI entry as argv[2]. */
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium, _electron } from 'playwright'
import { tmpdir } from 'node:os'
import { resolve, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

assert(process.argv[2] && process.env.DSH_HOME, 'Supply the Harness CLI path and a disposable DSH_HOME')
const home = relative(tmpdir(), resolve(process.env.DSH_HOME))
assert(home && !home.startsWith('..') && !isAbsolute(home), 'A disposable profile is required')
// Provide a second page even on machines with no user skills installed.
process.env.DSH_AGENTS_HOME=resolve(process.env.DSH_HOME,'test-agents')
for(let i=1;i<=15;i++){
  const name='zz-pagination-'+String(i).padStart(2,'0')
  const dir=resolve(process.env.DSH_AGENTS_HOME,'skills',name)
  mkdirSync(dir,{recursive:true})
  writeFileSync(resolve(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: Pagination sample '+i+'\n---\nExample')
}
const user = { id: '1', email: 'qa@example.test', display_name: 'QA Zhishu' }
let chats = 0
let loaded = false
let finishStream
let continuePreview
let streamTable
// Hold the response open until the UI shows each individual chunk.
async function checkTable(surface,kind){
  streamTable('| Model | Count |\n')
  await surface.getByText('| Model | Count |',{exact:false}).first().waitFor()
  assert.equal(await surface.locator('table th').count(),0)
  streamTable('| --- | --- |\n')
  await surface.locator('th').getByText('Model',{exact:true}).or(surface.locator('th').filter({hasText:'Model'})).first().waitFor()
  streamTable('| Alpha | 11 |\n')
  await surface.locator('td').filter({hasText:'Alpha'}).first().waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,kind+'-table.png')})
  streamTable('| Beta | 22 |\n')
  await surface.locator('td').filter({hasText:'Beta'}).first().waitFor()
  assert.equal(await surface.locator('tbody tr').count(),2)
  console.log(kind,'table header and both rows rendered before completion')
  streamTable('\n')
}
let previewTurns = 0
let hostedPosts = 0, marketPosts = 0
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l+kAAAAASUVORK5CYII='
let collectionRequests = 0
let deployed
const chatBuild=process.env.ZHISHU_WEB_DIST
const content = '---\nname: qa-skill\ndescription: QA description\n---\nQA preview'
const skillFiles={
  'qa-skill/notes10.md':'Later','qa-skill/references/help.md':'QA guide','qa-skill/SKILL.md':content,'qa-skill/tips.md':'Tips',
  'qa-skill/assets/client/main.js':'Example','qa-skill/notes2.md':'Earlier','qa-skill/agents/config.yaml':'name: example',
}
const zip_base64=Buffer.from(zipSync(Object.fromEntries(Object.entries(skillFiles).map(([path,body])=>[path,strToU8(body)])))).toString('base64')
const sha256 = createHash('sha256').update('{"content": ' + JSON.stringify(content) + ', "zip_base64": "' + zip_base64 + '"}').digest('hex')
const server = createServer(async (req, res) => {
  let data = ''
  for await (const part of req) data += part
  if(req.url==='/mcp-check'){
    assert.equal(req.headers.authorization,'Bearer smoke')
    if(req.method!=='POST'){res.writeHead(405);res.end();return}
    const {method,id,params}=JSON.parse(data)
    if(id===undefined){res.writeHead(202);res.end();return}
    const result=method==='initialize'?{protocolVersion:params.protocolVersion,serverInfo:{name:'QA',version:'1'},capabilities:{tools:{}}}:
      {tools:[{name:'list_documents',description:'查询知识库中的文档',inputSchema:{type:'object',required:['keyword'],properties:{
        keyword:{type:'string',description:'检索关键词'},limit:{type:'integer',description:'最多返回的文档数',default:20}}}},
        {name:'get_document',description:'查看文档详情',inputSchema:{type:'object',properties:{id:{type:'string'}}}}]}
    res.setHeader('Content-Type','application/json')
    return res.end(JSON.stringify({jsonrpc:'2.0',id,result}))
  }
  const path = req.url.slice('/api/v1/client'.length)
  const reply = value => res.end(JSON.stringify({ code: 0, data: value, request_id: 'test', message: '' }))
  if (path === '/auth/login' && JSON.parse(data).password === 'test-only') return reply({ user, access_token: 'dummy-grant' })
  if(req.url==='/workflows'||req.url.startsWith('/chatbot/') || /^\/assets\/[\w.-]+$/.test(req.url)) {
    if(!chatBuild) return res.end('<h1>Chatbot</h1>')
    const file=req.url==='/workflows'||req.url.startsWith('/chatbot/')?'index.html':req.url.slice(1)
    res.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream')
    return res.end(readFileSync(resolve(chatBuild,file)))
  }
  if(path.endsWith('/gallery-ticket')&&req.headers.authorization==='Bearer dummy-grant')return reply({ticket:'y'.repeat(43)})
  if(path.endsWith('/gallery-exchange')){
    assert.equal(JSON.parse(data).ticket,'y'.repeat(43))
    return reply({access_token:'dsh-gallery.mock'})
  }
  if(path.endsWith('/chat-exchange')) {
    assert.equal(JSON.parse(data).ticket,'x'.repeat(43))
    return reply({access_token:'dsh-chat.mock'})
  }
  if(path.endsWith('/chat-ticket') && req.headers.authorization==='Bearer dummy-grant') return reply({ticket:'x'.repeat(43)})
  if (!['Bearer dummy-grant','Bearer dsh-chat.mock','Bearer dsh-gallery.mock'].includes(req.headers.authorization)) return res.writeHead(401).end()
  if (path === '/me') return reply(user)
  if (path === '/model-requests?page=1') return reply({ total:1, items:[{ id:'11', model_id:'qa', state:'succeeded',
    input_tokens:120, output_tokens:17, actual_cny:'0.021', created_at:new Date().toISOString() }] })
  const app = { id: 'df5056aa-556d-4049-9b9a-235290fceb08', name: 'Example chatbot', description: 'Test',
    show_workflow_steps:true,version:{id:'df5056aa-556d-4049-9b9a-235290fceb08',number:2},chat_images:{types:['image/png'],limit:3},
    inputs: [{ variable: 'sys.query', label: 'Message', type: 'paragraph', required: true }] }
  if (path === '/workflow-apps' && req.method === 'POST') {
    hostedPosts++
    const body = JSON.parse(data)
    deployed=body.snapshot
    assert.equal(body.name, 'QA draft edited')
    assert.deepEqual(body.snapshot.icon, { type:'emoji', value:'📚', background:'#E0F2FE' })
    assert.equal(body.access, 'owner')
    assert.match(body.snapshot.source, /QA draft edited/)
    return reply({ ...app, review_state: 'private' })
  }
  const secondId='df5056aa-556d-4049-9b9a-235290fceb09'
  if(req.headers.authorization==='Bearer dsh-gallery.mock'){
    if(path==='/workflow-apps/catalog')return reply({viewer:user,items:[{...app,name:'Second chatbot',id:secondId}]})
    if(path==='/workflow-apps/'+secondId)return reply({...app,name:'Second chatbot',id:secondId})
    if(path.startsWith('/workflow-apps/'+secondId+'/conversations?'))return reply({items:[]})
  }
  if (path === '/workflow-apps/catalog') return reply({ items: [{...app,icon:{type:'emoji',value:'🔍',background:'#ECE9FE'}}] })
  const host={...app,workflow_id:deployed?.workflow_id,revision:1,current_version_id:app.version.id,access:'owner'}
  if(path==='/workflow-apps/'+app.id+'/versions')return reply({current_version_id:app.version.id,items:[
    {...app.version,created_at:'2026-12-15T16:15:00Z',editable_source:true,dependency_count:0}]})
  if(path==='/workflow-apps/'+app.id+'/versions/'+app.version.id)return reply({...host,snapshot:deployed})
  if (path === '/workflow-apps') return reply({ items: [host] })
  if (path.startsWith('/workflow-apps/'+app.id+'/conversations?')) return reply({items:[{id:app.id,title:'QA history',updated_at:new Date().toISOString()}]})
  if (path === '/workflow-apps/'+app.id+'/conversations/'+app.id) return reply({items:[{
    id:app.id,conversation_id:app.id,state:'succeeded',can_continue:true,inputs:{'sys.query':'QA request'},outputs:{answer:'Workflow complete'},
    evidence:{footer:'',items:[{ref:1,name:'Example.pdf',segment:'41',document:'23',dataset:'12',topics:['Topic'],content:'Hosted excerpt',position:1}]},
    steps:[{title:'QA step',state:'succeeded'}],activity:{0:[{role:'tool',content:'QA tool response'}]}
  }]})
  if (path === '/workflow-apps/' + app.id) return reply(app)
  const runPath='/workflow-apps/'+app.id+'/runs'
  if(path.startsWith(runPath+'?steps=1')) return reply({items:[{id:app.id,conversation_id:app.id,created_at:new Date().toISOString(),
    state:'succeeded',inputs:{'sys.query':'Hosted test'},outputs:{answer:'Done'}}]})
  if(path===runPath+'/'+app.id+'/costs?page=1')return reply({summary:{requests:1},items:[{id:'test',model:'qa-log-model',workflow_execution_id:'inv-1',input_tokens:12,output_tokens:16}]})
  if(path===runPath+'/'+app.id+'/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    return res.end('event: workflow\ndata: '+JSON.stringify({kind:'node',seq:1,data:{index:0,node:{title:'Hosted trace',executionId:'inv-1',state:'succeeded',outputs:{value:123}}}})+'\n\n')
  }
  const run={id:app.id,conversation_id:app.id,inputs:{'sys.query':'QA request'},state:'running',outputs:{}}
  if(path===runPath) {
    assert.equal(req.headers.authorization,'Bearer dsh-chat.mock')
    assert.equal(JSON.parse(data).inputs['sys.query'],'QA request')
    return reply(run)
  }
  if(path.startsWith(runPath+'/'+app.id+'/events?')) {
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    finishStream=()=>res.end('event: status\ndata: '+JSON.stringify({...run,state:'succeeded',outputs:{answer:'Workflow complete'}})+'\n\n')
    streamTable=text=>res.write('event: live_text\ndata: '+JSON.stringify({text})+'\n\n')
    return streamTable('Streaming now\n\n')
  }
  if(path===runPath+'/'+app.id+'/artifacts') return reply({items:[]})
  const skill = { name: 'QA skill', id: '2', resource_id: '12', slug: 'qa-skill', kind: 'skill', state: 'published',
    description: 'QA description', sha256, version: '1.0', download_users: 3 }
  if (path === '/resources?reuse=true' && req.method==='POST') {
    assert.equal(JSON.parse(data).kind,'workflow')
    return reply({id:'801',resource_id:'802',revision:1,state:'ready',sha256:'a'.repeat(64)})
  }
  if (path === '/resources/801/submit' && req.method==='POST') {
    marketPosts++
    return reply({state:'published',revision:2})
  }
  if (path.startsWith('/resources?')) {
    const params=new URLSearchParams(path.split('?')[1])
    const kind=params.get('kind')
    if(params.get('mine')==='true')return reply({items:[{...skill,owner_id:user.id,revision:1,created_at:'2026-12-16',state:'ready'}],total:1})
    const items=[skill,...Array.from({length:20},(_,i)=>({...skill,
      id:String(i+3),resource_id:String(i+13),slug:'qa-market-'+(i+1)}))]
      .map(row=>kind==='skill'?row:{...row,kind,name:kind+' '+row.slug})
    const offset=(Number(params.get('page')||1)-1)*20
    return reply({items:items.slice(offset,offset+20),total:items.length})
  }
  if (path === '/resources/2' || path === '/resources/2/pull') return reply({ ...skill, payload: { content, zip_base64 },skill_files:Object.keys(skillFiles).map(path=>({path})) })
  if (path === '/resources/2/file?path=qa-skill%2Freferences%2Fhelp.md') return reply({content:'QA guide'})
  const collection = { id: '12', name: 'Example knowledge', owner_id: '1', embedding_model:'qwen3-vl-embedding', document_count:1,word_count:60, indexing_technique: 'high_quality',
    share_state: 'private', description: 'QA', metadata: [], revision: 1,
    processing: { image_mode: 'embedding', description_prompts: [], background: '' },
    retrieval_settings: { search_method: 'hybrid_search', top_k: 5 },
    chunk_settings: { mode: 'semantic', separator: '', max_chars: 1000, overlap: 100, clean_whitespace: true } }
  const file = { id: '23', name: 'QA.md', display_status: 'available', enabled: true, created_at: new Date().toISOString(),
    chunk_settings: { mode: 'semantic' }, chunk_count: 1, word_count: 60, doc_metadata: {}, revision: 1 }
  if (path === '/storage') return reply({ documents: 1, limits: { max_bytes: 20000, max_documents: 12 }, used_bytes: 1000, pending_cleanup_bytes: 0 })
  if (path === '/knowledge/config') return reply({ embedding_model: 'vl', upload_max_bytes: 20000, semantic_body_limit: 1200, caption_models: [] })
  if (path.startsWith('/knowledge/collections/12/queries')) return reply({ items: [], total: 0 })
  if(path.startsWith('/knowledge/collections/12/wiki/graph')){
    if(path.includes('after=34'))return reply({more:false,items:[
      {topics:['QA topic','QA related'],document_id:'24',chunk_id:'35',name:file.name},
      ...[['变电站','消防验收','电缆敷设'],['电缆敷设','动力电缆','消缺方案'],['验收意见','变电站','检修工作票'],
        ['现场安全','工作负责人','作业许可'],['安全检查','现场安全','检修工作票'],['风险预控','作业许可','设备管理'],
        ['起重设备','设备管理','钢丝绳'],['手动葫芦','起重设备','现场安全']].map((topics,i)=>({
          topics,document_id:String(25+Math.floor(i/3)),chunk_id:String(i+36),name:['电缆验收记录','现场安全规程','设备检修计划'][Math.floor(i/3)]}))
    ]})
    return reply({more:true,items:[{topics:['QA topic','QA related'],document_id:'23',chunk_id:'34',name:file.name}]})
  }
  const defaults={model:'qa',summary:'提取稳定主题',overview:'结合来源归纳'}
  if (path.startsWith('/knowledge/collections/12/wiki')) return reply({
    options:defaults,defaults,models:[{id:'qa',name:'QA'}],formats:{summary:'{}',overview:'{}'},
    enabled: true, configured: true, model: 'QA', ready: 1, pending: 0, failed: 0, more: false,
    ...path.includes('topic=') ? { sources: [{ summary: 'QA summary', content: 'QA original',
      topics: ['QA topic', 'QA related'], document_id:'23', chunk_id: '34', name: file.name, position: 1 },
      { summary:'Second summary',content:'Second source',topics:['QA topic'],document_id:'24',chunk_id:'35',name:file.name,position:2 }] }
      : { topics: [{ title: 'QA topic', documents: 1, citations: 1 }] },
  })
  if (path === '/knowledge/search') {
    if (JSON.parse(data).query === 'QA sources') return reply({items:[1,2,3].map(i=>({
      content:'Excerpt '+i, title:'Example.pdf',
      metadata:{document_name:'Example.pdf',dataset_id:'12',document_id:'23',segment_id:String(40+i),
        segment_position:i,wiki:{topics:['Shared topic','Topic '+i]}}
    }))})
    assert.deepEqual(JSON.parse(data).collection_ids, ['12'])
    return reply({ items: [{ id: '2', score: 0.97, content: 'QA retrieval match', name: 'QA.md', document_id:'23', metadata:{segment_position:4}, asset_ids: [] }] })
  }
  if (path === '/knowledge/preview') {
    const upload = JSON.parse(data)
    assert.equal(Buffer.from(upload.file_base64, 'base64').toString(), 'QA source')
    assert.equal(upload.settings.mode, 'semantic')
    return reply({ total: 1, items: [{ position: 0, content: 'Parsed QA chunk' }], asset_previews: {}, preparation_id: 'prepared' })
  }
  if (path.startsWith('/knowledge/collections?')) {
    collectionRequests++
    if (collectionRequests === 1 && path === '/knowledge/collections?page_size=100') return res.writeHead(502).end('Bad Gateway')
    return reply({ items: [collection], total: 1 })
  }
  if (path === '/knowledge/collections/12') return reply(collection)
  if (path.startsWith('/knowledge/documents?')) return reply({ items: [file], total: 1 })
  if (path === '/knowledge/documents/23') return reply(file)
  if (path.startsWith('/knowledge/documents/23/chunks?')) return reply({ document: file, items: [
    { id: '1', position: 1, keywords: [], content: '| Item | Qty |\n|---|---|\n| Widget | 4 |', enabled: true, hit_count: 0, word_count: 30 },
  ], total: 1 })
  if (path === '/auth/logout') return reply({})
  if (path === '/models') return reply([{ id: 'qa', name: 'Zhishu Sample', contextWindow: 128000, input: ['text','image'],
    maxTokens:32768, reasoning:{defaultEffort:'high',efforts:['off','low','high','max'].map(id=>({id,name:id}))},
    reasoningAliases:{medium:'high',xhigh:'high'} },{id:'test-secondary',name:'Secondary',contextWindow:128000,
    input:['text'],reasoning:{efforts:['low','medium','high','xhigh'].map(id=>({id,name:id}))}}])
  if (path === '/quota') return reply({ windows: [18000, 604800].map(period_seconds =>
    ({ period_seconds, remaining: '8.50', limit: '10', used: '1.25', reserved: '0.25' })) })
  if (path !== '/chat/completions') return res.writeHead(404).end()
  const body = JSON.parse(data)
  if (JSON.stringify(body.messages).includes('Test preview')) {
    assert.equal(JSON.stringify(body.messages).split('Test preview').length,previewTurns ? 3 : 2)
    assert.equal(body.max_tokens,20000)
    assert.equal(body.temperature,0.7)
    if (previewTurns) {
      const parts = body.messages.at(-1).content
      assert.equal(parts[0].text,'Test preview image')
      assert.equal(parts[1].image_url.url,'data:image/png;base64,'+pixel)
    }
    previewTurns++
  }
  assert(body.stream && body.model === 'qa' && req.headers['idempotency-key'])
  chats++
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if(body.tools?.some(t=>t.function.name==='exec_command')&&JSON.stringify(body.messages).includes('Local agent test')){
    const plain=JSON.stringify(body.messages).includes('without skill')
    assert.equal(body.tools.some(t=>t.function.name==='read_file'),!plain)
    const output=body.messages.find(m=>m.role==='tool')
    const delta=output?{content:JSON.stringify(output).includes('zs_local_result')?'passed':String(output.content).slice(0,220)}:{
      tool_calls:[{index:0,id:'qa_local_command',type:'function',function:{name:'exec_command',arguments:JSON.stringify({command:'echo zs_local_result'})}}]}
    res.write('data: '+JSON.stringify({choices:[{delta}]})+'\n\n')
    return res.end('data: '+JSON.stringify({choices:[{delta:{},finish_reason:output?'stop':'tool_calls'}]})+'\n\ndata: [DONE]\n\n')
  }
  if(JSON.stringify(body.messages).includes('Excerpt 1')) {
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'Evidence [1][2] and `[3]`'}}]})+'\n\n')
    return res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  }
  if(previewTurns===1 && JSON.stringify(body.messages).includes('Test preview')) {
    streamTable=content=>res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n')
    streamTable('**Preview streaming**\n\n')
    await new Promise(resolve=>{continuePreview=resolve})
  }
  if (body.stop?.includes('interrupt')) return res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
  if (body.tools?.some(item=>item.function.name==='zhishu_platform') &&
      body.messages.some(m=>m.role==='user'&&m.content?.includes('QA follow-up 902'))){
    const snapshots=body.messages.flatMap((m,i)=>Array.from(String(m.content).matchAll(/智枢是一个知识库/g),()=>[i,m.role]))
    console.log('Follow-up Zhishu contexts',JSON.stringify(snapshots),'roles',body.messages.map(m=>m.role).join(','))
    assert.deepEqual(snapshots.map(([,role])=>role),['user'])
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'QA follow-up received'}}]})+'\n\n')
    return res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  }
  const tool = body.messages.find(msg => msg.tool_call_id === 'call_zhishu')
  if (tool) loaded = tool.content.includes('# 智枢平台操作手册') && tool.content.includes('collection_ids')
  const listed = body.messages.find(msg => msg.tool_call_id === 'call_workflows')
  if (tool && !listed) {
    assert(body.tools.some(item => item.function.name === 'zhishu_platform'))
    const call = { index: 0, id: 'call_workflows', type: 'function',
      function: { name: 'zhishu_platform', arguments: JSON.stringify({ action: 'workflows' }) } }
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] }) + '\n\n')
    return res.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
  }
  if (listed) {
    assert.match(listed.content,/QA draft edited/)
    const checked=body.messages.find(msg=>msg.tool_call_id==='call_validate')
    if(!checked){
      const row=JSON.parse(listed.content).find(r=>r.name==='QA Child')
      const call={index:0,id:'call_validate',type:'function',function:{name:'zhishu_platform',
        arguments:JSON.stringify({action:'validate',id:row.id})}}
      res.write('data: '+JSON.stringify({choices:[{delta:{tool_calls:[call]}}]})+'\n\n')
      return res.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
    }
    assert.match(checked.content,/"valid":true/)
    const denied=body.messages.find(msg=>msg.tool_call_id==='call_delete')
    if(!denied){
      const row=JSON.parse(listed.content).find(r=>r.name==='QA Child')
      const call={index:0,id:'call_delete',type:'function',function:{name:'zhishu_platform',
        arguments:JSON.stringify({action:'delete',id:row.id,hash:row.hash})}}
      res.write('data: '+JSON.stringify({choices:[{delta:{tool_calls:[call]}}]})+'\n\n')
      return res.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
    }
    assert.match(denied.content,/未获用户确认|rejected|denied/)
  }
  if (!tool && body.tools?.some(item => item.function.name === 'skill')) {
    const prompt = body.messages.filter(item => item.role === 'system').map(item=>item.content).join('\n')
    assert(!prompt.includes('智枢平台已接入。') && !prompt.includes('智枢是一个知识库'), 'Zhishu must not modify the system prompt')
    const snapshots = body.messages.filter(m => m.role === 'user' && m.content.includes('智枢是一个知识库'))
    assert.equal(snapshots.length, 1, 'Expected exactly one independent Zhishu context')
    assert.match(snapshots[0].content, /智枢账号已登录/)
    assert(!snapshots[0].content.includes(user.email) && !snapshots[0].content.includes('dummy-grant'))
    assert(!prompt.includes('# 智枢平台操作手册'), 'Skill body must be loaded on demand')
    const call = { index: 0, id: 'call_zhishu', type: 'function',
      function: { name: 'skill', arguments: JSON.stringify({ name: 'zhishu-platform' }) } }
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] }) + '\n\n')
    return res.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
  }
  // Harness may request a title while the conversation is still waiting for the skill result.
  const parts = tool ? ['Skill result ', 'received'] : ['Sample ', 'title']
  for (const content of parts) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
  res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const launch = () => spawn(process.execPath, [process.argv[2], '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  env: { ...process.env, ZHISHU_PLATFORM_URL: 'http://127.0.0.1:' + server.address().port }, windowsHide: true,
})
const desktop = process.argv[2].endsWith('.exe')
let browser, page, cli = desktop ? null : launch()
async function launchDesktop() {
  const app = await _electron.launch({ executablePath:process.argv[2],
    args:['--user-data-dir=' + resolve(process.env.DSH_HOME, 'user-data'), '--lang=zh-CN'],
    env:{ ...process.env, ZHISHU_PLATFORM_URL:'http://127.0.0.1:' + server.address().port } })
  browser = app
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const welcome = app.windows().find(p => p !== page) ?? await app.waitForEvent('window', {timeout:16000})
  await welcome.getByRole('button',{name:'添加 API Key',exact:true}).click()
  await welcome.getByRole('button',{name:'稍后配置',exact:true}).click()
  await page.getByText('智枢',{exact:true}).first().waitFor()
}
async function closeDesktop() {
  const app = browser
  browser = null
  const stop = setTimeout(() => app.process().kill(), 3500)
  try { await app.close() } finally { clearTimeout(stop) }
}
const timer = setTimeout(() => desktop ? browser?.process().kill() : cli.kill(), 120000)
try {
  const ready = () => new Promise((resolveUrl, reject) => {
    for (const stream of [cli.stdout, cli.stderr]) stream.on('data', chunk => {
      const link = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\S*/)
      if (link) resolveUrl(link[0])
    })
    cli.once('exit', () => reject(new Error('Harness exited before listening')))
  })
  const exact = text => page.getByText(text, { exact: true }).first()
  const account = async () => {
    await exact('智枢').click()
    await exact('平台账号').click()
  }
  if (desktop) await launchDesktop()
  else {
    const url = await ready()
    browser = await chromium.launch()
    page = await browser.newPage({ locale: 'zh-CN' })
    page.setDefaultTimeout(6000)
    await page.goto(url)
    await exact('继续').or(exact('添加 API Key')).first().waitFor()
    if (await exact('继续').isVisible()) await exact('继续').click()
    await exact('添加 API Key').click()
    await exact('稍后配置').click()
  }
  await account()
  if (desktop) {
    await exact('QA Zhishu').or(exact('登录智枢')).first().waitFor()
    if (await exact('QA Zhishu').isVisible()) await exact('退出登录').click()
  }
  await page.locator('input[name=email]').waitFor()
  if (process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'login.png')})
  await page.locator('input[name=email]').fill(user.email)
  await page.locator('input[name=password]').fill('invalid')
  await exact('登录智枢').click()
  await page.getByRole('alert').filter({ hasText: '登录失败' }).waitFor()
  await page.locator('input[name=password]').fill('test-only')
  await exact('登录智枢').click()
  await exact('QA Zhishu').waitFor()
  await exact('¥0.021').waitFor()
  assert.equal(await page.getByText('剩余 8.50').count(), 2)
  if (process.env.ZHISHU_SCREENSHOTS) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 810 })
      if (width === 390) {
        await page.keyboard.press('Escape')
        await exact('退出登录').click({ trial: true })
      }
      await page.screenshot({ path: resolve(process.env.ZHISHU_SCREENSHOTS, 'account-' + width + '.png'), animations: 'disabled' })
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    }
    await page.setViewportSize({ width: 1280, height: 810 })
  }
  console.log('account and quota verified')
  if (desktop) {
    await closeDesktop()
    await launchDesktop()
  } else {
    await page.close()
    const exited = once(cli, 'exit')
    cli.kill()
    await exited
    cli = launch()
    page = await browser.newPage({ locale: 'zh-CN' })
    page.setDefaultTimeout(8000)
    await page.goto(await ready())
    await exact('智枢').waitFor()
    if (await exact('添加 API Key').isVisible()) {
      await exact('添加 API Key').click()
      await exact('稍后配置').click()
    }
  }
  await account()
  await exact('QA Zhishu').waitFor()
  console.log('login restored')
  await page.evaluate(async()=>{
    const post=async(action,args={})=>{
      const res=await fetch('/api/zhishu/studio',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...args})})
      if(!res.ok)throw Error(await res.text())
      return res
    }
    const row=await (await post('create',{name:'Local QA'})).json()
    const graph=row.document.workflow.graph
    const node=graph.nodes.find(n=>n.id==='llm')
    const code="def main():\n    from pathlib import Path\n    f = Path('local-proof.txt')\n    f.write_text('中文', encoding='utf-8')\n    return {'result':f.read_text(encoding='utf-8')}"
    node.data={type:'code',title:'Local',code_language:'python3',code,variables:[],outputs:{result:{type:'string'}},dsh:{execution:'local'}}
    graph.nodes.find(n=>n.id==='answer').data.answer='{{#llm.result#}}'
    try{
      for(const single of [true,false]){
        if(!single){
          node.data.code_language='javascript'
          node.data.code="function main(){return {result:require('node:fs').readFileSync('local-proof.txt','utf8')+' ok'}}"
        }
        const args={id:row.id,hash:row.hash,document:row.document}
        row.hash=(await (await post('save',args)).json()).hash
        const run=await (await post('debug',{id:row.id,hash:row.hash,node:single?'llm':undefined,inputs:{'sys.query':'test'}})).json()
        let buffer='',confirmed=false,done=false
        for await(const data of (await post('stream',{run})).body.pipeThrough(new TextDecoderStream())){
          const frames=(buffer+data).split('\n\n')
          buffer=frames.pop()
          for(const frame of frames){
            const turn=JSON.parse(frame.slice(6))
            if(!confirmed&&turn.approvals?.length){
              if(!turn.approvals[0].command.includes(node.data.code))throw Error('Confirmation missing original code')
              confirmed=true
              await post('decide',{run,approval:turn.approvals[0].id,allowed:true})
            }
            if(turn.state==='running')continue
            if(turn.state!=='succeeded')throw Error(turn.error||turn.state)
            if(!confirmed || (single?turn.outputs.result!=='中文':turn.outputs.answer!=='中文 ok'))throw Error('Local output failed')
            done=true
          }
        }
        if(!done)throw Error('Local run ended early')
      }
    }finally{await post('remove',{id:row.id,hash:row.hash})}
  })
  console.log('Harness local Python single-step write and JavaScript graph read verified')
  await page.evaluate(async zip=>{
    const post=async(action,args={})=>{
      const res=await fetch('/api/zhishu/studio',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...args})})
      if(!res.ok)throw Error(await res.text())
      return action==='stream'?res:res.json()
    }
    const skill=await post('localCreate',{name:'qa-skill',slug:'qa-skill',kind:'skill',description:'QA',zip,version:'1.0.0'})
    const row=await post('create',{template:'agentChat',name:'Local Agent QA'})
    const agent=row.document.workflow.graph.nodes.find(n=>n.data.type==='dsh-agent')
    agent.data.execution={environment:'local'}
    try {
      for (const withSkill of [true,false]) {
        agent.data.resources.skill=withSkill?[skill]:[]
        if(!withSkill)agent.data.local_tools={terminal:true}
        row.hash=(await post('save',{id:row.id,hash:row.hash,document:row.document})).hash
        const run=await post('debug',{id:row.id,hash:row.hash,inputs:{'sys.query':withSkill?'Local agent test':'Local agent test without skill'}})
        let done=false,buffer=''
        const approvals=new Set()
        for await(const data of (await post('stream',{run})).body.pipeThrough(new TextDecoderStream())){
          const frames=(buffer+data).split('\n\n')
          buffer=frames.pop()
          for(const frame of frames){
            const turn=JSON.parse(frame.slice(6))
            for(const item of turn.approvals??[])if(!approvals.has(item.id)){
              approvals.add(item.id)
              await post('decide',{run,approval:item.id,allowed:true})
            }
            if(turn.state==='running')continue
            if(turn.state!=='succeeded'||turn.outputs.answer!=='passed'||approvals.size!==2)throw Error(turn.error||JSON.stringify(turn.outputs))
            done=true
          }
        }
        if(!done)throw Error('Agent test ended early')
      }
    }finally{
      await post('remove',{id:row.id,hash:row.hash})
      await post('uninstall',{id:skill})
    }
  },zip_base64)
  console.log('Local Agent command with and without skills, with workspace and per-command approval verified')
  page.on('pageerror', error => console.error(error.message))
  const tab = name => page.locator('.zs-main > nav').getByText(name, { exact: true }).click()
  await tab('工作流')
  const studio = page.locator('.zs-studio')
  await exact('新建工作流').click()
  await exact('网页抓取整理').click()
  await page.getByLabel('工作流名称').fill('QA Child')
  await exact('确认').click()
  await studio.locator('.react-flow__node').nth(2).waitFor()
  await studio.locator('.zs-bar').getByRole('button',{name:'返回',exact:true}).click()
  await exact('新建工作流').click()
  assert.equal(await page.locator('.zs-templates button').count(),6)
  if(process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'create.png')})
  await exact('基础问答').click()
  if(process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'create-info.png')})
  await page.getByLabel('工作流名称').fill('QA draft')
  await exact('确认').click()
  await studio.locator('.react-flow__node').nth(2).waitFor()
  const addNode=studio.getByRole('button',{name:'添加节点',exact:true})
  if(await addNode.getAttribute('aria-expanded')==='false') await addNode.click()
  await studio.getByRole('tab',{name:'插件',exact:true}).click()
  await studio.locator('[data-kind="workflow-call"][draggable=true]').filter({hasText:'QA Child'}).dragTo(studio.locator('.react-flow__pane'),{targetPosition:{x:350,y:180}})
  await studio.getByLabel('选择工作室中的对话应用').waitFor()
  await studio.getByText('网址 * string',{exact:true}).waitFor()
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'plugins.png')})
  await studio.locator('.zs-bar').getByRole('button',{name:'撤销',exact:true}).click()
  if(await addNode.getAttribute('aria-expanded')==='true') await addNode.click()
  await studio.getByLabel('工作流名称').fill('QA draft edited')
  await studio.getByLabel('工作流头像').click()
  await studio.locator('dialog[open] button[title="📚"]').click()
  await studio.locator('dialog[open] button[title="#E0F2FE"]').click()
  await studio.locator('dialog[open]').getByText('确认').click()
  await studio.locator('.react-flow__node[data-id="llm"]').click()
  await studio.getByText('模型设置',{exact:true}).click()
  const efforts=studio.getByLabel('思考强度',{exact:true})
  assert.deepEqual(await efforts.locator('option').allTextContents(),['跟随模型 · 高','不思考','低','高','最大'])
  await efforts.selectOption('max')
  const modelSelect=studio.getByRole('combobox',{name:'模型',exact:true})
  await modelSelect.selectOption({label:'Secondary'})
  assert.equal(await efforts.inputValue(),'')
  assert.deepEqual(await efforts.locator('option').allTextContents(),['跟随模型','低','中','高','超高'])
  await modelSelect.selectOption({label:'Zhishu Sample'})
  if (process.env.ZHISHU_SCREENSHOTS) await page.screenshot({ path: resolve(process.env.ZHISHU_SCREENSHOTS, 'canvas.png') })
  await studio.getByText('预览', {exact:true}).click()
  const preview = studio.locator('.zs-debug')
  const picture = { name:'pixel.png', mimeType:'image/png', buffer:Buffer.from(pixel,'base64') }
  await preview.locator('.zs-write textarea').fill('Test preview')
  await preview.locator('.zs-write textarea').press('Enter')
  await preview.locator('strong').filter({hasText:'Preview streaming'}).waitFor()
  await checkTable(preview,'preview')
  continuePreview()
  await studio.locator('.zs-debug').getByText('Sample title', {exact:true}).waitFor()
  // Answer text can stream before the final node's event reaches the preview.
  const previewSteps = preview.locator('.zs-trace')
  await previewSteps.nth(2).waitFor({state:'attached'})
  assert.equal(await previewSteps.count(), 3)
  await preview.locator('input[type=file]').setInputFiles(picture)
  await preview.locator('.zs-write img').waitFor()
  await preview.locator('.zs-write textarea').fill('Test preview image')
  await preview.getByRole('button',{name:'发送',exact:true}).click()
  await preview.getByText('Sample title',{exact:true}).nth(1).waitFor()
  assert.equal(previewTurns,2)
  await preview.locator('.zs-question img').click()
  await preview.locator('.zs-zoom img').click()
  await studio.getByText('运行日志',{exact:true}).click()
  await studio.locator('.zl-message').nth(1).waitFor()
  assert.equal(await studio.locator('.zl-list nav button').count(),1)
  await studio.locator('.zl-message').first().click()
  await studio.locator('.zl-step summary').first().click()
  await studio.locator('.zl-step[open] pre').first().waitFor()
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'trace.png')})
  await studio.locator('.zl-message').nth(1).click()
  await studio.locator('.zl-tabs').getByText('运行详情').click()
  await studio.locator('.zl-field').getByText(/Test preview image/).first().waitFor()
  await page.keyboard.press('Escape')
  if (process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'chat-preview.png')})
  await preview.getByRole('button',{name:'新对话'}).click()
  assert.equal(await preview.locator('article').count(),0)
  assert.equal(collectionRequests,0)
  await studio.locator('.zs-bar').getByText('发布').click()
  await studio.locator('dialog[open] select').selectOption('owner')
  const sharing=studio.getByRole('checkbox',{name:'同时分享到市场'})
  assert(await sharing.isChecked())
  await studio.locator('dialog[open] .zs-upload-set').getByText('QA draft edited').waitFor()
  assert(await studio.getByRole('button',{name:'发布并分享到市场'}).isEnabled())
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'share.png')})
  await sharing.uncheck()
  await studio.locator('dialog[open] .zs-upload-set').waitFor({state:'hidden'})
  assert.equal(hostedPosts+marketPosts,0)
  if(process.env.ZS_SHARE_TEST){
    await sharing.check()
    await studio.getByRole('button',{name:'发布并分享到市场'}).click()
  }else await studio.locator('dialog[open]').getByText('确认').click()
  await studio.getByText('版本已保存').waitFor()
  assert.equal(hostedPosts,1)
  assert.equal(marketPosts,process.env.ZS_SHARE_TEST?1:0)
  assert.equal(await studio.locator('dialog[open]').count(),0)
  const library = studio.getByRole('button',{name:'添加节点',exact:true}).first()
  if (await library.getAttribute('aria-expanded') !== 'true') await library.click()
  await page.getByText('知识检索',{exact:true}).last().click()
  const failure = studio.getByRole('alert').filter({hasText:'知识库列表加载失败'})
  await failure.filter({hasText:'502'}).waitFor()
  await failure.getByText('刷新').click()
  await studio.locator('select option[value="12"]').first().waitFor({state:'attached'})
  await failure.waitFor({state:'hidden'})
  await studio.locator('.zs-bar button').first().click()
  await exact('QA draft edited').waitFor()
  const hostCard=page.locator('.zs-log-card').first()
  const hostMenu=hostCard.getByRole('button',{name:'管理应用'})
  await hostMenu.click()
  await page.getByRole('menuitem',{name:'另存为副本'}).waitFor()
  assert(await page.getByRole('menu').evaluate(el=>{
    const box=el.getBoundingClientRect()
    return box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight
  }))
  const menuItems=page.locator('.zs-menu [role=menuitem]:enabled')
  await menuItems.first().press('End')
  assert(await menuItems.last().evaluate(el=>el===document.activeElement),await page.evaluate(()=>document.activeElement?.outerHTML.slice(0,240)))
  await page.keyboard.press('Escape')
  assert(await hostMenu.evaluate(el=>el===document.activeElement))
  await hostMenu.click()
  await page.getByRole('menuitem',{name:'历史版本',exact:true}).click()
  await hostCard.locator('dialog[open]').getByText('线上当前版').waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'versions.png')})
  await page.keyboard.press('Escape')
  await hostMenu.click()
  await page.locator('.zs-menu').getByRole('menuitem',{name:'编辑',exact:true}).click()
  await studio.locator('.zs-bar').getByText('发布').click()
  assert.equal(await studio.locator('dialog[open] select').inputValue(),'owner')
  assert(!await sharing.isChecked())
  await page.keyboard.press('Escape')
  await studio.locator('.zs-bar button').first().click()
  await hostMenu.click()
  await page.getByRole('menuitem',{name:'运行日志'}).click()
  await page.locator('.zl-step').getByText('Hosted trace',{exact:true}).click()
  await page.locator('.zl-attempt summary').filter({hasText:'qa-log-model'}).first().waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.zs-draft').filter({hasText:'QA draft edited'}).filter({hasText:'📚'}).first().waitFor()
  await page.locator('.zs-grid .zs-item').filter({hasText:'Example chatbot'}).filter({hasText:'🔍'}).filter({hasText:'版本 2'}).waitFor()
  if (process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'workflows.png')})
  await exact('Example chatbot').click()
  const hosted = page.locator('.zs-hosted')
  const web=hosted.frameLocator('iframe')
  await hosted.locator('iframe').waitFor()
  assert.equal(new URL(await hosted.locator('iframe').getAttribute('src')).searchParams.get('view'),'evidence')
  if(chatBuild) {
    await web.locator('.shared-dock textarea').fill('QA request')
    await web.locator('.shared-dock textarea').press('Enter')
    await web.getByText('Streaming now',{exact:true}).waitFor()
    await checkTable(web,'chatbot')
    finishStream()
    await web.getByText('Workflow complete',{exact:true}).waitFor()
    await web.getByText('QA history',{exact:true}).click()
    await web.locator('.shared-node-steps summary').first().click()
    await web.getByText('QA step',{exact:true}).waitFor()
    await web.locator('.evidence-more summary').click()
    await web.locator('.evidence-more button').click()
    await web.getByText('Hosted excerpt',{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await page.evaluate(()=>{
      const click=HTMLAnchorElement.prototype.click
      HTMLAnchorElement.prototype.click=function() {
        if(this.hash.startsWith('#gallery_ticket=')) window.chatOpenUrl=this.href
        else click.call(this)
      }
    })
    await hosted.getByRole('button',{name:'打开 Chatbot'}).click()
    await page.waitForFunction(()=>window.chatOpenUrl)
    const href=await page.evaluate(()=>window.chatOpenUrl)
    assert.match(href,/&thread=df5056aa-556d-4049-9b9a-235290fceb08$/)
    const browser=await chromium.launch({channel:'chrome'})
    try {
      const external=await browser.newPage()
      external.setDefaultTimeout(8000)
      await external.goto(href)
      await external.getByText('Workflow complete',{exact:true}).waitFor()
      assert.equal(new URL(external.url()).hash,'')
      const catalog=external.getByRole('link',{name:'应用广场'})
      await catalog.click()
      await external.waitForURL('**/workflows')
      await external.locator('.workflow-catalog').getByText('Second chatbot').click()
      await external.locator('.shared-chat').getByText('Second chatbot').first().waitFor()
      await external.setViewportSize({width:390,height:810})
      await external.reload()
      await external.locator('.shared-chat').waitFor()
      if(!await catalog.isVisible())await external.getByRole('button',{name:'对话历史',exact:true}).click()
      await external.getByRole('link',{name:'应用广场'}).waitFor()
    } finally {await browser.close()}
    if(process.env.ZHISHU_SCREENSHOTS) {
      await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'gallery-chat.png')})
      await page.setViewportSize({width:390,height:810})
      await web.locator('.shared-dock textarea').click({trial:true})
      await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'gallery-mobile.png')})
      await page.setViewportSize({width:1280,height:810})
    }
  } else await web.getByText('Chatbot',{exact:true}).waitFor()
  await tab('应用广场')
  await exact('Example chatbot').waitFor()
  await tab('资源管理')
  const pager=page.locator('.zs-pager')
  const nextPage=pager.getByRole('button',{name:'下一页',exact:true})
  const previousPage=pager.getByRole('button',{name:'上一页',exact:true})
  const currentPage=pager.locator('[aria-current=page]')
  assert.equal(await page.locator('.zs-switch').getByText('本地').getAttribute('aria-pressed'),'true')
  await page.locator('.zs-switch').getByText('我的云端').click()
  await page.locator('.zs-cloud-row').getByText('云端私有').waitFor()
  await page.locator('.zs-cloud-row').getByText('恢复到本地').waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'cloud.png')})
  await page.locator('.zs-switch').getByText('本地').click()
  await page.locator('.zs-categories').getByText('工作流',{exact:true}).click()
  await page.locator('.zs-draft').getByText('QA draft edited').waitFor()
  assert(await page.getByRole('navigation',{name:'本地工作流 · 分页'}).getByRole('button',{name:'下一页'}).isDisabled())
  assert.equal(await page.getByText('创建工作流发布快照').count(),0)
  const draftMenu=page.locator('.zs-draft').filter({hasText:'QA Child'}).getByRole('button',{name:'管理草稿'})
  await draftMenu.click()
  await page.getByRole('menuitem',{name:'分享到市场'}).waitFor()
  await page.locator('.zs-nav').click({position:{x:48,y:8}})
  await page.getByRole('menu').waitFor({state:'hidden'})
  await draftMenu.click()
  await page.getByRole('menuitem',{name:'分享到市场'}).click()
  await page.locator('.zs-dependency-dialog').getByText('取消').click()
  await page.evaluate(async()=>{
    for(let index=1;index<=13;index++){
      const res=await fetch('/api/zhishu/studio',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'localCreate',kind:'prompt',slug:'sample-'+index,name:'Prompt '+index,version:'1.0.0',description:'',content:'Example'})})
      if(!res.ok)throw new Error('Unable to seed local prompts')
    }
  })
  await page.locator('.zs-categories').getByText('提示词',{exact:true}).click()
  await nextPage.click()
  assert.equal(await page.locator('.zs-resource').count(),1)
  page.once('dialog',d=>d.accept())
  await page.locator('.zs-resource').getByRole('button',{name:'移除'}).click()
  await pager.getByText('共 12 条').waitFor()
  assert.equal(await currentPage.textContent(),'1')
  assert(await nextPage.isDisabled())
  await page.locator('.zs-categories').getByText('技能',{exact:true}).click()
  await page.locator('.zs-draft').first().waitFor({state:'detached'})
  await exact('创建技能').click()
  const dialog=page.locator('dialog.zs-resource-modal')
  await dialog.locator('input[type=file]').setInputFiles({name:'qa-skill.zip',mimeType:'application/zip',buffer:Buffer.from(zip_base64,'base64')})
  await dialog.getByText('qa-skill.zip').waitFor()
  assert.equal(await dialog.getByLabel('唯一标识').inputValue(),'qa-skill')
  await dialog.getByLabel('资源名称').fill('QA display alias')
  await exact('保存到本地').click()
  await page.locator('.zs-resource').getByText('qa-skill',{exact:true}).waitFor()
  await page.locator('.zs-categories').getByText('工具',{exact:true}).click()
  await exact('创建工具').click()
  await exact('使用示例').click()
  await dialog.getByText('GET /search').waitFor()
  await dialog.getByLabel('资源名称').fill('查天气')
  await dialog.getByLabel('唯一标识').fill('weather')
  await dialog.getByLabel('OpenAPI 描述').fill(JSON.stringify({openapi:'3.0.1',servers:[{url:'https://example.com'}],paths:{'/weather':{get:{summary:'查天气'}}}},null,2))
  await dialog.getByText('GET /weather').waitFor()
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'resources.png')})
  await exact('保存到本地').click()
  await page.locator('.zs-resource').getByText('查天气',{exact:true}).waitFor()
  assert(await nextPage.isDisabled())
  await page.locator('.zs-resource').getByText('分享到市场').waitFor()
  await page.locator('.zs-categories').getByText('MCP',{exact:true}).click()
  await exact('创建MCP').click()
  await dialog.getByLabel('传输协议').selectOption('sse')
  await dialog.getByRole('button',{name:'请求头'}).click()
  await dialog.getByLabel('请求头名称').fill('Authorization')
  await dialog.getByLabel('请求头值').fill('Bearer smoke')
  await dialog.locator('input[type=url]').fill('https://example.com/mcp')
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'mcp.png')})
  await dialog.getByLabel('资源名称').fill('示例服务')
  await dialog.getByLabel('唯一标识').fill('example-mcp')
  await dialog.getByLabel('传输协议').selectOption('streamable-http')
  await dialog.locator('input[type=url]').fill('http://127.0.0.1:'+server.address().port+'/mcp-check')
  await dialog.getByText('测试连接',{exact:true}).click()
  await dialog.getByText('list_documents',{exact:true}).click()
  await dialog.getByText('检索关键词',{exact:true}).waitFor()
  await dialog.getByText('20',{exact:true}).waitFor()
  await exact('保存到本地').click()
  await page.locator('.zs-resource').getByText('示例服务',{exact:true}).waitFor()
  assert(await nextPage.isDisabled())
  await page.locator('.zs-resource').getByText('分享到市场').waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'local.png')})
  await exact('管理').click()
  await dialog.getByText('Authorization',{exact:false}).waitFor()
  await dialog.getByText('list_documents',{exact:true}).click()
  await dialog.getByText('检索关键词',{exact:true}).waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'tool-list.png')})
  await exact('创建新版本').click()
  await exact('保存到本地').click()
  await page.getByText('example-mcp · v1.0.1',{exact:true}).waitFor()
  await exact('管理').click()
  page.once('dialog',d=>d.accept())
  await exact('切换版本').click()
  await page.getByText('example-mcp · v1.0.0',{exact:true}).waitFor()
  await page.locator('.zs-categories').getByText('技能',{exact:true}).click()
  await page.locator('.zs-resource').filter({hasText:'qa-skill'}).getByRole('button',{name:'管理'}).click()
  await dialog.getByText('QA preview').first().waitFor()
  await dialog.getByRole('heading',{name:'qa-skill',exact:true}).waitFor()
  const tree=dialog.locator('.zs-skill-tree')
  assert.equal(await tree.locator('details[open]').count(),0)
  assert.deepEqual(await tree.locator(':scope > button,:scope > details > summary').allTextContents(),['agents','assets','references','notes2.md','notes10.md','tips.md','SKILL.md'])
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'skill-tree.png')})
  await tree.getByText('assets',{exact:true}).click()
  assert.equal(await tree.locator('details[open]').count(),1)
  await tree.getByText('references',{exact:true}).click()
  await dialog.getByRole('button',{name:'help.md'}).click()
  await dialog.getByText('QA guide').waitFor()
  assert.equal(await tree.locator('details[open]').count(),2)
  await dialog.getByRole('button',{name:'关闭'}).click()
  page.once('dialog',d=>d.accept())
  await page.locator('.zs-resource').getByRole('button',{name:'移除'}).click()
  await page.locator('.zs-resource').getByText('qa-skill',{exact:true}).waitFor({state:'hidden'})
  await exact('zhishu-platform').or(page.locator('.zs-resource-list [role=alert]')).first().waitFor()
  assert.deepEqual(await page.locator('.zs-resource-list [role=alert]').allTextContents(),[])
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'skills.png')})
  console.log('visible skills',await page.locator('.zs-native').count())
  assert.equal(await page.locator('.zs-native').count(),12)
  assert(await previousPage.isDisabled())
  await nextPage.click()
  await page.locator('.zs-native').getByText('zz-pagination-15',{exact:true}).waitFor()
  assert.equal(await currentPage.textContent(),'2')
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'skills-page2.png')})
  await pager.getByRole('combobox').selectOption('24')
  assert.equal(await currentPage.textContent(),'1')
  assert(await nextPage.isDisabled())
  await pager.getByRole('combobox').selectOption('12')
  await nextPage.click()
  const search=page.locator('.zs-page input[type=search]')
  await search.fill('zz-pagination-01')
  await search.press('Enter')
  await pager.getByText('共 1 条').waitFor()
  assert.equal(await currentPage.textContent(),'1')
  await search.fill('')
  await search.press('Enter')
  await nextPage.click()
  await exact('Harness 可用').click()
  await exact('zhishu-platform').waitFor()
  assert.equal(await currentPage.textContent(),'1')
  await exact('zhishu-platform').click()
  await dialog.getByRole('heading',{name:'智枢平台操作手册'}).waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'skill-detail.png')})
  await dialog.getByRole('button',{name:'源文件'}).click()
  await dialog.locator('pre').filter({hasText:'name: zhishu-platform'}).waitFor()
  await dialog.getByRole('button',{name:'关闭'}).click()
  await page.locator('.zs-switch').getByText('市场').click()
  assert.equal(await page.locator('.zs-categories button').count(),5)
  for(const [label,kind] of [['工具','tool'],['工作流','workflow'],['MCP','mcp'],['提示词','prompt']]){
    await page.locator('.zs-categories').getByText(label,{exact:true}).click()
    await page.locator('.zs-market-item').getByText(kind+' qa-skill',{exact:true}).waitFor()
    await nextPage.click()
    await page.locator('.zs-market-item').getByText(kind+' qa-market-20',{exact:true}).waitFor()
  }
  await page.locator('.zs-categories').getByText('技能',{exact:true}).click()
  await page.locator('.zs-market-item').getByText('qa-skill',{exact:true}).waitFor()
  assert.equal(await page.locator('.zs-market-item').count(),20)
  await nextPage.click()
  await page.locator('.zs-market-item').getByText('qa-market-20',{exact:true}).waitFor()
  assert.equal(await page.locator('.zs-market-item').count(),1)
  assert(await nextPage.isDisabled())
  await previousPage.click()
  await page.locator('.zs-market-item').getByText('qa-skill',{exact:true}).waitFor()
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'market.png')})
  await page.locator('.zs-market-item').getByText('qa-skill',{exact:true}).click()
  await page.getByText('QA preview').first().waitFor()
  assert.equal(await page.locator('.zs-skill-tree details[open]').count(),0)
  await page.locator('.zs-skill-tree').getByText('references',{exact:true}).click()
  await page.getByRole('button',{name:'help.md'}).click()
  await page.getByText('QA guide').waitFor()
  await exact('安装').click()
  await page.getByText('已安装 · 1.0').waitFor()
  page.once('dialog',d=>d.accept())
  await exact('移除').click()
  await exact('安装').waitFor()
  await tab('知识库')
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'knowledge.png')})
  await page.locator('article').getByText('设置',{exact:true}).click()
  await page.getByText('删除知识库',{exact:true}).waitFor()
  await page.locator('dialog').getByLabel('关闭').click()
  await exact('Example knowledge').click()
  await exact('知识百科').click()
  const graph=page.locator('section[aria-label="全库图谱"]')
  await graph.locator('[data-point="t:现场安全"]').waitFor()
  await exact('百科配置').click()
  assert.equal(await page.getByLabel('分段摘要与主题提取').inputValue(),'提取稳定主题')
  await page.getByLabel('分段摘要与主题提取').fill('新要求')
  await exact('恢复默认').click()
  assert.equal(await page.getByLabel('分段摘要与主题提取').inputValue(),'提取稳定主题')
  if(process.env.ZS_VISUAL)await page.screenshot({path:resolve(process.env.DSH_HOME,'settings.png')})
  await exact('返回图谱').click()
  await graph.getByLabel('放大查看').click()
  await graph.getByLabel('退出大图').click()
  await exact('主题列表').click()
  await exact('QA topic').waitFor()
  await exact('全库图谱').click()
  await graph.locator('[data-point="t:现场安全"]').waitFor()
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'atlas.png')})
  await graph.getByLabel('全部来源').selectOption('23')
  assert.equal(await graph.locator('[data-point^="d:"]').count(),1)
  await graph.getByLabel('全部来源').selectOption('')
  await graph.getByLabel('搜索主题或文档').fill('QA topic')
  await graph.locator('[data-point="t:QA topic"] circle').last().click()
  await graph.getByLabel('只看邻居').check()
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'atlas-focus.png')})
  await graph.getByText('查看主题和原文').click()
  await exact('QA related').waitFor()
  await page.locator('.react-flow__node[data-id="doc:23"]').click()
  await exact('Second summary').waitFor({state:'hidden'})
  if (process.env.ZHISHU_SCREENSHOTS) await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'wiki.png')})
  await exact('查看原文').click()
  await exact('QA original').waitFor()
  await exact('召回测试').click()
  await page.locator('.zs-page textarea').first().fill('QA question')
  await exact('测试').click()
  await exact('QA retrieval match').waitFor()
  await exact('文档').click()
  await exact('添加文件').click()
  await page.locator('input[type=file]').setInputFiles({ name: 'example.md', mimeType: 'text/markdown', buffer: Buffer.from('QA source') })
  await exact('下一步').click()
  await exact('解析并预览分段').click()
  await exact('Parsed QA chunk').waitFor()
  if (process.env.ZHISHU_SCREENSHOTS) {
    await page.screenshot({ path: resolve(process.env.ZHISHU_SCREENSHOTS, 'preview.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.keyboard.press('Escape')
    await exact('解析并预览分段').click({ trial: true })
    await page.waitForFunction(() => document.elementFromPoint(32, 500)?.closest('.zs-main'))
    await page.screenshot({ path: resolve(process.env.ZHISHU_SCREENSHOTS, 'preview-mobile.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1280, height: 810 })
  }
  await tab('工作流')
  await tab('知识库')
  await exact('Example knowledge').click()
  await page.getByRole('button', { name: '操作 QA.md' }).click()
  await page.getByRole('menuitem').first().waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('QA.md', { exact: false }).first().click()
  await page.locator('.zs-markdown td').getByText('Widget').first().waitFor()
  await tab('工作流')
  await exact('新建工作流').click()
  await exact('知识库问答').click()
  await page.getByLabel('工作流名称').fill('QA sources')
  await exact('确认').click()
  await studio.locator('.react-flow__node[data-id="retrieval"]').click()
  await studio.locator('select').filter({has:page.locator('option[value="12"]')}).first().selectOption('12')
  await studio.getByText('预览',{exact:true}).click()
  await preview.locator('.zs-write textarea').fill('QA sources')
  await preview.locator('.zs-write textarea').press('Enter')
  await preview.locator('button.zs-cite').filter({hasText:'[2]'}).click()
  const sourcePanel=preview.locator('.zs-cite-panel')
  await sourcePanel.getByText('Excerpt 2',{exact:true}).waitFor()
  assert.equal(await preview.locator('.zs-cite').count(),2)
  assert.equal(await preview.getByText('其他检索结果 · 1').count(),1)
  assert.equal(await preview.locator('.zs-cite-doc').count(),1)
  await sourcePanel.locator('.zs-topic-tree').getByText('Shared topic').click()
  await sourcePanel.locator('.zs-cite-links').last().getByText('[1]').click()
  await sourcePanel.getByText('Excerpt 1',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await studio.locator('.zs-bar').getByRole('button',{name:'返回',exact:true}).click()
  console.log('workflow, gallery, market and knowledge verified')
  await exact('新会话').click()
  await exact('请选择模型').or(exact('Zhishu Sample')).first().waitFor()
  if (await exact('请选择模型').isVisible()) {
    await exact('请选择模型').click()
    await exact('Zhishu Sample').click()
  }
  const editor = page.locator('[contenteditable=true]').first()
  await editor.fill('hello')
  await editor.press('Enter')
  await page.getByText(/删除本地草稿及历史/).first().waitFor()
  await page.getByRole('button',{name:/拒绝|不允许|Deny|Reject/}).first().click()
  await exact('Skill result received').waitFor()
  assert(chats >= 2 && loaded, 'Expected the packaged skill result in the follow-up request')
  await editor.fill('QA follow-up 902')
  await editor.press('Enter')
  await exact('QA follow-up received').waitFor()
  console.log('skill and chat verified')
  await account()
  await tab('资源管理')
  await exact('zhishu-platform').waitFor()
  await exact('Harness 可用').click()
  await exact('zhishu-platform').click()
  await dialog.getByRole('heading',{name:'智枢平台操作手册'}).waitFor()
  await dialog.getByRole('button',{name:'关闭'}).click()
  await tab('平台账号')
  await exact('退出登录').click()
  await exact('登录智枢').waitFor()
  assert.equal(await page.evaluate(async () => (await fetch('/api/zhishu/platform', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'GET', path: '/knowledge/collections' }),
  })).status), 401)
  await exact('新会话').click()
  await exact('请选择模型').waitFor()
  if (!desktop) {
    await exact('添加 API Key').click()
    await exact('稍后配置').click()
  }
  await exact('请选择模型').click()
  await exact('Zhishu Sample').waitFor({ state: 'hidden' })
  console.log('logout verified')
  const { createAdapter } = await import(pathToFileURL(resolve(process.env.DSH_HOME,
    'profiles', desktop ? 'desktop' : 'web', 'node_modules/@zhishu/dsh-plugin/model.js')))
  const adapter = createAdapter({ controller: new AbortController(), token: 'dummy-grant',
    base: 'http://127.0.0.1:' + server.address().port + '/api/v1/client' }, [], () => {})
  await assert.rejects(Array.fromAsync(adapter.stream({ model: 'qa', messages: [], stop: ['interrupt'] })),
    /Incomplete Zhishu stream/)
  console.log('truncated stream rejected')
} catch (err) {
  console.error(err)
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-560))
  throw err
} finally {
  clearTimeout(timer)
  if (desktop && browser) await closeDesktop()
  else await browser?.close()
  cli?.kill()
  server.close()
  server.closeAllConnections()
}
