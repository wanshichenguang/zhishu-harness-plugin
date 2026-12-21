/** Run with the Harness web client's node_modules path if React isn't installed at the plugin root. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { unzipSync, zipSync } from 'fflate'

const compiled = await build({
  stdin: { resolveDir:process.cwd(), loader:'jsx', contents:[
    'import {createRoot} from "react-dom/client"',
    'import {LocalWorkflows, studioZh} from "./src/studio.jsx"',
    'import {RunLogDialog} from "./src/logs.jsx"',
    'import {businessZh} from "./src/business.jsx"',
    'import {zh} from "./src/editor/locales.ts"',
    'import {readUploads} from "./src/editor/previewUploads.ts"',
    'window.readUploads=readUploads',
    'import "./src/style.css"',
    'const labels = {...businessZh,...studioZh,close:"关闭"}',
    'const root=createRoot(document.querySelector("main"))',
    'window.hosted=()=>root.render(<RunLogDialog hosted row={window.draft} t={k=>labels[k]??k} close={()=>root.unmount()}/>)',
    'root.render(<LocalWorkflows t={k=>labels[k]??k} editorT={k=>zh[k]} setEditing={()=>{}} recovered={window.draft}/>)',
  ].join('\n') },
  write:false, bundle:true, jsx:'automatic', target:'es2022', outfile:'test.js',
  define:{'process.env.NODE_ENV':'"production"',__ZHISHU_ATLAS_WORKER__:'null'},
  alias:process.argv[2]?{react:resolve(process.argv[2],'react'),'react-dom':resolve(process.argv[2],'react-dom')}:undefined,
})
const browser = await chromium.launch({channel:process.env.ZS_BROWSER || 'chrome'})
const page = await browser.newPage({viewport:{width:1280,height:875}})
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', e=>errors.push(e.message))
const requests = []
const xlsx = Buffer.from(zipSync({
  'xl/worksheets/sheet1.xml':Buffer.from('<worksheet><row><c r="B1" t="inlineStr"><is><t>月销量</t></is></c><c r="C1"><v>128</v></c></row></worksheet>'),
}))
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+sJWoAAAAASUVORK5CYII=', 'base64')
const files = [
  {id:'txt',name:'月报.txt',size:6,environment:'local'},
  {id:'png',name:'图表.png',size:image.length,environment:'local'},
  {id:'duplicate',name:'月报.txt',size:7,environment:'sandbox'},
]
const graph = {
  nodes:['start','dsh-agent','answer'].map((type,index)=>({
    type:'custom', id:['start','agent','answer'][index], position:{x:40+index*310,y:180}, data:[
      {type,title:'开始',variables:[{variable:'doc',label:'源文档',type:'file',allowed_file_types:['document']},
        {variable:'other',label:'补充资料',type:'file-list',max_length:2}]},
      {type,title:'Agent',task:'{{#sys.files#}} {{#start.doc#}} {{#start.other#}}',resources:{},execution:{environment:'sandbox',sandbox:'platform'},model:{provider:'platform',name:'model'}},
      {type,title:'回复',answer:'{{#agent.text#}}',variables:[]},
    ][index],
  })),
  edges:[['start','agent'],['agent','answer']].map(([source,target])=>({id:source,type:'custom',source,target,sourceHandle:'source',targetHandle:'target'})),
}
const draft = {id:'qa',name:'报表助手',document:{kind:'app',version:'0.7.0',app:{name:'报表助手',mode:'advanced-chat'},
  workflow:{graph,environment_variables:[],conversation_variables:[],features:{file_upload:{enabled:true}}}}}
const result = {state:'succeeded',events:[],outputs:{answer:'报告生成完毕。'},artifacts:files}
const versions=[{id:'latest',created:1700000000000},{id:'earlier',created:1600000000000}]
const running={state:'running',events:[
  {name:'NodeRunStartedEvent',time:Date.now()-2000,data:{id:'first',node_id:'start',node_title:'开始'}},
  {name:'NodeRunSucceededEvent',time:Date.now()-1998,data:{id:'first',node_id:'start',node_title:'开始',node_run_result:{outputs:{}}}},
  {name:'NodeRunStartedEvent',time:Date.now()-1995,data:{id:'second',node_id:'agent',node_title:'Agent'}},
  {name:'NodeActivity',data:{id:'second',phase:'callingTool',round:2,limit:20,tool:'read_file'}},
]}
const record = {id:'r1',conversation_id:'test',created_at:123,question:'生成月报',state:'succeeded',answer:result.outputs.answer}
const reportPath = 'outputs/第一轮/汇总 #1.xlsx'
await page.route('https://test.local/**', async route=>{
  if (route.request().method()==='GET') return route.fulfill({contentType:'text/html',body:'<body style="margin:0;font-family:sans-serif"><main style="height:100vh" class="zs-main"></main></body>'})
  const body = route.request().postDataJSON()
  requests.push(body)
  if (body.path?.endsWith('/artifacts.zip')) return route.fulfill({body:Buffer.from(zipSync({'汇总 #1.xlsx':xlsx,'error.docx':new Uint8Array()})),contentType:'application/zip'})
  if (body.path?.includes('/artifact?')) {
    const path = new URLSearchParams(body.path.split('?')[1]).get('path')
    return route.fulfill({json:{path,data:path===reportPath?xlsx.toString('base64'):''}})
  }
  if (body.path?.endsWith('/events')) return route.fulfill({contentType:'text/event-stream',body:'event: status\ndata: '+JSON.stringify(record)+'\n\n'})
  if (body.path?.includes('/costs?')) return route.fulfill({json:{items:[]}})
  if (body.path?.includes('/runs?')) return route.fulfill({json:{items:[{...record,artifacts:[{path:reportPath,size:xlsx.length},{path:'error.docx',size:0}]}]}})
  if (body.action==='stream') return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(result)+'\n\n'})
  const text = body.file==='txt'?'原文':'内容2'
  const data = (body.file==='png'?image:Buffer.from(text)).toString('base64')
  await route.fulfill({json:{
    list:{models:[{id:'model',name:'测试模型',input:['image']}],installed:[
      {local:'demo',name:'报表技能',kind:'skill'}, {local:'stats',name:'统计服务',kind:'mcp'},
      {local:'docs',name:'文档服务',kind:'mcp'}, {local:'http',name:'月度数据',kind:'tool'},
    ],drafts:[draft,{id:'report',name:'生成图表'}]},
    versions,openVersion:{...draft,version:body.version},runVersion:'local',open:draft,
    plugins:[],debug:'r'+requests.filter(item=>item.action==='debug').length,
    artifact:{id:body.file,data},logs:{items:[record]},trace:{...record,...result},revealArtifact:{directory:'output'},
  }[body.action] ?? {items:[],rerank_models:[]}})
})
try {
  await page.goto('https://test.local/')
  await page.evaluate(value=>{ window.draft=value },draft)
  for (const output of compiled.outputFiles) {
    if (output.path.endsWith('.js')) await page.addScriptTag({content:output.text})
    else await page.addStyleTag({content:output.text})
  }
  await page.locator('.zs-bar').getByText('预览',{exact:true}).click()
  const boundaries = await page.evaluate(async()=>{
    const file=(name,size)=>new File([new Uint8Array(size)],name)
    const MiB = 1024*1024
    async function upload(...files) {
      try {
        const data = await window.readUploads([{field:{type:'file-list',variable:'source'},files}],key=>key)
        return data.map(item=>item.data.length)
      } catch (error) { return error.message.split(' ')[0] }
    }
    return [
      await upload(file('picture.PNG',20*MiB+1)),
      await upload(file('doc.csv',100*MiB+1)),
      await upload(file('doc.csv',90*MiB),file('image.jpg',10*MiB+1)),
      await upload(file('doc.csv',80*MiB),file('image.webp',20*MiB)),
    ]
  })
  assert.deepEqual(boundaries,['imageTooLarge','fileTooLarge','filesTooLarge',[80,20].map(size=>Math.ceil(size*1024*1024/3)*4)])
  const composer = page.locator('.zs-composer')
  const first = composer.locator('[name=doc]'), second = composer.locator('[name=other]')
  const attachment = name=>({name,mimeType:'text/plain',buffer:Buffer.from('测试')})
  assert.equal(await first.getAttribute('multiple'),null)
  await second.setInputFiles(['one.txt','two.txt','three.txt'].map(attachment))
  await composer.getByRole('button',{name:'发送'}).click()
  await page.getByRole('alert').filter({hasText:'2'}).waitFor()
  assert.equal(requests.some(item=>item.action==='debug'),false)
  await first.setInputFiles(attachment('input.txt'))
  await second.setInputFiles(['one.txt','two.txt'].map(attachment))
  await composer.locator('.zs-sendbar input[type=file]').setInputFiles({name:'image.png',mimeType:'image/png',buffer:image})
  await composer.locator('img').waitFor()
  await composer.getByRole('button',{name:'发送'}).click()
  const delivery = page.locator('.zs-transcript .zs-delivery').first()
  await delivery.locator('img').waitFor()
  const debug = requests.find(item=>item.action==='debug')
  assert.deepEqual(debug.files.map(file=>file.variable),['sys_files','doc','other','other'])
  assert.deepEqual(debug.inputs,{'sys.query':'请查看附件'})
  assert.equal(await first.inputValue(),'')
  if (process.env.ZHISHU_SCREENSHOTS) await page.locator('.zs-debug').screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'preview-files.png')})
  await delivery.getByRole('button',{name:'预览 月报.txt'}).first().click()
  await delivery.locator('dialog[open] pre').getByText('原文').waitFor()
  await page.keyboard.press('Escape')
  await delivery.locator('img').click()
  await delivery.locator('dialog[open] img').waitFor()
  assert.equal(await page.locator('.zs-zoom').count(),0)
  await page.keyboard.press('Escape')
  const zipped = page.waitForEvent('download')
  await delivery.getByRole('button',{name:'全部下载'}).click()
  const archive = unzipSync(await readFile(await (await zipped).path()))
  assert.deepEqual(Object.keys(archive),['月报.txt','图表.png','2-月报.txt'])
  assert.equal(Buffer.from(archive['2-月报.txt']).toString(),'内容2')
  await composer.locator('.zs-write textarea').fill('下一轮')
  await composer.getByRole('button',{name:'发送'}).click()
  await page.locator('.zs-transcript .zs-delivery').nth(1).waitFor()
  await delivery.getByRole('button',{name:'打开所在目录 月报.txt'}).first().click()
  await page.locator('.zs-bar').getByText('运行日志',{exact:true}).click()
  const logs = page.locator('.zs-logs .zs-delivery')
  await logs.waitFor()
  assert.equal(requests.find(item=>item.action==='revealArtifact').run,'r1')
  const saved = page.waitForEvent('download')
  await logs.getByRole('button',{name:'下载 月报.txt'}).first().click()
  assert.equal(await readFile(await (await saved).path(),'utf8'),'原文')
  await page.keyboard.press('Escape')
  await page.locator('.zs-debug').getByRole('button',{name:'关闭',exact:true}).click()
  await page.locator('.react-flow__node[data-id=agent]').click()
  await page.getByText('支持看图',{exact:true}).waitFor()
  await page.locator('[role=tabpanel]').getByText('images',{exact:true}).waitFor()
  const sandbox = page.locator('details').filter({has:page.getByText('沙盒工具',{exact:false})})
  assert.equal(await sandbox.getAttribute('open'),null)
  await sandbox.locator('summary').click()
  const switches = sandbox.getByRole('switch')
  assert.deepEqual(await switches.evaluateAll(list=>list.map(input=>input.checked)),[true,true,true,false,false])
  await sandbox.getByRole('switch',{name:'Agent 团队'}).check()
  await sandbox.getByRole('switch',{name:'读取文件'}).check()
  await sandbox.getByRole('switch',{name:'终端'}).uncheck()
  if (process.env.ZHISHU_SCREENSHOTS) await sandbox.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'sandbox-tools.png')})
  await page.getByRole('button',{name:'这台电脑'}).click()
  assert.equal(await sandbox.count(),0)
  const local = page.locator('details').filter({has:page.getByText('本机工具',{exact:false})})
  assert.equal(await local.getAttribute('open'),null)
  assert.equal(await local.locator('summary span').innerText(),'2 / 5')
  await local.locator('summary').click()
  const localSwitches = local.getByRole('switch')
  const localState = () => localSwitches.evaluateAll(list=>list.map(input=>input.checked))
  assert.deepEqual(await localState(),[false,true,true,false,false])
  if (process.env.ZHISHU_SCREENSHOTS) await local.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-tools.png')})
  assert.deepEqual(await localSwitches.evaluateAll(list=>list.map(input=>input.labels[0].textContent)),
    ['终端','编辑文件','查看图片','读取文件','Agent 团队'])
  const terminal = local.getByRole('switch',{name:'终端'})
  const reader = local.getByRole('switch',{name:'读取文件'})
  await local.getByRole('switch',{name:'编辑文件'}).uncheck()
  await local.getByRole('switch',{name:'查看图片'}).uncheck()
  await local.getByRole('switch',{name:'Agent 团队'}).check()
  await page.getByRole('button',{name:/添加能力/}).click()
  const skills = page.getByRole('dialog',{name:'添加能力'})
  await skills.getByRole('checkbox',{name:/报表技能/}).check()
  for (const [category,names] of [['MCP',['统计服务','文档服务']],['工具',['月度数据']],['工作流',['生成图表']]]) {
    await skills.getByRole('button',{name:category,exact:true}).click()
    for (const name of names) await skills.getByRole('checkbox',{name:new RegExp(name)}).check()
  }
  await skills.getByRole('button',{name:'关闭'}).click()
  const capabilities = page.getByRole('region',{name:'能力',exact:true})
  const mode = name => capabilities.getByRole('combobox',{name:'调用方式 · '+name})
  assert.deepEqual(await capabilities.getByRole('combobox').evaluateAll(rows=>rows.map(row=>row.value)),Array(4).fill('direct'))
  await mode('统计服务').selectOption('deferred')
  await mode('月度数据').selectOption('deferred')
  await mode('生成图表').selectOption('deferred')
  assert.equal(await mode('文档服务').inputValue(),'direct')
  if (process.env.ZHISHU_SCREENSHOTS) await capabilities.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'deferred-tools.png')})
  await mode('月度数据').selectOption('direct')
  await capabilities.getByRole('button',{name:'移除 生成图表'}).click()
  assert.deepEqual(await localState(),[true,false,false,true,true])
  await terminal.uncheck()
  const warning = page.getByRole('alert').filter({hasText:'已挂载技能'})
  assert.equal(await warning.count(),0)
  await reader.uncheck()
  await warning.waitFor()
  await page.getByRole('button',{name:'平台沙盒'}).click()
  assert.equal(await local.count(),0)
  await page.getByRole('button',{name:'这台电脑'}).click()
  await local.locator('summary').click()
  assert.deepEqual(await localState(),[false,false,false,false,true])
  await local.getByRole('button',{name:'读取文件 · 恢复跟随技能'}).click()
  assert.equal(await warning.count(),0)
  assert.deepEqual(await localState(),[false,false,false,true,true])
  await local.getByRole('button',{name:'终端 · 恢复跟随技能'}).click()
  assert.deepEqual(await localState(),[true,false,false,true,true])
  await page.getByRole('button',{name:'移除 报表技能'}).click()
  assert.deepEqual(await localState(),[false,false,false,false,true])
  await terminal.check()
  await page.getByRole('button',{name:'平台沙盒'}).click()
  await sandbox.locator('summary').click()
  assert.deepEqual(await switches.evaluateAll(list=>list.map(input=>input.checked)),[false,true,true,true,true])
  await page.getByText('+ 插入文件变量').click()
  await page.locator('[role=dialog]').getByText('doc',{exact:true}).click()
  await page.getByRole('button',{name:'运行此步骤'}).click()
  const step = page.locator('[role=dialog]')
  assert.equal(await step.locator('input[type=file]').count(),3)
  await step.locator('[name="start.doc"]').setInputFiles(attachment('单步.txt'))
  await step.getByText('开始运行',{exact:true}).click()
  await page.locator('.zs-debug .zs-delivery').waitFor()
  assert.equal(requests.filter(item=>item.action==='debug').at(-1).files[0].variable,'doc')
  const savedAgent = requests.filter(item=>item.action==='save').at(-1).document.workflow.graph.nodes.find(node=>node.id==='agent')
  assert.deepEqual(savedAgent.data.sandbox_tools,{terminal:false,edit:true,view_image:true,read_file:true,team:true})
  assert.deepEqual(savedAgent.data.local_tools,{terminal:true,edit:false,view_image:false,team:true})
  assert.deepEqual(savedAgent.data.resources.mcp,['stats','docs'])
  assert.deepEqual(savedAgent.data.resources.tool,['http'])
  assert.deepEqual(savedAgent.data.resources.workflow,[])
  assert.deepEqual(savedAgent.data.deferred_resources,['stats'])
  await page.locator('.zs-debug').getByRole('button',{name:'关闭',exact:true}).click()
  await page.locator('.zs-bar').getByText('预览',{exact:true}).click()
  await page.evaluate(frame=>{
    const original=window.fetch
    window.fetch=(url,init)=>{
      if(url==='/api/zhishu/studio' && JSON.parse(init.body).action==='stream'){
        window.fetch=original
        return new Response(new ReadableStream({start(controller){
          controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(frame)+'\n\n'))
          window.endRun=()=>controller.close()
        }}))
      }
      return original(url,init)
    }
  },running)
  await composer.locator('textarea').fill('进度测试')
  await composer.locator('textarea').press('Enter')
  await page.locator('.zs-trace').getByText(/轮次 2\/20 · 调用工具 · read_file/).waitFor()
  await page.locator('[data-run-edge="running"]').waitFor({state:'attached'})
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'flow-preview.png')})
  await page.getByRole('button',{name:'展开预览'}).click()
  assert((await page.locator('.zs-debug').boundingBox()).width>1100)
  await page.getByRole('button',{name:'收起预览'}).click()
  await page.evaluate(()=>window.endRun())
  await page.locator('[data-run-edge="failed"]').waitFor({state:'attached'})
  await page.locator('.zs-bar').getByRole('button',{name:'返回'}).click()
  await page.locator('.zs-workflow-card').first().getByRole('button',{name:'本地运行'}).click()
  await page.getByLabel('选择本地版本').selectOption('earlier')
  await page.locator('.zs-local-app[data-version=earlier]').waitFor()
  await page.locator('.zs-local-app .zs-write textarea').fill('运行旧版本')
  await page.locator('.zs-local-app .zs-write textarea').press('Enter')
  await page.locator('.zs-local-app').getByText(result.outputs.answer).waitFor()
  assert((await page.locator('.zs-local-app .zs-debug').boundingBox()).width>780)
  assert.equal(requests.find(item=>item.action==='runVersion').version,'earlier')
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-version.png')})
  await page.evaluate(()=>window.hosted())
  const hostedZip = page.waitForEvent('download')
  await logs.getByRole('button',{name:'全部下载'}).click()
  assert.equal(unzipSync(await readFile(await (await hostedZip).path()))['汇总 #1.xlsx'].length,xlsx.length)
  assert(!requests.some(item=>item.path?.endsWith('/artifacts')))
  await logs.getByRole('button',{name:'预览 汇总 #1.xlsx'}).click()
  await logs.locator('dialog[open] pre').getByText('月销量 128').waitFor()
  assert.equal(await logs.getByRole('button',{name:/打开所在目录/}).count(),0)
  await page.keyboard.press('Escape')
  await logs.getByRole('button',{name:'预览 error.docx'}).click()
  await logs.locator('dialog[open] pre').getByText(/请下载后打开/).waitFor()
  await logs.locator('dialog[open]').getByRole('button',{name:'下载',exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log('Verified sandbox tool defaults and persistence, 100/20 MiB upload boundaries, previews, ZIP, per-turn files, single-step input and hosted Office fallback.')
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-1200))
  throw error
} finally { await browser.close() }
