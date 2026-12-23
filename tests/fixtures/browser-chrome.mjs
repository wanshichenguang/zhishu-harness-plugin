// Install the extension over Chrome's private pipe. Tests use the product bridge for all
// operations except the human mouse / keyboard gestures required by the element picker.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

export const extension = fileURLToPath(new URL('../../browser-extension/', import.meta.url))
const chrome = process.env.CHROME_PATH || (process.platform === 'win32'
  ? join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe')
  : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')

export async function connected(bridge) {
  const deadline = Date.now() + 15000
  while ((await bridge.status()).state !== 'connected' && Date.now() < deadline) await delay(100)
  const status=await bridge.status()
  assert.equal(status.state, 'connected', status.error || 'Chrome extension did not connect')
}

export async function launch(profile, path, bridge, t) {
  const child = spawn(chrome, ['--headless=new', '--user-data-dir=' + profile, '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', 'about:blank'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  })
  await once(child, 'spawn')
  const exited = once(child, 'exit')
  const [, , , input, output] = child.stdio
  const send = (id, method, params, sessionId) => input.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  const pending=new Map()
  let sequence=2
  function command(method,params,sessionId) {
    const id=++sequence
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject})
      send(id,method,params,sessionId)
    })
  }
  t.after(async () => {
    if (child.exitCode === null && input.writable) send(2, 'Browser.close')
    await Promise.race([exited, delay(3000, null, { ref:false })])
    if (child.exitCode === null) child.kill()
    await exited
  })
  let buffer = ''
  const installed = new Promise((resolve, reject) => {
    input.on('error', reject)
    output.on('error', reject)
    output.setEncoding('utf8').on('data', chunk => {
      const frames = (buffer + chunk).split('\0')
      buffer = frames.pop()
      for (const frame of frames) {
        const { id, error, result } = JSON.parse(frame)
        if (id === 1) error ? reject(Error(error.message)) : resolve(result)
        const request=pending.get(id)
        if(request) {
          pending.delete(id)
          error ? request.reject(Error(error.message)) : request.resolve(result)
        }
      }
    })
    send(1, 'Extensions.loadUnpacked', { path })
  })
  await Promise.race([installed, exited.then(() => { throw Error('Chrome exited before installation') }),
    delay(15000, null, { ref:false }).then(() => { throw Error('Chrome extension load timed out') })])
  await connected(bridge)
  return command
}
