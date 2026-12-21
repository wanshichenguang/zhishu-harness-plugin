/** Combine lifecycle and model updates by execution, including parallel loop iterations. */
export function runTrace(events, state, error, finishedAt, graph) {
  const rows = new Map(), states = new Map(), values = [], edges = new Map()
  const status = { NodeRunStartedEvent:'running', NodeRunFailedEvent:'failed',
    NodeRunSucceededEvent:'succeeded', NodeRunExceptionEvent:'exception' }
  for (const {name,data,time} of events) {
    if (name==='NodeActivity' || name==='NodeRunRetryEvent') {
      const row=rows.get(data.id)
      if (row) row.activity.push(name==='NodeActivity'?data:{phase:'retryNode',retry:data.retry_index})
    } else if (status[name]) {
      const row=rows.get(data.id) ?? {start:time,activity:[]}
      rows.set(data.id,{...row,...data,state:status[name],elapsed:time-row.start})
    }
  }
  const traces=[...rows.values()]
  const nodes=new Map(graph.nodes.map(node=>[node.id,node.data]))
  const incoming=new Map()
  for (const edge of graph.edges) {
    if (!incoming.has(edge.target)) incoming.set(edge.target,[])
    incoming.get(edge.target).push(edge)
  }
  // A join may be reached through a different port, or in a different iteration.
  const routes=new Map()
  for (const row of traces) {
    if (row.state==='running' && ['failed','cancelled'].includes(state)) {
      row.state=state
      row.error=error
      row.elapsed=Math.max(0,finishedAt-row.start)
    }
    const id=row.node_id
    const previous=states.get(id)
    if (previous!=='running' && (previous!=='failed' || row.state==='running')) states.set(id,row.state)
    const scope=JSON.stringify(row.iteration?.path ?? [])
    if (!routes.has(scope)) routes.set(scope,new Map())
    const ports=routes.get(scope)
    for (const edge of incoming.get(id) ?? []) {
      const source=nodes.get(edge.source)
      const port=['loop-start','iteration-start'].includes(source?.type)?'source':ports.get(edge.source)
      if (port!==(edge.sourceHandle??'source')) continue
      if (edges.get(edge.id)!=='running') edges.set(edge.id,row.state)
    }
    const node=nodes.get(id)
    if (row.state==='succeeded') ports.set(id,node?.type==='if-else'
      ? row.node_run_result?.outputs?.selected_case_id ?? 'false' : 'source')
    if (row.state==='exception') ports.set(id,node?.error_strategy==='fail-branch'?'fail-branch':'source')
  }
  for (const row of traces.toReversed()) {
    for (const [name,value] of Object.entries(row.node_run_result?.outputs ?? {})) values.push({nodeId:row.node_id,name,value})
  }
  return {traces,states,values,edges}
}
