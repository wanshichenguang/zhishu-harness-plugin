import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, Paperclip, RotateCcw, Square, X, Settings2 } from 'lucide-react'
import { StepHeader } from './RunCards.tsx'
import { followLiveContent } from './workflow-chat-shared.ts'
import { ToolActivity, StepCalls, duration, hasAgentActivity, toolTitle, useSavedStep } from './tool-activity.jsx'
import { toolSummary } from './tool-display.js'
import { browserActionsZh, browserActionsEn } from './browser-actions.js'
import { Elapsed, StepTimeline, timelineZh, timelineEn } from './step-timeline.jsx'
import { MarkdownText } from './controls.jsx'
import { Evidence } from './Evidence.jsx'
import { Artifacts, artifactEn, artifactZh } from './artifacts.jsx'
import { fileTypes, isFileInput, readUploads } from './editor/previewUploads.ts'
import visitorAvatar from './visitor-avatar.png'
import './chat.css'

export const chatZh = {
  reviewedRows:'审核进度',
  ...timelineZh, ...browserActionsZh,
  findWeb:'网页搜索',fetchWeb:'读取网页',makeImage:'生成图片',showImage:'查看图片',commandTool:'执行命令',fileTool:'读取文件',
  editTool:'编辑文件',knowledgeTool:'知识库检索',teamTool:'Agent 团队',directoryTool:'查找工具',
  callCount:'{n} 次工具调用',failedCalls:'{n} 次失败',resultPending:'正在等待工具返回…',
  scrollLatest:'回到底部',
  byRound:'按轮次',byTool:'按工具',byTime:'按时间',callView:'执行过程视图',agentRoundCount:'{n} 轮',
  agentThinking:'思考内容',agentNote:'阶段性输出',agentTruncated:'思考内容已截断',noThinking:'该轮未返回思考内容',
  waitingModel:'等待模型响应', thinkingModel:'模型思考中', writingModel:'生成正文', retryNode:'重试', prepareAgent:'准备 Agent',
  modelUsage:'输出', callingTool:'调用工具', toolDone:'调用完成', toolError:'调用失败', roundIndex:'轮次', nodeResult:'节点数据',
  awaitingApproval:'等待人工审核', nodeLimit:'节点时限', activityLocal:'这台电脑', activitySandbox:'平台沙盒',
  ...artifactZh, fileOnly:'请查看附件', removeFile:'移除文件',
  expectArray:'请输入 JSON 数组，例如 [1, 2]', expectObject:'请输入 JSON 对象，例如 {"name":"示例"}',
  partialReply:'部分完成 · 已达到模型输出上限，已保留生成的内容。', unusedSources:'检索结果（本轮未引用）', topic:'主题',
  moreHits:'其他检索结果', citeSources:'参考来源', citeDocs:'份文档', citeChunks:'个分段', citeGraph:'百科子图', citeSegment:'分段',
  citeView:'查看引用', citeRelated:'对应引用', citeText:'原文片段', noTopics:'这个分段暂无可展示的百科主题。',
  history:'对话历史', activity:'模型执行过程', moreChats:'查看更多', noChats:'暂无历史对话', toolResult:'工具结果', traceUnavailable:'暂时无法加载执行过程',
  send:'发送', message:'发送消息', attach:'添加图片', removeImage:'移除图片', parameters:'输入参数',
  steps:'工作流步骤', invalidImage:'图片格式或数量不符合当前应用设置',
  imageOnly:'请查看图片', emptyResponse:'未返回文本', resetChat:'新对话',
  chatToday:'今天', earlierTurns:'查看更早的消息', hideHistory:'收起对话历史', showMoreChats:'展开更多', showLessChats:'收起',
}
export const chatEn = {
  reviewedRows:'Rows reviewed',
  ...timelineEn, ...browserActionsEn,
  findWeb:'Web search',fetchWeb:'Read page',makeImage:'Generate image',showImage:'View image',commandTool:'Run command',fileTool:'Read file',
  editTool:'Edit file',knowledgeTool:'Knowledge search',teamTool:'Agent team',directoryTool:'Find tools',
  callCount:'Tool calls: {n}',failedCalls:'Failed: {n}',resultPending:'Waiting for the tool to respond…',
  scrollLatest:'Jump to latest',
  byRound:'By round',byTool:'By tool',byTime:'Timeline',callView:'Activity view',agentRoundCount:'Rounds: {n}',
  agentThinking:'Reasoning',agentNote:'Intermediate output',agentTruncated:'Reasoning truncated',noThinking:'No reasoning returned for this round',
  waitingModel:'Waiting for model', thinkingModel:'Thinking', writingModel:'Generating text', retryNode:'Retry', prepareAgent:'Preparing Agent',
  modelUsage:'Output', callingTool:'Calling tool', toolDone:'Tool completed', toolError:'Tool failed', roundIndex:'Round', nodeResult:'Node data',
  awaitingApproval:'Waiting for review', nodeLimit:'Node timeout', activityLocal:'This computer', activitySandbox:'Platform sandbox',
  ...artifactEn, fileOnly:'Please review the attached files', removeFile:'Remove file',
  expectArray:'Enter a JSON array, e.g. [1, 2]', expectObject:'Enter a JSON object, e.g. {"name":"Example"}',
  partialReply:'Partial response · The model reached its output limit. Generated text has been retained.', unusedSources:'Results not cited', topic:'Topic',
  moreHits:'Other results', citeSources:'Sources', citeDocs:'documents', citeChunks:'chunks', citeGraph:'Wiki graph', citeSegment:'Chunk',
  citeView:'View source', citeRelated:'References', citeText:'Excerpt', noTopics:'No Wiki topics for this chunk.',
  history:'Chat history', activity:'Model activity', moreChats:'Load more', noChats:'No conversations', toolResult:'Tool result', traceUnavailable:'Unable to load run details',
  send:'Send', message:'Message', attach:'Add images', removeImage:'Remove image', parameters:'Inputs',
  steps:'Workflow steps', invalidImage:'Unsupported image type or too many images',
  imageOnly:'Please review the image', emptyResponse:'No text returned', resetChat:'New chat',
  chatToday:'Today', earlierTurns:'Show earlier messages', hideHistory:'Hide chat history', showMoreChats:'Show more', showLessChats:'Show less',
}

export function outputText(outputs) {
  const value = outputs?.answer ?? outputs?.text ?? outputs
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value,null,2)
}

/** Retain turns in the owning page when the inspector is hidden. */
export function useChat(initial) {
  const [turns, setTurns] = useState(initial?.items??[])
  const [before, setBefore] = useState(initial?.next)
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState([])
  const [session, reset] = useState(()=>initial?.id??crypto.randomUUID())
  function restore(page,keepDraft=false) {
    if(!keepDraft){setDraft('');setFiles([])}
    setTurns(page?.items??[]);setBefore(page?.next);reset(page?.id??crypto.randomUUID())
  }
  return { turns, draft, setDraft, files, setFiles, session, before, restore,
    prepend(page) { setTurns(old=>[...page.items,...old]);setBefore(page.next) },
    removeTurn(runId){setTurns(old=>old.filter(turn=>turn.runId!==runId))},
    begin(query, previous, uploads, runId) {
      setTurns(old => [...old.map((turn,i) => i === old.length-1 ? {...turn,...previous} : turn),
        { query, files:uploads.map(file=>file.mediaType ? file : {name:file.name}), id:runId,runId }])
      setDraft(''); setFiles([])
    },
    clear() { restore() },
  }
}

function Pictures({ files, remove, t }) {
  if (!files?.length) return null
  return <div className="zs-pictures">{files.map((file,index)=>
    <span key={index}>{file.mediaType ? <img alt={file.name} src={'data:'+file.mediaType+';base64,'+file.data}/>
      : <span className="zs-file-name"><Paperclip size={14}/>{file.name}</span>}
      {remove && <button type="button" aria-label={t('removeImage')} title={t('removeImage')} onClick={()=>remove(index)}><X size={13}/></button>}
    </span>)}</div>
}

function Activity({item,t}) {
  return <span data-phase={item.phase}>
    {item.round && <>{t('roundIndex')} {item.round}/{item.limit} · </>}{t(item.phase)}
    {item.environment && <> · {t(item.environment==='local'?'activityLocal':'activitySandbox')} · {t('nodeLimit')} {item.timeout} s</>}
    {item.tool && <> · {toolTitle(item.kind??toolSummary(item.tool).kind,t)}</>}{item.model && <> · {item.model}</>}{item.retry && ' '+item.retry}
    {item.tokens!=null && ' '+item.tokens+' tokens'}{item.elapsed!=null && ' · '+duration(item.elapsed)}
  </span>
}

/** Agent calls belong in the process card. Fixed operations stay on their step. */
export function Trace({row,t,run}) {
  const active=row.state==='running'
  const agent=hasAgentActivity(row) || row.activity.some(item=>item.phase==='prepareAgent'||item.round!=null)
  const latest=agent?null:row.activity.at(-1)
  const [open,setOpen]=useState(false)
  const saved=useSavedStep(open&&row.hasResult,run,row.id)
  const result=row.node_run_result??saved
  const visibleResult=agent && result?.outputs?.steps
    ? {...result,outputs:{...result.outputs,steps:undefined}} : result
  const fixed=open && !agent && row.activity.some(item=>item.phase==='callingTool')
  return <details className="zs-trace zr-row" data-state={row.state} onToggle={e=>setOpen(e.currentTarget.open)}>
    <StepHeader title={row.node_title} state={row.state} label={t(row.state)}
      extra={row.container&&row.rounds!=null&&<small> · {t(row.container==='loop'?'loopProgress':'iterationProgress')} {row.rounds}{row.roundLimit!=null?'/'+row.roundLimit:''}</small>}
      elapsed={<time>{active?<Elapsed start={row.start}/>:duration(row.elapsed)}</time>}>
      {latest && (active || row.error) && <Activity item={latest} t={t}/>}
    </StepHeader>
    {open && <div className="zs-trace-details">
      {row.error && <span className="zs-trace-error">{row.error}</span>}
      {fixed ? <StepCalls row={row} run={run} t={t}/> : !agent && row.activity.map((item,i)=><Activity item={item} key={i} t={t}/>)}
      {active && !latest && !agent && <span>{t('running')}</span>}
      {row.reviews?.map((review,i)=><span key={i}>{t('reviewedRows')} · {review.decided}/{review.total}</span>)}
      {row.hasResult&&!result&&<small>{t(result===null?'traceUnavailable':'loadingData')}</small>}
      {visibleResult && <><strong>{t('nodeResult')}</strong><pre>{JSON.stringify(visibleResult,null,2)}</pre></>}
    </div>}
  </details>
}

function Reply({ turn, t, identity }) {
  const [zoom,setZoom]=useState(null)
  const [selected,select]=useState(null)
  const text=turn.text || ''
  const used = new Set()
  const parts=text.split(/(<think>[\s\S]*?(?:<\/think>|$))/g)
  if (turn.evidence) for (const part of parts) {
    if (!part.startsWith('<think>')) for (const match of part.matchAll(/`{3}[\s\S]*?`{3}|`[^`\n]*`|(?<![\\!])\[([1-9]\d?)\](?!\()/g)) {
      if (match[1]) used.add(Number(match[1]))
    }
  }
  const steps=turn.traces ?? []
  return <div onClick={event=>{if(event.target.matches('img:not(.zs-app-icon,.zs-visitor)'))setZoom(event.target.src)}}>
    <div className="zs-user">
      <div className="zs-question"><Pictures files={turn.files} t={t}/>{turn.query}</div>
      <img className="zs-visitor" src={visitorAvatar} width={32} height={32} alt=""/>
    </div>
    <b className="zs-turn-identity">{identity}</b>
    <StepTimeline steps={steps} state={turn.state} waiting={turn.waiting} t={t}
      trace={row=><Trace key={row.id} row={row} t={t} run={turn.runId}/>}/>
    <ToolActivity steps={steps} run={turn.runId} t={t} active={turn.state==='running'}/>
    {parts.map((part,i)=>part.startsWith('<think>')?
      <details className="zs-steps" key={i} open={!part.endsWith('</think>') && turn.state==='running'}>
        <summary>{t('activity')}</summary><MarkdownText text={part.slice(7).replace(/<\/think>$/,'')}/>
      </details>:part && <MarkdownText key={i} text={part} evidence={turn.evidence} selectSource={select}/>)}

    {turn.evidence && <Evidence evidence={turn.evidence} used={used} selected={selected} select={select} t={t}/>}
    <Artifacts t={t} id={turn.workflowId} run={turn.runId} files={turn.artifacts}/>
    {turn.state && turn.state!=='succeeded' && !(steps.length && turn.state==='running') && <div className="zs-turn-state" role="status">{t(turn.state)}</div>}
    {turn.error && <div role="alert">{typeof turn.error==='string'?turn.error:JSON.stringify(turn.error)}</div>}
    {turn.partial && <div className="zs-turn-state" role="status">{t('partialReply')}</div>}
    {turn.warning && <div role="alert">{turn.warning}</div>}
    {zoom && <dialog className="zs-zoom" ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={()=>setZoom(null)}
      onClick={e=>{e.stopPropagation();setZoom(null)}}><img alt="" src={zoom} referrerPolicy="no-referrer"/></dialog>}
  </div>
}

export function Chat({ t, et, chat, current, fields, policy, active, busy, send, stop, reset, children, intro, identity, error, maxLength, earlier, foreign }) {
  const transcript = useRef(null), picker = useRef(null), box = useRef(null)
  const [issue, report] = useState('')
  const [reading, load] = useState(false)
  const [hasUploads, setUploads] = useState(false)
  const [expanded, expand] = useState(fields.some(field=>field.required || isFileInput(field)))
  const [away,setAway]=useState(false)
  const [resume,followAgain]=useState(0)
  const stopFollowing=useRef(null)
  const latest=chat.turns.at(-1)?.id
  const anchor=useRef(null)
  useLayoutEffect(()=>{
    const view=transcript.current
    if(anchor.current!=null) {
      view.scrollTop=view.scrollHeight-anchor.current
      anchor.current=null
    }
  },[chat.before])
  useLayoutEffect(()=>{
    const view=transcript.current
    if(!latest)return
    const stop=followLiveContent(view)
    stopFollowing.current=stop
    const check=()=>setAway(view.scrollHeight-view.scrollTop-view.clientHeight>24)
    const resize=new ResizeObserver(check)
    resize.observe(view.firstElementChild)
    resize.observe(view)
    view.addEventListener('scroll',check)
    check()
    return ()=>{
      stop?.()
      resize.disconnect()
      view.removeEventListener('scroll',check)
    }
  },[latest,resume])
  useEffect(()=>{
    if (!active && !busy) box.current?.focus({preventScroll:true})
  },[active,busy,chat.session])
  async function attach(list) {
    if (!list.length || !policy || reading || active || busy) return
    report('')
    if (chat.files.length + list.length > policy.limit || list.some(file=>!policy.types.includes(file.type))) {
      report(t('invalidImage')); return
    }
    load(true)
    try {
      const files=await readUploads([{field:{variable:'sys_files',type:'file-list'},files:list}],et,chat.files)
      if(transcript.current)chat.setFiles(files)
    }
    catch (e) { report(e.message) }
    finally { load(false) }
  }
  const disabled = busy || active || reading
  const canSend = !disabled && !!(chat.draft.trim() || chat.files.length || hasUploads)
  const countUploads = form => setUploads([...form.querySelectorAll('input[type=file][name]')].some(input=>input.files.length))
  function submit(event) {
    event.preventDefault()
    if (!canSend) return
    report('')
    const form = event.currentTarget
    void send(form,chat.draft.trim(),chat.files).then(()=>countUploads(form))
  }
  return <div className="zs-chat">
    <div className="zs-scroll-area">
    <div role="log" className="zs-transcript" ref={transcript}>
      <div className="zs-turns">
      {chat.before && <button type="button" className="zs-earlier" disabled={disabled} onClick={()=>{
        stopFollowing.current?.()
        const view=transcript.current
        anchor.current=view.scrollHeight-view.scrollTop
        void earlier()
      }}>{t('earlierTurns')}</button>}
      {!chat.turns.length && intro}
      {chat.turns.map((turn,index)=><article key={turn.id}>
        <Reply t={t} identity={identity} turn={index===chat.turns.length-1 ? {...turn,...current}:turn}/>
      </article>)}
      {children}
      </div>
    </div>
    {away && <button className="zs-jump" title={t('scrollLatest')} aria-label={t('scrollLatest')}
      onClick={()=>followAgain(n=>n+1)}><ArrowDown size={17}/></button>}
    </div>
    {error}{issue && <div role="alert">{issue}</div>}
    <form key={chat.session} className="zs-composer" onSubmit={submit} onInvalid={()=>expand(true)}>
      {fields.length>0 && <details open={expanded} onToggle={e=>expand(e.currentTarget.open)} className="zs-options">
        <summary><Settings2 size={14}/>{t('parameters')}</summary>
        <PreviewFields fields={fields} disabled={disabled} t={t} onFilesChange={countUploads}/>
      </details>}
      <div className="zs-write">
        <Pictures t={t} files={chat.files} remove={disabled?null:i=>chat.setFiles(chat.files.filter((_,n)=>i!==n))}/>
        <textarea ref={box} rows={2} disabled={busy} aria-label={t('message')} placeholder={t('message')} maxLength={maxLength||undefined}
          value={chat.draft} onChange={e=>chat.setDraft(e.target.value)}
          onPaste={e=>{if(policy && e.clipboardData.files.length){e.preventDefault();void attach([...e.clipboardData.files])}}}
          onKeyDown={e=>{
            e.stopPropagation()
            if (e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229) {
              e.preventDefault()
              if(canSend) e.currentTarget.form.requestSubmit()
            }
          }}/>
        <div className="zs-sendbar">
          {policy && <>
            <input hidden type="file" ref={picker} accept={policy.types.join(',')} multiple={policy.limit>1}
              onChange={e=>{void attach([...e.target.files]); e.target.value=''}}/>
            <button type="button" aria-label={t('attach')} title={t('attach')} disabled={disabled} onClick={()=>picker.current.click()}><ImagePlus size={17}/></button>
          </>}
          <button type="button" disabled={disabled || !chat.turns.length} title={t('resetChat')} aria-label={t('resetChat')}
            onClick={()=>reset()}><RotateCcw size={16}/></button>
          {active?<button type="button" className="zs-stop" title={t(foreign?'otherInstance':'cancel')} aria-label={t('cancel')} disabled={busy||foreign} onClick={stop}><Square size={14} fill="currentColor"/></button>
            :<button type="submit" className="zs-primary" disabled={!canSend} title={t('send')} aria-label={t('send')}><ArrowUp size={18}/></button>}
        </div>
      </div>
    </form>
  </div>
}

/** Preserve structured defaults and scalar types in the editor and published local chats. */
export function PreviewFields({fields,disabled,t,onFilesChange}) {
  return fields.map(field=>{
    const structured=field.type==='array'||field.type==='json_object'
    const initial=structured&&field.default!=null?JSON.stringify(field.default):field.default??''
    const props={name:field.variable,required:!!field.required,disabled,defaultValue:initial,maxLength:field.max_length||undefined}
    return <div key={field.variable+':'+field.type} className="zs-preview-field">
      <label>{field.label||field.variable}
        {isFileInput(field)?<input type="file" name={field.variable} disabled={disabled} required={!!field.required}
          multiple={field.type==='file-list'} accept={fileTypes(field)} onChange={e=>onFilesChange?.(e.currentTarget.form)}/>
          :field.type==='select'?<select {...props}><option value=""/>{field.options?.map(o=><option key={o}>{o}</option>)}</select>
          :field.type==='checkbox'?<input type="checkbox" name={field.variable} disabled={disabled} defaultChecked={field.default===true}/>
          :structured?<textarea {...props} rows={3} spellCheck={false} placeholder={t(field.type==='array'?'expectArray':'expectObject')}/>
          :field.type==='paragraph'?<textarea {...props} rows={2}/>:field.type==='number'?<input {...props} type="number" step="any"/>:<input {...props} type="text"/>}
      </label>
      {isFileInput(field)&&<button type="button" title={t('removeFile')} aria-label={t('removeFile')+' '+(field.label||field.variable)}
        disabled={disabled} onClick={event=>{
          const form=event.currentTarget.form
          form.elements.namedItem(field.variable).value=''
          onFilesChange?.(form)
        }}><X size={14}/></button>}
    </div>
  })
}
