# 智枢 · DeepSeek Harness 插件

在 DeepSeek Harness 左侧打开「智枢」，登录平台账号、管理知识库、运行托管应用、浏览资源市场。对话仍使用官方模型选择器。

## 安装

1. 打开 DeepSeek Harness 的「插件」，选择「安装第三方插件」。
2. 选择 Git 仓库，粘贴以下地址，确认安装。若提示重启，请完全退出 Harness 后重新打开。

   ```text
   https://github.com/wanshichenguang/zhishu-harness-plugin.git
   ```

3. 安装后点击「立即启用」。如果侧栏没有出现智枢，在「插件」中打开 `@zhishu/dsh-plugin`，打开启用开关，等待更改生效。
4. 从左侧「智枢」或「更多」进入「平台账号」，核对平台地址，使用智枢账号登录。再回到新会话，选择需要的模型。

当前声明兼容 Harness `0.2.2-rc.5`、`0.3.0-alpha.1` 和 `0.3.0-rc.1`。Windows 上已验证 `0.3.0-rc.1` 官方桌面端。不同版本的插件管理器可能需要重新安装才能获取 Git 更新。可在 [Releases](https://github.com/wanshichenguang/zhishu-harness-plugin/releases) 查看版本说明。

## 使用范围

- **平台账号**：登录、退出，查看 5 小时和 7 天的额度、预占量、可用模型及分页使用记录。
- **模型**：支持文本流式回复和工具调用。当前版本不支持图片输入。
- **工作流**：创建草稿、编辑节点和连线、导入导出 YAML、自动保存、单步调试、整图预览、恢复版本和发布托管应用。点击名称旁的头像可更换图标和底色，重新发布后托管应用使用新头像。仅选中知识检索或 Agent 节点时加载知识库配置。草稿及已安装资源存放在 Harness 数据目录的 zhishu 子目录，按平台地址和账号隔离。登出后保留本地记录。
- **调试**：本地编排，模型、知识库查询和代码执行使用平台服务。Agent 预览支持技能、知识检索、平台登记的 MCP、无凭据 HTTPS 工具和已安装的子工作流。选择技能后，文件和命令工具按需分配本次预览的临时沙盒，预览结束时请求删除。代码节点独立运行，不共享 Agent 文件。Agent 工具遵循节点审批设置，独立 HTTP 节点需要确认请求。外部 MCP 和文档解析节点请使用托管运行。
- **应用广场**：查看账号可访问的应用，提交文本、查看结果和停止运行。运行页支持命令审批、拒绝、回答追问和跳过。离开进度页不会停止服务端任务。文件输入请使用应用的 Chatbot。
- **知识库**：创建和管理知识库，预览切片、上传文件、查看并编辑 Markdown 分段、配置检索和测试召回。文档处理与向量化由智枢平台执行。
- **资源市场**：搜索、分类、预览、安装、更新和移除。技能在当前账号登录期间注册到 Harness，工作流可导入为草稿，MCP 和工具供工作流配置。安装不会自动执行脚本。
- **会话操作**：启用时，插件通过 Harness 的系统提示扩展点说明智枢能力。模型按需加载 `zhishu-platform` 操作手册，调用 `zhishu_platform` 查询模型、知识库和草稿，检索文档或根据完整 YAML 创建新草稿。例如：「用智枢查一下我的知识库，列出名称和文档数量。」工具结果会进入当前会话并发送给所选模型。请在画布上检查、预览并发布。

## 数据与账号

默认平台为 `https://103.47.80.86:18080`。管理员可在启动 Harness 前设置 `ZHISHU_PLATFORM_URL` 指向受信任的 HTTPS 服务根地址。本地测试允许 `http://127.0.0.1:端口`。

智枢使用独立账号，登录授权由 Harness 的凭据服务保存。选择智枢模型后，请求中的对话内容、系统提示、工具定义和工具结果会发送至所配置的智枢平台，实际调用可能消耗平台额度。移除插件前请先从「平台账号」退出登录。

## 开发与发布

开发测试使用 Node.js 24、pnpm 和 Playwright。先执行 `pnpm install --frozen-lockfile` 和 `pnpm exec playwright install chromium`。修改 `src/` 后运行 `pnpm run build` 和 `node tests/studio.mjs`，提交 Git 安装使用的 `client.js` 和 `studio.js`。

将 `DSH_HOME` 设为系统临时目录下新建的独立目录，使用目标版本的 Harness CLI 将插件安装到 `web` 配置，然后在仓库根目录执行 `pnpm test <Harness CLI 的 lib/bin.js 绝对路径>`。桌面测试使用单独的临时 `DSH_HOME` 和其下的 `user-data` 作为 Electron 的 `--user-data-dir`。从官方插件页安装本地仓库并启用，退出测试实例后执行 `pnpm test "<DeepSeek Harness.exe 绝对路径>"`。测试使用中文界面和本机模拟平台，不需要真实账号。

发布时更新 `package.json` 版本和兼容范围，执行 `pnpm pack`，在隔离环境中分别验证安装包和 Git 来源。将已验证的提交推送至 main，确认工作区干净后，用已登录的 GitHub CLI 执行 `pnpm release:github <发布说明文件路径>`。命令按版本号创建 GitHub Release、上传安装包，并在说明中列出 SHA-256。预发布版本会标记为 Pre-release。
