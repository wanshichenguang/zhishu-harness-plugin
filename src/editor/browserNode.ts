import type { Json, NodeData, VariableDescriptor } from './types.ts'
import { text, textReference } from './values.ts'

export const stepKinds = ['open_tab', 'navigate', 'click', 'type', 'select', 'set_checked', 'press', 'wait', 'assert', 'read', 'extract_table', 'go_back', 'close_tab'] as const
export type StepKind = typeof stepKinds[number]
export type Step = Record<string, Json>
export const browserKeys = ['Enter','Escape','Tab','Shift+Tab','Space','Backspace','Home','End','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']
export const browserStates = ['visible','hidden','attached','detached','enabled'] as const
export const browserAttributes = ['text','value','href','src','title','alt','aria-label','datetime','name','checked']
export const valueTypes = ['string','number','boolean'] as const
export const selectorActions = ['click','type','select','set_checked','wait','assert','read','extract_table']
export const maxActions = 50
export const maxColumns = 30
export const asSteps = (items: unknown): Step[] => Array.isArray(items) ? items.map(item =>
  item && typeof item === 'object' && !Array.isArray(item) ? item as Step : {}) : []

export function newColumn(index: number): Step {
  return { field:'col'+index, selector:'td:nth-child('+index+')', value_type:'string' }
}

export function newAction(action: StepKind): Step {
  switch(action) {
    case 'open_tab': case 'navigate': return {action,url:''}
    case 'click': return {action,selector:''}
    case 'type': return {action,selector:'',text:'',replace:true}
    case 'select': return {action,selector:'',value:''}
    case 'set_checked': return {action,selector:'',checked:true}
    case 'press': return {action,key:'Enter'}
    case 'wait': return {action,timeout_ms:15000}
    case 'read': return {action,selector:'',field:'result',value_type:'string'}
    case 'extract_table': return {action,selector:'',columns:[newColumn(1)],limit:100}
    default: return {action}
  }
}

function actionTexts(item:Step) {
  return [item.url,item.selector,item.text,item.value,...asSteps(item.columns).map(col=>col.selector)]
}

export function browserTexts(data: NodeData): unknown[] {
  return [data.page,...asSteps(data.actions).flatMap(actionTexts)]
}

const outputs = {success:'boolean',page:'string',url:'string',text:'string',data:'object',rows:'array[object]',count:'number',total:'number',truncated:'boolean'} as const
const reserved = new Set(['__proto__','constructor','prototype'])
const validField = (name:string, column:boolean) => /^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(name) && !reserved.has(name)
  && (column || (!Object.hasOwn(outputs,name) && !['error_type','error_message'].includes(name)))

function descriptors(items:Step[], column:boolean): VariableDescriptor[] {
  const fields = new Map<string,VariableDescriptor>()
  for(const item of items) {
    const name = text(item.field)
    if(validField(name,column))fields.set(name,{name,type:valueTypes.find(v=>v===item.value_type)??'string'})
  }
  return [...fields.values()]
}

export function browserOutputs(data: NodeData): VariableDescriptor[] {
  const fields=descriptors(asSteps(data.actions).filter(item=>item.action==='read'),false)
  return [...Object.entries(outputs).map(([name,type])=>({name,type,...(name==='data'&&{children:fields})})),...fields]
}

export function browserRowFields(data: NodeData) {
  return descriptors(asSteps(asSteps(data.actions).find(item=>item.action==='extract_table')?.columns),true)
}

export type BrowserIssue = 'browser-page'|'browser-steps'|'browser-field'|'browser-target'|'browser-value'|'browser-columns'|'browser-url'|'browser-wait'|'browser-reference'
function fieldIssue(item:Step, column:boolean) {
  const attribute=text(item.attribute)
  return !validField(text(item.field),column) || (item.value_type!=null && !valueTypes.some(v=>v===item.value_type)) ||
    (attribute && !browserAttributes.includes(attribute) && (!/^data-[a-z0-9_-]{1,64}$/i.test(attribute) ||
      /password|token|secret|cookie|credential|authorization|session|api[_-]?key|nonce|csrf/i.test(attribute)))
}
const validTarget=(value:unknown)=>!!text(value).trim()&&!text(value).trim().startsWith('@')&&text(value).length<=4096
const inRange=(value:unknown,max:number)=>value===undefined || typeof value==='number' && Number.isInteger(value) && value>=1 && value<=max
const incomplete=(value:unknown)=>typeof value==='string' && value.replace(textReference,'').includes('{{#')

export function invalidPage(value:unknown) {
  const page=text(value,'main')
  return page.length>4096 || incomplete(page) || (!page.includes('{{#') && !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(page))
}

export function actionIssue(item:Step, actions:Step[]): BrowserIssue | undefined {
  const action=text(item.action)
  if (!stepKinds.some(kind=>kind===action)) return 'browser-steps'
  if (actionTexts(item).some(incomplete)) return 'browser-reference'
  if (action==='open_tab' || action==='navigate') {
    const address=text(item.url)
    if (address.length>8192) return 'browser-url'
    if (!address.includes('{{#')) {
      const parsed=URL.parse(address)
      if (!parsed || !/^https?:\/\//i.test(address) || parsed.username || parsed.password) return 'browser-url'
    }
  }
  if (action==='wait' || action==='assert') {
    if (item.selector && !validTarget(item.selector)) return 'browser-target'
    if (!validTarget(item.selector) && !text(item.text).trim() || text(item.text).length>2000) return 'browser-wait'
    if (action==='wait' && (!inRange(item.timeout_ms,30000) ||
      (item.state && (!item.selector || !browserStates.some(s=>s===item.state))) ||
      (item.text && (item.state==='hidden'||item.state==='detached')))) return 'browser-wait'
  } else if (selectorActions.includes(action) && !validTarget(item.selector)) return 'browser-target'
  if ((action==='select' && (!text(item.value).trim() || text(item.value).length>4096)) ||
    (action==='type' && (typeof item.text!=='string' || item.text.length>65536)) ||
    (action==='set_checked' && typeof item.checked!=='boolean') ||
    (action==='press' && !browserKeys.includes(text(item.key)))) return 'browser-value'
  if (action==='read' && (fieldIssue(item,false) || actions.filter(s=>s.action==='read' && s.field===item.field).length>1)) return 'browser-field'
  if (action==='extract_table') {
    const columns=asSteps(item.columns)
    if (actions.filter(s=>s.action===action).length>1 || !inRange(item.limit,500) ||
      !columns.length || columns.length>maxColumns) return 'browser-columns'
    if(columns.some(c=>!validTarget(c.selector)))return 'browser-target'
    if (columns.some(c=>fieldIssue(c,true)) || new Set(columns.map(c=>c.field)).size!==columns.length) return 'browser-field'
  }
  return undefined
}

export function browserIssues(data:NodeData) {
  const issues=new Set<BrowserIssue>()
  if (invalidPage(data.page)) issues.add('browser-page')
  const steps=asSteps(data.actions)
  if (!steps.length || steps.length>maxActions) issues.add('browser-steps')
  for (const item of steps) {
    const issue=actionIssue(item,steps)
    if (issue) issues.add(issue)
  }
  return [...issues]
}
