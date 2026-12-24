/** Platform grants stay with the Host. Only allowlisted display fields cross the account route. */
import { createAdapter } from './model.js'
import { platformRoute } from './platform.js'
import { mountStudio } from './studio.js'

const key = 'zhishu-plugin/account'
const route = '/api/zhishu/account'

function publicUser(user) {
  if (!user || typeof user.email !== 'string' || typeof user.display_name !== 'string') throw new Error('user')
  return { id: String(user.id), email: user.email, name: user.display_name }
}

function quotaWindows(quota) {
  return quota.windows.map(row => {
    if (![18000, 604800].includes(row.period_seconds)
      || ![row.used, row.limit, row.remaining, row.reserved].every(v => typeof v === 'string')) throw new Error('quota')
    return { seconds: row.period_seconds, used: row.used, limit: row.limit, remaining: row.remaining, reserved: row.reserved }
  })
}

/** Bind one deployment and return a synchronous, non-identifying sign-in status reader. */
export function mountAccount(ctx, address) {
  const origin = new URL(address)
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || !(origin.protocol === 'https:' || (origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
    throw new Error('Invalid ZHISHU_PLATFORM_URL')
  }
  const server = origin.origin
  const base = server + '/api/v1/client'
  const lifetime = new AbortController()
  let current, registration
  let pending = Promise.resolve()
  function serialize(fn) {
    const next = pending.then(fn)
    pending = next.catch(() => {})
    return next
  }
  function detach() {
    current?.studio?.close()
    current?.controller.abort()
    current = undefined
    registration?.()
    registration = undefined
  }
  ctx.effect(() => () => { lifetime.abort(); detach() })

  async function request(path, token, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error('platform'), { status: response.status })
    }
    const result = await response.json()
    if (result.code !== 0) throw new Error('platform')
    return result.data
  }

  async function clear() {
    detach()
    await ctx.credentials.deleteRecord(key)
  }

  async function openSession(token, user, persist) {
    const models = await request('/models', token)
    const controller = new AbortController()
    const grant = { token, user, controller, base }
    const adapter = createAdapter(grant, models, () => serialize(async () => {
      if (current === grant) await clear()
    }), () => ctx.get('attachments'))
    if (persist) await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: { server, token } }))
    lifetime.signal.throwIfAborted()
    detach()
    grant.catalog = models
    grant.adapter = adapter
    try {
      grant.studio = studio.open(grant)
      if (models.length) registration = ctx.llm.registerAdapter(['zhishu'], adapter)
      current = grant
    } catch (error) {
      controller.abort()
      grant.studio?.close()
      throw error
    }
    current.models = models.map(model => model.name)
  }

  async function resume() {
    const record = await ctx.credentials.readRecord(key)
    if (record?.kind !== 'grant' || record.payload?.server !== server) return
    const { token } = record.payload
    if (typeof token !== 'string' || !token) return
    try {
      await openSession(token, publicUser(await request('/me', token)), false)
    } catch (error) {
      if (error.status === 401) await clear()
      else throw error
    }
  }
  const studio = mountStudio(ctx, () => serialize(() => current), async grant => {
    await serialize(async () => { if (current === grant) await clear() })
  })
  void serialize(resume).catch(() => ctx.logger.warn('Zhishu account unavailable. Retry from the account panel.'))
  ctx.effect(() => ctx.connection.fetch.register(platformRoute(
    () => serialize(() => current),
    grant => serialize(async () => { if (grant === current) await clear() }),
  )))

  async function action(input) {
    const signedOut = { server, user: null }
    if (input.action === 'logout') {
      const token = current?.token
      await clear()
      if (token) await request('/auth/logout', token, {}).catch(() => ctx.logger.warn('Zhishu server sign-out unavailable'))
      return signedOut
    }
    if (input.action === 'login') {
      if (current || typeof input.email !== 'string' || !input.email.trim() || input.email.length > 320
        || typeof input.password !== 'string' || !input.password || input.password.length > 1024) throw new Error('login')
      const result = await request('/auth/login', null, { email: input.email.trim(), password: input.password })
      if (typeof result.access_token !== 'string' || !result.access_token) throw new Error('grant')
      await openSession(result.access_token, publicUser(result.user), true)
    } else if (input.action === 'status' || input.action === 'refresh') {
      if (!current) await resume()
      else if (input.action === 'refresh') {
        const grant = current
        try {
          const catalog = await request('/models', grant.token)
          grant.controller.signal.throwIfAborted()
          grant.adapter.replaceCatalog(catalog, () => {
            if (registration) registration.replace(catalog.length ? ['zhishu'] : [])
            else if (catalog.length) registration = ctx.llm.registerAdapter(['zhishu'], grant.adapter)
          })
          grant.catalog = catalog
          grant.models = catalog.map(model => model.name)
        } catch (error) {
          if (error.status !== 401) throw error
          await clear()
        }
      }
    } else throw new Error('action')
    if (!current) return signedOut
    const facts = { server, user: current.user, models: current.models }
    try {
      return { ...facts, windows: quotaWindows(await request('/quota', current.token)) }
    } catch (error) {
      if (error.status !== 401) return { ...facts, windows: null }
      await clear()
      return signedOut
    }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: route, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 415 })
      try {
        const input = await request.json()
        const result = await serialize(() => action(input))
        return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
      } catch (error) {
        return new Response(null, { status: error.status === 401 ? 401 : 502 })
      }
    },
  }))
  return () => Boolean(current?.studio)
}
