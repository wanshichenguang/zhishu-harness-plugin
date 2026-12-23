import { sandboxRuntime } from './workflow-agent-prompt.ts'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { executeSandboxTool, sandboxCommandOutput, sandboxToolDefinitions, sandboxToolEnabled } from './workflow-sandbox-tools.ts'
import { decodeFile, fileLimit, imageLimit, mime } from './preview-files.js'
import { SandboxTransport, fileResult, commandResultSchema } from './sandbox-transport.ts'
import { decodeSkillData } from './skill-archive.js'
import { skillEntryLimit, skillExpandedLimit, skillFileLimit } from '../skill-limits.js'

const assetSchema = z.object({ id:z.uuid(), workflow_id:z.uuid(), sha256:z.string(),
  files:z.array(z.object({ path:z.string().min(1).max(240), data:z.string() })).max(skillEntryLimit) })

/** Only the captured skill version is staged. A failed upload never leads to a command. */
export function previewWorkspace(request, runId) {
  const transport = new SandboxTransport((path, signal, body) =>
    request(path, body ? 'POST' : 'GET', body, signal), 'zhishu-preview:' + runId, 150, 10000)
  const staged = new Map()
  let runtime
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
    let total = 0
    for (const file of asset.files) {
      if (file.path.includes('\\') || file.path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('技能文件路径无效')
      }
      total += decodeSkillData(file.data, skillFileLimit, '技能单文件不能超过 5 MiB').length
      if (total > skillExpandedLimit) throw new Error('技能文件总量不能超过 10 MiB')
    }
    for (const file of asset.files) {
      fileResult(await transport.execute({ kind:'file', action:'write',
        path:'/workspace/skills/' + ref.id + '/' + file.path, data:file.data,
        max_bytes:skillFileLimit, expected_sha256:null }, signal))
    }
  }
  return {
    runtime:signal=>runtime??=sandboxRuntime(abort=>request('/sandboxes/runtime?conversation_id='+encodeURIComponent('zhishu-preview:'+runId),'GET',undefined,abort),signal),
    release: () => transport.release(),
    async write(path, bytes, signal) {
      fileResult(await transport.execute({kind:'file',action:'write',path:'/workspace/'+path,
        data:bytes.toString('base64'),max_bytes:fileLimit,expected_sha256:null},signal))
    },
    async directories(paths, signal) {
      const result=commandResultSchema.parse(await transport.execute({kind:'command',
        argv:['mkdir','-p','--',...paths],cwd:'/workspace'},signal))
      if(result.exit_code!==0||result.cancelled||result.timed_out)throw Error('创建沙盒文件目录失败')
    },
    async list(path, signal) {
      const result=fileResult(await transport.execute({kind:'file',action:'list',path:'/workspace/'+path,
        max_entries:200,max_bytes:262144},signal))
      return z.array(z.object({name:z.string(),kind:z.string(),size:z.number().int().nonnegative()})).parse(result.entries)
    },
    async read(path, limit, signal) {
      const result=fileResult(await transport.execute({kind:'file',action:'read',path:'/workspace/'+path,max_bytes:limit},signal))
      return decodeFile(result.data,limit)
    },
    bind(node, tools, signal, directory, visual) {
      const read = async(path,limit,abort) => {
        const result=fileResult(await transport.execute({kind:'file',action:'read',path,max_bytes:limit},abort))
        return decodeFile(result.data,limit)
      }
      const io = {
        cwd:directory.cwd,
        async read(path,abort) {
          return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await read(path,2097152,abort))
        },
        async image(path,abort) {
          if (!visual) throw Error('请选择支持图片的视觉模型')
          const format=mime(path)
          if (!format.startsWith('image/')) throw Error('请选择 PNG、JPEG、WebP 或 GIF 图片')
          const bytes=await read(path,imageLimit,abort)
          return {type:'workflow-image',url:'data:'+format+';base64,'+bytes.toString('base64')}
        },
        async patch(path,content,original,abort) {
          if (Buffer.byteLength(content)>fileLimit) throw Error('文件超过大小限制')
          const expected=original===null?null:createHash('sha256').update(original).digest('hex')
          fileResult(await transport.execute({kind:'file',action:'write',path,expected_sha256:expected,
            max_bytes:fileLimit,data:Buffer.from(content).toString('base64')},abort))
        },
        async command(command,abort,cwd,timeout_seconds) {
          const result=commandResultSchema.parse(await transport.execute({
            kind:'command',argv:['bash','-c',command],cwd,timeout_seconds,
          },abort))
          return sandboxCommandOutput(result,io,abort)
        },
      }
      for (const definition of sandboxToolDefinitions) {
        if (!sandboxToolEnabled(node.sandbox_tools,definition.name) || (!visual && definition.name==='view_image')) continue
        tools.set(definition.name,{definition,label:definition.name,async call(args) {
          await directory.prepare()
          for (const key of node.resources.skill) await stage(node.skill_assets[key],signal)
          const {result,image}=await executeSandboxTool(definition.name,args,io,signal)
          return {structuredContent:result,image}
        }})
      }
    },
  }
}
