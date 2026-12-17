import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { previewWorkspace } from '../src/runtime/workspace.js'

test('desktop sandbox exposes a timeout and a prefix-only stderr capture without replaying the command', async () => {
  const writes = []
  let commands = 0
  const stderr = Buffer.from('start' + '字'.repeat(1800) + 'end').toString('base64')
  const remote = previewWorkspace(async (path, method, body) => {
    if (path.endsWith('/acquire')) return { id:randomUUID(), revision:1, pending:false,
      desired_state:'running', observed_state:'running', policy:{command_seconds:30} }
    const task = { id:randomUUID(), state:'finished', uncertain:false }
    if (body.kind === 'command') {
      commands++
      return { ...task, result:{ exit_code:null, timed_out:true, cancelled:false, truncated:true, stdout:'', stderr } }
    }
    writes.push(body)
    return { ...task, result:{ file:{} } }
  }, 'preview')
  const tools = new Map()
  remote.bind({sandbox_tools:{terminal:true},resources:{skill:[]}}, tools, new AbortController().signal,
    {cwd:'/workspace/outputs/run/node',prepare:async()=>{}},false)
  const {structuredContent:result} = await tools.get('exec_command').call({command:'demo',cwd:'/workspace'})
  assert.equal(commands,1)
  assert.equal(result.exitCode,null)
  assert.equal(result.timed_out,true)
  assert.match(result.error,/timed out/)
  assert.equal(result.truncated,true)
  assert.match(result.warning,/prefix/)
  assert.match(result.stderr,/^start字+\n…\n字+end$/)
  assert.equal(writes.length,1)
  assert.equal(writes[0].action,'write')
  assert.equal(writes[0].expected_sha256,null)
  assert.equal(writes[0].data,stderr)
  assert.match(writes[0].path,/^\/workspace\/temp\/run\/node\/[^/]+\.stderr\.log$/)
  assert.equal(result.stderr_capture.path,writes[0].path)
})
