/** Translate the platform Chat Completions protocol to Harness content blocks. */
import { randomUUID } from 'node:crypto'
import { EventSourceParserStream } from 'eventsource-parser/stream'

function message(input) {
  const text = [], calls = [], reasoning = []
  const images = []
  for (const part of input.content) {
    if (part.type === 'text') text.push(part.text)
    else if (part.type === 'workflow-image') images.push({type:'image_url', image_url:{url:part.url}})
    else if (part.type === 'reasoning') reasoning.push(part.text)
    else if (part.type === 'tool-call') calls.push({
      type: 'function', id: part.id, function: { name: part.name, arguments: part.arguments },
    })
    else if (part.type !== 'tool-addition') throw new Error('Zhishu does not support ' + part.type + ' input')
  }
  return {
    role: input.role === 'developer' ? 'user' : input.role,
    content: images.length ? [{ type:'text', text:text.join('\n') }, ...images] : text.join('\n'),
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

/** A prepared call belongs to the login that advertised the model. */
export function createAdapter(grant, catalog, expire) {
  const models = catalog.map(model => {
    if (typeof model.id !== 'string' || !model.id || typeof model.name !== 'string'
      || !Number.isSafeInteger(model.contextWindow) || model.contextWindow <= 0) throw new Error('Invalid Zhishu model')
    return { provider: 'zhishu', id: model.id, name: model.name, context: { contextWindow: model.contextWindow },
      inputModalities: ['text'], defaultMaxTokens: model.defaultMaxTokens, reasoning: model.reasoning }
  })
  async function resolveModel(provider, id) {
    const model = models.find(row => row.id === id && row.provider === provider)
    if (!model) throw new Error('模型 ' + id + ' 已下架或不可用，请重新选择模型')
    return model
  }
  async function* stream(options) {
    // Workflow requests already have the node and run deadlines, including time spent on tools.
    const signal = options.workflow && options.signal ? AbortSignal.any([grant.controller.signal, options.signal])
      : AbortSignal.any([grant.controller.signal, AbortSignal.timeout(300000), ...(options.signal ? [options.signal] : [])])
    signal.throwIfAborted()
    const messages = options.messages.map(message)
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
    prepareCall: async (provider, id) => ({ model: await resolveModel(provider, id), stream }),
  }
}
