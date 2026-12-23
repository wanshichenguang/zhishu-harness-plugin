/** Browser actions participate in graph data flow without asking a model to read or operate the page. */
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import {exportWorkflowDsl,normalizeWorkflowDocument,readWorkflowDsl} from '../src/runtime/workflow-dsl.ts'
import {workflowGraph, workflowNodeGraph} from '../src/runtime/workflow-graph.ts'
import {resolveBrowserNode, parseBrowserNode} from '../src/runtime/workflow-browser.ts'
import {runNativeGraph} from '../src/runtime/workflow-native-engine.ts'
import {WorkflowNodeFailure} from '../src/runtime/workflow-failure.ts'

const input={port:'上海'}
const start={id:'start',data:{type:'start',variables:[{variable:'port',type:'text-input',required:true}]}}
const link=(source,target,sourceHandle='source')=>({source,target,sourceHandle})
const schedule={type:'dsh-browser',page:'main',actions:[
  {action:'open_tab',url:'https://shipping.example/schedules'},
  {action:'type',selector:'#origin',text:'{{#start.port#}}'},
  {action:'click',selector:'#search'},
  {action:'wait',selector:'#schedule',state:'visible'},
  {action:'read',selector:'#total',field:'voyages',value_type:'number'},
  {action:'extract_table',selector:'#schedule tr',columns:[{selector:'td.ship',field:'name'}]},
]}
function source(data=schedule,answer='{{#browser.voyages#}} · {{#browser.rows.0.name#}}'){
  const nodes=[start,{id:'browser',data},{id:'reply',data:{type:'answer',answer}}]
  const edges=[link('start','browser'),link('browser','reply')]
  if(data.error_strategy==='fail-branch'){
    nodes.push({id:'error',data:{type:'answer',answer:'查询失败：{{#browser.error_message#}}'}})
    edges.push(link('browser','error','fail-branch'))
  }
  return JSON.stringify({kind:'app',version:'0.7.0',app:{mode:'advanced-chat'},workflow:{graph:{nodes,edges}}})
}
const options={inputs:input,event(){},outputBytes:100000,iterationItems:100,parallelism:2,signal:new AbortController().signal}

test('the local shipping example round-trips through workflow import and exports an empty result without an error',async()=>{
  const yaml=await readFile(new URL('../examples/schedules.yml',import.meta.url),'utf8')
  const saved=exportWorkflowDsl(normalizeWorkflowDocument(readWorkflowDsl(yaml).raw))
  workflowGraph(saved,{},false,'save')
  const inputs={port:'测试港'}
  const graph=workflowGraph(saved,inputs,true)
  const empty={rows:[],count:0,total:0,truncated:false,summary:'没有航次'}
  const result=await runNativeGraph(graph,{...options,inputs,async call(id,execution,service,payload){
    assert.equal(service,'browser')
    const request=resolveBrowserNode(graph.nodes.find(n=>n.id===id).data,payload.inputs)
    assert.equal(request.actions.find(a=>a.action==='type').text,inputs.port)
    return empty
  }})
  assert.deepEqual(result,empty)
})

test('browser templates bind the same inputs in full runs and single-step previews; named fields and table rows are selectable',async()=>{
  const graph=workflowGraph(source(),input,true)
  const single=workflowNodeGraph(source(),'browser',true)
  const call=async(id,execution,service,{inputs})=>{
    assert.equal(id,'browser')
    assert.equal(service,'browser')
    assert.deepEqual(inputs,{'start.port':'上海'})
    const request=resolveBrowserNode(graph.nodes[1].data,inputs)
    assert.equal(request.actions[1].text,'上海')
    assert.equal(request.actions[3].timeout_ms,15000)
    return {voyages:2,rows:[{name:'Estuary'}],count:1,total:2,truncated:true}
  }
  assert.equal((await runNativeGraph(graph,{...options,call})).answer,'2 · Estuary')
  const summary=workflowGraph(source(schedule,'{{#browser.count#}}/{{#browser.total#}} · {{#browser.truncated#}}'),input,true)
  assert.equal((await runNativeGraph(summary,{...options,call})).answer,'1/2 · true')
  const output=await runNativeGraph(single,{...options,call,node:'browser',pool:[{selector:['start','port'],value:'上海'}]})
  assert.equal(output.rows[0].name,'Estuary')
  assert.throws(()=>workflowGraph(source(schedule,'{{#browser.unknown#}}'),input,true),/Unknown upstream output/)
  assert.throws(()=>workflowGraph(source({...schedule,page:'{{#reply.answer#}}'}),input,true),/upstream node/)
})

test('a confirmed failure takes only the error route, with no replay',async()=>{
  const failed={...schedule,error_strategy:'fail-branch'}
  const graph=workflowGraph(source(failed),input,true)
  let n=0
  const output=await runNativeGraph(graph,{...options,async call(){n++;throw new WorkflowNodeFailure('未找到船期表',false)}})
  assert.equal(output.answer,'查询失败：未找到船期表')
  assert.equal(n,1)
  const retry={...failed,retry_config:{retry_enabled:true,max_retries:1,retry_interval:10}}
  assert.throws(()=>workflowGraph(source(retry),input,true),/不能自动重试/)
  assert.throws(()=>workflowNodeGraph(source(retry),'browser',true),/不能自动重试/)
  assert.throws(()=>parseBrowserNode({...schedule,error_strategy:'default-value'}),/失败分支/)
})

test('draft placeholders cannot run; templates and persisted locators are checked before dispatch',()=>{
  const blank={type:'dsh-browser',actions:[{action:'open_tab',url:''}]}
  assert.doesNotThrow(()=>workflowGraph(source(blank,'{{#browser.page#}}'),{},false,'save'))
  assert.throws(()=>workflowGraph(source(blank,'{{#browser.page#}}'),input,true),/请填写/)
  for (const step of [
    {action:'read',selector:'@ephemeral-1',field:'key'},
    {action:'read',selector:'#test',field:'__proto__'},
    {action:'read',selector:'#test',field:'data'},
    {action:'read',selector:'#test',field:'total'},
    {action:'read',selector:'#test',field:'truncated'},
    {action:'read',selector:'#test',attribute:'data-token',field:'test'},
    {action:'read',selector:'#test',attribute:'data-csrf',field:'test'},
    {action:'wait',text:'Ready',state:'hidden'},
    {action:'wait',selector:'body',timeout_ms:30001},
    {action:'assert'},
    {action:'extract_table',selector:'tr',columns:[{field:'a',selector:'a'},{field:'a',selector:'.b'}]},
    {action:'open_tab',url:'file:///local'},
    {action:'evaluate',script:'1'},
  ])assert.throws(()=>parseBrowserNode({actions:[step]}))
  const node={page:'{{#prev.page#}}',actions:[{action:'type',selector:'{{#start.css#}}',text:'{{#start.text#}}'}]}
  const args={'prev.page':'detail','start.css':'#q','start.text':'{{#other.field#}}'}
  assert.equal(resolveBrowserNode(node,args).actions[0].text,args['start.text'])
  assert.throws(()=>resolveBrowserNode(node,{...args,'start.css':'@temporary'}),/临时引用/)
  assert.throws(()=>resolveBrowserNode(node,{}),/变量缺失/)
})
