# 组件与代码地图

本文档帮助 coding agent 快速定位“功能在哪里”和“改动应该落哪里”。
架构和数据流见 [ARCHITECTURE.md](ARCHITECTURE.md)。

本文只覆盖 `jupyterlab/` 目录里的 JupyterLab 扩展。仓库根目录是反方向的 DeepSeek
Harness 插件（在 DSH 里打开/编辑/执行 notebook），它的组件与约束不在这里，见
[根 README](../../README.md)、[根 AGENTS.md](../../AGENTS.md) 和
[根设计稿](../../docs/design.md)。

## 1. 前端组件树

```text
ChatWidget (src/widget.tsx, JupyterLab ReactWidget)
└─ ChatErrorBoundary
   └─ ChatPanel
      ├─ Header
      │  ├─ FishLogo / brand
      │  └─ 新对话 / 对话历史 / 设置
      ├─ ContextBar
      │  ├─ notebook name / status dot
      │  └─ FocusIndicator
      ├─ ThreadBar
      │  └─ active conversation title + count
      ├─ Messages
      │  ├─ Welcome / EmptyNotebook / ThreadsLoading
      │  ├─ MessageView(user) + attachment chips
      │  └─ AssistantMessageView
      │     ├─ Reasoning DisclosureRow
      │     ├─ ToolCard (DSH Button + detail)
      │     └─ DSH MarkdownText
      ├─ ComposerWrap
      │  ├─ Composer
      │  │  ├─ attachment chips / error
      │  │  ├─ textarea
      │  │  └─ toolbar: + / 模型+effort seat / usage? / send
      │  ├─ UsageBar
      │  └─ (原生快捷键提示已隐藏)
      ├─ SettingsModal (DSH Modal + SettingsBody)
      └─ ConversationsModal (DSH Modal + ConversationList)
```

## 2. 模块职责

| 文件 | 职责 | 关键符号 / 约束 |
|---|---|---|
| `src/index.ts` | JupyterLab plugin、toolbar、palette、sidebar | `INotebookTracker`、`ChatWidget`；不注册 keybinding |
| `src/widget.tsx` | React UI、Composer、菜单、弹窗、消息渲染 | `ChatPanel` `Composer` `ConversationList` `SettingsBody` |
| `src/chat.ts` | 对话生命周期、thread 管理、路径迁移、状态聚合 | `ChatSession.send` 结束时恢复空闲，错误留在消息上。用量由 `ChatSession` 累加 |
| `src/agent.ts` | LLM 工具循环、system prompt、参数解析 | `runAgentTurn`、`executeToolCall`、`MAX_TOOL_ROUNDS`、`onUsage` |
| `src/llm.ts` | 认证 SSE 客户端 | content/reasoning/tool_calls/usage 解析；不存 key |
| `src/notebook.ts` | JupyterLab notebook adapter | `NotebookBridge.execute` 分派工具、解析目标单元格，操作时检查焦点和 revision |
| `src/tools.ts` | 工具 schema 和标签 | `NOTEBOOK_TOOLS` 声明 7 个工具的名称和参数类型 |
| `src/storage.ts` | IndexedDB 持久化 | `ConversationStore`、threads/payloads、sanitizeHistory |
| `src/types.ts` | 共享类型 | `ChatViewState`、`ConversationPayload`、`ConversationUsage`、`ToolOutcome` |
| `src/icons.ts` | JupyterLab 工具栏图标 | 不改 notebook UI |
| `style/index.css` | 插件布局、组件样式 | DSH tokens；portal 样式作用域 |
| `style/dsh-tokens.css` | DSH 主题 tokens | 不全局泄漏；浅/深主题 |
| `dsh_jupyterlab/handlers.py` | Server API、SSE 代理 | config/models/chat；`include_usage` |
| `dsh_jupyterlab/config.py` | env / DSH 凭据 / API base | 不要返回 key |
| `dsh_jupyterlab/install.py` | Server 配置 + labextension 链接 | `dsh-jupyterlab-setup` |
| `tests/e2e/run_e2e.py` | 浏览器验收 | mock DeepSeek；真实原生编辑 |
| `tests/e2e/mock_deepseek.py` | 确定性 SSE mock | 场景 marker + usage chunk |
| `docs/` | 架构、组件、测试、截图 | 与代码同步更新 |

## 3. ChatPanel 关键状态

| 状态 | 用途 | 持久化 |
|---|---|---|
| `state` | `ChatController.getState()` 的只读快照 | 由 controller |
| `draft` | Composer 文本 | 否 |
| `attachments` | 待发送文本/代码附件 | 否；发送后进消息 |
| `attachmentError` | 文件超限/类型错误 | 否 |
| `generationPane` | 模型/effort 菜单当前 pane（root/model/effort） | 否 |
| `generationMenuOpen` | DSH Menu 开关 | 否 |
| `showSettings` / `showConversations` | Modal 开关 | 否 |
| `deleteId` | 对话删除确认 | 否 |
| `fileInputRef` | 隐藏 file picker | 否 |

`state.usage` 由 `ChatSession.usage` 派生；不要在前端重新计算累计 tokens。

## 4. 关键交互

### 模型/effort seat

- 触发器显示：compact model label + effort caption + chevron。
- 点击触发器：
  - `generationPane = 'root'`
  - 根菜单两行：模型（当前值）、推理等级（当前值）
- 点击根行：
  - 只更新 `generationPane`，菜单保持打开；
  - `items` 变为 `返回 + 标题 + 选项`；
  - **不是**右侧 submenu。
- 选择模型/effort：
  - `controller.setModel()` / `setEffort()`
  - 关闭菜单并重置 pane。
- 菜单使用 DSH `Menu`，portal 到 body；样式通过 `.dsh-generation-menu`。
- 窄侧栏下 effort 文本隐藏，菜单仍可打开。

### Composer/附件

- `+` 触发隐藏 `<input type=file>`；`addFiles()` 读取为文本。
- 限制：5 个、512 KB/个、1 MB 总量、120k 字符/文件。
- 错误显示为 `.dsh-attachment-error`；不支持的二进制被拒绝。
- 附件内容同时进入用户消息和 `<attached_files>`。
- 有附件没有文本时，`send` 仍可用，`ChatSession.send` 生成默认提示。

### UsageBar

- 位于 Composer 卡片外、底部。
- 只有 `usage.rounds > 0` 时出现。
- 字段语义见 [ARCHITECTURE.md](ARCHITECTURE.md#36-用量统计)。
- 空 token 数据时只显示轮/步，不伪造数字。
- usage 与对话 payload 一起保存。

### Notebook 改名与路径迁移

- 每个 `NotebookPanel.context.pathChanged` 都连接到 `ChatController._watchPanel`。
- 改名时：
  1. 当前 `ChatSession.meta.notebookPath` 和 `threads.path` 立即切到新路径；
  2. `ConversationStore.reassignNotebook(old, new)` 迁移该路径所有 thread；
  3. localStorage active key 从旧路径搬到新路径；
  4. 若有旧路径的 load 在飞行，用 token/path 校验作废并按新路径重载。
- 未打开的文件在外部改名时收不到信号；旧对话不会删除，但暂不会自动重连。
- 不要把 `notebookPath` 当永久 notebook 身份；它是可迁移的索引键。

### 焦点/工具

- `FocusIndicator` 只读 `state.focus`。
- `NotebookBridge` 产生 `<user_focus>`；工具守卫使用同一实时状态。
- 不要在 UI 层修改 notebook mode 或 active cell 来实现提示。

## 5. 后端接口

| Endpoint | 方法 | 责任 |
|---|---|---|
| `/dsh-jupyterlab/api/config` | GET | key 是否可用、来源、默认模型、上限；**不返回 key** |
| `/dsh-jupyterlab/api/models` | GET | provider catalog + effort levels；短缓存 |
| `/dsh-jupyterlab/api/chat` | POST | 校验 messages/tools/model/effort；注入凭据；SSE |

请求体只向后端暴露 provider 需要的字段；不要透传任意 endpoint/header。
`stream_options.include_usage=true` 用于 usage 统计。

## 6. 新增功能应该改哪里

| 需求 | 前端 | 后端 | 测试/文档 |
|---|---|---|---|
| 改 Composer 视觉/布局 | `src/widget.tsx`, `style/index.css` | — | 250px/450px 手测 + E2E |
| 改模型/effort 菜单 | `widget.tsx`（`generationItems`/pane） | `handlers.py` catalog | E2E 钻取 |
| 增加 usage 指标 | `llm.ts` → `agent.ts` → `chat.ts` → `widget.tsx` | `handlers.py` | mock usage + E2E |
| 改对话管理/持久化 | `chat.ts`, `storage.ts`, `widget.tsx` | — | E2E 刷新/切换 |
| 改 notebook 改名/路径迁移 | `chat.ts`, `storage.ts` | — | E2E 改名 + 刷新 |
| 新增 notebook 工具 | `tools.ts`, `notebook.ts`, `agent.ts` prompt | — | pytest? + E2E |
| 改 system prompt | `agent.ts` (`buildSystemPrompt`) | — | E2E 上下文断言 |
| 改 API 代理/鉴权 | `llm.ts` 请求契约 | `handlers.py`, `config.py` | pytest + 真实 API 手测 |
| 改打包/版本 | `package.json` | `pyproject.toml`, `_version.py` | wheel 校验 |
| 改文档/截图 | `README*.md`, `docs/` | — | 双语同步 |

## 7. 常见坑

1. **Modal/Menu portal**：不要用 `.dsh-chat` 作为唯一祖先写 portal 组件样式。
2. **DSH Input padding**：不要直接改组件 wrapper 的 padding；用外层 wrapper。
3. **焦点**：任何 `focus()`/`scrollToCell` 都可能破坏用户编辑；只做视觉提示。
4. **usage 重复累加**：只在 `ChatSession` 的 `_recordUsage`/`_toolStart` 累加。
5. **刷新历史**：history 中不完整 tool-call 组必须被 `sanitizeHistory` 裁掉。
6. **附件限制**：不要放宽到图片/PDF；当前 provider 请求是文本上下文。
7. **模型菜单**：绝不能改回右侧展开；用户明确要求同卡片点击进入。
8. **快捷键提示**：Composer 底部不再显示双击/Esc/Shift+Enter 提示。

## 8. 修改流程

1. 先读 [`../AGENTS.md`](../AGENTS.md)、本文档和相关子目录 `AGENTS.md`。
2. 找到功能 owner（`ChatController` / `ChatSession` / `NotebookBridge` / handler）。
3. 状态改动先改 `types.ts`，再改 controller/provider/UI。
4. 更新 mock/E2E 场景和断言。
5. 跑 `npx tsc --noEmit`、`pytest -q`、`python tests/e2e/run_e2e.py`。
6. 若影响 UI/文档，更新中英文 README、架构/组件文档和截图。
