# DeepSeek Harness for JupyterLab

[English](README.md) | [中文](README.zh-CN.md)

一个把 DeepSeek 放进 JupyterLab 右侧栏的扩展。你可以用自然语言描述任务，
助手通过 JupyterLab 真实的 notebook 模型读取、插入、修改和执行**正在打开的
单元格**，而不是操作一份脱离编辑器的副本。

最重要的是：notebook 仍然是 notebook。双击进入编辑、`Esc` 退出编辑、
`Shift+Enter` 执行，所有 JupyterLab 原生快捷键保持原样。

本文档介绍的是扩展本身，它在仓库的 `jupyterlab/` 目录
（[仓库地址](https://github.com/hopexn/dsh-jupyter/tree/main/jupyterlab)）。仓库根目录是
反方向的插件：一个在 dsh 里操作 notebook 的 DeepSeek Harness 插件。见下文
「反向方向」。

![DeepSeek 在右侧栏编辑真实 notebook](docs/images/hero.png)

*对话可以读取和执行真实单元格。界面复用 DeepSeek Harness 自己的按钮、菜单、
弹窗、输入框、Logo、Markdown 渲染器和设计 tokens。*

![DSH 风格欢迎区](docs/images/welcome.png)

*侧栏沿用 DSH hero：鱼标、单一起始动作，以及一条标记当前回合的蓝色页边线。*

![Composer、模型菜单、effort 菜单和附件](docs/images/composer.png)

*Composer 对齐 DSH 的模型 seat：左侧 `+` 添加附件，右侧模型 + 推理等级，
圆形发送按钮，卡片下方显示用量、缓存和上下文统计。附件和菜单复用 DSH
`Button`、`Menu`、`Input` 及 token 样式。*

<details>
<summary>模型 / 推理等级钻取菜单</summary>

![DSH 风格的模型和推理等级菜单](docs/images/model-menu.png)

根菜单只有两行。点击 `模型` 或 `推理等级` 后，**在同一张卡片里进入选项列表**，
不会向右侧弹出二级菜单。

</details>

## 核心特性

- **原生编辑，不接管编辑器。** 扩展只增加一个侧栏和一个 notebook 工具栏按钮；
  不注册 notebook keybinding，也不会在 JupyterLab 单元格上覆盖自己的编辑器。
- **每个 notebook 独立的多轮对话。** 对话按 notebook 路径隔离，使用
  DSH 风格对话管理器；可随时切换、搜索、重命名或删除。对话内容、标题、模型和
  effort 保存在 IndexedDB 中，刷新后恢复。长标题不会溢出弹窗，长列表只在
  中间区域滚动。
- **改名不丢对话。** 打开中的 Notebook 在文件浏览器改名时，会自动迁移
  IndexedDB 中的 thread、当前对话和 active key，刷新后仍能继续。
- **在 Composer 内选择模型。** 输入框底部是一个 DSH 风格 seat：
  - 点击 `模型` 进入模型列表
  - 点击 `推理等级` 进入 `轻量 / 标准 / 深入`
  - 选择结果按对话保存，目录来自 `/models`
- **用量遥测。** 每个模型回合后显示：
  - 模型轮数、工具步数、输出 `tok/s`
  - 累计 tokens、缓存命中率
  - 最近一次请求的上下文 token 数
  统计随对话持久化，刷新后保留。
- **附加额外上下文。** Composer 的 `+` 支持本地文本/代码文件
  （`.md`、`.py`、`.csv`、`.json`、`.ipynb` 等），内容随下一条消息发送。
  附件以 chip 显示在 Composer 和对话记录中。
- **中文优先排版。** 在 DSH system sans 后追加 PingFang、Source Han / Noto
  CJK、微软雅黑回退；正文 13.5px / 1.72，辅助信息不小于 10px，中文 prose
  使用严格断行；不加载额外 webfont。
- **复用 DSH 原生 UI 组件。** 面板使用
  [`@deepseek-ai/dsh-client-ui-primitives`](https://www.npmjs.com/package/@deepseek-ai/dsh-client-ui-primitives)：
  `FishLogo`、`Button`、`Menu`、`Modal`、`Input`、`InlineEditor`、`Tooltip`、
  `MarkdownText`、`DisclosureRow`、`StateDot`、`Tag`、`TextShimmer`，以及
  `dsh-client-ui-theme` 的 `--dsw-*` 设计 tokens。
- **焦点感知。** DeepSeek 会收到 notebook 模式、当前/正在编辑的 cell id 与
  序号、光标位置、选中文本和最近编辑提示。上下文栏显示 `正在编辑 #N` /
  `最近编辑 #N`；模型被明确告知不要覆盖或执行用户正在编辑的单元格。
- **精确修改与过期写入保护。** 工具使用稳定 cell id：
  `read_notebook`、`read_cell`、`insert_cell`、`update_cell`、`delete_cell`、
  `move_cell`、`execute_cell`。如果单元格在助手读取后被手动改过，写入会被拒绝，
  不会覆盖用户内容。
- **密钥留在服务端。** 浏览器只访问需要 Jupyter 认证的 Server 代理；
  DeepSeek API Key 不会进入页面、IndexedDB 或 localStorage。

## 反向方向：在 DeepSeek Harness 里使用 Jupyter

仓库根目录是反方向的插件：一个 DeepSeek Harness 插件，在 dsh 右侧栏打开 notebook，
并给 agent 一组 `jupyter_*` 工具，通过已有的 Jupyter Server 读取、修改和执行 cell。
它是独立的包，有自己的安装路径、配置和测试套件。两个方向互不依赖，也不共享 live
session——相同的只是产品语义：真实 `.ipynb`、稳定 cell id、revision 校验、用户编辑
保护，以及 Jupyter token 只留在 Host。

那一半的文档在仓库根目录，不在本文：

- [根目录 README](../README.md) — 安装、配置、工具清单和限制
- [根目录 README（中文）](../README.zh-CN.md) — 中文版本
- [根目录 AGENTS.md](../AGENTS.md) — 该包的约束与验证命令
- [根目录设计稿](../docs/design.md) — 它是怎么实现的

## 更多截图

![多个对话](docs/images/conversations.png)

*对话属于当前 notebook。可在 DSH 风格对话框中搜索、重命名、切换或删除；
刷新页面后仍然存在。*

![编辑器焦点](docs/images/focus.png)

*编辑单元格时显示 `正在编辑 #N`；下一次模型请求会携带当前 cell、光标和选区。
当焦点移到聊天框后，该状态会转成最近编辑保护。*

<details>
<summary>连接与设置</summary>

![DeepSeek 连接设置](docs/images/settings.png)

</details>

## 环境要求

- Python ≥ 3.10，JupyterLab 4.5+
- 只有从源码构建时需要 Node.js
- DeepSeek API Key（或已登录的 DeepSeek Harness）

## 安装预构建 wheel

```bash
cd jupyterlab                       # 从仓库根目录进入
pip install dist/dsh_jupyterlab-0.4.3-py3-none-any.whl
jupyter lab
```

wheel 已包含编译后的前端、DSH 设计 tokens 和自动启用的 Server 扩展；
安装时不需要 Node.js。

## 从源码安装

```bash
cd jupyterlab                       # 从仓库根目录进入

python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -U pip
pip install "jupyterlab>=4.5"
pip install -e .
npm install
npm run build:prod

# 写入 Jupyter Server 配置并链接已构建的前端
dsh-jupyterlab-setup
```

配置凭据：

```bash
export DEEPSEEK_API_KEY=sk-...
jupyter lab
```

打开 notebook，点击 notebook 工具栏里的 **DeepSeek**（或右侧栏标签）。
命令面板也提供 `DeepSeek：打开对话面板`。

### DeepSeek Harness 凭据

如果没有设置 `DEEPSEEK_API_KEY`，服务端会尝试从本地 DeepSeek Harness
凭据文件中读取 key：

```text
$DSH_HOME/.credentials.yaml      # 默认 ~/.dsh/.credentials.yaml
```

关闭回退：

```bash
export DSH_JUPYTERLAB_USE_DSH_CREDENTIALS=0
```

key 只在服务端读取，不会出现在 config 接口返回值或日志中。也可以通过
`DEEPSEEK_API_BASE` 使用任何 OpenAI 兼容端点。

## 配置

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | 首选 API Key 来源 |
| `DEEPSEEK_MODEL` | `deepseek-flash` | 默认模型；UI 支持按对话切换 |
| `DEEPSEEK_API_BASE` | `https://api.deepseek.com` | OpenAI 兼容 API 地址 |
| `DSH_JUPYTERLAB_MAX_TOKENS` | `8192` | 每个模型步骤的最大输出 tokens |
| `DSH_JUPYTERLAB_TEMPERATURE` | `0.2` | 采样温度 |
| `DSH_JUPYTERLAB_USE_DSH_CREDENTIALS` | `1` | 环境变量未设置时读取 DSH 本地 key |

运行时模型目录和每个模型支持的 effort 等级来自
`GET {api_base}/models`。如果该接口不可用，仍可使用配置中的默认模型，
只是没有 effort 选项。

## 使用 notebook

1. 双击代码单元格并输入 —— 这就是正常的 JupyterLab 编辑器。
2. 按 `Esc` 回到命令模式。
3. 按 `Shift+Enter` 执行单元格。
4. 在侧栏输入，例如：
   - “读取当前 notebook，总结数据流”
   - “在最后一个单元格后面加一个 markdown 小节，说明结论”
   - “把第 3 个代码单元格改成读取 CSV，然后执行验证”
5. 点击对话标题栏切换对话；顶部 `+` 新建对话。在对话管理器中可以：
   - 搜索标题
   - 用铅笔行内重命名
   - 用垃圾桶删除
6. 在 Composer 底部切换模型/effort，或用 `+` 添加文本/代码附件。
   原生编辑快捷键提示已从 Composer 隐藏；`Enter` 发送，`Shift+Enter` 换行。

### 焦点语义

发送给模型的 `<user_focus>` 包含：

```text
mode: edit | command
editor_focused: true | false
active_cell: <cell id> (cell N)
editing_cell: <cell id> (cell N)
cursor: line L, column C
selection: ... chars + <selected_text>...
recently_edited_cell: <cell id>, Ns ago
```

如果 notebook 仍处于编辑模式，AI 执行会被拒绝，而不是悄悄替用户按 `Esc`。
如果用户刚从某个单元格切到聊天框，最近编辑信息仍会传给模型，让它把该 cell
视为用户所有。

## 架构

```text
JupyterLab browser
  ├─ DSH primitives UI (sidebar, menus, modals, markdown, tokens)
  ├─ Agent loop + tool executor
  │    ├─ NotebookBridge → JupyterLab shared cell model (live editor)
  │    └─ focus tracker → mode / cell / cursor / selection / recent edits
  ├─ IndexedDB: per-notebook conversations + model/effort + transcripts + usage
  └─ fetch /dsh-jupyterlab/api/{config,models,chat} (authenticated)
            │
      Jupyter Server extension (Tornado)
            ├─ DeepSeek /models (model + effort catalog)
            └─ DeepSeek /chat/completions (streaming SSE, key injected)
```

前端负责工具循环，因为只有浏览器持有实时的 notebook model、selection、
editor mode 和 kernel session。服务端负责凭据、模型 catalog 和流式代理。
对话保存在浏览器 origin 的 IndexedDB 中，按 notebook 路径隔离。

Composer 对齐 DSH conversation input 的布局，以及
`dsh-client-ui-model-selection` 的 seat 契约（模型 + effort + chevron，
用一个菜单同时承载两者），并使用 DSH primitives 和 design tokens 实现。
DSH 上游 conversation 包绑定在 Cordis/session runtime 上，不能作为独立组件
直接挂到 JupyterLab，因此本项目复用其视觉契约和组件原子，而不是整体引入
应用插件。

## 文档

本扩展：

- [架构说明](docs/ARCHITECTURE.md) — 运行时数据流、持久化、焦点、安全边界、DSH 复用策略
- [组件与代码地图](docs/COMPONENTS.md) — 组件树、状态所有权、接口、按任务定位修改点
- [视觉方向](docs/DESIGN.md) — Notebook Margin、颜色/字体/布局/动效约束
- [Jupyter 与 DSH Web](docs/DSH_WEB_LINK.md) — 可关联的层级、边界和建议方案
- [测试与验收](docs/TESTING.md) — pytest、E2E、mock、打包和 UI 检查清单
- [Agent 约束](AGENTS.md) — 本扩展的约束与修改入口

另一方向（仓库根目录）：

- [根目录 README](../README.md) — 安装和使用 DeepSeek Harness 插件
- [根目录 README（中文）](../README.zh-CN.md) — 中文版本
- [根目录 AGENTS.md](../AGENTS.md) — 它的约束与验证命令
- [根目录设计稿](../docs/design.md) — 它的架构

## 开发

贡献者和编码 Agent 的项目约束见 [AGENTS.md](AGENTS.md)。仓库根目录是反方向插件，
它的文档在 [../README.md](../README.md) 与 [../AGENTS.md](../AGENTS.md)。

下面所有命令都在 `jupyterlab/` 目录执行（从仓库根目录先 `cd jupyterlab`）：

```bash
source .venv/bin/activate   # 安装步骤创建的 .venv；构建会调用它里面的 jupyterlab
npm install
dsh-jupyterlab-setup
npm run build
jupyter lab
```

打开 [examples/try-it.ipynb](examples/try-it.ipynb) 可以直接体验。

运行 Python 测试：

```bash
pip install -e ".[test]"
pytest
```

运行浏览器 E2E（使用本地确定性 mock DeepSeek Server，不需要 API Key，
也不会调用真实模型）：

```bash
npm install
python tests/e2e/run_e2e.py
```

E2E 覆盖：

1. 双击 → `Esc` → `Shift+Enter` 仍然能编辑和执行单元格；
2. Composer 模型/effort seat 能选择两者，并随请求发送；
3. 对话能插入并执行真实单元格，notebook 保持 Command 模式；
4. 焦点/最近编辑状态进入 `<user_focus>`；
5. Composer 添加的文本附件进入 `<attached_files>`，并保留在对话记录中；
6. 用量统计随模型回合更新，并在刷新后保留；
7. 多对话创建、搜索、重命名、切换、刷新恢复、删除；
8. 手动修改优先于过期的 AI 写入。

## 状态与限制

- JupyterLab 4.5+。
- 对话保存在当前浏览器的 IndexedDB 中；清理站点数据会删除它们，不会跨浏览器或
  跨机器同步。
- 打开中的 notebook 改名会自动迁移对话；notebook 关闭时被外部改名目前不会
  自动识别。Jupyter 对话也不是 DSH Web 会话，边界与方案见
  [Jupyter 与 DSH Web](docs/DSH_WEB_LINK.md)。
- 模型/effort catalog 需要 OpenAI 兼容的 `/models` 接口；接口不可用时仍可用
  默认模型。
- 前端工具循环是有意设计：这样 notebook 修改始终绑定到实时共享 cell model；
  这不是后台 DeepSeek Harness agent 进程。
- 附件目前只支持本地文本/代码文件：最多 5 个，每个 512 KB，总计 1 MB，
  单文件最多 120k 字符；暂不支持图片、PDF 和二进制附件。
- token/cache 统计来自 provider 的流式 `usage`；如果兼容 provider 不返回
  usage，轮数/步数仍会更新，但 token 数字保持隐藏。

## 第三方 UI

本扩展复用 MIT 协议的 DeepSeek Harness 包和设计 tokens：
`@deepseek-ai/dsh-client-ui-primitives`，以及从
`@deepseek-ai/dsh-client-ui-theme` 提取的 `--dsw-*` tokens。详见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。primitives 中的品牌图标按原样
使用；`simple-icons` 被本地 stub 替换，因为本界面不渲染外部站点 favicon。

## License

MIT
