import {useEffect, useRef, useState} from 'react'
import {studio} from '../requests.js'
import {usePanel} from './fields.tsx'
import {text} from './values.ts'
import type {Step} from './browserNode.ts'
import css from './Editor.module.css'

type TrialInput = {op:'step';step:Step} | {op:'match';selector:string;rowSelector?:string}
  | {op:'pick';rowSelector?:string;pickRows?:boolean}
type Feedback = {at:string;message:string;error?:boolean;preview?:string}

function TrialStatus({result}:{result:Feedback}) {
  const element=useRef<HTMLDivElement>(null)
  useEffect(()=>{element.current?.scrollIntoView({block:'nearest'})},[result])
  return <div ref={element} role="status" className={result.error?css.issue:css.browserStatus}>
    {result.message}
    {result.preview && <pre>{result.preview}</pre>}
  </div>
}

// A trial owns a separate tab. Never save its ID or test inputs in the workflow.
export function useBrowserTrial() {
  const {t,node}=usePanel()
  const [values,setValues]=useState<Record<string,string>>({})
  const [activeUrl,setUrl]=useState('')
  const [activePage,setPage]=useState('')
  const [busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState<Feedback>()
  const session=useRef<string|undefined>(undefined)
  const pending=useRef<AbortController|undefined>(undefined)

  function release() {
    pending.current?.abort()
    pending.current=undefined
    if (session.current) {
      void studio('browserTrial',{trial:session.current,op:'close'}).catch(()=>{})
      session.current=undefined
    }
  }
  useEffect(()=>release,[])
  function close() {
    release()
    setBusy(false)
    setUrl('')
    setPage('')
    setFeedback(undefined)
  }

  async function run(at:string,input:TrialInput,apply?:(selector:string)=>void) {
    if (pending.current) return
    const request=new AbortController()
    pending.current=request
    const page=activePage || text(node.data.page,'main')
    const trial=session.current??crypto.randomUUID()
    session.current=trial
    setBusy(true)
    setFeedback({at,message:t(input.op==='pick'?'browserPickHint':'browserTrialOpening')})
    try {
      const result=await studio('browserTrial',{trial,page,values,...input},request.signal)
      if (request.signal.aborted) return
      if (result.url) setUrl(result.url)
      if (input.op==='pick') {
        if (!result.selector || result.selector.trim().startsWith('@')) throw Error(t('issue.browser-target'))
        apply?.(result.selector)
        setFeedback({at,message:t('browserPicked')+' · '+(result.label||result.selector)})
      } else if (input.op==='match') {
        const message=input.rowSelector
          ?t('browserColumnMatches').replace('{unique}',result.uniqueRows).replace('{rows}',result.rowCount)
          :t('browserMatchCount').replace('{count}',result.count).replace('{visible}',result.visibleCount)
        setFeedback({at,message})
      } else {
        const action=input.step.action
        if (action==='close_tab') { setUrl(''); setPage('') }
        else if (result.page) setPage(result.page)
        const message=action==='extract_table'?t('browserTrialRows').replace('{count}',result.count+'/'+(result.total??result.count)):t('browserTrialDone')
        const preview=action==='extract_table'?JSON.stringify(result.rows,null,2):action==='read'?JSON.stringify(result.data,null,2):result.url
        setFeedback({at,message,preview:preview?.length>2000?preview.slice(0,2000)+'… '+t('browserTrialMore'):preview||''})
      }
    } catch(error) {
      if (!request.signal.aborted) setFeedback({at,message:error instanceof Error?error.message:String(error),error:true})
    } finally {
      if (!request.signal.aborted) {
        pending.current=undefined
        setBusy(false)
      }
    }
  }

  function status(at:string) {
    return feedback?.at===at && <TrialStatus result={feedback}/>
  }

  return {values,setValues,activeUrl,activePage,busy,run,close,status,clear:()=>setFeedback(undefined)}
}
