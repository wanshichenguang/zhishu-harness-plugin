import { useEffect, useRef, useState } from 'react'
import { BookOpen, Plus } from 'lucide-react'
import css from './Editor.module.css'
import { usePanel, type AgentChoice, type AgentResources, type SkillPlan } from './fields.tsx'
import { agentTools } from './specs.ts'

type Discovered = Awaited<ReturnType<AgentResources['skillPicker']['load']>>
type Selection = { name:string; plan?:SkillPlan; local?:string }

/** Bind managed copies only. A native entry can be inspected before any files are copied. */
export function AgentSkills({query,selected,toggle}:{
  query:string; selected:string[]; toggle:(id:string,on:boolean)=>void
}) {
  const { t, agent, node } = usePanel()
  const picker=agent?.skillPicker
  const cloud=!agentTools(node.data).local
  const [native,show]=useState<Discovered>()
  const [pending,choose]=useState<Selection>()
  const [busy,wait]=useState(false)
  const [error,report]=useState('')
  const [revision,reload]=useState(0)
  const current=useRef(false)
  useEffect(()=>{
    if(!picker)return
    const ctrl=new AbortController()
    current.current=true
    show(undefined)
    report('')
    picker.load(ctrl.signal).then(rows=>{
      if(!ctrl.signal.aborted)show(rows)
    },e=>{if(!ctrl.signal.aborted){show([]);report(e.message)}})
    return ()=>{current.current=false;ctrl.abort()}
  },[picker,revision])
  const managed=agent?.choices.filter(item=>item.kind==='skill')??[]
  const names=new Set(managed.flatMap(item=>item.slug?[item.slug,'zs-'+item.slug.replaceAll('_','-')]:[]))
  const filter=query.trim().toLowerCase()
  const matches=(item:Pick<AgentChoice,'name'|'description'|'slug'>)=>
    [item.name,item.slug,item.description].some(value=>value?.toLowerCase().includes(filter))
  const available=managed.filter(matches)
  const sources=native?.filter(item=>!names.has(item.name)&&matches(item))
  async function importSkill(name:string){
    if(!picker)return
    wait(true);report('')
    try{ choose({name,plan:await picker.plan(name)}) }
    catch(e){report((e as Error).message)}
    finally{wait(false)}
  }
  async function confirm(selection:Selection){
    if(!picker)return
    wait(true);report('')
    try{
      const id=await picker.mount({local:selection.local,name:selection.name,digest:selection.plan?.digest},cloud)
      if(current.current){if(!selected.includes(id))toggle(id,true);choose(undefined)}
    }catch(e){report((e as Error).message);choose(undefined)}
    finally{wait(false)}
  }
  if(pending)return <>
    <strong>{pending.name}</strong>
    <p className={css.hint}>{t(cloud?'skillCloudConsent':'skillLocalConsent')}</p>
    {pending.plan&&<>
      <span className={css.hint}>{t('skillContents')} · {pending.plan.files.length} · {Math.ceil(pending.plan.bytes/1024)} KiB
        {pending.plan.skipped>0 && ' · '+t('skillSkipped')+' '+pending.plan.skipped}</span>
      <div className={css.dialogList}>{pending.plan.files.map(file=><code key={file}>{file}</code>)}</div>
    </>}
    <div className={css.row}>
      <button type="button" disabled={busy} className={css.button} onClick={()=>choose(undefined)}>{t('cancel')}</button>
      <button type="button" disabled={busy} className={css.button+' '+css.primary} onClick={()=>void confirm(pending)}>
        {t(cloud?'skillUploadMount':'skillImportMount')}</button>
    </div>
  </>
  return <>
    <div className={css.row}>
      <span className={css.hint+' '+css.grow}>{t(cloud?'skillSandboxHint':'skillDeviceHint')}</span>
      <button type="button" className={css.link} disabled={busy} onClick={()=>reload(v=>v+1)}>{t('skillRefresh')}</button>
    </div>
    {error&&<p role="alert" className={css.issue}>{error}</p>}
    <div className={css.dialogList}>
      {available.map(item=><label key={item.id} className={css.skillOption}>
        <input type="checkbox" checked={selected.includes(item.id)} disabled={busy}
          onChange={e=>{
            if(e.target.checked&&cloud&&!item.uploaded&&item.source==='local')choose({local:item.id,name:item.name})
            else toggle(item.id,e.target.checked)
          }}/>
        <span className={css.grow}>{item.name}<small>{item.slug} {item.version&&'· v'+item.version}</small></span>
        {cloud&&!item.uploaded&&item.source==='local'&&selected.includes(item.id)
          ? <button type="button" className={css.link} disabled={busy} onClick={()=>choose({local:item.id,name:item.name})}>{t('skillUploadMount')}</button>
          : <span className={css.hint}>{t(item.uploaded?'resourcePlatform':'resourceLocal')}</span>}
      </label>)}
      {!native?<p className={css.hint}>{t('resourcesLoading')}</p>:null}
      {sources?.map(item=><div className={css.skillOption} key={item.name}>
        <BookOpen size={16}/>
        <span className={css.grow}>{item.name}<small title={item.description}>
          {item.discoveredOnly?t('skillDirectory'):'Harness'} · {item.description}</small></span>
        <button type="button" disabled={busy} className={css.link} onClick={()=>void importSkill(item.name)}>
          <Plus size={13}/>{t('skillImport')}</button>
      </div>)}
      {!available.length&&sources?.length===0&&<p className={css.hint}>{t(filter?'noResources':'skillEmpty')}</p>}
    </div>
  </>
}
