import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createBrowserBridge } from '../src/runtime/browser-bridge.js'

const extension = fileURLToPath(new URL('../browser-extension/',import.meta.url))
test('setup stays private, rejects unpaired connections and can recover after port contention', {timeout:10000},async t => {
  const home = mkdtempSync(join(tmpdir(),'zhishu-bridge-'))
  const bridge = createBrowserBridge(home,extension)
  const other = createBrowserBridge(home,extension)
  t.after(()=>{
    bridge.close()
    other.close()
    assert.equal(dirname(resolve(home)), resolve(tmpdir()))
    rmSync(home,{recursive:true,force:true})
  })
  assert.equal((await bridge.restore()).state,'unconfigured')
  const [a,b] = await Promise.all([bridge.setup(),bridge.setup()])
  assert.deepEqual(a,b)
  assert.equal(a.state,'waiting')
  const pair = join(a.path,'pairing.json')
  const {port,secret} = JSON.parse(readFileSync(pair,'utf8'))
  assert.ok(!JSON.stringify(a).includes(secret))
  const url = 'ws://127.0.0.1:'+port+'/zhishu-browser'
  const website = new WebSocket(url,{origin:'https://example.org'})
  const [err] = await once(website,'error')
  assert.match(err.message,/401|403/)
  const bogus = new WebSocket(url,{origin:'chrome-extension://ilipjodlbghjifgbcafigdfafkokhfki'})
  const [first] = await once(bogus,'message')
  assert.equal(JSON.parse(first).type,'challenge')
  bogus.send(JSON.stringify({type:'hello',version:a.version,nonce:'0'.repeat(64),proof:'1'.repeat(64)}))
  await once(bogus,'close')
  assert.equal(bridge.status().state,'waiting')
  assert.equal((await other.restore()).state,'unavailable')
  assert.equal((await other.setup()).state,'unavailable')
  assert.equal(JSON.parse(readFileSync(pair)).secret,secret)
  bridge.close()
  assert.equal((await other.setup()).state,'waiting')
  await assert.rejects(other.call('browser.list_tabs',{}),/未连接/)
  other.close()
  writeFileSync(join(a.path,'popup.js'),'outdated')
  const upgrade = createBrowserBridge(home,extension)
  try {
    assert.equal((await upgrade.restore()).state,'outdated')
    assert.equal((await upgrade.setup()).state,'waiting')
    assert.deepEqual(readFileSync(join(a.path,'popup.js')),readFileSync(join(extension,'popup.js')))
    assert.equal(JSON.parse(readFileSync(pair)).secret,secret)
  } finally { upgrade.close() }
})
