// MV3 service worker for the local Zhishu plugin. Only the paired socket can dispatch actions.
importScripts('engine.js','workflow.js')

const version = chrome.runtime.getManifest().version
const encoder = new TextEncoder()
const hex32 = /^[0-9a-f]{64}$/i
const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const retries = [1000, 2000, 5000, 10000, 30000, 60000]
const wakeAlarm = 'zhishu-browser-reconnect'
const unavailable = '请在本机打开 DeepSeek Harness 并启用智枢插件。'
const unpaired = '请在智枢插件中重新连接浏览器助手。'
let current = null
let retryTimer
let attempt = 0
let reason = ''

function disconnect(session, message) {
  if (current !== session) return
  current = null
  cancelWorkflowPicks(session)
  clearTimeout(session.timeout)
  session.socket?.close()
  reason = message
  const delay = retries[Math.min(attempt++, retries.length - 1)]
  retryTimer = setTimeout(connect, delay)
}

function send(session, message) {
  if (session !== current || session.socket.readyState !== WebSocket.OPEN) return
  session.socket.send(JSON.stringify(message))
}

// Request IDs are unique across connections. Never replay an action if its
// response was lost, or send the old page's result to a new connection.
const recent = new Set()
async function execute(session, { id, method, params = {} }) {
  try {
    if (!browserMethods.has(method) && !workflowMethods.has(method)) throw new BrowserActionError('不支持此浏览器操作', 'METHOD_NOT_FOUND')
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new BrowserActionError('浏览器参数必须是对象', 'INVALID_PARAMS')
    }
    if (recent.has(id)) throw new BrowserActionError('此请求已经执行，请检查页面状态', 'DUPLICATE_REQUEST')
    recent.add(id)
    if (recent.size > 2048) recent.delete(recent.values().next().value)
    const result = workflowMethods.has(method) ? await workflowAction(session,id,method,params)
      : await routeBrowserAction({ ...params, action: method })
    send(session, { id, result })
  } catch (error) {
    send(session, { id, error: { code: error.code || 'INTERNAL_ERROR', message: String(error.message || error), data: error.data } })
  }
}

async function receive(session, text) {
  if (current !== session) return
  const frame = JSON.parse(text)
  if (!session.transcript) {
    if (frame.type !== 'challenge' || !hex32.test(frame.nonce)) throw Error()
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)))
    session.transcript = frame.nonce + ':' + nonce + ':' + version
    const signature = await crypto.subtle.sign('HMAC', session.key, encoder.encode('client:' + session.transcript))
    send(session, { type: 'hello', nonce, version, proof: toHex(new Uint8Array(signature)) })
    return
  }
  if (!session.ready) {
    if (frame.type !== 'ready' || !hex32.test(frame.proof)) throw Error()
    const signature = Uint8Array.from(frame.proof.match(/../g), byte => parseInt(byte, 16))
    const valid = await crypto.subtle.verify('HMAC', session.key, signature, encoder.encode('server:' + session.transcript))
    if (!valid || current !== session) throw Error()
    session.key = null
    session.ready = true
    attempt = 0
  } else if (frame.type === 'ping') {
    send(session, { type: 'pong' })
  } else if (frame.type === 'cancel_pick' && typeof frame.id === 'string') {
    cancelWorkflowPicks(session,frame.id)
  } else if (typeof frame.id === 'string' && frame.id && typeof frame.method === 'string') {
    void execute(session, frame).catch(() => disconnect(session, unavailable))
  } else {
    throw Error()
  }
  clearTimeout(session.timeout)
  session.timeout = setTimeout(() => disconnect(session, unavailable), 55000)
}

async function connect() {
  if (current) return
  clearTimeout(retryTimer)
  retryTimer = null
  reason = ''
  const session = current = { ready: false }
  session.timeout = setTimeout(() => disconnect(session, unavailable), 10000)
  try {
    const response = await fetch(chrome.runtime.getURL('pairing.json'), { cache: 'no-store' })
    if (!response.ok) throw Error()
    const { port, secret } = await response.json()
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof secret !== 'string' || !hex32.test(secret)) throw Error()
    session.key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    if (current !== session) return
    const socket = session.socket = new WebSocket('ws://127.0.0.1:' + port + '/zhishu-browser')
    // Serialize handshake frames: a command may already be waiting when
    // Web Crypto finishes checking the server. Commands run independently.
    let frames = Promise.resolve()
    socket.onmessage = ({ data }) => {
      frames = frames.then(() => receive(session, data)).catch(() => disconnect(session, unpaired))
    }
    socket.onerror = socket.onclose = () => disconnect(session, unavailable)
  } catch {
    disconnect(session, unpaired)
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html')) return
  if (message?.type === 'reconnect') void connect()
  if (message?.type === 'status' || message?.type === 'reconnect') {
    reply({ status: current?.ready ? 'connected' : current ? 'connecting' : 'disconnected', reason })
  }
})

// MV3 can discard in-memory retries when the worker is idle. The alarm
// restarts the worker; a live worker already has its own bounded backoff.
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === wakeAlarm && !retryTimer) void connect()
})
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
void chrome.alarms.create(wakeAlarm, { periodInMinutes: 1 })
void connect()
