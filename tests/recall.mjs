import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {build} from 'esbuild'
import {chromium} from 'playwright'
const compiled=await build({
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:[
    'import {createRoot} from "react-dom/client"',
    'import {KnowledgeDataset} from "./src/knowledge/KnowledgeDataset.tsx"',
    'import {zh} from "./src/knowledge/knowledge-locales.ts"',
    'import "./src/style.css"',
    'const api={queries:async()=>({items:window.rows,total:window.rows.length}),search:async(q,opts)=>{window.queries.push([q,opts]);if(q==="failure")throw Error("检索服务出错");return q==="empty"?[]:window.hits}}',
    'const dataset={id:"12",name:"测试知识库",retrieval_settings:{search_method:"hybrid_search",top_k:5,reranking_model:{},weights:{vector_setting:{vector_weight:0.7},keyword_setting:{keyword_weight:0.3}}}}',
    'createRoot(document.querySelector("main")).render(<KnowledgeDataset dataset={dataset} editable t={k=>zh[k]} tab="hit" api={api} config={{rerank_models:[]}} open={id=>{window.opened=id}} />)',
  ].join('\n')},
  write:false,bundle:true,jsx:'automatic',target:'es2022',outfile:'test.js',
  define:{'process.env.NODE_ENV':'"production"',__ZHISHU_ATLAS_WORKER__:'null'},
  alias:process.argv[2]?{react:resolve(process.argv[2],'react'),'react-dom':resolve(process.argv[2],'react-dom')}:undefined,
})
const browser=await chromium.launch({channel:process.env.ZS_BROWSER || 'chrome'})
try {
  const page=await browser.newPage({viewport:{width:1300,height:830}})
  page.setDefaultTimeout(4500)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.setContent('<style>body{margin:0;font:14px "Microsoft YaHei",sans-serif;color:#1c2941;--dsw-alias-label-secondary:#677386;--dsw-alias-label-primary:#192337;--dsw-alias-bg-base:#fff;--dsw-alias-border-l2:#d8deea;--dsw-alias-border-l3:#e4e8ef;--dsw-alias-bg-module-platform:#f7f8fa}h2{font-size:17px;margin:0}</style><main class="zs-main" style="height:100vh"></main>')
  await page.evaluate(()=>{
    window.queries=[]
    window.rows=['工器具遗漏项有哪些？','工器具配置、施工现场风险辨识和作业流程的审核要求','施工方案的重点审查内容有哪些？','吊装作业前需要哪些准备？','安全措施和注意事项'.repeat(20)].map((query,id)=>({id,query,source:['workflow','agent','hit_testing','workflow','workflow'][id],result_count:5-id,created_at:'2026-12-18T14:14:25+08:00'}))
    window.hits=['审查表列出三项遗漏，分别为钢丝绳、临时安全遮拦和高度限制绳。','工器具配置清单与风险辨识表应逐项核对。'].map((content,id)=>({id,document_id:'23',name:'专项工作方案.pdf',score:id?0.863:0.942,content,metadata:{segment_position:4+id}}))
  })
  for(const file of compiled.outputFiles) {
    if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text})
    else await page.addStyleTag({content:file.text})
  }
  const input=page.getByRole('textbox',{name:'测试问题'})
  const shot=async name=>{if(process.env.ZHISHU_SCREENSHOTS)await page.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,name+'.png')})}
  await page.getByText('等待测试').waitFor()
  const first=page.getByRole('button',{name:/工器具遗漏项有哪些/})
  await first.waitFor()
  await shot('recall')
  await first.click()
  assert.equal(await input.inputValue(),'工器具遗漏项有哪些？')
  assert.equal(await page.evaluate(()=>window.queries.length),0)
  await input.press('Control+Enter')
  await page.getByText('得分 0.942').waitFor()
  assert.equal(await page.evaluate(()=>window.queries[0][1].source),'hit_testing')
  await shot('recall-hits')
  await page.getByRole('button',{name:'专项工作方案.pdf'}).first().click()
  assert.equal(await page.evaluate(()=>window.opened),'23')
  for(const width of [1050,790,390]){
    await page.setViewportSize({width,height:840})
    assert(await first.evaluate(element=>element.scrollWidth<=element.clientWidth))
    assert(await page.locator('main').evaluate(element=>element.scrollWidth<=element.clientWidth))
    assert(await first.locator('time').evaluate(el=>el.scrollWidth<=el.clientWidth))
  }
  await shot('recall-narrow')
  await input.fill('empty')
  await input.press('Control+Enter')
  await page.getByText('未找到匹配内容').waitFor()
  await input.fill('failure')
  await input.press('Control+Enter')
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByText('得分 0.942').count(),0)
  assert.deepEqual(errors,[])
  console.log('Recall UI: reuse, results, source, failure, empty and responsive history verified')
}finally{await browser.close()}
