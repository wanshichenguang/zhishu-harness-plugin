/** Run with node --experimental-transform-types --test tests/local-code.mjs. Set ZHISHU_HARNESS_ROOT for the real process provider. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { runLocalCode } from '../src/runtime/local-code.js'

const session = { id: 'workflow', header: { cwd: process.cwd() } }
const base = { cwd: process.cwd(), session, signal: new AbortController().signal, outputBytes: 65536 }
const snippet = { language: 'javascript', code: 'function main({text}) {return {text}}', inputs: { text: 'hello' } }
const policy = { mode: 'workspace-write', workspaceRoot: process.cwd() }
const sandboxPolicy = { resolve: request => { assert.equal(request.session,session); return policy } }

test('missing policy, missing sandbox and aborted preparation prevent launch', async () => {
  const subprocess = { resolveExecutable: () => assert.fail(), spawn: () => assert.fail() }
  const controller = new AbortController()
  const services = {}
  const options = { ...base, subprocess, ctx: { get: key => services[key] }, signal: controller.signal }
  await assert.rejects(runLocalCode(options, snippet), /沙盒策略/)
  services.sandboxPolicy = sandboxPolicy
  await assert.rejects(runLocalCode(options, snippet), /沙盒策略/)
  services.sandbox = { async confine(argv, selected, signal) {
    assert.equal(selected,policy)
    assert(!signal.aborted)
    controller.abort()
    return { argv }
  } }
  await assert.rejects(runLocalCode(options, snippet), { name: 'AbortError' })
})

test('uses confined argv and waits for the entire managed process range after an error', async () => {
  const events = []
  const services = { sandboxPolicy, sandbox: { async confine(argv, selected) {
    assert.equal(selected, policy)
    assert(!argv.join(' ').includes(snippet.inputs.text))
    return { argv: ['test-sandbox', ...argv] }
  } } }
  const subprocess = { resolveExecutable: () => assert.fail(), spawn(spec) {
    assert.equal(spec.argv[0], 'test-sandbox')
    assert.equal(spec.cwd, base.cwd)
    assert.deepEqual(JSON.parse(spec.stdio.stdin.data), { code: snippet.code, inputs: snippet.inputs })
    return { done: Promise.reject(Error('could not start')), terminate: () => events.push('terminated'),
      async waitForExit() { await Promise.resolve(); events.push('exited'); return true } }
  } }
  await assert.rejects(runLocalCode({ ...base, subprocess, ctx: { get: key => services[key] } }, snippet), /could not start/)
  assert.deepEqual(events, ['terminated','exited'])
})

test('local Python and JS use the caller directory, split logs, stop on abort and reject malformed or oversized output',
  { skip: !process.env.ZHISHU_HARNESS_ROOT }, async () => {
    const require = createRequire(resolve(process.env.ZHISHU_HARNESS_ROOT,'packages/platform/platform-client/package.json'))
    const { Context } = require('@deepseek-ai/cordis')
    const Local = require('@deepseek-ai/dsh-subprocess-local').default
    const ctx = new Context()
    const cwd = await mkdtemp(join(tmpdir(), 'zhishu-code-'))
    try {
      await ctx.plugin(Local)
      const subprocess = ctx.get('subprocess')
      const options = { ...base, cwd, subprocess, ctx: { get: key => {
        assert.equal(key, 'sandboxPolicy')
        return { resolve: () => ({mode:'danger-full-access',workspaceRoot:cwd}) }
      } } }
      const text = '你好，世界! \n "quoted"'
      const py = await runLocalCode(options, { language: 'python3', inputs: { text }, code:
        'def main(text):\n    from pathlib import Path\n    Path("sample.txt").write_bytes(text.encode("utf-8"))\n    print("写入成功")\n    return {"text":text}' })
      assert.deepEqual(py.outputs, { text })
      assert.equal(py.logs.trim(), '写入成功')
      const js = code => ({ language: 'javascript', inputs: { extra: 'done' }, code })
      const result = await runLocalCode(options, js(`async function main({extra}) {
        const fs = require('node:fs/promises')
        const data = await fs.readFile('sample.txt','utf8')
        await fs.writeFile('proof.txt',extra)
        console.log('verified')
        return {data}
      } // ends in a comment`))
      assert.deepEqual(result.outputs, { data:text })
      assert.equal(result.logs.trim(),'verified')
      assert.equal(await readFile(join(cwd,'proof.txt'),'utf8'),'done')
      await assert.rejects(runLocalCode(options, js('function main(){ return [] }')), /JSON/)
      await assert.rejects(runLocalCode(options, js('function main(){ throw Error("bad node") }')),
        error => error.codeLogs?.includes('bad node') && error.retryable === true)
      await assert.rejects(runLocalCode(options, js('function main(){ return {x:"a".repeat(70000)} }')), /超过限制/)
      const waiting = js('async function main(){ await new Promise(resolve => setTimeout(resolve, 30000)); return {} }')
      await assert.rejects(runLocalCode({ ...options, timeoutMs: 500 }, waiting), /超时/)
      const controller = new AbortController()
      const pending = runLocalCode({ ...options, signal: controller.signal }, waiting)
      setTimeout(() => controller.abort(), 200)
      await assert.rejects(pending, { name:'AbortError' })
    } finally {
      await ctx.fiber.dispose()
      await rm(cwd, { recursive:true, force:true })
    }
  })
