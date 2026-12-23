/** Drive a large canvas and a stream with more rows than will fit in the inspector. */
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

export async function checkLargeWorkflow(page){
  await page.evaluate(()=>{
    const draft=structuredClone(window.draft)
    draft.id='bulk'
    draft.document.app.name='批量订单审核'
    const graph=draft.document.workflow.graph
    graph.nodes=Array.from({length:600},(_,i)=>({
      type:'custom',id:'n'+i,position:{x:36+(i%24)*320,y:40+Math.floor(i/24)*148},
      data:i===0?{type:'start',title:'开始',variables:[]}:i===599?{type:'answer',title:'回复',answer:'ok'}:
        {type:'variable-aggregator',title:'校验订单 '+i,output_type:'string',variables:[i===1?['sys','query']:['n'+(i-1),'output']]},
    }))
    graph.edges=graph.nodes.slice(1).map((node,i)=>({id:'e'+i,source:'n'+i,target:node.id,sourceHandle:'source',targetHandle:'target'}))
    window.renderDraft(draft)
    const original=window.fetch
    window.fetch=(url,init)=>{
      if(url==='/api/zhishu/studio' && JSON.parse(init.body).action==='stream'){
        window.fetch=original
        return new Response(new ReadableStream({start(controller){
          const send=packet=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(packet)+'\n\n'))
          const events=[]
          const started=Date.now()-30000
          const start=(id,title,extra={})=>({id,node_id:id,node_title:title,...extra})
          const parent=start('batch','批量处理订单',{container:'iteration',roundLimit:600})
          const last=start('n599','生成审核报告')
          events.push({name:'NodeRunStartedEvent',data:start('n0','开始'),time:started})
          events.push({name:'NodeRunSucceededEvent',data:start('n0','开始'),time:started+2})
          events.push({name:'NodeRunStartedEvent',data:parent,time:started+10})
          for(let i=0;i<3000;i++){
            const index=Math.floor(i/5)
            const data=start('r'+i,'校验订单 '+(i+1),{iteration:{nodeId:'batch',index,path:[{nodeId:'batch',index}]},parentExecution:'batch'})
            events.push({name:'NodeRunStartedEvent',data,time:started+11+i*8})
            if(i===37)data.error='金额格式错误'
            events.push({name:data.error?'NodeRunExceptionEvent':'NodeRunSucceededEvent',data,time:started+15+i*8})
          }
          events.push({name:'NodeRunStartedEvent',data:last,time:Date.now()-3500})
          send({state:'running',events})
          window.finishBatch=()=>{
            send({state:'succeeded',outputs:{answer:'已完成批量审核。'},events:[parent,last].map(data=>({name:'NodeRunSucceededEvent',data,time:Date.now()}))})
            controller.close()
          }
        }}))
      }
      return original(url,init)
    }
  })
  await page.locator('.react-flow__node[data-id=n0]').waitFor()
  await page.waitForFunction(()=>document.querySelectorAll('.react-flow__node').length<100)
  await page.locator('.zs-bar').getByText('预览',{exact:true}).click()
  const box=page.locator('.zs-write textarea')
  await box.fill('审核这批订单并生成异常报告')
  await box.press('Enter')
  const summary=page.locator('.zs-timeline')
  await summary.getByText(/工作流步骤 · 3003/).waitFor()
  await summary.getByText(/迭代 600\/600/).waitFor()
  await summary.getByText('校验订单 38',{exact:true}).waitFor()
  assert(await summary.locator('.zs-trace').count()<=5)
  if(process.env.ZHISHU_SCREENSHOTS)await page.locator('.zs-debug').screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'bulk-summary.png')})
  await summary.getByText('查看全部执行记录').click()
  const dialog=page.locator('.zs-step-browser[open]')
  const viewport=dialog.locator('.zs-step-viewport')
  await viewport.getByText('校验订单 1',{exact:true}).waitFor()
  const mounted=await viewport.locator('.zs-step-row').count()
  assert(mounted<40)
  await dialog.getByRole('button',{name:/展开或收起子步骤/}).click()
  await viewport.getByText('校验订单 1',{exact:true}).waitFor({state:'detached'})
  await dialog.getByRole('button',{name:/展开或收起子步骤/}).click()
  await viewport.getByText('校验订单 1',{exact:true}).waitFor()
  await viewport.evaluate(el=>{el.scrollTop=el.scrollHeight})
  await viewport.getByText('校验订单 3000',{exact:true}).waitFor()
  await dialog.getByRole('searchbox').fill('格式错误')
  await viewport.getByText('校验订单 38',{exact:true}).click()
  await viewport.getByText('金额格式错误',{exact:true}).waitFor()
  await dialog.getByRole('searchbox').fill('')
  await dialog.getByRole('button',{name:/失败或异常/}).click()
  assert.equal(await viewport.locator('.zs-step-row').count(),1)
  await dialog.getByRole('button',{name:'全部步骤'}).click()
  await viewport.getByText('校验订单 1',{exact:true}).waitFor()
  if(process.env.ZHISHU_SCREENSHOTS)await dialog.screenshot({path:resolve(process.env.ZHISHU_SCREENSHOTS,'bulk-steps.png')})
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.finishBatch())
  await page.getByText('已完成批量审核。',{exact:true}).waitFor()
  assert.equal(await summary.getAttribute('open'),null)
  console.log('600-node canvas, 3003 steps, '+mounted+' mounted rows, expandable rounds, search and status filters verified')
}
