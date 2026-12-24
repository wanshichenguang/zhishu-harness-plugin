import assert from 'node:assert/strict'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {linkSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {prepareSkillImport} from '../src/runtime/skill-browser.js'
import {readSkillArchive} from '../src/runtime/skill-archive.js'
import {mountStudio} from '../src/runtime/studio.js'

const root=mkdtempSync(join(tmpdir(),'zs-import-'))
const before={DSH_HOME:process.env.DSH_HOME,DSH_AGENTS_HOME:process.env.DSH_AGENTS_HOME}
const home=process.env.DSH_HOME=join(root,'dsh')
const personal=process.env.DSH_AGENTS_HOME=join(root,'agents')
const skillDir=join(personal,'skills','report')
const write=(file,text)=>{
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,text)
  return file
}
const header=(name,extra='')=>'---\nname: '+name+'\ndescription: Local skill\n'+extra+'---\n# '+name+'\n'
const session={session:{header:{cwd:root}}}
const rows=new Map()
const skills={
  register(row){rows.set(row.name,row);return ()=>rows.delete(row.name)},
  async list({scope}){return [...rows.values()].filter(item=>!item.scope||scope===item.scope)},
  async get(name,lookup){return (await this.list(lookup)).find(row=>row.name===name)},
}
const ctx={skills,effect(){},agents:{get:id=>id==='active'?session:undefined}}
const grant={base:'https://example.invalid',user:{id:'fixture'},controller:new AbortController(),catalog:[]}
const studio=mountStudio(ctx).open(grant)
const prepare=(name,args={})=>prepareSkillImport(ctx,{name,...args},grant.controller.signal)
try{
  const manifest=write(join(skillDir,'SKILL.md'),header('report'))
  const helper=write(join(skillDir,'scripts','run.py'),'print("测试")\n')
  write(join(skillDir,'scripts','index.js'),'export default "safe"\n')
  write(join(skillDir,'references','notes.md'),'Notes')
  write(join(skillDir,'logo.png'),Buffer.from([137,80,78,71]))
  write(join(skillDir,'bad.md'),Buffer.of(255,0))
  write(join(skillDir,'.env'),'ignore')
  write(join(skillDir,'secrets.json'),'{}')
  write(join(skillDir,'settings.yaml'),'api_key: fixture-value-123456789')
  write(join(skillDir,'oversize.md'),'x'.repeat(512*1024+1))
  const outside=write(join(root,'outside','example.txt'),'unrelated')
  linkSync(outside,join(skillDir,'linked.txt'))
  symlinkSync(dirname(outside),join(skillDir,'linked'),process.platform==='win32'?'junction':'dir')
  const plan=await prepare('report',{path:outside})
  assert.deepEqual(plan.files,['SKILL.md','references/notes.md','scripts/index.js','scripts/run.py'])
  assert.equal(plan.skipped,8)
  const archive=readSkillArchive(plan.zip)
  assert.equal(archive.manifest,'SKILL.md')
  assert.equal(plan.bytes,Object.values(archive.files).reduce((n,bytes)=>n+bytes.byteLength,0))
  assert.match(plan.digest,/^[0-9a-f]{64}$/)
  utimesSync(helper,0,0)
  assert.equal((await prepare('report')).digest,plan.digest)
  const preview=await studio.invoke({action:'skillImportPlan',name:'report'})
  assert.equal(preview.digest,plan.digest)
  assert.equal(preview.zip,undefined)
  write(helper,'print("new")\n')
  const changed=await prepare('report')
  assert.notEqual(changed.digest,plan.digest)
  await assert.rejects(studio.invoke({action:'skillImport',name:'report',digest:plan.digest}),/文件已变化/)
  assert(!rows.has('zs-report'))
  const {local}=await studio.invoke({action:'skillImport',name:'report',digest:changed.digest})
  assert.equal((await studio.invoke({action:'skillPreview',id:local,file:'scripts/run.py'})).content,'print("new")\n')
  assert.equal(rows.get('zs-report').content,'# report\n')
  await studio.invoke({action:'uninstall',id:local})
  assert(!rows.has('zs-report'))

  write(join(home,'skills','flat.md'),header('flat'))
  write(join(home,'skills','neighbor.py'),'not owned')
  assert.deepEqual((await prepare('flat')).files,['SKILL.md'])
  write(join(home,'skills','manual','SKILL.md'),header('manual','disable-model-invocation: true\n'))
  await assert.rejects(prepare('manual'),/不允许模型调用/)
  skills.register({name:'report',description:'User only',content:'Manual',invocation:{modelInvocable:false}})
  await assert.rejects(prepare('report'),/不允许模型调用/)
  skills.register({name:'report',description:'Hidden',content:'Unavailable',invocation:{userInvocable:false}})
  await assert.rejects(prepare('report'))
  rows.delete('report')
  const support=join(root,'bundle')
  write(join(support,'docs','intro.md'),'Example')
  skills.register({name:'packaged',scope:session,description:'Inline: example',content:'# Guide\n',
    resourceBase:{kind:'directory',path:support}})
  await assert.rejects(prepare('packaged'))
  const bundle=await prepare('packaged',{sessionId:'active'})
  assert.deepEqual(bundle.files,['SKILL.md','docs/intro.md'])
  assert.deepEqual(await studio.invoke({action:'skillInfo',zip:bundle.zip}),{slug:'packaged',description:'Inline: example'})
  skills.register({name:'inline',content:'Guide',description:'Test'})
  assert.deepEqual((await prepare('inline')).files,['SKILL.md'])
  skills.register({name:'other',path:manifest,description:'Mismatch'})
  await assert.rejects(prepare('other'),/名称与 SKILL.md 不一致/)
  write(manifest,header('report')+'a'.repeat(500000))
  await assert.rejects(prepare('report'),/500 KB/)
  write(manifest,header('report'))
  for(let i=0;i<100;i++)write(join(skillDir,i+'.txt'),'')
  await assert.rejects(prepare('report'),/100 项/)
  const controller=new AbortController()
  controller.abort()
  await assert.rejects(prepareSkillImport(ctx,{name:'report'},controller.signal),{name:'AbortError'})
  console.log('Verified scoped skill imports, stable confirmation, text filtering, ZIP installation and limits')
}finally{
  studio.close()
  for(const [name,value] of Object.entries(before))if(value===undefined)delete process.env[name];else process.env[name]=value
  rmSync(root,{recursive:true,force:true})
}
