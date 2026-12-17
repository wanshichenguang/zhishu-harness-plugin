import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, Paperclip, RotateCcw, Square, X, Settings2, CheckCircle2, LoaderCircle, CircleAlert } from 'lucide-react'
import { MarkdownText } from './controls.jsx'
import { Evidence } from './Evidence.jsx'
import { Artifacts, artifactEn, artifactZh } from './artifacts.jsx'
import { fileTypes, isFileInput, readUploads } from './editor/previewUploads.ts'
import './chat.css'

export const chatZh = {
  ...artifactZh, fileOnly:'请查看附件', removeFile:'移除文件',
  partialReply:'部分完成 · 已达到模型输出上限，已保留生成的内容。', unusedSources:'检索结果（本轮未引用）', topic:'主题',
  moreHits:'其他检索结果', citeSources:'参考来源', citeDocs:'份文档', citeChunks:'个分段', citeGraph:'百科子图', citeSegment:'分段',
  citeView:'查看引用', citeRelated:'对应引用', citeText:'原文片段', noTopics:'这个分段暂无可展示的百科主题。',
  history:'对话历史', activity:'模型执行过程', moreChats:'查看更多', noChats:'暂无历史对话', toolResult:'工具结果', traceUnavailable:'暂时无法加载执行过程',
  send:'发送', message:'发送消息', attach:'添加图片', removeImage:'移除图片', parameters:'输入参数',
  steps:'工作流步骤', invalidImage:'图片格式或数量不符合当前应用设置',
  imageOnly:'请查看图片', emptyResponse:'未返回文本', resetChat:'新对话',
}
export const chatEn = {
  ...artifactEn, fileOnly:'Please review the attached files', removeFile:'Remove file',
  partialReply:'Partial response · The model reached its output limit. Generated text has been retained.', unusedSources:'Results not cited', topic:'Topic',
  moreHits:'Other results', citeSources:'Sources', citeDocs:'documents', citeChunks:'chunks', citeGraph:'Wiki graph', citeSegment:'Chunk',
  citeView:'View source', citeRelated:'References', citeText:'Excerpt', noTopics:'No Wiki topics for this chunk.',
  history:'Chat history', activity:'Model activity', moreChats:'Load more', noChats:'No conversations', toolResult:'Tool result', traceUnavailable:'Unable to load run details',
  send:'Send', message:'Message', attach:'Add images', removeImage:'Remove image', parameters:'Inputs',
  steps:'Workflow steps', invalidImage:'Unsupported image type or too many images',
  imageOnly:'Please review the image', emptyResponse:'No text returned', resetChat:'New chat',
}

export function outputText(outputs) {
  const value = outputs?.answer ?? outputs?.text ?? outputs
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value,null,2)
}

/** Retain turns in the owning page when the inspector is hidden. */
export function useChat() {
  const [turns, setTurns] = useState([])
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState([])
  const [session, reset] = useState(()=>crypto.randomUUID())
  return { turns, draft, setDraft, files, setFiles, session,
    restore(rows) { setDraft(''); setFiles([]); setTurns(rows); reset(crypto.randomUUID()) },
    begin(query, previous, uploads) {
      setTurns(old => [...old.map((turn,i) => i === old.length-1 ? {...turn,...previous} : turn),
        { query, files:uploads.map(file=>file.mediaType ? file : {name:file.name}), id:crypto.randomUUID() }])
      setDraft(''); setFiles([])
    },
    clear() { setDraft(''); setFiles([]); setTurns([]); reset(crypto.randomUUID()) },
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

function Reply({ turn, t, trace }) {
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
  const tools=steps.flatMap(row=>row.node_run_result?.outputs?.steps ?? []).filter(step=>step?.name)
  return <div onClick={event=>{if(event.target.tagName==='IMG')setZoom(event.target.src)}}>
    <div className="zs-question"><Pictures files={turn.files} t={t}/>{turn.query}</div>
    {!!steps.length && <details className="zs-steps" open={turn.state==='failed' || undefined}>
      <summary>{turn.state==='succeeded'?<CheckCircle2 size={14}/>:turn.state==='failed'?<CircleAlert size={14}/>:<LoaderCircle size={14}/>}
        {t('steps')} · {steps.length}</summary>{steps.map(trace)}
    </details>}
    {!!tools.length && <details className="zs-steps"><summary>{t('activity')}</summary>
      {tools.map((step,i)=><details key={i}><summary>{step.name}</summary><pre>{outputText(step.arguments)}</pre><pre>{outputText(step.result)}</pre></details>)}
    </details>}
    {parts.map((part,i)=>part.startsWith('<think>')?
      <details className="zs-steps" key={i} open={!part.endsWith('</think>') && turn.state==='running'}>
        <summary>{t('activity')}</summary><MarkdownText text={part.slice(7).replace(/<\/think>$/,'')}/>
      </details>:part && <MarkdownText key={i} text={part} evidence={turn.evidence} selectSource={select}/>)}

    {turn.evidence && <Evidence evidence={turn.evidence} used={used} selected={selected} select={select} t={t}/>}
    <Artifacts t={t} id={turn.workflowId} run={turn.runId} files={turn.artifacts}/>
    {turn.state && turn.state!=='succeeded' && <div className="zs-turn-state" role="status">{t(turn.state)}</div>}
    {turn.error && <div role="alert">{typeof turn.error==='string'?turn.error:JSON.stringify(turn.error)}</div>}
    {turn.partial && <div className="zs-turn-state" role="status">{t('partialReply')}</div>}
    {turn.warning && <div role="alert">{turn.warning}</div>}
    {zoom && <dialog className="zs-zoom" ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={()=>setZoom(null)}
      onClick={e=>{e.stopPropagation();setZoom(null)}}><img alt="" src={zoom} referrerPolicy="no-referrer"/></dialog>}
  </div>
}

export function Chat({ t, et, chat, current, fields, policy, active, busy, send, stop, reset, trace, children, intro, error, maxLength }) {
  const transcript = useRef(null), picker = useRef(null), box = useRef(null)
  const [issue, report] = useState('')
  const [reading, load] = useState(false)
  const [hasUploads, setUploads] = useState(false)
  const [expanded, expand] = useState(fields.some(field=>field.required || isFileInput(field)))
  const follow = useRef(true)
  useEffect(()=>{
    const view=transcript.current
    const resize=new ResizeObserver(()=>{if(follow.current)view.scrollTop=view.scrollHeight})
    for (const article of view.children) resize.observe(article)
    return ()=>resize.disconnect()
  },[chat.turns.length])
  useEffect(()=>{
    const view = transcript.current
    if (view && follow.current) view.scrollTop = view.scrollHeight
  },[chat.turns.length,current.text,current.state,current.traces?.length,current.waiting])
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
    try { chat.setFiles(await readUploads([{field:{variable:'sys_files',type:'file-list'},files:list}],et,chat.files)) }
    catch (e) { report(e.message) }
    finally { load(false) }
  }
  const disabled = busy || active || reading
  const canSend = !disabled && !!(chat.draft.trim() || chat.files.length || hasUploads)
  const countUploads = form => setUploads([...form.querySelectorAll('input[type=file][name]')].some(input=>input.files.length))
  function submit(event) {
    event.preventDefault()
    if (!canSend) return
    follow.current = true
    report('')
    const form = event.currentTarget
    void send(form,chat.draft.trim(),chat.files).then(()=>countUploads(form))
  }
  return <div className="zs-chat">
    <div role="log" className="zs-transcript" ref={transcript}
      onWheel={e=>{if(e.deltaY<0)follow.current=false}}
      onClick={e=>{if(e.target.closest('summary'))follow.current=false}} onScroll={e=>{
      const v = e.currentTarget
      follow.current = v.scrollHeight-v.scrollTop-v.clientHeight <= 8
    }}>
      {!chat.turns.length && intro}
      {chat.turns.map((turn,index)=><article key={turn.id}>
        <Reply t={t} trace={trace} turn={index===chat.turns.length-1 ? {...turn,...current}:turn}/>
      </article>)}
      {children}
    </div>
    {error}{issue && <div role="alert">{issue}</div>}
    <form key={chat.session} className="zs-composer" onSubmit={submit} onInvalid={()=>expand(true)}>
      {fields.length>0 && <details open={expanded} onToggle={e=>expand(e.currentTarget.open)} className="zs-options">
        <summary><Settings2 size={14}/>{t('parameters')}</summary>
        <PreviewFields fields={fields} disabled={disabled} t={t} onFilesChange={countUploads}/>
      </details>}
      <div className="zs-write">
        <Pictures t={t} files={chat.files} remove={disabled?null:i=>chat.setFiles(chat.files.filter((_,n)=>i!==n))}/>
        <textarea ref={box} rows={2} aria-label={t('message')} placeholder={t('message')} maxLength={maxLength||undefined}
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
            onClick={()=>{ chat.clear(); reset(); report(''); setUploads(false); follow.current=true }}><RotateCcw size={16}/></button>
          {active?<button type="button" className="zs-stop" title={t('cancel')} aria-label={t('cancel')} disabled={busy} onClick={stop}><Square size={14} fill="currentColor"/></button>
            :<button type="submit" className="zs-primary" disabled={!canSend} title={t('send')} aria-label={t('send')}><ArrowUp size={18}/></button>}
        </div>
      </div>
    </form>
  </div>
}

/** Start fields use the same file and scalar controls in both preview modes. */
export function PreviewFields({fields,disabled,t,onFilesChange}) {
  return fields.map(field=>{
    const props={name:field.variable,required:!!field.required,disabled,defaultValue:field.default??'',maxLength:field.max_length||undefined}
    return <div key={field.variable} className="zs-preview-field">
      <label>{field.label||field.variable}
        {isFileInput(field)?<input type="file" name={field.variable} disabled={disabled} required={!!field.required}
          multiple={field.type==='file-list'} accept={fileTypes(field)} onChange={e=>onFilesChange?.(e.currentTarget.form)}/>
          :field.type==='select'?<select {...props}>{field.options?.map(o=><option key={o}>{o}</option>)}</select>
          :field.type==='checkbox'?<input type="checkbox" name={field.variable} disabled={disabled} defaultChecked={field.default===true}/>
          :field.type==='paragraph'?<textarea {...props} rows={2}/>:<input {...props} type={field.type==='number'?'number':'text'}/>}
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
