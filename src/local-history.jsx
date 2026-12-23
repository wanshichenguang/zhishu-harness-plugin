/** Saved local chats use the hosted Chatbot's date groups and five recent conversations. */
import { useEffect, useState } from 'react'
import { PanelLeftClose, SquarePen } from 'lucide-react'
import { studio } from './requests.js'

export function LocalHistory({app,t,run,session,busy,select,close}) {
  const [page,setPage]=useState({items:[]})
  const [expanded,expand]=useState(false)
  const [loading,wait]=useState(true)
  const [error,report]=useState('')
  const [offset,seek]=useState(0)
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!attempt)return
    const ctrl=new AbortController()
    wait(true);report('')
    studio('localChats',{id:app.id,offset},ctrl.signal).then(result=>{
      if(ctrl.signal.aborted)return
      setPage(old=>offset?{...result,items:[...new Map([...old.items,...result.items].map(row=>[row.id,row])).values()]}:result)
    },e=>{if(!ctrl.signal.aborted)report(e.message)}).finally(()=>{if(!ctrl.signal.aborted)wait(false)})
    return ()=>ctrl.abort()
  },[app.id,offset,attempt])
  const background=page.items.some(row=>row.state==='running' && row.id!==session)
  useEffect(()=>{
    function refresh(){
      if(!document.hidden){seek(0);retry(n=>n+1)}
    }
    refresh()
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('focus',refresh)
    return ()=>{
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('focus',refresh)
    }
  },[run])
  useEffect(()=>{
    if(!background)return
    const ctrl=new AbortController()
    const timer=setInterval(async()=>{
      if(document.hidden)return
      try {
        const {items}=await studio('liveLogs',{id:app.id},ctrl.signal)
        if(!ctrl.signal.aborted && page.items.some(r=>r.state==='running' && r.id!==session && !items.some(i=>i.conversation_id===r.id))) {
          seek(0);retry(n=>n+1)
        }
      } catch { /* Recheck on the next tick. */ }
    },3000)
    return ()=>{ctrl.abort();clearInterval(timer)}
  },[background,app.id,session,page])
  const dates=new Intl.DateTimeFormat(undefined,{dateStyle:'medium'})
  const today=dates.format(new Date())
  const groups=new Map()
  for(const row of expanded?page.items:page.items.slice(0,5)){
    const date=dates.format(row.updated)
    if(!groups.has(date))groups.set(date,[])
    groups.get(date).push(row)
  }
  const clock=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
  return <>
    <button className="zs-history-shade" aria-label={t('hideHistory')} onClick={close} tabIndex={-1}/>
    <aside className="zs-local-history" aria-label={t('history')}>
      <header><strong>{t('history')}</strong>
        <button title={t('hideHistory')} aria-label={t('hideHistory')} onClick={close}><PanelLeftClose size={16}/></button>
      </header>
      <button className="zs-compose-chat" disabled={busy} onClick={()=>select()}><SquarePen size={15}/>{t('resetChat')}</button>
      <nav>
        {Array.from(groups,([date,rows])=><section key={date}>
          <small>{date===today?t('chatToday'):date}</small>
          {rows.map(row=><button type="button" key={row.id} disabled={busy}
            title={(row.title||t('resetChat'))+' · '+row.id.slice(0,8)} aria-current={session===row.id?'true':undefined}
            onClick={()=>select(row)}>
            <span>{row.title||t('resetChat')}</span>
            <small data-state={row.state}>{row.state==='running'?t('running'):clock.format(row.updated)}</small>
          </button>)}
        </section>)}
        {page.items.length>5 && <button className="zs-chat-more" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
          {t(expanded?'showLessChats':'showMoreChats')}
        </button>}
        {expanded && page.more && <button className="zs-chat-more" disabled={loading||busy} onClick={()=>seek(page.items.length)}>{t('moreChats')}</button>}
        {error?<p role="alert">{error}<button onClick={()=>retry(n=>n+1)}>{t('retry')}</button></p>:
          !page.items.length && <p>{t(loading?'loadingData':'noChats')}</p>}
      </nav>
    </aside>
  </>
}
