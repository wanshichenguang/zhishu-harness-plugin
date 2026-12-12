/** The installed bundle owns the skill for the lifetime of its Host entry. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mountAccount } from './account.js'

/** Required Harness services. */
export const inject = ['skills', 'connection', 'credentials', 'llm', 'tools', 'systemPrompt']

/**
 * Register the packaged instructions without writing to the user's skill roots.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'zhishu:capabilities',
    order: 640,
    text: '智枢平台已接入。用户要求操作智枢、检索平台知识库或搭建工作流时，先用 skill 加载 zhishu-platform 操作手册，再用 zhishu_platform 查询知识库、检索资料、查看模型、读取或新建工作流草稿。仅咨询时不写入；未登录请引导用户在「智枢 → 平台账号」登录，不要索要密码。无关任务无需加载。',
  }))
  mountAccount(ctx, process.env.ZHISHU_PLATFORM_URL || 'https://103.47.80.86:18080')
  const path = fileURLToPath(new URL('./skills/zhishu-platform/SKILL.md', import.meta.url))
  const content = readFileSync(path, 'utf8')
  ctx.effect(() => ctx.skills.register({
    name: 'zhishu-platform',
    source: 'runtime',
    description: '智枢平台操作手册：查找知识库、检索文档、查看模型、读取工作流和创建可编辑的草稿。',
    path,
    content,
  }))
}
