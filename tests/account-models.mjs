import {apply} from '../host.js'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
process.env.DSH_HOME=mkdtempSync(join(tmpdir(),'zs-client-readonly-'))
process.env.ZHISHU_PLATFORM_URL='http://127.0.0.1:12345'
const routes=new Map(),dispose=[],stub={register:()=>()=>{}},hits=[]
let model='old-model',adapter,reads=0,failRefresh=false
let sent
globalThis.fetch=async (url,init)=>{
 const path=url.split('/api/v1/client')[1];hits.push(path)
 if(path==='/chat/completions'){
   sent=JSON.parse(init.body)
   return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
 }
 const data={'/auth/login':{user:{id:1,email:'qa@example.test',display_name:'QA'},access_token:'test-not-real'},'/models':[{name:model,id:model,contextWindow:32000,input:['text','image']}],'/quota':{windows:[]}}[path]
 if(!data)throw Error('unexpected path')
 return Response.json({code:0,data})
}
apply({get:key=>key==='attachments'?{async readImage(ref){reads++;return {data:Buffer.from('fixture'),ref}}}:undefined,effect:f=>dispose.push(f()),on(){},skills:stub,tools:stub,llm:{registerAdapter(_,a){adapter=a;return Object.assign(()=>{},{replace(){if(failRefresh)throw Error('mock')}})}},credentials:{async readRecord(){},async modifyRecord(){},async deleteRecord(){}},connection:{fetch:{register(h){routes.set(h.path,h);return ()=>{}}}}})
async function req(route,action) {
const r=await routes.get('/api/zhishu/'+route).fetch(new Request('http://localhost/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,email:'qa@example.test',password:'test-only'})}))
if(!r.ok)throw Error('request status '+r.status)
return r.json()
}
try{
 await req('account','login')
 const prepared=await adapter.prepareCall('zhishu','old-model')
 assert.deepEqual(prepared.model.inputModalities,['text','image'])
 model='new-model'
 assert.deepEqual((await req('account','status')).models,['old-model'])
 const {models}=await req('account','refresh')
 const panel=await req('studio','list')
 assert.deepEqual(models,[model])
 assert.equal(panel.models[0].id,model)
 assert.equal(hits.filter(path=>path==='/models').length,2)
 await assert.rejects(adapter.resolveModel('zhishu','old-model'))
 failRefresh=true;model='broken'
 await assert.rejects(req('account','refresh'),/502/)
 assert.equal((await adapter.listModels())[0].id,'new-model')
 assert.equal((await req('studio','list')).models[0].id,'new-model')
 const image={type:'image',attachment:{mediaType:'image/png',attachmentId:'test'}}
 const call=id=>({type:'tool-call',name:'tool',arguments:'{}',id})
 await Array.fromAsync(prepared.stream({model:'old-model',messages:[
   {role:'user',content:[{type:'text',text:'before'},image,{type:'text',text:'after'}]},
   {role:'assistant',content:[call('a'),call('b')]},
   {role:'tool',toolCallId:'a',content:[{type:'text',text:'image'},image]},
   {role:'tool',toolCallId:'b',content:[{type:'text',text:'next'}]},
   {role:'user',content:[{...image,offloaded:true}]},
 ]}))
 assert.equal(reads,1)
 assert.deepEqual(sent.messages.map(m=>m.role),['user','assistant','tool','tool','user','user'])
 assert.deepEqual(sent.messages[0].content.map(p=>p.type),['text','image_url','text'])
 assert.equal(sent.messages[2].content,'image')
 assert.equal(sent.messages[4].content[1].image_url.url,'data:image/png;base64,Zml4dHVyZQ==')
 assert.match(sent.messages[5].content,/omitted/)
}finally{
 for(const f of dispose.reverse())await f?.()
 rmSync(process.env.DSH_HOME,{recursive:true,force:true})
}
