import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, RotateCcw, Square, X, Settings2, CheckCircle2, LoaderCircle, CircleAlert } from 'lucide-react'
import { MarkdownText } from './controls.jsx'
import { Evidence } from './Evidence.jsx'
import './chat.css'

export const chatZh = {
  partialReply:'部分完成 · 已达到模型输出上限，已保留生成的内容。', unusedSources:'检索结果（本轮未引用）', topic:'主题',
  moreHits:'其他检索结果', citeSources:'参考来源', citeDocs:'份文档', citeChunks:'个分段', citeGraph:'百科子图', citeSegment:'分段',
  citeView:'查看引用', citeRelated:'对应引用', citeText:'原文片段', noTopics:'这个分段暂无可展示的百科主题。',
  history:'对话历史', activity:'模型执行过程', moreChats:'查看更多', noChats:'暂无历史对话', toolResult:'工具结果', traceUnavailable:'暂时无法加载执行过程',
  send:'发送', message:'发送消息', attach:'添加图片', removeImage:'移除图片', parameters:'输入参数',
  steps:'工作流步骤', invalidImage:'图片格式或数量不符合当前应用设置', imageSize:'每条消息图片合计不能超过 10 MB',
  imageRead:'图片读取失败，请重新选择', imageOnly:'请查看图片', emptyResponse:'未返回文本', resetChat:'新对话',
}
export const chatEn = {
  partialReply:'Partial response · The model reached its output limit. Generated text has been retained.', unusedSources:'Results not cited', topic:'Topic',
  moreHits:'Other results', citeSources:'Sources', citeDocs:'documents', citeChunks:'chunks', citeGraph:'Wiki graph', citeSegment:'Chunk',
  citeView:'View source', citeRelated:'References', citeText:'Excerpt', noTopics:'No Wiki topics for this chunk.',
  history:'Chat history', activity:'Model activity', moreChats:'Load more', noChats:'No conversations', toolResult:'Tool result', traceUnavailable:'Unable to load run details',
  send:'Send', message:'Message', attach:'Add images', removeImage:'Remove image', parameters:'Inputs',
  steps:'Workflow steps', invalidImage:'Unsupported image type or too many images', imageSize:'Images must total 10 MB or less',
  imageRead:'Unable to read image', imageOnly:'Please review the image', emptyResponse:'No text returned', resetChat:'New chat',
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
    begin(query, previous) {
      setTurns(old => [...old.map((turn,i) => i === old.length-1 ? {...turn,...previous} : turn),
        { query, files, id:crypto.randomUUID() }])
      setDraft(''); setFiles([])
    },
    clear() { setDraft(''); setFiles([]); setTurns([]); reset(crypto.randomUUID()) },
  }
}

function encode(file) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload = () => resolve({ variable:'sys_files', name:file.name, mediaType:file.type,
      data:String(reader.result).split(',')[1] })
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function Pictures({ files, remove, t }) {
  if (!files?.length) return null
  return <div className="zs-pictures">{files.map((file,index)=>
    <span key={index}><img alt={file.name} src={'data:'+file.mediaType+';base64,'+file.data}/>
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
    {turn.state && turn.state!=='succeeded' && <div className="zs-turn-state" role="status">{t(turn.state)}</div>}
    {turn.error && <div role="alert">{typeof turn.error==='string'?turn.error:JSON.stringify(turn.error)}</div>}
    {turn.partial && <div className="zs-turn-state" role="status">{t('partialReply')}</div>}
    {turn.warning && <div role="alert">{turn.warning}</div>}
    {zoom && <dialog className="zs-zoom" ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={()=>setZoom(null)}
      onClick={e=>{e.stopPropagation();setZoom(null)}}><img alt="" src={zoom} referrerPolicy="no-referrer"/></dialog>}
  </div>
}

export function Chat({ t, chat, current, fields, policy, active, busy, send, stop, reset, trace, children, intro, error, maxLength }) {
  const transcript = useRef(null), picker = useRef(null), box = useRef(null)
  const [issue, report] = useState('')
  const [reading, load] = useState(false)
  const [expanded, expand] = useState(fields.some(field=>field.required))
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
    const size = list.reduce((n,file)=>n+file.size,0) + chat.files.reduce((n,file)=>n+file.data.length*0.75,0)
    if (size > 10*1024*1024) { report(t('imageSize')); return }
    load(true)
    try { chat.setFiles([...chat.files, ...await Promise.all(list.map(encode))]) }
    catch { report(t('imageRead')) }
    finally { load(false) }
  }
  const disabled = busy || active || reading
  const canSend = !disabled && !!(chat.draft.trim() || chat.files.length)
  function submit(event) {
    event.preventDefault()
    if (!canSend) return
    const data = new FormData(event.currentTarget)
    const inputs = Object.fromEntries(fields.flatMap(field=>{
      const value = data.get(field.variable)
      if (field.type==='checkbox') return [[field.variable,value==='on']]
      return value ? [[field.variable,field.type==='number'?Number(value):value]] : []
    }))
    inputs['sys.query'] = chat.draft.trim() || t('imageOnly')
    follow.current = true
    report('')
    send(inputs,chat.files)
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
        {fields.map(field=>{
          const props={name:field.variable,required:!!field.required,disabled,defaultValue:field.default??'',maxLength:field.max_length||undefined}
          return <label key={field.variable}>{field.label||field.variable}
            {field.type==='select'?<select {...props}>{field.options?.map(o=><option key={o}>{o}</option>)}</select>
              :field.type==='checkbox'?<input type="checkbox" name={field.variable} disabled={disabled} defaultChecked={field.default===true}/>
              :field.type==='paragraph'?<textarea {...props} rows={2}/>:<input {...props} type={field.type==='number'?'number':'text'}/>}
          </label>
        })}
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
            onClick={()=>{ chat.clear(); reset(); report(''); follow.current=true }}><RotateCcw size={16}/></button>
          {active?<button type="button" className="zs-stop" title={t('cancel')} aria-label={t('cancel')} disabled={busy} onClick={stop}><Square size={14} fill="currentColor"/></button>
            :<button type="submit" className="zs-primary" disabled={!canSend} title={t('send')} aria-label={t('send')}><ArrowUp size={18}/></button>}
        </div>
      </div>
    </form>
  </div>
}
