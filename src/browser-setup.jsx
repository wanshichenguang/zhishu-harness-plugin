import {useCallback,useEffect,useRef,useState} from 'react'
import {Check, CircleCheck, Copy, Folder, Monitor, RefreshCw} from 'lucide-react'
import {Modal} from './controls.jsx'
import {studio} from './requests.js'
import './browser-setup.css'

/** @param {{ t:(key: import('./editor/locales.ts').EditorKey)=>string, className?:string, label?:string, onOpenChange?:(open:boolean)=>void }} props */
export function BrowserSetup({t,className='',label='browserConnect',onOpenChange=undefined}) {
  const [open,setOpen]=useState(false)
  function toggle(value){setOpen(value);onOpenChange?.(value)}
  return <>
    <button type="button" aria-haspopup="dialog" className={'zs-browser-connect '+className} onClick={()=>toggle(true)}>
      <Monitor size={15}/>{t(label)}
    </button>
    {open&&<BrowserDialog t={t} title={t(label)} close={()=>toggle(false)}/>}
  </>
}

function BrowserDialog({t,title:dialogTitle,close}) {
  const [status,setStatus]=useState(null),[busy,setBusy]=useState(''),[error,setError]=useState('')
  const [updated,setUpdated]=useState(false),[copyState,setCopyState]=useState('')
  const current=useRef(null)
  const request=useCallback(async (action='browserStatus',automatic=false)=>{
    if(current.current)return
    const controller=new AbortController()
    current.current=controller
    if(!automatic)setBusy(action)
    try {
      const next=await studio(action,{},controller.signal)
      if(controller.signal.aborted)return
      setError('')
      setStatus(next)
      if(action==='browserSetup')setUpdated(next.state==='outdated'&&!next.error)
    } catch(e) {
      if(!controller.signal.aborted)setError(e.message)
    } finally {
      if(current.current===controller){current.current=null;setBusy('')}
    }
  },[])
  useEffect(()=>{
    void request()
    return ()=>{current.current?.abort();current.current=null}
  },[request])

  const state=status?.state
  const waiting=state==='waiting',reload=state==='outdated'&&updated
  const issue=error||status?.error
  useEffect(()=>{
    if(issue||(!waiting&&!reload))return
    const refresh=()=>{if(!document.hidden)void request('browserStatus',true)}
    const timer=setInterval(refresh,5000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[waiting,reload,issue,request])

  async function copy(){
    try {await navigator.clipboard.writeText(status.path);setCopyState('browserCopied')}
    catch {setCopyState('browserCopyFailed')}
  }
  const ready=state==='connected'&&!issue
  const setup=state==='unconfigured'?'browserPrepare':state==='unavailable'?'browserRetry':
    state==='outdated'&&!reload?'browserUpdate':null
  const title=error?'browserUnavailable':({
    unconfigured:'browserFirst',waiting:'browserWaiting',outdated:reload?'browserReload':'browserOld',
    connected:'browserReady',unavailable:'browserUnavailable',
  })[state]??'browserChecking'
  const Icon=ready?CircleCheck:Monitor
  return <Modal open title={dialogTitle} closeLabel={t('close')} onClose={close} className="zs-browser-dialog">
    <div className="zs-browser-state" role="status" data-ready={ready}>
      <Icon size={20}/><strong>{t(title)}</strong>
      {status?.version&&<span>{state==='outdated'&&status.connectedVersion?'v'+status.connectedVersion+' → ':''}v{status.version}</span>}
    </div>
    {issue&&<div role="alert">{issue}</div>}
    {state==='unconfigured'&&<p>{t('browserFirstHint')}</p>}
    {state==='outdated'&&!reload&&<p>{t('browserOldHint')}</p>}
    {ready&&<p>{t('browserReadyHint')}</p>}
    {(waiting||reload)&&<ol>
      <li>{t('browserAddress')} <code>chrome://extensions</code></li>
      <li>{t('browserMode')}</li>
      <li>{t(reload?'browserReloadHint':'browserLoad')}</li>
    </ol>}
    {(waiting||reload||ready)&&status.path&&<div className="zs-browser-path">
      <Folder size={15}/><code>{status.path}</code>
      <button type="button" onClick={copy}>
        {copyState==='browserCopied'?<Check size={14}/>:<Copy size={14}/>}
        {t(copyState==='browserCopied'?copyState:'browserCopy')}
      </button>
    </div>}
    {copyState==='browserCopyFailed'&&<small role="alert">{t(copyState)}</small>}
    {waiting&&<small>{t('browserInstalled')}</small>}
    <div className="zs-row zs-browser-actions">
      <button type="button" disabled={!!busy} onClick={()=>request()}>
        <RefreshCw size={14}/>{t(busy==='browserStatus'?'browserChecking':'browserCheck')}
      </button>
      {setup&&<button type="button" className="zs-primary"
        disabled={!!busy} onClick={()=>request('browserSetup')}>
        {t(busy==='browserSetup'?'browserPreparing':setup)}
      </button>}
      {ready&&<button type="button" className="zs-primary" onClick={close}>{t('browserDone')}</button>}
    </div>
  </Modal>
}
