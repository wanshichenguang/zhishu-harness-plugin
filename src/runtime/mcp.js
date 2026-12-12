import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

/** Resolve a market definition against the current account's registered platform services. */
export async function resolveMcp(record, grant, request, signal) {
  if (record.kind !== 'mcp') throw new Error('请选择已安装的 MCP')
  const entries = Object.entries(JSON.parse(record.content).mcpServers)
  if (entries.length !== 1) throw new Error('每个 MCP 资源需要指定一个服务')
  const [serverName, server] = entries[0]
  if (Object.keys(server.headers ?? {}).length) throw new Error('工作流不支持带个人凭据的 MCP')
  const settings = { serverName, headerName:'', credentialRef:'', timeoutMs:30000 }
  if (server.authentication === 'platform') {
    const id = z.string().regex(/^platform:\/\/[a-z][a-z0-9-]*$/).parse(server.url).slice(11)
    const registry = await request('/mcp', 'GET', null, signal)
    if (!registry.some(item => item.id === id)) throw new Error('该 MCP 未在当前平台登记')
    return { ...settings, url:grant.base + '/' + id + '/mcp/', platformIdentity:true }
  }
  const url = new URL(server.url)
  if (server.authentication || url.protocol !== 'https:' || url.username || url.password) throw new Error('不支持该 MCP 连接方式')
  return { ...settings, url:server.url, platformIdentity:false }
}

/** Each Agent invocation owns its clients. External MCP connections belong to the hosted worker. */
export async function withMcp(keys, load, grant, request, signal, invoke) {
  const clients = [], tools = new Map()
  try {
    for (const key of new Set(keys)) {
      const config = await resolveMcp(load(key), grant, request, signal)
      if (!config.platformIdentity) throw new Error('外部 MCP 需要通过平台托管运行')
      const client = new Client({name:'zhishu',version:'1.0.0'})
      clients.push(client)
      const transport = new StreamableHTTPClientTransport(new URL(config.url), {
        fetch: (url, init) => {
          if (String(url) !== config.url) throw new Error('平台 MCP 地址不匹配')
          const headers = new Headers(init?.headers)
          headers.set('Authorization','Bearer ' + grant.token)
          const combined = [signal, init?.signal, AbortSignal.timeout(config.timeoutMs)].filter(Boolean)
          return fetch(url,{...init,headers,redirect:'error',signal:AbortSignal.any(combined)})
        },
      })
      await client.connect(transport, {signal,timeout:config.timeoutMs})
      const options = {signal,timeout:config.timeoutMs}
      let cursor
      do {
        const page = await client.listTools(cursor ? {cursor} : {},options)
        for (const tool of page.tools) {
          const name = 'mcp_' + clients.length + '_' + tool.name
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || tools.has(name)) throw new Error('平台 MCP 工具名称无效或重复')
          tools.set(name,{
            definition:{name,description:tool.description ?? tool.name,parameters:tool.inputSchema},
            label:config.serverName + ' · ' + tool.name,
            call:args=>client.callTool({name:tool.name,arguments:args},undefined,options),
          })
        }
        cursor = page.nextCursor
        signal.throwIfAborted()
      } while (cursor)
    }
    return await invoke(tools)
  } finally {
    await Promise.allSettled(clients.map(client=>client.close()))
  }
}
