const label = document.querySelector('#status')
const detail = document.querySelector('#detail')
const button = document.querySelector('#retry')

async function refresh(reconnect = false) {
  if (reconnect) button.disabled = true
  try {
    const { status, reason } = await chrome.runtime.sendMessage({ type: reconnect ? 'reconnect' : 'status' })
    label.dataset.status = status
    label.textContent = { connected: '已连接', connecting: '正在连接…', disconnected: '未连接' }[status]
    detail.textContent = reason || (status === 'connected' ? '本机智枢插件已就绪。' : '正在连接本机智枢插件。')
    button.disabled = status !== 'disconnected'
  } catch {
    label.dataset.status = 'disconnected'
    label.textContent = '扩展暂不可用'
    detail.textContent = '请在扩展程序管理页重新加载智枢浏览器助手。'
    button.disabled = false
  }
}
button.addEventListener('click', () => refresh(true))
void refresh()
setInterval(refresh, 1500)
