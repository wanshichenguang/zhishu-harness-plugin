/** Only explicitly selected local skills receive access to the Harness workspace. */
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const argument = z.string().min(1).max(16000).refine(value => value.trim() && !value.includes('\0'))
const sensitive = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.ssh|\.aws|\.gnupg|\.git|\.npmrc|\.netrc|id_rsa|id_ed25519|[^\\/]*\.(?:key|pem|pfx|p12|jks|kdbx))(?:$|[\\/])/i

/** Return model instructions alongside the two tool definitions, scoped to this Agent invocation. */
export async function localAgentTools({ctx,cwd,session,approve,signal,outputBytes}, records, available) {
  if (!records.length) return []
  signal.throwIfAborted()
  const instructions = records.map(({kind,skillPath,content}) => {
    if (kind !== 'skill' || !skillPath || !isAbsolute(skillPath)) throw Error('请重新安装选中的本机技能')
    return 'Skill directory: ' + dirname(skillPath) + '\n' + content
  })
  const fs = ctx.get('fs'), shell = ctx.get('shell'), policies = ctx.get('sandboxPolicy')
  if (!cwd || !isAbsolute(cwd) || !approve)throw Error('本机技能需要工作目录与授权')
  const subprocess=ctx.get('subprocess')
  if(!fs?.readBytes || (!shell?.run&&!subprocess?.spawn) || !policies?.resolve)
    throw Error('本机技能需要 Harness 文件、终端与沙盒服务')
  const root = await fs.resolve(cwd,{signal})
  const workdir = fs.processPath(root)
  const policy = () => {
    const selected = policies.resolve(session ? {session} : {})
    if (!['workspace-write','read-only','danger-full-access'].includes(selected.mode))
      throw Error('当前 Harness 未提供可用的沙盒策略')
    if (shell?.sandboxMode === undefined && selected.mode !== 'danger-full-access' && !ctx.get('sandbox')?.confine)
      throw Error('当前终端不支持 Harness 沙箱策略，无法执行本机命令')
    // A preview outside an active conversation has its own host-selected directory.
    return session ? selected : {...selected,workspaceRoot:workdir}
  }
  if (session) {
    const boundary = await fs.resolve(policy().workspaceRoot,{signal})
    if (!fs.contains(boundary,root)) throw Error('本机运行目录超出当前会话的工作区')
  }

  function bind(name,description,key,execute) {
    const parameters = {type:'object',properties:{[key]:{type:'string'}},required:[key],additionalProperties:false}
    const schema = z.strictObject({[key]:argument})
    available.set(name,{definition:{name,description,parameters},label:name,async call(args) {
      signal.throwIfAborted()
      const result = await execute(schema.parse(args)[key])
      signal.throwIfAborted()
      if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) throw Error('本机工具结果过长，请缩小范围')
      return {structuredContent:result}
    }})
  }

  bind('read_file','Read a UTF-8 text file within the current local workspace.','path',async path => {
    const file = await fs.resolve(path,{cwd:workdir,signal})
    if (!fs.contains(root,file) || sensitive.test(path) || sensitive.test(fs.processPath(file)))
      throw Error('请选择当前工作区内的普通文本文件')
    const bytes = await fs.readBytes(file,signal,outputBytes)
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    if (text.includes('\0')) throw Error('本机文件不是文本')
    return {text}
  })

  const interpreter = process.platform === 'win32' ? 'PowerShell' : 'Bash'
  bind('run_command','Run one foreground '+interpreter+' command in the local workspace. Each command requires user approval.',
    'command',async command => {
      const initial = policy()
      const allowed = await approve('在本机执行 '+interpreter+' 命令',{cwd:workdir,command,mode:initial.mode},signal)
      signal.throwIfAborted()
      if (allowed !== true) throw Error('用户未同意执行这条本机命令')
      const current = policy()
      if (initial.mode !== current.mode || initial.workspaceRoot !== current.workspaceRoot)
        throw Error('工作区或沙箱权限已变化，请重新确认本机命令')
      if (!shell?.run || (shell.sandboxMode === undefined && current.mode!=='danger-full-access')) {
        return runCommand(ctx,subprocess,current,command,workdir,signal,outputBytes)
      }
      const result = await shell.run(shell.resolve({command,workdir,signal,stdoutMaxBytes:outputBytes,sandboxPolicy:current}))
      signal.throwIfAborted()
      if (result.sandbox?.runnerFailed || result.sandbox?.denied) throw Error('Harness 沙箱未允许这条本机命令')
      if (result.timedOut) throw Error('本机命令执行超时')
      if (result.aborted || result.signal || result.exitCode == null) throw Error('本机命令执行已中止')
      if (result.stdout.truncated || result.stderr.truncated) throw Error('本机命令输出过长，请缩小范围')
      return {exitCode:result.exitCode,stdout:result.stdout.text,stderr:result.stderr.text}
    })
  return instructions
}

// Some desktop profiles expose process and sandbox services without a top-level shell.
async function runCommand(ctx,subprocess,policy,command,cwd,signal,maxBytes){
  const windows=process.platform==='win32'
  const program=windows?join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/bash'
  let argv=windows?[program,'-NoLogo','-NonInteractive','-NoProfile','-Command',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n'+command]:[program,'-c',command]
  if(policy.mode!=='danger-full-access')argv=(await ctx.get('sandbox').confine(argv,policy,signal)).argv
  signal.throwIfAborted()
  const child=subprocess.spawn({argv,cwd,signal,graceMs:1000,
    stdio:{stdin:{data:''},stdout:{maxBytes},stderr:{maxBytes}}})
  try{
    const result=await child.done
    signal.throwIfAborted()
    if(result.signal||result.exitCode==null)throw Error('本机命令执行已中止')
    const out=child.collected.stdout.readFrom(0),err=child.collected.stderr.readFrom(0)
    if(out.lossy||err.lossy)throw Error('本机命令输出过长，请缩小范围')
    return {exitCode:result.exitCode,stdout:out.text,stderr:err.text}
  }finally{
    child.terminate()
    await child.waitForExit()
  }
}
