/** Main Harness callers see pending counts, never the review cards or decision actions. */
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {runOperation} from '../src/runtime/operation-runs.js'

const id=randomUUID(),run_id=randomUUID(),version_id=randomUUID()
const target='hosted'
const endpoint='/workflow-apps/'+id+'/runs/'+run_id
const status={id:run_id,version_id,state:'running'}
const frame=(event,data)=>'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'

test('pending review wakes hosted run, result and trace before the next status event', {timeout:3000},async()=>{
  for(const action of ['run','result','trace']){
    const requests=[]
    let cancelled=false
    async function request(path,method){
      requests.push([method,path])
      if(method==='POST')return {id:run_id,state:'queued'}
      if(path===endpoint)return status
      assert.equal(path,endpoint+'/events')
      const text=frame('workflow',{data:{index:1,node:{id:'prepare'}}})+
        frame('review',{pending:5,rows:['private']})
      return new ReadableStream({
        start(controller){
          controller.enqueue(new TextEncoder().encode(text.slice(0,-3)))
          controller.enqueue(new TextEncoder().encode(text.slice(-3)))
        },
        cancel(){cancelled=true},
      })
    }
    const result=await runOperation({action,id,target,run_id,wait_ms:30000},{request,signal:new AbortController().signal})
    assert.equal(cancelled,true)
    assert.equal(result.pending_review_count,5)
    assert.equal(result.needs_interaction,true)
    assert.equal(result.state,'running')
    assert.equal(result.version_id,version_id)
    assert.equal(result.run_id??result.id,run_id)
    assert(!JSON.stringify(result).includes('private'))
    if(action==='trace'){
      assert.equal(result.trace_incomplete,true)
      assert.equal(result.steps[0].id,'prepare')
    }
    assert.deepEqual(requests,[
      ...(action==='run'?[['POST','/workflow-apps/'+id+'/runs']]:[]),
      ['GET',endpoint+'/events'],['GET',endpoint],
    ])
  }
})

test('an explicit zero clears pending counts and does not cut off later output',async()=>{
  const response=new Response(frame('review',{pending:0})+frame('status',{...status,state:'succeeded',outputs:{answer:'done'}}))
  const result=await runOperation({action:'result',id,target,run_id,wait_ms:5000},{
    request:async()=>response.body,signal:new AbortController().signal,
  })
  assert.equal(result.outputs.answer,'done')
  assert.equal(result.pending_review_count,0)
  assert.equal(result.needs_interaction,false)
})

test('a cancellation invalidates an in-flight review notification',async()=>{
  const result=await runOperation({action:'result',id,target,run_id,wait_ms:5000},{
    request:async path=>path===endpoint?{...status,cancel_requested:true}:new Response(frame('review',{pending:2})).body,
    signal:new AbortController().signal,
  })
  assert.equal(result.pending_review_count,0)
  assert.equal(result.needs_interaction,false)
})

test('a non-waiting result does not subscribe or guess the hosted review count',async()=>{
  const requests=[]
  const result=await runOperation({action:'result',id,target,run_id},{
    request:async path=>{requests.push(path);return status},signal:new AbortController().signal,
  })
  assert.deepEqual(requests,[endpoint])
  assert(!('pending_review_count' in result))
  assert(!('needs_interaction' in result))
})

test('local reads wake when a review opens and count only remaining rows across cards', {timeout:3000},async()=>{
  const conversation_id=randomUUID()
  const run={draft:id,result:{state:'running'},hash:version_id,approvals:new Map(),listeners:new Set(),summary:()=>({conversation_id})}
  const env={runs:new Map([[run_id,run]]),signal:new AbortController().signal}
  const pending=runOperation({id,run_id,action:'result',wait_ms:30000},env)
  const first={view:{rows:['private','another']}}
  run.approvals.set('first',first)
  run.approvals.set('second',{view:{rows:['private']}})
  for(const notify of run.listeners)notify()
  assert.deepEqual(await pending,{run_id,version_id,conversation_id,state:'running',pending_review_count:3,needs_interaction:true})
  assert.equal(run.listeners.size,0)
  first.view.rows.pop()
  const result=await runOperation({id,run_id,action:'trace'},env)
  assert.deepEqual(result,{run_id,version_id,conversation_id,state:'running',pending_review_count:2,needs_interaction:true})
  assert.equal(run.listeners.size,0)
})
