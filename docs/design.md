# 设计稿 · dsh-jupyterlab

> **这份文件是索引，不是教程。**
>
> 改代码之前先读它：第 0 节按"想改什么"定位到章节，章节里给的是**文件和符号**，不是行号
> （行号会过期，符号不会）。定位到文件后，先读该文件顶部的头注释——每个 `lib/*.js` 的开头都
> 写了"为什么是这样"，那是这份索引的一级条目。最后看同名测试：测试写的就是行为契约。

面向用户的用法（怎么装、怎么连、有哪些工具）在 `README.md`，不在这里重复。

> **边界：本文只描述仓库根目录的 DSH 插件**（`lib/*.js`、`test/*.mjs`）。`jupyterlab/` 里的
> JupyterLab 扩展是另一个独立包：它的设计见
> [`jupyterlab/docs/ARCHITECTURE.md`](../jupyterlab/docs/ARCHITECTURE.md)、
> [`COMPONENTS.md`](../jupyterlab/docs/COMPONENTS.md)、
> [`TESTING.md`](../jupyterlab/docs/TESTING.md)，约束见
> [`jupyterlab/AGENTS.md`](../jupyterlab/AGENTS.md)。两半互不依赖：本文的模块、符号、测试与路由
> 都不涉及 `jupyterlab/`，那边的构建产物也不会出现在根目录的验证里。

---

## 0. 索引：想改什么 → 从哪里开始

| 想改的东西 | 先读 | 主要文件 / 符号 | 对应测试 |
| --- | --- | --- | --- |
| 上游恢复计划和错误诊断 | §4.8 | `lib/client.js`：`recoveryPlan` `Recovery` `RunPlan`；`lib/notebook.js`：`#referenceCell`；`lib/activity.js`：`referenceNote` | `test/client.mjs` `test/activity.mjs` |
| 分轮审阅、源码检查点与实验 | §4.8 | `lib/journal.js`：`recordChange` `journalCommand`；`lib/notebook.js`：`startTurn` `journal`；`lib/client.js`：`NotebookTools` `Journal` `Experiments`；`lib/routes.js` | `test/notebook.mjs` `test/client.mjs` |
| DataFrame 操作、代码生成及质量基线 | §4.8 | `lib/client.js`：`Recipe` `recipeCode` `ProfileComparison` | `test/client.mjs` |
| 资源监测和静态报告 | §4.8 | `lib/variables.js`：`bindingQuery` `scalarQuery` `readScalars`；`lib/resources.js`：`resourceQuery` `readResources`；`lib/runtime.js`：`variables`；`lib/routes.js`；`lib/client.js`：`Resources` `Report` `reportText` | `test/e2e.mjs` `test/client.mjs` |
| DataFrame 数据质量、分布、异常值与列相关性 | §2.1 §4.2 §4.6 | `lib/profile.js`：`profileQuery` `readProfile` `validProfile` `validColumn` `PROFILE` `MAX_ROWS` `MAX_COLUMNS` `MAX_TEXT_CHARS` `MAX_PROFILE_CHARS`；`lib/runtime.js`：`JupyterRuntime.variables`；`lib/routes.js`：`inspectVariables`；`lib/client.js`：`VariableBrowser` `DataGrid` `DataProfile` `profileColumn` `profileBins` `profileValue` `profileCorrelations` | `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 按依赖重跑、范围运行、遇错停止、批次进度与跳过待运行格 | §2.2 §3.2 §4.1 §4.6 | `lib/client.js`：`DependencyPanel` `showPlan` `RunPlan` `runBatch` `RunQueue` `applyEvent` `poll`；`lib/notebook.js`：`Notebooks.command` `runPlan` `runAll` `#beginCodeRun` `batchState` `skipRunCell` `stopRunAll`；`lib/routes.js`：`registerNotebookRoutes` | `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 单独取消尚在内核队列等待的面板执行 | §2.2 §4.1 §4.6 | `lib/kernel.js`：`KernelConnection.execute`；`lib/runtime.js`：`JupyterRuntime.execute`；`lib/notebook.js`：`manualRuns` `cellView` `#startRun` `#phaseInto` `cancelQueued` `#settle` `#rememberRun`；`lib/activity.js`：`runEndNote`；`lib/client.js`：`Cell` `onCancelQueued` `RunQueue` `outcomeLabel` `noteLabel` | `test/transport.mjs` `test/notebook.mjs` `test/activity.mjs` `test/client.mjs` `test/e2e.mjs` |
| 远程项目文件浏览、预览、上传下载、插入读取代码 | §3.3 §4.1 §4.2 §4.6 | `lib/projects.js`：`RemoteProjects.files` `#upload` `visibleSegment` `fileBytes` `directoryEntries` `MAX_FILE_BYTES` `MAX_PREVIEW_BYTES` `MAX_ENTRIES`；`lib/notebook.js`：`projectFiles` `#checkProject`；`lib/routes.js`：`registerNotebookRoutes`；`lib/client.js`：`ProjectFiles` `projectReadCode` `downloadProjectFile` `PROJECT_FILE_BYTES` | `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 项目共享、旧会话合并、本地文件与远程副本 | §3.2 §3.3 | `lib/index.js`：`environmentDirectory`；`lib/workspace.js`：`workspaceKey` `localFile` `writeNotebook` `listFolders`；`Notebooks.projectKey` `#key` `#root` `#desk` `#broadcast` `#flushKey` `#saveLocal` `folders` `catalog`；`JupyterRuntime.isSharedPath`；`RemoteProjects.copyRoot` | `test/notebook.mjs` `test/e2e.mjs` `test/register.mjs` |
| 新建弹窗、目录导航与 Agent 自主命名 | §2.1 §4.6 | `lib/client.js`：`createDialog` `textInput` `control` `browse` `createFile`；`lib/index.js`：`PROMPT_TEXT` `notebookTool` | `test/client.mjs` `test/register.mjs` |
| 组件激活、工具可见性、当前单元格 | §2.1 §2.3 §4.6 | `lib/activity.js`：`PanelPresence` `LEASE_MS` `panelNotice` `registerContextInjection`；`Notebooks.focusedCell`；`lib/index.js`：`managementTools`；`lib/routes.js`：`presence`；`lib/client.js`：`usePresence` `focusCell` `draftBase` `resolveDraft` `Notebook` `Cell` | `test/activity.mjs` `test/client.mjs` `test/register.mjs` |
| DSH 组件、Factory 插槽及旧版回退 | §4.4 §4.6 | `lib/client.js`：`ui` `UIBoundary` `optionalUI` `factorySlot` `control` `pill` `tag` `textInput` `checkbox` `useNativeDialog` `panelDialog` `tabSet` `profileTabs` `fileIcon` `pathLabel` `failureNotice` `HOST_ICONS` `stateDot` `confirmation` `successToast` `writeClipboard` `OutputImage` `codeLabels` `codeView` `diffView` `HOST_DIFF_CHARS` `VariableDetail` | `test/client.mjs` |
| 表格分页、排序、筛选与传输限制 | §2.1 §4.2 §4.6 | `lib/table.js`：`tableQuery` `readTable` `TABLE` `MAX_SCAN` `MAX_ROWS` `MAX_COLUMNS` `MAX_TABLE_CHARS`；`lib/client.js`：`DataGrid` `gridTSV` | `test/client.mjs` `test/e2e.mjs` |
| 图形化变量浏览器、DataFrame 表格 | §2.1 §4.2 §4.6 | `lib/client.js`：`VariableBrowser` `DataGrid` `Notebook` `inspectionMessage` `InspectionPane` `VariableDetail` `showInspector` `openTable`；`lib/routes.js`：`registerNotebookRoutes`；`lib/index.js`：`apply` 注入 `inspectVariables`；`lib/runtime.js`：`JupyterRuntime.variables`；`lib/variables.js`：`variableQuery` `readVariables` `INSPECT` `COMMON` `requireVariableName` `requireSearch` `probeExpression` `readProbe` | `test/client.mjs` `test/notebook.mjs` `test/e2e.mjs` |
| 当前页 Python 单元格依赖与受影响的下游 | §4.6 | `lib/client.js`：`analyzeDependencies` `dependencyStatements` `pythonNames` `DEPENDENCY_LIMITS` `DependencyPanel` `selectDependency` `Cell` `Notebook` | `test/client.mjs` |
| 区分排队和执行、显示耗时及实际结果来源 | §2.2 §4.6 | `lib/kernel.js`：`KernelConnection.execute` `#runOne` `onPhase`；`lib/runtime.js`：`JupyterRuntime.execute`；`lib/index.js`：`executeTool`；`lib/notebook.js`：`beginAgentRun` `#beginCodeRun` `#settle` `cellView` `prepareRun` `clearRun` `runningIndex` `#phaseInto`；`lib/client.js`：`Cell` `RunClock` `phaseLabel` `outcomeLabel` `runInfo` `runTime` `TaskPreview` `TaskManager` | `test/transport.mjs` `test/notebook.mjs` `test/e2e.mjs` `test/client.mjs` |
| 单元格运行历史、历史引用与恢复源码 | §2.3 §3.2 §4.1 §4.2 §4.6 | `lib/notebook.js`：`runContext` `#settle` `#referenceCell` `Notebooks.command` `runHistory` `#rememberRun` `#selectedCell`；`lib/history.js`：`snapshot` `rememberRun` `historyBytes` `historyRun` `MAX_RUNS` `MAX_RUN_CHARS` `MAX_RUN_OUTPUTS` `MAX_HISTORY_BYTES`；`lib/activity.js`：`referenceNote` `withoutImages`；`lib/routes.js`：`registerNotebookRoutes`；`lib/client.js`：`Cell` `Notebook` `RunHistory` `toggleHistory` `historyCommand` `runDate` `mergeView` `applyEvent` | `test/notebook.mjs` `test/activity.mjs` `test/client.mjs` |
| 输出图放大、固定、对比 | §4.5 §4.6 | `lib/client.js`：`Output` `Cell` `Notebook` `ChartWorkspace` `readCharts` `useCharts` `chartPin` `CHART_PREFIX` `MAX_CHARTS` `CHART_ASSET`；`lib/assets.js`：`assetUrl` | `test/client.mjs` |
| Agent 按需查看 Python 变量和对象 | §2.1 | `lib/index.js`：`notebookTool`；`lib/variables.js`：`variableQuery` `readVariables` `INSPECT` `MAX_CHARS` `MAX_COUNT`；`JupyterRuntime.variables`；`KernelConnection.busy` `#pending` `execute` | `test/register.mjs` `test/e2e.mjs` `test/transport.mjs` |
| 按 JupyterLab 文件选择已有内核、保留原工作目录 | §3.1 §4.1 §4.6 | `lib/client.js`：`kernelSelector` `loadKernels` `confirmKernel`；`Notebooks.command` `kernelChanged`；`lib/runtime.js`：`notebookPaths` `sharedKernel` `#changeBinding` `#changing` `isSharedPath` `ensureKernel`；`JupyterTasks.list`；`lib/index.js` | `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 主动引用单元格、输出与错误 | §2.3 §4.6 | `lib/client.js`：`Cell` `onReference` `REF_LABEL` `noteLabel`；`lib/notebook.js`：`#referenceCell` `runContext` `cellView`；`lib/activity.js`：`NotebookActivity.record` `forget` `referenceSource` `referenceNote` | `test/notebook.mjs` `test/activity.mjs` `test/client.mjs` |
| 面板内展开的选择列表（Notebook、服务器、同步、内核类型与认证回退） | §4.6 | `lib/client.js`：`useInlinePicker`、`pickerKeys` | `test/client.mjs` |
| Agent 远程 Shell | [终端设计](terminal.md) | `lib/index.js`: `terminalTool`；`lib/terminal.js`: `TerminalSessions.agent`；`lib/agent-terminal.js`: `AgentTerminal`、`quoteCommand`、`limit` | `test/register.mjs` `test/terminal.mjs` |
| 远程终端、交互和连接释放 | [终端设计](terminal.md) §5.2 | `lib/terminal.js`: `TerminalSessions`、`TERMINAL_ROUTE`；`lib/client.js`: `TerminalPane`；`lib/terminal-ui.mjs`: `openTerminal` `closeTab` `frames`；`JupyterServerClient.wsTarget`、`KernelSocket` | `test/client.mjs` `test/terminal.mjs` |
| 任务归属、只读预览、跳转 | §4.2 §4.6 | `lib/client.js`：`taskOwner` `useTaskStore` `TaskPreview` `previewMarkdown` `revealTask`；`lib/tasks.js`：`JupyterTasks.preview`；`lib/notebook.js`：`taskPreview` `openTask`；`lib/projects.js`：`RemoteProjects.changed` | `test/client.mjs` `test/notebook.mjs` `test/e2e.mjs` |
| 启动不弹窗、左栏任务管理与管理页图标 | §4.2 §4.6 | `lib/client.js`：`OpenButton` `guardStartup` `JupyterIcon` `TaskManager` `PANEL_ID`；`lib/routes.js`：`TASK_ROUTE`；`lib/tasks.js`：`JupyterTasks`；`lib/notebook.js`：`taskPages` `runTask`；`lib/runtime.js`：`taskBindings` `controlKernel` | `test/client.mjs` `test/notebook.mjs` `test/e2e.mjs` |
| 远程项目目录和笔记本同步 | §3.3 §4.1 | `lib/projects.js`: `RemoteProjects` `projectPath` `prepare` `enter` `save` `open`；`lib/notebook.js`: `remoteState` `setProject` `saveRemote` `openRemote` `#scheduleSave`；`lib/runtime.js`: `projects`；`lib/client.js`: `projectForm` | `test/e2e.mjs` `test/notebook.mjs` `test/client.mjs` |
| 工具的参数、返回值、提示语 | §2.1 | `lib/index.js`: `defineJupyterTool` `managementTools` `validateArguments` `connectTool` `statusTool` `executeTool` `notebookTool` `terminalTool` `kernelTool` `Notebooks.activeServer` `PROMPT_TEXT` | `test/register.mjs` |
| 模型读/改面板里的单元格 | §2.1 §4.1 | `lib/index.js`: `notebookTool`；`lib/notebook.js`: `snapshot` `runCellNow` | `test/register.mjs` `test/notebook.mjs` |
| agent 执行如何出现在面板里 | §2.4 | `lib/notebook.js`: `beginAgentRun` `#settle` | `test/notebook.mjs` |
| 模型改写单元格后的 diff | §3.2 §4.6 | `lib/notebook.js`: `previousSource` `revertCell`；`lib/client.js`: `diffRows` | `test/notebook.mjs` `test/client.mjs` |
| 连接地址、token/密码、URL 归一化 | §5.2 | `lib/index.js`: `Config`；`lib/connections.js`: `SERVER_DEFAULTS` `SERVER_STRINGS` `NUMERIC_SETTINGS` `selectSettings` `normalizeServerSettings`；`lib/server.js`: `normalizeJupyterUrl` `JupyterServerClient` | `test/e2e.mjs` `test/register.mjs` |
| 发现本机 Jupyter 服务、预填后确认添加 | §4.2 §4.6 §5.2 | `lib/discovery.js`：`runtimeDirectories` `readRecord` `records` `isRunning` `discoverLocalServers` `resolveLocalServer` `localServerAdded` `MAX_RECORD_BYTES` `DISCOVERY_TIMEOUT_MS`；`lib/tasks.js`：`JupyterTasks.discover` `command`；`lib/routes.js`：`TASK_ROUTE`；`lib/client.js`：`ServerEditor` `chooseLocal` `hasLocalToken` `connectionForm` | `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 多台服务器并存、管理页增删改、面板绑定连接 | §3.1 §4.1 §4.6 §5.2 | `lib/connections.js`: `ServerRegistry` `ServerLink` `serverKey`；`lib/runtime.js`: `addServer` `removeServer` `servers` `setDefaultServer`；`lib/notebook.js`: `connectServer` `forgetServer` `bindServer` `activeServer`；`lib/routes.js`：`TASK_ROUTE`；`lib/tasks.js`：`JupyterTasks.connections` `command`；`lib/notebook.js`：`serversChanged`；`lib/client.js`：`connectionForm` `cookieGuide` `AUTH_MODES` `postTask` `ServerEditor` `TaskManager` | `test/e2e.mjs` `test/notebook.mjs` `test/client.mjs` |
| 并发启动和重连 | §3.1 | `lib/runtime.js`: `#opening` `#openKernel` `ensureKernel` | `test/e2e.mjs` |
| 单独校验代理 Cookie | §4.6 §5.2 | `lib/client.js`：`connectionForm` `checkCookie`；`lib/tasks.js`：`JupyterTasks.command` → `checkCookie` | `test/client.mjs` `test/e2e.mjs` |
| 验证后再保存连接 | §5.2 | `lib/connections.js`: `ServerRegistry.preview`；`lib/runtime.js`: `connectServer` `#probeLink` | `test/e2e.mjs` `test/register.mjs` |
| 多页镜像合并写 | §3.2 | `lib/notebook.js`: `isHeavy` `#persist` | `test/notebook.mjs` |
| 重命名、关闭、重开、删除 | §4.1 | `lib/notebook.js`: `renameNotebook` `closeNotebook` `switchNotebook` `deleteNotebook` `openNames`；`lib/client.js`: `manager`；`lib/activity.js`: `noteFor` | `test/notebook.mjs` `test/client.mjs` `test/activity.mjs` |
| 内核绑定、重连、绑定落盘 | §3.1 | `lib/runtime.js`: `JupyterRuntime` `ensureKernel` `sessionKernel` `#binding` `#detach` `#release` `#readState` `#writeState`；键格式 `<服务器>::<会话>` | `test/e2e.mjs` |
| 执行协议（execute_request / iopub / 中断） | §2.2 | `lib/kernel.js`: `KernelConnection.execute` `#queue` `#active` `#runOne` | `test/transport.mjs` `test/e2e.mjs` |
| 出站 HTTP / DNS / WebSocket | §5.1 | `lib/transport.js` `lib/dns-cache.js` `lib/websocket.js` | `test/transport.mjs` |
| 面板命令与视图字段 | §3.2 §4.1 | `lib/notebook.js`: `Notebooks.command` `Notebooks.view` `#displayKernel` | `test/notebook.mjs` |
| `.ipynb` 导入导出 | §4.7 | `lib/ipynb.js`: `notebookToIpynb` `ipynbToCells`；`lib/routes.js`: `DOWNLOAD_ROUTE` | `test/ipynb.mjs` `test/notebook.mjs` |
| 全部运行 / 停止 | §2.2 | `lib/notebook.js`: `runAll` `stopRunAll` `isRunningAll` | `test/notebook.mjs` |
| 未保存的草稿、折叠长输出 | §4.6 | `lib/client.js`: `readDrafts` `writeDrafts` `Collapsible` | `test/client.mjs` |
| 一个项目里的多本笔记本 | §3.2 §4.1 | `lib/notebook.js`: `#desk` `newNotebook` `switchNotebook`；`lib/client.js`: `dshj-picker` `useInlinePicker` `draftsFor` | `test/notebook.mjs` `test/client.mjs` `test/activity.mjs` |
| 手动执行、同步模式、预览与移除 | §2.3 §4.1 | `lib/activity.js`: `NotebookActivity.message` `remove` `MAX_OUTLINE` `MAX_ERROR`；`lib/notebook.js`: `syncState` `contextPage` `setSyncMode` `discardNote` `sourceHash`；`lib/routes.js`: `preview` `fresh` `Notebooks.freshKernel`；`lib/client.js`: `noteLabel` `syncMode` | `test/activity.mjs` `test/notebook.mjs` `test/client.mjs` `test/e2e.mjs` |
| 草稿批量提交、未执行标记 | §2.2 §4.6 | `lib/client.js`: `runBatch`；`lib/notebook.js`: `runAll` `unexecuted` `executedHash` | `test/notebook.mjs` `test/client.mjs` |
| 面板改动如何告知模型 | §2.3 | `lib/activity.js`: `NotebookActivity` `messageForNotes` `registerContextInjection` `referenceSource` `withoutImages` | `test/activity.mjs` |
| 面板新增路由 / 改协议 | §4.2 | `lib/routes.js`: `registerNotebookRoutes` `openEventStream` | `test/notebook.mjs` |
| MIME 优先级、输出预算 | §4.3 | `lib/notebook.js`: `OutputRenderer.#bundle` `renderableOutputs` | `test/notebook.mjs` |
| 代码高亮、Markdown 解析 | §4.4 | `lib/client.js`: `tokenize` `LANGUAGES` `languageFor` `Markdown` | `test/client.mjs` |
| 编辑器键盘、焦点与无障碍 | §4.4 §4.6 | `lib/client.js`: `Cell.onKeyDown` `edit` `pendingCaret` | `test/client.mjs` |
| 图片落盘与缓存 | §4.5 | `lib/assets.js`: `AssetStore` `assetUrl` | `test/notebook.mjs` |
| 面板 UI、交互、主题 | §4.6 | `lib/client.js`: `Notebook` `Cell` `Output` `CSS` `ICONS` `icon` `actionButton` `ensureStyles` `installedStyle` | `test/client.mjs` |
| 样式/文案（中英） | §4.6 | `lib/client.js`: `en` `zh`；`locale/*.json` | `test/client.mjs` |
| 性能与载荷 | §7 | `docs/performance-review.md`，`scripts/bench-*.mjs` | 见 §9 |
| 测试调度、离线和真服务器套件 | §9 | `scripts/test-all.mjs` | `npm test` |

**符号定位的办法**（不要靠行号）：

```bash
rg -n 'class OutputRenderer|#bundle|MAX_HTML_BYTES' lib/
rg -n 'action: .runCell.|STREAM_ROUTE' lib/ test/
```

---

## 1. 形态与边界

一个 Cordis bundle，两半：

```
DSH 宿主进程（Node，有依赖）
  lib/index.js ─ tools ─> lib/runtime.js ─> lib/kernel.js ─> lib/websocket.js
                                │                  │
                     lib/connections.js           │
                     （ServerRegistry：            │
                       多台服务器的键与凭据）        │
                                └─> lib/server.js ─┴─> lib/transport.js ─> lib/dns-cache.js
  lib/routes.js （connection.fetch）─> lib/notebook.js ─> lib/assets.js
                                              ▲
                                              │ SSE / fetch
浏览器（无构建，终端按需加载）  lib/client.js ───┘
```

一个会话可以有**多台**服务器：`connections.js` 是它们的注册表，`runtime.js` 按
`<服务器>::<会话>` 绑内核，`notebook.js` 的每一页存着它跑在哪台服务器上。

三条外部约束，任何改动都不能违反：

1. **`connection.fetch` 按精确路径匹配。** 新路由只能是新的 exact path；参数只能走 query，
   不能指望 `/asset/<name>` 这种子路径（会 404）。
2. **Jupyter 校验 `Host` 头。** 出站请求必须经过 `transport.js`，内核通道必须经过
   `websocket.js`；换成 `fetch` / 内置 `WebSocket` 会同时丢掉自定义解析器和正确的 `Host`。
3. **浏览器半边没有构建步骤**，只依赖宿主 React。DSH UI 组件按能力选用（§4.6），缺失时回退。
   HTML 始终在本地清洗。终端单独加载随包分发的 xterm.js，见[终端设计](terminal.md)。

还有一条约定：**宿主半边改动要重启 DeepSeek Harness 才生效**（模块按 URL 缓存）；浏览器半边
刷新页面即可。调试时先确认自己在改哪一半。

---

## 2. 两条执行链路

同一个内核、同一个队列，但入口不同：模型走工具，人走面板。

### 2.1 模型侧：`jupyter_execute`

六个工具全局注册，不再注册全局 `systemPrompt`。插件挂载和 `agent/created` 时，`managementTools` 用该 Agent 的 `tools.restrict` 隐藏六个工具。该会话有可见的 Notebook 时解除整组限制，展示 status、execute、notebook、terminal。connect 和 kernel 各有独立限制，调用 `jupyter_status({load:"connect"})` 或 `{load:"kernel"}` 后在下一步启用。面板隐藏后整组重新隐藏。只释放本插件的限制，其他策略不变。无 Agent 作用域的注册表仍提供六个工具。

`jupyter_notebook` 新增 `list`、`switch(name)`、`create(path)`。激活时的提示和工具参数说明要求 Agent 自行补全用户没指定的目录及文件名，优先参考 `list` 中的项目路径，缺省选 `notebooks/`。名称由任务决定，重名时另选路径重试。`catalog` 同时列出已关闭的页面，切换和新建复用面板命令并传 `note:false`。本地文件用 `path`，远端副本用 `remotePath` 和 `remoteStatus`。工具通过 DSH 当前原生注册表和批调用协议验证，旧注册表沿用单次调用。

load 与 probe=false 只返回本地清单，省略 reachable。在线探测和内核查询使用同一台
当前页服务器，无页面时使用默认连接。


```
index.executeTool
  └─ server = args.server ?? notebooks.activeServer(sessionKey)?.key   // 面板当前页那台
       └─ runtime.execute(sessionKey, code, {server, signal, timeoutMs, storeHistory})
            └─ ensureKernel(sessionKey, {server})（首次启动，之后复用绑定）
                 └─ KernelConnection.execute
                      └─ summarizeOutputs(outputs) → {stdout, result, stderr, error}
                           └─ saveArtifacts → $DSH_HOME/jupyterlab/artifacts/jupyter-<stamp>-NN.<ext>
```

- **工具参数在入口校验。** `defineJupyterTool` 用同一份规格发布参数 schema，并通过
  `validateArguments` 筛出已声明且通过校验的值。`null` 表示未提供，空字符串可用于清空源码。
- **一次性返回，不流式。** 工具面对模型是"一问一答"，中途推消息只会在 transcript 里留下碎片。
- **截断在工具边界做。** `maxOutputChars`（默认 20000）按头 6 : 尾 4 中间省略，返回
  `truncated: true`。完整内容留在内核里，需要时应让模型写文件而不是加大上限。
- **取消 = 中断内核。** 工具超时（策略 300 s）或用户取消都会 `POST /interrupt`，然后返回已经
  产出的部分，`status` 记为 `timeout` / `aborted`；变量不丢。
- **产物按 MIME 落盘**：`ARTIFACT_MIME_EXTENSIONS` 里的六种（png/jpg/gif/webp/svg/pdf），
  base64 与 UTF-8 分开写。
- **每次执行都留一个单元格。** `notebooks.beginAgentRun` 在发代码前插入 `origin: 'agent'` 的格子，
  `onOutput` 把 iopub 直接推进面板（与用户点 Run 同一套补丁），结束时 `#settle` 用权威输出重算。
  没有 agent 会话的调用（`sessionKey` 落到 `shared`）不写面板。显式 `server` 与当前页绑定不同时，
  格子仍留在发起时的页面，结果来源取执行返回的 `server` 和 `kernelId`。
- **`jupyter_notebook` 是另一半。** 它读的是**面板的模型**，不是内核历史：`snapshot` 给出格号、
  id、`rev`、源码与输出摘要；`add/update/delete` 走 `command(..., { note: false })`，`run` 走
  `runCellNow`（同一个 `#beginCodeRun`，等结果而不是立即返回）。模型自己的动作**不产生用户 note**，
  否则下一轮它会读到自己刚做的事被描述成用户的编辑。

**按需检查变量。** `jupyter_notebook` 的 `variables` 操作取当前页服务器，只查询已有空闲 Python 内核。
`JupyterRuntime.variables` 先检查本地操作和服务端状态，再通过 `ensureKernel({existingOnly:true})` 复用或恢复连接。状态为 `busy`、`not_started`、`unsupported` 时不执行探查。不会创建内核、进入项目目录、插入面板格子或消耗 In 计数。

- `KernelConnection.execute({probe})` 仍走 `#queue`。探查不排在执行任务之后。以空代码、`silent:true`、`store_history:false` 和 `user_expressions.dsh` 发送固定检查脚本，只读取 shell 回复中的结果。5 秒执行超时或取消直接结束等待，不向内核发中断。
- `variableQuery` 把参数作为 JSON 数据传入。列表从 1 开始，每页默认 40、最多 100 条；指定 `name` 只查该标识符。默认列类型和形状，指定 DataFrame 带前 8 列名称与类型。仅 `preview:true` 提供受限样本，最多 5 行 × 8 列。未知类型不调用自定义 `repr`。仅识别已加载的数据包。
- `readVariables` 校验十六进制 JSON 回复，数据预算取 12000 与该连接的 `maxOutputChars` 较小值。用 `nextFrom` 翻页，超预算标记 `truncated`。

**面板变量与表格。** `inspectVariables` 复用上述内核检查和队列。`probeExpression` 把固定的 `COMMON` 和 `INSPECT`、`TABLE`、`PROFILE` 之一 放在隔离的名字空间中执行。查询参数只作为 JSON 数据传入。`readProbe` 先限制十六进制长度，再解码 JSON，分别由 `readVariables`、`readTable`、`readProfile` 校验。

- `list` 按名称或类型做字面搜索，最多 128 个字符，忽略大小写。跳过私有名、模块和常见 IPython 内置项。`detail` 必须提供单个标识符，显式请求样本。检查已有变量不会导入 pandas 或 NumPy。
- `table` 只接受 pandas DataFrame。行列位置均从 1 开始，默认 20 行 × 8 列，上限 `MAX_ROWS = 50` 行 × `MAX_COLUMNS = 16` 列。按列位置筛选、稳定排序行号，缺失值排在最后，保留重复列名和原索引。无指定筛选列时在本次列窗口内搜索。每次重新读取变量，远端修改后两次翻页之间可能有差异。
- 排序和筛选按行数乘参与列数合计估算，超过 `MAX_SCAN = 100000` 个值或扫描文本超过 8 × 1024² 字符返回 `too_large`。无排序和筛选时只取请求的窗口。长文本截取前 96 个字符，JSON 预算取 `MAX_TABLE_CHARS = 65536` 和 `maxOutputChars` 中的较小值，必要时减少行数，装不下一行则返回 `limit`。超时停止等待，内核可能仍在执行检查。

**数据质量。** `profile` 是面板专用的单次只读探查。按列位置读取未经表格筛选的 pandas DataFrame，复用可用性、内核绑定、5 秒超时和不写历史等约束。请求之间不保留 DataFrame、计算结果或临时变量。

- `profileQuery` 要求单个 Python 标识符。每页默认 10 列，最多 `MAX_COLUMNS = 12` 列，可额外指定 1 列跨页比较。超过 `MAX_ROWS = 10000` 行时按原始行位置等距抽样，包含首尾，所有列使用相同位置。扫描文本上限 `MAX_TEXT_CHARS = 8 × 1024²` 字符，超出返回 `too_large`。结果上限取 `MAX_PROFILE_CHARS = 65536` 和连接 `maxOutputChars` 较小值，超出返回 `limit`。
- `PROFILE` 避免复制用户 attrs，只索引支持的 pandas 数组。按内建标量统计缺失、去重和正负无穷，不对未知对象调用散列、比较或格式化。含未知对象的列标记 `unsupported`，不推测唯一值数量。高频值只保留前 5 项，按完整值计数后截短显示。
- 有限数值按线性插值计算四分位数，用 1.5 倍四分位距标记异常值。直方图分 10 个等宽区间，左闭右开，末段含最大值，常量只有 1 段。Pearson r 使用每对列同时有效的行，返回配对数 `n`。常量或不足两对返回 `null`。未指定基准列时比较当前页的所有数值列对，否则只比较基准列与本页其他数值列。
- `readProfile` 校验十六进制回复和预算，`validProfile` 与 `validColumn` 校验字段白名单、列号、样本量、计数、分位数、直方图和列对。列名允许重复，不能拿来当索引。

### 2.2 面板侧：`Run`

```
client onRun ─ POST {action:'runCell', id, source}
  └─ Notebooks.command → #startRun（立即返回视图）
       └─ runtime.execute({onOutput})
            └─ iopub 每条 → OutputRenderer.push → 补丁
                 └─ Notebooks.#emit → routes SSE → client applyEvent → 渲染
       └─ 结束时 renderableOutputs(execution.outputs) 重算一次
```

- **执行归笔记本所有，不归请求所有。** `POST runCell` 只负责"把代码交给内核"，几毫秒返回；
  执行在后台继续，输出走 SSE。这也是"刷新页面不再打断单元格"的根因修复。
- **增量渲染只为看，最终状态为准。** 跑完用内核给的完整输出列表重算一次，落盘与被留存的状态
  和"非流式执行"逐字节一致；增量那份允许被丢弃。
- **markdown 单元格不碰内核。** `runCell` 遇到 `kind === 'markdown'` 直接渲染，不启动内核，
  所以在没有内核的服务器上也不会失败。
- **全部运行是一串后台执行，不是一次请求。** `runAll` 先取一份 id 快照，逐格 `await`，每格之前
  重新确认笔记本还在（`reset` 会把它扔掉）。中途新增的格子不会被补进来——否则一个会追加格子的
  单元格能让序列永不结束。`stopRunAll`（`interrupt` 也会置位）只影响**下一格**：正在跑的那格
  照常收尾，中断它仍然由 `interrupt` 负责。
- **选择运行复用同一条后台序列。** 面板用独立的 `runPlan` 命令，避免旧宿主把选区当成全页。先核对页、修订号、服务器和项目目录，再校验全部选中 ID 和草稿基线。任一失败时不写入草稿。只提交选中格的编辑，按文档顺序执行。每步开始前检查该格的对象、位置和 `rev`，发现变更或服务器切换就结束批次并报告 `changed`。普通 `runAll` 保持跟随编辑、跳过已删格的行为。
- **遇错停止与跳过。** `stopOnError` 为真时，当前格返回非 `ok` 即结束序列。主动撤回本步排队请求总会结束序列。`skipRunCell` 只能从当前游标之后移除一个 ID，不向内核发送请求。
- **串行化在 `KernelConnection.#queue`。** iopub 消息里没有 request id，同一内核并发执行会串台；
  面板和工具共用这个队列，谁的先到谁先跑。`#active` 只保存当前执行，按 `parent_header.msg_id`
  排除其他请求的消息。完成、中断、发送失败和断线都经 `settle` 清理定时器和取消监听器。

**执行阶段与耗时。** 面板、工具和全部运行保留 `status: running` 锁。`prepareRun` 用 `clearRun`
清理上次输出与计时，记录提交时间 `startedAt` 和阶段 `preparing`。同格执行期间拒绝重复提交、
转为 Markdown 和清空输出。其他格可单独提交。当前页有任务时禁止全量启动和全量清空。

- `KernelConnection.execute` 入队时若前面有请求，回调 `onPhase('queued', at, cancel)`。成功发出内核请求时回调 `onPhase('executing', at)`。探查变量不发阶段回调。
- 单格执行和批次当前格的撤回函数只留在 `manualRuns` 弱映射里，`cellView` 只投影 `canCancel`。模型执行不提供撤回按钮。`cancelQueued` 仅在内核请求发出前生效，重连后发送前再检查一次。撤回立即结算调用方，原队列仍然等待前一项，不发中断。`cancelled` 记录等待时长，无运行历史、无重试，`runEndNote` 明示代码未执行。内核回复的 `aborted` 仍按原规则重试。
- `#phaseInto` 更新 `phase`、`rev` 和页版本，发带 `notebookId` 的 `cell` 事件。`waitMs` 从提交计到实际发送时间 `executingAt`，含启动、准备项目和排队。`durationMs` 从发送开始计时。若内核拒绝请求后重试，等待计到重发，运行耗时只记最后一次。
- `runningIndex` 在任务管理和预览中优先定位执行中的格子，其次是排队，再次是准备中。镜像不保留进行中的阶段或计时。外部客户端也可能向同一内核提交任务，此处仅能观察本连接上的队列。

### 2.3 第三条链路：面板 → 模型（上下文注入）

```
用户编辑 / 运行 / 删除 / 清空
  └─ Notebooks 发结构化 activity 事件（只描述发生了什么，不写文案）
       └─ NotebookActivity 缓冲成 note（按 key 收敛，run-start 被 run-end 替换）
            └─ agent/pre-step：message(sessionId, notebooks, true) → 一条 user 消息（source: jupyterlab / form: notice）
                 └─ 会话日志 → 下一次模型请求 + transcript 里一行折叠的上下文
```

- `usePresence` 读取 DSH `useTabInfo().tab.visible`。每个可见实例通过 `presence` 上报标识和序号，每 15 秒续期。后台驻留不算激活。隐藏、卸载或 pagehide 撤销，`PanelPresence` 以 45 秒过期和序号防止意外退出、乱序请求留下激活状态。任一实例可见才允许该会话交付，隐藏时保留待发项。
- 每轮第一步，`panelNotice` 以 `kind: jupyterlab` 的 notice 发送 `PROMPT_TEXT`。按页和格 ID 重新取 `focusedCell`，smart 取已保存源码 900 字符和输出 800 字符，compact 仅标识与状态，off 仅工具说明。草稿只上报 dirty。选中状态独立于手动引用队列。
- **只在下一步交付。** 编辑不是一轮对话的开始：`pre-step` 里 `step === 1` 且
  `decision.messages` 为空时直接跳过，note 留在缓冲里等下一轮；被拒或被取消的 step 也不消费。
- **来源是插件，不是用户。** `source: {kind:'jupyterlab', form:'notice', summary}`：`kind` 用
  插件自己的名字，**不是** `'plugin'`。会话格式 v4 明确拒绝 `{kind:'plugin', plugin:…}` 这个
  已退役的包装（"format v4 message requires a producer-owned source kind"），第一次交付 note 时
  会让整轮失败；v4 自己的 v3→v4 迁移也把 `plugin:'time-context'` 改写成 `kind:'time-context'`。
  `form:'notice'` + `summary` 才是"折叠的上下文行"，模型和界面都不会把它当成用户说的话。
- **按 key 收敛。** 每个会话用一个 Map 记录内容和顺序，替换时先删除再插入。同一格的 `run-start` 被 `run-end` 覆盖（只留结果），`reset` 会清空所有待发
  note，因为它描述的单元格已经不存在；`moveCell`、`setPath` 不产生 note。`connectServer`、
  `bindServer`、`forgetServer` 共用 key `server`：它们描述的是连接列表，只有最新一条值得交付。
- **换服务器必须说出来。** 页面切到另一台服务器就是换了一个内核：变量、导入、打开的文件都不在。
  `switchNotebook` / `newNotebook` 的 note 只在目标页的服务器与原来那页不同时补一句，`bindServer`
  的 note 则始终说明这一点。`#servers`（每个会话最后一次指向的服务器）在 note 缓冲之外维护，
  因为一次 drain 不能抹掉「上一页在哪台机器上」这个比较基准；宿主给的 `previousServer` 优先于它。
- **交付与预览。** `NotebookActivity.message` 共用一条生成路径，仅 pre-step 消费。`GET ?preview=1` 返回正文，普通视图仅带摘要及 uid。`settled` 事件触发 `since` + `fresh=1` 刷新内核与待发摘要，数量相同也比较内容。后台页的完成事件不能推进当前页 revision。
- **执行依据。** 以启动时的页、服务器、格号和源码为准，完成后取 `#settle` 归一化的 `cell.outputs`。替换记录时移到末尾，运行开始消除之前的编辑，运行期间的修改单独保留。移除正在运行的记录会标记 ticket，切模式递增 syncEpoch，旧结果不能回填。
- **预算。** 最多 8 条，正文上限 6000 字符，源码与差异 900、普通输出末尾 800、异常末尾 1800。保留最新事件，优先淘汰较早的非执行记录和成功记录。首次交付、换页或版本回退时仅用剩余预算附上格子状态（最多 800 字符），不摘录其他源码。
- **模式。** 项目镜像存 `syncMode`，默认 smart。compact 自动记录执行、内核状态及错误，off 停止自动记录。切换模式时 `forget({keepReferences:true})` 保留手动引用，off 下引用不附当前页和大纲。`sourceHash` 比较已执行版本与编辑版本，`unexecuted` 同时进入面板与工具快照。
- **显式引用。** `#referenceCell` 校验当前页、稳定格 ID 和点击时的 `ifRevision`。宿主从已保存源码、已完成的输出或错误构造 `reference` 事件。结果按执行时的 `runContext` 描述，保留源码摘录、哈希、启动版本、服务器、内核和状态。该字段只随镜像保存，`cellView` 排除它，清空结果时删除。旧镜像、导入项缺失来源时标记未知。HTML 取可见文本，图片仅说明格式。
- **引用队列。** 跨页以页 ID、格 ID、部位去重。历史引用另加 `runId`，使同格多次运行可以分别选择。只替代对应版本的自动运行记录。点击后保留快照到移除或交付。最多 8 条，正文为消息头预留 500 字符，淘汰自动项仍放不下时拒绝新引用并保留原队列。单条沿用源码、普通输出和报错的摘录预算。
- **不写会话日志。** 这里不直接 `session.append`：交付时机和"这一轮到底发不发"由 `agent` 决定，
  绕过它会让一条 note 凭空开出一轮对话。

### 2.4 第四条链路：模型 → 面板

```
jupyter_execute
  └─ notebooks.beginAgentRun → 插入 origin:'agent' 的格子（SSE insert）
       └─ onOutput → OutputRenderer → append/text（与用户运行同一套）
            └─ finish → renderableOutputs → 权威 cell 事件
```

- **反向同步是补齐记录，不是装饰。** 面板和 agent 共用一个内核；只记用户那一半，笔记本就会
  缺掉模型改过的状态。`origin` 只影响显示（格子头部的 `Agent` 徽标），不影响执行。
- **插入事件只有一种。** `insert` 带 `index` 与完整 cell；客户端按位置插入，重复 id 则替换。
  普通 `cell` 事件仍然只更新已存在的格子——一个已被删除的格子不该被它的收尾事件重新加回来。
- **工具自己的动作不改用户上下文。** `jupyter_notebook` 的增删改运行都传 `{ note: false }`；
  模型需要的是这次工具调用的返回值，不是下一轮的一条"用户编辑了…"。

---

## 3. 状态模型

### 3.1 连接与内核绑定（宿主，按会话）

两台服务器可以同时连着。**注册表**（`ServerRegistry`）管键与凭据，**运行时**（`JupyterRuntime`）
管内核，内核按 `<服务器>::<DSH 会话>` 绑定：

| 关注点 | 实现 |
| --- | --- |
| 服务器身份 | `serverKey(url)` = 归一化后的 baseUrl（`http://host:9002`，无 `/lab`、无结尾斜杠）。注册表键、页面绑定、工具参数、镜像前缀全部用它；任何写法（带 `/lab`、带 `?token=`、无 scheme）都归一到同一个键 |
| 凭据归属 | 每台服务器一份，`ServerLink` 自己懒建 `JupyterServerClient`；新增连接从不复用另一台的 token/密码。`describe()` 只给 key/url/name/label/authMode/hasCredentials，永远没有凭据 |
| 显示名称 | `name` 只是标签（设置里给、面板表单里填，随 `servers.json` 持久化），**不参与身份**：同一个 key 换名字仍是同一台服务器；面板的选择器与列表优先显示它，完整地址留在 tooltip |
| 连接存哪 | `$DSH_HOME/jupyterlab/servers.json`（权限 `0600`，`tmp + rename`，坏文件当空表）。**只存运行时添加的**（面板表单、`jupyter_connect`）；来自 profile 配置的连接每次启动重新生效，不写进这个文件——否则从配置里删掉它也删不掉 |
| 来源顺序 | persisted → `config.servers`（数组，按顺序）→ 单台 `config.url`（并成为默认）。同一个键后到的覆盖先到的凭据 |
| 默认连接 | 第一台添加的成为默认；`jupyter_connect` 把新连接设成默认；没有默认时 `resolve(undefined)` 报 `JUPYTER_NOT_CONFIGURED` 并列出已连接的服务器 |
| 绑定存哪 | `$DSH_HOME/jupyterlab/kernels.json`，键是 `<服务器>::<会话 id>`。旧版（单服务器）的原始地址键仍然读得到：读时按后缀 `<会话>` 扫描、前缀归一化后比对，写时统一成规范键并删掉旧拼写 |
| 并发首次执行 | `#opening` 按绑定键共享 `#openKernel` 的 Promise，完成或失败后清理。显式启动等待在途启动完成再替换。连接建好后仍由内核队列执行 |
| 重启后 | 读绑定 → `GET /api/kernels/<id>` 验证 → 普通内核不存在时可新建，外部共享内核失效时必须重新选择或断开。**按服务器各自验证**，互不影响 |
| 移除连接 | `removeServer()` 关掉这台服务器在**所有会话**上的信道，并删掉它所有的 `kernels.json` 条目；服务器上的内核照旧活着，之后可以重新加回来 attach |
| 状态查询 | 面板的状态行用 `maxAgeMs: 2000` 的 memo（按 `<服务器>::<会话>` 键）；工具调用不 memo（默认 0），内核动作时失效 |
| 解析预热 | 每次添加连接（含挂载时）在后台跑 `resolveHost`，把唯一那 5 s 从首次执行挪到加载时 |

**连接外部内核。** `JupyterTasks.list` 将 `/api/sessions` 里的 Notebook 路径按内核归组为 `notebookPaths`，控制台路径只保留在原有的 `paths`。面板通过 `kernelPages` 展示本会话同服务器的页面。确认前后检查当前页、服务器、运行中的任务及旧绑定。候选通道建好后再次核验路径与内核 ID，再替换旧通道。握手失败保留原连接，`#changing` 阻止并发切换和新执行。

`kernels.json` 的外部绑定带 `shared:true` 和可选 `path`。执行时跳过项目初始化和工作目录变更。断开只移除本地绑定，切换不关闭旧内核。重启或关闭共享内核需在管理页确认或由工具显式指定内核 ID。面板通过 `kernelChanged` 发 `notebook` 事件重新读取视图。

面板查询 `sessionKernel` 时传入 `allowOffline:true`。共享内核已消失时返回 `dead`，暂时无法查询时返回 `unavailable`。两种状态都保留本地断开入口，禁用中断按钮。工具查询仍报告原始连接错误。

### 3.2 笔记本（宿主，按 DSH 项目）

`Notebooks` 里五张表，各自负责一件事：

| 私有字段 | 内容 | 生命周期 |
| --- | --- | --- |
| `#notebooks` | 项目 → `{active, docs: Map<名字, {name, cells, path, revision, server}>}`（下称"书桌"） | 首次访问时从镜像加载 |
| `#pendingPersistence` | 项目 → 延迟写盘的 timer | 大笔记本 60 ms 合并写 |
| `#listeners` | 项目 → SSE 订阅者集合 | 流断开即移除 |
| `#runs` | 会话 → 在飞的 Promise 集合 | `idle()` / `dispose()` 等它 |
| `#runningAll` | 项目 → `{id, notebook, startedAt, ids, index, stop}` | 全页或选择运行的批次，保留文档对象、格 ID 顺序与当前下标，释放时置停止标志 |

`#workspace` 按宿主 `workspaceRegistry.list()` 中的 `sessionIds` 查项目。项目 ID 的 SHA-256 前 24 位加 `workspace-` 前缀作镜像键。无项目时使用原会话键，文件根目录为镜像目录下的 `files/<会话摘要>`。首次加载无项目镜像时，按项目顺序合并旧会话镜像并保留原件，重名编号，重复页 ID 换 UUID，超出名额的页关闭。项目 reset 保留空白镜像，避免重新导入。任务清单按项目去重，优先关联该页的运行会话。内核、活动和草稿仍按会话。

`#root(session)` 在读写文件时解析项目根目录。DSH 0.4 的项目提供 `defaultEnvironmentId`，由 `lib/index.js` 注入的 `environmentDirectory` 调用 `workspaceRegistry.environments.mainDirectory(id)` 取当前目录。只有未提供环境 ID 的旧版项目才读 `workspace.path`。项目存在但取不到绝对路径时拒绝文件操作，避免把文件写进进程工作目录。更换项目目录不改变镜像键。

**一个项目共用一个书桌和当前页。** 面板顶部可以换页、也可以新开一页：每页有自己的
`cells / path / revision / server`。`server` 是这一页绑定的服务器键（`null` 表示跟随默认连接）；
同一会话内同服务器的页共用一个内核，不同服务器的页各有自己的内核（内核按 `<服务器>::<会话>` 绑定，
见 §3.1）。`#notebook(session)` 返回 `active` 那一页，命令和 `view()` 都只作用于它；
`#peek(session)` 可在新会话首次访问时加载项目镜像，无项目则不创建，供只读路径（`snapshot` `outline`
`notebookPath` `activeServer`）。

**`server` 是页面的绑定，不是进程的。** 新页继承开它时那一页的服务器（`+ 新建` 是「我在做的事
的下一页」，不是「从默认服务器重新开始」）；`bindServer` 显式改绑定，`null` 只在**旧镜像**里
出现（升级前的页面），读成「跟随默认」，与单服务器时代的行为一致。绑定与文档一起写进镜像，
所以重启不会把笔记本悄悄挪到另一台机器上。

- **同时打开上限 12 本**（`MAX_NOTEBOOKS`）。`openNames` 排除已关闭页。关闭页保留在同一镜像，
  仍占用磁盘，重开时检查名额。关闭或删除最后一页会新建空白页，继承原绑定。
- **名字可改，身份不变**。`uniqueName` 避开所有名称，包括已关闭的页。视图的 `notebookId` 是
  稳定的草稿键，新页用 UUID，旧镜像沿用原名。`notebooks` 列出打开页，`closedNotebooks` 列出可重开页。
- **换页会停掉全量运行。** 序列属于它开始的那一页，看不见的停止按钮等于没有停止按钮。
- **镜像是一个文件装全部**：`{active, notebooks: {名字: {id, closed, cells, path, revision, server}}, updatedAt}`。
  `active` 必须和文档一起原子写，否则崩在两次写之间会打开错的那一页。
- **旧镜像（`{cells, path, revision}`）读成 `main`**：升级不该丢掉用户唯一的那一页。

单元格结构（`CellView`）：`id` `kind` `source` `previousSource` `rev` `status` `executionCount`
`durationMs` `outputs` `error`。还有可选的 `phase` `startedAt` `executingAt` `waitMs`、上次结果的
`runServer` `runKernelId` `runStatus` 以及 `historyCount`。

**历史快照。** `#rememberRun` 在正常结算、内核错误或宿主失败时调用 `rememberRun`，用提交时的源码和最终输出构造快照。历史随项目镜像保存。`cellView` 去除 `history` 和 `runContext` 正文。镜像合并写的 `isHeavy` 计入历史字节。导出和远端副本仅含当前文档。

- `MAX_RUNS` 为每格 5 次，每页 `MAX_HISTORY_BYTES` 为 1 MiB。按序列化后的 UTF-8 字节计算，`historyBytes` 用 WeakMap 缓存不可变记录的大小。超出时淘汰最早记录，收尾事件可带 `historyCounts` 字典，仅更新被淘汰的兄弟格计数。
- `MAX_RUN_CHARS` 为 16384 个 UTF-16 码元，源码取开头、输出和错误取末尾，`MAX_RUN_OUTPUTS` 为最后 32 项。图片只存同源资产 URL。`withoutImages` 去掉内联图片，超长 HTML 转文本。省略内容带 `sourceTruncated` 或 `outputTruncated`。
- `runHistory` 只读当前页的指定格，不连接内核。`#selectedCell` 校验页、格和当前版本，`historyRun` 校验历史 ID。恢复走已有用户编辑路径，保留现有输出和执行哈希。运行中、非代码格或源码不完整时拒绝恢复。

**`previousSource` 是模型改写的痕迹。** `jupyter_notebook` 的 `update` 带 `origin: 'agent'`，
宿主把被替换的源码留在 `previousSource` 里，面板据此显示"有改动"徽标与行级 diff。用户自己
的一次编辑、`dismissDiff`（接受）、`revertCell`（还原）都会清掉它——用户动过的文本就是新基线。
它是**面板状态**，不进 `snapshot()`：给模型的摘要里多一个"你上次改了什么"的字段只会让它
反复回看，而真正要紧的是当前源码。

**`revision` 与 `rev` 不是一回事：**

- `revision`：整本笔记本的版本号，任何变更都 +1。轮询的 `?since=` 比的是它。
- `rev`：单格版本号。更新、清空、开始运行、阶段变化和结算都会递增。静止格可在 `rev` 和 `historyCount` 都相同时复用对象。

**视图是浅拷贝。** `view()` 对每个 cell 使用 `cellView` 投影，路由紧接着 JSON 序列化，
深拷贝只会把 base64 图再复制一遍。`view()` 只在有待发 note 时带 `pendingNotes`（头部徽标的计数）
与 `notes`（`[{key, summary}]`，点开徽标看的就是它）；`?since=<revision>` 命中时同样带这两个
字段，不碰 Jupyter——note 被取走后 revision 不变，徽标与列表只能靠这个短答案归零。
`runningAll` 是同一类字段：全量运行在两格之间不改 revision，`?since=` 命中时也要带上它，
否则停止按钮会一直亮着。完整视图和批次变更会带 `batch: {id, ids, index, stopping}`。
短轮询可带 `batch=<批次 ID>:<格数>:<当前下标>:<停止位 0 或 1>`。批次内只有跳过会缩短列表，游标匹配时省去整份 ID 列表。客户端保留已有批次，`runningAll: false` 才清空。轮询在途时收到的批次事件优先。

**落盘。** `isHeavy(desk)` 累计所有页（含关闭页）的源码、旧源码和输出长度。超过 256 Ki 的
估算阈值时延迟 60 ms 合并写，已有定时器时不再扫描。重命名、关闭、删除、执行前和
`dispose()` 强制落盘。写文件是 `tmp + rename`，紧凑 JSON（缩进对大 payload 是纯浪费）。每一页的
`server` 与 `active` 一起原子写：崩在两次写之间不能打开错的那一页，也不能把页面绑到错的主机。

**事件表**（SSE 的 `data:`，也是 `applyEvent` 的输入）：

| `type` | 载荷 | 用途 |
| --- | --- | --- |
| `insert` | `revision` + `index` + 完整 cell | 新格子出现（模型运行）；客户端按位置插入，重复 id 替换 |
| `cell` | `revision` + 完整 cell，批次每步开始时附 `batchId` 和 `batchIndex` | 立即更新格子，推进对应批次的游标 |
| `replace` | `revision` + 完整 cells 列表 | 导入 `.ipynb`：整本换掉，一帧而不是一格一帧 |
| `runall` | `notebookId`、`running`、`revision`、运行中的 `batch`，结束可带 `reason: "changed"` | 开始、跳过、请求停在当前格后、结束。事件本身不改 revision |
| `notebook` | `notebook`（新页名字）+ `server`（该页解析后的服务器键） | 重命名、关闭、删除（附 `deletedId` 清草稿）、换页/新开/绑定/连接或移除连接：都是「客户端必须重读整份视图」的变化，补丁表达不了（可能是另一份文档，也可能换了一台主机） |
| `append` | `cellId` + 一条 output | 新增输出（text/html/markdown/image/error） |
| `text` | `cellId` + `index` + `text` | 向第 index 条输出追加文本 |
| `clear` | `cellId` | 内核 `clear_output` |

`append` / `text` 按 60 ms 合并成帧；`cell`、`insert`、`replace`、`runall` 立即发，否则列表、
状态行和停止按钮会滞后于输出。

---

### 3.3 本地文件、远程项目与保存

- 本地路径以宿主工作区为根。`listFolders` 逐层校验目录，`localFile` 限定相对 .ipynb 路径，拒绝穿越和目录软链。`writeNotebook` 独占创建，失败不切页。仅新建文件的 `local` 记录允许写回。保存及执行结算时校验大小和 SHA-256 后用临时文件替换，外部变更保留面板并报告 `localError`。检查与替换之间仍可能有外部写入。旧 `setPath` 仅命名导出。
- `RemoteProjects.copyRoot` 使用项目镜像键构造 `DSH/projects/workspace-<摘要>`。新建本地文件的远端副本固定在其 `notebooks/` 下，文件名带页 ID 前缀片段，独立于内核工作目录。切换服务器时 `copies` 留存上一台的路径和版本。保存前一次读取内核绑定，检查项目内其他会话的外部共享路径。

- `apply` 把 `RemoteProjects` 接给运行时和面板。`projectSelection` 只读镜像；`desk.projects[server]` 优先于连接的 `workingDirectory`，默认使用 `copyRoot`，无项目时回退到 `DSH/projects/session-<会话 SHA-256 前 16 位>`。路径相对于 Jupyter Contents 根，逐段编码，拒绝绝对路径与穿越。
- `prepare` 用现有客户端的 Contents GET / PUT 创建目录，`#startKernel` 传 `path`。执行前按通道和目录复用 `enter`，Python 通过 `KernelConnection.execute` 在原队列里验证随机标记文件、写权限和工作目录，`storeHistory: false`。标记在 finally 中清理。非 Python 依赖服务器启动路径。项目路径随工具结果、快照与面板通知进入上下文。
- `#scheduleSave` 在编辑或执行结束后延迟 900 ms，跳过运行中的页。`#saveRemote` 在捕获的文档上序列化，`RemoteProjects.save` 对同一路径串行。服务器、项目、文件名、上次 PUT 返回的 `last_modified` 和状态随页落盘。重载会恢复 pending/saving。短轮询传 `remote`，不读远端文件。
- 首次保存拒绝已存在的文件，后续保存先比较版本，远端删除也视为冲突。GET 与 PUT 之间没有原子比较交换，其他进程仍可能抢写。打开远程文件先解析再新建页，不绑定原文件，避免有损往返。重命名、删除仅改面板，已保存文件保持原路径。
- 通过面板按文件连接已有内核时，若目标是本会话同服务器的 DSH 保存文件，等在途保存结束后才允许连接，取消待执行的同路径保存并标记冲突。`isSharedPath` 在实际保存前检查握手中或已绑定的目标文件，避免自动覆盖，允许另存。

**显式文件操作。** `Notebooks.projectFiles` 通过 `#checkProject` 核对活动文档、服务器和根目录。`RemoteProjects.files` 使用相同 Contents 客户端，在异步操作后重查目标和连接。只返回操作结果，避免将文件字节、预览和上游 HTTP 错误正文带入视图、镜像或活动记录。

- `visibleSegment` 逐段限制项目内相对路径，过滤隐藏项、穿越、转义分隔符与上传临时文件。边界是 Jupyter Contents 的路径空间，实际文件系统和软链访问权限由服务器控制。`directoryEntries` 只取类型、名称和大小，目录优先，最多 `MAX_ENTRIES = 500` 项。根目录未创建时返回空列表和 `missing`，浏览不创建目录。
- `fileBytes` 校验 base64 往返及 `MAX_FILE_BYTES = 8 MiB`。预览和下载先检查元数据，再以 `type=file` 读取原始字节。预览最多解码 `MAX_PREVIEW_BYTES = 16 KiB` 的 UTF-8 前缀，不拆分末尾字符。二进制文件可下载。
- `#upload` 拒绝上传 .ipynb、同名目标和同路径并发写入。首次向项目根上传可创建目录。先 PUT 到同目录随机临时文件，再以 Contents PATCH 改名，目标冲突不回退到覆盖写。发布失败只尝试清理本次临时文件。

## 4. 面板契约

### 4.1 命令（`POST /api/jupyterlab/notebook` 的 `action`）

| action | 效果 | 备注 |
| --- | --- | --- |
| `addCell` | 在 `afterId` 之后插入，缺省追加到末尾 | `kind` 缺省 code；`origin` 只有工具会传 |
| `updateCell` | 改 `source` / `kind` | 切到 markdown 时清空输出与执行计数；`origin:'agent'` 时把旧源码留在 `previousSource` |
| `dismissDiff` | 接受模型的改写 | 只清 `previousSource`，源码不动 |
| `revertCell` | 还原到 `previousSource` | 一条命令完成撤销；没有旧版本时报错；会作为用户编辑产生 note |
| `deleteCell` | 删除；删空后补一个空 code 格 | 不允许零单元格 |
| `moveCell` | 与相邻格交换（`delta: ±1`） | 越界静默 |
| `clearOutput` | 清一个格子的输出 | |
| `clearAllOutputs` | 清全部 | |
| `newNotebook` | 以项目相对 `path` 新建文件并切页 | 名字由 `uniqueName()` 起；到 `MAX_NOTEBOOKS` 报错；会停全量运行；可选 `server`（缺省继承当前页的绑定） |
| `renameNotebook` | 修改当前页名称 | 管理命令都校验 `notebook` 与 `notebookId`。新 `name` 最多 40 字符，不能为空或重名 |
| `closeNotebook` | 关闭当前页 | 停止全部运行的后续格，优先选右侧页，再选左侧页 |
| `deleteNotebook` | 永久移除面板副本 | 要求 `confirm: true`，运行中的页不能删，不操作内核和远端文件 |
| `switchNotebook` | 切到或重开 `notebook` 指定的那一页 | 名字不存在就报错，不新建；会停全量运行 |
| `connectServer` | 加一个连接并 probe 它 | `{url, name?, token?, password?, username?, cookie?, kernelName?}`；验证通过后才更新连接；成功后发 `notebook` 事件 |
| `forgetServer` | 移除一个连接 | `{server}`；关掉本进程到它的信道、删它的内核绑定；绑定它的页**保留键**、显示未连接，绝不回退到别的服务器 |
| `bindServer` | 把当前页绑到另一台已连接的服务器 | `{server}`；未知服务器报错；会停全量运行；发 `notebook` 事件 |
| `inspectVariables` | 查询当前页的变量或表格 | 路由层单独处理，返回检查结果，不进入 `Notebooks.command`，不更新 revision、镜像、活动或运行历史 |
| `runCell` | 保存草稿并执行（markdown 直接渲染） | 立即返回，输出走 SSE |
| `runAll` | 校验 notebookId 和 drafts 中每格的 base，保存当前页草稿后顺序执行非空 code 格 | 立即返回；`stopOnError` 可选；停止靠 `interrupt` 或 `stopRunAll` |
| `runPlan` | 执行确认过的选区 | `notebookId`、`revision`、`server`、可用时的 `projectRoot`、非空去重 `ids`、`drafts` 和 `stopOnError` |
| `skipRunCell` / `stopRunAll` | 跳过指定待执行格 / 当前格完成后停止 | 校验 `notebookId` 和 `batchId`，跳过还需 `id` |
| `cancelQueued` | 仅撤回尚未发送的面板排队请求 | `notebookId`、`id`、`ifRevision`，等待被撤回的请求结算 |
| `projectFiles` | 显式访问活动项目的文件 | 路由单独返回操作结果。插入读取代码另走 `addCell`，带 `notebookId`、`server`、`projectRoot` 校验目标 |
| `importNotebook` | 用 `.ipynb` 的 JSON 替换（`mode:'append'` 则追加） | 整本一个 `replace` 事件；无法保留的内容放进 `message` |
| `startKernel` / `interrupt` / `restartKernel` | 内核生命周期 | 结果塞进 `message`；`interrupt` 同时停掉全量运行的后续格 |
| `setProject` | 选择或创建项目目录 | 需要当前 notebookId、server、root 和新 path，下一次执行应用 |
| `openRemote` | 将远端 path 打开为副本 | 保留旧页和远端原件 |
| `saveRemote` | 立即保存已提交内容 | 冲突时只允许 copy 另存 |
| `attachKernel` / `detachKernel` | 按文件选择空闲共享内核、断开外部绑定 | `notebookId`、`server`、`kernelId`、`expectedKernelId`，连接额外传 `path` |
| `referenceCell` | 主动引用，合入下一步上下文 | `notebookId`、`id`、`ifRevision` 和 `part: source / output / error`，指定 `runId` 可引用旧运行，正文取自宿主 |
| `restoreRun` | 恢复历史源码 | `notebookId`、`id`、`ifRevision`、`runId`，不执行 |
| `clearHistory` | 清该格全部历史 | `notebookId`、`id`、`ifRevision`，保留当前输出和待发送引用 |
| `setSyncMode` | 切换 smart / compact / off | 切换时清自动记录，保留手动引用并写入模式到项目镜像 |
| `discardNote` | 移除一条 | 校验 uid，避免移除已更新的记录 |
| `discardNotes` | 丢弃待交给模型的 note | 不改 revision，只清缓冲 |
| `setPath` | 设置笔记本路径 | 尚未用于读写 `.ipynb` |
| `reset` | 重置书桌 | 不删除项目文件 |

### 4.2 路由

| 方法 | 路径 | 参数 | 响应 |
| --- | --- | --- | --- |
| `GET` | `/api/jupyterlab/tasks` | 可选 `server` | 连接、内核、会话路径和笔记本摘要 |
| `GET` | `/api/jupyterlab/tasks` | `connections=1` | 只读已保存的连接 |
| `GET` | `/api/jupyterlab/tasks` | `discover=1` | `{candidates:[{id,url,port,authMode,added}]}`，独立于任务轮询和已保存的连接 |
| `GET` | `/api/jupyterlab/tasks` | `preview=1`、`server`、`session`、`notebookId`，可选 `offset`、`check=1` | 只读分页预览、保存状态和可选的远程版本检查 |
| `POST` | `/api/jupyterlab/tasks` | 显式 `server` 与操作目标 | `{ok: true}` 或 400 + `{error}` |
| `GET` | `/api/jupyterlab/notebook` | `sessionId`、`notebookId`、`id`、`history=1` | `{notebookId,id,rev,history}`，最新在前 |
| `GET` | `/api/jupyterlab/notebook` | `sessionId`、`folders` | 宿主项目根和所选目录的直接子目录 |
| `POST` | `/api/jupyterlab/notebook` | `action: "presence"`、会话、实例、序号、可见性、页与格 ID、dirty | 只更新面板状态 |
| `GET` | `/api/jupyterlab/notebook` | `sessionId`、可选 `since`、`page`、`batch` | 完整视图，或 `unchanged: true`，批次同步见 §3.2 |
| `POST` | `/api/jupyterlab/notebook` | `action: "projectFiles"`、`sessionId`、`notebookId`、`server`、`root`、`path`、`mode`，上传另带 base64 `content` | `list` 返回条目与截断或缺失标志，`preview` 返回 `{text,truncated}`，`download` 返回 `{content}`，`upload` 返回 `{ok:true}` |
| `POST` | `/api/jupyterlab/notebook` | `action: "inspectVariables"`、`sessionId`、`notebookId`、`server`、`kernelId`、`mode` 与查询参数 | `{status,server,kernelId,variables,total,nextFrom?,truncated?}`、`{status,server,kernelId,table}` 或 `{status,server,kernelId,profile}`，不可用时返回状态或错误 |
| `POST` | `/api/jupyterlab/notebook` | 其他命令的 `sessionId`、`action` 与参数 | 新视图，失败时为 `{error}` |
| `GET` | `/api/jupyterlab/notebook/stream` | `sessionId` | `text/event-stream` |
| `GET` | `/api/jupyterlab/asset` | `name=<sha20>.<ext>` | 图片字节，`immutable` |
| `GET` | `/api/jupyterlab/notebook/download` | `sessionId` | `.ipynb` 文件，`attachment` |

约定：

- `inspectVariables` 在查询前后校验当前页、已连接的服务器与内核绑定，目标变化返回 `changed`，不会把旧结果发送给新页面。查询文本只放 POST 正文。`mode` 为 `list` 时接受 `search/from/count`，`detail` 只接受 `name`，`table` 接受 `name`、行分页、`columnFrom/columnCount`、`sortColumn/direction`、`filterColumn/search`。`profile` 只传 `name`、`columnFrom/columnCount` 和可选的 `compareColumn`。列位置从 1 开始。模型工具不开放表格和数据质量模式。
- **笔记本命令失败返回 200 + `{error}`**，只有"请求体不是 JSON"是 400。理由是面板要把错误显示在
  原位，而 4xx/5xx 会被 `callHost` 当成传输故障处理。
- **命令不带 `request.signal`。** 带着它，用户刷新页面就等于取消命令；`runCell` 更糟——中断会
  一路传到 `POST /interrupt`，把正在跑的单元格杀掉。`runCell` 不再等待执行之后，这条尤其重要。
- **每条路由都要声明 `requestBody: 'buffered'`。** `/api` 的 HTTP carrier 对没声明的路由默认
  streaming，会给请求装一个 body stream；而 GET/HEAD 带 body 的 `new Request` 会抛错，carrier 直接
  回 **400**，handler 根本不会跑。命令路由一直声明了它，所以能工作；asset / stream / download
  三条 GET 路由漏了，于是图片显示 400、SSE 实时流 400（面板靠轮询才更新）、导出 400。
  这类缺陷单元测试用假 Connection 看不出来，所以测试里对**每条**注册路由断言 body mode。
- **视图带连接信息。** `view()` 带上 `server`（当前页解析后的键）、`serverUrl`、`serverConnected`、
  `defaultServer`、`configured` 和 `servers`（describe 列表：key/url/label/authMode/hasCredentials/
  default，**没有凭据**）。路由把 `connectionInfo()` 合并进每一个答复，包括 `?since=` 命中的短答
  案和错误答复：连接集合可以在任何格子都没变的情况下改变，而面板必须还能画出选择器。
- **注册走 `ctx.inject(['connection'])`。** 冷启动时 `connection` 往往还没提供；只读一次就放弃
  的症状是"面板能开，但所有请求 404"。状态通过 `onState` 上报，`jupyter_status` 里能看到。
- **流的生命周期挂在请求的 abort 上**：释放订阅、清心跳、关 body。反复开关面板不留东西。

### 4.3 输出渲染（MIME 优先级）

`OutputRenderer.#bundle` 决定画什么，客户端只负责把 `type` 画出来：

| 顺序 | 条件 | 结果 |
| --- | --- | --- |
| 1 | `image/png` `image/jpeg` `image/gif` `image/webp` | `{type:'image'}`，有存储时给 URL |
| 2 | `text/html` 且 ≤ 256 KiB | `{type:'html'}`，清洗后挂 shadow root |
| 3 | `text/markdown` | `{type:'markdown'}`，自写解析器 |
| 4 | `text/plain` | `{type:'text'}` |
| 5 | 只有别的 MIME | `[application/json, text/latex] output` 这样的占位 |

预算（都在 `lib/notebook.js` 顶部）：`MAX_HTML_BYTES` 256 KiB、`MAX_TEXT_PER_CELL` 200 000 字符、
`MAX_IMAGES_PER_CELL` 8、`MAX_IMAGE_BYTES` 2 MiB。任何一项超了都退回纯文本并留一行说明，
**不静默丢**。

HTML 的两个决定：

- **先清洗，再挂载。** `DOMParser` 解析 → 删 `script/iframe/frame/frameset/object/embed/link/
  meta/base/form`、删所有 `on*`、把 `href/src/action/...` 里的 `javascript:` 与 `data:text/html`
  挡掉、去掉 `<style>` 里的 `@import`。
- **用 shadow root，不用 iframe。** shadow root 有自然高度（iframe 只能给死高度），并且 CSS
  完全隔离：pandas 的 `style scoped`、Styler 的规则、以及 `body { display: none }` 都出不去。

### 4.4 高亮与 Markdown

- `codeView` 在只读格和任务预览中优先用 DSH `CodeBlock`，单元格隐藏重复工具栏。空格、未知语言、编辑器和旧宿主继续走本地路径。
- `diffView` 只在打开时渲染。新旧源码合计不超过 `HOST_DIFF_CHARS = 8192` 个 UTF-16 码元且不超过 `DIFF_MAX_ROWS = 400` 行才用 `DiffBlock`。更大改动使用有界的 `diffRows`。保留、撤销仍由格子发宿主命令。
- **本地高亮是分词器**（`tokenize(source, language)`）。一次全局正则，分组按优先级：
  注释 → 字符串 → 数字 → 标识符 → 运算符（Python 还有行首 magic 与装饰器）。它不会把字符串里的
  `#` 当注释，这是唯一真正要紧的正确性；不处理 f-string 内部表达式、不处理括号深度。
- **语言来自内核，不来自笔记本。** `languageFor(kernel)` 把 kernelspec 名映射到
  `LANGUAGES` 里的四项：`python3`/`ipython` → Python，`ir`/`r-*` → R，`julia-*` → Julia，
  **其余一律 `plain`**。给 R 格子套 Python 关键词比不套更糟——`function`、`<-`、`TRUE` 是 R 的
  全部词汇，没有一个属于 Python。`plain` 直接输出纯文本、不产生任何 span，格子上的徽标显示 `<>`；
  这是"看不懂就不装懂"，而不是缺省成 Python。
- **每种语言保留独立正则**（`PY_TOKEN`、`R_TOKEN`、`JL_TOKEN`）。命名捕获组标明类型，
  `tokenize` 统一分类，再用 `LANGUAGES` 里的关键词、内置函数和定义词表识别标识符。
  Enter 自动缩进使用同一张表里的 `block` 规则。
- **编辑器是"透明 textarea 叠在高亮副本上"。** 光标、选区、输入法全是原生行为；`data-composing`
  属性在 IME 组字期间把高亮层藏起来，否则拼音候选字看不见。两层字号/行高/内边距必须完全一致。
- **键盘是编辑器的键盘，不是表单的键盘**（`Cell.onKeyDown`）。`Shift+Enter` 运行并离开、
  `Ctrl/Cmd+Enter` 原地运行（编辑器不关）、`Ctrl/Cmd+S` 只保存、`Tab`/`Shift+Tab` 缩进/反缩进、
  `Enter` 继承当前行缩进并在 `:`/`{` 之后多缩一级、`Esc` 退出编辑。`Tab` 必须 `preventDefault`：
  一个按 Tab 就跳走的编辑器没法用来写代码。IME 组字期间所有键交给输入法（`isComposing`）。
- **手动改文本就要自己放回光标。** 这些键不经过浏览器的默认插入，所以 `edit(next, start, end)`
  把目标位置记在 `pendingCaret`，由 `[draft]` 的 effect 在 React 写完新文本后调用
  `setSelectionRange`——在 handler 里设置会被随后的受控渲染覆盖。
- `Markdown` 优先走 `MarkdownText` 并开启 `omitHtml`。带显式链接、引用定义、图片等语法的文档继续走本地 URL 白名单。任务预览先用 `previewMarkdown` 去除图片标记。内核 HTML 始终由 `HtmlOutput` 清洗隔离。
- **本地 Markdown**（`mdBlocks` / `mdInline`）按行解析块结构（标题、围栏代码、
  列表含嵌套、表格、引用、分隔线），行内一条正则（代码、加粗、斜体、删除线、链接、图片、
  裸 URL）。所有节点走 `createElement`，从不拼 HTML 字符串。代码围栏复用同一套 Python 高亮
  （围栏自带语言标记，与内核无关）。

### 4.5 图片存储

`AssetStore.put(mime, base64)` → `sha256` 前 20 位 + 扩展名 → `$DSH_HOME/jupyterlab/assets/`。
单元格里只留 `api/jupyterlab/asset?name=<hash>.<ext>`，路由回 `immutable`。同一张图重绘复用
同一个 URL；内存 32 MiB LRU、磁盘 256 MiB LRU。没有存储时退回 data URL（`{type:'image',
dataUrl}`），客户端两种都认。

### 4.6 客户端

- 本轮在 DSH 0.4.0-alpha.1 Web 端验证。`factorySlot` 优先使用插槽传入的 `renderFactorySlot`，用于长输出展开按钮（`conversation.session.panel.fold`）、任务预览图库（`conversation.images.content`）、图片菜单（`contextMenu.button`）与成功提示（`workspace.toast.content`）。不要求插件声明新的硬依赖。
- `OutputImage` 用 `useContextMenu` 绑定右键与键盘。仅将通过路径检查的同源资产按页面基址展开后交给宿主。内联图片不传给菜单或图库。Notebook 内的放大、固定和对比仍由 `ChartWorkspace` 接管。
- `ui` 尝试一次加载 `@deepseek-ai/dsh-client-ui-primitives/client`。这是内部接口，宿主升级时要复测。`optionalUI` 对缺失组件直接走本地实现，`UIBoundary` 隔离渲染异常。复用范围按组件判断，部分导出缺失时其他组件照常工作。复制优先 `writeClipboard`，失败再用浏览器 API，表格保留手动复制路径。
- `control` 复用 Button、Tooltip。目录导航和密集列表用 `nativeTitle` 保留浏览器提示，避免浮层被原生弹窗遮挡或为每行挂载 Tooltip。`textInput`、`checkbox` 接受受控值。`pill` 用于依赖跳转、运行历史与同步，`tag` 标记草稿、来源与认证方式。`fileIcon`、`pathLabel` 展示文件类型和路径。`RunQueue` 用 DisclosureRow 收起明细，进度和停止按钮放在独立的 `headerAccessory`。只给读取失败的 `failureNotice` 提供重试，避免重复写入。
- `panelDialog` 在新建和运行计划中使用 Modal 的标题与页脚，在数据表、数据质量和图表中用 `headless` 保留专用工具栏。弹窗挂在侧栏之外，`.dshj-modal` 与 `.dshj-root` 共用主题变量。缺少 Modal 或渲染失败时由 `useNativeDialog` 在挂载时调用 `showModal()`。原生表格弹窗内的数据质量面板也用原生弹窗，避免宿主弹窗被浏览器顶层遮住。
- `tabSet` 统一标签和面板 ID，保留隐藏的面板节点，只挂载当前内容。`profileTabs` 依次尝试 SegmentedTabs、SegmentedControl 和本地键盘标签。认证方式使用 SegmentedControl，降级时使用 `useInlinePicker`。切换认证方式清空密码或令牌，保留独立的代理 Cookie。编辑器、文件选择、表格排序、HTML 清洗与输出预算仍由插件处理。
- `VariableDetail` 仅对 Python 容器的有限样本使用 `JsonTree`，字典保留键值对数组以免覆盖同名截断键。DataFrame 继续用 `DataGrid`。

- `InspectionPane` 可拖动或用方向键调节高度。变量、依赖与终端互斥显示，收起终端保留连接。换页或切换服务器时清空面板选择。
- `VariableBrowser` 仅在展开且存在可用内核时挂载，按会话、页面、服务器、内核与打开次数隔离请求，忽略卸载后的响应。列表仅取元数据，选中后才挂载 `VariableDetail` 或 `DataGrid`。仅对同服务器和内核上成功运行、未改动且源码为单个标识符的 HTML 表格输出提供实时入口。执行期间卸载检查结果，结束后若面板仍开着只重读列表。
- `DataGrid` 按实际返回的行列数翻页，用起点栈支持上一页。预算不足时尝试缩窄列窗口，跨当前列页的搜索保留原列范围。展开使用 `panelDialog`，复制用 `gridTSV` 生成含表头和索引的当前页，保护公式前缀。关闭面板后不保存筛选词和样本。
- `DataProfile` 仅在 `DataGrid` 中点击数据质量时挂载，使用独立的 `panelDialog`，保留表格页码、排序和筛选条件。结果按请求和变量名匹配，关闭或切换目标后忽略迟到的回复。超预算时减半请求列数，翻页按实际返回列数推进。`profileColumn` 展开分布与异常值边界。如果浏览器数值精度使直方图区间边界重合，`profileBins` 改用区间序号并提示。`profileCorrelations` 按相关系数绝对值排序，`useInlinePicker` 选择可跨页保留的基准列。切换概览与相关性复用结果，改变基准列、翻页或刷新才重新查询。
- `DependencyPanel` 仅在展开时按 `languageFor` 处理当前页 Python 代码。无内核时沿用编辑器的 Python 默认值。`dependencyStatements` 切分语句，`pythonNames` 估算读写名称，`analyzeDependencies` 按文档顺序关联最近的写入者。草稿变化推迟到输入更新后处理，选中格的间接影响通过 `affected` 按需遍历。未执行的修改、已标记的上游或同一内核中晚于下游的上游执行计数都会标记 `stale`。点击关系只定位格子，不保存或执行。
- `showPlan` 采集非空代码格及其草稿，`RunPlan` 以焦点格为范围端点，或预选当前格及 `affected` 的直接和间接下游。依赖结果尚未追上草稿时禁用入口。勾选、预览和遇错停止开关全在本地，确认后才调用 `runBatch`。选择运行默认遇错停止，直接全部运行保持原行为。
- `RunQueue` 分开显示正在准备、等待或执行的请求和批次中尚未提交的步骤。`onCancelQueued` 与格子按钮共用，只在宿主给出 `canCancel` 时可用。批次按钮可跳过待执行格、请求当前格完成后停止。
- `ProjectFiles` 跟随项目面板挂载，切换目录时锁定上传，切换目标或关闭面板使旧异步结果失效。浏览器以 `PROJECT_FILE_BYTES = 8 MiB` 预检，预览只渲染纯文本，`downloadProjectFile` 及时释放 Blob URL。打开 .ipynb 复用 `openRemote`。`projectReadCode` 只在非共享且编辑语言为 Python 时提供，转义项目相对路径，常见表格用 pandas，其他格式只读片段。插入代码不自动执行。
- `DEPENDENCY_LIMITS` 限制前 500 个代码格、单格 32768、合计 524288 个 UTF-16 码元和 48 层嵌套。遇到动态语句或超限时标记 `uncertain`。跨页状态、外部副作用与执行顺序可能使静态关联不完整。

- `RunClock` 仅在进行中的格子内刷新秒数。执行时从发送时刻重新计时。小于 100 ms 的等待仅在详细信息中显示。结果来自其他服务器或内核时标注当前环境。内核 ID 在重启后可能不变，无法单凭编号判断变量是否仍存在。
- `RunHistory` 按需挂载，用会话、页、格、版本和历史条数隔离异步响应。恢复与清空需要确认，草稿保护在渲染及提交时各检查一次。历史引用不会点亮当前格的引用按钮。
- `useCharts` 将固定列表按 `CHART_PREFIX + sessionId` 存在标签页 sessionStorage，`readCharts` 仅读取通过 `CHART_ASSET` 校验的 URL 和简短标题，最多 `MAX_CHARTS = 4` 张。图片由 `ChartWorkspace` 在 `panelDialog` 内缩放和比较，范围 50% 到 400%，步长 25%。固定记录不延长资源的缓存寿命。任务预览不显示固定入口。
- `kernelSelector` 从底部状态行打开。按需读取 `TASK_ROUTE`，刷新或关闭后忽略过期响应。选中某个路径后显示同服务器页面，再确认连接或断开。切换页面、服务器、内核后旧选择失效。
- `Cell` 工具栏引用保存版本，输出区引用结果和错误。草稿与源码不符时禁止引用源码，运行中不提供输出引用。底部的引用可逐项移除，打开原有上下文面板查看实际交付的正文。

`sidebar.panellist` 的入口和 `main` 的根视图共用 `PANEL_ID`。`TaskManager` 每 5 秒更新当前服务器，按请求序号忽略过期响应。`guardStartup` 只检查首次挂载的会话，等宿主采纳布局后再判断活动标签；仅收起恢复为展开的 Jupyter 页。通过 `OpenButton` 或 `revealTask` 主动打开时，`explicitlyOpened` 使首次布局检查失效。

任务归属在客户端订阅 `sessions.list` 和 `workspaces.list`，按 `sessionIds` 关联，不读对话正文。`TaskPreview` 按服务器、会话、文档 ID 隔离请求，只在运行时每 1.3 秒刷新。预览直接读内存或镜像，避免激活工作台、切页、获取内核或注入活动。每次 20 格，单格源码最多 8192 个 UTF-16 码元，输出最多 32 项、文本共 16384 个码元。图片只接收同源资产，HTML 预览限表格与文本标签，Markdown 图片转换为链接。手动刷新通过 Contents 元数据对比保存版本。显式 `open` 操作才允许切页，已有全部运行时禁止切走。跳转依赖 `uiWorkspace.openSession`，确认右栏挂载了目标会话再打开页签。

服务器管理独立于会话。右栏和任务页共用管理入口，`ServerEditor` 的 `.dshj-connections-grid` 在宽屏并排显示列表和表单，容器宽度不超过 850px 时上下排列。`TaskManager` 显示 `ServerEditor` 时暂停任务轮询，`GET /api/jupyterlab/tasks?connections=1` 只读本地连接列表，远程离线也可操作。向同一路径 POST `connectServer` 验证后保存，`forgetServer` 需要 `confirm: true`。成功后 `Notebooks.serversChanged` 向已订阅的会话广播 `notebook` 事件刷新选择器，不创建会话或改绑页面。

`ServerEditor` 在挂载和手动重新检测时请求 `?discover=1`，结果只更新候选列表。`chooseLocal` 清空旧凭据，预填名称、地址与认证方式。改地址会解除候选关联。提交时只有选中令牌认证且令牌框为空的候选才带 `useLocalToken: true`。管理页以 `.dshj-root.dshj-tasks` 的 11px 为基准，标题与行名按 em 缩放。任务预览和右栏同步预览的同名样式分别限定在 `.dshj-tasks` 与 `.dshj-notes` 下。

`JupyterTasks.list` 合并当前服务器的内核、Jupyter 会话路径、`taskBindings` 和 `taskPages`，不创建会话，不返回源码。未加载的本地镜像按修改时间和大小缓存摘要。`runTask` 在切页前后核对服务器、文档 ID 和修订号，再进入原有 `runAll` 队列。`controlKernel` 限定已选服务器上的具体内核 ID，中断前停止后续格，重启保留持久绑定，关闭清除相关绑定。独立内核不占用 DSH 会话绑定。

工具栏分成文档与服务器、执行与文件两行，窄面板按容器宽度调整。底部显示内核状态、待交付
活动和单元格数。`ICONS` 保存 SVG 路径，`icon` 只负责绘制，`actionButton` 给纯图标按钮提供
名称和提示。`ensureStyles` 在工厂重载时复用并更新已有样式节点，`installedStyle` 避免每次渲染重写 CSS。

组件树：`Notebook`（拉视图、开流、轮询、发命令）→ `Cell`（memo，读/编辑两态）→ `Output` →
`HtmlOutput` / `Markdown`。`OpenButton` 是 composer 工具行里的入口，`NotebookTitle` 是侧栏标题。

`pendingNotes` 可以独立于 `revision` 改变，底部徽标读它，轮询的 `unchanged` 答案
也带它（见 §3.2）。徽标只在大于 0 时出现，否则工具栏会一直多一个空壳；它是个按钮，点开列出
`notes` 的 summary 并可以丢弃——用户有权知道模型到底会看到什么。

`adopt(next)` 会拒绝比 `panelRevisions` 更旧的完整视图：GET 和 SSE 走两条连接，慢 GET 可能
在更新的流事件之后到达，否则会把面板倒回去。**换页是这条规则的唯一例外**：另一页的 revision
可以比当前页小，`adopt` 认出 `next.notebookId`（旧版用名称）变了就丢掉记录、整份替换——比大小只在同一份文档
里有意义。`origin: 'agent'` 的格子只在头部多一个 `Agent` 徽标，其余行为与用户格子完全一致。

**换页不是打补丁。** 拿到 `notebook` 事件时客户端重读整份视图（一条 GET），而不是把事件里的
名字套到现有列表上：那是另一份文档的格子，任何增量事件都表达不了。同一个标签页自己换页时
命令已经返回了新视图，这里的重读是幂等的；另一个窗口换页时，这是它唯一的知情方式。

三条与性能有关的约定，改 UI 时要保住：

1. **`Cell` 的 props 必须稳定**：未变的 cell 对象（靠 `rev` 复用）、`useCallback` 包过的 handler、
   同一个 `t`。否则 `React.memo` 只是多一层比较。
2. **写作状态留在本地**：`editing` / `drafts` / `busy` 是 `Notebook` 的 state，不进宿主模型；
   只有提交才发命令。
3. **编辑器高度靠 `fit()`**：textarea 自适应，高亮层绝对定位跟随；改 CSS 时两层的
   `font` / `line-height` / `padding` 必须同源。

草稿与折叠是两块纯客户端状态，宿主完全不知道它们存在：

- **草稿存在 `sessionStorage`（`dshj:draft:<session>`）**，存的是 `{notebook, editing, drafts}`，
  其中 `drafts` 按页分层（`{<notebookId>: {<cellId>: 文本}}`）。草稿刻意
  不是命令——宿主从没见过用户打的字——所以只有浏览器自己能把它救回来，一次 F5 曾经能吞掉
  写了一半的段落。用 `sessionStorage` 而不是 `localStorage`：草稿属于这个标签页，随标签页消失；
  写回只在**视图到达之后**发生，否则首帧会用空状态把刚读出来的草稿抹掉。草稿在两种情况下失效：
  格子被删了，或宿主里的源码已经等于它（那说明别人保存了）。**只清理当前这一页**：另一页的格子
  不在这里，拿它对账等于把人家写了一半的段落删掉。旧的平铺记录（`{editing, drafts: {id: 文本}}`）
  读成 `main` 的草稿——升级不该丢掉唯一那段没保存的文字。
- **换页在工具栏上，只有一个控件。** `dshj-picker` 列出 `view.notebooks`，选中的是 `view.notebook`，已关闭的页放在单独的选项组。
  `+ 新建` 通过 `panelDialog` 跨出侧栏，在顶层显示文件名、目录面包屑和可切换的相对目录输入框。`browse` 只读取目录并丢弃过时的响应，`createDialog` 预览补全后缀的相对路径，`createFile` 确认后发送 `newNotebook`。冲突在弹窗内提示，切页或隐藏标签时关闭。面板传 `expectedPage` 或命令自带的 `notebookId` 防止跨会话切页后操作错页。草稿保存初始源码，单格保存、运行和全部运行校验 `base`，冲突时展示已保存内容并让用户选版本。
- **服务器有两个控件：选择器与管理入口。** 选择器（`dshj-server`）的值是 `view.server`，选项是
  `view.servers` 的 label，改它就是 `bindServer`；没有连接时禁用并显示「未连接」。右侧设置图标
  经 `layout.selectPanel(PANEL_ID)` 打开「Jupyter 管理」的服务器列表和添加表单（地址、认证方式、
  名称、凭据、可选的**代理 Cookie** 多行框，用于 SSO/访问代理）。认证方式有三项：
  `password`（默认，大多数部署的常见情况）/ `token` / `cookie`（仅代理 Cookie，不发 token/密码）。
  `cookieGuide` 在仅 Cookie 模式下默认展开。登录链接只保留无用户信息的 HTTP(S) 地址的源和路径，用户自行复制请求头值。
  粘贴后可显式向任务路由提交 `checkCookie`。独立客户端去掉 URL 令牌，仅带 Cookie 读取 `/api/kernels`，只返回 `passed/format/auth/failed`，不写注册表。表单改动后丢弃旧结果。
  **没有用户名字段**：Jupyter 忽略它，问了只是多一行；协议里的 `username` 保留给配置/工具。
  表单按单列排列，认证方式优先用分段选择器，缺失时回退到面板内展开的选择列表。
  连接列表每行显示名称 + 地址（第二行小字）+ 认证方式 chip + `编辑` + `移除`，同一行不再重复地址。
  回环地址（`localhost`/`127.0.0.1`/`[::1]`）没有自定义名称时显示 `localhost`：选择器是扫一眼读的，
  一串 IP 不如这个词。表单是唯一存在凭据的地方：只进 `connectServer` 的 POST body，
  关闭即清空，绝不写 `sessionStorage`、草稿或 URL。连接失败时表单保持打开，宿主的错误走已有的
  错误横幅。
- **文案短。** 头部和表单只说必要的信息：内核行没有内核时是「未启动内核」，不再附一句「运行任意
  单元格即可启动」——那是一句每个新用户只会读一次、之后一直占位置的说明。长解释放在 `title`/
  tooltip 里，可见文本保持一行。
- **编辑不换身份。** 地址与认证方式固定：换地址就是换
  服务器，应当移除重加。名称与凭据可改，**留空表示保持已存的值**（宿主从不把已存 secret 发回浏览
  器）；提交仍走 `connectServer`，同一个 `url` 就是更新。
- **绑定失效的页仍然渲染。** `view.serverConnected === false` 时内核行显示「未连接」并用错误色；
  单元格照常可读可改，`运行` 照常发命令——宿主那句「没有这个已连接的服务器」才是真正有用的信息，
  客户端不该替它回退到别的服务器上。
- **长输出默认折叠**：纯文本超过 24 行或 4000 字符、HTML 超过 2000 字符时加一层
  `Collapsible`（`data-open` + 一行渐变），展开状态留在组件本地。`useState` 始终调用，所以输出在运行中越过阈值时组件不会重挂、已展开的不会被折回去。
- **`+` 是插入点。** 每一格的工具栏都有 `addCell` + `afterId`：分析是自上而下读的，新想法
  通常属于刚刚触发它的那一格的正下方，而不是整本的末尾。
- **模型改写单元格是可见的。** `jupyter_notebook update` 换掉一段用户写的代码时，面板头部多一个
  `有改动` 徽标；点开是行级 diff（先裁掉相同的头尾，再用 LCS 表格；比较规模超过阈值就直接
  分块列出，别为一次渲染算一张大表）。两个出口各是一条命令：`dismissDiff` 接受，
  `revertCell` 还原——撤销不该由客户端拼成"再发一次 update"，否则宿主会把它记成又一次改写。
- **`message` 是给用户的一句话。** 内核动作和导入的告警都通过它回到面板（关闭按钮清掉），
  不写进 `error`：那些不是错误，用红色横幅表示会误导。
- **原地运行时草稿不能立刻丢。** `Ctrl/Cmd+Enter` 让编辑器留着，而草稿一旦在这里删掉，`draft`
  就回退成格子里**旧的**源码，文本会肉眼可见地往回跳一次往返。所以 `keepEditing` 时不动草稿，
  交给"宿主源码已等于草稿"的 effect 在视图到达后清掉它。

无障碍不是事后补丁，而是每个节点的一行属性：

| 位置 | 属性 |
| --- | --- |
| 面板根 | `role="region"` + `aria-label`（标题） |
| 格子列表 / 格子 | `role="list"` / `role="listitem"`、`aria-label="单元格 N"`、`aria-busy`（运行中） |
| 输出容器 | `role="group"` + `aria-label` |
| 错误横幅 / 提示条 / 运行标记 | `role="alert"` / `role="status"` / `role="status"` |
| 图标按钮、折叠、便签徽标 | `aria-label`、`aria-expanded` |
| 关闭编辑器后 | 焦点回到格子（`tabIndex:-1`），但只在 `document.activeElement === body` 时——用户点别处离开时不抢焦点 |

最后一条是真实的键盘缺陷：textarea 被移除后焦点掉到 `<body>`，下一次 Tab 从页面顶部重新开始，
而不是从刚运行完的那一格继续。

样式全部写在 `CSS` 模板字符串里，用主题的自定义属性（`--dsh-*`）取色，所以亮/暗主题自动跟随。

---

## 4.7 `.ipynb`

`lib/ipynb.js` 里两个纯函数，不碰文件系统、不碰网络：`notebookToIpynb(cells, {language, readAsset})`
与 `ipynbToCells(document, {putAsset})`。调用方（`Notebooks.exportDocument` / `importDocument`）
负责注入那两个回调，所以格式本身能用单元测试覆盖。

**导出**

- `nbformat: 4`、`nbformat_minor: 5`；每个 cell 带 `id`（由内部 id 清洗得到，跨次导出稳定，
  否则 JupyterLab 的 diff 会认为每个 cell 都变了）。
- `source` 按格式要求切成行数组：每行带 `\n`，最后一行可以不带；空文本是 `[]`。
- `execution_count` 原样保留——导出的是**这份分析**，把计数清零会让它看起来没跑过。
- **不写 `kernelspec`。** 面板最多知道内核名，而错误的 kernelspec 会让 JupyterLab 提议启动一个
  不存在的内核；`language_info.name` 足够打开。语言取自绑定的内核（Julia/R 会话不会被写成 Python）。
- 图片：cell 里存的是 `?name=<hash>`，导出时用 `readAsset` 换回字节；字节已经不在（缓存被 LRU
  清掉又没落盘）时**丢掉这条输出**，而不是写一个坏引用。
- `text/html` / `text/markdown` / `text/plain` / `stream` / `error` 都能往返。`error` 的
  `traceback` 放整段文本、`ename` 用通用的 `Error`：面板只保留了渲染后的文本，编一个异常名是
  它无法支撑的谎。

**导入**

- `nbformat` 不是 4 就抛错，不做猜测；文档为空也至少给一个可编辑的 code 格。
- `source` 字符串和行数组都接受（两种都在真实文件里出现过）。
- `raw` 格导入为 markdown 并留一条 warning（它本来就是不渲染的文本，markdown 最接近）；
  未知 `cell_type` 跳过并留 warning；未知输出类型同理。**丢东西总要说出来**。
- 预算与渲染器一致：单图 > 2 MiB 丢掉、每格最多 8 张、`text/html` > 256 KiB 退回纯文本、
  单个输出 200 000 字符截断、整本最多 500 格（面板没有虚拟滚动）。这些都是 warning。
- 图片经 `putAsset` 进 `AssetStore`，所以导入一本满是图的笔记本不会把 JSON 撑大；没有仓库时
  退回 `data:` URL。
- 导入的格子一律 `origin: 'user'`：文件是用户的，不管最初是谁写的。`status` 由输出推出来
  （有 traceback 就是 `error`），否则一个报错的格子会顶着一张 idle 的脸。

**入口**

- 导出走 `GET /api/jupyterlab/notebook/download`，`Content-Disposition: attachment`。用链接而不是
  命令：交给浏览器的保存对话框，文件名由服务端决定，也不用让几 MB 的 JSON 在客户端绕一圈。
  文件名只保留 ASCII——`Content-Disposition` 是字节，中文名要么上 RFC 5987 要么就是乱码。
- 导入走 `POST importNotebook`，客户端先 `JSON.parse` 再发：不是 JSON 的文件在浏览器里就能报
  "这不是笔记本"，不必往返一次。

---

### 4.8 笔记本工具和数据处理

- **恢复与诊断**。`Recovery` 用 `recoveryPlan` 从目标格递归取 Python 上游，去重后按文档顺序预选。复用 `RunPlan` 和队列，确认时带上 `expectedKernelId`，宿主通过 `freshKernel` 复核后再次检查页、服务器和修订号。未启动时可先看静态计划。耗时、文件操作和训练提醒只是线索。显式引用错误时才允许附带最多 700 字符的诊断信息，`referenceNote` 保留出错源码和错误尾部，仍只在 `agent/pre-step` 交付。
- **审阅**。`registerContextInjection` 每轮首个有效步骤调用 `Notebooks.startTurn`。只有工具发出的增删改和 `beginAgentRun` 追加的格子进入 `recordChange`。按页面和轮次记录首个旧值与最后新值，插入他人编辑时拆组。删除按逆序恢复，优先以后一格的 id 为锚点。审阅记录最多 8 组，检查点最多 5 份，实验最多 30 条，每类每页各 2 MiB（`journal.js` 的 `LIMIT`）。前两类淘汰旧项，实验满了拒绝新增。三类仅进入本地镜像，`POST journal` 按页面和分区读取，不随 view、SSE 或 ipynb 传输。
- **写入**。`journalCommand` 校验页面 id、revision、运行状态。`reviewRound` 支持按格或整轮接受和撤销，撤销先逐项比较当前类型和源码，有冲突则整次拒绝。`checkpoint` 保存源码、顺序和身份，`restoreCheckpoint` 必须确认且先备份，`deleteCheckpoint` 移除备份。`saveExperiment` 以 runId 从 `historyRun` 取快照，独立保存参数和指标，`copyExperiment` 只允许插入完整源码，`deleteExperiment` 删除实验。`quoteExperiment` 从宿主记录生成 `reference` 的 `experiment` 分支，不附带输出或源码。源码更改仍触发正常文件保存、`notebook` 重读和 `restore` 活动。纯记录变更只更新镜像。
- **检查内核**。沿用 `inspectVariables` 的闲置检查、页面守卫和串行通道。`variables.js` 的 `bindingQuery` 按名查最多 100 个绑定（包括模块），不返回样本。`scalarQuery` / `readScalars` 只读最多 40 个用户点名的有限数值或布尔值，跳过任意对象和不安全整数。`resources.js` 用固定脚本读取当前卷及可选 psutil、pynvml 统计，回复只取数值，最多 16 张 GPU。自动采样仅在资源页挂载时按上次响应后 10 秒发起，不启动内核。
- **数据处理与报告**。`Recipe` 限制 20 步，`recipeCode` 用固定语句和字符串字面量生成 pandas 代码，`addCell` 复核内核后只插入。质量基线只在 `Notebook` 内存中按会话、页、服务器和内核隔离，`ProfileComparison` 按列名匹配当前窗口。报告从已保存格子生成，HTML 使用转义文本和静态表格，图片仅取符合 `CHART_ASSET` 的同源位图，总计最多 24 MiB。浏览器生成 Blob 下载，无新增路由。

---

## 5. 传输与认证

### 5.1 为什么不是 `fetch`

macOS 上解析一次 `host.local` 约 5 s（`mDNSResponder` 先多播再回落 `/etc/hosts`）。`fetch` 和
内置 `WebSocket` 每条连接自己解析一次，解析器不可注入；改成连 IP 又会被 Jupyter 的 `Host`
校验以 403 拒绝。于是：

- `lib/dns-cache.js`：进程级缓存，TTL 5 分钟，并发去重，IPv4 优先；`createLookup()` 作为
  `lookup` 注入 `http.request`，`Host` 与 SNI 仍是原主机名。
- `lib/transport.js`：`httpRequest` 基于 `node:http/https`，keep-alive Agent，响应读干回池，
  `AbortSignal` 统一超时。**不要**在这里加 `fetch` 兜底。
- `lib/websocket.js`：只实现内核协议需要的（masking、16/64 位长度、分片、ping/pong、close）。
  握手也走 `http.request`，这是同时满足"不解析"和"Host 正确"的唯一办法。

### 5.2 地址与认证

地址先归一化（`normalizeJupyterUrl`）：补 `http://`、只接受 http/https、从第一个应用段
（`/lab`、`/tree`、`/notebooks`…）起全部丢掉、保留网关前缀、`?token=` 变成凭证。

| 方式 | 流程 | 注意事项 |
| --- | --- | --- |
| token | `Authorization: token <t>` | 优先；URL 里的 `?token=` 自动提取 |
| password | `GET /login` 取 `_xsrf` → `POST /login` → 带 cookie | 需要 `X-XSRFToken` 才能启动内核 |
| cookie | 每次 REST 与内核 WebSocket 升级都带粘进来的 `Cookie` 头；其中的 `_xsrf` 作为 `X-XSRFToken` | 用于 Jupyter 前面的 SSO/访问代理；可单独作为凭据，也可与 token/密码叠加；和 token/密码一样随连接写进 `servers.json`（`0600`），`describe()` 仍然不暴露它 |
| 密码哈希 | 不支持 | `argon2:...` 不可重放，只能报错 |

**302 是一个单独的错误类别。** 代理会把未认证的请求重定向到它的登录页，响应体是一张 HTML 登录页；
把 HTML 当错误正文读会误导人（而且 401/403 的修法完全不同）。所以 3xx 单独映射成
「请求没到 Jupyter，前面有 SSO/访问代理」并给出 `Location` 的主机名，提示粘贴浏览器 Cookie 或换
直达地址——这是唯一一种"凭据对不对都不重要"的失败。

凭证属于主机，而不是进程：注册表里的每条连接只持有自己的 token/password/cookie，新增一条从不
复用另一条的凭据（`ServerLink.update` 只在**同一链接的地址变了**时才丢掉不匹配的旧凭据）。
`cookie` 是**会话**凭据，但和其他凭据一样持久化：重启后直接复用，直到网关会话过期（下一次请求
会以 302/401 报错，管理页里 `编辑` 换一个新的）。
面板和 `jupyter_connect` 共用 `JupyterRuntime.connectServer`。`ServerRegistry.preview` 构造候选连接，
`#probeLink` 验证后再提交。验证期间原连接被移除或改动会拒绝提交。工具成功后才设置默认服务器，
`forgetKernels` 只释放这台服务器的绑定。`configure()` 保留为运行时兼容入口。

凭据落盘只有两处，都是明文：profile YAML，和 `$DSH_HOME/jupyterlab/servers.json`（`0600`）。
后者只写运行时添加的连接——配置里点名的服务器每次启动重新生效，不进这个文件。

**本机发现。** `runtimeDirectories` 优先使用宿主的 `JUPYTER_RUNTIME_DIR`、`JUPYTER_DATA_DIR/runtime`，否则检查平台默认目录。`readRecord` 只读当前用户的 `jpserver-<pid>.json`、`nbserver-<pid>.json` 普通文件（最多 64 KiB），校验进程与文件中的 PID。旧文件由 Jupyter 自行管理。用端口、协议和路径构造 IPv4 回环地址，忽略文件中的完整 URL。通过 `httpRequest` 匿名读 `/api` 检查版本，超时 1 秒。候选不含凭据或目录，`authMode` 只提示默认填写方式，密码服务器可能报告 `password: false`。

`connectServer` 收到 `localId` 时，`resolveLocalServer` 重新读取记录并校验标识、原地址和存活状态。进程号可能被复用，发现与确认都只取同地址最新的记录。已添加的地址拒绝覆盖，只有发现流程把 `localhost` 与 `127.0.0.1` 视为同一地址。宿主按需取本机令牌，再走已有的验证和保存流程。测试时可用 `JUPYTER_TEST_RUNTIME_DIR` 指向临时服务器的独立运行目录，配合回环 IP 的 `JUPYTER_TEST_URL` 跑 `test/e2e.mjs`。

### 5.3 错误码

`JUPYTER_ERROR_CODES`：`INVALID_URL` `NOT_CONFIGURED` `UNREACHABLE` `NOT_JUPYTER` `AUTH`
`HTTP` `NOT_FOUND` `KERNEL_GONE` `DISCONNECTED` `TIMEOUT`（实际值是 `JUPYTER_` 前缀）。
`JupyterError.message` 是给人看的一句话，`code` 给程序判断。401（密码错）与 403（XSRF 缺失）
必须分开报，因为修法不同。

---

## 6. 失败语义

| 场景 | 行为 |
| --- | --- |
| 内核不存在 / 已死 | 自建内核可重建。外部共享绑定保留，拒绝静默切换。瞬时失败不 shutdown |
| 执行超时 / 被取消 | `interrupt`，返回已产出的输出，`status: timeout/aborted` |
| 中断后第一格被拒 | Jupyter 回 `aborted`（没跑），重试一次；第二次仍失败才报错 |
| 内核断开 | `status: disconnected`，输出保留已收到的部分 |
| 输出超预算 | 截断并标记 `truncated`，客户端显示省略说明 |
| 图片过大 / 过多 | 单张 > 2 MiB：留一行说明；一格只保留前 8 张，多余的跳过 |
| 资源名不存在 | 404（不是 500）；名字必须匹配 `^[0-9a-f]{20}\.(png|jpg|gif|webp|svg|pdf)$` |
| 面板路由没注册 | `onState('unavailable')`，工具照常可用，`jupyter_status` 里可见 |
| 镜像写不进去 | 静默忽略；编辑不能因为只读 home 而失败 |
| 工具/面板点名了未知服务器 | `JUPYTER_NOT_CONFIGURED`，消息里列出已连接的服务器；绝不静默回退默认连接 |
| 页面绑定的服务器被移除 | 页面照常渲染（`serverConnected: false`，内核行显示未连接），下一次运行报上面那条错 |
| 新增或编辑连接验证失败 | 不改注册表、默认连接、磁盘记录和内核绑定 |
| 移除连接时还有内核信道 | `removeServer()` 关掉该服务器在所有会话上的信道并删掉 `kernels.json` 里它的条目；服务器上的内核继续运行，可重新加回 attach |

---

## 7. 性能

所有测量、改动理由与复测命令在 **`docs/performance-review.md`**，这里只留结论：

- 5 s 的来源是 DNS，不是插件逻辑；修在传输层，不是加缓存层。
- 一次点击 = 一次往返（`Shift+Enter` 的保存随运行一起发）；稳态轮询两个字段。
- 图片走 URL + `immutable`，笔记本 JSON 保持 KiB 级。
- 流式输出的首帧取决于内核，不取决于面板（60 ms 合并是上限）。
- `React.memo` 生效依赖 `rev` 复用与稳定回调，改 `view()` 或 `Cell` 时必须一起看。

---

## 8. 文件 → 职责

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| `lib/index.js` | Cordis 插件：Config、系统提示、六个工具、接线 | `apply` `Config` |
| `lib/connections.js` | 服务器注册表：键、名称、凭据、describe 列表、`servers.json` 持久化 | `ServerRegistry` `ServerLink` `serverKey` `serverLabel` `normalizeServerSettings` |
| `lib/discovery.js` | 本机运行记录、匿名存活检查与提交时复核 | `discoverLocalServers` `resolveLocalServer` `localServerAdded` |
| `lib/runtime.js` | 每服务器每会话的内核状态：绑定、重连、镜像 | `JupyterRuntime` `normalizeSettings`（兼容 re-export） |
| `lib/server.js` | REST 客户端：URL、token/密码/**代理 cookie** 认证、XSRF、cookie 罐 | `JupyterServerClient` `normalizeJupyterUrl` `JupyterError` |
| `lib/transport.js` | 出站 HTTP（keep-alive、缓冲、abort） | `httpRequest` `combineSignals` |
| `lib/dns-cache.js` | 进程级解析缓存 | `resolveHost` `createLookup` |
| `lib/websocket.js` | RFC 6455 客户端（够用即可） | `KernelSocket` |
| `lib/kernel.js` | 内核消息协议、输出归一化、产物落盘 | `KernelConnection` `summarizeOutputs` `collectArtifacts` |
| `lib/notebook.js` | 面板模型：单元格、增量渲染、后台运行、镜像、页面的服务器绑定 | `Notebooks` `OutputRenderer` `renderableOutputs` |
| `lib/ipynb.js` | `nbformat` 4 的读写（纯函数，无 I/O） | `notebookToIpynb` `ipynbToCells` |
| `lib/variables.js` | Python 变量查询、采样和共用回复校验 | `variableQuery` `readVariables` `requireVariableName` `requireSearch` `probeExpression` `readProbe` |
| `lib/table.js` | DataFrame 只读分页、筛选、排序与回复校验 | `tableQuery` `readTable` |
| `lib/profile.js` | DataFrame 数据质量与数值相关性 | `profileQuery` `readProfile` `PROFILE` |
| `lib/resources.js` | 内核所在机器的资源采样 | `resourceQuery` `readResources` |
| `lib/journal.js` | 按轮审阅、检查点与实验记录 | `sourceEntry` `recordChange` `journalCommand` |
| `lib/history.js` | 单格运行快照、查找和页级预算 | `rememberRun` `historyRun` `historyBytes` |
| `lib/activity.js` | 面板活动的缓冲与交付：note 文案、批量消息、`agent/pre-step` 钩子 | `NotebookActivity` `messageForNotes` `registerContextInjection` `referenceSource` `withoutImages` |
| `lib/workspace.js` | 项目键、本地文件和路径校验 | `workspaceKey` `listFolders` `localFile` `writeNotebook` |
| `lib/projects.js` | Jupyter 上的项目目录与远端副本 | `projectPath` `RemoteProjects` |
| `lib/assets.js` | 内容寻址图片仓库 | `AssetStore` `assetUrl` |
| `lib/tasks.js` | 全局任务列表与控制 | `JupyterTasks` |
| `lib/routes.js` | 五条同源路由（含 SSE） | `registerNotebookRoutes` `*_ROUTE` |
| `lib/client.js` | 浏览器半边：侧栏页签与笔记本 UI | `TYPE_ID` `KIND`（其余在工厂内） |

---

## 9. 测试地图

| 套件 | 覆盖 | 需要 Jupyter |
| --- | --- | --- |
| `test/transport.mjs` | DNS 缓存、连接复用、`Host`、帧编解码、内核断线后移除取消监听器 | 否（自带 peer） |
| `test/ipynb.mjs` | `.ipynb` 的往返、丢失项、预算、`nbformat` 版本检查 | 否（纯函数） |
| `test/notebook.mjs` | 命令、视图、增量渲染、SSE、资源路由、镜像、变量查询目标校验 | 否（注入假 execute） |
| `test/activity.mjs` | note 文案、批量消息、`agent/pre-step` 的交付与守卫 | 否（假 agent 与假 ctx） |
| `test/client.mjs` | 注册、渲染路径、点击、流式补丁、memo 身份、高亮语言、键盘、aria、变量面板、交互表格与 Python 依赖分析 | 否（假 React 装载，不跑真实 DOM） |
| `test/e2e.mjs` | 认证、执行、持久化、超时、内核生命周期、变量探查、DataFrame 分页与预算、多连接（两条键、各自内核、绑定/移除、`servers.json` 与 `kernels.json` 语义、配置连接不落盘） | **是** |
| `test/register.mjs` | 真 cordis 上下文 + 真 tools 注册表；`Config.servers`、`server` 参数、在两条连接上执行 | 部分（挂载即可） |

跑法见 `AGENTS.md` 的「验证」。改宿主半边的协议行为，`e2e` 必须跑；
只改渲染，`client` + `notebook` 就够。**不要**用 `disable_check_xsrf` 起测试服务器——它会
把真实的 XSRF 缺陷藏起来。

---

## 10. 已知边界（有意的）

- 面板无补全或调试器。变量检查需要 Python 内核，交互表格只支持 pandas DataFrame（§2.1）。高亮只有
  Python / R / Julia 三套词汇，其余内核（Scala、C++ …）只能按纯文本显示——宁可不上色，
  也不套用错误的语法。
- **没有命令模式**：`Esc` 是"离开编辑器"，不是 vim 式的普通模式；单元格之间的移动靠按钮或 Tab。
- `.ipynb` 能读能写，但是**有损的**（§4.7）：`raw` 格变 markdown、面板画不出的 MIME 丢掉、
  超过预算的图与 HTML 丢掉或退化成纯文本、500 格封顶。每一次损失都以 warning 说出去，
  但文件不会再是逐字节原样。
- 全页和选择运行都按文档顺序处理开始时选定的非空代码格，新增格不补跑。依赖预选依赖静态估算，无法推断动态变量、跨页状态或副作用。尚未提交的步骤可跳过，已排队的面板执行可撤回。内核已收到的代码只能通过中断停止，可能影响共享内核。
- 草稿存在标签页里（`sessionStorage`）：换标签页、换设备都看不到，这是有意的——它是打字中的
  东西，不是文档。草稿按笔记本分开存，所以换页不丢草稿。
- **重命名和删除只作用于面板页面**。每一页绑定一台服务器，绑定在
  同一台服务器上的页共用那台的内核（变量与导入跨页带过去），绑定到另一台服务器的页是另一个
  内核——"每页各绑服务器"是有的，"同一页跨服务器共享变量"是不存在的。导出只导当前这一页；
  非 `main` 的页用名字当下载文件名。
- **多台服务器，但没有"分组"或"每台默认内核池"**：默认连接是全局的（由 `jupyter_connect` 或
  `config.url` 决定），面板只能改**当前页**的绑定，不能改默认；也没有"把某台服务器从所有会话
  摘掉"之外的批量操作。
- 输出只画图片、`text/html`、`text/markdown`、纯文本；`application/json`、LaTeX 只报 MIME 名。
- HTML 输出经清洗，所以依赖自身 `<script>` 的东西（交互 widget、plotly）只画静态部分。
- `jupyter_execute` 不流式：模型一次拿全结果更省轮次；长任务的进度看面板。
- 面板活动是**下一步的上下文**，不是即时消息：agent 空闲时编辑只会让徽标加一，真正交付发生在
  下一次请求；已经在飞的请求不会被改写。
- **每次 `jupyter_execute` 都会在面板留一个 `Agent` 格子**，包括失败与超时。它是这份分析记录的
  一部分；代价是一次探索很长的会话会让笔记本变长，暂时不做折叠或清理。
- `jupyter_notebook` 的 `run` 会等结果（工具调用需要一个答案），而面板的 `Run` 立即返回
  （用户需要看到输出在长跑时流出来）。同一个 `#beginCodeRun`，两种等待策略。
- 内核按 `<服务器>::<会话>` 绑定：同一服务器上不同会话默认各用自己的内核。显式选择同一外部内核后，变量、工作目录、中断和重启均影响连接该内核的客户端，DSH 同项目内共享文档，聊天记录各自独立。
- **远端服务器必须从 Harness 所在机器可直接访问**：没有 SSH 隧道/端口转发，只监听对方
  `127.0.0.1` 的 Jupyter 连不上。`.local`/`.internal` 名字、可路由 IP、带路径前缀的反向代理都行。
- **凭据是明文文件**：`servers.json` 权限 `0600`（与 profile YAML 同级），
  没有钥匙串集成；管理页可编辑名称与凭据，留空沿用原值，不能改连接的 `kernelName`。来自配置的连接在管理页移除只到下次重启——
  配置会把它加回来。代理 Cookie 随连接持久化；网关会话过期后由服务端的报错提醒重填。
- **代理 Cookie 能不能用取决于网关**：插件只负责把它带到每个 REST 请求和内核握手上；如果网关
  把会话绑在浏览器指纹/设备上，重放仍会 302，那就必须走可直连地址或平台的服务 token。
- 虚拟滚动没做：`memo` 之后每帧只重渲染一格，收益不足以引入行高测量与滚动同步。

---

## 11. 改完之后

1. 跑对应测试套件（§9），全绿再谈提交。
2. 行为变了就改 `README.md`；**结构**变了（新模块、新路由、新符号、新预算常量）就改这份
   索引，否则下一个人会按旧地图找路。
3. 有新的性能判断，追加到 `docs/performance-review.md`，写清"测了什么、数字多少"。
4. 提交信息沿用现有风格：`type(scope): 一句话`，正文说明为什么。
