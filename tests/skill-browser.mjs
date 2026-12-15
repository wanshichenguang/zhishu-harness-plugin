/** Run with node --experimental-transform-types tests/skill-browser.mjs against plugin sources. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { mountStudio } from '../src/runtime/studio.js'

const root = mkdtempSync(join(tmpdir(), 'zhishu-browser-'))
const home = process.env.DSH_HOME = join(root, 'dsh')
const shared = process.env.DSH_AGENTS_HOME = join(root, 'agents')
const write = (file, data) => {
  mkdirSync(dirname(file), { recursive:true })
  writeFileSync(file, data)
  return file
}
function manifest(key) {
  return '---\nname: '+key+'\ndescription: Local copy\n---\n# '+key+'\n'
}
const live = { session:{ header:{ cwd:join(root, 'workspace') } } }
const rows = new Map()
const registered = {
  register(row) { rows.set(row.name, row); return () => rows.delete(row.name) },
  async list({cwd,scope}) {
    if (scope === live) assert.equal(cwd, live.session.header.cwd)
    if (scope === 'cold') assert.equal(cwd, join(root,'inactive'))
    return [...rows.values()].filter(item=>!item.scope || scope === item.scope)
  },
  async get(key,lookup) { return (await this.list(lookup)).find(item => item.name === key) },
}
let released = false
const services = {
  sessionQuery:{ async observeSession() {
    return { header:{cwd:join(root,'inactive')}, projections:{values:{agentPreset:'default'}}, [Symbol.dispose]() { released=true } }
  } },
  agentPresets:{ serviceFor:()=>registered, standingKeyFor:preset=>preset && 'cold' },
}
const factory = mountStudio({effect(){}, agents:{get:key=>key === 'active' ? live : undefined}, skills:registered, get:key=>services[key]})
const studio = factory.open({base:'https://test.invalid',controller:new AbortController(),user:{id:'mock'},catalog:[]})
const request = (action,fields={})=>studio.invoke({action,...fields})
const preview = fields=>request('skillPreview',fields)
try {
  const example = join(shared,'skills','example')
  write(join(example,'SKILL.md'), manifest('example'))
  write(join(example,'references','intro.md'), '用户指南')
  write(join(example,'notes.bin'), Buffer.from([0,255]))
  write(join(example,'large.md'), 'a'.repeat(524289))
  write(join(example,'credentials.json'), '{}')
  write(join(example,'.env'), 'ignored')
  const outside = write(join(root,'outside','guide.md'), 'outside')
  symlinkSync(dirname(outside),join(example,'linked'),process.platform === 'win32' ? 'junction' : 'dir')
  write(join(home,'skills','duplicate','SKILL.md'),manifest('manual'))
  write(join(home,'skills','hidden','SKILL.md'),manifest('hidden'))
  write(join(home,'skills','flat.md'),manifest('flat'))
  write(join(home,'skills','bad','SKILL.md'),'---\nname: [\n---\n')
  const path = write(join(live.session.header.cwd,'project','SKILL.md'),manifest('project'))
  linkSync(path,join(root,'store-entry'))
  linkSync(outside,join(dirname(path),'linked.txt'))
  registered.register({name:'project',path,source:'project-dsh',description:'Live',scope:live})
  registered.register({name:'cold',source:'bundled',description:'Inactive',scope:'cold',content:'Stored'})
  registered.register({name:'manual',source:'runtime',description:'Registered',content:'Read me',invocation:{modelInvocable:false}})
  registered.register({name:'hidden',source:'runtime',description:'Internal',invocation:{userInvocable:false}})
  const inventory = await request('globalSkills',{sessionId:'active'})
  assert.deepEqual(inventory.map(r=>r.name).sort(),['example','flat','manual','project'])
  assert.equal(inventory.find(r=>r.name==='example').discoveredOnly,true)
  assert.equal(inventory.find(r=>r.name==='manual').description,'Registered')
  assert.equal(inventory.find(r=>r.name==='manual').modelInvocable,false)
  assert.equal((await preview({name:'manual',path:outside})).content,'Read me')
  const support = join(root, 'builtin')
  write(join(support,'docs','intro.md'),'Reference')
  registered.register({name:'packaged',source:'runtime',description:'In memory',content:'Inline',
    resourceBase:{kind:'directory',path:support}})
  assert.equal((await preview({name:'packaged'})).content,'Inline')
  assert.equal((await preview({name:'packaged',file:'docs/intro.md'})).content,'Reference')
  assert.equal((await preview({name:'project',sessionId:'active'})).content,manifest('project'))
  await assert.rejects(preview({name:'project',sessionId:'active',file:'linked.txt'}))
  assert.equal((await preview({name:'cold',sessionId:'inactive'})).content,'Stored')
  assert(released)
  await assert.rejects(preview({name:'project'}))
  await assert.rejects(preview({name:'hidden'}))
  assert.deepEqual((await preview({name:'flat'})).files,['SKILL.md'])
  const sample = await preview({name:'example',file:'references/intro.md'})
  assert.equal(sample.content,'用户指南')
  assert.equal(sample.file,'references/intro.md')
  assert(!sample.files.some(file=>/credentials|\.env|linked/.test(file)))
  for (const file of [outside,'../outside/guide.md','references/../SKILL.md','linked/guide.md','notes.bin','large.md','credentials.json','.env']) {
    await assert.rejects(preview({name:'example',file}),error=>error.status===422 && !error.message.includes(root))
  }
  const zip = Buffer.from(zipSync({
    'guide/SKILL.md':strToU8(manifest('guide')), 'guide/help/a.txt':strToU8('Managed'),
  })).toString('base64')
  const id = await request('localCreate',{kind:'skill',slug:'guide',name:'Guide',description:'Example',version:'1.0.0',zip})
  assert.deepEqual(await preview({id}),{files:['SKILL.md','help/a.txt'],file:'SKILL.md',content:manifest('guide')})
  assert.equal((await preview({id,file:'help/a.txt'})).content,'Managed')
  await assert.rejects(preview({id:randomUUID()}))
  await request('uninstall',{id})
  await assert.rejects(preview({id}))
  console.log('Verified session skills, supplemental discovery, bounded previews and installed ZIP lifecycle')
} finally {
  studio.close()
  rmSync(root,{recursive:true,force:true})
}
