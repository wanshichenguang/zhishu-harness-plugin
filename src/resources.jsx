import {useEffect,useMemo,useState} from 'react'
import {Plus,UploadCloud,Trash2,CloudUpload,FileArchive,FileCode2,Upload} from 'lucide-react'
import {Modal} from './controls.jsx'
import {studio} from './requests.js'
import {parse} from 'yaml'
import {DependencyDialog,dependencyZh,dependencyEn} from './dependencies.jsx'
import {SkillViewer,skillZh,skillEn,skillStatus,skillOrigin} from './skill-viewer.jsx'
import {ResourcePager,useResourcePage} from './resource-pager.jsx'
import {defaultMcpTimeoutMs,maxMcpTimeoutMs,mcpTimeoutMs} from './mcp-timeout.js'
import {skillZipLimit} from './skill-limits.js'
import {BrowserSetup} from './browser-setup.jsx'
import {browserZh,browserEn} from './browser-copy.ts'

/** Both ZIP import and the market require the skill slug to match SKILL.md's name. */
export function resourceTitle(row){
  return row.kind==='skill'?row.slug:row.name
}

export function LocalResources({harnessSkills,kind,query,revision,t,Glyph}) {
  const [data,load]=useState(null),[creating,create]=useState(false),[busy,wait]=useState(false),[error,report]=useState('')
  const [native,setNative]=useState([]),[skillIssue,skillError]=useState('')
  const [detail,show]=useState(null),[mode,setMode]=useState('all')
  const title=t(kind==='workflow'?'marketVersions':kind==='prompt'?'promptType':kind)
  const [plan,setPlan]=useState(null)
  async function submit(row){
    wait(true);report('')
    try{
      const preview=row.kind==='workflow'?await studio('publicationDependencies',{id:row.local}):null
      if(preview?.items.length||preview?.review||preview?.browser){
        setPlan({...preview,local:row.local})
        return
      }
      if(window.confirm(resourceTitle(row)+' · v'+row.version+'\n\n'+t('reviewConfirm')))await refresh('submitResource',row,preview?.confirmation)
    }catch(e){report(e.message)}finally{wait(false)}
  }
  async function refresh(action,row,confirmation){
    report('');wait(true)
    try{
      if(action)await studio(action,{id:row.local,confirmation})
      load(await studio('list'))
    }catch(e){report(e.message)}finally{wait(false)}
  }
  useEffect(()=>{void refresh()},[revision])
  useEffect(()=>{
    if(kind!=='skill'||!data)return
    let controller
    function reload(){
      controller?.abort()
      controller=new AbortController()
      const {signal}=controller
      harnessSkills(signal).then(({skills,error})=>{
        if(!signal.aborted){setNative(skills);skillError(error||'')}
      },e=>{if(!signal.aborted)skillError(e.message)})
    }
    reload()
    window.addEventListener('focus',reload)
    return ()=>{controller?.abort();window.removeEventListener('focus',reload)}
  },[kind,data,harnessSkills])
  const managed=new Set(data?.installed.filter(r=>r.kind==='skill'&&!r.workflowOnly&&!r.issue).map(r=>'zs-'+r.slug.replaceAll('_','-')))
  const available=new Set(native.filter(skill=>!skill.discoveredOnly).map(skill=>skill.name))
  const others=kind==='skill'&&['all','harness','directory'].includes(mode)?native.filter(r=>!managed.has(r.name)&&
    (mode==='all'||(mode==='directory')===!!r.discoveredOnly)&&
    [r.name,r.description,r.source].join(' ').toLowerCase().includes(query.toLowerCase())):[]
  const rows=data?.installed.filter(r=>r.kind===kind && (!r.workflowOnly||kind==='mcp') &&
    (mode==='all'||mode===(r.workflowOnly?'linked':r.own?'own':'downloaded')||mode==='harness'&&available.has('zs-'+r.slug.replaceAll('_','-'))) &&
    [r.slug,r.name,r.description].join(' ').toLowerCase().includes(query.toLowerCase()))
  const {visible,pager}=useResourcePage([...(rows??[]),...others],query,mode)
  if(kind==='workflow'&&!rows?.length&&!error)return null
  return <div className={kind==='workflow'?'zs-page zs-versions':'zs-resource-list'}>
    <div className="zs-row"><h2>{title} · {pager.total}</h2>
      {kind!=='workflow'&&<><div className="zs-filters">{['all','own','downloaded',...(kind==='mcp'?['linked']:[]),...(kind==='skill'?['harness','directory']:[])].map(k=><button key={k} aria-pressed={mode===k} onClick={()=>setMode(k)}>{t('filter_'+k)}</button>)}</div>
      {kind==='skill'&&<BrowserSetup t={t}/>}
      <button className="zs-primary" disabled={!data||busy} onClick={()=>create({})}><Plus size={15}/>{t('newResource')+title}</button></>}</div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p>{t('loadingData')}</p>}
    {skillIssue&&<p role="alert">{skillIssue}</p>}
    {rows && !rows.length&&!others.length&&<p className="zs-empty">{t('empty')}</p>}
    <div className="zs-grid">{visible.filter(row=>row.local).map(row=><article key={row.local} className="zs-resource">
      <button className="zs-resource-body" onClick={()=>show(row)}>
        <span className="zs-resource-icon"><Glyph size={19}/></span>
        <span><strong title={resourceTitle(row)}>{resourceTitle(row)}</strong>
          <small>{kind==='skill'?(row.name!==row.slug?row.name+' · ':''):row.slug+' · '}v{row.version}</small>
        </span>
        <p>{row.description||t('noDescription')}</p>
        {kind==='mcp'&&<small>{row.transport==='sse'?'SSE':'Streamable HTTP'} · {row.toolCount==null?t('testConnection'):t('operations')+' '+row.toolCount}</small>}
      </button>
      {row.issue && <span role="alert">{row.issue}</span>}
      <footer><small>{t(row.workflowOnly?'filter_linked':!row.own?'fromMarket':({ready:'cloudSaved',pending:'pendingReview',published:'sharedResource',rejected:'rejectedResource',withdrawn:'withdrawnResource'})[row.state]??'localOnly')}</small>
        {!row.workflowOnly&&row.own&&!row.id&&kind!=='workflow'&&<button disabled={busy} onClick={()=>{if(window.confirm(t('publishPrivate')+' · '+row.name+'\n'+t('cloudNote')))void refresh('cloudUpload',row)}}><CloudUpload size={14}/>{t('cloudSave')}</button>}
        {!row.workflowOnly&&row.own&&row.state!=='published'&&<button className="zs-share-resource" disabled={busy} onClick={()=>submit(row)}><CloudUpload size={14}/>{t('shareMarket')}</button>}
        <button disabled={busy} onClick={()=>show(row)}>{t('manageResource')}</button>
        {!row.workflowOnly&&<button title={t('uninstall')} aria-label={t('uninstall')} disabled={busy} onClick={()=>{if(window.confirm(t('localGone')+'\n'+resourceTitle(row)))void refresh('uninstall',row)}}><Trash2 size={15}/></button>}
      </footer>
    </article>)}
    {visible.filter(skill=>!skill.local).map(skill=><article className="zs-resource zs-native" key={skill.name}>
      <button className="zs-resource-body" onClick={()=>show({native:skill})}>
        <span className="zs-resource-icon"><Glyph size={19}/></span>
        <span><strong title={skill.name}>{skill.name}</strong><small>{skillOrigin(skill,t)}</small></span>
        <p>{skill.description||t('noDescription')}</p>
      </button>
      <footer><small>{skillStatus(skill,t)}</small>
        <button onClick={()=>show({native:skill})}>{t('skillInfo')}</button></footer>
    </article>)}</div>
    {data&&<ResourcePager {...pager} label={title} t={t}/>}
    <DependencyDialog plan={plan} t={t} busy={busy} close={()=>setPlan(null)} confirm={async()=>{
      await refresh('submitResource',plan,plan.confirmation)
      setPlan(null)
    }}/>
    {detail?.native&&<Modal open title={detail.native.name} closeLabel={t('close')} onClose={()=>show(null)} className="zs-resource-modal zs-skill-modal">
      <SkillViewer native={detail.native} t={t}/>
      <div className="zs-row zs-import-skill"><small>{t('nativeHint')}</small><button onClick={()=>{show(null);create({})}}><Upload size={15}/>{t('importSkill')}</button></div>
    </Modal>}
    {detail&&!detail.native&&<ResourceDetail row={detail} t={t} share={()=>{show(null);void submit(detail)}} close={()=>{show(null);void refresh()}} next={source=>{create({row:detail,source});show(null)}}/>}
    {creating&&<Creator {...{t,title,kind}} initial={creating} close={()=>create(false)} done={()=>{create(false);void refresh()}}/>}
  </div>
}

export const resourceZh={...dependencyZh,...skillZh,marketTab:'市场',localTab:'本地',newResource:'创建',resourceName:'资源名称',resourceKey:'唯一标识',saveLocal:'保存到本地',uploadZip:'选择或拖入技能 ZIP',serverUrl:'服务地址',schemaLabel:'OpenAPI 描述',operations:'可用工具',invalidSpec:'请检查 OpenAPI 3 描述和 HTTPS 服务地址',pendingReview:'审核中',fromMarket:'市场拉取',localOnly:'本地创建',sharedResource:'已发布',reviewConfirm:'确认将此版本和包含的文件公开发布到资源市场？其他用户可以下载。',contentLabel:'内容',pickFile:'导入文件',reviewCheck:'更新审核状态',badZip:'请选择不超过 5 MiB 的 ZIP 文件'}
export const resourceEn={...dependencyEn,...skillEn,marketTab:'Market',localTab:'Local',newResource:'Create ',resourceName:'Resource name',resourceKey:'Identifier',saveLocal:'Save locally',uploadZip:'Choose or drop a skill ZIP',serverUrl:'Server URL',schemaLabel:'OpenAPI schema',operations:'Available tools',invalidSpec:'Check your OpenAPI 3 schema and HTTPS server URL',pendingReview:'In review',fromMarket:'From market',localOnly:'Local',sharedResource:'Published',reviewConfirm:'Publish this version and its files to the public market for others to download?',contentLabel:'Content',pickFile:'Import file',reviewCheck:'Check review',badZip:'Select a ZIP of at most 5 MiB'}

Object.assign(resourceZh,{exampleSpec:'使用示例',authSpec:'此工具需要认证，暂只支持免认证接口',rejectedResource:'已退回',withdrawnResource:'已下架',badFile:'请选择 2 MB 以内的 JSON 或 YAML 文件'})
Object.assign(resourceEn,{exampleSpec:'Use example',authSpec:'This tool requires authentication. Only public endpoints are supported.',rejectedResource:'Rejected',withdrawnResource:'Withdrawn',badFile:'Choose JSON or YAML up to 2 MB'})

Object.assign(resourceZh,browserZh)
Object.assign(resourceEn,browserEn)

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

function Creator({kind,title,t,close,done,initial}) {
  const row=initial.row
  const [name,setName]=useState(row?.name??''),[slug,setSlug]=useState(row?.slug??''),[description,describe]=useState(row?.description??'')
  const [config,setConfig]=useState(()=>kind==='mcp'&&row?serverConfig(initial.source):{transport:'streamable-http',timeoutMs:defaultMcpTimeoutMs,url:''})
  const [headers,setHeaders]=useState([]),[tools,setTools]=useState(null)
  const mcpBody=()=>JSON.stringify({mcpServers:{[slug||'preview']:config}})
  const [zip,setZip]=useState(''),[filename,setFile]=useState(''),[busy,wait]=useState(false),[error,report]=useState('')
  const [source,edit]=useState(kind==='tool'||kind==='prompt'?initial.source??'':''),[items,list]=useState([]),[index,select]=useState(0)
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
      if(!/\.zip$/i.test(file.name)||!file.size||file.size>skillZipLimit)throw Error(t('badZip'))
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
    const {version}=Object.fromEntries(new FormData(e.currentTarget))
    wait(true);report('')
    try{
      let content=source
      if(kind==='mcp')content=mcpBody()
      if(kind==='tool'){
        const {input_schema,request}=operations(source)[index]
        content=JSON.stringify({name,description,input_schema,request})
      }
      await studio('localCreate',{kind,name,slug,description,version,content,zip,local:row?.local,headers,toolCount:tools?.length,tools,schema:kind==='tool'?source:undefined})
      done()
    }catch(e){report(e.message)}finally{wait(false)}
  }
  return <Modal open title={row?t('newVersion')+' · '+resourceTitle(row):t('newResource')+title} closeLabel={t('close')} onClose={()=>{if(!busy)close()}} className="zs-resource-modal">
    <form className="zs-fields" onSubmit={submit}>
      {kind==='skill'&&<label className="zs-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void upload(e.dataTransfer.files[0])}}>
        {filename?<FileArchive size={24}/>:<UploadCloud size={24}/>}{filename||t('uploadZip')}
        <input type="file" hidden accept=".zip" disabled={busy} onChange={e=>upload(e.target.files[0])}/>
      </label>}
      {kind==='mcp'&&<Connection {...{config,setConfig,t,headers,setHeaders,tools,setTools}} content={mcpBody()}/>}
      <label>{t('resourceName')}<input required value={name} maxLength={120} onChange={e=>setName(e.target.value)}/></label>
      <div className="zs-resource-pair">
        <label>{t('resourceKey')}<input required readOnly={!!row||kind==='skill'} placeholder="my-resource" pattern="[a-z0-9][a-z0-9_\-]{0,62}" value={slug} onChange={e=>setSlug(e.target.value)}/></label>
        <label>{t('version')}<input required name="version" defaultValue={row?row.version.replace(/\d+$/,v=>String(Number(v)+1)):"1.0.0"} pattern="[0-9]+\.[0-9]+\.[0-9]+"/></label>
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

Object.assign(resourceZh,{filter_harness:'Harness 可用',skillInfo:'查看详情',nativeHint:'此处为只读预览。如需分享，请导入有权发布的技能 ZIP。',modelSkill:'可由模型调用',userOnly:'仅手动调用',importSkill:'导入技能包',paramName:'参数名称',paramType:'类型',paramDefault:'默认值',paramRequired:'必填',paramOptional:'可选',noParams:'无需输入参数',toolSearch:'搜索工具名称或说明',toolList:'工具列表',refreshTools:'刷新工具',lastTools:'上次连接',filter_all:'全部',filter_own:'我创建的',filter_downloaded:'市场下载',manageResource:'管理',noDescription:'暂无描述',protocol:'传输协议',seconds:'超时（秒）',testConnection:'测试连接',connected:'连接成功',authHeaders:'请求头',headerName:'请求头名称',headerValue:'请求头值',privateHeaders:'请求头值仅保存在本机，发布时不上传。使用本机认证的服务仅供本地运行。',newVersion:'创建新版本',restoreResource:'切换版本',releaseHistory:'版本记录',withdrawResource:'撤回发布',replaceHeaders:'更换请求头',testSave:'测试并保存连接',activeVersion:'当前版本',noVersion:'此资源还没有历史版本',useLocal:'保存到本地后可在工作流中使用',confirmSwitch:'切换后引用此资源的本地工作流将使用该版本。'})
Object.assign(resourceEn,{filter_harness:'Harness',skillInfo:'View details',nativeHint:'Read-only preview. To share, import a skill ZIP you have permission to publish.',modelSkill:'Model invocable',userOnly:'Manual only',importSkill:'Import skill ZIP',paramName:'Parameter',paramType:'Type',paramDefault:'Default',paramRequired:'Required',paramOptional:'Optional',noParams:'No input parameters',toolSearch:'Search tools',toolList:'Tools',refreshTools:'Refresh tools',lastTools:'Last connection',filter_all:'All',filter_own:'Created by me',filter_downloaded:'Downloads',manageResource:'Manage',noDescription:'No description',protocol:'Transport',seconds:'Timeout (seconds)',testConnection:'Test connection',connected:'Connected',authHeaders:'Headers',headerName:'Header name',headerValue:'Header value',privateHeaders:'Header values stay on this device. Connections with local credentials run on this device only.',newVersion:'New version',restoreResource:'Switch version',releaseHistory:'Versions',withdrawResource:'Withdraw',replaceHeaders:'Replace headers',testSave:'Test and save connection',activeVersion:'Current',noVersion:'No earlier versions',useLocal:'Save locally to use in workflows',confirmSwitch:'Local workflows referencing this resource will use the selected version.'})

Object.assign(resourceZh,{mcpSeconds:'单次调用超时（秒）',saveTimeout:'保存超时设置',defaultTimeout:'恢复默认',timeoutSaved:'已保存，下次本机运行生效',timeoutRange:'请输入 1–{max} 的整数',timeoutHint:'每次调用单独计时，默认 {default} 秒，可设 1–{max} 秒。',hostTimeout:'仅更改本机设置。此版本托管超时：{seconds} 秒。'})
Object.assign(resourceEn,{mcpSeconds:'Timeout per call (seconds)',saveTimeout:'Save timeout',defaultTimeout:'Reset to default',timeoutSaved:'Saved for the next local run',timeoutRange:'Enter a whole number from 1 to {max}',timeoutHint:'Each call has its own timeout. Default: {default} seconds. Range: 1–{max} seconds.',hostTimeout:'Local override only. Hosted timeout for this version: {seconds} s.'})

function serverConfig(source,row){
  const server=Object.values(JSON.parse(source).mcpServers)[0]
  return {transport:'streamable-http',...server,timeoutMs:mcpTimeoutMs(server,row)}
}

function Connection({row,t,config,setConfig,headers,setHeaders,content,tools,setTools}){
  const [busy,wait]=useState(false),[error,report]=useState('')
  const [replace,change]=useState(!row?.headerNames?.length)
  const [savedTimeout,setSavedTimeout]=useState(config.timeoutMs)
  const [saved,confirmSaved]=useState(false)
  const seconds=config.timeoutMs/1000
  const maxSeconds=maxMcpTimeoutMs/1000
  const valid=Number.isInteger(seconds)&&seconds>=1&&seconds<=maxSeconds
  const changed=row&&config.timeoutMs!==savedTimeout
  const platform=config.authentication==='platform'
  const hostedSeconds=useMemo(()=>row?serverConfig(content).timeoutMs/1000:null,[row,content])
  const update=patch=>{setTools(null);setConfig({...config,...patch})}
  const edit=rows=>{setTools(null);setHeaders(rows)}
  function changeTimeout(timeoutMs){
    report('');confirmSaved(false)
    setConfig({...config,timeoutMs})
  }
  async function saveTimeout(){
    wait(true);report('')
    try{
      const value=await studio('saveMcpTimeout',{id:row.local,version:row.version,timeoutMs:config.timeoutMs})
      setSavedTimeout(value);confirmSaved(true)
    }catch(e){report(e.message)}finally{wait(false)}
  }
  async function test(){
    wait(true);report('');setTools(null)
    try{setTools(await studio('mcpTest',{id:row?.local,version:row?.version,content,headers:replace&&!platform?headers:undefined}))}
    catch(e){report(e.message)}finally{wait(false)}
  }
  return <section className="zs-connection">
    <div className="zs-resource-pair">
      <label>{t('protocol')}<select disabled={!!row||busy} value={config.transport} onChange={e=>update({transport:e.target.value})}>
        <option value="streamable-http">Streamable HTTP</option><option value="sse">SSE</option></select></label>
      <label>{t('mcpSeconds')}<input disabled={busy} required type="number" min={1} max={maxSeconds} step={1} aria-invalid={!valid}
        value={seconds||''} onChange={e=>changeTimeout(1000*Number(e.target.value))}/></label>
    </div>
    <div className="zs-row">
      {valid?<small role="status">{saved?t('timeoutSaved'):t('timeoutHint').replace('{default}',defaultMcpTimeoutMs/1000).replace('{max}',maxSeconds)}</small>:
        <small role="alert">{t('timeoutRange').replace('{max}',maxSeconds)}</small>}
      <div className="zs-row">
        {config.timeoutMs!==defaultMcpTimeoutMs&&<button type="button" disabled={busy} onClick={()=>changeTimeout(defaultMcpTimeoutMs)}>{t('defaultTimeout')}</button>}
        {row&&<button type="button" disabled={busy||!changed||!valid} onClick={saveTimeout}>{t('saveTimeout')}</button>}
      </div>
    </div>
    {row&&<small>{t('hostTimeout').replace('{seconds}',hostedSeconds)}</small>}
    <label>{t('serverUrl')}<input type="url" disabled={!!row||busy} required value={config.url} onChange={e=>update({url:e.target.value})} placeholder="https://example.com/mcp"/></label>
    {!platform&&<>
      <div className="zs-row"><strong>{t('authHeaders')}</strong>
        <button type="button" disabled={busy||headers.length>=16} onClick={()=>{change(true);edit([...headers,{name:'',value:''}])}}><Plus size={14}/>{t('authHeaders')}</button></div>
      {!replace&&<div className="zs-row"><small>{row.headerNames.join(', ')} · ••••••</small><button type="button" onClick={()=>change(true)}>{t('replaceHeaders')}</button></div>}
      {headers.map((h,i)=><div className="zs-header-pair" key={i}>
        {['name','value'].map(k=><input key={k} required disabled={busy} type={k==='name'?'text':'password'} autoComplete="off" aria-label={t(k==='name'?'headerName':'headerValue')}
          placeholder={k==='name'?'Authorization':'Bearer …'} value={h[k]} onChange={e=>edit(headers.map((a,j)=>i===j?{...a,[k]:e.target.value}:a))}/>)}
        <button type="button" disabled={busy} aria-label={t('uninstall')} onClick={()=>edit(headers.filter((_,j)=>j!==i))}><Trash2 size={14}/></button>
      </div>)}
      <small>{t('privateHeaders')}</small>
    </>}
    <div className="zs-row"><button type="button" onClick={test} disabled={busy||!config.url||!valid||changed}>{t(row&&!platform?'testSave':'testConnection')}</button>
      {tools&&<strong>{t('connected')} · {t('operations')} {tools.length}</strong>}</div>
    {error&&<p role="alert">{error}</p>}
    {tools&&<ToolList tools={tools} t={t}/>}
  </section>
}

Object.assign(resourceZh,{clearLocalVersion:'删除本地版本',clearVersionConfirm:'永久删除这个本地历史版本？当前版本和云端资源会保留。'})
Object.assign(resourceEn,{clearLocalVersion:'Delete local version',clearVersionConfirm:'Delete this local version permanently? The current version and cloud copies will be kept.'})

Object.assign(resourceZh,{filter_linked:'工作流依赖',pinnedMcp:'工作流绑定了这个版本。测试并保存后，引用它的工作流可在本机使用此连接。删除所有引用后自动清理。'})
Object.assign(resourceEn,{filter_linked:'Workflow dependencies',pinnedMcp:'This version is pinned. Test and save the connection for local runs. It is removed when no workflow references it.'})

function ResourceDetail({row,t,close,next,share}){
  const [data,set]=useState(null),[error,report]=useState(''),[busy,wait]=useState(false)
  const [headers,setHeaders]=useState([]),[tools,setTools]=useState(null)
  useEffect(()=>{
    const fields={id:row.local}
    Promise.all(['resourceHistory','resource','resourceSource','resourceTools','localReferences'].map(k=>studio(k,fields))).then(([history,content,source,cached,refs])=>{
      const config=row.kind==='mcp'?serverConfig(content,row):null
      set({history,content,source,config,cached,refs})
    }).catch(e=>report(e.message))
  },[row.local])
  async function act(action,version){
    const deleting=action==='deleteResourceVersion'
    const message=deleting?'clearVersionConfirm':version?'confirmSwitch':'withdrawHint'
    if(action!=='reviewStatus'&&!window.confirm(t(message)+(version?' · v'+version:'')))return
    wait(true);report('')
    try{
      await studio(action,{id:row.local,version})
      if(deleting)set(old=>({...old,history:old.history.filter(v=>v.version!==version)}))
      else close()
    }catch(e){report(e.message)}finally{wait(false)}
  }
  return <Modal open title={resourceTitle(row)} closeLabel={t('close')} onClose={close} className={row.kind==='skill'?'zs-resource-modal zs-skill-modal':'zs-resource-modal'}>
    <div className="zs-fields">
      <div className="zs-row"><strong>{row.kind==='skill'?row.name:row.slug} · v{row.version}</strong><small>{t('activeVersion')}</small>
        {row.kind==='skill'&&!row.issue&&<small>{t('skillCommand')} <code>/zs-{row.slug.replaceAll('_','-')}</code></small>}
        {!row.workflowOnly&&row.own&&row.state!=='published'&&<button className="zs-share-resource" disabled={busy} onClick={share}><CloudUpload size={14}/>{t('shareMarket')}</button>}
        {!row.workflowOnly&&row.own&&row.kind!=='workflow'&&data&&<button className="zs-primary" onClick={()=>next(data.source)}>{t('newVersion')}</button>}</div>
      {row.workflowOnly&&<p className="zs-life-info">{t('pinnedMcp')}</p>}
      {row.description&&<p>{row.description}</p>}
      {error&&<p role="alert">{error}</p>}
      {data&&<>
        <p className="zs-life-info">{data.refs.length?t('activeRefs')+' · '+data.refs.join('、'):t('noneUsing')}</p>
        {data.config?<Connection {...{row,t,headers,setHeaders,tools,setTools}} content={data.content} config={data.config} setConfig={config=>set(old=>({...old,config}))}/>:
          <ResourcePreview data={data} kind={row.kind} local={row.local} t={t}/>}
        {!tools&&data.cached&&<ToolList tools={data.cached} t={t} cached/>}
        {!row.workflowOnly&&<><div className="zs-row"><strong>{t('releaseHistory')}</strong>
          {row.own&&row.id&&<button disabled={busy} onClick={()=>act('reviewStatus')}>{t('reviewCheck')}</button>}
          {row.own&&['pending','published'].includes(row.state)&&<button disabled={busy} onClick={()=>act('withdrawResource')}>{t('withdrawResource')}</button>}</div>
        {!data.history.length&&<small>{t('noVersion')}</small>}
        {data.history.map(v=><div className="zs-row" key={v.version}><strong>v{v.version}</strong><small>{new Date(v.created).toLocaleString()}</small>
          <button disabled={busy} onClick={()=>act('resourceRestore',v.version)}>{t('restoreResource')}</button>
          <button disabled={busy} onClick={()=>act('deleteResourceVersion',v.version)}>{t('clearLocalVersion')}</button></div>)}</>}
      </>}
    </div>
  </Modal>
}

export function ResourcePreview({data,kind,t,marketId,local}){
  if(kind==='skill')return <SkillViewer t={t} local={local} marketId={marketId} data={data}/>
  if(kind==='mcp'||kind==='tool'){
    let spec
    try{spec=JSON.parse(data.content)}catch{return <p role="alert">{t('invalidSpec')}</p>}
    if(kind==='mcp')return <>{Object.entries(spec.mcpServers??{}).map(([name,item])=>
      <div key={name} className="zs-connection"><strong>{name}</strong><small>{item.transport==='sse'?'SSE':'Streamable HTTP'}</small>
        <code>{item.url}</code><small>{t('mcpSeconds')} · {mcpTimeoutMs(item)/1000}</small><small>{t('useLocal')}</small></div>)}</>
    const fields=Object.entries(spec.input_schema?.properties??{})
    return <section className="zs-connection">
      <strong>{spec.request?.method} · {spec.name}</strong><code>{spec.request?.url}</code>
      <strong>{t('parameters')} · {fields.length}</strong>
      {fields.map(([name,p])=><div className="zs-row" key={name}><code>{name}{spec.input_schema?.required?.includes(name)?'*':''}</code>
        <small>{p.type} {p.description}</small></div>)}
      <details><summary>{t('contentLabel')}</summary><pre>{JSON.stringify(spec,null,2)}</pre></details>
    </section>
  }
  return <>
    {kind==='workflow'&&data.capabilities?.includes('local_browser')&&<p>{t('dependencyBrowser')}</p>}
    {kind==='workflow'&&data.capabilities?.includes('human_review')&&<p>{t('dependencyReviewTemplate')}</p>}
    {kind==='workflow'&&data.capabilities?.includes('hostable')&&<p>{t('hostable')}</p>}
    <strong>{t('contentLabel')}</strong><pre>{data.content}</pre>
  </>
}

function ToolList({tools,t,cached}){
  const [query,search]=useState('')
  const filtered=tools.filter(item=>(item.name+' '+item.description).toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="zs-tools">
    <div className="zs-row"><strong>{t('toolList')} · {tools.length}</strong>{cached&&<small>{t('lastTools')}</small>}
      <input type="search" placeholder={t('toolSearch')} value={query} onChange={e=>search(e.target.value)}/></div>
    {!filtered.length&&<p>{t('empty')}</p>}
    {filtered.map(item=>{
      const schema=item.parameters
      const fields=Object.entries(schema?.properties??{})
      return <details key={item.name} className="zs-tool">
        <summary><strong>{item.name}</strong><small>{item.description}</small></summary>
        {!fields.length?<p>{t('noParams')}</p>:<div className="zs-param-table">
          <table><thead><tr>{['paramName','paramType','paramDefault','infoDescription'].map(k=><th key={k}>{t(k)}</th>)}</tr></thead>
            <tbody>{fields.map(([name,value])=><tr key={name}>
              <td><code>{name}</code><small>{t(schema.required?.includes(name)?'paramRequired':'paramOptional')}</small></td>
              <td>{[value?.type??value?.$ref??(value?.enum?'enum':'—')].flat().join(' | ')}</td>
              <td>{value?.default===undefined?'—':JSON.stringify(value.default)}</td>
              <td>{value?.description??value?.title??'—'}{value?.enum&&<small>{JSON.stringify(value.enum)}</small>}</td>
            </tr>)}</tbody></table></div>}
        <details><summary>JSON Schema</summary><pre>{JSON.stringify(schema,null,2)}</pre></details>
      </details>
    })}
  </section>
}
