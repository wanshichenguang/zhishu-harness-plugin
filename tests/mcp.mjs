import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {discover,headerValues,resolveMcp,withMcp} from '../src/runtime/mcp.js'
const headers=headerValues([{name:'Authorization',value:'Bearer test'},{name:'X-Context',value:'local'}])
const seen=[]
let stream
const server=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer test')
  assert.equal(req.headers['x-context'],'local')
  if(req.method==='GET'){
    stream=res
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.write('event: endpoint\ndata: /messages\n\n')
    return
  }
  let body=''
  for await(const chunk of req)body+=chunk
  const {method,id,params}=JSON.parse(body)
  seen.push(method)
  if(id===undefined){res.writeHead(202);res.end();return}
  if(method==='tools/call')await delay(600)
  const result=method==='tools/call'?{content:[{type:'text',text:'ok'}]}:
    method==='initialize'?{protocolVersion:params.protocolVersion,serverInfo:{name:'QA',version:'1'},capabilities:{tools:{}}}:
    {tools:[{name:'lookup',description:'Find entries',inputSchema:{type:'object',properties:{q:{type:'string'}}}}]}
  const data=JSON.stringify({jsonrpc:'2.0',id,result})
  if(req.url==='/messages'){
    stream.write('event: message\ndata: '+data+'\n\n')
    res.writeHead(202);res.end()
  }else{
    res.writeHead(200,{'Content-Type':'application/json'});res.end(data)
  }
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
try{
  for(const transport of ['streamable-http','sse']){
    const url='http://127.0.0.1:'+server.address().port+'/'+transport
    const content=JSON.stringify({mcpServers:{qa:{url,transport}}})
    const tools=await discover({kind:'mcp',tested:true,content,readHeaders:async()=>headers},{},null,AbortSignal.timeout(5000))
    assert.equal(tools[0].name,'lookup')
    assert.equal(tools[0].parameters.properties.q.type,'string')
    console.log(transport,'authenticated discovery passed')
  }
  assert.equal(seen.filter(m=>m==='tools/list').length,2)
  const url='http://127.0.0.1:'+server.address().port+'/sse'
  const record=timeoutMs=>({kind:'mcp',tested:true,readHeaders:async()=>headers,
    content:JSON.stringify({mcpServers:{qa:{url,transport:'sse',timeoutMs}}})})
  assert.equal((await resolveMcp(record())).timeoutMs,180000)
  assert.equal((await resolveMcp(record(45000))).timeoutMs,45000)
  await withMcp(['qa'],()=>record(1000),{},null,AbortSignal.timeout(5000),async tools=>{
    for(let n=0;n<2;n++)assert.equal((await tools.get('mcp_1_lookup').call({})).content[0].text,'ok')
  })
}finally{server.closeAllConnections();server.close()}
