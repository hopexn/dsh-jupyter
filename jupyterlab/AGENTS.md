# AGENTS.md — 项目约束总览（`jupyterlab/` 扩展）

本文件适用于 `jupyterlab/` 目录，也就是本仓库里的 JupyterLab 扩展。仓库根目录是
反方向的 DeepSeek Harness 插件，它的规则在 [`../AGENTS.md`](../AGENTS.md)，本文件不重复。
子目录下的 `AGENTS.md` 是对应区域的补充约束；两者的要求同时生效，且子目录文件不能放宽
本文件中的产品与安全底线。

本文件里的所有路径都相对 `jupyterlab/`；安装、构建、测试命令都在这个目录里执行
（从仓库根目录先 `cd jupyterlab`）。

## 项目目标

`dsh-jupyterlab` 是 JupyterLab 4 的 DeepSeek/DeepSeek Harness 扩展：
助手在右侧栏对话，通过工具直接操作当前真实 notebook 的 JupyterLab cell model，
同时保留用户手动编辑体验。

## 仓库形态

单仓库、两个方向、两个**互不依赖**的包：

- `jupyterlab/`（本目录）：本扩展，TypeScript + React 前端 + Python Server extension，
  自带 npm/pip 构建与 Playwright E2E。装一个不会带上另一个，改一个也不需要构建另一个。
- 仓库根目录：反方向插件，在 DSH 里打开/编辑/执行 notebook。设计与边界见
  [`../docs/design.md`](../docs/design.md)，约束与测试命令见 [`../AGENTS.md`](../AGENTS.md)。

## 不可破坏的产品约束

1. **原生编辑优先**
   - 不注册 notebook keybinding，不覆盖 JupyterLab 编辑器，不安装第二套 cell UI。
   - 双击编辑、`Esc` 退出、`Shift+Enter` 执行等行为必须始终由 JupyterLab 自己处理。
   - AI 工具不能抢焦点、不能把 notebook 悄悄切到 Edit 模式。
   - 滚动/定位优先使用 `Notebook.scrollToItem`；禁止使用会选中并聚焦 cell 的
     `scrollToCell` 来实现“提示”。

2. **工具操作真实 notebook**
   - 工具必须通过 `NotebookBridge` 操作共享 cell model，禁止维护 notebook 副本。
   - 一律使用稳定 cell id；修改/删除前需要知道当前内容时先 `read_cell`。
   - 保留 revision 校验：用户手动修改后，过期写入必须返回 `stale_cell`，不能覆盖。
   - 用户处于编辑模式时，修改/删除/执行用户正在编辑的 cell 必须拒绝
     （`user_editing`）；不要替用户按 `Esc`。
   - 不要替用户清空、重排或执行整个 notebook。

3. **焦点感知必须保留**
   - `<user_focus>` 至少包含 mode、active/editing cell、editor focus、cursor、
     selection、recent editing。
   - UI 中的“正在编辑/最近编辑”提示可以被重新设计，但不能删掉焦点语义。
   - 新增会影响焦点或编辑模式的功能时，必须检查工具守卫和撤销路径。

4. **UI 复用 DeepSeek Harness**
   - 优先使用 `@deepseek-ai/dsh-client-ui-primitives` 和 `style/dsh-tokens.css`
     中的 `--dsw-*` tokens。
   - 不引入 Radix、shadcn、Tailwind 或另一套设计系统替代 DSH 组件。
   - DSH Composer/ModelSelect 的 Cordis/session-bound 插件不能直接整体挂载；
     复用其组件原子、视觉结构和交互契约。
   - 修改 DSH 组件时，不要直接覆盖组件内部 padding 等私有布局属性；需要外层
     容器时先加 wrapper。历史上搜索框错位就是直接给 `Input` wrapper 加 padding 导致的。
   - `Modal`、`Menu` 通过 portal 挂到 `body`，因此弹窗/菜单样式不能用
     `.dsh-chat` 作为唯一祖先选择器；使用 `.dsh-modal` / `.dsh-conversations-modal`
     等正确作用域。

5. **Composer 交互**
   - Composer 是主要控制面：左侧 `+` 附件，右侧模型/effort seat，圆形发送。
   - 模型/effort 菜单采用“点击进入同卡片选项”，不允许改成右侧展开的子菜单。
   - `模型` / `推理等级` 根行要显示当前值；进入选项后要有返回入口。
   - 原生编辑快捷键提示已经隐藏；不要再把
     “双击编辑 / Esc / Shift+Enter”整行加回 Composer 底部。

6. **对话、模型、effort、用量**
   - 对话按 notebook 路径隔离，支持多对话创建、切换、搜索、重命名、删除。
   - 当前对话、模型、effort、消息、附件和 usage 必须持久化到 IndexedDB，
     刷新后恢复。
   - 模型和 effort 是**每对话**状态，不是全局状态。
   - 用量统计语义：
     - 轮：模型请求次数
     - 步：工具调用次数
     - tok/s：completion tokens / generation time
     - 缓存命中：cached prompt tokens / prompt tokens
     - 上下文：最近一次请求的 prompt tokens
   - usage 来自 provider SSE 的 `usage` 字段；不得伪造 token 数。provider 不返回
     usage 时，可以只显示轮数/步数。

7. **附件**
   - 当前只支持本地文本/代码文件（`.md`、`.py`、`.csv`、`.json`、`.ipynb` 等）。
   - 限制：最多 5 个；单文件 512 KB；总计 1 MB；单文件最多 120k 字符。
   - 文件内容必须进入模型 `<attached_files>` 上下文，并在消息记录中显示附件 chip。
   - 不支持图片/PDF/二进制；不要悄悄把它当作文本发送。

8. **安全**
   - DeepSeek API Key 只能存在于服务端配置和 Server 代理中。
   - key 不得写入前端、IndexedDB、localStorage、日志或 SSE 错误消息。
   - 不在仓库提交真实 key、凭据文件或用户 notebook 内容。
   - Jupyter Server 端点必须保持鉴权；不要新增无鉴权的文件/网络代理。

## 目录地图

```text
../                 仓库根目录：反方向插件（在 DSH 里操作 notebook），见 ../AGENTS.md
src/                 TypeScript/React 前端（controller、session、agent、LLM、UI）
style/               CSS、DSH tokens、layout
dsh_jupyterlab/      Python Jupyter Server extension 与 pytest
tests/e2e/           浏览器 E2E、mock DeepSeek、测试 artifacts
docs/images/         人工挑选的文档截图
examples/            示例 notebook
shims/               webpack 的 simple-icons 精简替代
dist/                构建产物（wheel/sdist），不要手改
```

## 文档索引与修改入口

### 先读什么

| 目标 | 文档 |
|---|---|
| 理解整体架构、数据流、安全边界 | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| 找组件、状态、接口、修改入口 | [`docs/COMPONENTS.md`](docs/COMPONENTS.md) |
| 做 UI/视觉改动、确认设计方向 | [`docs/DESIGN.md`](docs/DESIGN.md) |
| 理解 Jupyter/DSH Web 边界与关联方案 | [`docs/DSH_WEB_LINK.md`](docs/DSH_WEB_LINK.md) |
| 理解测试分层、mock、验收清单 | [`docs/TESTING.md`](docs/TESTING.md) |
| 安装、配置、使用、限制 | [`README.md`](README.md) / [`README.zh-CN.md`](README.zh-CN.md) |
| 反方向插件（DSH 里的 notebook 面板） | [`../README.md`](../README.md) / [`../AGENTS.md`](../AGENTS.md) |
| 文档和截图维护规则 | [`docs/AGENTS.md`](docs/AGENTS.md) |
| 第三方 UI / token 归属 | [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) |

### 按任务定位修改点

| 想修改 | 先读 | 主要修改 | 必须验证 |
|---|---|---|---|
| Composer、模型/effort 菜单、usage UI | `docs/COMPONENTS.md`、`docs/DESIGN.md`、`src/AGENTS.md`、`style/AGENTS.md` | `src/widget.tsx`、`style/index.css` | E2E + 250/450px 手测 |
| Welcome、消息页边、视觉层级 | `docs/DESIGN.md` | `src/widget.tsx`、`style/index.css` | 截图 + 浅/深色手测 |
| 对话管理、搜索/重命名、持久化 | `docs/ARCHITECTURE.md` 数据模型 | `src/chat.ts`、`src/storage.ts`、`src/widget.tsx` | E2E 刷新/切换 |
| notebook 改名后的会话迁移 | `docs/ARCHITECTURE.md` 3.1/5 | `src/chat.ts`、`src/storage.ts` | E2E 改名 + 刷新 |
| Jupyter 与 DSH Web 关联 | `docs/DSH_WEB_LINK.md` | 先做设计，不要直接写 DSH 内部存储 | 设计评审 |
| 模型 catalog、effort 校验 | `docs/ARCHITECTURE.md` 3.5 | `src/chat.ts`、`src/widget.tsx`、`dsh_jupyterlab/handlers.py` | pytest + E2E |
| token/cache/用量指标 | `docs/ARCHITECTURE.md` 3.6 | `src/llm.ts` → `src/agent.ts` → `src/chat.ts` → `src/widget.tsx` | mock usage + E2E |
| notebook 工具、焦点、stale 保护 | `docs/ARCHITECTURE.md` 3.4/6 | `src/notebook.ts`、`src/tools.ts`、`src/agent.ts` | E2E + 手测原生编辑 |
| system prompt、工具循环 | `docs/COMPONENTS.md` | `src/agent.ts` | E2E 上下文断言 |
| Server API、凭据、SSE | `docs/COMPONENTS.md` 5 | `dsh_jupyterlab/handlers.py`、`config.py` | pytest + 真实 API 手测 |
| 新增/修改测试 | `docs/TESTING.md` | `tests/e2e/*`、`dsh_jupyterlab/tests/*` | pytest + E2E |
| 打包、版本、wheel | `docs/TESTING.md` 7 | `pyproject.toml`、`package.json`、`_version.py`、README | wheel 校验 |
| 文档、截图、双语 README | `docs/AGENTS.md` | `README*.md`、`docs/` | 双语同步 + 当前 UI 检查 |

### 子目录约束

- [`src/AGENTS.md`](src/AGENTS.md)：前端状态、DSH 组件、Composer、焦点、usage
- [`style/AGENTS.md`](style/AGENTS.md)：tokens、portal 样式、响应式、可访问性
- [`dsh_jupyterlab/AGENTS.md`](dsh_jupyterlab/AGENTS.md)：Python Server、密钥、SSE、打包
- [`tests/e2e/AGENTS.md`](tests/e2e/AGENTS.md)：mock、Playwright、截图、清理
- [`docs/AGENTS.md`](docs/AGENTS.md)：中文/英文文档同步、截图规则

### 文档维护

- 行为、接口、状态或 UI 变化时，必须同步更新 `docs/ARCHITECTURE.md`、
  `docs/COMPONENTS.md`、`docs/DESIGN.md` 和 `docs/TESTING.md` 中受影响的部分。
- 用户可见功能变化时，同时更新 `README.md` 与 `README.zh-CN.md`。
- 文档失效（旧截图、旧菜单、旧版本 wheel）等同于缺陷；不要放任过期说明。

## 构建与验证

在 `jupyterlab/` 目录使用本目录的 `.venv`：

```bash
source .venv/bin/activate
npx tsc --noEmit
npm run build:prod
pytest -q
python tests/e2e/run_e2e.py
```

- `npm run build:prod` 会调用 `.venv` 里的 `jupyter labextension build`：**先激活本目录的
  `.venv`**（或把 `.venv/bin` 放到 PATH 前）。用系统 jupyter（例如 miniconda 的 4.6.4）
  会去解析 `@jupyterlab/core-meta` 4.5.x，离线或限流时直接 403。
- wheel 默认用 `uv build`；网络/DNS 不可用时使用
  `uv build --offline`，不要手动拼接 wheel。
- 反方向插件在仓库根目录，不在本目录的构建/测试链路里：它的测试命令见
  [`../AGENTS.md`](../AGENTS.md)「验证」一节，约束见同一文件。
- 每次影响前端资源、README、版本号或打包配置的改动后，都要重新构建并检查
  `dist/dsh_jupyterlab-<version>-py3-none-any.whl`。
- 版本号必须同步：
  - `package.json`
  - `package-lock.json`（通过 `npm version`）
  - `pyproject.toml`
  - `dsh_jupyterlab/_version.py`
  - README 安装路径
- 发布前确认 wheel 中包含最新 labextension、tokens 和 Server 配置。

## 代码与文档约定

- 前端使用 TypeScript，保持 `tsc --noEmit` 通过。
- 中文 UI 文案保持一致；不要混入未翻译的英文控件标签。
- 改动功能时同时更新 `README.md` 和 `README.zh-CN.md`；两者结构应同步。
- 文档截图必须来自当前版本 UI；测试截图放 `tests/e2e/artifacts/`，不要覆盖
  `docs/images/` 中人工挑选的截图。
- 不删除、不覆盖用户自己创建的 notebook、`.ipynb_checkpoints/` 或其他用户数据。
- 不提交 `dsh_jupyterlab/labextension/`、`dist/`、`node_modules/` 等构建目录。

## 验收底线

任何改动至少要通过：

1. `npx tsc --noEmit`
2. `pytest -q`
3. `python tests/e2e/run_e2e.py`
4. 浏览器中实际检查：原生编辑、附件、模型/effort 钻取、usage、对话弹窗。
5. 若改了打包：wheel 版本与静态资源校验。
