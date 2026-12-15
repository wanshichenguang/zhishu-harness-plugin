/** The installed bundle owns the skill for the lifetime of its Host entry. */
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { mountAccount } from './account.js'

/** Required Harness services. */
export const inject = ['skills', 'connection', 'credentials', 'llm', 'tools', 'agents']

const source = 'zhishu-context'
const overview = '智枢是一个知识库与 AI 工作流平台。它能把文档整理成可检索的知识库，把检索、模型、代码和工具串成可复用的工作流，并将工作流发布为问答应用。'

function contextMessage(signedIn) {
  const status = signedIn
    ? '智枢账号已登录。可用 zhishu_platform 列出知识库、浏览知识百科和出处、检索原文、查询模型参数和本地资源、列出托管应用、读取工作流和可调用的输入输出、获取模板和新建草稿。'
    : '智枢账号未登录。可以先讨论方案；需要操作平台时，请引导用户到「智枢 → 平台账号」登录，不要索要密码。'
  const text = [overview, status,
    '涉及智枢操作时，先用 skill 加载 zhishu-platform 操作手册。仅在用户要求创建时写入草稿，预览和发布由用户在画布完成。无关任务无需加载手册。',
  ].join('\n')
  return { id:randomUUID(), role:'user', content:[{type:'text',text}],
    source:{kind:source, form:'snapshot', sections:[{name:source,text}]} }
}

// A resumed first step may already have committed this turn's snapshot.
function alreadyInjected(session) {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq)
    if (event?.type === 'turn/start') return false
    if (event?.type === 'user/message' && event.data.source.kind === source) return true
  }
  return false
}

/**
 * Register the packaged instructions without writing to the user's skill roots.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 */
export function apply(ctx) {
  const signedIn = mountAccount(ctx, process.env.ZHISHU_PLATFORM_URL || 'https://175.178.235.165:18080')
  ctx.on('agent/pre-step', async ({agent, step, signal}, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || step !== 1) return decision
    if (decision.messages.some(message => message.source.kind === source) || alreadyInjected(agent.session)) return decision
    return { ...decision, messages:[...decision.messages, contextMessage(signedIn())] }
  }, { prepend:true })
  const path = fileURLToPath(new URL('./skills/zhishu-platform/SKILL.md', import.meta.url))
  const manual = readFileSync(path, 'utf8')
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(manual)
  if (!header) throw new Error('智枢操作手册缺少技能信息')
  const { name, description } = parse(header[1])
  ctx.effect(() => ctx.skills.register({
    name,
    source: 'runtime',
    description,
    path,
    content: manual.slice(header[0].length).trimStart(),
  }))
}
