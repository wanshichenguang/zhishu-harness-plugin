/** Run with the Harness web client's node_modules path if React isn't installed at the plugin root. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { unzipSync, zipSync } from 'fflate'
import { checkLargeWorkflow } from './ui-large.mjs'

const compiled = await build({
  loader: { '.png': 'dataurl' },
  stdin: { resolveDir:process.cwd(), loader:'jsx', contents:[
    'import {createRoot} from "react-dom/client"',
    'import {LocalWorkflows, studioZh} from "./src/studio.jsx"',
    'import {RunLogDialog} from "./src/logs.jsx"',
    'import {businessZh} from "./src/business.jsx"',
    'import {LocalResources} from "./src/resources.jsx"',
    'import {zh} from "./src/editor/locales.ts"',
    'import {WorkflowEditor} from "./src/editor/WorkflowEditor.tsx"',
    'import {EditorStore} from "./src/editor/store.ts"',
    'import {readUploads} from "./src/editor/previewUploads.ts"',
    'window.readUploads=readUploads',
    'import "./src/style.css"',
    'const labels = {...businessZh,...studioZh,close:"关闭"}',
    'const root=createRoot(document.querySelector("main"))',
    'window.renderNodes=(doc,readonly)=>{',
    '  const store=window.editor=new EditorStore(doc)',
    '  store.select("agent")',
    '  root.render(<div className="zs-studio"><WorkflowEditor store={store} t={k=>zh[k]} readonly={readonly}/></div>)',
    '}',
    'window.mcp=()=>root.render(<div className="zs-page"><LocalResources kind="mcp" query="" t={k=>labels[k]??k} Glyph={()=>null}/></div>)',
    'window.skills=()=>root.render(<div className="zs-page"><LocalResources key="skills" kind="skill" harnessSkills={async()=>({skills:[]})} query="" t={k=>labels[k]??k} Glyph={()=>null}/></div>)',
    'window.hosted=()=>root.render(<RunLogDialog hosted row={window.draft} t={k=>labels[k]??k} close={()=>root.unmount()}/>)',
    'window.renderDraft=draft=>root.render(<LocalWorkflows key={draft.id} t={k=>labels[k]??k} editorT={k=>zh[k]} setEditing={()=>{}} recovered={draft}/>)',
    'window.renderDraft(window.draft)',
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
const draft = {id:'qa',name:'测试发布agent',document:{kind:'app',version:'0.7.0',app:{name:'测试发布agent',mode:'advanced-chat'},
  workflow:{graph,environment_variables:[],conversation_variables:[],features:{file_upload:{enabled:true}}}}}
const result = {state:'succeeded',events:[],outputs:{answer:'报告生成完毕。'},artifacts:files}
let published='latest'
const running={state:'running',events:[
  {name:'NodeRunStartedEvent',time:Date.now()-2000,data:{id:'first',node_id:'start',node_title:'开始'}},
  {name:'NodeRunSucceededEvent',time:Date.now()-1998,data:{id:'first',node_id:'start',node_title:'开始',node_run_result:{outputs:{}}}},
  {name:'NodeRunStartedEvent',time:Date.now()-1995,data:{id:'second',node_id:'agent',node_title:'Agent'}},
  {name:'NodeActivity',data:{id:'second',phase:'callingTool',round:2,limit:20,tool:'read_file'}},
]}
const record = {id:'r1',conversation_id:'test',created_at:123,question:'生成月报',state:'succeeded',answer:result.outputs.answer}
const greeting={id:'greeting',runId:'greeting',query:'你好',text:'你好！有什么可以帮你的吗？',state:'succeeded',traces:[
  {id:'start',node_title:'开始',state:'succeeded',activity:[],start:1000,elapsed:1},
  {id:'agent',node_title:'Agent',state:'succeeded',activity:[],start:1001,elapsed:1298,
    hasResult:true,agentRounds:[{attempt:1,round:1,started:1001,elapsed:1298,callIndices:[],hasContent:true}]},
  {id:'answer',node_title:'回复',state:'succeeded',activity:[],start:2299,elapsed:1},
]}
const llmTurn={...greeting,id:'summary',runId:'summary',query:'介绍自己',traces:[
  greeting.traces[0],
  {id:'llm',node_title:'LLM',state:'succeeded',activity:[],start:1001,elapsed:1298,
    agentRounds:[{attempt:1,round:1,started:1001,elapsed:1298,callIndices:[]}]},
  greeting.traces[2],
]}
const browserStep={id:'scan',node_id:'scan',node_title:'固定读取报表'}
const fixedActions=[
  {id:'scan',phase:'callingTool',tool:'浏览器',kind:'zhishu_browser.read',callIndex:99,hint:'1/1 · main · .report'},
  {id:'scan',phase:'toolDone',tool:'浏览器',kind:'zhishu_browser.read',elapsed:31},
]
const reports={id:'old-run',runId:'old-run',query:'汇总本月报表',text:'上次共处理 6 份报表。',state:'succeeded',traces:[
  {...browserStep,state:'succeeded',start:1000,elapsed:31,activity:fixedActions},
  {id:'data',node_title:'报表',state:'succeeded',start:1031,elapsed:10,activity:[],node_run_result:{outputs:{steps:[{name:'指标'}]}}},
]}
const reportPath = 'outputs/第一轮/汇总 #1.xlsx'
const liveCall={name:'zhishu_browser',arguments:{action:'read',page:'main',selector:'.report'}}
let liveLog,backgroundChat
const connection={state:'unconfigured',version:'1.0.1',path:'/Users/test/.dsh/zhishu/browser-extension'}
await page.route('https://test.local/**', async route=>{
  if (route.request().method()==='GET') return route.fulfill({contentType:'text/html',body:'<body style="margin:0;font-family:sans-serif"><main style="height:100vh" class="zs-main"></main></body>'})
  const body = route.request().postDataJSON()
  requests.push(body)
  if(body.action==='reviewTools'){
    const parameters={type:'object',properties:{reference:{type:'string',readOnly:true},memo:{type:'string'}}}
    const tools=body.id==='stats' ? [
      {name:'create_order',description:'创建订单',parameters},
      {name:'cancel_order',description:'撤销订单',parameters},
      ...Array.from({length:6},(_,i)=>({name:'query_'+i,parameters})),
    ] : [{name:'send_report',parameters}]
    return route.fulfill({json:tools})
  }
  if(backgroundChat){
    if(body.action==='openLocal')return route.fulfill({json:{...draft,version:published,activeConversation:'background'}})
    if(body.action==='localChats')return route.fulfill({json:{items:[
      {id:'background',state:'running',title:'后台查询',updated:Date.now()},
      {id:'old-chat',state:'failed',title:'后台查询',updated:Date.now()-17000},
    ]}})
    if(body.action==='localTurns')return route.fulfill({json:{id:body.conversation,items:[
      {id:'background-run',runId:'background-run',query:'后台查询',state:'running'},
    ]}})
  }
  if(liveLog){
    if(body.action==='logs')return route.fulfill({json:body.before
      ?{items:[{...record,id:'earlier-run',conversation_id:'earlier',created_at:101,question:'更早的会话'}]}
      :{items:[liveLog.row,record],more:true,next:record.id}})
    if(body.action==='liveLogs')return route.fulfill({json:{items:liveLog.row.state==='running'?[liveLog.row]:[]}})
    if(body.action==='trace'&&body.run===liveLog.row.id)return route.fulfill({json:{...liveLog.row,steps:[{
      id:'agent-exec',title:'Agent',state:liveLog.row.state,attempts:[{service:'agent',rounds:liveLog.rounds}],
    }]}})
    if(body.action==='toolCall'&&body.run===liveLog.row.id)return route.fulfill({json:{...liveCall,result:{text:'匹配到三条报价'}}})
  }
  if(body.action==='savedStep'&&body.run==='greeting')return route.fulfill({json:body.round?
    {reasoning:'本轮思考详情'}:{outputs:{text:'该节点完整输出'}}})
  if(body.action==='toolCall'&&body.run==='old-run')return route.fulfill({json:{...liveCall,result:{page:'main',field:'report',value:'本月报表 6 份'}}})
  if(body.action==='toolCall')return route.fulfill({json:liveCall})
  if(body.action==='browserSetup'&&connection.state==='unconfigured')connection.state='waiting'
  if(body.action==='browserStatus'||body.action==='browserSetup')return route.fulfill({json:connection})
  if (body.path?.endsWith('/artifacts.zip')) return route.fulfill({body:Buffer.from(zipSync({'汇总 #1.xlsx':xlsx,'error.docx':new Uint8Array()})),contentType:'application/zip'})
  if (body.path?.includes('/artifact?')) {
    const path = new URLSearchParams(body.path.split('?')[1]).get('path')
    return route.fulfill({json:{path,data:path===reportPath?xlsx.toString('base64'):''}})
  }
  if(body.path==='/knowledge/collections?page_size=100')return route.fulfill({json:{total:101,items:Array.from({length:100},(_,i)=>({name:'知识库'+i,id:String(i+1)}))}})
  if(body.path==='/knowledge/collections?page_size=100&page=2')return route.fulfill({json:{total:101,items:[{id:'101',name:'跨页知识库'}]}})
  if(body.path?.endsWith('/events'))return route.fulfill({contentType:'text/event-stream',
    body:'event: workflow\ndata: '+JSON.stringify({seq:1,data:{index:0,node:{id:'start',title:'断流前步骤',state:'succeeded'}}})+'\n\n'})
  if(body.path?.endsWith('/events?after=1'))return route.fulfill({contentType:'text/event-stream',
    body:'event: workflow\ndata: '+JSON.stringify({seq:2,data:{index:1,node:{id:'end',title:'续接后步骤',state:'succeeded'}}})+
      '\n\nevent: status\ndata: '+JSON.stringify(record)+'\n\n'})
  if(body.path?.endsWith('/runs/r1'))return route.fulfill({json:record})
  if (body.path?.includes('/costs?')) return route.fulfill({json:{items:[]}})
  if (body.path?.includes('/runs?')) return route.fulfill({json:{items:[{...record,artifacts:[{path:reportPath,size:xlsx.length},{path:'error.docx',size:0}]}]}})
  if(body.action==='cloudUpload'&&body.id==='native-local'&&requests.filter(row=>row.action==='cloudUpload'&&row.id===body.id).length===1)
    return route.fulfill({status:503,json:{message:'测试 · 上传中断'}})
  if (body.action==='stream') return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(result)+'\n\n'})
  const text = body.file==='txt'?'原文':'内容2'
  const data = (body.file==='png'?image:Buffer.from(text)).toString('base64')
  await route.fulfill({json:{
    globalSkills:[{name:'native-example',description:'当前用户已安装的技能',discoveredOnly:true},
      {name:'zs-reports',modelInvocable:true},{name:'manual-only',modelInvocable:false}],
    skillImportPlan:{name:'native-example',files:['SKILL.md','references/test.md'],bytes:123,digest:'original'},
    skillImport:{local:'native-local'},
    resourceSummary:{kind:'skill',local:'native-local',slug:'native-example',name:'native-example',own:true,version:'1.0.0',
      ...(requests.filter(row=>row.action==='cloudUpload'&&row.id===body.id).length>=2?{id:'817'}:{})},
    cloudUpload:'ready',
    list:{models:[{id:'model',name:'测试模型',input:['image']}],installed:[
      {local:'demo',name:'报表技能',slug:'reports',kind:'skill'}, {local:'stats',name:'统计服务',kind:'mcp'},
      {local:'docs',name:'文档服务',kind:'mcp'}, {local:'http',name:'月度数据',kind:'tool'},
    ],drafts:[draft,{id:'report',name:'生成图表'}]},
    openLocal:body.known===published?{version:published}:{...draft,version:published},runVersion:'local',open:draft,
    localChats:{items:[
      {id:'greeting',title:greeting.query,updated:Date.now()},
      {id:'summary',title:llmTurn.query,updated:Date.now()},
      {id:'old-chat',title:'汇总本月报表',updated:Date.now()},
      {id:'previous',title:'查看季度收入趋势',updated:Date.now()-86400000},
    ]},
    localTurns:{id:body.conversation,items:[body.conversation==='greeting'?greeting:body.conversation==='summary'?llmTurn:reports]},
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
  assert((await page.locator('.zs-turn-identity').innerText()).includes(draft.name))
  await page.locator('.zs-user .zs-visitor').click()
  assert.equal(await page.locator('dialog.zs-zoom[open]').count(),0)
  await page.locator('.zs-question img').click()
  await page.locator('dialog.zs-zoom[open]').waitFor()
  await page.keyboard.press('Escape')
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
  const started=Date.now()-12000
  liveLog={
    row:{id:'live-run',conversation_id:record.conversation_id,question:'比较报价',created_at:started,state:'running',revision:5,modelCalls:1,toolCalls:2},
    rounds:[{started,elapsed:800,reasoning:'正在比较报价',calls:[{name:'zhishu_browser',kind:'zhishu_browser.read',callIndex:0,elapsed:120},
      {name:'zhishu_browser',kind:'zhishu_browser.observe',callIndex:1,elapsed:150}]}],
  }
  await page.locator('.zs-bar').getByText('运行日志',{exact:true}).click()
  const detail=page.locator('.zs-logs .zl-detail')
  await detail.getByText('1 次模型调用 · 2 次工具调用').waitFor()
  await page.locator('.zs-logs .zl-message[aria-pressed=true]').getByText('比较报价').waitFor()
  assert.equal(await detail.getByRole('button',{name:'删除运行记录'}).count(),0)
  await page.getByRole('button',{name:'加载更早的记录'}).click()
  await page.locator('.zl-list').getByText('更早的会话').waitFor()
  await detail.getByText(/模型第 1 轮/).click()
  await detail.locator('.zl-reasoning pre').getByText('正在比较报价').waitFor()
  await detail.locator('.zl-reasoning summary').click()
  assert.equal(requests.some(req=>req.action==='toolCall'&&req.run==='live-run'),false)
  await detail.getByText(/读取内容/).click()
  await detail.getByText(/匹配到三条报价/).waitFor()
  Object.assign(liveLog.row,{revision:6,modelCalls:2})
  liveLog.rounds.push({started:Date.now(),reasoning:'校对第二组价格',calls:[]})
  await detail.getByText(/模型第 2 轮 · 运行中/).waitFor()
  await detail.getByText(/模型第 2 轮 · 运行中/).click()
  await detail.locator('.zl-reasoning pre').getByText('校对第二组价格').waitFor()
  assert.equal(await detail.locator('.zl-reasoning[open]').count(),1)
  await detail.getByText(/匹配到三条报价/).waitFor()
  assert.equal(requests.filter(req=>req.action==='toolCall'&&req.run==='live-run').length,1)
  await page.locator('.zl-message').getByText('生成月报').click()
  await logs.waitFor()
  Object.assign(liveLog.row,{state:'cancelled',finished_at:Date.now()})
  await page.locator('.zl-message').getByText('已停止').waitFor()
  await page.locator('.zl-list').getByText('更早的会话').waitFor()
  assert.equal(await page.locator('.zl-message[aria-pressed=true]').getByText('生成月报').count(),1)
  await page.locator('.zl-message').getByText('比较报价').click()
  await detail.getByText('2 次模型调用 · 2 次工具调用').waitFor()
  await detail.getByRole('button',{name:'删除运行记录'}).waitFor()
  await page.keyboard.press('Escape')
  liveLog=null
  await page.locator('.zs-debug').getByRole('button',{name:'关闭',exact:true}).click()
  await page.locator('.react-flow__node[data-id=agent]').click()
  await page.getByText('支持看图',{exact:true}).waitFor()
  await page.locator('[role=tabpanel]').getByText('images',{exact:true}).waitFor()
  const browserTool=page.getByRole('switch',{name:'浏览器操作'})
  const browserSummary=page.locator('section[data-field=browser] summary')
  const keepTabs=page.getByRole('switch',{name:'运行结束后保留标签页'})
  const batchSize=page.getByRole('spinbutton',{name:'默认每批读取条数'})
  assert.equal(await browserTool.isChecked(),false)
  assert(!requests.some(item=>item.action==='browserStatus'))
  await browserSummary.click()
  assert(await keepTabs.isDisabled())
  assert(await batchSize.isDisabled())
  assert.equal(await batchSize.inputValue(),'12')
  await browserSummary.click()
  await browserTool.check()
  assert(!await keepTabs.isVisible())
  await browserSummary.click()
  assert(!await keepTabs.isChecked())
  await keepTabs.check()
  await batchSize.fill('25')
  await batchSize.press('Enter')
  await browserSummary.click()
  assert(!await keepTabs.isVisible())
  await browserSummary.click()
  assert(await keepTabs.isChecked())
  assert.equal(await batchSize.inputValue(),'25')
  const browserButton=page.getByRole('button',{name:'连接本机浏览器'})
  const browserDialog=page.locator('dialog.zs-browser-dialog[open]')
  await browserButton.click()
  await browserDialog.getByRole('button',{name:'准备扩展'}).click()
  await browserDialog.getByText(connection.path).waitFor()
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copied=value}}}))
  await browserDialog.getByRole('button',{name:'复制目录'}).click()
  assert.equal(await page.evaluate(()=>window.copied),connection.path)
  await page.evaluate(()=>{delete navigator.clipboard})
  connection.state='connected'
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await browserDialog.getByText('Chrome 已连接').waitFor()
  await browserDialog.getByRole('button',{name:'完成'}).click()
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
  assert(await browserTool.isChecked())
  assert(await keepTabs.isChecked())
  const disabledSave=page.waitForRequest(request=>{
    if(!request.url().endsWith('/api/zhishu/studio'))return false
    const data=request.postDataJSON()
    return data.action==='save'&&!('browser' in data.document.workflow.graph.nodes.find(n=>n.id==='agent').data)
  })
  await browserTool.uncheck()
  assert(!('browser_settings' in (await disabledSave).postDataJSON().document.workflow.graph.nodes.find(n=>n.id==='agent').data))
  assert(await keepTabs.isDisabled())
  await browserTool.check()
  assert(!await keepTabs.isChecked())
  assert.equal(await batchSize.inputValue(),'12')
  await batchSize.fill('100')
  await batchSize.blur()
  await keepTabs.check()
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
  await skills.getByRole('button',{name:'查看并导入'}).click()
  await skills.getByText('references/test.md').waitFor()
  await skills.getByRole('button',{name:'本地导入并挂载'}).click()
  const imported=skills.getByRole('checkbox',{name:/native-example/})
  await skills.locator('input[type=checkbox]:checked').waitFor()
  assert(await imported.isChecked())
  await imported.uncheck()
  assert.equal(requests.find(req=>req.action==='skillImport').digest,'original')
  assert(!requests.some(req=>req.action==='cloudUpload'))
  assert.equal(await skills.getByText('manual-only').count(),0)
  await skills.getByRole('checkbox',{name:/报表技能/}).check()
  for (const [category,names] of [['MCP',['统计服务','文档服务']],['工具',['月度数据']],['工作流',['生成图表']]]) {
    await skills.getByRole('button',{name:category,exact:true}).click()
    for (const name of names) await skills.getByRole('checkbox',{name:new RegExp(name)}).check()
  }
  await skills.getByRole('button',{name:'知识库',exact:true}).click()
  await skills.getByRole('checkbox',{name:/跨页知识库/}).waitFor()
  await skills.getByRole('button',{name:'关闭'}).click()
  const capabilities = page.getByRole('region',{name:'能力',exact:true})
  const mode = name => capabilities.getByRole('combobox',{name:'调用方式 · '+name})
  assert.deepEqual(await capabilities.getByRole('combobox').evaluateAll(rows=>rows.map(row=>row.value)),Array(4).fill('direct'))
  await mode('统计服务').selectOption('deferred')
  await mode('月度数据').selectOption('deferred')
  await mode('生成图表').selectOption('deferred')
  assert.equal(await mode('文档服务').inputValue(),'direct')
  if (process.env.ZHISHU_SCREENSHOTS) await capabilities.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'deferred-tools.png')})
  const review=page.getByRole('region',{name:'人机协作',exact:true})
  const heading=review.locator('summary')
  const reviewRequests=()=>requests.filter(item=>item.action==='reviewTools')
  const begin=async value=>{
    await review.getByRole('button',{name:'添加审核工具'}).click()
    await review.getByLabel('绑定工具').selectOption(value)
  }
  assert.equal(await review.locator('details').getAttribute('open'),null)
  await heading.click()
  assert.equal(reviewRequests().length,0)
  await begin('stats')
  const searchTools=review.getByRole('searchbox')
  await searchTools.waitFor()
  if (process.env.ZHISHU_SCREENSHOTS) await review.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'agent-review-picker.png')})
  await searchTools.fill('创建')
  await review.getByRole('checkbox',{name:/create_order/}).check()
  await searchTools.fill('撤销')
  await review.getByRole('checkbox',{name:/cancel_order/}).check()
  await review.getByRole('button',{name:'添加 2 个工具'}).click()
  await review.getByRole('button',{name:'统计服务 · create_order',exact:true}).click()
  const cardTitle=review.getByLabel('卡片标题')
  await cardTitle.fill('提交订单')
  await review.getByLabel('计数单位').fill('笔')
  assert(await review.getByLabel('可修改 · reference').isDisabled())
  await review.getByLabel('显示名称 · memo').fill('补充说明')
  await review.getByLabel('编辑方式 · memo').selectOption('textarea')
  await review.getByRole('button',{name:'统计服务 · cancel_order',exact:true}).click()
  assert.equal(await cardTitle.inputValue(),'')
  assert.equal(await review.getByLabel('显示名称 · memo').inputValue(),'')
  await cardTitle.fill('取消订单')
  await review.getByLabel('可修改 · memo').uncheck()
  await begin('http')
  await review.getByRole('button',{name:'添加 1 个工具'}).click()
  await cardTitle.fill('发送月报')
  await review.getByText('已配置 3 个工具').waitFor()
  if (process.env.ZHISHU_SCREENSHOTS) await review.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'agent-review.png')})
  await begin('stats')
  await review.getByRole('checkbox',{name:/create_order/}).waitFor()
  assert(await review.getByRole('checkbox',{name:/create_order/}).isDisabled())
  assert(await review.getByRole('checkbox',{name:/cancel_order/}).isDisabled())
  assert(await review.locator('option[value=http]').isDisabled())
  await review.getByRole('button',{name:'取消',exact:true}).click()
  await review.getByRole('button',{name:'移除审核 · 月度数据'}).click()
  await review.getByRole('button',{name:'确认移除审核'}).click()
  await heading.click()
  assert(!await cardTitle.isVisible())
  await heading.click()
  await review.getByRole('button',{name:/^统计服务 · create_order/}).click()
  assert.equal(await cardTitle.inputValue(),'提交订单')
  assert.equal(await review.getByLabel('编辑方式 · memo').inputValue(),'textarea')
  await heading.click()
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
  await page.getByRole('button',{name:/添加能力/}).click()
  await imported.click()
  await skills.getByRole('button',{name:'私有上传并挂载'}).click()
  await skills.getByText('测试 · 上传中断').waitFor()
  assert(!await imported.isChecked())
  await imported.click()
  await skills.getByRole('button',{name:'私有上传并挂载'}).click()
  await skills.locator('input[type=checkbox]:checked').waitFor()
  assert(await imported.isChecked())
  await imported.uncheck()
  assert.equal(requests.filter(req=>req.action==='skillImport').length,1)
  await skills.getByRole('button',{name:'关闭'}).click()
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
  assert.equal(savedAgent.data.browser,true)
  assert.deepEqual(savedAgent.data.browser_settings,{keep_tabs_open:true,read_batch_size:100})
  assert.deepEqual(savedAgent.data.sandbox_tools,{terminal:false,edit:true,view_image:true,read_file:true,team:true})
  assert.deepEqual(savedAgent.data.local_tools,{terminal:true,edit:false,view_image:false,team:true})
  assert.deepEqual(savedAgent.data.resources.mcp,['stats','docs'])
  assert.deepEqual(savedAgent.data.resources.tool,['http'])
  assert.deepEqual(savedAgent.data.tool_reviews,[
    {resource_id:'stats',tool_name:'create_order',title:'提交订单',unit:'笔',fields:[{key:'memo',label:'补充说明',widget:'textarea'}]},
    {resource_id:'stats',tool_name:'cancel_order',title:'取消订单',fields:[{key:'memo',editable:false}]},
  ])
  assert(!savedAgent.data.retry_config)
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
  await page.locator('.zs-process .zs-call').getByText('读取文件',{exact:true}).waitFor()
  await page.locator('.zs-trace').getByText('Agent',{exact:true}).click()
  assert.equal(await page.locator('.zs-trace [data-phase=callingTool]').count(),0)
  await page.locator('[data-run-edge="running"]').waitFor({state:'attached'})
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'flow-preview.png')})
  await page.getByRole('button',{name:'展开预览'}).click()
  assert((await page.locator('.zs-debug').boundingBox()).width>1100)
  await page.getByRole('button',{name:'收起预览'}).click()
  const previewCount=requests.filter(r=>r.action==='debug').length
  await page.evaluate(()=>window.endRun())
  await page.locator('.zs-debug article').last().getByText('报告生成完毕。',{exact:true}).waitFor()
  assert.equal(requests.filter(r=>r.action==='debug').length,previewCount)
  assert.equal(requests.findLast(r=>r.action==='stream').run,'r'+previewCount)
  assert.equal(requests.filter(r=>r.path==='/knowledge/collections?page_size=100&page=2').length>0,true)
  await page.locator('.zs-bar').getByRole('button',{name:'返回'}).click()
  const submitted=requests.filter(r=>r.action==='runVersion'||r.action==='stop').length
  async function openLocalFromCard(){
    const card=page.locator('.zs-workflow-card').first()
    await card.getByRole('button',{name:'管理草稿'}).click()
    const first=page.getByRole('menu').getByRole('menuitem').first()
    assert.equal(await first.textContent(),'本地运行')
    await first.click()
  }
  backgroundChat=true
  for(let attempt=0;attempt<2;attempt++){
    await page.evaluate(frame=>{
      const original=window.fetch
      window.fetch=(url,init)=>{
        if(url==='/api/zhishu/studio' && JSON.parse(init.body).action==='stream'){
          window.fetch=original
          window.restoredRun=JSON.parse(init.body).run
          return new Response(new ReadableStream({start(controller){
            controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(frame)+'\n\n'))
          }}))
        }
        return original(url,init)
      }
    },{...running,agentRounds:[
      {id:'second',attempt:1,round:1,started:started-2000,elapsed:600,reasoning:'检查第一组数据',callIndices:[]},
      {id:'second',attempt:1,round:2,started,reasoning:'正在核对已返回的报价',callIndices:[]},
    ]})
    await openLocalFromCard()
    await page.locator('.zs-local-history button[aria-current=true]').getByText('运行中').waitFor()
    await page.locator('.zs-local-app .zs-trace').getByText('Agent',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>window.restoredRun),'background-run')
    const rounds=page.locator('.zs-local-app .zs-agent-round')
    await rounds.last().locator('.zs-agent-reasoning pre').getByText('正在核对已返回的报价').waitFor()
    assert.equal(await rounds.count(),2)
    await rounds.first().locator('summary').click()
    await rounds.first().getByText('检查第一组数据').waitFor()
    assert.equal(await page.locator('.zs-local-app article').count(),1)
    await page.locator('.zs-local-app .zs-bar').getByRole('button',{name:'返回'}).click()
  }
  assert.equal(requests.filter(r=>r.action==='runVersion'||r.action==='stop').length,submitted)
  backgroundChat=false
  graph.nodes[0].data.variables.push(
    {type:'array',variable:'rows',label:'采购清单',default:[{qty:3}]},
    {type:'json_object',variable:'meta',label:'配置',default:{enabled:true}},
    {type:'checkbox',variable:'notify',label:'发送通知'},
    {type:'number',variable:'discount',default:0.5},
  )
  await openLocalFromCard()
  await page.locator('.zs-local-app[data-version=latest]').waitFor()
  assert.equal(await page.locator('.zs-local-app .zs-bar select').count(),0)
  const history=page.getByRole('complementary',{name:'对话历史'})
  await history.getByRole('button',{name:/你好/}).click()
  const turn=page.locator('.zs-local-app article')
  await turn.getByText(greeting.text,{exact:true}).waitFor()
  assert((await turn.locator('.zs-turn-identity').innerText()).includes(draft.name))
  assert(await turn.locator('.zs-visitor').evaluate(img=>img.src.startsWith('data:image/png;base64,')&&img.naturalWidth>0))
  assert.equal(await turn.locator('.zs-timeline>summary time').innerText(),'1.3 s')
  await turn.locator('.zs-process>summary').getByText('1 轮',{exact:true}).waitFor()
  await turn.locator('.zs-process>summary').getByText('0 次工具调用',{exact:true}).waitFor()
  assert.equal(await turn.locator('details[open]').count(),0)
  if(process.env.ZHISHU_SCREENSHOTS){
    await page.setViewportSize({width:1440,height:820})
    await page.locator('.zs-local-app .zs-options[open]>summary').click()
    await page.mouse.move(1,1)
    await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-run.png')})
    await turn.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-turn.png')})
    await page.setViewportSize({width:1280,height:875})
  }
  assert(!requests.some(item=>item.action==='savedStep'))
  await turn.locator('.zs-process>summary').click()
  await turn.locator('.zs-agent-round>summary').click()
  await turn.getByText('本轮思考详情',{exact:true}).waitFor()
  await turn.locator('.zs-timeline>summary').click()
  await turn.locator('.zs-trace>summary').getByText('Agent',{exact:true}).click()
  await turn.locator('pre').filter({hasText:'该节点完整输出'}).waitFor()
  assert.deepEqual(requests.filter(item=>item.action==='savedStep'),[
    {action:'savedStep',run:'greeting',execution:'agent',attempt:1,round:1},
    {action:'savedStep',run:'greeting',execution:'agent'},
  ])
  await history.getByRole('button',{name:/介绍自己/}).click()
  await turn.getByText(llmTurn.query,{exact:true}).waitFor()
  await turn.locator('.zs-timeline>summary').click()
  await turn.locator('.zs-process>summary').click()
  await turn.locator('.zs-agent-round>summary').click()
  await turn.getByText('该轮未返回思考内容',{exact:true}).waitFor()
  assert.equal(await turn.locator('.zs-process').count(),1)
  assert(await turn.getByRole('button',{name:'按工具'}).isDisabled())
  if(process.env.ZHISHU_SCREENSHOTS)await turn.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-llm.png')})
  await history.getByRole('button',{name:/汇总本月报表/}).click()
  await page.getByText('上次共处理 6 份报表。',{exact:true}).waitFor()
  assert.equal(requests.findLast(item=>item.action==='localTurns').version,undefined)
  assert.equal(await turn.locator('.zs-process').count(),0,'neither fixed nodes nor arbitrary named output steps are model calls')
  await turn.locator('.zs-timeline>summary').click()
  await turn.getByText(browserStep.node_title,{exact:true}).click()
  const fixed=turn.locator('.zs-step-calls .zs-call')
  await fixed.getByText('读取内容',{exact:true}).waitFor()
  assert.equal(requests.some(item=>item.action==='toolCall'&&item.run==='old-run'),false)
  await fixed.locator('summary').click()
  await fixed.locator('pre').filter({hasText:'.report'}).waitFor()
  await fixed.locator('pre').filter({hasText:'本月报表 6 份'}).waitFor()
  assert.deepEqual(requests.findLast(item=>item.action==='toolCall'),{action:'toolCall',run:'old-run',index:99})
  if(process.env.ZHISHU_SCREENSHOTS){
    await page.setViewportSize({width:1440,height:1000})
    await page.locator('.zs-local-app .zs-options[open]>summary').click()
    await page.mouse.move(1,1)
    await turn.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-fixed-action.png')})
    await page.setViewportSize({width:1280,height:875})
  }
  await turn.locator('.zs-timeline>summary').click()
  await page.locator('.zs-local-app .zs-write textarea').fill('继续汇总')
  published='updated-in-another-window'
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await page.locator('.zs-local-app[data-version=updated-in-another-window]').waitFor()
  assert.equal(await page.locator('.zs-local-app .zs-write textarea').inputValue(),'继续汇总')
  const fields=page.locator('.zs-local-app .zs-options')
  await fields.evaluate(el=>el.open=true)
  assert.equal(await fields.locator('[name=meta]').inputValue(),'{"enabled":true}')
  await fields.locator('[name=meta]').fill('[]')
  await page.locator('.zs-local-app .zs-write textarea').press('Enter')
  await page.locator('.zs-local-app [role=alert]').filter({hasText:'请输入 JSON 对象'}).waitFor()
  assert(!requests.some(item=>item.action==='runVersion'))
  await fields.locator('[name=meta]').fill('{"city":"广州"}')
  await page.locator('.zs-local-app .zs-write textarea').press('Enter')
  await page.locator('.zs-local-app').getByText(result.outputs.answer).waitFor()
  assert((await page.locator('.zs-local-app .zs-debug').boundingBox()).width>780)
  assert.equal(requests.find(item=>item.action==='runVersion').version,undefined)
  assert.equal(requests.find(item=>item.action==='runVersion').conversation,'old-chat')
  assert.deepEqual(requests.find(item=>item.action==='runVersion').inputs,
    {'sys.query':'继续汇总',rows:[{qty:3}],meta:{city:'广州'},notify:false,discount:0.5})
  assert.equal(await page.locator('.zs-local-app article').count(),2)
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-version.png')})
  published='new-chat-release'
  await history.getByRole('button',{name:'新对话'}).click()
  await page.locator('.zs-local-app[data-version=new-chat-release]').waitFor()
  assert.equal(await page.locator('.zs-local-app article').count(),0)
  await page.setViewportSize({width:590,height:820})
  await page.getByRole('button',{name:'对话历史',exact:true}).click()
  await history.getByRole('button',{name:/汇总本月报表/}).click()
  await page.getByText('上次共处理 6 份报表。',{exact:true}).waitFor()
  await history.waitFor({state:'hidden'})
  await page.setViewportSize({width:1280,height:875})
  await page.locator('.zs-local-app .zs-composer').getByRole('button',{name:'新对话'}).click()
  await page.locator('.zs-local-app article').waitFor({state:'hidden'})
  await page.evaluate(()=>{
    const original=window.fetch
    window.fetch=(url,init)=>{
      if(url==='/api/zhishu/studio' && JSON.parse(init.body).action==='stream'){
        window.fetch=original
        return new Response(new ReadableStream({start(controller){
          window.frame=frame=>{
            controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(frame)+'\n\n'))
            if(frame.state!=='running')controller.close()
          }
        }}))
      }
      return original(url,init)
    }
  })
  const localChat=page.locator('.zs-local-app')
  const transcript=localChat.locator('.zs-transcript')
  await localChat.locator('.zs-write textarea').fill('对比各月销售数据，核实来源并生成分析报告。')
  await localChat.locator('.zs-write textarea').press('Enter')
  await page.waitForFunction(()=>!!window.frame)
  const sendFrame=frame=>page.evaluate(data=>window.frame(data),frame)
  const steps=[
    ...['一季度销售数据','行业趋势分析','分产品销售占比'].map(query=>({name:'mcp_1_web_search',arguments:JSON.stringify({query}),result:[{type:'text',text:'检索到 8 条相关结果'}]})),
    {name:'functions_exec',arguments:JSON.stringify({action:'call',tool:'web_fetch',arguments:{url:'https://example.org/market/quarterly-report'}}),result:'季度报告'},
    {name:'mcp_1_web_fetch',arguments:'{"url":"https://example.org/archive"}',result:{error:'页面不存在'}},
    {name:'read_file',arguments:'{"path":"月度报表/销售汇总.csv"}',result:'2026,12'},
    {name:'exec_command',arguments:'{"command":"python analyze_sales.py"}',result:{exitCode:0,stdout:'已完成数据核对'}},
    {name:'apply_patch',arguments:'{"path":"销售分析报告.md"}',result:'已保存'},
  ]
  const parallel={id:'parallel',node_id:'files',node_title:'读取资料'}
  const actions=steps.flatMap(({name,arguments:args,result},index)=>{
    const id=name==='read_file'?parallel.id:'second'
    return [
    {name:'NodeActivity',data:{id,phase:'callingTool',started:running.events[2].time+1000*index,round:index+1,tool:name,kind:name==='functions_exec'?'web_fetch':name.replace(/^mcp_\d+_/,''),
      hint:Object.values(JSON.parse(args).arguments??JSON.parse(args))[0]}},
    {name:'NodeActivity',data:{id,phase:result.error?'toolError':'toolDone',tool:name,elapsed:269+index*147}},
  ]})
  const delta=text=>sendFrame({state:'running',events:[{name:'AnswerChunk',data:{text}}]})
  const pinned=()=>page.waitForFunction(()=>{
    const el=document.querySelector('.zs-local-app .zs-transcript')
    return el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<=2
  })
  const chunk='本期销售额按销售区域、月份和产品类别汇总。\n\n'.repeat(22)
  await delta(chunk+'第一段结束\n\n')
  await transcript.getByText('第一段结束',{exact:true}).waitFor()
  await pinned()
  await transcript.evaluate(el=>{el.scrollTop-=210})
  await localChat.getByRole('button',{name:'回到底部'}).waitFor()
  const paused=await transcript.evaluate(el=>el.scrollTop)
  await delta(chunk+'第二段结束\n\n')
  await transcript.getByText('第二段结束',{exact:true}).waitFor()
  assert.equal(await transcript.evaluate(el=>el.scrollTop),paused)
  await localChat.getByRole('button',{name:'回到底部'}).click()
  await pinned()
  await delta(chunk+'第三段结束')
  await transcript.getByText('第三段结束',{exact:true}).waitFor()
  await pinned()
  await sendFrame({state:'running',events:[...running.events.slice(0,2),
    {name:'NodeRunStartedEvent',time:running.events[2].time,data:browserStep},
    ...fixedActions.map(data=>({name:'NodeActivity',data})),
    {name:'NodeRunSucceededEvent',time:running.events[2].time+31,data:browserStep},
  ]})
  await localChat.getByText(browserStep.node_title,{exact:true}).click()
  await localChat.locator('.zs-step-calls .zs-call').getByText('读取内容',{exact:true}).waitFor()
  assert.equal(await localChat.locator('.zs-process').count(),0,'a browser-only stream has no model activity')
  await sendFrame({state:'running',events:[
    {name:'NodeRunStartedEvent',time:running.events[2].time,data:parallel},running.events[2],...actions]})
  await localChat.locator('.zs-process[open]').getByText('python analyze_sales.py').waitFor()
  await sendFrame({state:'running',events:[
    {name:'NodeActivity',data:{id:'second',phase:'callingTool',tool:'浏览器',kind:'zhishu_browser.read',callIndex:8,hint:'main · .report',started:running.events[2].time+8000}},
  ]})
  const liveRow=localChat.locator('.zs-process .zs-call').filter({hasText:'读取内容'})
  await liveRow.waitFor()
  await localChat.locator('.zs-process>summary').getByText('9 次工具调用',{exact:true}).waitFor()
  assert.equal(requests.some(item=>item.action==='toolCall'&&item.run==='local'),false)
  await liveRow.locator('summary').click()
  await liveRow.getByText('正在等待工具返回…').waitFor()
  assert.match(await liveRow.locator('pre').innerText(),/"selector": ".report"/)
  assert.deepEqual(requests.at(-1),{action:'toolCall',run:'local',index:8})
  liveCall.result={text:'本季度销售数据已就绪'}
  await sendFrame({state:'running',events:[
    {name:'NodeActivity',data:{id:'second',phase:'toolDone',tool:'浏览器',kind:'zhishu_browser.read',elapsed:430}},
  ]})
  await liveRow.locator('pre').filter({hasText:'本季度销售数据已就绪'}).waitFor()
  await liveRow.locator('summary').click()
  steps.push({...liveCall,arguments:JSON.stringify(liveCall.arguments)})
  const processPanel=localChat.locator('.zs-process')
  const checkRow={id:'check',node_id:'check',node_title:'核对数据'}
  await sendFrame({state:'running',events:[
    {name:'NodeRunSucceededEvent',time:running.events[2].time+12300,data:{id:'second',node_id:'agent',node_title:'Agent',node_run_result:{outputs:{steps:steps.filter(item=>item.name!=='read_file')}}}},
    {name:'NodeRunSucceededEvent',time:running.events[2].time+6100,data:{...parallel,node_run_result:{outputs:{steps:[steps[5]]}}}},
    {name:'NodeRunStartedEvent',time:Date.now(),data:checkRow},
  ]})
  await localChat.locator('.zs-trace').getByText('核对数据').waitFor()
  assert.equal(await processPanel.evaluate(el=>el.open),true,'keep the process visible between tool nodes')
  await processPanel.locator(':scope > summary').click()
  await sendFrame({state:'running',events:[
    {name:'NodeActivity',data:{id:'check',phase:'waitingModel'}},
  ]})
  await localChat.locator('.zs-trace [data-phase=waitingModel]').waitFor()
  assert.equal(await processPanel.evaluate(el=>el.open),false,'do not reopen a manually collapsed process')
  const stepPanel=localChat.locator('.zs-timeline')
  await stepPanel.locator(':scope > summary').click()
  await stepPanel.locator(':scope > summary').click()
  await sendFrame({state:'succeeded',outputs:{answer:'已核对 3 个月的销售数据，并生成了 **销售分析报告.md**。'},events:[
    {name:'NodeRunSucceededEvent',time:Date.now(),data:{...checkRow,node_run_result:{outputs:{}}}},
    {name:'NodeRunSucceededEvent',time:Date.now(),data:{id:'last',node_id:'answer',node_title:'回复',node_run_result:{outputs:{}}}},
  ]})
  await localChat.locator('.zs-timeline[data-state=succeeded]').waitFor()
  assert.equal(await stepPanel.evaluate(el=>el.open),true,'preserve manual step expansion on completion')
  await processPanel.locator(':scope > summary').click()
  await processPanel.getByText('1 次失败',{exact:true}).waitFor()
  await processPanel.getByRole('button',{name:'按时间'}).click()
  assert.equal(await processPanel.getByText('网页搜索',{exact:true}).count(),3)
  assert.equal(await processPanel.locator('.zs-call-owner').nth(5).innerText(),'读取资料')
  assert.equal(await processPanel.locator('.zs-call-description strong').nth(5).innerText(),'读取文件')
  await processPanel.getByRole('button',{name:'按工具'}).click()
  await processPanel.getByText('读取内容',{exact:true}).waitFor()
  await processPanel.getByText('网页搜索',{exact:true}).click()
  await processPanel.locator('.zs-call-list').getByText('分产品销售占比',{exact:true}).waitFor()
  await page.mouse.move(5,5)
  await page.setViewportSize({width:1320,height:1010})
  if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'local-tools-history.png')})
  await processPanel.getByText('一季度销售数据',{exact:true}).click()
  await processPanel.getByText('检索到 8 条相关结果',{exact:true}).waitFor()
  assert.equal(await processPanel.locator('summary').filter({hasText:'mcp_1_'}).count(),0)
  await page.setViewportSize({width:470,height:810})
  await history.waitFor({state:'hidden'})
  assert(await processPanel.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.setViewportSize({width:1280,height:875})
  console.log('Verified live scrolling, pause, jump, grouped searches, deferred tools and errors.')
  await checkLargeWorkflow(page)
  await page.evaluate(()=>window.hosted())
  await page.locator('.zs-logs').getByText('续接后步骤',{exact:true}).waitFor()
  await page.locator('.zs-logs').getByText('断流前步骤',{exact:true}).waitFor()
  assert.equal(requests.filter(r=>r.path?.endsWith('/runs/r1')).length,1)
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
  const nodes=structuredClone(draft.document)
  const primary=nodes.workflow.graph.nodes.find(n=>n.id==='agent')
  nodes.workflow.graph.nodes.push({...structuredClone(primary),id:'secondAgent',position:{x:350,y:450}})
  Object.assign(primary.data,{browser:true,browser_settings:{keep_tabs_open:true,read_batch_size:25,other:'keep'}})
  await page.evaluate(doc=>window.renderNodes(doc,true),nodes)
  await browserSummary.click()
  assert(await browserTool.isDisabled()&&await keepTabs.isDisabled()&&await keepTabs.isChecked())
  assert(await batchSize.isDisabled())
  assert.equal(await batchSize.inputValue(),'25')
  await page.evaluate(doc=>window.renderNodes(doc,false),nodes)
  await keepTabs.uncheck()
  for (const invalid of ['0','101','1.5']) {
    await batchSize.fill(invalid)
    await batchSize.blur()
    assert.equal(await batchSize.inputValue(),'25')
  }
  assert.deepEqual(await page.evaluate(()=>window.editor.graph.nodes.find(n=>n.id==='agent').data.browser_settings),{read_batch_size:25,other:'keep'})
  await batchSize.clear()
  await batchSize.blur()
  assert.equal(await batchSize.inputValue(),'12')
  assert.deepEqual(await page.evaluate(()=>window.editor.graph.nodes.find(n=>n.id==='agent').data.browser_settings),{other:'keep'})
  await page.evaluate(()=>window.editor.select('secondAgent'))
  assert(!await browserTool.isChecked()&&!await keepTabs.isVisible())
  await browserTool.check()
  await browserSummary.click()
  await keepTabs.check()
  await keepTabs.uncheck()
  assert(await page.evaluate(()=>!('browser_settings' in window.editor.graph.nodes.find(n=>n.id==='secondAgent').data)))
  await keepTabs.check()
  await page.evaluate(()=>window.editor.select('agent'))
  await browserSummary.click()
  assert(!await keepTabs.isChecked())
  Object.assign(connection,{state:'outdated',connectedVersion:'1.0.0'})
  await page.evaluate(()=>window.skills())
  await browserButton.click()
  await browserDialog.getByRole('button',{name:'更新扩展'}).click()
  await browserDialog.getByText('请在 Chrome 中重新加载扩展').waitFor()
  await page.setViewportSize({width:340,height:630})
  assert(await browserDialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.keyboard.press('Escape')
  Object.assign(connection,{state:'unavailable',error:'连接端口已占用'})
  await browserButton.click()
  await browserDialog.getByRole('alert').filter({hasText:'连接端口已占用'}).waitFor()
  Object.assign(connection,{state:'connected',connectedVersion:connection.version,error:undefined})
  await browserDialog.getByRole('button',{name:'重新准备'}).click()
  await browserDialog.getByText('Chrome 已连接').waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:1280,height:875})
  const installed={local:'images',name:'图像工具',slug:'image-tools',version:'1.0.0',kind:'mcp'}
  const dependency={...installed,local:'bound',workflowOnly:true,own:true}
  let testedDependency
  const source=JSON.stringify({mcpServers:{images:{url:'platform://image-tools',authentication:'platform'}}})
  await page.route('**/api/zhishu/studio',async route=>{
    const body=route.request().postDataJSON()
    if(body.action==='saveMcpTimeout'){
      assert.deepEqual([body.id,body.version],['images','1.0.0'])
      installed.mcpTimeoutMs=body.timeoutMs
      return route.fulfill({json:body.timeoutMs})
    }
    if(body.action==='mcpTest'){
      testedDependency=[body.id,body.version]
      return route.fulfill({json:[{name:'list_images',parameters:{}}]})
    }
    const endpoint=body.id===dependency.local?JSON.stringify({mcpServers:{images:{url:'https://example.invalid/mcp'}}}):source
    return route.fulfill({json:{list:{installed:[installed,dependency]},resource:endpoint,resourceSource:endpoint,resourceTools:[],
      localReferences:[],resourceHistory:[]}[body.action]})
  })
  await page.evaluate(()=>window.mcp())
  const dialog=page.locator('dialog.zs-resource-modal[open]')
  const seconds=dialog.getByRole('spinbutton',{name:'单次调用超时（秒）'})
  const saveTimeout=dialog.getByRole('button',{name:'保存超时设置'})
  await page.getByText('图像工具',{exact:true}).first().click()
  assert.equal(await seconds.inputValue(),'180')
  await seconds.fill('3601')
  assert(await saveTimeout.isDisabled())
  await seconds.fill('300')
  if(process.env.ZHISHU_SCREENSHOTS)await dialog.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'mcp-timeout.png')})
  await saveTimeout.click()
  await dialog.getByText('已保存，下次本机运行生效').waitFor()
  assert.equal(installed.mcpTimeoutMs,300000)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.mcp())
  await page.getByText('图像工具',{exact:true}).first().click()
  assert.equal(await seconds.inputValue(),'300')
  await dialog.getByRole('button',{name:'恢复默认'}).click()
  assert.equal(await seconds.inputValue(),'180')
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'工作流依赖',exact:true}).click()
  await page.getByText('图像工具',{exact:true}).click()
  await dialog.getByText(/工作流绑定了这个版本/).waitFor()
  assert.equal(await dialog.getByRole('button',{name:/分享到市场|新版本|撤回/}).count(),0)
  await dialog.getByRole('button',{name:'测试并保存连接'}).click()
  await dialog.getByText('list_images',{exact:true}).waitFor()
  assert.deepEqual(testedDependency,['bound','1.0.0'])
  assert.deepEqual(errors,[])
  console.log('Verified sandbox tool defaults and persistence, 100/20 MiB upload boundaries, previews, ZIP, per-turn files, single-step input and hosted Office fallback.')
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-1200))
  throw error
} finally { await browser.close() }
