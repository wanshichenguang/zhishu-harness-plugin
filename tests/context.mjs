import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../host.js'

const home = mkdtempSync(join(tmpdir(), 'zhishu-context-'))
process.env.DSH_HOME = home
process.env.ZHISHU_PLATFORM_URL = 'http://127.0.0.1:12345'
const routes = new Map(), dispose = [], events = []
const session = { get seq() { return events.length }, eventAt:seq=>events[seq] }
const other = { source:{kind:'time-context',form:'snapshot'} }
const decision = {kind:'continue',messages:[other]}
const stub = {register() { return ()=>{} }}
let preStep
const ctx = {
  effect:fn=>dispose.push(fn()),
  on(name, fn) { if(name==='agent/pre-step') preStep=fn },
  skills:stub, tools:stub,
  credentials:{ async readRecord(){}, async modifyRecord(){}, async deleteRecord(){} },
  connection:{fetch:{register(handler){routes.set(handler.path,handler);return ()=>routes.delete(handler.path)}}},
}
const original = globalThis.fetch
const replies = {
  '/auth/login':{user:{id:1,email:'qa@example.test',display_name:'QA'},access_token:'fake-token'},
  '/models':[], '/quota':{windows:[]}, '/auth/logout':{},
}
globalThis.fetch = async url => Response.json({code:0,data:replies[url.split('/api/v1/client')[1]]})
async function account(action) {
  const response = await routes.get('/api/zhishu/account').fetch(new Request('http://localhost/', {
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,email:'qa@example.test',password:'test-only'}),
  }))
  assert.equal(response.status,200)
}
async function step(number=1, signal=new AbortController().signal, next=decision) {
  return preStep({agent:{session},step:number,signal},async()=>next)
}
async function turn(expected) {
  events.push({type:'turn/start'})
  const reply = await step()
  assert.equal(reply.messages.length,2)
  assert.equal(reply.messages[0],other)
  const msg = reply.messages[1], text = msg.content[0].text
  assert.deepEqual(msg.source,{kind:'zhishu-context',form:'snapshot',sections:[{name:'zhishu-context',text}]})
  assert.match(text,expected)
  assert.doesNotMatch(text,/qa@example|fake-token|test-only/)
  events.push({type:'user/message',data:msg})
  assert.equal(await step(),decision)
  assert.equal(await step(2),decision)
}
try {
  apply(ctx)
  const reject = {kind:'reject'}
  assert.equal(await step(1,undefined,reject),reject)
  assert.equal(await step(1,AbortSignal.abort()),decision)
  await turn(/智枢账号未登录/)
  events.push({type:'turn/end'},{type:'turn/start'})
  assert.equal(await step(),decision)
  await account('login')
  await turn(/智枢账号已登录/)
  for(let i=0;i<4;i++){
    events.push({type:'turn/end'},{type:'turn/start'},{type:'user/message',data:other})
    assert.equal(await step(),decision)
  }
  const resume = log => preStep({agent:{session:{seq:log.length,eventAt:i=>log[i]}},
    step:1,signal:new AbortController().signal},async()=>decision)
  assert.equal(await resume(events),decision)
  const newTurn=[{type:'turn/start'}]
  const fresh=await resume(newTurn)
  assert.equal(fresh.messages[1].role,'user')
  const old={...fresh.messages[1],content:[{type:'text',text:'旧版能力说明'}]}
  const outdated=[{type:'user/message',data:old},...newTurn]
  assert.equal((await resume(outdated)).messages[1].content[0].text,fresh.messages[1].content[0].text)
  assert.equal(await step(1,undefined,fresh),fresh)
  await account('logout')
  await turn(/智枢账号未登录/)
  events.push({type:'turn/end'},{type:'turn/start'})
  assert.equal(await step(),decision)
  console.log('Stable turns, resume, new sessions, capability text, login transitions and cancellation verified')
} finally {
  for (const cleanup of dispose.reverse()) cleanup()
  globalThis.fetch = original
  rmSync(home,{recursive:true,force:true})
}
