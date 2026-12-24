import { createContext } from 'react'

/** Resolve the active session at run time, even when the studio panel stays mounted. */
export const CurrentSession = createContext(() => undefined)

/** The UI sends account-scoped requests through the Harness host. */
async function post(route, payload, signal, stream=false) {
  const response=await fetch('/api/zhishu/'+route,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal,redirect:'error',
  })
  if(!response.ok){
    const error=await response.json().catch(()=>null)
    throw Object.assign(new Error(error?.message||'HTTP '+response.status),{status:response.status})
  }
  if (payload.path?.endsWith('/artifacts.zip')) {
    if (!response.headers.get('content-type')?.startsWith('application/zip')) throw new Error('Invalid ZIP')
    return response.blob()
  }
  return stream?response.body:response.json()
}

export function call(method,path,body,signal){
  return post('platform',{method,path,body},signal,path.split('?')[0].endsWith('/events'))
}

export function studio(action,fields={},signal){
  return post('studio',{...fields,action},signal,action==='stream')
}
