/** Exercise the shipped plugin, with only the model and the Chrome peer replaced. */
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { mountStudio } from '../studio.js'

const toolName = 'zhishu_browser'
const open = {action:'open_tab',page:'main',url:'https://example.test/report'}
const observe = {action:'observe',page:'main'}
const readBody = {action:'read',page:'main',selector:'body'}
const typed = 'private-form-value-23814'
const pageBody = 'private-page-copy-18492'
const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII='

async function connectExtension({path,version}, t) {
  const {port,secret} = JSON.parse(readFileSync(join(path,'pairing.json'),'utf8'))
  const peer = new WebSocket('ws://127.0.0.1:'+port+'/zhishu-browser',{
    origin:'chrome-extension://ilipjodlbghjifgbcafigdfafkokhfki',
  })
  t.after(()=>peer.terminate())
  const read = async()=>JSON.parse((await once(peer,'message',{signal:AbortSignal.timeout(5000)}))[0])
  const send = value=>peer.send(JSON.stringify(value))
  const challenge = await read()
  assert.equal(challenge.type,'challenge')
  const nonce = randomBytes(32).toString('hex')
  const proof = role=>createHmac('sha256',secret).update(role+':'+challenge.nonce+':'+nonce+':'+version).digest('hex')
  send({type:'hello',nonce,version,proof:proof('client')})
  assert.deepEqual(await read(),{type:'ready',proof:proof('server')})
  const tabs = new Map()
  const calls = []
  let next = 10
  peer.on('message',raw=>{
    const {id,type,method,params} = JSON.parse(raw)
    if (type === 'ping') return send({type:'pong'})
    calls.push({method,params})
    let result
    switch (method) {
      case 'browser.open_tab':
        // open_tab omits active; list_tabs omits ready. Neither result can contain undefined in a workflow step.
        result = {id:++next,windowId:1,taskCreated:true,url:params.url,title:'Report',status:'complete',ready:true}
        tabs.set(next,{id:next,windowId:1,taskCreated:true,url:params.url,active:params.active,title:'Report',status:'complete'})
        if (params.url.endsWith('/slow')) return setTimeout(()=>send({id,result}),100)
        break
      case 'browser.list_tabs': result = [...tabs.values()]; break
      case 'browser.observe': result = {url:tabs.get(params.tab_id)?.url,view:'overview'}; break
      case 'browser.type': result = {verified:true,replaced:true,textLength:params.text.length}; break
      case 'browser.read': result = {found:true,text:pageBody,textLength:pageBody.length}; break
      case 'browser.click': return send({id,error:{code:'REFERENCE_STALE',message:'Reference expired'}})
      case 'browser.screenshot': result = {format:'png',data:screenshot}; break
      case 'browser.close_tab': result = {closed:tabs.delete(params.tab_id)}; break
      default: return send({id,error:{message:'Unexpected method: '+method}})
    }
    send({id,result})
  })
  return {tabs,calls}
}

function agentGraph(draft) {
  const graph = draft.document.workflow.graph
  const [start,agent,answer] = graph.nodes
  agent.data.sandbox_tools = {terminal:false,edit:false,view_image:false,read_file:false,team:false}
  agent.data.browser = true
  const inspect = {...structuredClone(agent),id:'inspect'}
  inspect.data.title = 'Inspect report'
  const plain = {...structuredClone(agent),id:'plain'}
  plain.data.browser = false
  answer.data.answer = '{{#plain.text#}}'
  graph.nodes = [start,agent,inspect,plain,answer]
  graph.edges = graph.nodes.slice(1).map((node,i)=>{
    const previous = graph.nodes[i]
    return {...graph.edges[0],id:previous.id+'-'+node.id,source:previous.id,target:node.id,
      data:{sourceType:previous.data.type,targetType:node.data.type}}
  })
}

function assertNoCopies(value) {
  const json = JSON.stringify(value)
  for (const marker of [typed,pageBody,screenshot]) assert(!json.includes(marker))
}

async function verifyHistory(invoke,session,draft,run,trace) {
  const list = filters=>invoke('browserHistory',filters)
  const detail = id=>invoke('browserHistoryDetail',{id})
  const remove = args=>invoke('browserHistoryDelete',args)
  const {items,total,workflows} = await list({limit:100})
  assert.equal(total,items.length)
  assertNoCopies(items)
  assert(workflows.some(w=>w.id===draft.id && w.name===draft.name))
  assert(items.every(row=>Number.isInteger(row.id) && row.started>1e12 && row.elapsed>=0 && typeof row.ok==='boolean'))

  // The same page alias is active on two hosts; neither read response supplies its URL.
  const reads = (await list({actionName:'read',status:'ok'})).items
  assert.deepEqual(reads.map(r=>[r.source,r.runId,r.domain,r.page]).sort(),[
    ['chat',session.id,'chat.example.org','main'],['workflow',run,'example.test','main'],
  ])
  const chat = (await list({source:'chat'})).items
  assert(chat.length && chat.every(r=>r.source==='chat' && r.workflowId===''))
  const domain = (await list({domain:'at.example'})).items
  assert(domain.some(r=>r.action==='type') && domain.every(r=>r.domain==='chat.example.org'))
  const failed = (await list({status:'failed'})).items
  assert(failed.some(r=>r.action==='click' && r.runId===session.id && r.error))
  assert(failed.every(r=>!r.ok))
  for (const action of ['type','read']) {
    const record = await detail(chat.find(r=>r.action===action).id)
    assert.equal(record.fromTrace,false)
    assertNoCopies(record)
  }

  const workflow = (await list({workflowId:draft.id})).items
  assert(workflow.every(r=>r.source==='workflow' && r.workflowId===draft.id && r.workflowName===draft.name))
  assert.equal((await list({workflowId:randomUUID()})).total,0)
  const read = workflow.find(r=>r.action==='read')
  assert.equal(read.nodeName,'Inspect report')
  const record = await detail(read.id)
  assert.equal(record.fromTrace,true)
  assert.equal(record.nodeId,'inspect')
  const step = trace.steps.find(s=>s.node_id===record.nodeId)
  const call = step.attempts.flatMap(a=>a.rounds.flatMap(r=>r.calls)).find(c=>c.id===record.callId)
  assert.deepEqual(record.params,JSON.parse(call.arguments))
  assert.deepEqual(record.result,call.result)
  assert.equal(record.result.text,pageBody)
  assertNoCopies(await detail(workflow.find(r=>r.action==='screenshot').id))

  await assert.rejects(remove({}))
  assert.equal((await list()).total,total)
  assert.deepEqual(await remove({ids:[read.id]}),{deleted:1})
  assert.deepEqual(await remove({ids:[read.id]}),{deleted:0})
  assert.deepEqual(await remove({all:true}),{deleted:total-1})
  assert.equal((await list()).total,0)
  assert.deepEqual(await remove({all:true}),{deleted:0})
  assert.deepEqual(await invoke('trace',{id:draft.id,run}),trace)
}

test('Studio scopes browser tools, pages and action history to the originating chat or workflow',{timeout:15000},async t=>{
  const original = process.env.DSH_HOME
  const folder = process.env.DSH_HOME = mkdtempSync(join(tmpdir(),'zhishu-browser-studio-'))
  const disposals = []
  const tools = new Map()
  const skills = new Map()
  const register = entries=>({register(item){ entries.set(item.name,item); return ()=>entries.delete(item.name) }})
  const ctx = {effect(fn){disposals.push(fn())},skills:register(skills),tools:register(tools),connection:{fetch:{register(){}}}}
  const grant = {base:'https://example.test',controller:new AbortController(),user:{id:'mock'},
    catalog:[{id:'fixture',input:['text','image']}],adapter:{}}
  t.after(()=>{
    grant.studio?.close()
    for (const dispose of disposals.reverse()) dispose?.()
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    rmSync(folder,{recursive:true,force:true})
  })
  const factory = mountStudio(ctx,async()=>grant)
  // run_code projects all visible tools before invoking even an unrelated skill.
  const root = process.env.ZHISHU_HARNESS_ROOT
  const snapshot = root && (await import(pathToFileURL(join(root,'packages/util/values/src/index.ts')))).snapshotJsonValue
  for (const {name,parameters} of tools.values()) {
    assert.deepEqual(Reflect.ownKeys(parameters),Object.keys(parameters),name)
    if (snapshot) assert.deepEqual(snapshot(parameters),JSON.parse(JSON.stringify(parameters)),name)
  }
  grant.studio = factory.open(grant)
  const invoke = (action,params)=>grant.studio.invoke({action,...params})
  assert(skills.has('zhishu-browser'))
  const missing = await invoke('create',{template:'agentChat',name:'Offline'})
  Object.assign(missing.document.workflow.graph.nodes[1].data,{
    browser:true,error_strategy:'default-value',default_value:[{key:'text',type:'string',value:'offline'}],
  })
  const saved = await invoke('save',missing)
  const offline = await invoke('debug',{id:missing.id,hash:saved.hash,inputs:{'sys.query':'offline'}})
  const offlineStream = await grant.studio.invoke({action:'stream',run:offline},t.signal)
  let last
  for await (const frame of offlineStream.body.pipeThrough(new TextDecoderStream())) last = JSON.parse(frame.slice(6))
  assert.equal(last.outputs?.answer,'offline',last.error)
  const {tabs,calls} = await connectExtension(await invoke('browserSetup'),t)
  assert.equal((await invoke('browserStatus')).state,'connected')

  const chat = (session,args)=>tools.get(toolName).execute(args,{agent:{session},callId:randomUUID(),signal:t.signal}).then(value=>JSON.parse(value.text))
  const first = {id:randomUUID()}, second = {id:randomUUID()}
  const chatUrl = 'https://chat.example.org/chat'
  assert.equal((await chat(first,{...open,url:chatUrl})).page,'main')
  assert.deepEqual((await chat(second,{action:'list_tabs'})).pages,[])
  await assert.rejects(chat(second,observe),/当前运行/)
  assert.equal((await chat(first,observe)).url,chatUrl)
  assert.equal((await chat(first,{action:'type',page:'main',selector:'#query',text:typed})).verified,true)
  await assert.rejects(chat(first,{action:'click',page:'main',selector:'@expired'}),/Reference expired/)

  const draft = await invoke('create',{template:'agentChat',name:'Browser preview'})
  agentGraph(draft)
  draft.hash = (await invoke('save',draft)).hash
  let index = 0, published = false
  const toolCall = args=>({type:'tool-call-delta',name:toolName,id:randomUUID(),argumentsDelta:JSON.stringify(args)})
  grant.adapter.prepareCall = async()=>{
    const node = ++index
    return {async *stream({messages,tools}) {
      assert.equal(tools.some(tool=>tool.name===toolName),node<=2)
      if (node === 3) {
        yield {type:'text-delta',text:'Browser disabled'}
        return
      }
      if (messages.length === 1) {
        yield toolCall(node===1 ? open : observe)
        if (node === 2 && published) yield toolCall({...open,page:'detail',url:open.url+'/detail'})
        if (node === 2) {
          yield toolCall(readBody)
          yield toolCall({action:'screenshot',page:'main'})
        }
        return
      }
      const result = JSON.parse(messages.find(m=>m.role==='tool').content[0].text)
      assert.equal(result.page,'main',result.error)
      assert.equal(result.url,open.url)
      if (node === 2) {
        const image = messages.at(-1).content.find(part=>part.type==='workflow-image')
        assert.equal(image.url,'data:image/png;base64,'+screenshot)
        if (!published) {
          const recent=await invoke('browserHistory',{workflowId:draft.id,actionName:'read'})
          const detail=await invoke('browserHistoryDetail',{id:recent.items[0].id})
          assert.equal(detail.fromTrace,true)
          assert.equal(detail.result.text,pageBody)
          const live=await invoke('trace',{id:draft.id,run:detail.runId})
          assert.equal(live.state,'running')
          assert.equal(live.toolCalls,4)
          assert.equal(live.modelCalls,4)
          assertNoCopies(live)
          assert.equal((await invoke('liveLogs',{id:draft.id})).items[0].revision,live.revision)
        }
      }
      yield {type:'text-delta',text:'Done'}
    }}
  }
  async function runBrowser(version) {
    index = 0
    published = !!version
    const target = version ? {version} : {hash:draft.hash}
    const run = await invoke(version?'runVersion':'debug',{id:draft.id,...target,inputs:{'sys.query':'Test browser'}})
    const stream = await grant.studio.invoke({action:'stream',run},t.signal)
    let result
    for await (const frame of stream.body.pipeThrough(new TextDecoderStream())) result = JSON.parse(frame.slice(6))
    assert.equal(result.state,'succeeded',result.error)
    assert.equal(result.outputs.answer,'Browser disabled')
    assert.equal(index,3)
    return run
  }
  const run = await runBrowser()
  const trace = await invoke('trace',{id:draft.id,run})
  assert(!JSON.stringify(trace).includes(screenshot))
  const opened = calls.filter(c=>c.method==='browser.open_tab')
  assert.equal(opened.length,2)
  assert.equal(opened[1].params.session_id,run)
  assert.equal(opened[1].params.active,false)
  const inspected = calls.filter(c=>c.method==='browser.observe').at(-1).params.tab_id
  assert.deepEqual(calls.filter(c=>c.method==='browser.close_tab').map(c=>c.params.tab_id),[inspected])
  assert.deepEqual([...tabs.values()].map(tab=>tab.url),[chatUrl])
  assert.equal((await chat(first,readBody)).text,pageBody)
  await verifyHistory(invoke,first,draft,run,trace)
  assert.equal((await chat(first,observe)).url,chatUrl)
  await chat(first,{action:'close_tab',page:'main'})
  assert.equal(tabs.size,0)
  const abort = new AbortController()
  const slow = tools.get(toolName).execute({...open,url:'https://example.test/slow'},
    {agent:{session:first},signal:abort.signal})
  while (!tabs.size) await delay(5,null,{signal:t.signal})
  abort.abort()
  await assert.rejects(slow,{name:'AbortError'})
  while (tabs.size) await delay(10,null,{signal:t.signal})

  // Only the second Agent opts in. Its published version must retain the first Agent's page too.
  const publish = async()=>{
    draft.hash = (await invoke('save',draft)).hash
    return (await invoke('publish',{id:draft.id,hash:draft.hash,access:'local'})).version
  }
  const [,,inspect,plain] = draft.document.workflow.graph.nodes
  inspect.data.browser_settings = {keep_tabs_open:true}
  const keep = await publish()
  const keepRun = await runBrowser(keep)
  delete inspect.data.browser_settings
  plain.data.browser_settings = {keep_tabs_open:true} // Browser disabled: cannot request retention.
  const cleanup = await publish()
  await assert.rejects(invoke('runVersion',{id:draft.id,version:keep,inputs:{}}),/本地发布已更新/)
  const retained = [...tabs.keys()]
  assert.deepEqual([...tabs.values()].map(tab=>tab.url),[open.url,open.url+'/detail'])
  const before = calls.length
  const cleanupRun = await runBrowser(cleanup)
  assert(!calls.slice(before).some(({params})=>retained.includes(params.tab_id)))
  assert.deepEqual([...tabs.keys()],retained)

  // When one trace expires the record must not contain a second copy of the page or resolve to a newer run.
  const reads = await invoke('browserHistory',{source:'workflow',workflowId:draft.id,actionName:'read',domain:'example.test'})
  assert.equal(reads.total,2)
  const readDetail = run=>invoke('browserHistoryDetail',{id:reads.items.find(row=>row.runId===run).id})
  await invoke('deletePreview',{id:draft.id,run:keepRun})
  const summary = await readDetail(keepRun)
  assert.equal(summary.fromTrace,false)
  assertNoCopies(summary)
  assert.equal((await readDetail(cleanupRun)).result.text,pageBody)

  // Two Agents share one page, but each controls its own default. An explicit limit
  // overrides only the current call, including after publishing and reopening.
  draft.document.workflow.graph.nodes[1].data.browser_settings={read_batch_size:15}
  inspect.data.browser_settings={read_batch_size:3}
  const batchVersion=await publish()
  const batch={action:'read',page:'main',refs:Array.from({length:18},(_,i)=>'@list-'+(i+1))}
  grant.adapter.prepareCall=async()=>{
    const node=++index
    return {async *stream({messages}) {
      if (node===3) { yield {type:'text-delta',text:'Browser disabled'};return }
      if (messages.length===1) {
        if (node===1) yield toolCall({page:open.page,url:open.url})
        yield toolCall(batch)
        if (node===2) yield toolCall({...batch,offset:3,limit:15})
        return
      }
      const replies=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text))
      const pages=replies.filter(r=>r.items).map(r=>[r.offset,r.items.length,r.next_offset])
      assert.deepEqual(pages,node===1?[[0,15,15]]:[[0,3,3],[3,15,null]])
      yield {type:'text-delta',text:'Done'}
    }}
  }
  const batchRun=await runBrowser(batchVersion)
  const inferred=(await invoke('browserHistory',{actionName:'open_tab'})).items.find(item=>item.runId===batchRun)
  const inferredDetail=await invoke('browserHistoryDetail',{id:inferred.id})
  assert.equal(inferredDetail.result.inferredAction,'open_tab')
  assert.equal(inferredDetail.params.action,undefined) // Preserve the original model request.
  const other=factory.open({...grant,user:{id:'second-account'}})
  try {
    assert.equal((await other.invoke({action:'browserHistory'})).total,0)
  } finally { other.close() }
  const now=Date.now()
  t.mock.timers.enable({apis:['Date'],now})
  t.mock.timers.tick(72*3600000+1)
  assert.equal((await invoke('browserHistory')).total,0)
  await assert.rejects(readDetail(cleanupRun),/删除或过期/)
  assert.equal((await invoke('trace',{id:draft.id,run:cleanupRun})).version_id,cleanup)
})
