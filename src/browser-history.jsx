import {useCallback,useEffect,useRef,useState} from 'react'
import {CheckCircle2, ChevronRight, CircleAlert, History, RefreshCw, Search, Trash2} from 'lucide-react'
import {studio} from './requests.js'
import {Modal} from './controls.jsx'
import {ResourcePager,pageCount} from './resource-pager.jsx'
import {BrowserSetup} from './browser-setup.jsx'
import {browserActions,browserActionTitle} from './browser-actions.js'
import {duration} from './tool-activity.jsx'
import './browser-history.css'

export {browserHistoryZh,browserHistoryEn} from './browser-history-copy.js'

const pageSize=30
const connectionTitles={unconfigured:'browserFirst',waiting:'browserWaiting',connected:'browserReady',
  unavailable:'browserUnavailable',outdated:'browserOld'}

function Connection({t,revision}){
  const [info,setInfo]=useState(null),[configuring,setConfiguring]=useState(false)
  // The setup dialog owns connection checks while open. Do not poll the history table.
  useEffect(()=>{
    if(configuring)return
    const controller=new AbortController()
    const {signal}=controller
    let timer,pending=false
    async function refresh(){
      clearTimeout(timer)
      if(document.hidden||pending)return
      pending=true
      let next
      try{next=await studio('browserStatus',{},signal)}
      catch(error){next={state:'unavailable',error:error.message}}
      pending=false
      if(signal.aborted)return
      setInfo(next)
      if(!document.hidden&&next.state!=='unconfigured')timer=setTimeout(refresh,next.state==='waiting'?5000:15000)
    }
    void refresh()
    document.addEventListener('visibilitychange',refresh)
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',refresh)}
  },[revision,configuring])
  const outdated=info?.state==='outdated'
  return <div className="zs-bh-connection">
    <h1>{t('browserHistory')}</h1>
    <span data-state={info?.state} role="status">{t(connectionTitles[info?.state]??'browserChecking')}</span>
    {info?.version&&<span className="zs-bh-version">{t('bhExtension')} {outdated&&info.connectedVersion&&'v'+info.connectedVersion+' → '}v{info.version}</span>}
    <BrowserSetup t={t} onOpenChange={setConfiguring} label={outdated?'browserUpdate':info?.state==='connected'?'bhConnectionDetails':'browserConnect'}
      className={info?.state==='connected'?'':'zs-primary'}/>
    {info?.error&&<div role="alert">{info.error}</div>}
  </div>
}

function Result({ok,t}){
  const Icon=ok?CheckCircle2:CircleAlert
  return <span className="zs-bh-result" data-ok={ok}><Icon size={14}/>{t(ok?'bhOK':'bhFailed')}</span>
}

function Content({title,value,t}){
  const [open,toggle]=useState(false)
  const text=typeof value==='string'?value:JSON.stringify(value,null,2)
  const long=text?.length>850
  return <section>
    <div className="zs-row"><strong>{title}</strong>{long&&<button type="button" aria-expanded={open}
      onClick={()=>toggle(!open)}>{t(open?'bhLess':'bhMore')}</button>}</div>
    <pre>{long&&!open?text.slice(0,850)+'…':text??'—'}</pre>
  </section>
}

function CallDetail({t,row,close}){
  const [detail,setDetail]=useState(null),[error,report]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    studio('browserHistoryDetail',{id:row.id},signal).then(data=>{if(!signal.aborted)setDetail(data)},
      e=>{if(!signal.aborted)report(e.message)})
    return ()=>controller.abort()
  },[row.id])
  const fields=[
    ['bhStarted',new Date(row.started).toLocaleString()],['bhElapsed',duration(row.elapsed)],
    ['bhSource',t(row.source==='chat'?'bhChat':'bhWorkflow')],['bhWorkflow',row.workflowName],
    ['bhNode',row.nodeName],['bhDomain',row.domain],['bhPage',row.page],
    [row.source==='chat'?'bhChatId':'bhRunId',row.runId],['bhWorkflowId',row.workflowId],
    ['bhNodeId',detail?.nodeId],['bhCallId',detail?.callId],
  ]
  const problem=detail?.error||row.error
  return <Modal open title={t('bhDetailTitle')} closeLabel={t('close')} onClose={close} className="zs-bh-detail">
    <div className="zs-row"><strong>{browserActionTitle(row.action,t)}</strong><code>{row.action}</code>
      <Result ok={row.ok} t={t}/></div>
    <dl>{fields.map(([key,value])=>value?<div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>:null)}</dl>
    {problem&&<Content title={t('bhError')} value={problem} t={t}/>}
    {error?<div role="alert">{error}</div>:!detail?<p role="status">{t('bhLoadingDetails')}</p>:<>
      <small>{t(detail.fromTrace?'bhTrace':'bhSummary')}</small>
      <Content title={t('bhParams')} value={detail.params} t={t}/>
      <Content title={t('bhResult')} value={detail.result} t={t}/>
    </>}
  </Modal>
}

function CallTable({t,items,selected,setSelected,inspect}){
  const selectAll=useRef(null)
  const all=selected.length===items.length
  useEffect(()=>{selectAll.current.indeterminate=!all&&selected.length>0},[all,selected])
  return <table aria-label={t('bhCalls')}>
    <thead><tr>
      <th><label><input ref={selectAll} type="checkbox" aria-label={t('bhSelectPage')} checked={all}
        onChange={()=>setSelected(all?[]:items.map(row=>row.id))}/><span>{t('bhSelectPage')}</span></label></th>
      {['bhStarted','bhSource','bhAction','bhSite','bhPage','bhElapsed','bhStatus','bhDetails'].map(key=>
        <th key={key} scope="col">{t(key)}</th>)}
    </tr></thead>
    <tbody>{items.map(row=>{
      const checked=selected.includes(row.id)
      const stamp=new Date(row.started)
      const source=t(row.source==='chat'?'bhChat':'bhWorkflow')
      return <tr key={row.id} data-selected={checked} onClick={()=>inspect(row)}>
        <td onClick={event=>event.stopPropagation()}>
          <input type="checkbox" aria-label={t('bhSelectRow')+' '+row.id} checked={checked}
            onChange={()=>setSelected(checked?selected.filter(id=>id!==row.id):[...selected,row.id])}/>
        </td>
        <td><time title={stamp.toLocaleString()} dateTime={stamp.toISOString()}>
          {stamp.toTimeString().slice(0,8)}<small>{stamp.toLocaleDateString()}</small></time></td>
        <td><span title={row.workflowName||source}>{row.workflowName||source}</span>
          {row.source==='workflow'&&<small title={row.nodeName}>{source}{row.nodeName&&' · '+row.nodeName}</small>}</td>
        <td><strong title={row.action}>{browserActionTitle(row.action,t)||'—'}</strong></td>
        <td><span title={row.domain}>{row.domain||'—'}</span></td>
        <td><code title={row.page}>{row.page||'—'}</code></td>
        <td>{duration(row.elapsed)}</td>
        <td title={row.error}><Result t={t} ok={row.ok}/></td>
        <td><button type="button" aria-haspopup="dialog" aria-label={t('bhDetails')} title={t('bhDetails')}><ChevronRight size={16}/></button></td>
      </tr>
    })}</tbody>
  </table>
}

function DeleteCalls({t,selection,close,done}){
  const [busy,wait]=useState(false),[error,report]=useState('')
  async function remove(){
    wait(true);report('')
    try{done(await studio('browserHistoryDelete',selection))}
    catch(e){report(e.message);wait(false)}
  }
  return <Modal open title={t(selection.all?'bhClear':'bhDeleteTitle')} closeLabel={t('close')}
    onClose={()=>{if(!busy)close()}} className="zs-bh-confirm">
    <strong>{selection.all?t('bhClearPrompt'):t('bhDeletePrompt').replace('{n}',selection.ids.length)}</strong>
    <p>{t('bhDeleteHint')}</p>
    {error&&<div role="alert">{error}</div>}
    <div className="zs-row">
      <button type="button" disabled={busy} onClick={close}>{t('bhCancel')}</button>
      <button type="button" className="zs-bh-danger" disabled={busy} onClick={remove}>{t('bhDeleteConfirm')}</button>
    </div>
  </Modal>
}

function Filters({t,query,update,workflows}){
  const [domain,setDomain]=useState('')
  useEffect(()=>{
    if(domain.trim()===(query.domain||''))return
    const timer=setTimeout(()=>update({...query,domain:domain.trim()||undefined}),300)
    return ()=>clearTimeout(timer)
  },[domain,query,update])
  const select=(key,label,all,options)=>
    <select aria-label={t(label)} value={query[key]||''} onChange={e=>{
      const value=e.target.value||undefined
      const next={...query,[key]:value}
      if(key==='workflowId'&&value)next.source='workflow'
      if(key==='source'&&value!=='workflow')delete next.workflowId
      update(next)
    }}>
      <option value="">{t(all)}</option>
      {options.map(([value,name])=><option key={value} value={value}>{name}</option>)}
    </select>
  return <div className="zs-bh-filters">
    <label><Search size={15}/><input type="search" maxLength={255} aria-label={t('bhDomain')} placeholder={t('bhSearch')}
      value={domain} onChange={e=>setDomain(e.target.value)}/></label>
    {select('source','bhSource','bhAllSources',[['workflow',t('bhWorkflow')],['chat',t('bhChat')]])}
    {select('workflowId','bhWorkflow','bhAllFlows',workflows.map(row=>[row.id,row.name||row.id]))}
    {select('actionName','bhAction','bhAllActions',browserActions.map(action=>[action,browserActionTitle(action,t)]))}
    {select('status','bhStatus','bhAllStatuses',[['ok',t('bhOK')],['failed',t('bhFailed')]])}
    <button type="button" disabled={!domain&&!Object.values(query).some(Boolean)}
      onClick={()=>{setDomain('');update({})}}>{t('bhReset')}</button>
  </div>
}

export function BrowserHistory({t}){
  const [query,setQuery]=useState({}),[page,go]=useState(1),[revision,revise]=useState(0)
  const [data,setData]=useState(null),[loading,wait]=useState(true),[error,report]=useState('')
  const [selected,setSelected]=useState([]),[detail,inspect]=useState(null)
  const [selection,ask]=useState(null),[deleted,notify]=useState(null)
  const update=useCallback(value=>{setQuery(value);go(1);notify(null)},[])
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    wait(true);report('');setSelected([])
    studio('browserHistory',{...query,page,limit:pageSize},signal).then(next=>{
      if(signal.aborted)return
      const last=pageCount(next.total,pageSize)
      if(page>last){go(last);return}
      // Deleting or expiring the last call must not make an active filter look like "All workflows".
      setData(previous=>{
        const active=previous?.workflows.find(flow=>flow.id===query.workflowId)
        if(!active||next.workflows.some(flow=>flow.id===active.id))return next
        return {...next,workflows:[active,...next.workflows]}
      })
      wait(false)
    },err=>{if(!signal.aborted){report(err.message);wait(false)}})
    return ()=>controller.abort()
  },[query,page,revision])
  function refresh(count=null){
    notify(count);ask(null);revise(n=>n+1)
  }
  const filtered=Object.values(query).some(Boolean)
  const disabled=loading||!!error
  return <section className="zs-page zs-browser-history">
    <Connection t={t} revision={revision}/>
    <div className="zs-bh-toolbar">
      <div><h2>{t('bhCalls')}</h2><small>{t('bhRetention')}</small></div>
      {selected.length>0&&<span>{t('bhSelected').replace('{n}',selected.length)}</span>}
      <button type="button" onClick={()=>refresh()} disabled={loading}><RefreshCw size={14}/>{t('bhRefresh')}</button>
      <button type="button" disabled={disabled||!selected.length} onClick={()=>ask({ids:selected})}>{t('bhDelete')}</button>
      <button type="button" disabled={disabled||(!filtered&&!data?.total)}
        onClick={()=>ask({all:true})}><Trash2 size={14}/>{t('bhClear')}</button>
    </div>
    <Filters t={t} query={query} update={update} workflows={data?.workflows??[]}/>
    {deleted!==null&&<p role="status">{t('bhDeleted').replace('{n}',deleted)}</p>}
    {error?<div role="alert">{error}</div>:loading?<p role="status">{t('bhLoading')}</p>:data.items.length?<>
      <CallTable {...{t,items:data.items,selected,setSelected,inspect}}/>
      <ResourcePager t={t} label={t('bhCalls')} total={data.total} page={page} size={pageSize} go={go}/>
    </>:<div className="zs-bh-empty">
      <History size={25}/><strong>{t(filtered?'bhNoMatch':'bhEmpty')}</strong>
      {!filtered&&<small>{t('bhEmptyHint')}</small>}
    </div>}
    {detail&&<CallDetail t={t} row={detail} close={()=>inspect(null)}/>}
    {selection&&<DeleteCalls t={t} selection={selection} close={()=>ask(null)} done={res=>refresh(res.deleted)}/>}
  </section>
}
