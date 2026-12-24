import { z } from 'zod'
import { browserDefinition, browserSession } from './browser-tools.js'
import { resolveBrowserNode } from './workflow-browser.ts'
import { WorkflowNodeFailure } from './workflow-failure.ts'
import { toolSummary } from '../tool-display.js'

function converted(raw, column, prefix='') {
  if(typeof raw!=='string')throw Error(prefix+column.field+' 未返回字段值')
  const value=raw.trim()
  if(column.value_type==='number') {
    if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value)))
      throw Error(prefix+column.field+' 不是有效数字')
    return Number(value)
  }
  if(column.value_type==='boolean') {
    if(/^(true|1|是)$/i.test(value))return true
    if(/^(false|0|否)$/i.test(value))return false
    throw Error(prefix+column.field+' 不是有效布尔值')
  }
  return raw
}

async function perform(send,step,out) {
  const {action,...params}=step
  if(action==='wait' || action==='assert') {
    const {timeout_ms,...condition}=params
    const result=await send('wait',{condition,timeout_ms:timeout_ms??1,stable_ms:0})
    if(!result.matched)throw Error(action==='assert'?'页面断言不成立':'等待页面条件超时（'+timeout_ms+' ms）')
    return {matched:true,elapsed_ms:result.elapsed_ms,url:result.last?.url}
  }
  if(action==='read') {
    const {selector,attribute,field}=step
    const result=await send('read_field',{selector,attribute})
    out.data[field]=converted(result.value,step)
    out.text=result.value
    return {field,value:out.data[field],url:result.url}
  }
  if(action==='extract_table') {
    const columns=step.columns.map(({field,selector,attribute})=>({field,selector,attribute}))
    const {rows,total,truncated,url}=await send(action,{selector:step.selector,columns,limit:step.limit})
    out.rows=rows.map((row,i)=>Object.fromEntries(step.columns.map(c=>[c.field,converted(row[c.field],c,'第 '+(i+1)+' 行 ')])))
    Object.assign(out,{count:rows.length,total,truncated})
    return {count:out.count,total,truncated,url}
  }
  const reply=await send(action,action==='select'?{selector:step.selector,values:[step.value]}:params)
  if(reply.wait?.reason==='javascript-dialog')throw Error('页面弹出对话框，请先处理并核验操作结果')
  if(action==='type' && step.replace!==false && !reply.verified)throw Error('无法核验输入结果，请检查页面')
  return reply
}

// A browser node has tool calls but no model rounds. Store only a summary of large table results.
function runSteps(pages,{page,actions},signal,observe) {
  return pages.sequence(page,signal,async(send,url)=>{
    const out={success:true,page,url:url??'',text:'',data:{},rows:[],count:0,total:0,truncated:false}
    for(const [index,step] of actions.entries()) {
      signal.throwIfAborted()
      const done=observe?.(step,index)
      let result,error
      try {
        result=await perform(send,step,out)
        if(result.url)out.url=result.url
      } catch(cause) {
        error='浏览器控制第 '+(index+1)+' 步（'+step.action+'）：'+cause.message
        signal.throwIfAborted()
        if(['BROWSER_TIMEOUT','BROWSER_DISCONNECTED'].includes(cause.code) || /结果未知/.test(error))
          throw Error(error,{cause})
        throw new WorkflowNodeFailure(error,false)
      } finally {
        done?.(result,error)
      }
    }
    return {...out,...out.data}
  })
}

export function browserNode(data,inputs,session,signal,{journal,activity,trace,executionId}) {
  const config=resolveBrowserNode(data,inputs)
  const {pages,record}=session(config.keep_tabs_open)
  const {page}=config
  trace.calls=[]
  return runSteps(pages,config,signal,(step,index)=>{
    const args={...step,page}
    const domain=pages.domain(page)
    const safe={...args}
    if('text' in safe)safe.text='…'
    if('value' in safe)safe.value='…'
    if(safe.url)safe.url=safe.url.split(/[?#]/)[0]
    const started=Date.now(),name=browserDefinition.name
    const call={id:executionId+':'+index,name,arguments:JSON.stringify(safe),started}
    trace.calls.push(call)
    const {kind,hint}=toolSummary(name,safe)
    journal.tool(call,kind)
    try { journal.checkpoint(executionId,true) }
    catch(error) {
      call.error=error.message
      call.elapsed=Date.now()-started
      throw error
    }
    activity({phase:'callingTool',tool:'浏览器',started,kind,hint:(index+1)+'/'+config.actions.length+' · '+hint},call)
    return (result,error)=>{
      call.elapsed=Date.now()-started
      call.browserRecord=record({args,domain,started,callId:call.id,result,error})
      if(error)call.error=error
      else {
        const {url,field,value,count,total,truncated,matched,verified,checked,closed,textLength}=result
        call.result={page,url:url?.split(/[?#]/)[0],field,value,count,total,truncated,matched,verified,checked,closed,textLength}
      }
      journal.checkpoint(executionId)
      if(!signal.aborted)activity({phase:error?'toolError':'toolDone',tool:'浏览器',kind,elapsed:call.elapsed})
    }
  })
}

// Editor previews have their own bounded, short-lived set of pages, never an active workflow's tabs.
export function browserTrials(bridge,lifetime) {
  const trials=new Map()
  async function release(key) {
    const item=trials.get(key)
    if(!item)return
    trials.delete(key)
    clearTimeout(item.timer)
    item.controller.abort()
    await item.pages.close()
  }
  return {
    close(){for(const key of trials.keys())void release(key)},
    async invoke(args,signal=lifetime) {
      const key=z.uuid().parse(args.trial)
      const op=z.enum(['step','match','pick','close']).parse(args.op)
      if(op==='close'){await release(key);return true}
      if(!bridge.connected)throw Error(bridge.reason())
      const probe=selector=>({action:'read',selector,field:'probe'})
      const step=op==='step'?args.step:op==='match'?probe(args.selector):{action:'close_tab'}
      const config=resolveBrowserNode({page:args.page,actions:[step]},args.values)
      const rowSelector=args.rowSelector===undefined?undefined:
        resolveBrowserNode({actions:[probe(args.rowSelector)]},args.values).actions[0].selector
      let item=trials.get(key)
      if(!item) {
        if(step.action!=='open_tab')throw Error('请先打开测试页面')
        if(trials.size>=8)throw Error('测试页面过多，请先关闭不用的测试页面')
        item={pages:browserSession(bridge,'trial-'+key),controller:new AbortController()}
        trials.set(key,item)
      }
      if(item.busy)throw Error('测试页面正在执行其他操作')
      item.busy=true
      clearTimeout(item.timer)
      const abort=AbortSignal.any([signal,lifetime,item.controller.signal])
      try {
        if(op==='step')return await runSteps(item.pages,config,abort)
        return await item.pages.sequence(config.page,abort,send=>send(op,op==='match'?
          {selector:config.actions[0].selector,rowSelector}:{timeout_ms:30000,rowSelector,pickRows:args.pickRows===true}))
      } finally {
        item.busy=false
        if(trials.get(key)===item) {
          if(abort.aborted)await release(key)
          else {
            item.timer=setTimeout(()=>void release(key),600000)
            item.timer.unref()
          }
        }
      }
    },
  }
}
