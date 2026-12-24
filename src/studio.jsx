import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, Download, Upload, Save, Undo2, Redo2, Play, Square, History, CloudUpload, Maximize2, Minimize2, Plus, Trash2, ChevronRight, Settings2, Braces, MessageSquare, X, Copy, Share2, PanelLeftOpen, SquarePen } from 'lucide-react'
import { WorkflowEditor } from './editor/WorkflowEditor.tsx'
import { EditorStore, documentScope, savedDocument } from './editor/store.ts'
import { ChecklistButton } from './editor/ChecklistButton.tsx'
import { StepRunDialog } from './editor/StepRun.tsx'
import { FeaturesPanel } from './editor/FeaturesPanel.tsx'
import { EnvironmentPanel } from './editor/EnvironmentPanel.tsx'
import { ConversationPanel } from './editor/ConversationPanel.tsx'
import { CardMenu, MenuItemButton, Modal, MarkdownText } from './controls.jsx'
import { DependencyDialog, PublicationItems } from './dependencies.jsx'
import {ResourcePager,useResourcePage} from './resource-pager.jsx'
import { call,studio, CurrentSession } from './requests.js'
import { RunLogs, RunLogDialog } from './logs.jsx'
import {HumanReview} from './human-review.jsx'
import './studio.css'
import { runTrace } from './run-trace.js'
import { readEvents, reconnectAfter } from './run-stream.js'
import { conversationHistory } from './runtime/turn-memory.js'
import { LocalHistory } from './local-history.jsx'
import { Trace, Chat, useChat, outputText, PreviewFields } from './chat.jsx'
import { StepTimeline } from './step-timeline.jsx'
import { ToolActivity } from './tool-activity.jsx'
import { isFileInput, pictureTypes, readUploads } from './editor/previewUploads.ts'
import { Artifacts } from './artifacts.jsx'
import { appIcon, ICON_EMOJIS, ICON_BACKGROUNDS } from './app-icon.js'

export function AppIcon({ value, size = 38, fontSize = Math.round(size*.55) }) {
  const [broken, setBroken] = useState('')
  const icon = appIcon(value)
  const style = { width:size, height:size, fontSize }
  if (icon.type === 'image' && broken !== icon.value) return <img className="zs-app-icon" style={style} src={icon.value}
    alt="" referrerPolicy="no-referrer" loading="lazy" onError={()=>setBroken(icon.value)}/>
  const shown = icon.type === 'emoji' ? icon : appIcon()
  return <span aria-hidden="true" className="zs-app-icon" style={{ ...style, backgroundColor:shown.background }}>{shown.value}</span>
}

function IconPicker({ app, t, close, save }) {
  const [icon, change] = useState(()=>appIcon(app))
  const background = icon.background ?? ICON_BACKGROUNDS[0]
  return <Modal open title={t('avatar')} onClose={close} closeLabel={t('close')}>
    <div className="zs-icon-picker">
      <AppIcon value={icon} size={52}/>
      <label className="zs-fields">{t('imageUrl')}
        <input type="url" placeholder="https://…" maxLength={2048} value={icon.type==='image'?icon.value:''}
          onChange={e=>change(e.target.value?{type:'image',value:e.target.value}:appIcon())}/>
      </label>
      <div className="zs-swatches">{ICON_EMOJIS.map(value=>
        <button key={value} title={value} aria-pressed={value===icon.value} onClick={()=>change({ type:'emoji', value, background })}>{value}</button>)}</div>
      <div className="zs-swatches">{ICON_BACKGROUNDS.map(color=>
        <button aria-label={color} title={color} key={color} aria-pressed={background===color} disabled={icon.type==='image'}
          style={{backgroundColor:color}} onClick={()=>change({...icon,background:color})}/>)}</div>
      <button className="zs-primary" disabled={icon.type==='image' && !URL.canParse(icon.value) || icon.type==='image' && appIcon(icon).type!=='image'} onClick={()=>save(icon)}>{t('confirm')}</button>
    </div>
  </Modal>
}

/** The editor and the local app share uploads, chat history, approvals and live results. */
function useWorkflowRun({id,doc,t,et,busy,report,action,save,local,onLaunch,newChat,initialThread}) {
  const sessionId=useContext(CurrentSession)
  const [progress, update] = useState({ events: [] })
  const [run, follow] = useState(()=>activeRun(initialThread))
  const [query, setQuery] = useState(()=>initialThread?.items.at(-1)?.query??'')
  const chat = useChat(initialThread)
  function activeRun(page) {
    const last=page?.items.at(-1)
    return last?.state==='running'?last.runId:null
  }
  const [single, setSingle] = useState(false)
  const isChat = doc.app.mode === 'advanced-chat' && !single
  const upload = doc.workflow.features?.file_upload
  const extensions = upload?.allowed_file_extensions?.map(item=>item.toLowerCase().replace(/^\./,''))
  const types = pictureTypes.filter(type=>!extensions?.length || extensions.includes(type.slice(6)) || type==='image/jpeg' && extensions.includes('jpg'))
  const policy = upload?.enabled && (upload.allowed_file_types ?? ['image']).includes('image')
    && (upload.allowed_file_upload_methods ?? ['local_file']).includes('local_file') && types.length
    ? {limit:upload.number_limits ?? 3, types} : null
  const launch = async (inputs, node, pool, files=[]) => {
    const chatting = !node && doc.app.mode === 'advanced-chat'
    const history = local ? undefined : chatting ? conversationHistory(chat.turns.map((turn,i) =>
      i===chat.turns.length-1 && !single ? {...turn,...current} : turn)) : []
    const target=local?{id}:await save()
    const guid = await studio(local?'runVersion':'debug', { ...target, inputs, node, pool, files, history, sessionId:sessionId(), conversation:chatting?chat.session:undefined })
    if (chatting) {
      chat.begin(inputs['sys.query'],single ? {} : current,files,guid)
      setQuery(inputs['sys.query'])
    }
    setSingle(!!node)
    onLaunch?.(chat.session); update({ state: 'running', events: [], runId:guid }); follow(guid)
  }
  const submit = (form,question,pictures=[]) => action(async () => {
    const data = new FormData(form)
    const inputs = Object.fromEntries(fields.flatMap(field=>{
      if (isFileInput(field)) return []
      const value = data.get(field.variable)
      if (field.type==='checkbox') return [[field.variable,value==='on']]
      if (field.type==='array'||field.type==='json_object') {
        if(!value?.trim()&&!field.required)return []
        let parsed
        try {parsed=JSON.parse(value)} catch { /* Report syntax and type errors against the named input below. */ }
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)!==(field.type==='array')){
          const control=form.elements.namedItem(field.variable)
          const options=control?.closest('details')
          if(options)options.open=true
          throw Error((field.label||field.variable)+' · '+t(field.type==='array'?'expectArray':'expectObject'))
        }
        return [[field.variable,parsed]]
      }
      return value ? [[field.variable,field.type==='number'?Number(value):value]] : []
    }))
    const files = await readUploads(fields.filter(isFileInput).map(field=>({field,
      files:data.getAll(field.variable).filter(file=>file instanceof File && file.name)})), et, pictures)
    inputs['sys.query'] = question || (files.length ? t(files.every(file=>file.mediaType)?'imageOnly':'fileOnly') : '')
    await launch(inputs,undefined,undefined,files)
    for (const input of form.querySelectorAll('input[type=file]')) input.value=''
  })
  useEffect(() => {
    if (!run) return
    const ctrl=new AbortController()
    let pending, timer
    let replay=false
    // Coalesce bursts of synchronous nodes before copying the trace or redrawing the canvas.
    function flush(){
      clearTimeout(timer)
      if(!pending || ctrl.signal.aborted)return
      const {reply,nodes,delta,rounds}=pending
      pending=null
      const replace=replay
      replay=false
      update(old=>{
        let byNode=replace?undefined:old.byNode
        if(rounds.length){
          byNode=new Map(byNode)
          for(const {id,...item} of rounds){
            const list=byNode.get(id)?.slice()??[]
            const index=list.findIndex(r=>r.attempt===item.attempt && r.round===item.round)
            list[index<0?list.length:index]=item
            byNode.set(id,list)
          }
        }
        return {...reply,approvals:reply.approvals??(replace?[]:old.approvals),byNode,runId:run,stream:replace?delta:(old.stream??'')+delta,
          events:replace?nodes:nodes.length?[...old.events,...nodes]:old.events}
      })
    }
    async function read() {
      let delay=500
      while(!ctrl.signal.aborted) {
        let done=false,foreign=false
        try {
          await readEvents(signal=>studio('stream',{run},signal),ctrl.signal,(_,frame)=>{
            if(done || ctrl.signal.aborted)return
            const {agentRounds, ...reply}=frame
            delay=500
            if(!pending){
              pending={nodes:[],delta:'',rounds:[]}
              timer=setTimeout(flush,40)
            }
            pending.reply=reply
            if(agentRounds)pending.rounds.push(...agentRounds)
            for(const event of reply.events){
              if(event.name.startsWith('NodeRun') || event.name==='NodeActivity')pending.nodes.push(event)
              if(event.name==='AnswerChunk')pending.delta+=event.data.text
            }
            done=reply.state!=='running'
            if(done||reply.approvals?.length)flush()
          },()=>done)
          if(ctrl.signal.aborted)return
          if(done){follow(null);return}
        } catch (error) {
          if(ctrl.signal.aborted)return
          if(done){follow(null);return}
          if([401,403,404].includes(error.status)){
            flush()
            update(old=>({...old,approvals:[],warning:error.message,state:'unknown'}))
            follow(null)
            return
          }
          foreign=error.status===409
        }
        flush()
        // Disconnection is not cancellation. The stream endpoint always replays from the beginning.
        replay=true
        update(old=>({...old,warning:t(foreign?'otherInstance':'reconnecting'),foreign}))
        await reconnectAfter(foreign?15000:delay,ctrl.signal)
        delay=Math.min(delay*2,8000)
      }
    }
    void read()
    return () => {clearTimeout(timer);ctrl.abort()}
  }, [run])
  const {traces:baseTraces,states,values,edges}=useMemo(()=>{
    const result=runTrace(progress.events,progress.state,progress.error,progress.finishedAt,doc.workflow.graph)
    result.values.push({nodeId:'sys',name:'query',value:query})
    return result
  },[progress.events,progress.state,progress.error,progress.finishedAt,doc.workflow.graph,query])
  const traces=useMemo(()=>progress.byNode?baseTraces.map(row=>progress.byNode.has(row.id)
    ?{...row,agentRounds:progress.byNode.get(row.id)}:row):baseTraces,[baseTraces,progress.byNode])
  const trace=row=><Trace key={row.id} row={row} t={t} run={progress.runId}/>
  const fields = (doc.workflow.graph.nodes.find(node => node.data.type === 'start')?.data.variables ?? []).filter(field=>!field.hide)
  const stream = progress.stream??''
  const current = progress.runId ? { traces, state:progress.state, text:outputText(progress.outputs) || stream, evidence:progress.evidence,
    workflowId:id, runId:progress.runId, artifacts:progress.artifacts, resume:progress.resume,
    partial:progress.partial===true||progress.outputs?.__zhishu_partial===true,
    error:progress.error, warning:progress.warning, waiting:progress.approvals?.length }
    : progress.warning ? {warning:progress.warning,...(progress.state && {state:progress.state})} : {}
  const approvals = run && progress.approvals?.map(item =>
    <HumanReview key={item.id} item={item} busy={busy} submit={({decisions})=>studio('decide',{run,approval:item.id,decisions})}/>)

  function restore(page,keepDraft=false) {
    update({events:[]});setQuery(page?.items.at(-1)?.query??'');report('');chat.restore(page,keepDraft)
    follow(activeRun(page))
  }
  const view=isChat ? <Chat key={chat.session} chat={chat} t={t} et={et} fields={fields} current={current}
      identity={<><AppIcon value={doc.app} size={28} fontSize={19}/>{doc.app.name}</>}
      policy={policy} active={!!run} busy={busy} send={submit} foreign={progress.foreign}
      reset={newChat??restore}
      earlier={()=>action(async()=>chat.prepend(await studio('localTurns',{id,conversation:chat.session,before:chat.before})))}
      stop={()=>action(()=>studio('stop',{run}))}
      intro={<div className="zs-welcome"><AppIcon value={doc.app} size={44}/><strong>{doc.app.name}</strong>
        {doc.workflow.features?.opening_statement && <MarkdownText text={doc.workflow.features.opening_statement}/>}</div>}>
      {approvals}
    </Chat> : <>
    <form className="zs-fields" onSubmit={e => {
      e.preventDefault()
      void submit(e.currentTarget,query)
    }}>
      {!(single&&run)&&<>
        <PreviewFields fields={fields} disabled={busy || !!run} t={t}/>
        <textarea name="sys.query" aria-label={t('ask')} placeholder={t('ask')} value={query} required={doc.app.mode === 'advanced-chat'}
          onChange={e => setQuery(e.target.value)} rows={4}/>
      </>}
      {run ? <button type="button" onClick={() => action(() => studio('stop', { run }))}><Square size={14}/>{t('cancel')}</button>
        : <button className="zs-primary" disabled={busy}><Play size={14}/>{t('run')}</button>}
    </form>
    {progress.state && <p role="status">{t(progress.state)}</p>}
    {approvals}
    <StepTimeline steps={traces} state={progress.state} waiting={current.waiting} t={t} trace={trace}/>
    <ToolActivity key={progress.runId} steps={traces} active={!!run} run={progress.runId} t={t}/>
    {progress.error && <div role="alert">{progress.error}</div>}
    {progress.warning && <div role="alert">{progress.warning}</div>}
    {progress.outputs ? <MarkdownText text={progress.outputs.answer ?? JSON.stringify(progress.outputs, null, 2)}/> :
      stream && <MarkdownText text={stream}/>}
    <Artifacts t={t} id={id} run={progress.runId} files={progress.artifacts}/>
    </>
  function resetStep(){
    if(single && !run){setSingle(false);update({events:[]});chat.clear()}
  }
  return {view,run,launch,resetStep,states,edges,values,trace,traces,query,chat,restore,isChat}
}

function Editor({ initial, hosted, catalog, et, t, leave, published, openLocal }) {
  const sessionId=useContext(CurrentSession)
  const [installed, setInstalled]=useState(catalog.installed)
  const skillPicker=useMemo(()=>({
    async load(signal) {
      const result=await studio('globalSkills',{sessionId:sessionId()},signal)
      return result.filter(row=>row.discoveredOnly || row.modelInvocable)
    },
    plan:name=>studio('skillImportPlan',{name,sessionId:sessionId()}),
    async mount({name,digest,local},upload) {
      const key=local??(await studio('skillImport',{name,sessionId:sessionId(),digest})).local
      const sync=async()=>{
        const row=await studio('resourceSummary',{id:key})
        if(!row||row.issue)throw Error(row?.issue||et('resourceMissing'))
        setInstalled(current=>[row,...current.filter(r=>r.local!==key)])
      }
      await sync()
      if(upload){await studio('cloudUpload',{id:key});await sync()}
      return key
    },
  }),[sessionId,et])
  const [store] = useState(() => new EditorStore(initial.document))
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const doc = snapshot.document
  const [saved, markSaved] = useState(doc)
  const last = useRef({ doc, hash: initial.hash })
  const queue = useRef(Promise.resolve())
  const [error, report] = useState('')
  const [busy, wait] = useState(false)
  const [access, setAccess] = useState('local')
  const [share,setShare] = useState(true)
  const [versions, history] = useState([])
  const [publishedVersion, notify] = useState(null)
  const [publishedId,setPublishedId] = useState(null)
  const liveVersion=publishedId??hosted?.current_version_id??initial.hostedVersion
  const [publication, setPublication] = useState(null)
  const [panel, show] = useState('')
  const [step, choose] = useState(null)
  const [knowledge, setKnowledge] = useState(null)
  const [knowledgeIssue, setKnowledgeIssue] = useState('')
  const [attempt, retryKnowledge] = useState(0)
  const selectedType = doc.workflow.graph.nodes.find(node => node.id === snapshot.selected)?.data.type
  const needsKnowledge = selectedType === 'knowledge-retrieval' || selectedType === 'dsh-agent'
  const id = initial.id
  const [plugins,setPlugins]=useState([])
  useEffect(()=>{
    let current=true
    studio('plugins',{id}).then(rows=>{if(current)setPlugins(rows)},e=>{if(current)report(e.message)})
    return ()=>{current=false}
  },[id])
  const save = useCallback(() => {
    const operation = queue.current.then(async () => {
      const current = store.getSnapshot().document
      if (last.current.doc !== current) {
        const { hash } = await studio('save', { id, hash: last.current.hash, document: savedDocument(current) })
        last.current = { hash, doc: current }
        markSaved(current); report('')
      }
      return { id, hash: last.current.hash }
    })
    queue.current = operation.catch(e => report(t('saveFailed') + ' · ' + e.message))
    return operation
  }, [id, store, t])
  useEffect(() => {
    if (doc === saved) return
    const timer = setTimeout(save, 850)
    const warn = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => { clearTimeout(timer); window.removeEventListener('beforeunload', warn) }
  }, [doc, saved, save])
  useEffect(() => {
    if (!needsKnowledge || knowledge) return
    const controller = new AbortController()
    const get = path => call('GET', path, null, controller.signal)
    setKnowledgeIssue('')
    async function load() {
      let label = 'collectionsFailed'
      try {
        const choices = new Map()
        for (let page = 1; ; page++) {
          const {items,total} = await get('/knowledge/collections?page_size=100'+(page===1?'':'&page='+page))
          for(const item of items)choices.set(item.id,{ id:item.id, name:item.name, documents:item.document_count??0,
            economy:item.indexing_technique==='economy', shared:item.editable===false })
          if(!items.length || page*100>=total || (total==null && items.length<100))break
        }
        const datasets=[...choices.values()]
        label = 'configFailed'
        const config = await get('/knowledge/config')
        if (!controller.signal.aborted) setKnowledge({ datasets, rerankModels: config.rerank_models ?? [],
          fields: async ids => (await Promise.all(ids.map(key => call('GET','/knowledge/collections/' + key + '/metadata'))))
            .flatMap(row => row.fields) })
      } catch (error) {
        if (!controller.signal.aborted) setKnowledgeIssue(error.status === 401 ? t('offline') : t(label) + ' · ' + error.message)
      }
    }
    void load()
    return () => controller.abort()
  }, [needsKnowledge, knowledge, attempt, t])
  const models = useMemo(() => ({ groups: [{ id: 'platform', name: t('title'), models: catalog.models }] }), [catalog, t])
  const agent = useMemo(() => ({ plugins,skillPicker,knowledge, knowledgeStatus: knowledgeIssue ? '' : t('loadingData'), choices: [
    ...catalog.drafts.filter(row => row.id !== id).map(row => ({id:row.id,name:row.name,kind:'workflow',source:'local'})),
    ...installed.filter(row=>!row.draftId && !row.issue).map(row => ({
    id: row.local, name: row.name, kind: row.kind, source: row.own?'local':'platform',
    slug:row.slug,description:row.description,version:row.version,uploaded:!!row.id,
  }))], readPrompt: key => studio('resource', { id: key }) }), [catalog, installed, skillPicker, id, knowledge, knowledgeIssue, t,plugins])
  const action = async fn => {
    report(''); wait(true)
    try { await fn() } catch (e) { report(e.message) } finally { wait(false) }
  }
  const close = () => show('')
  const {view,run,launch,resetStep,states,edges,values,trace,traces,query}=useWorkflowRun({
    id,doc,t,et,busy,report,action,save,onLaunch(){store.select(null);choose(null);show('preview')},
  })
  const [wide,expandPreview]=useState(false)
  const runSaved = ()=>action(async()=>{
    await save()
    await openLocal(id)
  })
  const sidebar = { store, t: et, readonly: false, close }
  function selectPanel(key) {
    if (key==='preview' && panel!=='preview') {
      store.select(null)
      resetStep()
    }
    show(previous => previous === key ? '' : key)
  }
  const [attemptPlan, retryPlan] = useState(0)
  useEffect(() => {
    if (panel !== 'publish' || access === 'local') {
      setPublication(null)
      return
    }
    let cancelled = false
    setPublication(null)
    save().then(async saved => {
      if (cancelled) return
      const request = { ...saved, access, current: liveVersion, share }
      const plan = await studio('publicationDependencies', request)
      if (!cancelled) setPublication({ request, plan, doc })
    }).catch(e => { if (!cancelled) setPublication({ error:e.message }) })
    return () => { cancelled = true }
  }, [panel, access, share, liveVersion, save, doc, attemptPlan])
  const ready = access === 'local' || (publication?.doc === doc &&
    publication.request.access === access && publication.request.share === share)
  function publish() {
    if (!ready || busy) return
    return action(async () => {
      const request = access === 'local'
        ? { ...await save(), access, share:false }
        : { ...publication.request, confirmation:publication.plan.confirmation }
      const result = await studio('publish', request).catch(e => {
        retryPlan(value => value + 1)
        throw e
      })
      if(result.current)setPublishedId(result.current)
      notify({...result,local:access==='local'}); published(); close()
    })
  }
  return <section className="zs-studio">
    <div className="zs-bar">
      <Icon icon={ArrowLeft} label={t('back')} disabled={busy} onClick={() => action(async () => {
        if (run && !window.confirm(t('stopAndLeave'))) return
        if (run) await studio('stop', { run })
        await save(); leave()
      })}/>
      <button type="button" className="zs-edit-avatar" aria-label={t('avatar')} title={t('avatar')} onClick={()=>show('avatar')}>
        <AppIcon value={doc.app} size={32}/>
      </button>
      <input aria-label={t('name')} maxLength={120} value={doc.app.name} onChange={event => {
        const name = event.target.value
        store.updateDocument(old => ({ ...old, app: { ...old.app, name } }))
      }}/>
      <small>{t(doc === saved ? 'saved' : 'dirty')}</small>
      <RunLogs row={initial} t={t}/>
      <Icon icon={Save} label={t('save')} onClick={() => action(save)} disabled={busy}/>
      <Icon icon={Undo2} label={t('undo')} onClick={() => store.undo()} disabled={!snapshot.canUndo}/>
      <Icon icon={Redo2} label={t('redo')} onClick={() => store.redo()} disabled={!snapshot.canRedo}/>
      <Icon icon={Braces} label={t('vars')} onClick={() => selectPanel('vars')}/>
      <Icon icon={MessageSquare} label={t('conversation')} onClick={() => selectPanel('conversation')}/>
      <Icon icon={Settings2} label={t('features')} onClick={() => selectPanel('features')}/>
      <Icon icon={Download} label={t('exportFile')} onClick={() => action(async () => {
        const source = await studio('export', await save())
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([source], { type: 'text/yaml' }))
        link.download = doc.app.name + '.yml'; link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      })}/>
      <Icon icon={History} label={t('versions')} onClick={() => action(async () => {
        history(await studio('versions', { id })); show('versions')
      })}/>
      <ChecklistButton store={store} t={et}/>
      <button onClick={() => selectPanel('preview')}><Play size={14}/>{t('preview')}</button>
      <button className="zs-primary" onClick={() => { setAccess(liveVersion?'owner':'local'); setShare(!liveVersion); show('publish') }}><CloudUpload size={15}/>{t('publish')}</button>
    </div>
    {error && <div role="alert">{error}<Icon icon={X} label={t('close')} onClick={() => report('')}/></div>}
    {needsKnowledge && !knowledge && knowledgeIssue && <div role="alert" className="zs-row">
      {knowledgeIssue}<button type="button" onClick={() => retryKnowledge(n=>n+1)}>{t('retry')}</button>
    </div>}
    {publishedVersion && <div className="zs-row" role="status">{t('versionSaved')}
      {publishedVersion.local && <button disabled={busy||!!run} onClick={runSaved}><Play size={14}/>{t('runLocal')}</button>}
      {publishedVersion.template&&<TemplateResult template={publishedVersion.template} t={t}/>}
      {publishedVersion.state && <span>{publishedVersion.state}</span>}
      {/^https?:\/\//.test(publishedVersion.url) && <a href={publishedVersion.url} target="_blank" rel="noopener noreferrer">{publishedVersion.url}</a>}
      <Icon icon={X} label={t('close')} onClick={() => notify(null)}/></div>}
    <WorkflowEditor store={store} t={et} models={models} agent={agent} readonly={false} run={states} paths={edges} preview={panel==='preview' && !wide}
      runStep={key => { if (!run) choose(key) }} lastRun={key => {
        const rows=traces.filter(row=>row.node_id===key)
        return rows.length>5?<StepTimeline steps={rows} state={states.get(key)} t={t} trace={trace}/>:<div className="zr-list">{rows.map(trace)}</div>
      }}
      aside={panel === 'vars' ? <EnvironmentPanel {...sidebar} configuredSecrets={[]}/> :
        panel === 'conversation' ? <ConversationPanel {...sidebar}/> :
        panel === 'features' ? <FeaturesPanel {...sidebar}/> :
        panel === 'preview' ? <aside className="zs-debug" data-expanded={wide}>
          <div className="zs-row"><strong>{t('preview')}</strong>
            <Icon icon={wide?Minimize2:Maximize2} label={t(wide?'collapsePreview':'expandPreview')} onClick={()=>expandPreview(!wide)}/>
            <Icon icon={X} label={t('close')} onClick={close}/>
          </div>
          {view}
        </aside> : null}/>
    {step && <StepRunDialog graph={store.graph} environment={documentScope(doc)} nodeId={step} values={values}
      t={et} close={() => choose(null)} run={(pool,files) => launch({ 'sys.query': query }, step, pool,files)}/>}
    {panel === 'avatar' && <IconPicker app={doc.app} t={t} close={close} save={icon=>{
      store.updateDocument(old=>({...old,app:{...old.app,icon_type:icon.type,icon:icon.value,icon_background:icon.background}}))
      close()
    }}/>}
    <Modal open={panel === 'publish'} className="zs-dependency-dialog zs-publish-dialog" title={t('publish')} onClose={()=>{ if(!busy) close() }} closeLabel={t('close')}>
      <div className="zs-fields"><select disabled={busy} aria-label={t('publish')} value={access} onChange={e => setAccess(e.target.value)}>
        <option value="local">{t('localVersion')}</option><option value="owner">{t(liveVersion?'hostUpdate':'owner')}</option>
        {!liveVersion&&<option value="signed-in">{t('publicApp')}</option>}
      </select>
        {access!=='local'&&<div className="zs-share-choice">
          <p>{et('hostedExecution')}</p>
          {liveVersion&&<small>{t('hostPublishHint')}</small>}
          <strong>{t('templateScope')}</strong>
          <label><input type="checkbox" disabled={busy} checked={share} onChange={e=>setShare(e.target.checked)}/>{t('shareTemplate')}</label>
          <small>{t(share?'shareDescription':'privateHint')}</small>
        </div>}
        {access!=='local' && (publication?.error
          ? <div role="alert">{publication.error} <button onClick={()=>retryPlan(v=>v+1)}>{t('refresh')}</button></div>
          : ready ? <PublicationItems plan={publication.plan} t={t}/> : <small role="status">{t('loadingData')}</small>)}
        {error && <div role="alert">{error}</div>}
        <div className="zs-row"><button disabled={busy} onClick={close}>{t('dependencyCancel')}</button>
          <button disabled={busy || !ready} className="zs-primary" onClick={publish}>
            {t(busy?'dependencySubmitting':access!=='local'&&share?'publishAndShare':'confirm')}
          </button></div>
      </div>
    </Modal>
    <Modal open={panel === 'versions'} title={t('versions')} onClose={close} closeLabel={t('close')}>
      {error && <div role="alert">{error}</div>}
      {!versions.length && t('none')}
      {versions.map(row => <div key={row.id} className="zs-row"><span>{new Date(row.created).toLocaleString()} · <code title={row.id}>{row.id.slice(0,8)}</code></span>
        <button disabled={busy} onClick={() => action(async () => {
          if (!window.confirm(t('confirmReplace'))) return
          await save(); store.replace(await studio('version', { id, version: row.id })); await save(); close()
        })}>{t('restore')}</button>
        <button disabled={busy} onClick={()=>action(async()=>{
          if(!window.confirm(t('deleteVersionConfirm')+' · '+row.id.slice(0,8)))return
          await studio('deleteVersion',{id,version:row.id})
          history(rows=>rows.filter(v=>v.id!==row.id))
        })}>{t('deleteVersion')}</button></div>)}
    </Modal>
  </section>
}

export const studioZh = {
  runLocal:'本地运行',saveAndRun:'保存并本地运行',firstVersion:'还没有本地版本。保存当前草稿后，即可按节点设置运行，无需托管或上架。',
  stopAndLeave:'离开将停止本次运行，确定离开？',expandPreview:'展开预览',collapsePreview:'收起预览',
  reconnecting:'连接已断开，正在恢复本次运行…',otherInstance:'任务正在另一个 Harness 实例中运行，请回原窗口审核或停止。',unknown:'运行状态未知',
  localRunHint:'按最新本地发布的节点设置执行。需要人工审核时会在这里显示待办，模型请求发送至平台。',
  avatar:'工作流头像',
  collectionsFailed: '知识库列表加载失败', configFailed: '知识库配置加载失败', saveFailed: '草稿保存失败',
  local: '本地工作流', create: '新建工作流', importFile: '导入 YAML', exportFile: '导出 YAML', name: '工作流名称',
  remove: '删除草稿及其本地版本', undo: '撤销', redo: '重做', close: '关闭', save: '保存', saved: '已保存', dirty: '未保存',
  publish: '发布', publishAndShare:'发布并分享到市场', localVersion: '保存本地版本', owner: '平台 · 仅本人', publicApp: '平台 · 登录用户可访问',
  deleteVersion:'删除版本', deleteVersionConfirm:'永久删除此本地版本？当前草稿与线上应用不受影响。',
  versions: '版本记录', restore: '恢复到草稿', preview: '预览', ask: '输入问题', vars: '环境变量', conversation: '会话变量',
  features: '对话设置', install: '安装', update: '更新', uninstall: '移除', installed: '已安装', confirm: '确认',
  confirmReplace: '确定覆盖当前草稿？', versionSaved: '版本已保存', cancelledRun: '已停止运行', result: '运行详情',
  emptyDraft: '还没有本地工作流', importDraft: '导入为草稿', confirmLeave: '有未保存的修改，确定离开？',
}
export const studioEn = {
  runLocal:'Run locally',saveAndRun:'Save and run locally',firstVersion:'Save the current draft as a local version to run it without hosting or listing it.',
  stopAndLeave:'Stop this run and leave?',expandPreview:'Expand preview',collapsePreview:'Collapse preview',
  reconnecting:'Reconnecting to this run…',otherInstance:'This run is active in another Harness instance. Return there to review or stop it.',unknown:'Run status unavailable',
  localRunHint:'Runs use the latest local release. Review requests appear here. Model requests go to the platform.',
  avatar:'Workflow icon',
  collectionsFailed: 'Failed to load knowledge bases', configFailed: 'Failed to load retrieval settings', saveFailed: 'Failed to save draft',
  local: 'Local workflows', create: 'New workflow', importFile: 'Import YAML', exportFile: 'Export YAML', name: 'Workflow name',
  remove: 'Delete draft and local versions', undo: 'Undo', redo: 'Redo', close: 'Close', save: 'Save', saved: 'Saved', dirty: 'Unsaved',
  publish: 'Publish', publishAndShare:'Publish and share to market', localVersion: 'Save local version', owner: 'Platform · Only me', publicApp: 'Platform · Signed-in users',
  deleteVersion:'Delete version', deleteVersionConfirm:'Permanently delete this local version? The current draft and hosted app will be kept.',
  versions: 'Version history', restore: 'Restore draft', preview: 'Preview', ask: 'Ask a question', vars: 'Environment variables',
  conversation: 'Conversation variables', features: 'Chat settings', install: 'Install', update: 'Update', uninstall: 'Remove',
  installed: 'Installed', confirm: 'Confirm', confirmReplace: 'Replace the current draft?', versionSaved: 'Version saved',
  cancelledRun: 'Stopped', result: 'Run details', emptyDraft: 'No local workflows yet', importDraft: 'Import as draft',
  confirmLeave: 'Discard unsaved changes?',
}

export function MarketInstall({ selected, t }) {
  const [installed, set] = useState(null)
  const [busy, wait] = useState(true)
  const [error, report] = useState('')
  async function act(action) {
    wait(true); report('')
    try {
      if (action === 'install') await studio('install', { id: selected.id })
      if (action === 'uninstall' && window.confirm(t('localGone'))) await studio('uninstall', { id: installed.local })
      set((await studio('list')).installed.find(row => !row.workflowOnly&&!row.own&&row.resource_id === selected.resource_id))
    } catch (e) { report(e.message) } finally { wait(false) }
  }
  useEffect(() => { void act('list') }, [selected.id])
  return <div className="zs-row">
    {selected.kind==='workflow'&&<small>{t('templateInstall')}</small>}
    {installed && <span>{t('installed')} · {installed.version}</span>}
    {installed?.issue && <span role="alert">{installed.issue}</span>}
    {(installed?.issue || installed?.id !== selected.id) && <button disabled={busy} className="zs-primary" onClick={() => act('install')}>
      <Download size={14}/>{t(installed ? 'update' : 'install')}</button>}
    {installed?.kind === 'workflow' && <span>{t('local')} · {installed.name}</span>}
    {installed && <button disabled={busy} onClick={() => act('uninstall')}><Trash2 size={14}/>{t('uninstall')}</button>}
    {error && <span role="alert">{error}</span>}
  </div>
}

function Icon({ label, icon: Glyph, ...props }) {
  return <button type="button" aria-label={label} title={label} {...props}><Glyph size={16}/></button>
}

function TemplateResult({template,t}){
  return template.state==='failed'?<span role="alert">{template.error||t('templateFailed')}</span>:
    <span role="status">{t(template.cloud?'cloudSaved':template.state==='published'?'templatePublished':'templatePending')} · v{template.version}</span>
}

function DraftActions({row,t,disabled,show,launchLocal,done}){
  const {id,hash}=row
  const [logs,showLogs]=useState(false)
  const [plan,preview]=useState(null),[busy,wait]=useState(false),[error,report]=useState(''),[result,notify]=useState(null)
  async function share(approved,access="market"){
    wait(true);report('');notify(null)
    try{
      if(!approved){
        const request={id,hash,access}
        preview({...await studio('publicationDependencies',request),request,standalone:access==="market"})
      }else{
        const {template}=await studio('publish',{...plan.request,confirmation:plan.confirmation})
        notify({...template,cloud:plan.cloud})
        done?.()
      }
    }catch(e){report(e.message)}finally{if(approved)preview(null);wait(false)}
  }
  return <>
    <CardMenu label={t('draftManage')} disabled={busy || disabled}>
      <MenuItemButton onSelect={()=>launchLocal(row)}><Play size={15}/>{t('runLocal')}</MenuItemButton>
      <MenuItemButton onSelect={()=>showLogs(true)}><History size={15}/>{t('logs')}</MenuItemButton>
      <MenuItemButton onSelect={()=>show('copyDraft',{id})}><Copy size={15}/>{t('hostCopy')}</MenuItemButton>
      <hr/>
      <MenuItemButton onSelect={()=>share(false,'cloud')}><CloudUpload size={15}/>{t('cloudSave')}</MenuItemButton>
      <MenuItemButton onSelect={()=>share(false)}><Share2 size={15}/>{t('shareMarket')}</MenuItemButton>
      <hr/>
      <MenuItemButton danger onSelect={()=>{
        if (window.confirm(t('remove') + ' · ' + row.name + '?\n\n'+t('hostDeleteHint'))) show('remove', {id,hash})
      }}><Trash2 size={15}/>{t('remove')}</MenuItemButton>
    </CardMenu>
    {logs&&<RunLogDialog row={row} t={t} close={()=>showLogs(false)}/>}
    <DependencyDialog t={t} busy={busy} plan={plan} close={()=>preview(null)} confirm={()=>share(true)}/>
    {result&&<TemplateResult template={result} t={t}/>}
    {error&&<span role="alert">{error}</span>}
  </>
}

function VersionLabels({row,t,app,copy}){
  if(!app&&!copy)return null
  const comparable=app?.current_version_id && row.hostedVersion
  return <span className="zs-life-meta">
    {app&&<span>{t('hostVersion')}{app.version?.number?' v'+app.version.number:''}{app.enabled===false?' · '+t('paused'):''}</span>}
    {comparable && (row.hostedVersion!==app.current_version_id?<span>{t('hostRefresh')}</span>:
      row.changedSinceHosting && <span className="zs-draft-changed">{t('draftChanged')}</span>)}
    {copy&&<span>{t(({published:'marketTab',pending:'pendingReview',local:'localOnly'})[copy.state]??'cloud')} v{copy.version}</span>}
  </span>
}

// Remember only the selected conversation ID. The account-scoped host owns the transcript.
const selectedThreads=new Map()
function LocalApp({initial,t,et,leave}) {
  const [app,setApp]=useState(initial)
  const [busy,wait]=useState(false)
  const [error,report]=useState('')
  const action=async fn=>{
    wait(true);report('')
    try{await fn()}catch(e){report(e.message)}finally{wait(false)}
  }
  const {view,run,chat,restore,isChat}=useWorkflowRun({id:app.id,local:true,doc:app.document,t,et,busy,report,action,
    initialThread:initial.thread,newChat:()=>selectThread(),onLaunch:session=>selectedThreads.set(app.id,session)})
  const layout=useRef(null)
  const [sidebar,showHistory]=useState(true)
  const [revision,refresh]=useState(0)
  const reload=useCallback(async signal=>{
    const latest=await studio('openLocal',{id:app.id,known:app.version},signal)
    if(signal?.aborted)return
    if(!latest)throw Error(t('firstVersion'))
    if(latest.version!==app.version)setApp(latest)
  },[app.id,app.version,t])
  // A different window may publish while a message is being typed or a run is streaming.
  const pending=useRef(false)
  useEffect(()=>{
    const ctrl=new AbortController()
    function check(){
      pending.current=true
      if(run||busy||document.hidden)return
      reload(ctrl.signal).catch(e=>{if(!ctrl.signal.aborted)report(e.message)})
        .finally(()=>{if(!ctrl.signal.aborted)pending.current=false})
    }
    if(pending.current)check()
    window.addEventListener('focus',check)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      ctrl.abort()
      window.removeEventListener('focus',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[run,busy,reload])
  useEffect(()=>{
    const parent=layout.current
    let compact
    const observer=new ResizeObserver(()=>{
      const narrow=parent.clientWidth<=720
      if(narrow!==compact){compact=narrow;showHistory(!compact)}
    })
    observer.observe(parent)
    return ()=>observer.disconnect()
  },[])
  function selectThread(thread) {
    return action(async()=>{
      if(!thread){await reload();restore();selectedThreads.delete(app.id)}
      else if(thread.id!==chat.session || (!run && thread.state==='running')) {
        restore(await studio('localTurns',{id:app.id,conversation:thread.id}))
        selectedThreads.set(app.id,thread.id)
      }
      if(layout.current?.clientWidth<=720)showHistory(false)
    })
  }
  const back=()=>action(async()=>{
    if (run && !isChat) {
      if(!window.confirm(t('stopAndLeave')))return
      await studio('stop',{run})
    }
    leave()
  })
  return <section className="zs-studio zs-local-app" data-version={app.version}>
    <header className="zs-bar">
      <Icon icon={ArrowLeft} label={t('back')} disabled={busy} onClick={back}/>
      {isChat && !sidebar && <>
        <button onClick={()=>showHistory(true)}><PanelLeftOpen size={15}/>{t('history')}</button>
        <Icon icon={SquarePen} label={t('resetChat')} disabled={busy} onClick={()=>selectThread()}/>
      </>}
      <AppIcon value={app.document.app} size={32}/><strong>{app.name}</strong>
      <small>{t('runLocal')}</small>
      <RunLogs row={app} conversation={isChat?chat.session:undefined} t={t} onClose={()=>refresh(n=>n+1)}
        onDeleted={(conversation,runId)=>{
          if(!isChat || conversation!==chat.session)return
          if(run || chat.turns.at(-1)?.runId!==runId) return chat.removeTurn(runId)
          if(chat.turns.length===1 && !chat.before) {
            restore(undefined,true);selectedThreads.delete(app.id)
          } else void action(async()=>restore(await studio('localTurns',{id:app.id,conversation}),true))
        }}/>
    </header>
    <div ref={layout} className="zs-local-body">
      {isChat && sidebar && <LocalHistory key={revision} app={app} t={t} run={run} session={chat.session} busy={busy}
        select={selectThread} close={()=>showHistory(false)}/>}
      <div className="zs-debug">
        <small className="zs-placement">{t('localRunHint')}</small>
        {error && <div role="alert">{error}</div>}
        {view}
      </div>
    </div>
  </section>
}

export function LocalWorkflows({ t, editorT, setEditing, published, recovered, hosted=[], query='', shared, paginate=false }) {
  const [list, loaded] = useState(null)
  const [draft, open] = useState(null)
  const [localApp,setLocalApp]=useState(null)
  const [first,setFirst]=useState(null)
  async function openLocal(id){
    const app=await studio('openLocal',{id})
    if(!app)return false
    const conversation=app.activeConversation??selectedThreads.get(id)
    if(conversation && app.document.app.mode==='advanced-chat'){
      try {
        app.thread=await studio('localTurns',{id,conversation})
        selectedThreads.set(id,conversation)
      } catch(e) {
        if(!/对话不存在或已删除/.test(e.message))throw e
        selectedThreads.delete(id)
      }
    }
    setLocalApp(app)
    setFirst(null)
    setEditing(true)
    return true
  }
  async function launchLocal(row,create=false) {
    wait(true);report('')
    try {
      if (create) await studio('publish',{id:row.id,hash:row.hash,access:'local',share:false})
      if (!await openLocal(row.id)) setFirst(row)
    } catch(e){report(e.message)} finally{wait(false)}
  }
  const [error, report] = useState('')
  const [creating, modal] = useState(false)
  const [template,setTemplate]=useState('')
  const [icon, setIcon] = useState(() => appIcon())
  const [picking, pick] = useState(false)
  const file = useRef(null)
  const [busy, wait] = useState(false)
  const show = async (operation, fields) => {
    wait(true); report('')
    try {
      if (operation === 'remove') await studio(operation, fields)
      if (operation === 'list' || operation === 'remove') loaded(await studio('list'))
      else {
        const selected = await studio(operation, fields)
        modal(false); open(selected); setEditing(true)
      }
    } catch (e) { report(e.status === 401 ? t('offline') : e.message) } finally { wait(false) }
  }
  useEffect(() => { void show('list') }, [])
  useEffect(()=>{
    if(!recovered)return
    studio('list').then(result=>{loaded(result);open(recovered);setEditing(true)},e=>report(e.message))
  },[recovered])
  const drafts=list?.drafts.filter(row=>row.name.toLowerCase().includes(query.trim().toLowerCase()))??[]
  const apps=new Map(hosted.map(app=>[app.workflow_id,app]))
  const copies=new Map(list?.installed.filter(item=>item.own&&item.draftId&&item.slug==='studio-'+item.draftId).map(item=>[item.draftId,item]))
  const {visible,pager}=useResourcePage(drafts,query)
  if (localApp) return <LocalApp key={localApp.id} initial={localApp} t={t} et={editorT}
    leave={()=>{setLocalApp(null);if(!draft){setEditing(false);void show('list')}}}/>
  if (draft) return <Editor initial={draft} hosted={hosted.find(row=>row.workflow_id===draft.id)} catalog={list} t={t} et={editorT} published={published}
    openLocal={async id=>{
      const current=await studio('open',{id})
      if(!await openLocal(id))throw Error(t('firstVersion'))
      open(current)
    }}
    leave={() => { open(null); setEditing(false); void show('list') }}/>
  if (!list && error) return <div role="alert">{error}</div>
  return <div className="zs-page">
    <div className="zs-row"><h2>{t('local')}</h2>
      <input ref={file} type="file" hidden accept=".yml,.yaml,.json" onChange={async e => {
        const source = e.target.files[0]
        e.target.value = ''
        if (source) await show('import', { source: await source.text() })
      }}/>
      <button disabled={busy || !list} onClick={() => file.current.click()}><Upload size={14}/>{t('importFile')}</button>
      <button className="zs-primary" disabled={busy || !list} onClick={() => {setTemplate('');report('');modal(true)}}><Plus size={14}/>{t('create')}</button>
    </div>
    {error && !creating && <p role="alert">{error}</p>}
    {list && !drafts.length && <p>{t(query?'empty':'emptyDraft')}</p>}
    <div className="zs-grid">{(paginate?visible:drafts).map(row => <div className="zs-draft zs-workflow-card" key={row.id}>
      <button className="zs-item" disabled={busy} onClick={() => show('open', { id: row.id })}><AppIcon value={row.icon}/>
        <span><strong title={row.name}>{row.name}</strong><small>{new Date(row.updated).toLocaleString()}</small></span>
        <VersionLabels row={row} t={t} app={apps.get(row.id)} copy={copies.get(row.id)}/>
      </button>
      <DraftActions row={row} t={t} disabled={busy} show={show} launchLocal={launchLocal} done={()=>{shared?.();void show('list')}}/>
    </div>)}</div>
    {paginate&&list&&<ResourcePager {...pager} label={t('local')} t={t}/>}
    {first&&<Modal open title={first.name} onClose={()=>setFirst(null)} closeLabel={t('close')}>
      <p>{t('firstVersion')}</p>
      {error&&<div role="alert">{error}</div>}
      <button className="zs-primary" disabled={busy} onClick={()=>launchLocal(first,true)}>{t('saveAndRun')}</button>
    </Modal>}
    <Modal open={creating && !template} className="zs-gallery-picker" onClose={()=>modal(false)} closeLabel={t('close')} title={t('pickTemplate')}>
      <div className="zs-templates">{[['blankChat','📄',5],['basicChat','💬',3],['knowledgeChat','📚',1],['docChat','📝',8],['webChat','🌐',11],['agentChat','🤖',0]].map(([key,value,color])=>{
        const preset={type:'emoji',value,background:ICON_BACKGROUNDS[color]}
        return <button type="button" key={key} onClick={()=>{setTemplate(key);setIcon(preset);report('')}}>
          <AppIcon value={preset}/><strong>{t(key)}</strong><small>{t(key+'Hint')}</small>
        </button>
      })}</div>
    </Modal>
    <Modal open={creating && !!template} onClose={()=>modal(false)} closeLabel={t('close')} title={template?t(template):''}>
      <form className="zs-fields" key={template} onSubmit={e => {
        e.preventDefault()
        const values=new FormData(e.currentTarget)
        void show('create',{template,icon,name:values.get('name'),description:values.get('description')})
      }}>
        <div className="zs-info-line">
          <button type="button" title={t('avatar')} aria-label={t('avatar')} onClick={()=>pick(true)}><AppIcon value={icon} size={48}/></button>
          <label>{t('name')}<input name="name" defaultValue={template==='blankChat'?'':t(template)} required autoFocus maxLength={120}/></label>
        </div>
        <label>{t('infoDescription')}<textarea name="description" rows={3} maxLength={400} defaultValue={template==='blankChat'?'':t(template+'Hint')}/></label>
        {error && <span role="alert">{error}</span>}
        <div className="zs-info-actions"><button type="button" disabled={busy} onClick={()=>setTemplate('')}>{t('back')}</button>
          <button className="zs-primary" disabled={busy}>{t('confirm')}</button></div>
      </form>
    </Modal>
    {picking && <IconPicker app={icon} t={t} close={()=>pick(false)} save={value=>{setIcon(value);pick(false)}}/>}
  </div>
}
