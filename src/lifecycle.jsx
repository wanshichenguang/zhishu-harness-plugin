import {useEffect,useState} from 'react'
import {Cloud,CloudDownload,Pause,Play,Trash2,Network,CloudUpload,LockKeyhole,Users} from 'lucide-react'
import {studio} from './requests.js'
import {DependencyDialog} from './dependencies.jsx'
import {Modal} from './controls.jsx'
import {ResourcePager,marketPageSize,pageCount} from './resource-pager.jsx'

export const lifecycleZh={
  cloud:'我的云端',cloudSave:'上传云端',cloudSaved:'已存云端',cloudOnly:'云端私有',
  cloudHint:'按版本管理我的资源。恢复工作流会生成新草稿，恢复其他资源会保留当前本地版本。',cloudEmpty:'暂无云端版本。请先在本地选择资源，点击「上传云端」。',
  references:'查看引用',noneUsing:'暂未发现引用',restoreCloud:'恢复到本地',deleteCloud:'删除云端版本',
  restored:'已恢复到本地',cloudGone:'将删除这个云端版本。本地副本会保留。',withdrawHint:'停止这个版本的新下载。引用它的市场模板将无法安装，已托管应用可以继续运行。',
  hostedPause:'停用',hostedResume:'恢复运行',hostedDelete:'删除托管应用',paused:'已停用',hostedPrivate:'仅本人',hostedPublic:'登录用户可用',
  hostedConfirm:'更改托管应用',pauseHint:'停止接收新对话和新消息。可随时恢复。',deleteHostHint:'将永久停用原链接及密钥。保留运行记录、本地草稿和市场模板。',
  accessHint:'只更改谁可以使用此应用，不会公开工作流源码。',switchOwner:'改为仅本人',switchPublic:'开放给登录用户',
  localGone:'将移除本地副本及本地版本。云端与市场不受影响。',promote:'设为市场当前版',cloudNow:'市场当前版',olderPublic:'已分享 · 历史版',
  publishPrivate:'保存到我的云端',privateHint:'仅本人可恢复。引用的本地资源将作为私有版本上传。',runAccess:'谁可以运行',templateScope:'模板与依赖',draftChanged:'草稿已修改',hostVersion:'托管',cloudNote:'上传的资源定义不包含保存在本机的认证请求头。',activeRefs:'被以下工作流引用',
}
export const lifecycleEn={
  cloud:'My cloud',cloudSave:'Upload',cloudSaved:'In cloud',cloudOnly:'Private',
  cloudHint:'Restore workflows as new drafts. Other resources retain the current local version.',cloudEmpty:'Upload a local resource to see its versions here.',
  references:'References',noneUsing:'No references found',restoreCloud:'Restore locally',deleteCloud:'Delete cloud version',
  restored:'Restored locally',cloudGone:'Delete this cloud version and keep the local copy.',withdrawHint:'This stops new downloads, including dependent template installs. Hosted apps can continue running.',
  hostedPause:'Pause',hostedResume:'Resume',hostedDelete:'Delete hosted app',paused:'Paused',hostedPrivate:'Only me',hostedPublic:'Signed-in users',
  hostedConfirm:'Change hosted app',pauseHint:'Stop accepting new chats and messages until resumed.',deleteHostHint:'Retire the URL and keys permanently. Run history, local drafts and templates remain.',
  accessHint:'Change who can use the app. Its source stays separate.',switchOwner:'Make private',switchPublic:'Allow signed-in users',
  localGone:'Remove this local copy and its version history. Cloud and market copies remain.',promote:'Set market default',cloudNow:'Market default',olderPublic:'Shared · previous',
  publishPrivate:'Save to my cloud',privateHint:'Only you can restore it. Local dependencies are uploaded privately.',runAccess:'Who can run',templateScope:'Template and dependencies',draftChanged:'Draft changed',hostVersion:'Hosted',cloudNote:'Authentication headers saved on this device are excluded.',activeRefs:'Referenced by',
}

export function HostedActions({row,t,reload}){
  const [busy,setBusy]=useState(false),[error,report]=useState('')
  const paused=row.enabled===false, shared=row.access==='signed-in'
  async function change(operation,hint){
    if(!window.confirm(row.name+' · '+t('hostedConfirm')+'\n\n'+t(hint)))return
    setBusy(true);report('')
    try{await studio('hostChange',{id:row.id,revision:row.revision,operation});reload()}
    catch(e){report(e.message)}finally{setBusy(false)}
  }
  if(!row.revision)return null
  return <>
    <div className="zs-life-meta"><span>{t(shared?'hostedPublic':'hostedPrivate')}</span>{paused&&<span>{t('paused')}</span>}</div>
    <button disabled={busy} onClick={()=>change(shared?'owner':'signed-in','accessHint')}>
      {shared?<LockKeyhole size={14}/>:<Users size={14}/>}{t(shared?'switchOwner':'switchPublic')}</button>
    <button disabled={busy} onClick={()=>change(paused?'enable':'pause',paused?'hostedResume':'pauseHint')}>
      {paused?<Play size={14}/>:<Pause size={14}/>}{t(paused?'hostedResume':'hostedPause')}</button>
    {paused&&<button disabled={busy} className="zs-life-danger" aria-label={t('hostedDelete')} title={t('hostedDelete')}
      onClick={()=>change('remove','deleteHostHint')}><Trash2 size={14}/></button>}
    {error&&<span role="alert">{error}</span>}
  </>
}

export function CloudResources({kind,query,t,revision,Glyph}){
  const [page,go]=useState(1),[data,load]=useState(),[generation,update]=useState(0)
  const [busy,setBusy]=useState(false),[error,report]=useState(''),[notice,notify]=useState('')
  const [dialog,show]=useState(null)
  const [plan,preview]=useState(null)
  useEffect(()=>{
    const ctrl=new AbortController()
    load(null);report('')
    studio('cloudList',{kind,query,page},ctrl.signal).then(result=>{
      if(ctrl.signal.aborted)return
      const last=pageCount(result.total,marketPageSize)
      if(page>last)go(last);else load(result)
    },e=>{if(!ctrl.signal.aborted)report(e.message)})
    return ()=>ctrl.abort()
  },[kind,query,page,revision,generation])
  async function act(row,operation){
    setBusy(true);report('');notify('')
    try{
      if(operation==='submit'&&row.kind==='workflow'){
        preview({...await studio('cloudSharePlan',{id:row.id}),market:true,standalone:true})
      }else if(operation==='share'){
        for(const item of [...plan.items,plan.template]){
          const state=await studio('cloudChange',{id:item.id,revision:item.revision,operation:'submit'})
          if(state!=='published'){notify(item.name+' · '+t('pendingReview'));break}
          if(item===plan.template)notify(item.name+' · '+t('templatePublished'))
        }
        update(n=>n+1)
      }else if(operation==='refs'||operation==='delete'||operation==='unshare'){
        const {items}=await studio('cloudReferences',{id:row.id})
        show({row,items,operation})
      }else if(operation==='restore'){
        if(!window.confirm(row.name+' · v'+row.version+'\n\n'+t('cloudHint')))return
        await studio('cloudRestore',{id:row.id});notify(t('restored')+' · '+row.name)
      }else{
        if(operation==='submit'&&!window.confirm(row.name+' · v'+row.version+'\n\n'+t('reviewConfirm')))return
        await studio('cloudChange',{id:row.id,revision:row.revision,operation:operation==='submit'?'submit':dialog.operation})
        show(null);update(n=>n+1)
      }
    }catch(e){show(null);report(e.message)}finally{if(operation==='share')preview(null);setBusy(false)}
  }
  return <section className="zs-cloud">
    <p className="zs-life-info"><Cloud size={17}/>{t('cloudHint')}</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!data&&!error&&<p>{t('loadingData')}</p>}
    {data?.items.length===0&&<p className="zs-empty">{t(query?'empty':'cloudEmpty')}</p>}
    {data?.items.map(row=>{
      const listed=['published','pending'].includes(row.state)
      return <article className="zs-cloud-row" key={row.id}>
        <span className="zs-resource-icon"><Glyph size={19}/></span>
        <div><strong>{row.kind==='skill'?row.slug:row.name}</strong><small>v{row.version} · {new Date(row.created_at).toLocaleDateString()}</small></div>
        <span className="zs-life-state">{t(row.state==='published'?(row.published_version_id===row.id?'cloudNow':'olderPublic'):
          ({pending:'pendingReview',rejected:'rejectedResource',withdrawn:'withdrawnResource'})[row.state]??'cloudOnly')}</span>
        <div className="zs-life-actions">
          <button disabled={busy} onClick={()=>act(row,'refs')}><Network size={14}/>{t('references')}</button>
          <button disabled={busy} onClick={()=>act(row,'restore')}><CloudDownload size={14}/>{t('restoreCloud')}</button>
          {row.state==='published'&&row.published_version_id!==row.id&&<button disabled={busy} onClick={()=>act(row,'submit')}>{t('promote')}</button>}
          <button disabled={busy} onClick={()=>act(row,listed?'unshare':'submit')}>{!listed&&<CloudUpload size={14}/>}{t(listed?'withdrawResource':'shareMarket')}</button>
          {!listed&&<button className="zs-life-danger" disabled={busy} title={t('deleteCloud')} aria-label={t('deleteCloud')} onClick={()=>act(row,'delete')}><Trash2 size={14}/></button>}
        </div></article>
    })}
    {data&&<ResourcePager t={t} label={t('cloud')} page={page} go={go} total={data.total} size={marketPageSize}/>}
    <DependencyDialog plan={plan} busy={busy} t={t} close={()=>preview(null)} confirm={()=>act(plan.template,'share')}/>
    {dialog&&<Modal open title={dialog.row.name+' · v'+dialog.row.version} className="zs-dependency-dialog" closeLabel={t('close')} onClose={()=>show(null)}>
      <p>{t(dialog.items.length?'activeRefs':'noneUsing')}</p>
      <ul>{dialog.items.map((name,i)=><li key={i}>{name}</li>)}</ul>
      {dialog.operation!=='refs'&&<>
        <p>{t(dialog.operation==='delete'?'cloudGone':'withdrawHint')}</p>
        <div className="zs-row"><button onClick={()=>show(null)}>{t('dependencyCancel')}</button>
          <button className="zs-life-danger" disabled={busy||dialog.operation==='delete'&&!!dialog.items.length}
            onClick={()=>act(dialog.row,'confirm')}>{t(dialog.operation==='delete'?'deleteCloud':'withdrawResource')}</button></div>
      </>}
    </Modal>}
  </section>
}
