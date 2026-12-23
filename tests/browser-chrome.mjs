// node --experimental-transform-types tests/browser-chrome.mjs (optional: set CHROME_PATH)
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { createBrowserBridge } from '../src/runtime/browser-bridge.js'
import { browserSession } from '../src/runtime/browser-tools.js'
import { connected, extension, launch } from './fixtures/browser-chrome.mjs'

const html = `<!doctype html><meta charset="utf-8"><title>本机测试</title>
<main>
<label>提单号<input value="旧值"></label>
<button onclick="document.querySelector('output').textContent=document.querySelector('input').value">查询</button>
<output role="status">等待查询</output>
<label>港口<select><option value="SZ">深圳</option><option value="SH">上海</option></select></label>
<label><input id="tracking" type="checkbox">跟踪</label>
<span role="status" id="key"></span>
<script>document.onkeydown = event => document.querySelector('#key').textContent = event.key</script>
<a href="/details" target="_blank">详情</a>
</main>`

test('two local workflows use different background pages and clean up only their own tabs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'zhishu-browser-'))
  const web = createServer((req, res) => {
    if (req.url === '/redirect') return res.writeHead(302, {Location:'/details'}).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(req.url === '/details' ? '<main>提单详情</main>' : html)
  })
  const home = join(root, 'dsh')
  let bridge = createBrowserBridge(home, extension)
  try {
    web.listen(0, '127.0.0.1')
    await once(web, 'listening')
    const origin = 'http://127.0.0.1:' + web.address().port
    const setup = await bridge.setup()
    assert.equal(setup.state, 'waiting', setup.error)
    await launch(join(root, 'chrome'), setup.path, bridge, t)
    const tabs = () => bridge.call('browser.list_tabs', {})
    const initial = await tabs()
    const active = initial.filter(tab => tab.active).map(tab => tab.id)
    assert.ok(active.length > 0)
    const [one, two] = [browserSession(bridge, randomUUID()), browserSession(bridge, randomUUID())]
    const page = 'main'
    const list = async session => (await session.call({action:'list_tabs'})).content.pages
    const read = async (session, selector, alias=page) => (await session.call({action:'read', page:alias, selector})).content
    const fill = async (session, id) => {
      const url = origin + '/' + id
      const opened = await session.call({action:'open_tab', page, url})
      assert.equal(opened.content.ready, true)
      assert.deepEqual((await list(session)).map(item => item.url), [url])
      const controls = (await session.call({action:'observe', page, region:'page'})).content.controls.items
      const selector = controls.find(control => control.tag === 'input').ref
      assert.match(selector, /^@/)
      const typed = await session.call({action:'type', page, selector, text:id})
      assert.equal(typed.content.verified, true)
      await session.call({action:'click', page, selector:'button'})
      assert.equal((await read(session, 'output')).text, id)
    }
    await Promise.all([fill(one, 'BL-001'), fill(two, 'BL-002')])
    const state = await one.call({action:'get_state', page, limit:2})
    assert.equal(state.content.url, origin + '/BL-001')
    assert.equal(state.content.snapshot.nodes.length, 2)
    assert.equal(state.content.snapshot.next_offset, 2)
    assert.match(state.image?.url ?? '', /^data:image\/jpeg;base64,\/9j\//, state.content.error)
    const pressed = await one.call({action:'press', page, key:'Escape'})
    assert.equal(pressed.content.key, 'Escape')
    assert.equal((await read(one, '#key')).text, 'Escape')
    const selected = await one.call({action:'select', page, selector:'select', values:['上海']})
    assert.deepEqual(selected.content.values, ['SH'])
    assert.equal((await read(one, 'select')).value, 'SH')
    const checked = await one.call({action:'set_checked', page, selector:'#tracking', checked:true})
    assert.equal(checked.content.checked, true)
    assert.equal((await read(one, '#tracking')).checked, true)
    const shot = await one.call({action:'screenshot', page, format:'png'})
    assert.match(shot.image?.url ?? '', /^data:image\/png;base64,iVBORw0KGgo/, shot.content.error)
    const opened = await one.call({action:'click', page, selector:'a'})
    assert.equal(opened.content.newTabs?.length, 1)
    const [child] = opened.content.newTabs
    assert.equal(child.active, false)
    assert.equal((await read(one, 'main', child.page)).text, '提单详情')
    await assert.rejects(read(two, 'main', child.page), /没有该页面/)
    const details = origin + '/details'
    const navigation = await one.call({action:'navigate', page, url:origin + '/redirect'})
    assert.equal((await one.call({action:'wait', page, condition:{text:'提单详情'}})).content.matched, true)
    assert.equal((await read(one, 'main')).text, '提单详情')
    assert.equal(navigation.content.url, details)
    assert.equal(navigation.content.ready, true)
    const back = await one.call({action:'go_back', page})
    assert.equal(back.content.direction, 'back')
    const returned = await one.call({action:'wait', page, condition:{url:'/BL-001'}})
    assert.equal(returned.content.matched, true)
    assert.equal(returned.content.last.url, origin + '/BL-001')
    assert.equal((await read(one, 'button')).text, '查询')
    assert.deepEqual((await tabs()).filter(tab => tab.active).map(tab => tab.id), active)
    await one.close()
    assert.equal((await read(two, 'output')).text, 'BL-002')
    assert.deepEqual((await tabs()).filter(tab => tab.taskCreated).map(tab => tab.url), [origin + '/BL-002'])
    await two.call({action:'close_tab', page})
    await two.close()
    assert.deepEqual((await tabs()).map(tab => tab.id), initial.map(tab => tab.id))

    bridge.close()
    bridge = createBrowserBridge(home, extension)
    await bridge.restore()
    await connected(bridge)
    assert.deepEqual((await tabs()).map(tab => tab.id), initial.map(tab => tab.id))

    // Closing the run releases its aliases even when the user keeps the actual pages.
    const keep = browserSession(bridge,randomUUID())
    await keep.call({action:'open_tab',page,url:origin+'/keep'})
    keep.keepTabsOpen()
    await keep.call({action:'click',page,selector:'a'})
    await keep.close()
    await assert.rejects(list(keep),/会话已结束/)
    const next = browserSession(bridge,randomUUID())
    assert.deepEqual(await list(next),[])
    await next.call({action:'open_tab',page,url:origin+'/auto-close'})
    await next.close()
    const remaining = await tabs()
    assert.deepEqual(remaining.filter(t=>t.taskCreated).map(t=>t.url).sort(),[origin+'/details',origin+'/keep'])
    assert.deepEqual(remaining.filter(t=>t.active).map(t=>t.id),active)
  } finally {
    bridge.close()
    web.close()
    web.closeAllConnections()
    t.after(() => {
      assert.equal(dirname(resolve(root)), resolve(tmpdir()))
      return rm(root, { recursive:true, force:true, maxRetries:8, retryDelay:250 })
    })
  }
})
