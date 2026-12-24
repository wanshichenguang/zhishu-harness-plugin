/** Exercise the actual knowledge list, creation wizard and batch polling, with the platform API mocked. */
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {chromium} from 'playwright'

const bundle=await build({
  stdin:{loader:'jsx',resolveDir:process.cwd(),contents:`
    import { createRoot } from 'react-dom/client'
    import { KnowledgePage } from './src/knowledge/KnowledgePage.tsx'
    import { zh } from './src/knowledge/knowledge-locales.ts'
    createRoot(document.querySelector('main')).render(
      <KnowledgePage account={{user:{id:'owner'}}} call={window.platform} image={async()=>''} t={key=>zh[key]}/>
    )
  `},
  write:false,bundle:true,jsx:'automatic',target:'es2022',outfile:'test.js',
  define:{'process.env.NODE_ENV':'"production"',__ZHISHU_ATLAS_WORKER__:'null'},
})

const browser=await chromium.launch({channel:process.env.ZS_BROWSER||'chrome'})
try{
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-01T00:00:30Z'))
  await page.setContent('<main></main>')
  await page.evaluate(()=>{
    const uploaded=[]
    const requests=window.requests={config:0,storage:0,lists:[],polls:[],uploads:[],creates:0}
    window.platform=async(method,path,body)=>{
      const {pathname,searchParams:query}=new URL(path,'https://fixture.invalid')
      if(pathname==='/knowledge/config'){
        requests.config++
        return {embedding_model:'demo',dimensions:16,semantic_body_limit:1200,caption_models:[],rerank_models:[],
          default_chunk_settings:{mode:'semantic',max_chars:1000,overlap:100,clean_whitespace:true,remove_urls_emails:false},
          default_processing:{image_mode:'embedding',description_prompts:[]},
          default_retrieval:{search_method:'hybrid_search',top_k:5,reranking_model:{},weights:{vector_setting:{vector_weight:0.7}}}}
      }
      if(pathname==='/storage'){
        requests.storage++
        return {documents:0,used_bytes:0,pending_cleanup_bytes:0,limits:{max_documents:null,max_bytes:null}}
      }
      if(pathname==='/knowledge/collections' && method==='GET'){
        const page=Number(query.get('page')),q=query.get('q')||''
        requests.lists.push([page,q])
        return {total:q?1:31,page,items:[{id:String(page),name:q||'资料库 '+page,owner_id:'owner'}]}
      }
      if(pathname==='/knowledge/collections' && method==='POST'){
        requests.creates++
        return {id:'42',name:body.name}
      }
      if(pathname==='/knowledge/collections/42/documents' && method==='POST'){
        requests.uploads.push([body.name,body.batch,atob(body.file_base64)])
        const file={id:String(uploaded.length+1),name:body.name,display_status:'queuing'}
        uploaded.push(file)
        return file
      }
      if(pathname==='/knowledge/documents' && method==='GET'){
        const page=Number(query.get('page')),size=Number(query.get('page_size'))
        requests.polls.push([page,query.get('batch'),query.get('collection_id'),size])
        if(requests.polls.length===1)throw new TypeError('临时网络中断')
        const items=uploaded.slice((page-1)*size,page*size).map(file=>({...file,
          display_status:file.id==='21'&&!window.lastFileReady?'indexing':'available'}))
        return {total:uploaded.length,page,items}
      }
      throw Error('Unexpected API call: '+path)
    }
  })
  for(const output of bundle.outputFiles){
    if(output.path.endsWith('.js'))await page.addScriptTag({content:output.text})
    else await page.addStyleTag({content:output.text})
  }
  const button=name=>page.getByRole('button',{name,exact:true})
  const history=()=>page.evaluate(()=>window.requests)
  await button('下一页').click()
  await page.getByText('资料库 2',{exact:true}).waitFor()
  await page.getByRole('textbox',{name:'搜索'}).fill('项目资料')
  await button('搜索').click()
  await page.getByText('项目资料',{exact:true}).waitFor()
  const listed=await history()
  assert.deepEqual(listed.lists,[[1,''],[2,''],[1,'项目资料']])
  assert.deepEqual([listed.config,listed.storage],[1,1])

  await button('创建知识库').click()
  const inputs=Array.from({length:21},(_,i)=>({name:'file-'+(i+1)+'.txt',mimeType:'text/plain',buffer:Buffer.from('text '+i)}))
  await page.locator('input[type=file]').setInputFiles(inputs)
  await button('下一步').click()
  await button('保存并处理').click()
  await page.getByRole('alert').filter({hasText:'临时网络中断'}).waitFor()
  assert.equal(await page.locator('[data-status=queuing]').count(),21)

  // No retry click: the wizard must recover and keep polling past 20 completed documents.
  await page.clock.runFor(1600)
  const last=page.getByRole('listitem').filter({hasText:'file-21.txt'})
  await last.getByText('索引中',{exact:true}).waitFor()
  assert.equal(await page.getByRole('alert').count(),0)
  assert.equal(await page.locator('[data-status=available]').count(),20)
  await page.evaluate(()=>{window.lastFileReady=true})
  await page.clock.runFor(1600)
  await last.getByText('可用',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-status=available]').count(),21)
  await page.clock.runFor(5000)
  const {creates,uploads,polls}=await history()
  assert.equal(creates,1)
  const batch=uploads[0][1]
  assert(batch)
  assert.deepEqual(uploads,inputs.map(file=>[file.name,batch,file.buffer.toString()]))
  assert.deepEqual(polls,[1,1,2,1,2].map(number=>[number,batch,'42',20]))
  assert.deepEqual(errors,[])
  console.log('Knowledge list paging/search, 21 uploads, automatic recovery and final-page completion verified.')
}finally{
  await browser.close()
}
