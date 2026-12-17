/** Run an authorized Code node with the active Harness file policy and process lifecycle. */
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { WorkflowNodeFailure, WorkflowOutputLimitError } from './workflow-failure.ts'

// Keep code and input values out of command lines. stdout carries just the result.
const pythonMain = `import contextlib, json, sys
request = json.load(sys.stdin)
scope = {'__name__': 'workflow_node'}
with contextlib.redirect_stdout(sys.stderr):
    exec(compile(request['code'], 'workflow-node.py', 'exec'), scope)
    result = scope['main'](**request['inputs'])
json.dump(result, sys.stdout, allow_nan=False, ensure_ascii=False)
`
const javascriptMain = `
const {code, inputs} = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
console.log = console.info = console.debug = console.error
const main = new Function('require', code + '\\n;return main;')(require)
Promise.resolve(main(inputs)).then(result => process.stdout.write(JSON.stringify(result)))
`
const jsonObject = z.record(z.string(), z.json())
const codeCall = z.object({ language: z.enum(['python3', 'javascript']), code: z.string().min(1), inputs: jsonObject })

async function pythonPath(subprocess, python, signal) {
  if (python) return subprocess.resolveExecutable(python, undefined, signal)
  const windows = process.platform === 'win32'
  const candidates = windows ? ['python.exe', 'python3.exe'] : ['python3', 'python']
  if (process.resourcesPath) candidates.unshift(join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies',
    'python', windows ? 'python.exe' : 'bin/python3'))
  for (const program of candidates) {
    try { return await subprocess.resolveExecutable(program, undefined, signal) }
    catch (error) {
      if (error.name !== 'SubprocessExecutableNotFoundError') throw error
    }
  }
  throw Error('没有找到 Python 3，请检查本机 Python 环境')
}

/**
 * @param options - Local services, session, authorized directory, abort signal and per-stream byte limit.
 * @param payload - Code language, main function and JSON inputs from the workflow engine.
 * @returns Named output variables and separate print/console logs.
 */
export async function runLocalCode(options, payload) {
  const { ctx, session, subprocess, cwd, signal, outputBytes, timeoutMs = 300000 } = options
  signal.throwIfAborted()
  if (!subprocess?.spawn || !subprocess.resolveExecutable) throw Error('当前 Harness 未提供本机进程服务')
  if (!cwd || !isAbsolute(cwd)) throw Error('请选择本机工作目录')
  const { language, code, inputs } = codeCall.parse(payload)
  const deadline = AbortSignal.timeout(timeoutMs)
  const lifetime = AbortSignal.any([signal, deadline])
  const policy = ctx?.get?.('sandboxPolicy')?.resolve(session ? { session } : {})
  if (!policy || !['workspace-write', 'read-only', 'danger-full-access'].includes(policy.mode))
    throw Error('当前 Harness 未提供可用的沙盒策略')
  const python = language === 'python3'
  const executable = python
    ? await pythonPath(subprocess, options.python ?? process.env.DSH_WORKFLOW_PYTHON, lifetime)
    : process.env.DSH_DESKTOP_NODE_EXECUTABLE || process.execPath
  let argv = python ? [executable, '-X', 'utf8', '-c', pythonMain] : [executable, '--input-type=commonjs', '-e', javascriptMain]
  if (policy.mode !== 'danger-full-access') {
    const sandbox = ctx.get('sandbox')
    if (!sandbox?.confine) throw Error('当前 Harness 无法应用本机沙盒策略')
    const confined = await sandbox.confine(argv, session ? policy : { ...policy, workspaceRoot: cwd }, lifetime)
    argv = confined.argv
  }
  lifetime.throwIfAborted()
  const stdoutLimit = outputBytes+4*Math.ceil((options.fileBytes??0)/3)
  const child = subprocess.spawn({
    argv, cwd, signal: lifetime, graceMs: 1000,
    ...(!python && process.versions.electron && executable === process.execPath ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
    stdio: { stdin: { data: JSON.stringify({ code, inputs }) }, stdout: { maxBytes: stdoutLimit }, stderr: { maxBytes: outputBytes } },
  })
  try {
    const outcome = await child.done
    signal.throwIfAborted()
    const output = child.collected.stdout.readFrom(0), diagnostics = child.collected.stderr.readFrom(0)
    const logs = diagnostics.text
    if (deadline.aborted) throw Object.assign(new WorkflowNodeFailure('本机代码执行超时', false), { codeLogs: logs })
    if (output.lossy || diagnostics.lossy) throw new WorkflowOutputLimitError('本机代码输出或运行日志超过限制')
    if (outcome.signal || outcome.exitCode === null) throw Error('本机代码进程意外停止')
    if (outcome.exitCode !== 0) throw Object.assign(new WorkflowNodeFailure(
      '本机代码执行失败 · ' + (logs.trim().slice(-350) || outcome.exitCode), true), { codeLogs: logs })
    try {
      const outputs = jsonObject.parse(JSON.parse(output.text))
      if (options.fileBytes) {
        const { __files, ...fields } = outputs
        if (Buffer.byteLength(JSON.stringify(fields))>outputBytes) throw new WorkflowOutputLimitError('本机代码输出超过限制')
      }
      return { outputs, logs }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error
      throw Object.assign(new WorkflowNodeFailure('main 必须返回包含输出变量的 JSON 对象', true), { codeLogs: logs })
    }
  } finally {
    child.terminate()
    await child.waitForExit()
  }
}
