/** Exercise bounded historical payloads, expired cursors and split SSE frames without contacting a real service. */
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import {mountStudio} from '../src/runtime/studio.js'
import {openStudioDatabase, localTurns, savedStep, storeTimeline} from '../src/runtime/studio-db.js'
import {readEvents} from '../src/run-stream.js'

test('deleting the page boundary leaves earlier local messages readable and expanded data scoped to one execution',()=>{
  const db=openStudioDatabase(':memory:')
  const id=randomUUID(),conversation=randomUUID()
  const step=randomUUID(),other=randomUUID(),payload='x'.repeat(480*1024)
  try{
    const insert=db.prepare('INSERT INTO previews(id,draft,started,body) VALUES(?,?,?,?)')
    for(let i=0;i<21;i++){
      const run=randomUUID()
      const steps=[
        {id:step,node_id:'code',title:'Code',state:'succeeded',node_run_result:{outputs:{payload}},activity:[]},
        {id:other,node_id:'code',title:'Code',state:'succeeded',node_run_result:{outputs:{value:i}},activity:[]},
      ]
      insert.run(run,id,i,JSON.stringify({id:run,local:true,state:'succeeded',conversation_id:conversation,
        inputs:{'sys.query':String(i)},outputs:{answer:'OK'},steps}))
      if(i!==20)storeTimeline(db,run,steps)
    }
    const page=localTurns(db,{id,conversation})
    assert.equal(page.items.length,20)
    assert(Buffer.byteLength(JSON.stringify(page))<20000)
    const newest=page.items.at(-1)
    assert.equal(savedStep(db,{run:newest.runId,execution:step}).outputs.payload,payload)
    assert.equal(savedStep(db,{run:newest.runId,execution:other}).outputs.value,20)
    assert.throws(()=>savedStep(db,{run:newest.runId,execution:randomUUID()}),/执行记录/)
    db.prepare('DELETE FROM previews WHERE id=?').run(page.next.id)
    assert.equal(db.prepare('SELECT count(*) AS n FROM preview_chat').get().n,20)
    assert.deepEqual(localTurns(db,{id,conversation,before:page.next}).items.map(row=>row.query),['0'])
  }finally{db.close()}
})

test('a split UTF-8 frame is received once, and the terminal event closes a hanging connection',async()=>{
  const data=new TextEncoder().encode('event: status\r\ndata: {"state":"succeeded","title":"完成"}\r\n\r\n')
  const received=[]
  let closed=false
  const open=()=>new ReadableStream({
    start(controller){for(const byte of data)controller.enqueue(Uint8Array.of(byte))},
    cancel(){closed=true},
  })
  await readEvents(open,AbortSignal.timeout(3000),(type,item)=>received.push([type,item]),()=>received.length>0)
  assert.deepEqual(received,[['status',{state:'succeeded',title:'完成'}]])
  assert.equal(closed,true)
})

test('another Harness instance reports ownership, then replays the persisted completion without a second model request',async()=>{
  const prior=process.env.DSH_HOME
  const location=mkdtempSync(join(tmpdir(),'zs-reconnect-'))
  process.env.DSH_HOME=location
  let count=0
  const awaiting=Promise.withResolvers()
  const factory=mountStudio({effect(){},skills:{register:()=>()=>{}}})
  const grant=()=>({base:'http://fixture.invalid',controller:new AbortController(),user:{id:'u'},
    catalog:[{id:'fixture',input:['text']}],adapter:{prepareCall:async()=>({async *stream(){
      count++
      yield {type:'text-delta',text:'Hello'}
      await awaiting.promise
      yield {type:'text-delta',text:' world'}
      yield {type:'finish',reason:{kind:'stop'}}
    }})}})
  const owner=factory.open(grant()),observer=factory.open(grant())
  try{
    const draft=await owner.invoke({action:'create',name:'Replay',template:'basicChat'})
    const run=await owner.invoke({action:'debug',id:draft.id,hash:draft.hash,inputs:{'sys.query':'Hello'}})
    const stream=await owner.invoke({action:'stream',run},AbortSignal.timeout(5000))
    let current
    for await(const packet of stream.body.pipeThrough(new TextDecoderStream())){
      const frame=JSON.parse(packet.slice(6))
      assert.equal(frame.state,'running',frame.error)
      if(frame.agentRounds?.length)current=frame.agentRounds[0]
      if(frame.events.some(event=>event.name==='AnswerChunk'))break
    }
    assert.equal(current.round,1)
    assert.equal(current.elapsed,undefined)
    await assert.rejects(observer.invoke({action:'stream',run}),{status:409})
    awaiting.resolve()
    const replay=await owner.invoke({action:'stream',run},AbortSignal.timeout(5000))
    await replay.text()
    const recovered=await observer.invoke({action:'stream',run})
    const frame=JSON.parse((await recovered.text()).slice(6))
    assert.equal(frame.state,'succeeded')
    assert.equal(frame.outputs.answer,'Hello world')
    assert.equal(frame.agentRounds.length,1)
    const [round]=frame.agentRounds
    assert.deepEqual([round.id,round.attempt,round.round,round.callIndices,round.reasoning],[current.id,1,1,[],undefined])
    assert(round.elapsed>=0)
    assert(frame.events.some(e=>e.name==='NodeRunSucceededEvent'))
    assert.equal(count,1)
  }finally{
    awaiting.resolve()
    observer.close();owner.close()
    if(prior===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=prior
    rmSync(location,{recursive:true,force:true})
  }
})
