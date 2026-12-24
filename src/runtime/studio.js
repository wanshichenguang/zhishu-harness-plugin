import {nodeHelp} from './node-help.js'
/** Account-scoped workflow drafts, immutable versions and resource installations. */
import {operate as agentOperation,parameters,toolResult} from './operations.js'
import { catalog, localChats, localTurns, openStudioDatabase, previewPage, putResource, readDraft, savedStep, storeTimeline } from './studio-db.js'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { readSkillArchive } from './skill-archive.js'
import { base64Length, marketSkillZipLimit } from '../skill-limits.js'
import { PlatformError } from './errors.ts'
import { blankWorkflowDocument, normalizeWorkflowDocument, workflowDocumentHash, extractWorkflowSecrets,
  exportWorkflowDsl, readWorkflowDsl, workflowEngineSource } from './workflow-dsl.ts'
import { platformWorkflowSource, publicationNodes, requiresReview } from './workflow-publication.ts'
import { hostedWorkflows,editorSources } from './hosted.js'
import { publicationPlan } from './dependencies.js'
import { detachUnusedBindings, installBindings, installDependencies, resourceIds } from './publication-install.js'
import { workflowGraph } from './workflow-graph.ts'
import { debugGraph } from './debug.js'
import { progressWriter, readLive, recoverLiveLogs } from './live-log.js'
import { chatRounds } from './agent-rounds.js'
import { toolDetail } from '../tool-display.js'
import { mountBrowser } from './browser-plugin.js'
import { browserHistory } from './browser-history.js'
import { browserTrials } from './browser-node.js'
import { previewArtifact } from './preview-files.js'
import { childSchema, expandCalls } from './children.js'
import { localResources } from './resources.js'
import { globalSkills, skillPreview, prepareSkillImport } from './skill-browser.js'
import { modelDefaults } from '../model-defaults.ts'
import { resolveMcp, discover, headerValues, mcpTimeout } from './mcp.js'
import { bindHttp } from './http.js'
import { checkBinding } from './human-review.js'
import { parseReviewNode, validateAgentReviews } from './workflow-review.ts'
import { appIcon } from '../app-icon.js'
import { checkWorkflow } from './workflow-check.js'
import { searchKnowledge } from './workflow-knowledge.ts'

// Retired runs are not in the in-memory stream cache. Recover from the final log without rerunning.
function replayRun(log) {
  const {state,error,warning,finished_at:finishedAt,outputs,evidence,artifacts,partial,resume}=log
  const events=[],agentRounds=[]
  for(const step of log.steps){
    const {attempts,activity,start,elapsed,title,iteration,parentExecution,roundLimit,container,node_run_result,error}=step
    const identity={id:step.id,node_id:step.node_id,node_title:title,iteration,parentExecution,roundLimit,container}
    events.push({name:'NodeRunStartedEvent',time:start,data:identity})
    for(const item of activity??[]) events.push({name:'NodeActivity',time:item.started??start,data:item})
    for(const round of chatRounds(attempts)??[])agentRounds.push({...round,id:step.id})
    if(step.state==='cancelled')continue
    const name=step.state==='succeeded'?'NodeRunSucceededEvent':step.state==='exception'?'NodeRunExceptionEvent':'NodeRunFailedEvent'
    events.push({name,time:start+elapsed,data:{...identity,node_run_result,error}})
  }
  return {state,error,warning,finishedAt,outputs:evidence?.body!=null?{...outputs,answer:evidence.body}:outputs,
    evidence,artifacts,partial,resume,events,agentRounds,approvals:[]}
}

function fail(message) { throw new PlatformError(422, message) }
const id = z.uuid()
const title = z.string().trim().min(1).max(120)
const decimal = z.string().regex(/^[1-9]\d{0,17}$/)
const cleanDocument = value => {
  const { document, secrets } = extractWorkflowSecrets(normalizeWorkflowDocument(value))
  if (secrets.size) fail('请移除明文密钥后再保存或导入')
  for (const {data} of document.workflow.graph.nodes) {
    if (data.type !== 'dsh-agent') continue
    delete data.approval
    delete data.ask_user
  }
  return document
}

function verifiedPayload(record) {
  const payload = z.strictObject({ content: z.string().max(8000000), zip_base64: z.string().optional() }).parse(record.payload)
  if (payload.zip_base64?.length > base64Length(marketSkillZipLimit)) fail('市场技能 ZIP 不能超过 12 MiB')
  // The platform hashes Python json.dumps(sort_keys=True, ensure_ascii=False).
  const canonical = '{' + Object.keys(payload).sort().map(k => JSON.stringify(k) + ': ' + JSON.stringify(payload[k])).join(', ') + '}'
  if (createHash('sha256').update(canonical).digest('hex') !== record.sha256) fail('资源摘要校验失败，请刷新后重试')
  if ((record.kind === 'skill') !== Boolean(payload.zip_base64)) fail('资源类型与文件格式不匹配')
  return payload
}

function unpackSkill(location, info, content) {
  const { files, manifest } = readSkillArchive(info.zip)
  const prefix = manifest.slice(0, -8)
  if ((prefix && prefix !== info.slug + '/') || Object.keys(files).some(name => !name.startsWith(prefix)) ||
      new TextDecoder('utf-8', {fatal:true}).decode(files[manifest]).replaceAll('\r\n', '\n') !== content) fail('技能包内容不匹配')
  const root = mkdtempSync(join(location, 'skill-'))
  const dispose = () => rmSync(root, { recursive:true, force:true })
  try {
    for (const [name, bytes] of Object.entries(files)) {
      const path = join(root, name.slice(prefix.length))
      mkdirSync(dirname(path), { recursive:true })
      writeFileSync(path, bytes, { flag:'wx' })
    }
    return { root, path: join(root, manifest.slice(prefix.length)), dispose }
  } catch (error) { dispose(); throw error }
}

function openStudio(ctx, grant, expire, browser) {
  const root = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'zhishu')
  const location = join(root, createHash('sha256').update(grant.base + ':' + grant.user.id).digest('hex'))
  mkdirSync(location, { recursive: true, mode: 0o700 })
  const db = openStudioDatabase(join(location,'studio.sqlite'))
  // Only the host resolves a working directory. A workflow or tool argument cannot supply one.
  async function workspace(key, sessionId, active, signal) {
    const session = active ?? (sessionId && ctx.agents?.get(id.parse(sessionId))?.session)
    let cwd = session?.header.cwd
    if (sessionId && !session) {
      const query = ctx.get?.('sessionQuery')
      if (!query) fail('无法读取当前工作区，请重新打开 Harness 会话')
      const observed = await query.observeSession(id.parse(sessionId), {signal})
      try { cwd = observed.header.cwd } finally { observed[Symbol.dispose]() }
    }
    if (!cwd && !sessionId && !session) {
      cwd = join(location,'workspaces',key)
      mkdirSync(cwd, {recursive:true,mode:0o700})
    }
    if (!cwd || !isAbsolute(cwd)) fail('请先在 Harness 中打开本地工作区')
    return {ctx,session,cwd}
  }
  const runs = new Map(), skills = new Map()
  const interrupted=recoverLiveLogs(db)
  const progress=progressWriter(db)
  const history = browserHistory(db,runs)
  const trials = browserTrials(browser.bridge,grant.controller.signal)
  const saveRun=db.prepare(`INSERT INTO previews SELECT ?,id,?,? FROM drafts WHERE id=?
    ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE previews.draft=excluded.draft`)
  const check = () => grant.controller.signal.throwIfAborted()
  function draft(key) {
    const row = readDraft(db,id.parse(key))
    if (!row) fail('草稿不存在')
    return row
  }
  function openLocal(key,known) {
    const row=db.prepare(`SELECT p.version,v.hash,v.created,CASE WHEN p.version IS NOT ? THEN v.doc END AS doc
      FROM local_publications p JOIN versions v ON v.id=p.version AND v.draft=p.draft WHERE p.draft=?`)
      .get(id.optional().parse(known)??null,id.parse(key))
    if (!row) return null
    if (row.version===known) return {version:known}
    const document=JSON.parse(row.doc)
    return {id:key,version:row.version,hash:row.hash,created:row.created,name:document.app.name,document}
  }
  function publishedLocal({id:key,version}) {
    const local=openLocal(key)
    if (!local) fail('本地发布版本不存在，请先发布到本地')
    if (version!==undefined && version!==local.version) fail('本地发布已更新，请使用当前发布版本')
    return local
  }
  function record(key, run, started, body, captures, completed) {
    if (grant.controller.signal.aborted) return
    if (!completed) return saveRun.run(run,started,body,key)
    db.exec('BEGIN IMMEDIATE')
    try {
      saveRun.run(run,started,body,key)
      db.prepare('DELETE FROM preview_progress WHERE run=?').run(run)
      if(completed.local&&!completed.node)storeTimeline(db,run,completed.steps)
      if (captures.length) {
        const insert=db.prepare('INSERT INTO preview_files(run,id,info,root,data) VALUES(?,?,?,?,?)')
        for (const {file,root,bytes} of captures) insert.run(run,file.id,JSON.stringify(file),root??null,bytes)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function create(document,key=randomUUID()) {
    db.prepare('INSERT INTO drafts VALUES(?,?,?,?,?)').run(key, title.parse(document.app.name),
      workflowDocumentHash(document), JSON.stringify(document), Date.now())
    return draft(key)
  }
  const credentialKey=(key,content,info)=>'zhishu-plugin/mcp/'+createHash('sha256').update(location+key+info.version+content+(info.headerRevision??'')).digest('hex')
  async function forgetHeaders(key,content,info){
    if(info.headerNames?.length)await ctx.credentials.deleteRecord(credentialKey(key,content,info))
  }
  async function storeHeaders(key,content,rows,info){
    const headers=headerValues(rows)
    info.headerNames=Object.keys(headers)
    // Concurrent edits stage separate records. Only the winning version keeps its reference.
    if(!rows.length){delete info.headerRevision;return}
    info.headerRevision=randomUUID()
    await ctx.credentials.modifyRecord(credentialKey(key,content,info),async()=>({kind:'grant',payload:{headers}}))
  }
  function resource(key) {
    const child = db.prepare('SELECT name,doc FROM drafts WHERE id=?').get(id.parse(key))
    if (child) return {id:key,kind:'workflow',name:child.name,content:exportWorkflowDsl(executable({id:key,document:JSON.parse(child.doc)})),studio:true}
    const row = db.prepare('SELECT id,content,json_patch(info,extra) AS info FROM installed WHERE id=?').get(id.parse(key))
    if (!row) fail('资源尚未安装')
    const info = JSON.parse(row.info)
    return { id: row.id, kind: info.kind, name: info.name, resource: info, content: row.content,
      localApproved:info.localApproved,
      readHeaders:async()=>info.headerNames?.length?(await ctx.credentials.readRecord(credentialKey(key,row.content,info)))?.payload?.headers??fail('请重新配置认证请求头'):{} }
  }
  function bindSkill(key, info, content) {
    if (info.kind !== 'skill' || info.workflowOnly) return
    const name = 'zs-' + info.slug.replaceAll('_', '-')
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) fail('技能名称不符合 Harness 规范')
    const previous=skills.get(key)
    const files=unpackSkill(location,info,content)
    const definition={name,description:info.description||info.name,path:files.path,
      resourceBase:{kind:'directory',path:files.root},content:content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,''),source:'runtime'}
    let unregister
    const next={path:files.path,
      register(){unregister=ctx.skills.register(definition)},
      unregister(){unregister?.();unregister=undefined},
      dispose(){this.unregister();files.dispose()}}
    function rollback(){
      next.dispose()
      try{previous?.register?.()}
      catch(error){loadIssues.set(key,error.message);throw error}
    }
    // Harness keeps the first registration of a name. Suspend the old one without removing its files.
    try{
      previous?.unregister?.()
      next.register()
    }catch(error){rollback();throw error}
    return {rollback,commit(){
      skills.set(key,next)
      loadIssues.delete(key)
      previous?.dispose()
    }}
  }
  const loadIssues = new Map()
  for (const row of db.prepare(`SELECT id,content,json_patch(info,extra) AS info FROM installed
    WHERE json_extract(info,'$.kind')='skill' AND NOT coalesce(json_extract(info,'$.workflowOnly'),0)`).iterate()) {
    try { bindSkill(row.id, JSON.parse(row.info), row.content)?.commit() }
    catch (error) { loadIssues.set(row.id, error.message) }
  }
  async function request(path, method, body, signal = grant.controller.signal, stream=false) {
    const result = await fetch(grant.base + path, { method, redirect: 'error',
      signal: AbortSignal.any([signal, grant.controller.signal, AbortSignal.timeout(90000)]),
      headers: { Authorization: 'Bearer ' + grant.token, 'Content-Type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body) })
    if (result.status === 401) { await expire(grant); throw new PlatformError(401, '请重新登录') }
    if(stream&&result.ok)return result.body
    const data = await result.json()
    check()
    if (!result.ok || data.code !== 0) throw new PlatformError(result.ok ? 422 : result.status,
      String(data.message || '平台请求失败').slice(0, 300), data.data?.reason)
    return data.data
  }
  function executable(local){
    const doc=expandCalls(structuredClone(local.document),key=>draft(key).document,[local.id])
    for(const {data} of doc.workflow.graph.nodes){
      if(!['llm','dsh-agent'].includes(data.type)||!data.model)continue
      const model=grant.catalog.find(m=>m.id===data.model.name)
      data.model.completion_params={...modelDefaults(model?.maxTokens),...data.model.completion_params}
    }
    return doc
  }
  const localStore=localResources({db,grant,request,resource,bindSkill,storeHeaders,forgetHeaders,workflow(key) {
    const doc=draft(key)
    const source=exportWorkflowDsl(executable(doc))
    workflowGraph(platformWorkflowSource(source),{},false,'save')
    return source
  }})
  async function pull(key, cloud=false) {
    const record = await request('/resources/' + decimal.parse(key) + '/pull', 'POST', {})
    const info = z.object({ id: decimal, resource_id: decimal, slug: z.string(), name: title, kind: z.enum(['workflow','tool','mcp','prompt','skill']),
      state: cloud ? z.enum(['ready','published','pending','withdrawn','rejected']) : z.literal('published'),
      description: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), version: z.string() }).parse(record)
    if(cloud && String(record.owner_id)===String(grant.user.id)) info.own=true
    if (info.id !== key) fail('平台返回的版本不匹配')
    const { content, zip_base64 } = verifiedPayload(record)
    if (zip_base64) info.zip = zip_base64
    return {info,content}
  }
  const hosted=hostedWorkflows({db,request,pull,cleanDocument,create,draft})
  async function install(key, cloud=false) {
    const {info,content}=await pull(key,cloud)
    if(cloud && !info.own)fail('只能恢复自己的云端版本')
    const dependencies=info.kind==='workflow'?await installDependencies(content,db,v=>pull(v,cloud)):null
    const family=cloud?(dependencies?'restored:'+key:'local:'+info.slug):info.resource_id
    const prior=db.prepare('SELECT id,info FROM installed WHERE family=?').get(family)
    const local = prior?.id ?? randomUUID()
    if(cloud && prior){
      const active=JSON.parse(prior.info)
      if(active.kind!==info.kind || (active.version===info.version && active.sha256!==info.sha256))
        fail('本地已有同名版本且内容不同，请先另存版本')
      if(active.id===key && !dependencies)return local
      if(!dependencies){
        const archived=db.prepare('SELECT info FROM resource_versions WHERE local=? AND version=?').get(local,info.version)
        if(archived){
          const saved=JSON.parse(archived.info)
          if(saved.sha256!==info.sha256)fail('本地历史中已有同名版本且内容不同，请先另存版本')
          if(saved.id===key){
            localStore.restore(local,info.version)
            loadIssues.delete(local)
            return local
          }
        }
      }
    }
    if(localStore.busy.has(local))fail('资源正在更新')
    const doc=dependencies && cleanDocument(readWorkflowDsl(dependencies.source).raw)
    localStore.write(local,()=>{
      if (dependencies) {
        installBindings(db,dependencies)
        info.draftId = create(doc).id
      }
      localStore.archive(local,info.version)
      putResource(db,local,family,info,dependencies?.source??content)
      return {info,content}
    })
    return local
  }
  function localReferences(key,knowledge=false){
    const names=new Set()
    function scan(doc,name){
      if(!knowledge){
        for(const ref of resourceIds(doc))if(ref===key){names.add(name);return}
        return
      }
      for(const {data} of publicationNodes(doc.workflow.graph)){
        const refs=[...(data.dataset_ids??[]),...(data.resources?.knowledge??[])]
        if(refs.includes(key))names.add(name)
      }
    }
    for(const row of db.prepare('SELECT name,doc FROM drafts WHERE instr(doc,?)>0').iterate(key))scan(JSON.parse(row.doc),row.name)
    for(const row of db.prepare("SELECT d.name,v.id,v.doc FROM versions v JOIN drafts d ON d.id=v.draft WHERE instr(v.doc,?)>0").iterate(key))
      scan(JSON.parse(row.doc),row.name+'（历史版本 '+row.id.slice(0,8)+'）')
    for(const row of db.prepare(`SELECT info,content,0 AS archived FROM installed
        WHERE json_extract(info,'$.kind')='workflow' AND instr(content,?)>0
      UNION ALL SELECT v.info,v.content,1 FROM resource_versions v JOIN installed i ON i.id=v.local
        WHERE json_extract(v.info,'$.kind')='workflow' AND instr(v.content,?)>0
          AND v.version<>json_extract(i.info,'$.version')`).iterate(key,key)){
      const info=JSON.parse(row.info)
      scan(readWorkflowDsl(row.content).raw,info.name+(row.archived?'（历史模板 v'+info.version+'）':'（模板）'))
    }
    return [...names]
  }
  function checkUnused(key){
    const names=localReferences(key)
    if(names.length)fail('请先解除引用：'+names.join('、'))
  }
  // Keep resources available to already running graphs; retry when the catalog reopens.
  let pendingCleanup=true
  async function pruneBindings(){
    const linked="SELECT 1 FROM installed WHERE family GLOB 'dependency:*' LIMIT 1"
    if(!db.prepare(linked).get()){pendingCleanup=false;return}
    db.exec('BEGIN IMMEDIATE')
    let removed=[]
    try{
      pendingCleanup=!!db.prepare("SELECT 1 FROM previews WHERE json_extract(body,'$.state')='running' LIMIT 1").get()
      if(!pendingCleanup)removed=detachUnusedBindings(db)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    for(const row of removed){
      skills.get(row.id)?.dispose()
      skills.delete(row.id)
      await forgetHeaders(row.id,row.content,JSON.parse(row.info))
    }
  }
  async function removeResource(key,version){
    if(localStore.busy.has(key))fail('资源正在更新')
    db.exec('BEGIN IMMEDIATE')
    let snapshots
    try{
      const current=db.prepare('SELECT info,content FROM installed WHERE id=?').get(key)
      if(!current||JSON.parse(current.info).workflowOnly)fail('请选择独立的本地资源')
      if(version){
        const saved=db.prepare('SELECT info,content FROM resource_versions WHERE local=? AND version=?').get(key,version)
        if(!saved||JSON.parse(current.info).version===version)fail('请选择非当前版本')
        snapshots=[saved]
        db.prepare('DELETE FROM resource_versions WHERE local=? AND version=?').run(key,version)
      }else{
        checkUnused(key)
        snapshots=[current,...db.prepare('SELECT info,content FROM resource_versions WHERE local=?').all(key)]
        db.prepare('DELETE FROM resource_versions WHERE local=?').run(key)
        db.prepare('DELETE FROM installed WHERE id=?').run(key)
      }
      for(const row of snapshots)localStore.keepTemplateNumber(JSON.parse(row.info))
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    if(!version){
      skills.get(key)?.dispose()
      skills.delete(key)
      loadIssues.delete(key)
    }
    for(const row of snapshots)await forgetHeaders(key,row.content,JSON.parse(row.info))
    if(JSON.parse(snapshots[0].info).kind==='workflow')await pruneBindings()
    return true
  }
  function assertStopped(key,version=null){
    if([...runs.values()].some(run=>run.draft===key && run.snapshot && (!version||run.hash===version))
      ||db.prepare(`SELECT 1 FROM previews WHERE draft=? AND json_extract(body,'$.state')='running'
        AND (? IS NULL OR json_extract(body,'$.version_id')=?) LIMIT 1`).get(key,version,version))
      fail('工作流正在运行或等待审核，请先停止运行再删除')
  }
  function syncVersion(vid,state){
    for(const table of ['installed','resource_versions']){
      const update=state==='deleted'?
        "json_set(json_remove(info,'$.id','$.resource_id','$.sha256','$.revision'),'$.state','local')":
        "json_set(info,'$.state',?)"
      db.prepare(`UPDATE ${table} SET info=${update} WHERE json_extract(info,'$.id')=? AND json_extract(info,'$.own')=1`)
        .run(...state==='deleted'?[vid]:[state,vid])
    }
  }
  async function attachSkills(workflowId, source, load = resource, preview) {
    const doc = parseDocument(source)
    const { workflow } = doc.toJS({ maxAliasCount: 0 })
    const bound = new Map()
    for (const {data, path} of publicationNodes(workflow.graph)) {
      if (data.type !== 'dsh-agent' || (preview && data.execution?.environment === 'local')) continue
      if (preview?.node && doc.getIn([...path.slice(0,-1),'id']) !== preview.node) continue
      const assets = {}
      for (const key of data.resources.skill) {
        if (!bound.has(key)) {
          const record = load(key)
          if (record.kind !== 'skill') fail('请重新选择技能')
          const version = Number(record.resource.id)
          if (!Number.isSafeInteger(version)) fail('无效的技能版本')
          const asset = z.object({ id, sha256: z.string().regex(/^[0-9a-f]{64}$/), workflow_id: z.literal(workflowId),
            source_version_id: z.coerce.number().pipe(z.literal(version)) })
            .parse(await request('/workflows/' + workflowId + '/skills', 'POST', { source_version_id: version }))
          bound.set(key, asset)
        }
        assets[key] = bound.get(key)
      }
      doc.setIn([...path, 'skill_assets'], assets)
    }
    return bound.size ? doc.toString() : source
  }
  function childSnapshot(child,slug) {
    const existing = db.prepare('SELECT id FROM installed WHERE family=?').get('local:'+slug)
    if (existing) {
      const saved=resource(existing.id)
      if(saved.content!==child.content||saved.resource?.draftId!==child.id)fail('子工作流快照已变化，请重新确认')
      return {...saved,id:child.id,local:existing.id}
    }
    return {...child,studio:false,create:true,resource:{
      kind:'workflow',name:child.name,slug,description:'',version:'1.0.0',draftId:child.id,own:true,state:'local',
    }}
  }
  async function configure(record) {
    const config=await resolveMcp({...record,resource:undefined},grant,request,grant.controller.signal)
    if(record.resource.headerNames?.length)fail('含本机认证的 MCP 仅支持本地运行')
    const {transport,...settings}=config
    record.settings=settings
  }
  const publicationContext={resource,childSnapshot,localStore,configure,attachSkills}
  function marketPlan(key) {
    const row=resource(key)
    if(!row.resource?.own || row.kind!=='workflow')fail('请先创建本地工作流快照')
    return publicationPlan(row,'market',publicationContext)
  }
  function validateReview(data) {
    if(data.type==='dsh-human-review')checkBinding(parseReviewNode(data).review,resource)
    if(data.type==='dsh-agent'&&data.tool_reviews){
      validateAgentReviews(data)
      for(const rule of data.tool_reviews)checkBinding(rule,resource)
    }
  }
  // Static workflow calls are expanded already. Agents can also invoke mounted workflows as tools.
  function needsLocalReview(graph){
    const seen=new Set()
    let level=[graph]
    // Match the local executor's five-workflow depth limit, scanning each child only once.
    for(let depth=1;level.length;depth++){
      const next=[]
      for(const current of level)for(const {data} of publicationNodes(current)){
        if(requiresReview(data))return true
        if(data.type!=='dsh-agent'||depth>=5)continue
        for(const key of data.resources?.workflow??[]){
          if(seen.has(key))continue
          seen.add(key)
          const row=resource(key)
          if(row.kind!=='workflow')fail('请选择已安装的子工作流')
          next.push(readWorkflowDsl(row.content).raw.workflow.graph)
        }
      }
      level=next
    }
    return false
  }
  const checker={db,grant,validateReview,loadIssues}
  function preparePublication(args) {
    const local = draft(args.id)
    if (local.hash !== args.hash) fail('草稿已变化，请重新加载')
    const compiled=executable(local)
    const access = z.enum(['local','owner','signed-in','market','cloud']).parse(args.access)
    const {nodes,edges}=compiled.workflow.graph
    for(const {data} of publicationNodes(compiled.workflow.graph))validateReview(data)
    if (['owner','signed-in'].includes(access) && (nodes.length>100 || edges.length>100))
      fail('平台托管目前最多支持 100 个节点、100 条连线。可选择保存本地版本并在本机运行。')
    const execution=platformWorkflowSource(workflowEngineSource(compiled),access!=='local')
    const validation=access==='local'?checkWorkflow(checker,compiled,execution,{},'publish'):undefined
    if(!validation)workflowGraph(execution, {}, false, 'save')
    const share = access==='market' || z.boolean().default(false).parse(args.share)
    if (share && ['local','cloud'].includes(access)) fail('仅平台托管的工作流可以同时分享模板')
    if (['owner','signed-in'].includes(access) && local.document.app.mode !== 'advanced-chat') fail('平台托管仅支持对话工作流')
    const plan = access === 'local' ? null : publicationPlan({
      id:local.id,kind:'workflow',name:local.name,description:local.document.app.description || '',content:exportWorkflowDsl(compiled),
    },access,publicationContext,share)
    return {local, access, plan, validation, get review(){return plan?!!plan.preview.review:needsLocalReview(compiled.workflow.graph)}}
  }
  async function publish(args) {
    const {local,access,plan,validation}=preparePublication(args)
    if(validation&&!validation.runnable)fail('本地发布检查未通过：'+validation.issues.join('；'))
    const hosting=['owner','signed-in'].includes(access)
    let existing, sources
    const snapshot=plan && await plan.execute(args.confirmation,hosting?async()=>{
      const listing=await request('/workflow-apps','GET')
      existing=listing.items.find(row=>row.workflow_id===local.id)
      const base=hosted.link(local.id)
      if(base&&existing&&(existing.id!==base.app||existing.current_version_id!==base.version))
        fail('线上版本已更新，请在已托管工作流中拉取最新版本，或先另存为副本')
      if(existing&&!base&&existing.local_version_id&&!db.prepare('SELECT 1 FROM versions WHERE draft=? AND id=?').get(local.id,existing.local_version_id))
        fail('未找到对应的本地发布记录，请先拉取线上版本')
      if(existing&&args.current&&existing.current_version_id!==args.current)
        fail('线上版本已更新，请刷新')
      if(!existing&&args.current)fail('原托管应用已下线，请刷新')
      sources=editorSources(local,draft,db)
    }:undefined)
    check()
    if (access==='market'||access==='cloud') return {template:snapshot}
    const version = randomUUID()
    const saveVersion=url=>db.prepare('INSERT INTO versions VALUES(?,?,?,?,?,?)').run(version, local.id, local.hash, JSON.stringify(local.document), Date.now(),url)
    if (!snapshot){
      db.exec('BEGIN IMMEDIATE')
      try {
        if (draft(local.id).hash!==local.hash) fail('草稿已变化，请重新加载')
        saveVersion(null)
        db.prepare(`INSERT INTO local_publications(draft,version) VALUES(?,?)
          ON CONFLICT(draft) DO UPDATE SET version=excluded.version`).run(local.id,version)
        const stored=openLocal(local.id)
        if(stored?.version!==version||stored.hash!==local.hash||workflowDocumentHash(stored.document)!==local.hash)
          fail('本地版本校验失败，未切换发布版本')
        db.exec('COMMIT')
        return { version, published_hash:stored.hash }
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    if(draft(local.id).hash!==local.hash)fail('工作流已变化，请重新确认')
    const body = { snapshot: { ...snapshot, editor_sources:sources, icon:appIcon(local.document.app), local_version_id: version, document_hash: local.hash },
      ...(existing?{expected_version_id:existing.current_version_id}:{access}) }
    const published = existing
      ? await request('/workflow-apps/' + id.parse(existing.id) + '/versions', 'POST', body)
      : await request('/workflow-apps', 'POST', { ...body, name: local.name, description: local.document.app.description || '' })
    const url = published.web_url ?? existing?.web_url ?? null
    const appId=existing?.id??published.id
    const current=existing?published.id:published.current_version_id??published.version?.id
    saveVersion(url)
    if(appId&&current)hosted.bind(local.id,appId,current,local)
    const result = { version, url, state: published.review_state, app_id:appId, current, access:existing?.access??access }
    if (plan.preview.share) result.template = await plan.publishTemplate()
    return result
  }
  function templateDocument(args) {
    const doc = blankWorkflowDocument('advanced-chat', title.parse(args.name))
    const template=z.enum(['basicChat','agentChat','knowledgeChat','blankChat','webChat','docChat']).default('basicChat').parse(args.template)
    doc.app.description=z.string().trim().max(400).default('').parse(args.description)
    const icon = appIcon(args.icon)
    Object.assign(doc.app,{icon_type:icon.type,icon:icon.value,icon_background:icon.background})
    const model = doc.workflow.graph.nodes.find(node => node.id === 'llm').data.model
    model.provider = 'platform'
    model.name = grant.catalog[0]?.id ?? ''
    const graph=doc.workflow.graph
    const [,llm,answer]=graph.nodes
    if (template==='agentChat') {
      llm.id='agent'
      llm.data={type:'dsh-agent',title:'Agent',model,context:{enabled:false,turns:10},instructions:'你是一个乐于助人的助手。回答简洁准确；需要时再使用可用工具，不要臆造工具结果。',task:'{{#sys.query#}}',
        max_steps:20,timeout_seconds:3600,resources:{skill:[],tool:[],mcp:[],prompt:[],workflow:[]},
        execution:{environment:'sandbox',sandbox:'platform'}}
      answer.data.answer='{{#agent.text#}}'
    } else if (template==='knowledgeChat') {
      graph.nodes.splice(1,0,{id:'retrieval',type:'custom',position:{x:400,y:280},data:{type:'knowledge-retrieval',
        title:'知识检索',query_variable_selector:['sys','query'],dataset_ids:[],retrieval_mode:'multiple',
        multiple_retrieval_config:{},metadata_filtering_mode:'disabled'}})
      llm.data.context.variable_selector=['retrieval','result']
      llm.data.prompt_template=[{role:'system',text:'请根据以下知识库内容回答用户问题，无法确认时说明原因。\n{{#context#}}'}]
      llm.position.x+=320;answer.position.x+=320
    } else if(template==='docChat'||template==='webChat') {
      const file=template==='docChat'
      graph.nodes[0].data.variables=[{variable:file?'document':'url',label:file?'文档':'网址',type:file?'file':'text-input',required:true}]
      graph.nodes.splice(1,0,{id:file?'extract':'fetch',type:'custom',position:{x:400,y:280},data:file?
        {type:'document-extractor',title:'提取文本',variable_selector:['start','document'],is_array_file:false,parser:'anydoc'}:
        {type:'http-request',title:'抓取网页',method:'get',url:'{{#start.url#}}',authorization:{type:'no-auth',config:null},
          headers:'',params:'',body:{type:'none',data:[]},timeout:{max_connect_timeout:0,max_read_timeout:0,max_write_timeout:0}}})
      llm.data.title=file?'总结':'整理成摘要'
      llm.data.context={enabled:false,variable_selector:[]}
      llm.data.prompt_template=[{role:'system',text:file?
        '请把下面的文档整理成摘要：先给出三到五条要点，再给出不超过一百字的结论。保留关键数字与专有名词，不要编造原文没有的内容。\n\n文档内容：\n{{#extract.text#}}':
        '请把下面的网页内容整理成一份中文摘要：先用一句话说明页面主题，再列出三到五条要点。页面里没有的信息不要补充。\n\n网页内容：\n{{#fetch.body#}}'}]
      llm.position.x+=320;answer.position.x+=320
    } else if(template==='blankChat') graph.nodes.splice(1)
    graph.viewport.zoom=graph.nodes.length>3?0.7:1
    graph.edges=graph.nodes.slice(1).map((target,i)=>{
      const source=graph.nodes[i]
      return {...graph.edges[0],id:source.id+'-'+target.id,source:source.id,target:target.id,
        data:{sourceType:source.data.type,targetType:target.data.type}}
    })
    return doc
  }
  function edit(input){
    const row=input.id?draft(input.id):null
    const source=input.action==='restore'?db.prepare('SELECT doc FROM versions WHERE draft=? AND id=?').get(id.parse(input.id),id.parse(input.version_id))?.doc:input.source
    if(input.action==='restore'&&!source)fail('未找到本地版本')
    const document=source!==undefined?cleanDocument(readWorkflowDsl(z.string().min(1).max(200000).parse(source)).raw):row?.document
    if(!document)fail('请提供工作流 YAML 或草稿 ID')
    const compiled=expandCalls(structuredClone(document),key=>draft(key).document,row?[row.id]:[])
    const execution=platformWorkflowSource(workflowEngineSource(compiled),false)
    workflowGraph(execution,{},false,'save')
    const hash=workflowDocumentHash(document)
    if(input.action==='validate')return {valid:true,saveable:true,hash,nodes:compiled.workflow.graph.nodes.length,
      ...checkWorkflow(checker,compiled,execution,z.record(z.string(),z.json()).parse(input.inputs??{}))}
    if(!row||!source||row.hash!==input.hash)fail('请提供完整 source 并核对草稿 hash')
    if(hash===row.hash)return {id:row.id,hash,changed:false}
    const backup=randomUUID(),name=title.parse(document.app.name)
    db.exec('BEGIN IMMEDIATE')
    try{
      const saved=db.prepare('INSERT INTO versions SELECT ?,id,hash,doc,?,NULL FROM drafts WHERE id=? AND hash=?').run(backup,Date.now(),row.id,row.hash)
      if(!saved.changes)fail('草稿已被其他窗口修改，请重新读取')
      db.prepare('UPDATE drafts SET doc=?,name=?,updated=?,hash=? WHERE id=?').run(JSON.stringify(document),name,Date.now(),hash,row.id)
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    return {id:row.id,name,hash,changed:true,backup_version_id:backup}
  }
  return {
    recordBrowser:history.record,
    async operate(input, signal=grant.controller.signal, exec) {
      check()
      switch (input.action) {
        case 'nodes':
        case 'node_schema': return nodeHelp(input,draft)
        case 'workflow_guide': return {guide:readFileSync(new URL('./skills/zhishu-platform/references/workflows.md',import.meta.url),'utf8')}
        case 'collections': {
          const page = z.number().int().min(1).max(10000).default(1).parse(input.page)
          const result = await request('/knowledge/collections?page_size=50&page=' + page, 'GET', null, signal)
          return { page, total:result.total, items:result.items.map(({id,name,document_count}) => ({id,name,document_count})) }
        }
        case 'wiki': {
          const id = decimal.parse(input.collection_id)
          const page = z.number().int().min(1).max(10000).default(1).parse(input.page)
          const topic = z.string().max(80).default('').parse(input.topic)
          const params = new URLSearchParams({ topic, offset:String((page-1)*30) })
          const data = await request('/knowledge/collections/' + id + '/wiki?' + params, 'GET', null, signal)
          return { ...data, page, sources:data.sources?.map(({content, ...source}) => source) }
        }
        case 'hosted': {
          const result = await request('/workflow-apps','GET',null,signal)
          return result.items.map(({id,name,description,web_url,workflow_id,current_version_id,access,enabled,revision,version})=>({id,name,description,web_url,workflow_id,current_version_id,access,enabled,revision,number:version?.number}))
        }
        case 'search': return searchKnowledge({ query:input.query, source:'agent', scope:input.scope,
          dataset_ids:z.array(decimal).min(1).max(10).parse(input.collection_ids) }, request, 200000, signal)
        case 'workflows':
        case 'resources': return catalog(db,input)
        case 'read': return exportWorkflowDsl(draft(input.id).document)
        case 'template': return exportWorkflowDsl(templateDocument({name:input.name||'Chatbot',template:input.kind}))
        case 'models': return grant.catalog.map(({id,name,input,reasoning,reasoningAliases,maxTokens}) =>
          ({id,name,input,provider:'platform',reasoning,reasoningAliases,maxTokens}))
        case 'interface': {
          const child=draft(input.id)
          const {inputs,outputs}=childSchema(child.document)
          return {type:'workflow-call',title:child.name,workflow_id:child.id,outputs,
            inputs:inputs.map(field=>({...field,value_selector:field.name.startsWith('sys.')?field.name.split('.'):[]}))}
        }
        case 'create': {
          const doc = cleanDocument(readWorkflowDsl(z.string().min(1).max(200000).parse(input.source)).raw)
          const compiled=expandCalls(doc,key=>draft(key).document,[])
          workflowGraph(platformWorkflowSource(workflowEngineSource(compiled)), {}, false, 'save')
          const {id,name,hash} = create(doc)
          return {id,name,hash,state:'draft'}
        }
        default: return agentOperation(input,{ctx,signal:AbortSignal.any([signal,grant.controller.signal]),runs,request,edit,plan:preparePublication,
          invoke:(action,args,options)=>this.invoke({...args,action},signal,{...options,session:exec?.agent?.session})},exec)
      }
    },
    close() {
      for (const [key,run] of runs) {
        run.controller.abort()
        if(run.snapshot) {
          try{interrupted(key,run.snapshot())}catch{ /* The next launch can recover the checkpoint. */ }
        }
      }
      for (const skill of skills.values()) skill.dispose()
      trials.close()
      history.close()
      db.close()
    },
    async invoke(args, signal, options) {
      check()
      switch (args.action) {
        case 'browserStatus': return browser.bridge.status()
        case 'browserSetup': return browser.bridge.setup()
        case 'browserTrial': return trials.invoke(args,signal)
        case 'browserHistory': return history.list(args)
        case 'browserHistoryDetail': return history.detail(args.id)
        case 'browserHistoryDelete': return history.remove(args)
        case 'plugins': return db.prepare('SELECT id,name,doc FROM drafts WHERE id<>? ORDER BY updated DESC')
          .all(id.parse(args.id)).flatMap(({id,name,doc})=>{
            try{return [{id,name,...childSchema(JSON.parse(doc))}]}
            catch(error){return [{id,name,issue:error.message}]}
          })
        case 'list': {
          if(pendingCleanup)await pruneBindings()
          return {
            drafts: hosted.list().map(({app,...row})=>({ ...row, icon:appIcon(app) })),
            models: grant.catalog.map(({ id, name, input, maxTokens, reasoning, reasoningAliases }) =>
              ({ id, name, input, maxTokens, reasoning, reasoningAliases })),
            installed: db.prepare('SELECT id,info FROM installed').all().map(row =>
              ({...JSON.parse(row.info), local:row.id, issue:loadIssues.get(row.id)})),
          }
        }
        case 'resourceSummary': {
          const row=db.prepare('SELECT id,info FROM installed WHERE id=?').get(id.parse(args.id))
          return row&&{...JSON.parse(row.info),local:row.id,issue:loadIssues.get(row.id)}
        }
        case 'create': return create(templateDocument(args))
        case 'import': return create(cleanDocument(readWorkflowDsl(z.string().max(8000000).parse(args.source)).raw))
        case 'export': return exportWorkflowDsl(draft(args.id).document)
        case 'hostHistory': return hosted.history(args,signal)
        case 'hostRestore': return hosted.restore(args,signal)
        case 'copyDraft': {
          const row=draft(args.id)
          row.document.app.name=row.name.slice(0,115)+' · 副本'
          return create(row.document)
        }
        case 'open': return {...draft(args.id),hostedVersion:hosted.link(args.id)?.version}
        case 'save': {
          const doc = cleanDocument(args.document)
          const hash = workflowDocumentHash(doc)
          const key = id.parse(args.id)
          const content=JSON.stringify(doc)
          const result = db.prepare('UPDATE drafts SET doc=?,name=?,updated=?,hash=? WHERE id=? AND hash=?')
            .run(content, title.parse(doc.app.name), Date.now(), hash, key, z.string().parse(args.hash))
          if (!result.changes) throw new PlatformError(409, '草稿已被其他窗口修改，请重新加载')
          pendingCleanup=true
          return { hash }
        }
        case 'remove': {
          db.exec('BEGIN IMMEDIATE')
          try {
            const local = draft(args.id)
            if (local.hash !== args.hash) fail('草稿已变化，请重新加载')
            assertStopped(local.id)
            checkUnused(local.id)
            db.prepare('DELETE FROM restored_children WHERE parent=? OR local=?').run(local.id,local.id)
            db.prepare('DELETE FROM template_numbers WHERE draft=?').run(local.id)
            db.prepare('DELETE FROM hosted_links WHERE draft=?').run(local.id)
            db.prepare('DELETE FROM versions WHERE draft=?').run(local.id)
            db.prepare('DELETE FROM previews WHERE draft=?').run(local.id)
            db.prepare('DELETE FROM drafts WHERE id=?').run(local.id)
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
          await pruneBindings()
          return true
        }
        case 'versions': return db.prepare(`SELECT v.id,v.hash,v.created,v.url,p.version IS v.id AS current
          FROM versions v LEFT JOIN local_publications p ON p.draft=v.draft
          WHERE v.draft=? ORDER BY v.created DESC,v.rowid DESC`).all(id.parse(args.id)).map(row=>({...row,current:!!row.current}))
        case 'deleteVersion': {
          const key=id.parse(args.id),version=id.parse(args.version)
          db.exec('BEGIN IMMEDIATE')
          try{
            // Removing the current publication also removes the route back to older running chats.
            const current=db.prepare('SELECT version FROM local_publications WHERE draft=?').get(key)
            assertStopped(key,current?.version===version?null:version)
            const removed=db.prepare('DELETE FROM versions WHERE draft=? AND id=?').run(key,version)
            if(!removed.changes)fail('版本不存在')
            db.exec('COMMIT')
          }catch(error){db.exec('ROLLBACK');throw error}
          await pruneBindings()
          return true
        }
        case 'version': {
          const row=db.prepare('SELECT doc FROM versions WHERE draft=? AND id=?').get(id.parse(args.id),id.parse(args.version))
          if(!row) fail('版本不存在')
          return JSON.parse(row.doc)
        }
        case 'openLocal': {
          const app=openLocal(args.id,args.known)
          if (!args.known && app?.document.app.mode==='advanced-chat') {
            const latest=localChats(db,{id:app.id,limit:1}).items[0]
            if (latest?.state==='running') app.activeConversation=latest.id
          }
          return app
        }
        case 'openVersion': return publishedLocal(args)
        case 'publicationDependencies': return args.access === undefined
          ? marketPlan(id.parse(args.id)).preview : preparePublication(args).plan?.preview
        case 'publish': return publish(args)
        case 'saveMcpTimeout': {
          const key=id.parse(args.id)
          const timeout=mcpTimeout.multipleOf(1000).parse(args.timeoutMs)
          if(localStore.busy.has(key))fail('资源正在更新')
          const saved=db.prepare(`UPDATE installed SET info=json_set(info,'$.mcpTimeoutMs',?)
            WHERE id=? AND json_extract(info,'$.kind')='mcp' AND json_extract(info,'$.version')=?`)
            .run(timeout,key,z.string().parse(args.version))
          if(!saved.changes)fail('MCP 资源已更改，请重新打开')
          return timeout
        }
        case 'reviewTools': {
          const item=resource(id.parse(args.id))
          const lifetime=AbortSignal.any([signal??grant.controller.signal,grant.controller.signal])
          if(item.kind==='mcp')return discover(item,grant,request,lifetime)
          return [bindHttp(item,item.name,lifetime,0).definition]
        }
        case 'mcpTest': {
          const item=args.id?resource(id.parse(args.id)):{kind:'mcp',content:z.string().max(10000).parse(args.content)}
          if(item.kind!=='mcp')fail('请选择 MCP')
          if(args.id&&args.version!==undefined&&args.version!==item.resource.version)fail('资源已更改')
          if(args.headers){
            const values=headerValues(args.headers)
            item.readHeaders=async()=>values
          }
          const tools=await discover({...item,tested:true},grant,request,AbortSignal.any([signal??grant.controller.signal,grant.controller.signal]))
          if(args.id){
            const key=item.id
            const current=db.prepare('SELECT content,info FROM installed WHERE id=?').get(key)
            const info=current&&JSON.parse(current.info)
            if(current?.content!==item.content||info.version!==item.resource.version||info.headerRevision!==item.resource.headerRevision||localStore.busy.has(key))fail('资源已更改')
            info.localApproved=true
            info.toolCount=tools.length
            if(args.headers)await storeHeaders(key,item.content,args.headers,info)
            try{
              check()
              const saved=db.prepare("UPDATE installed SET info=?,extra=json_set(extra,'$.tools',json(?)) WHERE id=? AND content=? AND info=?")
                .run(JSON.stringify(info),JSON.stringify(tools),key,item.content,current.info)
              if(!saved.changes)fail('资源已更改，请重新测试')
            }catch(error){
              if(args.headers)await forgetHeaders(key,item.content,info)
              throw error
            }
            if(args.headers)await forgetHeaders(key,item.content,item.resource)
          }
          return tools
        }
        case 'skillImportPlan':
        case 'skillImport': {
          const {zip, ...plan}=await prepareSkillImport(ctx,args,signal ?? grant.controller.signal)
          check()
          if(args.action==='skillImportPlan')return plan
          if(plan.digest!==args.digest)fail('技能文件已变化，请重新核对文件清单')
          const local=await localStore.create({kind:'skill',slug:plan.slug,name:plan.name,
            description:plan.description,version:'1.0.0',zip})
          return {local}
        }
        case 'globalSkills': return globalSkills(ctx, args, signal ?? grant.controller.signal)
        case 'skillPreview': return skillPreview(ctx, skills, args, signal ?? grant.controller.signal)
        case 'resourceTools': {
          const row=db.prepare("SELECT json_extract(extra,'$.tools') AS tools FROM installed WHERE id=? AND json_extract(info,'$.kind')='mcp'").get(id.parse(args.id))
          return row?.tools?JSON.parse(row.tools):null
        }
        case 'resourceSource': {
          const row=db.prepare(`SELECT CASE WHEN json_extract(info,'$.kind')='tool' THEN coalesce(json_extract(extra,'$.schema'),content)
            ELSE content END AS source FROM installed WHERE id=?`).get(id.parse(args.id))
          return row?.source??resource(args.id).content
        }
        case 'resourceHistory': return localStore.history(id.parse(args.id))
        case 'resourceRestore': return localStore.restore(id.parse(args.id),args.version)
        case 'deleteResourceVersion': return removeResource(id.parse(args.id),z.string().min(1).parse(args.version))
        case 'withdrawResource': return localStore.withdraw(id.parse(args.id))
        case 'localCreate': return localStore.create(args)
        case 'skillInfo': return localStore.inspect(args.zip)
        case 'submitResource': {
          const key=id.parse(args.id)
          return resource(key).kind==='workflow' ? marketPlan(key).execute(args.confirmation) : localStore.submit(key)
        }
        case 'reviewStatus': return localStore.submit(id.parse(args.id),true)
        case 'localReferences': {
          if(!args.knowledge)return localReferences(id.parse(args.id))
          const key=decimal.parse(args.id)
          const remote=await request('/knowledge/collections/'+key+'/references','GET',null,signal)
          return [...localReferences(key,true),...remote.items]
        }
        case 'cloudUpload': {
          const key=id.parse(args.id)
          if(resource(key).kind==='workflow')fail('请从工作流草稿上传')
          return localStore.submit(key,false,undefined,true)
        }
        case 'cloudList': {
          const kind=z.enum(['skill','mcp','tool','prompt','workflow']).parse(args.kind)
          const query=new URLSearchParams({mine:'true',owner_id:String(grant.user.id),kind,
            page:String(z.number().int().positive().parse(args.page)),q:z.string().max(120).parse(args.query)})
          const result=await request('/resources?'+query,'GET',null,signal)
          const items=result.items.filter(row=>String(row.owner_id)===String(grant.user.id))
          const states=JSON.stringify(Object.fromEntries(items.map(row=>[row.id,row.state])))
          for(const table of ['installed','resource_versions']){
            db.prepare(`UPDATE ${table} SET info=json_set(info,'$.state',s.value)
              FROM json_each(?) AS s WHERE s.key=json_extract(info,'$.id')
              AND json_extract(info,'$.own')=1 AND json_extract(info,'$.state') IS NOT s.value`).run(states)
          }
          return {...result,items}
        }
        case 'cloudRestore': return install(decimal.parse(args.id),true)
        case 'cloudReferences': return request('/resources/'+decimal.parse(args.id)+'/references','GET',null,signal)
        case 'cloudSharePlan': return request('/resources/'+decimal.parse(args.id)+'/share-plan','GET',null,signal)
        case 'cloudChange': {
          const vid=decimal.parse(args.id)
          const revision=z.number().int().positive().parse(args.revision)
          const op=z.enum(['unshare','submit','delete']).parse(args.operation)
          const path='/resources/'+vid
          if(op==='delete'){
            await request(path+'?revision='+revision,'DELETE')
            syncVersion(vid,'deleted')
          }else{
            const reply=await request(path+'/'+op,'POST',{revision})
            syncVersion(vid,op==='unshare'?'withdrawn':reply.state)
            if(op==='submit')return reply.state
          }
          return true
        }
        case 'hostChange': {
          const path='/workflow-apps/'+id.parse(args.id)
          const revision=z.number().int().positive().parse(args.revision)
          const operation=z.enum(['enable','pause','remove','owner','signed-in']).parse(args.operation)
          if(operation==='remove')return request(path,'DELETE',{revision})
          if(['owner','signed-in'].includes(operation))return request(path+'/access','PUT',{revision,access:operation})
          return request(path+'/availability','POST',{revision,enabled:operation==='enable'})
        }
        case 'install': return install(args.id)
        case 'resource': return db.prepare('SELECT content FROM installed WHERE id=?').get(id.parse(args.id))?.content??resource(args.id).content
        case 'uninstall': return removeResource(id.parse(args.id))
        case 'localChats': return localChats(db,args)
        case 'localTurns': return localTurns(db,args)
        case 'liveLogs': {
          const key=id.parse(args.id)
          const items=[...runs.values()].filter(run=>run.draft===key && run.summary).map(run=>run.summary())
          for(const row of db.prepare(`SELECT id,body FROM previews WHERE draft=? AND json_extract(body,'$.state')='running'`).all(key)){
            if(runs.has(row.id))continue
            const {steps,inputs,ownerPid,...summary}=JSON.parse(row.body)
            items.push({...summary,question:inputs['sys.query']})
          }
          return {items}
        }
        case 'logs': {
          const page=previewPage(db,args)
          for(const item of page.items??page) {
            const active=runs.get(item.id)
            if(active?.summary)Object.assign(item,active.summary())
            if(active?.fallback)Object.assign(item,{state:active.fallback.state,finished_at:active.fallback.finished_at})
          }
          return page
        }
        case 'artifact':
        case 'revealArtifact': return previewArtifact(db,location,args,signal)
        case 'deletePreview': {
          if(runs.get(args.run)?.snapshot)fail('请先停止运行再删除记录')
          const removed=db.prepare("DELETE FROM previews WHERE draft=? AND id=? AND json_extract(body,'$.state') IS NOT 'running'")
            .run(id.parse(args.id),id.parse(args.run))
          if(!removed.changes&&db.prepare('SELECT 1 FROM previews WHERE draft=? AND id=?').get(args.id,args.run))
            fail('请先停止运行再删除记录')
          return !!removed.changes
        }
        case 'trace': {
          const active=runs.get(args.run)
          if(active?.draft===args.id && active?.snapshot)return active.snapshot()
          if(active?.draft===args.id && active?.fallback)return active.fallback
          const row=db.prepare('SELECT body FROM previews WHERE draft=? AND id=?').get(id.parse(args.id),id.parse(args.run))
          if(!row)fail('运行日志已过期')
          return readLive(db,JSON.parse(row.body))
        }
        case 'runVersion':
        case 'debug': {
          const local = args.action==='runVersion' ? publishedLocal(args) : draft(args.id)
          if (!local.version && local.hash !== args.hash) fail('草稿已变化，请重新加载')
          if (local.version && (args.node || args.pool)) fail('本地版本仅支持完整运行')
          local.document=executable(local)
          // Only published chats can reattach to this run in the desktop conversation list.
          const headless=options?.headless&&!(local.version&&local.document.app.mode==='advanced-chat')
          if(headless){
            const graph=local.document.workflow.graph
            const selected=args.node?{nodes:graph.nodes.filter(n=>n.id===args.node)}:graph
            if(needsLocalReview(selected))fail('INTERACTION_REQUIRED：此流程包含人工审核，请从画布预览，或使用已发布的本地对话版本启动')
          }
          return debugGraph(local, args, grant, request, runs, resource,
            (key,source,node)=>attachSkills(key,source,resource,{node}), record, {
              ...options, headless, browser:{...browser,record:history.record}, workspace:signal=>workspace(local.id,args.sessionId,options?.session,signal),
              progress, registerRun(conversation,save,{chat,variables,turns}){
                db.exec('BEGIN IMMEDIATE')
                try{
                  check()
                  if(local.version && openLocal(local.id,local.version)?.version!==local.version)fail('本地发布已更新，请使用当前发布版本')
                  const prior={history:[],variables:[]}
                  if(chat && args.conversation){
                    // Serialize continuation with registration so an overlapping run cannot commit stale state.
                    const scope=`draft=? AND json_extract(body,'$.conversation_id')=? AND json_extract(body,'$.local')=?
                      AND json_extract(body,'$.node') IS NULL`
                    const keys=[local.id,conversation,Number(!!local.version)]
                    if(db.prepare(`SELECT 1 FROM previews WHERE ${scope} AND json_extract(body,'$.state')='running' LIMIT 1`)
                      .get(...keys))fail('本对话正在运行，请从对话历史打开当前进度')
                    if(variables){
                      const row=db.prepare(`SELECT json_extract(body,'$.conversationValues') AS saved FROM previews
                        WHERE ${scope} AND json_extract(body,'$.state')='succeeded'
                        AND json_type(body,'$.conversationValues')='array' ORDER BY started DESC,rowid DESC LIMIT 1`).get(...keys)
                      if(row)prior.variables=JSON.parse(row.saved)
                    }
                    if(local.version && turns)prior.history=localTurns(db,args,turns)
                  }
                  if(!save().changes)fail('工作流已删除，请刷新')
                  db.exec('COMMIT')
                  return prior
                }catch(error){db.exec('ROLLBACK');throw error}
              },
              localSkill(key) {
                const row=resource(key)
                if(row.kind!=='skill')fail('请选择技能资源')
                const files=skills.get(key)??unpackSkill(location,row.resource,row.content)
                if(!skills.has(key))skills.set(key,files)
                return {...row,skillPath:files.path}
              },
            })
        }
        case 'toolCall': {
          const run=id.parse(args.run), index=z.int().nonnegative().parse(args.index)
          const draft=id.optional().parse(args.id)??null, active=runs.get(run)
          const live=(!draft||active?.draft===draft) && active?.toolCalls[index]
          if(live) return toolDetail(live)
          // Fixed nodes store calls on the attempt; Agents store them on individual rounds.
          const row=db.prepare(`SELECT c.value AS item FROM previews p
            CROSS JOIN json_each(p.body,'$.steps') s
            CROSS JOIN json_each(s.value,'$.attempts') a
            LEFT JOIN json_each(a.value,'$.rounds') r ON true
            CROSS JOIN json_each(coalesce(r.value,a.value),'$.calls') c
            WHERE p.id=? AND (? IS NULL OR p.draft=?) AND json_extract(c.value,'$.callIndex')=?
              AND json_extract(c.value,'$.arguments') IS NOT NULL LIMIT 1`).get(run,draft,draft,index)
          if(row)return toolDetail(JSON.parse(row.item))
          return fail('找不到工具调用记录')
        }
        case 'savedStep': return savedStep(db,args)
        case 'stream': {
          const key=id.parse(args.run)
          const run = runs.get(key)
          if (!run) {
            const saved=db.prepare("SELECT body FROM previews WHERE id=?").get(key)
            if(!saved)throw new PlatformError(404,'运行记录已过期')
            const log=JSON.parse(saved.body)
            if(log.state==='running')throw new PlatformError(409,'任务正在另一个 Harness 实例中运行，请在原窗口审核或停止')
            return new Response('data: '+JSON.stringify(replayRun(log))+'\n\n',
              {headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}})
          }
          let offset = 0, unsubscribe, reviewRevision
          const encoder = new TextEncoder()
          return new Response(new ReadableStream({
            start(controller) {
              const close = () => { unsubscribe(); controller.close() }
              const send = (delta,agentRounds) => {
                const events = run.events.slice(offset)
                offset += events.length
                if (delta) events.push({name:'AnswerChunk',data:{text:delta},time:Date.now()})
                const approvals = !run.approvals.size ? [] : reviewRevision===run.reviewRevision
                  ?undefined:[...run.approvals.values()].map(item=>item.view)
                reviewRevision=run.reviewRevision
                controller.enqueue(encoder.encode('data: '+JSON.stringify({...run.result,events,approvals,agentRounds})+'\n\n'))
                if (run.result.state !== 'running') close()
              }
              const keepAlive=setInterval(send,20000)
              unsubscribe = () => { clearInterval(keepAlive); run.listeners.delete(send); signal.removeEventListener('abort',close) }
              signal.addEventListener('abort',close,{once:true})
              run.listeners.add(send)
              send(run.answer,[...run.agentRounds.values()])
            },
            cancel() { unsubscribe() },
          }),{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}})
        }
        case 'decide': {
          const pending = runs.get(id.parse(args.run))?.approvals.get(id.parse(args.approval))
          if (!pending) throw new PlatformError(409, '审核已处理或失效')
          pending.decide(args.decisions)
          return true
        }
        case 'stop': {
          const active=runs.get(id.parse(args.run))
          if(!active && db.prepare("SELECT id FROM previews WHERE id=? AND json_extract(body,'$.state')='running'").get(args.run))
            fail('任务正在另一个 Harness 实例中运行，请在原窗口停止')
          active?.controller.abort()
          return true
        }
        default: fail('操作不存在')
      }
    },
  }
}

export function mountStudio(ctx, capture, expire) {
  const browser = mountBrowser(ctx,capture)
  ctx.effect(() => ctx.tools.register({
    name: 'zhishu_platform',
    description: 'Use the zhishu-platform skill to manage workflows, runs, resources and knowledge. Discover nodes via nodes, node_schema and workflow_guide. publish_plan only previews. When the user requests local publication, use publish with access=local and the latest draft hash; no approval dialog is needed. Cloud publication, sharing and deletion require confirmation. Never decide a workflow review for the user.',
    parameters,
    output:{ schema:{type:'string'}, render:(_, text) => [{type:'text',text}] },
    async execute(input, exec) {
      const grant = await capture()
      if (!grant?.studio) fail('请先在智枢的「平台账号」登录')
      const data = await grant.studio.operate(z.object({action:z.string()}).loose().parse(input), exec.signal, exec)
      grant.controller.signal.throwIfAborted()
      const text = toolResult(data,input)
      if (text.length > 200000) fail('内容过长，请在智枢面板中查看')
      return text
    },
  }))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/zhishu/studio', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 415 })
      const grant = await capture()
      if (!grant?.studio) return new Response(null, { status: 401 })
      try {
        const result = await grant.studio.invoke(await request.json(), request.signal)
        grant.controller.signal.throwIfAborted()
        if (result instanceof Response) return result
        return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
      } catch (error) {
        const message = error instanceof z.ZodError ? error.issues[0]?.message : error.message
        return Response.json({ message: String(message).slice(0, 350) }, { status: error instanceof PlatformError ? error.status : 422 })
      }
    },
  }))
  return { open: grant => openStudio(ctx, grant, expire, browser) }
}
