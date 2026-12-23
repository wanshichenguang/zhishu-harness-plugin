import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { createBrowserBridge } from './browser-bridge.js'
import { browserDefinition, browserSession } from './browser-tools.js'

async function supportsImages(ctx,exec) {
  const {session,options} = exec.agent
  const routed = session.requestHeader?.()?.config
  const provider = routed?.provider ?? options?.provider
  const model = routed?.model ?? options?.model
  if (!provider || !model) return false
  const info = await ctx.get('llm')?.resolveModelInfo(provider,model,exec.signal)
  return info?.inputModalities?.includes('image') === true
}

// The plugin owns the connection. A workflow run or main chat owns only its pages.
export function mountBrowser(ctx, capture) {
  const root = dirname(fileURLToPath(import.meta.resolve('@zhishu/dsh-plugin/package.json')))
  const bridge = createBrowserBridge(process.env.DSH_HOME?.trim() || join(homedir(),'.dsh'),join(root,'browser-extension'))
  const path = join(root,'skills/zhishu-browser/SKILL.md')
  const manual = readFileSync(path,'utf8')
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(manual)
  const {name,description} = parse(header[1])
  const guide = manual.slice(header[0].length).trim()
  const chats = new WeakMap()
  ctx.on?.('agent/disposed',({agent}) => chats.get(agent.session)?.release())
  ctx.effect(() => {
    void bridge.restore()
    return () => bridge.close()
  })
  if (ctx.skills) ctx.effect(() => ctx.skills.register({name,description,source:'runtime',path,content:guide}))
  ctx.effect(() => ctx.tools.register({
    ...browserDefinition,
    output:{
      schema:{type:'object',required:['text'],properties:{text:{type:'string'},attachment:{type:'object'}}},
      render:(_,value)=>[{type:'text',text:value.text},...(value.attachment?[{type:'image',attachment:value.attachment}]:[])],
    },
    async execute(args,exec) {
      const grant = await capture()
      if (!grant?.studio) throw Error('请先在智枢的「平台账号」登录')
      const chat = exec.agent.session
      let session = chats.get(chat)
      if (!session || session.grant !== grant) {
        session?.release()
        const pages = browserSession(bridge,'chat-'+chat.id)
        const release = () => {
          grant.controller.signal.removeEventListener('abort',release)
          chats.delete(chat)
          void pages.close()
        }
        session = {grant,pages,release}
        grant.controller.signal.addEventListener('abort',release,{once:true})
        chats.set(chat,session)
      }
      const entry = {source:'chat',runId:chat.id,callId:exec.callId,started:Date.now(),args,domain:session.pages.domain(args.page)}
      try {
        if (!bridge.connected) throw Error(bridge.reason())
        const signal = AbortSignal.any([grant.controller.signal,exec.signal])
        const visual = (args.action==='screenshot'||args.action==='get_state') && await supportsImages(ctx,exec)
        if (!visual && args.action==='screenshot') throw Error('当前模型不支持截图，请使用 observe 或 read')
        const {content,image} = await session.pages.call(args,signal)
        entry.result=content
        if (!image || !visual) return {text:JSON.stringify(content)}
        const attachments = ctx.get('attachments')
        if (!attachments) {
          entry.error='当前会话无法接收截图，请改用 observe 或 read'
          return {text:JSON.stringify({...content,error:entry.error})}
        }
        const [mime,data] = image.url.split(';base64,')
        const [attachment] = await attachments.saveImages([{data:Buffer.from(data,'base64'),mediaType:mime.slice(5),name:'browser.'+content.format}])
        return {text:JSON.stringify(content),attachment}
      } catch (error) {
        entry.error=error
        throw error
      } finally {
        grant.studio.recordBrowser(entry)
      }
    },
  }))
  return {bridge,guide}
}
