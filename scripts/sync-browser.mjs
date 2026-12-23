// node scripts/sync-browser.mjs [path/to/browser-mvp/extension] [--check]
// Copy the action implementation, never the upstream transport, UI or credentials.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Script } from 'node:vm'

const args = process.argv.slice(2)
const source = resolve(args.find(arg => arg !== '--check') || 'D:/project/browser-mvp/extension')
const output = new URL('../browser-extension/engine.js', import.meta.url)
const files = [
  'background', 'cdp', 'frames', 'capture', 'tabs', 'page-observation', 'dom', 'field-input',
  'page-actions', 'background-tabs', 'action-wait', 'router', 'browser-events',
]
const actions = [
  'list_tabs', 'open_tab', 'close_tab', 'observe', 'read', 'click', 'type', 'press',
  'wait', 'screenshot', 'get_state', 'navigate', 'select', 'set_checked', 'go_back',
].map(name => 'browser.' + name)

const read = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')
// The plugin wrapper includes private editor commands and versions independently.
const actionVersion = '0.5.35'
const upstream = JSON.parse(await read(resolve(source, 'manifest.json')))
if (actionVersion !== upstream.version) throw Error('Review the upstream action changes and update actionVersion before syncing')
const code = Object.fromEntries(await Promise.all(files.map(async file => [file, await read(resolve(source, file + '.js'))])))

// Sections are bounded by declarations rather than line numbers. Abort before
// writing if an upstream edit moves, removes or duplicates a boundary.
function section(file, start, end) {
  const text = code[file]
  function index(marker) {
    const i = text.indexOf(marker)
    if (i < 0 || i !== text.lastIndexOf(marker)) throw Error(`${file}.js: expected one "${marker}"`)
    return i
  }
  const a = start ? index(start) : 0
  const b = end ? index(end) : text.length
  if (a >= b) throw Error(file + '.js: unexpected section order')
  return text.slice(a, b).trimEnd()
}

const router = [
  section('router', null, '  if (action === "browser.history")'),
  section('router', '  if (action === "browser.open_tab")', '  if (action === "browser.group_tab")'),
  '  switch (action) {',
  ...section('router', '    case "browser.observe":', '    default: throw')
    .split(/(?=^    case "browser\.)/m)
    .filter(branch => actions.includes(branch.match(/case "(browser\.\w+)"/)?.[1])),
  section('router', '    default: throw'),
].join('\n')
for (const action of actions) {
  if (!router.includes(JSON.stringify(action))) throw Error('Missing route: ' + action)
}

const engine = [
  '// Generated from browser-mvp ' + upstream.version + ' by scripts/sync-browser.mjs. Edit the upstream actions, then sync.',
  section('background', 'const MAX_MESSAGE_TEXT_LENGTH', 'let nativePort'),
  section('background', 'const attachedTabIds', 'const consoleLogsByTabId'),
  section('background', 'const activeDialogsByTabId', 'const fileChoosersById'),
  section('background', 'const frameContextsByTabId', 'const downloadsById'),
  section('background', 'const MAX_NETWORK_BODY_CHARACTERS', 'const ALLOWED_HOST_METHODS'),
  code.cdp,
  section('frames', null, 'function frameSafeUrl'),
  section('frames', 'async function prepareLocatorTarget'),
  code.capture,
  section('tabs', null, 'async function readBrowserHistory'),
  section('tabs', 'function waitForTabComplete', 'async function readTabsContent'),
  section('tabs', 'async function readBrowserSessions', 'async function nameBrowserSession'),
  section('tabs', 'async function groupTabForSession', 'async function finalizeBrowserSession'),
  code['page-observation'],
  section('dom', null, 'function checkScriptException'),
  section('field-input', null, 'const PASTE_KEY_CODES'),
  section('page-actions', null, 'async function uploadFiles'),
  section('page-actions', 'const KEY_ALIASES', 'async function scroll'),
  code['background-tabs'],
  code['action-wait']
    .replace(/const guardedInput = new Set\(\[[^\]]+\]\);/, 'const guardedInput = new Set(["browser.click","browser.press","browser.type","browser.select","browser.set_checked"]);')
    .replace(' || action === "browser.activate_tab"', '')
    .replace('input && action !== "browser.upload_files"', 'input'),
  router,
  section('browser-events', 'function createDialogOpenWaiter', 'function eventWaiterKey'),
  section('browser-events', 'chrome.debugger.onEvent', '  if (method === "Runtime.consoleAPICalled")'),
  section('browser-events', '  if (method === "Page.javascriptDialogOpening")', '  if (method === "Page.fileChooserOpened")'),
  section('browser-events', '  if (method === "Page.frameNavigated"', '  networkEntriesByTabId.delete(tabId);\n  for'),
  '});',
  section('browser-events', 'chrome.tabs.onUpdated', 'chrome.downloads.onCreated')
    .replace(/^  (?:consoleLogs|networkEntries)ByTabId\.delete\(tabId\);\n/gm, ''),
  'const browserMethods = new Set(' + JSON.stringify(actions) + ');',
].map(part => part.trimEnd()).join('\n\n') + '\n'

new Script(engine, {filename: 'engine.js'})
for (const [, name] of engine.matchAll(/"(browser\.\w+)"/g)) {
  if (!actions.includes(name)) throw Error('Unexpected browser action: ' + name)
}
if (/connectNative|NativeHost|chrome\.(?:downloads|history)\b/.test(engine)) throw Error('Unexpected upstream API')
if (args.includes('--check')) {
  if (engine !== await read(output)) throw Error('Run scripts/sync-browser.mjs to refresh engine.js')
} else {
  await writeFile(output, engine)
}
console.log('Browser actions:', upstream.version, actions.length, 'methods')
