/** Only platform operations used by the installed panels are exposed to the owner. */
const routes = {
  GET: [
    /^\/workflow-apps\/[a-f0-9-]{36}\/runs\/[a-f0-9-]{36}\/(?:events|costs|artifact|artifacts(?:\.zip)?)$/,
    /^\/workflow-apps\/[a-f0-9-]{36}\/conversations(?:\/[a-f0-9-]{36})?$/,
    /^\/knowledge\/collections\/\d+\/wiki(?:\/graph)?$/,
    /^\/model-requests$/,
    /^\/storage$/,
    /^\/knowledge\/(?:config|collections|documents|(?:collections|documents)\/\d+|collections\/\d+\/(?:metadata|queries)|documents\/\d+\/chunks|assets\/[a-f0-9-]{36})$/,
    /^\/workflow-apps(?:\/catalog|\/[a-f0-9-]{36}(?:\/runs(?:\/[a-f0-9-]{36})?)?)?$/,
    /^\/resources(?:\/\d+(?:\/file)?)?$/,
  ],
  POST: [
    /^\/knowledge\/collections\/\d+\/wiki(?:\/overview)?$/,
    /^\/knowledge\/(?:collections|search|preview|documents\/batch|documents\/\d+\/(?:pause|resume|reprocess|chunks)|collections\/\d+\/(?:share|unshare|metadata|documents(?:\/metadata)?))$/,
    /^\/workflow-apps\/[a-f0-9-]{36}\/(?:chat|gallery)-ticket$/,
  ],
  PATCH: [/^\/knowledge\/(?:collections|documents|chunks|metadata)\/\d+$/],
  DELETE: [/^\/knowledge\/(?:collections|chunks|metadata)\/\d+$/],
}

async function readAsset(response) {
  const mime = response.headers.get('content-type')?.split(';')[0]
  if (!/^image\/(jpeg|webp|gif|png)$/.test(mime)) {
    await response.body?.cancel()
    throw new Error('Unexpected asset format')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 10 * 1024 * 1024) throw new Error('Asset too large')
    chunks.push(chunk)
  }
  return 'data:' + mime + ';base64,' + Buffer.concat(chunks).toString('base64')
}

function displayData(path, data) {
  if (path === '/model-requests') return { total: data.total, items: data.items.map(
    ({ id, model_id, state, input_tokens, output_tokens, actual_cny, created_at }) =>
      ({ id, model_id, state, input_tokens, output_tokens, actual_cny, created_at })) }
  if (/^\/workflow-apps\/[^/]+$/.test(path) && path !== '/workflow-apps/catalog') {
    const { id, name, inputs, web_url, description, icon, chat_images } = data
    return { id, name, inputs, web_url, description, icon, chat_images }
  }
  if (/^\/resources\/\d+$/.test(path)) {
    return { content: data.payload?.content, files: data.skill_files?.map(file => file.path) ?? [], capabilities: data.capabilities }
  }
  return data
}

export function platformRoute(capture, expire) {
  return {
    path: '/api/zhishu/platform', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 415 })
      const args = await request.json().catch(() => null)
      const { method, path, body } = args ?? {}
      if (typeof path !== 'string' || !Object.hasOwn(routes, method) || /[#\\\s]/.test(path)
        || !routes[method].some(rule => rule.test(path.split('?')[0]))) return new Response(null, { status: 400 })
      const grant = await capture()
      if (!grant) return new Response(null, { status: 401 })
      const location = path.split('?')[0]
      // A live run can wait on a reviewer for much longer than a JSON request.
      const signals = [grant.controller.signal, request.signal]
      if (!location.endsWith('/events')) signals.push(AbortSignal.timeout(120000))
      const signal = AbortSignal.any(signals)
      try {
        const response = await fetch(grant.base + path, {
          method, signal, redirect: 'error',
          headers: { Authorization: 'Bearer ' + grant.token, 'Content-Type': 'application/json' },
          body: method === 'GET' || body == null ? undefined : JSON.stringify(body),
        })
        if (response.status === 401) {
          await response.body?.cancel()
          await expire(grant)
          return new Response(null, { status: 401 })
        }
        if (response.ok && location.endsWith('/events')) {
          return new Response(response.body,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}})
        }
        if (response.ok && location.endsWith('/artifacts.zip') && response.headers.get('content-type')?.startsWith('application/zip')) {
          return new Response(response.body,{headers:{'Content-Type':'application/zip','Cache-Control':'no-store'}})
        }
        if (response.ok && location.startsWith('/knowledge/assets/')) {
          const asset = await readAsset(response)
          signal.throwIfAborted()
          return Response.json(asset, { headers: { 'Cache-Control': 'no-store' } })
        }
        const result = await response.json().catch(() => null)
        signal.throwIfAborted()
        const headers = { 'Cache-Control': 'no-store' }
        if (!result || typeof result.code !== 'number') {
          return Response.json({ message: response.ok ? '平台响应格式异常' : '平台接口返回 HTTP ' + response.status },
            { status:response.ok ? 502 : response.status, headers })
        }
        if (!response.ok || result.code !== 0) {
          return Response.json({ message: typeof result.message === 'string' ? result.message.slice(0, 400) : '' },
            { status: response.ok ? 422 : response.status, headers })
        }
        if (location.endsWith('/chat-ticket') || location.endsWith('/gallery-ticket')) {
          const url = new URL('/chatbot/' + location.split('/')[2],grant.base)
          // Bypass pre-revalidation HTML already cached in existing Electron profiles.
          url.searchParams.set('view','evidence')
          if (!/^[A-Za-z0-9_-]{43}$/.test(result.data?.ticket)) return new Response(null,{status:502})
          url.hash = (location.endsWith('/gallery-ticket')?'gallery_ticket=':'zhishu-chat=') + result.data.ticket
          return Response.json({url:url.href},{headers})
        }
        return Response.json(displayData(location, result.data), { headers })
      } catch (error) {
        const reason = error.cause?.code
        const suffix = typeof reason === 'string' && /^[A-Z0-9_]+$/.test(reason) ? ' (' + reason + ')' : ''
        return Response.json({ message: signal.aborted ? '平台请求已取消或超时' : '未能读取平台响应' + suffix },
          {status:signal.aborted ? 504 : 502})
      }
    },
  }
}
