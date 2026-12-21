import { answerBody, answerMemory, citationRule, knowledgeFields } from './workflow-citation-text.ts'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { workflowGraph, workflowNodeGraph } from './workflow-graph.ts'
import { workflowEngineSource, readWorkflowDsl, normalizeWorkflowDocument } from './workflow-dsl.ts'
import { bindHttp, httpNode } from './http.js'
import { platformWorkflowSource } from './workflow-publication.ts'
import { runNativeGraph } from './workflow-native-engine.ts'
import { WorkflowNodeFailure } from './workflow-failure.ts'
import { searchKnowledge } from './workflow-knowledge.ts'
import { previewEvidence } from './evidence.js'
import { agentNodeSchema } from './workflow-agent.ts'
import { createDeferredTools, deferredWorkflowParameters, isAgentReadOnly } from './workflow-deferred-tools.ts'
import { withMcp } from './mcp.js'
import { runLocalCode } from './local-code.js'
import { agentGuidance, agentTask, agentEnvironment } from './workflow-agent-prompt.ts'
import { localAgentTools, localRuntimeInfo, skillInfo } from './local-workspace.js'
import { workflowCodeEnvironment } from './workflow-node-registry.ts'
import { previewWorkspace } from './workspace.js'
import { previewFiles, fileLimit } from './preview-files.js'
import { sandboxTeamTool, runSandboxTeam } from './workflow-sandbox-team.ts'
import { resolveLocalTools, sandboxToolDefinitions, sandboxToolEnabled } from './workflow-sandbox-tools.ts'
import { workflowCodeFileInputs, withWorkflowCodeFiles } from './workflow-files.ts'
import { SandboxUncertainError } from './sandbox-transport.ts'

const outputBytes = 2 * 1024 * 1024
async function* modelStream(prepared, options, activity) {
  let phase = 'waitingModel'
  activity?.({phase,model:options.model})
  try {
    for await (const item of prepared.stream({...options,workflow:true})) {
      const next = item.type === 'reasoning-delta' ? 'thinkingModel' : item.type === 'text-delta' ? 'writingModel' : null
      if (next && next !== phase) {
        phase = next
        activity?.({phase})
      }
      if (item.type === 'usage') activity?.({phase:'modelUsage',tokens:item.usage.outputTokens})
      yield item
    }
  } catch (error) {
    options.signal.throwIfAborted()
    throw new WorkflowNodeFailure(String(error.message).slice(0,500), false)
  }
}

function checkReply(text, finish, hasCalls, { structured = false, retryable = true } = {}) {
  if (finish === 'max-tokens') {
    if (structured || hasCalls || !text.trim()) throw new WorkflowNodeFailure('模型输出达到上限，未生成可用结果', retryable)
    return true
  }
  if (finish && !['stop', 'tool-calls'].includes(finish)) throw new WorkflowNodeFailure('模型响应中断', false)
  if (!hasCalls && (!text.trim() || finish === 'tool-calls')) throw new WorkflowNodeFailure('模型没有返回正文', retryable)
  return false
}

async function model(grant, payload, signal, chunk, delivery, activity) {
  if (payload.model.provider !== 'platform') throw new Error('请选择智枢平台模型')
  const prepared = await grant.adapter.prepareCall('zhishu', payload.model.name, signal)
  const messages = payload.messages.map(({ role, content }) => {
    if (typeof content === 'string') return { role, content: [{ type:'text', text:content }] }
    const parts = content.map(part => {
      if (part.type === 'text') return {type:'text', text:part.data}
      const [image] = delivery.images({path:part.url.replace(/^dsh-file:/,'')})
      if (!image) throw new Error('图片附件不可用，请重新选择')
      return image
    })
    if (parts.some(p=>p.type==='workflow-image') && !grant.catalog.find(row=>row.id===payload.model.name)?.input?.includes('image')) {
      throw new Error('当前模型不支持图片，请选择视觉模型或移除图片')
    }
    return { role,content:parts }
  })
  if (payload.json_schema) {
    const instruction = 'Respond with only a JSON object, without code fences, that matches this JSON Schema:\n' + JSON.stringify(payload.json_schema)
    const system = messages.find(item => item.role === 'system')
    if (system) system.content.push({type:'text', text:instruction})
    else messages.unshift({role:'system',content:[{type:'text',text:instruction}]})
  }
  const parameters = payload.parameters ?? {}
  const stream = modelStream(prepared, { model: payload.model.name, messages, signal, temperature: parameters.temperature,
    maxTokens: parameters.max_tokens, reasoningEffort: parameters.reasoning_effort, stop: payload.stop?.length ? payload.stop : undefined },activity)
  let text = '', usage = {}, finish, thinking = false, bytes = 0
  for await (const item of stream) {
    if (item.type === 'text-delta' || item.type === 'reasoning-delta') {
      bytes += Buffer.byteLength(item.text)
      if (bytes > outputBytes) throw new Error('模型输出过长')
      const next = item.type === 'reasoning-delta'
      if (thinking !== next) chunk?.(next ? '<think>\n' : '\n</think>\n')
      thinking = next
      if (!thinking) text += item.text
      chunk?.(item.text)
    }
    if (item.type === 'usage') usage = item.usage
    if (item.type === 'finish') finish = item.reason.kind
  }
  if (thinking) chunk?.('\n</think>\n')
  checkReply(text, finish, false, {structured:!!payload.json_schema})
  return { usage, finish_reason: finish ?? 'stop' }
}

async function previewAgent(node, inputs, grant, request, resource, abort, chunk, workspace, nested, history, trace, refs, localTools, delivery, activity) {
  const { tool, mcp, workflow } = node.resources
  if (node.model.provider !== 'platform') throw new Error('请选择智枢平台模型')
  const deadline = AbortSignal.timeout(node.timeout_seconds * 1000)
  const signal = AbortSignal.any([abort, deadline])
  activity({phase:'prepareAgent',environment:node.execution.environment,timeout:node.timeout_seconds})
  const deferred = new Set(node.deferred_resources)
  return withMcp(mcp, resource, grant, request, signal, async (available, indirect) => {
    function register(key, record, target) {
      if (deferred.has(key)) {
        indirect.push({id:key,name:record.name,kind:record.kind,
          description:record.resource?.description?.trim() || target.description,
          list:async()=>[target.definition],
          call:(_,args)=>target.call(args)})
      } else available.set(target.definition.name,target)
    }
    for (const [i,key] of tool.entries()) {
      const record = resource(key)
      register(key,record,bindHttp(record, 'http_tool_' + (i + 1), signal, outputBytes))
    }
    for (const [i,key] of workflow.entries()) {
      const record = resource(key)
      if (record.kind !== 'workflow') throw new Error('请选择已安装的子工作流')
      const doc = normalizeWorkflowDocument(readWorkflowDsl(record.content).raw)
      const fields = doc.workflow.graph.nodes.find(n=>n.data.type==='start')?.data.variables
      register(key,record,{
        label:record.name,description:doc.app.description,
        definition:{ name:'workflow_' + (i+1), description:record.name + ': ' + (doc.app.description ?? ''),
          parameters:deferredWorkflowParameters(fields,doc.app.mode==='advanced-chat') },
        call:async args=>({ structuredContent:await nested(key, doc, args, signal) }),
      })
    }
    if (indirect.length) {
      const router = createDeferredTools(indirect)
      available.set(router.definition.name, {definition:router.definition,directory:router.directory,label:router.definition.name,call:async args=>{
        const result = await router.call(args,signal)
        return args.action === 'call' ? result : {structuredContent:result}
      }})
    }
    const local=node.execution.environment==='local'
    const tools=local ? resolveLocalTools(node.local_tools,node.resources.skill.length) : node.sandbox_tools
    let skills=[],directory,runtime
    const visual=grant.catalog.find(row=>row.id===node.model.name)?.input?.includes('image')
    const useCommands=!visual && delivery.hasImages(inputs)
    if (useCommands && !tools.terminal) {
      throw new Error('当前模型不支持图片，请选择视觉模型或启用命令处理图片')
    }
    const usesWorkspace=sandboxToolDefinitions.some(tool=>sandboxToolEnabled(tools,tool.name) && (visual || tool.name!=='view_image'))
    if (local && usesWorkspace) {
      const selected=await localTools(node,available,signal,trace,tools,delivery,inputs,visual)
      skills=selected.skills
      runtime=localRuntimeInfo()
      directory=selected.directory
    } else if (!local && usesWorkspace) {
      skills=node.resources.skill.map(key=>{
        const item=resource(key)
        if (item.kind!=='skill') throw new Error('请选择已安装的技能')
        return skillInfo(item,'/workspace/skills/'+node.skill_assets[key].id)
      })
      directory=await delivery.agent(inputs,null,workspace,signal)
      workspace.bind(node,available,signal,directory,visual)
      runtime=await workspace.runtime(signal)
    }
    const pictures=visual?delivery.images(inputs):[]
    const writable=tools.terminal || tools.edit
    const environment=agentEnvironment({
      remote:!local,runtime,skills,hasFiles:delivery.hasFiles(inputs),imageFilesOnly:useCommands,
      approval:local,commands:available.has('exec_command'),reader:available.has('read_file'),
      cwd:directory?.cwd,delivery:writable?directory?.output:undefined,scratch:writable?directory?.scratch:undefined,
      readOnly:directory?.readOnly,
    })
    if (tools.team) {
      const childTools=new Map(available)
      trace.subtasks=[]
      const run=async(task,lifetime)=>{
        const childTrace={}
        trace.subtasks.push(childTrace)
        const answer=await agentLoop(node,inputs,grant,request,lifetime,undefined,childTools,
          [],childTrace,refs,environment,pictures,task)
        return answer.text
      }
      available.set(sandboxTeamTool.name,{definition:sandboxTeamTool,label:sandboxTeamTool.name,
        call:async args=>({structuredContent:await runSandboxTeam(args,signal,run)})})
    }
    const result=await agentLoop(node, inputs, grant, request, signal, chunk, available, history,trace,refs,environment,pictures,undefined,activity)
    const files=directory ? await directory.collect() : []
    return {...result,files,images:files.filter(file=>file.mediaType.startsWith('image/'))}
  }, deferred).catch(error=>{
    if (deadline.aborted && signal.reason===deadline.reason)
      throw new WorkflowNodeFailure('Agent 节点超时（'+node.timeout_seconds+' 秒）',false)
    throw error
  })
}

async function agentLoop(node, inputs, grant, request, signal, chunk, available, history,trace,refs,environment,pictures,task,activity) {
  const { knowledge = [] } = node.resources
  const prompt=agentTask(task===undefined?node:{...node,task}, inputs, task!==undefined)
  const tools = [...available.values()].map(tool => tool.definition)
  if (knowledge.length) tools.push({ name: 'knowledge_search', description: 'Search the selected knowledge bases.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } })
  const system = [agentGuidance, prompt.system, available.get('functions_exec')?.directory, knowledge.length && refs ? citationRule : ''].filter(Boolean).join('\n\n')
  const messages = [{ role: 'user', content: [{ type: 'text', text: prompt.text + '\n\n' + environment },...pictures] }]
  let imageSize=pictures.reduce((sum,image)=>sum+image.url.length,0)
  const loggedMessages = () => imageSize ? messages.map(message=>({...message,
    content:message.content.map(block=>block.type==='workflow-image'?{type:block.type}:block)})) : messages
  if (node.context.turns) messages.unshift(...history.slice(-node.context.turns).flatMap(turn=>[
    {role:'user',content:[{type:'text',text:turn.query}]},
    {role:'assistant',content:[{type:'text',text:answerMemory(turn.answer, knowledge.length > 0)}]},
  ]))
  const params=node.model.completion_params ?? {}
  const prepared = await grant.adapter.prepareCall('zhishu', node.model.name, signal)
  const steps = []
  trace.system=system
  trace.tools=tools
  trace.rounds=[]
  let retryable=true
  for (let step = 0; step < node.max_steps; step++) {
    signal.throwIfAborted()
    let text = '', reasoning = ''
    const calls = []
    const round={started:Date.now(),messageCount:messages.length,calls:[]}
    const report = data=>activity?.({round:step+1,limit:node.max_steps,...data})
    trace.messages=loggedMessages()
    trace.rounds.push(round)
    try {
    for await (const item of modelStream(prepared, { model: node.model.name, system, messages, tools, signal,
      temperature:params.temperature, maxTokens:params.max_tokens, reasoningEffort:params.reasoning_effort },report)) {
      if (item.type === 'text-delta') { text += item.text; chunk?.(item.text) }
      if (item.type === 'reasoning-delta') reasoning += item.text
      if (item.type === 'usage') round.usage=item.usage
      if (item.type === 'finish') round.finish_reason=item.reason.kind
      if (item.type === 'tool-call-delta') calls.push({ type: 'tool-call', name: item.name, id: item.id, arguments: item.argumentsDelta })
      if (text.length + reasoning.length > outputBytes || calls.length > 16) throw new Error('Agent 输出过长')
    }
    } finally {
      round.elapsed=Date.now()-round.started
      round.text=text
    }
    const reply = refs?.size ? answerBody(text) : text
    const partial = checkReply(reply, round.finish_reason, !!calls.length, {retryable})
    if (!calls.length) return { text:reply, steps, ...(partial ? {__zhishu_partial:true} : {}) }
    messages.push({ role:'assistant', content: [...(reasoning ? [{type:'reasoning', text:reasoning}] : []),
      { type:'text', text }, ...calls] })
    const views=[]
    for (const call of calls) {
      let result
      const invoked={id:call.id,name:call.name,arguments:call.arguments,started:Date.now()}
      round.calls.push(invoked)
      const tool=available.get(call.name)?.label || call.name
      report({phase:'callingTool',tool})
      try {
        const args = z.record(z.string(), z.json()).parse(JSON.parse(call.arguments))
        const target = available.get(call.name)
        if (target) {
          signal.throwIfAborted()
          if (!isAgentReadOnly(call.name,args)) retryable=false
          const reply = await target.call(args)
          result = reply.isError ? { error:reply.content } : reply.structuredContent ?? reply.content
          if (call.name==='view_image' && reply.image?.type==='workflow-image') {
            if (imageSize+reply.image.url.length>Math.ceil(fileLimit/3)*4+4096) throw Error('图片总大小超过 100 MiB')
            imageSize+=reply.image.url.length
            views.push({type:'text',text:'view_image: '+result.path},reply.image)
          }
          if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) throw new Error('工具结果过长')
        } else if (knowledge.length && call.name === 'knowledge_search') {
          const { query } = z.strictObject({ query: z.string().trim().min(1).max(2000) }).parse(args)
          result = await searchKnowledge({ query, dataset_ids: knowledge, source: 'agent' }, request, outputBytes, signal)
        } else throw new Error('Agent 请求了未配置的工具')
      } catch (error) {
        retryable=false
        invoked.error=String(error.message).slice(0,350)
        invoked.elapsed=Date.now()-invoked.started
        signal.throwIfAborted()
        if (error instanceof SandboxUncertainError) throw error
        result = { error: String(error.message).slice(0, 350) }
      }
      invoked.elapsed=Date.now()-invoked.started
      invoked.result=result
      report({phase:result?.error?'toolError':'toolDone',tool,elapsed:invoked.elapsed})
      const hits = call.name === 'knowledge_search' && Array.isArray(result)
      const knowledgeResult = hits && refs ? knowledgeFields(result,refs) : null
      steps.push({ name: call.name, arguments: call.arguments, result, ...knowledgeResult ? {sources:knowledgeResult.sources} : {} })
      const content = knowledgeResult?.context || JSON.stringify(hits ? result.map(item=>item?.content) : result)
      messages.push({ role:'tool', toolCallId: call.id, content: [{ type:'text', text:content }] })
      if (Buffer.byteLength(JSON.stringify(loggedMessages())) > outputBytes) throw new Error('Agent 上下文过长')
    }
    // OpenAI-compatible endpoints expect every tool response before the next multimodal user message.
    if (views.length) messages.push({role:'user',content:views})
  }
  throw new WorkflowNodeFailure('Agent 达到最大步数', retryable)
}

/** Preview subscribers receive node and reply deltas until the run finishes. */
export async function debugGraph(local, args, grant, request, runs, resource, attachSkills, record, options) {
  const started = Date.now()
  const inputs = z.record(z.string(), z.json()).parse(args.inputs)
  const history = z.array(z.object({query:z.string(),answer:z.string()})).max(100).parse(args.history ?? [])
  const id = randomUUID()
  const pool = z.array(z.object({ selector: z.array(z.string()).min(2), value: z.json() })).parse(args.pool ?? [])
  const delivery = previewFiles(id,local.document.workflow.graph,args.files,inputs,args.node?pool:null)
  const {files,captures} = delivery
  const source = await attachSkills(local.id, platformWorkflowSource(workflowEngineSource(local.document), false), args.node)
  // Local calls are gated when reached, including expanded children and Agent-selected workflows.
  const graph = args.node ? workflowNodeGraph(source, args.node, true) : workflowGraph(source, inputs, true)
  const active = [...runs.values()].filter(entry => entry.result.state === 'running')
  if (active.length >= 4) throw new Error('已有四个预览任务运行中')
  for (const [id, entry] of runs) {
    if (runs.size < 8) break
    if (entry.result.state !== 'running') runs.delete(id)
  }
  const conversation=args.node?id:z.uuid().parse(args.conversation??id)
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(3600000)
  const signal = AbortSignal.any([controller.signal, grant.controller.signal, deadline])
  const events = []
  const citationNumbers = new Map()
  const requests=new Map()
  const values=new Map()
  const result = { state: 'running' }
  const workspace = previewWorkspace(request, id)
  const approvals = new Map()
  const listeners = new Set()
  const notify = delta => { for (const send of listeners) send(delta) }
  const version = local.version ?? local.hash
  const run={ draft:local.id, hash:version, controller, result, events, approvals, listeners,answer:'' }
  runs.set(id,run)
  function approve(label, args, lifetime) {
    lifetime.throwIfAborted()
    const command=label+'\n'+(typeof args==='string'?args:JSON.stringify(args,null,2))
    if(options?.approve)return options.approve(command)
    const key = randomUUID()
    return new Promise((resolve, reject) => {
      const cancel = () => { approvals.delete(key); reject(lifetime.reason) }
      lifetime.addEventListener('abort', cancel, { once:true })
      approvals.set(key, { id:key, command, decide(allowed) {
        lifetime.removeEventListener('abort', cancel)
        approvals.delete(key)
        resolve(allowed)
      } })
      notify()
    })
  }
  let workspaceReady
  const localHost = () => workspaceReady ??= options.workspace(signal)
  async function localTools(node,available,abort,trace,tools,delivery,inputs,visual) {
    const host=await localHost()
    trace.cwd=host.cwd
    const records=node.resources.skill.map(options.localSkill)
    const skills=records.map(row=>skillInfo(row,dirname(row.skillPath)))
    let queue=Promise.resolve()
    function confirm(...args) {
      const result=queue.then(()=>approve(...args))
      queue=result.then(()=>{},()=>{}) // A declined command cannot cancel independent team requests.
      return result
    }
    const directory=await delivery.agent(inputs,host,null,abort,async()=>{
      const reason=tools.terminal ? '允许 Agent 使用本机工作区？每条命令将另行确认。' : '允许 Agent 使用以下本机工具？'
      const enabled=sandboxToolDefinitions.filter(tool=>available.has(tool.name)).map(tool=>tool.name)
      const ok=await confirm(reason,{cwd:host.cwd,tools:enabled,skills:skills.map(row=>row.name)},abort)
      abort.throwIfAborted()
      if(!ok)throw new Error('已拒绝本机工作区访问')
    })
    await localAgentTools({...host,approve:confirm,signal:abort,outputBytes,directory,visual,tools},records,available)
    return {directory,skills}
  }
  let size = 0
  let overflow=false
  const event = (name, data) => {
    const text=name==='AnswerChunk'
    size += Buffer.byteLength(text?data.text:JSON.stringify(data))
    if (size > 8 * 1024 * 1024 || (!text && events.length >= 12000)) {
      overflow=true
      controller.abort()
      throw new Error('运行记录超过限制')
    }
    // Model providers may send a frame per token. Limit the answer by bytes, not packet count.
    if (text) run.answer+=data.text
    else events.push({ name, data, time: Date.now() })
    notify(text?data.text:undefined)
  }
  let children = 0
  function execute(graph, workflow, inputs, chain, signal) {
    const nodes=new Map(graph.nodes.map(n=>[n.id,n.data]))
    const permissions=new Map()
    const root = chain.length === 1
    const nested = async (key, doc, values, lifetime) => {
      lifetime.throwIfAborted()
      if (chain.includes(key)) throw new Error('子工作流存在循环引用')
      if (chain.length >= 5 || ++children > 32) throw new Error('子工作流超过预览限制')
      const yaml = await attachSkills(key, platformWorkflowSource(workflowEngineSource(doc),false))
      lifetime.throwIfAborted()
      return execute(workflowGraph(yaml,values,true), doc.workflow, values, [...chain,key], lifetime)
    }
    return runNativeGraph(graph, {
    observeInput(execution,key,value){
      if(!values.has(execution))values.set(execution,Object.create(null))
      values.get(execution)[key]=value??null
    },
    citationNumbers, inputs, signal, node: root ? args.node : undefined, pool:root ? pool : [], outputBytes, parallelism: 4, iterationItems: 1000,
    event:root ? event : (name,data) => {
      if (name.startsWith('NodeRun')) event(name,{...data,node_id:chain.slice(1).join('/') + '/' + data.node_id})
    },
    system: { query: inputs['sys.query'] ?? '', conversation_id:conversation, workflow_id:chain.at(-1), workflow_run_id: id, user_id: grant.user.id },
    environment: workflow.environment_variables,
    files:root ? files : [],
    conversation: { variables: workflow.conversation_variables, history:root && !args.node ? history : [] },
    async call(nodeId, executionId, service, payload, chunk, childSignal) {
      const activity = data=>event('NodeActivity',{id:executionId,...data})
      const attempts=requests.get(executionId)??[]
      requests.set(executionId,attempts)
      const trace={service,started:Date.now()}
      if(service==='llm')Object.assign(trace,{model:payload.model,parameters:payload.parameters,messages:payload.messages})
      else if(service==='agent')Object.assign(trace,{inputs:payload.inputs,model:nodes.get(nodeId)?.model})
      else if(service==='code')trace.inputs=payload.inputs
      attempts.push(trace)
      try {
      const abort = childSignal ?? signal
      if(service==='document') {
        const texts=[]
        for(const file of payload.files)texts.push(await delivery.text(file.path,payload.parser,request,abort))
        return {texts}
      }
      if (service === 'http') return await httpNode(payload,abort,approve,outputBytes)
      if (service === 'knowledge') {
        trace.inputs=payload
        return { result: await searchKnowledge(payload, request, outputBytes, abort) }
      }
      if (service === 'code') {
        const data=nodes.get(nodeId)
        if (!data || data.type!=='code') throw new Error('找不到代码节点')
        trace.environment=workflowCodeEnvironment(data)
        if (trace.environment==='sandbox') {
          const inputs=workflowCodeFileInputs(payload.inputs,delivery.data)
          const result=await request('/code/execute', 'POST', {...payload,inputs}, abort)
          return await withWorkflowCodeFiles(result.outputs,items=>delivery.code(items,null,abort))
        }
        const host=await localHost()
        trace.cwd=host.cwd
        if(!permissions.has(nodeId)){
          permissions.set(nodeId,approve('在这台电脑上运行 '+payload.language+' · '+(data.title||nodeId),
            '工作目录  '+host.cwd+'\n\n'+payload.code,abort))
        }
        if(!await permissions.get(nodeId))throw new Error('已拒绝本机代码执行')
        abort.throwIfAborted()
        await delivery.stage(payload.inputs,host,null,abort)
        const inputs=workflowCodeFileInputs(payload.inputs,delivery.data)
        const result=await runLocalCode({...host,subprocess:host.ctx.get?.('subprocess'),signal:abort,outputBytes,
          fileBytes:fileLimit},{...payload,inputs})
        trace.logs=result.logs
        return await withWorkflowCodeFiles(result.outputs,items=>delivery.code(items,host,abort))
      }
      if (service === 'llm') return await model(grant, payload, abort, chunk, delivery,activity)
      if (service === 'agent') {
        const data = agentNodeSchema.parse(nodes.get(nodeId))
        return await previewAgent(data, payload.inputs, grant, request, resource, abort, chunk, workspace, nested, root && !args.node ? history : [],trace,
          graph.citationsEnabled === false ? undefined : citationNumbers,localTools,delivery,activity)
      }
      throw new Error('请使用平台运行此节点：' + service)
      } catch(e){trace.error=e.message;if(e.codeLogs)trace.logs=e.codeLogs;throw e}
      finally{trace.elapsed=Date.now()-trace.started}
    },
    })
  }
  let recordedOutputs
  void execute(graph,local.document.workflow,inputs,[local.id],signal).finally(async () => {
    try { await workspace.release() }
    catch { result.warning = '未能确认沙盒释放，请查看平台沙盒状态' }
  }).then(outputs => {
    signal.throwIfAborted()
    Object.assign(result, { state: 'succeeded', outputs })
    recordedOutputs = outputs
    if (outputs.__zhishu_partial === true) result.partial = true
    if (!args.node) result.evidence = previewEvidence(graph, events, outputs.answer,
      local.document.workflow.features?.retriever_resource?.enabled !== false)
    if (result.evidence?.body !== undefined) result.outputs = { ...outputs, answer: result.evidence.body }
  }).catch(error => {
    Object.assign(result, { state: controller.signal.aborted && !overflow ? 'cancelled' : 'failed',
      error: overflow ? '运行记录超过限制' : controller.signal.aborted ? '' : deadline.aborted ? '工作流运行超时（3600 秒）'
        : grant.controller.signal.aborted ? '账号会话已结束' : String(error.message).slice(0, 500) })
  }).finally(() => {
    result.finishedAt=Date.now()
    try {
      if (captures.length) result.artifacts=captures.map(item=>item.file)
      const steps = new Map()
      for (const {name,data,time} of events) {
        if (!name.startsWith('NodeRun') || !data.id) continue
        const start = steps.get(data.id)?.start ?? time
        const attempts=requests.get(data.id)
        steps.set(data.id,{...data,attempts,values:values.get(data.id),title:data.node_title,start,elapsed:(name==='NodeRunStartedEvent'?result.finishedAt:time)-start,
          error:data.error??(name==='NodeRunStartedEvent'?result.error:undefined),
          state:name==='NodeRunSucceededEvent'?'succeeded':name==='NodeRunStartedEvent'?result.state:name==='NodeRunExceptionEvent'?'exception':'failed'})
      }
      const log={id,conversation_id:conversation,created_at:started,finished_at:result.finishedAt,state:result.state,error:result.error,
        inputs,outputs:recordedOutputs,partial:result.partial,steps:[...steps.values()],version_id:version,files,artifacts:result.artifacts,pool,history,node:args.node,warning:result.warning}
      record(local.id,id,started,JSON.stringify(log,(key,value)=>
        /password|secret|authorization|base64|cookie|api[_-]?key|(^|_)token$|accessToken|refreshToken/i.test(key)?'…':value),captures)
    } catch { result.warning = '本次运行日志未保存' }
    notify()
  })
  return id
}
