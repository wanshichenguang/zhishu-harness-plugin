/** Capture the exact catalog versions reviewed for one hosted or market publication. */
import { createHash } from 'node:crypto'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { PlatformError } from './errors.ts'
import { collectWorkflowPublication, publicationBindings, publicationNodes, requiresReview, sharedWorkflowSource } from './workflow-publication.ts'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const kinds = ['skill', 'tool', 'mcp', 'prompt', 'workflow']
const fail = message => { throw new PlatformError(422, message, 'WORKFLOW_PUBLIC_RESOURCE_REQUIRED') }

function checkPublic(value, configuration=false) {
  if (configuration && typeof value==='string' && /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value))
    fail('请先移除个人凭据或账号引用')
  if (!value || typeof value !== 'object') return
  for (const [key, field] of Object.entries(value)) {
    if (field && ['credential_ref','credentialRef','account_id'].includes(key)) fail('请先移除个人凭据或账号引用')
    checkPublic(field,configuration||key==='headers'||key==='authentication')
  }
}

/** A market workflow must name public child versions. Hosted children stay private. */
export function publicationPlan(root, access, {resource, childSnapshot, localStore, configure, attachSkills}, share=false) {
  const market = access === 'market'
  const cloud = access === 'cloud'
  const sharing = market || share
  const records = new Map()
  const stack = new Set()
  const items = []
  const links = new Map()
  let review=false, browser=false
  const infoFor = (key, {kind, name, resource:info}) => ({id:key, kind, name, slug:info.slug, version:info.version})
  function scan(workflow) {
    if (stack.size >= 5) fail('子工作流嵌套超过限制')
    stack.add(workflow.id)
    const children = new Set()
    links.set(workflow.id, children)
    const doc = parseDocument(workflow.content).toJS({maxAliasCount:0})
    for (const node of publicationNodes(doc.workflow.graph)) {
      checkPublic(node.data)
      if(node.data.type==='dsh-browser'||node.data.type==='dsh-agent'&&node.data.browser)browser=true
      if(requiresReview(node.data))review=true
      const data=publicationBindings(node.data,!market && !cloud)
      if (!data) continue
      for (const kind of kinds) {
        const ids = z.array(z.uuid()).parse(data.resources[kind])
        if (kind === 'prompt') ids.push(...z.array(z.uuid()).parse(data.prompt_sources ?? []))
        for (const key of ids) {
          if (stack.has(key)) fail('无法发布循环引用的工作流')
          children.add(key)
          if (records.has(key)) {
            if (records.get(key).kind !== kind) fail('资源类型不匹配')
            continue
          }
          let row = resource(key)
          if (row.kind !== kind) fail('资源类型不匹配')
          if (kind === 'workflow') {
            scan(row)
            if (row.studio && (sharing || cloud)) {
              const fingerprint = digest([key, row.content, [...links.get(key)].map(id=>{
                const dep = records.get(id)
                return [id, dep.resource.slug, dep.resource.version, dep.content]
              })])
              row = childSnapshot(row, 'workflow-' + fingerprint.slice(0, 24))
              row.templateChild = share
            }
          }
          const info = row.resource
          if (kind === 'mcp' || kind === 'tool') {
            const definition = JSON.parse(row.content)
            checkPublic(definition,true)
            const servers = Object.values(definition.mcpServers ?? {})
            if (info.headerNames?.length || servers.some(s=>Object.keys(s.headers??{}).length))
              fail(row.name + ' 使用本机认证，仅支持本地运行')
            if (!market && !cloud && servers.some(s=>s.authentication!=='platform' && !s.url?.startsWith('https://')))
              fail(row.name + ' 使用本机地址，托管需要外部 HTTPS 服务')
            if (kind === 'tool' && Object.keys(definition.request.headers ?? {}).some(name=>/auth|cookie|token|secret|credential|api[-_]key/i.test(name)))
              fail(row.name + ' 含有个人认证请求头，请先移除')
          }
          if (!row.studio && (sharing ? info.state !== 'published' : !info.id)) {
            if (!info.own) fail(row.name + ' 尚未公开，请选择已发布版本')
            items.push(infoFor(key, row))
          }
          records.set(key, row)
        }
      }
    }
    stack.delete(workflow.id)
  }
  scan(root)
  const template = (share || cloud) && localStore.template(root, digest([root, [...records].map(([key, row])=>
    [key,row.resource.slug,row.resource.version,row.content,row.resource.zip])]))
  const confirmation = digest([access,root,[...records],template])
  const preview = {market:sharing, cloud, share, name:root.name, items, confirmation}
  if (review) {
    preview.review = true
    preview.hosted = !market && !cloud
  }
  if (browser) preview.browser = true
  if (template) preview.template = infoFor(root.id,template)

  async function snapshot(row, hosted) {
    return collectWorkflowPublication(row.id, row.content, async key=>{
      const selected=records.get(key)
      return hosted && selected.templateChild ? {...selected,studio:true} : selected
    },
      (workflowId,source)=>attachSkills(workflowId,source,key=>records.get(key)), hosted, hosted || cloud)
  }
  async function upload(row, privateOnly=false) {
    const info = row.resource
    const content = row.kind === 'workflow' ? sharedWorkflowSource(await snapshot(row,false)) : row.content
    const key = row.create ? await localStore.create(info, row.content, info.templateFingerprint) : row.local ?? row.id
    const state = await localStore.submit(key, false, {source:row.content, content, version:info.version, zip:info.zip},privateOnly)
    const saved = resource(key)
    if (saved.content!==row.content || saved.resource.version!==info.version) fail('资源已变化，请重新确认')
    row.resource = saved.resource
    return state
  }
  async function dependencies(templateOnly) {
    const pending = []
    for (const item of items) {
      const row = records.get(item.id)
      if (Boolean(row.templateChild)!==templateOnly) continue
      if (row.kind==='workflow' && [...links.get(row.id)].some(id=>records.get(id).resource.state!=='published')) continue
      if (await upload(row) !== 'published') pending.push(item.name)
    }
    if (pending.length) fail('依赖资源审核中，通过后请重新发布工作流：' + pending.join('、'))
  }
  return {
    preview,
    async execute(approved,beforeUpload) {
      if ((share || cloud || items.length || approved !== undefined) && approved !== confirmation) fail('工作流或依赖已变化，请重新确认')
      if(beforeUpload)await beforeUpload()
      for (const row of records.values()) if (row.kind==='mcp') await configure(row)
      if (!market) {
        for (const item of items) {
          const row=records.get(item.id)
          if(!row.templateChild && !row.resource.id)await upload(row,true)
        }
        if(cloud)return {version:template.resource.version,state:await upload(template,true)}
        return snapshot(root,true)
      }
      await dependencies(false)
      if (market && share) {
        await dependencies(true)
        return {version:template.resource.version,state:await upload(template)}
      }
      return upload(root)
    },
    async publishTemplate() {
      const {version}=template.resource
      try {
        await dependencies(false)
        await dependencies(true)
        const state=await upload(template)
        return {state,version}
      } catch(error) {
        return {state:'failed',version,error:'工作流已托管，模板未发布。请从工作室重新发布并勾选分享模板。'+error.message}
      }
    },
  }
}
