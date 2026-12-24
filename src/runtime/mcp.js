import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { maxMcpTimeoutMs, mcpTimeoutMs } from '../mcp-timeout.js'

export const mcpTimeout = z.number().int().min(1000).max(maxMcpTimeoutMs)

/** Resolve a market definition against the current account's registered platform services. */
export async function resolveMcp(record, grant, request, signal) {
  if (record.kind !== 'mcp') throw new Error('请选择已安装的 MCP')
  const entries = Object.entries(JSON.parse(record.content).mcpServers)
  if (entries.length !== 1) throw new Error('每个 MCP 资源需要指定一个服务')
  const [serverName, server] = entries[0]
  if (Object.keys(server.headers ?? {}).length) throw new Error('工作流不支持带个人凭据的 MCP')
  const timeoutMs = mcpTimeout.parse(mcpTimeoutMs(server, record.resource))
  const settings = { serverName, headerName:'', credentialRef:'', timeoutMs }
  if (server.authentication === 'platform') {
    const id = z.string().regex(/^platform:\/\/[a-z][a-z0-9-]*$/).parse(server.url).slice(11)
    const registry = await request('/mcp', 'GET', null, signal)
    if (!registry.some(item => item.id === id)) throw new Error('该 MCP 未在当前平台登记')
    return { ...settings, url:grant.base + '/' + id + '/mcp/', platformIdentity:true }
  }
  const url = new URL(server.url)
  if (server.authentication || (url.protocol !== 'https:' && !(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))) || url.username || url.password || url.hash || url.search) throw new Error('不支持该 MCP 连接方式')
  return { ...settings, url:server.url, platformIdentity:false,
    transport:z.enum(['sse','streamable-http']).parse(server.transport??'streamable-http') }
}

/** Authentication stays in the local credential provider, scoped to this resource and endpoint. */
export function headerValues(rows) {
  const headers=new Headers()
  for(const {name,value} of z.array(z.object({name:z.string().trim().min(1).max(100),value:z.string().min(1).max(8192)})).max(16).parse(rows)){
    if(!/^[a-z0-9_-]+$/i.test(name)||/^(host|content-length|content-type|accept|connection|transfer-encoding|origin|proxy-.*|mcp-.*)$/i.test(name)||headers.has(name))throw Error('请求头名称无效或重复')
    headers.set(name,value)
  }
  return Object.fromEntries(headers)
}

export async function discover(record,grant,request,signal){
  return withMcp(['test'],()=>record,grant,request,signal,(_,resources)=>resources[0].list(),new Set(['test']))
}

/** Read current metadata without caching a previous tools/list result. */
async function catalog(client, options) {
  const names = new Set(), cursors = new Set(), tools = []
  let cursor
  do {
    options.signal.throwIfAborted()
    const page = await client.listTools(cursor ? {cursor} : {}, options)
    for (const tool of page.tools) {
      if (!tool.name || names.has(tool.name)) throw Error('MCP 工具名缺失或重复')
      names.add(tool.name)
      tools.push({name:tool.name, description:tool.description ?? tool.name, parameters:tool.inputSchema})
    }
    cursor = page.nextCursor
    if (tools.length > 1000 || cursor && cursors.has(cursor)) throw Error('MCP 工具列表超出限制')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return tools
}

/** Each Agent invocation owns its clients. Deferred connections open on the first lookup. */
export async function withMcp(keys, load, grant, request, signal, invoke, deferred = new Set()) {
  const clients = [], tools = new Map(), indirect = []
  async function connect(record) {
    signal.throwIfAborted()
    const config = await resolveMcp(record, grant, request, signal)
    if (!config.platformIdentity && !record.resource?.own && !record.tested && !record.localApproved)
      throw Error(record.resource?.workflowOnly?'请在「资源管理 → 本地 → MCP → 工作流依赖」中测试并保存 '+record.name+' v'+record.resource.version:'请先在本地资源详情中测试并确认此 MCP 服务')
    const privateHeaders = record.readHeaders ? await record.readHeaders() : {}
    const Transport = config.transport==='sse' ? SSEClientTransport : StreamableHTTPClientTransport
    const client = new Client({name:'zhishu',version:'1.0.0'})
    clients.push(client)
    const handshake = new AbortController()
    const transport = new Transport(new URL(config.url), {
      fetch: (url, init) => {
        if (config.platformIdentity ? String(url)!==config.url : new URL(url).origin!==new URL(config.url).origin) throw new Error('MCP 地址不匹配')
        const headers = new Headers(init?.headers)
        if(config.platformIdentity)headers.set('Authorization','Bearer ' + grant.token)
        else for(const [name,value] of Object.entries(privateHeaders))headers.set(name,value)
        // A GET stream carries many calls. Only bound its setup; each POST has its own deadline.
        const deadline = init?.method==='POST' ? AbortSignal.timeout(config.timeoutMs) : handshake.signal
        const combined = [signal, init?.signal, deadline].filter(Boolean)
        return fetch(url,{...init,headers,redirect:'error',signal:AbortSignal.any(combined)})
      },
    })
    const options = {signal,timeout:config.timeoutMs}
    const timer = setTimeout(()=>handshake.abort(),config.timeoutMs)
    try { await client.connect(transport, options) }
    finally { clearTimeout(timer) }
    return {serverName:config.serverName, list:()=>catalog(client,options),
      async call(name,args){
        try { return await client.callTool({name,arguments:args},undefined,options) }
        catch(error){
          signal.throwIfAborted()
          if(error.code===ErrorCode.RequestTimeout)
            throw new Error(name+' 调用超时（'+config.timeoutMs/1000+' 秒）',{cause:error})
          throw error
        }
      }}
  }
  try {
    for (const [index,key] of [...new Set(keys)].entries()) {
      const record = load(key)
      if (record.kind !== 'mcp') throw new Error('请选择已安装的 MCP')
      if (deferred.has(key)) {
        let pending
        const connection = () => pending ??= connect(record).catch(error=>{pending=undefined;throw error})
        indirect.push({id:key,name:record.name,kind:'mcp',
          description:record.resource?.description?.trim() || record.resource?.slug,
          list:async()=> (await connection()).list(),
          call:async(name,args)=> (await connection()).call(name,args)})
        continue
      }
      const server = await connect(record)
      for (const tool of await server.list()) {
        const name = 'mcp_' + (index + 1) + '_' + tool.name
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || tools.has(name)) throw new Error('平台 MCP 工具名称无效或重复')
        tools.set(name, {definition:{...tool,name},resourceId:key,toolName:tool.name,label:server.serverName + ' · ' + tool.name,call:args=>server.call(tool.name,args)})
        if (tools.size > 1000) throw Error('MCP 工具列表超出限制')
      }
    }
    return await invoke(tools, indirect)
  } finally {
    await Promise.allSettled(clients.map(client=>client.close()))
  }
}
