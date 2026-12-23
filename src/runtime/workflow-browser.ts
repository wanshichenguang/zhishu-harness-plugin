/** Validate fixed browser actions before execution and bind only explicit text references. */
import { z } from 'zod'
import { workflowNode, workflowTextReferences } from './workflow-node-registry.ts'
import { workflowRetrySchema } from './workflow-failure.ts'

const keys = ['Enter','Escape','Tab','Shift+Tab','Space','Backspace','Home','End','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'] as const
const attribute = z.string().max(69).refine(value =>
  ['','text','value','href','src','title','alt','aria-label','datetime','name','checked'].includes(value) ||
  (/^data-[a-z0-9_-]{1,64}$/i.test(value) && !/password|token|secret|cookie|credential|authorization|session|api[_-]?key|nonce|csrf/i.test(value)),
'不支持读取该属性').optional()
const marker = /\{\{#([A-Za-z0-9_-]{1,50}(?:\.[A-Za-z0-9_]{1,30}){1,10})#\}\}/g
const reserved = new Set(['error_type','error_message',...workflowNode('dsh-browser')!.outputs({type:'dsh-browser',actions:[]})])

function schema(draft: boolean) {
  const required = (limit:number) => z.string().max(limit).refine(value=>draft || !!value.trim(),'请填写必填项')
  const selector=required(4096).refine(value=>!value.trimStart().startsWith('@'),'不能保存临时引用，请使用 CSS 选择器')
  const field=required(30).refine(value=>(draft && !value) ||
    (/^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(value) && !['__proto__','constructor','prototype'].includes(value)),
  '字段名请使用字母、数字、下划线，且不能以数字开头')
  const column=z.strictObject({field,selector,attribute,value_type:z.enum(['string','number','boolean']).optional()})
  const condition={selector:selector.optional(),text:required(2000).optional()}
  const step=z.discriminatedUnion('action',[
    z.strictObject({action:z.enum(['open_tab','navigate']),url:required(8192)}),
    z.strictObject({action:z.literal('click'),selector}),
    z.strictObject({action:z.literal('type'),selector,text:z.string().max(65536),replace:z.boolean().optional()}),
    z.strictObject({action:z.literal('select'),selector,value:required(4096)}),
    z.strictObject({action:z.literal('set_checked'),selector,checked:z.boolean()}),
    z.strictObject({action:z.literal('press'),key:z.enum(keys)}),
    z.strictObject({action:z.literal('wait'),...condition,
      state:z.enum(['visible','hidden','attached','detached','enabled']).optional(),timeout_ms:z.int().min(1).max(30000).default(15000)}),
    z.strictObject({action:z.literal('assert'),...condition}),
    z.strictObject({action:z.literal('read'),...column.shape}),
    z.strictObject({action:z.literal('extract_table'),selector,columns:z.array(column).min(1).max(30),limit:z.int().min(1).max(500).default(100)}),
    z.strictObject({action:z.enum(['close_tab','go_back'])}),
  ])
  return z.object({page:required(4096).default('main'),keep_tabs_open:z.boolean().default(false),
    actions:z.array(step).min(1).max(50), retry_config:workflowRetrySchema.optional(),
    error_strategy:z.enum(['none','fail-branch'],{error:'浏览器节点仅支持终止运行或失败分支'}).nullish()})
}

const configured = schema(false), editing = schema(true)
type Settings = z.infer<typeof configured>

function validate(data: unknown, draft: boolean, resolved: boolean) {
  const parsed=(draft?editing:configured).safeParse(data)
  if(!parsed.success){
    const first=parsed.error.issues[0]!
    const [name,index,...rest]=first.path
    const where=name==='actions' && typeof index==='number'?'第 '+(index+1)+' 步 '+rest.join('.'):first.path.join('.')
    throw new Error('浏览器控制 '+where+'：'+first.message)
  }
  const {page,keep_tabs_open,actions,retry_config}=parsed.data
  if(retry_config?.retry_enabled)throw Error('浏览器节点不能自动重试，请使用失败分支核验执行结果')
  if((resolved || !page.includes('{{#')) && (page || !draft) && !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(page))
    throw Error('页面别名应以字母开头，最多 48 个字母、数字、下划线或连字符')
  let table=false
  const outputs=new Set(reserved)
  for(const [index,step] of actions.entries()){
    const prefix='浏览器控制第 '+(index+1)+' 步：'
    if('url' in step && step.url && (resolved || !step.url.includes('{{#'))){
      const url=URL.parse(step.url)
      if(!/^https?:\/\//i.test(step.url) || !url || url.username || url.password)throw Error(prefix+'请使用不含账号密码的 HTTP(S) 网址')
    }
    if(!draft && (step.action==='wait' || step.action==='assert')){
      if(!step.selector && !step.text)throw Error(prefix+'请指定选择器或文字')
      if(step.action==='wait' && step.state && (!step.selector || (step.text && ['hidden','detached'].includes(step.state))))
        throw Error(prefix+'等待状态需要选择器；等待隐藏或移除时不能指定文字')
    }
    if(step.action==='read' && step.field){
      if(outputs.has(step.field))throw Error(prefix+'输出字段重复或已被占用：'+step.field)
      outputs.add(step.field)
    }
    if(step.action==='extract_table'){
      if(table)throw Error(prefix+'每个节点只能提取一张表格')
      table=true
      const names=step.columns.map(c=>c.field).filter(Boolean)
      if(new Set(names).size!==names.length)throw Error(prefix+'表格列名不能重复')
    }
  }
  return {page,keep_tabs_open,actions}
}

// Output names and action kinds are declarations. They can never come from page data or upstream variables.
function mapText(node: Settings, map: (value:string)=>string) {
  node.page=map(node.page)
  for(const step of node.actions){
    if('url' in step)step.url=map(step.url)
    if('selector' in step && step.selector)step.selector=map(step.selector)
    if('text' in step && step.text)step.text=map(step.text)
    if('value' in step)step.value=map(step.value)
    if('columns' in step)for(const column of step.columns)column.selector=map(column.selector)
  }
}

/** Parse one browser node, allowing unfinished editor inputs only when saving a draft. */
export function parseBrowserNode(data:unknown,draft=false) {
  return validate(data,draft,false)
}

/** Read the source paths used by browser action templates in their first-use order. */
export function browserNodeReferences(data:unknown,draft=false): string[][] {
  const node=parseBrowserNode(data,draft)
  const paths=new Map<string,string[]>()
  mapText(node,text=>{
    if(!draft && text.replace(marker,'').includes('{{#'))throw Error('浏览器变量引用格式无效，请使用 {{#node.field#}}')
    for(const path of workflowTextReferences(text))paths.set(path.join('.'),[...path])
    return text
  })
  return [...paths.values()]
}

/** Resolve dotted input keys once, then check all actions before the first browser operation. */
export function resolveBrowserNode(data:unknown,inputs:Record<string,unknown>={}) {
  const node=parseBrowserNode(data)
  mapText(node,text=>{
    if(text.replace(marker,'').includes('{{#'))throw Error('浏览器变量引用格式无效，请使用 {{#node.field#}}')
    return text.replace(marker,(_token,path:string)=>{
      const value=Object.hasOwn(inputs,path)?inputs[path]:undefined
      if(typeof value!=='string' && typeof value!=='number' && typeof value!=='boolean')
        throw Error('浏览器变量缺失或不是文本、数字或布尔值：'+path)
      return String(value)
    })
  })
  return validate(node,false,true)
}
