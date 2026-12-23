import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, linkSync, unlinkSync, rmSync, realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {localAgentTools,localRuntimeInfo,skillInfo} from '../src/runtime/local-workspace.js'

const fixture=realpathSync(mkdtempSync(join(tmpdir(),'zhishu-workspace-')))
const cwd=join(fixture,'workspace')
const outside=join(fixture,'other')
const skillPath=join(outside,'selected','SKILL.md')
const manifest='\uFEFF---\r\nname: "selected"\r\ndescription: >-\r\n  Read only\r\n  when needed.\r\n---\r\n# Detailed instructions'
const records=[{kind:'skill',name:'Resource title',resource:{slug:'alias',description:'Marketplace summary'},content:manifest,skillPath}]
const session={id:'test',header:{cwd}}
const controller=new AbortController()
const calls=[]
let mode='workspace-write',prepared=0
const fs={
  resolve:async path=>resolve(path),
  contains:(root,path)=>{
    const suffix=relative(root,path)
    return !isAbsolute(suffix)&&suffix!=='..'&&!suffix.startsWith('..'+sep)
  },
  processPath:path=>path,
}
const shell={
  sandboxMode:'read-only',
  resolve:spec=>spec,
  run:async spec=>{
    calls.push(spec)
    return {exitCode:0,stdout:{text:'directory'},stderr:{text:''},sandbox:{mode:spec.sandboxPolicy.mode}}
  },
}
const sandboxPolicy={resolve:args=>({workspaceRoot:args.session?.header.cwd??outside,mode,sessionId:args.session?.id})}
const ctx={get:key=>({shell,fs,sandboxPolicy})[key]}
const directory={cwd,readOnly:false,output:'outputs/one/step/',scratch:'temp/one/step/',prepare:async()=>{
  prepared++
  for(const path of [directory.output,directory.scratch])mkdirSync(join(cwd,path),{recursive:true})
}}
const params={ctx,cwd,session,signal:controller.signal,outputBytes:8000,directory,visual:true}
async function bind(tools,overrides={},selected=[]) {
  const registry=new Map()
  await localAgentTools({...params,tools,...overrides},selected,registry)
  return registry
}
const command=(registry,command,args={})=>registry.get('exec_command').call({command,...args})

try{
  mkdirSync(cwd)
  const summary={name:'selected',description:'Read only when needed.',directory:dirname(skillPath)}
  assert.deepEqual(skillInfo(records[0],summary.directory),summary)
  assert.deepEqual(skillInfo(records[0],'/workspace/skills/id'),{...summary,directory:'/workspace/skills/id'})
  assert.deepEqual(skillInfo({name:'legacy',content:'Do not load this body'},'/legacy'),
    {name:'legacy',description:'',directory:'/legacy'})
  const runtime=localRuntimeInfo()
  assert.equal(runtime.hostNode,process.versions.node)
  assert.equal(runtime.shell,process.platform==='win32'?'PowerShell':'Bash')
  assert.equal(runtime.architecture,process.arch)

  const all={read_file:true,terminal:true,edit:true,view_image:true}
  const noServices=await bind(all,{ctx:{get:()=>undefined}})
  assert.equal(prepared,0)
  await assert.rejects(command(noServices,'pwd'),/工作区/)
  assert.equal((await bind({})).size,0)
  assert.equal((await bind({view_image:true},{visual:false})).size,0)
  const blocked=await bind(all,{directory:{...directory,prepare:async()=>{throw Error('工作区准备失败')}}})
  await assert.rejects(command(blocked,'pwd'),/工作区准备失败/)
  const invalid=await bind(all,{cwd:outside})
  await assert.rejects(command(invalid,'pwd'),/运行目录/)
  assert.equal(calls.length,0)
  assert.equal(prepared,0)
  await assert.rejects(bind(all,{},[{...records[0],skillPath:undefined}]),/技能/)

  const noShell={get:key=>{
    assert(['fs','sandboxPolicy'].includes(key))
    return ctx.get(key)
  }}
  const reader=await bind({read_file:true},{ctx:noShell},records)
  assert.deepEqual([...reader.keys()],['read_file'])
  const read=async path=>(await reader.get('read_file').call({path})).structuredContent
  writeFileSync(join(cwd,'file.txt'),'测试内容')
  assert.equal(await read('file.txt'),'测试内容')
  assert.equal(prepared,1)
  const manual=join(dirname(skillPath),'references','guide','intro.md')
  mkdirSync(dirname(manual),{recursive:true})
  writeFileSync(skillPath,manifest)
  writeFileSync(manual,'说明')
  assert.match(await read(skillPath),/# Detailed instructions/)
  assert.equal(await read(manual),'说明')
  writeFileSync(join(dirname(skillPath),'private.txt'),'private')
  writeFileSync(join(outside,'outside.md'),'outside')
  for(const path of ['../outside.md','.env',join(outside,'outside.md'),join(dirname(skillPath),'private.txt')])
    await assert.rejects(read(path))
  const standalone=await bind({read_file:true})
  assert.equal((await standalone.get('read_file').call({path:'file.txt'})).structuredContent,'测试内容')
  await assert.rejects(standalone.get('read_file').call({path:skillPath}),/工作区/)

  const edits=await bind({edit:true},{ctx:noShell})
  const patch=(path,new_text,old_text)=>edits.get('apply_patch').call({path,new_text,old_text})
  assert.deepEqual([...edits.keys()],['apply_patch'])
  const destination=join(cwd,directory.output,'nested','报告.txt')
  assert.equal((await patch('nested/报告.txt','initial')).structuredContent.path,destination)
  await assert.rejects(patch(destination,'overwrite'))
  await assert.rejects(patch(destination,'next','absent'),/old_text/)
  await patch(destination,'已处理','initial')
  assert.equal(readFileSync(destination,'utf8'),'已处理')
  await patch(directory.scratch+'test.tmp','temporary')
  assert.equal(readFileSync(join(cwd,directory.scratch,'test.tmp'),'utf8'),'temporary')
  for(const path of ['../file.txt','outputs/other/test.txt',join(cwd,'file.txt'),'.env','test.key',join(outside,'outside.md')])
    await assert.rejects(patch(path,'denied'))
  const hardlink=join(cwd,directory.output,'hardlink.md')
  linkSync(join(outside,'outside.md'),hardlink)
  await assert.rejects(patch(hardlink,'changed','outside'))
  const redirected=join(cwd,directory.output,'linked')
  symlinkSync(outside,redirected,'junction')
  try{
    await assert.rejects(patch(join(redirected,'outside.md'),'bad','outside'))
    await assert.rejects(patch(join(redirected,'new.md'),'bad'))
    await assert.rejects(read(join(redirected,'outside.md')))
    assert.equal(readFileSync(join(outside,'outside.md'),'utf8'),'outside')
    assert(!existsSync(join(outside,'new.md')))
  }finally{unlinkSync(redirected)}
  mode='read-only'
  await assert.rejects(patch('read-only.txt','denied'),/只读/)
  mode='workspace-write'

  const viewer=await bind({view_image:true},{ctx:noShell})
  const view=path=>viewer.get('view_image').call({path})
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApRr32MAAAAASUVORK5CYII='
  writeFileSync(join(cwd,'picture.png'),Buffer.from(png,'base64'))
  assert.deepEqual((await view('picture.png')).image,{type:'workflow-image',url:'data:image/png;base64,'+png})
  await assert.rejects(view('file.txt'),/图片/)
  await assert.rejects(view(join(outside,'picture.png')),/工作区/)

  const terminal=await bind({terminal:true})
  assert.deepEqual([...terminal.keys()],['exec_command'])
  await assert.rejects(command(terminal,'pwd',{cwd:outside}))
  await assert.rejects(command(terminal,'pwd',{timeout_seconds:0}))
  const missingShell=await bind({terminal:true},{ctx:{get:key=>({fs,sandboxPolicy})[key]}})
  await assert.rejects(command(missingShell,'pwd'),/终端/)
  assert.equal(calls.length,0)
  assert.deepEqual((await command(terminal,'pwd')).structuredContent,{exitCode:0,stdout:'directory',stderr:''})
  assert.equal(calls[0].workdir,cwd)
  await command(terminal,'pwd',{cwd:directory.output,timeout_seconds:7})
  assert.equal(calls[1].timeoutMs,7000)
  assert.equal(calls[1].workdir,join(cwd,directory.output.slice(0,-1)))
  assert.deepEqual(calls[0].sandboxPolicy,{workspaceRoot:cwd,mode,sessionId:session.id})
  assert.equal(calls[0].signal,controller.signal)
  const moved=await bind(all,{directory:{...directory,prepare:async()=>{session.header.cwd=outside}}})
  await assert.rejects(command(moved,'pwd'),/工作区或沙箱权限已变化/)
  session.header.cwd=cwd
  const changed=await bind(all,{directory:{...directory,prepare:async()=>{mode='read-only'}}})
  await assert.rejects(command(changed,'pwd'),/权限已变化/)
  assert.equal(calls.length,2)
  const detached=await bind({terminal:true},{session:undefined})
  await command(detached,'pwd')
  assert.equal(calls.at(-1).sandboxPolicy.workspaceRoot,cwd)
  assert.equal(calls.at(-1).sandboxPolicy.mode,'read-only')
  mode='workspace-write'
  const text='长输出'.repeat(800)
  shell.run=async()=>({exitCode:0,stdout:{text},stderr:{text:''}})
  const saved=(await command(terminal,'cat')).structuredContent
  assert.equal(readFileSync(saved.stdout_capture.path,'utf8'),text)
  assert.equal(dirname(saved.stdout_capture.path),resolve(cwd,directory.scratch))
  assert(saved.stdout.includes('…'))
  shell.run=async()=>({exitCode:null,timedOut:true,stdout:{text:'partial',truncated:true},stderr:{text:''}})
  const timeout=(await command(terminal,'sleep')).structuredContent
  assert(timeout.timed_out && timeout.truncated)
  assert.equal(timeout.stdout,'partial')
  shell.run=async()=>({exitCode:1,sandbox:{denied:true}})
  await assert.rejects(command(terminal,'pwd'),/沙箱/)
  const spawned=[]
  let stopped=false
  const sandbox={confine:async (argv,policy)=>{
    assert.equal(policy.workspaceRoot,cwd)
    return {argv:['confined',...argv]}
  }}
  const subprocess={spawn:spec=>{
    spawned.push(spec)
    const reader=text=>({readFrom:()=>({text,lossy:false})})
    return {
      done:Promise.resolve({exitCode:0,signal:null}),
      collected:{stdout:reader('fallback'),stderr:reader('')},
      terminate:()=>{stopped=true},
      waitForExit:async()=>{assert(stopped)},
    }
  }}
  const denied=await bind({terminal:true},{ctx:{get:key=>({sandboxPolicy,fs,shell,sandbox,subprocess})[key]}})
  await assert.rejects(command(denied,'pwd'),/沙箱/)
  const noSandbox=await bind({terminal:true},{ctx:{get:key=>({sandboxPolicy,fs,subprocess})[key]}})
  await assert.rejects(command(noSandbox,'pwd'),/沙箱策略/)
  assert.equal(spawned.length,0)
  const fallback=await bind({terminal:true},{ctx:{get:key=>({sandboxPolicy,fs,sandbox,subprocess})[key]}})
  assert.equal((await command(fallback,'pwd',{cwd:directory.output,timeout_seconds:1})).structuredContent.stdout,'fallback')
  assert.equal(spawned[0].cwd,resolve(cwd,directory.output))
  assert.equal(spawned[0].argv[0],'confined')
  assert(!spawned[0].signal.aborted)
  assert(stopped)
  const immediateSpawn=subprocess.spawn
  subprocess.spawn=spec=>{
    const child=immediateSpawn(spec)
    child.done=new Promise((resolve,reject)=>{
      const guard=setTimeout(()=>reject(Error('本机命令没有按时中止')),3000)
      spec.signal.addEventListener('abort',()=>{
        clearTimeout(guard)
        resolve({exitCode:null,signal:'SIGTERM'})
      },{once:true})
    })
    return child
  }
  assert.equal((await command(fallback,'pwd',{timeout_seconds:1})).structuredContent.timed_out,true)
  const cancelled=await bind(all,{directory:{...directory,prepare:async()=>controller.abort()}})
  await assert.rejects(command(cancelled,'pwd'),error=>error.name==='AbortError')
  console.log('Local tool switches, skill access, edits, images, command policy, output capture, timeout and cancellation passed')
}finally{rmSync(fixture,{recursive:true,force:true})}
