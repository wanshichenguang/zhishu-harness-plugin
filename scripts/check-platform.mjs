/** Detect drift in the workflow runtime and evidence UI before a coordinated release. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseReviewNode, validateAgentReviews } from '../src/runtime/workflow-review.ts'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const platform = resolve(process.argv[2] || resolve(root, '../deepseek-harness'))
const source = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
function compare(local, upstream) {
  if (source(resolve(root, local)) === source(resolve(platform, upstream))) return
  console.error('Platform mismatch:', local, upstream)
  process.exitCode = 1
}
const cases = JSON.parse(source(resolve(platform,'platform/rust/src/workflow/review-cases.json')))
for (const {case:name,data,ok} of cases) {
  const check=()=>data.type==='dsh-agent'?validateAgentReviews(data):parseReviewNode(data)
  if(ok)assert.doesNotThrow(check,name)
  else assert.throws(check,name)
}
console.log('Rust / desktop review cases:',cases.length)
for (const file of ['SourceMap.tsx', 'source-map.css', 'office-preview.ts', 'RunCards.tsx', 'run-cards.css']) compare('src/' + file, 'platform/frontend/src/' + file)
const chat=source(resolve(platform,'platform/frontend/src/WorkflowApp.tsx'))
const helpers=source(resolve(root,'src/workflow-chat-shared.ts'))
for (const name of ['followLiveContent','toolOutput']) {
  const start=chat.indexOf('function '+name+'(')
  const end=chat.indexOf('\n}',start)
  if(start<0 || end<0 || !helpers.includes('export '+chat.slice(start,end+2))) {
    console.error('Platform chat mismatch:',name)
    process.exitCode=1
  }
}
