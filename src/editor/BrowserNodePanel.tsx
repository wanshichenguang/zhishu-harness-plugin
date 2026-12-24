import {useState} from 'react'
import {BrowserSetup} from '../browser-setup.jsx'
import {Section,usePanel} from './fields.tsx'
import {TextWithVariables} from './PromptEditor.tsx'
import {textReferences} from './specs.ts'
import {text} from './values.ts'
import {actionIssue,asSteps,browserAttributes,browserKeys,browserStates,browserTexts,invalidPage,maxActions,maxColumns,newAction,
  newColumn,selectorActions,stepKinds,valueTypes,type Step,type StepKind} from './browserNode.ts'
import {useBrowserTrial} from './useBrowserTrial.tsx'
import type {Json} from './types.ts'
import type {EditorKey} from './locales.ts'
import css from './Editor.module.css'

type Trial = ReturnType<typeof useBrowserTrial>
type Change = (patch:Record<string,Json|undefined>)=>void
type Fields = {item:Step;change:Change}
const patched=(item:Step,patch:Parameters<Change>[0])=>
  Object.fromEntries(Object.entries({...item,...patch}).filter(([,value])=>value!==undefined)) as Step

function TrialPage({trial}:{trial:Trial}) {
  const {node,t}=usePanel()
  const [url,setUrl]=useState('')
  const refs=[...new Set(textReferences(...browserTexts(node.data)).map(ref=>ref.join('.')))]
  const step={action:'open_tab',url:url.trim()}
  const invalid=!!actionIssue(step,[])
  return <Section title={t('browserTrial')} hint={t(trial.activeUrl?'browserTrialActive':'browserTrialHint')}
    actions={(trial.activeUrl || trial.busy) && <button type="button" className={css.link} onClick={trial.close}>{t('browserTrialClose')}</button>}>
    {trial.activeUrl?<div className={css.browserUrl} title={trial.activeUrl}><span className={css.chip}>{trial.activePage}</span> {trial.activeUrl}</div>:
      <div className={css.row}>
        <input type="url" aria-label={t('browserTrialUrl')} placeholder={t('browserTrialUrl')} className={css.input}
          value={url} disabled={trial.busy} onChange={e=>setUrl(e.target.value)}/>
        <button type="button" className={css.button} style={{flexShrink:0}} disabled={trial.busy || invalid || invalidPage(node.data.page)}
          onClick={()=>trial.run('page',{op:'step',step})}>{t('browserTrialOpen')}</button>
      </div>}
    {!trial.activeUrl && url && invalid && <div className={css.issue}>{t('issue.browser-url')}</div>}
    {refs.length>0 && <div className={css.browserFields}>
      <strong>{t('browserTrialValues')}</strong>
      {refs.map(ref=><label className={css.field} key={ref}>{ref}
        <input className={css.input} value={trial.values[ref]??''} disabled={trial.busy}
          onChange={e=>trial.setValues({...trial.values,[ref]:e.target.value})}/>
      </label>)}
    </div>}
    {trial.status('page')}
  </Section>
}

function Target({item,change,trial,at,rowSelector}:Fields & {trial:Trial;at:string;rowSelector?:string}) {
  const {t,readonly}=usePanel()
  const [invalid,setInvalid]=useState('')
  const rows=item.action==='extract_table'
  const label=t(rows?'browserRowSelector':rowSelector!==undefined?'browserColumnSelector':'browserSelector')
  const selector=text(item.selector)
  const ready=trial.activeUrl && (rowSelector===undefined || rowSelector.trim())
  const prerequisite=trial.activeUrl?t('browserRowRequired'):t('browserTrialNeeded')
  function set(value:string) {
    // A transient Agent reference cannot be resolved again in another browser run.
    const bad=value.trimStart().startsWith('@')
    setInvalid(bad?value:'')
    const next=bad?'':value
    if (item.action==='wait' && !next) change({selector:undefined,state:undefined})
    else change({selector:next || (item.action==='assert'?undefined:'')})
  }
  const within=rowSelector===undefined?{}:{rowSelector}
  return <div className={css.browserTarget}>
    <div className={css.fieldTitle}><span>{label}</span>
      {!readonly && <div>
        <button type="button" className={css.link} disabled={!ready} title={ready?t('browserPickHint'):prerequisite}
          onClick={()=>trial.run(at,{op:'pick',...within,pickRows:rows},set)}>{t('browserTrialPick')}</button>
        <button type="button" className={css.link} disabled={!ready||!selector.trim()} title={ready?selector:prerequisite}
          onClick={()=>trial.run(at,{op:'match',...within,selector})}>{t('browserTrialMatch')}</button>
      </div>}
    </div>
    <TextWithVariables rows={1} label={label} value={invalid || selector} change={set}/>
    {invalid && <div className={css.issue}>{t('issue.browser-target')}</div>}
    {trial.status(at)}
  </div>
}

function ReadFields({item,change}:Fields) {
  const {t,readonly}=usePanel()
  const attribute=text(item.attribute,'text')
  const custom=!browserAttributes.includes(attribute)
  return <>
    <div className={css.browserPair}>
      <label className={css.field}>{t('browserOutput')}
        <input className={css.input} readOnly={readonly} maxLength={30} value={text(item.field)}
          onChange={e=>change({field:e.target.value})}/>
      </label>
      <label className={css.field}>{t('variableType')}
        <select className={css.select} aria-label={t('variableType')} disabled={readonly} value={text(item.value_type,'string')}
          onChange={e=>change({value_type:e.target.value})}>
          {valueTypes.map(v=><option key={v}>{v}</option>)}
        </select>
      </label>
    </div>
    <label className={css.field}>{t('browserAttribute')}
      <select className={css.select} aria-label={t('browserAttribute')} disabled={readonly} value={custom?'custom':attribute}
        onChange={e=>change({attribute:e.target.value==='custom'?'data-':e.target.value})}>
        {browserAttributes.map(v=><option key={v} value={v}>{v==='text'?t('browserTextContent'):v}</option>)}
        <option value="custom">{t('browserAttributeCustom')}</option>
      </select>
    </label>
    {custom && <input className={css.input} aria-label={t('browserAttributeCustom')} readOnly={readonly} value={attribute}
      onChange={e=>change({attribute:e.target.value})}/>}
  </>
}

function NumberField({label,max,value,change}:{label:string;max:number;value:number;change:(n:number)=>void}) {
  const {readonly}=usePanel()
  return <label className={css.field}>{label}
    <input className={css.input} type="number" min={1} max={max} readOnly={readonly} value={value||''}
      onChange={e=>change(Number(e.target.value))}/>
  </label>
}

function Columns({item,change,trial}:Fields & {trial:Trial}) {
  const {t,readonly}=usePanel()
  const columns=asSteps(item.columns)
  function add() {
    let i=columns.length+1
    while(columns.some(c=>c.field==='col'+i))i++
    change({columns:[...columns,{...newColumn(columns.length+1),field:'col'+i}]})
  }
  return <>
    <NumberField label={t('browserRowLimit')} max={500} value={Number(item.limit??100)} change={limit=>change({limit})}/>
    <div className={css.hint}>{t('browserRowHint')}</div>
    {columns.map((col,index)=>{
      const update:Change=patch=>change({columns:columns.map((v,i)=>i===index?patched(v,patch):v)})
      return <div key={index} className={css.browserColumn}>
        <div className={css.fieldTitle}>
          {t('browserColumn')} {index+1}
          {!readonly && <button type="button" className={css.iconButton} aria-label={t('removeItem')} disabled={columns.length===1}
            onClick={()=>change({columns:columns.filter((_,i)=>i!==index)})}>×</button>}
        </div>
        <Target item={col} change={update} trial={trial} rowSelector={text(item.selector)} at={'column-'+index}/>
        <ReadFields item={col} change={update}/>
      </div>
    })}
    {!readonly && <button type="button" className={css.button} disabled={columns.length>=maxColumns}
      onClick={add}>+ {t('browserAddColumn')}</button>}
  </>
}

function ActionFields({item,change,trial}:Fields & {trial:Trial}) {
  const {t,readonly}=usePanel()
  const action=text(item.action)
  const check=action==='wait'||action==='assert'
  const editable=(key:string,label:string,rows=1)=><div className={css.field}>{label}
    <TextWithVariables label={label} rows={rows} value={text(item[key])}
      change={value=>change({[key]:check&&!value?undefined:value})}/>
  </div>
  const toggle=(key:string,label:string)=><label className={css.check}>
    <input type="checkbox" checked={key==='replace'?item[key]!==false:item[key]===true} disabled={readonly} onChange={e=>change({[key]:e.target.checked})}/>{label}
  </label>
  return <>
    {(action==='open_tab'||action==='navigate') && editable('url',t('url'))}
    {check && <div className={css.hint}>{t('browserCheckHint')}</div>}
    {selectorActions.includes(action) && <Target item={item} change={change} trial={trial} at="selector"/>}
    {action==='type' && <>{editable('text',t('browserInput'),2)}{toggle('replace',t('browserReplace'))}</>}
    {action==='select' && editable('value',t('browserOption'))}
    {action==='set_checked' && toggle('checked',t('browserChecked'))}
    {action==='press' && <label className={css.field}>{t('browserKey')}
      <select className={css.select} aria-label={t('browserKey')} value={text(item.key)} disabled={readonly} onChange={e=>change({key:e.target.value})}>
        {browserKeys.map(key=><option key={key}>{key}</option>)}
      </select>
    </label>}
    {check && editable('text',t('browserExpected'))}
    {action==='wait' && <div className={css.browserPair}>
      <label className={css.field}>{t('browserState')}
        <select className={css.select} aria-label={t('browserState')} value={text(item.state,'visible')} disabled={readonly || !item.selector}
          onChange={e=>change({state:e.target.value})}>
          {browserStates.map(state=><option key={state} value={state}>{t('browserState.'+state as EditorKey)}</option>)}
        </select>
      </label>
      <NumberField label={t('browserTimeout')} max={30000} value={Number(item.timeout_ms??15000)} change={timeout_ms=>change({timeout_ms})}/>
    </div>}
    {action==='read' && <ReadFields item={item} change={change}/>}
    {action==='extract_table' && <Columns item={item} change={change} trial={trial}/>}
  </>
}

function BrowserSettings() {
  const {node,t,readonly,update}=usePanel()
  const trial=useBrowserTrial()
  const [expanded,expand]=useState(0)
  const actions=asSteps(node.data.actions)
  const actionTitle=(name:string)=>t('browserStep.'+name as EditorKey) || name
  function save(next:Step[],focus=expanded) {
    trial.clear()
    expand(focus)
    update(data=>({...data,actions:next}))
  }
  function move(index:number,to:number) {
    const next=[...actions]
    const [item]=next.splice(index,1)
    if (item) next.splice(to,0,item)
    save(next,to)
  }
  function choose(index:number,kind:StepKind) {
    const next=[...actions]
    const step=newAction(kind)
    if (kind==='read') {
      let i=1
      while(actions.some(s=>s.action==='read'&&s.field===step.field)) step.field='result'+(++i)
    }
    next[index]=step
    save(next,index)
  }
  const options=(index:number)=>stepKinds.map(kind=><option key={kind} value={kind}
    disabled={kind==='extract_table' && actions.some((s,i)=>i!==index && s.action===kind)}>{actionTitle(kind)}</option>)
  return <>
    <Section field="page" title={t('browserPage')} hint={t('browserPageHint')}
      actions={!readonly && <BrowserSetup t={t} className={css.link}/>}>
      <TextWithVariables label={t('browserPage')} value={text(node.data.page,'main')} rows={1}
        change={page=>update(data=>({...data,page}))}/>
      {invalidPage(node.data.page) && <div className={css.issue}>{t('issue.browser-page')}</div>}
      <label className={css.agentToolRow}>
        <div>{t('keepBrowserTabs')}<small>{t('keepBrowserTabsHint')}</small></div>
        <input type="checkbox" role="switch" className={css.agentSwitch} checked={node.data.keep_tabs_open===true} disabled={readonly}
          onChange={e=>{const keep_tabs_open=e.target.checked;update(data=>({...data,keep_tabs_open}))}}/>
      </label>
    </Section>
    {!readonly && <TrialPage trial={trial}/>}
    <Section field="actions" title={t('browserSteps')} actions={<span>{actions.length} / {maxActions}</span>}>
      <div className={css.browserFields} ref={el=>{ if(el) el.inert=trial.busy }}>
        {actions.map((item,index)=>{
          const action=text(item.action)
          const open=index===expanded
          const change:Change=patch=>save(actions.map((v,i)=>i===index?patched(v,patch):v))
          const issue=actionIssue(item,actions)
          const summary=text(item.url||item.field||item.selector||item.key||item.text)
          const needsTab=!trial.activeUrl && action!=='open_tab'
          const alreadyOpen=!!trial.activeUrl && action==='open_tab'
          const control=(name:EditorKey,icon:string,click:()=>void,disabled=false)=>
            <button type="button" aria-label={t(name)} title={t(name)} className={css.iconButton} disabled={disabled} onClick={click}>{icon}</button>
          return <div className={css.browserStep} data-browser-action={action} key={index+'-'+action}>
            <div className={css.browserHeading}>
              <button type="button" aria-expanded={open} onClick={()=>{trial.clear();expand(open?-1:index)}}>
                <span className={issue?css.issue:css.chip}>{index+1}</span>
                <b>{actionTitle(action)}</b><span title={summary}>{summary}</span>{open?'⌃':'⌄'}
              </button>
              {!readonly && <>
                {control('browserUp','↑',()=>move(index,index-1),index===0)}
                {control('browserDown','↓',()=>move(index,index+1),index===actions.length-1)}
                {control('browserRemoveStep','×',()=>save(actions.filter((_,i)=>i!==index),Math.min(index,actions.length-2)),actions.length===1)}
              </>}
            </div>
            {open && <div className={css.browserFields}>
              <select className={css.select} aria-label={t('browserAction')} disabled={readonly} value={action}
                onChange={e=>choose(index,e.target.value as StepKind)}>{options(index)}</select>
              <ActionFields item={item} change={change} trial={trial}/>
              {issue && <div className={css.issue}>{t('issue.'+issue as EditorKey)}</div>}
              {!readonly && <>
                <button type="button" className={css.button} disabled={!!issue || needsTab || alreadyOpen || invalidPage(node.data.page)}
                  onClick={()=>trial.run('step',{op:'step',step:item})}>▶ {t('browserTrialRun')}</button>
                {needsTab && <div className={css.hint}>{t('browserTrialNeeded')}</div>}
                {trial.status('step')}
                {alreadyOpen && <div className={css.hint}>{t('browserTrialReopen')}</div>}
              </>}
            </div>}
          </div>
        })}
        {!readonly && <select className={css.select} aria-label={t('browserAddStep')} value="" disabled={actions.length>=maxActions}
          onChange={e=>choose(actions.length,e.target.value as StepKind)}>
          <option value="" disabled>+ {t('browserAddStep')}</option>
          {options(-1)}
        </select>}
      </div>
    </Section>
  </>
}

export function BrowserNodePanel() {
  const {node,readonly}=usePanel()
  return <BrowserSettings key={node.id+':'+readonly}/>
}
