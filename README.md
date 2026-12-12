# 智枢 · DeepSeek Harness 插件

在 DeepSeek Harness 左侧打开「智枢」，登录平台账号、查看额度，在官方模型选择器里使用智枢模型。插件也提供工作流与知识库的方案起草功能。

## 安装

1. 打开 DeepSeek Harness 的「插件」，选择「安装第三方插件」。
2. 选择 Git 仓库，粘贴以下地址，确认安装。若提示重启，请完全退出 Harness 后重新打开。

   ```text
   https://github.com/wanshichenguang/zhishu-harness-plugin.git
   ```

3. 从左侧「智枢」或「更多」进入「平台账号」，核对平台地址，使用智枢账号登录。再回到新会话，选择需要的模型。

当前声明兼容的 Harness 版本为 `0.2.2-rc.5` 和 `0.3.0-alpha.1`。已验证 Windows 上的 Web 配置，原生桌面安装和线上计费仍需实机验收。不同版本的插件管理器可能需要重新安装才能获取 Git 更新。可在 [Releases](https://github.com/wanshichenguang/zhishu-harness-plugin/releases) 查看版本说明。

## 使用范围

- **平台账号**：登录、退出，查看 5 小时和 7 天的额度、预占量及可用模型。
- **模型**：支持文本流式回复和工具调用。当前版本不支持图片输入。
- **工作流与知识库**：在页签内填写需求，点击「在对话中起草」，检查草稿后再发送。也可以输入 `/zhishu` 查找 `zhishu-platform` 技能。当前只提供设计和审查，尚未接入画布、文档管理、检索和应用发布。

## 数据与账号

默认平台为 `https://103.47.80.86:18080`。管理员可在启动 Harness 前设置 `ZHISHU_PLATFORM_URL` 指向受信任的 HTTPS 服务根地址。本地测试允许 `http://127.0.0.1:端口`。

智枢使用独立账号，登录授权由 Harness 的凭据服务保存。选择智枢模型后，请求中的对话内容、系统提示、工具定义和工具结果会发送至所配置的智枢平台，实际调用可能消耗平台额度。移除插件前请先从「平台账号」退出登录。

## 开发与发布

运行时代码位于仓库根目录，无需编译。开发测试使用 Node.js 24、pnpm 和 Playwright。先执行 `pnpm install --frozen-lockfile` 和 `pnpm exec playwright install chromium`。

在全新的临时目录中设置 `DSH_HOME`，使用目标版本的 Harness CLI 将插件安装到 `web` 配置，然后在仓库根目录执行 `pnpm test <Harness CLI 的 lib/bin.js 绝对路径>`。测试通过本机模拟平台验证登录、额度、重启恢复、模型选择、技能调用、流式回复和退出，不需要真实账号。

发布时更新 `package.json` 版本和兼容范围，执行 `pnpm pack`，在隔离环境中分别验证安装包和 Git 来源。将已验证的提交推送至 main，确认工作区干净后，用已登录的 GitHub CLI 执行 `pnpm release:github <发布说明文件路径>`。命令按版本号创建 GitHub Release、上传安装包，并在说明中列出 SHA-256。预发布版本会标记为 Pre-release。
