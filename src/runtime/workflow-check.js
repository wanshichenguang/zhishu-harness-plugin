/** Shared local checks for the editor, the Harness tool and publication. */
import { workflowGraph } from './workflow-graph.ts'
import { resolveLocalTools } from './workflow-sandbox-tools.ts'

/** Publishing checks configuration without inventing values for future callers. */
export function checkWorkflow({db,grant,validateReview,loadIssues},compiled,source,inputs,purpose='preflight'){
  const issues=new Set(), unchecked=new Set()
  let nodes
  try{nodes=workflowGraph(source,inputs,true,purpose).nodes}
  catch(error){
    issues.add(error.message)
    nodes=compiled.workflow.graph.nodes
  }
  const installed=db.prepare('SELECT info FROM installed WHERE id=?')
  const child=db.prepare('SELECT 1 FROM drafts WHERE id=?')
  for(const {data,id:key} of nodes){
    const issue=message=>issues.add((data.title||key)+' · '+message)
    if(data.type==='knowledge-retrieval'||data.resources?.knowledge?.length)unchecked.add('知识库读取权限与召回结果')
    if(data.type==='code'&&data.dsh?.execution!=='sandbox')unchecked.add('本机代码运行环境与沙箱策略')
    else if(data.type==='http-request'||data.type==='code')unchecked.add('外部服务与沙箱执行')
    if(data.type==='dsh-browser')unchecked.add('本机 Chrome 与智枢浏览器助手连接')
    if(data.type==='dsh-human-review'||data.tool_reviews?.length){
      try{validateReview(data)}catch(error){issue(error.message)}
      unchecked.add('运行时的人工审核及工具调用结果')
    }
    if(data.type!=='llm'&&data.type!=='dsh-agent')continue
    const model=grant.catalog.find(row=>row.id===data.model?.name)
    unchecked.add('模型调用与额度')
    if(!model)issue('当前账号不可用的模型 '+data.model?.name)
    else{
      const params=data.model.completion_params
      if(model.maxTokens&&params?.max_tokens>model.maxTokens)issue('最大输出 token 超过模型限制 '+model.maxTokens)
      const level=params?.reasoning_effort
      if(level&&model.reasoning?.efforts&&!model.reasoning.efforts.includes(model.reasoningAliases?.[level]??level))
        issue('模型不支持思考强度 '+level)
    }
    if(data.type!=='dsh-agent')continue
    if(data.browser)unchecked.add('本机 Chrome 与智枢浏览器助手连接')
    if(data.execution?.environment==='local'){
      const tools=resolveLocalTools(data.local_tools,data.resources?.skill?.length??0)
      if(tools.terminal)unchecked.add('本机终端环境与工作区沙箱策略')
      else if(tools.edit||tools.read_file||tools.view_image)unchecked.add('本机工作区访问权限')
    }
    for(const [kind,keys] of Object.entries(data.resources??{})){
      if(kind==='knowledge'||!Array.isArray(keys))continue
      for(const ref of keys){
        if(typeof ref!=='string')continue
        if(kind==='workflow'&&child.get(ref)){unchecked.add('Agent 按需调用的子工作流');continue}
        const row=installed.get(ref), info=row&&JSON.parse(row.info)
        if(info?.kind!==kind)issue('未找到 '+kind+' 资源 '+ref)
        else if(loadIssues.has(ref))issue(info.name+' · '+loadIssues.get(ref))
        else if(kind==='skill'){
          if(data.execution?.environment==='local')unchecked.add('本机技能与工作区访问权限')
          else if(!info.id)issue('技能 '+info.name+' 尚未上传到云端')
          else unchecked.add('技能上传与沙箱绑定')
        }else unchecked.add('Agent 工具访问权限与实际调用')
      }
    }
  }
  return {runnable:!issues.size,issues:[...issues],unchecked:[...unchecked]}
}
