# DSH 远程终端

## 入口与会话

`lib/client.js` 的 Notebook 底部状态栏切换 `TerminalPane`，只使用当前页绑定的服务器。
首次展开时加载 `lib/terminal-ui.mjs`。子面板位于单元格列表与状态栏之间，默认高度为 42%，
可拖动分隔条或用上下方向键调整。隐藏仅切换 hidden，保持 DOM、滚动缓冲和订阅；
ResizeObserver 跳过隐藏时的零尺寸。切换服务器或会话、卸载面板时释放本地连接。
展开且没有活动连接时才检查是否需要自动新建。只有 list 成功并返回空列表时才自动创建并连接，刷新和结束终端不触发创建。
展开时激活列表首项，若首项已连接则仅恢复焦点。标签来自服务器列表。切换时重新挂接，之前的屏幕和滚动历史不缓存在插件中。
Jupyter 可能重放最近一段输出。服务器自己决定工作目录、Shell 以及空闲回收行为。

## 数据路径

- `lib/routes.js` 在 connection 的认证边界内注册精确路径 `/api/jupyterlab/terminal`，
  使用 buffered 请求体。GET 只允许 `file` 白名单中的四个静态文件。POST 只接受 JSON，
  每次都显式核对注册表 server key。宿主不接收任意上游 URL。
- `lib/terminal.js` 的 `TerminalSessions` 由 `JupyterRuntime` 持有。
  list、create 和 terminate 通过 `runtime.client(server).json` 调用
  [Jupyter REST API](https://jupyter-server.readthedocs.io/en/latest/developers/rest-api.html)
  的 GET、POST `/api/terminals` 及 DELETE `/api/terminals/{name}`。
  attach 先用列表核对名称并建立登录态，再以 `wsTarget('/terminals/websocket/' + name)`
  和 `KernelSocket` 握手。凭据、握手 URL 和上游错误正文均不传给浏览器。
- attach 的 POST 响应直接承载 SSE。浏览器用 fetch 读取，不自动重试输入或新建。
  setup 后向该流发送随机 UUID。后续 input、resize、terminate 必须同时匹配 UUID、server
  和原客户端实例。终端名称只在 attach 时选择，结束操作只能作用于当前连接。
  这不是独占锁，同一个 Jupyter 账号的其他客户端仍可连接相同 Shell。
- 终端使用 `stdin`、`set_size`、`stdout`、`disconnect` 帧，与内核执行队列无关。
  输入串行提交，待发送文本上限 65536 个 UTF-16 码元。握手等待 setup 最多 20 秒，
  每 20 秒发心跳，WebSocket 单帧与 SSE 待取队列各以 1 MiB 为限。积压时断开，
  不跳过部分控制序列继续显示。输出只交给 xterm，不写 HTML、镜像或活动通知。
- 只有 attach 流的生命周期跟随请求。取消订阅、凭据变更、移除服务器、路由卸载或宿主退出
  都释放本地连接，不执行 DELETE。终端由服务器持有，点击标签的 × 直接发送结束命令。关闭后台标签时，`closeTab` 通过 `frames` 临时取得该终端的连接 ID，不切换可见终端。关闭当前标签后优先激活右邻，其次左邻。

## 资源与验证

`lib/vendor` 原样收录 npm 发布包 `@xterm/xterm@6.0.0` 的 `lib/xterm.mjs`、`css/xterm.css`
和 `@xterm/addon-fit@0.11.0` 的 `lib/addon-fit.mjs`。两个 LICENSE 分别保留为
`xterm.LICENSE`、`addon-fit.LICENSE`。升级时同步替换发布文件及许可证，保持本地加载、无构建。

在一次性 POSIX Jupyter Server 上保留 XSRF 校验，设置 JUPYTER_TEST_URL 和
JUPYTER_TEST_TOKEN 或 JUPYTER_TEST_PASSWORD，执行 `node test/terminal.mjs`。
测试通过注册的路由创建独立终端、验证输入与重连、拒绝旧连接的删除请求，最后结束终端。
此测试独立于常规 E2E，未启用终端的部署仍可运行笔记本套件。
浏览器回归覆盖多标签、Ctrl+C、刷新重连、调整窗口后检查 `stty size` 和关闭前后台标签。

## Agent 工具

`terminalTool` 按显式地址、当前页、默认服务器的顺序选连接。`TerminalSessions.agent`
用 DSH 会话、服务器键和终端名定位 `AgentTerminal`，只接管 POST 新建的 Shell。
面板可独立挂接。连接失效或卸载时释放 socket，不按可能复用的名称自动重连。
只有显式 close 才 DELETE。每个 Shell 同时只允许一个待完成命令。

`quoteCommand` 限制原文 3000 字节、引用后 3800 字节，拒绝制表和终端控制输入。
POSIX Shell 的 eval 保留目录和变量。随机分隔符通过 printf 生成，避免回显或历史重放
被当作结果。只保留最近一次命令末尾 32000 个 UTF-16 码元。命令运行期间的共享输出
也会进入工具结果。exec 默认等 10 秒，read 默认立即返回，waitMs 上限 30 秒。
取消等待不重发命令。Ctrl+C 可能跳过结束标记，此时只报告 interrupt_sent，保留忙状态。

在临时 POSIX 服务器上运行 `test/terminal.mjs`，再加 `JUPYTER_TEST_TERMINAL=1`
运行 `test/register.mjs` 验证真实 DSH 注册表中的命令与结果。
