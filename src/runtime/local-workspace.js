/** Bind workspace files, selected skills and individually approved commands to a preview. */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { lstat, rename, unlink, writeFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { directory as checkedDirectory, imageLimit, mime, readOrdinary, sizeLimit } from './preview-files.js'
import { executeSandboxTool, sandboxCommandOutput, sandboxToolDefinitions, sandboxToolEnabled } from './workflow-sandbox-tools.ts'
import { z } from 'zod'
import { selectedSkillText } from './skill-browser.js'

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

function inside(root,path) {
  const suffix=relative(root,path)
  return !!suffix && !isAbsolute(suffix) && suffix!=='..' && !suffix.startsWith('..'+sep)
}

function localPath(root,path) {
  if (path.split(/[\\/]/).includes('..') || sensitive.test(path) || /[\0-\x1f]/.test(path)
      || /:/.test(path.replace(/^[a-z]:[\\/]/i,'')) || /^(?:\\\\|\/\/)/.test(path))
    throw Error('请选择工作区内的普通文件或目录')
  return resolve(root,path)
}

/** Authorize a workspace only on actual use. File capabilities do not grant command execution. */
export async function localAgentTools({ctx,cwd,session,approve,signal,outputBytes,directory,visual,tools}, records, available) {
  const skills=records.map(({skillPath,kind})=>{
    if (kind!=='skill' || !skillPath || !isAbsolute(skillPath) || basename(skillPath).toLowerCase()!=='skill.md')
      throw Error('请重新安装选中的本机技能')
    return {root:dirname(skillPath),entry:skillPath}
  })
  const root=directory.cwd
  const output=directory.output && resolve(root,directory.output)
  const scratch=directory.scratch && resolve(root,directory.scratch)
  function policy() {
    const selected=ctx.get('sandboxPolicy')?.resolve(session?{session}:{})
    if (!['workspace-write','read-only','danger-full-access'].includes(selected?.mode))
      throw Error('当前 Harness 未提供可用的沙盒策略')
    return session ? selected : {...selected,workspaceRoot:root}
  }
  async function checkWorkspace() {
    signal.throwIfAborted()
    const fs=ctx.get('fs')
    if (!cwd || !isAbsolute(cwd) || !fs?.resolve || !fs.processPath || (session && !fs.contains))
      throw Error('本机工具需要 Harness 文件与工作区服务')
    const workspace=await fs.resolve(cwd,{signal})
    if (relative(root,fs.processPath(workspace))) throw Error('本机运行目录已变化')
    const current=policy()
    if (session && !fs.contains(await fs.resolve(current.workspaceRoot,{signal}),workspace))
      throw Error('本机运行目录超出当前会话的工作区')
    return current
  }
  function writable(path) {
    if (directory.readOnly || policy().mode==='read-only') throw Error('当前工作区为只读')
    if (!inside(root,path) || sensitive.test(path) || !((output && inside(output,path)) || (scratch && inside(scratch,path))))
      throw Error('请将文件保存到本次交付或临时目录')
    if (/[. ]$|[\0-\x1f<>:"|?*]|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(basename(path)))
      throw Error('文件名无效')
  }
  const checkFolder=(folder,create=false)=>folder===root ? root :
    checkedDirectory(root,relative(root,folder).split(sep).join('/'),create)
  async function bytes(path,limit,abort) {
    await checkFolder(dirname(path))
    const info=await lstat(path)
    if (info.size>limit) throw Error('本机文件过大，请缩小范围')
    return readOrdinary(path,info.size,abort)
  }
  const io={
    cwd:root,scratch:directory.readOnly?undefined:scratch,
    resolvePath(path,operation) {
      const target=localPath(root,path)
      if (operation==='apply_patch') {
        const dest=output && !isAbsolute(path) && !/^(outputs|temp)[\\/]/.test(path) ? resolve(output,path) : target
        writable(dest)
        return dest
      }
      if (operation==='read_file' && skills.some(skill=>inside(skill.root,target))) return target
      if ((target!==root || operation!=='exec_command') && !inside(root,target)) throw Error('路径超出工作区')
      return target
    },
    async read(path,abort) {
      const skill=skills.find(item=>inside(item.root,path))
      if (skill) return selectedSkillText(skill.entry,path,abort)
      const text=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(await bytes(path,outputBytes,abort))
      if (text.includes('\0')) throw Error('本机文件不是文本')
      return text
    },
    async image(path,abort) {
      const format=mime(path)
      if (!visual || !format.startsWith('image/')) throw Error('请选择 PNG、JPEG、WebP 或 GIF 图片和视觉模型')
      const content=await bytes(path,imageLimit,abort)
      return {type:'workflow-image',url:'data:'+format+';base64,'+content.toString('base64')}
    },
    async patch(path,content,original,abort) {
      writable(path)
      if (Buffer.byteLength(content)>sizeLimit(path)) throw Error('交付文件超出大小限制')
      const folder=await checkFolder(dirname(path),true)
      const options={flag:'wx',mode:0o600,signal:abort}
      if (original===null) return writeFile(path,content,options)
      const temporary=join(folder,'.zhishu-'+randomUUID())
      await writeFile(temporary,content,options)
      try {
        if (await io.read(path,abort)!==original) throw Error('文件已修改，请重读后再操作')
        abort.throwIfAborted()
        writable(path)
        await rename(temporary,path)
      } catch(error) {
        await unlink(temporary)
        throw error
      }
    },
    async command(command,abort,workdir,timeoutSeconds) {
      const shell=ctx.get('shell'),subprocess=ctx.get('subprocess')
      if (!approve || (!shell?.run&&!subprocess?.spawn)) throw Error('本机命令需要 Harness 终端与授权')
      const initial=policy()
      await checkFolder(workdir)
      const allowed=await approve('在本机执行 '+interpreter+' 命令',{cwd:workdir,command,mode:initial.mode},abort)
      abort.throwIfAborted()
      if (allowed!==true) throw Error('用户未同意执行这条本机命令')
      const current=policy()
      if (initial.mode!==current.mode || initial.workspaceRoot!==current.workspaceRoot)
        throw Error('工作区或沙箱权限已变化，请重新确认本机命令')
      await checkFolder(workdir)
      const timeoutMs=timeoutSeconds===undefined?undefined:timeoutSeconds*1000
      const useShell=shell?.run && (shell.sandboxMode!==undefined || current.mode==='danger-full-access')
      const result=useShell
        ? await shell.run(shell.resolve({command,workdir,timeoutMs,signal:abort,stdoutMaxBytes:outputBytes,sandboxPolicy:current}))
        : await runCommand(ctx,subprocess,current,command,workdir,abort,outputBytes,timeoutMs)
      abort.throwIfAborted()
      if (result.sandbox?.runnerFailed || result.sandbox?.denied) throw Error('Harness 沙箱未允许这条本机命令')
      if (!result.timedOut && (result.aborted || result.signal || result.exitCode==null)) throw Error('本机命令执行已中止')
      const encode=stream=>Buffer.from(stream.text).toString('base64')
      return sandboxCommandOutput({
        exit_code:result.exitCode,timed_out:!!result.timedOut,cancelled:false,
        truncated:!!(result.stdout.truncated||result.stderr.truncated),
        stdout:encode(result.stdout),stderr:encode(result.stderr),
      },io,abort)
    },
  }
  for (const definition of sandboxToolDefinitions) {
    if (!sandboxToolEnabled(tools,definition.name) || (definition.name==='view_image' && !visual)) continue
    available.set(definition.name,{definition,label:definition.name,async call(args) {
      await checkWorkspace()
      await directory.prepare()
      signal.throwIfAborted()
      const {result,image}=await executeSandboxTool(definition.name,args,io,signal)
      signal.throwIfAborted()
      if (Buffer.byteLength(JSON.stringify(result))>outputBytes) throw Error('本机工具结果过长，请缩小范围')
      return {structuredContent:result,image}
    }})
  }
}

// Some desktop profiles expose process and sandbox services without a top-level shell.
async function runCommand(ctx,subprocess,policy,command,cwd,signal,maxBytes,timeoutMs=120000){
  if (!subprocess?.spawn || (policy.mode!=='danger-full-access' && !ctx.get('sandbox')?.confine))
    throw Error('当前终端不支持 Harness 沙箱策略，无法执行本机命令')
  const windows=process.platform==='win32'
  const program=windows?join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/bash'
  let argv=windows?[program,'-NoLogo','-NonInteractive','-NoProfile','-Command',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n'+command]:[program,'-c',command]
  if(policy.mode!=='danger-full-access')argv=(await ctx.get('sandbox').confine(argv,policy,signal)).argv
  signal.throwIfAborted()
  const deadline=AbortSignal.timeout(timeoutMs)
  const child=subprocess.spawn({argv,cwd,signal:AbortSignal.any([signal,deadline]),graceMs:1000,
    stdio:{stdin:{data:''},stdout:{maxBytes},stderr:{maxBytes}}})
  try{
    const result=await child.done
    signal.throwIfAborted()
    const out=child.collected.stdout.readFrom(0),err=child.collected.stderr.readFrom(0)
    return {...result,timedOut:deadline.aborted,stdout:{text:out.text,truncated:out.lossy},stderr:{text:err.text,truncated:err.lossy}}
  }finally{
    child.terminate()
    await child.waitForExit()
  }
}
