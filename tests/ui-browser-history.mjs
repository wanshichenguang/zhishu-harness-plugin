/** node tests/ui-browser-history.mjs [Harness web client's node_modules] */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const modules = process.argv[2] || '../deepseek-harness/apps/web/node_modules'
const compiled = await build({
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
    import {createRoot} from 'react-dom/client'
    import {BrowserHistory, browserHistoryZh} from './src/browser-history.jsx'
    import './src/style.css'
    const labels = {...browserHistoryZh, close:'关闭'}
    createRoot(document.querySelector('main')).render(<BrowserHistory t={key=>labels[key] ?? key}/>)
  `},
  write:false, bundle:true, jsx:'automatic', target:'es2022', outfile:'test.js',
  define:{'process.env.NODE_ENV':'"production"'},
  alias:existsSync(resolve(modules,'react')) ? {react:resolve(modules,'react'),'react-dom':resolve(modules,'react-dom')} : undefined,
})

const shipping = {id:'80b873d0-92e6-49b3-9d14-29b51aba54ef',name:'船期查询'}
const orders = {id:'e9111b45-475b-44a3-b5cb-6a1095302a80',name:'订单跟踪'}
const connection = {state:'connected',version:'0.5.35',connectedVersion:'0.5.35',path:'/fixture/zhishu/browser-extension'}
const records = []
function record(id, workflow, domain, action, error='') {
  records.push({
    id, started:Date.now()-id*60000, elapsed:100+id, source:workflow?'workflow':'chat',
    workflowId:workflow?.id ?? '',workflowName:workflow?.name ?? '',nodeName:workflow?'查询节点':'',
    runId:'ec41cc51-bfad-4bfb-b7d7-'+String(id).padStart(12,'0'), action, page:'main', domain, ok:!error, error,
  })
}
const failure = '未找到查询按钮'
record(1, shipping, 'schedule.port.test', 'click', failure)
record(2, null, 'shop.test', 'open_tab')
record(3, shipping, 'schedule.port.test', 'type')
record(4, shipping, 'schedule.port.test', 'click')
record(5, orders, 'schedule.port.test', 'click', failure)
record(6, shipping, 'cargo.test', 'click', failure)
record(7, null, 'schedule.port.test', 'click', failure)
record(8, shipping, 'schedule.port.test', 'wait', '等待超时')
for (let id=9; id<=35; id++) record(id, orders, 'order-'+id+'.'+'a'.repeat(60)+'.test', 'read')

const requests = []
const deletions = () => requests.filter(item => item.action === 'browserHistoryDelete')
function studio(input) {
  requests.push(input)
  const {action, source, workflowId, domain, actionName, status, page=1, limit=30} = input
  if (action === 'browserStatus') return connection
  if (action === 'browserHistory') {
    const results = records.filter(r => (!source || source===r.source) && (!workflowId || workflowId===r.workflowId)
      && (!domain || r.domain.includes(domain)) && (!actionName || actionName===r.action)
      && (!status || status===(r.ok?'ok':'failed')))
    return {items:results.slice((page-1)*limit,page*limit),total:results.length,
      workflows:[shipping,orders].filter(w=>records.some(r=>r.workflowId===w.id))}
  }
  if (action === 'browserHistoryDetail') {
    const row = records.find(r=>r.id===input.id)
    if (!row) throw Error('Missing detail for record '+input.id)
    if (row.source==='chat') return {...row,nodeId:'',callId:'chat-'+row.id,fromTrace:false,
      params:{url:'https://shop.test/'},result:{page:'main',ready:true}}
    return {...row, nodeId:'node-1', callId:'call-'+row.id, fromTrace:true,
      params:{selector:'#search-vessel',page:row.page},result:{code:'ELEMENT_NOT_FOUND',
        message:row.error,candidates:'schedule-'.repeat(120)+'last-candidate'}}
  }
  if (action === 'browserHistoryDelete') {
    const before = records.length
    for (let i=before-1; i>=0; --i) if (input.all || input.ids?.includes(records[i].id)) records.splice(i,1)
    return {deleted:before-records.length}
  }
  throw Error('Unexpected studio action: '+action)
}

const browser = await chromium.launch({channel:process.env.ZS_BROWSER || 'chrome',headless:true})
const page = await browser.newPage({viewport:{width:1280,height:810},serviceWorkers:'block'})
const errors = []
page.setDefaultTimeout(5000)
page.on('pageerror', error=>errors.push(error.message))
const origin = 'https://browser-history.test'
await page.route('**/*',async route=>{
  const req = route.request()
  if (req.url()===origin+'/') return route.fulfill({contentType:'text/html',body:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui,sans-serif;color:#192337"><main class="zs-main" style="height:100vh"></main></body>'})
  if (req.url()===origin+'/api/zhishu/studio' && req.method()==='POST') {
    try { return await route.fulfill({json:studio(req.postDataJSON())}) }
    catch (e) { errors.push(e.message); return route.abort() }
  }
  errors.push('Unexpected URL: '+req.url())
  return route.abort()
})

const button = (name,scope=page) => scope.getByRole('button',{name,exact:true})
const filter = name => page.getByLabel(name,{exact:true})
const select = id => page.getByRole('checkbox',{name:'选择记录 '+id,exact:true})
const dialog = page.locator('dialog[open]')
async function layout(name, target=page.locator('main')) {
  if (process.env.ZHISHU_SCREENSHOTS) {
    await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'browser-history-'+name+'.png')})
  }
  const overflow = await target.evaluate(el=>el.scrollWidth-el.clientWidth)
  assert.equal(overflow,0,'Horizontal overflow: '+name+' (+'+overflow+' px)')
}

try {
  await page.goto(origin)
  for (const file of compiled.outputFiles) {
    if (file.path.endsWith('.js')) await page.addScriptTag({content:file.text})
    else await page.addStyleTag({content:file.text})
  }
  await page.getByRole('heading',{name:'浏览器管理'}).waitFor()
  await page.getByRole('status').filter({hasText:'Chrome 已连接'}).waitFor()
  await page.getByText('扩展版本 v0.5.35').waitFor()
  await select(1).waitFor()
  const history = page.getByRole('table',{name:'调用记录'})
  const displayed = await history.innerText()
  for (const label of ['工作流','船期查询','主会话','打开标签页','点击','输入文本','shop.test']) assert(displayed.includes(label),label)
  assert.doesNotMatch(displayed,/\b(?:open_tab|browser\.click)\b/)
  await layout('desktop')
  await button('连接详情').click()
  await dialog.getByText('Chrome 已连接',{exact:true}).waitFor()
  await button('完成',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await button('下一页').click()
  await select(35).waitFor()
  assert(!await select(1).isVisible())
  await filter('全选本页').check()
  assert(await select(35).isChecked())
  await button('上一页').click()
  await select(1).waitFor()
  assert(!await select(1).isChecked())
  assert(await button('删除选中').isDisabled())

  await filter('来源').selectOption('chat')
  await select(1).waitFor({state:'hidden'})
  await select(2).waitFor()
  await history.getByText('shop.test').click()
  await dialog.getByText('主会话',{exact:true}).waitFor()
  await dialog.getByText('仅显示本地摘要。').waitFor()
  assert.match(await dialog.innerText(),/chat-2/)
  await button('关闭',dialog).click()
  await filter('来源').selectOption('workflow')
  await select(1).waitFor()
  await filter('工作流').selectOption(shipping.id)
  await filter('动作').selectOption('click')
  await filter('状态').selectOption('failed')
  await filter('网站域名').fill('port.test')
  await page.getByText('共 1 条',{exact:true}).waitFor()
  await select(1).waitFor()
  const query = requests.findLast(req=>req.action==='browserHistory')
  assert.deepEqual([query.source,query.workflowId,query.domain,query.actionName,query.status],
    ['workflow',shipping.id,'port.test','click','failed'])
  assert.equal(await page.getByRole('checkbox',{name:/^选择记录 /}).count(),1)
  await page.setViewportSize({width:375,height:740})
  await layout('narrow')
  await button('详情').click()
  await dialog.getByText(/#search-vessel/).waitFor()
  await dialog.getByText('详情来自工作流执行追踪。').waitFor()
  assert.match(await dialog.innerText(),/ELEMENT_NOT_FOUND/)
  assert.equal(requests.findLast(row=>row.action==='browserHistoryDetail').id,1)
  assert(!await dialog.getByText(/last-candidate/).isVisible())
  await button('展开全部',dialog).click()
  await dialog.getByText(/last-candidate/).waitFor()
  await layout('detail',dialog)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})

  await select(1).check()
  const remove = page.getByRole('button',{name:/删除选中/})
  await remove.click()
  await dialog.getByRole('heading',{name:'删除选中记录'}).waitFor()
  await button('取消',dialog).click()
  assert.equal(deletions().length,0)
  assert(await select(1).isChecked())
  await remove.click()
  await button('确认删除',dialog).click()
  await page.getByText('没有匹配的调用记录').waitFor()
  assert.deepEqual(deletions(),[{action:'browserHistoryDelete',ids:[1]}])
  await button('重置筛选').click()
  await select(2).waitFor()
  assert(!await select(1).isVisible())
  await layout('narrow-list')
  await filter('工作流').selectOption(shipping.id)
  await page.getByText('共 4 条',{exact:true}).waitFor()
  await filter('全选本页').check()
  await remove.click()
  await button('确认删除',dialog).click()
  await page.getByText('没有匹配的调用记录').waitFor()
  assert.equal(await filter('工作流').inputValue(),shipping.id,'A workflow without any calls still has an active filter')
  await button('重置筛选').click()
  await select(2).waitFor()
  await button('清空记录').click()
  await dialog.getByRole('heading',{name:'清空记录'}).waitFor()
  await button('取消',dialog).click()
  assert.equal(deletions().length,2)
  await button('清空记录').click()
  await button('确认删除',dialog).click()
  await page.getByText('最近 72 小时暂无浏览器调用').waitFor()
  assert.deepEqual(deletions().at(-1),{action:'browserHistoryDelete',all:true})
  assert.equal(records.length,0)
  assert.deepEqual(errors,[])
  console.log('Browser history: connection, pagination, workflow/chat, combined filters, details, delete, clear and narrow layout verified.')
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,1000))
  throw error
} finally {
  await browser.close()
}
