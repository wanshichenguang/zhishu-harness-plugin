import {useId, useRef, useState} from 'react'
import {CheckCheck, ChevronLeft, ChevronRight, ClipboardCheck, LockKeyhole, PencilLine, X} from 'lucide-react'
import './human-review.css'

const pageSize = 10
const show = value => value === undefined ? '未填写' : value === '' ? '空字符串' :
  typeof value === 'string' ? value : typeof value === 'boolean' ? (value ? '是' : '否') : JSON.stringify(value, null, 2)
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const valueAt = (data,key) => Object.hasOwn(data,key) ? data[key] : undefined

function parse(field,raw) {
  const invalid = msg => { throw Error(field.label+'：'+msg) }
  if (field.required && !raw.trim()) invalid('请填写此字段')
  switch(field.type) {
    case 'boolean':
      if (!['true','false'].includes(raw)) invalid('请选择是或否')
      return raw === 'true'
    case 'integer':
    case 'number': {
      const number = Number(raw)
      if (!raw.trim() || !Number.isFinite(number)) invalid('请输入数字')
      if (field.type==='integer' && !Number.isSafeInteger(number)) invalid('请输入有效整数')
      return number
    }
    default: return raw
  }
}

function Input({field,value,change}) {
  const props = {'aria-label':field.label,value,onChange:e=>change(e.target.value)}
  if (field.type==='boolean') return <select {...props}>
    <option value="" disabled>请选择</option><option value="true">是</option><option value="false">否</option>
  </select>
  if (field.options?.length) return <select {...props}>
    {!field.options.includes(value) && <option value="" disabled>请选择</option>}
    {field.options.map(o=><option key={o} value={o}>{o}</option>)}
  </select>
  if (field.widget==='textarea' || value.includes('\n')) return <textarea {...props} rows={5}/>
  return <input {...props} type={['integer','number'].includes(field.type)?'number':'text'} step={field.type==='integer'?1:'any'}/>
}

// Keep unparsed input separate from saved edits, so invalid numbers cannot silently become null or zero.
function Editor({fields,rows,unit,single,checked,toggle,index,total,move,save,decide,back}) {
  const [inputs,edit] = useState(new Map())
  const many = rows.length>1, first = rows[0]
  const count = rows.length+' '+unit
  const values = new Map()
  let error = ''
  try {
    for (const field of fields) if (inputs.has(field.key)) values.set(field.key,parse(field,inputs.get(field.key)))
  } catch(e) { error = e.message }
  const changed = rows.some(row=>[...values].some(([key,v])=>!same(valueAt(row.data,key),v)))
  return <>
    <div className="zhr-scroll">
      <div className="zhr-bar">
        {many ? <strong>批量修改 {count}</strong> : <strong>{first.id}</strong>}
        {!single && !many && <span>第 {index+1} / {total} {unit}</span>}
      </div>
      {many && <div className="zhr-note">只替换勾选的字段，所选记录将使用相同的值。</div>}
      {fields.map(field=>{
        const {key,label,editable} = field
        if (many && !editable) return null
        const current = valueAt(first.data,key)
        const active = inputs.has(key)
        const raw = active ? inputs.get(key) : String(current ?? '')
        const original = valueAt(first.original,key)
        return <div className="zhr-field" key={key}>
          <div className="zhr-bar">
            {many ? <label><input type="checkbox" checked={active} aria-label={'批量修改'+label} onChange={()=>{
              const next = new Map(inputs)
              if(active) next.delete(key)
              else next.set(key,raw)
              edit(next)
            }}/>{label}</label> : <strong>{label}{editable && field.required && ' *'}</strong>}
            {!editable && <span><LockKeyhole size={12}/> 只读</span>}
          </div>
          {!editable ? <div className="zhr-read">{show(current)}</div> : (!many || active) &&
            <Input field={field} value={raw} change={v=>edit(new Map(inputs).set(key,v))}/>}
          {!many && editable && (!same(original,current) || active) && <small>原值：{show(original)}</small>}
        </div>
      })}
      {!fields.length && <div className="zhr-note">此工具无需参数。</div>}
    </div>
    {error && <div role="alert">{error}</div>}
    <footer>
      {single ? <>
        <button onClick={()=>decide('reject')}>退回</button>
        <button className="zs-primary" disabled={!!error} onClick={()=>save(values,'approve')}>核对并通过</button>
      </> : many ? <>
        <button onClick={back}>取消</button>
        <button className="zs-primary" disabled={!!error || !changed} onClick={()=>save(values)}>应用修改（{count}）</button>
      </> : <>
        <label><input type="checkbox" checked={checked} onChange={toggle}/>选中这{unit}</label>
        <button disabled={!!error} onClick={()=>changed?save(values):back()}>{changed?'保存修改':'返回列表'}</button>
        {total>1 && <>
          <button disabled={index<=0 || !!error || changed} onClick={()=>move(-1)}>上一{unit}</button>
          <button className="zs-primary" disabled={index===total-1 || !!error} onClick={()=>changed?save(values,'next'):move(1)}>
            {changed?'保存并':''}下一{unit}
          </button>
        </>}
      </>}
    </footer>
  </>
}

function Confirm({rows,fields,unit,action,back,send,busy,remaining}) {
  const [reason,setReason] = useState('')
  const rejecting = action==='reject'
  const count = rows.length+' '+unit
  return <>
    <div className="zhr-scroll">
      <div className="zhr-bar"><strong>{rejecting?'退回':'确认通过'} · {count}</strong>
        <span>处理后还剩 {remaining} {unit}待审</span></div>
      {rejecting && <label className="zhr-field">退回原因 *
        <textarea value={reason} maxLength={300} rows={3} onChange={e=>setReason(e.target.value)}/>
      </label>}
      {rows.map(row=><div key={row.id} className="zhr-summary">
        <strong>{row.id}</strong>
        <dl>{fields.map(({key,label})=><div key={key}><dt>{label}</dt><dd>
          {!rejecting && Object.hasOwn(row.patch,key) && <del>{show(valueAt(row.original,key))}</del>}
          {show(valueAt(rejecting?row.original:row.data,key))}
        </dd></div>)}</dl>
      </div>)}
    </div>
    <footer>
      <button disabled={busy} onClick={back}>返回</button>
      <button className="zs-primary" disabled={busy || rejecting && !reason.trim()} onClick={()=>send(reason.trim())}>
        {busy?'提交中…':(rejecting?'确认退回':'确认通过')+'（'+count+'）'}
      </button>
    </footer>
  </>
}
function List({fields,rows,unit,picked,toggle,select,page,go,query,search,detail,choose}) {
  const start = page*pageSize
  const visible = rows.slice(start,start+pageSize)
  const selected = rows.filter(r=>picked.has(r.id))
  const count = selected.length
  const onPage = visible.filter(r=>picked.has(r.id)).length
  const checked = onPage>0 && onPage===visible.length
  function pageSelect() {
    const next = new Set(picked)
    for (const {id} of visible) checked ? next.delete(id) : next.add(id)
    select(next)
  }
  return <>
    <div className="zhr-tools">
      <input type="search" aria-label="搜索记录" placeholder="搜索编号或内容" value={query} onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={checked} disabled={!visible.length}
        ref={el=>{if(el)el.indeterminate=onPage>0 && !checked}} onChange={pageSelect}/>全选本页</label>
      {rows.length>visible.length && <button className="zhr-link" disabled={count===rows.length}
        onClick={()=>select(new Set(rows.map(r=>r.id)))}>全选{query.trim()?'匹配的':'待审'} {rows.length} {unit}</button>}
    </div>
    <div className="zhr-scroll zhr-list" key={page}>
      {visible.length ? <table style={{'--zhr-fields':fields.length}}>
        <thead><tr><th>选择</th><th>编号</th>{fields.map(f=><th key={f.key}>{f.label}</th>)}<th>操作</th></tr></thead>
        <tbody>{visible.map(r=><tr key={r.id} data-picked={picked.has(r.id)} onClick={e=>{
          if(!e.target.closest('button,input,label')) detail(r.id)
        }}>
          <td><input type="checkbox" aria-label={'选择 '+r.id} checked={picked.has(r.id)} onChange={()=>toggle(r.id)}/></td>
          <td><span title={r.id}>{r.id}</span>{Object.keys(r.patch).length>0 && <small>已修改</small>}</td>
          {fields.map(f=>{
            const text = show(valueAt(r.data,f.key))
            return <td key={f.key} data-field={f.label}><span title={text} data-edited={Object.hasOwn(r.patch,f.key)}>{text}</span></td>
          })}
          <td><button className="zhr-link" onClick={()=>detail(r.id)}>查看</button></td>
        </tr>)}</tbody>
      </table> : <div className="zhr-empty">没有匹配的记录</div>}
    </div>
    {rows.length>pageSize && <div className="zhr-pages">
      <span>{start+1}–{start+visible.length} / {rows.length} {unit}</span>
      <button disabled={!page} onClick={()=>go(page-1)}><ChevronLeft size={14}/>上一页</button>
      <span>{page+1} / {Math.ceil(rows.length/pageSize)}</span>
      <button disabled={start+pageSize>=rows.length} onClick={()=>go(page+1)}>下一页<ChevronRight size={14}/></button>
    </div>}
    <footer>
      <div>已选 <b>{count}</b> {unit}{count>onPage && '（含其他页 '+(count-onPage)+' '+unit+'）'}
        {count>0 && <button className="zhr-link" onClick={()=>select(new Set())}>取消选择</button>}
      </div>
      {fields.some(f=>f.editable) && <button disabled={!count} onClick={()=>count===1?detail(selected[0].id):choose('edit',selected)}>
        <PencilLine size={14}/>{count===1?'修改':'批量修改'}
      </button>}
      <button disabled={!count} onClick={()=>choose('reject',selected)}>退回</button>
      <button className="zs-primary" disabled={!count} onClick={()=>choose('approve',selected)}>
        <CheckCheck size={16}/>批量通过{count>0 && '（'+count+'）'}
      </button>
    </footer>
  </>
}

export function HumanReview(props) {
  return <Board key={props.item.id} {...props}/>
}

function Board({item,busy,submit}) {
  const {title,tool,fields,unit='条'} = item
  const heading = useId()
  const [view,viewAs] = useState(null)
  const [picked,select] = useState(new Set())
  const [query,setQuery] = useState('')
  const [page,go] = useState(0)
  const [edits,setEdits] = useState(new Map())
  const [error,warn] = useState('')
  const [sending,setSending] = useState(false)
  const [sent,setSent] = useState(new Set())
  const single = useRef(item.rows.length===1).current
  // Use stable server IDs throughout; never reuse a selection or draft by array position.
  const pending = item.rows.filter(r=>!sent.has(r.id)).map(r=>{
    const patch = edits.get(r.id) ?? {}
    return {...r,original:r.data,patch,data:{...r.data,...patch}}
  })
  if (!pending.length) return null
  const needle = query.trim().toLowerCase()
  const matches = !needle ? pending : pending.filter(r=>[r.id,...fields.map(f=>show(valueAt(r.data,f.key)))]
    .some(text=>String(text).toLowerCase().includes(needle)))
  const rows = view?.ids ? pending.filter(row=>view.ids.includes(row.id)) : []
  const stale = view?.ids && rows.length!==view.ids.length
  const index = matches.findIndex(r=>r.id===rows[0]?.id)
  const locked = sending || busy
  const toggle = id => {
    const next = new Set(picked)
    if (!next.delete(id)) next.add(id)
    select(next)
  }
  function open(mode,ids) {
    warn('')
    viewAs(mode ? {mode,ids} : null)
  }
  function detail(id) {
    go(Math.floor(matches.findIndex(r=>r.id===id)/pageSize))
    open('edit',[id])
  }
  const choose = (mode,list) => open(mode,list.map(r=>r.id))
  const list = () => open('list')
  const start = () => single ? detail(pending[0].id) : list()
  const back = () => view.mode==='list' || single && view.mode==='edit' ? open(null) : start()

  function save(values,after) {
    const next = new Map(edits)
    for(const row of rows) {
      const patch = {...row.patch,...Object.fromEntries(values)}
      for(const key of Object.keys(patch)) if(same(patch[key],valueAt(row.original,key))) delete patch[key]
      next.set(row.id,patch)
    }
    setEdits(next)
    if(after==='approve') return choose('approve',rows)
    if(needle) { setQuery(''); go(0) }
    if(after==='next') {
      const target = matches[index+1].id
      go(Math.floor(pending.findIndex(r=>r.id===target)/pageSize))
      open('edit',[target])
    } else list()
  }

  async function send(reason) {
    if(locked || stale || !rows.length) return
    const action = view.mode
    const decisions = rows.map(({id,patch})=>action==='reject' ? {id,action,reason} :
      Object.keys(patch).length ? {id,action,patch} : {id,action})
    warn('')
    setSending(true)
    try {
      await submit({decisions})
      // The SSE update may arrive before or after the HTTP response.
      setSent(old=>new Set([...old,...view.ids]))
      select(new Set())
      setQuery('')
      go(0)
      list()
    } catch(e) { warn(e.message || '审核未提交，请稍后重试') }
    finally { setSending(false) }
  }

  return <>
    <section className="zhr-task">
      <ClipboardCheck size={20}/>
      <div><strong>{title || '等待审核'}</strong><small>{tool} · {pending.length} {unit}待审核</small></div>
      <button disabled={locked} onClick={start}>去审核</button>
    </section>
    {view && <dialog className="zhr-modal" aria-labelledby={heading} data-list={view.mode==='list'}
      ref={el=>{if(el && !el.open)el.showModal()}}
      onCancel={event=>{event.preventDefault();if(!locked)back()}}>
      <header>
        <div><strong id={heading}>{title || '人工审核'}</strong>{tool && <small>{tool}</small>}</div>
        <button disabled={locked} onClick={back} aria-label="关闭"><X size={18}/></button>
      </header>
      <div className="zhr-note">{pending.length} {unit}待审 · {item.execute
        ? '整批审核完毕后，只执行已通过的记录。' : '整批审核完毕后，仅返回审核数据，不调用工具。'}</div>
      {error && <div role="alert">{error}</div>}
      {stale ? <div className="zhr-scroll" role="status">待审清单已更新，请返回后重新选择。</div>
        : view.mode==='list' ? <List fields={fields} rows={matches} unit={unit} picked={picked} toggle={toggle} select={select}
          page={Math.min(page,Math.max(0,Math.ceil(matches.length/pageSize)-1))} go={go} query={query}
          search={value=>{setQuery(value);go(0);select(new Set())}} detail={detail} choose={choose}/>
        : view.mode==='edit' ? <Editor key={rows[0].id} rows={rows} fields={fields} unit={unit} single={single}
          checked={picked.has(rows[0].id)} toggle={()=>toggle(rows[0].id)} index={index} total={matches.length}
          move={step=>detail(matches[index+step].id)} save={save} decide={action=>choose(action,rows)} back={back}/>
        : <Confirm rows={rows} fields={fields} unit={unit} action={view.mode} back={back} send={send}
          busy={locked} remaining={pending.length-rows.length}/>}
    </dialog>}
  </>
}
