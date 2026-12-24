import {putResource,resourceMetadata} from './studio-db.js'
import {z} from 'zod'
import {readSkillArchive} from './skill-archive.js'
import {parseDocument} from 'yaml'
import {randomUUID} from 'node:crypto'
import {bindHttp} from './http.js'
import {resolveMcp} from './mcp.js'
import {PlatformError} from './errors.ts'

function fail(message){throw new PlatformError(422,message)}
const meta=z.object({kind:z.enum(['skill','mcp','tool','prompt','workflow']),slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  name:z.string().trim().min(1).max(120),description:z.string().max(2000),version:z.string().regex(/^\d+\.\d+\.\d+$/)})

function manifest(zip) {
  const {files,manifest:filename}=readSkillArchive(zip,{manifestOnly:true})
  const content=new TextDecoder('utf-8',{fatal:true}).decode(files[filename]).replaceAll('\r\n','\n')
  const header=content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if(!header)fail('SKILL.md 缺少名称和描述')
  const parsed=parseDocument(header[1]).toJS({maxAliasCount:0})
  return {content,slug:z.string().min(1).parse(parsed?.name),description:z.string().trim().min(1).max(2000).parse(parsed?.description)}
}

export function localResources({db,grant,request,resource,bindSkill,storeHeaders,forgetHeaders,workflow}) {
  const busy=new Set()
  const byFamily=db.prepare('SELECT id,info FROM installed WHERE family=?')
  const archived=db.prepare('SELECT 1 FROM resource_versions WHERE local=? AND version=?')
  // A skill swaps registrations only after its writes succeed. Keep the old files until COMMIT.
  function write(key,change){
    db.exec('BEGIN IMMEDIATE')
    let swap
    try{
      const {info,content}=change()
      swap=bindSkill(key,info,content)
      db.exec('COMMIT')
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK')
      swap?.rollback()
      throw error
    }
    swap?.commit()
  }
  function keepTemplateNumber(info){
    if(info.kind!=='workflow'||!info.own||!info.draftId||info.slug!=='studio-'+info.draftId||!/^1\.0\.\d+$/.test(info.version))return
    db.prepare(`INSERT INTO template_numbers VALUES(?,?)
      ON CONFLICT(draft) DO UPDATE SET next_patch=max(next_patch,excluded.next_patch)`)
      .run(info.draftId,Number(info.version.split('.')[2])+1)
  }
  // A version belongs either to the active installation or to history. Call inside the swap transaction.
  function archive(key,nextVersion){
    db.prepare(`INSERT OR REPLACE INTO resource_versions(local,version,info,content,extra,created)
      SELECT id,json_extract(info,'$.version'),info,content,extra,? FROM installed
      WHERE id=? AND json_extract(info,'$.version')<>?`).run(Date.now(),key,nextVersion)
    db.prepare('DELETE FROM resource_versions WHERE local=? AND version=?').run(key,nextVersion)
  }
  function history(key){
    return db.prepare(`SELECT v.version,v.created,json_extract(v.info,'$.state') AS state
      FROM resource_versions v JOIN installed i ON i.id=v.local
      WHERE v.local=? AND v.version<>json_extract(i.info,'$.version') ORDER BY v.created DESC`).all(key)
  }
  return {
    busy,archive,history,write,keepTemplateNumber,
    restore(key,version){
      if(busy.has(key))fail('资源正在更新')
      write(key,()=>{
        const row=db.prepare(`SELECT v.info,v.extra,v.content FROM resource_versions v JOIN installed i ON i.id=v.local
          WHERE v.local=? AND v.version=? AND v.version<>json_extract(i.info,'$.version')`).get(key,z.string().parse(version))
        if(!row)fail('找不到此历史版本')
        const info={...JSON.parse(row.info),...JSON.parse(row.extra)}
        archive(key,version)
        db.prepare('UPDATE installed SET info=?,content=?,extra=? WHERE id=?').run(row.info,row.content,row.extra,key)
        return {info,content:row.content}
      })
      return true
    },
    async withdraw(key){
      const info=resource(key).resource
      if(!info.own||info.workflowOnly||!info.id||busy.has(key))fail('资源不可撤回')
      busy.add(key)
      try{
        const {revision}=await request('/resources/'+info.id,'GET')
        await request('/resources/'+info.id+'/unshare','POST',{revision})
        info.state='withdrawn'
        db.prepare('UPDATE installed SET info=? WHERE id=?').run(resourceMetadata(info),key)
        return true
      }finally{busy.delete(key)}
    },
    inspect(zip) {
      const {slug,description}=manifest(zip)
      return {slug,description}
    },
    template(root,fingerprint){
      const slug='studio-'+root.id
      const current=db.prepare('SELECT id FROM installed WHERE family=?').get('local:'+slug)
      const floor=db.prepare('SELECT next_patch FROM template_numbers WHERE draft=?').get(root.id)?.next_patch??0
      let number=0
      if(current){
        const row=resource(current.id)
        if(row.resource.draftId!==root.id || !row.resource.templateFingerprint)fail('模板标识已被占用，请检查本地工作流资源')
        if(row.resource.templateFingerprint===fingerprint)return {...row,id:root.id,local:current.id}
        const versions=[row.resource.version,...history(current.id).map(r=>r.version)]
        number=Math.max(...versions.map(v=>Number(v.split('.')[2])))+1
      }
      return {...root,create:true,resource:{
        local:current?.id,kind:'workflow',name:root.name,slug,description:root.description,
        version:'1.0.'+Math.max(number,floor),draftId:root.id,own:true,state:'local',templateFingerprint:fingerprint,
      }}
    },
    async create(args,capturedWorkflow,templateFingerprint){
      const info=meta.parse(args)
      const family='local:'+info.slug
      const prior=byFamily.get(family)
      if(prior?.id!==args.local)fail('请输入原资源标识，或从已有资源创建新版本')
      const key=prior?.id??randomUUID()
      if(prior){
        const previous=JSON.parse(prior.info)
        if(busy.has(key)||previous.kind!==info.kind||previous.version===info.version||archived.get(key,info.version))fail('版本号已存在或类型不匹配')
      }
      info.own=true
      info.state='local'
      let content
      info.created=Date.now()
      if(info.kind==='skill'){
        const skill=manifest(args.zip)
        if(skill.slug!==info.slug)fail('技能标识需与 SKILL.md 中的 name 一致')
        content=skill.content
        info.zip=args.zip
      }else if(info.kind==='workflow'){
        info.draftId=args.draftId
        if(templateFingerprint)info.templateFingerprint=templateFingerprint
        content=capturedWorkflow??workflow(args.draftId)
      }else{
        content=z.string().trim().min(1).max(2000000).parse(args.content)
        const item={kind:info.kind,content}
        if(info.kind==='tool')bindHttp(item,info.slug,grant.controller.signal,200000)
        if(info.kind==='mcp'){
          const config=await resolveMcp(item,grant,request,grant.controller.signal)
          if(config.platformIdentity)fail('内置服务请从市场安装')
          info.transport=config.transport
          info.tools=args.tools??undefined
          info.toolCount=info.tools?.length
          if(args.headers?.length)await storeHeaders(key,content,args.headers,info)
        }
        if(info.kind==='tool'&&args.schema)info.schema=z.string().max(2000000).parse(args.schema)
      }
      try{
        grant.controller.signal.throwIfAborted()
        write(key,()=>{
          // Network and credential writes may have yielded to another window.
          const current=byFamily.get(family)
          if(current?.id!==prior?.id || current?.info!==prior?.info || busy.has(key) || archived.get(key,info.version))
            fail('资源已变化或版本号已存在，请刷新后重试')
          if(prior)archive(key,info.version)
          if(info.kind==='workflow'&&info.templateFingerprint)keepTemplateNumber(info)
          putResource(db,key,family,info,content)
          return {info,content}
        })
        return key
      }catch(error){
        if(info.headerNames?.length)await forgetHeaders(key,content,info)
        throw error
      }
    },
    async submit(key,inspectOnly=false,publication,privateOnly=false){
      const row=resource(key), info=row.resource
      if(!info?.own || info.workflowOnly || busy.has(key))fail('资源不可重复提交')
      if(publication && (publication.version!==info.version || publication.source!==row.content ||
          publication.zip!==info.zip || info.headerNames?.length))fail('依赖已变化，请重新确认')
      if(!inspectOnly && info.kind==='workflow' && !publication)fail('请先确认工作流依赖')
      if(inspectOnly && !info.id)fail('尚未提交过此资源')
      busy.add(key)
      const save=()=>db.prepare('UPDATE installed SET info=? WHERE id=?').run(resourceMetadata(info),key)
      try{
        const {kind,name,slug,description,version}=info
        const result=info.id?await request('/resources/'+info.id,'GET'):await request('/resources?reuse=true','POST',
          {kind,name,slug,description,version,...(kind==='skill'?{zip_base64:info.zip}:{content:publication?.content??row.content})})
        if(publication && info.id && (String(result.id)!==info.id || result.sha256!==info.sha256))
          fail('平台资源已变化，请核对版本后重新发布')
        info.id=z.string().regex(/^\d+$/).parse(String(result.id))
        info.state=result.state
        info.revision=result.revision
        info.sha256=result.sha256
        info.resource_id=result.resource_id
        save()
        if(!privateOnly && !inspectOnly && ['ready','withdrawn','rejected','pending'].includes(info.state)){
          const submitted=await request('/resources/'+info.id+'/submit','POST',{revision:info.revision})
          const result=z.object({state:z.enum(['pending','published']),revision:z.int().positive()}).parse(submitted)
          info.state=result.state
          info.revision=result.revision
          save()
        }
        return info.state
      }finally{busy.delete(key)}
    },
  }
}
