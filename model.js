/** Translate the platform Chat Completions protocol to Harness content blocks. */
import { randomUUID } from 'node:crypto'
import { EventSourceParserStream } from 'eventsource-parser/stream'

async function messagesFor(options, model, attachments, signal) {
  const messages = [], pending = [], images = new Map()
  const visual = model.inputModalities.includes('image')
  async function convert(part) {
    const ref = part.attachment
    if (part.offloaded || !visual) return { type: 'text', text: '[image omitted: ' + ref.attachmentId + ']' }
    if (!images.has(ref.attachmentId)) {
      const store = attachments?.()
      if (!store) throw new Error('当前 Harness 无法读取图片附件')
      const { data, ref: verified } = await store.readImage(ref, signal)
      images.set(ref.attachmentId, 'data:' + verified.mediaType + ';base64,' + Buffer.from(data).toString('base64'))
    }
    return { type:'image_url', image_url:{url:images.get(ref.attachmentId)} }
  }
  for (const [index, input] of options.messages.entries()) {
    const content = []
    for (const part of input.content) {
      if (part.type !== 'image') { content.push(part); continue }
      const block = await convert(part)
      if (input.role === 'tool' && block.type === 'image_url') {
        pending.push({type:'text',text:'Tool result: ' + input.toolCallId}, block)
      } else content.push(block)
    }
    messages.push(message({...input,content}))
    // Keep all results contiguous with their tool calls, then send their images in order.
    if (pending.length && options.messages[index+1]?.role !== 'tool') {
      messages.push({role:'user',content:pending.splice(0)})
    }
  }
  return messages
}

function message(input) {
  const content = [], calls = [], reasoning = []
  for (const part of input.content) {
    if (part.type === 'text') content.push({type:'text',text:part.text})
    else if (part.type === 'image_url') content.push(part)
    else if (part.type === 'workflow-image') content.push({type:'image_url', image_url:{url:part.url}})
    else if (part.type === 'reasoning') reasoning.push(part.text)
    else if (part.type === 'tool-call') calls.push({
      type: 'function', id: part.id, function: { name: part.name, arguments: part.arguments },
    })
    else if (part.type !== 'tool-addition' && part.type !== 'tool-removal') throw new Error('Zhishu does not support ' + part.type + ' input')
  }
  return {
    role: input.role === 'developer' ? 'user' : input.role,
    content: content.some(part => part.type === 'image_url') ? content : content.map(part => part.text).join('\n'),
    ...(input.role === 'tool' && { tool_call_id: input.toolCallId }),
    ...(calls.length && { tool_calls: calls }),
    ...(reasoning.length && { reasoning_content: reasoning.join('') }),
  }
}

async function* translate(body) {
  const stream = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  let index = 0, block, reason, done = false, usage
  const calls = new Map()
  for await (const event of stream) {
    if (event.event === 'error') throw new Error('Zhishu stream failed')
    if (event.data === '[DONE]') { done = true; continue }
    const frame = JSON.parse(event.data)
    if (frame.error || frame.code) throw new Error('Zhishu rejected the model call')
    if (frame.usage) usage = frame.usage
    const choice = frame.choices?.[0]
    if (!choice) continue
    if (done || reason) throw new Error('Unexpected data after model completion')
    const delta = choice.delta ?? {}
    for (const [type, text] of [['reasoning', delta.reasoning_content], ['text', delta.content]]) {
      if (!text) continue
      if (block?.type !== type) {
        if (block) yield { type: 'block-end', index: index++, block }
        block = { type, text: '' }
        yield { type: 'block-start', index, blockType: type }
      }
      block.text += text
      yield { type: type + '-delta', index, text }
    }
    for (const part of delta.tool_calls ?? []) {
      const call = calls.get(part.index) ?? { type: 'tool-call', name: '', arguments: '' }
      call.id ??= part.id
      call.name += part.function?.name ?? ''
      call.arguments += part.function?.arguments ?? ''
      calls.set(part.index, call)
    }
    reason = choice.finish_reason
  }
  if (!done || !['stop', 'tool_calls', 'length'].includes(reason)) throw new Error('Incomplete Zhishu stream')
  if (block) yield { type: 'block-end', index: index++, block }
  if (reason === 'tool_calls' && !calls.size) throw new Error('Missing tool call')
  if (reason !== 'length') for (const call of calls.values()) {
    if (!call.id || !call.name) throw new Error('Incomplete tool call')
    yield { type: 'block-start', index, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: call.arguments }
    yield { type: 'block-end', index: index++, block: call }
  }
  if (usage && Number.isInteger(usage.prompt_tokens) && Number.isInteger(usage.completion_tokens)) {
    const cached = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
    yield { type: 'usage', usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens,
      cacheReadTokens: cached, totalTokens: usage.prompt_tokens + usage.completion_tokens } }
  }
  yield { type: 'finish', reason: { kind: reason === 'length' ? 'max-tokens' : calls.size ? 'tool-calls' : 'stop' } }
}

function modelCatalog(catalog) {
  const seen = new Set()
  return catalog.map(model => {
    if (typeof model.id !== 'string' || !model.id || typeof model.name !== 'string'
      || !Number.isSafeInteger(model.contextWindow) || model.contextWindow <= 0) throw new Error('Invalid Zhishu model')
    if (seen.has(model.id)) throw new Error('Duplicate Zhishu model')
    seen.add(model.id)
    return { provider: 'zhishu', id: model.id, name: model.name, context: { contextWindow: model.contextWindow },
      inputModalities: Array.isArray(model.input) && model.input.includes('image') ? ['text','image'] : ['text'], defaultMaxTokens: model.defaultMaxTokens, reasoning: model.reasoning }
  })
}

/** A prepared call keeps its advertised model and the login that owns it. */
export function createAdapter(grant, catalog, expire, attachments) {
  let models = modelCatalog(catalog)
  async function resolveModel(provider, id) {
    const model = models.find(row => row.id === id && row.provider === provider)
    if (!model) throw new Error('模型 ' + id + ' 已下架或不可用，请重新选择模型')
    return model
  }
  async function* stream(options, prepared) {
    // Workflow requests already have the node and run deadlines, including time spent on tools.
    const signal = options.workflow && options.signal ? AbortSignal.any([grant.controller.signal, options.signal])
      : AbortSignal.any([grant.controller.signal, AbortSignal.timeout(300000), ...(options.signal ? [options.signal] : [])])
    signal.throwIfAborted()
    const model = prepared ?? await resolveModel('zhishu', options.model)
    const messages = await messagesFor(options, model, attachments, signal)
    if (options.system) messages.unshift({ role: 'system', content: options.system })
    const response = await fetch(grant.base + '/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + grant.token, 'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(), 'User-Agent': 'deepseek-harness (+https://github.com/deepseek-ai/deepseek-harness) zhishu' },
      body: JSON.stringify({ model: options.model, stream: true, messages, stream_options: { include_usage: true },
        max_tokens: options.maxTokens, temperature: options.temperature, stop: options.stop,
        reasoning_effort: options.reasoningEffort,
        tools: options.tools?.length ? options.tools.map(({ name, description, parameters }) =>
          ({ type: 'function', function: { name, description, parameters } })) : undefined }),
    })
    if (!response.ok || !response.body) {
      const detail = response.status === 422 ? await response.json().catch(()=>null) : null
      if (!response.bodyUsed) await response.body?.cancel()
      if (response.status === 401 && !response.headers.has('x-model-request-id')) await expire()
      const message=typeof detail?.message==='string'?detail.message.slice(0,240):''
      throw new Error('Zhishu HTTP ' + response.status + (message?'：'+message:''))
    }
    yield* translate(response.body)
  }
  return {
    providerInfo: () => ({ id: 'zhishu', name: '智枢' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    listModels: async () => models,
    listResolvedModels: async () => models,
    resolveModel, stream,
    async prepareCall(provider, id) {
      const model = await resolveModel(provider, id)
      return { model, stream: options => stream(options, model) }
    },
    replaceCatalog(catalog, register) {
      const previous = models
      models = modelCatalog(catalog)
      try { register() }
      catch (error) { models = previous; throw error }
    },
  }
}
