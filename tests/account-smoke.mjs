/** Run with a disposable DSH_HOME, a packaged plugin already installed, and the official CLI entry as argv[2]. */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { tmpdir } from 'node:os'
import { resolve, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

assert(process.argv[2] && process.env.DSH_HOME, 'Supply the Harness CLI path and a disposable DSH_HOME')
const home = relative(tmpdir(), resolve(process.env.DSH_HOME))
assert(home && !home.startsWith('..') && !isAbsolute(home), 'A disposable profile is required')
const user = { id: '1', email: 'qa@example.test', display_name: 'QA Zhishu' }
let chats = 0
let loaded = false
const server = createServer(async (req, res) => {
  let data = ''
  for await (const part of req) data += part
  const path = req.url.slice('/api/v1/client'.length)
  const reply = value => res.end(JSON.stringify({ code: 0, data: value, request_id: 'test', message: '' }))
  if (path === '/auth/login' && JSON.parse(data).password === 'test-only') return reply({ user, access_token: 'dummy-grant' })
  if (req.headers.authorization !== 'Bearer dummy-grant') return res.writeHead(401).end()
  if (path === '/me') return reply(user)
  if (path === '/auth/logout') return reply({})
  if (path === '/models') return reply([{ id: 'qa', name: 'Zhishu Sample', contextWindow: 128000, input: ['text'] }])
  if (path === '/quota') return reply({ windows: [18000, 604800].map(period_seconds =>
    ({ period_seconds, remaining: '8.50', limit: '10', used: '1.25', reserved: '0.25' })) })
  if (path !== '/chat/completions') return res.writeHead(404).end()
  const body = JSON.parse(data)
  assert(body.stream && body.model === 'qa' && req.headers['idempotency-key'])
  chats++
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  if (body.stop?.includes('interrupt')) return res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
  const tool = body.messages.find(msg => msg.tool_call_id === 'call_zhishu')
  if (tool) loaded = tool.content.includes('智枢方案设计')
  if (!tool && body.tools?.some(item => item.function.name === 'skill')) {
    const call = { index: 0, id: 'call_zhishu', type: 'function',
      function: { name: 'skill', arguments: JSON.stringify({ name: 'zhishu-platform' }) } }
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] }) + '\n\n')
    return res.end('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
  }
  // Harness may request a title while the conversation is still waiting for the skill result.
  const parts = tool ? ['Skill result ', 'received'] : ['Sample ', 'title']
  for (const content of parts) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
  res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const launch = () => spawn(process.execPath, [process.argv[2], '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
  env: { ...process.env, ZHISHU_PLATFORM_URL: 'http://127.0.0.1:' + server.address().port }, windowsHide: true,
})
let browser, page, cli = launch()
const timer = setTimeout(() => cli.kill(), 50000)
try {
  const ready = () => new Promise((resolveUrl, reject) => {
    for (const stream of [cli.stdout, cli.stderr]) stream.on('data', chunk => {
      const link = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\S*/)
      if (link) resolveUrl(link[0])
    })
    cli.once('exit', () => reject(new Error('Harness exited before listening')))
  })
  const url = await ready()
  browser = await chromium.launch()
  page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(6000)
  const exact = text => page.getByText(text, { exact: true }).first()
  const account = async () => {
    await exact('智枢').click()
    await exact('平台账号').click()
  }
  await page.goto(url)
  await exact('继续').or(exact('添加 API Key')).first().waitFor()
  if (await exact('继续').isVisible()) await exact('继续').click()
  await exact('添加 API Key').click()
  await exact('稍后配置').click()
  await account()
  await page.locator('input[name=email]').fill(user.email)
  await page.locator('input[name=password]').fill('invalid')
  await exact('登录智枢').click()
  await page.getByRole('alert').filter({ hasText: '登录失败' }).waitFor()
  await page.locator('input[name=password]').fill('test-only')
  await exact('登录智枢').click()
  await exact('QA Zhishu').waitFor()
  assert.equal(await page.getByText('剩余 8.50').count(), 2)
  if (process.env.ZHISHU_SCREENSHOTS) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 810 })
      if (width === 390) {
        await page.keyboard.press('Escape')
        await exact('退出登录').click({ trial: true })
      }
      await page.screenshot({ path: resolve(process.env.ZHISHU_SCREENSHOTS, 'account-' + width + '.png'), animations: 'disabled' })
      assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    }
    await page.setViewportSize({ width: 1280, height: 810 })
  }
  console.log('account and quota verified')
  await page.close()
  const exited = once(cli, 'exit')
  cli.kill()
  await exited
  cli = launch()
  page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  await page.goto(await ready())
  await exact('智枢').waitFor()
  if (await exact('添加 API Key').isVisible()) {
    await exact('添加 API Key').click()
    await exact('稍后配置').click()
  }
  await account()
  await exact('QA Zhishu').waitFor()
  console.log('login restored')
  await exact('新会话').click()
  await exact('请选择模型').click()
  await exact('Zhishu Sample').click()
  const editor = page.locator('[contenteditable=true]').first()
  await editor.fill('hello')
  await editor.press('Enter')
  await exact('Skill result received').waitFor()
  assert(chats >= 2 && loaded, 'Expected the packaged skill result in the follow-up request')
  console.log('skill and chat verified')
  await account()
  await exact('退出登录').click()
  await exact('登录智枢').waitFor()
  await exact('新会话').click()
  await exact('请选择模型').waitFor()
  await exact('添加 API Key').click()
  await exact('稍后配置').click()
  await exact('请选择模型').click()
  await exact('Zhishu Sample').waitFor({ state: 'hidden' })
  console.log('logout verified')
  const { createAdapter } = await import(pathToFileURL(resolve(process.env.DSH_HOME,
    'profiles/web/node_modules/@zhishu/dsh-plugin/model.js')))
  const adapter = createAdapter({ controller: new AbortController(), token: 'dummy-grant',
    base: 'http://127.0.0.1:' + server.address().port + '/api/v1/client' }, [], () => {})
  await assert.rejects(Array.fromAsync(adapter.stream({ model: 'qa', messages: [], stop: ['interrupt'] })),
    /Incomplete Zhishu stream/)
  console.log('truncated stream rejected')
} catch (err) {
  if (page) console.error((await page.locator('body').innerText()).slice(-560))
  throw err
} finally {
  clearTimeout(timer)
  await browser?.close()
  cli.kill()
  server.close()
  server.closeAllConnections()
}
