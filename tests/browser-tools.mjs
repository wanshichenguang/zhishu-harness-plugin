import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { browserDefinition, browserSession } from '../src/runtime/browser-tools.js'

const url = 'https://example.test/'
const open = { action:'open_tab', page:'main', url }
const click = { action:'click', page:'main', selector:'@page-1' }
const observe = { action:'observe', page:'main' }

function fixture() {
  const run = randomUUID()
  const tabs = new Map([[1,{id:1,windowId:9,taskCreated:false}],[2,{id:2,windowId:9,taskCreated:true}]])
  const calls = []
  let next = 2
  const bridge = {
    connected:true, generation:1,
    async call(method,params,signal) {
      signal.throwIfAborted()
      calls.push({method,params})
      if (method === 'browser.open_tab') {
        const tab = {id:++next,windowId:9,active:false,url:params.url,taskCreated:true}
        tabs.set(tab.id,tab)
        return tab
      }
      if (method === 'browser.list_tabs') return [...tabs.values()]
      if (method === 'browser.close_tab') return {closed:tabs.delete(params.tab_id),tabId:params.tab_id}
      return bridge.respond(method,params,signal)
    },
    respond:()=>({}),
  }
  return {bridge,calls,tabs,run,session:browserSession(bridge,run)}
}

test('only run-local aliases can reach background tabs, including returned child tabs',async()=>{
  const {bridge,calls,tabs,run,session} = fixture()
  assert.equal(browserDefinition.name,'zhishu_browser')
  assert.equal(browserDefinition.parameters.additionalProperties,false)
  const {content} = await session.call(open)
  assert.equal(content.page,'main')
  assert(!('id' in content))
  assert.deepEqual(calls[0],{method:'browser.open_tab',params:{session_id:run,active:false,url}})
  const child = {id:5,openerTabId:3,windowId:9,url:url+'child',active:false,status:'complete'}
  tabs.set(5,{...child,taskCreated:true})
  bridge.respond = method => method === 'browser.click'
    ? {newTabs:[child,{...child,openerTabId:2,id:6},{...child,id:7,status:'closed'}],wait:{reason:'new-tab'}} : {}
  const reply = await session.call(click)
  assert.equal(reply.content.newTabs.length,1)
  const [{page}] = reply.content.newTabs
  assert.notEqual(page,'main')
  assert(!JSON.stringify(reply).includes('openerTabId'))
  assert.deepEqual((await session.call({action:'list_tabs'})).content.pages.map(t=>t.page),['main',page])
  await session.call({action:'type',page,selector:'@child-2',text:'汉字'})
  assert.deepEqual(calls.at(-1).params,{tab_id:5,selector:'@child-2',text:'汉字',replace:true})
  await session.call({action:'close_tab',page})
  assert(!tabs.has(5))
  await session.close()
  await session.close()
  assert.deepEqual([...tabs.keys()],[1,2])
  assert.equal(calls.filter(c=>c.method==='browser.close_tab').length,2)
  await assert.rejects(session.call(observe),/会话已结束/)
})

test('missing action is compatible only with an unambiguous new page and HTTP(S) URL',async()=>{
  const {session,calls,bridge}=fixture()
  const requests=['g8a','g8b','g6a'].map(page=>({page,url:url+page}))
  const replies=await Promise.all(requests.map(args=>session.call(args)))
  assert.deepEqual(replies.map(r=>r.content.inferredAction),Array(3).fill('open_tab'))
  assert(calls.every(c=>c.method==='browser.open_tab' && !c.params.active))
  assert.equal(calls.length,3)
  for(const args of [requests[0],{page:'x',url,action:'typo'},{page:'x',url,active:true},
    {page:'x',selector:'button'},{page:'x',url:'file:///test'},{page:'x',url:'https://user:secret@site.test/'}]){
    await assert.rejects(session.call(args),/action|浏览器参数无效/)
  }
  await session.call({action:'close_tab',page:'g8a'})
  bridge.generation++
  await assert.rejects(session.call(requests[0]),/缺少 action/)
  assert.equal(calls.filter(c=>c.method==='browser.open_tab').length,3)
  await session.close()
})

test('the tool cannot override IDs, send scripts, use local URLs or bypass the per-action schema',async()=>{
  const {session,calls} = fixture()
  await session.call(open)
  for (const args of [
    open, {...open,page:'other',active:true}, {...open,page:'other',session_id:'another'},
    {...open,page:'other',url:'file:///private.txt'}, {...open,page:'other',url:'javascript:void(0)'},
    {...open,page:'other',url:'https://user:secret@example.test/'},
    {...click,tab_id:1}, {...click,tabId:2}, {...click,selector:undefined}, {...click,locator_spec:{}},
    {...observe,page:'other'}, {...observe,action:'evaluate',function:'() => 1'}, {...observe,action:'__proto__'},
    {...observe,action:'close_tab',allow_user_tab:true}, {...observe,action:'press',key:'Ctrl+W'},
    {...observe,action:'wait',condition:{url:'ok',selector:'#result'}},
    {...observe,action:'wait',condition:{text:'ok',tab_id:1}},
    {...click,action:'set_checked',checked:'yes'}, {...click,action:'select',values:['a','b']},
    ...[{}, {refs:[]}, {refs:['body']}, {refs:['@page-1','@page-1']}, {refs:['@page-1'],selector:'body'},
      {refs:['@page-1'],selector_index:0}, {refs:Array.from({length:101},(_,i)=>'@page-'+i)},
      {refs:['@page-1'],limit:0},{refs:['@page-1'],limit:101},{refs:['@page-1'],offset:-1},
      {selector:'body',limit:5},{selector:'body',offset:0}]
      .map(input=>({action:'read',page:'main',...input})),
  ]) await assert.rejects(session.call(args))
  assert.equal(calls.length,1)
  await session.close()
})

test('search cards can be inspected together without opening or retargeting a stale link',async()=>{
  const {session,bridge,calls}=fixture()
  await session.call(open)
  const controls={items:[
    {ref:'@page-1',tag:'a',label:'Tablet',actionable:true,visible:true,rect:{x:1,y:2}},
    {ref:'@page-2',tag:'a',label:'Stale',actionable:true},
    {ref:'@page-3',tag:'a',label:'Disabled',actionable:false,enabled:false,occluded:true},
    {ref:'@page-4',tag:'a',label:'Relative',actionable:true},
  ],total:8,next_offset:3}
  bridge.respond=(method,params)=>{
    if(method==='browser.observe') return {controls}
    if(method==='browser.click') return {click:{dialogOpened:true,hitStack:[{text:'irrelevant'}]},wait:{reason:'page-changed'}}
    assert.equal(method,'browser.read')
    if(params.selector==='@page-2')throw Object.assign(Error('replaced'),{code:'REFERENCE_STALE'})
    if(params.selector==='@page-1')return {found:true,text:'Tablet ¥480',attributes:{href:url+'item?id=1'}}
    if(params.selector==='@page-4')return {found:true,text:'Tablet ¥460',attributes:{href:'/product'}}
    return {found:true,text:'x'.repeat(2000),attributes:{href:'javascript:bad()'},value:'irrelevant'}
  }
  const brief=(await session.call({...observe,region:'page'})).content.controls
  assert.equal(brief.items[0].rect,undefined)
  assert.equal(brief.items[2].enabled,false)
  assert.equal(brief.items[2].occluded,true)
  assert.equal(brief.next_offset,3)
  assert.deepEqual((await session.call({...observe,region:'page',full:true})).content.controls,controls)
  const refs=brief.items.map(item=>item.ref)
  const {content}=await session.call({action:'read',page:'main',refs})
  assert.deepEqual(calls.slice(3).map(c=>c.params),refs.map(selector=>({tab_id:3,selector})))
  assert.deepEqual(content.items.map(item=>item.ref),refs)
  assert.equal(content.failedCount,1)
  assert.equal(content.items[0].href,url+'item?id=1')
  assert.equal(content.items[0].text,'Tablet ¥480')
  assert.equal(content.items[1].found,false)
  assert.equal(content.items[2].truncated,true)
  assert.equal(content.items[2].textLength,2000)
  assert.equal(content.items[3].relativeHref,'/product')
  assert.equal(content.items[3].href,undefined)
  assert.doesNotMatch(JSON.stringify(content),/irrelevant|javascript/)
  const clicked=(await session.call(click)).content
  assert.equal(clicked.click.dialogOpened,true)
  assert.equal(clicked.click.hitStack,undefined)
  assert.equal(clicked.wait.reason,'page-changed')
  await session.close()
})

test('batch size pages through same-document controls, keeping positions on partial failure',async()=>{
  const {session,bridge,calls}=fixture()
  await session.call(open)
  const refs=Array.from({length:100},(_,i)=>'@doc-'+(i+1))
  const batch={action:'read',page:'main',refs}
  bridge.respond=(_,params)=>{
    if (params.selector==='@doc-13') throw Object.assign(Error('replaced'),{code:'REFERENCE_STALE'})
    if (params.selector==='@doc-14') return {found:true,sensitive:true,text:'private',value:'secret'}
    if (params.selector==='@doc-15') return {found:true,text:'',selection:{label:'同意',type:'checkbox',tag:'input'},checked:false,value:'secret'}
    return {found:true,text:'标题 '+params.selector,tagName:'BUTTON'}
  }
  const first=(await session.call(batch)).content
  assert.deepEqual([first.total,first.items.length,first.next_offset],[100,12,12])
  const second=(await session.call({...batch,offset:first.next_offset,limit:30})).content
  assert.deepEqual(second.items.map(row=>row.ref),refs.slice(12,42))
  assert.deepEqual([second.failedCount,second.next_offset],[2,42])
  assert.equal(second.items[2].label,'同意')
  assert.equal(second.items[2].checked,false)
  assert.doesNotMatch(JSON.stringify(second),/private|secret/)
  const tail=(await session.call({...batch,offset:second.next_offset,limit:100})).content
  assert.equal(tail.next_offset,null)
  assert.equal(tail.items.length,58)
  const empty=(await session.call({...batch,offset:100})).content
  assert.deepEqual([empty.items.length,empty.failedCount,empty.next_offset,empty.error],[0,0,null,undefined])
  assert.deepEqual(calls.slice(1).map(call=>call.params.selector),refs)
  await session.close()
})

test('batch reads stop immediately on disconnection instead of moving on to another tab',async()=>{
  const {session,bridge,calls}=fixture()
  await session.call(open)
  bridge.respond=()=>{bridge.generation++;return {found:true,text:'old'}}
  await assert.rejects(session.call({action:'read',page:'main',refs:['@page-1','@page-2']}),/结果未知/)
  assert.equal(calls.length,2)
  await session.close()
})

test('same-page calls are ordered, different pages can proceed, failed actions are not replayed',async()=>{
  const {session,calls,bridge} = fixture()
  await session.call(open)
  await session.call({...open,page:'other'})
  const started = Promise.withResolvers()
  const done = Promise.withResolvers()
  bridge.respond = method => {
    if (method !== 'browser.click') return {}
    started.resolve()
    return done.promise
  }
  const first = session.call(click)
  await started.promise
  const second = session.call(observe)
  await session.call({...observe,page:'other'})
  assert.equal(calls.at(-1).params.tab_id,4)
  assert.equal(calls.length,4)
  done.resolve({wait:{settled:true}})
  await Promise.all([first,second])
  assert.equal(calls.at(-1).params.tab_id,3)
  bridge.respond = () => { throw Object.assign(Error('unknown result'),{code:'TIMEOUT'}) }
  const failures = await Promise.allSettled([session.call(click),session.call(click)])
  assert(failures.every(f=>f.reason?.code==='TIMEOUT'))
  assert.equal(calls.filter(c=>c.method==='browser.click').length,2)
  await assert.rejects(session.call(click,AbortSignal.abort()),{name:'AbortError'})
  await session.close()
})

test('cleanup rechecks ownership and a reconnect cannot target a reused tab ID',async()=>{
  const {session,tabs,bridge,calls} = fixture()
  await session.call(open)
  tabs.get(3).taskCreated = false
  await assert.rejects(session.call({action:'close_tab',page:'main'}),/归属/)
  await session.call(open)
  bridge.generation++
  await assert.rejects(session.call(observe),/当前运行/)
  await session.call(open)
  tabs.get(5).windowId = 20
  await session.close()
  assert.equal(calls.filter(c=>c.method==='browser.close_tab').length,0)
  assert.deepEqual([...tabs.keys()],[1,2,3,4,5])
})

test('lost connection during a call makes its result unusable; cleanup is bounded even if bridge hangs',async()=>{
  const {session,bridge,calls} = fixture()
  await session.call(open)
  bridge.respond = ()=>{ bridge.generation++; return {newTabs:[{id:5,openerTabId:3,windowId:9}]} }
  await assert.rejects(session.call(click),/结果未知/)
  await session.close()
  assert.equal(calls.length,2)
  const second = fixture()
  await second.session.call(open)
  let pendingSignal
  second.bridge.call = (_,params,signal)=>{ pendingSignal = signal; return new Promise(()=>{}) }
  await second.session.close()
  assert(pendingSignal.aborted)
})

test('screenshots use workflow image blocks; state is paged and excludes raw tab IDs and base64',async()=>{
  const {session,bridge} = fixture()
  await session.call(open)
  const shot = {data:'aGVsbG8=',format:'jpeg',freshness:{status:'unverified'},capture_error:'on-demand capture timed out'}
  const nodes = [{text:'first'},{text:'second',attributes:{value:'private'}}]
  bridge.respond = method => method === 'browser.screenshot' ? shot :
    {tabId:3,title:'State',url,snapshot:{tab_id:3,snapshot_id:'snap:3:1',nodes},screenshot:shot}
  const state = await session.call({...observe,action:'get_state',offset:1,limit:1})
  assert.equal(state.content.snapshot.nodes[0].text,'second')
  assert.equal(state.content.freshness.status,'unverified')
  assert.equal(state.content.error,undefined)
  assert.equal(state.content.capture_error,shot.capture_error)
  assert.equal(state.image.type,'workflow-image')
  assert.equal(state.image.url,'data:image/jpeg;base64,'+shot.data)
  assert.doesNotMatch(JSON.stringify(state.content),/private|aGVsbG8|snap:3|tabId|tab_id/)
  const screenshot = {...observe,action:'screenshot'}
  assert.deepEqual((await session.call(screenshot)).image,state.image)
  shot.data = 'A'.repeat(Math.ceil(20*1024*1024/3)*4)
  await assert.rejects(session.call(screenshot),/20 MiB/)
  shot.data = '!!!='
  await assert.rejects(session.call(screenshot),/编码无效/)
  shot.data = null
  const unavailable = await session.call(screenshot)
  assert.equal(unavailable.image,undefined)
  assert.equal(unavailable.content.error,shot.capture_error)
  await session.close()
})
