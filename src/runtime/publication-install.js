/** Resolve a portable workflow's pinned market versions before creating a draft. */
import {randomUUID} from 'node:crypto'
import {parse} from 'yaml'
import {z} from 'zod'
import {PlatformError} from './errors.ts'
import {remapSharedWorkflow} from './workflow-publication.ts'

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
  if (!manifest) return {source,rows:[]}
  const {resources,skills}=dependencies.parse(manifest)
  const refs=[...resources,...skills.map(s=>({...s,id:s.key,kind:'skill'}))]
  const rows=[], versions=new Map()
  for (const item of refs) {
    const version=String(item.source_version_id)
    const family='dependency:'+version
    const previous=versions.get(version) ?? db.prepare('SELECT id,info FROM installed WHERE family=?').get(family)
    const existing=previous && JSON.parse(previous.info)
    if (!existing) {
      const {info,content}=await pull(version)
      const row={id:randomUUID(),family,info:JSON.stringify({...info,workflowOnly:true}),content:item.kind==='workflow'?item.content:content}
      rows.push(row)
      versions.set(version,row)
    }
    const resource=previous??versions.get(version)
    const info=existing??JSON.parse(resource.info)
    if (info.kind!==item.kind || (item.source_sha256 && item.source_sha256!==info.sha256)
        || (ids.has(item.id)&&ids.get(item.id)!==resource.id)) {
      throw new PlatformError(422,'工作流依赖版本不匹配，请重新拉取模板')
    }
    ids.set(item.id,resource.id)
  }
  for (const row of rows) {
    if (JSON.parse(row.info).kind==='workflow') row.content=remapSharedWorkflow(row.content,ids)
  }
  return {source:remapSharedWorkflow(source,ids),rows,ids}
}
