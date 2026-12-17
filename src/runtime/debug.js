import { answerBody, answerMemory, citationRule, knowledgeFields } from './workflow-citation-text.ts'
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
import { withMcp } from './mcp.js'
import { runLocalCode } from './local-code.js'
import { localAgentTools } from './local-workspace.js'
import { workflowCodeEnvironment } from './workflow-node-registry.ts'
import { previewWorkspace } from './workspace.js'
import { SandboxUncertainError } from './sandbox-transport.ts'

const outputBytes = 2 * 1024 * 1024
async function* modelStream(prepared, options) {
  try {
    yield* prepared.stream(options)
  } catch (error) {
    options.signal.throwIfAborted()
    throw new WorkflowNodeFailure(String(error.message).slice(0,500), false)
  }
}

function checkReply(text, finish, hasCalls, structured = false) {
  if (finish === 'max-tokens') {
    if (structured || hasCalls || !text.trim()) throw new WorkflowNodeFailure('模型输出达到上限，未生成可用结果', true)
    return true
  }
  if (finish && !['stop', 'tool-calls'].includes(finish)) throw new WorkflowNodeFailure('模型响应中断', false)
  if (!hasCalls && (!text.trim() || finish === 'tool-calls')) throw new WorkflowNodeFailure('模型没有返回正文', true)
  return false
}

async function model(grant, payload, signal, chunk, images) {
  if (payload.model.provider !== 'platform') throw new Error('请选择智枢平台模型')
  const prepared = await grant.adapter.prepareCall('zhishu', payload.model.name, signal)
  const messages = payload.messages.map(({ role, content }) => {
    if (typeof content === 'string') return { role, content: [{ type:'text', text:content }] }
    const parts = content.map(part => {
      if (part.type === 'text') return {type:'text', text:part.data}
      const file = images.get(part.url)
      if (!file) throw new Error('图片附件不可用，请重新选择')
      return {type:'workflow-image', url:'data:' + file.mediaType + ';base64,' + file.data}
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
    maxTokens: parameters.max_tokens, reasoningEffort: parameters.reasoning_effort, stop: payload.stop?.length ? payload.stop : undefined })
  let text = '', usage = {}, finish
  for await (const item of stream) {
    if (item.type === 'text-delta') {
      text += item.text
      if (text.length > outputBytes) throw new Error('模型输出过长')
      chunk?.(item.text)
    }
    if (item.type === 'usage') usage = item.usage
    if (item.type === 'finish') finish = item.reason.kind
  }
  checkReply(text, finish, false, !!payload.json_schema)
  const result = { text, usage, finish_reason: finish ?? 'stop' }
  if (payload.json_schema) {
    const reply = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try { result.structured_output = z.record(z.string(), z.json()).parse(JSON.parse(reply)) }
    catch { throw new WorkflowNodeFailure('模型未返回有效的 JSON 对象', true) }
  }
  return result
}

async function previewAgent(node, inputs, grant, request, resource, abort, chunk, workspace, nested, history, trace, refs, localTools) {
  const { tool, mcp, workflow } = node.resources
  if (node.model.provider !== 'platform') throw new Error('请选择智枢平台模型')
  const signal = AbortSignal.any([abort, AbortSignal.timeout(node.timeout_seconds * 1000)])
  return withMcp(mcp, resource, grant, request, signal, async available => {
    for (const [i,key] of tool.entries()) {
      const name = 'http_tool_' + (i + 1)
      available.set(name,bindHttp(resource(key), name, signal, outputBytes))
    }
    for (const [i,key] of workflow.entries()) {
      const record = resource(key)
      if (record.kind !== 'workflow') throw new Error('请选择已安装的子工作流')
      const doc = normalizeWorkflowDocument(readWorkflowDsl(record.content).raw)
      const fields = doc.workflow.graph.nodes.find(n=>n.data.type==='start')?.data.variables ?? []
      const properties = Object.fromEntries(fields.map(field=>[field.variable,{
        type:({number:'number',checkbox:'boolean',array:'array',json_object:'object'})[field.type] ?? 'string',
        ...(field.default != null ? {default:field.default} : {}),
        description:field.label ?? field.variable, ...(field.type==='select'?{enum:field.options}:{}),
      }]))
      const required = fields.filter(field=>field.required && field.default == null).map(field=>field.variable)
      if (doc.app.mode === 'advanced-chat') {
        properties['sys.query'] = { type:'string',description:'User question' }
        required.push('sys.query')
      }
      const name = 'workflow_' + (i+1)
      available.set(name, {
        label:record.name,
        definition:{ name, description:record.name + ': ' + (doc.app.description ?? ''),
          parameters:{ type:'object',properties,required,additionalProperties:false } },
        call:async args=>({ structuredContent:await nested(key, doc, args, signal) }),
      })
    }
    const local=node.execution.environment==='local'
    let localInstructions
    if (node.resources.skill.length) {
      if(local) localInstructions=await localTools(node,available,signal,trace)
      else workspace.bind(node.resources.skill.map(key => node.skill_assets[key]), available, signal)
    }
    return agentLoop(node, inputs, grant, request, resource, signal, chunk, available, history,trace,refs,localInstructions)
  })
}

async function agentLoop(node, inputs, grant, request, resource, signal, chunk, available, history,trace,refs,localInstructions) {
  const { skill, knowledge = [] } = node.resources
  const render = text => text.replace(/\{\{#([^#]+)#\}\}/g, (_, reference) => {
    const mapping = node.variables?.find(item => item.value_selector.join('.') === reference)
    if (!mapping || inputs[mapping.variable] === undefined) throw new Error('缺少输入变量：' + reference)
    const value = inputs[mapping.variable]
    return typeof value === 'string' ? value : JSON.stringify(value)
  })
  const tools = [...available.values()].map(tool => tool.definition)
  if (knowledge.length) tools.push({ name: 'knowledge_search', description: 'Search the selected knowledge bases.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } })
  const instructions = localInstructions ?? skill.map(key => {
    const item = resource(key)
    if (item.kind !== 'skill') throw new Error('请选择已安装的技能')
    return 'Skill directory: /workspace/skills/' + node.skill_assets[key].id + '\n' + item.content
  })
  const system = [render(node.instructions ?? ''), ...instructions, knowledge.length && refs ? citationRule : ''].filter(Boolean).join('\n\n')
  const messages = [{ role: 'user', content: [{ type: 'text', text: render(node.task) + '\n' + JSON.stringify(inputs) }] }]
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
  for (let step = 0; step < node.max_steps; step++) {
    signal.throwIfAborted()
    let text = '', reasoning = ''
    const calls = []
    const round={started:Date.now(),messageCount:messages.length,calls:[]}
    trace.messages=messages
    trace.rounds.push(round)
    try {
    for await (const item of modelStream(prepared, { model: node.model.name, system, messages, tools, signal,
      temperature:params.temperature, maxTokens:params.max_tokens, reasoningEffort:params.reasoning_effort })) {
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
    const partial = checkReply(reply, round.finish_reason, !!calls.length)
    if (!calls.length) return { text:reply, steps, ...(partial ? {__zhishu_partial:true} : {}) }
    messages.push({ role:'assistant', content: [...(reasoning ? [{type:'reasoning', text:reasoning}] : []),
      { type:'text', text }, ...calls] })
    for (const call of calls) {
      let result
      const invoked={id:call.id,name:call.name,arguments:call.arguments,started:Date.now()}
      round.calls.push(invoked)
      try {
        const args = z.record(z.string(), z.json()).parse(JSON.parse(call.arguments))
        const target = available.get(call.name)
        if (target) {
          signal.throwIfAborted()
          const reply = await target.call(args)
          result = reply.isError ? { error:reply.content } : reply.structuredContent ?? reply.content
          if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) throw new Error('工具结果过长')
        } else if (knowledge.length && call.name === 'knowledge_search') {
          const { query } = z.strictObject({ query: z.string().trim().min(1).max(2000) }).parse(args)
          result = await searchKnowledge({ query, dataset_ids: knowledge, source: 'agent' }, request, outputBytes, signal)
        } else throw new Error('Agent 请求了未配置的工具')
      } catch (error) {
        invoked.error=String(error.message).slice(0,350)
        invoked.elapsed=Date.now()-invoked.started
        signal.throwIfAborted()
        if (error instanceof SandboxUncertainError) throw error
        result = { error: String(error.message).slice(0, 350) }
      }
      invoked.elapsed=Date.now()-invoked.started
      invoked.result=result
      const hits = call.name === 'knowledge_search' && Array.isArray(result)
      const knowledgeResult = hits && refs ? knowledgeFields(result,refs) : null
      steps.push({ name: call.name, arguments: call.arguments, result, ...knowledgeResult ? {sources:knowledgeResult.sources} : {} })
      const content = knowledgeResult?.context || JSON.stringify(hits ? result.map(item=>item?.content) : result)
      messages.push({ role:'tool', toolCallId: call.id, content: [{ type:'text', text:content }] })
      if (Buffer.byteLength(JSON.stringify(messages)) > outputBytes) throw new Error('Agent 上下文过长')
    }
  }
  throw new Error('Agent 达到最大步数')
}

/** Preview subscribers receive node and reply deltas until the run finishes. */
export async function debugGraph(local, args, grant, request, runs, resource, attachSkills, record, options) {
  const started = Date.now()
  const inputs = z.record(z.string(), z.json()).parse(args.inputs)
  const history = z.array(z.object({query:z.string(),answer:z.string()})).max(100).parse(args.history ?? [])
  const uploads = z.array(z.object({ name:z.string().max(200),data:z.base64(),mediaType:z.enum(['image/jpeg','image/png','image/webp','image/gif']) })).max(10).parse(args.files ?? [])
  if (uploads.reduce((sum,file)=>sum+file.data.length,0)>14*1024*1024) throw new Error('图片总大小超过限制')
  const images = new Map()
  const files = uploads.map((file,index) => {
    const path = '/preview/' + index
    images.set('dsh-file:' + path,file)
    return {path,name:file.name,type:'image',mime_type:file.mediaType,size:Buffer.byteLength(file.data,'base64')}
  })
  const source = await attachSkills(local.id, platformWorkflowSource(workflowEngineSource(local.document), false), args.node)
  // Local calls are gated when reached, including expanded children and Agent-selected workflows.
  const graph = args.node ? workflowNodeGraph(source, args.node, true) : workflowGraph(source, inputs, true)
  const active = [...runs.values()].filter(entry => entry.result.state === 'running')
  if (active.length >= 4) throw new Error('已有四个预览任务运行中')
  for (const [id, entry] of runs) {
    if (runs.size < 8) break
    if (entry.result.state !== 'running') runs.delete(id)
  }
  const pool = z.array(z.object({ selector: z.array(z.string()).min(2), value: z.json() })).parse(args.pool ?? [])
  const id = randomUUID()
  const conversation=args.node?id:z.uuid().parse(args.conversation??id)
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, grant.controller.signal, AbortSignal.timeout(300000)])
  const events = []
  const citationNumbers = new Map()
  const requests=new Map()
  const values=new Map()
  const result = { state: 'running' }
  const workspace = previewWorkspace(request, id)
  const approvals = new Map()
  const listeners = new Set()
  const notify = () => { for (const send of listeners) send() }
  runs.set(id, { draft:local.id, hash:local.hash, controller, result, events, approvals, listeners })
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
  async function localTools(node,available,abort,trace) {
    const host=await localHost()
    trace.cwd=host.cwd
    const records=node.resources.skill.map(options.localSkill)
    const ok=await approve('允许本机技能读取工作区文件？命令执行将另行确认。',{
      cwd:host.cwd,skills:records.map(row=>row.name),
    },abort)
    if(!ok)throw new Error('已拒绝本机技能访问')
    return localAgentTools({...host,approve,signal:abort,outputBytes},records,available)
  }
  let size = 0
  const event = (name, data) => {
    size += Buffer.byteLength(JSON.stringify(data))
    if (size > 8 * 1024 * 1024 || events.length >= 12000) {
      controller.abort()
      throw new Error('运行记录超过限制')
    }
    events.push({ name, data, time: Date.now() })
    notify()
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
      const attempts=requests.get(executionId)??[]
      requests.set(executionId,attempts)
      const trace={service,started:Date.now()}
      if(service==='llm')Object.assign(trace,{model:payload.model,parameters:payload.parameters,messages:payload.messages})
      else if(service==='agent')Object.assign(trace,{inputs:payload.inputs,model:nodes.get(nodeId)?.model})
      else if(service==='code')trace.inputs=payload.inputs
      attempts.push(trace)
      try {
      const abort = childSignal ?? signal
      if(service==='document'&&options?.documents)return {texts:payload.files.map(f=>{
        const value=options.documents.get(f.path)
        if(value===undefined)throw Error('缺少已上传的文本文件')
        return value
      })}
      if (service === 'http') return await httpNode(payload,abort,approve,outputBytes)
      if (service === 'knowledge') {
        trace.inputs=payload
        return { result: await searchKnowledge(payload, request, outputBytes, abort) }
      }
      if (service === 'code') {
        const data=nodes.get(nodeId)
        if (!data || data.type!=='code') throw new Error('找不到代码节点')
        trace.environment=workflowCodeEnvironment(data)
        if (trace.environment==='sandbox') return (await request('/code/execute', 'POST', payload, abort)).outputs
        const host=await localHost()
        trace.cwd=host.cwd
        if(!permissions.has(nodeId)){
          permissions.set(nodeId,approve('在这台电脑上运行 '+payload.language+' · '+(data.title||nodeId),
            '工作目录  '+host.cwd+'\n\n'+payload.code,abort))
        }
        if(!await permissions.get(nodeId))throw new Error('已拒绝本机代码执行')
        abort.throwIfAborted()
        const result=await runLocalCode({...host,subprocess:host.ctx.get?.('subprocess'),signal:abort,outputBytes},payload)
        trace.logs=result.logs
        return result.outputs
      }
      if (service === 'llm') return await model(grant, payload, abort, chunk, images)
      if (service === 'agent') {
        const data = agentNodeSchema.parse(nodes.get(nodeId))
        return await previewAgent(data, payload.inputs, grant, request, resource, abort, chunk, workspace, nested, root && !args.node ? history : [],trace,
          graph.citationsEnabled === false ? undefined : citationNumbers,localTools)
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
    Object.assign(result, { state: controller.signal.aborted ? 'cancelled' : 'failed',
      error: signal.aborted ? (controller.signal.aborted ? '' : '运行超时') : String(error.message).slice(0, 500) })
  }).finally(() => {
    try {
      const steps = new Map()
      for (const {name,data,time} of events) {
        if (!name.startsWith('NodeRun') || !data.id) continue
        const start = steps.get(data.id)?.start ?? time
        const attempts=requests.get(data.id)
        steps.set(data.id,{...data,attempts,values:values.get(data.id),title:data.node_title,start,elapsed:time-start,
          error:data.error??(name==='NodeRunStartedEvent'?result.error:undefined),
          state:name==='NodeRunSucceededEvent'?'succeeded':name==='NodeRunStartedEvent'?result.state:name==='NodeRunExceptionEvent'?'exception':'failed'})
      }
      const log={id,conversation_id:conversation,created_at:started,finished_at:Date.now(),state:result.state,error:result.error,
        inputs,outputs:recordedOutputs,partial:result.partial,steps:[...steps.values()],version_id:local.hash,files,pool,history,node:args.node,warning:result.warning}
      record(local.id,id,started,JSON.stringify(log,(key,value)=>
        /password|secret|authorization|base64|cookie|api[_-]?key|(^|_)token$|accessToken|refreshToken/i.test(key)?'…':value))
    } catch { result.warning = '本次运行日志未保存' }
    notify()
  })
  return id
}
