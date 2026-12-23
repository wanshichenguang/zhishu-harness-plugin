import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createBrowserBridge } from '../src/runtime/browser-bridge.js'
import { extension, launch } from './fixtures/browser-chrome.mjs'

const html=`<!doctype html><meta charset="utf-8"><base href="/routes/">
<button id="send:order" onclick="document.querySelector('output').textContent='clicked'">查询</button>
<output>idle</output>
<label>港口<input name="port" value="上海"></label>
<input type="checkbox" checked>
<input type="password" value="secret">
<a id="script" href="javascript:void(0)">not a URL</a>
<span class="item" hidden></span><span class="item">visible</span>
<table id="sailings"><tbody>
<tr><td><a href="alpha">云帆</a></td><td class="trip">A1</td><td>2026-10-21</td></tr>
<tr><td><a href="beta">海星</a></td><td class="trip">B2</td><td>2026-10-22</td></tr>
</tbody></table>
<div id="large"></div><script>document.getElementById('large').textContent='X'.repeat(65537)</script>`

test('workflow reads stable fields and scoped rows, without activating or clicking the page', {timeout:45000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'zhishu-workflow-'))
  const web=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(html))
  const bridge=createBrowserBridge(join(root,'dsh'),extension)
  try {
    web.listen(0,'127.0.0.1')
    await once(web,'listening')
    const url='http://127.0.0.1:'+web.address().port+'/'
    const setup=await bridge.setup()
    const command=await launch(join(root,'chrome'),setup.path,bridge,t)
    const active=async()=>(await bridge.call('browser.list_tabs',{})).find(tab=>tab.active).id
    const initial=await active()
    await assert.rejects(bridge.call('browser.match',{selector:'body'}),{code:'INVALID_PARAMS'})
    await assert.rejects(bridge.call('browser.read_field',{tab_id:initial,selector:'body'}),{code:'USER_TAB_PROTECTED'})
    const tab=await bridge.call('browser.open_tab',{url,active:false,session_id:randomUUID()})
    const call=(action,args={},signal)=>bridge.call('browser.'+action,{tab_id:tab.id,...args},signal)
    const read=async(selector,attribute)=>(await call('read_field',{selector,attribute})).value
    const selector='#sailings tbody tr'
    const columns=[{field:'name',selector:'a'},{field:'voyage',selector:'.trip'},
      {field:'date',selector:'td:nth-of-type(3)'},{field:'link',selector:'a',attribute:'href'}]
    assert.deepEqual(await call('match',{selector:'.item'}),{count:2,visibleCount:1,url})
    assert.deepEqual(await call('match',{selector:'td',rowSelector:selector}),
      {count:6,visibleCount:6,rowCount:2,matchedRows:2,uniqueRows:0,url})
    assert.equal(await read('input[name=port]','value'),'上海')
    assert.equal(await read('[type=checkbox]','checked'),'true')
    await assert.rejects(read('[type=password]','value'),{code:'SENSITIVE_FIELD'})
    await assert.rejects(read('button','data-csrf'),{code:'INVALID_PARAMS'})
    await assert.rejects(read('button','onclick'),{code:'INVALID_PARAMS'})
    await assert.rejects(read('a#script','href'),{code:'INVALID_PARAMS'})
    await assert.rejects(read('#large'),{code:'OUTPUT_LIMIT'})
    await assert.rejects(read('.none'),{code:'ELEMENT_NOT_FOUND'})
    await assert.rejects(read('tr'),{code:'ELEMENT_AMBIGUOUS'})
    await assert.rejects(read('[=bad]'),{code:'INVALID_SELECTOR'})
    await assert.rejects(read('@temporary-2'),{code:'INVALID_PARAMS'})
    const rows=[{name:'云帆',voyage:'A1',date:'2026-10-21',link:url+'routes/alpha'},
      {name:'海星',voyage:'B2',date:'2026-10-22',link:url+'routes/beta'}]
    assert.deepEqual(await call('extract_table',{selector,columns}),{url,total:2,truncated:false,rows})
    assert.deepEqual(await call('extract_table',{selector,columns,limit:1}),{url,total:2,truncated:true,rows:rows.slice(0,1)})
    assert.deepEqual(await call('extract_table',{selector:'tr.empty',columns}),{url,total:0,truncated:false,rows:[]})
    assert.deepEqual((await call('extract_table',{selector:'.trip',columns:[{field:'code',selector:':scope'}]})).rows,
      [{code:'A1'},{code:'B2'}])
    await assert.rejects(call('extract_table',{selector:'tr.empty',columns:[{field:'x',selector:'[=bad]'}]}),{code:'INVALID_SELECTOR'})
    await assert.rejects(call('extract_table',{selector,columns:[{field:'constructor',selector:'a'}]}),{code:'INVALID_PARAMS'})
    await assert.rejects(call('extract_table',{selector,columns:[{field:'x',selector:'td'}]}),{code:'ELEMENT_AMBIGUOUS'})
    await assert.rejects(call('pick',{timeout_ms:150}),{code:'PICK_TIMEOUT'})
    const stop=new AbortController()
    const cancelled=assert.rejects(call('pick',{},stop.signal),{name:'AbortError'})
    await delay(100)
    stop.abort()
    await cancelled
    await delay(150)
    const target=(await command('Target.getTargets')).targetInfos.find(info=>info.url===url && info.type==='page')
    const {sessionId}=await command('Target.attachToTarget',{targetId:target.targetId,flatten:true})
    const input=(method,params)=>command('Input.'+method,params,sessionId)
    await call('screenshot')
    async function point(selector) {
      const {x,y}=(await call('read',{selector})).selection
      await input('dispatchMouseEvent',{type:'mouseMoved',x,y})
      await delay(100)
      await input('dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
      await input('dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1})
    }
    async function pick(args,selector) {
      const pending=call('pick',{timeout_ms:3000,...args})
      return (await Promise.all([pending,delay(250).then(()=>point(selector))]))[0]
    }
    const button=await pick({},'button')
    assert.equal(button.count,1)
    assert.equal(await read(button.selector),'查询')
    assert.equal(await read('output'),'idle')
    const table=await pick({pickRows:true},'tr:first-child .trip')
    assert.equal(table.count,2)
    const trip=await pick({rowSelector:table.selector},'tr:last-child .trip')
    assert.equal(trip.uniqueRows,2)
    assert.deepEqual((await call('extract_table',{selector:table.selector,columns:[{field:'trip',selector:trip.selector}]})).rows,
      [{trip:'A1'},{trip:'B2'}])
    const escape=assert.rejects(call('pick',{timeout_ms:3000}),{code:'PICK_CANCELLED'})
    await delay(300)
    for(const type of ['rawKeyDown','keyUp'])await input('dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27})
    await escape
    await point('button')
    assert.equal(await read('output'),'clicked')
    assert.equal(await active(),initial)
    await call('close_tab')
  } finally {
    bridge.close()
    web.close()
    web.closeAllConnections()
    t.after(()=>{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()))
      return rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250})
    })
  }
})
