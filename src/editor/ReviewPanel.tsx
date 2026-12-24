import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { studio } from '../requests.js'
import { fieldsFor } from '../review-fields.js'
import { Section, usePanel, VariableMenu, type AgentChoice } from './fields.tsx'
import { availableVariables } from './variables.ts'
import { reviewItems } from './reviewItems.ts'
import { text } from './values.ts'
import type { Json } from './types.ts'
import css from './Editor.module.css'

type Field = { key:string; label?:string; editable?:boolean; widget?:'text'|'textarea' }
type Review = { resource_id?:string; tool_name?:string; title?:string; unit?:string; fields?:Field[] }
type Definition = { name:string; description?:string; parameters:Record<string, Json> }
type CardProps = { rule:Review; change:(rule:Review)=>void; rows?:Record<string,Json>[]|undefined; tool:Definition|undefined }

function useResources() {
  const {node,agent} = usePanel()
  const mounted = node.data.resources as Record<string,string[]> | undefined
  return (agent?.choices ?? []).filter(item => (item.kind === 'tool' || item.kind === 'mcp') &&
    (node.data.type !== 'dsh-agent' || mounted?.[item.kind]?.includes(item.id)))
}

/** Discovery is scoped to the selected resource. Persist the original tool name only, never a model alias or catalog index. */
function useCatalog(resource?:AgentChoice) {
  const [result,setResult] = useState<{id:string; tools?:Definition[]; error?:string}>()
  const [version,reload] = useState(0)
  const {readonly} = usePanel()
  const id = resource?.id
  useEffect(()=>{
    if (!id || readonly) return
    const controller = new AbortController()
    setResult(undefined)
    studio('reviewTools',{id},controller.signal).then(tools=>{
      if (!controller.signal.aborted) setResult({id,tools})
    },error=>{
      if (!controller.signal.aborted) setResult({id,error:error.message})
    })
    return ()=>controller.abort()
  },[id,version,readonly])
  return { ...(result?.id === id ? result : {}), refresh:()=>reload(n=>n+1) }
}

function ruleKey(rule:Review) {
  return JSON.stringify([rule.resource_id,rule.tool_name])
}

type PickerProps = {
  configured?:Set<string>
  choices:AgentChoice[]
  selected:Review
  select:(binding:Review)=>void
  catalog:ReturnType<typeof useCatalog>
}

function Binding({choices,selected,select,catalog,configured}:PickerProps) {
  const {readonly,t,node} = usePanel()
  const id = selected.resource_id ?? ''
  const name = selected.tool_name ?? ''
  const resource = choices.find(r=>r.id===id)
  const agent = node.data.type==='dsh-agent'
  const missing = catalog.tools && (!catalog.tools.length || name && !catalog.tools.some(r=>r.name===name))
  return <div className={css.reviewStack}>
    <div className={css.row}>
      <select className={css.select} disabled={readonly} aria-label={t('reviewBind')} value={id}
        onChange={e=>select(e.target.value?{resource_id:e.target.value}:{})}>
        <option value="">{t(agent?'reviewPickTool':'reviewNoTool')}</option>
        {id&&!resource&&<option value={id}>{t('resourceMissing')} · {id}</option>}
        {choices.map(item=>{
          const used = item.kind==='tool' && configured?.has(ruleKey({resource_id:item.id}))
          return <option key={item.id} value={item.id} disabled={used}>
            {t(item.kind==='mcp'?'resource.mcp':'resource.tool')} · {item.name}{used?' · '+t('reviewConfigured'):''}
          </option>
        })}
      </select>
      {resource&&!readonly&&<button type="button" className={css.iconButton} title={t('reviewLoad')} aria-label={t('reviewLoad')}
        onClick={catalog.refresh}><RefreshCw size={14}/></button>}
    </div>
    {!agent&&resource?.kind==='mcp'&&<label className={css.field}>{t('reviewMcp')}
      <select className={css.select} value={name} disabled={readonly||!catalog.tools?.length}
        onChange={e=>select({resource_id:id, ...(e.target.value?{tool_name:e.target.value}:{})})}>
        <option value="">{t('reviewPickMcp')}</option>
        {name&&!catalog.tools?.some(tool=>tool.name===name)&&<option value={name}>{name}</option>}
        {catalog.tools?.map(tool=><option key={tool.name} value={tool.name}>{tool.name}</option>)}
      </select>
    </label>}
    {resource&&!readonly&&!catalog.tools&&!catalog.error&&<p role="status" className={css.hint}>{t('resourcesLoading')}</p>}
    {(catalog.error||missing||id&&!resource)&&<p role="alert" className={css.issue}>{catalog.error||t('reviewUnavailable')}</p>}
  </div>
}

function ReviewCard({rule,change,rows,tool}:CardProps) {
  const {readonly,t} = usePanel()
  const [key,setKey] = useState('')
  const overrides = new Map((rule.fields??[]).map(field=>[field.key,field]))
  // Keep inferred restrictions (not current overrides) so a user can undo a read-only customization.
  const fields = new Map<string,{label:string;type?:string;editable:boolean;required?:boolean;options?:string[]}>()
  let error = false
  try {
    for (const field of fieldsFor({},tool?.parameters,rows)) fields.set(field.key,field)
  } catch { error = true }
  for (const field of overrides.values()) if (!fields.has(field.key)) fields.set(field.key,{label:field.key,editable:true})
  const updateField = (name:string,field?:Field) => {
    const updated = new Map(overrides)
    if (field) updated.set(name,field)
    else updated.delete(name)
    const next = {...rule}
    if (updated.size) next.fields = [...updated.values()]
    else delete next.fields
    change(next)
  }
  const title = (prop:'title'|'unit',value:string)=>{
    const next = {...rule}
    if (value.trim()) next[prop] = value
    else delete next[prop]
    change(next)
  }
  const invalid = key.trim() && (fields.has(key.trim())||['__proto__','constructor','prototype'].includes(key.trim()))
  return <div className={css.reviewStack}>
    <div className={css.reviewHead}>
      <label className={css.field}>{t('reviewTitle')}
        <input className={css.input} value={rule.title??''} placeholder={t('reviewAuto')} maxLength={80}
          readOnly={readonly} onChange={e=>title('title',e.target.value)}/>
      </label>
      <label className={css.field}>{t('reviewUnit')}
        <input className={css.input} value={rule.unit??''} placeholder={t('reviewDefaultUnit')} maxLength={8}
          readOnly={readonly} onChange={e=>title('unit',e.target.value)}/>
      </label>
    </div>
    <div className={css.fieldTitle}>{t('reviewFields')} · {fields.size}</div>
    <p className={css.hint}>{t('reviewFieldsHint')}</p>
    {Array.from(fields,([name,field])=>{
      const own = overrides.get(name)
      const option = own??{key:name}
      const editable = field.editable && option.editable!==false
      const patch = (props:Partial<Field>)=>{
        const updated = {...option,...props}
        if (!updated.label?.trim()) delete updated.label
        if (!updated.widget) delete updated.widget
        updateField(name,updated)
      }
      return <div key={name} className={css.reviewField}>
        <div className={css.row}>
          <code className={css.grow}>{name}{field.required?' *':''}</code>
          <label className={css.check}>
            <input type="checkbox" checked={editable} disabled={readonly||!field.editable}
              aria-label={t('reviewEditable')+' · '+name} onChange={e=>patch({editable:e.target.checked})}/>
            {t(editable?'reviewEditable':'reviewReadOnly')}
          </label>
          {own&&!readonly&&<button type="button" className={css.iconButton} title={t('reviewResetField')}
            aria-label={t('reviewResetField')+' · '+name} onClick={()=>updateField(name)}>×</button>}
        </div>
        <div className={css.row}>
          <input className={css.input} readOnly={readonly} value={option.label??''} placeholder={field.label}
            aria-label={t('input.label')+' · '+name} maxLength={80} onChange={e=>patch({label:e.target.value})}/>
          {(!field.type||field.type==='string')&&!field.options&&<select className={css.select} disabled={readonly||!editable}
            aria-label={t('reviewWidget')+' · '+name} value={option.widget??''}
            onChange={e=>patch({widget:e.target.value as 'text'|'textarea'})}>
            <option value="">{t('reviewAuto')}</option>
            <option value="text">{t('reviewShort')}</option>
            <option value="textarea">{t('reviewLong')}</option>
          </select>}
        </div>
      </div>
    })}
    {!readonly&&!rows&&fields.size<100&&<div className={css.row}>
      <input className={css.input} value={key} onChange={e=>setKey(e.target.value)} maxLength={200}
        aria-label={t('reviewKey')} placeholder={t('reviewKey')}/>
      <button type="button" className={css.link} disabled={!key.trim()||!!invalid}
        onClick={()=>{updateField(key.trim(),{key:key.trim()});setKey('')}}>+ {t('reviewAdd')}</button>
    </div>}
    {(error||invalid)&&<p role="alert" className={css.issue}>{t('reviewFieldError')}</p>}
  </div>
}

const ruleLimit=100

/** A multi-select belongs to one server; switching resources discards only the uncommitted selection. */
function AddReviewTools({resource,tools,configured,remaining,add}:{
  resource:AgentChoice; tools:Definition[]; configured:Set<string>; remaining:number; add:(rules:Review[])=>void
}) {
  const {t}=usePanel()
  const [selected,setSelected]=useState<string[]>([])
  const [query,search]=useState('')
  const mcp=resource.kind==='mcp'
  const options=tools.map(tool=>{
    const rule:Review={resource_id:resource.id,...(mcp?{tool_name:tool.name}:{})}
    return {tool,rule,used:configured.has(ruleKey(rule))}
  })
  const additions=options.filter(({tool,used})=>!used&&(!mcp||selected.includes(tool.name))).map(({rule})=>rule)
  const filter=query.trim().toLowerCase()
  const visible=options.filter(({tool})=>!filter||[tool.name,tool.description].some(s=>s?.toLowerCase().includes(filter)))
  return <>
    {mcp && <>
      {tools.length>6&&<input type="search" className={css.input} value={query} aria-label={t('reviewFilter')}
        placeholder={t('reviewFilter')} onChange={e=>search(e.target.value)}/>}
      <div className={css.reviewOptions} role="group" aria-label={t('reviewMcp')}>
        {visible.map(({tool,used})=>{
          const checked=selected.includes(tool.name)
          return <label key={tool.name} className={css.reviewOption}>
            <input type="checkbox" checked={used||checked} disabled={used||(!checked&&additions.length>=remaining)}
              onChange={event=>setSelected(event.target.checked?[...selected,tool.name]:selected.filter(n=>n!==tool.name))}/>
            <span>{tool.name}{tool.description&&tool.description!==tool.name&&<small title={tool.description}>{tool.description}</small>}</span>
            {used&&<small>{t('reviewConfigured')}</small>}
          </label>
        })}
        {!visible.length&&<p className={css.hint}>{t('noResources')}</p>}
      </div>
    </>}
    {options.every(option=>option.used)?<p className={css.hint}>{t('reviewServerAdded')}</p>:
      <button type="button" className={css.reviewApply} disabled={!additions.length||additions.length>remaining}
        onClick={()=>add(additions)}>{t('reviewApply').replace('{count}',String(additions.length))}</button>}
  </>
}

/** One open row and one active discovery request, even for large sets of rules. */
export function AgentReviews() {
  const {node,readonly,t,update,attention}=usePanel()
  const choices=useResources()
  const rules=Array.isArray(node.data.tool_reviews)?node.data.tool_reviews as Review[]:[]
  const configured=new Set(rules.map(ruleKey))
  const [expanded,expand]=useState(false)
  const [editing,edit]=useState<string>()
  const [removing,remove]=useState(false)
  const [candidate,select]=useState<Review>({})
  const active=rules.find(rule=>ruleKey(rule)===editing)
  const adding=editing==='add'&&!readonly&&rules.length<ruleLimit
  const resource=choices.find(item=>item.id===(adding?candidate:active)?.resource_id)
  const catalog=useCatalog(expanded&&!removing?resource:undefined)
  const tool=resource?.kind==='mcp'?catalog.tools?.find(item=>item.name===active?.tool_name):catalog.tools?.[0]
  const byId=new Map(choices.map(item=>[item.id,item]))
  const canAdd=choices.some(item=>item.kind==='mcp'||!configured.has(ruleKey({resource_id:item.id})))
  function open(key?:string){
    edit(key)
    remove(false)
    select({})
  }
  function save(next:Review[]){
    update(data=>{
      const changed={...data}
      if(next.length){
        changed.tool_reviews=next
        delete changed.retry_config
      }else delete changed.tool_reviews
      return changed
    })
  }
  useEffect(()=>{if(attention==='review')expand(true)},[attention])
  return <section className={css.section+' '+css.agentReview} data-field="review"
    data-attention={attention==='review'||undefined} aria-label={t('node.dsh-human-review')}>
    <details className={css.sandboxTools} open={expanded} onToggle={e=>expand(e.currentTarget.open)}>
      <summary>{t('node.dsh-human-review')}<span>{rules.length?t('reviewCount').replace('{count}',String(rules.length)):t('reviewNone')}</span></summary>
      {expanded&&<div className={css.reviewStack}>
        <p className={css.hint}>{t(rules.length?'reviewAgentHint':choices.length?'reviewChoose':'reviewNoTools')}</p>
        {!readonly&&choices.length>0&&(rules.length>=ruleLimit?<p className={css.hint}>{t('reviewLimit')}</p>:
          !canAdd?<p className={css.hint}>{t('reviewAllAdded')}</p>:adding?
            <div className={css.reviewBox+' '+css.reviewStack}>
              <div className={css.fieldTitle}>
                {t('reviewAddTool')}<button type="button" className={css.link} onClick={()=>open()}>{t('cancel')}</button>
              </div>
              <Binding choices={choices} selected={candidate} select={select} catalog={catalog} configured={configured}/>
              {resource&&!!catalog.tools?.length&&<AddReviewTools key={resource.id} resource={resource} tools={catalog.tools}
                remaining={ruleLimit-rules.length} configured={configured} add={items=>{
                  save([...rules,...items])
                  open(items.length===1?ruleKey(items[0]):undefined)
                }}/>}
            </div>:
            <button type="button" className={css.reviewAddTool} onClick={()=>open('add')}><Plus size={14}/>{t('reviewAddTool')}</button>
        )}
        {rules.map((rule,index)=>{
          const key=ruleKey(rule)
          const row=rule.resource_id?byId.get(rule.resource_id):undefined
          const label=[row?.name||t('resourceMissing'),rule.tool_name].filter(Boolean).join(' · ')
          const isOpen=active===rule
          return <div key={key} className={css.reviewBox}>
            <div className={css.reviewBar}>
              <button type="button" className={css.reviewToggle} aria-expanded={isOpen}
                onClick={()=>open(isOpen?undefined:key)} title={label}>
                {isOpen?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
                <span>{label}{rule.title&&<small>{rule.title}</small>}</span>
              </button>
              {!readonly&&<button type="button" className={css.iconButton} aria-label={t('reviewRemove')+' · '+label}
                title={t('reviewRemove')} onClick={()=>{open(key);remove(true)}}><Trash2 size={14}/></button>}
            </div>
            {isOpen&&removing?<div className={css.reviewBody+' '+css.reviewStack}>
              <p className={css.hint}>{t('reviewRemoveHint')}</p>
              <div className={css.row}>
                <button type="button" className={css.button} onClick={()=>remove(false)}>{t('cancel')}</button>
                <button type="button" className={css.reviewRemove} onClick={()=>{save(rules.filter((_,i)=>i!==index));open()}}>{t('reviewRemoveConfirm')}</button>
              </div>
            </div>:isOpen&&<div className={css.reviewBody+' '+css.reviewStack}>
              {!readonly&&<div className={css.row}>
                <strong className={css.grow}>{t('reviewCard')}</strong>
                {resource&&<button type="button" className={css.iconButton} title={t('reviewLoad')} aria-label={t('reviewLoad')}
                  onClick={catalog.refresh}><RefreshCw size={14}/></button>}
              </div>}
              {resource&&!readonly&&!catalog.tools&&!catalog.error&&<p role="status" className={css.hint}>{t('resourcesLoading')}</p>}
              {(!row||catalog.error||catalog.tools&&!tool)&&<p role="alert" className={css.issue}>{catalog.error||t('reviewUnavailable')}</p>}
              <ReviewCard rule={rule} change={next=>save(rules.map((value,i)=>index===i?next:value))} tool={tool}/>
            </div>}
          </div>
        })}
      </div>}
    </details>
  </section>
}

export function ReviewPanel() {
  const {graph,node,environment,readonly,t,update} = usePanel()
  const [anchor,show] = useState<DOMRect|null>(null)
  const choices = useResources()
  const rule = (node.data.review??{}) as Review
  const resource = choices.find(r=>r.id===rule.resource_id)
  const catalog = useCatalog(resource)
  const tool = resource?.kind==='mcp' ? catalog.tools?.find(r=>r.name===rule.tool_name) : catalog.tools?.[0]
  const items = text(node.data.items)
  const parsed = reviewItems(items)
  const change = (review:Review)=>update(data=>({...data,review}))
  const setItems = (items:string)=>update(data=>({...data,items}))
  const select = (binding:Review)=>{
    const {resource_id,tool_name,fields,...common} = rule
    update(data=>({...data,review:{...common,...binding},execute:false}))
  }
  return <>
    <Section field="items" title={t('reviewInput')} hint={t('reviewInputHint')} actions={!readonly&&
      <button type="button" className={css.link} onClick={e=>show(e.currentTarget.getBoundingClientRect())}>
        {t('reviewFromVariable')}
      </button>}>
      {anchor&&<VariableMenu anchor={anchor} groups={availableVariables(graph,node.id,environment)}
        accept={type=>['object','array[object]','array[any]','any','array','string'].includes(type)}
        pick={path=>{setItems('{{#'+path.join('.')+'#}}');show(null)}} close={()=>show(null)}/>}
      <textarea className={css.textarea} rows={3} readOnly={readonly} maxLength={262144} spellCheck={false}
        aria-label={t('reviewInput')} placeholder='[{"name": "A", "qty": 2}]'
        value={items} onChange={e=>setItems(e.target.value)}/>
      {!!items&&!parsed&&<p className={css.issue} role="alert">{t('issue.review-items')}</p>}
    </Section>
    <Section field="review" title={t('reviewBind')}>
      <Binding choices={choices} selected={rule} select={select} catalog={catalog}/>
      {resource?.kind==='mcp'&&!rule.tool_name&&<p className={css.issue}>{t('reviewPickMcp')}</p>}
    </Section>
    <Section title={t('reviewCard')}>
      <ReviewCard key={JSON.stringify([rule.resource_id,rule.tool_name])} rule={rule} change={change} tool={tool} rows={parsed?.rows}/>
    </Section>
    <Section title={t('reviewAfter')}>
      <div className={css.reviewStack}>
        <div className={css.segment}>
          {[false,true].map(execute=><button key={String(execute)} type="button" aria-pressed={!!node.data.execute===execute}
            disabled={readonly||execute&&!tool} onClick={()=>update(data=>({...data,execute}))}>
            {t(execute?'reviewExecute':'reviewReturn')}
          </button>)}
        </div>
        <p className={css.hint}>{t(node.data.execute?'reviewExecuteHint':'reviewReturnHint')}</p>
      </div>
    </Section>
  </>
}
