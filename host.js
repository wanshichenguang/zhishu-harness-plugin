/** The installed bundle owns the skill for the lifetime of its Host entry. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mountAccount } from './account.js'

/** Required Harness services. */
export const inject = ['skills', 'connection', 'credentials', 'llm', 'tools']

/**
 * Register the packaged instructions without writing to the user's skill roots.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 */
export function apply(ctx) {
  mountAccount(ctx, process.env.ZHISHU_PLATFORM_URL || 'https://103.47.80.86:18080')
  const path = fileURLToPath(new URL('./skills/zhishu-platform/SKILL.md', import.meta.url))
  const content = readFileSync(path, 'utf8')
  ctx.effect(() => ctx.skills.register({
    name: 'zhishu-platform',
    source: 'runtime',
    description: '查询智枢知识库和工作流，检索资料，创建可编辑的工作流草稿，检查节点连线与输入输出。',
    path,
    content,
  }))
}
