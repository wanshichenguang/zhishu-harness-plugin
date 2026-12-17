import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, unlinkSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {localAgentTools,localRuntimeInfo,skillInfo} from '../src/runtime/local-workspace.js'

const cwd=resolve('workspace')
const outside=mkdtempSync(join(tmpdir(),'zhishu-selected-'))
const skillPath=join(outside,'selected','SKILL.md')
const manifest='\uFEFF---\r\nname: "selected"\r\ndescription: >-\r\n  Read only\r\n  when needed.\r\n---\r\n# Detailed instructions'
const records=[{kind:'skill',name:'Resource title',resource:{slug:'alias',description:'Marketplace summary'},content:manifest,skillPath}]
const session={id:'test',header:{cwd}}
const controller=new AbortController()
const calls=[],decisions=[]
let consent=true,mode='workspace-write'
const fs={
  resolve:async (path,opts)=>path==='link'?join(outside,'actual.txt'):resolve(opts.cwd??cwd,path),
  contains:(root,path)=>{
    const suffix=relative(root,path)
    return !isAbsolute(suffix)&&suffix!=='..'&&!suffix.startsWith('..'+sep)
  },
  processPath:path=>path,
  readBytes:async (path,signal,limit)=>{
    assert.equal(path,join(cwd,'file.txt'))
    assert.equal(signal,controller.signal)
    assert.equal(limit,8000)
    return Buffer.from('测试内容')
  },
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
const approve=async (label,args,signal)=>{
  assert.match(label,/本机/)
  assert.equal(signal,controller.signal)
  assert.equal(args.cwd,cwd)
  decisions.push(args.command)
  return consent
}
const params={ctx,cwd,session,approve,signal:controller.signal,outputBytes:8000}
const tools=new Map()
assert.deepEqual(await localAgentTools({},[],tools),[])
assert.deepEqual(await localAgentTools({terminal:false},[],tools),[])
assert.equal(tools.size,0)
await assert.rejects(localAgentTools(params,[{...records[0],skillPath:undefined}],tools),/技能/)
await assert.rejects(localAgentTools({...params,cwd:outside},records,tools),/工作区/)
await assert.rejects(localAgentTools({...params,ctx:{get:()=>undefined}},records,tools),/终端/)
const summary={name:'selected',description:'Read only when needed.',directory:dirname(skillPath)}
assert.deepEqual(await localAgentTools(params,records,tools),[summary])
assert.deepEqual([...tools.keys()],['read_file','run_command'])
const readOnly=new Map()
const noTerminal={get:key=>{
  assert(['fs','sandboxPolicy'].includes(key))
  return ctx.get(key)
}}
assert.deepEqual(await localAgentTools({...params,terminal:false,ctx:noTerminal},records,readOnly),[summary])
assert.deepEqual([...readOnly.keys()],['read_file'])
assert.deepEqual((await readOnly.get('read_file').call({path:'file.txt'})).structuredContent,{text:'测试内容'})
await assert.rejects(localAgentTools({...params,terminal:false,ctx:noTerminal,cwd:outside},records,new Map()),/工作区/)
assert.deepEqual(skillInfo(records[0],'/workspace/skills/id'),{...summary,directory:'/workspace/skills/id'})
assert.deepEqual(skillInfo({name:'legacy',content:'Do not load this body'},'/legacy'),
  {name:'legacy',description:'',directory:'/legacy'})
const runtime=localRuntimeInfo()
assert.equal(runtime.hostNode,process.versions.node)
assert.equal(runtime.shell,process.platform==='win32'?'PowerShell':'Bash')
assert.equal(runtime.architecture,process.arch)
assert.equal(calls.length,0)
assert.equal(decisions.length,0)
const read=path=>tools.get('read_file').call({path})
assert.deepEqual(await read('file.txt'),{structuredContent:{text:'测试内容'}})
for(const path of ['../outside.md','link','.env',join(outside,'other','SKILL.md')]){
  await assert.rejects(read(path),/工作区/)
}
try {
  const references=join(dirname(skillPath),'references')
  const manual=join(references,'guide','intro.md')
  mkdirSync(dirname(manual),{recursive:true})
  writeFileSync(skillPath,manifest)
  writeFileSync(manual,'说明')
  assert.match((await read(skillPath)).structuredContent.text,/# Detailed instructions/)
  assert.equal((await read(manual)).structuredContent.text,'说明')
  writeFileSync(join(dirname(skillPath),'private.txt'),'private')
  writeFileSync(join(references,'secret.txt'),'secret')
  writeFileSync(join(outside,'outside.md'),'outside')
  linkSync(join(outside,'outside.md'),join(references,'hardlink.md'))
  const redirect=join(references,'redirect')
  symlinkSync(outside,redirect,'junction')
  try {
    for(const path of [join(references,'secret.txt'),join(dirname(skillPath),'private.txt'),join(references,'hardlink.md'),
      join(redirect,'outside.md'),references+sep+'..'+sep+'SKILL.md']) await assert.rejects(read(path),/技能/)
  }finally{unlinkSync(redirect)}
}finally{rmSync(outside,{recursive:true,force:true})}
const run=(command,registry=tools)=>registry.get('run_command').call({command})
const terminalOnly=new Map()
const noReader={get:key=>key==='fs'?{...fs,readBytes:undefined}:ctx.get(key)}
assert.deepEqual(await localAgentTools({...params,terminal:true,ctx:noReader},[],terminalOnly),[])
assert.deepEqual([...terminalOnly.keys()],['run_command'])
await assert.rejects(localAgentTools({...params,terminal:true,approve:undefined},[],new Map()),/授权/)
await assert.rejects(tools.get('run_command').call({command:'pwd',cwd:outside}))
consent=false
await assert.rejects(run('pwd',terminalOnly),/未同意/)
assert.equal(calls.length,0)
consent=true
assert.deepEqual((await run('pwd',terminalOnly)).structuredContent,{exitCode:0,stdout:'directory',stderr:''})
assert.deepEqual(calls[0].sandboxPolicy,{workspaceRoot:cwd,mode,sessionId:session.id})
assert.equal(calls[0].workdir,cwd)
assert.equal(calls[0].signal,controller.signal)
assert.deepEqual(decisions,['pwd','pwd'])
const previous=tools.get('run_command')
const changed=new Map()
await localAgentTools({...params,approve:async()=>{mode='read-only';return true}},records,changed)
await assert.rejects(run('pwd',changed),/权限已变化/)
assert.equal(calls.length,1)
assert.equal(previous,tools.get('run_command'))
const detached=new Map()
await localAgentTools({...params,session:undefined},records,detached)
await run('pwd',detached)
assert.equal(calls.at(-1).sandboxPolicy.workspaceRoot,cwd)
assert.equal(calls.at(-1).sandboxPolicy.mode,'read-only')
shell.run=async()=>({exitCode:0,stdout:{text:'tail',truncated:true},stderr:{text:''}})
await assert.rejects(run('pwd'),/输出过长/)
shell.run=async()=>({exitCode:1,sandbox:{denied:true}})
await assert.rejects(run('pwd'),/沙箱/)
const cancelled=new Map()
await localAgentTools({...params,approve:async()=>{controller.abort();return true}},records,cancelled)
await assert.rejects(run('pwd',cancelled),error=>error.name==='AbortError')
console.log('Local skill tools respect directory boundaries, per-command consent, session policy, cancellation and output limits')
