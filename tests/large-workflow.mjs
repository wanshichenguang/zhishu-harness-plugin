/** Execute real graphs against the built desktop plugin in a disposable workspace. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountStudio } from '../studio.js'

const root=mkdtempSync(join(tmpdir(),'zhishu-large-'))
process.env.DSH_HOME=root
const studio=mountStudio({effect(){}}).open({base:'http://example.test',controller:new AbortController(),user:{id:'qa'},catalog:[]})
const call=(action,params)=>studio.invoke({action,...params},AbortSignal.timeout(30000))
const edge=(source,target)=>({id:source+'-'+target,type:'custom',source,target,sourceHandle:'source',targetHandle:'target'})
const node=(id,data)=>({id,type:'custom',position:{x:0,y:0},data:{title:id,...data}})
function chain(count){
  const nodes=[node('start',{type:'start',variables:[]})]
  for(let i=1;i<count-1;i++) nodes.push(node('n'+i,{type:'variable-aggregator',output_type:'string',
    variables:[i===1?['sys','query']:['n'+(i-1),'output']]}))
  nodes.push(node('answer',{type:'answer',answer:'{{#'+nodes.at(-1).id+'.output#}}'}))
  const edges=nodes.slice(1).map((next,i)=>edge(nodes[i].id,next.id))
  return {nodes:nodes.reverse(),edges}
}
async function execute(target,inputs) {
  const run=await call(target.version?'runVersion':'debug',{...target,inputs})
  const frames=await call('stream',{run})
  const events=[]
  for await(const chunk of frames.body.pipeThrough(new TextDecoderStream())){
    const frame=JSON.parse(chunk.slice(6))
    events.push(...frame.events)
    if(frame.state!=='running'){
      assert.equal(frame.state,'succeeded',frame.error)
      return {run,events,outputs:frame.outputs}
    }
  }
  assert.fail('Missing terminal event')
}
try {
  const draft=await call('create',{template:'blankChat',name:'Large graph'})
  const save=async graph=>{
    draft.document.workflow.graph=graph
    draft.hash=(await call('save',draft)).hash
    return {id:draft.id,hash:draft.hash}
  }
  const saved=await save(chain(600))
  await assert.rejects(call('publicationDependencies',{...saved,access:'owner'}),/平台托管.*100/)
  const {version}=await call('publish',{...saved,access:'local'})
  const started=performance.now()
  const result=await execute({id:draft.id,version},{'sys.query':'verified'})
  assert.equal(result.outputs.answer,'verified')
  assert.equal(result.events.filter(e=>e.name==='NodeRunSucceededEvent').length,600)
  assert.equal((await call('trace',{id:draft.id,run:result.run})).steps.length,600)
  console.log('600 nodes, saved version, full trace:',Math.round(performance.now()-started),'ms')
  const graph=chain(1000)
  const preview=await execute(await save(graph),{'sys.query':'last'})
  assert.equal(preview.outputs.answer,'last')
  await assert.rejects(call('debug',{...await save(chain(1001)),inputs:{}}),/1000/)
  const dense=chain(600)
  dense.edges.push(...Array.from({length:2402},()=>edge('start','answer')))
  await assert.rejects(call('debug',{...await save(dense),inputs:{}}),/3000/)
  const rounds={
    nodes:[
      node('start',{type:'start',variables:[{type:'array',variable:'items'}]}),
      node('batch',{type:'iteration',start_node_id:'in',iterator_selector:['start','items'],output_selector:['part4','output'],is_parallel:true,parallel_nums:4}),
      node('in',{type:'iteration-start',iteration_id:'batch'}),
      ...Array.from({length:5},(_,i)=>node('part'+i,{type:'variable-aggregator',iteration_id:'batch',output_type:'string',
        variables:[i?['part'+(i-1),'output']:['batch','item']]})),
      node('answer',{type:'answer',answer:'{{#batch.output#}}'}),
    ],
    edges:[edge('start','batch'),edge('batch','answer'),...Array.from({length:5},(_,i)=>edge(i?'part'+(i-1):'in','part'+i))],
  }
  const batch=await save(rounds)
  const local=await call('publish',{...batch,access:'local'})
  const items=Array.from({length:600},(_,i)=>'result-'+i)
  const many=await execute({id:draft.id,version:local.version},{items,'sys.query':'batch'})
  assert.match(many.outputs.answer,/result-599/)
  const log=await call('trace',{id:draft.id,run:many.run})
  const view=await call('localTurns',{id:draft.id,version:local.version,conversation:log.conversation_id})
  const rows=view.items[0].traces
  const group=rows.find(row=>row.node_id==='batch')
  assert.equal(group.roundLimit,600)
  const child=rows.filter(row=>row.parentExecution===group.id)
  assert.equal(child.length,3000)
  assert.equal(new Set(child.map(row=>row.iteration.index)).size,600)
  console.log('Parallel iterations and history:',rows.length,'steps across',group.roundLimit,'rounds')
} finally {
  studio.close()
  rmSync(root,{recursive:true,force:true})
}
