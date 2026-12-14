import {z} from 'zod'
import {unzipSync} from 'fflate'
import {parseDocument} from 'yaml'
import {randomUUID} from 'node:crypto'
import {bindHttp} from './http.js'
import {resolveMcp} from './mcp.js'
import {PlatformError} from './errors.ts'

function fail(message){throw new PlatformError(422,message)}
const meta=z.object({kind:z.enum(['skill','mcp','tool','prompt','workflow']),slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  name:z.string().trim().min(1).max(120),description:z.string().max(2000),version:z.string().regex(/^\d+\.\d+\.\d+$/)})

function manifest(zip) {
  const bytes=Buffer.from(z.string().max(2800000).base64().parse(zip),'base64')
  let found=false
  const files=unzipSync(bytes,{filter:entry=>{
    if(!/(^|\/)SKILL\.md$/i.test(entry.name))return false
    if(found || entry.originalSize>500000) fail('技能包应包含一份不超过 500 KB 的 SKILL.md')
    found=true
    return true
  }})
  if(!found)fail('ZIP 中没有 SKILL.md')
  const content=new TextDecoder('utf-8',{fatal:true}).decode(Object.values(files)[0]).replaceAll('\r\n','\n')
  const header=content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if(!header)fail('SKILL.md 缺少名称和描述')
  const parsed=parseDocument(header[1]).toJS({maxAliasCount:0})
  return {content,slug:z.string().min(1).parse(parsed?.name),description:z.string().trim().min(1).max(2000).parse(parsed?.description)}
}

export function localResources({db,grant,request,resource,bindSkill,workflow}) {
  const busy=new Set()
  return {
    busy,
    inspect(zip) {
      const {slug,description}=manifest(zip)
      return {slug,description}
    },
    async create(args){
      const info=meta.parse(args)
      const family='local:'+info.slug
      if(db.prepare('SELECT id FROM installed WHERE family=?').get(family))fail('本地已有同名标识')
      const key=randomUUID()
      info.own=true
      info.state='local'
      let content
      if(info.kind==='skill'){
        const skill=manifest(args.zip)
        if(skill.slug!==info.slug)fail('技能标识需与 SKILL.md 中的 name 一致')
        content=skill.content
        info.zip=args.zip
        bindSkill(key,info,content)
      }else if(info.kind==='workflow'){
        info.draftId=args.draftId
        content=workflow(args.draftId)
      }else{
        content=z.string().trim().min(1).max(2000000).parse(args.content)
        const item={kind:info.kind,content}
        if(info.kind==='tool')bindHttp(item,info.slug,grant.controller.signal,200000)
        if(info.kind==='mcp')await resolveMcp(item,grant,request,grant.controller.signal)
      }
      grant.controller.signal.throwIfAborted()
      db.prepare('INSERT INTO installed VALUES(?,?,?,?)').run(key,family,JSON.stringify(info),content)
      return key
    },
    async submit(key,inspectOnly=false){
      const row=resource(key), info=row.resource
      if(!info?.own || busy.has(key))fail('资源不可重复提交')
      if(inspectOnly && !info.id)fail('尚未提交过此资源')
      busy.add(key)
      const save=()=>db.prepare('UPDATE installed SET info=? WHERE id=?').run(JSON.stringify(info),key)
      try{
        const {kind,name,slug,description,version}=info
        const result=info.id?await request('/resources/'+info.id,'GET'):await request('/resources','POST',
          {kind,name,slug,description,version,...(kind==='skill'?{zip_base64:info.zip}:{content:row.content})})
        info.id=z.string().regex(/^\d+$/).parse(String(result.id))
        info.state=result.state
        info.revision=result.revision
        info.sha256=result.sha256
        info.resource_id=result.resource_id
        save()
        if(!inspectOnly && ['ready','withdrawn','rejected'].includes(info.state)){
          await request('/resources/'+info.id+'/submit','POST',{revision:info.revision})
          info.state='pending'
          save()
        }
        return info.state
      }finally{busy.delete(key)}
    },
  }
}
