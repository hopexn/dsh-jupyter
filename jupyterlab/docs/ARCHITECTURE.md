# 架构说明

本文档描述 `dsh-jupyterlab`（本仓库 `jupyterlab/` 目录里的 JupyterLab 扩展）的整体架构、
运行时数据流和关键取舍。
组件级细节见 [COMPONENTS.md](COMPONENTS.md)，测试策略见 [TESTING.md](TESTING.md)。

仓库根目录是反方向的 DeepSeek Harness 插件（在 DSH 里操作 notebook），它的设计与约束
不在本文范围内，见 [根设计稿](../../docs/design.md) 与 [根 AGENTS.md](../../AGENTS.md)。

## 1. 项目定位

`dsh-jupyterlab` 是 JupyterLab 4 的 DeepSeek 侧栏助手，目标不是替代 notebook，
而是让 AI 在**当前真实 notebook** 上工作：

- 用户始终可以用 JupyterLab 原生方式双击编辑、`Esc` 退出、`Shift+Enter` 执行。
- AI 通过工具读取、插入、更新、删除、移动和执行真实 cell。
- 人工编辑优先：过期写入会被拒绝；用户正在编辑的 cell 受保护。
- 对话、附件、模型、effort、用量按 notebook / 对话保存，刷新后恢复。
- UI 复用 DeepSeek Harness（DSH）的组件和设计 tokens，而不是引入另一套设计系统。

## 2. 整体架构

```text
┌────────────────────────────────────────────────────────────────────┐
│ JupyterLab (browser, same origin)                                  │
│                                                                    │
│  ChatWidget / ChatPanel (React)                                    │
│    ├─ DSH primitives: Button / Menu / Modal / Input / Markdown     │
│    ├─ Composer: attachments, model+effort seat, usage bar, send    │
│    └─ Conversation manager / settings / focus indicators           │
│                                                                    │
│  ChatController                                                    │
│    ├─ notebook-scoped thread list + active thread                  │
│    ├─ ChatSession lifecycle, model/effort, usage, dispose          │
│    ├─ IndexedDB ConversationStore (threads + payloads)             │
│    └─ REST: /dsh-jupyterlab/api/{config,models,chat}               │
│                                                                    │
│  ChatSession                                                       │
│    ├─ messages[] (rendered transcript)                             │
│    ├─ history[]  (LLM messages, tool calls/results)                │
│    ├─ usage (tokens / rounds / steps / generation time)            │
│    └─ Agent loop → LLMClient (SSE) + NotebookBridge (tools)        │
│                                                                    │
│  NotebookBridge                                                    │
│    ├─ reads live JupyterLab cell model                             │
│    ├─ focus tracker: mode/cell/cursor/selection/recent edit        │
│    ├─ revision map (cell source hashes)                            │
│    └─ tool guards: stale_cell / user_editing                       │
└───────────────────────────────┬────────────────────────────────────┘
                                │ authenticated fetch + SSE
┌───────────────────────────────▼────────────────────────────────────┐
│ Jupyter Server extension (Tornado)                                 │
│  ConfigHandler  → key presence/source, model, limits (never key)   │
│  ModelsHandler  → provider /models + effort catalog (short cache)  │
│  ChatHandler    → validate request, inject key, proxy SSE          │
│                   + stream_options.include_usage                   │
└───────────────────────────────┬────────────────────────────────────┘
                                │ server-side HTTPS
                       DeepSeek / OpenAI-compatible API
```

## 3. 运行时数据流

### 3.1 打开 notebook

1. `src/index.ts` 注册 `INotebookTracker` 监听、右侧栏 widget 和工具栏按钮。
2. 用户打开 notebook 后，`ChatController._syncCurrentNotebook()` 创建或切换
   `NotebookThreads`。当前对话 ID 取自 `session.meta.id`。
3. `ConversationStore.list(notebookPath)` 读取该 notebook 的对话元数据；
   从 localStorage 恢复 active thread id，找不到时使用最近更新的对话或新草稿。
4. `ConversationStore.load(id)` 恢复消息、LLM history、附件和 usage。
5. `_watchPanel()` 为每个打开的面板保存上一次路径并在面板释放时解除监听。
   重命名**已打开**的 notebook 时，JupyterLab `context.pathChanged` 触发
   `ChatController._handleNotebookPathChanged()`：先把当前 session/list 的
   `notebookPath` 更新到新路径，再异步迁移 IndexedDB 中该路径的所有 thread，
   并把 localStorage active key 从旧路径搬到新路径；进行中的旧 load 会因 token
   和 path 校验失效后重新加载。
6. 如果文件是在 notebook **关闭时**被外部改名，浏览器收不到 pathChanged；
   旧对话不会被删除，但仍保存在旧路径下，当前版本需要后续手动关联能力才能恢复。

### 3.2 发送一条消息

```text
ChatPanel.submit()
  → 读取 textarea + attachments
  → ChatController.send(text, attachments)
  → ChatSession.send(text, attachments)
      ├─ 创建 user/assistant 占位消息，更新标题/messageCount
      ├─ 把附件内容格式化为 <attached_files>，拼入 userText
      ├─ 把 userText 放进 LLM history
      └─ runAgentTurn(...)
```

### 3.3 Agent 回合循环

`src/agent.ts` 每轮：

1. `bridge.buildModelContext()` 将 notebook 快照、revision 和 `<user_focus>` 拼成上下文文本。
2. 组装 system prompt + history，调用 `LLMClient.streamTurn()`。
3. 流式回调 content / reasoning / usage。
4. 如果有 tool calls：
   - 把 assistant tool_calls 写入 history；
   - 通过 `executeToolCall` 调 `NotebookBridge` 执行工具；
   - 把 tool result JSON 写入 history；
   - 进入下一轮。
5. 没有 tool calls 时结束，保存 assistant 最终文本。

最多 `MAX_TOOL_ROUNDS = 10` 轮。回合失败或取消时，`ChatSession.send()` 回滚本轮
LLM history，界面保留标为 `error` 或 `stopped` 的消息。回合结束后会话统一回到
`idle`，用户可以继续发送。

### 3.4 工具执行

`src/tools.ts` 声明工具名、schema 和标签。`src/agent.ts` 的 `executeToolCall`
负责把模型参数解析成 JSON 对象。`NotebookBridge.execute` 根据工具名分派，
为需要现有单元格的五个工具统一查找目标。各操作检查自己的字段及实时编辑状态，
通过 `ToolOutcome.ok` 区分结果，失败时携带错误码和说明。

```text
read_notebook / read_cell
insert_cell / update_cell / delete_cell / move_cell
execute_cell
```

保护机制：

- 每个 cell 的 source 记录 revision hash；
- 修改/删除前比较 revision；用户已改动 → `stale_cell`；
- 用户处于编辑模式 → 修改/删除/执行 → `user_editing`；
- 定位/闪烁使用 `Notebook.scrollToItem`，不抢焦点；
- 不自动按 `Esc`，不自动切换 notebook 模式。

### 3.5 模型/effort

1. 启动/刷新时 `ChatController.refreshModels()` 请求
   `/dsh-jupyterlab/api/models`。
2. 后端 `_model_catalog()` 读取 provider `/models`，归一化为：
   `id/label/supports_effort/effort_levels/default_effort`。
3. 前端把模型和 effort 保存在当前 `ConversationMeta`。
4. 请求 `/chat` 时携带 `{model, reasoning_effort}`；后端校验并转发。
5. 新对话继承 `_lastGeneration`，已有对话加载各自 meta。

### 3.6 用量统计

1. 后端请求体固定带 `stream_options: {include_usage: true}`。
2. `LLMClient.streamTurn()` 内的 `handleEvent` 先解析 `usage`，再读取 `choices`，
   因此只有用量的末帧也能计入统计。读取的字段包括
   - `prompt_tokens`
   - `completion_tokens`
   - `total_tokens`
   - `prompt_cache_hit_tokens`
   - `prompt_tokens_details.cached_tokens`
3. `agent.ts` 每次模型流结束后调用 `onUsage(usage, durationMs)`。
4. `ChatSession` 累加：
   - `rounds++`
   - prompt/completion/total/cached
   - `generationMs += durationMs`
   - `lastPromptTokens = usage.promptTokens`
5. 工具开始执行时 `steps++`。
6. `ChatPanel` 根据这些字段渲染：
   - `N 轮 M 步 · X tok/s`
   - `T tok · 缓存命中 C%`
   - `上下文 P tok`
7. usage 存在 `ConversationPayload.usage`，随对话持久化。

## 4. 状态所有权

| 状态 | 所有者 | 持久化 |
|---|---|---|
| 当前 notebook / active panel | `ChatController` | 否（由 JupyterLab 管理） |
| thread list / active thread id | `ChatController` + `ConversationStore` | IndexedDB + localStorage |
| messages / history | `ChatSession` | IndexedDB payload |
| model / effort | `ConversationMeta` | IndexedDB thread |
| usage | `ChatSession.usage` | IndexedDB payload |
| 当前草稿 / 待发附件 | `ChatPanel` | 否（切换对话时清空） |
| notebook 内容/焦点 | JupyterLab + `NotebookBridge` | JupyterLab 自己保存 |
| API key | Python Server | 环境变量 / DSH 凭据文件 |

不要把这些状态复制到多个 owner；特别是 usage 和 tool history 只能由
`ChatSession` 累加/修改。

## 5. 数据模型与持久化

IndexedDB 数据库：`dsh-jupyterlab`，版本 1。

```text
threads  (keyPath id)
  id, notebookPath, title, createdAt, updatedAt,
  messageCount, model, effort

payloads (keyPath id)
  id, messages[], history[], usage?
```

- `notebookPath` index 用于按 notebook 取 thread；它是**可变路径键**，不是永久
  notebook 身份。打开中的 notebook 改名时，controller 会迁移 thread 和 active key。
- localStorage key：`dsh-jupyterlab:active:<notebookPath>`，路径迁移时同步搬运。
- `ConversationStore` 复用同一个 IndexedDB 打开请求。浏览器无法打开数据库时，
  当前页面仍可使用内存中的对话。
- 保存时写入当前快照。恢复时由 `ConversationStore.load()` 统一将仍在流式生成的消息和
  运行中的工具标为 `stopped`，再用 `sanitizeHistory()` 裁掉不完整的工具调用组。
  旧快照里已经停止的消息保持原状态。
- 浏览器清站点数据会清空对话；这是预期限制。

## 6. focus / 工具安全语义

`NotebookBridge.focusState()` 同时返回当前焦点和 recent editing：

- `mode`、`editorFocused`、`isEditing`
- `activeCellId/index`、`editingCellId/index`
- `cursor`、`selectedText/lines`
- `recentEditing`（cell id/index/time/cursor/selection）

`<user_focus>` 会说明用户是否正在编辑，并要求模型不要覆盖当前 cell。
工具守卫使用**实时状态**，不使用 UI 缓存。

## 7. 附件

- 前端 `File` picker 读取本地文本/代码；限制在 `widget.tsx` 顶部常量。
- 内容进入 `ChatAttachment.content`，拼成：

```text
<attached_files>
  <attached_file name="..." type="..." bytes="...">...</attached_file>
</attached_files>
```

- 附件 chip 显示在 Composer 和用户消息中。
- 仅支持文本/代码；图片/PDF/二进制不支持。
- 内容也保存在 user message 和 history 中，刷新后保留。

## 8. 安全边界

- 浏览器不接触 API key；只调用 Jupyter 认证后的同源 endpoint。
- Server 扩展只做凭据注入、模型目录、请求校验和 SSE 代理。
- 不增加任意文件/URL/shell 代理端点。
- config 响应不包含 key；错误/日志不包含 Authorization。
- 用户 notebook 内容和附件内容只通过认证的 `/chat` 请求发送给 provider。

## 9. DSH 复用策略

直接复用：

- `@deepseek-ai/dsh-client-ui-primitives` 的组件、图标；
- `style/dsh-tokens.css` 中的 `--dsw-*` tokens；
- DSH 的 Markdown、Modal、Menu、Button、Input 等交互契约。

不直接复用：

- DSH 的 `dsh-client-ui-conversation` / `dsh-client-ui-model-selection`
  应用插件整体，因为它们绑定 Cordis、DSH session、workspace 和 model
  catalog 服务。

Composer 是按 DSH ModelSelect 的视觉/交互契约实现：

- 模型 + effort 合并 seat；
- 根菜单两行，点击后在同一卡片进入选项；
- 圆形发送按钮；
- 附件入口和 usage 行。

## 10. 已知取舍

- 前端 Agent loop 是为了绑定实时 notebook model；不是后台 Agent 进程。
- IndexedDB 只在本浏览器保存，不跨设备同步。
- `/models` 不可用时仍可用默认模型，但没有 effort 选项。
- 没有 provider usage 时不伪造 token 统计。
- 附件大小/类型限制是硬限制，避免请求超过 Server 的 2 MB 文本上限。
- DSH spinner / menu 使用 portal，因此样式和测试选择器必须考虑 body 挂载。

## 11. Jupyter session 与 DSH Web 的关系

Jupyter 插件会话和 DeepSeek Harness Web 会话目前是**两套独立存储**：

- Jupyter 侧：对话在浏览器 IndexedDB，notebook 内容/kernel 在 Jupyter Server；
  模型请求通过本插件的 `/dsh-jupyterlab/api/chat` 代理。
- DSH Web 侧：session、workspace、工具和消息由 DSH runtime 管理；
  插件只复用 DSH 的凭据、UI primitives 和 design tokens。
- DSH Web 目前没有对本插件开放的“创建/导入/绑定 session”公开 API；
  可确认的 session HTTP 路由只有导出 `GET /api/session.export`，不是双向同步接口。
- DSH Web 可以读取同一个 workspace 里的 notebook 文件，但不能直接控制
  Jupyter 的 kernel 或 live cell model；那需要额外的 Jupyter tool bridge。

因此：

| 关联层级 | 当前是否可行 | 说明 |
|---|---|---|
| 共用 DeepSeek 凭据 | 已实现 | 读取 DSH 凭据或环境变量 |
| 打开同一 workspace 文件 | 可手动 | DSH Web 读文件，非实时同步 |
| 共用同一段对话 | 不可用 | 两边存储和 API 未打通 |
| 在 DSH Web 操作 Jupyter kernel/cell | 另有独立实现 | 见第 12 节；反向插件在仓库根目录，操作文件 notebook 和独立 kernel，不是本扩展的 live cell model |

详细方案和演进建议见 [DSH_WEB_LINK.md](DSH_WEB_LINK.md)。短期不要把会话写入
DSH 内部数据库；优先做“导出/导入桥”或 DSH 侧插件，等 DSH 提供稳定 session API
后再考虑实时共享。

## 12. 反向插件（在 DSH 里操作 notebook）

反方向那一半在**仓库根目录**，是独立的 DeepSeek Harness 插件：在 DSH 右侧栏打开
`.ipynb`，并给 agent 一组 `jupyter_*` 工具操作同一批 cell。它不依赖本扩展，也不共享
live session；相同的只是产品语义（真实 `.ipynb`、稳定 cell id、revision 校验、
用户编辑保护、token 只留在 Host）。根插件后来重写过，实现细节以根目录文档为准，
本文不复制：

- 设计与边界：[根设计稿](../../docs/design.md)
- 约束与测试命令：[根 AGENTS.md](../../AGENTS.md)
- 安装与使用：[根 README](../../README.md) / [中文版](../../README.zh-CN.md)
