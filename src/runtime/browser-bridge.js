/** One loopback listener per configured dsh plugin. No Chrome launch or HTTP API. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'

const extensionId = 'ilipjodlbghjifgbcafigdfafkokhfki'
const assets = ['engine.js','workflow.js','popup.html','popup.js','background.js','manifest.json']
const disconnected = '浏览器未连接。请在智枢的「浏览器管理」、浏览器控制或 Agent 节点点击「连接本机浏览器」，并确认 Chrome 扩展已启用。'
const error = (code, message) => Object.assign(new Error(message), {code})

export function createBrowserBridge(home, source) {
  const path = join(home, 'zhishu', 'browser-extension')
  const config = join(path, 'pairing.json')
  const { version } = JSON.parse(readFileSync(join(source,'manifest.json'), 'utf8'))
  let server, socket, pairing, unavailable, starting, connectedVersion
  let generation = 0, disposed = false, current = false
  const pending = new Map()

  function status() {
    const state = unavailable ? 'unavailable' : !pairing ? 'unconfigured'
      : !current || connectedVersion && connectedVersion !== version ? 'outdated'
      : socket ? 'connected' : 'waiting'
    return { state, path, version, connectedVersion, error:unavailable }
  }

  function reason() {
    return unavailable || (status().state === 'outdated'
      ? '请在智枢更新浏览器扩展，再到 chrome://extensions 重新加载「智枢浏览器助手」。' : disconnected)
  }

  function disconnect(ws) {
    if (socket !== ws) return
    socket = undefined
    connectedVersion = undefined
    for (const request of pending.values()) {
      request.reject(error('BROWSER_DISCONNECTED','连接已断开，操作结果未知。请核对页面，不要直接重试。'))
    }
    pending.clear()
  }

  function connection(ws) {
    const nonce = randomBytes(32).toString('hex')
    let alive = true
    const timeout = setTimeout(() => ws.terminate(), 5000)
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(timeout)
      disconnect(ws)
    })
    ws.send(JSON.stringify({type:'challenge',nonce}))
    ws.on('message', (raw, binary) => {
      if (binary || disposed || ws.readyState !== WebSocket.OPEN) return ws.terminate()
      let message
      try { message = JSON.parse(raw.toString()) } catch { return ws.terminate() }
      if (!message || typeof message !== 'object') return ws.terminate()
      if (socket !== ws) {
        if (socket || message.type !== 'hello' || typeof message.nonce !== 'string' || typeof message.proof !== 'string' || !/^[a-f0-9]{64}$/.test(message.nonce)
          || !/^[a-f0-9]{64}$/.test(message.proof) || typeof message.version !== 'string'
          || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(message.version)) return ws.terminate()
        const proof = role => createHmac('sha256', pairing.secret)
          .update(role+':'+nonce+':'+message.nonce+':'+message.version).digest()
        if (!timingSafeEqual(proof('client'), Buffer.from(message.proof,'hex'))) return ws.terminate()
        clearTimeout(timeout)
        socket = ws
        generation++
        connectedVersion = message.version
        ws.send(JSON.stringify({type:'ready',proof:proof('server').toString('hex')}))
        const heartbeat = setInterval(() => {
          if (!alive) return ws.terminate()
          alive = false
          ws.send('{"type":"ping"}')
        }, 20000)
        heartbeat.unref()
        ws.once('close', () => clearInterval(heartbeat))
        return
      }
      if (message.type === 'pong') { alive = true; return }
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      if (message.error) request.reject(error(message.error.code, message.error.message))
      else request.resolve(message.result)
    })
  }

  function listen(port) {
    return new Promise((resolve,reject) => {
      const http = createServer((_,res) => res.writeHead(404).end())
      const listener = new WebSocketServer({
        server:http, path:'/zhishu-browser', maxPayload:16 * 1024 * 1024,
        perMessageDeflate:false,
        verifyClient:({origin})=>!disposed && !socket && origin==='chrome-extension://'+extensionId,
      })
      // The connection must not keep a one-shot dsh command alive.
      http.on('connection', client => client.unref())
      const stop = server = () => {
        for (const client of listener.clients) client.terminate()
        listener.close()
        http.close()
        http.closeAllConnections()
      }
      listener.on('connection',connection)
      listener.on('error', cause => {
        if (server === stop) {
          server = undefined
          unavailable = cause.code === 'EADDRINUSE'
            ? '连接端口已占用。请关闭另一个使用此目录的 dsh 实例后再试。'
            : '无法启动本机浏览器连接：'+cause.message
          stop()
        }
        reject(cause)
      })
      http.listen(port, '127.0.0.1', () => {
        http.unref()
        const assigned = http.address().port
        if (disposed) http.close()
        resolve(assigned)
      })
    })
  }

  async function start(install) {
    if (disposed) throw Error('智枢插件已停用')
    if (starting) await starting
    if (disposed) throw Error('智枢插件已停用')
    if (starting) return starting
    starting = (async () => {
      unavailable = undefined
      try {
        if (!pairing && existsSync(config)) {
          const stored = JSON.parse(readFileSync(config,'utf8'))
          if (!Number.isInteger(stored.port) || stored.port < 1024 || stored.port > 65535 ||
              typeof stored.secret !== 'string' || !/^[a-f0-9]{64}$/.test(stored.secret)) throw Error('浏览器配对信息已损坏')
          pairing = stored
          current = assets.every(name => existsSync(join(path,name)) &&
            readFileSync(join(path,name)).equals(readFileSync(join(source,name))))
        }
        if (!pairing && !install) return status()
        if (!server) {
          const port = await listen(pairing?.port ?? 0)
          if (disposed) return status()
          pairing ??= {port, secret:randomBytes(32).toString('hex')}
        }
        if (install && !current) {
          mkdirSync(path, {recursive:true,mode:0o700})
          if (process.platform !== 'win32') chmodSync(path,0o700)
          for (const name of [...assets,'pairing.json']) {
            const dest = join(path,name)
            const temp = dest+'.'+randomUUID()+'.tmp'
            writeFileSync(temp,name==='pairing.json'?JSON.stringify(pairing):readFileSync(join(source,name)),
              {flag:'wx',mode:0o600})
            renameSync(temp,dest)
          }
          current = true
        }
      } catch (cause) {
        unavailable ??= '准备浏览器扩展失败：'+cause.message
      }
      return status()
    })()
    try { return await starting } finally { starting = undefined }
  }

  async function call(method, params, signal, settings) {
    signal?.throwIfAborted()
    const ws = socket
    if (!ws || ws.readyState !== WebSocket.OPEN || !current || connectedVersion !== version) {
      throw error('BROWSER_UNAVAILABLE',reason())
    }
    const id = randomUUID()
    let timer, abort
    try {
      return await new Promise((resolve,reject) => {
        pending.set(id,{resolve,reject})
        abort = () => reject(signal.reason)
        signal?.addEventListener('abort',abort,{once:true})
        timer = setTimeout(() => reject(error('BROWSER_TIMEOUT','等待浏览器超时，结果未知。请先核对页面。')), 45000)
        ws.send(JSON.stringify({id,method,params}), cause => {
          if (cause) reject(error('BROWSER_DISCONNECTED','发送浏览器指令时连接中断，结果未知。'))
        })
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      if (method==='browser.pick' && pending.has(id) && socket===ws && ws.readyState===WebSocket.OPEN) {
        ws.send(JSON.stringify({type:'cancel_pick',id}))
        pending.delete(id)
      }
      if (signal?.aborted && socket === ws && pending.has(id)) {
        // Cancellation can arrive while Chrome is still loading a task-created tab.
        // Keep only this request's cleanup on the same connection, never retry the action.
        const expiry = setTimeout(()=>pending.delete(id),45000)
        expiry.unref()
        pending.set(id,{
          reject:()=>clearTimeout(expiry),
          resolve:result=>{
            clearTimeout(expiry)
            if (settings?.keepTabsOpen) return
            const tabs = method === 'browser.open_tab' && result?.taskCreated === true ? [result]
              : (result?.newTabs ?? []).filter(tab=>tab.openerTabId===params.tab_id && tab.status!=='closed')
            for (const tab of tabs) if (Number.isSafeInteger(tab.id) && socket === ws) {
              void call('browser.close_tab',{tab_id:tab.id},AbortSignal.timeout(2000)).catch(()=>{})
            }
          },
        })
      } else pending.delete(id)
    }
  }

  return {
    call, status, reason, setup:()=>start(true), restore:()=>start(false),
    get connected() { return status().state==='connected' },
    get generation() { return generation },
    close() {
      disposed = true
      if (socket) disconnect(socket)
      server?.()
      server = undefined
    },
  }
}
