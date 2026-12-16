/** Recover the author's graph while keeping deployed versions immutable. */
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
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

export function hostedWorkflows({db,request,pull,cleanDocument,create,draft}){
  db.exec('CREATE TABLE IF NOT EXISTS hosted_links (draft TEXT PRIMARY KEY, app TEXT, version TEXT, hash TEXT)')
  db.exec('CREATE TABLE IF NOT EXISTS template_numbers (draft TEXT PRIMARY KEY, next_patch INTEGER)')
  db.exec('CREATE TABLE IF NOT EXISTS restored_children (parent TEXT, original TEXT, local TEXT, PRIMARY KEY(parent,original))')
  const current=key=>db.prepare('SELECT hash FROM drafts WHERE id=?').get(key)?.hash
  const link=key=>db.prepare('SELECT * FROM hosted_links WHERE draft=?').get(key)
  function bind(key,app,version,hash){
    db.prepare('INSERT OR REPLACE INTO hosted_links VALUES(?,?,?,?)').run(key,id.parse(app),id.parse(version),hash)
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
      const local=randomUUID()
      ids.set(id.parse(old),local)
      children.set(local,source)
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
    // Reuse identical drafts from the same hosted version on repeat pulls.
    const childDocs=new Map()
    const links=[]
    for(const [old,child] of [...ids].reverse()){
      if(!children.has(child))continue
      const restored=read(remapSharedWorkflow(children.get(child),ids),'Chatbot')
      const hash=workflowDocumentHash(restored)
      const existing=db.prepare('SELECT d.id FROM drafts d JOIN restored_children c ON d.id=c.local WHERE c.parent=? AND c.original=? AND d.hash=?').get(root,old,hash)
      if(existing)ids.set(old,existing.id)
      else {
        childDocs.set(child,restored)
        links.push([root,old,child])
      }
    }
    const doc=read(remapSharedWorkflow(sources[snapshot.workflow_id]??snapshot.source,ids),args.name||'Chatbot')
    if(mode==='copy')doc.app.name=doc.app.name.slice(0,115)+' · 副本'
    signal?.throwIfAborted()
    db.exec('BEGIN IMMEDIATE')
    try{
      if(mode!=='copy'&&prior!==current(key))conflict('本地草稿已变化，请重新拉取')
      for(const row of dependencies.rows)
        db.prepare('INSERT INTO installed VALUES(?,?,?,?)').run(row.id,row.family,row.info,row.content)
      for(const [child,body] of childDocs)create(body,child)
      for(const link of links)db.prepare('INSERT OR REPLACE INTO restored_children VALUES(?,?,?)').run(...link)
      if(mode!=='copy'&&prior){
        db.prepare('INSERT INTO versions SELECT ?,id,hash,doc,?,NULL FROM drafts WHERE id=?').run(randomUUID(),Date.now(),key)
        db.prepare('UPDATE drafts SET name=?,hash=?,doc=?,updated=? WHERE id=?')
          .run(doc.app.name,workflowDocumentHash(doc),JSON.stringify(doc),Date.now(),key)
      }else create(doc,root)
      const selected=draft(root)
      if(mode!=='copy'){
        bind(key,args.app,args.current,version===args.current?selected.hash:null)
        db.prepare('INSERT OR REPLACE INTO template_numbers VALUES(?,?)').run(key,z.number().int().nonnegative().default(0).parse(remote.next_patch))
      }
      db.exec('COMMIT')
      if(mode!=='copy')selected.hostedVersion=args.current
      return selected
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  return {history,restore,link,bind}
}
