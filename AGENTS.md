# AGENTS.md

给在这个仓库里动手的 agent（和人）的工作约定。**`README.md` 只面向用户**：安装、配置、
怎么用、有什么限制。设计理由、开发环境、验证命令都留在这里和 `docs/`——README 里不放这些，
也不放某个人的机器路径。这里只说"改之前要知道什么"。

## 第一件事：先读设计稿，把它当索引

**改任何代码之前，先读 `docs/design.md`。**

它不是教程，是地图：第 0 节把"想改什么"映射到章节，章节里给的是**文件和符号**。顺序固定：

1. 在 `docs/design.md` 的索引表里定位要改的东西。表里没有，说明地图缺了一条——先补表，再改代码。
2. 打开被点名的文件，读**文件顶部的注释**。每个 `lib/*.js` 开头都写了"为什么是这样"。
3. 读对应的测试（`test/*.mjs`）。测试写的是行为契约，不是实现细节。
4. 改完跑套件；**结构变了**（新模块、新路由、新符号、新常量）就回来更新索引。

不要跳过这一步直接 grep：这个仓库里几乎每个"看起来绕"的写法都是被一个具体故障逼出来的
（5 秒 DNS 解析、`Host` 校验 403、刷新页面即中断、SSE 订阅泄漏、路由只认精确路径）。
不知道原因就会把它们改回去。

设计稿与代码不一致时，**以代码为准**，然后修设计稿。

`jupyterlab/` 是另一个包：改它之前读 [`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md) 的文档索引，
不要拿本文的 `lib/*.js` 地图去找它。

## 文档分工

| 文件 | 面向谁 | 什么时候改 |
| --- | --- | --- |
| `README.md` | 用户 | 安装、配置、能力、限制变了；**不写**设计理由、开发环境与验证命令 |
| `docs/design.md` | 改代码的人 | **结构**变了：模块、路由、符号、预算常量、事件类型 |
| `docs/performance-review.md` | 判断性能的人 | 有新的测量或决策；只追加，不改写历史结论 |
| `docs/dsh-client-plugin-contract.md` | 查宿主契约的人 | 从发布包摘录的参考资料，不随本仓库演进 |
| `jupyterlab/README.md` / `jupyterlab/README.zh-CN.md` | JupyterLab 扩展的用户 | 扩展的安装、配置、能力、限制变了；双语同步 |
| `jupyterlab/docs/*.md` | 改 JupyterLab 扩展的人 | 扩展的架构、组件、设计、测试；索引见 `jupyterlab/AGENTS.md` |
| `jupyterlab/AGENTS.md` | 改 JupyterLab 扩展的 agent | 扩展的约束总览与验收入口 |
| `AGENTS.md` | 本文件 | 工作方式变了才改 |

## 仓库形态

一个仓库，两个方向，两个**互不依赖**的包：根目录是 DSH 插件（纯 JS，无构建），`jupyterlab/` 是
JupyterLab 扩展（TypeScript + React 前端 + Python Server extension，自带 npm/pip 构建与 Playwright
E2E）。装一个不会带上另一个，改一个也不需要构建另一个。

`jupyterlab/` 有自己的包清单、构建与测试命令，约束见 [`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md)；
本文件下面的「不能破的约束」和离线五套只针对根目录插件，**不要套到 `jupyterlab/` 上**。

根目录插件的文件：

```
lib/index.js     Cordis 插件：Config、系统提示、五个工具
lib/runtime.js   连接与会话内核状态：绑定、重连、落盘、DNS 预热
lib/server.js    Jupyter REST 客户端：URL 归一化、token/密码、XSRF、cookie
lib/transport.js 出站 HTTP（node:http + keep-alive + 自定义 lookup）
lib/dns-cache.js 进程级解析缓存
lib/websocket.js 最小 RFC 6455 客户端（内核通道）
lib/kernel.js    内核消息协议、输出归一化、产物落盘
lib/notebook.js  面板模型：单元格、增量渲染、后台运行、镜像、模型侧读写
lib/ipynb.js     .ipynb 的读写（纯函数，无 I/O：调用方注入 image 回调）
lib/activity.js  面板活动 → 模型的上下文：缓冲、note 文案、agent/pre-step 交付
lib/assets.js    内容寻址图片仓库
lib/routes.js    四条同源路由 + SSE
lib/terminal.js  终端会话与同源资源
lib/terminal-ui.mjs  按需加载的 Notebook 终端子面板（lib/vendor 下附 xterm.js 及许可证）
lib/client.js    浏览器半边（工厂字符串，无构建、无 JSX）
```

根目录插件内部又分两半，**生效方式不同**：宿主半边（`index/runtime/server/transport/dns-cache/
websocket/kernel/notebook/ipynb/assets/routes`）改完要**重启 DeepSeek Harness**；浏览器半边
（`client.js`）刷新页面即可。先确认自己在改哪一半，否则会以为改动没生效。

## 不能破的约束（根目录插件）

下面 13 条只针对根目录的 DSH 插件；`jupyterlab/` 的约束在
[`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md)，两套不要混用。

1. **不引入依赖，不引入构建步骤。** 终端随包分发 xterm.js 与 FitAddon，升级保留许可证，见 `docs/terminal.md`。客户端只硬依赖 `require('react')`，没有 JSX、npm 包或 bundler。
   **优先复用 DSH 自带插件和组件。** 新增或修改界面前，先查宿主插件提供的插槽、Factory 和现有适配器。
   能满足需求时优先用插槽，其次通过 `control`、`textInput` 等适配器复用宿主组件。
   宿主缺少对应能力，或无法保留键盘、焦点、可访问性或安全约束时，保留专用实现并说明原因。
   允许集中可选加载 `@deepseek-ai/dsh-client-ui-primitives/client`，逐项保留回退，
   覆盖宿主组件可用和缺失两条路径。HTML 清洗、编辑器和输出预算仍由插件负责。
2. **访问 Jupyter 只能走 `lib/transport.js` 和 `lib/websocket.js`。** 换成 `fetch` 或内置
   `WebSocket` 会同时丢掉 DNS 缓存和正确的 `Host`：前者让每次请求多 5 秒，后者换来 403。
3. **面板路由只能注册精确路径。** `connection.fetch` 是精确匹配表，参数必须走 query；
   想加 `/asset/<name>` 这种子路径会 404。
4. **面板命令不带 `request.signal`。** 带着它，刷新页面等于取消命令，`runCell` 甚至会一路
   中断内核。执行归笔记本所有，不归请求所有。
5. **一次执行一个队列。** iopub 消息没有 request id，所有执行必须经过
   `KernelConnection.#queue`，不要另开并发路径。
6. **大 payload 不进笔记本 JSON。** 图片走 `AssetStore` 换 URL；视图是每次点击都要重发的。
7. **面板活动只走 `agent/pre-step` 的 notice。** 不要直接往会话 `append` 一条 user/message：
   一条 note 不该凭空开出一轮对话，交付时机归 agent 决定；来源必须是**生产者自己的** kind
   （本插件是 `kind:'jupyterlab'`），**不能是 `'plugin'`**——会话格式 v4 会拒绝这个已退役的包装
   （"format v4 message requires a producer-owned source kind"），也不能伪装成用户输入。模型自己经 `jupyter_notebook` 做的增删改必须传 `{ note: false }`，
   否则下一轮会把模型的动作描述成用户做的。
8. **新格子只能靠 `insert` 事件出现。** `cell` 事件只更新已存在的格子——一个被删掉的格子不该
   被收尾事件重新加回来。`insert` 要带 `index`，客户端才能把它放在正确的位置。
9. **测试服务器不要 `disable_check_xsrf`。** 它会把真实的 XSRF 缺陷藏起来——第一轮就是这么
   漏掉 `X-XSRFToken` 的。
10. **有意不做的事**（别"顺手"补上，先看 `docs/design.md` §10）：`.ipynb` 的无损往返
    （现在是有损的，每一处丢失都要报 warning）、LaTeX/JSON 输出、虚拟滚动、`jupyter_execute`
    流式、Agent 格子的自动折叠。
11. **高亮的语言来自内核，不来自笔记本。** `languageFor` 只认 Python/R/Julia，其余一律
    `plain`（纯文本、不产生 span）。给未知内核套 Python 关键词比不上色更糟：错的语法会被当成
    对的学。同理，编辑器的键位改动要保住 `Tab` 的 `preventDefault` 与 IME 的 `isComposing` 早退。
12. **模型改写单元格必须带 `origin: 'agent'`。** 宿主靠它把旧源码留在 `previousSource`，面板才有
    diff 与撤销；丢掉这个字段，`jupyter_notebook update` 就变成悄悄换掉用户代码。客户端也不能把
    撤销拼成"再发一次 `updateCell`"——那是又一次模型改写，`revertCell` 才是撤销。
13. **命令都作用于当前那一页。** 一个会话是一个书桌（`#desk`）而不是一本笔记本：`#notebook()`
    返回 `active` 那一页，`#peek()` 给只读路径用且不创建会话。换页/新开必须发 `notebook` 事件
    （客户端要重读整份视图，补丁表达不了"换了文档"），并且 `stopRunAll`——看不见的停止按钮等于
    没有停止按钮。镜像里 `active` 必须和文档一起原子写；旧的平铺镜像要能读成 `main`。

## 验证

五条**离线**套件：不连网、不需要 Jupyter。

```bash
node test/transport.mjs   # 传输层，自带 peer
node test/ipynb.mjs       # .ipynb 往返与丢失项（纯函数）
node test/notebook.mjs    # 面板模型与四条路由
node test/activity.mjs    # 面板活动 → 模型上下文（note 文案、交付守卫）
node test/client.mjs      # 浏览器半边（假 React 装载，不跑真实 DOM）

npm run test:offline      # 上面五条一起跑
```

两条**需要真服务器**。起一台一次性的，但**不要**加 `disable_check_xsrf`：它会掩盖真实的认证
缺陷（第一轮就是这么漏掉 `X-XSRFToken` 的）。

```bash
# token 认证
jupyter server --no-browser --port=9003 \
  --IdentityProvider.token=dsh-test-token --ServerApp.root_dir=/tmp/jupyter-test

# 密码认证：trait 是 IdentityProvider.hashed_password；
# 裸的 `password` 选项会被静默忽略，看起来和「密码错了」一模一样。
python -c "from jupyter_server.auth import passwd; print(passwd('dsh-test-password'))"
jupyter server --no-browser --port=9004 \
  --IdentityProvider.hashed_password='<上一步打印的 hash>' --ServerApp.root_dir=/tmp/jupyter-test
```

然后按认证方式跑（终端改动还要在启用终端的临时 POSIX 服务器上用同样的环境变量运行 `node test/terminal.mjs`）：

```bash
JUPYTER_TEST_URL=http://127.0.0.1:9003/lab JUPYTER_TEST_TOKEN=dsh-test-token node test/e2e.mjs
JUPYTER_TEST_URL=http://127.0.0.1:9004/lab JUPYTER_TEST_PASSWORD=dsh-test-password node test/e2e.mjs
JUPYTER_TEST_URL=... node test/register.mjs   # 还要先链接 node_modules，见下
```

`test/register.mjs` 依赖 `node_modules` 指向 DSH 的包（开发用软链，不进包清单，也不属于安装后的
插件）：

```bash
ln -s <extracted-dsh-packages>/node_modules node_modules
```

`npm test` 跑全部七套（`scripts/test-all.mjs`）：五条离线套件总会跑，`e2e` 与 `register` 只在
`JUPYTER_TEST_URL` 存在时加入。只改渲染或面板行为时，离线五套够了；动了协议、认证、路由注册、
生命周期，必须跑 `e2e`（密码认证路径也要跑，它覆盖登录表单、XSRF 与 cookie）。

### `jupyterlab/`（JupyterLab 扩展）

另一个包、另一套工具链：上面这些命令**不覆盖它**。改动 `jupyterlab/` 后按下面这些入口验证——
前置环境（独立 `.venv`、labextension 构建）与验收底线见
[`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md)，这里不重复：

```bash
cd jupyterlab

npx tsc --noEmit             # 类型检查
npm run build:prod           # tsc + jupyter labextension build
pytest -q                    # Python Server extension
python tests/e2e/run_e2e.py  # Playwright E2E：真 JupyterLab + mock DeepSeek
```

只改文档不需要跑 E2E；任何代码改动至少 `tsc --noEmit` + `pytest -q`，动了 UI、工具、焦点、
附件或打包再加 `tests/e2e/run_e2e.py`。

## 开发环境与本机便利（都不是产品功能）

- **根目录插件两半的生效方式**见上文「仓库形态」：宿主半边重启、浏览器半边刷新。
- **`.local` 名字每个进程要付一次慢解析。** macOS 上 mDNS 解析 `*.local` 约 5 秒；插件在挂载时
  预热并缓存。想连这一次也省掉，可以用 `/etc/hosts` 别名：
  `sudo scripts/alias-host.sh jupyterbox 10.0.0.10`（幂等、改前备份），然后把地址写成
  `http://jupyterbox:9002/lab`。脚本是给 macOS 开发机的便利工具，不属于包本身。
- **测试用的 home 目录。** `test/e2e.mjs` 与 `test/register.mjs` 会把 `DSH_HOME` 指向临时目录，
  不会碰你正在用的 `~/.dsh`；写测试时保持这一点。

## 提交

沿用现有风格：`type(scope): 一句话`（`feat` / `fix` / `perf` / `docs` / `test` / `chore`），
正文说明**为什么**以及怎么验证的。一次提交一件事，文档改动可以单独一次。
