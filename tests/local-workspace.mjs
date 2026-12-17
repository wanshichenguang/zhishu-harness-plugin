import assert from 'node:assert/strict'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {localAgentTools} from '../src/runtime/local-workspace.js'

const cwd=resolve('workspace')
const outside=join(dirname(cwd),'elsewhere')
const skillPath=join(outside,'selected','SKILL.md')
const records=[{kind:'skill',name:'selected',content:'Use the selected skill',skillPath}]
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
assert.equal(tools.size,0)
await assert.rejects(localAgentTools(params,[{...records[0],skillPath:undefined}],tools),/技能/)
await assert.rejects(localAgentTools({...params,cwd:outside},records,tools),/工作区/)
await assert.rejects(localAgentTools({...params,ctx:{get:()=>undefined}},records,tools),/终端/)
const instructions=await localAgentTools(params,records,tools)
assert(instructions[0].includes(dirname(skillPath)))
assert(instructions[0].includes(records[0].content))
const read=path=>tools.get('read_file').call({path})
assert.deepEqual(await read('file.txt'),{structuredContent:{text:'测试内容'}})
for(const path of ['../outside.md','link','.env',skillPath]){
  await assert.rejects(read(path),/工作区/)
}
const run=(command,registry=tools)=>registry.get('run_command').call({command})
await assert.rejects(tools.get('run_command').call({command:'pwd',cwd:outside}))
consent=false
await assert.rejects(run('pwd'),/未同意/)
assert.equal(calls.length,0)
consent=true
assert.deepEqual((await run('pwd')).structuredContent,{exitCode:0,stdout:'directory',stderr:''})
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
