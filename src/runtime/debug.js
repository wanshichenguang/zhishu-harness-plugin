import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { workflowGraph, workflowNodeGraph } from './workflow-graph.ts'
import { workflowEngineSource, readWorkflowDsl, normalizeWorkflowDocument } from './workflow-dsl.ts'
import { bindHttp, httpNode } from './http.js'
import { platformWorkflowSource } from './workflow-publication.ts'
import { runNativeGraph } from './workflow-native-engine.ts'
import { searchKnowledge } from './workflow-knowledge.ts'
import { agentNodeSchema } from './workflow-agent.ts'
import { withMcp } from './mcp.js'
import { previewWorkspace } from './workspace.js'
import { SandboxUncertainError } from './sandbox-transport.ts'

const outputBytes = 2 * 1024 * 1024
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
  const parameters = payload.parameters ?? {}
  const stream = prepared.stream({ model: payload.model.name, messages, signal, temperature: parameters.temperature,
    maxTokens: parameters.max_tokens, reasoningEffort: parameters.reasoning_effort, stop: payload.stop?.length ? payload.stop : undefined })
  let text = '', usage = {}
  for await (const item of stream) {
    if (item.type === 'text-delta') {
      text += item.text
      if (text.length > outputBytes) throw new Error('模型输出过长')
      chunk?.(item.text)
    }
    if (item.type === 'usage') usage = item.usage
  }
  return { text, usage, ...(payload.json_schema ? { structured_output: JSON.parse(text) } : {}) }
}

async function previewAgent(node, inputs, grant, request, resource, abort, chunk, workspace, nested, history) {
  const { tool, mcp, workflow } = node.resources
  if (node.model.provider !== 'platform') throw new Error('请选择智枢平台模型')
  const signal = AbortSignal.any([abort, AbortSignal.timeout(node.timeout_seconds * 1000)])
  return withMcp(mcp, resource, grant, request, signal, available => {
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
        type:field.type==='number'?'number':field.type==='checkbox'?'boolean':'string',
        description:field.label ?? field.variable, ...(field.type==='select'?{enum:field.options}:{}),
      }]))
      const required = fields.filter(field=>field.required).map(field=>field.variable)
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
    workspace.bind(node.resources.skill.map(key => node.skill_assets[key]), available, signal)
    return agentLoop(node, inputs, grant, request, resource, signal, chunk, available, history)
  })
}

async function agentLoop(node, inputs, grant, request, resource, signal, chunk, available, history) {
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
  const instructions = skill.map(key => {
    const item = resource(key)
    if (item.kind !== 'skill') throw new Error('请选择已安装的技能')
    return 'Skill directory: /workspace/skills/' + node.skill_assets[key].id + '\n' + item.content
  })
  const system = [render(node.instructions ?? ''), ...instructions].filter(Boolean).join('\n\n')
  const messages = [{ role: 'user', content: [{ type: 'text', text: render(node.task) + '\n' + JSON.stringify(inputs) }] }]
  if (node.context.turns) messages.unshift(...history.slice(-node.context.turns).flatMap(turn=>[
    {role:'user',content:[{type:'text',text:turn.query}]},
    {role:'assistant',content:[{type:'text',text:turn.answer}]},
  ]))
  const params=node.model.completion_params ?? {}
  const prepared = await grant.adapter.prepareCall('zhishu', node.model.name, signal)
  const steps = []
  for (let step = 0; step < node.max_steps; step++) {
    signal.throwIfAborted()
    let text = '', reasoning = ''
    const calls = []
    for await (const item of prepared.stream({ model: node.model.name, system, messages, tools, signal,
      temperature:params.temperature, maxTokens:params.max_tokens, reasoningEffort:params.reasoning_effort })) {
      if (item.type === 'text-delta') { text += item.text; chunk?.(item.text) }
      if (item.type === 'reasoning-delta') reasoning += item.text
      if (item.type === 'tool-call-delta') calls.push({ type: 'tool-call', name: item.name, id: item.id, arguments: item.argumentsDelta })
      if (text.length + reasoning.length > outputBytes || calls.length > 16) throw new Error('Agent 输出过长')
    }
    if (!calls.length) {
      return { text, steps }
    }
    messages.push({ role:'assistant', content: [...(reasoning ? [{type:'reasoning', text:reasoning}] : []),
      { type:'text', text }, ...calls] })
    for (const call of calls) {
      let result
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
        signal.throwIfAborted()
        if (error instanceof SandboxUncertainError) throw error
        result = { error: String(error.message).slice(0, 350) }
      }
      steps.push({ name: call.name, arguments: call.arguments, result })
      messages.push({ role:'tool', toolCallId: call.id, content: [{ type:'text', text:JSON.stringify(result) }] })
      if (Buffer.byteLength(JSON.stringify(messages)) > outputBytes) throw new Error('Agent 上下文过长')
    }
  }
  throw new Error('Agent 达到最大步数')
}

/** Keep only bounded live traces; the browser reads deltas by offset. */
export async function debugGraph(local, args, grant, request, runs, resource, attachSkills, record) {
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
  const source = await attachSkills(local.id, platformWorkflowSource(workflowEngineSource(local.document)))
  const graph = args.node ? workflowNodeGraph(source, args.node, false) : workflowGraph(source, inputs, false)
  const active = [...runs.values()].filter(entry => entry.result.state === 'running')
  if (active.length >= 4) throw new Error('已有四个预览任务运行中')
  for (const [id, entry] of runs) {
    if (runs.size < 8) break
    if (entry.result.state !== 'running') runs.delete(id)
  }
  const pool = z.array(z.object({ selector: z.array(z.string()).min(2), value: z.json() })).parse(args.pool ?? [])
  const id = randomUUID()
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, grant.controller.signal, AbortSignal.timeout(300000)])
  const events = []
  const result = { state: 'running' }
  const workspace = previewWorkspace(request, id)
  const approvals = new Map()
  const listeners = new Set()
  const notify = () => { for (const send of listeners) send() }
  runs.set(id, { controller, result, events, approvals, listeners })
  function approve(label, args, lifetime) {
    lifetime.throwIfAborted()
    const key = randomUUID()
    return new Promise((resolve, reject) => {
      const cancel = () => { approvals.delete(key); reject(lifetime.reason) }
      lifetime.addEventListener('abort', cancel, { once:true })
      approvals.set(key, { id:key, command:label + '\n' + JSON.stringify(args, null, 2), decide(allowed) {
        lifetime.removeEventListener('abort', cancel)
        approvals.delete(key)
        resolve(allowed)
      } })
      notify()
    })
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
    const root = chain.length === 1
    const nested = async (key, doc, values, lifetime) => {
      lifetime.throwIfAborted()
      if (chain.includes(key)) throw new Error('子工作流存在循环引用')
      if (chain.length >= 5 || ++children > 32) throw new Error('子工作流超过预览限制')
      const yaml = await attachSkills(key, platformWorkflowSource(workflowEngineSource(doc)))
      lifetime.throwIfAborted()
      return execute(workflowGraph(yaml,values,false), doc.workflow, values, [...chain,key], lifetime)
    }
    return runNativeGraph(graph, {
    inputs, signal, node: root ? args.node : undefined, pool:root ? pool : [], outputBytes, parallelism: 4, iterationItems: 1000,
    event:root ? event : (name,data) => {
      if (name.startsWith('NodeRun')) event(name,{...data,node_id:chain.slice(1).join('/') + '/' + data.node_id})
    },
    system: { query: inputs['sys.query'] ?? '', workflow_id:chain.at(-1), workflow_run_id: id, user_id: grant.user.id },
    environment: workflow.environment_variables,
    files:root ? files : [],
    conversation: { variables: workflow.conversation_variables, history:root && !args.node ? history : [] },
    async call(nodeId, executionId, service, payload, chunk, childSignal) {
      const abort = childSignal ?? signal
      if (service === 'http') return httpNode(payload,abort,approve,outputBytes)
      if (service === 'knowledge') return { result: await searchKnowledge(payload, request, outputBytes, abort) }
      if (service === 'code') return (await request('/code/execute', 'POST', payload, abort)).outputs
      if (service === 'llm') return model(grant, payload, abort, chunk, images)
      if (service === 'agent') {
        const data = agentNodeSchema.parse(graph.nodes.find(row => row.id === nodeId).data)
        return previewAgent(data, payload.inputs, grant, request, resource, abort, chunk, workspace, nested, root && !args.node ? history : [])
      }
      throw new Error('请使用平台运行此节点：' + service)
    },
    })
  }
  void execute(graph,local.document.workflow,inputs,[local.id],signal).finally(async () => {
    try { await workspace.release() }
    catch { result.warning = '未能确认沙盒释放，请查看平台沙盒状态' }
  }).then(outputs => {
    signal.throwIfAborted()
    Object.assign(result, { state: 'succeeded', outputs })
  }).catch(error => {
    Object.assign(result, { state: controller.signal.aborted ? 'cancelled' : 'failed',
      error: signal.aborted ? (controller.signal.aborted ? '' : '运行超时') : String(error.message).slice(0, 500) })
  }).finally(() => {
    try {
      const steps = new Map()
      for (const {name,data,time} of events) {
        if (!name.startsWith('NodeRun') || !data.id) continue
        const start = steps.get(data.id)?.start ?? time
        steps.set(data.id,{title:data.node_title,start,elapsed:time-start,error:data.error?.slice?.(0,300),
          state:name==='NodeRunSucceededEvent'?'succeeded':name==='NodeRunStartedEvent'?result.state:'failed'})
      }
      const excerpt = value => JSON.stringify(value, (key, item) =>
        /password|token|secret|authorization|base64/i.test(key) ? '…' : item)?.slice(0,4000)
      record(local.id,{id,created_at:started,finished_at:Date.now(),state:result.state,error:result.error,
        inputs:excerpt(inputs),outputs:excerpt(result.outputs),steps:[...steps.values()].slice(0,200)})
    } catch { result.warning = '本次运行日志未保存' }
    notify()
  })
  return id
}
