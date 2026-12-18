# 面向 DeepSeek Harness 的 JupyterLab

[English](README.md) · 简体中文

把 DeepSeek Harness 接到一台或多台 Jupyter 服务器上。模型在**常驻的远端内核**里运行代码：
变量、导入和工作目录在多次工具调用之间都还活着。右侧边栏还有一个 Notebook 面板，每一页都运行在它绑定
的那台服务器上。

本地不需要装任何东西：插件直接用 Jupyter Server 的 REST API 和内核协议通信，不需要 Python，也
没有额外依赖。

## 安装

在这个仓库的检出目录里，于一个 DeepSeek Harness 会话中执行：

```
plugin_manager { action: "install_bundle", target: "<path to this repository>" }
```

插件包装进当前 profile 并激活。**首次**安装需要重启一次应用；之后面板的改动刷新页面即可。

## 配置

只需要 `url` 一个字段，其余都有默认值。下面三种方式任选一种。

**1. 让模型来配。** 说「连到 `http://jupyter.example.com:9002/lab`，token 是 XYZ」，模型会调用
`jupyter_connect`。运行时添加的连接会跨重启保留。

**2. 用「Jupyter 管理」。** 从左栏打开「Jupyter管理」，点击「管理服务器」。也可以点击 Notebook 服务器选择器旁的滑杆图标直达。在「新增服务器」中填写以下信息，点击「连接」。

- **名称**（可选）——选择器里显示它，而不是一长串地址；
- **服务器地址**——JupyterLab 的地址；
- **认证方式**——默认 `密码`，另有 `令牌`，以及 SSO 网关用的 `仅代理 Cookie`；
- **凭据**——密码、token，或浏览器 Cookie。

在服务器列表中点击「编辑」，修改名称或凭据后点击「保存」。留空的字段沿用原值。点击「移除」并确认后，绑定该服务器的 Notebook 会显示「未连接」。回环地址显示为 `localhost`。

**3. 写进 profile。** 在 `$DSH_PROFILE_DIR/cordis.patch.yml` 里给这个插件那一行加一个 `config:`
映射：

```yaml
- id: jupyterlab
  name: '@local/dsh-jupyterlab'
  config:
    name: 本地
    url: http://jupyter.example.com:9002/lab
    token: <your token>
    kernelName: python3
    # 可选：更多连接。凭据属于它被输入时针对的那台主机。
    servers:
      - name: GPU 机器
        url: http://gpu-box.example.com:9003/lab
        password: <明文密码>
```

### 凭据

Jupyter 接受 token 或密码，两种都支持：

- **token** —— `jupyter server list`、服务器控制台输出，或 JupyterLab 打开的 URL 里的 `?token=...`。
- **password** —— 你在 JupyterLab 登录页输入的明文密码。`jupyter_server_config.json` 里的密码
  **哈希**没法被重放，会被拒绝。
- **代理 Cookie** —— 见下一节，用于企业访问网关后面的部署。

凭据属于它被输入时针对的那台主机。运行时添加的连接存在 `$DSH_HOME/jupyterlab/servers.json`
（权限 `0600`，和 profile 配置一样是明文）。

### 在 SSO / 访问代理后面

有些部署会在 Jupyter 前面挡一层 SSO/访问代理，它对所有未认证路径——`/lab`、`/api/status`，
甚至 Jupyter 自己的 `/login`——都重定向到登录页，token 和密码根本到不了 Jupyter。先在浏览器里
登录，再把 Cookie 带过来：

1. 浏览器打开该地址并登录；
2. DevTools → **Network** → 该主机的任一请求 → **Request Headers** → 复制 `Cookie:` 的值；
3. 「管理服务器」→「新增服务器」→ 地址 → 认证方式选 `仅代理 Cookie`（Jupyter 自己还要凭据时选 `密码`/`令牌`）
   → 粘进 **代理 Cookie** → `连接`。

Cookie 随连接持久化，重启后仍可用，直到网关会话过期；过期时用 `编辑` 换一个新的。如果刚粘的
Cookie 仍然被重定向，说明网关不接受这种重放——请改用可直连的地址，或向部署方申请服务 token。

### 选项

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `url` | — | JupyterLab 地址。`/lab`、`/tree`、结尾斜杠和 `?token=...` 都能识别。 |
| `name` | — | 面板里显示的名称，用来代替地址。 |
| `token` / `password` / `username` | — | 凭据；`token` 优先。 |
| `cookie` | — | SSO/访问代理用的 Cookie 头。 |
| `servers` | — | 额外连接：`{url, name?, token?, password?, cookie?, kernelName?, workingDirectory?}`。 |
| `kernelName` | `python3` | 新内核使用的 kernelspec。 |
| `workingDirectory` | 按会话分配 | 指定默认项目目录（相对 Jupyter 根目录）。配置后多个会话可共用该目录。 |
| `requestTimeoutMs` | `20000` | 一次 REST 调用的时间预算。 |
| `executeTimeoutMs` | `180000` | 一次执行的时间预算，超时则中断内核。 |
| `autoStartKernel` | `true` | 首次执行时自动启动内核。 |
| `maxOutputChars` | `20000` | 每次执行保留的流式输出字符数。 |
| `artifactDirectory` | `$DSH_HOME/jupyterlab/artifacts` | 图片/PDF 输出的写入位置。 |

## 你能得到什么

模型有五个工具：

| 工具 | 作用 |
| --- | --- |
| `jupyter_connect` | 添加一条连接并验证凭据；已连接的服务器保持连接。 |
| `jupyter_status` | 已连接的服务器、它们的内核，以及这段对话正在用哪个内核。 |
| `jupyter_execute` | 在面板当前页的内核里运行代码；返回输出、错误和已保存的图片/PDF 路径。运行会显示为一格 `模型` 单元格。 |
| `jupyter_notebook` | 读取、新增、修改、删除或运行面板 Notebook 里的一格；修改会留下可复核的 diff。 |
| `jupyter_kernel` | 列出、启动、重启、中断、关闭内核，或 attach 到已有内核。 |

### Jupyter 管理

从左栏打开「Jupyter管理」，选择服务器后可按项目、对话、Notebook、文件路径或内核搜索。列表每 5 秒刷新一次。任务名下显示「DSH 项目 / 对话」，点击可返回原对话。没有项目的任务显示「未分组」，缺少标题时显示会话短 ID。

点击 Notebook 名称或眼睛图标可只读预览代码、Markdown、表格、图片和错误。运行期间预览自动更新，可定位到运行格。支持放大、分页和 Esc 关闭。在「详细信息」中可复制项目和远程路径，点击「打开 Notebook」进入对应对话的编辑面板。

预览展示 DSH 当前内容或本地镜像，不含未保存的草稿。长内容会截断。预览不会启动内核、执行代码或切换对话。已同步的文件可点预览中的刷新按钮核对远程版本，若有变化会提示，保留 DSH 副本。

- **Notebook 任务**显示本机 DSH 各会话中尚未关闭的 Notebook。「运行 Notebook」会切换到目标页，按顺序执行已保存的非空代码格，出错即停。未保存草稿不会参与运行。「停止运行」会停止后续单元格并中断共享内核。
- **服务器内核**显示服务器上可见的全部内核，包括 JupyterLab 等其他客户端的内核。可以启动独立内核，也可以中断、重启或关闭指定内核。重启和关闭会清空内存变量，操作前请检查共享该内核的其他 Notebook。

### 远程终端

点击 Notebook 左下角的 **终端**（`>_`）按钮，在单元格下方展开终端。它使用当前页绑定的服务器。
如果服务器上没有终端，展开时会自动新建并连接一个。已有终端时，展开会直接激活第一个终端。点击其他标签可以切换，点击 **＋** 新建。拖动分隔条可调节高度。
点击向下箭头（隐藏）或再次点击 `>_` 可以收起终端，连接保持，输出继续更新。

连接同一个终端的人共享输入和输出。
服务器需要启用 Jupyter 终端并允许 WebSocket 连接。Shell 运行在 Jupyter Server 所在环境，
可能与内核所在环境或项目目录不同。

切换标签、关闭 Notebook 或刷新页面都会保留远程 Shell，直到它退出或被服务器回收。
点击标签即可重连，历史输出可能不完整。点击标签右侧的 **×** 会直接结束该远程终端，不再弹窗确认，所有连接到该终端的人都会断开。
插件不会将终端输入或输出发送给模型。

### Notebook 面板

DSH 启动时默认收起 Notebook。点击输入框旁的「Notebook」即可手动打开。

- **单元格**——新增、删除、在下方插入、上下移动、清空输出；代码与 markdown；按内核自己的语言上色。
- **编辑**——`Shift+Enter` 运行并退出，`Ctrl/Cmd+Enter` 原地运行，`Ctrl/Cmd+S` 保存，
  `Tab`/`Shift+Tab` 缩进，`Esc` 退出；输入法组字期间按键交给输入法。
- **运行**——`运行` 立即返回，输出边产生边显示。`全部运行` 按顺序执行代码格，按钮变成 `停止`。
- **输出**——图片、`text/html`（净化后渲染）、markdown、纯文本；长输出默认折叠。
- **模型改动**——被改写的格子显示 `有改动` 与逐行 diff；`保留` 接受，`撤销` 恢复你的版本。
- **Notebook 管理**——每个会话最多同时打开 12 个 Notebook。点「+ 新建」旁的「⋯」可重命名、关闭或删除当前页。
  已关闭的 Notebook 可以从下拉列表重新打开。关闭或删除最后一页会新开一个空白页。
  确认删除后，面板副本和草稿无法恢复，远端文件和内核不受影响。
- **多台服务器**——用服务器选择器切换当前页的服务器。编辑连接时，如果验证失败，原连接与内核绑定会保留。
- **草稿**——按 Esc 离开编辑或刷新页面会保留草稿。「全部运行」会先保存当前页的所有草稿，再依次执行非空代码格。「已修改 · 未运行」说明当前源码与上次执行的版本不同。
- **导入和导出**——工具栏右侧的向上箭头导入 `.ipynb` 文件，向下箭头导出当前 Notebook。
- **运行状态**——底部显示内核状态和单元格数量。面板宽度足够时，每格显示上次执行耗时。
- **实时**——模型跑出来的内容显示为 `模型` 格子；点击底部「上下文同步」或「待同步」可查看下一步将发送的正文，逐条移除或清空。移除不会撤销执行，也无法收回已经发出的内容。
- **同步模式**——每个会话单独保存。默认「智能」会附上改动、运行代码和输出摘录。「精简」只发送执行状态和错误，报错可能包含源码或数据。「关闭」停止自动发送面板活动，模型仍可调用 Notebook 工具。切换模式会清空队列。
- **同步范围**——只记录在 DSH 插件面板里的操作。队列保留最多 8 条，正文最多 6000 字符，重复运行同一格会合并。待发送记录在宿主重启后清空。

## 远程项目

连接后，点击面板底部的文件夹可查看保存状态、指定项目目录、立即保存或输入 `.ipynb` 路径打开副本。所有路径从 Jupyter 文件浏览器根目录算起，例如 `DSH/projects/分析`。同一会话在同一台服务器上的所有页面共享项目和内核。

- 首次保存或运行时创建 `DSH/projects/session-<编号>/`。代码可直接使用 `data/raw/`、`data/processed/`、`outputs/figures/`、`outputs/reports/`、`scripts/` 和 `tmp/`。
- Python 内核首次执行或更换项目后会验证并切换工作目录。其他内核仅在新启动时传入目录。服务器需开放可写的 Contents API，内核需能访问同一文件系统。
- 提交编辑或运行结束后，面板自动将整页代码和输出存到项目的 `notebooks/`。草稿仅保留在本地。旧页面首次修改前可点「立即保存」。上下文同步开关只控制交给模型的通知。
- 如需在 JupyterLab 中打开，请查看文件夹面板中的完整相对路径。在 JupyterLab 编辑后，DSH 保存前会检查远端修改时间。遇到冲突请「另存副本」，避免在两端同时保存。打开外部文件会创建新页面，原件保留。
- 保存失败时本机仍保留镜像，连接恢复后点击「立即保存」重试。重命名或删除面板页不会改动已保存的远程文件。

## 已知限制

- **面板是 Notebook，不是 JupyterLab。** 没有补全、变量检查器或调试器。
- **输出支持是子集。** `application/json`、LaTeX 和任意 MIME 类型只显示占位；HTML 会被净化，
  依赖自身脚本的交互控件只渲染静态部分。
- **远端服务器必须能被 Harness 所在机器直接访问。** 没有 SSH 隧道或端口转发：只监听另一台机器
  `127.0.0.1` 的 Jupyter 没法通过它的名字连上。
- **`.ipynb` 导入导出是有损的。** 每一处丢弃都会报告。
- **凭据是明文文件**（`servers.json`，权限 `0600`），没有钥匙串集成。
- **面板提示在下一步才到达**——它是下一个请求的上下文，不是聊天消息。
- 对话结束时内核仍留着；用 `jupyter_kernel` 关掉。

## 另一个方向：JupyterLab 扩展

本仓库里还有一份 **JupyterLab 4 扩展**，在 [`jupyterlab/`](jupyterlab/README.zh-CN.md)。方向正好
相反：不是把 Jupyter 接进 DeepSeek Harness，而是把 DeepSeek 助手放进 JupyterLab 的右侧边栏。它
通过 JupyterLab 自己的 cell model 读取、插入、修改并运行**你正在看的那个 Notebook**，原生编辑完全
不受影响——双击编辑、`Esc` 退出、`Shift+Enter` 运行。对话、附件、模型/推理等级选择与用量按 Notebook
保存，刷新页面后仍在。DeepSeek API key 只留在 Jupyter 服务器侧，浏览器拿不到。

最短安装（在 `jupyterlab/` 里；需要 Python ≥ 3.10、JupyterLab 4.5+，构建时还要 Node.js）：

```bash
cd jupyterlab
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install "jupyterlab>=4.5" -e .
npm install && npm run build:prod
dsh-jupyterlab-setup
```

然后设置 `DEEPSEEK_API_KEY`、启动 JupyterLab，从 Notebook 工具栏或右侧栏打开 **DeepSeek**。预编译
wheel 的安装方式、配置项与限制见 [`jupyterlab/README.zh-CN.md`](jupyterlab/README.zh-CN.md)。

两件产品互不依赖：根目录插件不需要这个扩展，扩展也不需要根目录插件，装一个不会带上另一个。扩展的
架构与约束见 [`jupyterlab/docs/ARCHITECTURE.md`](jupyterlab/docs/ARCHITECTURE.md) 和
[`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md)。

## 给开发者

设计说明、仓库结构、开发约束和验证命令都在 [`AGENTS.md`](AGENTS.md) 和
[`docs/design.md`](docs/design.md)。README 有意只面向用户。
