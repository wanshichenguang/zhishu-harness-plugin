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

function contextText(signedIn) {
  const status = signedIn
    ? '智枢账号已登录。Harness 主会话可用 zhishu_platform 独立操作工作流、运行评测、日志、模型、知识库、知识百科、文件及资源。'
    : '智枢账号未登录。可以先讨论方案；需要操作平台时，请引导用户到「智枢 → 平台账号」登录，不要索要密码。'
  return [overview, status,
    '涉及智枢操作时，先用 skill 加载 zhishu-platform 操作手册。用户明确要求本地发布时，直接调用 publish（access=local），无需额外弹窗。publish_plan 只预检。云端发布、分享和删除须交互确认。业务审核由用户处理。无关任务无需加载手册。',
    ...(signedIn ? ['用户需要在本机 Chrome 操作网页时，加载 zhishu-browser 技能并使用 zhishu_browser。'] : []),
  ].join('\n')
}

function contextMessage(text) {
  return { id:randomUUID(), role:'user', content:[{type:'text',text}],
    source:{kind:source, form:'snapshot', sections:[{name:source,text}]} }
}

// Only committed messages count. On resume scan back to the latest snapshot once,
// then inspect only the events appended since the last check for this session.
const snapshots = new WeakMap()
function lastSnapshot(session) {
  const previous = snapshots.get(session)
  const end = session.seq
  const start = previous && previous.end <= end ? previous.end : 0
  let text = start ? previous.text : undefined
  for (let seq = end - 1; seq >= start; seq--) {
    const event = session.eventAt(seq)
    if (event?.type === 'user/message' && event.data.source.kind === source) {
      text = event.data.content[0]?.text
      break
    }
  }
  snapshots.set(session, {end, text})
  return text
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
    const text = contextText(signedIn())
    if (decision.messages.some(message => message.source.kind === source) || lastSnapshot(agent.session) === text) return decision
    return { ...decision, messages:[...decision.messages, contextMessage(text)] }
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
