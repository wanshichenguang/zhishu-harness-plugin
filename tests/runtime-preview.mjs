/** Exercise the preview stream, stored traces and compiled child defaults through the studio API. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, symlinkSync, unlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mountStudio } from '../studio.js'
import { runTrace } from '../src/run-trace.js'
import { parse } from 'yaml'
import { zipSync, strToU8 } from 'fflate'

const folder = mkdtempSync(join(tmpdir(), 'zhishu-preview-'))
const originalFetch = globalThis.fetch
process.env.DSH_HOME = folder
const services = {}
const factory = mountStudio({ effect() {}, get:key=>services[key], skills: { register: () => () => {} } })
const adapter = {}
const studio = factory.open({ base: 'http://example.test', controller: new AbortController(), user: { id: 'test' },
  catalog: [{ id: 'fixture', input:['image','text'] }], adapter })
const call = (action, args) => studio.invoke({ action, ...args })
async function readRun(draft, inputs, observe, options) {
  const run = await studio.invoke({action:'debug', ...draft, inputs},undefined,options)
  const stream = await studio.invoke({ action: 'stream', run }, AbortSignal.timeout(5000))
  for await (const frame of stream.body.pipeThrough(new TextDecoderStream())) {
    const result = JSON.parse(frame.slice(6))
    if (result.state !== 'running') return { run, result }
    observe?.(result)
  }
  throw Error('Preview ended before reaching a terminal state')
}

try {
  {
    const draft=await call('create',{name:'Agent version',template:'agentChat'})
    const graph=draft.document.workflow.graph,agent=graph.nodes[1].data
    agent.model.completion_params={temperature:0,max_tokens:30000}
    agent.sandbox_tools={terminal:false,edit:false,view_image:false,read_file:false,team:false}
    agent.timeout_seconds=1
    draft.hash=(await call('save',draft)).hash
    const {version}=await call('publish',{id:draft.id,hash:draft.hash,access:'local'})
    agent.model.completion_params.temperature=1
    draft.hash=(await call('save',draft)).hash
    const activity=[]
    adapter.prepareCall=async()=>({async *stream({signal,temperature,maxTokens,workflow}){
      assert.deepEqual([temperature,maxTokens,workflow],[0,30000,true])
      yield {type:'reasoning-delta',text:'hidden reasoning'}
      await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    }})
    const timer=setTimeout(()=>{},3000)
    const {run,result}=await readRun({action:'runVersion',id:draft.id,version},{'sys.query':'wait'},frame=>activity.push(...frame.events))
    clearTimeout(timer)
    assert.match(result.error,/Agent 节点超时（1 秒）/)
    assert(activity.some(event=>event.data.phase==='thinkingModel'))
    assert(!JSON.stringify(activity).includes('hidden reasoning'))
    const recorded=await call('trace',{id:draft.id,run})
    assert.equal(recorded.version_id,version)
    assert(recorded.steps.at(-1).elapsed>=900)
    const projection=runTrace([...activity,...result.events],result.state,result.error,result.finishedAt,graph)
    assert.equal(projection.states.get('agent'),'failed')
    assert(projection.traces.at(-1).elapsed>=900)
    assert.equal((await call('open',{id:draft.id})).hash,draft.hash)
    await call('deleteVersion',{id:draft.id,version})
    await assert.rejects(call('runVersion',{id:draft.id,version,inputs:{}}),/版本不存在/)
    agent.timeout_seconds=60
    draft.hash=(await call('save',draft)).hash
    adapter.prepareCall=async()=>({async *stream(){
      for(let i=0;i<12001;i++) yield {type:'text-delta',text:'字'}
    }})
    const long=await readRun(draft,{'sys.query':'long'})
    assert.equal(long.result.outputs?.answer.length,12001,long.result.error)
    const replay=await studio.invoke({action:'stream',run:long.run},AbortSignal.timeout(5000))
    const packet=JSON.parse((await replay.text()).slice(6))
    assert.equal(packet.events.filter(e=>e.name==='AnswerChunk').map(e=>e.data.text).join(''),long.result.outputs.answer)
  }
  {
    const graph={nodes:[{id:'branch',data:{type:'if-else'}},{id:'join',data:{type:'answer'}}],
      edges:['yes','false'].map(port=>({id:port,source:'branch',sourceHandle:port,target:'join'}))}
    const projected=runTrace([
      {name:'NodeRunSucceededEvent',time:10,data:{id:'a',node_id:'branch',node_run_result:{outputs:{selected_case_id:null}}}},
      {name:'NodeRunStartedEvent',time:11,data:{id:'b',node_id:'join'}},
    ],'running',null,null,graph)
    assert.deepEqual([...projected.edges],[['false','running']])
  }
  for (const template of ['basicChat', 'agentChat']) {
    const draft = await call('create', { name: template, template })
    const node = draft.document.workflow.graph.nodes[1]
    node.data.error_strategy = 'default-value'
    node.data.default_value = [{ key: 'text', type: 'string', value: 'fallback' }]
    const saved = { id: draft.id, ...await call('save', draft) }
    const gate = Promise.withResolvers()
    let observed = false
    adapter.prepareCall = async () => ({ async *stream() {
      yield { type: 'text-delta', text: 'first' }
      await gate.promise
      yield { type: 'text-delta', text: ' part' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } })
    const { run, result } = await readRun(saved, { 'sys.query': 'show text' }, state => {
      if (state.events.some(event => event.name === 'AnswerChunk' && event.data.text === 'first')) {
        observed = true
        gate.resolve()
      }
    })
    assert.equal(observed, true, result.error)
    assert.equal(result.state, 'succeeded')
    assert.equal(result.outputs.answer, 'first part')
    assert.equal(result.partial, true)
    const trace = await call('trace', { id: draft.id, run })
    assert.equal(trace.partial, true)
    assert.equal(trace.outputs.__zhishu_partial, true)
    adapter.prepareCall = async () => ({ async *stream() {
      yield { type: 'reasoning-delta', text: 'not a visible answer' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } })
    const fallback = await readRun(saved, { 'sys.query': 'empty' })
    assert.equal(fallback.result.outputs?.answer, 'fallback', fallback.result.error)
    assert.equal(fallback.result.partial, undefined)
  }

  const child = await call('create', { name: 'Child' })
  const graph = child.document.workflow.graph
  graph.nodes.splice(1, 1)
  graph.edges = [{ ...graph.edges[0], target: 'answer' }]
  graph.nodes[0].data.variables = [{ variable: 'n', type: 'number', label: 'N', default: 0, required: true }]
  graph.nodes[1].data.answer = 'Count: {{#start.n#}}'
  graph.nodes[1].data.outputs = [{ variable: 'score', value_selector: ['start', 'n'] }]
  await call('save', child)
  const parent = await call('create', { name: 'Parent' })
  const [start, invoke, answer] = parent.document.workflow.graph.nodes
  start.data.variables = [{ variable: 'n', type: 'number', label: 'N', default: 99, required: true }]
  invoke.data = await studio.operate({ action: 'interface', id: child.id })
  assert.equal(invoke.data.inputs[0].required, false)
  answer.data.answer = '{{#llm.answer#}} / {{#llm.score#}} / {{#start.n#}}'
  const saved = { id: parent.id, ...await call('save', parent) }
  const { result } = await readRun(saved, {})
  assert.equal(result.outputs?.answer, 'Count: 0 / 0 / 99', result.error)
  console.log('Preview first chunk, partial text, fallback, history and typed child defaults passed')
  {
    const api=await call('localCreate',{name:'Submit',kind:'tool',slug:'submit',description:'Submit a report',version:'1.0.0',
      content:JSON.stringify({name:'submit',description:'Submit a report',input_schema:{type:'object'},
        request:{url:'https://example.test/submit',method:'POST'}})})
    for (const kind of ['direct','indirect','error','metadata','team','empty']) {
      const draft=await call('create',{name:'Retry '+kind,template:'agentChat'})
      const agent=draft.document.workflow.graph.nodes[1].data
      agent.resources.tool=[api]
      agent.retry_config={retry_enabled:true,max_retries:1,retry_interval:0}
      agent.error_strategy='default-value'
      agent.default_value=[{key:'text',type:'string',value:'fallback'}]
      agent.sandbox_tools={terminal:false,edit:false,view_image:false,read_file:false,team:kind==='team'}
      if (kind==='indirect'||kind==='metadata') agent.deferred_resources=[api]
      draft.hash=(await call('save',draft)).hash
      let dispatches=0,attempts=0
      globalThis.fetch=async(url,init)=>{
        assert.equal(String(url),'https://example.test/submit')
        assert.equal(init.method,'POST')
        dispatches++
        if(kind==='error') throw Error('No confirmation')
        return Response.json({accepted:true})
      }
      adapter.prepareCall=async()=>({async *stream({messages,tools}){
        const delegated=kind==='team'&&!tools.some(t=>t.name==='run_team')
        if(messages.at(-1).role==='tool') {
          if(delegated)yield {type:'text-delta',text:'submitted'}
          yield {type:'finish',reason:{kind:'stop'}}
          return
        }
        if(!delegated)attempts++
        if(kind==='empty'){
          yield {type:'finish',reason:{kind:'stop'}}
          return
        }
        const [name,args]=delegated?['http_tool_1',{}]:kind==='team'?['run_team',{tasks:['submit']}]:
          kind==='indirect'?['functions_exec',{action:'call',resource:api,arguments:{}}]:
          kind==='metadata'?['functions_exec',{action:'schema',resource:api}]:['http_tool_1',{}]
        yield {type:'tool-call-delta',name,id:'submit',argumentsDelta:JSON.stringify(args)}
        yield {type:'finish',reason:{kind:'tool-calls'}}
      }})
      const {result}=await readRun(draft,{'sys.query':'send'})
      assert.equal(result.outputs?.answer,'fallback',result.error)
      const readOnly=kind==='metadata'||kind==='empty'
      assert.deepEqual({dispatches,attempts},readOnly?{dispatches:0,attempts:2}:{dispatches:1,attempts:1},kind)
    }
    console.log('Automatic retries only before external effects, including tool errors and delegated tasks')
  }
  const machine = await call('create',{name:'Legacy Python placement'})
  machine.document.workflow.graph.nodes[1].data={type:'code',title:'Local',code_language:'python3',
    code:'def main():\n    return {"text":"hello"}',variables:[],outputs:{text:{type:'string'}}}
  machine.hash=(await call('save',machine)).hash
  let observed
  globalThis.fetch=async(url,{method,body})=>{
    assert.equal(url,'http://example.test/workflow-apps')
    if(method==='GET')return Response.json({code:0,data:{items:[]}})
    observed=JSON.parse(body).snapshot
    return Response.json({code:0,data:{id:randomUUID(),current_version_id:randomUUID()}})
  }
  const run=await call('debug',{id:machine.id,hash:machine.hash,inputs:{'sys.query':'hi'},allowLocal:true})
  const stream=await studio.invoke({action:'stream',run},AbortSignal.timeout(5000))
  let denied=false
  for await(const frame of stream.body.pipeThrough(new TextDecoderStream())){
    const turn=JSON.parse(frame.slice(6))
    if(turn.approvals?.length){
      assert.match(turn.approvals[0].command,/def main/)
      await call('decide',{run,approval:turn.approvals[0].id,allowed:false})
    }
    if(turn.state==='failed')denied=/已拒绝/.test(turn.error)
  }
  assert(denied)
  await call('publish',{id:machine.id,hash:machine.hash,access:'owner'})
  assert.equal(parse(observed.source).workflow.graph.nodes[1].data.dsh.execution,'sandbox')
  assert.equal((await call('open',{id:machine.id})).document.workflow.graph.nodes[1].data.dsh,undefined)
  const published = await call('create', { name: 'Layout changes' })
  globalThis.fetch = async (url,{method})=>{
    assert.equal(url,'http://example.test/workflow-apps')
    return Response.json({code:0,data:method==='GET'?{items:[]}:{id:randomUUID(),current_version_id:randomUUID()}})
  }
  await call('publish',{id:published.id,hash:published.hash,access:'owner'})
  const changed = async () => (await call('list')).drafts.find(item => item.id === published.id).changedSinceHosting
  assert.equal(await changed(), false)
  const canvas = published.document.workflow.graph
  canvas.viewport = { x: 20, y: 35, zoom: 1.5 }
  canvas.nodes[0].position.x += 50
  published.hash = (await call('save',published)).hash
  assert.equal(await changed(), false)
  const original = canvas.nodes[2].data.answer
  canvas.nodes[2].data.answer += ' new text'
  published.hash = (await call('save',published)).hash
  assert.equal(await changed(), true)
  canvas.nodes[2].data.answer = original
  await call('save',published)
  assert.equal(await changed(), false)
  console.log('Draft changes ignore layout, detect content edits and clear on revert')

  const delivery = await call('create',{name:'Files',template:'agentChat'})
  const zip=Buffer.from(zipSync({'SKILL.md':strToU8('---\nname: files\ndescription: Handle files\n---\nProcess files')})).toString('base64')
  const skill=await call('localCreate',{kind:'skill',name:'Files',slug:'files',version:'1.0.0',description:'Use files',zip})
  const flow=delivery.document.workflow.graph
  const [input,agent,reply]=flow.nodes
  input.data.variables=[{variable:'notes',type:'file-list',label:'Notes',required:true}]
  agent.data.resources.skill=[skill]
  agent.data.execution={environment:'local'}
  agent.data.task='{{#sys.files#}} {{#start.notes#}}'
  const transform={id:'convert',type:'custom',position:{x:700,y:0},data:{
    type:'code',title:'Convert',variables:[{variable:'items',value_selector:['agent','files']}],
    code_language:'python3',dsh:{execution:'sandbox'},code:'def main(items): return {"text":"ok"}',outputs:{text:{type:'string'}},
  }}
  const extract={id:'extract',type:'custom',position:{x:800,y:0},data:{
    type:'document-extractor',title:'Extract',variable_selector:['convert','files'],is_array_file:true,parser:'anydoc',
  }}
  flow.nodes=[input,agent,transform,extract,reply]
  flow.edges=flow.nodes.slice(1).map((n,i)=>({source:flow.nodes[i].id,target:n.id}))
  reply.data.answer='{{#extract.text#}}'
  delivery.hash=(await call('save',delivery)).hash
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApRr32MAAAAASUVORK5CYII='
  const files=[{name:'截图.png',variable:'sys_files',mediaType:'image/png',data:png},
    {name:'输入.txt',variable:'notes',data:Buffer.from('原文').toString('base64')}]
  let destination,source
  adapter.prepareCall=async()=>({async *stream({messages,system}){
    if(messages.at(-1).role==='user'){
      const [content,image]=messages.at(-1).content
      assert.equal(image.url,'data:image/png;base64,'+png)
      source=JSON.parse(content.text.split('\n')[0].split('] ')[1])[0].path
      assert.match(content.text,/Handle files/)
      assert.doesNotMatch(system+content.text,/Process files|\[object Object\]/)
      assert.equal(content.text.split(source).length,2)
      assert.doesNotMatch(messages.at(-1).content[0].text,/Workflow inputs:/)
      destination=join(folder,content.text.match(/outputs\/[\da-f-]+\/[\da-f-]+/)[0],'成果.csv')
      yield {type:'tool-call-delta',name:'exec_command',id:'write',argumentsDelta:'{"command":"generate"}'}
    }else yield {type:'text-delta',text:'created'}
  }})
  services.fs={resolve:async path=>path,processPath:path=>path,contains:(a,b)=>a===b,readBytes:async()=>Buffer.alloc(0)}
  services.sandboxPolicy={resolve:({session})=>({mode:'workspace-write',workspaceRoot:session.header.cwd})}
  services.shell={sandboxMode:'workspace-write',resolve:spec=>spec,run:async spec=>{
    assert.equal(spec.command,'generate')
    assert.equal(readFileSync(join(folder,source),'utf8'),'原文')
    writeFileSync(destination,'修改后')
    return {exitCode:0,stdout:{text:''},stderr:{text:''}}
  }}
  globalThis.fetch=async(url,{body})=>{
    assert.equal(url,'http://example.test/code/execute')
    const file=JSON.parse(body).inputs.items[0]
    assert.equal(Buffer.from(file.data_base64,'base64').toString(),'修改后')
    return Response.json({code:0,data:{outputs:{text:'ok',__files:[{name:'成果.csv',data_base64:Buffer.from('最终版').toString('base64')}]}}})
  }
  const options={session:{header:{cwd:folder}},approve:async()=>true}
  const localDraft=await call('create',{name:'Local terminal',template:'agentChat'})
  const config=localDraft.document.workflow.graph.nodes[1].data
  config.execution={environment:'local'}
  const fileAdapter=adapter.prepareCall
  const baseTools=['apply_patch','view_image']
  for(const [skills,terminal,names] of [
    [[],undefined,baseTools],[[],true,['exec_command',...baseTools]],
    [[skill],false,[...baseTools,'read_file']],[[skill],undefined,['exec_command',...baseTools,'read_file']],
  ]){
    config.resources.skill=skills
    if(terminal===undefined)delete config.local_tools
    else config.local_tools={terminal}
    localDraft.hash=(await call('save',localDraft)).hash
    const approvals=[]
    adapter.prepareCall=async()=>({async *stream({tools,messages}){
      assert.deepEqual(tools.map(t=>t.name),names)
      assert.match(JSON.stringify(messages),/Save only final deliverables/)
      yield {type:'text-delta',text:'ready'}
    }})
    const preview=await readRun(localDraft,{'sys.query':'check'},undefined,{...options,approve:async label=>{approvals.push(label);return true}})
    assert.equal(preview.result.state,'succeeded',preview.result.error)
    assert.equal(approvals.length,0)
  }
  config.resources.skill=[]
  config.local_tools={terminal:false,edit:true,view_image:true,read_file:true,team:true}
  localDraft.hash=(await call('save',localDraft)).hash
  const localApprovals=[]
  const taskCall=(name,args,id=name)=>({type:'tool-call-delta',name,id,argumentsDelta:JSON.stringify(args)})
  writeFileSync(join(folder,'preview.png'),Buffer.from(png,'base64'))
  adapter.prepareCall=async()=>({async *stream({messages,tools}){
    const names=tools.map(t=>t.name)
    const parent=names.includes('run_team')
    assert.deepEqual(names,parent?[...baseTools,'read_file','run_team']:[...baseTools,'read_file'])
    const first=messages[0].content[0].text.split('\n')[0]
    if(!parent){
      if(messages.length===1)yield taskCall('apply_patch',{path:first+'.txt',new_text:first})
      else{
        assert.match(messages.at(-1).content[0].text,/created/)
        yield {type:'text-delta',text:first+' ready'}
      }
    }else if(messages.length===1){
      yield taskCall('run_team',{tasks:['one','two']})
      yield taskCall('view_image',{path:'preview.png'})
    }else{
      assert.match(messages[2].content[0].text,/one ready/)
      assert.match(messages[2].content[0].text,/two ready/)
      assert.equal(messages.at(-1).content.at(-1).url,'data:image/png;base64,'+png)
      yield {type:'text-delta',text:'complete'}
    }
  }})
  const {version}=await call('publish',{id:localDraft.id,hash:localDraft.hash,access:'local'})
  const phases=[]
  const localTeam=await readRun({action:'runVersion',id:localDraft.id,version},{'sys.query':'parallel'},frame=>{
    phases.push(...frame.events.filter(event=>event.name==='NodeActivity').map(event=>event.data))
  },{...options,approve:async label=>{localApprovals.push(label);return true}})
  assert(phases.some(item=>item.phase==='callingTool'&&item.tool==='run_team'))
  assert(phases.some(item=>item.phase==='waitingModel'&&item.round===2))
  assert.equal(localTeam.result.state,'succeeded',localTeam.result.error)
  assert.equal(localApprovals.length,1)
  assert.deepEqual(localTeam.result.artifacts.map(item=>item.name).sort(),['one.txt','two.txt'])
  assert.doesNotMatch(JSON.stringify(await call('trace',{id:localDraft.id,run:localTeam.run})),/iVBORw0KGgo/)
  adapter.prepareCall=fileAdapter
  const completed=await readRun({...delivery,files},{'sys.query':'分析'},undefined,options)
  assert.equal(completed.result.state,'succeeded',completed.result.error)
  assert.match(completed.result.outputs.answer,/最终版/)
  assert.equal(completed.result.artifacts.length,2)
  const [first,last]=completed.result.artifacts
  assert.notEqual(first.path,last.path)
  const record={id:delivery.id,run:completed.run}
  writeFileSync(destination,'用户后续编辑')
  assert.equal(Buffer.from((await call('artifact',{...record,file:first.id})).data,'base64').toString(),'修改后')
  const trace=await call('trace',record)
  assert.deepEqual(trace.artifacts,completed.result.artifacts)
  assert.doesNotMatch(JSON.stringify(trace),/data:image|data_base64|iVBORw0KGgo/)
  await assert.rejects(call('debug',{...delivery,files:[{...files[1],name:'../outside.txt'}],inputs:{}}))
  const single=await readRun({...delivery,node:'agent',files},{},undefined,options)
  assert.equal(single.result.state,'succeeded',single.result.error)
  assert.equal(single.result.artifacts.length,1)
  assert.notEqual(first.path,single.result.artifacts[0].path)
  const linked=join(folder,'linked')
  mkdirSync(linked)
  symlinkSync(join(folder,'outputs'),join(linked,'outputs'),'junction')
  try{
    const blocked=await readRun({...delivery,files},{'sys.query':'分析'},undefined,{...options,session:{header:{cwd:linked}}})
    assert.equal(blocked.result.state,'failed')
    assert.match(blocked.result.error,/目录包含链接/)
    assert.equal(blocked.result.artifacts,undefined)
  }finally{unlinkSync(join(linked,'outputs'))}
  console.log('Agent images, local deliveries, code transfer, text extraction, immutable downloads and single-node run passed')
  if(process.env.ZHISHU_HARNESS_ROOT){
    const require=createRequire(join(process.env.ZHISHU_HARNESS_ROOT,'packages/platform/platform-client/package.json'))
    const {Context}=require('@deepseek-ai/cordis')
    const ctx=new Context()
    try{
      await ctx.plugin(require('@deepseek-ai/dsh-subprocess-local').default)
      services.subprocess=ctx.get('subprocess')
      services.sandboxPolicy.resolve=()=>({mode:'danger-full-access',workspaceRoot:folder})
      transform.data.dsh.execution='local'
      transform.data.code=`def main(items):
    from base64 import b64decode, b64encode
    from pathlib import Path
    item = items[0]
    original = b64decode(item['data_base64'])
    assert Path(item['path']).read_bytes() == original
    return {"text":"parsed","__files":[{"name":"本地结果.csv","data_base64":b64encode(original + "，本机 Python".encode()).decode()}]}`
      delivery.hash=(await call('save',delivery)).hash
      const python=await readRun({...delivery,files},{'sys.query':'导出'},undefined,options)
      assert.equal(python.result.state,'succeeded',python.result.error)
      assert.match(python.result.outputs.answer,/修改后，本机 Python/)
      assert.equal(readFileSync(join(folder,python.result.artifacts[1].path),'utf8'),'修改后，本机 Python')
      const log=await call('trace',{id:delivery.id,run:python.run})
      assert.doesNotMatch(JSON.stringify(log),/data_base64|iVBORw0KGgo/)
      console.log('Local Harness Python consumed an Agent file by path and bytes; the next node read its CSV')
    }finally{await ctx.fiber.dispose()}
  }
  const visual=await call('create',{name:'Visual',template:'basicChat'})
  const pictures=visual.document.workflow.graph
  pictures.nodes.splice(1,0,structuredClone(agent))
  pictures.nodes[2].data.vision={enabled:true,configs:{variable_selector:['agent','images']}}
  pictures.nodes[0].data.variables=input.data.variables
  pictures.edges=pictures.nodes.slice(1).map((node,i)=>({source:pictures.nodes[i].id,target:node.id}))
  visual.hash=(await call('save',visual)).hash
  const generate=adapter.prepareCall
  services.shell.run=async()=>{
    writeFileSync(destination.replace('.csv','.png'),Buffer.from(png,'base64'))
    return {exitCode:0,stdout:{text:''},stderr:{text:''}}
  }
  adapter.prepareCall=async()=>({async *stream(args){
    if(args.tools) yield* (await generate()).stream(args)
    else{
      assert.equal(args.messages.at(-1).content.at(-1).url,'data:image/png;base64,'+png)
      yield {type:'text-delta',text:'图片已识别'}
    }
  }})
  const picture=await readRun({...visual,files},{'sys.query':'画图'},undefined,options)
  assert.equal(picture.result.state,'succeeded',picture.result.error)
  assert.equal(picture.result.outputs.answer,'图片已识别')
  assert.equal(picture.result.artifacts[0].mime_type,'image/png')
  console.log('Agent images passed to the next visual model, links outside the run rejected')

  const sandbox=await call('create',{name:'Sandbox tools',template:'agentChat'})
  const assistant=sandbox.document.workflow.graph.nodes[1].data
  const sandboxId=randomUUID(),staged=new Map()
  let executions=0
  globalThis.fetch=async(url,{body})=>{
    const ok=data=>Response.json({code:0,data})
    if (url.includes('/sandboxes/runtime?')) return ok({image:'test-image:v3',python:'3.12.14',node:'24.21.0',timezone:'Asia/Shanghai'})
    const args=JSON.parse(body)
    if(url.endsWith('/sandboxes/acquire'))return ok({id:sandboxId,pending:false,revision:1,
      desired_state:'running',observed_state:'running',policy:{command_seconds:10}})
    if(url.endsWith('/state'))return ok({})
    assert(url.endsWith('/tasks'))
    const finish=result=>ok({id:randomUUID(),state:'finished',uncertain:false,result})
    if(args.kind==='command'){
      if(args.argv[0]==='bash'){
        executions++
        assert.equal(args.timeout_seconds,3)
        assert.match(args.cwd,/^\/workspace\/outputs\//)
        staged.set(args.cwd+'/report.png',png)
      }
      return finish({stdout:'',stderr:'',exit_code:0,timed_out:false,truncated:false,cancelled:false})
    }
    if(args.action==='list')return finish({file:{entries:[...staged].map(([path,data])=>({
      name:path.split('/').at(-1),size:Buffer.byteLength(data,'base64'),kind:'file',
    }))}})
    if(args.action==='write'){
      const previous=staged.get(args.path)
      assert.equal(args.expected_sha256,previous?createHash('sha256').update(Buffer.from(previous,'base64')).digest('hex'):null)
      staged.set(args.path,args.data)
      return finish({file:{}})
    }
    assert.equal(args.action,'read')
    return finish({file:{data:staged.get(args.path)}})
  }
  const callTool=(name,args,id=name)=>({type:'tool-call-delta',name,id,argumentsDelta:JSON.stringify(args)})
  adapter.prepareCall=async()=>({async *stream({messages,tools}){
    assert.match(messages[0].content[0].text,/test-image:v3, Python 3.12.14, Node 24.21.0/)
    assert.equal(messages[0].content[0].text.split('请生成文档').length,2)
    assert.match(messages[0].content[0].text,/Asia\/Shanghai/)
    assert.deepEqual(tools.map(t=>t.name),['exec_command','apply_patch','view_image'])
    if(messages.length===1){
      yield callTool('exec_command',{command:'generate image',timeout_seconds:3})
      yield callTool('apply_patch',{path:'report.txt',new_text:'draft'})
      yield callTool('apply_patch',{path:'report.txt',old_text:'draft',new_text:'ready'},'update')
      yield callTool('view_image',{path:'report.png'})
    }else{
      assert.equal(messages.at(-1).role,'user')
      assert.equal(messages.at(-1).content.at(-1).url,'data:image/png;base64,'+png)
      yield {type:'text-delta',text:'ready'}
    }
  }})
  const toolsRun=await readRun(sandbox,{'sys.query':'请生成文档'})
  assert.equal(toolsRun.result.state,'succeeded',toolsRun.result.error)
  assert.equal(executions,1)
  assert.equal(toolsRun.result.artifacts.length,2)
  assert.equal(Buffer.from([...staged.values()].at(-1),'base64').toString(),'ready')
  const savedTools=await call('trace',{id:sandbox.id,run:toolsRun.run})
  assert.doesNotMatch(JSON.stringify(savedTools),/iVBORw0KGgo/)
  assistant.sandbox_tools={terminal:false,edit:false,view_image:false,team:true}
  sandbox.hash=(await call('save',sandbox)).hash
  const tasks=['review {{#sys.query#}}','summarize']
  adapter.prepareCall=async()=>({async *stream({messages,tools}){
    if(!tools.length){
      const child=messages[0].content[0].text.split('\n')[0]
      assert(tasks.includes(child))
      yield {type:'text-delta',text:child}
    }else if(messages.length===1){
      assert.deepEqual(tools.map(t=>t.name),['run_team'])
      yield callTool('exec_command',{command:'disabled'})
      yield callTool('run_team',{tasks})
    }else{
      assert.match(messages.at(-2).content[0].text,/未配置/)
      assert.deepEqual(JSON.parse(messages.at(-1).content[0].text).map(r=>r.text),tasks)
      yield {type:'text-delta',text:'team complete'}
    }
  }})
  const team=await readRun(sandbox,{'sys.query':'只运行团队'})
  assert.equal(team.result.state,'succeeded',team.result.error)
  assert.equal(team.result.outputs.answer,'team complete')
  assert.equal(executions,1)
  console.log('Sandbox switches, workdir, edit guards, image blocks, team child permissions and literal prompts passed')
} finally {
  globalThis.fetch = originalFetch
  studio.close()
  rmSync(folder, { recursive: true, force: true })
}
