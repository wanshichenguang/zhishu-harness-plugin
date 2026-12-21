import Ajv from 'ajv'
import { z } from 'zod'

const strings = z.record(z.string(), z.string()).default({})
const definition = z.strictObject({
  name:z.string().min(1).max(120), description:z.string().max(4000),
  input_schema:z.object({type:z.literal('object')}).loose(),
  request:z.strictObject({
    url:z.url(), method:z.enum(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']),
    headers:strings, query:strings, body:z.json().optional(),
  }),
})
const placeholder = /\{\{([a-zA-Z_]\w*)\}\}/g

function destination(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('预览仅支持不含登录信息的 HTTPS 地址')
  return url
}

async function request(url, method, headers, body, signal, timeoutMs, limit) {
  for (const [key,value] of headers) {
    if (/auth|cookie|token|secret|credential|api[-_]key|^(host|content-length|connection|transfer-encoding)$/i.test(key)
        || value.includes('$' + '{')) throw new Error('该请求头不能用于工作流预览：' + key)
  }
  const response = await fetch(url, {method,headers,body,signal:AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]),
    redirect:'error',credentials:'omit'})
  const chunks = []
  let size = 0
  if (response.body) for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) throw new Error('HTTP 响应过长')
    chunks.push(chunk)
  }
  return { status:response.status, bytes:Buffer.concat(chunks),
    headers:[...response.headers].filter(([name])=>name!=='set-cookie') }
}

/** Execute a graph HTTP node only after the user has reviewed its destination. */
export async function httpNode(payload, signal, approve, limit) {
  const url = destination(payload.url)
  const headers = new Headers(payload.headers)
  if (!payload.ssl_verify) throw new Error('预览需要启用证书校验')
  if (!await approve(payload.method + ' ' + url.origin, {path:url.pathname, query:[...url.searchParams.keys()]},signal)) {
    throw new Error('已拒绝 HTTP 请求')
  }
  const timeout = payload.timeout?.length ? Math.min(90000, Math.max(1,...payload.timeout)*1000) : 30000
  const body = payload.body ? Buffer.from(payload.body,'base64') : undefined
  const result = await request(url,payload.method,headers,body,signal,timeout,limit)
  return {status:result.status,headers:result.headers,body:result.bytes.toString('base64')}
}

/** Render only the parameterized fields of the installed HTTP definition. */
export function bindHttp(record, name, signal, limit) {
  if (record.kind !== 'tool') throw new Error('请选择已安装的 HTTP 工具')
  const spec = definition.parse(JSON.parse(record.content))
  const options = spec.request
  const base = destination(options.url)
  if (base.search || base.origin.includes('{{')) throw new Error('HTTP 模板不能修改服务地址，查询参数请使用 query')
  const validate = new Ajv({strict:false,ownProperties:true}).compile(spec.input_schema)
  return {
    description:spec.description,
    definition:{name,description:spec.name + ': ' + spec.description,parameters:spec.input_schema},
    label:spec.name + ' · ' + options.method + ' ' + base.origin,
    async call(args) {
      if (!validate(args)) throw new Error('HTTP 工具参数不匹配：' + validate.errors[0].message)
      function get(key) {
        if (!Object.hasOwn(args,key)) throw new Error('缺少参数：' + key)
        return args[key]
      }
      function render(text,path=false) {
        return text.replace(placeholder, (_,key)=>{
          const value = get(key)
          if (value !== null && typeof value === 'object') throw new Error('请传入标量参数：' + key)
          if (path && (value === '.' || value === '..')) throw new Error('无效路径参数')
          return path ? encodeURIComponent(String(value)) : String(value)
        })
      }
      function substitute(value) {
        if (typeof value === 'string') {
          const match = /^\{\{([a-zA-Z_]\w*)\}\}$/.exec(value)
          return match ? get(match[1]) : render(value)
        }
        if (Array.isArray(value)) return value.map(substitute)
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,substitute(v)]))
        return value
      }
      const url = destination(render(options.url,true))
      if (url.origin !== base.origin) throw new Error('HTTP 请求地址发生变化')
      for (const [k,v] of Object.entries(options.query)) {
        const key=/^\{\{([a-zA-Z_]\w*)\}\}$/.exec(v)?.[1]
        if (key && Object.hasOwn(spec.input_schema.properties??{},key) && !Object.hasOwn(args,key)) continue
        url.searchParams.set(k,render(v))
      }
      const headers = new Headers()
      for (const [k,v] of Object.entries(options.headers)) headers.set(k,render(v))
      const body = JSON.stringify(substitute(options.body))
      if (body && !headers.has('content-type')) headers.set('Content-Type','application/json')
      const result = await request(url,options.method,headers,body,signal,30000,limit)
      return {structuredContent:{status:result.status,body:result.bytes.toString('utf8')}}
    },
  }
}
