import {browserActions} from './browser-actions.js'

export function redactTrace(key,value) {
  return /password|secret|authorization|base64|cookie|api[_-]?key|(^|_)token$|accessToken|refreshToken/i.test(key)?'…':value
}

// Arguments arrive as JSON strings, so the normal trace replacer cannot mask their nested keys.
export function toolDetail({name,arguments:raw,result,error}) {
  let params=raw
  if(typeof raw==='string') {
    try { params=JSON.parse(raw) }
    catch { params='…' }
  }
  if(name==='zhishu_browser' && params?.action==='type')params={...params,text:'…'}
  return JSON.parse(JSON.stringify({name,arguments:params,result:error && result===undefined?{error}:result},redactTrace))
}

/** Read the action selected through a direct MCP binding or the deferred tool directory. */
export function toolSummary(name, raw, result) {
  let params=raw
  if(typeof raw==='string'){
    try { params=JSON.parse(raw) }
    catch { params=null }
  }
  if((name==='mcp_tool' || name==='functions_exec' && params?.action==='call') && typeof params?.tool==='string'){
    name=params.tool
    params=params.arguments??params
  }
  const kind=name.split(' · ').at(-1).replace(/^mcp_\d+_/,'')
  const action=params?.action??result?.inferredAction
  if(kind==='zhishu_browser' && browserActions.includes(action)) {
    const url=typeof params.url==='string' && params.url.split(/[?#]/)[0]
    const hint=[params.page,url || params.selector || params.region || params.key]
      .filter(item=>typeof item==='string').join(' · ').slice(0,320)
    return {kind:kind+'.'+action,hint}
  }
  const value=kind==='web_fetch'?params?.url:kind==='generate_image'?params?.prompt:
    kind==='exec_command'?params?.command:params?.query??params?.path??params?.url??params?.tool
  return {kind,hint:typeof value==='string'?value.trim().replace(/\s+/g,' ').slice(0,320):''}
}

export function toolFailed(result) {
  const response=result?.approvedChanges?result.result:result
  return !!(result?.error || result?.isError || result?.timed_out || result?.cancelled ||
    typeof response?.status==='number' && response.status>=400 && typeof response.body==='string' ||
    Array.isArray(result?.results) && result.results.some(row=>['failed','unknown','rejected'].includes(row?.status)) ||
    typeof result?.exitCode==='number' && result.exitCode!==0)
}
