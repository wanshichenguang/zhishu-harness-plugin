/** Read editor definitions at call time so the assistant sees the installed version's fields. */
import { nodeSpecs, nodeSpec } from '../editor/specs.ts'
import { availableVariables, selectorType } from '../editor/variables.ts'
import { downstream } from '../editor/graph.ts'

const hints = {
  start: '定义外部输入。variables[] 填 variable、label、type、required 和可选 default。文件用 file 或 file-list。聊天问题使用 sys.query。',
  answer: 'answer 填回复模板，例如 {{#llm.text#}}。公开输出 answer 和 files。outputs 可为子工作流另选命名输出。原生引用由平台展示。',
  end: '普通工作流的结束节点，outputs[] 填 variable 和 value_selector。对话流使用 answer。',
  llm: 'text 仅含回答正文，用于检索和下游节点。推理单独保存在 reasoning_content。model.provider=platform，name 取 models 的 id。prompt_template[] 填 role 和 text。context.variable_selector 关联检索结果，在提示词中写 {{#context#}}。结构化输出用 structured_output_enabled 与 structured_output.schema。',
  'dsh-agent': '用 task、instructions 插入上游变量。视觉模型可引用 {{#sys.files#}} 或上游 images 看图。平台沙盒 sandbox_tools 默认开启 terminal、edit、view_image，按需开启 read_file、team，无需技能。本机 local_tools 支持相同五项。edit、view_image 默认开启，team 默认关闭，terminal、read_file 未设置时跟随技能。开启终端仍需逐条确认命令。成果保存到本节点的 outputs 子目录。用 text、files、images 传递正文、交付文件和图片。resources.knowledge 填知识库 ID 数组，其他能力取 resources 或 workflows。按需工具把已挂载的 mcp、tool 或 workflow 的 ID 同时填进 deferred_resources 数组。首轮提供精简资源目录，可直接用资源 ID 通过 functions_exec 查询和调用。目录未列全时用 list 补查。max_steps 1–100，timeout_seconds 1–3600。',
  'knowledge-retrieval': 'query_variable_selector 选字符串。dataset_ids 填 collections 返回的字符串 ID。multiple_retrieval_config 可设 top_k、score_threshold 和重排。context 用于回答，result 保留原始命中，sources 提供定位，diagnostics 提供分数。',
  'if-else': 'cases[] 按顺序匹配，含 case_id、logical_operator 和 conditions[]。条件填 variable_selector、comparison_operator、value。出边 sourceHandle 对应 case_id，兜底为 false。',
  code: 'variables[] 将 variable 映射到 value_selector。main 返回与 outputs 同名同类型的对象。文件入参用 data_base64 读取，本机还可用 path。交付文件可额外返回 __files 数组，每项含 name、data_base64，自动生成 files 和 images。data.dsh.execution 为 local（默认，用户同意后在电脑执行）或 sandbox（平台沙盒）。托管副本固定使用平台沙盒。',
  'template-transform': 'variables[] 填 variable 和 value_selector，template 使用 Jinja 变量名，返回 output 字符串。',
  'variable-aggregator': 'variables 是选择器数组。取首个非空值，output_type 与上游类型相同。分组使用 advanced_settings.groups。',
  'workflow-call': '用 interface 返回的整份 data。inputs 按 name 和 type 映射 value_selector，outputs 以子工作流实际声明为准。',
  'document-extractor': 'variable_selector 选开始节点文件或上游 files。文件列表需 is_array_file=true，text 随之变为字符串数组。纯文本直接读取，Office、PDF 等由平台解析。',
  'http-request': 'method 和 url 必填，headers 和 params 为键值文本。body 可用 json、raw-text 或 form-data。按 status_code 处理异常，body 为字符串。不要在共享定义中写密钥。',
  assigner: 'items[] 写入已声明的变量。variable_selector 选目标，operation 指定操作，input_type=variable 时 value 是来源选择器。',
  iteration: 'iterator_selector 选数组，子图从 iteration-start 进入，使用容器 item 和 index，output_selector 选子图输出。并发任务避免共享写入。',
  loop: '子图从 loop-start 进入。loop_variables[] 声明 label、var_type、value_type、value。loop_count 限制次数，break_conditions 决定退出。',
  'loop-end': '仅放在循环子图的终止分支，不接下游。',
}

function describe(type, data, groups) {
  const spec = nodeSpec(type)
  if (!spec) throw Error('未找到节点类型，请用 nodes 查看可用类型')
  const defaults = {type, ...spec.defaults(), ...(type==='dsh-agent' ? {deferred_resources:[]} : {})}
  const config = data ?? defaults
  const inputs = spec.references(config).map(selector => ({
    selector, ...(groups && { type:selectorType(groups, selector) ?? null }),
  }))
  const outputs = spec.outputs(config)
  if(type==='answer') outputs.push({name:'answer',type:'string'},{name:'files',type:'array[file]'})
  if(config.error_strategy==='fail-branch') outputs.push({name:'error_message',type:'string'},{name:'error_type',type:'string'})
  return { type, usage:hints[type], defaults, inputs, outputs,
    ...(spec.container && {entry:spec.container.entry}),
    ...(spec.recoverable && {error_strategy:['none','fail-branch','default-value'], retry_config:{retry_enabled:false,max_retries:0,retry_interval:0}}),
    ...(['llm','dsh-agent'].includes(type) && {modelOptions:'models 查询实时参数。model.completion_params 支持 temperature、max_tokens、reasoning_effort。'}),
    configurable:Object.keys({...defaults,...config}).filter(k=>k!=='type'),
    issues:spec.validate(config), ...(groups && {available:groups}) }
}

export function nodeHelp(input, draft) {
  if (input.action === 'nodes') {
    return Object.values(nodeSpecs).map(spec=>({type:spec.type,category:spec.classification,
      mode:spec.mode??'both',usage:hints[spec.type]}))
  }
  if (!input.id) {
    const type=input.kind
    if (!nodeSpec(type)) throw Error('请传 kind 节点类型，可通过 nodes 查询')
    return describe(type, {...nodeSpec(type).defaults(),...input.options,type})
  }
  const {document,hash}=draft(input.id)
  const {graph,environment_variables,conversation_variables}=document.workflow
  const start=graph.nodes.find(node=>node.data.type==='start')
  const active=start ? downstream(graph,start.id) : new Set()
  const scope={environment:environment_variables??[],conversation:conversation_variables??[]}
  function inspect(node) {
    const groups=availableVariables(graph,node.id,scope)
    return {id:node.id,title:node.data.title,...describe(node.data.type,node.data,groups)}
  }
  if (input.node) {
    const node=graph.nodes.find(n=>n.id===input.node)
    if (!node) throw Error('草稿中未找到该节点')
    return {hash,...inspect(node)}
  }
  const nodes=graph.nodes.filter(n=>nodeSpec(n.data.type)).map(node=>{
    const {id,title,type,inputs,outputs,issues}=inspect(node)
    return {id,title,type,inputs,outputs,issues,disconnected:!active.has(id)&&id!==start?.id&&!node.data.iteration_id&&!node.data.loop_id}
  })
  return {hash,nodes,edges:graph.edges.map(({source,sourceHandle,target})=>({source,sourceHandle,target}))}
}
