import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {parse} from 'yaml'
import {workflowGraph,workflowNodeGraph} from '../src/runtime/workflow-graph.ts'
import {runNativeGraph} from '../src/runtime/workflow-native-engine.ts'
import {collectWorkflowPublication,remapSharedWorkflow} from '../src/runtime/workflow-publication.ts'
import {publicationPlan} from '../src/runtime/dependencies.js'

const review={type:'dsh-human-review',execute:false,items:'{{#start.rows#}}',review:{unit:'笔',fields:[
  {key:'name',editable:false},{key:'qty',label:'数量'}
]}}
const mcp=randomUUID(), http=randomUUID()
const agent={type:'dsh-agent',task:'复核',model:{provider:'platform',name:'test'},max_steps:3,timeout_seconds:60,
  approval:'allow',execution:{environment:'sandbox',sandbox:'platform'},
  resources:{skill:[],workflow:[],prompt:[],tool:[http],mcp:[mcp]},deferred_resources:[mcp],
  tool_reviews:[{resource_id:http},{resource_id:mcp,tool_name:'send_mail'}]}
const retry_config={retry_enabled:true,max_retries:1,retry_interval:10}
function source(data,answer='{{#check.count#}} / {{#check.approved.0.qty#}}') {
  const nodes=[
    {id:'start',data:{type:'start',variables:[{variable:'rows',type:'array'}]}},
    {id:'check',data},{id:'reply',data:{type:'answer',answer}}
  ]
  const edges=[{source:'start',target:'check'},{source:'check',target:'reply'}]
  return JSON.stringify({kind:'app',version:'0.7.0',app:{name:'人机协作',mode:'advanced-chat'},workflow:{graph:{nodes,edges}}})
}
const input={rows:[{name:'单据',qty:1,meta:{tags:['{{#sys.query#}}',false]}},{name:'采购',qty:3}]}
const options={inputs:input,event(){},outputBytes:100000,iterationItems:100,parallelism:2,signal:new AbortController().signal}

test('review preserves typed rows and downstream data in graph and single-node runs',async()=>{
  const graph=workflowGraph(source(review),input,true)
  const single=workflowNodeGraph(source(review),'check',true)
  const call=async(id,execution,service,payload)=>{
    assert.equal(id,'check')
    assert.equal(service,'review')
    assert.deepEqual(payload,{items:input.rows})
    return {approved:[{...input.rows[0],qty:5}],rejected:[input.rows[1]],count:1,results:[]}
  }
  assert.equal((await runNativeGraph(graph,{...options,call})).answer,'1 / 5')
  const out=await runNativeGraph(single,{...options,call,node:'check',pool:[{selector:['start','rows'],value:JSON.stringify(input.rows)}]})
  assert.equal(out.approved[0].qty,5)
  assert.equal(out.rejected[0].qty,3)
  const literal=workflowNodeGraph(source({...review,items:'{"qty":4}'}),'check',true)
  const value=await runNativeGraph(literal,{...options,node:'check',async call(id,exec,service,{items}){return {approved:items}}})
  assert.deepEqual(value.approved,[{qty:4}])
})

test('invalid or empty review input never dispatches the tool; valid review runs on both targets',async()=>{
  const emptyGraph=workflowNodeGraph(source({...review,items:'[]'}),'check',true)
  const call=async()=>assert.fail('empty lists must not dispatch review')
  assert.deepEqual(await runNativeGraph(emptyGraph,{...options,node:'check',call}),{approved:[],rejected:[],results:[],count:0})
  const draft=source({...review,items:''})
  assert.doesNotThrow(()=>workflowGraph(draft,{},false,'save'))
  for(const bad of [{items:''},{items:'{"q":"{{#sys.query#}}"}'},{items:'[1]'},{items:'null'},{execute:true},
    {items:JSON.stringify(Array(101).fill({}))},{review:{fields:[{key:'x'},{key:'x'}]}},{retry_config}]){
    assert.throws(()=>workflowGraph(source({...review,...bad}),{},true))
    assert.throws(()=>workflowNodeGraph(source({...review,...bad}),'check',true))
  }
  assert.throws(()=>workflowGraph(source({...review,items:'{{#reply.answer#}}'}),input,true),/upstream/)
  assert.doesNotThrow(()=>workflowGraph(source(review),input,false))
  assert.doesNotThrow(()=>workflowNodeGraph(source(review),'check',false))
})

test('reviewed Agent resources must be mounted once by tool name, even when deferred',()=>{
  const toSource=data=>source(data,'{{#check.text#}}')
  assert.doesNotThrow(()=>workflowGraph(toSource(agent),{},true))
  assert.doesNotThrow(()=>workflowGraph(toSource(agent),{},false))
  assert.doesNotThrow(()=>workflowNodeGraph(toSource(agent),'check',false))
  const [tool,mail]=agent.tool_reviews
  for(const bad of [{tool_reviews:[{resource_id:mcp}]},{tool_reviews:[{...tool,tool_name:'send_mail'}]},
    {tool_reviews:[{resource_id:'missing'}]},{tool_reviews:[mail,mail]},{retry_config}]) {
    assert.throws(()=>workflowGraph(toSource({...agent,...bad}),{},true))
    assert.throws(()=>workflowNodeGraph(toSource({...agent,...bad}),'check',true))
  }
  assert.doesNotThrow(()=>workflowGraph(toSource({...agent,tool_reviews:[]}),{},false))
})

test('templates remap reviewed resources and hosted publication retains review policies',async()=>{
  const workflowId=randomUUID(), newId=randomUUID()
  const bound={...review,execute:true,review:agent.tool_reviews[1]}
  const resource={kind:'mcp',name:'信箱',settings:{},content:'{"mcpServers":{"mail":{"url":"https://example.org/mcp","transport":"sse"}}}',resource:{id:'10',state:'published',sha256:'0'.repeat(64)}}
  const load=key=>key===mcp?resource:{...resource,kind:'tool',content:'{"request":{}}',name:'采购'}
  for(const node of [agent,bound]){
    const content=source(node)
    const plan=publicationPlan({id:workflowId,content},'owner',{resource:load,configure:async()=>{},attachSkills:async(_,source)=>source})
    assert.equal(plan.preview.review,true)
    const published=await plan.execute(plan.preview.confirmation)
    assert.equal(published.review_required,true)
    const live=parse(published.source).workflow.graph.nodes[1].data
    assert.deepEqual(live.tool_reviews??live.review,node.tool_reviews??node.review)
    const remapped=remapSharedWorkflow(content,new Map([[mcp,newId]]))
    const data=parse(remapped).workflow.graph.nodes[1].data
    if(node===agent){
      assert.deepEqual(data.resources.mcp,[newId])
      assert.deepEqual(data.deferred_resources,[newId])
      assert.equal(data.tool_reviews[1].resource_id,newId)
    }else assert.equal(data.review.resource_id,newId)
  }
  const snapshot=await collectWorkflowPublication(workflowId,source(bound),async key=>{
    assert.equal(key,mcp)
    return resource
  },async (_,text)=>text,false)
  assert.deepEqual(snapshot.resources.map(row=>row.id),[mcp])
})

test('hosted HTTP waits for confirmation once; a local browser cannot silently disappear',async()=>{
  const wf=randomUUID()
  const http=await collectWorkflowPublication(wf,source({type:'http-request',method:'get',url:'https://example.org',retry_config}),async()=>assert.fail(),async(_,text)=>text)
  const data=parse(http.source).workflow.graph.nodes[1].data
  assert.equal(http.review_required,true)
  assert.equal(data.dsh.review,true)
  assert.equal(data.retry_config,undefined)
  for(const node of [{type:'dsh-browser'},{...agent,browser:true}]){
    assert.throws(()=>publicationPlan({id:wf,content:source(node)},'signed-in',{}),/本机 Chrome/)
  }
  const browser=source({type:'dsh-browser'})
  for (const access of ['cloud','market']) {
    const plan=publicationPlan({id:wf,content:browser},access,{localStore:{template:()=>null}})
    assert.equal(plan.preview.browser,true)
  }
})
