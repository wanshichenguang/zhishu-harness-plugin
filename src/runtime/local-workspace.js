/** A local Agent can read selected skills and independently request authorized commands. */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { selectedSkillText } from './skill-browser.js'

const argument = z.string().min(1).max(16000).refine(value => value.trim() && !value.includes('\0'))
const sensitive = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.ssh|\.aws|\.gnupg|\.git|\.npmrc|\.netrc|id_rsa|id_ed25519|[^\\/]*\.(?:key|pem|pfx|p12|jks|kdbx))(?:$|[\\/])/i

const interpreter = process.platform === 'win32' ? 'PowerShell' : 'Bash'

/** Only the manifest identity is visible before the model asks to read the selected skill. */
export function skillInfo(record,directory) {
  const header=/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(record.content??'')
  const meta=header ? parse(header[1],{maxAliasCount:0,logLevel:'error'}) : undefined
  const name=z.string().trim().min(1).max(120).parse(meta?.name??record.resource?.slug??record.name)
  const description=z.string().trim().max(2000).parse(meta?.description??record.resource?.description??record.description??'')
  return {name,description,directory}
}

/** Report host facts without launching the shell or inferring the version of any guest executable. */
export function localRuntimeInfo() {
  const platform=({win32:'Windows',darwin:'macOS',linux:'Linux'})[process.platform]??process.platform
  return {platform,shell:interpreter,architecture:process.arch,hostNode:process.versions.node}
}

/** Older drafts without a terminal switch enable commands only when skills are selected. */
export async function localAgentTools({ctx,cwd,session,approve,signal,outputBytes,terminal}, records, available) {
  const commands = terminal ?? records.length>0
  if (!records.length && !commands) return []
  signal.throwIfAborted()
  const skills = records.map(record => {
    const {kind,skillPath}=record
    if (kind !== 'skill' || !skillPath || !isAbsolute(skillPath) || basename(skillPath).toLowerCase()!=='skill.md')
      throw Error('请重新安装选中的本机技能')
    return skillInfo(record,dirname(skillPath))
  })
  const fs = ctx.get('fs'), policies = ctx.get('sandboxPolicy')
  if (!cwd || !isAbsolute(cwd) || !approve)throw Error('本机工具需要工作目录与授权')
  const shell=commands?ctx.get('shell'):undefined
  const subprocess=commands?ctx.get('subprocess'):undefined
  if(commands && !shell?.run && !subprocess?.spawn) throw Error('本机命令需要 Harness 终端服务')
  if(!fs?.resolve || !fs.processPath || (session && !fs.contains) || (records.length && !fs.readBytes) || !policies?.resolve)
    throw Error('本机工具需要 Harness 文件与沙盒服务')
  const root = await fs.resolve(cwd,{signal})
  const workdir = fs.processPath(root)
  const policy = () => {
    const selected = policies.resolve(session ? {session} : {})
    if (!['workspace-write','read-only','danger-full-access'].includes(selected.mode))
      throw Error('当前 Harness 未提供可用的沙盒策略')
    if (commands && shell?.sandboxMode === undefined && selected.mode !== 'danger-full-access' && !ctx.get('sandbox')?.confine)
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

  if (records.length) bind('read_file','Read a UTF-8 file in the workspace, or the absolute path of a selected skill’s SKILL.md or references/ document.','path',async path => {
    if (isAbsolute(path)) {
      const target=resolve(path)
      const index=skills.findIndex(({directory})=>{
        const child=relative(directory,target)
        return child && !isAbsolute(child) && child!=='..' && !child.startsWith('..'+sep)
      })
      if (index!==-1) {
        if (path.split(/[\\/]/).includes('..') || sensitive.test(path)) throw Error('请选择技能目录内的普通文本文件')
        return {text:await selectedSkillText(records[index].skillPath,target,signal)}
      }
    }
    const file = await fs.resolve(path,{cwd:workdir,signal})
    if (!fs.contains(root,file) || sensitive.test(path) || sensitive.test(fs.processPath(file)))
      throw Error('请选择当前工作区内的普通文本文件')
    const bytes = await fs.readBytes(file,signal,outputBytes)
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    if (text.includes('\0')) throw Error('本机文件不是文本')
    return {text}
  })

  if (commands) bind('run_command','Run one foreground '+interpreter+' command in the local workspace. Each command requires user approval.',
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
  return skills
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
