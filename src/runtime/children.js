import { nodeSpec } from '../editor/specs.ts'
import { downstream } from '../editor/graph.ts'
import { localGraphLimits } from './workflow-graph.ts'
import { availableVariables, selectorType } from '../editor/variables.ts'

/** Only expose the interface of the reachable graph. */
export function childSchema(doc) {
  const graph=doc.workflow.graph
  const start=graph.nodes.find(n=>n.data.type==='start')
  if(!start)throw Error('缺少开始节点')
  const reachable=downstream(graph,start.id)
  const active=graph.nodes.filter(n=>reachable.has(n.id))
  const ends=active.filter(n=>['end','answer'].includes(n.data.type))
  if(ends.length!==1||doc.workflow.environment_variables?.length||doc.workflow.conversation_variables?.length||
     active.some(n=>['iteration','loop'].includes(n.data.type)))throw Error('需要单个回复或结束节点，且不含循环和独立变量')
  const end=ends[0]
  const groups=availableVariables(graph,end.id,{environment:[],conversation:[]})
  const inputs=nodeSpec('start').outputs(start.data).map(({name,type},i)=>{
    const field=start.data.variables[i]
    return {name,type,label:field.label||name,required:!!field.required && field.default == null,
      ...(field.default != null ? {default:field.default} : {})}
  })
  const outputs=(end.data.outputs??[]).map(({variable:name,value_selector})=>{
    const type=selectorType(groups,value_selector)
    if(!type)throw Error('输出变量不可用：'+name)
    return {name,type}
  })
  if(end.data.type==='answer'){
    if(!end.data.answer?.trim())throw Error('缺少回复内容')
    const refs=active.flatMap(n=>nodeSpec(n.data.type)?.references(n.data)??[])
    if(refs.some(([id,key])=>id==='sys'&&key==='query')||active.some(n=>n.data.type==='llm'&&n.data.memory))
      inputs.unshift({name:'sys.query',label:'sys.query',type:'string',required:true})
    if(refs.some(([id,key])=>id==='sys'&&key==='files'))
      inputs.push({name:'sys.files',label:'sys.files',type:'array[file]',required:false})
    outputs.unshift({name:'answer',type:'string'})
  }
  if(!outputs.length||outputs.some(o=>!/^[a-zA-Z_]\w{0,29}$/.test(o.name))||new Set(outputs.map(o=>o.name)).size!==outputs.length)
    throw Error('请检查输出名称，不能留空、重名或与 answer 冲突')
  return {inputs,outputs}
}

function rewrite(value,map,field) {
  if(Array.isArray(value)){
    if((field?.endsWith('selector')||field==='variables')&&value.length>=2&&value.every(v=>typeof v==='string'))return map(value)
    return value.map(item=>rewrite(item,map,field))
  }
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,rewrite(v,map,k)]))
  if(typeof value==='string')return value.replace(/\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g,(_,path)=>'{{#'+map(path.split('.')).join('.')+'#}}')
  return value
}

/** Expand saved chatbot calls into ordinary graph nodes for both preview and publication. */
export function expandCalls(doc, load, chain, budget={left:localGraphLimits.nodes}) {
  const graph=doc.workflow.graph
  if(graph.nodes.length>localGraphLimits.nodes || graph.edges.length>localGraphLimits.edges)
    throw Error('本地工作流最多支持 1000 个节点、3000 条连线')
  if (!graph.nodes.some(n=>n.data.type==='workflow-call')) return doc
  const active=downstream(graph,graph.nodes.find(n=>n.data.type==='start')?.id)
  const nodes=[], edges=graph.edges.filter(e=>active.has(e.source)).map(edge=>({...edge}))
  const calls=new Set()
  for (const call of graph.nodes) {
    if (call.data.type!=='workflow-call') {nodes.push(call);continue}
    if(!active.has(call.id))continue
    const key=call.data.workflow_id
    if (!key) throw new Error('请先选择子工作流')
    if (chain.includes(key) || chain.length>=5) throw new Error('工作流存在循环引用或超过五层')
    if (call.parentId) throw new Error('请将调用工作流节点放在主画布')
    const source=load(key)
    const {inputs,outputs}=childSchema(source)
    const fields=call.data.inputs??[]
    const results=call.data.outputs??[]
    if(results.length!==outputs.length||outputs.some(o=>!results.some(r=>r.name===o.name&&r.type===o.type))||
      fields.length!==inputs.length||inputs.some(input=>!fields.some(f=>
        f.name===input.name&&f.type===input.type)))
      throw Error(source.app.name+'：输入或输出已变化，请重新绑定工作流')
    const available=availableVariables(graph,call.id,{environment:doc.workflow.environment_variables??[],conversation:doc.workflow.conversation_variables??[]})
    const bindings=new Map()
    for(const input of inputs){
      const selected=fields.find(f=>f.name===input.name)?.value_selector
      if(!selected?.length){
        if(input.required)throw Error(source.app.name+'：请绑定 '+input.label)
        continue
      }
      const type=selectorType(available,selected)
      if(!type||!(type===input.type||type==='any'||input.type==='any'||input.type==='array[any]'&&type.startsWith('array[')))
        throw Error(source.app.name+'：输入类型不匹配 '+input.label)
      bindings.set(input.name,selected)
    }
    const child=expandCalls(source,load,[...chain,key],budget)
    const g=child.workflow.graph
    const start=g.nodes.find(n=>n.data.type==='start')
    const live=downstream(g,start.id)
    budget.left-=source.workflow.graph.nodes.length
    if (budget.left<0) throw new Error('子工作流展开后节点过多')
    const reply=g.nodes.find(n=>live.has(n.id)&&['answer','end'].includes(n.data.type))
    const prefix=call.id+'_'
    const ids=new Map(g.nodes.map((n,i)=>[n.id,prefix+i]))
    const remap=([id,field,...rest])=>{
      const name=id===start.id?field:id==='sys'?'sys.'+field:null
      if(name&&bindings.has(name))return [...bindings.get(name),...rest]
      return [ids.get(id)??id,field,...rest]
    }
    calls.add(call.id)
    for (const edge of edges) if (edge.target===call.id) edge.target=ids.get(start.id)
    for (const edge of g.edges) if(live.has(edge.source)) edges.push({...edge,id:prefix+edge.id,source:ids.get(edge.source),target:ids.get(edge.target)})
    for (const n of g.nodes) {
      if(!live.has(n.id))continue
      let data=rewrite(n.data,remap)
      if(n===start){
        data={type:'dsh-inputs',variables:start.data.variables.filter(field=>!bindings.has(field.variable))}
      }
      if (n===reply) {
        const named=data.outputs??[]
        const variables=[]
        const template=(data.answer??'{{ "" }}').replace(/\{\{#([\w-]+(?:\.[\w-]+)+)#\}\}/g,(_,path)=>{
          const variable='answer'+variables.length
          variables.push({variable,value_selector:path.split('.')})
          return '{{ '+variable+' }}'
        })
        data={type:'template-transform',template,variables}
        const groups=outputs.map(({name,type})=>({group_name:name,output_type:type,
          variables:[n.data.type==='answer'&&name==='answer'?[ids.get(reply.id),'output']:named.find(o=>o.variable===name).value_selector]}))
        nodes.push({...call,data:{title:call.data.title,type:'variable-aggregator',variables:[],output_type:'any',
          advanced_settings:{group_enabled:true,groups}}})
        edges.push({id:prefix+'return',source:ids.get(reply.id),target:call.id,sourceHandle:'source',targetHandle:'target'})
      }
      data.title=child.app.name+' · '+n.data.title
      nodes.push({...n,id:ids.get(n.id),data})
    }
  }
  if (nodes.length>localGraphLimits.nodes || edges.length>localGraphLimits.edges) throw new Error('子工作流展开后超过 1000 个节点或 3000 条连线')
  if (new Set(nodes.map(n=>n.id)).size!==nodes.length) throw new Error('子工作流展开后节点标识重复')
  const unwrap=([id,key,...rest])=>calls.has(id)?[id,key,'output',...rest]:[id,key,...rest]
  const expanded=nodes.map(n=>({...n,data:rewrite(n.data,unwrap)}))
  return {...doc,workflow:{...doc.workflow,graph:{...graph,nodes:expanded,edges}}}
}
