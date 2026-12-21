/**
 * Browser half of the JupyterLab plugin: the notebook panel in the right sidebar.
 *
 * Served as-is to the page, so this file is a plain script in the harness's lazy-CJS module format:
 * it registers a factory with `window.__ModuleLoader__`, and only `react` and the slots/locale
 * services are available to it. No build step, no JSX, no client packages — styling uses the
 * theme's own custom properties so the panel follows light and dark themes.
 *
 * The notebook panel only selects a server. Jupyter Manager owns the connection list and form.
 * The connection form is the one place a credential exists on this side
 * of the wire — it lives in that form, goes only into the body of `connectServer`, and is cleared
 * when the form closes. It is never written to a draft, to `sessionStorage`, or to a URL.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-jupyterlab',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Implementation id: names the tab type and keys both slot registrations. */
    const TYPE_ID = '@local/dsh-jupyterlab/notebook'
    /** Kind the tab is opened by. */
    const KIND = 'jupyter-notebook'
    /** Locale namespace. */
    const NS = 'jupyterlab'
    /**
     * The host route the panel talks to, written document-relative: shipped clients do the same so
     * the request still resolves when the app is served under a path prefix.
     */
    const ROUTE = 'api/jupyterlab/notebook'
    /**
     * The output stream, same base as {@link ROUTE}.
     *
     * Running a cell answers immediately and the output arrives here, so a cell that prints for a
     * minute shows its first line after a second instead of a blank box.
     */
    const STREAM_ROUTE = 'api/jupyterlab/notebook/stream'
    /**
     * The notebook as a file.
     *
     * A plain link rather than a command: the browser's own save dialog, the server's own file
     * name, and no multi-megabyte JSON body travelling back through the client.
     */
    const DOWNLOAD_ROUTE = 'api/jupyterlab/notebook/download'
    /**
     * Where unsaved edits are parked across a reload.
     *
     * `sessionStorage`, not `localStorage`: a draft belongs to this tab. It survives F5 and a
     * crashed renderer, and it dies with the tab — the alternative leaves someone's abandoned
     * half-written cell waiting behind a cell id that no longer exists in a later session.
     */
    const DRAFT_PREFIX = 'dshj:draft:'
    /**
     * How often a visible panel asks whether anything changed.
     *
     * The stream pushes every change the model makes, so the poll exists only to repair a dropped
     * connection and to pick up the kernel row. While the stream is up it is a slow safety net;
     * without one it is the only way the panel learns anything.
     */
    const POLL_INTERVAL_MS = 4000
    const POLL_INTERVAL_LIVE_MS = 15000

    /**
     * The revision each panel has already rendered, keyed by session id.
     *
     * Module-level rather than a ref so the poll code stays honest about what it holds, and so a
     * remount does not resend a whole notebook when nothing changed.
     */
    const panelRevisions = new Map()

    const en = {
      taskPreview: 'Preview', taskChat: 'Open conversation', taskOpen: 'Open notebook', taskLocate: 'Show running cell',
      taskUngrouped: 'Ungrouped', taskProject: 'DSH project', taskDetails: 'Details', taskMirror: 'Local mirror', taskLive: 'DSH snapshot',
      taskExpand: 'Expand', taskShrink: 'Restore', taskPrev: 'Previous cells', taskNext: 'Next cells',
      taskCopy: 'Copy', taskCopied: 'Copied', copyFailed: 'Copy failed. Select the path to copy it manually.',
      taskClipped: 'Preview shortened. Open the notebook to see more.', taskDrafts: 'Unsaved drafts are excluded.',
      taskChanged: 'Remote file changed or missing. Showing the DSH copy.', taskUpdated: 'Updated', taskElapsed: 'Elapsed',
      taskSession: 'Session', taskSharedBusy: 'Kernel busy',
      terminal: 'Terminal', hideTerminal: 'Hide terminal', resizeTerminal: 'Resize terminal', termFailed: 'Could not load the terminal. Restart Harness and refresh.',
      taskNav: 'Jupyter Manager', taskTitle: 'Jupyter Manager', taskServer: 'Server', taskSearch: 'Search projects, conversations, notebooks or kernels',
      taskBooks: 'Notebook tasks', taskKernels: 'Server kernels', taskType: 'Kernel type',
      taskNew: 'Start standalone kernel', taskIdle: 'Idle', taskStarting: 'Starting', taskStopped: 'Stopped',
      taskRefresh: 'Refresh', taskStop: 'Stop run', taskStart: 'Start kernel', taskRun: 'Run notebook',
      taskConfirm: 'Confirm', taskShutdown: 'Shut down', taskCells: 'code cells', taskClients: 'connections',
      taskRunHint: 'Run saved code in order until an error occurs? Unsaved drafts are excluded.',
      taskSwitchHint: 'Switch the conversation to this notebook and run saved code until an error occurs? Unsaved drafts are excluded.',
      taskInterruptHint: 'Stop the sequence and interrupt this shared kernel? Other clients may be affected.',
      taskRestartHint: 'Restart this kernel? All attached notebooks will lose in-memory variables.',
      taskShutdownHint: 'Shut down this kernel? All attached notebooks will lose in-memory variables.',
      taskNoServer: 'Use Manage servers to add a connection.', taskNoBooks: 'No open DSH notebooks on this server.',
      taskNoKernels: 'No running kernels.', taskNoMatch: 'No matches.', taskWorking: 'Updating…',
      tasksOffline: 'Restart DeepSeek Harness to load the task manager.',
      title: 'Notebook',
      open: 'Notebook',
      openLabel: 'Open the Jupyter notebook panel',
      addCell: '+ Cell',
      cellCount: 'cells',
      cellSingle: 'cell',
      run: 'Run',
      runHint: 'Run this cell (Shift+Enter)',
      remove: 'Delete',
      up: 'Up',
      down: 'Down',
      done: 'Done',
      editHint: 'Double-click to edit',
      empty: 'No cells yet.',
      restart: 'Restart kernel',
      interrupt: 'Interrupt',
      clearOutputs: 'Clear outputs',
      loading: 'Loading notebook…',
      retry: 'Retry',
      noKernel: 'no kernel',
      kernel: 'kernel',
      running: 'running…',
      placeholder: 'Write code, then press Shift+Enter to run it.',
      toggleKind: 'Switch between a code cell and a markdown cell',
      render: 'Render',
      mdPlaceholder: 'Markdown: write prose, then press Shift+Enter to render it.',
      syncLabel: 'queued',
      syncMode: 'Context sync', smart: 'Smart', compact: 'Compact', off: 'Off',
      smartHelp: 'Includes code and output excerpts.',
      compactHelp: 'Only run status and errors. Errors may contain code.',
      syncHelp: 'Changing modes clears the queue.',
      previewText: 'Next message', removeNote: 'Remove from queue', draftLabel: 'Unsaved', unexecuted: 'Modified · not run',
      clearEvery: 'Clear all outputs',
      projectTitle: 'Remote project', projectPath: 'Project folder', setProject: 'Use folder',
      openRemote: 'Open copy', remoteFile: 'Notebook path', saveRemote: 'Save now', copyRemote: 'Save a copy',
      projectHelp: 'Paths start at the Jupyter file browser root. Changing folders affects all pages on this server in this session on their next run. Opened files become separate copies.',
      projectDraft: 'Save cell drafts before saving the notebook.',
      remoteLocal: 'Local only', remotePending: 'Pending', remoteSaving: 'Saving…', remoteSaved: 'Saved',
      remoteError: 'Save failed', remoteConflict: 'Remote file changed. Save a copy to keep both.',
      restartHost: 'Restart DSH after pending changes are delivered to enable sync controls and Run all with drafts.',
      actions: 'Edited|Running|Ran|Rendered|Added|Deleted|Cleared output|Cleared all outputs|Reset|Imported|Renamed|Closed|Deleted notebook|Switched|Created|Connected|Bound server|Forgot server|Kernel action',
      outcomes: 'Success|Error|Timed out|Interrupted|Disconnected|Aborted',
      syncHint: 'These panel changes are handed to the agent at its next step.',
      notesTitle: 'Queued for the agent',
      discardNotes: 'Discard',
      agent: 'Agent',
      agentCell: 'Run by the agent in the shared kernel',
      runAll: 'Run all',
      runAllHint: 'Run every code cell, top to bottom',
      stopRunAll: 'Stop',
      stopRunAllHint: 'Interrupt the running cell and stop the sequence',
      exportIpynb: 'Export',
      exportHint: 'Download this notebook as a .ipynb file',
      importIpynb: 'Import',
      importHint: 'Replace this notebook with a .ipynb file',
      importBad: 'That file is not JSON — a notebook is a .ipynb file.',
      insertBelow: 'Insert a cell below',
      showMore: 'Show more',
      showLess: 'Show less',
      dismiss: 'Dismiss',
      cellLabel: 'Cell',
      outputLabel: 'Cell output',
      toCode: 'Turn this into a code cell',
      toMarkdown: 'Turn this into a markdown cell',
      editorHint: 'Shift+Enter runs · Ctrl/Cmd+Enter runs in place · Tab indents · Esc leaves',
      changed: 'Changed',
      changedByAgent: 'The agent changed this cell',
      keepChange: 'Keep',
      undoChange: 'Undo',
      notebookPicker: 'Notebook in this session',
      newNotebook: '+ New',
      manageNotebook: 'Manage notebook',
      renameNotebook: 'Rename',
      closeNotebook: 'Close notebook',
      closedNotebooks: 'Reopen closed notebooks',
      deleteNotebook: 'Delete notebook',
      confirmDelete: 'Delete this notebook and its drafts? This cannot be undone. Remote files and kernels are unchanged.',
      confirmNotebookDelete: 'Delete permanently',
      newNotebookHint: 'Start another notebook in this session',
      // The picker binds this page. Connection changes belong to Jupyter Manager.
      serverPicker: 'Jupyter server for this notebook',
      serverNotConnected: 'not connected',
      manageServers: 'Manage servers', addServer: 'Add server', confirmForget: 'Confirm removal',
      connectionsTitle: 'Jupyter servers',
      noServers: 'No server connected.',
      forgetServer: 'Forget',
      forgetServerHint: 'Disconnect this server; its notebooks show as not connected',
      serverName: 'Name',
      serverNamePlaceholder: 'e.g. local / GPU box',
      serverUrl: 'Server address',
      urlPlaceholder: 'http://host:9002/lab',
      authModeLabel: 'Authentication',
      authToken: 'Token',
      authPassword: 'Password',
      authCookie: 'Proxy cookie only',
      authNone: 'No auth',
      tokenPlaceholder: 'token',
      passwordPlaceholder: 'password',
      // A deployment behind an SSO/access proxy answers every unauthenticated path with a redirect,
      // so neither a token nor Jupyter's password ever reaches the server. The browser is signed in;
      // pasting the Cookie header it sends is what lets this host process do the same.
      proxyCookie: 'Proxy cookie (optional)',
      proxyCookiePlaceholder: 'Cookie header from a signed-in browser, e.g. accessproxy_session=…; apdid=…',
      proxyCookieHint: 'For Jupyter behind an SSO/access proxy (a gateway that redirects to a login page): open the address in your browser, sign in, then copy the Cookie request header from DevTools → Network and paste it here. It can be the only credential, or ride along with a token/password.',
      connect: 'Connect',
      save: 'Save',
      cancel: 'Cancel',
      close: 'Close',
      editServer: 'Edit',
      editServerHint: 'Change the server name or credential',
      editing: 'Editing',
      keepCurrent: 'leave blank to keep the current value',
    }
    const zh = {
      taskPreview: '预览', taskChat: '打开原对话', taskOpen: '打开 Notebook', taskLocate: '定位运行格',
      taskUngrouped: '未分组', taskProject: 'DSH 项目', taskDetails: '详细信息', taskMirror: '本地镜像', taskLive: 'DSH 当前内容',
      taskExpand: '放大预览', taskShrink: '还原预览', taskPrev: '上一组单元格', taskNext: '下一组单元格',
      taskCopy: '复制', taskCopied: '已复制', copyFailed: '复制失败，请选中路径手动复制。',
      taskClipped: '预览已截断，打开 Notebook 可查看更多。', taskDrafts: '预览不含未保存的草稿。',
      taskChanged: '远程文件已变更或被移除，当前显示 DSH 副本。', taskUpdated: '更新于', taskElapsed: '已运行',
      taskSession: '会话', taskSharedBusy: '内核忙',
      terminal: '终端', hideTerminal: '隐藏终端', resizeTerminal: '调整终端高度', termFailed: '终端加载失败，请重启 Harness 并刷新页面。',
      taskNav: 'Jupyter管理', taskTitle: 'Jupyter 管理', taskServer: '服务器', taskSearch: '搜索项目、对话、Notebook 或内核',
      taskBooks: 'Notebook 任务', taskKernels: '服务器内核', taskType: '内核类型',
      taskNew: '启动独立内核', taskIdle: '空闲', taskStarting: '启动中', taskStopped: '未启动',
      taskRefresh: '刷新', taskStop: '停止运行', taskStart: '启动内核', taskRun: '运行 Notebook',
      taskConfirm: '确认', taskShutdown: '关闭内核', taskCells: '个代码格', taskClients: '个连接',
      taskRunHint: '将按顺序执行已保存的代码，出错即停。未保存的草稿不参与运行。继续吗？',
      taskSwitchHint: '将把原会话切换到此 Notebook 并运行已保存的代码，出错即停。未保存的草稿不参与运行。继续吗？',
      taskInterruptHint: '将停止后续单元格并中断共享内核，可能影响其他连接。继续吗？',
      taskRestartHint: '重启将清空内存变量，所有连接到此内核的 Notebook 都会受影响。继续吗？',
      taskShutdownHint: '关闭将清空内存变量，所有连接到此内核的 Notebook 都会受影响。继续吗？',
      taskNoServer: '点击「管理服务器」添加连接。', taskNoBooks: '此服务器暂无打开的 DSH Notebook。',
      taskNoKernels: '暂无运行中的内核。', taskNoMatch: '没有匹配的任务。', taskWorking: '正在处理…',
      tasksOffline: '请重启 DeepSeek Harness 以加载任务管理。',
      title: 'Notebook',
      open: 'Notebook',
      openLabel: '打开 Jupyter Notebook 面板',
      addCell: '+ 单元格',
      cellCount: '个单元格',
      cellSingle: '个单元格',
      run: '运行',
      runHint: '运行此单元格（Shift+Enter）',
      remove: '删除',
      up: '上移',
      down: '下移',
      done: '完成',
      editHint: '双击编辑',
      empty: '还没有单元格。',
      restart: '重启内核',
      interrupt: '中断',
      clearOutputs: '清空输出',
      loading: '正在加载 Notebook…',
      retry: '重试',
      noKernel: '未启动内核',
      kernel: '内核',
      running: '运行中…',
      placeholder: '写代码，然后按 Shift+Enter 运行。',
      toggleKind: '在代码单元格与 markdown 单元格之间切换',
      render: '渲染',
      mdPlaceholder: 'Markdown：写正文，然后按 Shift+Enter 渲染。',
      syncLabel: '条待同步',
      syncMode: '上下文同步', smart: '智能', compact: '精简', off: '关闭',
      smartHelp: '包含代码和输出摘录',
      compactHelp: '仅发执行状态和错误（可能含代码）',
      syncHelp: '切换模式会清空待发送内容。',
      previewText: '下一步将发送的正文', removeNote: '从队列移除', draftLabel: '未保存', unexecuted: '已修改 · 未运行',
      clearEvery: '清空全部输出',
      projectTitle: '远程项目', projectPath: '项目目录', setProject: '使用此目录',
      openRemote: '打开副本', remoteFile: 'Notebook 路径', saveRemote: '立即保存', copyRemote: '另存副本',
      projectHelp: '路径相对 Jupyter 文件浏览器根目录。切换目录会影响本会话在该服务器的所有页面，下次运行时生效。打开远程文件会新建副本。',
      projectDraft: '请先保存单元格草稿，再保存 Notebook。',
      remoteLocal: '仅本地', remotePending: '待保存', remoteSaving: '保存中…', remoteSaved: '已保存',
      remoteError: '保存失败', remoteConflict: '远程文件已变更，请另存副本以保留两个版本。',
      restartHost: '请在待同步记录交付后重启 DSH，以启用同步设置和带草稿的全部运行。',
      actions: '已编辑|运行中|已运行|已渲染|已添加|已删除|已清空输出|已清空全部输出|已重置|已导入|已重命名|已关闭|已删除 Notebook|已切换|已新建|已连接|已绑定服务器|已移除服务器|内核操作',
      outcomes: '成功|错误|超时|已中断|已断开|已取消',
      syncHint: '这些面板改动会在 agent 下一步时一并交给它。',
      notesTitle: '待交给 agent',
      discardNotes: '丢弃',
      agent: '模型',
      agentCell: '由 agent 在共享内核中运行',
      runAll: '全部运行',
      runAllHint: '自上而下运行所有代码单元格',
      stopRunAll: '停止',
      stopRunAllHint: '中断当前单元格并停止后续',
      exportIpynb: '导出',
      exportHint: '把当前 Notebook 下载为 .ipynb 文件',
      importIpynb: '导入',
      importHint: '用 .ipynb 文件替换当前 Notebook',
      importBad: '这个文件不是 JSON —— Notebook 是 .ipynb 文件。',
      insertBelow: '在下方插入单元格',
      showMore: '展开',
      showLess: '收起',
      dismiss: '关闭',
      cellLabel: '单元格',
      outputLabel: '单元格输出',
      toCode: '转为代码单元格',
      toMarkdown: '转为 markdown 单元格',
      editorHint: 'Shift+Enter 运行 · Ctrl/Cmd+Enter 原地运行 · Tab 缩进 · Esc 退出编辑',
      changed: '有改动',
      changedByAgent: '模型改写了这个单元格',
      keepChange: '保留',
      undoChange: '撤销',
      notebookPicker: '本会话中的 Notebook',
      newNotebook: '+ 新建',
      manageNotebook: '管理 Notebook',
      renameNotebook: '重命名',
      closeNotebook: '关闭 Notebook',
      closedNotebooks: '重新打开已关闭的 Notebook',
      deleteNotebook: '删除 Notebook',
      confirmDelete: '删除当前 Notebook 和草稿？此操作不可撤销，远端文件和内核不受影响。',
      confirmNotebookDelete: '确认删除',
      newNotebookHint: '在本会话中再开一个 Notebook',
      serverPicker: '当前 Notebook 使用的 Jupyter 服务器',
      serverNotConnected: '未连接',
      manageServers: '管理服务器', addServer: '新增服务器', confirmForget: '确认移除',
      connectionsTitle: 'Jupyter 服务器',
      noServers: '还没有连接服务器。',
      forgetServer: '移除',
      forgetServerHint: '移除这个连接；绑定它的 Notebook 会显示为未连接',
      serverName: '名称',
      serverNamePlaceholder: '例如 本地 / GPU',
      serverUrl: '服务器地址',
      urlPlaceholder: 'http://host:9002/lab',
      authModeLabel: '认证方式',
      authToken: '令牌',
      authPassword: '密码',
      authCookie: '仅代理 Cookie',
      authNone: '无认证',
      tokenPlaceholder: 'token',
      passwordPlaceholder: '密码',
      proxyCookie: '代理 Cookie（可选）',
      proxyCookiePlaceholder: '从已登录浏览器复制来的 Cookie 头，例如 accessproxy_session=…; apdid=…',
      proxyCookieHint: '用于 SSO/访问代理后面的 Jupyter（会把你重定向到登录页的那种网关）：在浏览器里打开该地址并登录，然后从 DevTools → Network 复制请求的 Cookie 头贴到这里。它可以是唯一的凭据，也可以和 token/密码一起用。',
      connect: '连接',
      save: '保存',
      cancel: '取消',
      close: '关闭',
      editServer: '编辑',
      editServerHint: '修改服务器名称或凭据',
      editing: '正在编辑',
      keepCurrent: '留空则保持当前值不变',
    }

    // Draw at one stroke weight with the surrounding control's foreground colour.
    const ICONS = {
      eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
      expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
      shrink: 'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
      x: 'M5 5l14 14M19 5 5 19',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
      notebook: 'M5 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v18m4-13h4',
      server: 'M5 4h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm0 9h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM7 7.5h.5M7 16.5h.5',
      settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm6 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
      play: 'M7 5.5Q7 4 8.4 4.8L19 11.2Q20.3 12 19 12.8L8.4 19.2Q7 20 7 18.5Z',
      stop: 'M6 6h12v12H6Z',
      restart: 'M4 10a8 8 0 1 1 1.2 6.5M4 4v6h6',
      import: 'M12 15V3m-5 5 5-5 5 5M4 14v5q0 2 2 2h12q2 0 2-2v-5',
      export: 'M12 3v12m-5-5 5 5 5-5M4 14v5q0 2 2 2h12q2 0 2-2v-5',
      plus: 'M5 12h14M12 5v14',
      up: 'M5 15l7-7 7 7',
      down: 'M5 9l7 7 7-7',
      check: 'M5 12l4 4L19 6',
      folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
      clearAll: 'M4 5h16M4 10h16M4 15h7m4 0 6 6m0-6-6 6',
      terminal: 'M6 2.5h12a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1-3.5 3.5H6A3.5 3.5 0 0 1 2.5 18V6A3.5 3.5 0 0 1 6 2.5ZM7 9l3 3-3 3m6 0h4',
      clear: 'M4 15 14 5q1.5-1.5 3 0l3 3q1.5 1.5 0 3L10 21H8l-4-4q-1-1 0-2ZM9 10l7 7m-6 4h11',
      remove: 'M3 6h18M9 6V3h6v3M6 6l1 13q0 2 2 2h6q2 0 2-2l1-13m-8 4v7m4-7v7',
      result: 'M5 5v7q0 3 3 3h11m-5-5 5 5-5 5',
    }

    function icon(name, size = 16) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        fill: name === 'play' || name === 'stop' ? 'currentColor' : 'none',
      }, h('path', { d: ICONS[name] }))
    }

    // Keep the host mounted when collapsed. Only a different server/session owns a new shell view.
    function TerminalPane({ t, server, visible, hide }) {
      const host = React.useRef(null)
      const onShow = React.useRef(null)
      const [height, setHeight] = React.useState(42)
      const [failed, setFailed] = React.useState(false)
      const title = t('terminal')
      React.useEffect(() => {
        const controller = new AbortController()
        const route = new URL('api/jupyterlab/terminal', document.baseURI)
        import(route.href + '?file=terminal-ui.mjs').then(async ui => {
          if (controller.signal.aborted) return
          const show = await ui.openTerminal(host.current, route, server, title, controller.signal, hide)
          if (!controller.signal.aborted) {
            onShow.current = show
            show()
          }
        }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
        return () => { onShow.current = null; controller.abort() }
      }, [server, title, hide])
      React.useEffect(() => { if (visible) onShow.current?.() }, [visible])
      function resize(value) { setHeight(Math.max(25, Math.min(80, Math.round(value)))) }
      return h('section', {
        className: 'dshj-terminal', hidden: !visible, 'aria-label': title,
        style: { flexBasis: height + '%' },
      }, h('div', {
        className: 'dshj-split', role: 'separator', tabIndex: 0, 'aria-label': t('resizeTerminal'),
        'aria-valuemin': 25, 'aria-valuemax': 80, 'aria-valuenow': height,
        onPointerDown: e => e.currentTarget.setPointerCapture(e.pointerId),
        onPointerMove: e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const pane = e.currentTarget.parentElement
          resize(100 * (pane.getBoundingClientRect().bottom - e.clientY) / pane.parentElement.clientHeight)
        },
        onKeyDown: e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          resize(height + (e.key === 'ArrowUp' ? 5 : -5))
        },
      }), failed ? h('div', { role: 'alert' }, t('termFailed'))
        : h('div', { ref: host, style: { flex: 1, minHeight: 0 } }))
    }

    function actionButton(name, label, onClick, disabled = false) {
      return h('button', {
        type: 'button', className: 'dshj-btn dshj-tool', 'data-tool': name,
        title: label, 'aria-label': label, disabled, onClick,
      }, icon(name))
    }

    /** Panel styles: theme tokens only, so light and dark both come out right. */
    const CSS = `
.dshj-root {
  --j-accent:var(--dsw-alias-link,var(--dsw-alias-brand-primary));
  --j-tint:color-mix(in srgb,var(--j-accent) 13%, transparent);
  --j-muted:var(--dsw-alias-label-secondary);
  --j-line:var(--dsw-alias-border-l1);
  --j-hover:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));
  --j-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  display:flex; flex-direction:column; container-type:inline-size; height:100%; min-height:0; overflow:hidden;
  color:var(--dsw-alias-label-primary); font:13px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;
}
.dshj-terminal { flex:0 1 auto; min-height:min(160px,50%); max-height:80%; overflow:hidden; }
.dshj-terminal:not([hidden]) { display:flex; flex-direction:column; }
.dshj-terminal[hidden] { display:none; }
.dshj-split { flex:none; height:8px; cursor:row-resize; touch-action:none; background:var(--j-line); }
.dshj-split::before { content:""; display:block; width:42px; height:3px; margin:2px auto; border-radius:3px; background:var(--j-muted); }
.dshj-split:hover::before,.dshj-split:focus-visible::before { background:var(--j-accent); }
.dshj-root.dshj-tasks {
  --task-base:var(--dsw-alias-bg-base);
  --task-card:var(--dsw-alias-bg-layer-1,var(--task-base));
  --task-surface:color-mix(in srgb,var(--j-accent) 6%,var(--task-card));
  --task-border:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);
  --task-field:color-mix(in srgb,var(--dsw-alias-label-primary) 19%,transparent);
  --task-shadow:0 2px 5px color-mix(in srgb,var(--dsw-alias-label-primary) 2%,transparent),0 12px 36px color-mix(in srgb,var(--dsw-alias-label-primary) 3%,transparent);
  background:color-mix(in srgb,var(--j-accent) 2.5%,var(--task-base));
  --task-detail:color-mix(in srgb,var(--j-muted) 85%,var(--dsw-alias-label-primary));
  box-sizing:border-box; overflow:auto; width:100%; font-size:13px; font-weight:400; line-height:1.5;
  font-variant-numeric:tabular-nums; text-rendering:optimizeLegibility;
}
.dshj-task-content { box-sizing:border-box; margin:0 auto; width:min(100%,1180px); padding:clamp(24px,4cqw,48px) clamp(20px,4cqw,48px) 48px; }
.dshj-tasks h1 { margin:0; font-size:28px; font-weight:500; line-height:1.2; letter-spacing:-.65px; }
.dshj-task-header { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:26px; flex-wrap:wrap; }
.dshj-task-title { display:flex; align-items:center; gap:12px; min-width:0; }
.dshj-task-title > .dshj-task-glyph { width:44px; height:44px; border-radius:13px; }
.dshj-task-header-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.dshj-tasks h2 { margin:0; display:flex; align-items:center; gap:9px; font-size:16px; line-height:1.4; font-weight:500; letter-spacing:-.2px; }
.dshj-tasks h2 span { min-width:22px; padding:1px 6px; box-sizing:border-box; text-align:center; color:var(--task-detail); background:var(--task-surface); border-radius:12px; font-size:11.5px; font-weight:400; letter-spacing:0; }
.dshj-tasks .dshj-task-heading { margin:28px 0 12px; }
.dshj-tasks .dshj-task-bar { margin:0 0 24px; gap:12px; }
.dshj-task-bar label { display:flex; align-items:center; gap:8px; padding:0 12px; border-radius:10px; min-width:0; height:40px; background:var(--task-card); border:1px solid var(--task-border); color:var(--j-muted); }
.dshj-task-bar label:last-child { flex:1 1 280px; max-width:440px; }
.dshj-task-bar label:focus-within { box-shadow:0 0 0 2px var(--j-accent); }
.dshj-tasks .dshj-task-bar :is(input,select):focus-visible { outline:none; }
.dshj-tasks .dshj-task-bar .dshj-input { padding:0; border:0; background:none; font-size:12px; font-weight:400; }
.dshj-tasks .dshj-picker { font-size:12px; font-weight:400; color:var(--dsw-alias-label-primary); padding:0 3px; height:30px; }
.dshj-task-bar .dshj-picker { font-size:13px; max-width:38cqw; }
.dshj-tasks .dshj-task-list { display:grid; grid-template-columns:auto minmax(0,1fr) auto auto; gap:0 18px; border:1px solid var(--task-border); border-radius:16px; overflow:hidden; background:var(--task-card); box-shadow:var(--task-shadow); }
.dshj-task-list .dshj-note { grid-column:1/-1; padding:28px; text-align:center; font-size:12px; }
.dshj-task-row { grid-column:1/-1; display:grid; grid-template-columns:subgrid; align-items:center; padding:16px 18px; min-height:72px; box-sizing:border-box; }
.dshj-task-row + .dshj-task-row { border-top:1px solid var(--task-border); }
.dshj-task-row:hover { background:color-mix(in srgb,var(--j-hover) 55%,transparent); }
.dshj-task-glyph { display:grid; place-items:center; width:34px; height:34px; border-radius:10px; color:var(--j-accent); background:var(--j-tint); }
.dshj-task-glyph[data-kind=server] { color:var(--task-detail); background:var(--task-surface); }
.dshj-task-copy { min-width:0; overflow-wrap:anywhere; }
.dshj-task-copy strong { display:block; font-size:14px; font-weight:450; line-height:1.4; letter-spacing:-.1px; }
.dshj-task-copy div { font-size:12px; font-weight:400; line-height:1.55; margin-top:3px; color:var(--task-detail); }
.dshj-task-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
.dshj-tasks .dshj-task-content .dshj-btn { gap:6px; min-height:30px; padding:5px 11px; border-radius:8px; font-size:12px; font-weight:400; line-height:20px; }
.dshj-tasks .dshj-btn:not(.dshj-btn-primary):not(:hover) { background:var(--task-surface); }
.dshj-tasks .dshj-task-header .dshj-btn:not(.dshj-btn-primary):not(:hover) { background:var(--task-card); border-color:var(--task-border); }
.dshj-task-state { color:var(--task-detail); font-size:11.5px; font-weight:400; display:inline-flex; gap:6px; align-items:center; justify-self:start; white-space:nowrap; border-radius:999px; background:var(--task-surface); padding:4px 9px; }
.dshj-task-state:before { content:''; width:7px; height:7px; background:var(--j-muted); border-radius:50%; }
.dshj-task-state[data-state=idle]:before { background:var(--dsw-alias-state-success-primary); }
.dshj-task-state[data-state=busy] { color:var(--j-accent); }
.dshj-task-state[data-state=busy]:before { background:currentColor; box-shadow:0 0 0 3px var(--j-tint); }
.dshj-task-state[data-state=starting]:before { background:var(--dsw-alias-state-warn-primary); }
.dshj-task-state[data-state=stopped]:before { background:transparent; box-shadow:inset 0 0 0 1px var(--j-muted); }
.dshj-tasks .dshj-task-danger { color:var(--dsw-alias-state-error-primary); }
.dshj-task-confirm { position:sticky; top:8px; z-index:2; display:grid; gap:8px; padding:18px; overflow-wrap:anywhere; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--j-line); border-radius:14px; box-shadow:0 6px 24px color-mix(in srgb,currentColor 8%,transparent); }
.dshj-task-confirm strong { font-size:14px; font-weight:500; }
.dshj-task-link { display:block; text-align:left; padding:0; border:0; color:inherit; background:none; font:inherit; cursor:pointer; overflow-wrap:anywhere; }
.dshj-task-link:not(:disabled):hover { color:var(--j-accent); text-decoration:underline; }
.dshj-task-link:disabled { cursor:default; }
.dshj-owner { display:flex; align-items:center; gap:5px; margin-top:4px; max-width:100%; font-size:12.5px; font-weight:400; }
.dshj-owner span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-task-row[data-selected=true] { background:var(--j-tint); }
.dshj-root.dshj-tasks[data-preview=true] { position:relative; flex-direction:row; overflow:hidden; }
.dshj-tasks[data-preview=true] .dshj-task-content { flex:1; min-width:0; overflow:auto; padding:26px 20px; container-type:inline-size; }
.dshj-preview { display:flex; flex-direction:column; box-sizing:border-box; min-width:0; width:46%; border-left:1px solid var(--j-line); outline:none; background:var(--dsw-alias-bg-base); font-size:12px; }
.dshj-preview > header,.dshj-preview > footer { padding:14px 18px; overflow-wrap:anywhere; }
.dshj-preview > header { border-bottom:1px solid var(--j-line); max-height:44%; overflow:auto; }
.dshj-preview > footer { border-top:1px solid var(--j-line); }
.dshj-preview strong { font-size:15px; font-weight:450; }
.dshj-preview .dshj-btn { font-size:12px; min-height:29px; padding:5px 9px; }
.dshj-preview-owner { margin:5px 0; }
.dshj-preview details { color:var(--task-detail); line-height:1.7; }
.dshj-preview summary { cursor:pointer; }
.dshj-preview-info { display:grid; grid-template-columns:80px minmax(0,1fr) auto; gap:8px; margin:4px 0; user-select:text; }
.dshj-preview-info button { color:var(--j-accent); }
.dshj-preview-body { background:var(--task-surface); overflow:auto; flex:1; padding:16px; user-select:text; }
.dshj-preview article { background:var(--task-card); border:1px solid var(--task-border); border-radius:11px; overflow:hidden; margin-bottom:14px; padding:12px; }
.dshj-preview article[data-running=true] { border-color:var(--j-accent); box-shadow:0 0 0 3px var(--j-tint); }
.dshj-preview-index { color:var(--task-detail); font:11px var(--j-mono); margin-bottom:8px; }
.dshj-preview article[data-running=true] .dshj-preview-index { color:var(--j-accent); }
.dshj-preview-output { border-top:1px solid var(--j-line); padding-top:10px; margin-top:10px; overflow:auto; }
.dshj-preview[data-wide=true] { position:absolute; inset:0; width:100%; border:0; z-index:4; }
.dshj-tasks:has(.dshj-preview[data-wide=true]) .dshj-task-content { visibility:hidden; }
@container (max-width:920px) {
  .dshj-tasks[data-preview=true] .dshj-task-content { display:none; }
  .dshj-preview { width:100%; border:0; }
}
@container (max-width:760px) {
  .dshj-tasks .dshj-task-list { grid-template-columns:auto minmax(0,1fr) auto; column-gap:12px; }
  .dshj-task-row { padding:13px; row-gap:10px; }
  .dshj-task-row .dshj-task-actions { grid-column:2/-1; }
}
@container (max-width:540px) {
  .dshj-tasks h1 { font-size:21px; }
  .dshj-task-bar label,.dshj-task-bar label:last-child { flex:1 1 100%; }
  .dshj-task-bar .dshj-picker { flex:1; max-width:100%; }
  .dshj-task-row .dshj-task-actions { grid-column:1/-1; }
}

.dshj-root svg { flex:none; display:block; }
.dshj-bar { display:grid; flex:none; padding:10px 14px; gap:8px; border-bottom:1px solid var(--j-line); }
.dshj-row,.dshj-group,.dshj-status { display:flex; align-items:center; min-width:0; }
.dshj-row { gap:10px; justify-content:space-between; flex-wrap:wrap; }
.dshj-group { gap:3px; }
.dshj-document { flex:1 1 45%; }
.dshj-document > svg { color:var(--j-accent); }
.dshj-picker,.dshj-auth-picker { display:flex; align-items:center; gap:5px; }
.dshj-document .dshj-picker { font-size:13px; }
.dshj-auth-picker { justify-content:space-between; cursor:pointer; }
.dshj-tasks .dshj-pages { margin-bottom:12px; }
.dshj-tasks .dshj-task-bar:has(+ .dshj-pages) { margin-bottom:6px; }
.dshj-document .dshj-picker svg { color:var(--j-muted); }
.dshj-pages { min-width:0; max-height:min(190px,30vh); overflow:auto; overscroll-behavior:contain; padding:3px; border:1px solid var(--j-line); border-radius:9px; }
.dshj-pages button { display:flex; align-items:center; gap:8px; width:100%; padding:5px 9px; font:inherit; font-size:12px; color:inherit; background:transparent; border:0; border-radius:6px; cursor:pointer; }
.dshj-pages button:hover { background:var(--j-hover); }
.dshj-pages button[aria-current=true] { color:var(--j-accent); background:var(--j-tint); }
.dshj-pages button:focus-visible { outline-offset:-2px; }
.dshj-pages span,.dshj-picker span,.dshj-auth-picker span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-pages span { flex:1; text-align:left; }
.dshj-pages small { display:block; color:var(--j-muted); padding:6px 9px 3px; margin-top:3px; border-top:1px solid var(--j-line); }
.dshj-host { flex:0 1 auto; max-width:49%; color:var(--j-muted); }
.dshj-actions { justify-content:flex-start; }
.dshj-execution::before { content:""; height:15px; width:1px; background:var(--j-line); margin-right:6px; }
.dshj-files { margin-left:auto; }
.dshj-status { flex:none; gap:10px; padding:6px 14px; border-top:1px solid var(--j-line); font-size:11px; color:var(--j-muted); font-variant-numeric:tabular-nums; }
.dshj-root :is(button,select,a,input):focus-visible { outline:2px solid var(--j-accent); outline-offset:1px; }
.dshj-status .dshj-tool { flex:none; height:22px; width:24px; }
.dshj-status .dshj-tool[aria-expanded=true] { color:var(--j-accent); background:var(--j-tint); }
.dshj-kernel { color:var(--dsw-alias-label-secondary); font-size:12px; flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-sync { flex:0 0 auto; font:inherit; font-size:11px; line-height:16px; padding:0 6px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background:transparent; color:var(--dsw-alias-label-secondary); white-space:nowrap; cursor:pointer; }
.dshj-sync:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-label-secondary); }
/* A session holds several notebooks; the picker is the only way between them. */
.dshj-picker { min-width:0; max-width:18em; height:28px; font:inherit; font-weight:600; font-size:14px; padding:0 4px; border-radius:7px; border:0; background:transparent; color:inherit; cursor:pointer; text-overflow:ellipsis; }
.dshj-picker:hover { background:var(--j-hover); color:var(--dsw-alias-label-primary); }
.dshj-server { font-weight:400; font-size:12px; max-width:15em; }
.dshj-server[disabled] { cursor:default; opacity:.7; }
/* A page bound to a server that is no longer connected: the kernel row says so in the error colour,
   because a run on it will fail and the reason belongs on screen before the click. */
.dshj-server-off { color:var(--dsw-alias-state-error-primary); }
.dshj-new { flex:none; }
.dshj-project { display:flex; align-items:center; gap:7px; padding:5px 14px; background:transparent; color:var(--j-muted); border:0; border-top:1px solid var(--j-line); font:inherit; font-size:11px; cursor:pointer; text-align:left; }
.dshj-project:hover { background:var(--j-hover); }
.dshj-project span:first-of-type { flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-project-panel { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:7px; overflow-wrap:anywhere; }
.dshj-project-panel > small,.dshj-project-panel > div { grid-column:1/-1; line-height:1.5; }
.dshj-manage { display:flex; align-items:center; flex-wrap:wrap; gap:6px; overflow-wrap:anywhere; }
.dshj-manage .dshj-input { flex:1 1 10em; }
.dshj-manage .dshj-btn.dshj-delete { color:var(--dsw-alias-state-error-primary); }
.dshj-notes { min-height:0; overflow:auto; max-height:60%; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); padding:8px 10px; font-size:12px; }
.dshj-notes-head { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.dshj-notes-head > span { flex:auto; font-size:13px; font-weight:500; }
.dshj-notes-head .dshj-picker { font:inherit; padding:0 8px; background:var(--j-tint); color:var(--j-accent); }
.dshj-notes-head .dshj-picker:hover { background:var(--j-hover); }
.dshj-sync-guide { display:grid; grid-template-columns:max-content 1fr; gap:4px 12px; margin:7px 0 4px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.dshj-sync-guide dt { color:var(--dsw-alias-label-primary); }
.dshj-sync-guide dd { margin:0; overflow-wrap:anywhere; }
.dshj-sync-warning { margin:6px 0 8px; }
.dshj-preview { font:11px/1.55 ui-monospace,monospace; white-space:pre-wrap; overflow-wrap:anywhere; padding:8px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); user-select:text; }
.dshj-note-row { display:flex; justify-content:space-between; align-items:center; gap:6px; overflow-wrap:anywhere; padding:4px 0; border-top:1px dashed var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); }
/* Keep selection and editing in a single settings pane. The list has a tinted
   surface, while credential fields follow the host's native base color. */
.dshj-connections-grid {
  display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.08fr);
  background:var(--task-card); border:1px solid var(--task-border);
  border-radius:20px; overflow:hidden; box-shadow:var(--task-shadow);
}
.dshj-connection-card { container-type:inline-size; min-width:0; padding:26px; }
.dshj-connection-card:first-child {
  background:var(--task-surface); border-inline-end:1px solid var(--task-border);
}
.dshj-connection-card > h2 { overflow-wrap:anywhere; margin-bottom:22px; font-size:17px; }
.dshj-connection-card h2 span { background:var(--task-card); color:var(--task-detail); }
.dshj-connection-card > .dshj-conn-form { margin:0; padding:0; gap:19px 14px; border:0; }
.dshj-connection-card .dshj-field { gap:7px; }
.dshj-connection-card .dshj-field-label { font-size:13px; font-weight:400; color:var(--dsw-alias-label-primary); }
.dshj-connection-card .dshj-input {
  font-size:13px; min-height:40px; border-radius:10px; padding:9px 12px;
  background:var(--task-base); border-color:var(--task-field); box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-label-primary) 3%,transparent);
}
.dshj-connection-card .dshj-input:hover:not(:disabled) { border-color:var(--j-muted); }
.dshj-tasks .dshj-connection-card .dshj-input:focus-visible {
  outline:none; border-color:var(--j-accent); box-shadow:0 0 0 3px var(--j-tint);
}
.dshj-connection-card .dshj-input:disabled { background:var(--task-surface); color:var(--task-detail); border-color:transparent; }
.dshj-connection-card .dshj-cookie { min-height:82px; }
.dshj-connection-card .dshj-conn-actions { padding-top:3px; gap:10px; }
.dshj-tasks .dshj-conn-actions .dshj-btn { min-width:76px; min-height:34px; }
.dshj-tasks .dshj-conn-actions .dshj-btn-primary { order:1; background:color-mix(in srgb,var(--j-accent) 85%,var(--dsw-alias-label-primary)); color:var(--task-base); }
.dshj-tasks .dshj-conn-actions .dshj-btn-primary:hover:not(:disabled) { background:color-mix(in srgb,var(--j-accent) 70%,var(--dsw-alias-label-primary)); }
.dshj-connection-card .dshj-conn-list { gap:10px; }
.dshj-connection-card .dshj-conn-empty { margin:0; padding:24px 20px; text-align:center; border-top:1px solid var(--task-border); }
.dshj-connection-card .dshj-server-row { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:10px 12px; padding:15px; background:var(--task-card); border:1px solid var(--task-border); border-radius:13px; align-items:center; }
.dshj-connection-card .dshj-server-row[data-editing=true] { border-color:var(--j-accent); box-shadow:0 0 0 2px var(--j-tint); }
.dshj-server-row .dshj-task-glyph[data-kind=server] { color:var(--j-accent); background:var(--j-tint); }
.dshj-tasks .dshj-server-row .dshj-btn:not(:hover) { background:transparent; }
.dshj-tasks .dshj-server-row .dshj-btn:not(.dshj-task-danger) { color:var(--j-accent); }
.dshj-tasks .dshj-server-row .dshj-task-actions .dshj-btn { padding:4px 7px; }
.dshj-connection-card .dshj-server-name { font-size:14px; font-weight:450; }
.dshj-connection-card .dshj-server-url { font-size:12px; margin-top:3px; }
@container (max-width:420px) {
  .dshj-connection-card .dshj-server-row { grid-template-columns:auto minmax(0,1fr); }
  .dshj-server-row .dshj-task-actions { grid-column:2; justify-content:flex-start; }
}
.dshj-server-row .dshj-task-actions { max-width:240px; }
.dshj-connection-card .dshj-auth-chip { font-size:11px; padding:3px 8px; }
.dshj-connection-card .dshj-err { margin-top:14px; }
@container (max-width:850px) {
  .dshj-connections-grid { grid-template-columns:minmax(0,1fr); }
  .dshj-connection-card:first-child { border-inline-end:0; border-bottom:1px solid var(--task-border); }
}
@container (max-width:540px) {
  .dshj-connection-card { padding:17px; }
  .dshj-connection-card > h2 { margin-bottom:16px; }
  .dshj-connection-card .dshj-server-row { padding:14px; }
  .dshj-task-title > .dshj-task-glyph { width:38px; height:38px; }
}
.dshj-conn-empty { color:var(--dsw-alias-label-secondary); padding:2px 0 6px; }
.dshj-conn-list { display:flex; flex-direction:column; }
.dshj-server-id { display:flex; flex-direction:column; gap:1px; min-width:0; }
.dshj-server-name { color:var(--dsw-alias-label-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-server-url { font-size:10px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-auth-chip { font-size:10px; line-height:16px; padding:0 6px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
/* Labelled fields in two columns; the address and the cookie take the full width. */
.dshj-conn-form { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px; padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
.dshj-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.dshj-field-wide { grid-column:1 / -1; }
.dshj-field-label { font-size:10px; color:var(--dsw-alias-label-secondary); }
.dshj-input { box-sizing:border-box; width:100%; min-width:0; font:inherit; font-size:12px; line-height:18px; padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }
.dshj-input:hover { border-color:var(--dsw-alias-label-secondary); }
.dshj-input:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
.dshj-input::placeholder { color:var(--dsw-alias-label-secondary); }
.dshj-cookie { min-height:2.6em; resize:vertical; font-family:inherit; }
.dshj-conn-actions { grid-column:1 / -1; display:flex; gap:6px; justify-content:flex-end; }
.dshj-btn-icon { padding:0 6px; line-height:18px; }
.dshj-btn-ghost { border-color:transparent; color:var(--dsw-alias-label-secondary); }
.dshj-btn-ghost:hover { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-border-l1); }
.dshj-origin { font-size:10px; line-height:16px; padding:0 5px; border-radius:4px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
/* The model rewrote this cell; the marker is a button because the change is worth reading. */
.dshj-changed { font:inherit; font-size:10px; line-height:16px; padding:0 5px; border-radius:4px; border:1px solid var(--dsw-alias-state-warn-primary); background:transparent; color:var(--dsw-alias-state-warn-primary); white-space:nowrap; cursor:pointer; }
.dshj-diff { border-top:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2); padding:6px 10px; max-height:20em; overflow:auto; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.45; }
.dshj-diff-head { display:flex; align-items:center; gap:6px; margin-bottom:6px; font-family:inherit; font-size:12px; color:var(--dsw-alias-label-secondary); }
.dshj-diff-head > span { flex:1; }
.dshj-diff-row { white-space:pre-wrap; word-break:break-word; }
.dshj-diff-sign { display:inline-block; width:1ch; margin-right:1ch; color:var(--dsw-alias-label-secondary); user-select:none; }
.dshj-diff-add .dshj-diff-sign { color:var(--dsw-alias-state-success-primary); }
.dshj-diff-del .dshj-diff-sign { color:var(--dsw-alias-state-error-primary); }
.dshj-diff-add { background:var(--dsw-alias-bg-layer-1); }
.dshj-dot { display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:5px; background:var(--dsw-alias-state-idle-primary); vertical-align:middle; }
.dshj-dot[data-busy="true"] { background:var(--dsw-alias-state-warn-primary); }
.dshj-dot[data-ready="true"] { background:var(--dsw-alias-state-success-primary); }
.dshj-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; box-sizing:border-box; min-height:28px; padding:3px 9px; border:0; border-radius:8px; font:inherit; font-weight:500; font-size:12px; text-decoration:none; white-space:nowrap; background:var(--dsw-alias-bg-layer-2); color:inherit; cursor:pointer; }
.dshj-bar .dshj-btn,.dshj-cell-head .dshj-btn { background:transparent; }
.dshj-root .dshj-tool { padding:0; width:28px; color:var(--j-muted); }
.dshj-root .dshj-btn-primary { color:color-mix(in srgb,var(--j-accent) 80%,var(--dsw-alias-label-primary)); background:var(--j-tint); font-weight:600; }
.dshj-btn:is(:hover,[aria-expanded="true"]):not(:disabled) { color:var(--dsw-alias-label-primary); background:var(--j-hover); }
.dshj-btn-primary:hover:not(:disabled) { background:color-mix(in srgb,var(--j-accent) 22%, transparent); }
.dshj-btn[data-tool="remove"]:hover,.dshj-root .dshj-stop,.dshj-btn-ghost:hover { color:var(--dsw-alias-state-error-primary); }
.dshj-btn:disabled { opacity:.4; cursor:default; }
.dshj-btn:active:not(:disabled) { opacity:.68; }
.dshj-document .dshj-btn { color:var(--j-muted); padding:3px 6px; }
.dshj-document .dshj-btn:last-child { font-size:18px; line-height:1; width:28px; }
.dshj-cells { overflow-y:auto; overflow-x:hidden; flex:1 1 0; min-height:0; padding:14px; display:flex; flex-direction:column; gap:12px; overscroll-behavior:contain; }
/* A cell is not a shrinking flex item: overflow:hidden on it resolves min-height:auto to 0, so
   without this a full notebook squeezes every cell into a strip instead of scrolling. The list
   owns the scroll, the cells keep the height their content asks for. */
.dshj-cells > * { flex:0 0 auto; }
.dshj-cell { border:1px solid var(--j-line); border-radius:13px; background:var(--dsw-alias-bg-layer-1); overflow:hidden; }
.dshj-cell[data-editing="true"],.dshj-cell:focus-visible { border-color:var(--j-accent); box-shadow:0 0 0 3px var(--j-tint); outline:none; }
.dshj-cell[data-status="error"] { border-color:var(--dsw-alias-state-error-primary); }
.dshj-cell-head { display:flex; align-items:center; flex-wrap:wrap; gap:3px; padding:6px 8px 0; }
.dshj-cell-head .dshj-btn { min-height:26px; }
.dshj-cell-head .dshj-tool { width:26px; }
.dshj-cell-head .dshj-btn-primary { margin-right:4px; border-radius:7px; }
.dshj-count,.dshj-duration { color:var(--j-muted); font-size:11px; font-variant-numeric:tabular-nums; margin:0 3px; }
.dshj-count:empty { display:none; }
.dshj-head-spacer { margin-left:auto; }
.dshj-source { margin:0; padding:10px 14px 13px; white-space:pre-wrap; word-break:break-word; font:13px/1.55 var(--j-mono); tab-size:4; cursor:text; min-height:18px; }
.dshj-source[data-empty="true"] { color:var(--dsw-alias-label-secondary); font-style:normal; }
.dshj-out { position:relative; border-top:1px solid var(--j-line); padding:10px 14px 10px 36px; display:flex; flex-direction:column; gap:6px; background:color-mix(in srgb,var(--dsw-alias-bg-base) 75%,transparent); }
.dshj-out > svg { position:absolute; top:11px; left:12px; color:var(--j-muted); }
.dshj-pre { margin:0; white-space:pre-wrap; word-break:break-word; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.45; }
.dshj-stderr { color:var(--dsw-alias-state-warn-primary); }
.dshj-error { color:var(--dsw-alias-state-error-primary); }
.dshj-img { max-width:100%; border-radius:4px; background:var(--dsw-alias-bg-layer-2); }
/* An image that could not be loaded even through the host channel: a readable line, not a broken icon. */
.dshj-img-error { font-size:12px; color:var(--dsw-alias-label-secondary); }
/* A long output is read by scrolling once you are interested, but it should not push the rest of
   the notebook off the screen while you are not. The fade says "this continues" without a border. */
.dshj-fold { position:relative; }
.dshj-fold[data-open="false"] .dshj-fold-body { max-height:16em; overflow:hidden; }
.dshj-fold[data-open="false"] .dshj-fold-body::after { content:''; position:absolute; left:0; right:0; bottom:0; height:2.5em; pointer-events:none; background:linear-gradient(to bottom,transparent,var(--dsw-alias-bg-base)); }
.dshj-fold-btn { align-self:flex-start; margin-top:2px; font-size:11px; padding:1px 7px; color:var(--dsw-alias-label-secondary); }
.dshj-notice { display:flex; gap:8px; align-items:flex-start; padding:6px 10px; font-size:12px; color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-bg-layer-2); border-bottom:1px solid var(--dsw-alias-border-l1); }
.dshj-notice > span { flex:1; white-space:pre-wrap; }
.dshj-note { color:var(--dsw-alias-label-secondary); font-size:12px; padding:10px; }
.dshj-err { color:var(--dsw-alias-state-error-primary); font-size:12px; padding:8px 10px; }
.dshj-running { color:var(--dsw-alias-state-warn-primary); font-size:12px; }
.dshj-kind { font:600 11px/1.3 var(--j-mono); min-height:24px; padding:0 6px; border-radius:6px; border:0; background:transparent; color:var(--j-muted); cursor:pointer; }
.dshj-kind:hover { color:var(--dsw-alias-label-primary); background:var(--j-hover); }
@container (max-width: 415px) {
  .dshj-bar { padding:8px; gap:6px; }
  .dshj-cells { padding:9px; gap:10px; }
  .dshj-row { gap:4px; }
  .dshj-group { gap:1px; }
  .dshj-host { max-width:44%; }
  .dshj-duration { display:none; }
  .dshj-cell-head { gap:1px; }
  .dshj-execution::before { margin-right:2px; }
}
@container (max-width: 320px) {
  .dshj-document,.dshj-host { flex:1 1 100%; max-width:100%; }
  .dshj-execution::before { display:none; }
  .dshj-conn-form { grid-template-columns:minmax(0,1fr); }
}
@media (forced-colors: active) {
  .dshj-editor-wrap .dshj-hl { visibility:hidden; }
  .dshj-editor-wrap .dshj-editor { color:CanvasText; }
}

/* Syntax highlighting. Every colour is mixed towards the label colour, so a token stays legible
   when the theme flips: on a light background the mix darkens, on a dark one it lightens. */
.dshj-t-kw { color:color-mix(in srgb, var(--j-accent) 78%, var(--dsw-alias-label-primary)); }
.dshj-t-str { color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 78%, var(--dsw-alias-label-primary)); }
.dshj-t-num { color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 82%, var(--dsw-alias-label-primary)); }
.dshj-t-com { color:var(--dsw-alias-label-secondary); font-style:italic; }
.dshj-t-fn { color:color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary)); }
.dshj-t-def { color:color-mix(in srgb, var(--j-accent) 78%, var(--dsw-alias-label-primary)); font-weight:600; }
.dshj-t-bi { color:color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, var(--dsw-alias-label-primary)); }
.dshj-t-op { color:var(--dsw-alias-label-secondary); }
.dshj-t-dec, .dshj-t-magic { color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 82%, var(--dsw-alias-label-primary)); }

/* The editor is a transparent textarea over the highlighted copy of its own text, so the caret,
   selection and IME all stay native. Both layers must agree on every metric that moves a glyph. */
.dshj-editor-wrap { position:relative; display:block; background:var(--dsw-alias-bg-base); }
.dshj-hl, .dshj-editor { margin:0; border:0; box-sizing:border-box; padding:10px 14px 13px; font:13px/1.55 var(--j-mono); white-space:pre-wrap; overflow-wrap:break-word; word-break:break-word; tab-size:4; }
.dshj-hl { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
.dshj-cell > .dshj-editor { color:var(--dsw-alias-label-primary); }
.dshj-editor { position:relative; display:block; width:100%; min-height:64px; resize:none; overflow:hidden; outline:none; background:transparent; color:transparent; caret-color:var(--dsw-alias-label-primary); }
.dshj-editor::placeholder { color:var(--dsw-alias-label-secondary); }
.dshj-editor::selection { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); }
.dshj-editor-wrap[data-composing="true"] .dshj-hl { visibility:hidden; }
.dshj-editor-wrap[data-composing="true"] .dshj-editor { color:var(--dsw-alias-label-primary); }

/* Markdown, both for markdown cells and for text/markdown output. */
.dshj-md { font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif; font-size:13px; line-height:1.6; word-break:break-word; white-space:normal; }
.dshj-md > :first-child { margin-top:0; }
.dshj-md > :last-child { margin-bottom:0; }
.dshj-md h1, .dshj-md h2, .dshj-md h3, .dshj-md h4, .dshj-md h5, .dshj-md h6 { margin:.75em 0 .35em; font-weight:600; line-height:1.3; }
.dshj-md h1 { font-size:1.45em; }
.dshj-md h2 { font-size:1.28em; }
.dshj-md h3 { font-size:1.12em; }
.dshj-md p { margin:.45em 0; }
.dshj-md ul, .dshj-md ol { margin:.35em 0; padding-left:1.5em; }
.dshj-md li { margin:.15em 0; }
.dshj-md blockquote { margin:.45em 0; padding:.1em 0 .1em .7em; border-left:2px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); }
.dshj-md hr { border:0; border-top:1px solid var(--dsw-alias-border-l1); margin:.8em 0; }
.dshj-md code { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:.94em; }
.dshj-md-inline { background:var(--dsw-alias-markdown-inline-code, var(--dsw-alias-bg-layer-2)); border-radius:4px; padding:.1em .35em; }
.dshj-md-code { margin:.5em 0; padding:8px 10px; border-radius:6px; background:var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-2)); overflow:auto; font-family:var(--dsw-font-markdown-code-block-font-family, ui-monospace,SFMono-Regular,Menlo,Consolas,monospace); font-size:12px; line-height:1.5; }
.dshj-md-code code { background:transparent; padding:0; }
.dshj-md-tablewrap { overflow:auto; margin:.5em 0; }
.dshj-md table { border-collapse:collapse; font-size:12px; }
.dshj-md th, .dshj-md td { border:1px solid var(--dsw-alias-border-l1); padding:3px 7px; text-align:left; }
.dshj-md th { background:var(--dsw-alias-bg-layer-2); font-weight:600; }
.dshj-md img { max-width:100%; }
.dshj-md a { color:var(--dsw-alias-brand-primary); text-decoration:none; }
.dshj-md a:hover { text-decoration:underline; }

/* Kernel HTML (pandas, Styler, …) gets its own shadow root: its CSS cannot reach the page and the
   page's cannot reach its table. */
.dshj-html { display:block; overflow:auto; max-height:520px; font-size:12px; line-height:1.45; }
`

    // DSH can reload the factory while keeping the previous document and its style tag.
    let installedStyle
    function ensureStyles() {
      const existing = document.querySelector('style[data-plugin-css="dsh-jupyterlab"]')
      if (existing && installedStyle === existing) return
      const style = existing ?? document.createElement('style')
      installedStyle = style
      style.setAttribute('data-plugin', '@local/dsh-jupyterlab')
      style.setAttribute('data-plugin-css', 'dsh-jupyterlab')
      style.textContent = CSS
      if (!existing) document.head.appendChild(style)
    }

    /**
     * Call the host route.
     * @param sessionId - Session the panel belongs to.
     * @param command - Command to apply; omitted for a plain read.
     * @param since - Revision already rendered; the host answers `unchanged` when it still matches.
     */
    async function callHost(sessionId, command, since, query) {
      let response
      if (command === undefined) {
        // `encodeURIComponent` rather than `URLSearchParams`: a session id is opaque, and this keeps
        // the query readable in a network panel instead of turning every space into a `+`.
        let path = `${ROUTE}?sessionId=${encodeURIComponent(sessionId)}`
        if (typeof since === 'number' && Number.isFinite(since)) path += `&since=${since}`
        if (query) path += '&' + query
        response = await fetch(path, { headers: { accept: 'application/json' } })
      } else {
        response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ ...command, sessionId }),
        })
      }
      let body
      try {
        body = await response.json()
      } catch {
        if (response.status === 404) {
          throw new Error("the notebook route is not registered on the harness (HTTP 404), so the panel's host half is not active — check that the plugin is enabled, then restart the app")
        }
        throw new Error(`the harness did not answer with JSON (HTTP ${response.status})`)
      }
      if (body?.error !== undefined && body?.cells === undefined) throw new Error(body.error)
      return body
    }

    // -------------------------------------------------------------------------------------------
    // Syntax highlighting
    //
    // There is no build step and no client package to lean on, so this is a tokenizer rather than
    // a parser: one regex pass, ordered so that a string beats a comment and a comment beats
    // everything else. That is enough for the languages a kernel actually speaks here, and it
    // costs one pass per visible cell instead of a grammar the size of the app.
    //
    // Which language a cell is written in comes from the kernel, not from the notebook: the same
    // page may be attached to Python, R or Julia. Colouring an R cell with Python's keywords is
    // worse than not colouring it — `function`, `<-` and `TRUE` are the whole vocabulary of an R
    // cell, and none of them is a Python word.
    // -------------------------------------------------------------------------------------------

    /** Python keywords. */
    const PY_KEYWORDS = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'.split(' '))
    /** Names that exist without an import: worth a colour, but not the keyword's colour. */
    const PY_BUILTINS = new Set('abs all any ascii bin bool bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __name__ __file__ self cls'.split(' '))
    /** R keywords, including the constants that read as literals. */
    const R_KEYWORDS = new Set('if else repeat while function for in next break TRUE FALSE NULL NA NA_integer_ NA_real_ NA_character_ Inf NaN'.split(' '))
    /** R's everyday functions, coloured as builtins rather than as user names. */
    const R_BUILTINS = new Set('c list vector matrix data.frame print cat paste paste0 library require length names seq rep sum mean median sd var min max abs round sqrt exp log sin cos tan apply sapply lapply tapply mapply Map Filter Reduce str summary head tail subset merge order sort unique which rm setwd getwd read.csv write.csv ggplot aes'.split(' '))
    /** Julia keywords. */
    const JL_KEYWORDS = new Set('function end if else elseif for while let begin struct mutable return using import export module const global local do try catch finally where abstract primitive type quote macro break continue true false nothing missing'.split(' '))
    /** Julia's base functions, again only for colour. */
    const JL_BUILTINS = new Set('println print show display length size push! pop! map filter reduce sum prod minimum maximum abs sqrt exp log sin cos tan range collect enumerate zip keys values haskey typeof isa convert string Symbol Array Dict Set Vector Matrix Int Float64 String Bool Any'.split(' '))

    // Each alternative consumes at least one character. The group names are shared token classes.
    const PY_TOKEN = /(?<magic>^[ \t]*[%!][^\n]*)|(?<com>#[^\n]*)|(?<str>[rRbBuUfF]{0,2}(?:'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"))|(?<dec>@[A-Za-z_][\w.]*)|(?<num>\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?[jJ]?)\b)|(?<id>[A-Za-z_]\w*)|(?<op>[+\-*/%=<>!&|^~]+|:=|->)/gm
    const R_TOKEN = /(?<com>#[^\n]*)|(?<str>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`\n]*`)|(?<num>\b(?:0[xX][0-9a-fA-F]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?[Li]?)\b)|(?<id>[A-Za-z.][\w.]*)|(?<op><<-|->>|<-|->|%[^%\n]*%|\|>|:::+|[+\-*/^!&|~=<>$@?:]+)/gm
    const JL_TOKEN = /(?<com>#[^\n]*|#=[\s\S]*?=#)|(?<str>"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<num>\b(?:0[xX][0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?)\b)|(?<id>[A-Za-z_]\w*!?)|(?<op>=>|->|\.\.\.|==|!=|<=|>=|&&|\|\||[+\-*/\\^%=<>!&|~?:.]+)/gm

    const LANGUAGES = {
      python: {
        chip: 'Py', pattern: PY_TOKEN, keywords: PY_KEYWORDS, builtins: PY_BUILTINS,
        definitions: new Set(['def', 'class']), block: /:$/,
      },
      r: {
        chip: 'R', pattern: R_TOKEN, keywords: R_KEYWORDS, builtins: R_BUILTINS,
        definitions: null, block: /\{$/,
      },
      julia: {
        chip: 'Jl', pattern: JL_TOKEN, keywords: JL_KEYWORDS, builtins: JL_BUILTINS,
        definitions: new Set(['function', 'struct', 'macro', 'module']), block: /\{$/,
      },
      plain: { chip: '<>', pattern: null, block: /[:{]$/ },
    }

    /**
     * Which language the bound kernel speaks.
     *
     * Kernel names come from kernelspecs, which are conventionally `python3`, `ir`, `julia-1.10`.
     * Everything else — a Scala or a C++ kernel — is deliberately `plain` rather than "probably
     * Python": a wrong colour teaches the user a wrong grammar.
     *
     * @param kernel - The view's `kernel` field, possibly absent before the first run.
     */
    function languageFor(kernel) {
      const name = String(kernel?.name ?? '').toLowerCase()
      if (name === 'ir' || /^r(?:$|[-_.\d])/.test(name)) return 'r'
      if (name.startsWith('julia')) return 'julia'
      // No kernel yet: the panel is advertised as a Python notebook and the placeholder says so.
      if (name === '' || /^(?:python|ipython|py)\d*$/.test(name)) return 'python'
      return 'plain'
    }

    /**
     * Split source into coloured runs.
     *
     * @param source - Cell text.
     * @param language - A key from {@link LANGUAGES}, chosen by languageFor or the Markdown renderer.
     * @returns `{ text, cls }` entries, in order, covering the input exactly.
     */
    function tokenize(source, language) {
      const text = String(source ?? '')
      const spec = LANGUAGES[language]
      if (spec.pattern === null) return [{ text, cls: 'txt' }]
      const tokens = []
      let cursor = 0
      for (const match of text.matchAll(spec.pattern)) {
        if (match.index > cursor) tokens.push({ text: text.slice(cursor, match.index), cls: 'txt' })
        const { groups, 0: word } = match
        let cls
        if (groups.com) cls = 'com'
        else if (groups.str) cls = 'str'
        else if (groups.num) cls = 'num'
        else if (groups.op) cls = 'op'
        else if (groups.magic) cls = 'magic'
        else if (groups.dec) cls = 'dec'
        else if (spec.keywords.has(word)) cls = 'kw'
        else if (spec.builtins.has(word)) cls = 'bi'
        else cls = 'id'
        tokens.push({ text: word, cls })
        cursor = match.index + word.length
      }
      if (cursor < text.length) tokens.push({ text: text.slice(cursor), cls: 'txt' })
      return nameTokens(tokens, spec.definitions)
    }

    /** Second pass: a name after a definition keyword is a definition, a name before `(` a call. */
    function nameTokens(tokens, definitions) {
      for (let i = 0; i < tokens.length; i += 1) {
        if (tokens[i].cls !== 'id') continue
        let before = i - 1
        while (before >= 0 && tokens[before].cls === 'txt' && tokens[before].text.trim() === '') before -= 1
        if (definitions !== null && before >= 0 && tokens[before].cls === 'kw' && definitions.has(tokens[before].text)) {
          tokens[i].cls = 'def'
          continue
        }
        let after = i + 1
        while (after < tokens.length && tokens[after].cls === 'txt' && tokens[after].text.trim() === '') after += 1
        if (after < tokens.length && tokens[after].text.trimStart().startsWith('(')) tokens[i].cls = 'fn'
      }
      return tokens
    }

    /** Colour runs as React nodes. `txt` stays uncoloured, so the caret colour shows through it. */
    function tokenNodes(tokens) {
      return tokens.map((token, index) => (token.cls === 'txt'
        ? token.text
        : h('span', { key: `t${index}`, className: `dshj-t-${token.cls}` }, token.text)))
    }

    // -------------------------------------------------------------------------------------------
    // Markdown
    //
    // Block structure is parsed line by line and inline spans by a single regex; everything is
    // built as React nodes, never as an HTML string, so a cell that contains markup shows it
    // instead of executing it.
    // -------------------------------------------------------------------------------------------

    /** Inline spans: code, bold, strike, italic, images, links, autolinks. */
    const MD_INLINE_SOURCE = '(`[^`\\n]+`)|(\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__)|(~~[^~\\n]+~~)|(\\*[^*\\n]+\\*|_[^_\\n]+_)|(!\\[[^\\]\\n]*\\]\\([^)\\s]+\\))|(\\[[^\\]\\n]+\\]\\([^)\\s]+\\))|(<https?:\\/\\/[^>\\s]+>)|(https?:\\/\\/[^\\s<>()]+)'

    /**
     * An href only when it cannot execute anything.
     *
     * @param url - Candidate from a link or image.
     * @returns The URL, or `undefined` when it has a scheme that runs code.
     */
    function safeUrl(url) {
      const value = String(url ?? '').trim()
      if (/^(?:https?:|mailto:)/i.test(value)) return value
      if (/^(?:#|\/(?!\/)|\.{1,2}\/)/.test(value)) return value
      return undefined
    }

    /**
     * Render inline markdown.
     *
     * @param text - One paragraph, heading, or table cell.
     * @returns React children.
     */
    function mdInline(text) {
      const source = String(text ?? '')
      const pattern = new RegExp(MD_INLINE_SOURCE, 'g')
      const nodes = []
      let cursor = 0
      let index = 0
      let match = pattern.exec(source)
      while (match !== null) {
        if (match.index > cursor) nodes.push(source.slice(cursor, match.index))
        cursor = match.index + match[0].length
        const token = match[0]
        const key = `i${index}`
        index += 1
        if (match[1] !== undefined) {
          nodes.push(h('code', { key, className: 'dshj-md-inline' }, token.slice(1, -1)))
        } else if (match[2] !== undefined) {
          nodes.push(h('strong', { key }, mdInline(token.slice(2, -2))))
        } else if (match[3] !== undefined) {
          nodes.push(h('del', { key }, mdInline(token.slice(2, -2))))
        } else if (match[4] !== undefined) {
          nodes.push(h('em', { key }, mdInline(token.slice(1, -1))))
        } else if (match[5] !== undefined || match[6] !== undefined) {
          const parts = /^!?\[([^\]]*)\]\(([^)]*)\)$/.exec(token)
          const href = parts === null ? undefined : safeUrl(parts[2])
          if (parts === null || href === undefined) {
            nodes.push(token)
          } else if (match[5] !== undefined) {
            nodes.push(h('img', { key, className: 'dshj-md-img', src: href, alt: parts[1] }))
          } else {
            nodes.push(h('a', { key, href, target: '_blank', rel: 'noreferrer noopener' }, mdInline(parts[1])))
          }
        } else {
          const href = token.startsWith('<') ? token.slice(1, -1) : token
          nodes.push(h('a', { key, href, target: '_blank', rel: 'noreferrer noopener' }, href))
        }
        match = pattern.exec(source)
      }
      if (cursor < source.length) nodes.push(source.slice(cursor))
      return nodes
    }

    /** Split one table row into trimmed cells. */
    function mdCells(line) {
      let text = line.trim()
      if (text.startsWith('|')) text = text.slice(1)
      if (text.endsWith('|')) text = text.slice(0, -1)
      return text.split('|').map((cell) => cell.trim())
    }

    /** Whether a GFM table starts here: pipes above, a `---|---` separator below. */
    function mdTableAt(lines, index) {
      if (index + 1 >= lines.length || !lines[index].includes('|')) return false
      return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[index + 1])
    }

    /** Block starts that end a paragraph. */
    const MD_BLOCK_START = /^\s{0,3}(?:#{1,6}\s|>|(?:[-*+]|\d{1,9}[.)])\s|(?:`{3,}|~{3,}))/

    /**
     * Parse markdown lines into block nodes.
     *
     * @param lines - Source split on newlines.
     * @param from - First line.
     * @param to - One past the last line.
     * @returns React children.
     */
    function mdBlocks(lines, from = 0, to = lines.length) {
      const nodes = []
      // One counter for every block in this call: two blocks must never share a key, and nesting
      // (`mdBlocks` inside a quote or a list) starts its own count in its own array.
      let next = 0
      const key = () => `b${next++}`
      let i = from
      while (i < to) {
        const line = lines[i]
        if (line.trim() === '') {
          i += 1
          continue
        }
        const fence = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line)
        if (fence !== null) {
          const indent = fence[1].length
          const marker = fence[2][0]
          const language = fence[3].trim().split(/\s+/)[0] ?? ''
          const body = []
          const closing = new RegExp(`^\\s*${marker}{3,}\\s*$`)
          i += 1
          while (i < to && !closing.test(lines[i])) {
            body.push(lines[i].replace(new RegExp(`^ {0,${indent}}`), ''))
            i += 1
          }
          if (i < to) i += 1
          const code = body.join('\n')
          nodes.push(h('pre', { key: key(), className: 'dshj-md-code' },
            h('code', null, /^(?:py|python|python3)$/i.test(language) ? tokenNodes(tokenize(code, 'python')) : code)))
          continue
        }
        const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
        if (heading !== null) {
          nodes.push(h(`h${heading[1].length}`, { key: key() }, mdInline(heading[2])))
          i += 1
          continue
        }
        if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
          nodes.push(h('hr', { key: key() }))
          i += 1
          continue
        }
        if (/^\s{0,3}>/.test(line)) {
          const body = []
          while (i < to && /^\s{0,3}>/.test(lines[i])) {
            body.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
            i += 1
          }
          nodes.push(h('blockquote', { key: key() }, mdBlocks(body)))
          continue
        }
        if (mdTableAt(lines, i)) {
          const head = mdCells(lines[i])
          i += 2
          const rows = []
          while (i < to && lines[i].includes('|') && lines[i].trim() !== '') {
            rows.push(mdCells(lines[i]))
            i += 1
          }
          nodes.push(h('div', { key: key(), className: 'dshj-md-tablewrap' },
            h('table', null,
              h('thead', null, h('tr', null, head.map((cell, column) => h('th', { key: `h${column}` }, mdInline(cell))))),
              h('tbody', null, rows.map((row, rowIndex) => h('tr', { key: `r${rowIndex}` },
                row.map((cell, column) => h('td', { key: `c${column}` }, mdInline(cell)))))))))
          continue
        }
        if (/^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/.test(line)) {
          const list = mdList(lines, i, to, key())
          nodes.push(list.node)
          i = list.next
          continue
        }
        const body = []
        while (i < to && lines[i].trim() !== '' && !MD_BLOCK_START.test(lines[i]) && !mdTableAt(lines, i)) {
          body.push(lines[i].trim())
          i += 1
        }
        // A line that begins a block but reached none of the branches above still has to advance,
        // or this loop would never end.
        if (body.length === 0) {
          body.push(line.trim())
          i += 1
        }
        nodes.push(h('p', { key: key() }, mdInline(body.join(' '))))
      }
      return nodes
    }

    /**
     * Parse one list and the blocks indented under its items.
     *
     * @param lines - Source split on newlines.
     * @param from - The list's first marker.
     * @param to - One past the last line.
     * @param key - Key assigned to the list element, which lives in its parent's array.
     * @returns The list node plus the line it stopped at.
     */
    function mdList(lines, from, to, key) {
      const ordered = /^\s{0,3}\d{1,9}[.)]\s/.test(lines[from])
      const baseIndent = /^(\s*)/.exec(lines[from])[1].length
      const items = []
      const strip = (text, count) => text.replace(new RegExp(`^ {0,${count}}`), '')
      let i = from
      while (i < to) {
        const marker = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i])
        if (marker === null) break
        const indent = marker[1].length
        if (indent !== baseIndent) break
        if (/^\s*\d/.test(lines[i]) !== ordered) break
        let text = marker[3]
        i += 1
        const nested = []
        while (i < to) {
          const next = lines[i]
          if (next.trim() === '') break
          const child = /^(\s*)([-*+]|\d{1,9}[.)])\s+/.exec(next)
          if (child !== null && child[1].length > indent) {
            nested.push(strip(next, indent + 4))
            i += 1
            continue
          }
          if (child !== null) break
          if (/^\s{2,}/.test(next)) {
            nested.push(strip(next, indent + 4))
            i += 1
            continue
          }
          // A plain continuation line belongs to the item's own paragraph.
          text += ` ${next.trim()}`
          i += 1
        }
        items.push(h('li', { key: `l${items.length}` }, mdInline(text), nested.length > 0 ? mdBlocks(nested) : null))
      }
      return { node: h(ordered ? 'ol' : 'ul', { key }, items), next: i }
    }

    /** A markdown document rendered with the panel's own styling. */
    function Markdown(props) {
      const lines = String(props.source ?? '').replace(/\r\n?/g, '\n').split('\n')
      return h('div', { className: 'dshj-md' }, mdBlocks(lines))
    }

    // -------------------------------------------------------------------------------------------
    // Kernel HTML (pandas DataFrames, Styler, …)
    //
    // An output is untrusted: it is whatever the cell decided to print. It is sanitized to remove
    // anything that can execute or navigate, then rendered inside a shadow root so its CSS and its
    // DOM cannot reach the panel — while its table still lays out at its natural height.
    // -------------------------------------------------------------------------------------------

    /** Tags that can execute, navigate, or replace the document: dropped before rendering. */
    const HTML_BLOCKED = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'link', 'meta', 'base', 'form'])
    /** Attributes that carry a URL, and therefore need a scheme check. */
    const HTML_URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster', 'xlink:href'])

    /** Base presentation, so a bare DataFrame looks like it does in JupyterLab. */
    const HTML_BASE_CSS = `
:host { display:block; color:var(--dsw-alias-label-primary); font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.45; }
table { border-collapse:collapse; }
th, td { border:1px solid var(--dsw-alias-border-l1); padding:3px 8px; text-align:right; font-weight:normal; }
th { background:var(--dsw-alias-bg-layer-2); font-weight:600; }
th:first-child, td:first-child { text-align:left; }
a { color:var(--dsw-alias-brand-primary); }
img { max-width:100%; }
`

    /**
     * Remove CSS that would make the panel fetch something.
     *
     * A shadow root isolates layout and selectors, not the network: `url(https://…)` inside a
     * style attribute still loads, which tells whoever produced the output that it was opened and
     * from which address. `@import` would pull an entire remote sheet. `data:` URLs are kept —
     * they carry their bytes with them and fetch nothing.
     *
     * @param text - CSS text or a `style` attribute value.
     * @returns The same CSS with every remote reference removed.
     */
    function scrubCss(text) {
      return String(text ?? '')
        .replace(/@import[^;]*;?/gi, '')
        .replace(/url\s*\(\s*(['"]?)(?!data:)[^)]*\)/gi, 'none')
    }

    /**
     * Parse kernel HTML into nodes that are safe to mount.
     *
     * @param html - The `text/html` payload from an execute_result or display_data.
     * @returns A parsed `<body>`, or `null` when there is no DOM to parse with.
     */
    function sanitizeHtml(html, preview) {
      if (typeof DOMParser === 'undefined') return null
      let doc
      try {
        if (preview) {
          // Parse in inert template contents so previewing a task never loads embedded URLs.
          const template = document.createElement('template')
          template.innerHTML = String(html ?? '')
          doc = { body: template.content, createTreeWalker: (...args) => document.createTreeWalker(...args) }
        } else doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
      } catch {
        return null
      }
      const walker = doc.createTreeWalker(doc.body, 1)
      const doomed = []
      while (walker.nextNode()) {
        const element = walker.currentNode
        const tag = element.tagName.toLowerCase()
        if (HTML_BLOCKED.has(tag) || (preview && !/^(?:div|p|span|pre|code|table|caption|thead|tbody|tfoot|tr|th|td|b|strong|em|i|br|ul|ol|li|h[1-6])$/.test(tag))) {
          doomed.push(element)
          continue
        }
        for (const attribute of Array.from(element.attributes)) {
          const name = attribute.name.toLowerCase()
          const value = String(attribute.value ?? '').replace(/[\u0000-\u0020]+/g, '')
          if ((preview && !['colspan', 'rowspan'].includes(name)) || name.startsWith('on') || name === 'srcdoc') element.removeAttribute(attribute.name)
          else if (HTML_URL_ATTRS.has(name) && /^(?:javascript|vbscript|data:text\/html)/i.test(value)) element.removeAttribute(attribute.name)
          // A shadow root already scopes this CSS, but it does not stop it from fetching.
          else if (name === 'style') element.setAttribute(attribute.name, scrubCss(attribute.value))
        }
        if (tag === 'style') element.textContent = scrubCss(element.textContent)
        // A link inside an output must not navigate the app away from the conversation.
        if (tag === 'a' && element.hasAttribute('href')) {
          element.setAttribute('target', '_blank')
          element.setAttribute('rel', 'noreferrer noopener')
        }
      }
      for (const element of doomed) element.remove()
      return doc.body
    }

    /** Render one HTML output without letting it into the panel's document. */
    function HtmlOutput(props) {
      const host = React.useRef(null)
      React.useEffect(() => {
        const element = host.current
        if (element === null || element === undefined) return
        const body = sanitizeHtml(props.html, props.preview)
        if (body === null) {
          // No parser at all: text is a better answer than an empty box.
          element.textContent = String(props.html ?? '').replace(/<[^>]*>/g, ' ')
          return
        }
        if (typeof element.attachShadow !== 'function') {
          element.textContent = String(body.textContent ?? '')
          return
        }
        const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
        shadow.textContent = ''
        const base = document.createElement('style')
        base.textContent = HTML_BASE_CSS
        shadow.appendChild(base)
        for (const node of Array.from(body.childNodes)) shadow.appendChild(node)
      }, [props.html, props.preview])
      return h('div', { className: 'dshj-html', ref: host })
    }

    /** Above this many lines — or characters — an output starts folded. */
    const FOLD_LINES = 24
    const FOLD_CHARS = 4000
    /** Markup has no line count worth trusting, so a table folds on size alone. */
    const FOLD_HTML_CHARS = 2000

    /**
     * Whether an output is long enough to start folded.
     *
     * Collapsing is a reading aid, not a budget: the text is already in the page, and unfolding is
     * one click. What it buys is that a cell printing a stack trace or a whole log no longer pushes
     * the next cell off the screen by itself.
     */
    function isLong(output) {
      const text = String(output?.text ?? '')
      if (output?.type === 'html') return text.length > FOLD_HTML_CHARS
      if (text.length > FOLD_CHARS) return true
      let lines = 1
      for (let index = 0; index < text.length; index += 1) {
        if (text.charCodeAt(index) === 10 && (lines += 1) > FOLD_LINES) return true
      }
      return false
    }

    /**
     * A block that starts folded when it is long, with the state kept locally.
     *
     * The hooks rule matters here: `useState` is called before the early return, so a cell that
     * grows past the threshold mid-run keeps its component identity (and its open/closed state)
     * instead of remounting.
     */
    function Collapsible(props) {
      const [open, setOpen] = React.useState(false)
      if (!props.long) return h('div', { className: 'dshj-fold', 'data-open': 'true' }, h('div', { className: 'dshj-fold-body' }, props.children))
      return h('div', { className: 'dshj-fold', 'data-open': String(open) },
        h('div', { className: 'dshj-fold-body' }, props.children),
        h('button', {
          type: 'button',
          className: 'dshj-btn dshj-fold-btn',
          'aria-expanded': String(open),
          onClick: () => setOpen((value) => !value),
        }, open ? (props.less ?? 'Show less') : (props.more ?? 'Show more')))
    }

    /**
     * Turn an image blob into a data URL without depending on `FileReader`.
     *
     * `btoa` wants a binary string; converting a 160 KiB PNG in one spread would risk the argument
     * limit, so the bytes are appended in chunks.
     *
     * @param blob - The image response body.
     * @returns A `data:` URL usable as an `<img>` source.
     */
    async function blobToDataUrl(blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      const chunk = 0x8000
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk))
      }
      return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`
    }

    /**
     * Second chance for an image output: fetch it through the panel's host channel.
     *
     * The host hands out a document-relative asset URL, and drawing that in a plain `<img>` is the
     * fast path — the response is `immutable`, so the browser keeps it forever. But a plain
     * `<img>` in the desktop app did not paint it: the URL is resolved against the page base and
     * the page's CSP has a say, and neither is something the panel can control. Every command
     * already reaches the host through `fetch` on the same document-relative route, so an image
     * that failed to paint is fetched the same way and embedded as a data URL. If even that fails,
     * the HTTP status is printed instead of a silently broken icon.
     *
     * @param event - The `<img>` error event.
     */
    function retryImage(event) {
      const img = event.currentTarget
      const src = img.getAttribute('src')
      if (!src || src.startsWith('data:') || img.dataset.imageFallback === 'tried') return
      img.dataset.imageFallback = 'tried'
      fetch(src, { headers: { accept: 'image/*' } })
        .then(async (response) => {
          if (response.ok !== true) throw new Error(`HTTP ${response.status}`)
          img.src = await blobToDataUrl(await response.blob())
        })
        .catch((error) => {
          const note = img.ownerDocument.createElement('div')
          note.className = 'dshj-img-error'
          note.setAttribute('role', 'status')
          note.textContent = `image unavailable (${error instanceof Error ? error.message : String(error)})`
          img.replaceWith(note)
        })
    }

    /** One output entry. */
    function Output(props) {
      const output = props.output ?? {}
      const t = props.t
      // A stored image carries a URL (the host serves it with an immutable cache header); the
      // fallback is an inline data URL, which only appears when no store is configured. If the
      // direct image fails to paint, `retryImage` fetches the same bytes through the host channel.
      if (output.type === 'image') {
        return h('img', {
          className: 'dshj-img',
          src: output.url ?? output.dataUrl,
          alt: 'cell output',
          loading: 'lazy',
          onError: retryImage,
        })
      }
      const long = isLong(output)
      const labels = { long, more: t?.('showMore'), less: t?.('showLess') }
      if (output.type === 'html') return h(Collapsible, labels, h(HtmlOutput, { html: output.text, preview: props.preview }))
      if (output.type === 'markdown') return h(Collapsible, labels, h(Markdown, { source: props.preview ? previewMarkdown(output.text) : output.text }))
      const className = output.type === 'error' ? 'dshj-pre dshj-error' : output.type === 'stream' && output.name === 'stderr' ? 'dshj-pre dshj-stderr' : 'dshj-pre'
      return h(Collapsible, labels, h('pre', { className }, output.text))
    }

    /** Product of compared line counts above which a diff shows the replacement instead of a table. */
    const DIFF_MAX_CELLS = 400000
    /** Rows a diff may show before it is truncated. */
    const DIFF_MAX_ROWS = 400

    /**
     * A line diff between two versions of one cell.
     *
     * The model rewrites cells; showing the result as a silent swap asks the user to read code
     * they have already read to find out what changed. Unchanged head and tail lines are trimmed
     * first, because an edit in a 200-line cell usually touches three of them — what is left is
     * small enough for a plain LCS table instead of a real diff algorithm.
     *
     * @param before - The source the model replaced.
     * @param after - The source it wrote.
     * @returns `{sign, text}` rows, `sign` being `' '`, `'-'` or `'+'`.
     */
    function diffRows(before, after) {
      const left = String(before ?? '').split('\n')
      const right = String(after ?? '').split('\n')
      if (before === '') return right.map((text) => ({ sign: '+', text }))
      if (after === '') return left.map((text) => ({ sign: '-', text }))
      let head = 0
      while (head < left.length && head < right.length && left[head] === right[head]) head += 1
      let tail = 0
      while (tail < left.length - head && tail < right.length - head
        && left[left.length - 1 - tail] === right[right.length - 1 - tail]) tail += 1
      const rows = []
      for (let i = 0; i < head; i += 1) rows.push({ sign: ' ', text: left[i] })
      const a = left.slice(head, left.length - tail)
      const b = right.slice(head, right.length - tail)
      if (a.length * b.length > DIFF_MAX_CELLS) {
        // Not worth a table: say what happened in two blocks instead of hanging the render.
        for (const text of a) rows.push({ sign: '-', text })
        for (const text of b) rows.push({ sign: '+', text })
      } else {
        rows.push(...lcsRows(a, b))
      }
      for (let i = left.length - tail; i < left.length; i += 1) rows.push({ sign: ' ', text: left[i] })
      return rows.length > DIFF_MAX_ROWS
        ? [...rows.slice(0, DIFF_MAX_ROWS - 1), { sign: ' ', text: '…' }]
        : rows
    }

    /** Longest common subsequence of two line arrays, as diff rows. */
    function lcsRows(a, b) {
      const width = b.length + 1
      const table = new Uint32Array((a.length + 1) * width)
      for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
          table[i * width + j] = a[i] === b[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
        }
      }
      const rows = []
      let i = 0
      let j = 0
      while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
          rows.push({ sign: ' ', text: a[i] })
          i += 1
          j += 1
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
          rows.push({ sign: '-', text: a[i] })
          i += 1
        } else {
          rows.push({ sign: '+', text: b[j] })
          j += 1
        }
      }
      while (i < a.length) { rows.push({ sign: '-', text: a[i] }); i += 1 }
      while (j < b.length) { rows.push({ sign: '+', text: b[j] }); j += 1 }
      return rows
    }

    /**
     * One cell: read mode, edit mode, outputs, and its action row.
     *
     * Memoized because a notebook is a list of independent cells and a run touches one of them:
     * without this, every streamed chunk re-rendered every other cell in the notebook, and a
     * hundred-cell document with plots in it made the browser the bottleneck the host had just
     * stopped being. The parent keeps the props shallow-equal for untouched cells — same cell
     * object, same callbacks, same translator.
     */
    const Cell = React.memo(function Cell(props) {
      const { cell, index, count, t, busy, editing, draft, language, diffOpen, onEdit, onDraft, onCommit, onCancel, onRun, onInsert, onDelete, onMove, onClear, onKind, onToggleDiff, onAcceptDiff, onRevertDiff } = props
      const isEditing = editing === cell.id
      const isMarkdown = cell.kind === 'markdown'
      /** The model rewrote this cell and the panel still holds the text it replaced. */
      const changed = typeof cell.previousSource === 'string'
      const spec = LANGUAGES[language]
      const textarea = React.useRef(null)
      const editorWrap = React.useRef(null)
      /** Caret to restore once React has written the text the keyboard handler produced. */
      const pendingCaret = React.useRef(null)
      /** The cell itself, for the focus that returns here when the editor closes. */
      const host = React.useRef(null)
      const wasEditing = React.useRef(false)

      /** One indentation step. Two spaces: wide enough to read, narrow enough for narrow panels. */
      const INDENT = '  '

      /** Grow the editor to its content, so both layers keep the same height and nothing scrolls. */
      const fit = () => {
        const element = textarea.current
        if (!element) return
        element.style.height = 'auto'
        element.style.height = `${element.scrollHeight}px`
      }

      /**
       * While an IME is composing, the textarea's own text has to be visible.
       *
       * The textarea is transparent so the coloured copy underneath shows through — but the pinyin
       * a Chinese user is still choosing lives only in the textarea, so during composition the
       * highlight layer is hidden and the textarea's colour is restored.
       */
      const composing = (active) => () => {
        const element = editorWrap.current
        if (!element) return
        if (active) element.setAttribute('data-composing', 'true')
        else element.removeAttribute('data-composing')
      }

      React.useEffect(() => {
        if (!isEditing) return
        fit()
        if (textarea.current !== null) {
          textarea.current.focus()
          // Put the caret at the end rather than selecting everything.
          const value = textarea.current.value
          textarea.current.setSelectionRange(value.length, value.length)
        }
      }, [isEditing, cell.kind])

      // The keyboard handlers below own their edits — Tab indents, Enter carries the indentation —
      // so the caret has to be put back after React has rendered the new text. Doing it in an
      // effect rather than in the handler is what makes it survive the controlled textarea: the
      // value in the DOM is still the old one when the handler returns.
      React.useEffect(() => {
        const target = pendingCaret.current
        const element = textarea.current
        pendingCaret.current = null
        if (!target || !element) return
        fit()
        element.setSelectionRange(target.start, target.end)
      }, [draft])

      // Closing the editor removes the focused textarea from the document, which drops focus on
      // `<body>`: the next Tab then starts at the top of the page instead of the cell the user was
      // working in. `activeElement === body` is what distinguishes a keyboard exit from a click on
      // some other control, which must keep its focus.
      React.useEffect(() => {
        const closed = wasEditing.current && !isEditing
        wasEditing.current = isEditing
        if (!closed) return
        if (host.current && document.activeElement === document.body) host.current.focus()
      }, [isEditing])

      /** Apply a text edit and place the caret where the edit left it. */
      const edit = (next, start, end = start) => {
        pendingCaret.current = { start, end }
        onDraft(next)
      }

      /** The start of the line the offset is on. */
      const lineStart = (value, offset) => value.lastIndexOf('\n', offset - 1) + 1

      /**
       * The keyboard of a code editor, not of a form field.
       *
       * `Shift+Enter` runs and leaves; `Ctrl/Cmd+Enter` runs and stays, which is what a user
       * checking one value in a long cell wants. `Tab` indents instead of tabbing away — an editor
       * that moves focus when you press Tab cannot be typed in. `Ctrl/Cmd+S` commits without
       * running, because that is the only "save" the panel has.
       *
       * An IME gets every key: while a composition is open the keystrokes belong to the pinyin.
       */
      const onKeyDown = (event) => {
        if (event.isComposing) return
        const { selectionStart: start, selectionEnd: end } = event.target
        const value = draft
        const mod = event.metaKey || event.ctrlKey

        if (event.key === 'Enter') {
          event.preventDefault()
          if (event.shiftKey || mod) {
            // Run in place keeps the editor open; run-and-leave closes it.
            onRun(cell.id, draft, { keepEditing: mod && !event.shiftKey })
            return
          }
          // Plain Enter: carry the current indentation, and one level deeper after a block opener.
          // Prose is not a block of code, so a markdown line ending in `:` never indents further.
          const line = value.slice(lineStart(value, start), start)
          const indent = /^[ \t]*/.exec(line)[0]
          const next = !isMarkdown && spec.block.test(line.trimEnd()) ? indent + INDENT : indent
          edit(value.slice(0, start) + '\n' + next + value.slice(end), start + 1 + next.length)
          return
        }

        if (event.key === 'Tab') {
          event.preventDefault()
          const multiline = value.slice(start, end).includes('\n')
          if (!multiline && !event.shiftKey) {
            edit(value.slice(0, start) + INDENT + value.slice(end), start + INDENT.length)
            return
          }
          const from = lineStart(value, start)
          const to = end > start && value[end - 1] === '\n' ? end - 1 : end
          const block = value.slice(from, to)
          const replacement = event.shiftKey ? block.replace(/^(?: {1,2}|\t)/gm, '') : block.replace(/^/gm, INDENT)
          const delta = replacement.length - block.length
          edit(value.slice(0, from) + replacement + value.slice(to), Math.max(from, start + (event.shiftKey ? Math.min(0, delta) : INDENT.length)), Math.max(from, end + delta))
          return
        }

        if (event.key.toLowerCase() === 's' && mod) {
          event.preventDefault()
          onCommit(cell.id, draft, { keepEditing: true })
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
        }
      }

      const head = h('div', { className: 'dshj-cell-head' },
        isEditing
          ? h('button', { type: 'button', className: 'dshj-btn dshj-btn-primary', onClick: () => onCommit(cell.id, draft) }, t('done'))
          : null,
        h('button', { type: 'button', className: 'dshj-btn dshj-btn-primary', title: t('runHint'), disabled: busy || cell.status === 'running', onClick: () => onRun(cell.id, draft) }, icon('play', 13), isMarkdown ? t('render') : t('run')),
        draft !== cell.source || cell.unexecuted
          ? h('span', { className: 'dshj-origin' }, t(draft !== cell.source ? 'draftLabel' : 'unexecuted')) : null,
        h('button', {
          type: 'button',
          className: 'dshj-kind',
          title: t('toggleKind'),
          'aria-label': isMarkdown ? t('toCode') : t('toMarkdown'),
          onClick: () => onKind(cell.id, isMarkdown ? 'code' : 'markdown'),
        }, isMarkdown ? 'MD' : spec.chip),
        cell.origin === 'agent' ? h('span', { className: 'dshj-origin', title: t('agentCell') }, t('agent')) : null,
        changed
          ? h('button', {
            type: 'button',
            className: 'dshj-changed',
            title: t('changedByAgent'),
            'aria-expanded': String(diffOpen === true),
            onClick: () => onToggleDiff(cell.id),
          }, t('changed'))
          : null,
        h('span', { className: 'dshj-count' }, cell.executionCount === null || cell.executionCount === undefined ? (busy ? '…' : '') : `[${cell.executionCount}]`),
        cell.status === 'running' || busy ? h('span', { className: 'dshj-running', role: 'status' }, t('running')) : null,
        !busy && Number.isFinite(cell.durationMs)
          ? h('span', { className: 'dshj-duration' }, cell.durationMs < 1000
            ? `${Math.round(cell.durationMs)} ms` : `${(cell.durationMs / 1000).toFixed(1)} s`)
          : null,
        h('span', { className: 'dshj-head-spacer' }),
        actionButton('plus', t('insertBelow'), () => onInsert(cell.id)),
        actionButton('up', t('up'), () => onMove(cell.id, -1), index === 0),
        actionButton('down', t('down'), () => onMove(cell.id, 1), index === count - 1),
        actionButton('clear', t('clearOutputs'), () => onClear(cell.id)),
        actionButton('remove', t('remove'), () => onDelete(cell.id)))

      const editor = h('textarea', {
        ref: textarea,
        className: 'dshj-editor',
        value: draft,
        spellCheck: false,
        title: t('editorHint'),
        'aria-label': isMarkdown ? t('mdPlaceholder') : t('placeholder'),
        placeholder: isMarkdown ? t('mdPlaceholder') : t('placeholder'),
        onChange: (event) => {
          onDraft(event.target.value)
          fit()
        },
        onCompositionStart: composing(true),
        onCompositionEnd: composing(false),
        onKeyDown,
      })

      const body = isEditing
        // A code cell edits as a transparent textarea over its own highlighted copy: native
        // caret, selection and IME, with the colours underneath. A markdown cell edits plainly,
        // because a code tokenizer would colour prose nonsense.
        ? (isMarkdown
          ? editor
          : h('div', { className: 'dshj-editor-wrap', ref: editorWrap },
            h('pre', { className: 'dshj-hl', 'aria-hidden': 'true' }, tokenNodes(tokenize(draft, language)), '\n'),
            editor))
        : (isMarkdown
          ? h('div', {
            className: 'dshj-source',
            'data-empty': draft.trim().length === 0,
            title: t('editHint'),
            onDoubleClick: () => onEdit(cell.id, draft),
          }, draft.trim().length === 0 ? t('mdPlaceholder') : h(Markdown, { source: draft }))
          : h('pre', {
            className: 'dshj-source',
            'data-empty': draft.trim().length === 0,
            title: t('editHint'),
            onDoubleClick: () => onEdit(cell.id, draft),
          }, draft.trim().length === 0 ? t('placeholder') : tokenNodes(tokenize(draft, language))))

      const outputs = []
      if (cell.error !== null && cell.error !== undefined) outputs.push(h('div', { className: 'dshj-err', key: 'err', role: 'alert' }, cell.error))
      for (let i = 0; i < (cell.outputs ?? []).length; i += 1) {
        outputs.push(h(Output, { key: `o${i}`, output: cell.outputs[i], t }))
      }

      // What the model replaced, when the user asks to see it. Computed only while open: a closed
      // diff should cost nothing on a cell that is re-rendered by every streamed output.
      const diff = changed && diffOpen === true
        ? h('div', { className: 'dshj-diff', role: 'group', 'aria-label': t('changedByAgent') },
          h('div', { className: 'dshj-diff-head' },
            h('span', null, t('changedByAgent')),
            h('button', { type: 'button', className: 'dshj-btn', onClick: () => onAcceptDiff(cell.id) }, t('keepChange')),
            h('button', { type: 'button', className: 'dshj-btn', onClick: () => onRevertDiff(cell.id) }, t('undoChange'))),
          h('div', { className: 'dshj-diff-body' }, diffRows(cell.previousSource, cell.source).map((row, i) => h('div', {
            key: `diff-${i}`,
            className: `dshj-diff-row dshj-diff-${row.sign === '+' ? 'add' : row.sign === '-' ? 'del' : 'same'}`,
          }, h('span', { className: 'dshj-diff-sign' }, row.sign === ' ' ? '\u00a0' : row.sign), row.text))))
        : null

      return h('div', {
        ref: host,
        className: 'dshj-cell',
        role: 'listitem',
        tabIndex: -1,
        'aria-label': `${t('cellLabel')} ${index + 1}`,
        'aria-busy': String(busy === true || cell.status === 'running'),
        'data-editing': String(isEditing),
        'data-status': cell.status,
      },
        head,
        body,
        diff,
        outputs.length > 0
          ? h('div', { className: 'dshj-out', role: 'group', 'aria-label': t('outputLabel') }, icon('result'), outputs)
          : null)
    })

    /**
     * Merge a freshly fetched view into the one on screen.
     *
     * A view is JSON, so every fetch produces new objects for cells that did not change. Keeping
     * the previous object when a cell's `rev` still matches is what lets `React.memo` skip it: the
     * alternative — re-rendering a hundred cells because a poll came back — is exactly the cost
     * this panel cannot afford. A running cell is never reused: its outputs change without a `rev`
     * bump, so its identity must change with them.
     */
    function mergeView(current, next) {
      if (current === null || !Array.isArray(current.cells) || !Array.isArray(next?.cells)) return next
      const previous = new Map(current.cells.map((cell) => [cell.id, cell]))
      return {
        ...next,
        cells: next.cells.map((cell) => {
          const old = previous.get(cell.id)
          return old !== undefined && old.rev === cell.rev && cell.status !== 'running' ? old : cell
        }),
      }
    }

    /** Apply one streamed event to the view on screen. */
    function applyEvent(current, event) {
      if (current === null || event === null || typeof event !== 'object') return current
      const cells = current.cells ?? []
      if (event.type === 'insert') {
        // A cell the host added on its own — today, a run the agent performed. Unlike a `cell`
        // event this one is allowed to grow the list; a repeated id replaces instead of doubling.
        const cell = event.cell
        if (cell === undefined || cell === null) return current
        const revision = event.revision ?? current.revision
        const existing = cells.findIndex((candidate) => candidate.id === cell.id)
        if (existing !== -1) {
          const next = [...cells]
          next[existing] = cell
          return { ...current, revision, cells: next }
        }
        const at = Number.isInteger(event.index) ? Math.min(Math.max(event.index, 0), cells.length) : cells.length
        return { ...current, revision, cells: [...cells.slice(0, at), cell, ...cells.slice(at)] }
      }
      if (event.type === 'cell') {
        const cell = event.cell
        if (cell === undefined || cell === null) return current
        const index = cells.findIndex((candidate) => candidate.id === cell.id)
        // A cell deleted while it was running still reports; there is nothing to show it in.
        if (index === -1) return current
        const next = [...cells]
        next[index] = cell
        return { ...current, revision: event.revision ?? current.revision, cells: next }
      }
      if (event.type === 'replace') {
        // An import rewrites the whole list. One frame instead of a burst of inserts: the client
        // cannot apply half of it, so it cannot show a notebook that never existed.
        if (!Array.isArray(event.cells)) return current
        return { ...current, revision: event.revision ?? current.revision, cells: event.cells }
      }
      if (event.type === 'runall') {
        // Changes no cell, so it carries no revision bump — only the stop button's meaning.
        return { ...current, runningAll: event.running === true }
      }
      if (event.type !== 'append' && event.type !== 'text' && event.type !== 'clear') return current
      const index = cells.findIndex((candidate) => candidate.id === event.cellId)
      if (index === -1) return current
      const cell = cells[index]
      const outputs = cell.outputs ?? []
      let updated
      if (event.type === 'clear') {
        updated = []
      } else if (event.type === 'append') {
        updated = [...outputs, event.output]
      } else {
        const target = outputs[event.index]
        if (target === undefined) return current
        updated = [...outputs]
        updated[event.index] = { ...target, text: `${target.text ?? ''}${event.text}` }
      }
      const next = [...cells]
      next[index] = { ...cell, outputs: updated }
      return { ...current, cells: next }
    }

    /** Flip one cell to `running` before the host has answered, so the click feels immediate. */
    function markRunning(current, id) {
      if (current === null) return current
      const cells = current.cells ?? []
      const index = cells.findIndex((cell) => cell.id === id)
      if (index === -1) return current
      const next = [...cells]
      next[index] = { ...cells[index], status: 'running' }
      return { ...current, cells: next }
    }

    /**
     * The drafts a reload left behind, or null.
     *
     * Drafts are kept per notebook inside one record: switching pages must not drop the paragraph
     * left in the other one, and a cell id is unique across a session, so nothing collides.
     *
     * Storage is the one API here that can throw for reasons the user did not cause (private
     * mode, a full quota, a disabled third-party-storage policy). A panel that refuses to render
     * because sessionStorage said no would be worse than a panel that forgets a draft.
     */
    function readDrafts(sessionId) {
      try {
        const raw = globalThis.sessionStorage?.getItem(DRAFT_PREFIX + sessionId)
        if (raw === null || raw === undefined) return null
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return null
        const stored = parsed.drafts !== null && typeof parsed.drafts === 'object' ? parsed.drafts : {}
        // Records written before a session could hold several notebooks keep one flat map of
        // cell id to text. That notebook was the only one there was, so the text belongs to
        // `main`; reading it this way means an upgrade does not throw away a half-written cell.
        const legacy = Object.values(stored).some((value) => typeof value === 'string')
        return {
          notebook: typeof parsed.notebook === 'string' ? parsed.notebook : null,
          editing: typeof parsed.editing === 'string' ? parsed.editing : null,
          drafts: legacy ? { main: stored } : stored,
        }
      } catch {
        return null
      }
    }

    /** Replace this tab's stored drafts; null clears them. */
    function writeDrafts(sessionId, value) {
      try {
        const storage = globalThis.sessionStorage
        if (storage === undefined || storage === null) return
        if (value === null) storage.removeItem(DRAFT_PREFIX + sessionId)
        else storage.setItem(DRAFT_PREFIX + sessionId, JSON.stringify(value))
      } catch {
        // See readDrafts: no draft is worth breaking the panel over.
      }
    }

    /** One notebook's drafts out of the session-wide map. */
    function draftsFor(all, notebook) {
      const mine = all?.[notebook]
      return mine !== null && typeof mine === 'object' ? mine : {}
    }

    /**
     * The connect form before anything is typed.
     *
     * One frozen object so closing the panel can restore the same blank shape. The credential fields
     * are part of the form and nothing else: they are cleared on close, never written to a draft,
     * and never put in a URL.
     */
    const EMPTY_CONNECTION = Object.freeze({
      // Password is the default because it is what most deployments behind a gateway use, and a
      // token is usually pasted once as a URL query. The username field is gone: Jupyter does not
      // use it, so asking for it only made the form longer.
      name: '', url: '', authMode: 'password', credential: '', cookie: '',
    })

    // A proxy cookie can authenticate on its own when Jupyter has its token disabled.
    const AUTH_MODES = new Map([
      ['password', 'authPassword'],
      ['token', 'authToken'],
      ['cookie', 'authCookie'],
    ])

    // One disclosure per panel. Its list occupies a separate row so it never covers controls.
    function useInlinePicker(scope) {
      const [open, setOpen] = React.useState(null)
      const trigger = React.useRef(null)
      const list = React.useRef(null)
      React.useEffect(() => {
        if (!open || !list.current) return
        const outside = event => {
          if (event.type === 'focusin' && !event.target.matches(':focus-visible')) return
          if (!list.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(null)
        }
        document.addEventListener('click', outside)
        document.addEventListener('focusin', outside)
        return () => {
          document.removeEventListener('click', outside)
          document.removeEventListener('focusin', outside)
        }
      }, [open])

      return function picker({ label, value, options, change, disabled, glyph, className = 'dshj-picker', closed, group }) {
        const expanded = !disabled && open?.scope === scope && open?.label === label
        const selected = options.find(item => item.value === value)
        const caption = selected?.label ?? (value || label)
        const show = () => setOpen({ scope, label })
        function pickerKeys(event) {
          if (event.isComposing) return
          const key = event.key
          if (expanded && key === 'Tab' && !event.shiftKey && event.target === trigger.current) {
            event.preventDefault()
            list.current.querySelector('button')?.focus()
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(key)) return
          if (!expanded && key === 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          if (key === 'Escape') {
            setOpen(null)
            trigger.current.focus()
            return
          }
          if (!expanded) show()
          requestAnimationFrame(() => {
            const items = [...(list.current?.querySelectorAll('button') ?? [])]
            if (!items.length) return
            const index = items.indexOf(document.activeElement)
            const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 :
              index < 0 ? Math.max(0, items.findIndex(item => item.getAttribute('aria-current') === 'true')) :
                (index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            items[next].focus()
          })
        }
        function choice(item) {
          const current = item.value === value
          return h('button', {
            key: item.value, type: 'button', title: item.title || item.label, value: item.value, 'aria-current': current,
            onClick: () => {
              setOpen(null)
              trigger.current?.focus()
              if (!current) return change(item.value)
            },
          }, glyph && icon(glyph, 14), h('span', null, item.label), current ? icon('check', 15) : null)
        }
        return {
          button: h('button', {
            type: 'button', ref: expanded ? trigger : null, className, value, disabled,
            title: label, 'aria-label': caption === label ? label : label + ' · ' + caption, 'aria-expanded': expanded,
            onClick: expanded ? () => setOpen(null) : show, onKeyDown: pickerKeys,
          }, h('span', null, caption), icon(expanded ? 'up' : 'down', 14)),
          list: expanded ? h('div', {
            className: 'dshj-pages', ref: list, role: 'group', 'aria-label': label, onKeyDown: pickerKeys,
          }, options.map(choice), closed?.length ? h('div', { role: 'group', 'aria-label': group },
            h('small', null, group), closed.map(choice)) : null) : null,
        }
      }
    }

    function connectionForm(picker, t, form, setForm, busy, submitConnection, closeConnections, editing = false) {
      const credentialLabel = t(AUTH_MODES.get(form.authMode))
      const onFormField = (name, value) => setForm(current => ({ ...current, [name]: value }))
      const auth = picker({
        label: t('authModeLabel'), value: form.authMode, disabled: editing, className: 'dshj-input dshj-auth-picker',
        options: Array.from(AUTH_MODES, ([value, label]) => ({ value, label: t(label) })),
        change: mode => onFormField('authMode', mode),
      })
      return h('form', {
        className: 'dshj-conn-form',
        'aria-label': t('connectionsTitle'),
        onSubmit: submitConnection,
      },
        h('label', { className: 'dshj-field dshj-field-wide' },
          h('span', { className: 'dshj-field-label' }, t('serverName')),
          h('input', {
            type: 'text',
            className: 'dshj-input',
            value: form.name,
            placeholder: t('serverNamePlaceholder'),
            'aria-label': t('serverName'),
            autoComplete: 'off',
            onChange: (event) => onFormField('name', event.target.value),
          })),
        h('label', { className: 'dshj-field dshj-field-wide' },
          h('span', { className: 'dshj-field-label' }, t('serverUrl')),
          h('input', {
            type: 'url',
            className: 'dshj-input',
            value: form.url,
            // Editing keeps the identity: another address is another server (remove and add).
            disabled: editing,
            placeholder: t('urlPlaceholder'),
            'aria-label': t('serverUrl'),
            onChange: (event) => onFormField('url', event.target.value),
          })),
        h('div', { className: 'dshj-field' },
          h('span', { className: 'dshj-field-label' }, t('authModeLabel')), auth.button, auth.list),
        form.authMode === 'cookie'
          ? null
          : h('label', { className: 'dshj-field' },
            h('span', { className: 'dshj-field-label' },
              credentialLabel),
            h('input', {
              type: 'password',
              className: 'dshj-input',
              value: form.credential,
              placeholder: editing
                ? t('keepCurrent')
                : (form.authMode === 'password' ? t('passwordPlaceholder') : t('tokenPlaceholder')),
              'aria-label': credentialLabel,
              autoComplete: 'off',
              onChange: (event) => onFormField('credential', event.target.value),
            })),
        h('label', { className: 'dshj-field dshj-field-wide' },
          h('span', { className: 'dshj-field-label' }, t('proxyCookie')),
          h('textarea', {
            className: 'dshj-input dshj-cookie',
            value: form.cookie,
            rows: 2,
            spellCheck: false,
            autoComplete: 'off',
            placeholder: !editing ? t('proxyCookiePlaceholder') : t('keepCurrent'),
            title: t('proxyCookieHint'),
            'aria-label': t('proxyCookie'),
            onChange: (event) => onFormField('cookie', event.target.value),
          })),
        h('div', { className: 'dshj-conn-actions' },
          h('button', {
            type: 'submit',
            className: 'dshj-btn dshj-btn-primary',
            // Editing may leave the credential blank: that means "keep the stored one".
            disabled: busy || form.url.trim().length === 0
              || (!editing && (form.authMode === 'cookie'
                ? form.cookie.trim().length === 0
                : form.credential.trim().length === 0)),
          }, !editing ? t('connect') : t('save')),
          h('button', {
            type: 'button',
            className: 'dshj-btn',
            disabled: busy,
            onClick: closeConnections,
          }, t('cancel'))))
    }

    function ServerEditor({ t, target, close, heading }) {
      const [servers, setServers] = React.useState(target.servers)
      const [editing, setEditing] = React.useState(null)
      const [form, setForm] = React.useState(EMPTY_CONNECTION)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [removing, setRemoving] = React.useState(null)
      const picker = useInlinePicker(editing)
      React.useEffect(() => {
        let active = true
        fetch(TASK_ROUTE + '?connections=1', { cache: 'no-store' })
          .then(response => response.json())
          .then(data => {
            if (!Array.isArray(data.servers)) throw new Error(data.error || t('tasksOffline'))
            if (active) setServers(data.servers)
          })
          .catch(cause => { if (active) setError(cause.message) })
        return () => { active = false }
      }, [])
      const edit = server => {
        setEditing(server)
        setError('')
        setRemoving(null)
        setForm(server ? {
          ...EMPTY_CONNECTION, name: server.name ?? '', url: server.url ?? server.key,
          authMode: AUTH_MODES.has(server.authMode) ? server.authMode : 'password',
        } : EMPTY_CONNECTION)
      }
      const submit = async command => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const result = await postTask(command, t)
          close(result.server)
        } catch (cause) {
          setError(cause.message)
          setBusy(false)
        }
      }
      const save = event => {
        event.preventDefault()
        const command = { action: 'connectServer', url: form.url.trim() }
        const name = form.name.trim()
        const cookie = form.cookie.trim()
        if (name) command.name = name
        if (cookie) command.cookie = cookie
        // Blank keeps the stored secret. Cookie-only mode ignores any previously typed credential.
        if (form.credential && form.authMode !== 'cookie') command[form.authMode] = form.credential
        return submit(command)
      }
      const leave = () => close(target.server ?? '')
      return h('section', { className: 'dshj-connections', role: 'region', 'aria-label': t('connectionsTitle') },
        h('header', { className: 'dshj-task-header' }, heading,
          h('button', { type: 'button', className: 'dshj-btn', title: t('close'), disabled: busy, onClick: leave }, t('close'))),
        h('div', { className: 'dshj-connections-grid' },
          h('div', { className: 'dshj-connection-card' },
            h('h2', null, t('connectionsTitle'), h('span', null, servers.length)),
            servers.length === 0 ? h('p', { className: 'dshj-conn-empty' }, t('noServers'))
              : h('div', { className: 'dshj-conn-list' }, servers.map(server => {
                const label = serverOptionLabel(server)
                const confirm = removing === server.key
                return h('div', { key: server.key, className: 'dshj-server-row', 'data-editing': editing?.key === server.key },
                  h('span', { className: 'dshj-task-glyph', 'data-kind': 'server' }, icon('server', 18)),
                  h('div', { className: 'dshj-server-id' },
                    h('span', { className: 'dshj-server-name', title: label }, label),
                    h('span', { className: 'dshj-server-url', title: server.key }, server.url ?? server.key)),
                  h('div', { className: 'dshj-task-actions' },
                    h('span', { className: 'dshj-auth-chip' }, t(AUTH_MODES.get(server.authMode) ?? 'authNone')),
                    h('button', { type: 'button', className: 'dshj-btn', disabled: busy,
                      title: t(confirm ? 'cancel' : 'editServerHint'),
                      'aria-label': t(confirm ? 'cancel' : 'editServer') + ': ' + label,
                      onClick: () => confirm ? setRemoving(null) : edit(server),
                    }, t(confirm ? 'cancel' : 'editServer')),
                    h('button', { type: 'button', className: 'dshj-btn dshj-task-danger', disabled: busy,
                      title: t('forgetServerHint'), 'aria-label': t(confirm ? 'confirmForget' : 'forgetServer') + ': ' + label,
                      onClick: () => confirm ? submit({ action: 'forgetServer', server: server.key, confirm: true }) : setRemoving(server.key),
                    }, t(confirm ? 'confirmForget' : 'forgetServer'))))
              }))),
          h('div', { className: 'dshj-connection-card' },
            h('h2', null, editing ? t('editing') + ' · ' + serverOptionLabel(editing) : t('addServer')),
            connectionForm(picker, t, form, setForm, busy, save, editing ? () => edit(null) : leave, !!editing),
            error && h('div', { className: 'dshj-err', role: 'alert' }, error))))
    }

    /** Server descriptors carry a canonical URL and a host label. */
    function serverOptionLabel(server) {
      if (server.name) return server.name
      const host = new URL(server.url).hostname
      return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? 'localhost' : server.label
    }

    function noteLabel(t, note) {
      const types = 'edit run-start run-end markdown add delete clear clear-all reset import renameNotebook closeNotebook deleteNotebook switchNotebook newNotebook connectServer bindServer forgetServer kernel'.split(' ')
      const action = t('actions').split('|')[types.indexOf(note.type)]
      if (!action) return note.summary
      const status = t('outcomes').split('|')['ok error timeout interrupted disconnected aborted'.split(' ').indexOf(note.status)]
      return [note.page, Number.isInteger(note.index) && note.index >= 0 && '#' + (note.index + 1),
        action, status, Number.isInteger(note.count) && 'In[' + note.count + ']'].filter(Boolean).join(' · ')
    }

    /** The panel body registered into the right sidebar's tab seat. */
    function Notebook(props) {
      ensureStyles()
      const { sessionId, t, useTabInfo } = props
      const [view, setView] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(null)
      const [runningId, setRunningId] = React.useState(null)
      const [editing, setEditing] = React.useState(null)
      const [drafts, setDrafts] = React.useState({})
      const [live, setLive] = React.useState(false)
      const [notesOpen, setNotesOpen] = React.useState(false)
      /** Result of the last command that had something to say — an import's dropped items, say. */
      const [notice, setNotice] = React.useState(null)
      /** The cell whose agent diff is open. One at a time, like the editor. */
      const [diffId, setDiffId] = React.useState(null)
      const [manager, setManager] = React.useState(null)
      /** The hidden file input the Import button clicks. */
      const fileInput = React.useRef(null)

      /**
       * Latest values, for the callbacks that must stay identical across renders.
       *
       * `Cell` is memoized, which only pays off if its props are shallow-equal for cells that did
       * not change — and an inline arrow function is never equal to the last one. The handlers
       * therefore have empty dependency lists and read what they need from here.
       */
      const stateRef = React.useRef(null)
      const sendRef = React.useRef(null)
      /**
       * The notebook on screen, for the effects that must not run before the view arrives.
       *
       * `null` means "no view yet" — that distinction drives the draft effects, which must not
       * write an empty record over what a reload left behind. Once a view exists the name is
       * always a string, and is the fallback draft key for older hosts.
       */
      const notebook = view === null ? null : (typeof view.notebook === 'string' ? view.notebook : 'main')
      // Renaming a page must not strand its drafts or attach them to a reused name.
      const draftKey = view?.notebookId ?? notebook
      const restoredSession = React.useRef(null)
      const notebookRef = React.useRef(null)
      const [projectForm, setProjectForm] = React.useState(null)
      const [preview, setPreview] = React.useState(null)
      const previewKey = JSON.stringify([sessionId, draftKey, view?.revision, view?.syncMode, view?.notes?.map(n => n.uid)])
      React.useEffect(() => {
        if (!notesOpen || !view?.pendingNotes || !view.syncMode) return
        let active = true
        callHost(sessionId, undefined, undefined, 'preview=1').then(result => {
          if (active) setPreview({ key: previewKey, text: result.preview })
        }).catch(cause => { if (active) setError(cause.message) })
        return () => { active = false }
      }, [notesOpen, previewKey])
      notebookRef.current = draftKey
      stateRef.current = { editing, drafts, notebook: draftKey, cells: view?.cells ?? [], t }

      /**
       * Adopt a view returned by the host and remember its revision.
       *
       * A full view is a snapshot taken when the request was handled, and it travels over a
       * different connection than the stream. It can therefore land *after* a newer streamed
       * event and, without this guard, replace the panel with an older notebook. Ignoring a view
       * older than the highest revision already seen keeps the stream authoritative; the next
       * poll fetches whatever was actually missed.
       *
       * A *different* notebook is the exception: its revision counts from its own start and has
       * nothing to compare against. The switch drops the tracker and replaces the cells outright,
       * because no cell of the new page can be the same object as one of the old page.
       */
      const adopt = React.useCallback((next) => {
        const switching = typeof next?.notebook === 'string' && (next.notebookId ?? next.notebook) !== notebookRef.current
        if (switching) {
          panelRevisions.delete(sessionId)
          setManager(null)
          setEditing(null)
        }
        const known = panelRevisions.get(sessionId)
        if (!switching && typeof next?.revision === 'number' && typeof known === 'number' && next.revision < known) return
        if (typeof next?.revision === 'number') panelRevisions.set(sessionId, next.revision)
        setView((current) => (switching ? next : mergeView(current, next)))
        setError(null)
      }, [sessionId])

      const load = React.useCallback(async () => {
        try {
          adopt(await callHost(sessionId))
        } catch (cause) {
          setError(cause.message)
        }
      }, [sessionId, adopt])

      React.useEffect(() => { load() }, [load])

      /**
       * Unsaved edits survive a reload — and a switch to another notebook.
       *
       * A draft is deliberately *not* a command — the host never sees typing — so nothing else can
       * restore it, and an F5 in the middle of a paragraph used to lose the paragraph. Drafts are
       * kept per notebook, so leaving a half-written cell to look at another page and coming back
       * finds it where it was. The editor is only reopened for the notebook it belonged to.
       */
      React.useEffect(() => {
        if (draftKey === null || restoredSession.current === sessionId) return
        restoredSession.current = sessionId
        const saved = readDrafts(sessionId)
        if (saved === null) return
        if (Object.keys(saved.drafts).length > 0) setDrafts(saved.drafts)
        if (saved.notebook === draftKey && saved.editing !== null) setEditing(saved.editing)
      }, [sessionId, draftKey])

      // Written only once the notebook is on screen: before that the state is still empty, and
      // storing "no drafts" then would erase what the restore above just read.
      React.useEffect(() => {
        if (draftKey === null) return
        // Per notebook, so emptiness has to be counted across all of them: a page whose drafts
        // were all saved leaves an empty object behind, which is not a reason to keep the record.
        const hasText = Object.values(drafts).some((page) => page !== null && typeof page === 'object' && Object.keys(page).length > 0)
        writeDrafts(sessionId, editing === null && !hasText ? null : { notebook: draftKey, editing, drafts })
      }, [sessionId, draftKey, editing, drafts])

      /**
       * Drop drafts that have become meaningless.
       *
       * Two ways: the cell was deleted (its id is gone, and a recycled id does not exist), or the
       * host now holds exactly this text — which is what a save looks like from here. Only the
       * notebook on screen is examined: drafts of the other pages have no cells here to compare
       * against, and dropping them on a switch is the one thing this must not do.
       */
      React.useEffect(() => {
        if (draftKey === null) return
        setDrafts((current) => {
          const mine = current[draftKey]
          if (mine === null || typeof mine !== 'object') return current
          let changed = false
          const next = {}
          for (const [id, value] of Object.entries(mine)) {
            const cell = (view?.cells ?? []).find((candidate) => candidate.id === id)
            if (cell === undefined || cell.source === value) {
              changed = true
              continue
            }
            next[id] = value
          }
          if (!changed) return current
          const copy = { ...current }
          if (Object.keys(next).length === 0) delete copy[draftKey]
          else copy[draftKey] = next
          return copy
        })
      }, [view?.revision, draftKey])

      // If the agent ran something in the shared kernel, this picks it up. `since` keeps the steady
      // state down to a two-field answer, and a failed poll never replaces a working panel with an
      // error banner — the next successful poll, or a click, will repair it.
      const poll = React.useCallback(async (fresh = false) => {
        try {
          const next = await callHost(sessionId, undefined, panelRevisions.get(sessionId), fresh === true ? 'fresh=1' : undefined)
          if (next?.unchanged !== true) {
            adopt(next)
            return
          }
          // The short answer carries the two things that change without a revision: the note
          // count (the agent took them) and the run-all flag (a sequence ended between cells).
          setView((current) => {
            if (current === null) return current
            const notes = typeof next.pendingNotes === 'number' && (current.pendingNotes !== next.pendingNotes ||
              current.syncMode !== next.syncMode || JSON.stringify(current.notes ?? []) !== JSON.stringify(next.notes ?? []))
            const kernel = 'kernel' in next && next.notebookId === current.notebookId
            const sequence = typeof next.runningAll === 'boolean' && current.runningAll !== next.runningAll
            const remote = JSON.stringify(current.remote) !== JSON.stringify(next.remote)
            if (!notes && !sequence && !kernel && !remote) return current
            return {
              ...current,
              ...(remote ? { remote: next.remote } : {}),
              ...(kernel ? { kernel: next.kernel } : {}),
              ...(notes ? { syncMode: next.syncMode, pendingNotes: next.pendingNotes, notes: next.notes ?? [] } : {}),
              ...(sequence ? { runningAll: next.runningAll } : {}),
            }
          })
        } catch {
          // Deliberately silent.
        }
      }, [sessionId, adopt])

      // The stream is the primary path: output arrives here as the kernel produces it. Opening it
      // also re-syncs, because a reconnect may have missed events while the connection was down —
      // and `EventSource` reconnects by itself, so a dropped stream heals without the user.
      React.useEffect(() => {
        if (typeof EventSource === 'undefined') return undefined
        const source = new EventSource(`${STREAM_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`)
        source.onopen = () => {
          setLive(true)
          load()
        }
        source.onmessage = (message) => {
          let event
          try {
            event = JSON.parse(message.data)
          } catch {
            return
          }
          // A switch — by another window, or by the panel in this one — is a different document,
          // not an edit to the list on screen. Patched events cannot express that, so this reads
          // the view again. An older host never sends this event, so nothing depends on it.
          if (event?.type === 'cell' && event.notebookId && event.notebookId !== notebookRef.current) return
          if (event?.type === 'notebook') {
            if (event.deletedId) {
              setDrafts(current => {
                const copy = { ...current }
                delete copy[event.deletedId]
                return copy
              })
            }
            load()
            return
          }
          // Keep the poll's `since` in step with what the stream delivered, or the next poll would
          // fetch the whole notebook just to learn what it already has.
          if (typeof event?.revision === 'number') panelRevisions.set(sessionId, event.revision)
          setView((current) => applyEvent(current, event))
          if (event?.settled) poll(true)
        }
        source.onerror = () => {
          setLive(false)
        }
        return () => {
          source.close()
          setLive(false)
        }
      }, [sessionId, load, poll])

      React.useEffect(() => {
        // Only a visible panel polls: a hidden one would spend the user's battery to learn nothing.
        if (typeof document === 'undefined' || document.visibilityState !== 'visible') return undefined
        const interval = live ? POLL_INTERVAL_LIVE_MS : POLL_INTERVAL_MS
        const timer = setInterval(poll, interval)
        const wake = () => { if (document.visibilityState === 'visible') poll() }
        window.addEventListener('focus', wake)
        document.addEventListener('visibilitychange', wake)
        return () => {
          clearInterval(timer)
          window.removeEventListener('focus', wake)
          document.removeEventListener('visibilitychange', wake)
        }
      }, [poll, live])

      React.useEffect(() => {
        if (!['pending', 'saving'].includes(view?.remote?.status)) return
        const timer = setInterval(poll, 1200)
        return () => clearInterval(timer)
      }, [view?.remote?.status, poll])

      /**
       * Send one command and adopt its answer.
       *
       * Returns whether the host accepted it: the connect form is the one caller that has to know,
       * because it closes on success and stays open — with the typed address — on failure. The
       * failure itself is shown by the error banner above, where every command's errors go.
       */
      const send = React.useCallback(async (command, label, options) => {
        const silent = options?.silent === true
        if (!silent) setBusy(label)
        try {
          const next = await callHost(sessionId, command)
          adopt(next)
          // A command's own answer is the only place a one-off message fits: a kernel verb's
          // result, or the list of things an import could not keep.
          setNotice(typeof next?.message === 'string' && next.message.length > 0 ? next.message : null)
          return true
        } catch (cause) {
          setError(cause.message)
          return false
        } finally {
          if (!silent) setBusy(null)
        }
      }, [sessionId, adopt])
      sendRef.current = send

      const onEdit = React.useCallback((id, source) => {
        setEditing(id)
        const page = stateRef.current.notebook
        setDrafts((current) => ({ ...current, [page]: { ...draftsFor(current, page), [id]: draftsFor(current, page)[id] ?? source } }))
      }, [])

      const onDraft = React.useCallback((value) => {
        const { editing: id, notebook: page } = stateRef.current
        setDrafts((current) => ({ ...current, [page]: { ...draftsFor(current, page), [id]: value } }))
      }, [])

      /** A draft is no longer a draft once the host has it. */
      const forgetDraft = React.useCallback((id) => {
        setDrafts((current) => {
          const page = stateRef.current.notebook
          const mine = current[page]
          if (mine === null || typeof mine !== 'object' || !(id in mine)) return current
          const next = { ...mine }
          delete next[id]
          const copy = { ...current }
          if (Object.keys(next).length === 0) delete copy[page]
          else copy[page] = next
          return copy
        })
      }, [])

      /**
       * Save the editor's text.
       *
       * `keepEditing` is what `Ctrl/Cmd+S` asks for: saving is not leaving, and closing the cell
       * under the user's caret because they saved mid-paragraph is the sort of thing that makes a
       * keyboard shortcut worse than no shortcut.
       */
      const onCommit = React.useCallback((id, source, options) => {
        const keep = options?.keepEditing === true
        if (!keep) setEditing(null)
        const cell = stateRef.current.cells.find((candidate) => candidate.id === id)
        if (cell !== undefined && cell.source === source) {
          forgetDraft(id)
          return
        }
        sendRef.current({ action: 'updateCell', id, source }, 'updateCell')
        // While the editor stays open the draft must stay too: dropping it here would fall back to
        // the cell's old source for the round trip, and the text would visibly snap backwards.
        // The view effect drops it once the host holds the same text.
      }, [forgetDraft])

      const onCancel = React.useCallback(() => setEditing(null), [])

      // `Shift+Enter` carries the source with the run: one request instead of two, and the cell
      // starts executing immediately rather than after a full round trip spent saving it. The host
      // answers as soon as the kernel has the code; everything after that arrives on the stream.
      // A markdown cell skips the "running" state: rendering prose is not an execution.
      //
      // `keepEditing` is `Ctrl/Cmd+Enter`: run the cell in place and leave the editor open, which
      // is how a cell is iterated on — change a number, run, read the output, change it again.
      const onRun = React.useCallback(async (id, source, options) => {
        const keep = options?.keepEditing === true
        if (!keep) setEditing(null)
        const cell = stateRef.current.cells.find((candidate) => candidate.id === id)
        const markdown = cell?.kind === 'markdown'
        if (!markdown) {
          setRunningId(id)
          setView((current) => markRunning(current, id))
        }
        // See onCommit: a draft dropped while the editor is open flashes the previous source.
        try {
          const ok = await sendRef.current({ action: 'runCell', id, source }, 'runCell', { silent: true })
          if (!ok && cell) setView(current => current && ({ ...current, cells: current.cells.map(item =>
            item.id === id && item.status === 'running' && item.rev === cell.rev ? cell : item) }))
        } finally {
          if (!markdown) setRunningId(null)
        }
      }, [forgetDraft])

      /**
       * Insert a cell directly below another one.
       *
       * `afterId` is what makes this "below this cell" rather than "at the end": a notebook is
       * read top to bottom, and the place a thought belongs is usually right under the cell that
       * prompted it.
       */
      const onInsert = React.useCallback((id) => {
        sendRef.current({ action: 'addCell', afterId: id }, 'addCell')
      }, [])

      /**
       * Import a `.ipynb` the user picked.
       *
       * Parsed here before it is sent: a file that is not JSON would otherwise come back as a
       * server-side error, and the useful message ("that is not a notebook") is available for free
       * in the browser.
       */
      const onFile = async (event) => {
        const input = event?.target
        const file = input?.files?.[0]
        // Clearing it makes choosing the same file twice fire again, which is what a retry is.
        if (input !== null && input !== undefined) input.value = ''
        if (file === undefined || file === null) return
        let document
        try {
          document = JSON.parse(await file.text())
        } catch {
          setNotice(stateRef.current.t('importBad'))
          return
        }
        await sendRef.current({ action: 'importNotebook', document }, 'importNotebook')
      }

      const onDelete = React.useCallback((id) => { sendRef.current({ action: 'deleteCell', id }, 'deleteCell') }, [])
      const onMove = React.useCallback((id, delta) => { sendRef.current({ action: 'moveCell', id, delta }, 'moveCell') }, [])
      const onClear = React.useCallback((id) => { sendRef.current({ action: 'clearOutput', id }, 'clearOutput') }, [])
      const onKind = React.useCallback((id, kind) => { sendRef.current({ action: 'updateCell', id, kind }, 'updateCell') }, [])

      /**
       * The model's rewrite of a cell is shown as a diff before it becomes the cell.
       *
       * The panel cannot tell the user's intent, but it can make the change visible: a chip says
       * the cell was rewritten, one click shows the line diff, and the two endings are "keep it"
       * (drop the marker) or "put mine back" (one command, because undo is not a second edit).
       */
      const onToggleDiff = React.useCallback((id) => {
        setDiffId((current) => (current === id ? null : id))
      }, [])
      const onAcceptDiff = React.useCallback((id) => {
        setDiffId((current) => (current === id ? null : current))
        sendRef.current({ action: 'dismissDiff', id }, 'dismissDiff')
      }, [])
      const onRevertDiff = React.useCallback((id) => {
        setDiffId((current) => (current === id ? null : current))
        sendRef.current({ action: 'revertCell', id }, 'revertCell')
      }, [])

      const picker = useInlinePicker(draftKey)
      const [terminal, setTerminal] = React.useState(null)
      const hideTerminal = React.useCallback(() => setTerminal(prev => prev && { ...prev, visible: false }), [])

      if (view === null && error === null) return h('div', { className: 'dshj-note', role: 'status' }, t('loading'))
      if (view === null) {
        return h('div', { className: 'dshj-root', role: 'region', 'aria-label': t('title') },
          h('div', { className: 'dshj-err', role: 'alert' }, error),
          h('div', { className: 'dshj-note' }, h('button', { type: 'button', className: 'dshj-btn', onClick: load }, t('retry'))))
      }

      const cells = view.cells ?? []
      const remote = view.remote
      const projectOpen = remote && projectForm?.id === draftKey && projectForm.server === remote.server
      const remoteLabel = remote && t(({ local: 'remoteLocal', pending: 'remotePending', saving: 'remoteSaving',
        saved: 'remoteSaved', error: 'remoteError', conflict: 'remoteConflict' })[remote.status] ?? 'remoteLocal')
      const dirty = cells.some(cell => (draftsFor(drafts, draftKey)[cell.id] ?? cell.source) !== cell.source)
      const remoteAction = async (action, extra) => {
        const ok = await send({ action, notebookId: draftKey, server: remote.server, root: remote.root, ...extra }, action)
        if (ok && action === 'openRemote') setProjectForm(null)
      }
      const onRunAll = () => {
        const edits = cells.flatMap(cell => {
          const source = draftsFor(drafts, draftKey)[cell.id]
          return typeof source === 'string' && source !== cell.source ? [{ id: cell.id, source, base: cell.source }] : []
        })
        if (edits.length && !view.syncMode) return setError(t('restartHost'))
        return send({ action: 'runAll', notebookId: view.notebookId, drafts: edits }, 'runAll')
      }
      const kernel = view.kernel
      const language = languageFor(kernel)
      const busyCell = busy !== null || runningId !== null
      const managing = manager !== null && manager.notebook === notebook && manager.notebookId === draftKey
      const manage = async (action, extra = {}) => {
        if (!managing) return
        const ok = await send({ action, notebook, notebookId: draftKey, ...extra }, action)
        if (ok) {
          setManager(null)
          if (action === 'deleteNotebook') {
            setDrafts(current => {
              const copy = { ...current }
              delete copy[draftKey]
              return copy
            })
          }
        }
      }
      // A page can be bound to a server that is no longer connected. It still renders — the notebook
      // and its cells are local state — but the kernel row must say why a run will fail.
      const serverOff = view.serverConnected === false
      const servers = Array.isArray(view.servers) ? view.servers : []
      const boundServer = typeof view.server === 'string' && view.server.length > 0 ? view.server : null
      const currentServer = servers.find(server => server.key === boundServer)
      const terminalKey = currentServer && JSON.stringify([sessionId, currentServer.key])
      const mounted = terminalKey && terminal?.key === terminalKey
      const expanded = !!(mounted && terminal.visible)
      const terminalLabel = t(expanded ? 'hideTerminal' : 'terminal')
      const boundLabel = view.serverUrl ?? boundServer ?? ''
      const kernelText = serverOff
        ? (boundLabel.length > 0 ? `${t('serverNotConnected')} · ${boundLabel}` : t('serverNotConnected'))
        : kernel === undefined || kernel === null
          ? t('noKernel')
          : `${t('kernel')} ${kernel.name} · ${kernel.state} · ${String(kernel.id).slice(0, 8)}`
      // The picker's options: the connections the host knows, plus a row for the page's own key when
      // it is not connected any more. Without that row a bound-but-forgotten page would have a value
      // no option matches, and the header would silently show the wrong host.
      const serverOptions = servers.map(item => ({ value: item.key, label: serverOptionLabel(item), title: item.url }))
      if (!currentServer) serverOptions.unshift({
        value: boundServer ?? '', label: t('serverNotConnected') + (boundServer ? ' · ' + boundLabel : ''),
      })
      const nameOption = name => ({ value: name, label: name })
      const pages = picker({
        label: t('notebookPicker'), value: notebook, glyph: 'notebook',
        options: (view.notebooks ?? [notebook]).map(nameOption),
        closed: view.closedNotebooks?.map(nameOption), group: t('closedNotebooks'),
        change: name => send({ action: 'switchNotebook', notebook: name }, 'switchNotebook'),
      })
      const hostPicker = picker({
        label: t('serverPicker'), value: boundServer ?? '', glyph: 'server', className: 'dshj-picker dshj-server',
        options: serverOptions, disabled: !servers.length,
        change: server => send({ action: 'bindServer', server }, 'bindServer'),
      })
      const hasNotes = view.pendingNotes > 0
      const notesHeading = t(hasNotes ? 'notesTitle' : 'syncMode')
      const sync = view.syncMode && picker({
        label: t('syncMode'), value: view.syncMode,
        options: ['smart', 'compact', 'off'].map(value => ({ value, label: t(value) })),
        change: mode => send({ action: 'setSyncMode', mode }, 'setSyncMode'),
      })

      return h('div', { className: 'dshj-root', role: 'region', 'aria-label': t('title') },
        h('div', { className: 'dshj-bar' },
          h('div', { className: 'dshj-row' },
            h('div', { className: 'dshj-group dshj-document' },
              // Which page this is. A session can hold several notebooks, and the picker is the only
              // place they are named: the agent always works on the one shown here.
              icon('notebook', 19),
              pages.button,
              h('button', {
                type: 'button',
                className: 'dshj-btn dshj-new',
                title: t('newNotebookHint'),
                'aria-label': t('newNotebookHint'),
                disabled: busy !== null,
                onClick: () => send({ action: 'newNotebook' }, 'newNotebook'),
              }, t('newNotebook')),
              h('button', {
                type: 'button', className: 'dshj-btn', title: t('manageNotebook'),
                'aria-label': t('manageNotebook'), 'aria-expanded': managing,
                disabled: busy !== null,
                onClick: () => setManager(managing ? null : { notebook, notebookId: draftKey, name: notebook }),
              }, '⋯')),
            h('div', { className: 'dshj-group dshj-host' },
              // Where this page runs. Several servers can be connected at once; the value is the view's
              // resolved key, so the picker always reflects what the host says the page is bound to.
              // Choosing another one is a command: the binding belongs to the host, not to this state.
              hostPicker.button,
              actionButton('settings', t('manageServers'), () => props.manageServers(servers, boundServer)))),
          pages.list || hostPicker.list,
          h('div', { className: 'dshj-row dshj-actions' },
            h('div', { className: 'dshj-group' },
              // Run all replaces itself with a stop while a sequence is going: two buttons that both
              // mean "run everything" would leave the user guessing which one is armed.
              view.runningAll === true
                ? h('button', {
                  type: 'button',
                  className: 'dshj-btn dshj-stop',
                  title: t('stopRunAllHint'),
                  onClick: () => send({ action: 'interrupt' }, 'interrupt'),
                }, icon('stop', 14), t('stopRunAll'))
                : h('button', {
                  type: 'button',
                  className: 'dshj-btn dshj-btn-primary',
                  title: t('runAllHint'),
                  disabled: busy !== null || cells.every((cell) => cell.kind !== 'code'),
                  onClick: onRunAll,
                }, icon('play', 14), t('runAll')),
              h('button', { type: 'button', className: 'dshj-btn', disabled: busy !== null, onClick: () => send({ action: 'addCell' }, 'addCell') }, t('addCell'))),
            h('div', { className: 'dshj-group dshj-execution' },
              actionButton('stop', t('interrupt'), () => send({ action: 'interrupt' }, 'interrupt'), kernel == null),
              actionButton('restart', t('restart'), () => send({ action: 'restartKernel' }, 'restartKernel'), busy !== null),
              actionButton('clearAll', t('clearEvery'), () => send({ action: 'clearAllOutputs' }, 'clearAllOutputs'), busy !== null)),
            h('div', { className: 'dshj-group dshj-files' },
              // A link, not a button: the browser's own save dialog and the server's file name.
              h('a', {
                className: 'dshj-btn dshj-tool',
                href: `${DOWNLOAD_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`,
                download: '',
                title: t('exportHint'),
                'aria-label': t('exportIpynb'),
              }, icon('export')),
              h('button', {
                type: 'button',
                className: 'dshj-btn dshj-tool',
                title: t('importHint'),
                disabled: busy !== null,
                onClick: () => fileInput.current?.click(),
                'aria-label': t('importIpynb'),
              }, icon('import')),
              h('input', {
                type: 'file',
                accept: '.ipynb,application/x-ipynb+json,application/json',
                ref: fileInput,
                style: { display: 'none' },
                onChange: onFile,
              })))),
        managing ? h('div', {
          className: 'dshj-notes dshj-manage', role: 'region', 'aria-label': t('manageNotebook'),
          onKeyDown: event => {
            if (!event.isComposing && event.key === 'Escape') setManager(null)
          },
        },
        manager.deleting ? h('span', { role: 'alert' }, notebook, ' · ', t('confirmDelete'))
          : h('input', {
            className: 'dshj-input', 'aria-label': t('renameNotebook'), maxLength: 40,
            value: manager.name, onChange: event => setManager({ ...manager, name: event.target.value }),
            onKeyDown: event => {
              if (!event.isComposing && event.key === 'Enter' && !busy && manager.name.trim()) {
                event.preventDefault()
                manage('renameNotebook', { name: manager.name })
              }
            },
          }),
        manager.deleting ? null : h('button', {
          type: 'button', className: 'dshj-btn', disabled: !!busy || !manager.name.trim() || manager.name.trim() === notebook,
          onClick: () => manage('renameNotebook', { name: manager.name }),
        }, t('renameNotebook')),
        manager.deleting ? null : h('button', {
          type: 'button', className: 'dshj-btn', disabled: !!busy, onClick: () => manage('closeNotebook'),
        }, t('closeNotebook')),
        h('button', {
          type: 'button', className: 'dshj-btn dshj-delete',
          disabled: busyCell || cells.some(cell => cell.status === 'running'),
          onClick: () => manager.deleting ? manage('deleteNotebook', { confirm: true }) : setManager({ ...manager, deleting: true }),
        }, t(manager.deleting ? 'confirmNotebookDelete' : 'deleteNotebook')),
        h('button', { type: 'button', className: 'dshj-btn', onClick: () => setManager(null) }, t('cancel'))) : null,
        notesOpen
          ? h('div', { className: 'dshj-notes', role: 'region', 'aria-label': notesHeading },
            h('div', { className: 'dshj-notes-head' },
              h('span', null, notesHeading),
              sync?.button,
              hasNotes && h('button', {
                type: 'button',
                className: 'dshj-btn',
                onClick: () => {
                  setNotesOpen(false)
                  send({ action: 'discardNotes' }, 'discardNotes')
                },
              }, t('discardNotes'))),
            sync?.list,
            view.syncMode
              ? h('dl', { className: 'dshj-sync-guide' },
                h('dt', null, t('smart')), h('dd', null, t('smartHelp')),
                h('dt', null, t('compact')), h('dd', null, t('compactHelp')))
              : h('p', null, t('restartHost')),
            hasNotes && view.syncMode && h('p', { className: 'dshj-sync-warning' }, t('syncHelp')),
            (view.notes ?? []).map((note, index) => h('div', {
              key: note.key ?? `note-${index}`,
              className: 'dshj-note-row',
            }, noteLabel(t, note), note.uid ? actionButton('remove', t('removeNote') + ' ' + (index + 1),
              () => send({ action: 'discardNote', uid: note.uid }, 'discardNote')) : null)),
            preview?.key === previewKey && preview.text
              ? h('div', null, t('previewText'), h('pre', { className: 'dshj-preview' }, preview.text)) : null)
          : null,
        error !== null ? h('div', { className: 'dshj-err', role: 'alert' }, error) : null,
        notice !== null
          ? h('div', { className: 'dshj-notice', role: 'status' },
            h('span', null, notice),
            h('button', { type: 'button', className: 'dshj-btn', onClick: () => setNotice(null) }, t('dismiss')))
          : null,
        h('div', { className: 'dshj-cells', role: 'list' },
          cells.length === 0 ? h('div', { className: 'dshj-note' }, t('empty')) : null,
          cells.map((cell, index) => h(Cell, {
            key: cell.id,
            cell,
            index,
            count: cells.length,
            t,
            language,
            busy: runningId === cell.id,
            editing,
            draft: draftsFor(drafts, draftKey)[cell.id] ?? cell.source,
            onEdit,
            onDraft,
            onCommit,
            onCancel,
            onRun,
            onInsert,
            onDelete,
            onMove,
            onClear,
            onKind,
            diffOpen: diffId === cell.id,
            onToggleDiff,
            onAcceptDiff,
            onRevertDiff,
          }))),
        projectOpen ? h('div', { className: 'dshj-notes dshj-project-panel', role: 'region', 'aria-label': t('projectTitle') },
          h('small', null, t('projectHelp')),
          h('input', { className: 'dshj-input', 'aria-label': t('projectPath'), value: projectForm.root,
            onChange: e => setProjectForm({ ...projectForm, root: e.target.value }) }),
          h('button', { type: 'button', className: 'dshj-btn', disabled: !!busy || !projectForm.root.trim(),
            onClick: () => remoteAction('setProject', { path: projectForm.root }) }, t('setProject')),
          h('input', { className: 'dshj-input', 'aria-label': t('remoteFile'), placeholder: remote.root + '/notebooks/main.ipynb',
            value: projectForm.file, onChange: e => setProjectForm({ ...projectForm, file: e.target.value }) }),
          h('button', { type: 'button', className: 'dshj-btn', disabled: !!busy || !projectForm.file.trim(),
            onClick: () => remoteAction('openRemote', { path: projectForm.file }) }, t('openRemote')),
          h('div', null, remote.path ?? remote.root, remote.error ? ' · ' + remote.error : '', dirty ? ' · ' + t('projectDraft') : ''),
          h('button', { type: 'button', className: 'dshj-btn dshj-btn-primary', disabled: !!busy || dirty || !remote.root || remote.status === 'saving',
            onClick: () => remoteAction('saveRemote', { copy: remote.status === 'conflict' }) },
          t(remote.status === 'conflict' ? 'copyRemote' : 'saveRemote')),
          h('button', { type: 'button', className: 'dshj-btn', onClick: () => setProjectForm(null) }, t('cancel'))) : null,
        remote ? h('button', { type: 'button', className: 'dshj-project', 'aria-label': t('projectTitle') + ' · ' + remoteLabel,
          'aria-expanded': String(!!projectOpen), title: remote.path ?? remote.root,
          onClick: () => setProjectForm(projectOpen ? null : { id: draftKey, server: remote.server, root: remote.root, file: '' }) },
        icon('folder', 14), h('span', null, remote.root),
        h('span', { role: 'status', className: ['conflict', 'error'].includes(remote.status) ? 'dshj-server-off' : '' }, remoteLabel)) : null,
        mounted ? h(TerminalPane, {
          key: terminalKey, t, server: currentServer.key, visible: expanded, hide: hideTerminal,
        }) : null,
        h('div', { className: 'dshj-status' },
          h('button', {
            type: 'button', className: 'dshj-btn dshj-tool', 'data-tool': 'terminal',
            title: terminalLabel, 'aria-label': terminalLabel, 'aria-expanded': expanded, disabled: !terminalKey,
            onClick: () => setTerminal({ key: terminalKey, visible: !expanded }),
          }, icon('terminal')),
          h('span', {
            className: serverOff ? 'dshj-kernel dshj-server-off' : 'dshj-kernel',
            title: kernelText,
            // A bound-but-forgotten server is a state, not an event: `status` is the role that gets
            // announced whenever the row changes, including on first render.
            role: serverOff ? 'status' : undefined,
          },
            h('span', {
              className: 'dshj-dot',
              'data-ready': String(!serverOff && kernel !== undefined && kernel !== null),
              'data-busy': String(busyCell),
            }),
            kernelText),
          (view.pendingNotes ?? 0) > 0
            ? h('button', {
              type: 'button',
              className: 'dshj-sync',
              title: t('syncHint'),
              'aria-expanded': String(notesOpen),
              onClick: () => setNotesOpen((open) => !open),
            }, `${view.pendingNotes} ${t('syncLabel')}`)
            : h('button', { type: 'button', className: 'dshj-sync dshj-sync-settings', title: t('syncMode'),
              'aria-expanded': String(notesOpen), onClick: () => setNotesOpen(open => !open),
            }, view.syncMode ? t('syncMode') + ' · ' + t(view.syncMode) : t('syncMode')),
          h('span', null, cells.length, ' ', t(cells.length === 1 ? 'cellSingle' : 'cellCount'))))
    }

    /** The tab chip, so a background notebook still shows its name. */
    function NotebookTitle(props) {
      return h('span', null, props.t('title'))
    }

    // DSH also restores the last expanded right pane. Check only its first mounted
    // session. A later manual open, tab change or session switch belongs to the user.
    let explicitlyOpened = false
    function guardStartup(sidebar) {
      const mounted = sidebar.mounted
      if (!mounted?.subscribe) return
      let checked = false
      let first
      let timer
      // The controller announces a session before its saved layout has necessarily been
      // adopted. Wait for a real active tab rather than treating that gap as an empty pane.
      const check = () => {
        const session = mounted.getSnapshot()
        if (checked || explicitlyOpened || !session) return
        first ??= session
        if (session !== first) { checked = true; return }
        const tab = sidebar.active?.()
        if (!tab) return
        checked = true
        if (tab.kind === KIND && sidebar.isExpanded?.()) sidebar.toggleExpanded?.()
      }
      const schedule = () => {
        if (checked) return
        first ??= mounted.getSnapshot()
        clearTimeout(timer)
        timer = setTimeout(check, 0)
      }
      const unsubscribe = mounted.subscribe(schedule)
      const unsubscribeTabs = sidebar.openTabs?.subscribe?.(schedule)
      schedule()
      return () => { checked = true; clearTimeout(timer); unsubscribe(); unsubscribeTabs?.() }
    }

    /** Opening the panel is always an explicit user action. */
    function OpenButton(props) {
      const { t, sidebarRight } = props
      return h('button', {
        type: 'button',
        className: 'dshj-btn',
        title: t('openLabel'),
        onClick: () => {
          try {
            explicitlyOpened = true
            sidebarRight.openTab(KIND)
          } catch {
            // Nothing more to do; the sidebar controller rejects an unmounted session.
          }
        },
      }, t('open'))
    }

    const PANEL_ID = 'jupyterlab-tasks'
    const TASK_ROUTE = 'api/jupyterlab/tasks'

    async function postTask(command, t) {
      const response = await fetch(TASK_ROUTE, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command),
      })
      const result = await response.json()
      if (!result.ok) throw new Error(result.error || t('tasksOffline'))
      return result
    }

    // Read the same summaries as the workspace sidebar. Conversation messages stay in DSH.
    function taskOwner(page, sessions, workspaces, t) {
      const session = sessions?.byId?.[page.session]
      const workspace = workspaces?.items?.find(item => item.sessionIds.includes(page.session))
      const path = workspace?.path || ''
      const project = workspace?.title?.trim() || path.split(/[\\/]/).filter(Boolean).pop() || t('taskUngrouped')
      const title = session?.title?.trim() || t('taskSession') + ' ' + page.session.slice(-8)
      const archived = workspaces?.archivedSessionIds?.includes(page.session)
      return { project, path, title, label: project + ' / ' + title, available: !!session && !archived }
    }

    function useTaskStore(store) {
      return React.useSyncExternalStore?.(notify => store?.subscribe(notify) ?? (() => {}), () => store?.getSnapshot())
    }

    function revealTask(host, session, notebook) {
      const sidebar = host.sidebarRight
      const workspace = host.get('uiWorkspace')
      if (notebook) explicitlyOpened = true
      workspace.openSession(session)
      if (!notebook) return
      // Layout restoration follows the session notification. Wait for the adopted surface
      // and never open a tab in another conversation while it is changing.
      const deadline = Date.now() + 5000
      const open = () => {
        if (sidebar.mounted.getSnapshot() === session) {
          try {
            sidebar.openTab(KIND)
            if (sidebar.isExpanded?.() === false) sidebar.toggleExpanded?.()
            return
          } catch { /* The controller may still be adopting this session. */ }
        }
        if (Date.now() < deadline) setTimeout(open, 80)
      }
      setTimeout(open, 80)
    }

    // Render Markdown images as links. Stored output images use the same-origin asset route.
    function previewMarkdown(text) {
      return String(text ?? '').replace(/!+(?=\[)/g, '')
    }

    function TaskPreview({ t, page, server, serverName, owner, close, navigate, canOpen }) {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [wide, setWide] = React.useState(false)
      const [copied, setCopied] = React.useState('')
      const [request, setRequest] = React.useState({ offset: page.running ? 'running' : 0 })
      const body = React.useRef(null)
      const pane = React.useRef(null)
      const { session, notebookId } = page
      React.useEffect(() => {
        const previous = document.activeElement
        pane.current?.focus()
        const escape = event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
        document.addEventListener('keydown', escape, true)
        return () => { document.removeEventListener('keydown', escape, true); previous?.focus?.() }
      }, [])
      React.useEffect(() => {
        let disposed = false
        let timer
        let offset = request.offset
        const controller = new AbortController()
        const read = async first => {
          try {
            if (!first && document.visibilityState === 'hidden') return
            const params = new URLSearchParams({ preview: '1', server, session, notebookId, offset })
            if (first && request.check) params.set('check', '1')
            const response = await fetch(TASK_ROUTE + '?' + params, { cache: 'no-store', signal: controller.signal })
            const next = await response.json()
            if (disposed) return
            if (next.notebookId !== notebookId || !Array.isArray(next.cells)) throw new Error(next.error || t('tasksOffline'))
            offset = next.start
            setData(next)
            setError('')
          } catch (cause) {
            if (!disposed) setError(cause.message)
          } finally {
            if (!disposed && (page.running || page.runningAll)) timer = setTimeout(() => read(false), 1300)
          }
        }
        read(true)
        return () => { disposed = true; controller.abort(); clearTimeout(timer) }
      }, [request, !!page.running, page.runningAll, page.revision, page.path, page.saveStatus])
      React.useEffect(() => {
        if (!data || !body.current) return
        if (request.offset === 'running') body.current.querySelector('[data-running=true]')?.scrollIntoView({ block: 'center' })
        else if (!request.check) body.current.scrollTop = 0
      }, [request, data?.start, request.offset === 'running' ? data?.running : null])
      const copy = async value => {
        try { await navigator.clipboard.writeText(value); setCopied(value) }
        catch { setError(t('copyFailed')) }
      }
      const remote = data?.remote
      const info = (label, value, copyable) => value && h('div', { className: 'dshj-preview-info' },
        h('span', null, t(label)), h('span', null, value),
        copyable && h('button', { className: 'dshj-task-link', onClick: () => copy(value) }, t(copied === value ? 'taskCopied' : 'taskCopy')))
      const btn = (key, onClick, disabled, glyph) => h('button', {
        type: 'button', className: 'dshj-btn', title: t(key), 'aria-label': t(key), onClick, disabled,
      }, glyph ? icon(glyph, 15) : t(key))
      const lang = languageFor({ name: page.kernelName || data?.language || 'plain' })
      const drafts = draftsFor(readDrafts(session)?.drafts, notebookId)
      const after = data && data.start + data.cells.length
      return h('aside', { ref: pane, tabIndex: -1, className: 'dshj-preview', 'data-wide': wide, 'aria-label': t('taskPreview') },
        h('header', null,
          h('div', { className: 'dshj-row' }, h('strong', null, page.name),
            h('div', { className: 'dshj-task-actions' },
              btn('taskRefresh', () => setRequest({ offset: data?.start ?? 0, check: true }), false, 'restart'),
              btn(wide ? 'taskShrink' : 'taskExpand', () => setWide(!wide), false, wide ? 'shrink' : 'expand'),
              btn('close', close, false, 'x'))),
          h('div', { className: 'dshj-preview-owner' }, owner.label),
          data && h('details', null,
            h('summary', null, t('taskDetails') + ' · ' + t(data.live ? 'taskLive' : 'taskMirror')),
            info('taskServer', serverName), info('taskProject', owner.path, true),
            info('projectPath', remote?.root, true), info('remoteFile', remote?.path, true),
            info('taskSession', session, true), info('kernel', page.kernelId, true),
            remote && h('div', null, t(({ saved: 'remoteSaved', pending: 'remotePending', saving: 'remoteSaving',
              error: 'remoteError', conflict: 'remoteConflict' })[remote.status] || 'remoteLocal'))),
          data?.changed || remote?.status === 'conflict' ? h('div', { role: 'status' }, t('taskChanged')) : null,
          Object.keys(drafts).length ? h('div', null, t('taskDrafts')) : null,
          error && h('div', { className: 'dshj-err', role: 'alert' }, error)),
        h('div', { className: 'dshj-preview-body', ref: body },
          !data ? !error && t('loading') : !data.total ? t('empty') : data.cells.map((cell, i) =>
            h('article', { key: cell.id, 'data-running': cell.status === 'running' },
              h('div', { className: 'dshj-preview-index' }, '#' + (data.start + i + 1),
                cell.status === 'running' ? ' · ' + t('running') : cell.executionCount != null ? '  [' + cell.executionCount + ']' : '',
                cell.unexecuted ? ' · ' + t('unexecuted') : ''),
              cell.kind === 'markdown' ? h(Markdown, { source: previewMarkdown(cell.source) })
                : h('pre', { className: 'dshj-pre' }, tokenNodes(tokenize(cell.source, lang))),
              cell.outputs.length ? h('div', { className: 'dshj-preview-output' },
                cell.outputs.map((output, key) => h(Output, { key, output, t, preview: true }))) : null,
              cell.error && h('pre', { className: 'dshj-pre dshj-error' }, cell.error),
              cell.clipped && h('div', { className: 'dshj-note' }, t('taskClipped'))))),
        h('footer', { className: 'dshj-task-actions' },
          data && (data.start > 0 || after < data.total) && h('div', { className: 'dshj-task-actions' },
            btn('taskPrev', () => setRequest({ offset: data.start - 1 }), !data.start, 'up'),
            (data.start + 1) + '–' + after + ' / ' + data.total,
            btn('taskNext', () => setRequest({ offset: after }), after >= data.total, 'down')),
          data?.running >= 0 && btn('taskLocate', () => setRequest({ offset: 'running' })),
          btn('taskChat', () => navigate(false), !canOpen),
          btn('taskOpen', () => navigate(true), !canOpen)))
    }

    function TaskManager({ t, host, edits }) {
      ensureStyles()
      const [data, setData] = React.useState(null)
      const [server, setServer] = React.useState('')
      const [spec, setSpec] = React.useState('')
      const [pending, setPending] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [filter, setFilter] = React.useState('')
      const [preview, setPreview] = React.useState(null)
      const target = useTaskStore(edits)
      const picker = useInlinePicker(server)
      const sessions = useTaskStore(host?.get('sessions')?.list)
      const workspaces = useTaskStore(host?.get('workspaces')?.list)
      const serial = React.useRef(0)
      const lock = React.useRef(false)
      const loading = React.useRef(false)
      const refresh = React.useCallback(async (quiet = false) => {
        if (quiet && (loading.current || lock.current || document.visibilityState === 'hidden')) return
        const token = ++serial.current
        loading.current = true
        try {
          const response = await fetch(TASK_ROUTE + (server ? '?server=' + encodeURIComponent(server) : ''), { cache: 'no-store' })
          if (response.status === 404) throw new Error(t('tasksOffline'))
          const next = await response.json()
          if (token !== serial.current) return
          if (!Array.isArray(next.servers)) throw new Error(next.error || t('tasksOffline'))
          setData(next)
          if (!quiet) setError('')
        } catch (cause) {
          if (token === serial.current) setError(cause.message || t('tasksOffline'))
        } finally {
          if (token === serial.current) loading.current = false
        }
      }, [server])
      React.useEffect(() => {
        if (target) return
        refresh()
        const timer = setInterval(() => refresh(true), 5000)
        return () => { clearInterval(timer); serial.current++ }
      }, [refresh, target])
      const send = async command => {
        if (lock.current) return
        lock.current = true
        serial.current++
        setBusy(true)
        setPending(null)
        setError('')
        try {
          await postTask({ ...command, confirm: true }, t)
          await refresh()
        } catch (cause) {
          setError(cause.message)
        } finally {
          lock.current = false
          setBusy(false)
        }
      }
      const { servers = [], kernels = [], pages = [], specs = [] } = data ?? {}
      const selected = data?.server ?? server
      const keyFor = page => JSON.stringify([selected, page.session, page.notebookId])
      const current = pages.find(page => keyFor(page) === preview)
      const ownerFor = page => taskOwner(page, sessions, workspaces, t)
      const canOpen = owner => owner.available && !!host?.get('uiWorkspace') && !busy && !pending
      const navigate = async (page, notebook) => {
        if (!canOpen(ownerFor(page)) || lock.current) return
        try {
          if (notebook) {
            lock.current = true
            setBusy(true)
            await postTask({ action: 'open', server: selected, session: page.session, notebookId: page.notebookId }, t)
          }
          revealTask(host, page.session, notebook)
        } catch (cause) {
          setPreview(null)
          setError(cause.message)
        } finally {
          lock.current = false
          setBusy(false)
        }
      }
      const disabled = busy || !!pending || !!data?.error || !!error
      const query = filter.trim().toLowerCase()
      const matches = values => !query || values.join(' ').toLowerCase().includes(query)
      const stateLabel = state => ({ sharedBusy: t('taskSharedBusy'), busy: t('running'), idle: t('taskIdle'), starting: t('taskStarting'),
        restarting: t('taskStarting'), dead: t('taskStopped') })[state] ?? (state || t('taskStopped'))
      const button = (label, onClick, inactive, style = '', glyph) => h('button', {
        type: 'button', className: 'dshj-btn ' + style, disabled: !!inactive, onClick,
      }, glyph ? icon(glyph, 14) : null, label)
      const ask = (key, title, message, command) => setPending({ key, title, message, command: { ...command, server: selected } })
      const confirm = pending && h('div', { className: 'dshj-task-confirm', role: 'alertdialog', 'aria-label': pending.title },
        h('strong', null, pending.title), h('div', null, pending.message),
        h('div', { className: 'dshj-task-actions' },
          button(t('cancel'), () => setPending(null)),
          button(t('taskConfirm'), () => send(pending.command), busy, 'dshj-btn-primary')))
      const row = (key, glyph, title, details, state, actions, ownerLink) => h('div', { className: 'dshj-task-row', key, 'data-selected': preview === key },
        h('span', { className: 'dshj-task-glyph', 'data-kind': glyph }, icon(glyph, 18)),
        h('div', { className: 'dshj-task-copy' }, h('strong', null, title), ownerLink, h('div', null, details)),
        h('span', { className: 'dshj-task-state', 'data-state': state ?? 'stopped' }, stateLabel(state)),
        h('div', { className: 'dshj-task-actions' }, ...actions))
      const notebookRows = []
      for (const page of pages) {
        const { session, notebookId, revision, kernelId } = page
        const owner = ownerFor(page)
        if (!matches([page.name, session, page.path, kernelId, page.kernelName, owner.label, owner.path])) continue
        const key = keyFor(page)
        const target = { session, notebookId, revision, kernelId, active: page.active }
        const running = page.runningAll || page.running
        const seconds = Math.max(0, Math.floor((Date.now() - page.startedAt) / 1000))
        const time = running && page.startedAt ? t('taskElapsed') + ' ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
          : page.updatedAt ? t('taskUpdated') + ' ' + new Date(page.updatedAt).toLocaleString() : ''
        const details = [page.kernelName || page.language, (running ? (page.running || '…') + ' / ' : '') + page.count + ' ' + t('taskCells'), time].filter(Boolean).join(' · ')
        const title = page.name + ' · ' + owner.label
        const show = () => setPreview(key)
        const link = h('button', { className: 'dshj-task-link', onClick: show, title: t('taskPreview'), disabled: !!pending }, page.name)
        const ownerLink = h('button', { className: 'dshj-task-link dshj-owner', disabled: !canOpen(owner),
          title: [owner.path, owner.title, session].filter(Boolean).join(' · '), onClick: () => navigate(page, false) },
          icon('folder', 13), h('span', null, owner.label))
        const actions = [h('button', { className: 'dshj-btn', onClick: show, title: t('taskPreview'),
          'aria-label': t('taskPreview') + ' ' + page.name, disabled: !!pending }, icon('eye', 16))]
        if (running) {
          const owners = pages.filter(item => item.kernelId === kernelId).map(item => item.name)
          actions.push(button(t('taskStop'), () => ask(key, title, t('taskInterruptHint') + ' ' + owners.join(', '),
            { action: 'interrupt', kernelId, session, notebookId }),
            disabled || !kernelId))
        } else {
          if (!kernelId) actions.push(button(t('taskStart'), () => send({ ...target, action: 'start', server: selected }), disabled))
          actions.push(button(t('taskRun'), () => ask(key, title, t(page.active ? 'taskRunHint' : 'taskSwitchHint'),
            { ...target, action: 'run' }), disabled || !page.runnable || (kernelId && page.state !== 'idle'), 'dshj-btn-primary', 'play'))
        }
        notebookRows.push(row(key, 'notebook', link, details, running ? 'busy' : page.state === 'busy' ? 'sharedBusy' : page.state, actions, ownerLink))
      }
      const kernelRows = []
      for (const kernel of kernels) {
        const owners = pages.filter(page => page.kernelId === kernel.id).map(page => page.name + ' · ' + ownerFor(page).label)
        const names = [...kernel.paths, ...owners]
        if (!matches([...names, kernel.name, kernel.id, kernel.state])) continue
        const title = kernel.name + ' · ' + kernel.id.slice(0, 8)
        const detail = [names.join(', '), kernel.connections != null && kernel.connections + ' ' + t('taskClients'),
          kernel.lastActivity && new Date(kernel.lastActivity).toLocaleString()].filter(Boolean).join(' · ')
        const control = (action, label, hint) => button(t(label), () => ask(kernel.id, title,
          [t(hint), names.join(', ')].filter(Boolean).join(' '), { action, kernelId: kernel.id }), disabled,
        action === 'shutdown' ? 'dshj-task-danger' : '')
        kernelRows.push(row(kernel.id, 'server', title, detail, kernel.state, [
          control('interrupt', 'interrupt', 'taskInterruptHint'),
          control('restart', 'restart', 'taskRestartHint'),
          control('shutdown', 'taskShutdown', 'taskShutdownHint'),
        ]))
      }
      const section = (heading, rows, empty, controls, choices) => h('section', null,
        h('div', { className: 'dshj-row dshj-task-heading' }, h('h2', null, t(heading), h('span', null, rows.length)), controls), choices,
        h('div', { className: 'dshj-task-list' }, rows.length ? rows : h('div', { className: 'dshj-note' }, t(query ? 'taskNoMatch' : empty))))
      const kernelName = specs.includes(spec) ? spec : specs[0]
      const hosts = picker({
        label: t('taskServer'), value: selected, glyph: 'server', disabled: busy || !servers.length,
        options: servers.map(item => ({ value: item.key, label: item.name || item.label || item.key, title: item.url })),
        change: key => { setServer(key); setPreview(null); setData(null); setSpec(''); setPending(null); setError('') },
      })
      const kernelTypes = picker({
        label: t('taskType'), value: kernelName, disabled, change: setSpec,
        options: specs.map(value => ({ value, label: value })),
      })
      const heading = h('div', { className: 'dshj-task-title' },
        h('span', { className: 'dshj-task-glyph' }, icon('server', 23)),
        h('h1', null, t('taskTitle')))
      // An expired credential must be editable even when the task list cannot load.
      if (target) return h('main', { className: 'dshj-root dshj-tasks', 'aria-label': t('taskTitle') },
        h('div', { className: 'dshj-task-content' },
          h(ServerEditor, { key: target.id, t, target, heading, close: key => {
            if (edits.getSnapshot() !== target) return
            setServer(key)
            setData(null)
            setPreview(null)
            setPending(null)
            setSpec('')
            setError('')
            edits.set(null)
          } })))
      return h('main', { className: 'dshj-root dshj-tasks', 'data-preview': !!current, 'aria-label': t('taskTitle') },
        h('div', { className: 'dshj-task-content' },
          h('header', { className: 'dshj-task-header' }, heading,
            h('div', { className: 'dshj-task-header-actions' },
              button(t('manageServers'), () => edits.set({ servers, server: selected }), busy, '', 'settings'),
              button(t('taskRefresh'), () => refresh(), busy, '', 'restart'))),
          h('div', { className: 'dshj-row dshj-task-bar' },
            h('label', null, icon('server', 16), hosts.button),
            h('label', null, icon('search', 16), h('input', { type: 'search', className: 'dshj-input', 'aria-label': t('taskSearch'), placeholder: t('taskSearch'),
              value: filter, onChange: e => setFilter(e.target.value) }))),
          hosts.list,
          error || data?.error ? h('div', { role: 'alert', className: 'dshj-err' }, error || data.error)
            : !data ? h('div', { role: 'status' }, t('loading'))
              : !servers.length ? h('p', null, t('taskNoServer')) : null,
          busy ? h('div', { role: 'status', className: 'dshj-note' }, t('taskWorking')) : null,
          confirm,
          data?.server && !data.error ? h('div', null,
            section('taskBooks', notebookRows, 'taskNoBooks'),
            section('taskKernels', kernelRows, 'taskNoKernels',
              specs.length ? h('div', { className: 'dshj-task-actions dshj-task-new' },
              kernelTypes.button,
              button(t('taskNew'), () => send({ action: 'newKernel', server: selected, name: kernelName }), disabled, '', 'plus')) : null, kernelTypes.list))
            : null),
        current && h(TaskPreview, { key: preview, page: current, server: selected, t,
          serverName: servers.find(item => item.key === selected)?.name || selected,
          owner: ownerFor(current), canOpen: canOpen(ownerFor(current)), close: () => setPreview(null),
          navigate: notebook => navigate(current, notebook) }))
    }


    const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']

    function apply(ctx) {
      ensureStyles()
      // Register the dictionaries before binding a translator to the namespace.
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'jupyterlab: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.effect(() => guardStartup(ctx.sidebarRight), 'jupyterlab: initial right pane')

      // Only public connection metadata crosses panes. Credentials live in ServerEditor.
      let target = null
      let editId = 0
      const listeners = new Set()
      const edits = {
        getSnapshot: () => target,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(next) {
          target = next
          for (const listener of listeners) listener()
        },
      }

      // Root-scope navigation shares an id with the keyed main view. Neither opens a tab.
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ host: ctx, edits }),
      }, TaskManager))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 20, locale: NS, label: () => t('taskNav'),
      }, ({ size }) => icon('server', size)))

      // 1. The page type: a kind-only tab, so it is opened by name and never claims a resource.
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TYPE_ID,
        kind: KIND,
        priority: 'extension',
        title: () => t('title'),
        keepMounted: true,
        // The panel's own add control lists this, which is the idiomatic way back in after closing.
        guide: [{ id: 'notebook', order: 30, title: () => t('title'), description: () => t('openLabel') }],
      }), 'jupyterlab: notebook tab type')

      // 2. The body and the chip title, both under the type's id.
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TYPE_ID,
        locale: NS,
        inject: (sessionId) => ({
          sessionId,
          manageServers(servers, server) {
            edits.set({ servers, server, id: ++editId })
            ctx.get('layout').selectPanel(PANEL_ID)
          },
        }),
      }, Notebook))

      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: TYPE_ID,
        locale: NS,
      }, NotebookTitle))

      // 3. An entry point in the composer row.
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'jupyterlab-notebook',
        order: 40,
        locale: NS,
        inject: () => ({ sidebarRight: ctx.sidebarRight }),
      }, OpenButton))
    }

    return { inject, apply }
  },
})
