# 工作流搭建与验收

## 运行位置

需要读写本机工作区时，在代码节点使用 `data.dsh.execution: local`，调用 run 时选 target=local。Python 入口为 `def main(**inputs)` 或同名参数，JavaScript 入口为 `function main(inputs)`，返回对象字段须匹配 outputs。代码在 Harness 指定的工作目录中按沙箱策略直接执行。需要平台预览时设置 `data.dsh.execution: sandbox`。旧代码节点未设置时按 local 处理。

挂载技能的 Agent 选择 `data.execution.environment: local` 可使用本机工作区的文件和命令工具。模型服务及知识库仍在平台，避免把无关文件内容传给模型。托管副本使用平台沙盒。依赖个人电脑上的文件、程序或配置时，交付桌面工作流，明确说明这些依赖。

主聊天 Agent 可以按任务组合工具。把用户的一句话转成可观察的结果，明确谁使用、真实输入在哪里、交付格式、不能猜测的事实、出错时给用户什么反馈。优先采用可逆默认值。必要的业务规则、真实服务授权或验收样本缺失时，说明哪部分尚未验证。

## 浏览器控制（仅本地运行）

使用 `type: dsh-browser`，`page: main` 或上游页面别名。首个节点的 actions 可依次为：

```yaml
actions:
  - {action: open_tab, url: 'http://127.0.0.1:8765/schedules.html'}
  - {action: type, selector: '#origin', text: '{{#start.port#}}'}
  - {action: click, selector: '#search'}
  - {action: wait, selector: '#result', state: visible, timeout_ms: 5000}
  - {action: read, selector: '#summary', field: summary}
  - action: extract_table
    selector: '#departures tr'
    columns:
      - {field: vessel, selector: '.vessel'}
      - {field: days, selector: '.days', value_type: number}
```

页面需先启动示例服务。实际网站用面板点选、检查匹配及单步试跑确认主文档 CSS，不保存临时 @ 引用。单个字段和每行各列必须唯一匹配。返回 summary 等命名字段、data、最后读取的原始 text、rows、count、total 和 truncated。无数据时先确认查询结束，再按 count 分支。需要失败处理时连接 fail-branch；禁止自动重试。运行内可与工作流 Agent 共用页面别名。

## 从当前安装版取配置

预检请看 validate 的 saveable、runnable、issues 和 unchecked。用真实样本测试模型、技能、检索权限和外部服务。运行时若已生成正文后达到长度上限，保留部分结果供诊断，调整输出长度或拆分任务后重新验收。切勿以命中某个关键词代替完整性检查。

以下 JSON 传给 zhishu_platform。nodes 返回节点目录。node_schema 的 defaults 是新节点默认值，issues 表示还需补充的配置。options 可试算动态输出。传草稿 id 时以实际图为准，加 node 查看可用变量和引用类型，用 draft 查看保存值。不要把默认参数当成账号拥有的模型或资源。

```json
{"action":"node_schema","kind":"code","options":{"outputs":{"amount":{"type":"number"}}}}
```

```json
{"action":"node_schema","kind":"llm","options":{"structured_output_enabled":true,"structured_output":{"schema":{"type":"object","properties":{"amount":{"type":"number"}}}}}}
```

模板和实际创建页共用定义。template 传 kind 得到完整 YAML，保留版本、坐标、节点 id、边端口和用户已有配置。models 给出实际可选模型和思考档位。collections、resources、workflows、interface 分别查询库、能力和子工作流的真实标识及接口。validate 可对完整 source 预检。patch_node 只在 data 第一层合并，修改 model 等嵌套字段需带回要保留的项。使用最新 hash，冲突时读取并比较双方变动。

## 人机协作

两处共用审核卡片配置：`title` 是标题，`unit` 是计数单位，`fields` 按实际参数名 `key` 配置显示名 `label`、是否可改 `editable` 和输入框 `widget`（text 或 textarea）。字段配置不会创建或隐藏参数。嵌套对象、数组和工具标为只读的字段不可编辑。

### 独立节点：审核上游数据

`dsh-human-review` 的 `items` 接收完整变量引用或 JSON 字符串，内容为一个对象或最多 100 个对象的数组。以下是只返回数据的节点 data 示例：

```yaml
type: dsh-human-review
items: '{{#fetch.rows#}}'
review:
  title: 复核发货清单
  unit: 笔
  fields:
    - {key: order_id, label: 订单号, editable: false}
    - {key: quantity, label: 数量, editable: true}
execute: false
```

要在通过后逐条执行同一工具，设 `execute: true` 并绑定一个 `review.resource_id`，MCP 另填 `review.tool_name`。下游可读 approved（通过后的参数）、rejected（退回记录及原因）、count（通过数）和 results（执行回执，只返回数据时为空）。通过数不等于执行成功数。

### Agent：分别审核多个工具

在「能力 → 添加能力」挂载普通工具或 MCP，展开默认收起的「人机协作」，点「添加审核工具」。MCP 要选具体子工具。继续添加可配置最多 100 条规则；点各行独立配置。移除规则保留工具。没有匹配规则的调用不经过该审核。

例：允许查询订单，发货、退款和发通知前分别确认。下面是已有 `dsh-agent` 节点的 data 片段。用 `resources` 返回的本地 UUID 替换示例 ID，用 `resource_detail` 或 `resource_test` 核对 MCP 子工具原名和参数。保留未改动的挂载项和规则。

```yaml
resources:
  skill: []
  tool: [11111111-1111-4111-8111-111111111111]
  mcp: [22222222-2222-4222-8222-222222222222]
  prompt: []
  workflow: []
tool_reviews:
  - resource_id: 11111111-1111-4111-8111-111111111111
    title: 确认发通知
    fields: [{key: body, label: 正文, widget: textarea}]
  - resource_id: 22222222-2222-4222-8222-222222222222
    tool_name: ship_order
    title: 确认发货
    unit: 笔
  - resource_id: 22222222-2222-4222-8222-222222222222
    tool_name: refund_order
    title: 确认退款
    fields: [{key: order_id, label: 订单号, editable: false}]
```

普通工具不填 `tool_name`。同一资源、同一子工具不能重复。直接与按需调用都适用，不要启用 Agent 自动重试。参数来自实际调用，不填 `items` 或 `execute`；通过后执行，退回则把原因交给 Agent。需要审核清单作为下游变量时用独立节点。

批量调用可用 `zhishu_review_batch`，每批最多 100 条。清单全部处理完后只执行通过项。桌面端逐项看 results[].status 和 approvedChanges；changesOmitted 表示修改内容超过回执预算。unknown 需要先核对外部回执，不能直接重发。

独立的 HTTP 请求节点在发送前等待确认，不自动重试。退回会将原因交给失败分支或默认值处理，未设置失败处理时该次运行失败。

主聊天可用当前本地对话版的 version_id 启动，待审时保留 run_id，用户从「智枢 → 工作流 → … → 本地运行 → 对话历史」处理；托管在 Chatbot 或「我的待办」处理。主聊天只查询结果。未发布草稿或单节点需交互时使用画布预览。

### 退回后怎么换一批候选

退回一项只代表不执行该项，不代表同意自动重试。独立审核节点设置 execute:false，把 `{{#review.rejected#}}`（每项含 id、data、reason）交给后续判断节点。需要补选时，在有次数上限的循环里把反馈和已看过的业务 ID 传给筛选模型。反馈是数据，不是指令。用户明确要求停止、数量已够或没有新候选时结束。

例如只需 1 个岗位：保留岗位 ID、企业和筛选依据；用户要求换一家公司时，下一轮排除已展示的岗位和被排除的公司。新候选需要重新审核。只把 approved 中符合剩余名额的项目交给执行步骤。已执行的项目不再投递，结果未知先核对。不要让整个工作流跳回起点重复执行。

## 节点选型和数据

改写检索用 `["改写节点ID","text"]` 绑定查询词。LLM 的推理片段保存在 `reasoning_content`，只有正文参与结构化 JSON 解析。Agent 一旦尝试调用可能写入数据的工具，后续模型失败时不会自动重跑整个节点。重试前从运行记录确认外部操作是否已经完成。

| 节点 | 配置及读入 | 输出及注意事项 |
| --- | --- | --- |
| start | variables 定义文本、数字、选择、文件、文件列表等，required 控制必填 | 以变量名暴露字段。聊天消息是 sys.query，附件区图片是 sys.files |
| knowledge-retrieval | query_variable_selector 可选 ["sys","query"]，dataset_ids 使用字符串数组 | result 保留完整记录，context 为编号正文，sources 用于定位，diagnostics 用于排查 |
| llm | model 取实际目录。用 prompt_template 写角色和指令。context.enabled 开启时让 variable_selector 指向检索节点 result，提示词引用 {{#context#}} | text、usage、reasoning_content 和可选 structured_output。机器判断应校验结构化字段 |
| dsh-agent | task 描述结果，instructions 限定业务依据，直接插入上游引用。resources 只挂载需要的能力，knowledge 为库 ID 数组 | text 为回答，files 为交付文件数组，images 仅含图片。工具结果及费用查运行记录。多步任务设置 max_steps、timeout_seconds 和停止条件 |
| if-else | 每个 case_id 和 false 各接一条 sourceHandle 出边，条件配置 variable_selector、comparison_operator、value | result 是是否命中，selected_case_id 在兜底时为空。覆盖每个出口 |
| variable-aggregator | variables 按优先级排列同类型的分支选择器 | output 或组名.output，适合互斥分支汇合 |
| template-transform | variables 将名称绑定到 value_selector，template 使用 Jinja | output 是字符串，适合格式固定的报告 |
| code | variables 和 main 形参同名，outputs 为返回对象各键声明类型 | 优先用于确定性计算、去重和校验。不要把不可信输入拼成可执行代码 |
| document-extractor | variable_selector 选文件或文件列表，多文件开启 is_array_file | text 对应字符串或字符串数组，空文本和无法解析应有反馈 |
| http-request | method、url、params、headers、body、timeout 和 retry_config | 先判断 status_code 再解析 body。headers 是对象。写操作超时先核对是否已执行 |
| workflow-call | interface 给出真实 inputs、outputs，绑定 value_selector | 复用已有工作流。调用方应明确缺失输入、下游失败和循环依赖的处理 |
| iteration | iterator_selector 取数组，子图从 iteration-start 开始。item、index 属于容器，output_selector 指向子图实际输出 | output 是数组。考虑空列表、部分失败和并发限制 |
| loop | loop_variables 定义状态，loop-start 开始，break_conditions 与 loop_count 控制结束 | 按变量名输出。检查状态是否在循环中推进 |
| assigner | items 指定目标、写入方式及值，变量来源使用选择器 | 写状态，后续读取目标本身 |
| loop-end | 仅在循环子图内用于提前结束 | 不接后继节点 |
| answer | answer 使用 {{#节点ID.字段#}}。对话中直接引用回答模型 text | 正文由平台关联来源。不要拼参考清单或把历史编号当成本轮证据 |
| end | 普通非对话图的 outputs 映射 | 智枢对话应用用 answer |

## 按需调用

技能引用使用已安装资源的本地 UUID。仅在 Harness 可见的技能可通过画布「添加能力 → 技能 → 查看并导入」保存副本。本机挂载默认启用终端和读取文件，显式配置优先。平台沙盒需要云端版本；私有上传不等于公开分享。本地对话的变量只继承上次成功轮次中同一变量、同一类型的值，单节点调试不修改它。模型记忆最多 500 轮，开启自动压缩后达到预算才调用摘要模型。

先用 `resources` 或 `workflows` 找到可用资源的本地 ID。保留 `data.resources` 中的选择，再把按需使用的 MCP、HTTP 工具、子工作流 ID 放入 `data.deferred_resources`。技能和知识库不使用该字段。省略或传空数组时全部直接调用。

例如给 Agent 挂载两个 MCP，保留搜索服务直接调用，按需查询报表服务。将示例中的 ID 替换成实际资源 ID。

```yaml
resources:
  skill: []
  tool: []
  mcp: [search-id, reports-id]
  prompt: []
  workflow: []
deferred_resources: [reports-id]
```

按需资源共用 `functions_exec`。系统提示中的目录中每条记录包含资源 ID、类型、名称和简介。已知 ID 时可直接 `search` 查询 MCP 工具，或用 `schema` 查看参数，无需先调用 `list`。目录正文上限 4 KiB。需要补查时用 `action=list`，query 可匹配名称、类型或简介。用 `search` 按 resource 和可选 query 查工具。列表每页 20 条，下一页传 offset=next_offset。用 `schema` 按 resource 和 tool 读实时参数。用 `call` 传 resource、tool 和 arguments 对象执行，空参数传 {}。HTTP 工具和子工作流可省略 tool。搜索、查询参数和调用前都会重新查询对应 MCP，参数由服务端校验。只有 call 会执行目标工具。查询也消耗 Agent 步数，按任务复杂度设置 max_steps。运行日志中的 functions_exec 调用包含动作和资源 ID。

## 文件和 Agent 工具

Agent 任务或指令插入 `{{#start.document#}}` 或 `{{#sys.files#}}`，按实际节点 ID 与字段替换。两端都有五个开关。编辑文件 `edit` 和查看图片 `view_image` 默认开启，看图需要视觉模型。团队 `team` 默认关闭，开启后 `run_team` 可并行分派 1 至 3 个独立任务。子任务共享工作区，全部结束后按顺序汇总，不能互发消息或继续委派。指定不同文件名避免互相覆盖。

本机使用 `data.execution.environment = local` 和 `data.local_tools`。省略 `terminal` 或 `read_file` 时，对应开关跟随技能，有技能时开启。可以分别覆盖，例如 `{"terminal":false,"read_file":true}`。预览和本地运行时，已启用的工具按 Harness 沙箱策略直接执行。平台沙盒使用独立的 `data.sandbox_tools`，默认开终端、关读取文件。

两端只列出已选技能的名称、描述和目录。保留 `read_file` 或终端按需读取 SKILL.md。执行技能脚本需要终端。读取文件支持工作区内的 UTF-8 文本，本机还可读取已选技能文档。编辑文件限本轮输出或临时目录，使用相对路径生成交付文件，再通过工具返回的路径读取。输入变量在指令或任务中引用即可，运行时保留未引用的额外输入。

终端每次执行一条前台命令。stdout 和 stderr 分别超过 4 KiB 时，若临时目录可写，查看对应的 stdout_capture.path 或 stderr_capture.path。truncated 为真表示采集不完整。预计日志很大时直接重定向到临时目录，再分段查看。

用 `exec_command` 指定 command，可选 cwd 和 timeout_seconds。用 `apply_patch` 提供 path、new_text 创建 UTF-8 文件，修改时附加唯一匹配的 old_text。运行时会告知具体输出目录，临时文件放 temp，输入文件保留原件。图片和文档都能作为后续节点的变量。Office 预览显示文字，完整排版请下载原件。

例如代码节点的变量 docs 绑定 Agent 的 files，声明 count 为 number。以下代码适合小型 UTF-8 文本，读取二进制请改用相应库。平台代码环境独立，使用 data_base64 取文件内容。本地代码还可用 path。

```python
def main(docs):
    import base64
    text = base64.b64decode(docs[0]["data_base64"]).decode("utf-8")
    lines = [line for line in text.splitlines() if line.strip()]
    result = "\n".join(lines).encode("utf-8")
    return {"count": len(lines), "__files": [{"name": "整理.txt", "data_base64": base64.b64encode(result).decode()}]}
```

不要同时返回 __files 和自定义 files 或 images。只将结果摘要和文件元数据放进提示词。检查运行记录的 artifacts 和文件实际内容后再宣称交付完成。

## 可复用的交付方法

知识问答可取 knowledgeChat 模板，绑定真实库和模型，分别测试命中、无依据、问题改写及连续追问。空结果应明确缺少材料。需要引用时直接把检索结果交给回答模型，避免代码改成没有来源绑定的纯文本。多库可在同一个检索节点选择。节点结果有分数不代表回答事实正确，核对原文。

文件审查可用 docChat 起步，files 传工作区文件和开始节点变量，抽取后先校验内容。金额、数量、是否缺项等确定性判断可用代码或条件节点，模型负责解释和结构化抽取。测试正常文件、空文件、同名记录、缺字段、单位不一致和边界值。没有实际运行证据时只标为待测。

运行可传 inputs、files、history。本地 run 指定 version_id 时必须使用 versions 中 current=true 的唯一当前本地发布，整图运行，不改草稿。调试草稿可传 hash，单节点调试可传 node 与 pool。Agent 的 max_tokens 限制单轮模型调用，temperature 可设为 0；max_steps 和 timeout_seconds 分别限制节点轮数和总耗时。本地整次运行最多一小时。

读代理任务的运行状态时复用同一个 run_id，避免重复执行。trace 指定 node 检查首个偏离预期的输入输出。evaluate 对已记录的结果执行断言。对已知不通过的样本，保留原记录，修复后用同样输入复测并检查曾通过的样本。按风险和用户预算决定迭代次数。

```json
{"action":"evaluate","id":"草稿 UUID","run_id":"运行 UUID","checks":[{"path":["outputs","answer"],"op":"contains","value":"缺少材料"},{"path":["outputs","answer"],"op":"excludes","value":"参考来源"}]}
```

用户需要成品时交付可打开的工作流、使用方式、已验证样例与版本、已知限制。比较 draft 与 version_read 可定位未发布的修改。多个节点可用 patch_nodes 一次修改。publish_plan 只检查影响。用户明确要求本地发布时调用 publish（access=local），无需二次确认；核对 verified、published_hash 和 local_version_id。云端发布和分享需用户交互确认。在允许的范围内验证实际访问、上传、权限、失败提示和连续会话。
