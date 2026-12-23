// Private workflow methods: the model only sees the ordinary browser tool.
const workflowMethods = new Set(['browser.match','browser.read_field','browser.extract_table','browser.pick'])
const workflowPicks = new Map()

function cancelWorkflowPicks(session,id) {
  for (const pick of workflowPicks.values()) {
    if (session===pick.session && (id===undefined || pick.id===id)) pick.controller.abort()
  }
}

// Serialized by CDP and invoked in the page's isolated world. For a pick, "this"
// is the inspected node. All other methods query the main document by CSS.
function workflowDOM({method,selector,rowSelector,pickRows,columns,attribute,limit=100}) {
  const url=location.href
  const fail=(code,message)=>{throw new Error(message,{cause:code})}
  const invalid=message=>fail('INVALID_PARAMS',message)
  const select=(root,css)=>{
    if(typeof css!=='string' || !css.trim() || css.length>4096 || css.trim().startsWith('@')) invalid('请输入有效的 CSS 选择器，不可保存临时引用')
    if(root!==document && css.trim()===':scope')return [root]
    try { return root.querySelectorAll(css) }
    catch { fail('INVALID_SELECTOR','CSS 选择器语法错误') }
  }
  function matches(css) {
    const roots=rowSelector ? select(document,rowSelector) : [document]
    if(!roots.length)select(document.createElement('div'),css)
    let count=0,visibleCount=0,matchedRows=0,uniqueRows=0
    for(const root of roots) {
      const found=select(root,css)
      if(found.length)matchedRows++
      if(found.length===1)uniqueRows++
      count+=found.length
      for(const el of found) {
        if(el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.getClientRects().length)visibleCount++
      }
    }
    return {url,count,visibleCount,...(rowSelector && {rowCount:roots.length,matchedRows,uniqueRows})}
  }

  // Prefer stable attributes; use a structural path only as far as necessary to
  // disambiguate. A selector relative to a row must not bake in that row's ID.
  function path(el,root=document) {
    if(el===root)return ':scope'
    const parts=[]
    for(let node=el;node && node!==root;node=node.parentElement) {
      const tag=node.localName
      const unique=part=>{
        const css=[part,...parts].join(' > ')
        const found=root.querySelectorAll(css)
        if(found.length===1 && found[0]===el)return css
      }
      if(root===document) {
        if(node.id && !/\d{6,}/.test(node.id)) {
          const css=unique('#'+CSS.escape(node.id))
          if(css)return css
        }
        for(const key of ['data-testid','data-test','name','aria-label']) {
          const value=node.getAttribute(key)
          if(!value || value.length>100)continue
          const css=unique(tag+'['+key+'="'+CSS.escape(value)+'"]')
          if(css)return css
        }
      }
      for(const token of node.classList) {
        if(token.length>64 || /\d{5,}/.test(token))continue
        const css=unique(tag+'.'+CSS.escape(token))
        if(css)return css
      }
      const css=unique(tag)
      if(css)return css
      let index=1
      for(let prev=node.previousElementSibling;prev;prev=prev.previousElementSibling)if(prev.localName===tag)index++
      const part=tag+':nth-of-type('+index+')'
      const exact=unique(part)
      if(exact)return exact
      parts.unshift(part)
    }
    fail('ELEMENT_NOT_FOUND','无法为此元素生成唯一选择器')
  }
  function pick(node) {
    if(node.nodeType!==Node.ELEMENT_NODE)node=node.parentElement
    if(!node?.isConnected || node.getRootNode()!==document)fail('ELEMENT_NOT_FOUND','请在主文档中点选元素')
    let css
    if(rowSelector) {
      select(document,rowSelector)
      const root=node.closest(rowSelector)
      if(!root)fail('ELEMENT_NOT_FOUND','所选元素不在指定行内')
      css=path(node,root)
    } else if(pickRows) {
      node=node.closest('tr,[role="row"],li,[role="listitem"]')??node
      if(!node.parentElement)invalid('请点选表格中的一行')
      css=path(node.parentElement)+' > '+node.localName
    } else {
      node=node.closest('button,a[href],[role="button"],[role="link"]')??node
      css=path(node)
    }
    const label=node.getAttribute('aria-label')||node.getAttribute('placeholder')||node.innerText||node.localName
    return {...matches(css),selector:css,label:label.replace(/\s+/g,' ').trim().slice(0,100)}
  }

  const sensitive=/password|token|secret|cookie|credential|authorization|session|api[_-]?key|nonce|csrf/i
  function checkAttribute(attr) {
    if(attr==null||attr==='')return
    if(typeof attr!=='string' || sensitive.test(attr) ||
      !/^(?:text|value|href|src|title|alt|aria-label|datetime|name|checked)$/.test(attr) && !/^data-[a-z0-9_-]{1,64}$/i.test(attr)) {
      invalid('不支持读取该属性')
    }
  }
  function read(root,css,attr,where) {
    const nodes=select(root,css)
    if(!nodes.length)fail('ELEMENT_NOT_FOUND',where+'未匹配到元素')
    if(nodes.length!==1)fail('ELEMENT_AMBIGUOUS',where+'匹配到多个元素，请缩小范围')
    const el=nodes[0]
    if(el.matches('script,style,input[type=password],input[type=hidden],input[type=file],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i]') ||
      (el.matches('input,textarea,select') && sensitive.test(el.name+' '+el.id))) {
      fail('SENSITIVE_FIELD',where+'不能读取敏感字段')
    }
    let value
    if(!attr || attr==='text')value=(el.innerText??el.textContent??'').trim()
    else if(attr==='value')value=el.value
    else if(attr==='checked')value=el.checked
    else value=el.getAttribute(attr)
    if(value==null)fail('ATTRIBUTE_NOT_FOUND',where+'缺少指定属性')
    value=String(value)
    if((attr==='href'||attr==='src') && value) {
      let link
      try { link=new URL(value,document.baseURI) }catch{}
      if(!link || !['http:','https:'].includes(link.protocol) || link.username || link.password)invalid('仅可提取 HTTP(S) 链接')
      value=link.href
    }
    if(value.length>65536)fail('OUTPUT_LIMIT','单个字段超过 65536 字符，请缩小提取范围')
    return value
  }
  try {
    if(method==='browser.pick')return pick(this)
    if(method==='browser.match')return matches(selector)
    if(method==='browser.read_field') {
      checkAttribute(attribute)
      return {value:read(document,selector,attribute,'字段'),url}
    }
    if(!Array.isArray(columns)||!columns.length||columns.length>30)invalid('请配置 1–30 个提取列')
    if(!Number.isInteger(limit)||limit<1||limit>500)invalid('请将提取上限设为 1–500 行')
    const names=new Set()
    for(const column of columns) {
      const key=column?.field
      if(typeof key!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,29}$/.test(key)||['__proto__','constructor','prototype'].includes(key)||names.has(key))invalid('列名无效或重复')
      names.add(key)
      checkAttribute(column.attribute)
    }
    const all=select(document,selector)
    // Invalid column CSS must fail even when the page currently has no rows.
    if(!all.length) {
      const empty=document.createElement('div')
      for(const col of columns)select(empty,col.selector)
    }
    const rows=[]
    const encoder=new TextEncoder()
    const result={rows,total:all.length,truncated:all.length>limit,url}
    let size=encoder.encode(JSON.stringify(result)).byteLength
    for(let i=0;i<Math.min(all.length,limit);i++) {
      const row={}
      for(const col of columns)row[col.field]=read(all[i],col.selector,col.attribute,'第 '+(i+1)+' 行 '+col.field+'：')
      size+=encoder.encode(JSON.stringify(row)).byteLength+1
      if(size>1024*1024)fail('OUTPUT_LIMIT','提取结果超过 1 MiB，请减少行数或列数')
      rows.push(row)
    }
    return result
  } catch(error) {
    return {error:{code:error.cause??'WORKFLOW_READ_FAILED',message:error.message}}
  }
}

async function workflowAction(session,id,method,params) {
  const tabId=params.tab_id
  const picking=method==='browser.pick'
  if (!Number.isSafeInteger(tabId) || tabId<=0) throw new BrowserActionError('请指定任务页面','INVALID_PARAMS')
  if (picking && workflowPicks.has(tabId)) throw new BrowserActionError('该页面正在点选元素','TAB_BUSY')
  const controller=picking ? new AbortController() : null
  if (picking) workflowPicks.set(tabId,{id,session,controller})
  try {
    const tab=await getTab(tabId)
    if (!/^https?:\/\//i.test(tab.url) || !await isTaskTab(tabId)) {
      throw new BrowserActionError('只允许使用本次任务创建的网页','USER_TAB_PROTECTED')
    }
    return await withCdpActivity(tabId,async()=>{
      const executionContextId=await ensureIsolatedExecutionContext(tabId)
      let objectId
      if (picking) {
        const node=await inspectWorkflowNode(tabId,params.timeout_ms??30000,controller.signal)
        const target=await sendCdp(tabId,'DOM.resolveNode',{backendNodeId:node,executionContextId})
        objectId=target.object?.objectId
        if (!objectId) throw new BrowserActionError('点选的元素已失效，请重新选择','ELEMENT_NOT_FOUND')
      }
      try {
        // Always pass untrusted selectors and attribute names as structured data, never as code.
        const response=await sendCdp(tabId,'Runtime.callFunctionOn',{
          ...(objectId ? {objectId} : {executionContextId}),
          functionDeclaration:workflowDOM.toString(),arguments:[{value:{...params,method}}],returnByValue:true,
        })
        const result=cdpValue(response)
        if (response.exceptionDetails || !result) throw new BrowserActionError('页面已变化，请重新检查','PAGE_NOT_READY')
        if (result.error) throw new BrowserActionError(result.error.message,result.error.code)
        return result
      } finally {
        if(objectId) await sendCdp(tabId,'Runtime.releaseObject',{objectId}).catch(()=>{})
      }
    })
  } finally {
    if(picking) workflowPicks.delete(tabId)
  }
}

// Chrome's inspector paints the highlight and consumes the click. No content script,
// persistent event handlers, business-page mutations, window focus or tab activation.
async function inspectWorkflowNode(tabId,timeout,signal) {
  if (!Number.isInteger(timeout) || timeout<1 || timeout>30000) throw new BrowserActionError('点选超时应为 1–30000 毫秒','INVALID_PARAMS')
  const cancelled=new BrowserActionError('已取消点选','PICK_CANCELLED')
  await ensureCdpDomain(tabId,'DOM')
  await ensureCdpDomain(tabId,'Overlay')
  let finish
  const done=new Promise(resolve=>{finish=resolve})
  function onEvent(src,method,data) {
    if (src.tabId!==tabId || src.sessionId) return
    if (method==='Overlay.inspectNodeRequested') finish(data.backendNodeId)
    if (method==='Overlay.inspectModeCanceled') finish(cancelled)
  }
  const abort=()=>finish(cancelled)
  const detached=source=>{if(source.tabId===tabId)abort()}
  const navigated=(id,change)=>{if(id===tabId && change.status==='loading')abort()}
  if (signal.aborted) throw cancelled
  chrome.debugger.onEvent.addListener(onEvent)
  chrome.debugger.onDetach.addListener(detached)
  chrome.tabs.onUpdated.addListener(navigated)
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(()=>finish(new BrowserActionError('点选超时，请重试','PICK_TIMEOUT')),timeout)
  try {
    await sendCdp(tabId,'Overlay.setInspectMode',{mode:'searchForNode',highlightConfig:{
      showInfo:true,showStyles:false,contentColor:{r:58,g:115,b:250,a:0.2},borderColor:{r:39,g:92,b:245,a:1},
    }})
    const result=await done
    if (result instanceof Error) throw result
    return result
  } finally {
    clearTimeout(timer)
    chrome.debugger.onEvent.removeListener(onEvent)
    chrome.debugger.onDetach.removeListener(detached)
    chrome.tabs.onUpdated.removeListener(navigated)
    signal.removeEventListener('abort',abort)
    if (attachedTabIds.has(tabId)) {
      // Some Chrome builds require a config even to turn the inspector off.
      await sendCdpSession(tabId,null,'Overlay.setInspectMode',{mode:'none',highlightConfig:{}},3000,false)
        .catch(()=>resetDebuggerAfterTimeout(tabId))
    }
  }
}
