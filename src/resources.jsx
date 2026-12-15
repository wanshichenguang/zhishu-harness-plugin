import {useEffect,useState} from 'react'
import {Plus,UploadCloud,Trash2,CloudUpload,FileArchive,RefreshCw,FileCode2,Upload} from 'lucide-react'
import {Modal} from './controls.jsx'
import {studio} from './requests.js'
import {parse} from 'yaml'

export function LocalResources({kind,query,revision,t,Glyph}) {
  const [data,load]=useState(null),[creating,create]=useState(false),[busy,wait]=useState(false),[error,report]=useState('')
  const title=t(kind==='workflow'?'workflowSnapshot':kind==='prompt'?'promptType':kind)
  async function refresh(action,row){
    report('');wait(true)
    try{
      if(action)await studio(action,{id:row.local})
      load(await studio('list'))
    }catch(e){report(e.message)}finally{wait(false)}
  }
  useEffect(()=>{void refresh()},[revision])
  const rows=data?.installed.filter(r=>r.kind===kind && (kind!=='workflow'||r.own||!r.draftId) && [r.slug,r.name,r.description].join(' ').toLowerCase().includes(query.toLowerCase()))
  return <>
    <div className="zs-row"><h2>{title} · {rows?.length??0}</h2>
      <button className="zs-primary" disabled={!data||busy} onClick={()=>create(true)}><Plus size={15}/>{t('newResource')+title}</button></div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p>{t('loadingData')}</p>}
    {rows && !rows.length&&<p className="zs-empty">{t('empty')}</p>}
    <div className="zs-grid">{rows?.map(row=><article key={row.local} className="zs-resource">
      <div><Glyph size={18}/><strong>{row.name}</strong><small>{row.version}</small></div>
      <p>{row.description||row.slug}</p>
      {row.issue && <span role="alert">{row.issue}</span>}
      <footer><small>{t(!row.own?'fromMarket':({pending:'pendingReview',published:'sharedResource',rejected:'rejectedResource',withdrawn:'withdrawnResource'})[row.state]??'localOnly')}</small>
        {row.own&&row.state!=='published'&&<button disabled={busy} onClick={()=>{
          if(row.state==='pending')void refresh('reviewStatus',row)
          else if(window.confirm(t('reviewConfirm')))void refresh('submitResource',row)
        }}>{row.state==='pending'?<RefreshCw size={14}/>:<CloudUpload size={14}/>}{t(row.state==='pending'?'reviewCheck':'submitReview')}</button>}
        <button title={t('uninstall')} aria-label={t('uninstall')} disabled={busy} onClick={()=>{if(window.confirm(t('uninstall')+' · '+row.name+'?'))void refresh('uninstall',row)}}><Trash2 size={15}/></button>
      </footer>
    </article>)}</div>
    {creating&&<Creator {...{t,title,kind}} drafts={data.drafts} close={()=>create(false)} done={()=>{create(false);void refresh()}}/>}
  </>
}

export const resourceZh={workflowSnapshot:'工作流发布快照',marketTab:'市场',localTab:'本地',newResource:'创建',resourceName:'资源名称',resourceKey:'唯一标识',saveLocal:'保存到本地',uploadZip:'选择或拖入技能 ZIP',serverUrl:'服务地址',schemaLabel:'OpenAPI 描述',operations:'可用工具',invalidSpec:'请检查 OpenAPI 3 描述和 HTTPS 服务地址',submitReview:'提交发布',pendingReview:'审核中',fromMarket:'市场拉取',localOnly:'本地创建',sharedResource:'已发布',reviewConfirm:'将此版本上传到资源市场，审核通过后公开。',contentLabel:'内容',chooseDraft:'工作室工作流',pickFile:'导入文件',reviewCheck:'更新审核状态',badZip:'请选择不超过 2 MB 的 ZIP 文件'}
export const resourceEn={workflowSnapshot:'Workflow snapshots',marketTab:'Market',localTab:'Local',newResource:'Create ',resourceName:'Resource name',resourceKey:'Identifier',saveLocal:'Save locally',uploadZip:'Choose or drop a skill ZIP',serverUrl:'Server URL',schemaLabel:'OpenAPI schema',operations:'Available tools',invalidSpec:'Check your OpenAPI 3 schema and HTTPS server URL',submitReview:'Submit for review',pendingReview:'In review',fromMarket:'From market',localOnly:'Local',sharedResource:'Published',reviewConfirm:'Upload this version for public listing after review?',contentLabel:'Content',chooseDraft:'Studio workflow',pickFile:'Import file',reviewCheck:'Check review',badZip:'Select a ZIP of at most 2 MB'}

Object.assign(resourceZh,{exampleSpec:'使用示例',authSpec:'此工具需要认证，暂只支持免认证接口',rejectedResource:'已退回',withdrawnResource:'已下架',mcpHint:'Streamable HTTP · 仅托管运行',badFile:'请选择 2 MB 以内的 JSON 或 YAML 文件'})
Object.assign(resourceEn,{exampleSpec:'Use example',authSpec:'This tool requires authentication. Only public endpoints are supported.',rejectedResource:'Rejected',withdrawnResource:'Withdrawn',mcpHint:'Streamable HTTP · Hosted runs only',badFile:'Choose JSON or YAML up to 2 MB'})

const example = [
  'openapi: 3.0.3','info: {title: Search, version: 1.0.0}','servers:','  - url: https://example.com',
  'paths:','  /search:','    get:','      operationId: search','      parameters:',
  '        - {in: query, name: q, required: true, schema: {type: string}}',
  '      responses:',"        '200': {description: OK}",
].join('\n')

function operations(source) {
  const spec=parse(source,{maxAliasCount:0})
  const server=new URL(spec.servers[0].url)
  if(server.protocol!=='https:'||server.username||server.password||server.search||server.hash||!String(spec.openapi).startsWith('3.'))throw Error()
  const items=[]
  for(const [path,route] of Object.entries(spec.paths)) for(const [verb,op] of Object.entries(route)) {
    if(!/^(get|put|patch|delete|post|head|options)$/.test(verb))continue
    if((op.security??spec.security)?.length)throw Error('authSpec')
    if(!path.startsWith('/')||route.servers||op.servers)throw Error()
    const properties=Object.create(null),required=[],query=Object.create(null)
    for(const p of [...route.parameters??[],...op.parameters??[]]){
      if(!['path','query'].includes(p.in)||!/^[A-Za-z_]\w*$/.test(p.name))throw Error()
      properties[p.name]=p.schema??{type:'string'}
      if(p.required||p.in==='path')required.push(p.name)
      if(p.in==='query')query[p.name]='{{'+p.name+'}}'
    }
    const request={url:server.href.replace(/\/$/,'')+path.replace(/\{(\w+)\}/g,'{{$1}}'),method:verb.toUpperCase(),query}
    if(op.requestBody){
      properties.body=op.requestBody.content['application/json'].schema
      required.push('body')
      request.body='{{body}}'
    }
    items.push({label:request.method+' '+path,summary:String(op.summary??op.operationId??''),
      input_schema:{type:'object',properties,required:[...new Set(required)],additionalProperties:false},request})
  }
  if(!items.length)throw Error()
  return items
}

function Creator({kind,title,t,drafts,close,done}) {
  const [name,setName]=useState(''),[slug,setSlug]=useState(''),[description,describe]=useState('')
  const [zip,setZip]=useState(''),[filename,setFile]=useState(''),[busy,wait]=useState(false),[error,report]=useState('')
  const [source,edit]=useState(''),[items,list]=useState([]),[index,select]=useState(0)
  useEffect(()=>{
    if(kind!=='tool')return
    const timer=setTimeout(()=>{
      try{list(operations(source));select(0);report('')}catch(e){list([]);report(source.trim()?t(e.message==='authSpec'?'authSpec':'invalidSpec'):'')}
    },300)
    return ()=>clearTimeout(timer)
  },[source,kind])
  async function upload(file){
    if(!file||busy)return
    wait(true);report('');setZip('');setFile('')
    try{
      if(!/\.zip$/i.test(file.name)||file.size>2097152)throw Error(t('badZip'))
      const bytes=await new Promise((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(reader.result.split(',')[1])
        reader.onerror=()=>reject(reader.error)
        reader.readAsDataURL(file)
      })
      const details=await studio('skillInfo',{zip:bytes})
      setName(details.slug);setSlug(details.slug);describe(details.description);setZip(bytes);setFile(file.name)
    }catch(e){report(e.message)}finally{wait(false)}
  }
  async function submit(e){
    e.preventDefault()
    if(busy)return
    const {url,version,draftId}=Object.fromEntries(new FormData(e.currentTarget))
    wait(true);report('')
    try{
      let content=source
      if(kind==='mcp')content=JSON.stringify({mcpServers:{[slug]:{url,transport:'streamable-http'}}})
      if(kind==='tool'){
        const {input_schema,request}=operations(source)[index]
        content=JSON.stringify({name,description,input_schema,request})
      }
      await studio('localCreate',{kind,name,slug,description,version,content,draftId,zip})
      done()
    }catch(e){report(e.message)}finally{wait(false)}
  }
  return <Modal open title={t('newResource')+title} closeLabel={t('close')} onClose={()=>{if(!busy)close()}} className="zs-resource-modal">
    <form className="zs-fields" onSubmit={submit}>
      {kind==='skill'&&<label className="zs-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void upload(e.dataTransfer.files[0])}}>
        {filename?<FileArchive size={24}/>:<UploadCloud size={24}/>}{filename||t('uploadZip')}
        <input type="file" hidden accept=".zip" disabled={busy} onChange={e=>upload(e.target.files[0])}/>
      </label>}
      {kind==='mcp'&&<label>{t('serverUrl')}<input type="url" required name="url" pattern="https://.+" placeholder="https://example.com/mcp"/><small>{t('mcpHint')}</small></label>}
      {kind==='workflow'&&<label>{t('chooseDraft')}<select name="draftId" required onChange={e=>setName(e.target.selectedOptions[0].text)}>
        <option value=""/>{drafts.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <label>{t('resourceName')}<input required value={name} maxLength={120} onChange={e=>setName(e.target.value)}/></label>
      <div className="zs-resource-pair">
        <label>{t('resourceKey')}<input required readOnly={kind==='skill'} placeholder="my-resource" pattern="[a-z0-9][a-z0-9_\-]{0,62}" value={slug} onChange={e=>setSlug(e.target.value)}/></label>
        <label>{t('version')}<input required name="version" defaultValue="1.0.0" pattern="[0-9]+\.[0-9]+\.[0-9]+"/></label>
      </div>
      <label>{t('infoDescription')}<textarea rows={2} maxLength={2000} value={description} onChange={e=>describe(e.target.value)}/></label>
      {kind==='tool'&&<div className="zs-row"><strong>{t('schemaLabel')}</strong>
        <div className="zs-schema-actions">
          {!source&&<button type="button" onClick={()=>edit(example)}><FileCode2 size={14}/>{t('exampleSpec')}</button>}
          <label className="zs-import"><Upload size={14}/>{t('pickFile')}<input type="file" hidden accept=".json,.yaml,.yml" onChange={async e=>{
            const file=e.target.files[0]
            if(!file)return
            e.target.value=''
            if(file.size>2000000)return report(t('badFile'))
            try{edit(await file.text())}catch{report(t('badFile'))}
          }}/></label>
        </div></div>}
      {(kind==='tool'||kind==='prompt')&&<textarea aria-label={t(kind==='tool'?'schemaLabel':'contentLabel')} required rows={8} value={source}
        placeholder={kind==='tool'?'OpenAPI 3 · JSON / YAML':t('contentLabel')} onChange={e=>edit(e.target.value)}/>}
      {items.length>0 && <fieldset><legend>{t('operations')} · {items.length}</legend>{items.map((item,i)=>
        <label key={item.label}><input type="radio" name="operation" checked={i===index} onChange={()=>select(i)}/><code>{item.label}</code>{item.summary}
          <small>{Object.keys(item.input_schema.properties).map(key=>key+(item.input_schema.required.includes(key)?'*':'')).join(', ')}</small>
        </label>)}</fieldset>}
      {error&&<p role="alert">{error}</p>}
      <div className="zs-info-actions"><button type="button" onClick={close} disabled={busy}>{t('close')}</button>
        <button className="zs-primary" disabled={busy||kind==='skill'&&!zip||kind==='tool'&&!items.length}>{t('saveLocal')}</button></div>
    </form>
  </Modal>
}
