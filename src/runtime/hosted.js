/** Recover the author's graph while keeping deployed versions immutable. */
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {putResource} from './studio-db.js'
import {PlatformError} from './errors.ts'
import {exportWorkflowDsl,readWorkflowDsl,workflowDocumentHash} from './workflow-dsl.ts'
import {publicationNodes,remapSharedWorkflow,sharedWorkflowSource} from './workflow-publication.ts'
import {installDependencies} from './publication-install.js'

const id=z.uuid()
const conflict=message=>{throw new PlatformError(409,message)}

// Capture before expanding workflow-call nodes. Never include a pulled template's old manifest.
export function editorSources(local,draft,db){
  const sources={}
  function visit(row){
    if(Object.hasOwn(sources,row.id))return
    const doc=structuredClone(row.document)
    if(doc.dsh)delete doc.dsh.dependencies
    sources[row.id]=exportWorkflowDsl(doc)
    for(const {data} of publicationNodes(doc.workflow.graph)){
      if(data.type==='workflow-call'&&data.workflow_id)visit(draft(data.workflow_id))
      if(data.type==='dsh-agent')for(const key of data.resources.workflow){
        if(db.prepare('SELECT 1 FROM drafts WHERE id=?').get(key))visit(draft(key))
      }
    }
  }
  visit(local)
  return sources
}

// Panning, zooming and rearranging the canvas change the saved document, not the hosted application.
function contentHash(doc){
  const {nodes,edges}=doc.workflow.graph
  const graph={
    nodes:nodes.map(({id,parentId,data})=>({id,parentId,data})),
    edges:edges.map(({source,target,sourceHandle,targetHandle})=>({source,target,sourceHandle,targetHandle})),
  }
  return workflowDocumentHash({app:doc.app,workflow:{...doc.workflow,graph}})
}

export function hostedWorkflows({db,request,pull,cleanDocument,create,draft}){
  const legacy=db.prepare(`SELECT h.draft,h.hash,CASE WHEN d.hash=h.hash THEN d.doc ELSE
    (SELECT doc FROM versions WHERE draft=h.draft AND hash=h.hash LIMIT 1) END AS doc
    FROM hosted_links h JOIN drafts d ON d.id=h.draft WHERE h.content_hash IS NULL AND h.hash IS NOT NULL`)
  const backfill=db.prepare('UPDATE hosted_links SET content_hash=? WHERE draft=? AND hash=? AND content_hash IS NULL')
  for(const row of legacy.all())if(row.doc)backfill.run(contentHash(JSON.parse(row.doc)),row.draft,row.hash)
  const drafts=db.prepare(`SELECT d.id,d.name,d.updated,d.hash,h.hash AS hostedHash,h.version AS hostedVersion,
    json_extract(d.doc,'$.app') AS app,h.content_hash,
    CASE WHEN d.hash<>h.hash AND h.content_hash IS NOT NULL THEN d.doc END AS compare
    FROM drafts d LEFT JOIN hosted_links h ON h.draft=d.id ORDER BY d.updated DESC`)
  function list(){
    return drafts.all().map(({app,content_hash,compare,...row})=>({
      ...row,app:JSON.parse(app),changedSinceHosting:!!compare && contentHash(JSON.parse(compare))!==content_hash,
    }))
  }
  const current=key=>db.prepare('SELECT hash FROM drafts WHERE id=?').get(key)?.hash
  const link=key=>db.prepare('SELECT * FROM hosted_links WHERE draft=?').get(key)
  function bind(key,app,version,local){
    db.prepare('INSERT OR REPLACE INTO hosted_links(draft,app,version,hash,content_hash) VALUES(?,?,?,?,?)')
      .run(key,id.parse(app),id.parse(version),local?.hash??null,local?contentHash(local.document):null)
  }
  const path=args=>'/workflow-apps/'+id.parse(args.app)+'/versions'
  async function history(args,signal){
    return request(path(args)+(args.before?'?before='+z.number().int().positive().parse(args.before):''),'GET',null,signal)
  }
  async function restore(args,signal){
    const key=id.parse(args.workflow), mode=z.enum(['edit','pull','copy']).parse(args.mode)
    const prior=current(key)
    if(mode==='edit'&&prior)return draft(key)
    if(mode==='pull'&&prior!==args.hash)conflict('草稿已变化，请刷新后确认')
    const version=id.parse(args.version)
    const remote=await request(path(args)+'/'+version,'GET',null,signal)
    if(remote.id!==version||remote.workflow_id!==key||remote.current_version_id!==args.current)
      conflict('线上版本已变化，请刷新工作流列表')
    const snapshot=remote.snapshot
    const children=new Map(), ids=new Map()
    const root=mode==='copy'?randomUUID():key
    const sources=snapshot.editor_sources??{}
    const addChild=(old,source)=>{
      if(old===snapshot.workflow_id||children.has(old))return
      children.set(id.parse(old),source)
    }
    for(const [key,source] of Object.entries(sources))addChild(key,source)
    for(const row of snapshot.resources)if(row.studio)addChild(row.id,row.content)
    const source=sharedWorkflowSource({...snapshot,source:sources[snapshot.workflow_id]??snapshot.source,
      resources:snapshot.resources.filter(row=>!row.studio),skills:snapshot.skills??[]})
    const dependencies=await installDependencies(source,db,v=>pull(v,true),ids)
    function read(source,name){
      const doc=readWorkflowDsl(source).raw
      if(doc.dsh)delete doc.dsh.dependencies
      doc.app.name=(doc.app.name||name).slice(0,120)
      return cleanDocument(doc)
    }
    // JSON object ordering is unrelated to dependency order. Resolve leaves before
    // hashing their parents so a reused child never leaves a temporary ID behind.
    const childDocs=new Map()
    const links=[]
    const visiting=new Set()
    const reuse=db.prepare('SELECT d.id FROM drafts d JOIN restored_children c ON d.id=c.local WHERE c.parent=? AND c.original=? AND d.hash=?')
    function resolveChild(old) {
      if(ids.has(old))return
      if(visiting.has(old)||old===snapshot.workflow_id)conflict('托管版本包含循环引用')
      const source=children.get(old)
      if(!source)conflict('托管版本缺少被引用的子工作流')
      visiting.add(old)
      for(const {data} of publicationNodes(readWorkflowDsl(source).raw.workflow.graph)){
        if(data.type==='workflow-call'&&data.workflow_id)resolveChild(data.workflow_id)
        if(data.type==='dsh-agent')for(const key of data.resources.workflow)resolveChild(key)
      }
      visiting.delete(old)
      const restored=read(remapSharedWorkflow(source,ids),'Chatbot')
      const hash=workflowDocumentHash(restored)
      const existing=reuse.get(root,old,hash)
      if(existing)ids.set(old,existing.id)
      else {
        const child=randomUUID()
        ids.set(old,child)
        childDocs.set(child,restored)
        links.push([root,old,child])
      }
    }
    for(const old of children.keys())resolveChild(old)
    const doc=read(remapSharedWorkflow(sources[snapshot.workflow_id]??snapshot.source,ids),args.name||'Chatbot')
    if(mode==='copy')doc.app.name=doc.app.name.slice(0,115)+' · 副本'
    signal?.throwIfAborted()
    db.exec('BEGIN IMMEDIATE')
    try{
      if(mode!=='copy'&&prior!==current(key))conflict('本地草稿已变化，请重新拉取')
      for(const row of dependencies.rows)
        putResource(db,row.id,row.family,row.info,row.content)
      for(const [child,body] of childDocs)create(body,child)
      for(const link of links)db.prepare('INSERT OR REPLACE INTO restored_children VALUES(?,?,?)').run(...link)
      if(mode==='copy'||!prior)create(doc,root)
      else if(prior!==workflowDocumentHash(doc)){
        db.prepare('INSERT INTO versions SELECT ?,id,hash,doc,?,NULL FROM drafts WHERE id=?').run(randomUUID(),Date.now(),key)
        db.prepare('UPDATE drafts SET name=?,hash=?,doc=?,updated=? WHERE id=?')
          .run(doc.app.name,workflowDocumentHash(doc),JSON.stringify(doc),Date.now(),key)
      }
      const selected=draft(root)
      if(mode!=='copy'){
        bind(key,args.app,args.current,version===args.current?selected:null)
        db.prepare(`INSERT INTO template_numbers(draft,next_patch) VALUES(?,?)
          ON CONFLICT(draft) DO UPDATE SET next_patch=max(next_patch,excluded.next_patch)`)
          .run(key,z.number().int().nonnegative().default(0).parse(remote.next_patch))
      }
      db.exec('COMMIT')
      if(mode!=='copy')selected.hostedVersion=args.current
      return selected
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  return {history,restore,link,bind,list}
}
