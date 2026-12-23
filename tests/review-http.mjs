import assert from 'node:assert/strict'
import {test} from 'node:test'
import {httpNode as render} from '../src/runtime/workflow-native-nodes-host.ts'
import {httpNode} from '../src/runtime/http.js'
import {reviewQueue} from '../src/runtime/human-review.js'

function start(data,vars={}) {
  const queue=new Map(), trace={}, controller=new AbortController()
  const review=reviewQueue(queue,()=>{},()=>{})
  const request=render({
    method:'post',url:'https://example.invalid/submit',
    body:{type:'json',data:'{"message":"原文"}'},...data,
  },{
    read:path=>vars[path.join('.')],
    call:(service,payload)=>{
      assert.equal(service,'http')
      return httpNode(payload,controller.signal,review,4096,trace)
    },
  })
  const entry=[...queue.values()][0]
  assert(entry)
  return {queue,trace,request,controller,view:entry.view,
    approve:patch=>entry.decide([{id:'1',action:'approve',patch}]),
    reject:()=>entry.decide([{id:'1',action:'reject',reason:'重新拟定'}])}
}

test('HTTP review keeps the destination locked and validates edits before the single request',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url.origin,'https://example.invalid')
    assert.equal(url.pathname,'/submit')
    assert.deepEqual([...url.searchParams],[['group','1'],['group','2 & 3'],['token','private-1'],['extra','private-2']])
    assert.deepEqual(JSON.parse(options.body.toString()),{message:'修改后'})
    assert.equal(options.headers.get('x-detail'),'private-3')
    return new Response('完成',{status:201,headers:{'X-Test':'ok','Set-Cookie':'ignored'}})
  })
  const job=start({headers:'X-Detail: {{#env.header#}}',
    params:'group: 1\ngroup: 2\ntoken: private-1\nextra: {{#env.part#}}'},{
    'env.header':'private-3','env.part':'private-2',
  })
  assert.doesNotMatch(JSON.stringify(job.view),/private-|X-Detail/i)
  assert.equal(job.view.fields.find(f=>f.key==='body').widget,'textarea')
  for (const key of ['method','host','path','query_2','query_3']) {
    assert.throws(()=>job.approve({[key]:'changed'}),/不允许修改/)
  }
  assert.throws(()=>job.approve({body:'bad JSON'}),/有效 JSON/)
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(job.queue.size,1)
  job.approve({query_1:'2 & 3',body:'{"message":"修改后"}'})
  const result=await job.request
  assert.equal(result.outputs.status_code,201)
  assert.equal(result.outputs.body,'完成')
  assert.equal(result.outputs.headers['x-test'],'ok')
  assert.equal(result.outputs.headers['set-cookie'],undefined)
  assert.doesNotMatch(JSON.stringify([job.trace,result.processData]),/private-/)
  assert.equal(fetch.mock.callCount(),1)
})

test('environment destinations and sensitive bodies stay private; rejected and cancelled cards never fetch',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected request'))
  const job=start({url:'https://{{#env.site#}}/private-path?q=private-query',
    body:{type:'raw-text',data:'{{#env.data#}}'}},{'env.site':'private-host.invalid','env.data':'private-data'})
  assert.doesNotMatch(JSON.stringify(job.view),/private-/)
  job.reject()
  await assert.rejects(job.request,/已退回/)
  const cancelled=start({body:{type:'json',data:'{"account":{"password":"private-value"}}'}})
  assert.doesNotMatch(JSON.stringify(cancelled.view),/private-value/)
  cancelled.controller.abort()
  await assert.rejects(cancelled.request,{name:'AbortError'})
  assert.equal(fetch.mock.callCount(),0)
})
