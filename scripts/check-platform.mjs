/** Detect drift in the workflow runtime and evidence UI before a coordinated release. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const platform = resolve(process.argv[2] || resolve(root, '../deepseek-harness'))
const source = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
function compare(local, upstream) {
  if (source(resolve(root, local)) === source(resolve(platform, upstream))) return
  console.error('Platform mismatch:', local, upstream)
  process.exitCode = 1
}
for (const module of ['agent-prompt', 'deferred-tools', 'citation-text', 'failure', 'files', 'knowledge', 'native-engine', 'native-nodes-host',
  'native-nodes-values', 'native-nodes', 'node-registry', 'sandbox-team', 'sandbox-tools']) {
  const file = 'workflow-' + module + '.ts'
  compare('src/runtime/' + file, 'packages/platform/platform-client/src/' + file)
}
for (const file of ['SourceMap.tsx', 'source-map.css', 'office-preview.ts']) compare('src/' + file, 'platform/frontend/src/' + file)
