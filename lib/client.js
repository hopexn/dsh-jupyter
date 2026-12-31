/**
 * Browser half of the JupyterLab plugin: the notebook panel in the right sidebar.
 *
 * Served as-is to the page, so this file is a plain script in the harness's lazy-CJS module format:
 * it registers a factory with `window.__ModuleLoader__`, with React and optional DSH UI
 * primitives supplied by the host. No build step, no JSX, no bundled React — styling uses the
 * theme's own custom properties so the panel follows light and dark themes.
 *
 * The notebook panel only selects a server. Jupyter Manager owns the connection list and form.
 * The connection form is the one place a credential exists on this side
 * of the wire — it lives in that form, goes only into the body of `checkCookie` or `connectServer`, and is cleared
 * when the form closes. It is never written to a draft, to `sessionStorage`, or to a URL.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-jupyterlab',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // Hosts may omit the primitives package, individual exports or
    // Factory providers. Never make a pane depend on an internal component rendering.
    const ui = (() => {
      try { return require('@deepseek-ai/dsh-client-ui-primitives/client') ?? {} }
      catch { return {} }
    })()

    class UIBoundary extends React.Component {
      state = { failed: false }
      static getDerivedStateFromError() { return { failed: true } }
      render() {
        const { fallback, children } = this.props
        return this.state.failed ? (typeof fallback === 'function' ? fallback() : fallback) : children
      }
    }

    function optionalUI(content, fallback, key) {
      if (content == null || content === false) return typeof fallback === 'function' ? fallback() : fallback
      return h(UIBoundary, { fallback, key }, content)
    }

    function factorySlot(render, name, props, fallback = null) {
      if (!render) return fallback
      try {
        return optionalUI(render(name, props, { fallback }), fallback)
      } catch { return fallback }
    }

    const HOST_ICONS = {
      next: 'ChevronRight', prev: 'ChevronLeft', up: 'ChevronUp', down: 'ChevronDown',
      refresh: 'Refresh', restart: 'Refresh', history: 'Clock', pin: 'Pin', quote: 'Quote',
      eye: 'Eye', expand: 'Fullscreen', x: 'Close', search: 'Search', settings: 'Settings',
      play: 'Play', gridCopy: 'Copy', gridFilter: 'SlidersTwo', gridOrder: 'ChevronsUpDown',
      import: 'Upload', export: 'Download', plus: 'Plus', check: 'Check', folder: 'FolderOpen',
      terminal: 'Terminal', remove: 'Trash', server: 'Database', more: 'Ellipsis',
      profile: 'Gauge', links: 'Branch', variables: 'Cube', queue: 'Queue',
    }

    function control({ nativeTitle, ...props }, ...children) {
      const fallback = () => h('button', props, ...children)
      const { title, className = '', key, ...attrs } = props
      // Portal tooltips sit behind native dialogs. Dense lists also keep native titles.
      const tip = !nativeTitle && title && ui.Tooltip
      if (!ui.Button && !tip) return fallback()
      // DSH's toolbar variant has a dark translucent fill for overlays on media.
      const variant = className.includes('dshj-btn-primary') ? 'primary' : 'ghost'
      const button = h(ui.Button || 'button', {
        ...attrs, className, title: tip ? undefined : title,
        ...(ui.Button && { size: 'sm', variant, 'data-dshj-host': true }),
      }, ...children)
      return optionalUI(tip ? h(ui.Tooltip, { label: title, side: 'bottom', delayMs: 400, portal: true }, button) : button, fallback, key)
    }

    function pill(props, label) {
      const { key, ...attrs } = props
      const active = props['aria-pressed'] ?? (props['aria-expanded'] === 'true')
      return optionalUI(ui.Pill && h(ui.Pill, { ...attrs, active, 'data-dshj-host': true }, label),
        () => control(props, label), key)
    }

    function tag(label, tone, className) {
      return optionalUI(ui.Tag && h(ui.Tag, { tone }, label), () => h('span', { className }, label))
    }

    function textInput(props) {
      return optionalUI(ui.Input && h(ui.Input, { ...props, className: 'dshj-host-input' }), () => h('input', props))
    }

    function checkbox({ label, checked, onChange, disabled, title }) {
      return optionalUI(ui.Checkbox && h(ui.Checkbox, { label, checked, onChange, disabled, title }),
        () => h('label', { title },
          h('input', { type: 'checkbox', checked, disabled, onChange: () => onChange(!checked) }),
          h('span', null, label)))
    }

    // Follow SegmentedControl's IDs for both tab primitives. Inactive targets stay
    // in the DOM, but only the current view mounts its content (including secrets).
    function tabSet(id, options, value, attrs) {
      const items = options.map(option => ({
        ...option, id: id + '-' + option.value, panelId: id + '-' + option.value + '-panel',
      }))
      const panels = content => items.map(item => h('section', {
        ...attrs, key: item.id, id: item.panelId, role: 'tabpanel',
        'aria-labelledby': item.id, hidden: item.value !== value,
      }, item.value === value && content))
      return { items, panels }
    }

    function fileIcon(type, path, size = 16) {
      const folder = type === 'directory'
      return optionalUI(ui.FileTypeIcon && h(ui.FileTypeIcon, {
        size, ...(folder ? { kind: 'folder' } : type === 'notebook' ? { kind: 'code' } : { path }),
      }), () => icon(folder ? 'folder' : type === 'notebook' ? 'notebook' : 'eye', size))
    }

    function pathLabel(path, fallback = path) {
      if (!path) return fallback
      return optionalUI(ui.PathLabel && h(ui.PathLabel, { path, dir: 'auto' }), fallback)
    }

    function failureNotice(t, message, onRetry, role = 'alert') {
      return optionalUI(ui.FailureNotice && h(ui.FailureNotice, {
        message, role, onRetry, retryLabel: onRetry ? t('retry') : undefined,
      }), () => h('div', { className: onRetry ? 'dshj-grid-message' : 'dshj-err', role }, message,
        onRetry && control({ type: 'button', className: 'dshj-btn', onClick: onRetry }, t('retry'))))
    }

    // A render error can mount the fallback long after the first effect ran. Attach
    // show/close to the native node itself and keep the callback stable across edits.
    function useNativeDialog() {
      const node = React.useRef(null)
      const bind = React.useCallback(element => {
        node.current?.close()
        node.current = element
        if (!element) return
        element.showModal()
        element.querySelector('[data-modal-autofocus]')?.focus()
      }, [])
      return { bind, node }
    }

    // Forms use DSH's title, close button and footer. Data views supply their own
    // toolbar while sharing the same mask, focus stack and Escape handling.
    function panelDialog(t, native, { title, className, close, busy, glyph, onKeyDown, nativeOnly }, body, footer) {
      const cancel = () => { if (!busy) close() }
      const fallback = () => h('dialog', {
        ref: native.bind, className, 'aria-label': title, onKeyDown,
        onCancel: event => { event.preventDefault(); cancel() },
      }, glyph && h('header', null, icon(glyph, 18), title,
        control({ type: 'button', className: 'dshj-btn dshj-tool', disabled: busy,
          'aria-label': t('close'), onClick: cancel }, icon('x'))),
      body, footer)
      return optionalUI(!nativeOnly && ui.Modal && h(ui.Modal, {
        open: true, title, onClose: cancel, className: 'dshj-modal ' + className,
        ...(glyph ? { closeLabel: t('close'), contentClassName: 'dshj-modal-content', footer }
          : { headless: true, onKeyDownCapture: onKeyDown }),
      }, body), fallback)
    }

    function stateDot(status, attrs) {
      const state = ({ idle: 'done', ok: 'done', busy: 'ongoing', sharedBusy: 'ongoing', executing: 'ongoing',
        queued: 'warning', starting: 'warning', restarting: 'warning', preparing: 'warning',
        error: 'error', dead: 'error', timeout: 'error', aborted: 'warning', disconnected: 'error' })[status] || 'idle'
      return optionalUI(ui.StateDot && h(ui.StateDot, { state, size: 8 }), () => h('span', { className: 'dshj-dot', 'aria-hidden': true, ...attrs }))
    }

    function confirmation(t, title, description, onCancel, onConfirm, disabled, fallback) {
      return optionalUI(ui.Modal && h(ui.Modal, {
        open: true, title, description, tone: 'warning', closeLabel: t('close'), onClose: onCancel,
        footer: h('div', { className: 'dshj-task-actions' },
          control({ type: 'button', className: 'dshj-btn', 'data-modal-autofocus': '', onClick: onCancel }, t('cancel')),
          control({ type: 'button', className: 'dshj-btn dshj-btn-primary', disabled, onClick: onConfirm }, t('taskConfirm'))),
      }), fallback)
    }

    function successToast(render, text, seq, onDone) {
      return factorySlot(render, 'workspace.toast.content', { text, tone: 'success', seq, onDone },
        optionalUI(ui.Toast && h(ui.Toast, { text, tone: 'success', onDone, key: seq }), null, seq))
    }

    async function writeClipboard(text) {
      if (ui.writeClipboard) {
        try { if (await ui.writeClipboard(text)) return } catch { /* try the browser */ }
      }
      await globalThis.navigator.clipboard.writeText(text)
    }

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
    const CHART_PREFIX = 'dshj:charts:'
    const MAX_CHARTS = 4
    const CHART_ASSET = /^api\/jupyterlab\/asset\?name=[a-f0-9]{20}\.(?:png|jpg|gif|webp)$/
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
      quoteExperiment: 'Quote parameters and metrics',
      recipeColumn: 'Column', sampleAgain: 'Refresh', sourcesChanged: 'Saved cells changed',
      useValues: 'Read current scalars', scalarHint: 'Enter comma-separated variable names to read current numeric or boolean values. Values can differ from those at run time.',
      scalarInvalid: 'Choose up to 20 existing finite numeric or boolean variables per field.',
      notebookTools: "Notebook tools",
      changes: "Review",
      experiments: "Experiments",
      resources: "Resources",
      exportReport: "Export report",
      recovery: "Recovery & diagnosis",
      upstream: "Required cells",
      runUpstream: "Review upstream run",
      diagnose: "Diagnose",
      otherKernel: "Different kernel",
      checkEffects: "Check for side effects",
      missingVars: "Names not found",
      similarColumns: "Possible columns",
      reviewHints: "Review",
      varKind: "Type",
      varShape: "Shape",
      variables: "Variables",
      recoveryHelp: "Estimates use saved Python sources. Review file writes, training and other side effects before running. Missing names may be local to a function.",
      saveFirst: "Save or discard drafts first.",
      diagnosticPreview: "Extra context sent with the error",
      queueFix: "Quote for repair in next message",
      fixNameError: "Check spelling and run the cell that defines the missing name.",
      fixKeyError: "Check keys, column names, spaces and case.",
      fixModuleNotFoundError: "Check the package in this kernel’s Python environment.",
      fixFileNotFoundError: "Check the kernel working directory and file path.",
      fixTypeError: "Check argument types and the function signature.",
      fixValueError: "Check dimensions, missing values and conversions.",
      fixIndexError: "Check the index against the current shape.",
      confirmAction: "Confirm",
      undoHelp: "Review agent changes on this page. Undo restores source only. Changed cells lose their displayed outputs. Variables and file operations remain.",
      roundsDropped: "Older or oversized turns were omitted.",
      noChanges: "No agent changes pending review.",
      acceptAll: "Accept all",
      undoRound: "Undo turn",
      editedLater: "Edited since",
      acceptChange: "Accept",
      checkpoints: "Source checkpoints",
      checkpointHelp: "Keep up to five local snapshots. Restoring replaces all saved cells and saves the current source first.",
      recordName: "Name",
      savePoint: "Save checkpoint",
      restorePoint: "Replace page",
      removeRecord: "Remove",
      saveExperiment: "Save experiment",
      experimentHelp: "Choose a run in cell history to save its source, outputs and measurements.",
      measurementHelp: "Enter optional JSON objects with scalar values. The record stays in this project.",
      params: "Parameters",
      metrics: "Metrics",
      elapsedTime: "Run time",
      copyExperiment: "Insert source as new cell",
      resourceHelp: "Kernel host totals sampled while Python is idle. CPU and memory require psutil. GPU memory requires pynvml.",
      autoSample: "Every 10 seconds while open",
      memoryUsed: "Memory used",
      diskUsed: "Working volume",
      unavailableMetric: "Unavailable",
      reportHelp: "Select saved cells. Reports include text and static images. Review sensitive outputs before sharing.",
      format: "Format",
      includeCode: "Include code",
      transform: "Transform",
      recipeHelp: "Select visible text columns and add steps in order. Review the code before running. It writes a copy to result and previews 20 rows.",
      operation: "Operation",
      valueColumn: "Value column",
      pivotColumn: "Column axis",
      aggregate: "Aggregate",
      inputValue: "Value",
      addStep: "Add step",
      insertRecipe: "Insert code",
      op_dropna: "Drop missing",
      op_fill: "Fill missing",
      op_dedup: "Deduplicate",
      op_contains: "Contains",
      op_equals: "Equals",
      op_above: "Greater than",
      op_below: "Less than",
      op_asc: "Sort ascending",
      op_desc: "Sort descending",
      op_drop: "Drop column",
      op_convert: "Convert type",
      op_rename: "Rename",
      op_group: "Group by",
      op_pivot: "Pivot table",
      op_bar: "Bar chart",
      op_line: "Line chart",
      op_scatter: "Scatter plot",
      pinProfile: "Set baseline",
      clearProfile: "Clear baseline",
      compareHelp: "Current column window matched by name. Values use each profile’s sample.",
      missingRate: "Missing",
      uniqueCount: "Unique",
      outlierCount: "Outliers",
      medianValue: "Median",
      meanValue: "Mean",
      wrap: 'Wrap lines', unwrap: 'Turn off wrapping', footnotes: 'Footnotes', imageActions: 'Image actions',
      copyValue: 'Copy value', copyPath: 'Copy path', copyPretty: 'Copy formatted JSON', copyCompact: 'Copy compact JSON',
      taskSuccess: 'Operation completed',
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
      vars: 'Variables', deps: 'Dependencies', inspectHeight: 'Resize inspector',
      varsSearch: 'Search names or types', varsApply: 'Search variables', varsRefresh: 'Refresh variables',
      varsName: 'Name', varsType: 'Type', varsSize: 'Shape', varsView: 'Inspect', varsTable: 'Open live table',
      varsNext: 'Next variables', varsPrev: 'Previous variables', varsBack: 'Back to variables', varsSample: 'Sample',
      varsNone: 'No public variables yet.', varsMiss: 'No variables match.', varsNoValue: 'No sample for this value.',
      varsBusy: 'The kernel is busy. Try again when it is idle.', varsWait: 'Reading variables…',
      varsIdle: 'Run a Python cell or connect to a running notebook to see variables.',
      varsLanguage: 'Variable inspection needs a Python kernel.', varsChanged: 'The notebook or kernel changed. Refresh and try again.',
      varsGone: 'This variable is no longer available.', varsNotTable: 'This variable is no longer a pandas DataFrame.',
      varsLarge: 'Too many values to scan. Narrow the filter or remove sorting.',
      varsTimeout: 'Inspection timed out. The kernel was left running.', varsLimit: 'This request exceeds the preview limit.',
      varsFailed: 'Unable to read this value.', varsLimited: 'Partial preview', varsList: 'Variable browser',
      depsTitle: 'Cell dependencies', depsPick: 'Select a cell', depsHere: 'Selected cell',
      depsIn: 'Inputs from', depsOut: 'Used by', depsMore: 'Indirectly affects', depsDefines: 'Defines',
      depsEmpty: 'No Python code cells on this page.', depsNone: 'None', depsJump: 'Go to cell',
      depsEstimate: 'Estimated from Python code in page order, including drafts.',
      depsWarn: 'Some code could not be analyzed. Links may be incomplete.', depsStale: 'Check before rerunning',
      depsNotPython: 'Dependency analysis is available for Python cells.',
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
      chooseKernel: 'Connect to a JupyterLab kernel', sharedKernel: 'Shared kernel', kernelGone: 'Kernel unavailable',
      kernelLoading: 'Looking for open notebooks…', kernelEmpty: 'Open a notebook with a running kernel in JupyterLab, then refresh.',
      kernelScope: 'Pages using this kernel in this conversation', kernelAttach: 'Connect', kernelDetach: 'Disconnect',
      kernelHelp: 'Shares variables and keeps the kernel’s working directory. Files and edits stay separate. Interrupting affects everyone.',
      kernelDetachHelp: 'JupyterLab keeps running. To reconnect, select the notebook again.',
      kernelRestartHelp: 'Restart shared kernels in Jupyter Manager',
      kernelActive: 'Connected', kernelWait: 'Wait for running cells to finish before switching.',
      refSource: 'Quote cell', refOutput: 'Quote output', refError: 'Quote error',
      refSave: 'Save the draft before quoting this cell', refHint: 'Queued for the next agent step. Click to preview.',
      refQueue: 'References', refQueued: 'Queued', refHelp: 'Manual references are included even with automatic sync off.',
      refShort: 'Cell|Output|Error', kernelProject: 'A shared kernel keeps its original working directory.',
      refFull: 'Remove a reference to make room for this one.',
      pinnedCharts: 'Pinned charts', enlargeChart: 'Enlarge image', pinChart: 'Pin image', unpinChart: 'Unpin',
      chartsFull: 'Unpin an image first', chart: 'Chart', chartMissing: 'Image unavailable',
      zoomIn: 'Zoom in', zoomOut: 'Zoom out', fitChart: 'Fit to window',
      gridReload: 'Refresh table', gridCopy: 'Copy page', gridExpand: 'Expand table', gridShrink: 'Collapse table',
      gridFilter: 'Filter this page of columns', gridColumn: 'Filter by column', gridApply: 'Apply filter', gridClear: 'Clear filter',
      gridAsc: 'Sort ascending', gridDesc: 'Sort descending', gridUnsort: 'Clear sort', gridReset: 'Reset table',
      gridIndex: 'Index', gridRows: 'Rows', gridCols: 'Columns', gridPrev: 'Previous rows', gridNext: 'Next rows',
      gridLeft: 'Previous columns', gridRight: 'Next columns', gridEmpty: 'No rows to display', gridNull: 'Missing value',
      gridCopyFail: 'Clipboard unavailable. Select and copy the text below.', gridLoading: 'Loading table…', gridShort: 'Some values or pages are shortened to fit the preview.',
      profileTitle: 'Data quality', profileOverview: 'Columns', profilePairs: 'Correlations', profileRefresh: 'Refresh analysis',
      profileLoading: 'Analyzing columns…', profileRows: 'All rows', profileSample: 'Evenly sampled rows',
      profileUnfiltered: 'Uses the original DataFrame, regardless of the table filter.',
      profileMissing: 'Missing', profileUnique: 'Distinct', profileOutliers: 'Outliers', profileDistribution: 'Distribution',
      profileAbsent: 'No observed values', profileInfinite: 'Infinite', profileUnsupported: 'Unsupported objects',
      profileTop: 'Most frequent values', profileBlank: 'Empty string', profileFinite: 'Finite', profileMin: 'Min',
      profileMax: 'Max', profileMean: 'Mean', profileMedian: 'Median', profileRange: 'Outlier limits',
      profileHelp: 'Expand a column for details. Distinct counts exclude missing values. Outliers fall more than 1.5 IQR below Q1 or above Q3.',
      profileCompare: 'Compare with', profileAll: 'All pairs on this page', profileReset: 'Reset analysis',
      profilePairHelp: 'Pearson r uses rows with two finite values. A dash means fewer than two pairs or a constant value. Choose a column to compare across pages.',
      profileFew: 'Choose two numeric columns, or pin one and change pages.', profileNone: 'This DataFrame has no columns.',
      profileOversize: 'Too much text to analyze. Try a smaller DataFrame.', profileNoData: 'No rows to analyze.',
      profilePrecision: 'Some values are too close to distinguish at display precision. Bins are numbered from low to high.',
      running: 'running…',
      runQueued: 'Queued', runPrep: 'Preparing', runActive: 'Running', runDone: 'Completed',
      runWait: 'Wait', runDuration: 'Execution', runFrom: 'Ran on', runHere: 'Current',
      runHistory: 'Run history', runHistoryShort: 'History', runMissing: 'No history available',
      runSource: 'Code', runResult: 'Result', runCopy: 'Restore code', runClear: 'Clear history',
      runCopyHint: 'Replace the saved code only. Outputs and kernel state stay as they are.',
      runClearHint: 'Delete all runs for this cell? Current outputs and queued references will stay.',
      runShortened: 'Excerpt only', runSave: 'Save your draft before restoring code.',
      runUnknown: 'Unknown source', runCodeQuote: 'Quote code', runSame: 'Same as current code',
      placeholder: 'Write code, then press Shift+Enter to run it.',
      toggleKind: 'Switch between a code cell and a markdown cell',
      render: 'Render',
      mdPlaceholder: 'Markdown: write prose, then press Shift+Enter to render it.',
      syncLabel: 'queued',
      syncMode: 'Context sync', smart: 'Smart', compact: 'Compact', off: 'Off',
      smartHelp: 'Includes saved code and output excerpts from the selected cell.',
      compactHelp: 'Cell identity, run status and errors. Errors may contain code.',
      syncHelp: 'Changing modes clears automatic updates only.',
      previewText: 'Next message', removeNote: 'Remove from queue', draftLabel: 'Unsaved', unexecuted: 'Modified · not run',
      clearEvery: 'Clear all outputs',
      projectTitle: 'Remote project', projectPath: 'Project folder', setProject: 'Use folder',
      openRemote: 'Open copy', remoteFile: 'Notebook path', saveRemote: 'Save now', copyRemote: 'Save a copy',
      projectFiles: 'Project files', fileBack: 'Back to files', fileUp: 'Parent folder', fileRefresh: 'Refresh files',
      fileActions: 'File actions', fileUpload: 'Upload file', fileDownload: 'Download', filePreview: 'Preview text',
      fileRead: 'Insert Python code', fileInserted: 'Added a code cell at the end of the notebook.',
      fileEmpty: 'Empty folder', fileMissing: 'Upload a file or use this folder to create the project.',
      fileLimit: 'Preview and transfer are limited to files up to 8 MiB.', fileShort: 'Showing the first 16 KiB.',
      fileNotebooks: 'Use Import for .ipynb files.', filePartial: 'Only the first 500 items are shown.',
      fileUploaded: 'Uploaded', fileWait: 'Uploading…', fileReceiving: 'Downloading…',
      projectHelp: 'Paths start at the Jupyter file browser root. Changing folders affects all pages on this server in this project on their next run. Opened files become separate copies.',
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
      runPlan: 'Choose cells to run', runAffected: 'Rerun with dependents', runSelected: 'Run selected',
      planFrom: 'From', planThrough: 'Through', planAll: 'Select all', planNone: 'Clear selection',
      planHint: 'Only checked cells will be saved and run, from top to bottom.',
      planEstimate: 'Python dependencies are estimated from this page. Check the selection and any side effects.',
      planStale: 'The notebook changed. Review the selection again.', batchChanged: 'Run stopped because a pending cell or server changed.',
      stopOnError: 'Stop on error', runQueue: 'Run queue', skipRunCell: 'Skip', stopAfter: 'Stop after this cell',
      stopping: 'Stopping after this cell', cancelQueued: 'Cancel queued run', runCancelled: 'Cancelled before execution',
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
      notebookPicker: 'Notebook in this project',
      newNotebook: '+ New',
      manageNotebook: 'Manage notebook',
      renameNotebook: 'Rename',
      closeNotebook: 'Close notebook',
      closedNotebooks: 'Reopen closed notebooks',
      deleteNotebook: 'Delete notebook',
      confirmDelete: 'Delete this notebook and its drafts? This cannot be undone. Remote files and kernels are unchanged.',
      confirmNotebookDelete: 'Delete permanently',
      newNotebookHint: 'Create a notebook in this project',
      changedElsewhere: 'This cell changed elsewhere. Compare the saved text before saving your draft.',
      keepDraft: 'Keep my draft', useSaved: 'Use saved text',
      createTitle: 'New notebook', fileName: 'File name', untitled: 'Untitled', saveLocation: 'Save in',
      enterFolder: 'Enter folder path', browseFolders: 'Browse folders', projectRoot: 'Project root', localPath: 'Project-relative folder',
      loadingFolders: 'Loading folders…', emptyFolder: 'No subfolders', fileExists: 'File already exists. Choose another name or folder.',
      invalidFile: 'Enter a valid file name and a path inside the project.', createFile: 'Create',
      fileHelp: 'Enter a project-relative folder. Missing folders will be created. Leave blank for the project root.',
      // The picker binds this page. Connection changes belong to Jupyter Manager.
      serverPicker: 'Jupyter server for this notebook',
      serverNotConnected: 'not connected',
      manageServers: 'Manage servers', addServer: 'Add server', confirmForget: 'Confirm removal',
      localServers: 'Local Jupyter servers', localName: 'Local Jupyter', checkLocal: 'Check again',
      checkingLocal: 'Looking for local Jupyter servers…', noLocal: 'No local Jupyter servers found',
      localFailed: 'Could not check for local servers', localChanged: 'Server changed. Select it again or cancel.',
      localHint: 'Checks the machine running DeepSeek Harness. Select a server to fill in the form.',
      useServer: 'Use details', serverChosen: 'Selected', serverAdded: 'Added', verifyAdd: 'Verify and add',
      localToken: 'Local token', localCredentials: 'Enter credentials', useLocalToken: 'Leave blank to use the local token',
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
      checkCookie: 'Check cookie',
      checkingCookie: 'Checking…',
      cookiePassed: 'Jupyter is accessible with the cookie alone. Nothing saved.',
      cookieFormat: 'Paste the full Cookie request header value, e.g. name=value.',
      cookieAuth: 'Cookie alone did not grant access. Sign in again and copy a fresh cookie, or connect with a password or token too.',
      cookieFailed: 'Could not verify Jupyter. Check the address, network and login, then retry.',
      cookieLabel: 'Proxy cookie',
      cookieGuide: 'How do I get the cookie?',
      cookieOpen: 'Open Jupyter in your browser',
      cookieLogin: 'Sign in and wait for your Jupyter workspace to load.',
      cookieAddress: 'Enter the full HTTP or HTTPS address, open it in your browser and sign in to Jupyter.',
      cookieNetwork: 'In Chrome or Edge, press F12 (⌘⌥I on Mac) to open DevTools. Select Network and reload the page.',
      cookieRequest: 'Select a successful request to this Jupyter site (e.g. api/sessions). Open Headers → Request Headers.',
      cookieCopy: 'Paste the full Cookie value below. Omit the Cookie: prefix and avoid Set-Cookie in the response.',
      cookiePrivacy: 'Cookies grant access. Check the server address and keep cookies out of chats and screenshots.',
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
      quoteExperiment: '引用参数和指标',
      recipeColumn: '列名', sampleAgain: '刷新', sourcesChanged: '已更改保存的单元格',
      useValues: '读取当前变量值', scalarHint: '也可以输入逗号分隔的变量名，读取当前数值或布尔值。当前值可能与历史运行时不同。',
      scalarInvalid: '每栏最多选择 20 个已有的有限数值或布尔变量。',
      notebookTools: "笔记本工具",
      changes: "修改审阅",
      experiments: "实验",
      resources: "资源",
      exportReport: "导出报告",
      recovery: "恢复与诊断",
      upstream: "依赖链",
      runUpstream: "运行此格及上游",
      diagnose: "诊断错误",
      otherKernel: "来自其他内核",
      checkEffects: "检查耗时和副作用",
      missingVars: "当前内核未找到",
      similarColumns: "可能相关的列",
      reviewHints: "注意事项",
      varKind: "类型",
      varShape: "形状",
      variables: "变量",
      recoveryHelp: "根据已保存的 Python 源码估算。运行前请核对文件写入、模型训练等操作。未找到的名称也可能是局部变量。",
      saveFirst: "请先保存或放弃草稿。",
      diagnosticPreview: "随错误引用附加的诊断信息",
      queueFix: "引用到下一条消息，请 Agent 修复",
      fixNameError: "检查变量拼写，并运行定义该变量的上游格。",
      fixKeyError: "检查键名、列名、空格及大小写。",
      fixModuleNotFoundError: "检查当前内核的 Python 环境是否安装该包。",
      fixFileNotFoundError: "检查内核工作目录和文件相对路径。",
      fixTypeError: "检查参数类型与函数签名。",
      fixValueError: "检查维度、缺失值和类型转换。",
      fixIndexError: "核对索引是否超出当前数据范围。",
      confirmAction: "确认",
      undoHelp: "审阅本页的 Agent 修改。撤销只恢复源码，受影响格子的当前输出会清除。变量和已执行的文件操作保持不变。",
      roundsDropped: "部分较早或过大的记录未保留。",
      noChanges: "没有待审阅的 Agent 修改。",
      acceptAll: "全部接受",
      undoRound: "撤销本轮",
      editedLater: "后来有修改",
      acceptChange: "接受",
      checkpoints: "源码检查点",
      checkpointHelp: "本地最多保留 5 份。恢复前会备份当前源码，然后替换整页单元格。",
      recordName: "名称",
      savePoint: "保存检查点",
      restorePoint: "恢复整页",
      removeRecord: "移除",
      saveExperiment: "记录实验",
      experimentHelp: "在单元格的运行历史中选择一次运行，保存源码、输出和实验指标。",
      measurementHelp: "参数与指标可留空，或填入由数字、字符串、布尔值组成的 JSON 对象。记录保留在当前项目中。",
      params: "参数",
      metrics: "指标",
      elapsedTime: "耗时",
      copyExperiment: "将源码插入新格",
      resourceHelp: "在 Python 内核空闲时采集所在机器的整体用量。CPU 和内存需要 psutil，显存需要 pynvml。",
      autoSample: "打开时每 10 秒刷新",
      memoryUsed: "内存占用",
      diskUsed: "工作目录所在磁盘",
      unavailableMetric: "不可用",
      reportHelp: "选择已保存的单元格。报告保留文本及静态图片，分享前请检查敏感输出。",
      format: "格式",
      includeCode: "包含代码",
      transform: "数据处理",
      recipeHelp: "从当前页选择文本列名，按顺序添加步骤。请核对生成的代码，执行后会将副本写入 result 并预览前 20 行。",
      operation: "操作",
      valueColumn: "值列",
      pivotColumn: "透视列",
      aggregate: "聚合方式",
      inputValue: "值",
      addStep: "添加步骤",
      insertRecipe: "插入代码",
      op_dropna: "删除缺失行",
      op_fill: "填充缺失值",
      op_dedup: "按列去重",
      op_contains: "包含",
      op_equals: "等于",
      op_above: "大于",
      op_below: "小于",
      op_asc: "升序",
      op_desc: "降序",
      op_drop: "删除列",
      op_convert: "转换类型",
      op_rename: "重命名",
      op_group: "分组聚合",
      op_pivot: "透视表",
      op_bar: "柱状图",
      op_line: "折线图",
      op_scatter: "散点图",
      pinProfile: "设为基线",
      clearProfile: "清除基线",
      compareHelp: "按列名对比当前页，数值基于各自的分析样本。",
      missingRate: "缺失率",
      uniqueCount: "唯一值",
      outlierCount: "异常值",
      medianValue: "中位数",
      meanValue: "均值",
      wrap: '自动换行', unwrap: '取消自动换行', footnotes: '脚注', imageActions: '图片操作',
      copyValue: '复制值', copyPath: '复制路径', copyPretty: '复制格式化 JSON', copyCompact: '复制紧凑 JSON',
      taskSuccess: '操作成功',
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
      vars: '变量', deps: '依赖', inspectHeight: '调整检查面板高度',
      varsSearch: '搜索变量名或类型', varsApply: '搜索变量', varsRefresh: '刷新变量',
      varsName: '变量名', varsType: '类型', varsSize: '形状', varsView: '查看变量', varsTable: '打开实时表格',
      varsNext: '下一页变量', varsPrev: '上一页变量', varsBack: '返回变量列表', varsSample: '样本',
      varsNone: '当前没有公开变量。', varsMiss: '没有匹配的变量。', varsNoValue: '这个变量没有可预览的样本。',
      varsBusy: '内核正忙，请在空闲时重试。', varsWait: '正在读取变量…',
      varsIdle: '运行一个 Python 单元格，或连接已启动的 Notebook 来查看变量。',
      varsLanguage: '查看变量需要 Python 内核。', varsChanged: '页面或内核已切换，请刷新后重试。',
      varsGone: '找不到这个变量，请刷新列表。', varsNotTable: '该变量当前不是 pandas DataFrame。',
      varsLarge: '需要扫描的数据过多，请缩小筛选范围或取消排序。',
      varsTimeout: '读取超时，内核仍在运行。', varsLimit: '本次请求超出预览上限。',
      varsFailed: '无法读取这个变量。', varsLimited: '仅显示部分内容', varsList: '变量浏览器',
      depsTitle: '单元格依赖', depsPick: '选择单元格', depsHere: '选中单元格',
      depsIn: '上游输入', depsOut: '直接下游', depsMore: '间接影响', depsDefines: '定义',
      depsEmpty: '当前页没有 Python 代码单元格。', depsNone: '无', depsJump: '定位单元格',
      depsEstimate: '按页面顺序分析 Python 代码，包含草稿。', depsWarn: '部分代码无法静态分析，关系可能不完整。',
      depsStale: '建议检查并重跑', depsNotPython: '当前仅支持 Python 单元格的依赖分析。',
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
      chooseKernel: '连接 JupyterLab 内核', sharedKernel: '共享内核', kernelGone: '内核不可用',
      kernelLoading: '正在查找已打开的 Notebook…', kernelEmpty: '请在 JupyterLab 中打开 Notebook 并启动内核，然后刷新。',
      kernelScope: '本会话受影响的页面', kernelAttach: '连接', kernelDetach: '断开连接',
      kernelHelp: '共享变量并保留内核工作目录，文件和编辑各自独立。中断会影响所有连接者。',
      kernelDetachHelp: 'JupyterLab 内核会继续运行。要重新连接，请再次选择对应的 Notebook。',
      kernelRestartHelp: '请在 Jupyter 管理中重启共享内核',
      kernelActive: '已连接', kernelWait: '请等待单元格运行结束后再切换。',
      refSource: '引用单元格', refOutput: '引用输出', refError: '引用报错',
      refSave: '请先保存草稿再引用单元格', refHint: '已加入下一步上下文，点击预览。',
      refQueue: '引用', refQueued: '已引用', refHelp: '关闭自动同步后，手动引用仍会在模型下一步发送。',
      refShort: '单元格|输出|报错', kernelProject: '切换项目不会改变共享内核的工作目录。',
      refFull: '引用已达上限，请先移除一条引用。',
      pinnedCharts: '已固定图表', enlargeChart: '放大图片', pinChart: '固定图片', unpinChart: '取消固定',
      chartsFull: '请先取消固定一张图', chart: '图表', chartMissing: '图片不可用',
      zoomIn: '放大', zoomOut: '缩小', fitChart: '适应窗口',
      gridReload: '刷新表格', gridCopy: '复制当前页', gridExpand: '展开表格', gridShrink: '收起表格',
      gridFilter: '筛选当前列页', gridColumn: '按此列筛选', gridApply: '应用筛选', gridClear: '清除筛选',
      gridAsc: '升序', gridDesc: '降序', gridUnsort: '取消排序', gridReset: '重置表格',
      gridIndex: '索引', gridRows: '行', gridCols: '列', gridPrev: '上一组行', gridNext: '下一组行',
      gridLeft: '上一组列', gridRight: '下一组列', gridEmpty: '暂无可显示的行', gridNull: '缺失值',
      gridCopyFail: '无法写入剪贴板，请手动复制下方文本。', gridLoading: '正在加载表格…', gridShort: '预览内容较长，已截短部分值或提前分页。',
      profileTitle: '数据质量', profileOverview: '列概览', profilePairs: '相关性', profileRefresh: '刷新分析',
      profileLoading: '正在分析各列…', profileRows: '全部行', profileSample: '等距抽样行数',
      profileUnfiltered: '分析原始 DataFrame，不受表格筛选影响。',
      profileMissing: '缺失', profileUnique: '唯一值', profileOutliers: '异常值', profileDistribution: '分布',
      profileAbsent: '无有效值', profileInfinite: '无穷值', profileUnsupported: '不支持的对象',
      profileTop: '高频值', profileBlank: '空字符串', profileFinite: '有限值', profileMin: '最小值',
      profileMax: '最大值', profileMean: '均值', profileMedian: '中位数', profileRange: '异常值判定边界',
      profileHelp: '展开列查看详情。唯一值不含缺失值。低于 Q1 − 1.5 × IQR 或高于 Q3 + 1.5 × IQR 的值标为异常。',
      profileCompare: '对比基准列', profileAll: '本页所有列对', profileReset: '重置分析',
      profilePairHelp: 'Pearson 相关系数只用两列均为有限值的行。有效配对不足两组或一列为常量时显示横线。选择基准列后可跨页对比。',
      profileFew: '需要两列数值。也可以选定基准列后翻页。', profileNone: '此 DataFrame 没有列。',
      profileOversize: '需要分析的文本过多，请尝试较小的 DataFrame。', profileNoData: '暂无可分析的行。',
      profilePrecision: '部分数值的差异小于显示精度。分布区间按从小到大编号。',
      running: '运行中…',
      runQueued: '排队中', runPrep: '准备中', runActive: '执行中', runDone: '已完成',
      runWait: '等待', runDuration: '执行', runFrom: '运行于', runHere: '当前',
      runHistory: '运行历史', runHistoryShort: '历史', runMissing: '暂无运行历史',
      runSource: '代码', runResult: '结果', runCopy: '恢复代码', runClear: '清空历史',
      runCopyHint: '仅替换已保存的代码，当前输出和内核状态保持不变。',
      runClearHint: '清空该单元格的全部运行历史？当前输出和已选引用会保留。',
      runShortened: '仅显示摘录', runSave: '请先保存草稿，再恢复代码。',
      runUnknown: '来源未知', runCodeQuote: '引用代码', runSame: '与当前代码相同',
      placeholder: '写代码，然后按 Shift+Enter 运行。',
      toggleKind: '在代码单元格与 markdown 单元格之间切换',
      render: '渲染',
      mdPlaceholder: 'Markdown：写正文，然后按 Shift+Enter 渲染。',
      syncLabel: '条待同步',
      syncMode: '上下文同步', smart: '智能', compact: '精简', off: '关闭',
      smartHelp: '包含选中单元格已保存的代码和输出摘录',
      compactHelp: '仅发单元格标识、执行状态和错误（可能含代码）',
      syncHelp: '切换模式只清空自动记录，保留手动引用。',
      previewText: '下一步将发送的正文', removeNote: '从队列移除', draftLabel: '未保存', unexecuted: '已修改 · 未运行',
      clearEvery: '清空全部输出',
      projectTitle: '远程项目', projectPath: '项目目录', setProject: '使用此目录',
      openRemote: '打开副本', remoteFile: 'Notebook 路径', saveRemote: '立即保存', copyRemote: '另存副本',
      projectFiles: '项目文件', fileBack: '返回文件列表', fileUp: '上一级目录', fileRefresh: '刷新文件列表',
      fileActions: '文件操作', fileUpload: '上传文件', fileDownload: '下载', filePreview: '预览文本',
      fileRead: '插入读取代码', fileInserted: '已在 Notebook 末尾添加代码单元格。',
      fileEmpty: '目录为空', fileMissing: '上传文件或点击「使用此目录」即可创建项目。',
      fileLimit: '仅可预览和传输不超过 8 MiB 的文件。', fileShort: '仅预览前 16 KiB。',
      fileNotebooks: '请使用导入功能打开 .ipynb 文件。', filePartial: '仅显示前 500 项。',
      fileUploaded: '已上传', fileWait: '正在上传…', fileReceiving: '正在下载…',
      projectHelp: '路径相对 Jupyter 文件浏览器根目录。切换目录会影响本项目在该服务器的所有页面，下次运行时生效。打开远程文件会新建副本。',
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
      runPlan: '选择运行范围', runAffected: '重跑此格和下游', runSelected: '运行选中格',
      planFrom: '从此格开始', planThrough: '运行到此格', planAll: '全选', planNone: '取消全选',
      planHint: '仅保存并运行勾选的代码格，按页面顺序执行。',
      planEstimate: '依赖按本页 Python 代码估算，请核对勾选范围和可能的副作用。',
      planStale: '笔记本已变更，请重新选择运行范围。', batchChanged: '待运行的单元格或服务器已变更，已停止后续运行。',
      stopOnError: '遇错停止', runQueue: '运行队列', skipRunCell: '跳过', stopAfter: '运行完此格后停止',
      stopping: '将在此格完成后停止', cancelQueued: '取消排队', runCancelled: '已取消，未执行',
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
      notebookPicker: '本项目中的 Notebook',
      newNotebook: '+ 新建',
      manageNotebook: '管理 Notebook',
      renameNotebook: '重命名',
      closeNotebook: '关闭 Notebook',
      closedNotebooks: '重新打开已关闭的 Notebook',
      deleteNotebook: '删除 Notebook',
      confirmDelete: '删除当前 Notebook 和草稿？此操作不可撤销，远端文件和内核不受影响。',
      confirmNotebookDelete: '确认删除',
      newNotebookHint: '在项目中新建 Notebook',
      changedElsewhere: '其他窗口或对话已修改此单元格。请先核对下方已保存的内容。',
      keepDraft: '保留我的草稿', useSaved: '使用已保存内容',
      createTitle: '新建 Notebook', fileName: '文件名', untitled: '未命名', saveLocation: '保存位置',
      enterFolder: '输入目录', browseFolders: '浏览目录', projectRoot: '项目根目录', localPath: '项目内相对目录',
      loadingFolders: '正在读取目录…', emptyFolder: '当前目录下没有子目录', fileExists: '文件已存在，请更换文件名或目录。',
      invalidFile: '请填写有效的文件名，路径需在项目内。', createFile: '创建',
      fileHelp: '填写项目内的相对目录，缺少的目录会自动创建。留空保存到项目根目录。',
      serverPicker: '当前 Notebook 使用的 Jupyter 服务器',
      serverNotConnected: '未连接',
      manageServers: '管理服务器', addServer: '新增服务器', confirmForget: '确认移除',
      localServers: '发现本机 Jupyter 服务', localName: '本机 Jupyter', checkLocal: '重新检测',
      checkingLocal: '正在检测本机 Jupyter 服务…', noLocal: '未发现本机 Jupyter 服务',
      localFailed: '暂时无法检测本机服务', localChanged: '服务已变化，请重新选择或取消。',
      localHint: '仅检测运行 DeepSeek Harness 的机器。选择服务后会预填下方表单。',
      useServer: '填入表单', serverChosen: '已选择', serverAdded: '已添加', verifyAdd: '验证并添加',
      localToken: '本机令牌', localCredentials: '需填写凭据', useLocalToken: '留空使用本机令牌',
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
      checkCookie: '校验 Cookie',
      checkingCookie: '校验中…',
      cookiePassed: '仅使用 Cookie 已能访问 Jupyter，尚未保存。',
      cookieFormat: '请粘贴请求头中的完整 Cookie 值，例如 name=value。',
      cookieAuth: '仅用 Cookie 无法通过认证。请重新登录并复制，或补充密码或令牌后连接。',
      cookieFailed: '无法验证 Jupyter 响应，请检查地址、网络和登录状态后重试。',
      cookieLabel: '代理 Cookie',
      cookieGuide: '如何获取 Cookie？',
      cookieOpen: '在浏览器中打开 Jupyter',
      cookieLogin: '完成登录，确认已进入 Jupyter 工作区。',
      cookieAddress: '先填写完整的 HTTP 或 HTTPS 地址，再在浏览器中打开 Jupyter 并登录。',
      cookieNetwork: '在 Chrome 或 Edge 按 F12（Mac 按 ⌘⌥I）打开开发者工具，选择「网络 / Network」后刷新页面。',
      cookieRequest: '选择该 Jupyter 站点的成功请求（如 api/sessions），打开「标头 / Headers」→「请求标头 / Request Headers」。',
      cookieCopy: '只复制 Cookie 的完整值，粘贴到下方。不要复制 Cookie: 前缀或响应中的 Set-Cookie。',
      cookiePrivacy: 'Cookie 可用于登录。请核对服务器地址，勿将它发到聊天或截图中。',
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
      queue: 'M4 6h16M4 12h16M4 18h16',
      variables: 'M5 4H3v16h2M19 4h2v16h-2M8 8l2-1 4 10 2-1M8 17l8-10',
      links: 'M9 2h6v5H9ZM3 17h6v5H3Zm12 0h6v5h-6ZM12 7v5M6 17v-5h12v5',
      dataframe: 'M3 4h18v16H3ZM3 9h18M3 14h18M9 9v11',
      profile: 'M3 3v18h18M8 17v-5m5 5V6m5 11V9',
      more: 'M5 12h.1M12 12h.1M19 12h.1',
      next: 'm9 5 7 7-7 7',
      prev: 'm15 5-7 7 7 7',
      refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
      pin: 'M14 3l7 7-3 1-4 4v4l-9-9h4l4-4ZM4 20l6-6',
      minus: 'M5 12h14',
      quote: 'M10 5H4v8h4c0 3-1.5 5-4 6M10 5v8q0 5-4 7M21 5h-6v8h4c0 3-1.5 5-4 6M21 5v8q0 5-4 7',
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
      history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3.5 2',
      gridCopy: 'M8 8h12v13H8zM16 8V3H3v13h5',
      gridFilter: 'M3 5h18l-7 8v6l-4 2v-8Z', gridOrder: 'M8 19V5m-4 4 4-4 4 4m4-4v14m-4-4 4 4 4-4',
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

    function JupyterIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
        fill: 'currentColor', stroke: 'none',
      },
      h('path', { d: 'M2 10.5C5 1.5 19 1.5 22 10.5Q12 3 2 10.5ZM2 13.5C5 22.5 19 22.5 22 13.5Q12 21 2 13.5Z' }),
      h('circle', { cx: 20, cy: 3, r: 1.65 }),
      h('circle', { cx: 3.5, cy: 4, r: 1.25 }),
      h('circle', { cx: 4.5, cy: 21, r: 1.85 }))
    }

    function icon(name, size = 16) {
      const Glyph = name === 'stop' ? ui.IconStopFillRegular
        : HOST_ICONS[name] && ui['Icon' + HOST_ICONS[name] + 'OutlineRegular']
      return optionalUI(Glyph && h(Glyph, { size, 'aria-hidden': true }), () => h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        fill: name === 'play' || name === 'stop' ? 'currentColor' : 'none',
      }, h('path', { d: ICONS[name] })))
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
      return control({
        type: 'button', className: 'dshj-btn dshj-tool', 'data-tool': name,
        title: label, 'aria-label': label, disabled, onClick,
      }, icon(name))
    }

    /** Panel styles: theme tokens only, so light and dark both come out right. */
    const CSS = `
/* Host modals are portaled to body, outside the sidebar's inheritance tree. */
.dshj-root,.dshj-modal {
  --j-accent:var(--dsw-alias-link,var(--dsw-alias-brand-primary));
  --j-link-text:color-mix(in srgb,var(--j-accent) 72%,var(--dsw-alias-label-primary));
  --j-error-text:color-mix(in srgb,var(--dsw-alias-state-error-primary) 86%,var(--dsw-alias-label-primary));
  --j-tint:color-mix(in srgb,var(--j-accent) 13%, transparent);
  --j-muted:var(--dsw-alias-label-secondary);
  --j-line:var(--dsw-alias-border-l1);
  --j-hover:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));
  --j-mono:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  color:var(--dsw-alias-label-primary); font:13px/1.45 var(--dsw-font-family,-apple-system,BlinkMacSystemFont,system-ui,sans-serif);
}
.dshj-root {
  display:flex; flex-direction:column; container-type:inline-size; height:100%; min-height:0; overflow:hidden;
}
.dshj-modal[role=dialog] { max-width:100%; max-height:100%; }
.dshj-modal:not(.dshj-create) { gap:0; padding:0; }
.dshj-modal-content { min-height:0; overflow:auto; overscroll-behavior:contain; }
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
  box-sizing:border-box; overflow:auto; width:100%; font-size:11px; font-weight:400; line-height:1.6;
  font-variant-numeric:tabular-nums; text-rendering:optimizeLegibility;
}
.dshj-task-content { box-sizing:border-box; margin:0 auto; width:min(100%,1180px); padding:clamp(24px,4cqw,48px) clamp(20px,4cqw,48px) 48px; }
.dshj-task-title h1 { margin:0; font-size:2em; font-weight:500; line-height:1.35; letter-spacing:-.03em; }
.dshj-task-header { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:26px; flex-wrap:wrap; }
.dshj-task-title { display:flex; align-items:center; gap:12px; min-width:0; }
.dshj-task-title > .dshj-task-glyph { width:44px; height:44px; border-radius:13px; color:inherit; background:color-mix(in srgb,currentColor 6%,transparent); }
.dshj-task-header-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.dshj-task-content h2 { margin:0; display:flex; align-items:center; gap:9px; font-size:1.15em; line-height:1.4; font-weight:500; letter-spacing:-.2px; }
.dshj-task-content h2 span { min-width:22px; padding:1px 6px; box-sizing:border-box; text-align:center; color:var(--task-detail); background:var(--task-surface); border-radius:12px; font-size:.87em; font-weight:400; letter-spacing:0; }
.dshj-tasks .dshj-task-heading { margin:28px 0 12px; }
.dshj-tasks .dshj-task-bar { margin:0 0 24px; gap:12px; }
.dshj-task-bar label { display:flex; align-items:center; gap:8px; padding:0 12px; border-radius:10px; min-width:0; height:40px; background:var(--task-card); border:1px solid var(--task-border); color:var(--j-muted); }
.dshj-task-bar label:last-child { flex:1 1 280px; max-width:440px; }
.dshj-task-bar label:focus-within { box-shadow:0 0 0 2px var(--j-accent); }
.dshj-tasks .dshj-task-bar :is(input,select):focus-visible { outline:none; }
.dshj-tasks .dshj-task-bar .dshj-input { padding:0; border:0; background:none; font-size:inherit; font-weight:400; }
.dshj-tasks .dshj-picker { font-size:inherit; font-weight:400; color:var(--dsw-alias-label-primary); padding:0 3px; height:30px; }
.dshj-task-bar .dshj-picker { max-width:38cqw; }
.dshj-tasks .dshj-task-list { display:grid; grid-template-columns:auto minmax(0,1fr) auto auto; gap:0 18px; border:1px solid var(--task-border); border-radius:16px; overflow:hidden; background:var(--task-card); box-shadow:var(--task-shadow); }
.dshj-tasks :is(.dshj-note,.dshj-err,.dshj-pages button,.dshj-pre,.dshj-md,.dshj-md-code,.dshj-md table,.dshj-html,.dshj-img-error) { font-size:inherit; }
.dshj-task-list .dshj-note { grid-column:1/-1; padding:28px; text-align:center; }
.dshj-task-row { grid-column:1/-1; display:grid; grid-template-columns:subgrid; align-items:center; padding:16px 18px; min-height:72px; box-sizing:border-box; }
.dshj-task-row + .dshj-task-row { border-top:1px solid var(--task-border); }
.dshj-task-row:hover { background:color-mix(in srgb,var(--j-hover) 55%,transparent); }
.dshj-task-glyph { display:grid; place-items:center; width:34px; height:34px; border-radius:10px; color:var(--j-link-text); background:var(--j-tint); }
.dshj-task-glyph[data-kind=server] { color:var(--task-detail); background:var(--task-surface); }
.dshj-task-copy { min-width:0; overflow-wrap:anywhere; }
.dshj-task-copy strong { display:block; font-size:1.1em; font-weight:450; line-height:1.4; letter-spacing:-.1px; }
.dshj-task-copy div { font-weight:400; line-height:1.55; margin-top:3px; color:var(--task-detail); }
.dshj-task-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
.dshj-tasks .dshj-task-content .dshj-btn { gap:6px; min-height:30px; padding:5px 11px; border-radius:8px; font-size:inherit; font-weight:400; line-height:20px; }
.dshj-tasks .dshj-btn:not(.dshj-btn-primary):not(:hover) { background:var(--task-surface); }
.dshj-tasks .dshj-task-header .dshj-btn:not(.dshj-btn-primary):not(:hover) { background:var(--task-card); border-color:var(--task-border); }
.dshj-task-state { color:var(--task-detail); font-weight:400; display:inline-flex; gap:6px; align-items:center; justify-self:start; white-space:nowrap; border-radius:999px; background:var(--task-surface); padding:4px 9px; }
.dshj-task-state .dshj-dot { background:var(--j-muted); }
.dshj-task-state[data-state=idle] .dshj-dot { background:var(--dsw-alias-state-success-primary); }
.dshj-task-state:is([data-state=busy],[data-state=executing]) { color:var(--j-accent); }
.dshj-task-state:is([data-state=queued],[data-state=preparing]) { color:var(--dsw-alias-state-warn-primary); }
.dshj-task-state:is([data-state=busy],[data-state=executing],[data-state=queued],[data-state=preparing]) .dshj-dot { background:currentColor; box-shadow:0 0 0 3px var(--j-tint); }
.dshj-task-state[data-state=starting] .dshj-dot { background:var(--dsw-alias-state-warn-primary); }
.dshj-task-state[data-state=stopped] .dshj-dot { background:transparent; box-shadow:inset 0 0 0 1px var(--j-muted); }
.dshj-tasks .dshj-task-danger { color:var(--j-error-text); }
.dshj-task-confirm { position:sticky; top:8px; z-index:2; display:grid; gap:8px; padding:18px; overflow-wrap:anywhere; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--j-line); border-radius:14px; box-shadow:0 6px 24px color-mix(in srgb,currentColor 8%,transparent); }
.dshj-task-confirm strong { font-size:1.1em; font-weight:500; }
.dshj-task-link { display:block; text-align:left; padding:0; border:0; color:inherit; background:none; font:inherit; cursor:pointer; overflow-wrap:anywhere; }
.dshj-task-link:not(:disabled):hover { color:var(--j-accent); text-decoration:underline; }
.dshj-task-link:disabled { cursor:default; }
.dshj-owner { display:flex; align-items:center; gap:5px; margin-top:4px; max-width:100%; font-weight:400; }
.dshj-owner span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-task-row[data-selected=true] { background:var(--j-tint); }
.dshj-root.dshj-tasks[data-preview=true] { position:relative; flex-direction:row; overflow:hidden; }
.dshj-tasks[data-preview=true] .dshj-task-content { flex:1; min-width:0; overflow:auto; padding:26px 20px; container-type:inline-size; }
.dshj-tasks .dshj-preview { display:flex; flex-direction:column; box-sizing:border-box; min-width:0; width:46%; border-left:1px solid var(--j-line); outline:none; background:var(--dsw-alias-bg-base); }
.dshj-preview > header,.dshj-preview > footer { padding:14px 18px; overflow-wrap:anywhere; }
.dshj-preview > header { border-bottom:1px solid var(--j-line); max-height:44%; overflow:auto; }
.dshj-preview > footer { border-top:1px solid var(--j-line); }
.dshj-preview > header strong { font-size:1.15em; font-weight:450; }
.dshj-preview .dshj-btn { font-size:inherit; min-height:29px; padding:5px 9px; }
.dshj-preview-owner { margin:5px 0; }
.dshj-preview details { color:var(--task-detail); line-height:1.7; }
.dshj-preview summary { cursor:pointer; }
.dshj-preview-info { display:grid; grid-template-columns:80px minmax(0,1fr) auto; gap:8px; margin:4px 0; user-select:text; }
.dshj-preview-info button { color:var(--j-accent); }
.dshj-preview-body { background:var(--task-surface); overflow:auto; flex:1; padding:16px; user-select:text; }
.dshj-preview article { background:var(--task-card); border:1px solid var(--task-border); border-radius:11px; overflow:hidden; margin-bottom:14px; padding:12px; }
.dshj-preview article[data-running=true] { border-color:var(--j-accent); box-shadow:0 0 0 3px var(--j-tint); }
.dshj-preview-index { color:var(--task-detail); font:1em var(--j-mono); margin-bottom:8px; }
.dshj-preview article[data-running=true] .dshj-preview-index { color:var(--j-accent); }
.dshj-preview-output { border-top:1px solid var(--j-line); padding-top:10px; margin-top:10px; overflow:auto; }
.dshj-preview[data-wide=true] { position:absolute; inset:0; width:100%; border:0; z-index:4; }
.dshj-tasks:has(.dshj-preview[data-wide=true]) .dshj-task-content { visibility:hidden; }
@container (max-width:920px) {
  .dshj-tasks[data-preview=true] .dshj-task-content { display:none; }
  .dshj-tasks .dshj-preview { width:100%; border:0; }
}
@container (max-width:760px) {
  .dshj-tasks .dshj-task-list { grid-template-columns:auto minmax(0,1fr) auto; column-gap:12px; }
  .dshj-task-row { padding:13px; row-gap:10px; }
  .dshj-task-row .dshj-task-actions { grid-column:2/-1; }
}
@container (max-width:540px) {
  .dshj-task-title h1 { font-size:1.8em; }
  .dshj-task-bar label,.dshj-task-bar label:last-child { flex:1 1 100%; }
  .dshj-task-bar .dshj-picker { flex:1; max-width:100%; }
  .dshj-task-row .dshj-task-actions { grid-column:1/-1; }
}

:is(.dshj-root,.dshj-modal) svg { flex:none; display:block; }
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
.dshj-pages button { display:flex; align-items:center; gap:8px; width:100%; height:auto; min-height:28px; padding:5px 9px; font:inherit; font-size:12px; color:inherit; background:transparent; border:0; border-radius:6px; cursor:pointer; }
.dshj-pages button:hover { background:var(--j-hover); }
.dshj-pages button[aria-current=true] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-pages button:focus-visible { outline-offset:-2px; }
.dshj-pages span,.dshj-picker span,.dshj-auth-picker span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-pages span { flex:1; text-align:left; }
.dshj-pages small { display:block; color:var(--j-muted); padding:6px 9px 3px; margin-top:3px; border-top:1px solid var(--j-line); }
.dshj-host { flex:0 1 auto; max-width:49%; color:var(--j-muted); }
.dshj-actions { justify-content:flex-start; }
.dshj-execution::before { content:""; height:15px; width:1px; background:var(--j-line); margin-right:6px; }
.dshj-files { margin-left:auto; }
.dshj-status { flex:none; gap:10px; padding:6px 14px; border-top:1px solid var(--j-line); font-size:11px; color:var(--j-muted); font-variant-numeric:tabular-nums; }
:is(.dshj-root,.dshj-modal) :is(button,select,a,input,[role=button]):focus-visible { outline:2px solid var(--j-accent); outline-offset:1px; }
.dshj-status .dshj-tool { flex:none; height:22px; width:24px; }
.dshj-status > span:last-child { flex:none; white-space:nowrap; }
.dshj-status .dshj-tool[aria-expanded=true] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-kernel { color:var(--dsw-alias-label-secondary); font-size:12px; flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
button.dshj-kernel { display:flex; align-items:center; justify-content:flex-start; gap:4px; text-align:left; font-family:inherit; border:0; padding:3px; border-radius:5px; background:transparent; cursor:pointer; }
button.dshj-kernel:hover,button.dshj-kernel[aria-expanded=true] { background:var(--j-hover); color:var(--j-accent); }
.dshj-kernel span:nth-child(2) { overflow:hidden; text-overflow:ellipsis; }
.dshj-attach { border-top:1px solid var(--j-line); overflow-wrap:anywhere; }
.dshj-attach p { margin:5px 0; color:var(--j-muted); }
.dshj-attach .dshj-pages { margin-top:6px; }
.dshj-attach .dshj-pages button { text-align:left; }
.dshj-attach .dshj-pages button:disabled { cursor:default; }
.dshj-attach .dshj-pages span { white-space:normal; overflow-wrap:anywhere; }
.dshj-attach .dshj-pages em { display:block; font:11px/1.5 var(--j-mono); color:var(--j-muted); }
.dshj-attach .dshj-notes-head > span { min-width:0; }
.dshj-refs { display:flex; flex:none; align-items:center; gap:6px; padding:5px 12px; overflow-x:auto; border-top:1px solid var(--j-line); color:var(--j-muted); font-size:11px; white-space:nowrap; }
.dshj-ref { display:flex; align-items:center; background:var(--j-tint); color:var(--j-link-text); border-radius:6px; }
.dshj-ref button { background:none; border:none; border-radius:5px; padding:4px 6px; max-width:18em; overflow:hidden; text-overflow:ellipsis; font:inherit; color:inherit; cursor:pointer; }
.dshj-ref button:hover { background:var(--j-hover); }
.dshj-ref-actions { display:flex; flex-wrap:wrap; gap:4px; }
.dshj-ref-actions .dshj-btn { min-height:22px; padding:2px 5px; color:var(--j-muted); font-size:11px; background:transparent; }
.dshj-root .dshj-cell .dshj-btn[data-quoted=true] { color:var(--j-accent); opacity:1; }
.dshj-status .dshj-sync { flex:none; font-size:11px; padding:0 6px; white-space:nowrap; }
.dshj-sync:not([data-dshj-host]) { font:inherit; min-height:24px; border-radius:999px; border:1px solid var(--j-line); background:transparent; color:var(--j-muted); cursor:pointer; }
.dshj-sync:not([data-dshj-host]):hover { color:var(--dsw-alias-label-primary); border-color:var(--j-muted); }
/* A session holds several notebooks; the picker is the only way between them. */
.dshj-picker { min-width:0; max-width:18em; height:28px; font:inherit; font-weight:600; font-size:14px; padding:0 4px; border-radius:7px; border:0; background:transparent; color:inherit; cursor:pointer; text-overflow:ellipsis; }
.dshj-picker:hover { background:var(--j-hover); color:var(--dsw-alias-label-primary); }
.dshj-server { font-weight:400; font-size:12px; max-width:15em; }
.dshj-server[disabled] { cursor:default; opacity:.7; }
/* A page bound to a server that is no longer connected: the kernel row says so in the error colour,
   because a run on it will fail and the reason belongs on screen before the click. */
.dshj-server-off { color:var(--j-error-text); }
.dshj-new { flex:none; }
.dshj-inspect-bar { display:flex; align-items:center; flex:none; gap:2px; padding:3px 8px; border-top:1px solid var(--j-line); }
.dshj-inspect-bar .dshj-btn { min-height:24px; font-size:11px; padding:3px 6px; background:transparent; color:var(--j-muted); border-radius:6px; }
.dshj-inspect-bar .dshj-btn[aria-expanded=true] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-project { flex:1; min-width:0; display:flex; align-items:center; gap:7px; padding:4px 6px; background:transparent; color:var(--j-muted); border:0; border-radius:6px; font:inherit; font-size:11px; cursor:pointer; text-align:left; }
.dshj-project:hover { background:var(--j-hover); }
.dshj-project span:first-of-type { flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-project span[role=status] { white-space:nowrap; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.dshj-project-panel { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:7px; overflow-wrap:anywhere; }
.dshj-project-panel > small,.dshj-project-panel > div { grid-column:1/-1; line-height:1.5; }
.dshj-project-files { min-width:0; padding-bottom:7px; border-bottom:1px solid var(--j-line); }
.dshj-file-head,.dshj-file-row,.dshj-file-actions { display:flex; align-items:center; gap:4px; min-width:0; }
.dshj-file-head strong,.dshj-file-item span { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-file-head strong { font-size:12px; font-weight:600; }
.dshj-project-files .dshj-btn { min-height:25px; font-size:11px; }
.dshj-project-files .dshj-tool { background:none; flex:none; width:25px; }
.dshj-file-list,.dshj-project-files .dshj-preview { margin:4px 0; max-height:160px; overflow:auto; overscroll-behavior:contain; }
.dshj-file-row { border-radius:6px; }
.dshj-file-row:is(:hover,:focus-within) { background:var(--j-hover); }
.dshj-file-item { flex:1; display:flex; gap:7px; align-items:center; min-width:0; padding:5px 6px; border:0; border-radius:6px; color:var(--dsw-alias-label-primary); background:transparent; font:inherit; text-align:left; cursor:pointer; }
.dshj-file-item svg:last-child { color:var(--j-muted); }
.dshj-file-item:disabled { cursor:default; }
.dshj-project-files small { font-size:11px; color:var(--j-muted); font-variant-numeric:tabular-nums; }
.dshj-file-actions { flex-wrap:wrap; margin:5px 0; }
.dshj-inspector { display:flex; flex-direction:column; min-height:min(175px,33%); max-height:70%; flex:0 1 auto; font-size:12px; line-height:1.5; background:var(--dsw-alias-bg-layer-1); }
.dshj-inspector > .dshj-split { background:var(--dsw-alias-bg-layer-2); border-top:1px solid var(--j-line); }
.dshj-inspector > .dshj-split::before { margin:3px auto; }
.dshj-var-head,.dshj-var-foot,.dshj-dep-head { display:flex; gap:6px; align-items:center; padding:6px 12px; flex:none; }
.dshj-var-head strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:600 12px var(--j-mono); }
.dshj-var-head .dshj-btn,.dshj-var-foot .dshj-btn,.dshj-dep-head .dshj-btn { min-height:24px; width:25px; background:transparent; }
.dshj-var-head label { display:flex; align-items:center; gap:5px; flex:1; color:var(--j-muted); background:var(--dsw-alias-bg-layer-2); padding:1px 2px 1px 8px; border-radius:7px; min-width:0; }
.dshj-var-head label:focus-within { outline:1px solid var(--j-accent); }
.dshj-var-head input { flex:1; width:0; color:var(--dsw-alias-label-primary); font:inherit; outline:none; background:transparent; border:none; }
.dshj-var-foot { padding:3px 12px; font-size:11px; color:var(--j-muted); border-top:1px solid var(--j-line); font-variant-numeric:tabular-nums; }
.dshj-var-foot span:first-child { margin-right:auto; }
.dshj-vars,.dshj-deps { min-height:0; overflow:auto; overscroll-behavior:contain; flex:1; }
.dshj-vars > :is(button,header) { width:100%; box-sizing:border-box; display:grid; align-items:center; gap:8px; grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) minmax(0,1fr) 13px; padding:6px 12px; border:0; border-bottom:1px solid var(--j-line); }
.dshj-vars > header { position:sticky; top:0; font-size:11px; background:var(--dsw-alias-bg-layer-2); color:var(--j-muted); padding-block:4px; }
.dshj-vars > button { height:auto; border-radius:0; font:inherit; color:inherit; background:transparent; text-align:left; cursor:pointer; }
.dshj-vars > button:hover,.dshj-deps button:not([data-dshj-host],.dshj-btn-primary):hover { background:var(--j-hover); }
.dshj-vars :is(span,code) { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.dshj-vars code { color:var(--j-link-text); font:600 12px var(--j-mono); }
.dshj-vars > button > :nth-child(3),.dshj-vars > button > svg { color:var(--j-muted); font-variant-numeric:tabular-nums; }
.dshj-vars > button[data-frame=true] > svg { color:var(--j-accent); }
.dshj-var-preview { overflow:auto; min-height:0; padding:0 12px 12px; }
.dshj-var-preview p { margin:0 0 7px; font-size:11px; color:var(--j-muted); }
.dshj-var-preview table { border-collapse:collapse; min-width:100%; font:12px/1.5 var(--j-mono); }
.dshj-var-preview td { border:1px solid var(--j-line); padding:5px 8px; white-space:pre-wrap; overflow-wrap:anywhere; }
.dshj-var-message { padding:14px; color:var(--j-muted); overflow-wrap:anywhere; }
.dshj-deps { padding:8px 12px 12px; overflow-wrap:anywhere; }
.dshj-dep-head { padding:0 0 5px; flex-wrap:wrap; }
.dshj-dep-head span { font-size:11px; color:var(--j-muted); }
.dshj-dep-list { display:flex; flex-wrap:wrap; gap:5px; max-height:6em; overflow:auto; padding:2px 2px 6px; }
.dshj-deps button:not([data-dshj-host],.dshj-btn) { color:inherit; border:none; background:transparent; cursor:pointer; border-radius:6px; padding:4px 6px; font:inherit; }
.dshj-dep-list button { font-variant-numeric:tabular-nums; }
.dshj-dep-list button:not([data-dshj-host]) { border:1px solid var(--j-line); min-height:24px; padding:2px 7px; }
.dshj-dep-list button[aria-pressed=true]:not([data-dshj-host]) { background:var(--j-tint); color:var(--j-link-text); border-color:currentColor; }
.dshj-deps button[data-stale=true]::after { content:''; display:inline-block; vertical-align:middle; margin-left:5px; width:6px; height:6px; background:var(--dsw-alias-state-warn-primary); border-radius:50%; }
.dshj-deps .dshj-dep-current { margin:5px 0; background:var(--j-tint); color:var(--j-link-text); }
.dshj-deps .dshj-dep-line { width:100%; display:flex; align-items:center; gap:8px; font-size:12px; text-align:left; }
.dshj-dep-line code { min-width:0; text-overflow:ellipsis; white-space:nowrap; overflow:hidden; flex:1; font:12px/1.5 var(--j-mono); }
.dshj-dep-line strong { flex:none; font-weight:600; font-variant-numeric:tabular-nums; }
.dshj-deps small { display:block; color:var(--j-muted); font-size:11px; margin:5px 0 1px; }
.dshj-deps .dshj-dep-warning { color:var(--dsw-alias-state-warn-primary); }
.dshj-deps .dshj-btn-primary { margin-top:7px; }
.dshj-plan-tools,.dshj-queue-head { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
.dshj-plan-tools { margin-bottom:10px; }
.dshj-plan-list { max-height:min(43dvh,360px); overflow:auto; overscroll-behavior:contain; padding:4px; }
.dshj-plan label,.dshj-queue-row { display:flex; align-items:center; gap:8px; min-width:0; padding:6px; font-size:12px; cursor:pointer; border-radius:6px; }
.dshj-plan-row { display:flex; align-items:center; border-radius:6px; padding-right:6px; }
.dshj-plan-row label { flex:1; }
.dshj-plan-row:hover { background:var(--j-hover); }
.dshj-plan-row[data-checked=true] { background:var(--j-tint); }
.dshj-plan label > input { flex:none; margin:0; accent-color:var(--j-accent); }
.dshj-plan-row label > span:last-child,.dshj-queue-row code { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:pre; font:12px/1.6 var(--j-mono); }
.dshj-queue-row span { color:var(--j-muted); font-variant-numeric:tabular-nums; }
.dshj-plan footer label { margin-right:auto; padding-left:0; }
.dshj-queue { flex:none; max-height:28%; padding:4px 10px; }
.dshj-queue-actions { display:flex; flex:1; align-items:center; gap:5px; min-width:0; }
.dshj-queue-actions progress { accent-color:var(--j-accent); flex:1; width:0; min-width:0; height:6px; }
.dshj-queue-row { padding:2px 4px; cursor:default; }
.dshj-queue .dshj-btn { font-size:11px; min-height:23px; background:transparent; padding:3px 5px; }
.dshj-dep-branch { margin-left:12px; padding-left:10px; border-left:1px solid var(--j-line); }
.dshj-cell[data-related=selected] { box-shadow:0 0 0 2px var(--j-tint); border-color:var(--j-accent); }
.dshj-cell-index { flex:none; padding:0 3px; color:var(--j-link-text); font-size:11px; }
.dshj-cell-index[data-stale=true] { color:var(--dsw-alias-state-warn-primary); }
.dshj-create { --field-border:var(--dsw-alias-border-l4,color-mix(in srgb,currentColor 17%,transparent)); }
.dshj-modal.dshj-create { width:min(490px,100%); }
dialog.dshj-create {
  box-sizing:border-box; width:min(468px,calc(100vw - 24px)); max-width:none; max-height:calc(100dvh - 32px);
  margin:auto; padding:0; border:1px solid var(--j-line); border-radius:16px; overflow:auto;
  background:var(--dsw-alias-bg-base); color:inherit; font:inherit; box-shadow:0 16px 60px rgb(0 0 0 / .2);
}
:is(dialog,.dshj-modal).dshj-create.dshj-tools { width:min(680px,calc(100vw - 24px)); max-width:calc(100% - 16px); max-height:min(90dvh,calc(100% - 24px)); overflow:auto; }
.dshj-tools .dshj-stack,.dshj-stack section { display:flex; flex-direction:column; gap:12px; min-width:0; overflow-wrap:anywhere; }
.dshj-stack section { border-top:1px solid var(--j-line); padding-top:12px; gap:8px; }
.dshj-tool-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; }
.dshj-tool-row > strong { margin-right:auto; }
.dshj-stack .dshj-btn { min-height:30px; max-width:100%; white-space:normal; }
.dshj-stack .dshj-btn[aria-pressed=true] { background:var(--j-tint); color:var(--j-link-text); font-weight:600; }
.dshj-tool-hint { color:var(--j-muted); font-size:12px; line-height:1.6; }
.dshj-field { display:flex; flex-direction:column; gap:4px; min-width:0; color:var(--j-muted); }
.dshj-tool-row .dshj-field { flex:1 1 135px; }
.dshj-field > :is(input,select) { min-width:0; max-width:100%; font:inherit; padding:6px; color:var(--dsw-alias-label-primary); border:1px solid var(--field-border); background:var(--dsw-alias-bg-base); border-radius:7px; }
.dshj-stack :focus-visible,.dshj-comparison :focus-visible { outline:2px solid var(--j-accent); outline-offset:1px; }
.dshj-stack :is(img,progress) { max-width:100%; width:100%; accent-color:var(--j-accent); }
.dshj-stack pre { max-height:14em; overflow:auto; margin:4px 0; padding:10px; font:12px/1.6 var(--j-mono); white-space:pre-wrap; background:var(--j-hover); border-radius:8px; }
.dshj-stack summary,.dshj-comparison summary { padding:6px 0; cursor:pointer; overflow-wrap:anywhere; }
.dshj-grid-head .dshj-grid-actions { flex-wrap:wrap; }
.dshj-comparison { padding:4px 14px; max-height:32dvh; flex:none; overflow:auto; }
.dshj-matrix { max-width:100%; overflow:auto; max-height:35dvh; font-variant-numeric:tabular-nums; }
.dshj-matrix table { border-collapse:collapse; width:100%; font:inherit; font-size:12px; text-align:left; color:var(--dsw-alias-label-primary); }
.dshj-matrix :is(th,td) { padding:7px; min-width:4em; max-width:23em; overflow-wrap:anywhere; border-bottom:1px solid var(--j-line); }
.dshj-matrix thead th { position:sticky; top:0; background:var(--dsw-alias-bg-base); color:var(--j-muted); }
@media(max-width:400px) { dialog.dshj-tools .dshj-create-body { padding:10px; } }
.dshj-create::backdrop { background:rgb(12 19 34 / .34); }
.dshj-create :is(header,footer,.dshj-create-label,.dshj-create-name,.dshj-crumbs,.dshj-file-dest) { display:flex; align-items:center; gap:8px; }
.dshj-create header { padding:18px 20px 0; font-size:16px; font-weight:600; }
.dshj-create header > svg { color:var(--j-accent); }
.dshj-create-body :where(button:not(.dshj-btn,[data-dshj-host])) { display:flex; align-items:center; flex:none; gap:9px; min-width:0; padding:4px 6px; border:none; border-radius:6px; font:inherit; background:transparent; color:inherit; cursor:pointer; }
.dshj-create-body :where(button:not(.dshj-btn,[data-dshj-host])):hover { background:var(--j-hover); }
.dshj-create header button { margin-left:auto; }
dialog.dshj-create .dshj-create-body { padding:14px 22px 16px; }
.dshj-create-label { font-size:12px; font-weight:500; margin-bottom:7px; min-height:20px; }
.dshj-create .dshj-create-label button { margin-left:auto; color:var(--j-link-text); padding:3px 5px; font-weight:400; }
.dshj-create-name,.dshj-create-browser { border:1px solid var(--field-border); border-radius:9px; }
.dshj-create-name { padding:0 11px; color:var(--j-muted); background:var(--dsw-alias-bg-base); }
.dshj-create-name:focus-within { border-color:var(--j-accent); box-shadow:0 0 0 3px var(--j-tint); }
.dshj-create .dshj-create-name input { flex:1; min-width:0; border:0; padding:9px 0; color:var(--dsw-alias-label-primary); font:inherit; background:transparent; }
.dshj-create .dshj-create-name input:focus-visible { outline:none; }
.dshj-create-body > .dshj-create-label { margin-top:16px; }
.dshj-create-name .dshj-host-input { flex:1; border:0; padding:0; background:transparent; height:36px; }
.dshj-create-name .dshj-extension { font:12px var(--j-mono); }
.dshj-crumbs { padding:5px 8px; gap:1px; flex-wrap:wrap; font-size:12px; color:var(--j-muted); background:var(--dsw-alias-bg-layer-1); border-radius:8px 8px 0 0; border-bottom:1px solid var(--j-line); }
.dshj-create .dshj-crumbs button { max-width:100%; }
.dshj-create .dshj-crumbs [aria-current] { color:var(--dsw-alias-label-primary); font-weight:500; }
.dshj-folder-list { padding:4px; height:clamp(82px,23vh,164px); overflow:auto; overscroll-behavior:contain; }
.dshj-create .dshj-dir { width:100%; min-height:34px; padding:7px 9px; }
.dshj-create .dshj-dir svg { flex:none; }
.dshj-create .dshj-dir > svg:last-child { margin-left:auto; color:var(--j-muted); }
.dshj-create :is(.dshj-dir,.dshj-crumbs) span { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.dshj-create-empty { min-height:100%; overflow-wrap:anywhere; display:grid; place-content:center; color:var(--j-muted); font-size:12px; }
.dshj-create-hint,.dshj-file-dest { font-size:12px; color:var(--j-muted); margin-top:11px; }
.dshj-file-dest svg { flex:none; }
.dshj-file-dest output { min-width:0; overflow-wrap:anywhere; font:12px/1.5 var(--j-mono); }
.dshj-create .dshj-err { padding:9px 0 0; overflow-wrap:anywhere; }
.dshj-create footer { justify-content:flex-end; width:100%; box-sizing:border-box; flex-wrap:wrap; }
dialog.dshj-create footer { padding:13px 20px; border-top:1px solid var(--j-line); }
.dshj-create footer .dshj-btn { min-height:32px; padding:5px 12px; font-size:13px; }
.dshj-create footer .dshj-btn-primary:not([data-dshj-host]) { color:var(--dsw-alias-bg-base); background:var(--j-link-text); }
:is(.dshj-root,.dshj-modal) [data-path-label] { --dsw-alias-label-tertiary:var(--j-muted); }
.dshj-file-path { font-size:11px; color:var(--j-muted); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding:0 12px 5px; flex:none; }
.dshj-cell[data-focused="true"] { border-color:var(--j-accent); }
.dshj-manage { display:flex; align-items:center; flex-wrap:wrap; gap:6px; overflow-wrap:anywhere; }
.dshj-manage .dshj-input { flex:1 1 10em; }
.dshj-manage .dshj-btn.dshj-delete { color:var(--j-error-text); }
.dshj-notes { min-height:0; overflow:auto; max-height:60%; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); padding:8px 10px; font-size:12px; }
.dshj-notes-head { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.dshj-notes-head > span { flex:auto; font-size:13px; font-weight:500; }
.dshj-notes-head .dshj-picker { font:inherit; padding:0 8px; background:var(--j-tint); color:var(--j-link-text); }
.dshj-notes-head .dshj-picker:hover { background:var(--j-hover); }
.dshj-sync-guide { display:grid; grid-template-columns:max-content 1fr; gap:4px 12px; margin:7px 0 4px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.dshj-sync-guide dt { color:var(--dsw-alias-label-primary); }
.dshj-sync-guide dd { margin:0; overflow-wrap:anywhere; }
.dshj-sync-warning { margin:6px 0 8px; }
.dshj-notes .dshj-preview { font:11px/1.55 ui-monospace,monospace; white-space:pre-wrap; overflow-wrap:anywhere; padding:8px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); user-select:text; }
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
.dshj-connection-card > h2 { overflow-wrap:anywhere; margin-bottom:22px; }
.dshj-connection-card h2 span { background:var(--task-card); color:var(--task-detail); }
.dshj-connection-card > .dshj-conn-form { margin:0; padding:0; gap:19px 14px; border:0; }
.dshj-auth-fields:not([hidden]) { display:grid; grid-template-columns:minmax(0,1fr); gap:inherit; }
.dshj-local { display:grid; gap:6px; margin:-6px 0 17px; color:var(--task-detail); }
.dshj-local .dshj-row { gap:4px 10px; }
.dshj-local button { font:inherit; color:var(--j-link-text); background:none; border:0; cursor:pointer; }
.dshj-local button:disabled { cursor:default; }
.dshj-local .dshj-row button { display:inline-flex; align-items:center; gap:5px; padding:4px 0; }
.dshj-local .dshj-row button:hover:not(:disabled) { text-decoration:underline; }
.dshj-local-list { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; max-height:180px; overflow:auto; }
.dshj-local-list button:focus-visible { outline-offset:-2px; }
.dshj-local .dshj-local-choice {
  height:auto;
  display:grid; grid-template-columns:auto minmax(0,1fr) auto auto; align-items:center; gap:8px;
  padding:9px 11px; text-align:start; background:var(--task-surface); border:1px solid transparent; border-radius:9px;
}
.dshj-local-choice:hover:not(:disabled),.dshj-local-choice[aria-pressed=true] { border-color:var(--j-accent); }
.dshj-local-choice .dshj-local-url { color:var(--dsw-alias-label-primary); text-overflow:ellipsis; overflow:hidden; white-space:nowrap; }
.dshj-local-choice[disabled][aria-pressed=false],.dshj-local-auth { color:var(--task-detail); }
@container (max-width:340px) {
  .dshj-local .dshj-local-choice { grid-template-columns:auto minmax(0,1fr) auto; row-gap:2px; }
  .dshj-local-auth { grid-column:2; grid-row:2; }
}
.dshj-connection-card .dshj-field { gap:7px; }
.dshj-connection-card .dshj-field-label { font-size:inherit; font-weight:400; color:var(--dsw-alias-label-primary); }
.dshj-connection-card .dshj-input {
  font-size:inherit; min-height:40px; border-radius:10px; padding:9px 12px;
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
.dshj-tasks .dshj-conn-actions .dshj-btn-primary { order:1; }
.dshj-tasks .dshj-conn-actions .dshj-btn-primary:not([data-dshj-host]) { background:color-mix(in srgb,var(--j-accent) 85%,var(--dsw-alias-label-primary)); color:var(--task-base); }
.dshj-tasks .dshj-conn-actions .dshj-btn-primary:not([data-dshj-host]):hover:not(:disabled) { background:color-mix(in srgb,var(--j-accent) 70%,var(--dsw-alias-label-primary)); }
.dshj-connection-card .dshj-conn-list { gap:10px; }
.dshj-connection-card .dshj-conn-empty { margin:0; padding:24px 20px; text-align:center; border-top:1px solid var(--task-border); }
.dshj-connection-card .dshj-server-row { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:10px 12px; padding:15px; background:var(--task-card); border:1px solid var(--task-border); border-radius:13px; align-items:center; }
.dshj-connection-card .dshj-server-row[data-editing=true] { border-color:var(--j-accent); box-shadow:0 0 0 2px var(--j-tint); }
.dshj-server-row .dshj-task-glyph[data-kind=server] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-tasks .dshj-server-row .dshj-btn:not(:hover) { background:transparent; }
.dshj-tasks .dshj-server-row .dshj-btn:not(.dshj-task-danger) { color:var(--j-link-text); }
.dshj-tasks .dshj-server-row .dshj-task-actions .dshj-btn { padding:4px 7px; }
.dshj-connection-card .dshj-server-name { font-size:1.1em; font-weight:450; }
.dshj-connection-card .dshj-server-url { font-size:inherit; margin-top:3px; }
@container (max-width:420px) {
  .dshj-connection-card .dshj-server-row { grid-template-columns:auto minmax(0,1fr); }
  .dshj-server-row .dshj-task-actions { grid-column:2; justify-content:flex-start; }
}
.dshj-server-row .dshj-task-actions { max-width:240px; }
.dshj-connection-card .dshj-auth-chip { font-size:inherit; padding:3px 8px; }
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
.dshj-conn-form { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; margin-top:8px; padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
.dshj-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.dshj-field-label { font-size:10px; color:var(--dsw-alias-label-secondary); }
.dshj-input { box-sizing:border-box; width:100%; min-width:0; font:inherit; font-size:12px; line-height:18px; padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }
.dshj-input:hover { border-color:var(--dsw-alias-label-secondary); }
.dshj-input:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
.dshj-input::placeholder { color:var(--dsw-alias-label-secondary); }
.dshj-cookie-check { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.dshj-cookie-check > span { flex:1 1 14em; line-height:1.5; }
.dshj-cookie-check .dshj-err { margin:0; padding:0; }
.dshj-cookie-guide { font-size:12px; line-height:1.6; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dshj-cookie-guide summary, .dshj-cookie-guide a { cursor:pointer; color:var(--j-accent); }
.dshj-cookie-guide ol { margin:6px 0; padding-inline-start:1.6em; }
.dshj-cookie-guide li + li { margin-top:4px; }
.dshj-cookie { min-height:2.6em; resize:vertical; font-family:inherit; }
.dshj-conn-actions { grid-column:1 / -1; display:flex; gap:6px; justify-content:flex-end; }
.dshj-origin { font-size:10px; line-height:16px; padding:0 5px; border-radius:4px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
/* The model rewrote this cell; the marker is a button because the change is worth reading. */
.dshj-changed { font:inherit; font-size:10px; line-height:16px; padding:0 5px; border-radius:4px; border:1px solid var(--dsw-alias-state-warn-primary); background:transparent; color:var(--dsw-alias-state-warn-primary); white-space:nowrap; cursor:pointer; }
.dshj-diff { border-top:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2); padding:6px 10px; max-height:20em; overflow:auto; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.45; }
.dshj-diff-head { display:flex; align-items:center; gap:6px; margin-bottom:6px; font-family:inherit; font-size:12px; color:var(--dsw-alias-label-secondary); }
.dshj-diff-head > span { flex:1; }
.dshj-diff-row { white-space:pre-wrap; word-break:break-word; }
.dshj-diff-sign { display:inline-block; width:1ch; margin-right:1ch; color:var(--dsw-alias-label-secondary); user-select:none; }
.dshj-diff-add .dshj-diff-sign { color:var(--dsw-alias-state-success-primary); }
.dshj-diff-del .dshj-diff-sign { color:var(--j-error-text); }
.dshj-diff-add { background:var(--dsw-alias-bg-layer-1); }
.dshj-dot { display:inline-block; width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-state-idle-primary); vertical-align:middle; }
.dshj-dot[data-ready="true"] { background:var(--dsw-alias-state-success-primary); }
.dshj-dot[data-busy="true"] { background:var(--dsw-alias-state-warn-primary); }
.dshj-host-input { box-sizing:border-box; min-width:0; width:100%; }
.dshj-host-input input { font-size:12px; }
.dshj-task-bar .dshj-host-input,.dshj-var-head .dshj-host-input { flex:1; padding:0; background:none; border:0; }
.dshj-manage .dshj-host-input { flex:1 1 10em; }
.dshj-auth-tabs button { min-width:0; padding-inline:3px; font-size:12px; }
.dshj-root button[data-dshj-host]:where(:not(.dshj-btn,.dshj-picker,.dshj-auth-picker)) { height:auto; }
.dshj-pages button[data-dshj-host],.dshj-dir[data-dshj-host],.dshj-dep-line[data-dshj-host] { justify-content:flex-start; }
.dshj-grid-sort[data-dshj-host],.dshj-ref button[data-dshj-host] { display:block; }
.dshj-task-link[data-dshj-host] { white-space:normal; }
.dshj-btn[data-dshj-host] { height:auto; min-height:26px; white-space:nowrap; }
.dshj-btn:not([data-dshj-host]) { display:inline-flex; align-items:center; justify-content:center; gap:4px; box-sizing:border-box; min-height:28px; padding:3px 9px; border:0; border-radius:8px; font:inherit; font-weight:500; font-size:12px; text-decoration:none; white-space:nowrap; background:var(--dsw-alias-bg-layer-2); color:inherit; cursor:pointer; }
.dshj-bar .dshj-btn:not(.dshj-btn-primary),.dshj-cell-head .dshj-btn:not(.dshj-btn-primary) { background:transparent; }
:is(.dshj-root,.dshj-modal) .dshj-tool { padding:0; width:28px; color:var(--j-muted); }
.dshj-root .dshj-btn-primary:not([data-dshj-host]) { color:var(--j-link-text); background:var(--j-tint); font-weight:600; }
.dshj-btn:not([data-dshj-host]):is(:hover,[aria-expanded="true"]):not(:disabled) { color:var(--dsw-alias-label-primary); background:var(--j-hover); }
.dshj-btn-primary:not([data-dshj-host]):hover:not(:disabled) { background:color-mix(in srgb,var(--j-accent) 22%, transparent); }
.dshj-btn[data-tool="remove"]:hover,.dshj-root .dshj-stop { color:var(--j-error-text); }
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
.dshj-code,.dshj-rich { min-width:0; max-width:100%; overflow:auto; white-space:normal; font:13px/1.55 -apple-system,BlinkMacSystemFont,system-ui,sans-serif; }
.dshj-cell > .dshj-code { padding:4px 10px 8px; cursor:text; }
.dshj-code > .dshj-code-card { margin:0; }
/* Keep the host syntax palette, with more contrast on the code card background. */
.dshj-code-card {
  --j-keyword:var(--shiki-token-keyword);
  --j-constant:var(--shiki-token-constant);
  --j-string:var(--shiki-token-string);
  --j-string-expression:var(--shiki-token-string-expression);
  --j-parameter:var(--shiki-token-parameter);
  --j-comment:var(--shiki-token-comment);
}
.dshj-code-card code {
  --shiki-token-keyword:color-mix(in srgb,var(--j-keyword) 89%,var(--dsw-alias-label-primary));
  --shiki-token-constant:color-mix(in srgb,var(--j-constant) 86%,var(--dsw-alias-label-primary));
  --shiki-token-string:color-mix(in srgb,var(--j-string) 75%,var(--dsw-alias-label-primary));
  --shiki-token-string-expression:color-mix(in srgb,var(--j-string-expression) 86%,var(--dsw-alias-label-primary));
  --shiki-token-parameter:color-mix(in srgb,var(--j-parameter) 80%,var(--dsw-alias-label-primary));
  --shiki-token-comment:color-mix(in srgb,var(--j-comment) 73%,var(--dsw-alias-label-primary));
}
.dshj-source { margin:0; padding:10px 14px 13px; white-space:pre-wrap; word-break:break-word; font:13px/1.55 var(--j-mono); tab-size:4; cursor:text; min-height:18px; }
.dshj-source[data-empty="true"] { color:var(--dsw-alias-label-secondary); font-style:normal; }
.dshj-out { position:relative; border-top:1px solid var(--j-line); padding:10px 14px 10px 36px; display:flex; flex-direction:column; gap:6px; background:color-mix(in srgb,var(--dsw-alias-bg-base) 75%,transparent); }
.dshj-out > svg { position:absolute; top:11px; left:12px; color:var(--j-muted); }
.dshj-pre { margin:0; white-space:pre-wrap; word-break:break-word; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; line-height:1.45; }
.dshj-stderr { color:var(--dsw-alias-state-warn-primary); }
.dshj-error { color:var(--j-error-text); }
.dshj-img { max-width:100%; border-radius:4px; background:var(--dsw-alias-bg-layer-2); }
/* An image that could not be loaded even through the host channel: a readable line, not a broken icon. */
.dshj-img-error { font-size:12px; color:var(--dsw-alias-label-secondary); }
.dshj-plot { margin:0; min-width:0; }
.dshj-open-chart { display:block; position:relative; max-width:100%; padding:0; border:0; background:transparent; cursor:zoom-in; }
.dshj-open-chart img { display:block; }
.dshj-open-chart svg { position:absolute; top:4px; right:4px; padding:5px; color:var(--j-muted); background:var(--dsw-alias-bg-layer-1); border:1px solid var(--j-line); border-radius:6px; }
.dshj-open-chart:is(:hover,:focus-visible) svg { color:var(--j-accent); }
.dshj-plot .dshj-btn,.dshj-status .dshj-chart-count { font-size:11px; min-height:23px; margin-top:3px; padding:1px 6px; color:var(--j-muted); background:transparent; }
.dshj-plot [aria-pressed=true],.dshj-status .dshj-chart-count { background:var(--j-tint); color:var(--j-link-text); }
.dshj-status .dshj-chart-count { margin:0; }
/* The modal uses the viewport, even when opened from a very narrow sidebar. */
:is(dialog,.dshj-modal).dshj-charts { width:96vw; height:92dvh; }
dialog.dshj-charts { box-sizing:border-box; padding:0; max-width:none; max-height:none; border:1px solid var(--j-line); border-radius:13px; overflow:hidden; background:var(--dsw-alias-bg-base); color:inherit; font:inherit; }
.dshj-charts[open] { display:flex; flex-direction:column; }
.dshj-charts::backdrop { background:rgb(0 0 0 / .46); }
.dshj-charts > header { flex:none; flex-wrap:wrap; gap:4px; padding:8px 12px; border-bottom:1px solid var(--j-line); }
.dshj-charts .dshj-group { gap:4px; margin-left:auto; }
.dshj-charts .dshj-group output { min-width:4ch; text-align:center; color:var(--j-muted); font-variant-numeric:tabular-nums; }
.dshj-chart-grid { flex:1; min-height:0; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-auto-rows:minmax(0,1fr); overflow:auto; gap:1px; background:var(--j-line); }
.dshj-chart-grid[data-count="1"] { grid-template-columns:minmax(0,1fr); }
.dshj-chart-grid figure { margin:0; display:flex; flex-direction:column; min-width:0; background:var(--dsw-alias-bg-layer-1); }
.dshj-chart-grid figcaption { display:flex; align-items:center; gap:6px; padding:7px 12px; font-size:12px; color:var(--j-muted); }
.dshj-chart-grid figcaption span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dshj-chart-scroll { flex:1; min-height:0; display:flex; overflow:auto; overscroll-behavior:contain; }
.dshj-chart-scroll:focus-visible { outline:2px solid var(--j-accent); outline-offset:-2px; }
.dshj-chart-scroll img { flex:none; max-width:none; max-height:none; object-fit:contain; margin:auto; }
.dshj-grid { flex:1 1 0; display:flex; flex-direction:column; min-width:0; min-height:0; overflow:auto; font-size:12px; color:var(--dsw-alias-label-primary); }
.dshj-grid-modal.dshj-grid { box-sizing:border-box; flex:none; container-type:inline-size; width:94vw; height:90dvh; padding:8px; }
dialog.dshj-grid-modal { display:none; max-width:none; max-height:none; border:1px solid var(--j-line); border-radius:12px; background:var(--dsw-alias-bg-layer-1); }
.dshj-grid-modal[open] { display:flex; flex-direction:column; }
.dshj-grid-modal::backdrop { background:rgb(0 0 0 / .46); }
.dshj-grid-head,.dshj-grid-head > div,.dshj-grid-filter,.dshj-grid-foot,.dshj-grid-foot > div { display:flex; align-items:center; flex:none; gap:4px; min-width:0; }
.dshj-grid-head { flex-wrap:wrap; }
.dshj-grid-head .dshj-grid-title { flex:1 1 102px; }
.dshj-grid-head .dshj-grid-actions { margin-left:auto; }
.dshj-grid-head,.dshj-grid-filter,.dshj-grid-foot { padding:3px 8px; }
.dshj-grid-head strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:600 12px var(--j-mono); }
.dshj-grid-head small,.dshj-grid-foot { color:var(--j-muted); font-size:11px; white-space:nowrap; font-variant-numeric:tabular-nums; }
.dshj-grid-head small { margin-right:auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.dshj-grid .dshj-tool { min-height:23px; width:23px; flex:none; background:transparent; border-radius:5px; }
.dshj-grid .dshj-btn[aria-pressed=true],.dshj-grid .dshj-btn[data-active=true] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-grid-filter { padding-bottom:6px; }
.dshj-grid-filter .dshj-host-input { flex:1; width:0; height:27px; }
.dshj-grid-filter > input { flex:1; width:0; min-width:0; box-sizing:border-box; padding:5px 8px; background:var(--dsw-alias-bg-base); color:inherit; border:1px solid var(--j-line); border-radius:6px; font:inherit; }
.dshj-grid-filter .dshj-btn:not(.dshj-tool) { max-width:26%; min-height:25px; padding:3px 5px; font-size:11px; color:var(--j-link-text); background:var(--j-tint); }
.dshj-grid-filter .dshj-btn span { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.dshj-grid-wrap { flex:1; min-height:58px; overflow:auto; overscroll-behavior:contain; border-block:1px solid var(--j-line); background:var(--dsw-alias-bg-base); user-select:text; }
.dshj-grid-wrap:focus-visible { outline:2px solid var(--j-accent); outline-offset:-2px; }
.dshj-grid table { min-width:100%; width:max-content; border-spacing:0; border-collapse:separate; font:12px/1.45 var(--j-mono); color:inherit; }
.dshj-grid :is(td,th) { font-weight:400; text-align:left; max-width:28ch; padding:4px 9px; overflow:hidden; white-space:pre; text-overflow:ellipsis; border-right:1px solid var(--j-line); border-bottom:1px solid var(--j-line); }
.dshj-grid th { position:sticky; z-index:1; left:0; background:var(--dsw-alias-bg-layer-2); color:var(--j-muted); }
.dshj-grid tbody th,.dshj-grid thead th:first-child { max-width:13ch; }
.dshj-grid thead th { z-index:2; top:0; left:auto; }
.dshj-grid thead th:first-child { z-index:3; left:0; }
.dshj-grid thead th:not(:first-child) { padding:3px 5px 3px 8px; }
.dshj-grid thead th > div { display:flex; align-items:center; gap:4px; }
.dshj-grid .dshj-grid-sort { display:block; height:auto; flex:1; padding:0; background:transparent; border:0; color:var(--dsw-alias-label-primary); text-align:left; font:600 12px/1.45 var(--j-mono); cursor:pointer; }
.dshj-grid-sort:hover,.dshj-grid [aria-sort] .dshj-grid-sort { color:var(--j-link-text); }
.dshj-grid-sort span,.dshj-grid-sort small { display:block; max-width:20ch; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-grid-sort small { font-weight:400; color:var(--j-muted); }
.dshj-grid-sort svg { display:inline-block; vertical-align:-2px; margin-left:3px; }
.dshj-grid td[data-number=true] { text-align:right; }
.dshj-grid td[data-null=true] { color:var(--j-muted); font-style:italic; }
.dshj-grid tbody tr:hover td { background:var(--j-tint); }
.dshj-grid-foot { justify-content:space-between; flex-wrap:wrap; }
.dshj-grid-foot > div { gap:2px; }
.dshj-grid-message { display:flex; align-items:center; flex-wrap:wrap; padding:6px 9px; gap:6px; overflow-wrap:anywhere; color:var(--j-muted); }
.dshj-grid-message textarea { flex-basis:100%; color:inherit; background:inherit; font:11px var(--j-mono); }
.dshj-grid-head .dshj-btn.dshj-profile-open { padding:3px 6px; min-height:23px; font-size:11px; color:var(--j-link-text); background:var(--j-tint); }
.dshj-read-error { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:8px; }
.dshj-read-error > :first-child { flex:1 1 220px; min-width:0; }
:is(dialog,.dshj-modal).dshj-profile { box-sizing:border-box; container-type:inline-size; width:min(720px,96vw); font-variant-numeric:tabular-nums; }
dialog.dshj-profile { max-width:none; max-height:90dvh; overflow:auto; padding:0; border:1px solid var(--j-line); border-radius:14px; box-shadow:0 12px 56px color-mix(in srgb,var(--dsw-alias-label-primary) 13%,transparent); background:var(--dsw-alias-bg-layer-1); color:inherit; font:inherit; }
.dshj-profile[open] { display:flex; flex-direction:column; }
.dshj-profile::backdrop { background:rgb(0 0 0 / .4); }
.dshj-profile > header,.dshj-profile-bar,.dshj-profile-choice,.dshj-profile-name { display:flex; align-items:center; gap:6px; }
.dshj-profile > header { flex:none; padding:12px 14px 5px; font-size:14px; }
.dshj-profile > header > svg { color:var(--j-accent); }
.dshj-profile > header strong { white-space:nowrap; }
.dshj-profile > header code { margin-right:auto; font:12px var(--j-mono); }
.dshj-profile small,.dshj-profile-meta,.dshj-profile p,.dshj-profile-bar .dshj-group > span { color:var(--j-muted); font-size:12px; }
.dshj-profile-meta { padding:0 15px 7px; overflow-wrap:anywhere; }
.dshj-profile-bar { flex:none; justify-content:space-between; flex-wrap:wrap; padding:3px 12px 9px; border-bottom:1px solid var(--j-line); }
.dshj-profile-bar .dshj-btn:not(.dshj-tool) { min-height:26px; padding:4px 9px; }
.dshj-profile-bar .dshj-btn[aria-selected=false] { color:var(--j-muted); background:transparent; }
.dshj-profile-bar .dshj-btn[aria-selected=true] { color:var(--j-link-text); background:var(--j-tint); }
.dshj-profile-tabs { min-width:0; max-width:100%; }
.dshj-profile-tabs [role=tab] { font-size:13px; white-space:nowrap; }
.dshj-profile-body { min-height:64px; overflow:auto; overscroll-behavior:contain; user-select:text; }
.dshj-profile-body:focus-visible,.dshj-profile-column summary:focus-visible { outline:2px solid var(--j-accent); outline-offset:-2px; }
.dshj-profile p { margin:0; padding:12px 16px; line-height:1.6; }
.dshj-profile-column,.dshj-profile-pair { border-bottom:1px solid var(--j-line); }
.dshj-profile-column summary,.dshj-profile-pair { display:grid; align-items:center; padding:10px 15px; gap:8px; }
.dshj-profile-column summary { cursor:pointer; list-style:none; grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr)) minmax(68px,1.25fr); overflow-wrap:anywhere; }
.dshj-profile-column summary::-webkit-details-marker { display:none; }
.dshj-profile-column summary:hover,.dshj-profile-pair:hover { background:var(--j-hover); }
.dshj-profile-column[open] summary { background:var(--j-tint); }
.dshj-profile-column[open] summary svg { transform:rotate(90deg); color:var(--j-accent); }
.dshj-profile-column b,.dshj-profile-column small,.dshj-profile-pair b,.dshj-profile-pair small { display:block; }
.dshj-profile b { font-weight:550; }
.dshj-profile [data-flag=true] { color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,var(--j-accent)) 56%,var(--dsw-alias-label-primary)); }
.dshj-profile-name span,.dshj-profile-pair > div { min-width:0; }
.dshj-profile > header code,.dshj-profile-name :is(small,b),.dshj-profile-values div > span:first-child,.dshj-profile-pair b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dshj-profile-spark { height:26px; display:flex; gap:2px; align-items:flex-end; justify-content:center; border-bottom:1px solid var(--j-line); }
.dshj-profile i { display:block; background:var(--j-accent); border-radius:2px; }
.dshj-profile-spark i { flex:1; max-width:18px; opacity:.78; }
.dshj-profile-detail { padding:12px 16px; background:var(--dsw-alias-bg-layer-2); }
.dshj-profile-stats { display:flex; gap:8px 20px; flex-wrap:wrap; margin-bottom:12px; overflow-wrap:anywhere; }
.dshj-profile-values > div { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr) 5ch; gap:10px; align-items:center; margin-top:4px; font-size:11px; }
.dshj-profile-track { display:block; position:relative; height:7px; border-radius:3px; background:color-mix(in srgb,var(--j-muted) 13%,transparent); }
.dshj-profile-track i { height:100%; position:absolute; top:0; }
.dshj-profile-choice { flex-wrap:wrap; padding:7px 15px; border-bottom:1px solid var(--j-line); }
.dshj-profile-choice .dshj-picker { font-size:12px; color:var(--j-link-text); background:var(--j-tint); padding:0 7px; max-width:100%; }
.dshj-profile-choice .dshj-pages { flex-basis:100%; }
.dshj-profile-pair { grid-template-columns:minmax(0,1fr) minmax(0,1fr) 8ch; gap:14px; }
.dshj-profile-pair .dshj-profile-track::after { content:""; position:absolute; left:50%; top:-3px; bottom:-3px; width:1px; background:var(--j-muted); }
.dshj-profile-pair i[data-negative=true] { background:var(--dsw-alias-state-warn-primary,var(--j-muted)); }
.dshj-profile-pair div:last-child,.dshj-profile-values b { text-align:right; }
@container (max-width:490px) {
  .dshj-profile-column summary { grid-template-columns:repeat(3,minmax(0,1fr)); padding:9px 12px; }
  .dshj-profile-name { grid-column:1/3; }
  .dshj-profile-spark { grid-row:1; grid-column:3; }
  .dshj-profile-column summary > span:nth-child(n+2):nth-child(-n+4) { padding-left:3px; }
  .dshj-profile-pair { grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) 8ch; gap:7px; padding:9px 12px; }
  .dshj-profile-values > div { grid-template-columns:minmax(0,2fr) minmax(0,1fr) 5ch; gap:6px; }
}
@container (max-width:320px) {
  .dshj-grid-head .dshj-profile-open svg,.dshj-profile > header > svg { display:none; }
  .dshj-profile > header,.dshj-profile-bar { padding-inline:9px; gap:3px; }
  .dshj-profile-pair { grid-template-columns:minmax(0,1fr) 9ch; }
  .dshj-profile-pair .dshj-profile-track { grid-column:1/-1; grid-row:2; }
}
@media (max-width: 740px) {
  .dshj-chart-grid { grid-template-columns:minmax(0,1fr); grid-auto-rows:minmax(235px,1fr); }
  .dshj-charts > header { padding:6px; }
}
/* A long output is read by scrolling once you are interested, but it should not push the rest of
   the notebook off the screen while you are not. The fade says "this continues" without a border. */
.dshj-fold { position:relative; }
.dshj-fold[data-open="false"] .dshj-fold-body { max-height:16em; overflow:hidden; }
.dshj-fold[data-open="false"] .dshj-fold-body::after { content:''; position:absolute; left:0; right:0; bottom:0; height:2.5em; pointer-events:none; background:linear-gradient(to bottom,transparent,var(--dsw-alias-bg-base)); }
.dshj-fold-btn { align-self:flex-start; margin-top:2px; font-size:11px; padding:1px 7px; color:var(--dsw-alias-label-secondary); }
.dshj-notice { display:flex; gap:8px; align-items:flex-start; padding:6px 10px; font-size:12px; color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-bg-layer-2); border-bottom:1px solid var(--dsw-alias-border-l1); }
.dshj-notice > span { flex:1; white-space:pre-wrap; }
.dshj-note { color:var(--dsw-alias-label-secondary); font-size:12px; padding:10px; }
.dshj-err { color:var(--j-error-text); font-size:12px; padding:8px 10px; }
.dshj-run { display:flex; align-items:center; gap:4px 10px; flex-wrap:wrap; color:var(--j-muted); font-size:11px; padding:4px 11px 5px 14px; border-top:1px solid var(--j-line); min-height:21px; font-variant-numeric:tabular-nums; }
.dshj-running,.dshj-run-state { display:inline-flex; gap:5px; align-items:center; }
.dshj-run-state .dshj-dot,.dshj-running .dshj-dot { width:6px; height:6px; background:currentColor; }
.dshj-run-state[data-state=ok]::before { background:var(--dsw-alias-state-success-primary); }
.dshj-run-state:not([data-state=ok]) { color:var(--j-error-text); }
.dshj-running,.dshj-run-from[data-other=true] { color:var(--dsw-alias-state-warn-primary); }
.dshj-running[data-phase=executing] { color:var(--j-link-text); }
.dshj-run-from { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.dshj-run-from[data-other=true] { flex-basis:100%; white-space:normal; overflow-wrap:anywhere; }
.dshj-run .dshj-btn,.dshj-history .dshj-btn { min-height:23px; font-size:11px; padding:3px 6px; border-radius:6px; }
.dshj-run .dshj-btn { background:transparent; margin-left:auto; }
.dshj-run .dshj-btn[aria-expanded=true],.dshj-history .dshj-btn[aria-pressed=true] { background:var(--j-tint); color:var(--j-link-text); }
.dshj-history { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; padding:10px 12px; font-size:12px; background:var(--dsw-alias-bg-layer-2); border-top:1px solid var(--j-line); }
.dshj-history-head,.dshj-history-actions,.dshj-history-list { display:flex; flex-wrap:wrap; align-items:center; gap:4px; }
.dshj-history-head > strong { font-weight:600; margin-right:auto; }
.dshj-history-list .dshj-btn { border:1px solid var(--j-line); background:var(--dsw-alias-bg-layer-1); font:11px/1.4 var(--j-mono); }
.dshj-history-list .dshj-btn[aria-pressed=true] { border-color:currentColor; }
.dshj-history-info { font-size:11px; color:var(--j-muted); overflow-wrap:anywhere; }
.dshj-history-body { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; max-height:min(38vh,380px); overflow:auto; border:1px solid var(--j-line); border-radius:8px; padding:9px; background:var(--dsw-alias-bg-layer-1); }
.dshj-history-body small { font-size:11px; color:var(--j-muted); }
.dshj-history-body .dshj-pre { overflow-wrap:anywhere; }
.dshj-history-actions .dshj-btn { background:var(--dsw-alias-bg-layer-1); }
.dshj-history-actions .dshj-restore { margin-left:auto; color:var(--j-link-text); }
.dshj-history-list .dshj-btn[data-state=error]:not([aria-pressed=true]) { color:var(--j-error-text); }
.dshj-history-confirm { display:flex; gap:5px; align-items:center; flex-wrap:wrap; }
.dshj-history-confirm > span { flex:1 0 100%; }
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
  .dshj-cell-head .dshj-tool { width:23px; }
  .dshj-status { padding:5px 8px; gap:5px; }
  .dshj-status .dshj-chart-count ~ span:last-child { display:none; }
  .dshj-execution::before { margin-right:2px; }
}
@container (max-width: 320px) {
  .dshj-status > span:last-child { display:none; }
  .dshj-document,.dshj-host { flex:1 1 100%; max-width:100%; }
  .dshj-project span[role=status]:not(.dshj-server-off) { display:none; }
  .dshj-inspect-bar .dshj-btn { padding-inline:4px; }
  .dshj-execution::before { display:none; }
}
@media (forced-colors: active) {
  .dshj-editor-wrap .dshj-hl { visibility:hidden; }
  .dshj-editor-wrap .dshj-editor { color:CanvasText; }
}

/* Syntax highlighting. Every colour is mixed towards the label colour, so a token stays legible
   when the theme flips: on a light background the mix darkens, on a dark one it lightens. */
.dshj-t-kw { color:color-mix(in srgb, var(--j-accent) 78%, var(--dsw-alias-label-primary)); }
.dshj-t-str { color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 62%, var(--dsw-alias-label-primary)); }
.dshj-t-num { color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, var(--dsw-alias-label-primary)); }
.dshj-t-com { color:var(--dsw-alias-label-secondary); font-style:italic; }
.dshj-t-fn { color:color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-label-primary)); }
.dshj-t-def { color:color-mix(in srgb, var(--j-accent) 78%, var(--dsw-alias-label-primary)); font-weight:600; }
.dshj-t-bi { color:color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, var(--dsw-alias-label-primary)); }
.dshj-t-op { color:var(--dsw-alias-label-secondary); }
.dshj-t-dec, .dshj-t-magic { color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, var(--dsw-alias-label-primary)); }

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
          ...(command.action === 'presence' && { keepalive: true }),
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
    // The editing overlay and the read-only fallback share this synchronous tokenizer.
    // A string beats a comment and a comment beats everything else.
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

    // A local, document-order estimate. Never run a cell or send its text to the kernel here.
    // Bound both the lexer and the transitive closure, including notebooks built without import.
    const DEPENDENCY_LIMITS = { cells: 500, source: 32768, total: 524288, depth: 48 }

    /** Split Python into logical statements. Groups hide commas and keyword arguments from their parent. */
    function dependencyStatements(source, node, embedded = false) {
      const statements = []
      const stack = []
      let line = [], indent = 0
      const finish = () => {
        if (line.length) statements.push({ indent, words: line })
        line = []
      }
      // The colour tokenizer intentionally omits punctuation. Here we also need nesting,
      // indentation, Unicode identifiers, and the difference between x=-1 and x == -1.
      const tokens = /[ \t]+|\\\r?\n|\r?\n|#[^\n]*|([rbuf]{0,2})("""|'''|"|')|[_\p{ID_Start}]\p{ID_Continue}*|(?:\d[\d_]*\.?[\d_]*|\.\d+)(?:e[+-]?\d+)?j?|==|!=|<=|>=|:=|->|(?:\*\*|\/\/|<<|>>|[+\-*/%@&|^])=|./giu
      let match
      while ((match = tokens.exec(source))) {
        const word = match[0]
        const list = stack.at(-1)?.items ?? line
        if (word[0] === '#' || word[0] === '\\') continue
        if (word.endsWith('\n') || word === ';') {
          if (!stack.length) finish()
          if (word !== ';' && !line.length) indent = 0
        } else if (/^[ \t]/.test(word)) {
          if (!line.length) indent += word.replace(/\t/g, '        ').length
        } else if (match[2]) {
          const quote = match[2]
          const start = tokens.lastIndex
          let end = start
          while (end < source.length && !source.startsWith(quote, end)) {
            if (quote.length === 1 && source[end] === '\n') break
            end += source[end] === '\\' ? 2 : 1
          }
          if (!source.startsWith(quote, end)) { node.uncertain = true; break }
          tokens.lastIndex = end + quote.length
          if (/f/i.test(match[1])) {
            // Keep expressions inside replacement fields, excluding escaped braces, literal
            // labels, conversions and format specifiers. A nested f-string is ambiguous here.
            const text = source.slice(start, end)
            for (const field of text.matchAll(/\{\{|\{([^{}!:\n]*)/g)) {
              if (field[1] === undefined) continue
              if (embedded || !field[1]) { node.uncertain = true; continue }
              const expr = dependencyStatements(field[1].replace(/=\s*$/, ''), node, true)
              if (expr.length === 1) list.push({ open: '{', items: expr[0].words })
              else node.uncertain = true
            }
          }
          list.push('""')
        } else if (!line.length && (word === '%' || word === '!' || word === '?')) {
          node.uncertain = true
          if (word === '%' && source[tokens.lastIndex] === '%') break
          const next = source.indexOf('\n', tokens.lastIndex)
          if (next < 0) break
          tokens.lastIndex = next
        } else if ('([{'.includes(word)) {
          if (stack.length >= DEPENDENCY_LIMITS.depth) { node.uncertain = true; break }
          const group = { open: word, items: [] }
          list.push(group)
          stack.push(group)
        } else if (')]}'.includes(word)) {
          const expected = { ')': '(', ']': '[', '}': '{' }[word]
          if (stack.pop()?.open !== expected) { node.uncertain = true; break }
        } else list.push(word)
      }
      if (stack.length) node.uncertain = true
      else finish()
      return statements
    }

    /** Record external reads before local writes. Function parameters and locals stay in their scope. */
    function pythonNames(source, node, bindings) {
      const isName = word => typeof word === 'string' && /^[_\p{ID_Start}]/u.test(word) &&
        (!PY_KEYWORDS.has(word) || word === 'match' || word === 'case')
      const reads = new Set(), defines = new Set(), removed = new Set()
      const scopes = [{ indent: -1, names: defines }]
      function parts(words, delimiter = ',') {
        const chunks = [[]]
        for (const w of words) {
          if (w === delimiter) chunks.push([])
          else chunks.at(-1).push(w)
        }
        return chunks
      }
      function read(words, statement = false) {
        // Comprehension and lambda bindings don't leak into the surrounding cell.
        const loop = words.indexOf('for')
        if (loop >= 0) {
          const end = words.indexOf('in', loop)
          if (end < 0 || words.includes('for', loop + 1)) node.uncertain = true
          const names = new Set(words.slice(loop + 1, end).filter(isName))
          const condition = words.indexOf('if', end)
          scopes.push({ names })
          scan(words.slice(0, loop))
          if (condition >= 0) scan(words.slice(condition + 1))
          scopes.pop()
          // The iterable in [x for x in x] resolves in the outer scope.
          scan(words.slice(end + 1, condition < 0 ? undefined : condition))
          return
        }
        // A lambda ends at the first ungrouped comma after its colon. The remaining
        // arguments of map(lambda x: x + 1, x) see the caller's x again.
        let start = 0
        for (let lambda = words.indexOf('lambda'); lambda >= 0; lambda = words.indexOf('lambda', start)) {
          scan(words.slice(start, lambda))
          const colon = words.indexOf(':', lambda)
          if (colon < 0) { node.uncertain = true; return }
          const names = new Set()
          for (const arg of parts(words.slice(lambda + 1, colon))) {
            if (arg.length) names.add(arg.find(isName))
            if (arg.includes('=')) scan(arg.slice(arg.indexOf('=') + 1))
          }
          const end = words.indexOf(',', colon + 1)
          scopes.push({ names, deferred: true })
          scan(words.slice(colon + 1, end < 0 ? undefined : end))
          scopes.pop()
          if (end < 0) return
          start = end + 1
        }
        scan(start ? words.slice(start) : words, statement && !start)
      }
      function scan(words, statement = false) {
        for (let i = 0; i < words.length; i++) {
          const w = words[i]
          if (w.items) {
            read(w.items)
            // np.sort and df.add are pure calls, unlike list.sort and set.add.
            // Only infer add for a known set. pop and explicit inplace still write
            // when a caller uses the return value (last = items.pop()).
            const root = words[i - 3], method = words[i - 1]
            if (w.open !== '(' || words[i - 2] !== '.' || words[i - 4] === '.' || !isName(root)) continue
            const kind = bindings.get(root)
            if (kind === 'module') continue
            const standalone = statement && i === 3 && words.length === 4
            if (method === 'pop' || (method === 'add' && kind === 'set') ||
                (standalone && /^(append|extend|remove|discard|update|clear|insert|sort|reverse)$/.test(method)) ||
                w.items.some((arg, j) => arg === 'inplace' && w.items[j + 1] === '=' && w.items[j + 2] === 'True')) {
              bind(root, kind)
              node.uncertain = true
            }
            continue
          }
          if (w === ':=' || w === '?' || w === '!') node.uncertain = true
          if (!isName(w) || words[i - 1] === '.' || words[i + 1] === '=') continue
          if (/^(exec|eval|globals|locals|vars|getattr|setattr|delattr|__import__)$/.test(w)) node.uncertain = true
          if (scopes.some((scope, j) => j > 0 && scope.names.has(w))) continue
          // Defaults are evaluated immediately. Globals in a function body can be
          // rebound between this definition and a call, even later in the same cell.
          if (!PY_BUILTINS.has(w) && scopes.some(scope => scope.deferred)) node.uncertain = true
          if (!removed.has(w) && !defines.has(w)) reads.add(w)
        }
      }
      function bind(name, kind) {
        if (!isName(name)) { node.uncertain = true; return }
        if (scopes.length === 1) {
          removed.delete(name)
          if (kind) bindings.set(name, kind)
          else bindings.delete(name)
        }
        scopes.at(-1).names.add(name)
      }
      function target(words, deleting = false, kind) {
        for (const item of parts(words)) {
          if (item[0] === '*') item.shift()
          if (!item.length) continue
          const first = item[0]
          if (first.items && item.length === 1) { target(first.items, deleting); continue }
          // Indexed and attribute assignments modify an existing object and read their indices.
          if (item[1] === ':') read(item.slice(2))
          else if (item.length > 1) read(item)
          if (deleting && item.length === 1) {
            scopes.at(-1).names.delete(first)
            if (scopes.length === 1) {
              removed.add(first)
              bindings.delete(first)
            }
          } else bind(first, words.length === 1 ? kind : undefined)
        }
      }
      for (let { indent, words } of dependencyStatements(source, node)) {
        while (scopes.at(-1).indent >= indent) scopes.pop()
        if (words[0] === 'async') words.shift()
        if (words[0] === 'class' || words[0] === 'def') {
          const colon = words.indexOf(':')
          if (colon < 0) { node.uncertain = true; continue }
          const names = new Set()
          if (words[0] === 'def' && words[2]?.open === '(') {
            for (const arg of parts(words[2].items)) {
              const name = arg.find(isName)
              if (name) names.add(name)
              read(arg.slice(arg.indexOf(name) + 1))
            }
            read(words.slice(3, colon))
          } else read(words.slice(2, colon))
          bind(words[1])
          scopes.push({ indent, names, deferred: words[0] === 'def' })
          words = words.slice(colon + 1)
        }
        if (['if', 'elif', 'else', 'try', 'finally', 'except', 'while', 'for', 'with'].includes(words[0]) ||
            (['match', 'case'].includes(words[0]) && words.includes(':'))) {
          node.uncertain = true
          const colon = words.indexOf(':')
          const header = words.slice(1, colon)
          if (words[0] === 'for' && header.includes('in')) {
            const at = header.indexOf('in')
            read(header.slice(at + 1))
            target(header.slice(0, at))
          } else if (words[0] === 'with' || words[0] === 'except') {
            for (const clause of parts(header)) {
              const at = clause.indexOf('as')
              read(at < 0 ? clause : clause.slice(0, at))
              if (at >= 0) target(clause.slice(at + 1))
            }
          } else read(header)
          words = colon < 0 ? [] : words.slice(colon + 1)
        }
        if (!words.length) continue
        if (words[0] === 'import' || words[0] === 'from') {
          const at = words.indexOf('import')
          if (at < 0) { node.uncertain = true; continue }
          for (const item of parts(words[at + 1]?.items ?? words.slice(at + 1))) {
            if (item.length) bind(item[item.indexOf('as') + 1], words[0] === 'import' ? 'module' : undefined)
          }
        } else if (words[0] === 'del') {
          read(words.slice(1))
          target(words.slice(1), true)
        } else {
          if (words[0] === 'global' || words[0] === 'nonlocal') node.uncertain = true
          const op = words.findIndex(w => typeof w === 'string' && /^[+\-*/%@&|^<>]{1,2}=$/.test(w) && w !== '<=' && w !== '>=')
          if (op >= 0) {
            read(words)
            target(words.slice(0, op))
          } else if (words.includes('=') && words[0] !== 'lambda') {
            const lambda = words.indexOf('lambda')
            const assignments = parts(lambda < 0 ? words : words.slice(0, lambda), '=')
            const rhs = assignments.pop().concat(lambda < 0 ? [] : words.slice(lambda))
            if (!rhs.length) node.uncertain = true
            read(rhs)
            const isSet = (rhs.length === 2 && rhs[0] === 'set' && rhs[1].open === '(') ||
              (rhs.length === 1 && rhs[0].open === '{' && rhs[0].items.length && !rhs[0].items.includes(':'))
            for (const lhs of assignments) target(lhs, false, isSet ? 'set' : undefined)
          } else read(words, true)
        }
      }
      return { defines, reads, removed }
    }

    /** One row per input cell. Each read points only to the nearest preceding writer. */
    function analyzeDependencies(cells) {
      const owners = new Map()
      const bindings = new Map()
      let budget = DEPENDENCY_LIMITS.total, count = 0
      const rows = cells.map((cell, index) => {
        if (cell.kind !== 'code') return null
        let affected
        const node = {
          id: cell.id, index, defines: [], reads: [], upstream: [], downstream: [],
          stale: !!cell.unexecuted, uncertain: false,
          // Only the selected cell needs the transitive closure. Traverse each reachable
          // node once, even when several branches join again in the same cell.
          get affected() {
            if (!affected) {
              const reachable = new Set([index])
              for (const position of reachable) {
                for (const edge of rows[position].downstream) reachable.add(edge.index)
              }
              reachable.delete(index)
              affected = [...reachable].sort((a, b) => a - b)
            }
            return affected
          },
        }
        const text = cell.source ?? ''
        if (++count > DEPENDENCY_LIMITS.cells || text.length > DEPENDENCY_LIMITS.source || text.length > budget) {
          node.uncertain = true
          owners.clear()
          bindings.clear()
          return node
        }
        budget -= text.length
        const { defines, reads, removed } = pythonNames(text, node, bindings)
        const links = new Map()
        for (const name of reads) {
          const parent = owners.get(name)
          if (parent || !PY_BUILTINS.has(name)) node.reads.push(name)
          if (!parent) continue
          if (!links.has(parent)) links.set(parent, [])
          links.get(parent).push(name)
        }
        for (const [parent, names] of links) {
          const prior = cells[parent.index]
          node.upstream.push({ index: parent.index, names })
          parent.downstream.push({ index, names })
          const sameKernel = prior.runKernelId && prior.runKernelId === cell.runKernelId && prior.runServer === cell.runServer
          if (parent.stale || (sameKernel && Number.isInteger(prior.executionCount) &&
              Number.isInteger(cell.executionCount) && prior.executionCount > cell.executionCount)) node.stale = true
        }
        node.upstream.sort((a, b) => a.index - b.index)
        for (const name of removed) owners.delete(name)
        for (const name of defines) owners.set(name, node)
        node.defines = [...defines]
        return node
      })
      return rows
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

    function codeLabels(t) {
      return {
        copyLabel: t('taskCopy'), copiedLabel: t('taskCopied'),
        toolbarLabels: { codeLabel: t('runSource'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap') },
      }
    }

    // Keep the notebook URL allowlist for explicit links, reference definitions and images.
    // Task previews also strip Markdown image syntax before either renderer sees it.
    function Markdown({ source, t }) {
      const text = String(source ?? '').replace(/\r\n?/g, '\n')
      const fallback = () => h('div', { className: 'dshj-md' }, mdBlocks(text.split('\n')))
      if (!ui.MarkdownText || /!\[|\]\s*[(:]|<[a-z][\w+.-]*:/i.test(text)) return fallback()
      return optionalUI(h('div', { className: 'dshj-rich' },
        h(ui.MarkdownText, { text, omitHtml: true, labels: { code: codeLabels(t), footnotes: t('footnotes') } })), fallback)
    }

    // Cell headers already provide an action row. Editing always uses the matched
    // textarea/highlight pair. Unknown kernels must stay completely unhighlighted.
    function codeView(t, source, language, sourceProps) {
      const fallback = () => h('pre', sourceProps ?? { className: 'dshj-pre' },
        sourceProps && !source.trim() ? t('placeholder') : tokenNodes(tokenize(source, language)))
      if (!ui.CodeBlock || !source.trim() || language === 'plain') return fallback()
      return optionalUI(h('div', { ...sourceProps, className: 'dshj-code' },
        h(ui.CodeBlock, { className: 'dshj-code-card', code: source, lang: language, showHeader: !sourceProps, wrap: true, ...codeLabels(t) })), fallback)
    }

    function diffView(t, before, after, index) {
      const fallback = () => h('div', { className: 'dshj-diff-body' }, diffRows(before, after).map((row, i) => h('div', {
        key: i, className: 'dshj-diff-row dshj-diff-' + (row.sign === '+' ? 'add' : row.sign === '-' ? 'del' : 'same'),
      }, h('span', { className: 'dshj-diff-sign' }, row.sign === ' ' ? '\u00a0' : row.sign), row.text)))
      // DSH's maxLines controls the initial fold only. Keep large edits on the bounded renderer.
      if (!ui.DiffBlock || before.length + after.length > HOST_DIFF_CHARS ||
        before.split('\n').length + after.split('\n').length > DIFF_MAX_ROWS) return fallback()
      const expand = n => t('showMore') + ' (' + n + ')'
      return optionalUI(h(ui.DiffBlock, {
        diffs: [{ path: t('cellLabel') + ' ' + (index + 1), oldText: before, newText: after }],
        labels: { ...codeLabels(t).toolbarLabels, copy: t('taskCopy'), copied: t('taskCopied'),
          collapse: t('showLess'), collapseAria: t('showLess'), expand, expandAria: expand },
      }), fallback)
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
      const label = open ? (props.less ?? 'Show less') : (props.more ?? 'Show more')
      const onToggle = () => setOpen(value => !value)
      return h('div', { className: 'dshj-fold', 'data-open': String(!props.long || open) },
        h('div', { className: 'dshj-fold-body' }, props.children),
        props.long && factorySlot(props.renderFactorySlot, 'conversation.session.panel.fold',
          { label, name: label, expanded: open, onToggle },
          control({ type: 'button', className: 'dshj-btn dshj-fold-btn', 'aria-expanded': String(open), onClick: onToggle }, label)))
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
     * @param unavailable - Localized message if the host cannot serve this image.
     */
    function retryImage(event, unavailable) {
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
          note.textContent = `${unavailable} (${error instanceof Error ? error.message : String(error)})`
          img.replaceWith(note)
        })
    }

    // Pins capture the immutable URL and a short caption, never output bytes or a live
    // pointer into a cell. A rerun can replace the output without changing the comparison.
    function readCharts(sessionId) {
      const pins = []
      try {
        const raw = globalThis.sessionStorage?.getItem(CHART_PREFIX + sessionId)
        const stored = raw && raw.length < 8192 ? JSON.parse(raw) : []
        if (Array.isArray(stored)) for (const item of stored) {
          if (typeof item?.url !== 'string' || !CHART_ASSET.test(item.url) ||
              typeof item.label !== 'string' || pins.some(pin => pin.url === item.url)) continue
          pins.push({ url: item.url, label: item.label.slice(0, 120) })
          if (pins.length === MAX_CHARTS) break
        }
      } catch { /* Storage may be disabled or contain an older format. */ }
      return { sessionId, pins, active: null }
    }

    function useCharts(sessionId) {
      const [state, setState] = React.useState(() => readCharts(sessionId))
      const { pins, active } = state
      React.useEffect(() => {
        if (state.sessionId !== sessionId) return setState(readCharts(sessionId))
        try {
          const storage = globalThis.sessionStorage
          if (pins.length) storage?.setItem(CHART_PREFIX + sessionId, JSON.stringify(pins))
          else storage?.removeItem(CHART_PREFIX + sessionId)
        } catch { /* Private tabs can still compare charts until the panel closes. */ }
      }, [sessionId, state.sessionId, pins])

      // Polls and streamed text must not invalidate every memoized Cell.
      return React.useMemo(() => {
        if (state.sessionId !== sessionId) return null
        const open = item => setState(old => old.sessionId === sessionId ? { ...old, active: item } : old)
        const toggle = item => setState(old => {
          if (old.sessionId !== sessionId || !CHART_ASSET.test(item.url)) return old
          const next = old.pins.filter(pin => pin.url !== item.url)
          if (next.length === old.pins.length) {
            if (next.length === MAX_CHARTS) return old
            next.push({ url: item.url, label: item.label.slice(0, 120) })
          }
          return { ...old, pins: next, active: old.active === 'compare' && !next.length ? null : old.active }
        })
        return { pins, active, open, toggle }
      }, [sessionId, state.sessionId, pins, active])
    }

    function chartPin(charts, item, t) {
      if (!CHART_ASSET.test(item.url)) return null
      const pinned = charts.pins.some(pin => pin.url === item.url)
      const full = !pinned && charts.pins.length === MAX_CHARTS
      const label = t(pinned ? 'unpinChart' : full ? 'chartsFull' : 'pinChart')
      return control({
        className: 'dshj-btn', type: 'button', 'aria-pressed': pinned, 'aria-label': label,
        title: label, disabled: full, onClick: () => charts.toggle(item),
      }, icon('pin', 14), label)
    }

    /** Keep the comparison layout and zoom behavior independent of the modal provider. */
    function ChartWorkspace({ t, charts }) {
      const dialog = useNativeDialog()
      const grid = React.useRef(null)
      const previousZoom = React.useRef(100)
      const [zoom, setZoom] = React.useState(100)
      const compare = charts.active === 'compare'
      const items = compare ? charts.pins : [charts.active]
      const close = () => charts.open(null)
      // Keep the point under the center of each viewport in place as the scale changes.
      React.useEffect(() => {
        const ratio = Math.max(100, zoom) / Math.max(100, previousZoom.current)
        previousZoom.current = zoom
        if (ratio === 1 || !grid.current) return
        for (const pane of grid.current.querySelectorAll('.dshj-chart-scroll')) {
          pane.scrollLeft = (pane.scrollLeft + pane.clientWidth / 2) * ratio - pane.clientWidth / 2
          pane.scrollTop = (pane.scrollTop + pane.clientHeight / 2) * ratio - pane.clientHeight / 2
        }
      }, [zoom])
      const switchTo = item => {
        setZoom(100)
        charts.open(item)
      }
      const resize = delta => setZoom(value => Math.min(400, Math.max(50, value + delta)))
      const title = t(compare ? 'pinnedCharts' : 'chart')
      const onKeyDown = event => {
        if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
        if (event.key === '+' || event.key === '=') resize(25)
        else if (event.key === '-') resize(-25)
        else if (event.key === '0') setZoom(100)
        else return
        event.preventDefault()
        event.stopPropagation()
      }
      return panelDialog(t, dialog, { className: 'dshj-charts', title, close, onKeyDown },
        h(React.Fragment, null,
          h('header', { className: 'dshj-row' },
            !compare && charts.pins.length
              ? control({ className: 'dshj-btn', type: 'button', 'aria-label': t('pinnedCharts'),
                onClick: () => switchTo('compare') }, icon('pin', 14), t('pinnedCharts') + ' ' + charts.pins.length)
              : h('strong', null, title),
            h('div', { className: 'dshj-group' },
              actionButton('minus', t('zoomOut'), () => resize(-25), zoom <= 50),
              h('output', null, zoom + '%'),
              actionButton('plus', t('zoomIn'), () => resize(25), zoom >= 400),
              actionButton('shrink', t('fitChart'), () => setZoom(100)),
              actionButton('x', t('close'), close))),
          h('div', { className: 'dshj-chart-grid', ref: grid, 'data-count': items.length },
            items.map(item => h('figure', { key: compare ? item.url : 'focus' },
              h('figcaption', null, h('span', { title: item.label }, item.label),
                compare && items.length > 1 && actionButton('expand', t('enlargeChart'), () => switchTo(item)),
                chartPin(charts, item, t)),
              h('div', { className: 'dshj-chart-scroll', tabIndex: 0, role: 'group', 'aria-label': item.label },
                h('img', { src: item.url, alt: item.label, onError: event => retryImage(event, t('chartMissing')),
                  style: { width: zoom + '%', height: zoom + '%' } })))))))
    }

    // Clipboard output stays local. Preserve one TSV record per row, and quote fields that
    // spreadsheets could interpret as formulas without changing ordinary signed numbers.
    function gridTSV(table, indexLabel) {
      const field = raw => {
        let value = String(raw ?? '').replace(/[\t\r\n]+/g, ' ')
        if (/^\s*[=+@-]/.test(value) && !/^[+-]\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) value = "'" + value
        return value.includes('"') ? '"' + value.replace(/"/g, '""') + '"' : value
      }
      return [[indexLabel, ...table.columns], ...table.rows.map((row, i) => [table.index[i], ...row])]
        .map(row => row.map(field).join('\t')).join('\n')
    }

    /** Inspect a rectangle of a live DataFrame. Server positions are one-based, even for
     * duplicate column labels. Only the current rectangle and page offsets live here. */
    function DataGrid({ t, name, inspect, onBack, insert, baseline, pin }) {
      const initial = { query: { from: 1, count: 20, columnFrom: 1, columnCount: 8 }, rows: [], cols: [] }
      const [request, setRequest] = React.useState(initial)
      const [answer, setAnswer] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [scope, setScope] = React.useState(null)
      const [wide, setWide] = React.useState(false)
      const [recipe, setRecipe] = React.useState(false)
      const [profiling, setProfiling] = React.useState(false)
      const [copy, setCopy] = React.useState(null)
      const dialog = useNativeDialog()
      const expand = React.useRef(null)
      const input = React.useRef(null)
      const wrap = React.useRef(null)
      const left = React.useRef(0)
      const { query, rows, cols } = request
      const current = answer?.request === request && answer.name === name ? answer : null
      const table = current?.table
      const loading = !current
      React.useEffect(() => {
        let live = true
        async function read() {
          try {
            let columnCount = query.columnCount
            while (live) {
              const result = await inspect({ ...query, name, mode: 'table', columnCount })
              if (!live) return
              // If one row exceeds the byte budget, use narrower windows. Don't silently
              // change the filter's meaning by dropping columns during a whole-window search.
              if (result.status === 'limit' && columnCount > 1 && (!query.search || query.filterColumn)) {
                columnCount = Math.floor(columnCount / 2)
                continue
              }
              if (result.status === 'ok' && result.table) setAnswer({ request, name, table: result.table, columnCount })
              else setAnswer({ request, name, error: inspectionMessage(t, result.status) })
              return
            }
          } catch (cause) {
            if (live) setAnswer({ request, name, error: cause.message })
          }
        }
        read()
        return () => { live = false }
      }, [inspect, request, name])
      React.useEffect(() => {
        if (wide) return () => expand.current?.focus()
      }, [wide])
      React.useEffect(() => {
        if (wrap.current) wrap.current.scrollLeft = left.current
      }, [table, wide])

      function load(patch = {}, trail = {}) {
        left.current = patch.columnFrom ? 0 : wrap.current?.scrollLeft ?? 0
        setRequest({ ...request, query: { ...query, from: 1, columnCount: current?.columnCount ?? query.columnCount, ...patch }, rows: [], ...trail })
        setCopy(null)
      }
      function filter(target, value) {
        setScope(target)
        if (value !== (query.search || '') || (value && target?.position !== query.filterColumn)) {
          load({ search: value || undefined, filterColumn: value ? target?.position : undefined })
        }
        input.current?.focus()
      }
      const reset = () => { setScope(null); setDraft(''); setCopy(null); setRequest(initial); left.current = 0 }
      const clear = () => { setDraft(''); filter(null, '') }
      const toClipboard = async () => {
        const text = gridTSV(table, t('gridIndex'))
        try {
          await writeClipboard(text)
          setCopy({ request })
        } catch { setCopy({ request, text }) }
      }
      const copied = copy?.request === request && !copy.text
      const visibleSort = table && query.sortColumn >= table.columnFrom && query.sortColumn < table.columnFrom + table.columns.length
      const sort = (sortColumn, direction, order) => load({ sortColumn, direction }, { order })
      const close = () => setWide(false)
      const title = t(wide ? 'gridShrink' : 'gridExpand')
      const content = [
        h('div', { key: 'head', className: 'dshj-grid-head' },
          h('div', { className: 'dshj-grid-title' },
            !wide && actionButton('prev', t('varsBack'), onBack),
            h('strong', { title: name }, name),
            h('small', { role: 'status' }, table && table.shape.join(' × ')),
            table?.truncated && h('span', { title: t('gridShort'), 'aria-label': t('gridShort') }, '…')),
          h('div', { className: 'dshj-grid-actions' },
            control({ type: 'button', className: 'dshj-btn dshj-profile-open', 'aria-haspopup': 'dialog',
              disabled: loading, onClick: () => setProfiling(dialog.node.current ? 'native' : 'auto') },
            icon('profile', 14), t('profileTitle')),
            insert && toolButton(t('transform'), () => setRecipe(true), !table?.columns.length),
            actionButton('refresh', t('gridReload'), () => load({ from: query.from }, { rows }), loading),
            actionButton(copied ? 'check' : 'gridCopy', t(copied ? 'taskCopied' : 'gridCopy'), toClipboard, !table),
            control({ ref: expand, type: 'button', className: 'dshj-btn dshj-tool', title, 'aria-label': title,
              onClick: () => setWide(!wide) }, icon(wide ? 'shrink' : 'expand')))),
        h('form', { key: 'filter', className: 'dshj-grid-filter', onSubmit: event => {
          event.preventDefault()
          if (!loading) filter(scope, draft)
        } },
          query.sortColumn && !visibleSort && control({ type: 'button', className: 'dshj-btn', disabled: loading,
            title: t('gridUnsort') + ' · ' + request.order, onClick: () => sort() },
          h('span', null, request.order, query.direction === 'asc' ? ' ↑' : ' ↓'), icon('x', 11)),
          scope && control({ type: 'button', className: 'dshj-btn', disabled: loading,
            title: t('gridFilter') + ' · ' + scope.label, onClick: () => filter(null, draft) },
          h('span', null, scope.label), icon('x', 11)),
          textInput({ ref: input, value: draft, maxLength: 128, autoComplete: 'off', spellCheck: false,
            'aria-label': scope ? t('gridColumn') + ' · ' + scope.label : t('gridFilter'),
            placeholder: scope ? t('gridColumn') : t('gridFilter'), onChange: e => setDraft(e.target.value) }),
          (query.search || draft || scope) && actionButton('x', t('gridClear'), clear, loading),
          control({ type: 'submit', title: t('gridApply'), 'aria-label': t('gridApply'), className: 'dshj-btn dshj-tool',
            disabled: loading, 'data-active': !!query.search }, icon('search'))),
        copy?.request === request && copy.text && h('label', { key: 'copy', className: 'dshj-grid-message' }, t('gridCopyFail'),
          h('textarea', { readOnly: true, value: copy.text, onFocus: e => e.target.select() })),
        loading && h('div', { key: 'pending', role: 'status', className: 'dshj-grid-message' }, t('gridLoading')),
        current?.error && h('div', { key: 'error', className: 'dshj-read-error' },
          failureNotice(t, current.error, () => load({ from: query.from }, { rows })),
          (query.search || query.sortColumn || query.from > 1 || query.columnFrom > 1) &&
            control({ type: 'button', className: 'dshj-btn', onClick: reset }, t('gridReset'))),
      ]
      if (table) {
        const header = (column, index) => {
          const position = table.columnFrom + index
          const label = column || '#' + position
          const sorted = query.sortColumn === position ? query.direction : null
          const direction = !sorted ? 'asc' : sorted === 'asc' ? 'desc' : undefined
          const hint = t(!sorted ? 'gridAsc' : direction ? 'gridDesc' : 'gridUnsort') + ' · ' + label
          const active = scope?.position === position
          const filterHint = t('gridColumn') + ' · ' + label
          return h('th', { key: position, scope: 'col', 'aria-sort': !sorted ? undefined : sorted === 'asc' ? 'ascending' : 'descending' },
            h('div', null,
              control({ type: 'button', className: 'dshj-grid-sort', title: hint, 'aria-label': hint,
                onClick: () => sort(direction && position, direction, label) },
                h('span', null, label, sorted ? sorted === 'asc' ? ' ↑' : ' ↓' : icon('gridOrder', 12)),
                h('small', { title: table.dtypes[index] }, table.dtypes[index])),
              control({ type: 'button', className: 'dshj-btn dshj-tool', title: filterHint, 'aria-label': filterHint,
                'aria-pressed': active, onClick: () => filter(active ? null : { position, label }, draft) }, icon('gridFilter', 13))))
        }
        const nextCol = table.columnFrom + table.columns.length
        const page = (kind, previous, next, start, length, total, back, forward) =>
          h('div', { role: 'group', 'aria-label': t(kind) },
            actionButton('prev', t(previous), back, start <= 1),
            h('span', null, t(kind), ' ', length ? start + '–' + (start + length - 1) : '0', ' / ', total),
            actionButton('next', t(next), forward, !length || start + length > total))
        content.push(
          h('div', { key: 'body', className: 'dshj-grid-wrap', ref: wrap, tabIndex: 0 },
            h('table', { 'aria-label': name },
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('gridIndex')), table.columns.map(header))),
              h('tbody', null, table.rows.map((row, i) =>
                h('tr', { key: i }, h('th', { scope: 'row', title: table.index[i] }, table.index[i]),
                  row.map((value, j) => h('td', { key: j, title: value ?? t('gridNull'), 'data-null': value === null,
                    'data-number': /^(?:u?int|float|decimal)/i.test(table.dtypes[j]) }, value ?? '∅')))))),
            !table.rows.length && h('div', { className: 'dshj-grid-message', role: 'status' }, t('gridEmpty'))),
          h('div', { key: 'foot', className: 'dshj-grid-foot' },
            // A byte cap can shorten any page. Remember its actual start instead of subtracting 20.
            page('gridRows', 'gridPrev', 'gridNext', table.from, table.rows.length, table.total,
              () => load({ from: rows.at(-1) || 1 }, { rows: rows.slice(0, -1) }),
              () => load({ from: table.nextFrom }, { rows: [...rows, table.from] })),
            page('gridCols', 'gridLeft', 'gridRight', table.columnFrom, table.columns.length, table.shape[1],
              () => load({ columnFrom: cols.at(-1) || 1 }, { cols: cols.slice(0, -1) }),
              () => load({ columnFrom: nextCol }, { cols: [...cols, table.columnFrom] }))))
      }
      return h('section', { className: 'dshj-grid', 'aria-label': name, 'aria-busy': loading },
        wide ? panelDialog(t, dialog, { className: 'dshj-grid-modal dshj-grid', title: name, close }, content) : content,
        // A body portal would sit behind a native dialog if the outer Modal fell back.
        recipe && table && h(Recipe, { t, table, name, insert, close: () => setRecipe(false), nativeOnly: !!dialog.node.current }),
        profiling && h(DataProfile, { key: name, t, name, inspect, baseline, pin, filtered: !!query.search,
          nativeOnly: profiling === 'native', close: () => setProfiling(false) }))
    }

    function profileValue(value, digits = 6) {
      if (!Number.isFinite(value)) return value < 0 ? '−∞' : '∞'
      if (Number.isSafeInteger(value)) return String(value)
      const rounded = Number(value.toPrecision(digits))
      return String(Number.isFinite(rounded) ? rounded : value)
    }

    // Reconstruct the equal-width labels without overflowing for opposite float extremes.
    function profileBins({ bins, min, max }) {
      const edge = i => profileValue(i === 0 ? min : i === bins.length ? max :
        min * (1 - i / bins.length) + max * (i / bins.length), 15)
      const edges = Array.from({ length: bins.length + 1 }, (_, i) => edge(i))
      // Adjacent int64 values can round to one JS number even though the kernel
      // computed different bins. Do not present a nonzero count in an empty interval.
      const numbered = bins.length > 1 && new Set(edges).size !== edges.length
      const values = bins.map((count, i) => [bins.length === 1 ? edges[0] : numbered ? '#' + (i + 1)
        : '[' + edges[i] + ', ' + edges[i + 1] + (i === bins.length - 1 ? ']' : ')'), count])
      return { values, numbered }
    }

    function profileColumn(t, column, rows) {
      const { name, position, dtype, missing, unique, unsupported, nonfinite, numeric } = column
      const { values, numbered } = numeric ? profileBins(numeric) : { values: column.top ?? [] }
      const peak = Math.max(1, ...values.map(([, count]) => count))
      const rate = rows && unsupported < rows ? Number((100 * missing / rows).toFixed(2)) + '%' : '—'
      const field = (label, value, flagged) => h('span', { 'data-flag': !!flagged },
        h('small', null, label), h('b', null, value))
      const limits = numeric && 1.5 * (numeric.q3 - numeric.q1)
      const distribution = t(numeric ? 'profileDistribution' : 'profileTop')
      return h('details', { key: position, className: 'dshj-profile-column' },
        h('summary', null,
          h('span', { className: 'dshj-profile-name' }, icon('next', 13),
            h('span', null, h('b', { title: name, dir: 'auto' }, name || '#' + position),
              h('small', { title: dtype }, '#' + position + ' · ' + dtype))),
          field(t('profileMissing'), rate, missing),
          field(t('profileUnique'), unique ?? '—'),
          unsupported ? field(t('profileUnsupported'), unsupported, true)
            : field(t('profileOutliers'), numeric?.outliers ?? '—', numeric?.outliers),
          h('span', { className: 'dshj-profile-spark', 'aria-hidden': true },
            values.map(([value, count], i) => h('i', { key: i, title: (value || t('profileBlank')) + ' · ' + count,
              style: { height: count ? Math.max(6, count * 100 / peak) + '%' : 0 } })))),
        h('div', { className: 'dshj-profile-detail' },
          h('div', { className: 'dshj-profile-stats' },
            unsupported < rows && field(t('profileMissing'), missing + ' / ' + rows, missing),
            nonfinite > 0 && field(t('profileInfinite'), nonfinite, true),
            unsupported > 0 && field(t('profileUnsupported'), unsupported, true),
            numeric && h(React.Fragment, null,
              field(t('profileFinite'), numeric.count), field(t('profileMean'), profileValue(numeric.mean)),
              field(t('profileMin'), profileValue(numeric.min)), field('Q1', profileValue(numeric.q1)),
              field(t('profileMedian'), profileValue(numeric.median)), field('Q3', profileValue(numeric.q3)),
              field(t('profileMax'), profileValue(numeric.max)),
              field(t('profileRange'), profileValue(numeric.q1 - limits) + ' – ' + profileValue(numeric.q3 + limits)))),
          values.length ? h('div', { className: 'dshj-profile-values' },
            h('small', null, distribution), numbered && h('small', null, t('profilePrecision')),
            values.map(([value, count], i) => h('div', { key: i },
              h('span', { title: value, dir: 'auto' }, value || t('profileBlank')),
              h('span', { className: 'dshj-profile-track' }, h('i', { style: { width: count * 100 / peak + '%' } })),
              h('b', null, count)))) : !unsupported && h('small', null, t('profileAbsent'))))
    }

    function profileCorrelations(t, profile, makePicker, compare) {
      const { comparison, columns, correlations } = profile
      const numeric = columns.filter(c => c.numeric)
      if (comparison && !numeric.some(c => c.position === comparison.position)) numeric.unshift(comparison)
      const labels = new Map(numeric.map(c => [c.position, '#' + c.position + (c.name ? ' ' + c.name : '')]))
      const picker = makePicker({
        label: t('profileCompare'), value: comparison?.position ?? 0, change: compare,
        options: [{ value: 0, label: t('profileAll') }, ...numeric.map(c => ({ value: c.position, label: labels.get(c.position) }))],
      })
      // Exact values and paired sample sizes stay legible even without color.
      const score = p => p.r === null ? -1 : Math.abs(p.r)
      const ranked = [...correlations].sort((a, b) => score(b) - score(a))
      return h('div', { className: 'dshj-profile-pairs' },
        numeric.length > 0 && h('div', { className: 'dshj-profile-choice' },
          h('small', null, t('profileCompare')), picker.button, picker.list),
        ranked.length ? ranked.map(({ a, b, r, n }) =>
          h('div', { key: a + ':' + b, className: 'dshj-profile-pair' },
            h('div', null, h('b', { title: labels.get(a) }, labels.get(a)),
              h('b', { title: labels.get(b) }, labels.get(b))),
            h('span', { className: 'dshj-profile-track', 'aria-hidden': true },
              r !== null && h('i', { 'data-negative': r < 0,
                style: { left: Math.min(50, 50 + r * 50) + '%', width: Math.abs(r) * 50 + '%' } })),
            h('div', null, h('b', { title: r === null ? undefined : String(r) },
              r === null ? '—' : (r > 0 ? '+' : '') + r.toFixed(3)), h('small', null, 'n = ' + n))))
          : h('p', null, t('profileFew')),
        h('p', null, t('profilePairHelp')))
    }

    function profileTabs(t, id, value, onChange) {
      const options = ['profileOverview', 'profilePairs'].map(key => ({ value: key, label: t(key) }))
      const { items, panels } = tabSet(id, options, value, { className: 'dshj-profile-body', tabIndex: 0 })
      const props = { value, onChange, label: t('profileTitle'), className: 'dshj-profile-tabs' }
      const local = () => h('div', { className: 'dshj-group', role: 'tablist', 'aria-label': props.label },
        items.map((item, index) => control({
          key: item.id, id: item.id, type: 'button', className: 'dshj-btn', role: 'tab',
          'aria-selected': item.value === value, 'aria-controls': item.panelId, tabIndex: item.value === value ? 0 : -1,
          onClick: () => onChange(item.value),
          onKeyDown: event => {
            const next = { Home: 0, End: 1, ArrowLeft: 1 - index, ArrowRight: 1 - index }[event.key]
            if (event.isComposing || typeof next !== 'number') return
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[next].focus()
            onChange(items[next].value)
          },
        }, item.label)))
      const tabs = optionalUI(ui.SegmentedTabs && h(ui.SegmentedTabs, { ...props, size: 'sm', items }),
        () => optionalUI(ui.SegmentedControl && h(ui.SegmentedControl, { ...props, id, options }), local))
      return { tabs, panels }
    }

    // An explicit, transient inspection of the original DataFrame. Keep the grid mounted
    // so returning from the dialog preserves its filter, page, selection and scroll.
    function DataProfile({ t, name, inspect, filtered, close, nativeOnly, baseline, pin }) {
      const initial = { columnFrom: 1, columnCount: 10, previous: [] }
      const [request, setRequest] = React.useState(initial)
      const [answer, setAnswer] = React.useState(null)
      const [tab, setTab] = React.useState('profileOverview')
      const tabId = React.useId()
      const dialog = useNativeDialog()
      const makePicker = useInlinePicker(request)
      React.useEffect(() => {
        let live = true
        async function read() {
          const { columnFrom, compareColumn } = request
          let columnCount = request.columnCount
          try {
            while (live) {
              const result = await inspect({ mode: 'profile', name, columnFrom, columnCount,
                ...(compareColumn && { compareColumn }) })
              if (!live) return
              if ((result.status === 'limit' || result.status === 'too_large') && columnCount > 1) {
                columnCount = Math.floor(columnCount / 2)
                continue
              }
              if (result.status === 'ok' && result.profile) setAnswer({ request, name, profile: result.profile, columnCount })
              else setAnswer({ request, name, error: result.status === 'too_large' ? t('profileOversize') : inspectionMessage(t, result.status) })
              return
            }
          } catch (cause) {
            if (live) setAnswer({ request, name, error: cause.message })
          }
        }
        read()
        return () => { live = false }
      }, [inspect, request, name])

      const current = answer?.request === request && answer.name === name ? answer : null
      const profile = current?.profile
      const reload = () => setRequest({ ...request })
      function body({ columns, rows, shape, columnFrom }) {
        const { tabs, panels } = profileTabs(t, tabId, tab, setTab)
        const [total, width] = shape
        const next = columnFrom + columns.length
        const { previous } = request
        const sample = rows < total
        const load = patch => setRequest({ ...request, columnCount: current.columnCount, ...patch })
        return h(React.Fragment, null,
          h('div', { className: 'dshj-profile-meta', 'role': 'status' },
            h('span', { 'data-flag': sample }, t(sample ? 'profileSample' : 'profileRows'), ' ',
              rows, sample && ' / ' + total), ' · ', t('gridCols'), ' ', width,
            filtered && h('div', null, t('profileUnfiltered'))),
          h('div', { className: 'dshj-profile-bar' },
            tabs,
            width > columns.length && h('div', { className: 'dshj-group', role: 'group', 'aria-label': t('gridCols') },
              actionButton('prev', t('gridLeft'), () => load({ columnFrom: previous.at(-1) || 1, previous: previous.slice(0, -1) }), !previous.length),
              h('span', null, columnFrom + '–' + (next - 1) + ' / ' + width),
              actionButton('next', t('gridRight'), () => load({ columnFrom: next, previous: [...previous, columnFrom] }), next > width))),
          pin && tab !== 'profilePairs' && h(ProfileComparison, { t, profile, name, baseline, pin }),
          panels(!width || !total ? h('p', null, t(!width ? 'profileNone' : 'profileNoData'))
            : tab === 'profilePairs' ? profileCorrelations(t, profile, makePicker, value => load({ compareColumn: value || undefined }))
              : h(React.Fragment, null, columns.map(column => profileColumn(t, column, rows)),
                h('p', null, t('profileHelp')))))
      }
      return panelDialog(t, dialog, { className: 'dshj-profile', title: t('profileTitle') + ' · ' + name, close, nativeOnly },
        h(React.Fragment, null,
          h('header', { 'aria-busy': !current }, icon('profile', 17), h('strong', null, t('profileTitle')), h('code', { title: name }, name),
            actionButton('refresh', t('profileRefresh'), reload, !current), actionButton('x', t('close'), close)),
          !current ? h('p', { role: 'status' }, t('profileLoading'))
            : profile ? body(profile)
              : h('div', { className: 'dshj-read-error' }, failureNotice(t, current.error, reload),
                (request.columnFrom > 1 || !!request.compareColumn) &&
                  control({ className: 'dshj-btn', type: 'button', onClick: () => setRequest(initial) }, t('profileReset')))))
    }

    // Bind menu gestures in their own component. The hook belongs to the current
    // slot lifetime. A host without it still gets the ordinary chart button.
    function OutputImage({ useContextMenu, target, button, children }) {
      const { getTriggerProps } = useContextMenu()
      return h('button', { ...button, ...getTriggerProps(target) }, children)
    }

    /** One output entry. */
    function Output(props) {
      const output = props.output ?? {}
      const t = props.t
      // A stored image carries a URL (the host serves it with an immutable cache header); the
      // fallback is an inline data URL, which only appears when no store is configured. If the
      // direct image fails to paint, `retryImage` fetches the same bytes through the host channel.
      if (output.type === 'image') {
        const src = output.url ?? output.dataUrl
        // Never use an arbitrary URL from a mirror or session storage in an image or host fetch.
        const stored = typeof src === 'string' && /^api\/jupyterlab\/asset\?name=[a-z0-9]{1,20}\.(?:png|jpg|gif|webp)$/.test(src)
        const inline = typeof src === 'string' && src.length < 3 * 1024 * 1024 && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(src)
        if (!stored && !inline) return h('span', { className: 'dshj-img-error' }, t('chartMissing'))
        const img = h('img', {
          className: 'dshj-img',
          src, alt: props.chartLabel || t('outputLabel'),
          loading: 'lazy',
          onError: event => retryImage(event, t('chartMissing')),
        })
        // The file-actions service requires an absolute URL. Only validated stored
        // assets cross this boundary. Keep inline bytes out of menu and drag state.
        const url = stored && document.baseURI ? new URL(src, document.baseURI).href : undefined
        const name = stored ? src.split('=')[1] : undefined
        if (props.preview && url) return factorySlot(props.renderFactorySlot, 'conversation.images.content', {
          images: [{ preview: { url, name } }], align: 'start', loadImage: async () => url,
        }, img)
        if (!props.charts || props.preview) return img
        const item = { url: src, label: props.chartLabel || t('chart') }
        const button = { type: 'button', className: 'dshj-open-chart', 'aria-label': t('enlargeChart'), title: t('enlargeChart'),
          onClick: () => props.charts.open(item) }
        const target = url && { kind: 'image', value: { url, name } }
        const enlarge = icon('expand', 15)
        return h('figure', { className: 'dshj-plot', key: stored ? src : 'inline' },
          optionalUI(target && props.useContextMenu && h(OutputImage, { useContextMenu: props.useContextMenu, target, button }, img, enlarge),
            () => h('button', button, img, enlarge)),
          chartPin(props.charts, item, t),
          target && factorySlot(props.renderFactorySlot, 'contextMenu.button', { target, size: 'sm', label: t('imageActions') }))
      }
      const long = isLong(output)
      const labels = { long, renderFactorySlot: props.renderFactorySlot, more: t?.('showMore'), less: t?.('showLess') }
      if (output.type === 'html') return h(Collapsible, labels, h(HtmlOutput, { html: output.text, preview: props.preview }))
      if (output.type === 'markdown') return h(Collapsible, labels, h(Markdown, { t, source: props.preview ? previewMarkdown(output.text) : output.text }))
      const className = output.type === 'error' ? 'dshj-pre dshj-error' : output.type === 'stream' && output.name === 'stderr' ? 'dshj-pre dshj-stderr' : 'dshj-pre'
      return h(Collapsible, labels, h('pre', { className }, output.text))
    }

    /** Product of compared line counts above which a diff shows the replacement instead of a table. */
    const DIFF_MAX_CELLS = 400000
    const HOST_DIFF_CHARS = 8192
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

    function runTime(ms) {
      return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'
    }

    function phaseLabel(t, phase) {
      return t(({ preparing: 'runPrep', queued: 'runQueued', executing: 'runActive' })[phase] || 'running')
    }

    function outcomeLabel(t, status) {
      if (status === 'ok') return t('runDone')
      if (status === 'cancelled') return t('runCancelled')
      return t('outcomes').split('|')['ok error timeout interrupted disconnected aborted'.split(' ').indexOf(status)] || status
    }

    // A running clock only repaints itself. Don't turn elapsed seconds into live-region updates.
    function RunClock({ since }) {
      const [now, setNow] = React.useState(Date.now)
      React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])
      return h('span', { 'aria-hidden': 'true' }, Math.max(0, Math.floor((now - since) / 1000)) + ' s')
    }

    function runInfo(t, run) {
      return [Number.isFinite(run.waitMs) && t('runWait') + ' ' + runTime(run.waitMs),
        Number.isFinite(run.durationMs) && t('runDuration') + ' ' + runTime(run.durationMs),
        run.server || t('runUnknown'), run.kernelId && String(run.kernelId).slice(0, 8)].filter(Boolean).join(' · ')
    }

    function runDate(stamp) {
      return Number.isFinite(stamp) ? new Date(stamp).toLocaleString() : ''
    }

    /**
     * Only mount on demand. The parent keys this by page, cell revision and history size.
     * Never substitute the latest run when the user was about to act on an older one.
     */
    function RunHistory({ t, renderFactorySlot, useContextMenu, sessionId, notebookId, cell, index, dirty, locked, references, charts, chartPage, send, openTools, close }) {
      const [data, setData] = React.useState(null)
      const [attempt, setAttempt] = React.useState(0)
      const [selection, setSelection] = React.useState(null)
      const [confirm, setConfirm] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const { id, rev } = cell
      React.useEffect(() => {
        let live = true
        const query = 'history=1&notebookId=' + encodeURIComponent(notebookId) + '&id=' + encodeURIComponent(id)
        callHost(sessionId, undefined, undefined, query).then(result => {
          if (!live) return
          if (result.id !== id || result.notebookId !== notebookId || result.rev !== rev || !Array.isArray(result.history)) {
            setData({ error: t('runMissing') })
          } else setData(result)
        }).catch(error => { if (live) setData({ error: error.message }) })
        return () => { live = false }
      }, [sessionId, notebookId, id, rev, attempt])
      const history = data?.history ?? []
      const run = selection ? history.find(item => item.runId === selection) : history[0]
      const button = (label, onClick, disabled = false, options = {}) => control({
        type: 'button', className: 'dshj-btn', disabled: disabled || saving, onClick, ...options,
      }, ...(Array.isArray(label) ? label : [label]))
      const invoke = async (action, part) => {
        setSaving(true)
        try {
          const accepted = await send({ action, notebookId, id, ifRevision: rev,
            ...(action !== 'clearHistory' && { runId: run.runId }), ...(part && { part }) })
          if (accepted && !part) close()
        } finally { setSaving(false) }
      }
      const quote = part => {
        const picked = references.some(note => note.runId === run.runId && note.part === part)
        const label = t(part === 'source' ? 'runCodeQuote' : REF_LABEL[part])
        return button([icon(picked ? 'check' : 'quote', 13), label], () => invoke('referenceCell', part), picked, {
          'aria-label': label, 'data-quoted': picked,
        })
      }
      const same = run && run.source === cell.source
      const canRestore = run && !same && !dirty && !run.sourceTruncated && cell.kind === 'code'
      const runLabel = (item, position) => Number.isInteger(item.executionCount) ? 'In[' + item.executionCount + ']' : '#' + (history.length - position)
      const label = t('runHistory')
      return h('section', {
        className: 'dshj-history', 'aria-label': label,
        onKeyDown: event => {
          if (event.key !== 'Escape' || event.isComposing) return
          event.stopPropagation()
          if (confirm) setConfirm(null)
          else close()
        },
      },
      h('div', { className: 'dshj-history-head' },
        h('strong', null, label),
        run && !confirm && button(t('runClear'), () => setConfirm('clearHistory'), locked),
        actionButton('x', t('close'), close)),
      !data ? h('span', { role: 'status' }, t('loading'))
        : !run ? failureNotice(t, data.error || t('runMissing'), () => { setData(null); setAttempt(n => n + 1) })
          : h('div', { className: 'dshj-history-list' }, history.map((item, pos) =>
            pill({
              key: item.runId, type: 'button', disabled: saving, className: 'dshj-btn',
              onClick: () => { setSelection(item.runId); setConfirm(null) },
              title: runDate(item.finishedAt) + ' · ' + outcomeLabel(t, item.status),
              'aria-pressed': item.runId === run.runId, 'data-state': item.status,
            }, runLabel(item, pos)))),
      run && h('div', { className: 'dshj-history-info' },
        h('span', { className: 'dshj-run-state', 'data-state': run.status }, stateDot(run.status), outcomeLabel(t, run.status)),
        ' · ', runDate(run.finishedAt), h('br'), runInfo(t, run)),
      run && h('div', { className: 'dshj-history-body', key: run.runId, tabIndex: 0 },
        h('small', null, t('runSource'), run.sourceTruncated ? ' · ' + t('runShortened') : same ? ' · ' + t('runSame') : ''),
        h('pre', { className: 'dshj-pre' }, run.source),
        (run.error || run.outputs.length > 0 || run.outputTruncated) && h('small', null,
          t('runResult'), run.outputTruncated && ' · ' + t('runShortened')),
        run.error && h('pre', { className: 'dshj-pre dshj-error' }, run.error),
        run.outputs.map((output, n) => h(Output, {
          key: n, output, t, renderFactorySlot, useContextMenu, preview: output.type !== 'image', charts,
          chartLabel: [chartPage, '#' + (index + 1), runLabel(run, history.indexOf(run))].join(' · '),
        }))),
      run && dirty && h('span', { className: 'dshj-history-info' }, t('runSave')),
      run && (confirm ? h('div', { className: 'dshj-history-confirm' },
        h('span', null, t(confirm === 'restoreRun' ? 'runCopyHint' : 'runClearHint')),
        button(t('cancel'), () => setConfirm(null)),
        button(t(confirm === 'restoreRun' ? 'runCopy' : 'runClear'), () => invoke(confirm),
          locked || (confirm === 'restoreRun' && !canRestore), { className: 'dshj-btn dshj-btn-primary' }))
        : h('div', { className: 'dshj-history-actions' },
          openTools && button(t('saveExperiment'), () => openTools('experiments', id, run), locked),
          run.source.trim() && quote('source'),
          run.outputs.some(o => o.type !== 'error') && quote('output'),
          (run.error || run.outputs.some(o => o.type === 'error')) && quote('error'),
          canRestore && button(t('runCopy'), () => setConfirm('restoreRun'), locked, { className: 'dshj-btn dshj-restore' }))))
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
      const active = busy || cell.status === 'running'
      const status = cell.runStatus || (cell.status !== 'idle' && cell.status)
      const since = cell.phase === 'executing' ? cell.executingAt : cell.startedAt
      const hasHistory = cell.historyCount > 0
      const other = !!cell.runServer && (cell.runServer !== props.server ||
        (!!cell.runKernelId && cell.runKernelId !== props.kernelId))
      const sourceInfo = !active && cell.runServer && [props.serverLabel, cell.runKernelId?.slice(0, 8)].filter(Boolean).join(' · ')
      const toggleHistory = () => props.toggleHistory(cell.id)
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

      // Send identifiers only. The host owns the executed version and the output budget.
      const quoting = (part) => {
        const source = part === 'source'
        const unsaved = source && draft !== cell.source
        const queued = props.quoted?.includes(part) === true
        const label = t(REF_LABEL[part])
        const hint = unsaved ? t('refSave') : queued ? t('refQueued') + ' · ' + label : label
        return control({
          type: 'button', className: source ? 'dshj-btn dshj-tool' : 'dshj-btn',
          title: hint, 'aria-label': hint, 'data-quoted': queued,
          disabled: unsaved || queued || (source && !cell.source.trim()),
          onClick: () => props.onReference(props.notebookId, cell.id, cell.rev, part),
        }, icon(queued ? 'check' : 'quote', source ? 16 : 13), !source && label)
      }
      const head = h('div', { className: 'dshj-cell-head' },
        props.selectDependency && !isMarkdown && h('span', {
          className: 'dshj-cell-index', 'data-stale': !!props.stale, title: props.stale ? t('depsStale') : undefined,
        }, '#' + (index + 1)),
        isEditing
          ? control({ type: 'button', className: 'dshj-btn dshj-btn-primary', onClick: () => onCommit(cell.id, draft) }, t('done'))
          : null,
        control({ type: 'button', className: 'dshj-btn dshj-btn-primary', title: t('runHint'), disabled: busy || cell.status === 'running', onClick: () => onRun(cell.id, draft) }, icon('play', 13), isMarkdown ? t('render') : t('run')),
        draft !== cell.source || (!active && cell.unexecuted)
          ? tag(t(draft !== cell.source ? 'draftLabel' : 'unexecuted'), 'neutral', 'dshj-origin') : null,
        control({
          type: 'button',
          className: 'dshj-kind',
          title: t('toggleKind'),
          disabled: active,
          'aria-label': isMarkdown ? t('toCode') : t('toMarkdown'),
          onClick: () => onKind(cell.id, isMarkdown ? 'code' : 'markdown'),
        }, isMarkdown ? 'MD' : spec.chip),
        cell.origin === 'agent' ? h('span', { title: t('agentCell') }, tag(t('agent'), 'neutral', 'dshj-origin')) : null,
        changed
          ? control({
            type: 'button',
            className: 'dshj-changed',
            title: t('changedByAgent'),
            'aria-expanded': String(diffOpen === true),
            onClick: () => onToggleDiff(cell.id),
          }, t('changed'))
          : null,
        h('span', { className: 'dshj-count' }, cell.executionCount === null || cell.executionCount === undefined ? (busy ? '…' : '') : `[${cell.executionCount}]`),
        !active && !status && Number.isFinite(cell.durationMs)
          ? h('span', { className: 'dshj-duration' }, runTime(cell.durationMs))
          : null,
        h('span', { className: 'dshj-head-spacer' }),
        quoting('source'),
        actionButton('plus', t('insertBelow'), () => onInsert(cell.id)),
        actionButton('up', t('up'), () => onMove(cell.id, -1), index === 0),
        actionButton('down', t('down'), () => onMove(cell.id, 1), index === count - 1),
        actionButton('clear', t('clearOutputs'), () => onClear(cell.id), active),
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
          }, draft.trim().length === 0 ? t('mdPlaceholder') : h(Markdown, { t, source: draft }))
          : codeView(t, draft, language, {
            className: 'dshj-source', 'data-empty': draft.trim().length === 0,
            title: t('editHint'), onDoubleClick: () => onEdit(cell.id, draft),
          }))

      const outputs = []
      if (cell.error !== null && cell.error !== undefined) outputs.push(h(React.Fragment, { key: 'err' }, failureNotice(t, cell.error)))
      let chartNumber = 0
      for (let i = 0; i < (cell.outputs ?? []).length; i += 1) {
        const output = cell.outputs[i]
        const chartLabel = output.type === 'image' ? [props.chartPage, '#' + (index + 1),
          cell.executionCount != null && 'In[' + cell.executionCount + ']', t('chart') + ' ' + (++chartNumber)].filter(Boolean).join(' · ') : undefined
        outputs.push(h(Output, { key: `o${i}`, output, t, renderFactorySlot: props.renderFactorySlot, useContextMenu: props.useContextMenu,
          charts: props.charts, chartLabel }))
      }

      // What the model replaced, when the user asks to see it. Computed only while open: a closed
      // diff should cost nothing on a cell that is re-rendered by every streamed output.
      const diff = changed && diffOpen === true
        ? h('div', { className: 'dshj-diff', role: 'group', 'aria-label': t('changedByAgent') },
          h('div', { className: 'dshj-diff-head' },
            h('span', null, t('changedByAgent')),
            control({ type: 'button', className: 'dshj-btn', onClick: () => onAcceptDiff(cell.id) }, t('keepChange')),
            control({ type: 'button', className: 'dshj-btn', onClick: () => onRevertDiff(cell.id) }, t('undoChange'))),
          diffView(t, cell.previousSource, cell.source, index))
        : null

      return h('div', {
        ref: host,
        className: 'dshj-cell',
        role: 'listitem',
        'data-related': props.selected ? 'selected' : undefined,
        'data-focused': props.focused || undefined,
        onClickCapture: () => props.focusCell(cell.id, !isMarkdown),
        onFocusCapture: () => props.focusCell(cell.id, !isMarkdown),
        tabIndex: -1,
        'aria-label': `${t('cellLabel')} ${index + 1}`,
        'aria-busy': String(busy === true || cell.status === 'running'),
        'data-editing': String(isEditing),
        'data-status': cell.status,
      },
        head,
        body,
        diff,
        (active || hasHistory || (!isMarkdown && status)) && h('div', {
          className: 'dshj-run',
          title: !active && status ? runInfo(t, { ...cell, server: cell.runServer, kernelId: cell.runKernelId }) : undefined,
        },
          active ? h('span', { className: 'dshj-running', role: 'status', 'data-phase': cell.phase }, stateDot(cell.phase), phaseLabel(t, cell.phase))
            : status && h('span', { className: 'dshj-run-state', 'data-state': status }, stateDot(status), outcomeLabel(t, status)),
          active && Number.isFinite(since) && h(RunClock, { key: since, since }),
          active && cell.phase === 'queued' && cell.canCancel && control({
            type: 'button', className: 'dshj-btn', disabled: busy,
            onClick: () => props.onCancelQueued(props.notebookId, cell.id, cell.rev),
          }, t('cancelQueued')),
          !active && status && Number.isFinite(cell.durationMs) && h('span', null, runTime(cell.durationMs)),
          cell.waitMs >= 100 && (!active || cell.phase === 'executing') && h('span', null, t('runWait'), ' ', runTime(cell.waitMs)),
          sourceInfo && h('span', { className: 'dshj-run-from', 'data-other': other, title: cell.runServer },
            other ? t('runFrom') + ' ' + sourceInfo + ' · ' + t('runHere') + ' ' + props.currentLabel : sourceInfo),
          hasHistory && control({ type: 'button', className: 'dshj-btn', title: t('runHistory'),
            'aria-label': t('runHistory'), 'aria-expanded': !!props.historyOpen, onClick: toggleHistory,
          }, icon('history', 14), t('runHistoryShort'), cell.historyCount)),
        hasHistory && props.historyOpen && h(RunHistory, {
          key: JSON.stringify([props.sessionId, props.notebookId, cell.id, cell.rev, cell.historyCount]),
          t, renderFactorySlot: props.renderFactorySlot, useContextMenu: props.useContextMenu,
          sessionId: props.sessionId, notebookId: props.notebookId, cell, index,
          dirty: draft !== cell.source, locked: active || props.historyLocked, references: props.historyReferences,
          charts: props.charts, chartPage: props.chartPage, send: props.historyCommand, openTools: props.openTools, close: () => props.toggleHistory(cell.id, true),
        }),
        outputs.length > 0
          ? h('div', { className: 'dshj-out', role: 'group', 'aria-label': t('outputLabel') }, icon('result'), outputs,
            !busy && cell.status !== 'running' && h('div', { className: 'dshj-ref-actions' },
              props.openTable && draft === cell.source && !cell.unexecuted && cell.runStatus === 'ok' &&
                cell.runServer === props.server && cell.runKernelId && cell.runKernelId === props.kernelId &&
                /^[_\p{ID_Start}]\p{ID_Continue}{0,127}$/u.test(cell.source.trim()) &&
                cell.outputs.some(o => o.type === 'html' && /<table\b/i.test(o.text)) &&
                control({ type: 'button', className: 'dshj-btn', onClick: () => props.openTable(cell.source.trim()) },
                  icon('dataframe', 14), t('varsTable'), ' · ', cell.source.trim()),
              props.openTools && language === 'python' && (cell.error || cell.outputs.some(o => o.type === 'error')) &&
                toolButton(t('diagnose'), () => props.openTools('recovery', cell.id)),
              cell.outputs?.some(o => o.type !== 'error') && quoting('output'),
              (cell.error || cell.outputs?.some(o => o.type === 'error')) && quoting('error')))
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
          return old !== undefined && old.rev === cell.rev && old.historyCount === cell.historyCount &&
            old.status !== 'running' && cell.status !== 'running' ? old : cell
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
        // Eviction under the page budget can also shorten another cell's run history.
        if (event.historyCounts) {
          for (const [i, item] of cells.entries()) {
            const count = event.historyCounts[item.id]
            if (i !== index && Number.isInteger(count)) next[i] = { ...item, historyCount: count }
          }
        }
        const batch = event.batchId && current.batch?.id === event.batchId
          ? { ...current.batch, index: event.batchIndex } : current.batch
        return { ...current, revision: event.revision ?? current.revision, cells: next, batch }
      }
      if (event.type === 'replace') {
        // An import rewrites the whole list. One frame instead of a burst of inserts: the client
        // cannot apply half of it, so it cannot show a notebook that never existed.
        if (!Array.isArray(event.cells)) return current
        return { ...current, revision: event.revision ?? current.revision, cells: event.cells }
      }
      if (event.type === 'runall') {
        // Changes no cell, so it carries no revision bump — only the stop button's meaning.
        return { ...current, runningAll: event.running === true, batch: event.batch }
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
      next[index] = { ...cells[index], status: 'running', phase: 'preparing', startedAt: Date.now(), executionCount: null }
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
          bases: parsed.bases && typeof parsed.bases === 'object' ? parsed.bases : {},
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
          return control({
            nativeTitle: true, key: item.value, type: 'button', title: item.title || item.label, value: item.value, 'aria-current': current,
            onClick: () => {
              setOpen(null)
              trigger.current?.focus()
              if (!current) return change(item.value)
            },
          }, glyph && icon(glyph, 14), h('span', null, item.label), current ? icon('check', 15) : null)
        }
        return {
          button: control({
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

    function hasLocalToken(form) {
      return form.authMode === 'token' && form.local?.authMode === 'token' && form.url === form.local.url
    }

    function cookieGuide(t, form) {
      let href
      try {
        const url = new URL(form.url)
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
          href = url.origin + url.pathname
        }
      } catch { /* Incomplete address while typing. */ }
      const only = form.authMode === 'cookie'
      return h('details', { className: 'dshj-cookie-guide', key: String(only), open: only },
        h('summary', null, t('cookieGuide')),
        h('ol', null,
          h('li', null, href
            ? h('span', null, h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, t('cookieOpen')), ' ', t('cookieLogin'))
            : t('cookieAddress')),
          h('li', null, t('cookieNetwork')),
          h('li', null, t('cookieRequest')),
          h('li', null, t('cookieCopy'))),
        h('div', null, t('cookiePrivacy')))
    }

    function connectionForm(picker, t, form, setForm, { busy, editing, canSubmit, save, cancel, nameInput, authId }) {
      const cookieLabel = t(form.authMode === 'cookie' ? 'cookieLabel' : 'proxyCookie')
      const credentialLabel = t(AUTH_MODES.get(form.authMode))
      const placeholder = editing ? 'keepCurrent' : hasLocalToken(form) ? 'useLocalToken'
        : form.authMode === 'password' ? 'passwordPlaceholder' : 'tokenPlaceholder'
      const onFormField = (name, value) => setForm(current => {
        // Editing a discovered address turns it into an ordinary manual connection.
        if (name === 'url' && current.local && value !== current.url) {
          const name = current.name === current.local.suggestedName ? '' : current.name
          return { ...EMPTY_CONNECTION, name, url: value, authMode: current.authMode }
        }
        if (name === 'authMode') return { ...current, authMode: value, credential: '', check: null }
        return { ...current, [name]: value, check: null }
      })
      const checking = form.check === 'checkingCookie'
      const checkCookie = async () => {
        const pending = { ...form, check: 'checkingCookie' }
        setForm(pending)
        let check = 'cookieFailed'
        try {
          const result = await postTask({ action: 'checkCookie', url: form.url.trim(), cookie: form.cookie.trim() }, t)
          if (result.check === 'passed') check = 'cookiePassed'
          if (result.check === 'format') check = 'cookieFormat'
          if (result.check === 'auth') check = 'cookieAuth'
        } catch { /* Never display an upstream error containing credentials. */ }
        // An edit or server switch invalidates even a successful in-flight check.
        setForm(current => current === pending ? { ...current, check } : current)
      }
      const modes = {
        label: t('authModeLabel'), value: form.authMode, disabled: !!editing || busy, className: 'dshj-input dshj-auth-picker',
        options: Array.from(AUTH_MODES, ([value, label]) => ({ value, label: t(label) })),
        change: mode => onFormField('authMode', mode),
      }
      const auth = picker(modes)
      const { panels } = tabSet(authId, modes.options, modes.value, { className: 'dshj-auth-fields' })
      const selector = (...controls) => h('div', { className: 'dshj-field' },
        h('span', { className: 'dshj-field-label' }, modes.label), ...controls)
      const fields = h(React.Fragment, null,
        form.authMode === 'cookie'
          ? null
          : h('label', { className: 'dshj-field' },
            h('span', { className: 'dshj-field-label' },
              credentialLabel),
            textInput({
              type: 'password',
              className: 'dshj-input',
              value: form.credential,
              placeholder: t(placeholder),
              'aria-label': credentialLabel,
              autoComplete: 'off',
              onChange: (event) => onFormField('credential', event.target.value),
            })),
        cookieGuide(t, form),
        h('label', { className: 'dshj-field' },
          h('span', { className: 'dshj-field-label' }, cookieLabel),
          h('textarea', {
            className: 'dshj-input dshj-cookie',
            value: form.cookie,
            rows: 2,
            spellCheck: false,
            autoComplete: 'off',
            placeholder: !editing ? t('proxyCookiePlaceholder') : t('keepCurrent'),
            'aria-label': cookieLabel,
            onChange: (event) => onFormField('cookie', event.target.value),
          })),
        form.cookie.trim() && h('div', { className: 'dshj-cookie-check' },
          control({
            type: 'button', className: 'dshj-btn', disabled: busy || checking || !form.url.trim(),
            onClick: checkCookie,
          }, t(checking ? 'checkingCookie' : 'checkCookie')),
          h('span', { role: 'status', className: form.check && !checking && form.check !== 'cookiePassed' ? 'dshj-err' : '' },
            form.check && !checking ? t(form.check) : '')))
      return h('form', {
        className: 'dshj-conn-form',
        'aria-label': t('connectionsTitle'),
        onSubmit: save,
      },
        h('label', { className: 'dshj-field' },
          h('span', { className: 'dshj-field-label' }, t('serverName')),
          textInput({
            ref: nameInput,
            type: 'text',
            className: 'dshj-input',
            value: form.name,
            placeholder: t('serverNamePlaceholder'),
            'aria-label': t('serverName'),
            autoComplete: 'off',
            onChange: (event) => onFormField('name', event.target.value),
          })),
        h('label', { className: 'dshj-field' },
          h('span', { className: 'dshj-field-label' }, t('serverUrl')),
          textInput({
            type: 'url',
            className: 'dshj-input',
            value: form.url,
            // Editing keeps the identity: another address is another server (remove and add).
            disabled: editing,
            placeholder: t('urlPlaceholder'),
            'aria-label': t('serverUrl'),
            onChange: (event) => onFormField('url', event.target.value),
          })),
        optionalUI(ui.SegmentedControl && h(React.Fragment, null,
          selector(h(ui.SegmentedControl, {
            id: authId, label: modes.label, value: modes.value, options: modes.options,
            disabled: modes.disabled, onChange: modes.change, className: 'dshj-auth-tabs',
          })), panels(fields)),
        () => h(React.Fragment, null, selector(auth.button, auth.list), fields)),
        h('div', { className: 'dshj-conn-actions' },
          control({
            type: 'submit',
            className: 'dshj-btn dshj-btn-primary',
            disabled: !canSubmit,
          }, t(editing ? 'save' : form.local ? 'verifyAdd' : 'connect')),
          control({
            type: 'button',
            className: 'dshj-btn',
            disabled: busy,
            onClick: cancel,
          }, t('cancel'))))
    }

    function ServerEditor({ t, target, close, heading }) {
      const [servers, setServers] = React.useState(target.servers)
      const [editing, setEditing] = React.useState(null)
      const [form, setForm] = React.useState(EMPTY_CONNECTION)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [removing, setRemoving] = React.useState(null)
      const [scan, setScan] = React.useState(0)
      const [discovery, setDiscovery] = React.useState(null)
      const nameInput = React.useRef(null)
      const authId = React.useId()
      React.useEffect(() => {
        if (form.local) nameInput.current?.select()
      }, [form.local])
      const picker = useInlinePicker(editing || form.local)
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
      // Keep local discovery separate from the saved list. A late response can only
      // update suggestions, never the form, the selected server or the notebook.
      React.useEffect(() => {
        let active = true
        fetch(TASK_ROUTE + '?discover=1', { cache: 'no-store' })
          .then(response => response.json())
          .then(data => {
            if (active) setDiscovery(Array.isArray(data.candidates) ? data : { failed: true })
          })
          .catch(() => { if (active) setDiscovery({ failed: true }) })
        return () => { active = false }
      }, [scan])
      const candidates = discovery?.candidates ?? []
      const stale = form.local && discovery && !candidates.some(item => item.id === form.local.id && !item.added)
      const chooseLocal = local => {
        setError('')
        setRemoving(null)
        const suggestedName = t('localName') + ' · ' + local.port
        const customName = form.name && form.name !== form.local?.suggestedName
        setForm({
          ...EMPTY_CONNECTION, local: { ...local, suggestedName }, url: local.url,
          authMode: local.authMode, name: customName ? form.name : suggestedName,
        })
      }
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
          close(result.server, true)
        } catch (cause) {
          setError(cause.message)
          setBusy(false)
        }
      }
      // Blank credentials are valid for stored connections or a verified local token.
      const canSubmit = !busy && form.check !== 'checkingCookie' && !!form.url.trim() && !stale && (!form.local || !!discovery)
        && (!!editing || hasLocalToken(form) || !!(form.authMode === 'cookie' ? form.cookie : form.credential).trim())
      const save = event => {
        event.preventDefault()
        if (!canSubmit) return
        const command = { action: 'connectServer', url: form.url.trim() }
        const name = form.name.trim()
        const cookie = form.cookie.trim()
        if (name) command.name = name
        if (cookie) command.cookie = cookie
        // Blank keeps the stored secret. Cookie-only mode ignores any previously typed credential.
        if (form.local) command.localId = form.local.id
        if (hasLocalToken(form) && !form.credential.trim()) command.useLocalToken = true
        else if (form.credential && form.authMode !== 'cookie') command[form.authMode] = form.credential
        return submit(command)
      }
      const leave = () => close(target.server ?? '')
      return h('section', { className: 'dshj-connections', role: 'region', 'aria-label': t('connectionsTitle') },
        h('header', { className: 'dshj-task-header' }, heading,
          control({ type: 'button', className: 'dshj-btn', title: t('close'), disabled: busy, onClick: leave }, t('close'))),
        h('div', { className: 'dshj-connections-grid' },
          h('div', { className: 'dshj-connection-card' },
            h('h2', null, t('connectionsTitle'), h('span', null, servers.length)),
            servers.length === 0 ? h('p', { className: 'dshj-conn-empty' }, t('noServers'))
              : h('div', { className: 'dshj-conn-list' }, servers.map(server => {
                const label = serverOptionLabel(server)
                const confirm = removing === server.key
                const forget = () => submit({ action: 'forgetServer', server: server.key, confirm: true })
                return h('div', { key: server.key, className: 'dshj-server-row', 'data-editing': editing?.key === server.key },
                  h('span', { className: 'dshj-task-glyph', 'data-kind': 'server' }, icon('server', 18)),
                  h('div', { className: 'dshj-server-id' },
                    h('span', { className: 'dshj-server-name', title: label }, label),
                    h('span', { className: 'dshj-server-url', title: server.key }, server.url ?? server.key)),
                  h('div', { className: 'dshj-task-actions' },
                    tag(t(AUTH_MODES.get(server.authMode) ?? 'authNone'), 'neutral', 'dshj-auth-chip'),
                    control({ type: 'button', className: 'dshj-btn', disabled: busy,
                      title: t(confirm ? 'cancel' : 'editServerHint'),
                      'aria-label': t(confirm ? 'cancel' : 'editServer') + ': ' + label,
                      onClick: () => confirm ? setRemoving(null) : edit(server),
                    }, t(confirm ? 'cancel' : 'editServer')),
                    control({ type: 'button', className: 'dshj-btn dshj-task-danger', disabled: busy,
                      title: t('forgetServerHint'), 'aria-label': t(confirm ? 'confirmForget' : 'forgetServer') + ': ' + label,
                      onClick: confirm ? forget : () => setRemoving(server.key),
                    }, t(confirm ? 'confirmForget' : 'forgetServer'))),
                  confirm && confirmation(t, t('confirmForget') + ' · ' + label, t('forgetServerHint'),
                    () => setRemoving(null), forget, busy, null))
              }))),
          h('div', { className: 'dshj-connection-card' },
            h('h2', null, editing ? t('editing') + ' · ' + serverOptionLabel(editing) : t('addServer')),
            !editing && h('div', { className: 'dshj-local', title: t('localHint') },
              h('div', { className: 'dshj-row' },
                h('span', { role: 'status' }, t(!discovery ? 'checkingLocal' : discovery.failed ? 'localFailed'
                  : candidates.length ? 'localServers' : 'noLocal')),
                control({ type: 'button', disabled: busy || !discovery,
                  onClick: () => { setDiscovery(null); setScan(value => value + 1) },
                }, icon('restart', 13), t('checkLocal'))),
              candidates.length > 0 && h('div', { className: 'dshj-local-list' }, candidates.map(item => {
                const selected = item.id === form.local?.id && !item.added
                const label = t(item.added ? 'serverAdded' : selected ? 'serverChosen' : 'useServer')
                return control({
                  type: 'button', key: item.id, className: 'dshj-local-choice', disabled: busy || item.added || selected,
                  'aria-pressed': selected, title: item.url, onClick: () => chooseLocal(item),
                }, icon(selected ? 'check' : 'server', 15),
                h('span', { className: 'dshj-local-url' }, item.url),
                h('span', { className: 'dshj-local-auth' }, t(item.authMode === 'token' ? 'localToken' : 'localCredentials')),
                h('span', null, label))
              })),
              stale && h('span', { role: 'alert' }, t('localChanged'))),
            connectionForm(picker, t, form, setForm, {
              nameInput, authId, busy, editing: !!editing, canSubmit, save, cancel: editing || form.local ? () => edit(null) : leave,
            }),
            error && failureNotice(t, error))))
    }

    /** Server descriptors carry a canonical URL and a host label. */
    function serverOptionLabel(server) {
      if (server.name) return server.name
      const host = new URL(server.url).hostname
      return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? 'localhost' : server.label
    }

    const REF_LABEL = { experiment: 'experiments', source: 'refSource', output: 'refOutput', error: 'refError' }

    function noteLabel(t, note) {
      if (note.type === 'restore') return t('sourcesChanged')
      if (note.type === 'reference') {
        if (note.part === 'experiment') return [note.page, t('experiments'), runDate(note.finishedAt)].join(' · ')
        return [note.page, '#' + (note.index + 1), t(REF_LABEL[note.part]),
          Number.isInteger(note.count) && 'In[' + note.count + ']', note.runId && runDate(note.finishedAt)].filter(Boolean).join(' · ')
      }
      const types = 'edit run-start run-end markdown add delete clear clear-all reset import renameNotebook closeNotebook deleteNotebook switchNotebook newNotebook connectServer bindServer forgetServer kernel'.split(' ')
      const action = t('actions').split('|')[types.indexOf(note.type)]
      const cancelled = note.type === 'run-end' && note.status === 'cancelled'
      if (!action && !cancelled) return note.summary
      const status = note.status === 'running' ? t('running') : note.status && outcomeLabel(t, note.status)
      return [note.page, Number.isInteger(note.index) && note.index >= 0 && '#' + (note.index + 1),
        !cancelled && action, status, Number.isInteger(note.count) && 'In[' + note.count + ']'].filter(Boolean).join(' · ')
    }

    // The picker is a snapshot. The host checks the path and both bindings again on confirmation.
    function kernelSelector({ t, panel, kernel, pages, locked, select, refresh, close, confirm }) {
      const pending = panel.pending
      const detach = pending?.action === 'detachKernel'
      const button = (text, onClick, primary = false) => control({
        type: 'button', className: 'dshj-btn' + (primary ? ' dshj-btn-primary' : ''),
        onClick, disabled: primary && locked,
      }, text)
      return h('section', {
        className: 'dshj-notes dshj-attach', 'aria-label': t('chooseKernel'),
        onKeyDown: event => {
          if (!event.isComposing && event.key === 'Escape') {
            event.stopPropagation()
            close()
          }
        },
      },
      h('div', { className: 'dshj-notes-head' },
        h('span', null, t('chooseKernel')),
        !pending && button(t('taskRefresh'), refresh),
        actionButton('x', t('close'), close)),
      h('p', null, t(detach ? 'kernelDetachHelp' : 'kernelHelp')),
      locked && h('p', { role: 'status' }, t('kernelWait')),
      pending ? h('div', null,
        h('strong', null, pending.path || kernel?.path || kernel?.name, ' · ', pending.kernelId.slice(0, 8)),
        h('p', null, t('kernelScope'), ' · ', pages.join(', ')),
        h('div', { className: 'dshj-group' },
          button(t(detach ? 'kernelDetach' : 'kernelAttach'), () => confirm(pending), true),
          button(t('cancel'), () => select(null))))
        : h('div', null,
          kernel?.shared && h('div', { className: 'dshj-notes-head' },
            h('span', null, kernel.path || kernel.name, ' · ', kernel.id.slice(0, 8)),
            button(t('kernelDetach'), () => select({ action: 'detachKernel', kernelId: kernel.id }))),
          panel.error ? failureNotice(t, panel.error)
            : !panel.items ? h('p', { role: 'status' }, t('kernelLoading'))
              : panel.items.length === 0 ? h('p', { role: 'status' }, t('kernelEmpty'))
                : h('div', { className: 'dshj-pages' }, panel.items.map(({ id, path, name, state }) => {
                  const current = kernel?.id === id && !!kernel.shared
                  return control({
                    key: JSON.stringify([path, id]), type: 'button', 'aria-current': current,
                    disabled: current || locked || state !== 'idle',
                    onClick: () => select({ action: 'attachKernel', kernelId: id, path }),
                  }, fileIcon('notebook', path, 14),
                  h('span', null, path, h('em', null, name, ' · ', id.slice(0, 8))),
                  current ? t('kernelActive') : state === 'idle' ? icon('down', 14) : t('taskSharedBusy'))
                }))))
    }

    // Inspection never adopts a view or writes a note. Only a successful response for the
    // exact visible binding can display values. Keeping it local also drops samples on close.
    function inspectionMessage(t, status) {
      return t(({ busy: 'varsBusy', not_started: 'varsIdle', unsupported: 'varsLanguage',
        changed: 'varsChanged', not_found: 'varsGone', not_dataframe: 'varsNotTable',
        too_large: 'varsLarge', limit: 'varsLimit', timeout: 'varsTimeout',
        disconnected: 'kernelGone' })[status] || 'varsFailed')
    }

    function VariableDetail({ t, item, limited }) {
      const rows = item.preview
      // Samples are strings. Preserve row order and duplicate dictionary keys
      // (two truncated representations can be identical).
      const tree = ui.JsonTree && rows?.length && ['dict', 'list', 'tuple', 'set', 'frozenset'].includes(item.type)
        ? h(ui.JsonTree, {
          data: item.type === 'dict' ? rows : rows.map(row => row[0]), label: t('varsSample'), expandTopLevel: true,
          labels: { copyValue: t('copyValue'), copyJson: t('copyCompact'), copyPath: t('copyPath'),
            copyPrettyJson: t('copyPretty'), copyCompactJson: t('copyCompact'), copied: t('taskCopied'),
            copyFailed: t('copyFailed'), collapseNode: t('showLess'), expandNode: t('showMore'), copyButtonTitle: action => action },
        }) : null
      return h('div', { className: 'dshj-var-preview' },
        h('p', null, [item.type, item.dtype, item.shape?.join(' × '), limited && t('varsLimited')].filter(Boolean).join(' · ')),
        rows?.length
          ? optionalUI(tree, () => h('table', { 'aria-label': t('varsSample') },
            h('tbody', null, rows.map((row, i) => h('tr', { key: i }, row.map((value, j) =>
              h('td', { key: j }, value)))))))
          : h('p', null, t('varsNoValue')))
    }

    function VariableBrowser({ t, sessionId, notebookId, server, kernelId, initialTable, insert, baseline, pin }) {
      const [entry, setEntry] = React.useState(initialTable ? { name: initialTable, type: 'DataFrame' } : null)
      const [text, setText] = React.useState('')
      const [query, setQuery] = React.useState({ search: '', from: 1, previous: [] })
      const [page, setPage] = React.useState(null)
      const [refresh, setRefresh] = React.useState(0)
      const inspect = React.useCallback(async params => {
        const result = await callHost(sessionId, { ...params, action: 'inspectVariables', notebookId, server, kernelId })
        if (!result?.status) throw new Error(t('restartHost'))
        if (result.status === 'ok' && (result.server !== server || result.kernelId !== kernelId)) return { status: 'changed' }
        return result
      }, [sessionId, notebookId, server, kernelId, t])
      const table = entry?.type === 'DataFrame'
      const reload = () => setRefresh(n => n + 1)
      const back = () => setEntry(null)
      React.useEffect(() => {
        if (table) return
        let live = true
        const params = entry ? { mode: 'detail', name: entry.name }
          : { mode: 'list', from: query.from, count: 40, search: query.search }
        inspect(params).then(result => {
          if (live) setPage({ result, query, entry, refresh })
        }).catch(error => {
          if (live) setPage({ result: { error: error.message }, query, entry, refresh })
        })
        return () => { live = false }
      }, [inspect, query, entry, refresh])
      if (table) return h(DataGrid, { t, name: entry.name, inspect, onBack: back, insert, baseline, pin })
      const result = page?.query === query && page.entry === entry && page.refresh === refresh ? page.result : null
      const list = result?.variables ?? []
      const search = value => setQuery({ search: value.trim(), from: 1, previous: [] })
      const go = forward => setQuery(current => ({
        search: current.search,
        from: forward ? result.nextFrom : current.previous.at(-1),
        previous: forward ? [...current.previous, current.from] : current.previous.slice(0, -1),
      }))
      const head = h('div', { className: 'dshj-var-head' },
        entry && actionButton('prev', t('varsBack'), back),
        entry ? h('strong', { title: entry.name }, entry.name)
          : h('label', null, icon('search', 14),
            textInput({ type: 'search', value: text, maxLength: 128, placeholder: t('varsSearch'),
              'aria-label': t('varsSearch'), spellCheck: false,
              onChange: event => {
                const value = event.target.value
                setText(value)
                if (!value && query.search) search('')
              },
              onKeyDown: event => {
                if (event.key === 'Enter' && !event.isComposing && !event.nativeEvent?.isComposing) {
                  event.preventDefault()
                  search(text)
                }
              } }),
            actionButton('next', t('varsApply'), () => search(text))),
        actionButton('refresh', t('varsRefresh'), reload, !result))
      const message = text => h('div', { className: 'dshj-var-message', role: 'status' }, text)
      const content = !result ? message(t('varsWait'))
        : result.status !== 'ok' ? failureNotice(t, result.error || inspectionMessage(t, result.status), reload, 'status')
          : !list.length ? message(t(result.truncated ? 'varsLimit' : entry ? 'varsGone' : query.search ? 'varsMiss' : 'varsNone'))
            : entry ? h(VariableDetail, { t, item: list[0], limited: result.truncated })
              : h('div', { className: 'dshj-vars', 'aria-label': t('varsList'), role: 'group' },
                h('header', null, h('span', null, t('varsName')), h('span', null, t('varsType')), h('span', null, t('varsSize'))),
                list.map(item => {
                  const frame = item.type === 'DataFrame'
                  const shape = item.shape?.join(' × ') || '—'
                  const label = t(frame ? 'varsTable' : 'varsView') + ' · ' + item.name
                  return control({ nativeTitle: true, key: item.name, type: 'button', 'aria-label': label, title: label,
                    'data-frame': frame, onClick: () => setEntry(item) },
                    h('code', { title: item.name }, item.name), h('span', { title: item.type }, item.type),
                    h('span', { title: shape }, shape), icon(frame ? 'dataframe' : 'next', 14))
                }))
      return h(React.Fragment, null, head, content,
        !entry && result?.status === 'ok' && h('div', { className: 'dshj-var-foot' },
          h('span', null, (list.length ? query.from + '–' + (query.from + list.length - 1) + ' / ' : '') + result.total,
            result.truncated && ' · ' + t('varsLimited')),
          actionButton('prev', t('varsPrev'), () => go(false), !query.previous.length),
          actionButton('next', t('varsNext'), () => go(true), !result.nextFrom)))
    }

    /** The lower pane shares the sidebar with the terminal. Resizing never changes the notebook. */
    function InspectionPane({ t, title, close, children }) {
      const [height, setHeight] = React.useState(43)
      const resize = n => setHeight(Math.min(70, Math.max(25, Math.round(n))))
      return h('section', {
        className: 'dshj-inspector', 'aria-label': title, style: { flexBasis: height + '%' },
        onKeyDown: event => {
          if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented &&
              !event.target.closest?.('dialog,[role="dialog"],input,textarea')) {
            event.stopPropagation()
            close()
          }
        },
      }, h('div', {
        className: 'dshj-split', role: 'separator', 'aria-orientation': 'horizontal', tabIndex: 0,
        'aria-label': t('inspectHeight'), 'aria-valuemin': 25, 'aria-valuemax': 70, 'aria-valuenow': height,
        onPointerDown: event => event.currentTarget.setPointerCapture(event.pointerId),
        onPointerMove: event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const pane = event.currentTarget.parentElement
          resize(100 * (pane.getBoundingClientRect().bottom - event.clientY) / pane.parentElement.clientHeight)
        },
        onKeyDown: event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          resize(height + (event.key === 'ArrowUp' ? 5 : -5))
        },
      }), children)
    }

    /** Keep the reviewed selection separate from edits that arrive while the dialog is open. */

    function toolButton(label, onClick, disabled, primary = false, props = {}) {
      return control({ type: 'button', className: 'dshj-btn' + (primary ? ' dshj-btn-primary' : ''),
        disabled: !!disabled, onClick, ...props }, label)
    }

    function field(label, value, change, placeholder = '', maxLength = 80, disabled = false) {
      return h('label', { className: 'dshj-field' }, label,
        textInput({ value, placeholder, maxLength, disabled, 'aria-label': label, onChange: event => change(event.target.value) }))
    }

    function choice(label, value, change, options) {
      return h('label', { className: 'dshj-field' }, label,
        h('select', { value, onChange: event => change(event.target.value) },
          options.map(([key, text]) => h('option', { key, value: key }, text))))
    }

    function toolRow(...children) { return h('div', { className: 'dshj-tool-row' }, ...children) }
    function hint(...children) { return h('div', { className: 'dshj-tool-hint' }, ...children) }

    function matrix(headers, rows) {
      return h('div', { className: 'dshj-matrix', tabIndex: 0 }, h('table', null,
        h('thead', null, h('tr', null, headers.map((title, i) => h('th', { key: i, scope: 'col' }, title)))),
        h('tbody', null, rows.map((row, i) => h('tr', { key: i },
          row.map((value, j) => h(j ? 'td' : 'th', { key: j, scope: j ? undefined : 'row' }, value ?? '—')))))))
    }

    // Use a set so a diamond of dependencies neither repeats work nor reverses notebook order.
    function recoveryPlan(cells, id) {
      const nodes = analyzeDependencies(cells)
      const wanted = new Set([cells.findIndex(cell => cell.id === id)])
      const inputs = new Set()
      for (const i of wanted) {
        for (const edge of nodes[i]?.upstream ?? []) {
          wanted.add(edge.index)
          for (const name of edge.names) inputs.add(name)
        }
      }
      const rows = nodes.filter(node => node && wanted.has(node.index))
      const names = [...new Set([...inputs, ...rows.flatMap(node => node.reads)])]
        .filter(name => /^[_\p{ID_Start}]\p{ID_Continue}{0,127}$/u.test(name))
      return { rows, names, uncertain: names.length > 100 || rows.some(row => row.uncertain) }
    }

    function useProbe(view, mode, names, refresh) {
      const [answer, setAnswer] = React.useState(null)
      const { sessionId, notebookId, server, kernel } = view
      const key = JSON.stringify([sessionId, notebookId, server, kernel?.id, mode, names, refresh, mode === 'bindings' && view.revision])
      React.useEffect(() => {
        if (!kernel?.id) return
        let live = true
        callHost(sessionId, { action: 'inspectVariables', notebookId, server, kernelId: kernel.id, mode, names })
          .then(data => { if (live) setAnswer({ key, data }) })
          .catch(error => { if (live) setAnswer({ key, data: { error: error.message } }) })
        return () => { live = false }
      }, [key])
      return !kernel?.id ? { status: 'not_started' } : answer?.key === key ? answer.data : null
    }

    function Recovery({ t, view, target, showPlan, send, close, locked, dirty }) {
      const cell = view.cells.find(c => c.id === target)
      const [refresh, setRefresh] = React.useState(0)
      const { rows, names, uncertain } = React.useMemo(() => recoveryPlan(view.cells, target), [target, view.revision])
      const data = useProbe(view, 'bindings', names.slice(0, 100), refresh)
      if (!cell || !rows.length) return hint(t('planStale'))
      const error = (cell.error || cell.outputs.find(o => o.type === 'error')?.text || '').replace(/\x1b\[[0-9;]*m/g, '')
      const missing = data?.status === 'ok' && !data.truncated
        ? names.slice(0, 100).filter(name => !data.variables.some(item => item.name === name)) : []
      const variables = (data?.variables ?? []).map(v => [v.name, v.type, v.shape?.join(' × '), v.columns?.join(', ')])
      const key = error.match(/KeyError:\s*['"]([^'"]+)['"]/)?.[1]
      const similar = key && data?.variables?.flatMap(v => (v.columns ?? []).filter(column =>
        column.toLowerCase().includes(key.toLowerCase()) || key.toLowerCase().includes(column.toLowerCase())))
      const reason = ['NameError', 'KeyError', 'ModuleNotFoundError', 'FileNotFoundError', 'TypeError', 'ValueError', 'IndexError']
        .find(type => error.includes(type + ':'))
      const details = rows.map(({ index, stale }) => {
        const c = view.cells[index]
        const flags = [
          stale && t('depsStale'),
          c.runKernelId && (c.runKernelId !== view.kernel?.id || c.runServer !== view.server) && t('otherKernel'),
          /\b(?:open|to_\w+|write\w*|save\w*|fit|train|remove|unlink|system|run)\s*\(|^\s*[!%]/m.test(c.source) && t('checkEffects'),
          Number.isFinite(c.durationMs) && runTime(c.durationMs),
        ].filter(Boolean)
        return ['#' + (index + 1), c.source.trim().split('\n')[0].slice(0, 130), flags.join(' · ')]
      })
      const diagnosis = [reason && t('fix' + reason), similar?.length && similar.join(', '),
        missing.length && t('missingVars') + ' ' + missing.join(', '), ...details.map(row => row.join(' ')),
        ...variables.map(row => row.join(' '))].filter(Boolean).join('\n').slice(0, 700)
      return h(React.Fragment, null,
        error && h('pre', { className: 'dshj-error' }, error.slice(-1200)),
        reason && h('strong', null, t('fix' + reason)),
        similar?.length > 0 && hint(t('similarColumns'), ' · ', similar.join(', ')),
        toolRow(h('strong', null, t('upstream')), toolButton(t('varsRefresh'), () => setRefresh(refresh + 1), !data)),
        matrix([t('cellLabel'), t('runSource'), t('reviewHints')], details),
        missing.length > 0 && h('strong', null, t('missingVars'), ' · ', missing.join(', ')),
        variables.length > 0 && matrix([t('variables'), t('varKind'), t('varShape'), t('gridCols')], variables),
        data?.status !== 'ok' && hint(!data ? t('loading') : data.error || inspectionMessage(t, data.status)),
        hint(t('recoveryHelp'), (uncertain || data?.truncated) && ' ' + t('depsWarn')),
        dirty && hint(t('saveFirst')),
        error && h('details', null, h('summary', null, t('diagnosticPreview')), h('pre', null, diagnosis)),
        toolRow(error && toolButton(t('queueFix'), async () => {
          if (await send({ action: 'referenceCell', notebookId: view.notebookId, id: cell.id,
            ifRevision: cell.rev, part: 'error', diagnosis })) close()
        }, locked || dirty || !data),
        toolButton(t('runUpstream'), () => { close(); showPlan(rows.at(-1), rows) }, locked || dirty, true)))
    }

    function Journal({ t, data, view, apply, locked }) {
      const [name, setName] = React.useState('')
      const [pending, setPending] = React.useState(null)
      const confirm = (label, command, disabled) => {
        const key = JSON.stringify([view.revision, command])
        return pending === key ? toolRow(toolButton(t('cancel'), () => setPending(null)),
          toolButton(t('confirmAction') + ' · ' + label, () => { setPending(null); apply(command) }, disabled || locked, true))
          : toolButton(label, () => setPending(key), disabled || locked)
      }
      return h(React.Fragment, null,
        hint(t('undoHelp')), data.dropped && hint(t('roundsDropped')),
        !data.rounds.length && hint(t('noChanges')),
        data.rounds.map(round => {
          const review = { action: 'reviewRound', recordId: round.id }
          const conflict = item => {
            const current = view.cells.find(c => c.id === item.id)
            return current?.source !== item.after?.source || current?.kind !== item.after?.kind
          }
          return h('section', { key: round.id },
            toolRow(h('strong', null, runDate(round.time), ' · ', round.changes.length),
              toolButton(t('acceptAll'), () => apply({ ...review, undo: false }), locked),
              confirm(t('undoRound'), { ...review, undo: true }, round.changes.some(conflict))),
            round.changes.map(item => {
              const { before, after, index, id } = item
              return h('details', { key: id }, h('summary', null, !before ? '+ ' : !after ? '− ' : '~ ',
                '#' + (index + 1), ' · ', [before?.kind, after?.kind].filter(Boolean).join(' → '), ' · ',
                (after ?? before).source.slice(0, 60), conflict(item) && ' · ' + t('editedLater')),
              diffView(t, before?.source ?? '', after?.source ?? '', index),
              toolRow(toolButton(t('acceptChange'), () => apply({ ...review, id, undo: false }), locked),
                confirm(t('undoChange'), { ...review, id, undo: true }, conflict(item))))
            }))
        }),
        h('strong', null, t('checkpoints')), hint(t('checkpointHelp')),
        toolRow(field(t('recordName'), name, setName),
          toolButton(t('savePoint'), () => apply({ action: 'checkpoint', name }), locked || !name.trim(), true)),
        data.checkpoints.map(point => h('details', { key: point.id },
          h('summary', null, point.name, ' · ', runDate(point.time)),
          point.cells.map((c, i) => h('pre', { key: c.id }, '#' + (i + 1) + ' · ' + c.kind + '\n' + c.source)),
          toolRow(confirm(t('restorePoint'), { action: 'restoreCheckpoint', recordId: point.id, confirm: true }),
            confirm(t('removeRecord'), { action: 'deleteCheckpoint', recordId: point.id })))))
    }


    function Experiments({ t, data, apply, locked, run, target, view }) {
      const [name, setName] = React.useState('')
      const [params, setParams] = React.useState('')
      const [metrics, setMetrics] = React.useState('')
      const [remove, setRemove] = React.useState(null)
      const [reading, setReading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const read = async () => {
        const names = input => input.trim().startsWith('{') ? [] : input.split(/[,，\s]+/).filter(Boolean)
        const a = names(params), b = names(metrics)
        if ((!a.length && !b.length) || a.length > 20 || b.length > 20) return setError(t('scalarInvalid'))
        setReading(true)
        setError(null)
        try {
          const all = [...a, ...b]
          const { status, values } = await callHost(view.sessionId, { action: 'inspectVariables', mode: 'scalars',
            names: all, notebookId: view.notebookId, server: view.server, kernelId: view.kernel?.id })
          if (status !== 'ok') return setError(inspectionMessage(t, status))
          if (all.some(key => !Object.hasOwn(values, key))) return setError(t('scalarInvalid'))
          const object = keys => JSON.stringify(Object.fromEntries(keys.map(key => [key, values[key]])))
          if (a.length) setParams(object(a))
          if (b.length) setMetrics(object(b))
        } catch (e) { setError(e.message) } finally { setReading(false) }
      }
      const list = data.experiments
      const rows = [['', t('runHistory'), ...list.map(item => runDate(item.run.finishedAt))],
        ['', t('elapsedTime'), ...list.map(item => Number.isFinite(item.run.durationMs) ? runTime(item.run.durationMs) : '—')]]
      for (const kind of ['params', 'metrics']) {
        const keys = new Set(list.flatMap(item => Object.keys(item[kind])))
        for (const key of keys) rows.push([t(kind), key, ...list.map(item =>
          Object.hasOwn(item[kind], key) ? String(item[kind][key]) : '—')])
      }
      return h(React.Fragment, null,
        run ? h('section', null, h('strong', null, t('saveExperiment'), ' · ', runDate(run.finishedAt)),
          hint(t('measurementHelp'), ' ', t('scalarHint')),
          field(t('recordName'), name, setName), field(t('params'), params, setParams, '{"lr": 0.001}', 2048, reading),
          field(t('metrics'), metrics, setMetrics, '{"accuracy": 0.92}', 2048, reading),
          error && failureNotice(t, error),
          toolRow(toolButton(t('useValues'), read, reading || locked || !view.kernel?.id),
            toolButton(t('saveExperiment'), () => apply({ action: 'saveExperiment', id: target, runId: run.runId,
              params, metrics, name }), reading || locked || !name.trim(), true))) : hint(t('experimentHelp')),
        list.length > 0 && matrix(['', '', ...list.map(item => item.name)], rows),
        list.map(item => h('details', { key: item.id },
          h('summary', null, item.name, ' · ', runDate(item.run.finishedAt)),
          hint(runInfo(t, item.run), (item.run.sourceTruncated || item.run.outputTruncated) && ' · ' + t('runShortened')),
          h('pre', null, item.run.source),
          item.run.outputs.map((o, i) => o.type === 'image'
            ? h('img', { key: i, src: o.url, alt: item.name, loading: 'lazy' }) : h('pre', { key: i }, o.text)),
          toolRow(toolButton(t('quoteExperiment'), () => apply({ action: 'quoteExperiment', recordId: item.id }), locked),
            toolButton(t('copyExperiment'), () => apply({ action: 'copyExperiment', recordId: item.id }), locked || item.run.sourceTruncated),
            toolButton(remove === item.id ? t('confirmDelete') : t('removeRecord'), () => remove === item.id
              ? apply({ action: 'deleteExperiment', recordId: item.id }) : setRemove(item.id), locked)))))
    }

    function Resources({ t, view }) {
      const [auto, setAuto] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const data = useProbe(view, 'resources', undefined, tick)
      React.useEffect(() => {
        if (!auto || !data || !view.kernel?.id) return
        const timer = setTimeout(() => setTick(n => n + 1), 10000)
        return () => clearTimeout(timer)
      }, [auto, data, view.kernel?.id])
      const size = x => (x / 1073741824).toFixed(2)
      const meter = (title, value) => h('section', { key: title }, toolRow(h('strong', null, title),
        value ? size(value[0]) + ' / ' + size(value[1]) + ' GiB' : t('unavailableMetric')),
      value && h('progress', { 'aria-label': title, value: value[0], max: value[1] }))
      return h(React.Fragment, null, hint(t('resourceHelp')),
        toolRow(toolButton(t('sampleAgain'), () => setTick(tick + 1), !data),
          checkbox({ label: t('autoSample'), checked: auto, onChange: setAuto })),
        data?.status === 'ok' ? h(React.Fragment, null,
          h('section', null, h('strong', null, 'CPU · ', data.cpu == null ? t('unavailableMetric') : data.cpu + '%'),
            data.cpu != null && h('progress', { 'aria-label': 'CPU', value: data.cpu, max: 100 })),
          meter(t('memoryUsed'), data.memory), meter(t('diskUsed'), data.disk),
          data.gpu.length ? data.gpu.map((value, i) => meter('GPU ' + i, value)) : meter('GPU'))
          : hint(!data ? t('loading') : data.error || inspectionMessage(t, data.status)))
    }

    // Static documents contain only escaped text and local raster assets. Never serialize
    // a live DOM, executable output, host asset URL, cookie, or draft.
    async function reportText(cells, title, html, code) {
      const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const block = (s, language = '') => {
        if (html) return '<pre>' + escape(s) + '</pre>'
        let width = 2
        for (const match of s.matchAll(/\x60+/g)) width = Math.max(width, match[0].length)
        const fence = String.fromCharCode(96).repeat(width + 1)
        return fence + language + '\n' + s + '\n' + fence
      }
      const lines = html ? ['<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
        '<title>' + escape(title) + '</title><style>body{font:16px/1.6 system-ui;max-width:860px;margin:3em auto;padding:0 5%;overflow-wrap:anywhere}pre{white-space:pre-wrap;background:#f4f6f8;padding:1em;border-radius:8px}img{max-width:100%}small{color:#52606e}table{border-collapse:collapse}td{border:1px solid #dae1ea;padding:5px 10px}tr:first-child{font-weight:bold;background:#f4f6f8}</style>',
        '<h1>' + escape(title) + '</h1>'] : ['# ' + escape(title).replace(/[\r\n]/g, ' ')]
      let size = 0
      for (const { cell, index } of cells) {
        lines.push(html ? '<small>#' + (index + 1) + '</small>' : '### ' + (index + 1))
        if (cell.kind === 'markdown') {
          lines.push(html ? cell.source.split('\n').map(line => {
            const heading = line.match(/^(#{1,5})\s+(.+)/)
            if (!heading) return escape(line) + '<br>'
            const tag = 'h' + (heading[1].length + 1)
            return '<' + tag + '>' + escape(heading[2]) + '</' + tag + '>'
          }).join('\n') : cell.source)
        }
        else if (code) lines.push(block(cell.source))
        for (const output of cell.outputs) {
          if (output.type !== 'image') {
            if (output.type === 'html') {
              const safe = sanitizeHtml(output.text, true)
              const table = safe?.querySelector('table')
              if (table) {
                const rows = Array.from(table.rows, row => Array.from(row.cells, c => c.textContent.trim()))
                lines.push(html ? '<div style="overflow:auto"><table>' + rows.map(row =>
                  '<tr>' + row.map(value => '<td>' + escape(value) + '</td>').join('') + '</tr>').join('') + '</table></div>'
                  : block(rows.map(row => row.join('\t')).join('\n')))
              } else lines.push(block(safe?.textContent || output.text.replace(/<[^>]+>/g, ' ')))
            } else lines.push(block(output.text ?? ''))
            continue
          }
          if (!CHART_ASSET.test(output.url)) throw new Error('Image unavailable in this format.')
          const response = await fetch(output.url)
          if (!response.ok) throw new Error('Image unavailable.')
          const blob = await response.blob()
          size += blob.size
          if (size > 24 * 1024 * 1024 || !/^image\/(png|jpeg|gif|webp)$/.test(blob.type)) throw new Error('Invalid image or report larger than 24 MiB of images.')
          const url = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = () => reject(reader.error)
            reader.readAsDataURL(blob)
          })
          lines.push(html ? '<img alt="Figure" src="' + url + '">' : '![Figure](' + url + ')')
        }
      }
      return lines.join('\n\n')
    }

    function Report({ t, view, locked }) {
      const [format, setFormat] = React.useState('html')
      const [code, setCode] = React.useState(true)
      const [skip, setSkip] = React.useState([])
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState(null)
      const selected = view.cells.map((cell, index) => ({ cell, index })).filter(({ cell }) => !skip.includes(cell.id))
      async function save() {
        setSaving(true)
        setError(null)
        try {
          const text = await reportText(selected, view.notebook, format === 'html', code)
          const link = document.createElement('a')
          link.download = view.notebook.replace(/\.ipynb$/i, '') + '.' + format
          link.href = URL.createObjectURL(new Blob([text], { type: format === 'html' ? 'text/html' : 'text/markdown' }))
          try { link.click() } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000) }
        } catch (e) { setError(e.message) } finally { setSaving(false) }
      }
      return h(React.Fragment, null, hint(t('reportHelp')),
        toolRow(choice(t('format'), format, setFormat, [['html', 'HTML'], ['md', 'Markdown']]),
          checkbox({ label: t('includeCode'), checked: code, onChange: setCode }),
          toolButton(t('exportReport') + ' · ' + selected.length, save, saving || locked || !selected.length, true)),
        error && failureNotice(t, error),
        view.cells.map((cell, i) => h('div', { key: cell.id }, checkbox({
          label: '#' + (i + 1) + '  ' + (cell.source.trim().split('\n')[0].slice(0, 90) || cell.kind),
          checked: !skip.includes(cell.id), onChange: checked => setSkip(checked ? skip.filter(id => id !== cell.id) : [...skip, cell.id]),
        }))))
    }

    function NotebookTools({ t, view, initial, close, send, locked, dirty, showPlan }) {
      const dialog = useNativeDialog()
      const [tab, setTab] = React.useState(initial.tab)
      const [selection, setSelection] = React.useState(initial.run)
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [target, setTarget] = React.useState(initial.target)
      const python = languageFor(view.kernel) === 'python'
      const code = view.cells.filter(c => c.kind === 'code' && c.source.trim())
      const tabs = ['changes', 'experiments', 'resources', 'exportReport']
      if (python && code.length) tabs.unshift('recovery')
      const journal = tab === 'changes' || tab === 'experiments'
      const { notebookId, revision, sessionId } = view
      React.useEffect(() => {
        setError(null)
        if (!journal) return
        let live = true
        callHost(sessionId, { action: 'journal', notebookId, section: tab })
          .then(result => { if (live) setData({ ...result, tab }) })
          .catch(e => { if (live) setError(e.message) })
        return () => { live = false }
      }, [sessionId, notebookId, revision, tab])
      const apply = async command => {
        setError(null)
        setSaving(true)
        try {
          if (await send({ ...command, notebookId, revision }, command.action, { onError: setError })) {
            if (command.action === 'saveExperiment') setSelection(null)
            if (command.action === 'copyExperiment' || command.action === 'quoteExperiment') close()
          }
        } finally { setSaving(false) }
      }
      const props = { t, view, data, locked: locked || saving || dirty, apply, close, target, dirty }
      return panelDialog(t, dialog, { className: 'dshj-create dshj-tools', title: t('notebookTools'), close, busy: saving, glyph: 'settings' },
        h('div', { className: 'dshj-create-body dshj-stack' },
          toolRow(...tabs.map(key => toolButton(t(key), () => setTab(key), saving, false, { key, 'aria-pressed': tab === key }))),
          error && failureNotice(t, error),
          dirty && tab !== 'recovery' && tab !== 'resources' && hint(t('saveFirst')),
          journal ? data?.tab === tab && data.notebookId === notebookId && data.revision === revision
            ? tab === 'changes' ? h(Journal, props) : h(Experiments, { ...props, target: initial.target, run: selection })
            : !error && hint(t('loading'))
          : tab === 'recovery' ? h(React.Fragment, null,
            choice(t('cellLabel'), target, setTarget, code.map(c => [c.id, '#' + (view.cells.indexOf(c) + 1) + ' · ' + c.source.trim().split('\n')[0].slice(0, 70)])),
            h(Recovery, { ...props, key: target, showPlan,
              send: command => send(command, command.action, { onError: setError }) }))
            : tab === 'resources' ? h(Resources, props) : h(Report, props)))
    }


    // Only fixed operations and Python string literals are emitted. Column labels in
    // a grid can be abbreviated, so check them before using a name on a live frame.
    function recipeCode(name, steps) {
      const quote = value => JSON.stringify(String(value)).replace(/[\u007f-\uffff]/gu, c =>
        '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      const target = name === 'result' ? 'result_copy' : 'result'
      const frame = /^[a-zA-Z_]\w*$/.test(name) && !PY_KEYWORDS.has(name) ? name : 'globals()[' + quote(name) + ']'
      const lines = [target + ' = ' + frame + '.copy()',
        'if not ' + target + '.columns.is_unique: raise ValueError("Duplicate columns")']
      for (const { op, column, other, value, agg } of steps) {
        const col = quote(column), col2 = quote(other)
        const literal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) ? value : quote(value)
        const series = target + '[' + col + ']'
        const assign = target + ' = ' + target
        const method = ['mean', 'sum', 'min', 'max', 'count'].includes(agg) ? agg : 'mean'
        const statement = {
          contains: assign + '[' + series + '.astype("string").str.contains(' + quote(value) + ', case=False, regex=False, na=False)]',
          equals: assign + '[' + series + ' == ' + literal + ']',
          above: assign + '[' + series + ' > ' + literal + ']',
          below: assign + '[' + series + ' < ' + literal + ']',
          asc: assign + '.sort_values(' + col + ', kind="stable")',
          desc: assign + '.sort_values(' + col + ', ascending=False, kind="stable")',
          drop: assign + '.drop(columns=[' + col + '])',
          rename: assign + '.rename(columns={' + col + ': ' + quote(value) + '}, errors="raise")',
          convert: series + ' = ' + series + '.astype(' + quote(value) + ')',
          fill: series + ' = ' + series + '.fillna(' + literal + ')',
          dropna: assign + '.dropna(subset=[' + col + '])',
          dedup: assign + '.drop_duplicates(subset=[' + col + '])',
          group: assign + '.groupby(' + col + ', as_index=False)[' + col2 + '].' + method + '()',
          pivot: assign + '.pivot_table(index=' + col + ', columns=' + col2 + ', values=' + quote(value) + ', aggfunc="' + method + '")',
          bar: target + '.plot.bar(x=' + col + ', y=' + col2 + ')',
          line: target + '.plot.line(x=' + col + ', y=' + col2 + ')',
          scatter: target + '.plot.scatter(x=' + col + ', y=' + col2 + ')',
        }[op]
        if (typeof statement !== 'string') throw new Error('Unknown operation.')
        lines.push(statement)
      }
      return [...lines, target + '.head(20)'].join('\n')
    }

    function Recipe({ t, table, name, close, insert, nativeOnly }) {
      const dialog = useNativeDialog()
      const [steps, setSteps] = React.useState([])
      const [step, setStep] = React.useState({ op: 'dropna', column: table.columns[0], other: table.columns[1] ?? table.columns[0], value: '', agg: 'mean' })
      const [error, setError] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const { op, value } = step
      const operations = ['dropna', 'fill', 'dedup', 'contains', 'equals', 'above', 'below', 'asc', 'desc', 'rename', 'convert', 'drop', 'group', 'pivot', 'bar', 'line', 'scatter']
      const options = [...new Set([...table.columns, ...steps.filter(s => s.op === 'rename').map(s => s.value)])].map(c => [c, c])
      const patch = key => v => setStep({ ...step, [key]: v })
      const pair = ['group', 'pivot', 'bar', 'line', 'scatter'].includes(op)
      const input = ['contains', 'equals', 'above', 'below', 'rename', 'fill', 'pivot'].includes(op)
      const valid = (!input || value.length > 0) && (!pair || step.column !== step.other) &&
        (op !== 'pivot' || (value !== step.column && value !== step.other))
      const code = recipeCode(name, steps)
      return panelDialog(t, dialog, { title: t('transform') + ' · ' + name, className: 'dshj-create dshj-tools',
        glyph: 'dataframe', close, nativeOnly, busy: saving },
      h('div', { className: 'dshj-create-body dshj-stack' },
        hint(t('recipeHelp')),
        toolRow(choice(t('operation'), op, next => setStep({ ...step, op: next, value: next === 'convert' ? 'string' : '' }),
          operations.map(key => [key, t('op_' + key)])),
          choice(t('recipeColumn'), step.column, patch('column'), options),
          pair && choice(op === 'pivot' ? t('pivotColumn') : t('valueColumn'), step.other, patch('other'), options),
          op === 'pivot' && choice(t('valueColumn'), value, patch('value'), [['', '—'], ...options.filter(([k]) => k)]),
          ['group', 'pivot'].includes(op) && choice(t('aggregate'), step.agg, patch('agg'),
            ['mean', 'sum', 'min', 'max', 'count'].map(k => [k, k])),
          op === 'convert' && choice(t('varKind'), value, patch('value'), ['string', 'Int64', 'float64', 'category', 'boolean'].map(k => [k, k])),
          input && op !== 'pivot' && field(t('inputValue'), value, patch('value'), '', 256),
          toolButton(t('addStep'), () => setSteps([...steps, step]), !valid || steps.length >= 20, true)),
        steps.map((s, i) => h('div', { key: i, className: 'dshj-tool-row' },
          '#' + (i + 1) + ' · ' + t('op_' + s.op) + ' · ' + s.column,
          actionButton('x', t('removeRecord') + ' ' + (i + 1), () => setSteps(steps.filter((_, j) => j !== i))))),
        codeView(t, code, 'python'), error && failureNotice(t, error)),
      h('footer', null, toolButton(t('cancel'), close, saving), toolButton(t('insertRecipe'), async () => {
        setSaving(true)
        try { if (await insert(code, setError)) close() } finally { setSaving(false) }
      }, !steps.length || saving, true)))
    }

    function ProfileComparison({ t, name, profile, baseline, pin }) {
      const rows = []
      const rate = (c, p) => !c || !p.rows || c.unsupported === p.rows ? '—' : profileValue(100 * c.missing / p.rows, 4) + '%'
      if (baseline) {
        const prev = baseline.profile
        const delta = (a, b) => (a ?? '—') + ' → ' + (b ?? '—')
        const unique = (columns, name) => columns.filter(c => c.name === name).length === 1
        const match = new Map(prev.columns.filter(c => unique(prev.columns, c.name) && unique(profile.columns, c.name))
          .map(c => [c.name, c]))
        for (const c of profile.columns) {
          const earlier = match.get(c.name)
          const old = earlier?.numeric, current = c.numeric
          rows.push([c.name, delta(rate(earlier, prev), rate(c, profile)), delta(earlier?.unique, c.unique),
            delta(old?.outliers, current?.outliers), delta(old && profileValue(old.median), current && profileValue(current.median)),
            delta(old && profileValue(old.mean), current && profileValue(current.mean))])
        }
      }
      return h('div', { className: 'dshj-comparison' },
        toolRow(toolButton(t('pinProfile'), () => pin({ name, profile })),
          baseline && toolButton(t('clearProfile'), () => pin(null))),
        baseline && h('details', { open: true }, h('summary', null, baseline.name, ' · ', baseline.profile.shape.join(' × '),
          ' → ', name, ' · ', profile.shape.join(' × ')), hint(t('compareHelp')),
          matrix([t('recipeColumn'), t('missingRate'), t('uniqueCount'), t('outlierCount'), t('medianValue'), t('meanValue')], rows)))
    }


    function RunPlan({ t, plan, stale, submit, close, busy }) {
      const dialog = useNativeDialog()
      const { rows, affected, anchor } = plan
      const [chosen, setChosen] = React.useState(() => new Set(affected ?? rows.map(row => row.id)))
      const [stop, setStop] = React.useState(true)
      const select = (id, checked) => setChosen(previous => {
        const next = new Set(previous)
        if (checked) next.add(id)
        else next.delete(id)
        return next
      })
      const choose = predicate => setChosen(new Set(rows.filter(predicate).map(row => row.id)))
      const preset = (key, predicate, pivot = false) => control({
        type: 'button', className: 'dshj-btn', disabled: busy || stale,
        onClick: () => choose(predicate),
      }, t(key), pivot && ' #' + (anchor + 1))
      const title = t(plan.upstream ? 'runUpstream' : affected ? 'runAffected' : 'runPlan')
      return panelDialog(t, dialog, {
        className: 'dshj-create dshj-plan', title, glyph: affected ? 'links' : 'play', close, busy,
      },
      h('div', { className: 'dshj-create-body' },
        h('div', { className: 'dshj-plan-tools' },
          preset('planAll', () => true),
          preset('planNone', () => false),
          anchor >= 0 && preset('planThrough', row => row.index <= anchor, true),
          anchor >= 0 && preset('planFrom', row => row.index >= anchor, true)),
        h('div', { className: 'dshj-create-browser dshj-plan-list' },
          rows.map(({ id, source, index, dirty }) => h('div', { key: id, className: 'dshj-plan-row', 'data-checked': chosen.has(id) },
            checkbox({
              label: '#' + (index + 1) + '  ' + source.trim().split('\n', 1)[0].slice(0, 150),
              title: source.slice(0, 800), checked: chosen.has(id), disabled: busy || stale,
              onChange: checked => select(id, checked),
            }),
            dirty && tag(t('draftLabel'), 'info', 'dshj-origin')))),
        h('div', { className: 'dshj-create-hint' }, t('planHint')),
        affected && h('div', { className: 'dshj-create-hint' }, t('planEstimate'), plan.uncertain && ' ' + t('depsWarn')),
        stale && failureNotice(t, t('planStale'))),
      h('footer', null,
        checkbox({ label: t('stopOnError'), checked: stop, disabled: busy, onChange: setStop }),
        control({ type: 'button', className: 'dshj-btn', disabled: busy, onClick: close }, t('cancel')),
        control({ type: 'button', className: 'dshj-btn dshj-btn-primary', disabled: busy || stale || !chosen.size,
          onClick: () => submit(rows.filter(row => chosen.has(row.id)).map(row => row.id), stop),
        }, icon('play', 14), t('runSelected'), ' · ', chosen.size)))
    }

    // Pending batch cells haven't entered the kernel queue. Only a queued individual run
    // needs the one-shot withdrawal handle on the host.
    function RunQueue({ t, cells, batch, notebookId, busy, send, onCancelQueued }) {
      const [open, setOpen] = React.useState(false)
      const active = cells.filter(cell => cell.status === 'running')
      if (!batch && active.length < 2 && !active.some(cell => cell.phase === 'queued')) return null
      const pending = batch && !batch.stopping ? batch.ids.slice(batch.index + 1) : []
      const progress = batch ? (batch.index + 1) + ' / ' + batch.ids.length : String(active.length)
      const command = (action, id) => send({ action, id, notebookId, batchId: batch.id }, action)
      const positions = open && new Map(cells.map((cell, i) => [cell.id, i]))
      const row = (cell, waiting) => {
        if (!cell) return null
        const number = '#' + (positions.get(cell.id) + 1)
        const label = t(waiting ? 'skipRunCell' : 'cancelQueued')
        return h('div', { key: cell.id, className: 'dshj-queue-row' },
          h('span', null, number),
          h('code', null, cell.source.trim().split('\n', 1)[0].slice(0, 120)),
          !waiting && h('span', null, phaseLabel(t, cell.phase)),
          (waiting || cell.canCancel) && control({
            type: 'button', className: 'dshj-btn', disabled: busy, 'aria-label': label + ' ' + number,
            onClick: () => waiting ? command('skipRunCell', cell.id) : onCancelQueued(notebookId, cell.id, cell.rev),
          }, label))
      }
      const title = t('runQueue') + ' · ' + progress
      const onToggle = () => setOpen(!open)
      const actions = batch && h('div', { className: 'dshj-queue-actions' },
        h('progress', { max: batch.ids.length, value: batch.index + 1, 'aria-label': t('runQueue') }),
        batch.stopping ? h('span', { role: 'status' }, t('stopping'))
          : pending.length > 0 && control({ type: 'button', className: 'dshj-btn', disabled: busy,
            onClick: () => command('stopRunAll') }, t('stopAfter')))
      return h('div', { className: 'dshj-notes dshj-queue' },
        optionalUI(ui.DisclosureRow && h(ui.DisclosureRow, {
          title, open, onToggle, expandable: true, expandOnRowClick: true, icon: icon('queue', 14), headerAccessory: actions,
        }), () => h('div', { className: 'dshj-queue-head' },
          control({ type: 'button', className: 'dshj-btn', 'aria-expanded': open, onClick: onToggle },
            icon(open ? 'up' : 'down', 14), title), actions)),
        open && active.map(cell => row(cell, false)),
        open && pending.map(id => {
          const cell = cells[positions.get(id)]
          return cell?.status !== 'running' && row(cell, true)
        }))
    }

    /** All links point at actual cells, including when markdown sits between two code cells. */
    function DependencyPanel({ t, analysis, active, select, onPlan, onRecover, locked }) {
      if (!analysis) return h('div', { className: 'dshj-var-message' }, t('depsNotPython'))
      if (!active) return h('div', { className: 'dshj-var-message' }, t('depsEmpty'))
      const { nodes, sources } = analysis
      const code = nodes.filter(Boolean)
      const uncertain = code.some(node => node.uncertain)
      const stale = code.filter(node => node.stale)
      const direct = new Set(active.downstream.map(edge => edge.index))
      const indirect = active.affected.filter(index => !direct.has(index))
      const snippet = index => sources[index].source.trim().split('\n', 1)[0].slice(0, 120)
      const jump = (node, current = false) => ({
        nativeTitle: true, key: node.id, type: 'button', 'data-stale': node.stale,
        title: [t('depsJump') + ' #' + (node.index + 1), snippet(node.index), node.stale && t('depsStale')].filter(Boolean).join(' · '),
        'aria-label': t('depsJump') + ' #' + (node.index + 1),
        onClick: () => select(node.id, true),
        ...(current ? { 'aria-pressed': node.id === active.id } : {}),
      })
      const edges = (list, heading) => h('div', { className: 'dshj-dep-branch' },
        h('small', null, heading, ' · ', list.length || t('depsNone')),
        list.map(({ index, names }) => control({ ...jump(nodes[index]), className: 'dshj-dep-line' },
          h('strong', null, '#' + (index + 1)),
          h('code', { title: names.join(', ') }, names.join(', ')), icon('next', 13))))
      return h('div', { className: 'dshj-deps' },
        h('div', { className: 'dshj-dep-head' }, h('strong', null, t('depsTitle')), h('span', null, t('depsEstimate'))),
        h('div', { className: 'dshj-dep-list', role: 'group', 'aria-label': t('depsPick') },
          code.map(node => pill(jump(node, true), '#' + (node.index + 1)))),
        edges(active.upstream, t('depsIn')),
        control({ ...jump(active), className: 'dshj-dep-line dshj-dep-current' },
          h('strong', null, '#' + (active.index + 1)),
          h('code', null, snippet(active.index) || t('depsHere')), icon('eye', 14)),
        control({ type: 'button', className: 'dshj-btn dshj-btn-primary', disabled: locked || !sources[active.index].source.trim(),
          onClick: () => onPlan(active) }, icon('play', 13), t('runAffected')),
        onRecover && toolButton(t('runUpstream'), () => onRecover('recovery', active.id), locked || !sources[active.index].source.trim()),
        active.defines.length > 0 && h('small', null, t('depsDefines'), ' · ', active.defines.join(', ')),
        edges(active.downstream, t('depsOut')),
        indirect.length > 0 && h('div', { className: 'dshj-dep-branch' },
          h('small', null, t('depsMore')),
          indirect.map(index => pill(jump(nodes[index]), '#' + (index + 1)))),
        stale.length > 0 && h('small', { className: 'dshj-dep-warning' },
          t('depsStale'), ' · ', stale.map(node => '#' + (node.index + 1)).join(' → ')),
        uncertain && h('small', { className: 'dshj-dep-warning' }, t('depsWarn')))
    }

    const PROJECT_FILE_BYTES = 8 * 1024 * 1024

    // Use only a quoted, project-relative path. Never interpolate file contents or
    // deserialize an unrecognised format. Insertion and execution are separate actions.
    function projectReadCode(path) {
      // Pandas expands a leading tilde. Keep that filename inside the project too.
      const literal = JSON.stringify(path.startsWith('~') ? './' + path : path).replace(/[\u0085\u2028-\u202e\u2066-\u2069]/g,
        ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
      const ext = path.split('.').pop().toLowerCase()
      const reader = { csv: 'csv', tsv: 'csv', xls: 'excel', xlsx: 'excel', parquet: 'parquet', jsonl: 'json' }
      if (Object.hasOwn(reader, ext)) {
        const options = ext === 'tsv' ? ', sep="\\t"' : ext === 'jsonl' ? ', lines=True' : ''
        return 'import pandas as pd\ndf = pd.read_' + reader[ext] + '(' + literal + options + ')\ndf.head()'
      }
      const mode = /^(?:txt|md|log|py|sql|json|yaml|yml|xml|html)$/i.test(ext) ? '"r", encoding="utf-8"' : '"rb"'
      return 'from pathlib import Path\nwith Path(' + literal + ').open(' + mode + ') as file:\n    sample = file.read(4096)\nsample'
    }

    function downloadProjectFile(name, content) {
      const binary = atob(content)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
      const link = document.createElement('a')
      link.download = name
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
      try { link.click() } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000) }
    }

    // Mounted for a single project only. File contents stay out of the notebook
    // store, drafts and activity feed. Closing the pane discards an in-flight result.
    const ProjectFiles = React.memo(function ProjectFiles({ t, sessionId, notebookId, server, root, busy, canRead, send, setProjectForm, setNotice }) {
      const [listing, setListing] = React.useState(null)
      const [selected, setSelected] = React.useState(null)
      const [preview, setPreview] = React.useState(null)
      const [pending, setPending] = React.useState(null)
      const [message, setMessage] = React.useState(null)
      const [error, setError] = React.useState(null)
      const input = React.useRef(null)
      const sequence = React.useRef(0)
      const folder = listing?.path ?? ''
      const child = name => folder ? folder + '/' + name : name
      const apply = async command => {
        const request = ++sequence.current
        const ok = await send({ ...command, notebookId, server }, command.action)
        if (!ok || request !== sequence.current) return
        setProjectForm(null)
        if (command.action === 'addCell') setNotice(t('fileInserted'))
      }
      const openCopy = path => apply({ action: 'openRemote', root, path: root + '/' + path })
      const transfer = async (mode, path, file) => {
        const request = ++sequence.current
        setPending(mode)
        setError(null)
        setMessage(null)
        try {
          const target = { action: 'projectFiles', notebookId, server, root }
          const command = { ...target, mode, path }
          if (mode === 'upload') {
            if (file.size > PROJECT_FILE_BYTES) throw new Error(t('fileLimit'))
            if (/\.ipynb$/i.test(file.name)) throw new Error(t('fileNotebooks'))
            const url = await blobToDataUrl(file)
            if (request !== sequence.current) return
            command.content = url.slice(url.lastIndexOf(',') + 1)
          }
          const result = await callHost(sessionId, command)
          if (request !== sequence.current) return
          if (mode === 'list') {
            setListing({ path, ...result })
          } else if (mode === 'preview') {
            setPreview(result)
          } else if (mode === 'download') {
            downloadProjectFile(selected.name, result.content)
          } else {
            setMessage(t('fileUploaded') + ' · ' + file.name)
            const updated = await callHost(sessionId, { ...target, mode: 'list', path: folder })
            if (request === sequence.current) setListing({ path: folder, ...updated })
          }
        } catch (cause) {
          if (request === sequence.current) setError(cause.message)
        } finally {
          if (request === sequence.current) setPending(null)
        }
      }
      React.useEffect(() => {
        transfer('list', '')
        return () => { sequence.current++ }
      }, [sessionId, notebookId, server, root])
      const choose = (item, previewText = false) => {
        sequence.current++
        setPending(null)
        setError(null)
        setMessage(null)
        setPreview(null)
        setSelected(item)
        if (previewText && (item.size == null || item.size <= PROJECT_FILE_BYTES)) return transfer('preview', child(item.name))
      }
      const upload = event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file && !locked && listing) return transfer('upload', child(file.name), file)
      }
      const locked = busy || !!pending
      const tooLarge = selected?.size > PROJECT_FILE_BYTES
      const heading = selected?.name || folder || t('projectFiles')
      const fullPath = [root, folder, selected?.name].filter(Boolean).join('/')
      const itemRow = item => {
        const { name, type, size } = item
        const directory = type === 'directory'
        const path = child(name)
        const open = directory ? () => transfer('list', path) : type === 'notebook' ? () => openCopy(path) : () => choose(item, true)
        const title = directory ? name : t(type === 'notebook' ? 'openRemote' : 'filePreview') + ' · ' + name
        return h('div', { key: name, className: 'dshj-file-row',
          onContextMenu: directory || locked ? undefined : event => { event.preventDefault(); choose(item) } },
          control({ type: 'button', className: 'dshj-file-item', title, 'aria-label': title, disabled: locked, onClick: open },
            fileIcon(type, path),
            h('span', { dir: 'auto' }, name),
            !directory && size != null && h('small', null, size < 1024 ? size + ' B' : size < 1048576
              ? Math.ceil(size / 1024) + ' KiB' : (size / 1048576).toFixed(1) + ' MiB'),
            directory && icon('next', 13)),
          !directory && actionButton('more', t('fileActions') + ' · ' + name, () => choose(item), locked))
      }
      const action = (label, glyph, onClick, disabled = false) => control({
        type: 'button', className: 'dshj-btn', onClick, disabled: locked || disabled,
      }, icon(glyph, 13), t(label))
      return h('div', { className: 'dshj-project-files', role: 'group', 'aria-label': t('projectFiles'), 'aria-busy': !!pending },
        h('div', { className: 'dshj-file-head' },
          selected ? actionButton('prev', t('fileBack'), () => choose(null), busy || pending === 'download')
            : folder && actionButton('up', t('fileUp'), () => transfer('list', folder.split('/').slice(0, -1).join('/')), locked),
          h('strong', { title: fullPath, dir: 'auto' }, selected || folder ? pathLabel(fullPath, heading) : heading),
          !selected && actionButton('refresh', t('fileRefresh'), () => transfer('list', folder), locked),
          !selected && actionButton('import', t('fileUpload'), () => input.current?.click(), locked || !listing),
          h('input', { type: 'file', hidden: true, ref: input, 'aria-label': t('fileUpload'), disabled: locked || !listing, onChange: upload })),
        selected ? h('div', null,
          h('div', { className: 'dshj-file-actions' },
            selected.type === 'notebook' ? action('openRemote', 'notebook', () => openCopy(child(selected.name)))
              : !preview && action('filePreview', 'eye', () => transfer('preview', child(selected.name)), tooLarge),
            action('fileDownload', 'export', () => transfer('download', child(selected.name)), tooLarge),
            selected.type === 'file' && canRead && action('fileRead', 'plus', () => apply({
              action: 'addCell', kind: 'code', projectRoot: root, source: projectReadCode(child(selected.name)),
            }))),
          tooLarge && h('small', null, t('fileLimit')),
          preview && h('pre', { className: 'dshj-preview', tabIndex: 0, 'aria-label': t('filePreview') }, preview.text),
          preview?.truncated && h('small', null, t('fileShort')))
          : listing && h('div', { className: 'dshj-file-list', key: folder },
            listing.entries.length ? listing.entries.map(itemRow) : h('small', null, t(listing.missing ? 'fileMissing' : 'fileEmpty')),
            listing.truncated && h('small', null, t('filePartial'))),
        (pending || message) && h('small', { role: 'status' }, pending
          ? t(pending === 'upload' ? 'fileWait' : pending === 'download' ? 'fileReceiving' : 'loading') : message),
        error && failureNotice(t, error))
    })

    // Browsing is read-only until Create.
    function createDialog(t, dialog, input, state, patch, browse, createFile, close, busy) {
      const { folder, root, folders, file, manual, error, browseError } = state
      const name = file.trim()
      const hasExtension = /\.ipynb$/i.test(name)
      const directory = manual === undefined ? folder : manual.trim().replace(/([^/])\/$/, '$1')
      const path = [directory, name + (hasExtension ? '' : '.ipynb')].filter(Boolean).join('/')
      const invalid = !name || /(^|\/)\.ipynb$/i.test(name) || path.length > 1024 ||
        /[\\:\u0000-\u001f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..' || p !== p.trim())
      const submit = () => { if (!busy && !invalid) return createFile(path) }
      const enter = event => {
        if (event.key !== 'Enter' || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return
        event.preventDefault()
        submit()
      }
      const segments = folder ? folder.split('/') : []
      const project = root?.split(/[\\/]/).filter(Boolean).pop() || t('projectRoot')
      return panelDialog(t, dialog, { className: 'dshj-create', title: t('createTitle'), glyph: 'notebook', close, busy },
      h('div', { className: 'dshj-create-body' },
        h('label', null,
          h('span', { className: 'dshj-create-label' }, t('fileName')),
          h('span', { className: 'dshj-create-name' },
            textInput({ ref: input, 'data-modal-autofocus': '', 'aria-label': t('fileName'), value: file, disabled: busy, spellCheck: false, autoComplete: 'off',
              onChange: e => patch({ file: e.target.value }), onKeyDown: enter }),
            !hasExtension && h('span', { className: 'dshj-extension' }, '.ipynb'))),
        h('div', { className: 'dshj-create-label' }, t('saveLocation'),
          control({ type: 'button', disabled: busy,
            onClick: () => patch({ manual: manual === undefined ? folder : undefined }) },
          t(manual === undefined ? 'enterFolder' : 'browseFolders'))),
        manual !== undefined ? h('div', null,
          h('div', { className: 'dshj-create-name' }, icon('folder', 16),
            textInput({ 'aria-label': t('localPath'), autoFocus: true, placeholder: 'notebooks/reports', value: manual,
              disabled: busy, spellCheck: false, onChange: e => patch({ manual: e.target.value }), onKeyDown: enter })),
          h('div', { className: 'dshj-create-hint' }, t('fileHelp')))
        : h('div', { className: 'dshj-create-browser' },
          h('nav', { className: 'dshj-crumbs', 'aria-label': t('saveLocation') },
            [project, ...segments].map((part, i) => [
              i > 0 && h('span', { key: 'sep' }, icon('next', 12)),
              control({ nativeTitle: true, key: i, type: 'button', title: i ? part : root, disabled: busy,
                'aria-current': i === segments.length ? 'location' : undefined,
                onClick: () => browse(segments.slice(0, i).join('/')) }, h('span', null, part)),
            ])),
          h('div', { className: 'dshj-folder-list', key: folder, 'aria-busy': !folders },
            folders?.length ? folders.map(item => control({ nativeTitle: true, key: item, type: 'button', className: 'dshj-dir',
              title: item, disabled: busy, onClick: () => browse([folder, item].filter(Boolean).join('/')) },
              fileIcon('directory', item, 17), h('span', null, item), icon('next', 14)))
            : browseError ? failureNotice(t, browseError, () => browse(folder))
              : h('div', { className: 'dshj-create-empty', role: 'status' }, t(folders ? 'emptyFolder' : 'loadingFolders')))),
        !invalid && h('div', { className: 'dshj-file-dest' }, fileIcon('notebook', path, 15), h('output', null, pathLabel(path))),
        (error || (name && invalid)) && failureNotice(t, error || t('invalidFile'))),
      h('footer', null,
        control({ type: 'button', className: 'dshj-btn', disabled: busy, onClick: close }, t('cancel')),
        control({ type: 'button', className: 'dshj-btn dshj-btn-primary', disabled: busy || invalid, onClick: submit }, t('createFile'))))
    }

    // useTabInfo distinguishes a visible body (including a float) from one
    // retained in the background by keepMounted. Report only identities, never drafts.
    function usePresence(props, view, focused, drafts) {
      const visible = props.useTabInfo?.()?.tab?.visible === true
      const session = props.sessionId
      const instance = React.useRef(null)
      const sequence = React.useRef(0)
      const selection = React.useRef({})
      const notebookId = view?.notebookId
      const cell = view?.cells?.find(item => item.id === focused)
      const draft = cell && draftsFor(drafts, notebookId)[cell.id]
      const dirty = typeof draft === 'string' && draft !== cell.source
      selection.current = { notebookId, id: cell?.id, dirty }
      const publish = React.useCallback(open => {
        instance.current ??= globalThis.crypto?.randomUUID?.() ?? String(Math.random())
        callHost(session, { action: 'presence', instance: instance.current, sequence: ++sequence.current,
          visible: open, ...(open && selection.current) }).catch(() => {})
      }, [session])
      React.useEffect(() => {
        if (!visible) return
        const close = () => publish(false)
        const refresh = () => publish(true)
        const timer = setInterval(refresh, 15000)
        window.addEventListener?.('pagehide', close)
        window.addEventListener?.('pageshow', refresh)
        return () => {
          clearInterval(timer)
          window.removeEventListener?.('pagehide', close)
          window.removeEventListener?.('pageshow', refresh)
          close()
        }
      }, [visible, publish])
      React.useEffect(() => {
        if (visible) publish(true)
      }, [visible, publish, notebookId, cell?.id, dirty])
      return visible
    }

    function Notebook(props) {
      ensureStyles()
      const { sessionId, t } = props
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
      // The first edit owns its original source, even after another chat refreshes the view.
      const draftBases = React.useRef({})
      const baseKey = (page, id) => JSON.stringify([page, id])
      const draftBase = (key, cell) => {
        const { drafts, notebook } = stateRef.current
        return draftsFor(drafts, notebook)[cell?.id] !== undefined ? draftBases.current[key] ?? cell?.source : cell?.source
      }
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
      stateRef.current = { editing, drafts, pageId: view?.notebookId, notebook: draftKey, cells: view?.cells ?? [], batch: view?.batch, t }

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
          setPlan(null)
          setManager(null)
          setCreating(null)
          setFocused(null)
          setEditing(null)
          setHistoryId(null)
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
        draftBases.current = saved.bases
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
        const bases = {}
        for (const [page, entries] of Object.entries(drafts)) {
          for (const id of Object.keys(entries ?? {})) {
            const key = baseKey(page, id)
            bases[key] = draftBases.current[key]
          }
        }
        writeDrafts(sessionId, editing === null && !hasText ? null : { notebook: draftKey, editing, drafts, bases })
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
          const query = notebookRef.current ? 'page=' + encodeURIComponent(notebookRef.current) : ''
          const batch = stateRef.current.batch
          const cursor = batch && 'batch=' + encodeURIComponent([batch.id, batch.ids.length, batch.index, +batch.stopping].join(':'))
          const next = await callHost(sessionId, undefined, panelRevisions.get(sessionId), [query, cursor, fresh === true && 'fresh=1'].filter(Boolean).join('&'))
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
            // A matching cursor omits the list. A newer stream update takes precedence over this poll.
            const sequence = typeof next.runningAll === 'boolean' && next.revision === current.revision &&
              batch === current.batch && (current.runningAll !== next.runningAll || !!next.batch)
            const remote = current.localError !== next.localError || JSON.stringify(current.remote) !== JSON.stringify(next.remote)
            if (!notes && !sequence && !kernel && !remote) return current
            return {
              ...current,
              ...(remote ? { remote: next.remote, localError: next.localError } : {}),
              ...(kernel ? { kernel: next.kernel } : {}),
              ...(notes ? { syncMode: next.syncMode, pendingNotes: next.pendingNotes, notes: next.notes ?? [] } : {}),
              ...(sequence ? { runningAll: next.runningAll, batch: next.batch } : {}),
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
          if (event?.notebookId && event.notebookId !== notebookRef.current) return
          if (event?.type === 'runall' && event.reason === 'changed') setNotice(stateRef.current.t('batchChanged'))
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
          if (event?.type !== 'runall' && typeof event?.revision === 'number') panelRevisions.set(sessionId, event.revision)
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
       * Forms stay open on failure. A modal handles its own errors because the usual banner
       * is behind the backdrop.
       */
      const send = React.useCallback(async (command, label, options) => {
        const silent = options?.silent === true
        if (!silent) setBusy(label)
        try {
          const expectedPage = stateRef.current.pageId
          const guard = expectedPage && !command.notebookId && !command.action.startsWith('discard')
          const next = await callHost(sessionId, guard ? { ...command, expectedPage } : command)
          adopt(next)
          // A command's own answer is the only place a one-off message fits: a kernel verb's
          // result, or the list of things an import could not keep.
          setNotice(typeof next?.message === 'string' && next.message.length > 0 ? next.message : null)
          return true
        } catch (cause) {
          if (options?.onError) options.onError(cause.message)
          else setError(cause.message === 'Too many references. Remove a queued reference first.' ? stateRef.current.t('refFull') : cause.message)
          return false
        } finally {
          if (!silent) setBusy(null)
        }
      }, [sessionId, adopt])
      sendRef.current = send

      const onEdit = React.useCallback((id, source) => {
        setEditing(id)
        setFocused(id)
        const page = stateRef.current.notebook
        if (draftsFor(stateRef.current.drafts, page)[id] === undefined) delete draftBases.current[baseKey(page, id)]
        setDrafts((current) => ({ ...current, [page]: { ...draftsFor(current, page), [id]: draftsFor(current, page)[id] ?? source } }))
      }, [])

      const onDraft = React.useCallback((value) => {
        const { editing: id, notebook: page, cells } = stateRef.current
        const saved = cells.find(cell => cell.id === id)?.source
        if (draftsFor(stateRef.current.drafts, page)[id] === undefined) delete draftBases.current[baseKey(page, id)]
        if (value === saved) delete draftBases.current[baseKey(page, id)]
        else draftBases.current[baseKey(page, id)] ??= saved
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
        const key = baseKey(stateRef.current.notebook, id)
        const base = draftBase(key, cell)
        sendRef.current({ action: 'updateCell', id, source, base }, 'updateCell').then(ok => {
          if (ok) draftBases.current[key] = source
        })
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
        const cell = stateRef.current.cells.find((candidate) => candidate.id === id)
        if (cell?.status === 'running') return
        const keep = options?.keepEditing === true
        if (!keep) setEditing(null)
        const markdown = cell?.kind === 'markdown'
        if (!markdown) {
          setRunningId(id)
          setView((current) => markRunning(current, id))
        }
        // See onCommit: a draft dropped while the editor is open flashes the previous source.
        try {
          const key = baseKey(stateRef.current.notebook, id)
          const base = draftBase(key, cell)
          const ok = await sendRef.current({ action: 'runCell', id, source, base }, 'runCell', { silent: true })
          if (ok) draftBases.current[key] = source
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
      const onCancelQueued = React.useCallback((notebookId, id, ifRevision) =>
        sendRef.current({ action: 'cancelQueued', notebookId, id, ifRevision }, 'cancelQueued'), [])
      const onMove = React.useCallback((id, delta) => { sendRef.current({ action: 'moveCell', id, delta }, 'moveCell') }, [])
      const onClear = React.useCallback((id) => { sendRef.current({ action: 'clearOutput', id }, 'clearOutput') }, [])
      const onReference = React.useCallback((notebookId, id, ifRevision, part) =>
        sendRef.current({ action: 'referenceCell', notebookId, id, ifRevision, part }, 'referenceCell', { silent: true }), [])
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
      const [kernelPanel, setKernelPanel] = React.useState(null)
      const kernelScope = JSON.stringify([sessionId, draftKey, view?.server, view?.kernel?.id])
      React.useEffect(() => { setKernelPanel(current => current?.scope === kernelScope ? current : null) }, [kernelScope])
      const hideTerminal = React.useCallback(() => setTerminal(prev => prev && { ...prev, visible: false }), [])
      const charts = useCharts(sessionId)
      const [historyId, setHistoryId] = React.useState(null)
      const [inspector, setInspector] = React.useState(null)
      const [selectedId, setSelectedId] = React.useState(null)
      const [focused, setFocused] = React.useState(null)
      const [creating, setCreating] = React.useState(null)
      const visible = usePresence(props, view, focused, drafts)
      const [extraTools, setExtraTools] = React.useState(null)
      const [baseline, setBaseline] = React.useState(null)
      const openTools = React.useCallback((tab, target, run) => {
        const cells = stateRef.current.cells
        const valid = c => c.kind === 'code' && c.source.trim()
        const id = cells.find(c => c.id === target && valid(c))?.id ?? cells.find(valid)?.id
        setExtraTools({ scope: kernelScope, tab, target: run ? target : id, run })
      }, [kernelScope])
      React.useEffect(() => {
        if (extraTools && (extraTools.scope !== kernelScope || (props.useTabInfo && !visible))) setExtraTools(null)
      }, [extraTools, kernelScope, visible, props.useTabInfo])
      const [plan, setPlan] = React.useState(null)
      React.useEffect(() => {
        if (plan && (plan.scope !== kernelScope || (props.useTabInfo && !visible))) setPlan(null)
      }, [plan, kernelScope, visible, props.useTabInfo])
      const createLayer = useNativeDialog()
      const createRef = React.useRef(null)
      React.useEffect(() => {
        if (!creating) return
        if (props.useTabInfo && !visible) { setCreating(null); return }
        createRef.current?.select()
      }, [!!creating, visible, sessionId])
      React.useEffect(() => {
        if (busy === null && creating?.error === t('fileExists')) {
          const input = createRef.current
          input?.focus()
          input?.select()
        }
      }, [busy, creating?.error, t])
      const focusCell = React.useCallback((id, code) => {
        setFocused(id)
        if (code) setSelectedId(id)
      }, [])
      const cellList = React.useRef(null)
      const pageKey = JSON.stringify([sessionId, draftKey])
      const tool = inspector?.page === pageKey && inspector?.server === view?.server ? inspector.tool : null
      // Opening an output is a one-shot request. A later run or a switch back to this
      // page must never re-open the sample after the user returned to the list.
      React.useEffect(() => {
        if (inspector && !tool) setInspector(null)
        else if (inspector?.table) setInspector({ ...inspector, table: null })
      }, [inspector, tool])
      const dependencyMode = tool === 'deps' && languageFor(view?.kernel) === 'python'
      const dependencyDrafts = React.useDeferredValue(dependencyMode ? drafts : null) ?? drafts
      // Source edits change the page revision or the draft map. Stream patches do neither.
      const analysis = React.useMemo(() => {
        if (!dependencyMode) return null
        const mine = draftsFor(dependencyDrafts, draftKey)
        const sources = view.cells.map(cell => {
          const source = mine[cell.id]
          return typeof source === 'string' && source !== cell.source ? { ...cell, source, unexecuted: true } : cell
        })
        return { sources, nodes: analyzeDependencies(sources) }
      }, [dependencyMode, pageKey, view?.revision, dependencyDrafts])
      const selected = analysis?.nodes.find(node => node && node.id === selectedId) ??
        analysis?.nodes.find(node => node?.stale) ?? analysis?.nodes.find(Boolean)
      const selectDependency = React.useCallback((id, jump = false) => {
        setSelectedId(id)
        if (jump) {
          setFocused(id)
          const index = stateRef.current.cells.findIndex(cell => cell.id === id)
          cellList.current?.children[index]?.scrollIntoView({ block: 'nearest' })
        }
      }, [])
      const closeInspector = () => setInspector(null)
      const showInspector = React.useCallback((next, table) => {
        setKernelPanel(null)
        setProjectForm(null)
        hideTerminal()
        setNotesOpen(false)
        setSelectedId(stateRef.current.editing)
        setInspector(current => ({ page: pageKey, server: view?.server, tool: next, table,
          request: (current?.request ?? 0) + 1 }))
      }, [pageKey, view?.server, hideTerminal])
      const openTable = React.useCallback(name => showInspector('vars', name), [showInspector])
      const toggleHistory = React.useCallback((id, close = false) =>
        setHistoryId(open => open === id ? null : close ? open : id), [])
      const historyCommand = React.useCallback(command => {
        const { notebook, cells, drafts } = stateRef.current
        const cell = cells.find(item => item.id === command.id)
        if (command.notebookId !== notebook || cell?.rev !== command.ifRevision) return false
        const draft = draftsFor(drafts, notebook)[cell.id]
        if (command.action === 'restoreRun' && draft !== undefined && draft !== cell.source) return false
        return sendRef.current(command, command.action, { silent: true })
      }, [])

      if (view === null && error === null) return h('div', { className: 'dshj-note', role: 'status' }, t('loading'))
      if (view === null) {
        return h('div', { className: 'dshj-root', role: 'region', 'aria-label': t('title') },
          failureNotice(t, error, load))
      }

      const cells = view.cells ?? []
      const pageRunning = cells.some(cell => cell.status === 'running')
      const remote = view.remote
      const projectOpen = remote && projectForm?.id === draftKey && projectForm.server === remote.server
      const remoteLabel = remote && t(({ local: 'remoteLocal', pending: 'remotePending', saving: 'remoteSaving',
        saved: 'remoteSaved', error: 'remoteError', conflict: 'remoteConflict' })[remote.status] ?? 'remoteLocal')
      const dirty = cells.some(cell => (draftsFor(drafts, draftKey)[cell.id] ?? cell.source) !== cell.source)
      const conflict = cells.find(cell => {
        const original = draftBases.current[baseKey(draftKey, cell.id)]
        const draft = draftsFor(drafts, draftKey)[cell.id]
        return draft !== undefined && draft !== cell.source && original !== undefined && original !== cell.source
      })
      const resolveDraft = keep => {
        delete draftBases.current[baseKey(draftKey, conflict.id)]
        if (!keep) forgetDraft(conflict.id)
        else {
          draftBases.current[baseKey(draftKey, conflict.id)] = conflict.source
          setDrafts(current => ({ ...current }))
        }
        setError(null)
      }
      const remoteAction = async (action, extra) => {
        const ok = await send({ action, notebookId: draftKey, server: remote.server, root: remote.root, ...extra }, action)
        if (ok && (action === 'openRemote' || action === 'setProject')) setProjectForm(null)
      }
      const showPlan = (node, upstream) => {
        const mine = draftsFor(drafts, draftKey)
        const rows = cells.flatMap((cell, index) => {
          const source = mine[cell.id] ?? cell.source
          return cell.kind === 'code' && source.trim() ? [{ id: cell.id, index, source, dirty: source !== cell.source }] : []
        })
        const anchor = node?.index ?? cells.findIndex(cell => cell.id === focused)
        const affected = upstream ? upstream.map(n => n.id) : node && [node.id, ...node.affected.map(index => cells[index].id)]
        setPlan({ scope: kernelScope, projectRoot: remote?.root, revision: view.revision, rows, anchor, affected,
          upstream: !!upstream, uncertain: upstream?.some(item => item.uncertain) || analysis?.nodes.some(item => item?.uncertain) })
      }
      const runBatch = (ids, stopOnError) => {
        const selected = ids && new Set(ids)
        const edits = cells.flatMap(cell => {
          if (selected && !selected.has(cell.id)) return []
          const source = draftsFor(drafts, draftKey)[cell.id]
          const base = draftBases.current[baseKey(draftKey, cell.id)] ?? cell.source
          return typeof source === 'string' && source !== cell.source ? [{ id: cell.id, source, base }] : []
        })
        if (ids) {
          if (plan.scope !== kernelScope || plan.projectRoot !== remote?.root || plan.revision !== view.revision || !ids.length) return
          setPlan(null)
          return send({ action: 'runPlan', notebookId: view.notebookId, server: view.server ?? null,
            ...(plan.upstream && { expectedKernelId: view.kernel?.id ?? null }),
            projectRoot: plan.projectRoot, revision: plan.revision, ids, drafts: edits, stopOnError }, 'runPlan')
        }
        if (edits.length && !view.syncMode) return setError(t('restartHost'))
        return send({ action: 'runAll', notebookId: view.notebookId, drafts: edits }, 'runAll')
      }
      const kernel = view.kernel
      const kernelUnavailable = kernel?.state === 'dead' || kernel?.state === 'unavailable'
      const language = languageFor(kernel)
      const busyCell = busy !== null || runningId !== null
      const patchCreate = changes => setCreating(current => current && { ...current, error: null, ...changes })
      const browse = async folder => {
        setManager(null)
        const request = {}
        setCreating(current => ({ root: current?.root, file: current?.file ?? t('untitled'), request, folder }))
        try {
          const result = await callHost(sessionId, undefined, undefined, 'folders=' + encodeURIComponent(folder))
          setCreating(current => current?.request === request ? { ...current, root: result.root, folders: result.folders } : current)
        } catch (cause) {
          setCreating(current => current?.request === request ? { ...current, folders: [], browseError: cause.message } : current)
        }
      }
      const createFile = async path => {
        patchCreate({ error: null })
        const ok = await send({ action: 'newNotebook', path }, 'newNotebook', {
          onError: message => patchCreate({ error: message.startsWith('File already exists.') ? t('fileExists') : message }),
        })
        if (ok) setCreating(null)
      }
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
      const serverLabels = new Map(servers.map(server => [server.key, serverOptionLabel(server)]))
      const currentLabel = [serverLabels.get(boundServer) || boundServer,
        kernelUnavailable ? t('kernelGone') : kernel?.id?.slice(0, 8) || t('noKernel')].filter(Boolean).join(' · ')
      const terminalKey = currentServer && JSON.stringify([sessionId, currentServer.key])
      const mounted = terminalKey && terminal?.key === terminalKey
      const expanded = !!(mounted && terminal.visible)
      const terminalLabel = t(expanded ? 'hideTerminal' : 'terminal')
      const boundLabel = view.serverUrl ?? boundServer ?? ''
      const kernelOpen = !serverOff && kernelPanel?.scope === kernelScope
      const loadKernels = async () => {
        const request = {}
        closeInspector()
        setProjectForm(null)
        setKernelPanel({ scope: kernelScope, request })
        // Only the open menu needs Jupyter sessions. Never poll these with the document.
        const finish = data => setKernelPanel(current => current?.request === request
          ? { ...current, ...data } : current)
        try {
          const response = await fetch(TASK_ROUTE + '?server=' + encodeURIComponent(boundServer), { cache: 'no-store' })
          const data = await response.json()
          if (data.error || data.server !== boundServer || !Array.isArray(data.kernels)) throw new Error(data.error || t('tasksOffline'))
          const items = data.kernels.flatMap(k => (k.notebookPaths ?? []).map(path => ({ id: k.id, name: k.name, state: k.state, path })))
          finish({ items })
        } catch (cause) {
          finish({ error: cause.message || t('tasksOffline') })
        }
      }
      const closeKernels = () => setKernelPanel(null)
      const confirmKernel = async command => {
        const ok = await send({ ...command, notebookId: draftKey, server: boundServer, expectedKernelId: kernel?.id ?? null }, command.action)
        if (ok) closeKernels()
        else if (notebookRef.current === draftKey) await load()
      }
      const kernelText = serverOff
        ? (boundLabel.length > 0 ? `${t('serverNotConnected')} · ${boundLabel}` : t('serverNotConnected'))
        : kernel === undefined || kernel === null
          ? t('noKernel')
          : `${t(kernel.shared ? 'sharedKernel' : 'kernel')} ${kernel.name} · ${kernelUnavailable ? t('kernelGone') : kernel.state} · ${String(kernel.id).slice(0, 8)}`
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
      const inspectButton = (type, glyph) => control({
        type: 'button', className: 'dshj-btn', 'data-tool': type, 'aria-expanded': tool === type,
        title: t(type === 'vars' ? 'varsList' : 'depsTitle'),
        onClick: tool === type ? closeInspector : () => showInspector(type),
      }, icon(glyph, 14), t(type))
      const inspectingBlocked = serverOff || !boundServer || !kernel || kernelUnavailable || pageRunning ||
        view.runningAll || busy === 'restartKernel'
      const references = (view.notes ?? []).filter(note => note.type === 'reference')
      const quoted = new Map()
      for (const note of references) {
        if (note.notebookId === draftKey && !note.runId) {
          const key = note.cellId + ':' + note.rev
          quoted.set(key, (quoted.get(key) || '') + note.part)
        }
      }
      const removeNote = uid => send({ action: 'discardNote', uid }, 'discardNote')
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
              control({
                type: 'button',
                className: 'dshj-btn dshj-new',
                title: t('newNotebookHint'),
                'aria-label': t('newNotebookHint'),
                disabled: busy !== null,
                'aria-haspopup': 'dialog', 'aria-expanded': !!creating,
                onClick: () => creating ? setCreating(null) : browse(''),
              }, t('newNotebook')),
              control({
                type: 'button', className: 'dshj-btn', title: t('manageNotebook'),
                'aria-label': t('manageNotebook'), 'aria-expanded': managing,
                disabled: busy !== null,
                onClick: () => { setCreating(null); setManager(managing ? null : { notebook, notebookId: draftKey, name: notebook }) },
              }, icon('more'))),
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
                ? control({
                  type: 'button',
                  className: 'dshj-btn dshj-stop',
                  title: t('stopRunAllHint'),
                  onClick: () => send({ action: 'interrupt' }, 'interrupt'),
                }, icon('stop', 14), t('stopRunAll'))
                : control({
                  type: 'button',
                  className: 'dshj-btn dshj-btn-primary',
                  title: t('runAllHint'),
                  disabled: busy !== null || pageRunning || cells.every((cell) => cell.kind !== 'code'),
                  onClick: () => runBatch(),
                }, icon('play', 14), t('runAll')),
              !view.runningAll && control({ type: 'button', className: 'dshj-btn dshj-tool', title: t('runPlan'),
                'aria-label': t('runPlan'), 'aria-haspopup': 'dialog',
                disabled: busy !== null || pageRunning || !cells.some(cell =>
                  cell.kind === 'code' && (draftsFor(drafts, draftKey)[cell.id] ?? cell.source).trim()),
                onClick: () => showPlan() }, icon('down', 15)),
              control({ type: 'button', className: 'dshj-btn', disabled: busy !== null, onClick: () => send({ action: 'addCell' }, 'addCell') }, t('addCell'))),
            h('div', { className: 'dshj-group dshj-execution' },
              actionButton('stop', t('interrupt'), () => send({ action: 'interrupt' }, 'interrupt'), kernel == null || kernelUnavailable),
              actionButton('restart', t(kernel?.shared ? 'kernelRestartHelp' : 'restart'),
                () => send({ action: 'restartKernel' }, 'restartKernel'), busy !== null || !!kernel?.shared),
              actionButton('clearAll', t('clearEvery'), () => send({ action: 'clearAllOutputs' }, 'clearAllOutputs'), busy !== null || pageRunning || !!view.runningAll)),
            h('div', { className: 'dshj-group dshj-files' },
              actionButton('profile', t('notebookTools'), () => openTools('changes', focused)),
              // A link, not a button: the browser's own save dialog and the server's file name.
              h('a', {
                className: 'dshj-btn dshj-tool',
                href: `${DOWNLOAD_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`,
                download: '',
                title: t('exportHint'),
                'aria-label': t('exportIpynb'),
              }, icon('export')),
              control({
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
        conflict && h('div', { className: 'dshj-notes', role: 'alert' },
          t('cellLabel'), ' ', cells.indexOf(conflict) + 1, ' · ', t('changedElsewhere'),
          h('pre', { className: 'dshj-preview' }, conflict.source),
          control({ type: 'button', className: 'dshj-btn', onClick: () => resolveDraft(false) }, t('useSaved')),
          control({ type: 'button', className: 'dshj-btn', onClick: () => resolveDraft(true) }, t('keepDraft'))),
        view.path && h('div', { className: 'dshj-file-path', title: view.path }, pathLabel(view.path)),
        view.localError && failureNotice(t, view.localError),
        creating && createDialog(t, createLayer, createRef, creating, patchCreate, browse, createFile, () => setCreating(null), busy !== null),
        extraTools?.scope === kernelScope && h(NotebookTools, {
          key: kernelScope, t, view, initial: extraTools, close: () => setExtraTools(null), dirty, showPlan,
          locked: busy !== null || !!view.runningAll || pageRunning, send,
        }),
        plan && h(RunPlan, { t, plan, submit: runBatch, close: () => setPlan(null), busy: busy !== null,
          stale: plan.revision !== view.revision || plan.scope !== kernelScope || plan.projectRoot !== remote?.root || !!view.runningAll || pageRunning }),
        (pageRunning || view.batch) && h(RunQueue, { t, cells, batch: view.batch, notebookId: draftKey,
          onCancelQueued, busy: busy !== null, send }),
        managing ? h('div', {
          className: 'dshj-notes dshj-manage', role: 'region', 'aria-label': t('manageNotebook'),
          onKeyDown: event => {
            if (!event.isComposing && event.key === 'Escape') setManager(null)
          },
        },
        manager.deleting ? confirmation(t, t('confirmNotebookDelete') + ' · ' + notebook, t('confirmDelete'),
          () => setManager(null), () => manage('deleteNotebook', { confirm: true }), busyCell || pageRunning,
          () => h('span', { role: 'alert' }, notebook, ' · ', t('confirmDelete')))
          : textInput({
            className: 'dshj-input', 'aria-label': t('renameNotebook'), maxLength: 40,
            value: manager.name, onChange: event => setManager({ ...manager, name: event.target.value }),
            onKeyDown: event => {
              if (!event.isComposing && event.key === 'Enter' && !busy && manager.name.trim()) {
                event.preventDefault()
                manage('renameNotebook', { name: manager.name })
              }
            },
          }),
        manager.deleting ? null : control({
          type: 'button', className: 'dshj-btn', disabled: !!busy || !manager.name.trim() || manager.name.trim() === notebook,
          onClick: () => manage('renameNotebook', { name: manager.name }),
        }, t('renameNotebook')),
        manager.deleting ? null : control({
          type: 'button', className: 'dshj-btn', disabled: !!busy, onClick: () => manage('closeNotebook'),
        }, t('closeNotebook')),
        control({
          type: 'button', className: 'dshj-btn dshj-delete',
          disabled: busyCell || pageRunning,
          onClick: () => manager.deleting ? manage('deleteNotebook', { confirm: true }) : setManager({ ...manager, deleting: true }),
        }, t(manager.deleting ? 'confirmNotebookDelete' : 'deleteNotebook')),
        control({ type: 'button', className: 'dshj-btn', onClick: () => setManager(null) }, t('cancel'))) : null,
        notesOpen
          ? h('div', { className: 'dshj-notes', role: 'region', 'aria-label': notesHeading },
            h('div', { className: 'dshj-notes-head' },
              h('span', null, notesHeading),
              sync?.button,
              hasNotes && control({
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
            (references.length > 0 || view.syncMode === 'off') && h('p', { className: 'dshj-sync-warning' }, t('refHelp')),
            (view.notes ?? []).map((note, index) => h('div', {
              key: note.key ?? `note-${index}`,
              className: 'dshj-note-row',
            }, noteLabel(t, note), note.uid ? actionButton('remove', t('removeNote') + ' ' + (index + 1),
              () => removeNote(note.uid)) : null)),
            preview?.key === previewKey && preview.text
              ? h('div', null, t('previewText'), h('pre', { className: 'dshj-preview' }, preview.text)) : null)
          : null,
        error !== null ? failureNotice(t, error) : null,
        notice !== null
          ? h('div', { className: 'dshj-notice', role: 'status' },
            h('span', null, notice),
            control({ type: 'button', className: 'dshj-btn', onClick: () => setNotice(null) }, t('dismiss')))
          : null,
        h('div', { className: 'dshj-cells', role: 'list', ref: cellList },
          cells.length === 0 ? h('div', { className: 'dshj-note' }, t('empty')) : null,
          cells.map((cell, index) => h(Cell, {
            key: cell.id,
            cell,
            charts, chartPage: notebook, renderFactorySlot: props.renderFactorySlot, useContextMenu: props.useContextMenu,
            focusCell, focused: focused === cell.id,
            selectDependency: analysis ? selectDependency : undefined,
            selected: cell.id === selected?.id, stale: analysis?.nodes[index]?.stale,
            openTable: !inspectingBlocked && cell.outputs?.some(output => output.type === 'html') ? openTable : undefined,
            sessionId, server: boundServer, kernelId: kernel?.id, currentLabel,
            serverLabel: serverLabels.get(cell.runServer) || cell.runServer,
            openTools, historyOpen: historyId === cell.id, toggleHistory, historyCommand,
            historyLocked: !!view.runningAll,
            historyReferences: historyId === cell.id ? references : undefined,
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
            onCancelQueued,
            onInsert,
            onDelete,
            onMove,
            onClear,
            notebookId: draftKey,
            quoted: quoted.get(cell.id + ':' + cell.rev),
            onReference,
            onKind,
            diffOpen: diffId === cell.id,
            onToggleDiff,
            onAcceptDiff,
            onRevertDiff,
          }))),
        projectOpen ? h('div', { className: 'dshj-notes dshj-project-panel', role: 'region', 'aria-label': t('projectTitle') },
          remote.root && projectForm.root === remote.root && !serverOff && (!props.useTabInfo || visible) && h(ProjectFiles, {
            key: JSON.stringify([sessionId, draftKey, remote.server, remote.root]),
            t, sessionId, notebookId: draftKey, server: remote.server, root: remote.root, busy: !!busy,
            canRead: !kernel?.shared && language === 'python', send, setProjectForm, setNotice,
          }),
          h('small', null, t(kernel?.shared ? 'kernelProject' : 'projectHelp')),
          textInput({ className: 'dshj-input', 'aria-label': t('projectPath'), value: projectForm.root,
            onChange: e => setProjectForm({ ...projectForm, root: e.target.value }) }),
          control({ type: 'button', className: 'dshj-btn', disabled: !!busy || !projectForm.root.trim(),
            onClick: () => remoteAction('setProject', { path: projectForm.root }) }, t('setProject')),
          textInput({ className: 'dshj-input', 'aria-label': t('remoteFile'), placeholder: remote.root + '/notebooks/main.ipynb',
            value: projectForm.file, onChange: e => setProjectForm({ ...projectForm, file: e.target.value }) }),
          control({ type: 'button', className: 'dshj-btn', disabled: !!busy || !projectForm.file.trim(),
            onClick: () => remoteAction('openRemote', { path: projectForm.file }) }, t('openRemote')),
          h('div', null, pathLabel(remote.path ?? remote.copyRoot ?? remote.root), remote.error ? ' · ' + remote.error : '', dirty ? ' · ' + t('projectDraft') : ''),
          control({ type: 'button', className: 'dshj-btn dshj-btn-primary', disabled: !!busy || dirty || !remote.root || remote.status === 'saving',
            onClick: () => remoteAction('saveRemote', { copy: remote.status === 'conflict' }) },
          t(remote.status === 'conflict' ? 'copyRemote' : 'saveRemote')),
          control({ type: 'button', className: 'dshj-btn', onClick: () => setProjectForm(null) }, t('cancel'))) : null,
        h('div', { className: 'dshj-inspect-bar' },
          remote ? control({ type: 'button', className: 'dshj-project', 'aria-label': t('projectTitle') + ' · ' + remoteLabel,
          'aria-expanded': String(!!projectOpen), title: remote.path ?? remote.root,
          onClick: () => {
            closeKernels()
            closeInspector()
            setProjectForm(projectOpen ? null : { id: draftKey, server: remote.server, root: remote.root, file: '' })
          } },
          icon('folder', 14), h('span', null, remote.root),
          h('span', { role: 'status', className: ['conflict', 'error'].includes(remote.status) ? 'dshj-server-off' : '' }, remoteLabel)) : null,
          inspectButton('vars', 'variables'), inspectButton('deps', 'links'),
          tool && actionButton('x', t('close'), closeInspector)),
        tool && h(InspectionPane, { t, title: t(tool === 'vars' ? 'varsList' : 'depsTitle'), close: closeInspector },
          tool === 'deps' ? h(DependencyPanel, { t, analysis, active: selected, select: selectDependency, onPlan: showPlan, onRecover: openTools,
            locked: busy !== null || view.runningAll || pageRunning || drafts !== dependencyDrafts })
            : inspectingBlocked ? h('div', { className: 'dshj-var-message', role: 'status' },
              t(serverOff || !boundServer ? 'serverNotConnected' : kernelUnavailable ? 'kernelGone' : !kernel ? 'varsIdle' : 'varsBusy'))
              : h(VariableBrowser, { key: JSON.stringify([kernelScope, inspector.request]), t, sessionId, notebookId: draftKey,
                server: boundServer, kernelId: kernel.id, initialTable: inspector.table,
                baseline: baseline?.scope === kernelScope ? baseline : null,
                pin: point => setBaseline(point && { ...point, scope: kernelScope }),
                insert: (source, onError) => send({ action: 'addCell', notebookId: draftKey, server: boundServer,
                  kernelId: kernel.id, source, kind: 'code' }, 'addCell', { onError }) })),
        mounted ? h(TerminalPane, {
          key: terminalKey, t, server: currentServer.key, visible: expanded, hide: hideTerminal,
        }) : null,
        charts?.active && h(ChartWorkspace, { t, charts }),
        references.length > 0 && !notesOpen && h('div', { className: 'dshj-refs', role: 'group', 'aria-label': t('refQueue') },
          icon('quote', 14), references.map(note => {
            const label = noteLabel(t, note)
            const part = t('refShort').split('|')[['source', 'output', 'error'].indexOf(note.part)] || t(REF_LABEL[note.part])
            const brief = note.part === 'experiment' ? label : [note.notebookId !== draftKey && note.page, '#' + (note.index + 1), part,
              note.runId && (Number.isInteger(note.count) ? 'In[' + note.count + ']' : t('runHistoryShort'))].filter(Boolean).join(' ')
            return h('span', { className: 'dshj-ref', key: note.uid },
              control({ type: 'button', title: label + ' · ' + t('refHint'), 'aria-label': label, onClick: () => setNotesOpen(true) }, brief),
              control({ type: 'button', title: t('removeNote'), 'aria-label': t('removeNote') + ' ' + label,
                onClick: () => removeNote(note.uid) }, icon('x', 13)))
          })),
        kernelOpen && kernelSelector({
          t, panel: kernelPanel, kernel, pages: view.kernelPages ?? [notebook],
          locked: busyCell || !!view.runningAll || pageRunning,
          refresh: loadKernels, close: closeKernels, confirm: confirmKernel,
          select: pending => setKernelPanel(current => current && { ...current, pending }),
        }),
        h('div', { className: 'dshj-status' },
          control({
            type: 'button', className: 'dshj-btn dshj-tool', 'data-tool': 'terminal',
            title: terminalLabel, 'aria-label': terminalLabel, 'aria-expanded': expanded, disabled: !terminalKey,
            onClick: () => { closeInspector(); setTerminal({ key: terminalKey, visible: !expanded }) },
          }, icon('terminal')),
          charts?.pins.length > 0 && control({
            type: 'button', className: 'dshj-btn dshj-chart-count', 'aria-label': t('pinnedCharts'),
            title: t('pinnedCharts'), onClick: () => charts.open('compare'),
          }, icon('pin', 14), charts.pins.length),
          !boundServer || serverOff ? h('span', {
            className: serverOff ? 'dshj-kernel dshj-server-off' : 'dshj-kernel', title: kernelText, role: 'status',
          }, kernelText) : control({
            type: 'button', className: 'dshj-kernel', 'aria-expanded': kernelOpen,
            'aria-label': t('chooseKernel') + ' · ' + kernelText,
            title: [t('chooseKernel'), kernelText, kernel?.path].filter(Boolean).join(' · '),
            onClick: kernelOpen ? closeKernels : loadKernels,
          },
            stateDot(kernelUnavailable || !kernel ? 'stopped' : busyCell ? 'busy' : kernel.state, {
              'data-ready': String(!!kernel && !kernelUnavailable),
              'data-busy': String(busyCell || kernel?.state === 'busy'),
            }),
            h('span', null, kernelText), icon(kernelOpen ? 'up' : 'down', 13)),
          (view.pendingNotes ?? 0) > 0
            ? pill({
              type: 'button',
              className: 'dshj-sync',
              title: t('syncHint'),
              'aria-expanded': String(notesOpen),
              onClick: () => setNotesOpen((open) => !open),
            }, `${view.pendingNotes} ${t('syncLabel')}`)
            : pill({ type: 'button', className: 'dshj-sync dshj-sync-settings', title: t('syncMode'),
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
      return control({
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

    function TaskPreview({ t, renderFactorySlot, page, server, serverName, owner, close, navigate, canOpen }) {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [wide, setWide] = React.useState(false)
      const [copied, setCopied] = React.useState(null)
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
        try { await writeClipboard(value); setCopied({ value, seq: Date.now() }) }
        catch { setError(t('copyFailed')) }
      }
      const remote = data?.remote
      const info = (label, value, copyable) => value && h('div', { className: 'dshj-preview-info' },
        h('span', null, t(label)), h('span', null, value),
        copyable && control({ className: 'dshj-task-link', onClick: () => copy(value) }, t(copied?.value === value ? 'taskCopied' : 'taskCopy')))
      const btn = (key, onClick, disabled, glyph) => control({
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
          copied && successToast(renderFactorySlot, t('taskCopied'), copied.seq, () => setCopied(null)),
          data && h('details', null,
            h('summary', null, t('taskDetails') + ' · ' + t(data.live ? 'taskLive' : 'taskMirror')),
            info('taskServer', serverName), info('taskProject', owner.path, true),
            info('projectPath', remote?.root, true), info('remoteFile', remote?.path, true),
            info('taskSession', session, true), info('kernel', page.kernelId, true),
            remote && h('div', null, t(({ saved: 'remoteSaved', pending: 'remotePending', saving: 'remoteSaving',
              error: 'remoteError', conflict: 'remoteConflict' })[remote.status] || 'remoteLocal'))),
          data?.changed || remote?.status === 'conflict' ? h('div', { role: 'status' }, t('taskChanged')) : null,
          Object.keys(drafts).length ? h('div', null, t('taskDrafts')) : null,
          error && failureNotice(t, error)),
        h('div', { className: 'dshj-preview-body', ref: body },
          !data ? !error && t('loading') : !data.total ? t('empty') : data.cells.map((cell, i) =>
            h('article', { key: cell.id, 'data-running': cell.status === 'running' },
              h('div', { className: 'dshj-preview-index' }, '#' + (data.start + i + 1),
                cell.status === 'running' ? ' · ' + phaseLabel(t, cell.phase) : cell.executionCount != null ? '  [' + cell.executionCount + ']' : '',
                cell.unexecuted ? ' · ' + t('unexecuted') : ''),
              cell.kind === 'markdown' ? h(Markdown, { t, source: previewMarkdown(cell.source) })
                : codeView(t, cell.source, lang),
              cell.outputs.length ? h('div', { className: 'dshj-preview-output' },
                cell.outputs.map((output, key) => h(Output, { key, output, t, renderFactorySlot, preview: true }))) : null,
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

    function TaskManager({ t, host, edits, renderFactorySlot }) {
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
      const [success, setSuccess] = React.useState(null)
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
          setSuccess(Date.now())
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
      const stateLabel = state => ({ sharedBusy: t('taskSharedBusy'), busy: t('running'), queued: t('runQueued'),
        preparing: t('runPrep'), executing: t('runActive'), idle: t('taskIdle'), starting: t('taskStarting'),
        restarting: t('taskStarting'), dead: t('taskStopped') })[state] ?? (state || t('taskStopped'))
      const button = (label, onClick, inactive, style = '', glyph) => control({
        type: 'button', className: 'dshj-btn ' + style, disabled: !!inactive, onClick,
      }, glyph ? icon(glyph, 14) : null, label)
      const ask = (key, title, message, command) => setPending({ key, title, message, command: { ...command, server: selected } })
      const confirm = pending && confirmation(t, pending.title, pending.message, () => setPending(null),
        () => send(pending.command), busy, () => h('div', { className: 'dshj-task-confirm', role: 'alertdialog', 'aria-label': pending.title },
        h('strong', null, pending.title), h('div', null, pending.message),
        h('div', { className: 'dshj-task-actions' },
          button(t('cancel'), () => setPending(null)),
          button(t('taskConfirm'), () => send(pending.command), busy, 'dshj-btn-primary'))))
      const row = (key, glyph, title, details, state, actions, ownerLink) => h('div', { className: 'dshj-task-row', key, 'data-selected': preview === key },
        h('span', { className: 'dshj-task-glyph', 'data-kind': glyph }, icon(glyph, 18)),
        h('div', { className: 'dshj-task-copy' }, h('strong', null, title), ownerLink, h('div', null, details)),
        h('span', { className: 'dshj-task-state', 'data-state': state ?? 'stopped' }, stateDot(state), stateLabel(state)),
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
        const link = control({ className: 'dshj-task-link', onClick: show, title: t('taskPreview'), disabled: !!pending }, page.name)
        const ownerLink = control({ className: 'dshj-task-link dshj-owner', disabled: !canOpen(owner),
          title: [owner.path, owner.title, session].filter(Boolean).join(' · '), onClick: () => navigate(page, false) },
          icon('folder', 13), h('span', null, owner.label))
        const actions = [control({ className: 'dshj-btn', onClick: show, title: t('taskPreview'),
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
        notebookRows.push(row(key, 'notebook', link, details, running ? page.phase || 'busy' : page.state === 'busy' ? 'sharedBusy' : page.state, actions, ownerLink))
      }
      const kernelRows = []
      for (const kernel of kernels) {
        const owners = pages.filter(page => page.kernelId === kernel.id).map(page => page.name + ' · ' + ownerFor(page).label)
        const names = [...kernel.paths, ...owners]
        if (!matches([...names, kernel.name, kernel.id, kernel.state])) continue
        const title = kernel.name + ' · ' + kernel.id.slice(0, 8)
        const detail = [names.join(', '), kernel.connections != null && kernel.connections + ' ' + t('taskClients'),
          kernel.lastActivity && new Date(kernel.lastActivity).toLocaleString()].filter(Boolean).join(' · ')
        const kernelAction = (action, label, hint) => button(t(label), () => ask(kernel.id, title,
          [t(hint), names.join(', ')].filter(Boolean).join(' '), { action, kernelId: kernel.id }), disabled,
        action === 'shutdown' ? 'dshj-task-danger' : '')
        kernelRows.push(row(kernel.id, 'server', title, detail, kernel.state, [
          kernelAction('interrupt', 'interrupt', 'taskInterruptHint'),
          kernelAction('restart', 'restart', 'taskRestartHint'),
          kernelAction('shutdown', 'taskShutdown', 'taskShutdownHint'),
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
        h('span', { className: 'dshj-task-glyph' }, h(JupyterIcon, { size: 23 })),
        h('h1', null, t('taskTitle')))
      // An expired credential must be editable even when the task list cannot load.
      if (target) return h('main', { className: 'dshj-root dshj-tasks', 'aria-label': t('taskTitle') },
        h('div', { className: 'dshj-task-content' },
          h(ServerEditor, { key: target.id, t, target, heading, close: (key, saved) => {
            if (edits.getSnapshot() !== target) return
            setSuccess(saved ? Date.now() : null)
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
            h('label', null, icon('search', 16), textInput({ type: 'search', className: 'dshj-input', 'aria-label': t('taskSearch'), placeholder: t('taskSearch'),
              value: filter, onChange: e => setFilter(e.target.value) }))),
          hosts.list,
          error || data?.error ? h('div', { role: 'alert', className: 'dshj-err' }, error || data.error)
            : !data ? h('div', { role: 'status' }, t('loading'))
              : !servers.length ? h('p', null, t('taskNoServer')) : null,
          busy ? h('div', { role: 'status', className: 'dshj-note' }, t('taskWorking')) : null,
          confirm,
          success && successToast(renderFactorySlot, t('taskSuccess'), success, () => setSuccess(null)),
          data?.server && !data.error ? h('div', null,
            section('taskBooks', notebookRows, 'taskNoBooks'),
            section('taskKernels', kernelRows, 'taskNoKernels',
              specs.length ? h('div', { className: 'dshj-task-actions dshj-task-new' },
              kernelTypes.button,
              button(t('taskNew'), () => send({ action: 'newKernel', server: selected, name: kernelName }), disabled, '', 'plus')) : null, kernelTypes.list))
            : null),
        current && h(TaskPreview, { key: preview, page: current, server: selected, t, renderFactorySlot,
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
      }, JupyterIcon))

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
