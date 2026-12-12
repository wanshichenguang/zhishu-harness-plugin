import { z } from 'zod'
import { SandboxTransport, fileResult, commandResultSchema } from './sandbox-transport.ts'

const assetSchema = z.object({ id:z.uuid(), workflow_id:z.uuid(), sha256:z.string(),
  files:z.array(z.object({ path:z.string().min(1).max(240), data:z.base64() })).max(100) })

/** Only the captured skill version is staged. A failed upload never leads to a command. */
export function previewWorkspace(request, runId) {
  const transport = new SandboxTransport((path, signal, body) =>
    request(path, body ? 'POST' : 'GET', body, signal), 'zhishu-preview:' + runId, 150, 10000)
  const staged = new Map()
  function stage(ref, signal) {
    if (!staged.has(ref.id)) staged.set(ref.id, upload(ref, signal))
    return staged.get(ref.id)
  }
  async function upload(ref, signal) {
    const path = '/workflows/' + z.uuid().parse(ref.workflow_id) + '/skills/' + z.uuid().parse(ref.id)
    const asset = assetSchema.parse(await request(path, 'GET', null, signal))
    if (asset.id !== ref.id || asset.workflow_id !== ref.workflow_id || asset.sha256 !== ref.sha256) {
      throw new Error('技能快照与工作流版本不一致')
    }
    for (const file of asset.files) {
      if (file.path.includes('\\') || file.path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('技能文件路径无效')
      }
      fileResult(await transport.execute({ kind:'file', action:'write',
        path:'/workspace/skills/' + ref.id + '/' + file.path, data:file.data,
        max_bytes:2097152, expected_sha256:null }, signal))
    }
  }
  return {
    release: () => transport.release(),
    bind(refs, tools, signal) {
      if (!refs.length) return
      function add(name, description, key, execute) {
        const parameters = { type:'object', properties:{[key]:{type:'string'}}, required:[key], additionalProperties:false }
        tools.set(name, { definition:{name, description, parameters}, label:name, async call(args) {
          const value = z.string().trim().min(1).max(16000).parse(args[key])
          for (const ref of refs) await stage(ref, signal)
          return { structuredContent: await execute(value) }
        } })
      }
      add('read_file', 'Read a UTF-8 file in the platform task workspace.', 'path', async value => {
        const path = value.startsWith('/') ? value : '/workspace/' + value
        if (!path.startsWith('/workspace/') || path.split('/').includes('..')) throw new Error('文件超出工作目录')
        const file = fileResult(await transport.execute({kind:'file',action:'read',path,max_bytes:2097152}, signal))
        return { text:Buffer.from(z.base64().parse(file.data),'base64').toString('utf8') }
      })
      add('run_command', 'Run one foreground command in the remote platform sandbox, cwd /workspace.', 'command', async command => {
        const result = commandResultSchema.parse(await transport.execute({
          kind:'command', argv:['bash','-c',command], cwd:'/workspace',
        }, signal))
        if (result.cancelled || result.timed_out || result.truncated) throw new Error('沙盒执行被取消、超时或结果过长')
        return { exitCode:result.exit_code, stdout:Buffer.from(result.stdout,'base64').toString('utf8'),
          stderr:Buffer.from(result.stderr,'base64').toString('utf8') }
      })
    },
  }
}
