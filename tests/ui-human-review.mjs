/** node tests/ui-human-review.mjs [Harness web client's node_modules] */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const modules = process.argv[2] ?? '../deepseek-harness/packages/client/web/node_modules'
const {outputFiles} = await build({
  stdin:{loader:'jsx',resolveDir:process.cwd(),contents:`
    import {createRoot} from 'react-dom/client'
    import {HumanReview} from './src/human-review.jsx'
    import './src/style.css'
    import './src/studio.css'
    import './src/chat.css'
    const root = createRoot(document.querySelector('.zs-turns'))
    window.received = []
    window.render = item => root.render(<HumanReview item={item} submit={async response=>{
      if(window.fail) throw Error('请核对参数')
      window.received.push(response.decisions)
    }}/>)
  `},
  write:false,bundle:true,jsx:'automatic',target:'es2022',outfile:'preview.js',
  define:{'process.env.NODE_ENV':'"production"'},
  alias:{react:resolve(modules,'react'),'react-dom':resolve(modules,'react-dom')},
})
const item = {
  id:'run1',title:'确认批量发货',tool:'仓库 · create_shipment',unit:'票',execute:true,
  fields:[
    {key:'name',label:'货名',type:'string',editable:false},
    {key:'count',label:'件数',type:'integer',editable:true,required:true},
    {key:'urgent',label:'加急',type:'boolean',editable:true},
    {key:'details',label:'备注',type:'json',editable:false},
  ],
  rows:Array.from({length:23},(_,i)=>({id:'A'+(i+1),data:{
    name:i===0?'<b>货物</b>':'货物'+(i+1),count:1,urgent:true,details:{zone:'南区'},
  }})),
}
const browser = await chromium.launch({channel:process.env.ZS_BROWSER || 'chrome',headless:true})
try {
  const p = await browser.newPage({viewport:{width:1280,height:800}})
  p.setDefaultTimeout(3500)
  const errors = []
  p.on('pageerror',e=>errors.push(e.message))
  await p.setContent('<!doctype html><meta charset="utf-8"><body style="height:100vh;margin:0;font:14px system-ui"><div class="zs-main"><div class="zs-studio"><aside class="zs-debug"><div class="zs-chat"><div class="zs-transcript"><div class="zs-turns"></div></div></div></aside></div></div>')
  await p.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text})
  await p.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text})
  const render = data => p.evaluate(data=>window.render(data),data)
  const button = name=>p.getByRole('button',{name,exact:true})
  const check = name=>p.getByRole('checkbox',{name,exact:true})
  const results = ()=>p.evaluate(()=>window.received)
  await render(item)
  await button('去审核').click()
  assert.equal(await p.locator('td b').count(),0)
  await check('全选本页').check()
  await button('下一页').click()
  await check('全选本页').check()
  await check('全选本页').uncheck()
  await button('批量通过（10）').waitFor()
  await button('全选待审 23 票').click()
  await button('批量通过（23）').waitFor()
  await button('取消选择').click()
  await button('上一页').click()
  await button('查看').nth(9).click()
  await p.getByLabel('件数',{exact:true}).fill('2')
  await check('选中这票').check()
  await button('保存并下一票').click()
  await button('下一票').click()
  await check('选中这票').check()
  await button('返回列表').click()
  await button('批量修改').click()
  await check('批量修改加急').check()
  await p.getByLabel('加急',{exact:true}).selectOption('false')
  await button('应用修改（2 票）').click()
  await button('批量通过（2）').click()
  await p.evaluate(()=>window.fail=true)
  await button('确认通过（2 票）').click()
  await p.getByRole('alert').waitFor()
  assert.deepEqual(await results(),[])
  await p.evaluate(()=>window.fail=false)
  await button('确认通过（2 票）').click()
  await button('全选待审 21 票').waitFor()
  assert.deepEqual(await results(),[[
    {id:'A10',action:'approve',patch:{count:2,urgent:false}},
    {id:'A12',action:'approve',patch:{urgent:false}},
  ]])
  await render(item) // A delayed stream frame cannot reselect a previously submitted ID.
  assert.equal(await check('选择 A10').count(),0)
  await p.setViewportSize({width:390,height:844})
  await check('选择 A3').check()
  await button('退回').click()
  assert.ok(await button('确认退回（1 票）').isDisabled())
  await p.getByLabel('退回原因').fill('核对数量')
  await button('确认退回（1 票）').click()
  assert.deepEqual((await results()).at(-1),[{id:'A3',action:'reject',reason:'核对数量'}])
  await button('全选待审 20 票').click()
  await button('批量通过（20）').click()
  await render({...item,rows:item.rows.slice(1)})
  await p.getByText('待审清单已更新',{exact:false}).waitFor()
  assert.equal(await button('确认通过（20 票）').count(),0)
  await render({...item,id:'run2',rows:[item.rows[9]],execute:false})
  await button('去审核').click()
  assert.equal(await p.getByLabel('件数',{exact:true}).inputValue(),'1')
  assert.equal(await p.getByLabel('备注').count(),0)
  await p.getByLabel('件数',{exact:true}).fill('1.5')
  assert.ok(await button('核对并通过').isDisabled())
  await p.getByLabel('件数',{exact:true}).fill('4')
  await button('核对并通过').click()
  await button('确认通过（1 票）').click()
  assert.deepEqual((await results()).at(-1),[{id:'A10',action:'approve',patch:{count:4}}])
  assert.deepEqual(errors,[])
  console.log('Human review: multi-page decisions, retries, replay, and mobile single approval passed.')
} finally {
  await browser.close()
}
