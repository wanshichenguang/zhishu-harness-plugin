/** Pass the Harness web client's node_modules directory when React isn't installed at the plugin root. */
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {build} from 'esbuild'
import {chromium} from 'playwright'

const compiled=await build({
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:[
    'import {createRoot} from "react-dom/client"',
    'import {WorkflowEditor} from "./src/editor/WorkflowEditor.tsx"',
    'import {EditorStore} from "./src/editor/store.ts"',
    'import {nodeSpecs} from "./src/editor/specs.ts"',
    'import {checklist} from "./src/editor/checklist.ts"',
    'import {availableVariables} from "./src/editor/variables.ts"',
    'import {zh,en} from "./src/editor/locales.ts"',
    'import "./src/style.css"',
    'const root=createRoot(document.querySelector("main"))',
    'window.spec=nodeSpecs["dsh-browser"]',
    'window.checklist=checklist',
    'window.availableVariables=availableVariables',
    'window.render=(doc,readonly=false)=>{',
    '  const store=window.editor=new EditorStore(doc)',
    '  store.select("browser")',
    '  window.data=()=>store.graph.nodes.find(n=>n.id==="browser").data',
    '  root.render(<div className="zs-studio"><WorkflowEditor store={store} t={k=>(readonly?en:zh)[k]} readonly={readonly}/></div>)',
    '}',
  ].join('\n')},
  write:false,bundle:true,jsx:'automatic',target:'es2022',outfile:'test.js',
  define:{'process.env.NODE_ENV':'"production"',__ZHISHU_ATLAS_WORKER__:'null'},
  alias:process.argv[2]?{react:resolve(process.argv[2],'react'),'react-dom':resolve(process.argv[2],'react-dom')}:undefined,
})
const graph={
  nodes:['start','dsh-browser','answer'].map((type,index)=>({
    type:'custom',id:['start','browser','answer'][index],position:{x:40+index*310,y:180},
    data:[{type,title:'开始',variables:[{variable:'port',label:'港口',type:'text-input'}]},
      {type,title:'浏览器控制'},{type,title:'回复',answer:'{{#browser.text#}}',variables:[]}][index],
  })),
  edges:[['start','browser'],['browser','answer']].map(([source,target])=>({id:source,type:'custom',source,target,sourceHandle:'source',targetHandle:'target'})),
}
const doc={kind:'app',version:'0.7.0',app:{name:'浏览器控制',mode:'advanced-chat'},
  workflow:{graph,environment_variables:[],conversation_variables:[],features:{}}}
const browser=await chromium.launch({channel:process.env.ZS_BROWSER||'chrome'})
const page=await browser.newPage({viewport:{width:1280,height:875}})
page.setDefaultTimeout(5000)
const errors=[],requests=[]
page.on('pageerror',e=>errors.push(e.message))
const url='https://test.local/search'
await page.route('https://test.local/**',async route=>{
  if(route.request().method()==='GET')return route.fulfill({contentType:'text/html',body:'<body style="margin:0;font-family:sans-serif"><main style="height:100vh" class="zs-main"></main></body>'})
  const input=route.request().postDataJSON()
  if(input.action!=='browserTrial')return route.fulfill({json:{}})
  requests.push(input)
  const response={
    step:{url,page:input.page,count:1,total:2,truncated:true,rows:[{col1:'FOO'}],data:{amount:99}},
    pick:{url,selector:input.pickRows?'table tr':input.rowSelector?'td.name':'#search'},
    match:{url,count:1,visibleCount:1,rowCount:2,uniqueRows:1},
    close:{},
  }
  await route.fulfill({json:response[input.op]})
})

const label=name=>page.getByLabel(name,{exact:true})
const button=name=>page.getByRole('button',{name})
const run=()=>button('单步试跑').click()
const add=kind=>label('添加步骤').selectOption(kind)
const data=()=>page.evaluate(()=>window.data())
const status=message=>page.getByRole('status').filter({hasText:message}).waitFor()
try {
  await page.goto('https://test.local/')
  for(const output of compiled.outputFiles){
    if(output.path.endsWith('.js'))await page.addScriptTag({content:output.text})
    else await page.addStyleTag({content:output.text})
  }
  await page.evaluate(doc=>{
    Object.assign(doc.workflow.graph.nodes[1].data,window.spec.defaults())
    window.render(doc)
  },doc)
  await page.getByText('连接本机浏览器',{exact:true}).waitFor()
  await button('添加节点').first().click()
  await page.getByRole('option',{name:'浏览器控制'}).waitFor()
  await button('添加节点').first().click()
  await label('临时测试网址').fill('ftp://test.local/')
  assert(await button('打开测试页').isDisabled())
  await label('临时测试网址').fill('')
  await page.getByRole('switch').click()
  await label('URL').fill('https://test.local/{{#broken#}}')
  await page.getByText(/引用上游输出请使用/).waitFor()
  assert(await button('单步试跑').isDisabled())
  await label('URL').fill(url)
  assert.equal((await data()).keep_tabs_open,true)
  await run()
  await status('步骤执行成功')
  assert(await button('单步试跑').isDisabled())
  await add('type')
  await label('CSS 选择器').fill('@tmp-23')
  await page.getByText(/不可使用临时/).first().waitFor()
  assert.equal((await data()).actions[1].selector,'')
  await button('点选元素').click()
  await status('已填入选择器')
  await button('检查匹配').click()
  await status('匹配 1 个')
  await label('输入文本').pressSequentially('{{')
  await page.getByRole('dialog').getByRole('button',{name:/port/}).click()
  await label('start.port').fill('上海')
  await run()
  await status('步骤执行成功')
  assert.deepEqual(requests.at(-1).step,{action:'type',replace:true,text:'{{#start.port#}}',selector:'#search'})
  assert.deepEqual(requests.at(-1).values,{'start.port':'上海'})
  assert(!JSON.stringify(await data()).includes('上海'))

  await add('read')
  await label('CSS 选择器').fill('.amount')
  await label('输出字段名').fill('amount')
  await label('读取内容').selectOption('custom')
  await label('自定义 data-*').fill('data-csrf')
  assert(await button('单步试跑').isDisabled())
  await label('读取内容').selectOption('text')
  await label('类型').selectOption('number')
  await run()
  await status('99')
  await add('extract_table')
  await button('点选元素').first().click()
  await status('已填入选择器')
  await button('点选元素').last().click()
  await status('td.name')
  await button('检查匹配').last().click()
  await status('2 行中有 1 行唯一匹配')
  assert.equal(requests.at(-1).rowSelector,'table tr')
  await label('最多提取行数').fill('300')
  await run()
  await status('FOO')
  await status('提取 1/2 行')
  assert.equal(requests.at(-1).step.limit,300)
  assert.equal(requests.at(-1).step.columns[0].selector,'td.name')
  assert.equal(new Set(requests.map(req=>req.trial)).size,1)
  assert.deepEqual(requests.map(req=>req.op),['step','pick','match','step','step','pick','pick','match','step'])
  assert(await label('添加步骤').locator('option[value=extract_table]').isDisabled())
  await button('上移').last().click()
  assert.equal((await data()).actions[2].action,'extract_table')
  await button('下移').nth(2).click()
  const checked=await page.evaluate(()=>{
    const graph=window.editor.graph,scope={environment:[],conversation:[]}
    const local=window.checklist(graph,scope)
    const platform=window.checklist(graph,scope,true)
    const loop={id:'loop',data:{type:'iteration',title:'Loop',iterator_selector:['browser','rows']}}
    const inner={id:'item',parentId:'loop',data:{type:'answer',isInIteration:true,iteration_id:'loop'}}
    const rows=window.availableVariables({nodes:[...graph.nodes,loop,inner],edges:[
      ...graph.edges,{source:'browser',target:'loop'}]},'item',scope)[0].variables[0].children
    return {local,platform,rows}
  })
  assert.deepEqual(checked.local,[])
  assert.deepEqual(checked.platform,[{nodeId:'browser',issues:['local-only'],references:[]}])
  assert.deepEqual(checked.rows,[{name:'col1',type:'string'}])
  await add('wait')
  await label('预期文字').fill('已加载')
  await label('超时（毫秒）').fill('34567')
  assert(await button('单步试跑').isDisabled())
  await button('删除步骤').last().click()
  await page.getByRole('combobox',{name:'异常处理'}).selectOption('fail-branch')
  assert.equal((await data()).error_strategy,'fail-branch')
  assert.deepEqual(await page.evaluate(()=>window.spec.validate(window.data())),[])
  assert.deepEqual(await page.evaluate(()=>window.spec.references(window.data())),[['start','port']])
  assert.equal(await page.evaluate(()=>window.spec.outputs(window.data()).find(v=>v.name==='amount').type),'number')
  await button('结束试跑').click()
  await label('临时测试网址').fill('https://test.local/alternate')
  await button('打开测试页').click()
  await status('步骤执行成功')
  assert.equal(requests.at(-1).step.url,'https://test.local/alternate')
  assert.notEqual(requests.at(-1).trial,requests[0].trial)
  assert.equal((await data()).actions[0].url,url)
  const close=page.waitForRequest(req=>req.method()==='POST' && req.postDataJSON().op==='close')
  graph.nodes[1].data=await data()
  await page.evaluate(doc=>window.render(doc,true),doc)
  await close
  await page.getByText('Page alias',{exact:true}).waitFor()
  assert.equal(await button('Test this step').count(),0)
  assert.equal(await label('Add step').count(),0)
  assert.equal(await label('URL').getAttribute('aria-readonly'),'true')
  assert.deepEqual(errors,[])
  console.log('Browser node: settings, variable insertion, scoped trial actions and cleanup passed')
} catch(error) {
  console.error(errors)
  console.error((await page.locator('[role=tabpanel]').allTextContents()).join('').slice(0,1000))
  throw error
} finally {
  await browser.close()
}
