# AGENTS.md — 前端 / TypeScript

本目录实现 JupyterLab 侧栏的全部前端逻辑。先读 [`../AGENTS.md`](../AGENTS.md)。

## 代码地图

- `index.ts`：插件注册、工具栏按钮、命令面板、Shell widget 挂载。
- `widget.tsx`：React UI（Header、Composer、对话管理器、设置、消息渲染）。
- `chat.ts`：`ChatSession`（一轮对话、历史、usage）与 `ChatController`
  （notebook 切换、IndexedDB、UI state）。
- `agent.ts`：模型回合循环与工具回调；系统提示词在这里。
- `llm.ts`：认证后的 SSE 客户端，解析 content/reasoning/tool_calls/usage。
- `notebook.ts`：JupyterLab cell model 适配、上下文序列化、焦点、工具执行。
- `tools.ts`：工具定义、参数解析、守卫、结果 payload。
- `storage.ts`：IndexedDB 对话/消息/usage 持久化。
- `types.ts`：跨模块类型；新增状态先加这里。
- `icons.ts`：JupyterLab 工具栏图标。

## 必须遵守

### 1. 不碰 JupyterLab 编辑器

- 不导入/挂载 CodeMirror 或自定义 cell 编辑器。
- 不注册 notebook keybinding；不使用 `Notebook.scrollToCell`。
- 工具执行、消息渲染、状态更新都不能调用 `focus()` 抢编辑器焦点。
- `NotebookBridge._flashCell` 只做视觉闪烁，不能选中/进入 cell。

### 2. 焦点与工具守卫

- `focus()` 必须区分 `mode`、`editorFocused`、`isEditing`、recent editing。
- 修改/删除/执行受编辑模式保护；拒绝时返回结构化 `user_editing`。
- 修改 cell 前必须走 revision 校验，返回 `stale_cell`。
- 不要把“用户最近编辑”误实现成永久锁；语义参考当前 `recentEditing`。
- 改动工具参数或执行路径时，同步检查 `agent.ts` 中 tool result 序列化。

### 3. DSH 组件使用

- 只用 `@deepseek-ai/dsh-client-ui-primitives` 和 `style/dsh-tokens.css`。
- 新按钮/菜单优先 DSH `Button`、`Menu`、`Input`、`Modal`、`Tooltip`。
- `Input` 这类组件的 wrapper 自带 `height/padding`；外层布局使用独立容器，
  不要把布局 padding 直接加在组件 wrapper 上。
- `Modal`/`Menu` 通过 portal 在 body 下渲染：
  - 弹窗样式使用 `.dsh-modal` / `.dsh-conversations-modal`；
  - 不要用 `.dsh-chat .xxx` 作为弹窗内元素的唯一祖先选择器。
- 不要为了“看起来像 DSH”引入 Radix/shadcn/Tailwind。

### 4. Composer

- 结构：附件 chip 区 → textarea → toolbar（+ / 模型+effort seat / 发送）。
- 模型/effort 使用一个 seat：
  - 根菜单两行：`模型`、`推理等级`；
  - 点击后**替换当前菜单内容**进入模型或 effort 选项；
  - 有返回行；不得使用 DSH 的右侧 submenu；
  - 选择后关闭菜单并调用 `controller.setModel/setEffort`。
- 发送按钮使用圆形 DSH 风格按钮；禁用态浅蓝，启用态品牌蓝。
- 隐藏原生快捷键提示行；不要新增同样的底部文案。
- 附件只支持文本/代码；限制常量在 `widget.tsx` 顶部，新增类型必须同步校验。
- 没有文本但存在附件时，发送按钮必须可用；`ChatSession.send` 负责生成默认文案。
- 附件内容要进入 `<attached_files>`，并保存在消息附件元数据中。

### 5. 对话与 usage

- 对话状态只由 `ChatController` 管理；UI 不直接修改线程列表。
- 新对话 usage 从零开始；切换对话恢复 payload 中的 usage。
- `ChatSession` 是 usage 的唯一累加点：
  - `agent.onUsage` 每个模型流结束后调用一次；
  - `_toolStart` 每次工具调用递增 steps；
  - 不要在 React 组件里重复累加。
- `ConversationPayload` 需要带 usage；`snapshot()` 和 `storage.ts` 都要保留。
- usage 统计失败/缺失时不能显示假数据；可只显示 rounds/steps。

### 6. Notebook 路径变化

- 对话按 `notebookPath` 索引，但路径是可变键；不得把路径当作永久 notebook id。
- 监听 **所有** `NotebookPanel.context.pathChanged`，不要只监听当前 panel。
- 改名时同步更新当前 `ChatSession.meta.notebookPath`、thread 列表、IndexedDB
  records 和 localStorage active key；进行中的旧 load 必须失效重载。
- 新增加路径相关逻辑时补 E2E：改名后当前对话、多个对话、刷新恢复都不能丢。

### 7. 类型与错误处理

- 新增字段先改 `types.ts`，再改 controller/provider/UI，最后跑 `tsc`。
- 流式请求的 `handleEvent` 必须先解析 `usage`，再处理 choices；usage 常在
  `choices: []` 的末尾 chunk 里。
- 不要把 API key、认证头或上游错误原文写入 DOM/日志/IndexedDB。
- 用户可见错误用中文、短句，并保留可操作提示。

### 8. 验证

```bash
cd ..
source .venv/bin/activate
npx tsc --noEmit
npm run build:prod
python tests/e2e/run_e2e.py
```

新增 UI 交互时，至少手动在 1440px 宽和约 250px 右侧栏宽度下检查一次：
- Composer 不横向溢出；
- 模型/effort 菜单可点入/返回；
- 对话弹窗长标题不溢出；
- usage 行能换行且不挤掉发送按钮。
