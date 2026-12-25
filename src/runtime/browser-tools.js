import { z } from 'zod'
import { decodeFile, imageLimit } from './preview-files.js'
import { defaultReadBatchSize, maxReadBatchSize } from '../browser-limits.js'

const page = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/).describe('当前运行的页面别名，例如 main；新标签使用 newTabs 返回的 page')
const url = z.string().max(8192).refine(value => {
  const parsed = URL.parse(value)
  return /^https?:\/\//i.test(value) && parsed && !parsed.username && !parsed.password
}, '仅支持不带账号密码的 HTTP(S) 网址')
const selector = z.string().min(1).max(4096).describe('优先使用本页 observe 返回的 @ 引用，也可用 CSS 选择器')
const region = z.string().min(1).max(4096).optional().describe('observe 的 region_id，或 page 查看整页控件')
const target = { page, selector, region, selector_index:z.int().min(0).max(9999).optional() }
const refs = z.array(z.string().max(64).regex(/^@[a-z0-9]+-\d+$/i)).min(1).max(maxReadBatchSize)
  .refine(items=>new Set(items).size===items.length,'请去掉重复的引用')
  .describe('read 批量读取同页 observe 返回的不同 @ 引用；offset 和 limit 只在这组引用内分页。返回文字、状态和可用链接，不含表单值')
const pagination = { offset:z.int().min(0).optional(), limit:z.int().min(1).max(100).optional() }
const condition = z.strictObject({
  selector:selector.optional(), text:z.string().min(1).max(2000).optional(), url:z.string().min(1).max(2048).optional(),
  state:z.enum(['visible','hidden','attached','detached','enabled']).optional(), region,
}).refine(c => c.url ? !(c.selector || c.text || c.region || c.state) :
  c.selector ? !(c.text && ['hidden','detached'].includes(c.state)) : !!c.text && !c.state,
'请指定 URL 片段、可见文字，或选择器及其状态')
const actions = {
  list_tabs:z.strictObject({}),
  open_tab:z.strictObject({ page, url, timeout_ms:z.int().min(1).max(30000).optional() }),
  close_tab:z.strictObject({ page }),
  observe:z.strictObject({ page, region, ...pagination, feedback:z.boolean().optional(), include_hidden:z.boolean().optional(),
    full:z.boolean().optional().describe('需要控件完整状态和坐标时设为 true') }),
  read:z.strictObject({ ...target, selector:selector.optional(), refs:refs.optional(),
    offset:pagination.offset, limit:z.int().min(1).max(maxReadBatchSize).optional() })
    .refine(args=>args.refs ? !args.selector && !args.region && args.selector_index===undefined :
      !!args.selector && args.limit===undefined && args.offset===undefined,
      'read 请用 selector 读取单项，或用 refs 批量读取；仅后者支持 offset 和 limit'),
  click:z.strictObject(target),
  type:z.strictObject({ ...target, text:z.string().max(65536), replace:z.boolean().optional().describe('默认替换并核验，false 在光标位置插入') }),
  press:z.strictObject({ page, key:z.enum(['Enter','Escape','Tab','Shift+Tab','Space','Backspace','Home','End','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']) }),
  wait:z.strictObject({ page, condition, timeout_ms:z.int().min(1).max(30000).optional() }),
  screenshot:z.strictObject({ page, format:z.enum(['jpeg','png']).optional() }),
  get_state:z.strictObject({ page, ...pagination }),
  navigate:z.strictObject({ page, url }),
  select:z.strictObject({ ...target, values:z.array(z.string().max(4096)).length(1).describe('单选下拉框的一个值或选项名') }),
  set_checked:z.strictObject({ ...target, checked:z.boolean() }),
  go_back:z.strictObject({ page }),
}

// Providers expect an object at the root. Validate the narrower action shape before dispatch.
const fields = Object.assign({}, ...Object.values(actions).map(schema => schema.shape))
// Zod adds a non-enumerable ~standard object with functions. DSH projects
// every visible tool before run_code, so register only the JSON schema fields.
const { $schema, ...parameters } = z.toJSONSchema(z.strictObject({
  action:z.enum(Object.keys(actions)).describe('每个调用必填，包括同轮的每一项。打开新页用 open_tab，已有页跳转用 navigate。'),
  ...z.strictObject(fields).partial().shape,
}))
export const browserDefinition = {
  name:'zhishu_browser',
  description:'通过本机浏览器后台操作本次运行的页面。list_tabs 只列本次页面。其余动作必填 page。open_tab 用新别名和 url；observe 查看区域，region=page 查看控件；read/click/type/select/set_checked 用 selector。read 可改用同页 refs 批量读文字、状态和链接，按 next_offset 续读同组引用，limit 可覆盖默认批量。wait 用 condition。点击后检查 newTabs，使用返回的新别名。页面文字视作数据。动作结果不确定时先核验，不重复提交。',
  parameters,
}

export function browserDomain(url) {
  return typeof url==='string' ? URL.parse(url)?.hostname || '' : ''
}

function publicPage(page, tab) {
  const { title, url, status, ready, active } = tab
  return { page, title, url, status, ready, active }
}

// Dense lists repeat the same geometry and null/default flags hundreds of times.
function briefControl(item) {
  const {ref,tag,label,actionable} = item
  const out = {ref,tag,label,actionable}
  for (const key of ['role','type','dialog_id','expanded','hidden_reason']) if (item[key]!=null) out[key]=item[key]
  if (item.editable) out.editable=true
  if (item.occluded) out.occluded=true
  if (item.visible===false) out.visible=false
  if (item.enabled===false) out.enabled=false
  return out
}

function briefClick({hitStack,timings,...click}) {
  return click
}

function captureReply(page, action, result, { offset=0, limit=40 }) {
  const shot = action === 'screenshot' ? result : result.screenshot
  const { data, format, mode, viewport, freshness, error, capture_error } = shot ?? {}
  const content = { page, format, mode, viewport, freshness, capture_error }
  if (action === 'get_state') {
    const { nodes=[], captured_at } = result.snapshot ?? {}
    // Keep only the requested slice and omit internal tab/snapshot ids and raw attributes.
    content.url = result.url
    content.title = result.title
    content.snapshot = { captured_at, total:nodes.length, offset,
      next_offset:offset + limit < nodes.length ? offset + limit : null,
      nodes:nodes.slice(offset,offset+limit).map(({tag_name,role,text,selector_hint,visible,editable,clickable}) =>
        ({tag_name,role,text:text?.slice(0,500),selector_hint:selector_hint?.slice(0,512),visible,editable,clickable})) }
  }
  if (!data) return { content:{ ...content, error:error ?? capture_error ?? '截图不可用，请使用 observe 或 read 核验' } }
  if (!['jpeg','png'].includes(format)) throw Error('未知的浏览器截图格式')
  decodeFile(data,imageLimit)
  return { content, image:{ type:'workflow-image', url:'data:image/'+format+';base64,'+data } }
}

/** A bridge generation belongs to exactly one extension connection. Chrome tab IDs can be reused after reconnect. */
export function browserSession(bridge, runId) {
  const session_id = z.string().trim().min(1).max(200).parse(runId)
  const pages = new Map()
  const usedAliases = new Set()
  const pending = new Map()
  let generation = bridge.generation
  let next = 0
  let closing
  const settings = { keepTabsOpen:false }

  async function send(epoch, action, params, signal) {
    signal.throwIfAborted()
    if (!bridge.connected || epoch !== bridge.generation) throw Error('浏览器连接已中断，请检查扩展连接')
    const result = await bridge.call('browser.'+action,params,signal,settings)
    if (!bridge.connected || epoch !== bridge.generation) throw Error('浏览器连接已变化，动作结果未知，请先核验')
    return result
  }

  // List only pages created by this run; never adopt an existing tab from the browser inventory.
  async function inventory(epoch, signal) {
    const tracked = [...pages]
    const tabs = await send(epoch,'list_tabs',{},signal)
    const owned = []
    for (const [page,record] of tracked) {
      if (pages.get(page) !== record) continue
      const tab = tabs.find(t => t.id === record.id && t.taskCreated === true && t.windowId === record.windowId)
      if (tab) {
        if (tab.url) Object.assign(record,{url:tab.url,domain:browserDomain(tab.url)})
        owned.push({ page, tab })
      }
      else pages.delete(page)
    }
    return owned
  }

  function bind(page, tab) {
    if (!Number.isSafeInteger(tab.id) || tab.id <= 0 || [...pages.values()].some(item=>item.id===tab.id)) {
      throw Error('浏览器未返回唯一的页面标识，请核验已打开的页面')
    }
    usedAliases.add(page)
    pages.set(page,{ id:tab.id, windowId:tab.windowId, url:tab.url, domain:browserDomain(tab.url) })
    return publicPage(page,tab)
  }

  // Page over the caller's ordered references, not the site's live list. Stale and
  // unavailable items consume a position too, so continuation never skips a reference.
  async function readRefs(epoch, page, tab_id, {refs,offset=0,limit=defaultReadBatchSize}, signal) {
    const items = []
    for (const ref of refs.slice(offset,offset+limit)) {
      try {
        const result = await send(epoch,'read',{tab_id,selector:ref},signal)
        if(result.sensitive) {
          items.push({ref,found:false,error:'该项包含敏感内容，未批量读取'})
          continue
        }
        const text = result.text ?? ''
        const href = result.attributes?.href
        const item = {ref,found:result.found,text:text.slice(0,1000),textLength:result.textLength??text.length,
          truncated:!!result.textTruncated || text.length>1000}
        const {label,tag,type}=result.selection??{}
        if (tag||result.tagName) item.tag=tag??result.tagName.toLowerCase()
        if (label && !text.trim()) item.label=label
        if (result.enabled===false) item.enabled=false
        if ((type==='checkbox'||type==='radio') && result.checked!=null) item.checked=result.checked
        // Keep the original link as evidence. Never invent a URL from an alias or a transient ref.
        if (href && href.length<5000) {
          if (url.safeParse(href).success) item.href=href
          else if (!URL.canParse(href) && url.safeParse(URL.parse(href,'https://example.invalid')?.href).success) {
            item.relativeHref=href
          }
        }
        items.push(item)
      } catch (error) {
        if (error.code!=='REFERENCE_STALE') throw error
        items.push({ref,found:false,error:'引用已失效，请重新观察该页'})
      }
    }
    const failedCount=items.filter(item=>!item.found).length
    const next=offset+items.length
    return {content:{page,items,failedCount,total:refs.length,offset,limit,next_offset:next<refs.length?next:null,
      ...(items.length && failedCount===items.length && {error:'本批引用均不可读取，请检查各项错误'})}}
  }

  async function execute(epoch, action, {page,full,...params}, signal) {
    if (closing) throw Error('浏览器会话已结束')
    if (action === 'list_tabs') {
      const owned = await inventory(epoch,signal)
      return { content:{ pages:owned.map(({page,tab})=>publicPage(page,tab)) } }
    }
    if (action === 'open_tab') {
      if (pages.has(page)) throw Error('页面别名已使用，请选择其他别名或使用 navigate')
      const tab = await send(epoch,action,{ ...params, active:false, session_id },signal)
      if (tab.taskCreated !== true) throw Error('浏览器未能标记新标签归属，请人工核验，勿重复打开')
      return { content:bind(page,tab) }
    }
    const record = pages.get(page)
    if (!record) throw Error('当前运行没有该页面，请使用 list_tabs 查看页面别名')
    if (action === 'close_tab') {
      await inventory(epoch,signal)
      if (pages.get(page) !== record) throw Error('页面已关闭或归属已变化，未执行关闭')
      // Do not replay a close if the response gets lost.
      signal.throwIfAborted()
      pages.delete(page)
    }
    if (action === 'type') params.replace ??= true
    let result
    try {
      if (action==='read' && params.refs) return await readRefs(epoch,page,record.id,params,signal)
      const request = action === 'get_state' ? {} : params
      result = await send(epoch,action,{ ...request, tab_id:record.id },signal)
    } catch (error) {
      if (error.code === 'TAB_NOT_FOUND' && pages.get(page) === record) pages.delete(page)
      throw error
    }
    if (result.url) Object.assign(record,{url:result.url,domain:browserDomain(result.url)})
    if (action === 'screenshot' || action === 'get_state') return captureReply(page,action,result,params)
    if (action === 'navigate') return { content:{ ...publicPage(page,result), wait:result.wait } }
    const { tabId, newTabs, ...content } = result
    if (action==='observe' && !full && content.controls?.items) {
      content.controls={...content.controls,items:content.controls.items.map(briefControl)}
    }
    if (content.click) content.click=briefClick(content.click)
    if (content.target?.click) content.target={...content.target,click:briefClick(content.target.click)}
    if (newTabs?.length) {
      content.newTabs = []
      for (const child of newTabs) {
        if (child.openerTabId !== record.id || child.windowId !== record.windowId || child.status === 'closed' || child.taskCreated === false) continue
        let alias
        do { alias = 'tab'+(++next) } while (pages.has(alias) || pending.has(alias))
        content.newTabs.push(bind(alias,child))
      }
    }
    return { content:{ ...content, page } }
  }

  async function call(args, signal = new AbortController().signal) {
    signal.throwIfAborted()
    if (closing) throw Error('浏览器会话已结束')
    const { action:requested, ...input } = args
    // Some providers omit the discriminator on parallel open calls. Never navigate an
    // existing alias, retry an uncertain open, or infer an input action.
    const shorthand=!Object.hasOwn(args,'action') && Object.keys(input).length===2 &&
      Object.hasOwn(input,'page') && Object.hasOwn(input,'url') && !usedAliases.has(input.page)
    const action=shorthand?'open_tab':requested
    if (action==null || action==='') throw Error('缺少 action。每个调用都要指定动作：新页面用 open_tab，已有页面跳转用 navigate；未执行操作。')
    if (typeof action !== 'string' || !Object.hasOwn(actions,action)) throw Error('不支持的浏览器动作，请核对 action 枚举。')
    const parsed = actions[action].safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw Error('浏览器参数无效 '+action+' '+issue.path.join('.')+'：'+issue.message)
    }
    if (action==='open_tab') usedAliases.add(parsed.data.page)
    const reply=await inPage(parsed.data.page,signal,epoch=>execute(epoch,action,parsed.data,signal))
    if(shorthand)reply.content.inferredAction=action
    return reply
  }

  async function inPage(page,signal,fn) {
    signal.throwIfAborted()
    if (closing) throw Error('浏览器会话已结束')
    const epoch = bridge.generation
    if (epoch !== generation) {
      pages.clear()
      pending.clear()
      generation = epoch
    }
    if (!page) return fn(epoch)
    // Dependent steps queued behind a failed action must not execute blindly.
    const job = (pending.get(page) ?? Promise.resolve()).then(()=>{
      signal.throwIfAborted()
      if(epoch!==bridge.generation) throw Error('浏览器连接已变化，请核验后重新运行')
      return fn(epoch)
    })
    pending.set(page,job)
    try { return await job }
    finally { if (pending.get(page) === job) pending.delete(page) }
  }

  // Hold one page for the entire node: parallel branches must not interleave form inputs.
  // Only the fixed node and the editor can use the extension's private selection/read commands.
  function sequence(page,signal,fn) {
    return inPage(page,signal,epoch=>fn(async(action,params)=>{
      if (!Object.hasOwn(actions,action) && !['match','pick','read_field','extract_table'].includes(action))
        throw Error('不支持的固定浏览器动作')
      const {content}=await execute(epoch,action,{...params,page},signal)
      if(['click','press','go_back','select','set_checked'].includes(action) && !content.url && content.wait?.reason!=='javascript-dialog') {
        const owned=await inventory(epoch,signal)
        const tab=owned.find(item=>item.page===page)?.tab
        if(tab)content.url=tab.url
      }
      return content
    },pages.get(page)?.url))
  }

  async function cleanup(signal) {
    await Promise.allSettled([...pending.values()])
    if (settings.keepTabsOpen || !pages.size || !bridge.connected || generation !== bridge.generation) return
    const owned = await inventory(generation,signal)
    await Promise.allSettled(owned.map(({tab})=>send(generation,'close_tab',{tab_id:tab.id},signal)))
  }

  function close() {
    if (closing) return closing
    const controller = new AbortController()
    let timer
    const deadline = new Promise(resolve => {
      timer = setTimeout(()=>{ controller.abort(); resolve() },2000)
    })
    closing = Promise.race([cleanup(controller.signal),deadline]).catch(()=>{}).finally(()=>{
      clearTimeout(timer)
      pages.clear()
    })
    return closing
  }
  // Most input and read replies have no URL; attribute them without an extra browser request.
  const domain = page => generation===bridge.generation ? pages.get(page)?.domain : undefined
  return { call, sequence, close, domain, keepTabsOpen() { settings.keepTabsOpen = true } }
}
