# Jupyter 会话与 DSH Web 的关联

本文回答一个边界问题：JupyterLab 里的 DSH 对话，能不能和 DeepSeek Harness
Web 的会话关联。结论是：**可以做到某种程度的互通，但目前不能直接共享同一个
live session；需要显式的桥接层。**

## 1. 当前事实

```text
JupyterLab 浏览器
  └─ dsh-jupyterlab ChatSession
       ├─ messages/history/usage → IndexedDB（浏览器本地）
       ├─ notebook/kernel → Jupyter Server
       └─ /dsh-jupyterlab/api/chat → DeepSeek provider API

DeepSeek Harness Web
  └─ DSH runtime session
       ├─ messages/workspace/tools → DSH 自己的存储
       └─ workspace 文件（如果指向同一目录）
```

两边只共用：

- DeepSeek 凭据（插件可以读取 DSH 凭据文件，但不会读取 DSH 会话）
- 同一台机器上的 workspace 文件（可选）
- DSH 的 UI primitives / tokens（仅视觉层）

不共用：

- 对话消息和 tool history
- 当前选中的 notebook / cell / kernel
- 运行中的模型请求
- DSH 的 session / workspace 元数据

## 2. DSH Web 是否提供关联 API

截至当前检测到的 DSH 版本：

- 有导出路由 `GET /api/session.export?sessionId=...`，用于导出 session 归档。
- 没有发现稳定的、供外部客户端使用的“创建 / 导入 / 绑定 session”公开 HTTP API。
- DSH session、workspace 和 Cordis 生命周期是 DSH runtime 内部状态。
- DSH Web 可以读取同一 workspace 里的 `.ipynb` 文件，但没有 Jupyter kernel
  或 live cell model 的访问能力。

因此**不能**通过直接写 DSH 的 IndexedDB / 内部数据库来实现“关联”；那会依赖
未公开格式，升级即失效，也有数据损坏风险。

## 3. 四种“关联”的含义

| 需求 | 可行性 | 推荐做法 |
|---|---|---|
| 用同一个 DeepSeek 账号/Key | 已实现 | 环境变量或 DSH 凭据 |
| 两边打开同一个笔记本文件 | 可做 | 手动打开同一 workspace；非实时 |
| 在 DSH Web 看到 Jupyter 的对话 | 需要导出/导入桥 | 插件导出 JSON/Markdown，DSH 侧读取 |
| 两边实时共享一个会话 | 当前不可行 | 需要双方共享 session store + API |
| DSH Web 直接操作 Jupyter cell/kernel | 另有实现：仓库根目录的反向插件 | 操作文件 notebook + 独立 Jupyter Server kernel；不共享 JupyterLab 的 live cell model，见第 8 节 |

## 4. 可选方案

### A. 导出/导入桥（推荐先做）

Jupyter 插件提供：

- 导出当前对话为结构化 JSON（消息、tool calls、notebook 路径、usage）
- 导出为 Markdown（便于粘贴到 DSH Web）

DSH 侧通过一个 skill 或小型 importer 读取 JSON，创建新的 DSH session。
优点：不改 DSH 内部存储、可审计、失败可重试。
缺点：不是实时同步；notebook 的 live kernel 状态仍需重新执行。

### B. 共享 session service（中期）

新增一个独立的、认证的 bridge service：

```text
Jupyter plugin ─┐
                ├─ shared session store（消息、工具、模型）
DSH Web ────────┘
```

两边通过稳定 session id 关联同一段历史。需要：

- 双方都能读写的公开 session API
- 用户/权限模型
- 冲突和并发控制
- notebook 路径/文件身份（与本文改名问题共用同一套稳定 id）

这已经超出“Jupyter 插件单方面改代码”的范围，需要 DSH 运行时配合。

### C. Jupyter tool bridge（长期）

如果希望 DSH Web 也能执行 cell：

- 用一个 MCP/ACP 服务暴露 `read_cell / update_cell / execute_cell`
- DSH Web 作为 agent，Jupyter 作为工具提供方
- 需要额外处理鉴权、CSRF、kernel 选择和编辑模式保护

这不是“关联会话”，而是把 Jupyter 变成 DSH 的一个工具后端，架构和安全成本
都明显更高。

### D. 直接复用 DSH Web 的内部数据（不推荐）

不直接读写 DSH 的 IndexedDB、session 文件或 Cordis 状态。原因：

- 没有版本化契约，DSH 升级会破坏
- 可能损坏 DSH 自己的索引
- 无法处理多窗口、并发和权限

## 5. 当前决策

- 现在保持两套会话独立，**不假装已经关联**。
- 先完成 notebook 改名后的会话迁移，确保 Jupyter 侧自身不丢数据。
- 如果用户需要跨端继续，优先做 **导出/导入桥**，而不是写 DSH 内部存储。
- 等 DSH 提供稳定的 session API，再评估共享 session service。

## 6. 安全边界

- 导出内容由用户主动触发，包含 notebook 对话和可能的代码；不要把导出内容
  自动上传到第三方。
- 不把 DeepSeek API Key 放进导出文件。
- bridge 端点必须使用 Jupyter 鉴权，并限制请求体大小和文件范围。
- DSH Web 与 Jupyter 的关联不应绕过现有的编辑模式/stale 保护。

## 7. 与改名迁移的关系

改名迁移解决的是 **Jupyter 本地路径变化**，不解决跨端关联：

- 打开中的 notebook 改名：`pathChanged` → 迁移 IndexedDB/localStorage。
- 关闭时被外部改名：当前不会自动恢复，旧对话仍保留在旧路径下。
- 跨端共享：需要上面的导出/导入或共享 session service，单靠路径迁移不够。


## 8. 更新（反向插件已落地）

仓库根目录有反方向的 DeepSeek Harness 插件：在 dsh 里打开 `.ipynb`，并用 `jupyter_*`
工具读取/修改/执行 cell。这解决了本文第 3 节“DSH Web 直接操作 Jupyter cell/kernel”
在**文件 notebook + 独立 kernel** 层面的可行性，但它不是本扩展 live cell model 的
实时桥接：

- 同一个 `.ipynb` 可以被两边先后打开；外部修改通过 mtime 检测刷新（以根插件为准）。
- 两边的 kernel / 会话 / 对话仍然独立；不共享选中 cell、编辑模式和运行状态。
- 需要实时共享 JupyterLab 的 live cell/kernel 时，仍要等 DSH 提供稳定的
  session/tool bridge（本文第 4 节 B/C 方案）。

设计、约束与安装见仓库根目录：[`../../docs/design.md`](../../docs/design.md)、
[`../../AGENTS.md`](../../AGENTS.md)、[`../../README.md`](../../README.md)。
