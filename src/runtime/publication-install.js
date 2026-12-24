/** Resolve a portable workflow's pinned market versions before creating a draft. */
import {randomUUID} from 'node:crypto'
import {parse} from 'yaml'
import {z} from 'zod'
import {PlatformError} from './errors.ts'
import {publicationNodes,remapSharedWorkflow} from './workflow-publication.ts'
import {putResource} from './studio-db.js'

const version=z.number().int().positive().safe()
const dependencies=z.object({
  workflow_id:z.uuid(),
  resources:z.array(z.object({id:z.uuid(),kind:z.enum(['tool','mcp','prompt','workflow']),
    source_version_id:version,source_sha256:z.string().regex(/^[a-f0-9]{64}$/),content:z.string()})).max(100),
  skills:z.array(z.object({key:z.uuid(),source_version_id:version})).max(100),
})

/** Linked installs never replace a user's active version or register a global skill. */
export async function installDependencies(source, db, pull, ids=new Map()) {
  const manifest=parse(source,{maxAliasCount:0}).dsh?.dependencies
  if (!manifest) return {source,rows:[],existing:[]}
  const {resources,skills}=dependencies.parse(manifest)
  const refs=[...resources,...skills.map(s=>({...s,id:s.key,kind:'skill'}))]
  const rows=[], existing=[], versions=new Map()
  for (const item of refs) {
    const version=String(item.source_version_id)
    const family='dependency:'+version
    let resource=versions.get(version)
    if (!resource) {
      const saved=db.prepare('SELECT id,info FROM installed WHERE family=?').get(family)
      if(saved){
        resource={id:saved.id,info:JSON.parse(saved.info)}
        existing.push({id:saved.id,family})
      }
    }
    if (!resource) {
      const {info,content}=await pull(version)
      resource={id:randomUUID(),family,info:{...info,workflowOnly:true},content:item.kind==='workflow'?item.content:content}
      rows.push(resource)
    }
    versions.set(version,resource)
    const {info}=resource
    if (info.kind!==item.kind || (item.source_sha256 && item.source_sha256!==info.sha256)
        || (ids.has(item.id)&&ids.get(item.id)!==resource.id)) {
      throw new PlatformError(422,'工作流依赖版本不匹配，请重新拉取模板')
    }
    ids.set(item.id,resource.id)
  }
  for (const row of rows) {
    if (row.info.kind==='workflow') row.content=remapSharedWorkflow(row.content,ids)
  }
  return {source:remapSharedWorkflow(source,ids),rows,ids,existing}
}

/** Validate reused bindings again under the install transaction after asynchronous pulls. */
export function installBindings(db,{existing,rows}){
  const same=db.prepare('SELECT 1 FROM installed WHERE id=? AND family=?')
  for(const row of existing)if(!same.get(row.id,row.family))
    throw new PlatformError(409,'工作流依赖已变化，请重新拉取模板')
  for(const row of rows)putResource(db,row.id,row.family,row.info,row.content)
}

export function* resourceIds(doc){
  for(const {data} of publicationNodes(doc.workflow.graph)){
    yield data.workflow_id
    yield data.review?.resource_id
    yield* Object.values(data.resources??{}).flat()
    yield* data.prompt_sources??[]
  }
}

/** Retain the closure of each editable or restorable graph, not unused IDs in the import manifest. */
export function detachUnusedBindings(db){
  const linked=new Map(db.prepare(`SELECT id,info,CASE WHEN json_extract(info,'$.kind') IN ('workflow','mcp')
    THEN content END AS content FROM installed WHERE family GLOB 'dependency:*'`).all().map(row=>[row.id,row]))
  if(!linked.size)return []
  const visit=doc=>{
    for(const key of resourceIds(doc)){
      const row=linked.get(key)
      if(!row)continue
      linked.delete(key)
      if(JSON.parse(row.info).kind==='workflow')visit(parse(row.content,{maxAliasCount:0}))
    }
  }
  for(const {doc} of db.prepare('SELECT doc FROM drafts UNION ALL SELECT doc FROM versions').iterate()){
    visit(JSON.parse(doc))
    if(!linked.size)return []
  }
  for(const {content} of db.prepare(`SELECT content FROM installed WHERE family NOT GLOB 'dependency:*'
    AND json_extract(info,'$.kind')='workflow' UNION ALL SELECT content FROM resource_versions
    WHERE json_extract(info,'$.kind')='workflow'`).iterate()){
    visit(parse(content,{maxAliasCount:0}))
    if(!linked.size)return []
  }
  const remove=db.prepare('DELETE FROM installed WHERE id=?')
  for(const key of linked.keys())remove.run(key)
  return [...linked.values()]
}
