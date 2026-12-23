// Opt-in, external network: node tests/browser-sites.mjs [--limit=25] [tutorial news jobs apple ...]
// Only read public pages, via the shipped browser tools in a disposable Chrome profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { extension, launch } from './fixtures/browser-chrome.mjs'
import { createBrowserBridge } from '../src/runtime/browser-bridge.js'
import { browserSession } from '../src/runtime/browser-tools.js'
import { maxReadBatchSize } from '../src/browser-limits.js'

// Match both a visible title and the destination. A working navbar is not a list of results.
const sites = {
  tutorial: ['https://docs.python.org/3/tutorial/', /^\d+\./, /\/tutorial\/[\w-]+\.html/],
  mdn: ['https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Guide', /./, /\/JavaScript\/Guide\//],
  news: ['https://www.chinanews.com.cn/scroll-news/news1.html', /.{10}/, /\/\d{4}\/\d\d-\d\d\/\w+\.shtml/],
  jobs: ['https://www.python.org/jobs/', /^(?!More jobs|Jobs in).{7}/i, /^\/jobs\/\d+\//],
  boss: ['https://www.zhipin.com/web/geek/job?query=Java', /Java|工程师|开发/i, /\/job_detail\//],
  apple: ['https://www.apple.com.cn/shop/buy-ipad', /购买|iPad/i, /^\/shop\/buy-ipad\/ipad/],
  goofish: ['https://www.goofish.com/search?q=ipad', /ipad/i, /^\/item\?id=\d+/],
  coscoNews: ['https://lines.coscoshipping.com/home', /新闻|公告|通知|集运|海运/, /\/news\/detail\//i],
  maersk: ['https://www.maersk.com/schedules/', /出发|到达|起运|目的|from|destination|origin|arrival/i],
  table: ['https://www.w3schools.com/html/html_tables.asp', /Alfreds Futterkiste[\s\S]+Germany[\s\S]+Centro comercial[\s\S]+Mexico/],
}
const {values,positionals}=parseArgs({options:{limit:{type:'string'}},allowPositionals:true})
const selected = positionals.length ? positionals : Object.keys(sites)
const limit = values.limit!=null ? Number(values.limit) : undefined
for(const name of selected) assert(Object.hasOwn(sites,name),'Unknown site: '+name)
if(limit!=null) assert(Number.isInteger(limit) && limit>0 && limit<=maxReadBatchSize)

async function probe(name,bridge) {
  const [url,label,path] = sites[name]
  const session = browserSession(bridge,randomUUID())
  const signal = AbortSignal.timeout(30000)
  const call = async (action,args={})=>(await session.call({action,page:'main',...args},signal)).content
  try {
    await call('open_tab',{url,timeout_ms:15000})
    if(name==='table'){
      const table=await call('read',{selector:'table#customers'})
      return {name,status:table.found && label.test(table.text)?'table':'no-target'}
    }
    let candidates=[],info,controls
    // Some pages have usable DOM long before the load event; others hydrate after it.
    for(let attempt=0;attempt<4;attempt++) {
      if(attempt)await delay(1000)
      try {
        info=await call('observe')
        if(/^chrome-error:/.test(info.url))return {name,status:'network-error'}
        if(/\/login(?:\/|\?|$)|\/passport\//i.test(info.url)||/登录|sign in/i.test(info.title))return {name,status:'login'}
        controls=(await call('observe',{region:'page',limit:100})).controls
      } catch(error) {
        if(attempt===3 || !/no body yet|unknown URL|navigat|frame.*removed/i.test(error.message))throw error
        continue
      }
      candidates=controls.items.filter(c=>(path?c.tag==='a':c.editable)&&label.test(c.label??''))
      if(candidates.length>=2)break
    }
    if(name==='mdn')candidates.sort((a,b)=>b.label.length-a.label.length)
    const refs=candidates.slice(0,Math.min(name==='tutorial'?40:20,maxReadBatchSize)).map(c=>c.ref)
    if(!refs.length)return {name,status:'no-target',controls:controls.total,dialogs:info.dialogs_total}
    const items=[],batches=[]
    let offset=0
    do {
      const read=await call('read',{refs,offset,...(limit!=null&&{limit})})
      assert.equal(read.offset,offset)
      assert.equal(read.total,refs.length)
      if(limit!=null)assert.equal(read.limit,limit)
      assert(read.items.length>0 && read.items.length<=read.limit)
      assert.deepEqual(read.items.map(item=>item.ref),refs.slice(offset,offset+read.items.length))
      batches.push(read.items.length)
      items.push(...read.items)
      offset=read.next_offset
      assert.equal(offset,items.length<refs.length?items.length:null)
    } while(offset!=null)
    assert.equal(new Set(items.map(item=>item.ref)).size,refs.length)
    const destinations=new Set()
    let relative=0,absolute=0
    for(const item of items) {
      if(!item.found||!(item.text||item.label)?.trim())continue
      if(!path){ destinations.add(item.ref);continue }
      const href=item.href??item.relativeHref
      if(!href)continue
      const target=URL.parse(href,info.url)
      if(!target || !path.test(target.pathname+target.search))continue
      if(item.href)absolute++
      else relative++
      destinations.add(target.href)
    }
    const matched=destinations.size
    return {name,status:matched<2?'insufficient':path?'links':'form-only',controls:controls.total,batches,
      matched,absolute,relative,failed:items.filter(item=>!item.found).length}
  } catch(error) {
    if(error.code==='ERR_ASSERTION'||!bridge.connected||/浏览器参数无效/.test(error.message))throw error
    return {name,status:'unverified',reason:error.code??error.name}
  } finally {await session.close()}
}

test('public lists: keep page failures separate from batch contract failures',async t=>{
  const root=await mkdtemp(join(tmpdir(),'zhishu-sites-'))
  const bridge=createBrowserBridge(join(root,'dsh'),extension)
  try {
    const setup=await bridge.setup()
    await launch(join(root,'chrome'),setup.path,bridge,t)
    const active=async()=>(await bridge.call('browser.list_tabs',{})).filter(tab=>tab.active).map(tab=>tab.id)
    const initial=await active()
    const queue=selected.slice()
    const results=[]
    async function worker(){
      while(queue.length){
        const result=await probe(queue.shift(),bridge)
        results.push(result)
        console.log(JSON.stringify(result))
      }
    }
    const workers=await Promise.allSettled([worker(),worker(),worker()])
    for(const result of workers)if(result.status==='rejected')throw result.reason
    assert.deepEqual(await active(),initial)
    const verified=results.filter(site=>['links','table'].includes(site.status))
    console.log('Verified lists: '+verified.length+'/'+results.length+'; no login, form submission or detail navigation.')
    assert(results.some(row=>['links','table','form-only'].includes(row.status)),'No site provided verifiable results')
  } finally {
    bridge.close()
    t.after(()=>{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()))
      return rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250})
    })
  }
})
