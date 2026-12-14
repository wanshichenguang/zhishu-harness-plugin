/** Expand saved chatbot calls into ordinary graph nodes for both preview and publication. */
export function expandCalls(doc, load, chain, budget={left:100}) {
  const graph=doc.workflow.graph
  if (!graph.nodes.some(n=>n.data.type==='workflow-call')) return doc
  const nodes=[], edges=graph.edges.map(edge=>({...edge}))
  for (const call of graph.nodes) {
    if (call.data.type!=='workflow-call') {nodes.push(call);continue}
    const key=call.data.workflow_id
    if (!key) throw new Error('请先选择子工作流')
    if (chain.includes(key) || chain.length>=5) throw new Error('工作流存在循环引用或超过五层')
    if (call.parentId) throw new Error('请将调用工作流节点放在主画布')
    const child=expandCalls(load(key),load,[...chain,key],budget)
    const g=child.workflow.graph
    const start=g.nodes.find(n=>n.data.type==='start')
    const replies=g.nodes.filter(n=>n.data.type==='answer')
    if (!start || replies.length!==1 || start.data.variables?.length || child.workflow.environment_variables?.length ||
        child.workflow.conversation_variables?.length || g.nodes.some(n=>n.parentId))
      throw new Error(child.app.name+'：直接调用需单个回复节点、无自定义输入和独立变量的对话应用')
    budget.left-=g.nodes.length
    if (budget.left<0) throw new Error('子工作流展开后节点过多')
    const reply=replies[0]
    const prefix=call.id+'_'
    const ids=new Map(g.nodes.map(n=>[n.id,n===reply?call.id:prefix+n.id]))
    const remap=path=>path[0]==='sys' && path[1]==='query'?[prefix+start.id,'output']:
      [ids.get(path[0])??path[0],...path.slice(1)]
    function rewrite(value,field) {
      if (Array.isArray(value)) {
        if (field?.endsWith('selector') && value.length>=2) return remap(value)
        return value.map(item=>rewrite(item))
      }
      if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,rewrite(v,k)]))
      if (typeof value==='string') return value.replace(/\{\{#([^#]+)#\}\}/g,(_,path)=>'{{#'+remap(path.split('.')).join('.')+'#}}')
      return value
    }
    for (const edge of edges) if (edge.target===call.id) edge.target=ids.get(start.id)
    for (const edge of g.edges) edges.push({...edge,id:prefix+edge.id,source:ids.get(edge.source),target:ids.get(edge.target)})
    for (const n of g.nodes) {
      let data=rewrite(n.data)
      if (n===start) data={type:'template-transform',template:'{{ question }}',
        variables:[{variable:'question',value_selector:call.data.query_variable_selector}]}
      if (n===reply) {
        const variables=[]
        const template=data.answer.replace(/\{\{#([^#]+)#\}\}/g,(_,path)=>{
          const variable='answer'+variables.length
          variables.push({variable,value_selector:path.split('.')})
          return '{{ '+variable+' }}'
        })
        data={type:'template-transform',template,variables}
      }
      data.title=child.app.name+' · '+n.data.title
      nodes.push({...n,id:ids.get(n.id),data})
    }
  }
  if (nodes.length>100 || new Set(nodes.map(n=>n.id)).size!==nodes.length) throw new Error('子工作流展开后节点过多或标识重复')
  return {...doc,workflow:{...doc.workflow,graph:{...graph,nodes,edges}}}
}
