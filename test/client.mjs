/**
 * Tests for the browser half of the plugin.
 *
 * There is no browser automation in this environment, so this file runs `lib/client.js` the way the
 * page's module table does: it installs a fake `window.__ModuleLoader__`, materializes the factory
 * with a minimal React, and renders the panel with a tiny hook harness. That catches the failures
 * that would otherwise only show up in the browser console — a bad registration, a missing
 * translator, an undefined reference inside a render path, a broken click handler.
 *
 * What it cannot prove is layout, styling, or interaction feel; those need a human looking at the
 * page.
 *
 *   node test/client.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

let passed = 0
const failures = []

/**
 * Run one named check, recording failures instead of aborting the run.
 *
 * Awaited by every caller: a sync-only helper would report an async body as passing even when its
 * assertion rejected.
 */
async function check(label, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok  ${label}`)
  } catch (error) {
    failures.push({ label, error })
    console.log(`FAIL  ${label}\n      ${error?.message ?? error}`)
  }
}

/** Collect every host element in a rendered tree, depth-first, flattening nested child arrays. */
function flatten(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out)
    return out
  }
  if (node === null || node === undefined || typeof node !== 'object') return out
  out.push(node)
  const children = node.props?.children
  for (const child of Array.isArray(children) ? children : [children]) flatten(child, out)
  return out
}

/** Every element rendered by a component type. */
function findAll(tree, type) {
  return flatten(tree).filter((node) => node.type === type)
}

/** Find the first element of a component type, so its own render can be inspected. */
function findComponent(tree, predicate) {
  return flatten(tree).find((node) => typeof node.type === 'function' && predicate(node.props ?? {}))
}

/**
 * Render every output element of a cell tree.
 *
 * The harness does not run React, so a child component stays an element until it is called. Output
 * is hook-free, which makes rendering it here exact rather than approximate.
 */
function renderOutputs(tree) {
  return flatten(tree)
    .filter((node) => typeof node.type === 'function' && node.props?.output !== undefined)
    .flatMap((node) => flatten(node.type(node.props)))
}

/** All text under a rendered node, the way the browser would concatenate it. */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

/** Minimal DOM so the bundle's style injection has somewhere to go. */
function installDom() {
  const head = { children: [], appendChild(node) { head.children.push(node) } }
  globalThis.document = {
    head,
    querySelector: (selector) => (head.children.length > 0 && selector.includes('dsh-jupyterlab') ? head.children[0] : null),
    createElement: (tag) => ({
      tag,
      textContent: '',
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value },
    }),
  }
  return head
}

/** React stand-in: elements are plain objects, hooks are a single-pass render harness. */
function makeReact(slots) {
  let index = 0
  const effects = []
  return {
    effects,
    Component: class {},
    reset() { index = 0; effects.length = 0 },
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useRef: (initial) => ({ current: initial ?? null }),
    useId: () => ':test:',
    useEffect: (fn) => { effects.push(fn()) },
    // The real component tree bails out of re-rendering on equal props; here the memo wrapper is
    // transparent, so the render paths stay directly callable from the tests.
    memo: (component) => component,
    useState(initial) {
      const slot = index
      index += 1
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial
      return [slots[slot], (value) => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value }]
    },
    useCallback: (fn) => fn,
    useDeferredValue: value => value,
    useMemo: (fn) => fn(),
    useSyncExternalStore: (_, read) => read(),
  }
}

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/**
 * Materialize the bundle exactly as a page load does, with its own module instance.
 * @returns The materialized exports plus everything its `apply` registered.
 */
function loadBundle(ui) {
  const head = installDom()
  let registration
  globalThis.window = { __ModuleLoader__: { load: (spec) => { registration = spec } } }
  // Exercise internal components without exporting them from the installed bundle.
  let analyze, grid, profile, features
  // eslint-disable-next-line no-eval
  eval(source.replace('return { inject, apply }', 'features = { recoveryPlan, recipeCode, reportText, ProfileComparison, Recipe, Resources }; analyze = analyzeDependencies; grid = DataGrid; profile = DataProfile; return { inject, apply }'))
  const slots = []
  const React = makeReact(slots)
  const bundle = registration.factory((name) => {
    if (name === 'react') return React
    if (ui && name === '@deepseek-ai/dsh-client-ui-primitives/client') return ui
    throw new Error(`the bundle required "${name}", which is not in the page's module table`)
  })
  const registered = { locales: [], tabTypes: [], slots: [], effects: [] }
  const opened = []
  const ctx = {
    effect: (fn, label) => { registered.effects.push(label); const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    locale: {
      register: (ns, dicts) => { registered.locales.push({ ns, dicts }); return () => {} },
      bind: (ns) => (key) => `${ns}.${key}`,
    },
    sidebarRightTabs: { register: (definition) => { registered.tabTypes.push(definition); return () => {} } },
    sidebarRight: { openTab: (kind) => { opened.push(kind) } },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (spec, Component) => { registered.slots.push({ spec, Component }); return () => {} },
    },
  }
  bundle.apply(ctx)
  const component = (name) => registered.slots.find((entry) => entry.spec.name === name)?.Component
  return { registration, bundle, registered, opened, React, slots, head, component, ctx, analyze, grid, profile, features }
}

/** A view payload shaped exactly like the host's. */
function viewOf(cells, extra = {}) {
  return {
    syncMode: 'smart',
    sessionId: 's1',
    revision: 3,
    path: null,
    // A session holds a desk of notebooks; the view always names the page it is showing.
    notebook: 'main',
    notebooks: ['main'],
    cells,
    kernel: { id: 'kernel-abcd1234', name: 'python3', state: 'idle' },
    ...extra,
  }
}

/** One cell payload. */
function cellOf(overrides = {}) {
  return {
    id: 'c1',
    kind: 'code',
    source: 'print(1)',
    rev: 1,
    status: 'idle',
    executionCount: 2,
    durationMs: 1,
    outputs: [],
    error: null,
    ...overrides,
  }
}

/** Let queued promises settle, so an effect's async work lands in the harness slots. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A stand-in for the page's `EventSource`, recording every stream the panel opens. */
function installEventSource() {
  const instances = []
  class FakeEventSource {
    constructor(url) {
      this.url = String(url)
      this.closed = false
      this.onopen = null
      this.onmessage = null
      this.onerror = null
      instances.push(this)
    }

    close() { this.closed = true }

    /** Deliver one server frame. */
    emit(payload) { this.onmessage?.({ data: JSON.stringify(payload) }) }

    /** Pretend the connection came up. */
    open() { this.onopen?.({}) }
  }
  globalThis.EventSource = FakeEventSource
  return { instances, restore: () => { delete globalThis.EventSource } }
}

/**
 * A recording `fetch`, so a click can be inspected without a host.
 *
 * Answers with the view it was given, at a revision high enough to pass the panel's "older than
 * what I already have" guard — the guard is module-level state shared by every test in this file.
 */
function installFetch(view) {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const command = options.body === undefined ? null : JSON.parse(options.body)
    calls.push({ url: String(url), command })
    return { status: 200, json: async () => ({ ...view, ...(command && String(url).endsWith('/tasks') ? { ok: true } : {}), revision: (view.revision ?? 0) + (calls.length) }) }
  }
  return { calls, restore: () => { delete globalThis.fetch } }
}

/** A stand-in for the tab's `sessionStorage`, which a draft is written to. */
function installSessionStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  globalThis.sessionStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
  }
  return { map, restore: () => { delete globalThis.sessionStorage } }
}

/**
 * Render the panel with a primed view, then render one of its cells directly.
 * @returns The cell's rendered tree.
 */
function renderCell(page, cell = cellOf(), channel = {}) {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cell])
  const tree = Notebook({ sessionId: 's1', t: (key) => key, ...channel })
  const node = findComponent(tree, (props) => props.cell?.id === cell.id)
  assert.ok(node !== undefined, 'the cell element must appear in the panel tree')
  page.React.reset()
  return node.type(node.props)
}

console.log('client bundle')

const page = loadBundle()

await check('it registers under the package name the host declares', () => {
  assert.equal(page.registration.id, '@local/dsh-jupyterlab')
  assert.equal(typeof page.registration.factory, 'function')
})
await check('it materializes to a cordis plugin and requires only seeded modules', () => {
  assert.deepEqual(Object.keys(page.bundle).sort(), ['apply', 'inject'])
  assert.deepEqual(page.bundle.inject, ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'])
})

console.log('\nregistrations')

await check('apply() runs without throwing and injects its stylesheet once', () => {
  assert.equal(page.head.children.length, 1, 'expected exactly one <style> tag')
  assert.equal(page.head.children[0].tag, 'style')
  assert.match(page.head.children[0].textContent, /--dsw-alias-label-primary/, 'styles must use theme tokens')
  assert.doesNotMatch(page.head.children[0].textContent, /#[0-9a-fA-F]{3,6}\b/, 'no hard-coded colours in the chrome')
})
await check('a refreshed factory updates stale CSS without adding a second stylesheet', () => {
  const style = page.head.children[0]
  const expected = style.textContent
  style.textContent = 'previous version'
  const isolated = { ...page.ctx, locale: { ...page.ctx.locale, register: () => () => {} },
    sidebarRightTabs: { register: () => () => {} }, slots: { ...page.ctx.slots, register: () => () => {} } }
  page.registration.factory(() => page.React).apply(isolated)
  assert.equal(style.textContent === expected, true)
  assert.equal(page.head.children.length, 1)
})
await check('it registers both dictionaries with every key the UI asks for', () => {
  assert.equal(page.registered.locales.length, 1)
  assert.equal(page.registered.locales[0].ns, 'jupyterlab')
  assert.deepEqual(Object.keys(page.registered.locales[0].dicts).sort(), ['en', 'zh'])
  const english = page.registered.locales[0].dicts.en
  const chinese = page.registered.locales[0].dicts.zh
  const keys = ['wrap', 'unwrap', 'footnotes', 'imageActions', 'taskSuccess', 'copyValue', 'copyPath', 'copyPretty', 'copyCompact',
    'title', 'cellCount', 'cellSingle', 'open', 'openLabel', 'addCell', 'run', 'runHint', 'remove', 'up', 'down', 'done', 'restart', 'interrupt', 'clearOutputs', 'loading', 'retry', 'noKernel', 'running', 'placeholder', 'notesTitle', 'discardNotes', 'agent', 'agentCell', 'runAll', 'runAllHint', 'stopRunAll', 'stopRunAllHint', 'exportIpynb', 'exportHint', 'importIpynb', 'importHint', 'importBad', 'insertBelow', 'showMore', 'showLess', 'dismiss', 'cellLabel', 'outputLabel', 'toCode', 'toMarkdown', 'editorHint', 'changed', 'changedByAgent', 'keepChange', 'undoChange',
    'refSource', 'refOutput', 'refError', 'refSave', 'refHint', 'refQueue', 'refQueued', 'refHelp',
    'refShort', 'refFull', 'kernelProject',
    'runQueued', 'runPrep', 'runActive', 'runDone', 'runWait', 'runDuration', 'runFrom', 'runHere',
    'runHistory', 'runHistoryShort', 'runMissing', 'runSource', 'runResult', 'runCopy', 'runClear',
    'runCopyHint', 'runClearHint', 'runShortened', 'runSave', 'runUnknown', 'runCodeQuote', 'runSame',
    'pinnedCharts', 'enlargeChart', 'pinChart', 'unpinChart', 'chartsFull', 'chart', 'chartMissing', 'zoomIn', 'zoomOut', 'fitChart',
    'vars', 'deps', 'inspectHeight', 'varsSearch', 'varsApply', 'varsRefresh', 'varsName', 'varsType', 'varsSize',
    'varsView', 'varsTable', 'varsNext', 'varsPrev', 'varsBack', 'varsSample', 'varsNone', 'varsMiss', 'varsNoValue',
    'varsBusy', 'varsWait', 'varsIdle', 'varsLanguage', 'varsChanged', 'varsGone', 'varsNotTable', 'varsLarge',
    'varsTimeout', 'varsLimit', 'varsFailed', 'varsLimited', 'varsList', 'depsTitle', 'depsPick', 'depsHere',
    'depsIn', 'depsOut', 'depsMore', 'depsDefines', 'depsEmpty', 'depsNone', 'depsJump', 'depsEstimate',
    'depsWarn', 'depsStale', 'depsNotPython',
    'gridReload', 'gridCopy', 'gridExpand', 'gridShrink', 'gridFilter', 'gridColumn', 'gridApply', 'gridClear',
    'gridAsc', 'gridDesc', 'gridUnsort', 'gridReset', 'gridIndex', 'gridRows', 'gridCols', 'gridPrev', 'gridNext',
    'gridLeft', 'gridRight', 'gridEmpty', 'gridNull', 'gridCopyFail', 'gridLoading', 'gridShort',
    'notebookTools', 'changes', 'experiments', 'resources', 'exportReport', 'recovery', 'runUpstream', 'diagnose',
    'undoRound', 'quoteExperiment', 'useValues', 'queueFix', 'transform', 'insertRecipe', 'pinProfile',
    'profileTitle', 'profileOverview', 'profilePairs', 'profileCompare', 'profileAll', 'profileLoading',
    'profileRows', 'profileSample', 'profileUnfiltered', 'profileMissing', 'profileUnique', 'profileOutliers',
    'profileTop', 'profileHelp', 'profilePairHelp', 'profileOversize', 'profileNoData', 'profileNone',
    'chooseKernel', 'sharedKernel', 'kernelGone', 'kernelLoading', 'kernelEmpty', 'kernelScope', 'kernelAttach',
    'kernelDetach', 'kernelHelp', 'kernelDetachHelp', 'kernelRestartHelp', 'kernelActive', 'kernelWait',
    // Several servers in one session: the picker, the connection list, and the form.
    'localServers', 'localName', 'checkLocal', 'checkingLocal', 'noLocal', 'localFailed', 'localChanged', 'localHint',
    'useServer', 'serverChosen', 'serverAdded', 'verifyAdd', 'localToken', 'localCredentials', 'useLocalToken',
    'terminal', 'hideTerminal', 'resizeTerminal', 'termFailed', 'serverPicker', 'serverNotConnected', 'manageServers', 'addServer', 'confirmForget', 'connectionsTitle', 'noServers', 'forgetServer', 'forgetServerHint', 'serverName', 'serverNamePlaceholder', 'serverUrl', 'urlPlaceholder', 'authModeLabel', 'authToken', 'authPassword', 'authCookie', 'authNone', 'tokenPlaceholder', 'passwordPlaceholder', 'connect', 'save', 'cancel', 'close', 'editServer', 'editServerHint', 'editing', 'keepCurrent']
  for (const key of keys) {
    assert.equal(typeof english[key], 'string', `missing translation "${key}"`)
    // A control with no Chinese label is an English control on a Chinese page.
    assert.equal(typeof chinese[key], 'string', `missing zh translation "${key}"`)
  }
})
await check('it registers a kind-only notebook tab type', () => {
  assert.equal(page.registered.tabTypes.length, 1)
  const type = page.registered.tabTypes[0]
  assert.equal(type.id, '@local/dsh-jupyterlab/notebook')
  assert.equal(type.kind, 'jupyter-notebook')
  assert.equal(type.priority, 'extension')
  assert.equal(type.patterns, undefined, 'a page type must not claim resource patterns')
  assert.equal(typeof type.title(), 'string')
  assert.equal(type.keepMounted, true, 'a visited notebook should survive a tab switch')
})
await check('the type offers a guide entry so the panel add control can launch it', () => {
  const guide = page.registered.tabTypes[0].guide
  assert.ok(Array.isArray(guide) && guide.length === 1, 'expected one guide entry')
  assert.equal(guide[0].id, 'notebook')
  assert.equal(typeof guide[0].order, 'number')
  assert.equal(typeof guide[0].title(), 'string')
  assert.equal(typeof guide[0].description(), 'string')
})
await check('it registers the tab body, its chip title, and a composer entry point', () => {
  const byName = (name) => page.registered.slots.filter((entry) => entry.spec.name === name)
  const body = byName('sidebar.right.pane.tab')
  assert.equal(body.length, 1)
  assert.equal(body[0].spec.key, '@local/dsh-jupyterlab/notebook', 'the body is keyed by the type id')
  assert.equal(body[0].spec.locale, 'jupyterlab')
  assert.equal(typeof body[0].Component, 'function')
  assert.equal(byName('sidebar.right.pane.tab.title').length, 1)
  const opener = byName('conversation.input.left')
  assert.equal(opener.length, 1)
  assert.equal(opener[0].spec.id, 'jupyterlab-notebook')
})

console.log('\npanel rendering')

await check('the loading state renders before any view arrives', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  const tree = Notebook({ sessionId: 's2', t: (key) => key })
  assert.match(JSON.stringify(flatten(tree).map((node) => node.props?.children)), /loading/)
})
await check('an idle notebook renders its kernel row and the toolbar', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf({ source: '' })])
  const text = JSON.stringify(flatten(Notebook({ sessionId: 's1', t: (key) => key })).map((node) => node.props?.children))
  assert.match(text, /python3/)
  assert.match(text, /addCell/)
  assert.match(text, /restart/)
})
await check('a notebook with no kernel explains that running a cell starts one', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()], { kernel: undefined })
  const text = JSON.stringify(flatten(Notebook({ sessionId: 's1', t: (key) => key })).map((node) => node.props?.children))
  assert.match(text, /noKernel/)
})
await check('a run cell renders its execution count and every output kind', () => {
  const rendered = renderCell(page, cellOf({
    status: 'ok',
    outputs: [
      { type: 'stream', name: 'stdout', text: 'hello\n' },
      { type: 'stream', name: 'stderr', text: 'warning\n' },
      { type: 'text', text: '42' },
      { type: 'error', text: 'ValueError: boom' },
      { type: 'image', mime: 'image/png', dataUrl: 'data:image/png;base64,AAA' },
    ],
  }))
  const text = JSON.stringify(flatten(rendered).map((node) => node.props?.children))
  assert.match(text, /\[2\]/, 'the execution count must be visible')
  const outputs = renderOutputs(rendered)
  const outputText = JSON.stringify(outputs.map((node) => node.props?.children))
  assert.match(outputText, /hello\\n/, 'stdout must be rendered')
  assert.match(outputText, /warning\\n/, 'stderr must be rendered')
  assert.match(outputText, /42/, 'a text result must be rendered')
  assert.match(outputText, /ValueError: boom/, 'a traceback must be rendered')
  const images = outputs.filter((node) => node.type === 'img')
  assert.equal(images.length, 1, `expected one image, got ${JSON.stringify(outputs.map((node) => node.type))}`)
  assert.equal(images[0].props.src, 'data:image/png;base64,AAA')
})
await check('stderr, errors and plain output are styled differently', () => {
  const rendered = renderCell(page, cellOf({
    outputs: [
      { type: 'stream', name: 'stderr', text: 'w' },
      { type: 'error', text: 'e' },
      { type: 'text', text: 't' },
    ],
  }))
  const classes = renderOutputs(rendered).filter((node) => node.type === 'pre').map((node) => node.props.className)
  assert.ok(classes.some((name) => name.includes('dshj-stderr')), classes.join('|'))
  assert.ok(classes.some((name) => name.includes('dshj-error')), classes.join('|'))
  assert.ok(classes.some((name) => name === 'dshj-pre'), classes.join('|'))
})
await check('a cell with a DSH-side failure shows it next to the cell', () => {
  const rendered = renderCell(page, cellOf({ error: 'cannot reach the kernel' }))
  assert.match(JSON.stringify(flatten(rendered).map((node) => node.props?.children)), /cannot reach the kernel/)
})

console.log('\ncell interaction')

await check('a read-mode cell shows its source and offers the full action row', () => {
  const rendered = renderCell(page)
  const sources = findAll(rendered, 'pre').filter((node) => node.props.className === 'dshj-source')
  assert.equal(sources.length, 1, 'the source must be shown')
  assert.equal(textOf(sources[0]), 'print(1)', 'the highlighted source must still read as its own text')
  assert.equal(findAll(rendered, 'textarea').length, 0, 'read mode must not show a textarea')
  const labels = findAll(rendered, 'button').map((node) => node.props['aria-label'] ?? textOf(node))
  for (const label of ['run', 'up', 'down', 'clearOutputs', 'remove']) assert.ok(labels.includes(label), `missing ${label} button in ${labels.join(',')}`)
})
await check('double-clicking the source starts editing', () => {
  const rendered = renderCell(page)
  const source = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  assert.equal(typeof source.props.onDoubleClick, 'function', 'the source must be double-clickable')
  source.props.onDoubleClick()
})
await check('the run button runs the cell with its own source', () => {
  let ran = null
  const rendered = renderCell(page, cellOf(), {})
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  const tree = notebook({ sessionId: 's1', t: (key) => key })
  const node = findComponent(tree, (props) => props.cell?.id === 'c1')
  const withRun = node.type({ ...node.props, onRun: (id, source) => { ran = { id, source } } })
  findAll(withRun, 'button').find((button) => textOf(button) === 'run').props.onClick()
  assert.deepEqual(ran, { id: 'c1', source: 'print(1)' })
  assert.equal(rendered !== null, true)
})
await check('delete, move and clear-output callbacks are wired to the cell id', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  const seen = []
  const rendered = node.type({
    ...node.props,
    onDelete: (id) => seen.push(['delete', id]),
    onMove: (id, delta) => seen.push(['move', id, delta]),
    onClear: (id) => seen.push(['clear', id]),
  })
  const buttons = findAll(rendered, 'button')
  buttons.find((button) => button.props['aria-label'] === 'remove').props.onClick()
  buttons.find((button) => button.props['aria-label'] === 'down').props.onClick()
  buttons.find((button) => button.props['aria-label'] === 'clearOutputs').props.onClick()
  assert.deepEqual(seen, [['delete', 'c1'], ['move', 'c1', 1], ['clear', 'c1']])
})
await check('edit mode renders a textarea holding the draft', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  page.slots[4] = 'c1'
  page.slots[5] = { main: { c1: 'print(2)' } }
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  const textareas = findAll(node.type(node.props), 'textarea')
  assert.equal(textareas.length, 1)
  assert.equal(textareas[0].props.value, 'print(2)')
  assert.equal(typeof textareas[0].props.onChange, 'function')
  assert.equal(typeof textareas[0].props.onKeyDown, 'function')
  assert.equal(textareas[0].props.spellCheck, false)
})
await check('Shift+Enter in the editor runs the cell and suppresses the newline', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  page.slots[4] = 'c1'
  page.slots[5] = { main: { c1: 'print(3)' } }
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  let ran = null
  const editing = node.type({ ...node.props, editing: 'c1', draft: 'print(3)', onRun: (id, source) => { ran = { id, source } } })
  assert.deepEqual(press(findAll(editing, 'textarea')[0], 'Enter', { shiftKey: true }), ['Enter'])
  assert.deepEqual(ran, { id: 'c1', source: 'print(3)' })
})
await check('Escape leaves edit mode without running', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  page.slots[4] = 'c1'
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  let cancelled = false
  const editing = node.type({ ...node.props, editing: 'c1', onCancel: () => { cancelled = true } })
  assert.deepEqual(press(findAll(editing, 'textarea')[0], 'Escape'), ['Escape'])
  assert.equal(cancelled, true)
})
await check('move buttons are disabled at the ends of the notebook', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  const first = cellOf({ id: 'a' })
  const middle = cellOf({ id: 'b' })
  const last = cellOf({ id: 'c' })
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([first, middle, last])
  const tree = Notebook({ sessionId: 's1', t: (key) => key })
  const arrows = (id) => {
    const node = findComponent(tree, (props) => props.cell?.id === id)
    const buttons = findAll(node.type(node.props), 'button')
    return {
      up: buttons.find((button) => button.props['aria-label'] === 'up').props.disabled,
      down: buttons.find((button) => button.props['aria-label'] === 'down').props.disabled,
    }
  }
  assert.deepEqual(arrows('a'), { up: true, down: false }, 'the first cell cannot move up')
  assert.deepEqual(arrows('b'), { up: false, down: false }, 'a middle cell can move both ways')
  assert.deepEqual(arrows('c'), { up: false, down: true }, 'the last cell cannot move down')
})

console.log('\nhost calls')

await check('the panel reads the host route for its session', async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' })
    return { status: 200, json: async () => viewOf([]) }
  }
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    Notebook({ sessionId: 'session/with spaces', t: (key) => key })
    assert.equal(calls.length, 1, 'the mount effect must issue exactly one read')
    // Document-relative, as shipped clients do, so the app still works behind a path prefix.
    assert.equal(calls[0].url, 'api/jupyterlab/notebook?sessionId=session%2Fwith%20spaces')
    assert.equal(calls[0].method, 'GET')
  } finally {
    globalThis.fetch = original
  }
})

await check('a command posts to the same document-relative route', async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body })
    return { status: 200, json: async () => viewOf([]) }
  }
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    fresh.slots[0] = viewOf([cellOf()])
    const tree = Notebook({ sessionId: 's1', t: (key) => key })
    const node = findComponent(tree, (props) => props.cell?.id === 'c1')
    // The run callback lives on the panel, not the cell, so drive it through a button press.
    const withRun = node.type({ ...node.props })
    void withRun
    const addButton = findAll(tree, 'button').find((button) => button.props.children === 'addCell')
    await addButton.props.onClick()
    // The mount effect reads the view first; the press is the only POST.
    const posts = calls.filter((call) => call.method === 'POST')
    assert.equal(posts.length, 1, `expected one POST, got ${JSON.stringify(calls)}`)
    assert.equal(posts[0].url, 'api/jupyterlab/notebook')
    assert.deepEqual(JSON.parse(posts[0].body), { action: 'addCell', sessionId: 's1' })
  } finally {
    globalThis.fetch = original
  }
})

console.log('\nstreaming')

await check('an image output renders from its stored URL', () => {
  const rendered = renderCell(page, cellOf({
    outputs: [{ type: 'image', mime: 'image/png', url: 'api/jupyterlab/asset?name=abc.png' }],
  }))
  const images = renderOutputs(rendered).filter((node) => node.type === 'img')
  assert.equal(images.length, 1)
  assert.equal(images[0].props.src, 'api/jupyterlab/asset?name=abc.png')
  assert.equal(images[0].props.loading, 'lazy', 'a long notebook must not fetch every plot at once')
})

await check('an image that fails to paint is fetched through the host channel', async () => {
  const rendered = renderCell(page, cellOf({
    outputs: [{ type: 'image', mime: 'image/png', url: 'api/jupyterlab/asset?name=abc.png' }],
  }))
  const img = renderOutputs(rendered).find((node) => node.type === 'img')
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return {
      ok: true,
      status: 200,
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
    }
  }
  try {
    const target = {
      dataset: {},
      src: '',
      getAttribute: () => 'api/jupyterlab/asset?name=abc.png',
      ownerDocument: { createElement: () => ({ setAttribute() {}, textContent: '' }) },
      replaceWith() { throw new Error('the retry succeeded, so nothing should be replaced') },
    }
    img.props.onError({ currentTarget: target })
    img.props.onError({ currentTarget: target })
    await tick()
    assert.deepEqual(calls, ['api/jupyterlab/asset?name=abc.png'],
      'the fallback must use the same document-relative host route the panel already uses')
    assert.match(target.src, /^data:image\/png;base64,/, 'the bytes must be embedded as a data URL')
  } finally {
    delete globalThis.fetch
  }
})

await check('an image that cannot be fetched says so instead of staying broken', async () => {
  const rendered = renderCell(page, cellOf({
    outputs: [{ type: 'image', mime: 'image/png', url: 'api/jupyterlab/asset?name=gone.png' }],
  }))
  const img = renderOutputs(rendered).find((node) => node.type === 'img')
  let replaced
  globalThis.fetch = async () => ({ ok: false, status: 404 })
  try {
    const target = {
      dataset: {},
      src: '',
      getAttribute: () => 'api/jupyterlab/asset?name=gone.png',
      ownerDocument: { createElement: () => ({ className: '', textContent: '', setAttribute(name, value) { this[name] = value } }) },
      replaceWith(node) { replaced = node },
    }
    img.props.onError({ currentTarget: target })
    await tick()
    assert.ok(replaced !== undefined, 'a failed image must be replaced by a status line')
    assert.match(replaced.textContent, /HTTP 404/)
  } finally {
    delete globalThis.fetch
  }
})

await check('the panel opens one stream per session and renders what it pushes', async () => {
  const sources = installEventSource()
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ status: 200, json: async () => viewOf([cellOf()]) })
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    fresh.slots[0] = viewOf([cellOf()])
    Notebook({ sessionId: 's1', t: (key) => key })
    const opened = sources.instances.filter((source) => !source.closed)
    assert.equal(opened.length, 1, `expected one stream, got ${sources.instances.length}`)
    // Document-relative, like every other call the panel makes.
    assert.equal(opened[0].url, 'api/jupyterlab/notebook/stream?sessionId=s1')

    const stream = opened[0]
    stream.open()
    await tick()
    stream.emit({ type: 'cell', revision: 4, cell: cellOf({ status: 'running', rev: 2, outputs: [] }) })
    stream.emit({ type: 'append', cellId: 'c1', output: { type: 'stream', name: 'stdout', text: 'hello' } })
    stream.emit({ type: 'text', cellId: 'c1', index: 0, text: ' world' })
    fresh.React.reset()
    const tree = Notebook({ sessionId: 's1', t: (key) => key })
    const node = findComponent(tree, (props) => props.cell?.id === 'c1')
    assert.equal(node.props.cell.status, 'running', 'the run is visible before the command answers')
    const text = JSON.stringify(renderOutputs(node.type(node.props)).map((child) => child.props?.children))
    assert.match(text, /hello world/, `streamed text must grow in one entry, got ${text}`)
  } finally {
    globalThis.fetch = original
    sources.restore()
  }
})

await check('a settlement can expire another cell’s history without replacing that cell’s source or output', () => {
  const events = installEventSource()
  const network = installFetch(viewOf([]))
  try {
    const fresh = loadBundle()
    const first = cellOf({ historyCount: 2, outputs: [{ type: 'text', text: 'retained' }] })
    fresh.slots[0] = viewOf([first, cellOf({ id: 'c2', status: 'running', phase: 'queued' })])
    fresh.component('sidebar.right.pane.tab')({ sessionId: 's1', t: key => key })
    events.instances[0].emit({ type: 'cell', revision: 4, cell: cellOf({ id: 'c2', status: 'ok', rev: 4 }),
      historyCounts: { c1: 0 } })
    assert.deepEqual(fresh.slots[0].cells[0], { ...first, historyCount: 0 })
    assert.equal(fresh.slots[0].cells[1].status, 'ok')
  } finally { network.restore(); events.restore() }
})

await check('a clear event wipes the cell before the next chunk', async () => {
  const sources = installEventSource()
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ status: 200, json: async () => viewOf([cellOf()]) })
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    fresh.slots[0] = viewOf([cellOf({ outputs: [{ type: 'stream', name: 'stdout', text: 'old' }] })])
    Notebook({ sessionId: 's1', t: (key) => key })
    const stream = sources.instances[0]
    stream.emit({ type: 'clear', cellId: 'c1' })
    stream.emit({ type: 'append', cellId: 'c1', output: { type: 'stream', name: 'stdout', text: 'new' } })
    fresh.React.reset()
    const tree = Notebook({ sessionId: 's1', t: (key) => key })
    const node = findComponent(tree, (props) => props.cell?.id === 'c1')
    assert.deepEqual(node.props.cell.outputs, [{ type: 'stream', name: 'stdout', text: 'new' }])
  } finally {
    globalThis.fetch = original
    sources.restore()
  }
})

await check('an insert event adds the agent\'s cell to the list', async () => {
  const sources = installEventSource()
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ status: 200, json: async () => viewOf([cellOf()]) })
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    fresh.slots[0] = viewOf([cellOf()])
    Notebook({ sessionId: 's-insert', t: (key) => key })
    const stream = sources.instances[0]
    stream.emit({
      type: 'insert',
      revision: 4,
      index: 1,
      cell: cellOf({ id: 'c2', origin: 'agent', source: 'print(2)', rev: 1 }),
    })
    fresh.React.reset()
    const tree = Notebook({ sessionId: 's-insert', t: (key) => key })
    const order = flatten(tree)
      .filter((node) => typeof node.type === 'function' && node.props?.cell !== undefined)
      .map((node) => node.props.cell.id)
    assert.deepEqual(order, ['c1', 'c2'], 'an insert must grow the list, not be dropped like an unknown event')
  } finally {
    globalThis.fetch = original
    sources.restore()
  }
})

await check('a full view older than a streamed event does not move the notebook backwards', async () => {
  const sources = installEventSource()
  const original = globalThis.fetch
  globalThis.fetch = async () => ({
    status: 200,
    json: async () => viewOf([cellOf({ status: 'running', rev: 2 })], { revision: 4 }),
  })
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    fresh.slots[0] = viewOf([cellOf()])
    Notebook({ sessionId: 's-stale', t: (key) => key })
    const stream = sources.instances[0]
    stream.emit({
      type: 'cell',
      revision: 6,
      cell: cellOf({ status: 'ok', rev: 3, outputs: [{ type: 'text', text: 'done' }] }),
    })
    // A slow fetch, started before the event, answers with revision 4.
    stream.open()
    await tick()
    fresh.React.reset()
    const tree = Notebook({ sessionId: 's-stale', t: (key) => key })
    const cell = findComponent(tree, (props) => props.cell?.id === 'c1').props.cell
    assert.equal(cell.rev, 3, 'the older snapshot must be ignored')
    assert.equal(cell.status, 'ok')
  } finally {
    globalThis.fetch = original
    sources.restore()
  }
})

await check('a poll that changed nothing keeps the cell objects, so memo can skip them', async () => {
  const original = globalThis.fetch
  const payload = JSON.stringify(viewOf([cellOf()]))
  // Parsed per response on purpose: a fresh document must not defeat the identity check.
  globalThis.fetch = async () => ({ status: 200, json: async () => JSON.parse(payload) })
  try {
    const fresh = loadBundle()
    const Notebook = fresh.component('sidebar.right.pane.tab')
    fresh.React.reset()
    fresh.slots.length = 0
    Notebook({ sessionId: 's1', t: (key) => key })
    await tick()
    fresh.React.reset()
    const first = Notebook({ sessionId: 's1', t: (key) => key })
    const before = findComponent(first, (props) => props.cell?.id === 'c1').props.cell
    await tick()
    fresh.React.reset()
    const second = Notebook({ sessionId: 's1', t: (key) => key })
    const after = findComponent(second, (props) => props.cell?.id === 'c1').props.cell
    assert.equal(after, before, 'an unchanged cell must keep its identity across a poll')
  } finally {
    globalThis.fetch = original
  }
})

await check('the header shows how many panel changes are waiting for the agent', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()], { pendingNotes: 2 })
  const tree = Notebook({ sessionId: 's-badge', t: (key) => key })
  const badge = flatten(tree).find((node) => node.props?.className === 'dshj-sync')
  assert.ok(badge !== undefined, 'a queued count must be visible')
  assert.equal(textOf(badge), '2 syncLabel')
  assert.equal(badge.props.title, 'syncHint')
})

await check('the badge disappears when nothing is queued', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()], { pendingNotes: 0 })
  const tree = Notebook({ sessionId: 's-badge', t: (key) => key })
  assert.equal(flatten(tree).find((node) => node.props?.className === 'dshj-sync'), undefined)
})

await check('the badge opens the list of what will be sent, not just a number', () => {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()], {
    pendingNotes: 3,
    notes: [{ key: 'a', summary: 'Edited cell 1 (code)' }, { key: 'b', summary: 'Ran cell 2 (code)' },
      { key: 'c', type: 'run-end', index: 2, status: 'cancelled' }],
  })
  const tree = Notebook({ sessionId: 's-notes', t: (key) => key })
  const badge = flatten(tree).find((node) => node.props?.className === 'dshj-sync')
  assert.equal(badge.type, 'button', 'the badge must be openable')
  assert.equal(badge.props['aria-expanded'], 'false')
  badge.props.onClick()
  page.React.reset()
  const opened = Notebook({ sessionId: 's-notes', t: (key) => key })
  const panel = flatten(opened).find((node) => node.props?.className === 'dshj-notes')
  assert.ok(panel !== undefined, 'clicking the badge must reveal the queued notes')
  assert.match(textOf(panel), /discardNotes/)
  assert.match(textOf(panel), /syncHelp/)
  assert.match(textOf(panel), /Edited cell 1 \(code\)/)
  assert.match(textOf(panel), /Ran cell 2 \(code\)/)
  assert.match(textOf(panel), /#3 · runCancelled/)
})

await check('an agent-created cell is marked, a user cell is not', () => {
  const agentCell = renderCell(page, cellOf({ origin: 'agent' }))
  const chip = flatten(agentCell).find((node) => node.props?.className === 'dshj-origin')
  assert.ok(chip !== undefined, 'an agent cell must say so')
  assert.equal(textOf(chip), 'agent')
  const userCell = renderCell(page, cellOf())
  assert.equal(flatten(userCell).find((node) => node.props?.className === 'dshj-origin'), undefined)
})

console.log('\nthe model\'s rewrite')

await check('a rewritten cell offers its diff; an ordinary cell does not', () => {
  const rewritten = renderCell(page, cellOf({ source: 'x = 2', previousSource: 'x = 1' }))
  const chip = flatten(rewritten).find((node) => node.props?.className === 'dshj-changed')
  assert.ok(chip !== undefined, 'the change must be visible without opening anything')
  assert.equal(chip.type, 'button', 'and openable')
  assert.equal(chip.props['aria-expanded'], 'false')
  const plain = renderCell(page, cellOf({ source: 'x = 2' }))
  assert.equal(flatten(plain).find((node) => node.props?.className === 'dshj-changed'), undefined)
})

await check('the diff says which lines were removed and which were added', () => {
  const rendered = renderCellIn(page, cellOf({ source: 'x = 1\ny = 3', previousSource: 'x = 1\ny = 2' }), {
    props: { diffOpen: true },
  })
  const rows = flatten(rendered).filter((node) => typeof node.props?.className === 'string'
    && node.props.className.startsWith('dshj-diff-row'))
  assert.equal(rows.length, 3, 'one unchanged line, one removal, one addition')
  assert.match(rows[0].props.className, /dshj-diff-same/)
  assert.match(rows[1].props.className, /dshj-diff-del/)
  assert.equal(textOf(rows[1]), '-y = 2')
  assert.match(rows[2].props.className, /dshj-diff-add/)
  assert.equal(textOf(rows[2]), '+y = 3')
})

await check('a closed diff renders no rows at all', () => {
  const rendered = renderCellIn(page, cellOf({ source: 'x = 2', previousSource: 'x = 1' }), { props: { diffOpen: false } })
  assert.equal(flatten(rendered).filter((node) => node.props?.className === 'dshj-diff').length, 0)
})

await check('keep and undo are the two endings, and both are one command', () => {
  const calls = []
  const rendered = renderCellIn(page, cellOf({ source: 'x = 2', previousSource: 'x = 1' }), {
    props: {
      diffOpen: true,
      onAcceptDiff: (id) => calls.push(['accept', id]),
      onRevertDiff: (id) => calls.push(['revert', id]),
    },
  })
  const keep = flatten(rendered).find((node) => node.type === 'button' && textOf(node) === 'keepChange')
  const undo = flatten(rendered).find((node) => node.type === 'button' && textOf(node) === 'undoChange')
  assert.ok(keep !== undefined && undo !== undefined, 'the diff needs a way to end')
  keep.props.onClick()
  undo.props.onClick()
  assert.deepEqual(calls, [['accept', 'c1'], ['revert', 'c1']])
})

await check('which diff is open belongs to the panel, not to the cell', async () => {
  const view = viewOf([cellOf({ source: 'x = 2', previousSource: 'x = 1' })], { revision: 160 })
  const fetchState = installFetch(view)
  try {
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = view
    const Notebook = page.component('sidebar.right.pane.tab')
    const tree = Notebook({ sessionId: 's-diff', t: (key) => key })
    const cellNode = findComponent(tree, (props) => props.cell?.id === 'c1')
    assert.equal(cellNode.props.diffOpen, false)
    // One diff at a time: the panel keeps the id, so a second cell cannot open a second one.
    cellNode.props.onToggleDiff('c1')
    page.React.reset()
    const opened = Notebook({ sessionId: 's-diff', t: (key) => key })
    assert.equal(findComponent(opened, (props) => props.cell?.id === 'c1').props.diffOpen, true,
      'the click must survive the next render')
  } finally {
    fetchState.restore()
  }
})

console.log('\nrun all, import, and drafts')

/** Render the panel twice so effects that set state have landed, the way a real re-render would. */
function panelTree(props) {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  Notebook(props)
  page.React.reset()
  return Notebook(props)
}

/** A button or link by its visible text. */
function byText(tree, text) {
  return flatten(tree).find((node) => (node.type === 'button' || node.type === 'a') && textOf(node) === text)
}

await check('the toolbar runs every cell, and turns into a stop while a sequence is going', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 90 }))
  try {
    const idle = panelTree({ sessionId: 's1', t: (key) => key })
    const runAll = byText(idle, 'runAll')
    assert.ok(runAll !== undefined, 'an idle panel offers "run all"')
    assert.equal(byText(idle, 'stopRunAll'), undefined)
    await runAll.props.onClick()
    await tick()
    // The first call is the panel's initial read; only commands carry an action.
    assert.deepEqual(fetchState.calls.filter((call) => call.command !== null).map((call) => call.command.action), ['runAll'])

    // The host says a sequence is going: the same slot becomes the way out of it.
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = viewOf([cellOf()], { revision: 96, runningAll: true })
    page.React.reset()
    const stopping = page.component('sidebar.right.pane.tab')({ sessionId: 's1', t: (key) => key })
    const stop = byText(stopping, 'stopRunAll')
    assert.ok(stop !== undefined, 'a running sequence must offer a stop')
    assert.equal(byText(stopping, 'runAll'), undefined)
    await stop.props.onClick()
    await tick()
    assert.equal(fetchState.calls[fetchState.calls.length - 1].command.action, 'interrupt')
  } finally {
    fetchState.restore()
  }
})

await check('a cell can add another one directly below it', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 91 }))
  try {
    const rendered = renderCell(page, cellOf({ id: 'c9' }))
    const insert = flatten(rendered).find((node) => node.props?.['aria-label'] === 'insertBelow')
    assert.ok(insert !== undefined, 'every cell offers an insert-below control')
    await insert.props.onClick()
    await tick()
    const commands = fetchState.calls.filter((call) => call.command !== null).map((call) => call.command)
    assert.deepEqual(commands[commands.length - 1], { action: 'addCell', afterId: 'c9', sessionId: 's1' })
  } finally {
    fetchState.restore()
  }
})

await check('a long output starts folded, and unfolds on one click', () => {
  const text = Array.from({ length: 60 }, (_, index) => `line ${index}`).join('\n')
  const rendered = renderCell(page, cellOf({ outputs: [{ type: 'text', text }] }))
  const outputNode = findComponent(rendered, (props) => props.output?.type === 'text')
  assert.ok(outputNode !== undefined)
  page.React.reset()
  const fold = outputNode.type(outputNode.props)
  // Output wraps the pre in a Collapsible element; rendering that gives the host nodes. Its state
  // is the first slot, so it has to start from an empty one.
  page.React.reset()
  page.slots.length = 0
  const closed = fold.type(fold.props)
  assert.equal(closed.props['data-open'], 'false', 'a 60-line output is folded')
  const more = flatten(closed).find((node) => node.type === 'button')
  assert.equal(textOf(more), 'showMore')
  more.props.onClick()
  page.React.reset()
  const opened = fold.type(fold.props)
  assert.equal(opened.props['data-open'], 'true')
  assert.equal(textOf(flatten(opened).find((node) => node.type === 'button')), 'showLess')
})

await check('a short output is not folded at all', () => {
  const rendered = renderCell(page, cellOf({ outputs: [{ type: 'text', text: 'ok' }] }))
  const outputNode = findComponent(rendered, (props) => props.output?.type === 'text')
  page.React.reset()
  const fold = outputNode.type(outputNode.props)
  assert.equal(fold.props.long, false)
  page.React.reset()
  page.slots.length = 0
  const host = fold.type(fold.props)
  assert.equal(host.props['data-open'], 'true', 'nothing to open')
  assert.equal(flatten(host).filter((node) => node.type === 'button').length, 0)
})

await check('an import replaces the whole list in one streamed event', () => {
  const source = installEventSource()
  try {
    const props = { sessionId: 's1', t: (key) => key }
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = viewOf([cellOf()], { revision: 70 })
    page.component('sidebar.right.pane.tab')(props)
    assert.equal(source.instances.length, 1, 'the panel opens one stream')
    source.instances[0].emit({ type: 'replace', revision: 71, cells: [cellOf({ id: 'z1', source: 'imported = True' }), cellOf({ id: 'z2', kind: 'markdown', source: 'prose' })] })
    page.React.reset()
    const tree = page.component('sidebar.right.pane.tab')(props)
    const cells = flatten(tree).filter((node) => node.props?.cell !== undefined && typeof node.type === 'function')
    assert.deepEqual(cells.map((node) => node.props.cell.id), ['z1', 'z2'])
    assert.equal(cells[1].props.cell.kind, 'markdown')
  } finally {
    source.restore()
  }
})

await check('a run-all event flips the toolbar without a revision bump', () => {
  const source = installEventSource()
  try {
    const props = { sessionId: 's1', t: (key) => key }
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = viewOf([cellOf()], { revision: 80 })
    page.component('sidebar.right.pane.tab')(props)
    source.instances[0].emit({ type: 'runall', running: true, revision: 80 })
    page.React.reset()
    const tree = page.component('sidebar.right.pane.tab')(props)
    assert.ok(byText(tree, 'stopRunAll') !== undefined)
    assert.equal(byText(tree, 'runAll'), undefined)
  } finally {
    source.restore()
  }
})

await check('an unsaved draft is back after a reload, in its editor', () => {
  const storage = installSessionStorage({
    'dshj:draft:s1': JSON.stringify({ notebook: 'main', editing: 'c1', drafts: { main: { c1: 'print("half written' } } }),
  })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 92 }))
  try {
    const tree = panelTree({ sessionId: 's1', t: (key) => key })
    const node = findComponent(tree, (props) => props.cell?.id === 'c1')
    assert.equal(node.props.draft, 'print("half written', 'the text the host never received')
    assert.equal(node.props.editing, 'c1', 'and the editor reopened where the user left it')
    // Writing the draft never went through a command: it is client state, not notebook state.
    assert.ok(fetchState.calls.every((call) => call.command === null), 'no draft ever reaches the host')
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

await check('a draft for a cell that no longer exists is dropped, not resurrected', async () => {
  const storage = installSessionStorage({
    'dshj:draft:s1': JSON.stringify({ notebook: 'main', editing: null, drafts: { main: { gone: 'orphan text' } } }),
  })
  const fetchState = installFetch(viewOf([cellOf({ id: 'c1' })], { revision: 93 }))
  try {
    panelTree({ sessionId: 's1', t: (key) => key })
    await tick()
    const saved = storage.map.get('dshj:draft:s1')
    // Either removed, or stored without the orphan — never carried into a later session.
    assert.equal(saved === undefined || JSON.parse(saved).drafts.main === undefined, true)
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

await check('a draft record from before several notebooks existed still opens', () => {
  // The old shape was one flat map of cell id to text. Losing it on upgrade would lose exactly
  // the paragraph a draft exists to protect, so it is read as the page it belonged to.
  const storage = installSessionStorage({
    'dshj:draft:s1': JSON.stringify({ editing: null, drafts: { c1: 'legacy draft' } }),
  })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 96, folders: ['reports'], root: '/project' }))
  try {
    const tree = panelTree({ sessionId: 's1', t: (key) => key })
    const node = findComponent(tree, (props) => props.cell?.id === 'c1')
    assert.equal(node.props.draft, 'legacy draft')
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

console.log('\nseveral notebooks')

/** Render the panel on a view that is already on screen, the way a reloaded page would be. */
const panelProps = { sessionId: 's1', t: (key) => key }
function primedTree(extra = {}) {
  const view = viewOf([cellOf()], { revision: 99, ...extra })
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = view
  return rerender()
}

console.log('\nchart workspace')

const chartAsset = letter => 'api/jupyterlab/asset?name=' + letter.repeat(20) + '.png'
const chartCell = url => cellOf({ status: 'ok', outputs: [{ type: 'image', url }] })
const chartButton = (tree, label) => findAll(tree, 'button').find(node => node.props['aria-label'] === label)

function renderedChart(tree) {
  const cell = findComponent(tree, props => props.cell?.id === 'c1')
  const output = findComponent(cell.type(cell.props), props => props.output?.type === 'image')
  return output.type(output.props)
}

// Give the workspace its own zoom state while keeping parent state for pin and close callbacks.
function renderChartDialog(tree, zoom = 100) {
  const node = findComponent(tree, props => props.charts?.active && !props.cell)
  const parent = page.slots.splice(0)
  page.React.reset()
  page.slots[0] = zoom
  try { return node.type(node.props) } finally { page.slots.splice(0, page.slots.length, ...parent) }
}

await check('pinned charts keep immutable output snapshots across reruns, page changes and reloads', () => {
  const storage = installSessionStorage()
  const network = installFetch(viewOf([]))
  try {
    const first = primedTree({ cells: [chartCell(chartAsset('a'))] })
    const original = renderedChart(first)
    chartButton(original, 'pinChart').props.onClick()
    const pinned = rerender()
    assert.equal(textOf(chartButton(pinned, 'pinnedCharts')), '1')
    assert.equal(chartButton(renderedChart(pinned), 'unpinChart').props['aria-pressed'], true)
    page.slots[0] = viewOf([chartCell(chartAsset('b'))], { notebook: 'results', notebookId: 'p2' })
    chartButton(renderedChart(rerender()), 'pinChart').props.onClick()
    rerender()
    const saved = JSON.parse(storage.map.get('dshj:charts:s1'))
    assert.deepEqual(saved.map(item => item.url), [chartAsset('a'), chartAsset('b')])
    assert.match(saved[0].label, /main.*#1.*In\[2\]/)
    assert.match(saved[1].label, /results/)
    const reload = primedTree({ cells: [] })
    chartButton(reload, 'pinnedCharts').props.onClick()
    const comparison = renderChartDialog(rerender(), 150)
    assert.equal(comparison.type, 'dialog')
    assert.deepEqual(findAll(comparison, 'img').map(n => n.props.src), [chartAsset('a'), chartAsset('b')])
    assert.ok(findAll(comparison, 'img').every(n => n.props.style.width === '150%'))
    assert.ok(chartButton(comparison, 'fitChart') && chartButton(comparison, 'zoomIn') && chartButton(comparison, 'zoomOut'))
    chartButton(comparison, 'unpinChart').props.onClick()
    const remaining = renderChartDialog(rerender())
    assert.equal(findAll(remaining, 'img').length, 1)
    chartButton(remaining, 'unpinChart').props.onClick()
    const empty = rerender()
    assert.equal(chartButton(empty, 'pinnedCharts'), undefined)
    assert.equal(storage.map.has('dshj:charts:s1'), false)
    assert.ok(!network.calls.some(item => item.command), 'chart actions are local')
  } finally { network.restore(); storage.restore() }
})

await check('stored pins accept up to four distinct panel assets and never cross sessions', () => {
  const storage = installSessionStorage({
    'dshj:charts:s1': JSON.stringify(['https://example.org/external.png', 'data:image/png;base64,AAA',
      chartAsset('a') + '&token=secret', chartAsset('a'), chartAsset('a'), chartAsset('b'), chartAsset('c'),
      chartAsset('d'), chartAsset('e')].map(url => ({ url, label: 'old', forbidden: 'secret' }))),
  })
  const network = installFetch(viewOf([]))
  try {
    const panel = primedTree({ cells: [chartCell(chartAsset('f'))] })
    assert.equal(textOf(chartButton(panel, 'pinnedCharts')), '4')
    assert.equal(chartButton(renderedChart(panel), 'chartsFull').props.disabled, true)
    const stored = storage.map.get('dshj:charts:s1')
    assert.doesNotMatch(stored, /secret|data:|external/)
    assert.deepEqual(JSON.parse(stored).map(item => item.url), ['a', 'b', 'c', 'd'].map(chartAsset))
    chartButton(panel, 'pinnedCharts').props.onClick()
    page.React.reset()
    const other = page.component('sidebar.right.pane.tab')({ ...panelProps, sessionId: 's2' })
    assert.equal(chartButton(other, 'pinnedCharts'), undefined)
    assert.equal(findComponent(other, props => props.charts?.active), undefined)
    assert.equal(storage.map.has('dshj:charts:s2'), false)
    assert.equal(storage.map.get('dshj:charts:s1'), stored)
  } finally { network.restore(); storage.restore() }
})

await check('inline images can be enlarged without pinning bytes and unsafe sources are rejected', () => {
  const storage = installSessionStorage()
  const network = installFetch(viewOf([]))
  try {
    const dataUrl = 'data:image/png;base64,AAA'
    const image = renderedChart(primedTree({ cells: [cellOf({ outputs: [{ type: 'image', dataUrl }] })] }))
    assert.equal(chartButton(image, 'pinChart'), undefined)
    chartButton(image, 'enlargeChart').props.onClick()
    const dialog = renderChartDialog(rerender())
    assert.equal(findAll(dialog, 'img')[0].props.src, dataUrl)
    dialog.props.onCancel({ preventDefault() {} })
    assert.equal(findComponent(rerender(), props => props.charts?.active), undefined)
    assert.equal(storage.map.has('dshj:charts:s1'), false)
    for (const url of ['https://example.org/external.png', 'data:image/svg+xml;base64,AAA', chartAsset('1') + '#extra']) {
      const unsafe = renderedChart(primedTree({ cells: [chartCell(url)] }))
      assert.equal(findAll(unsafe, 'img').length, 0)
      assert.match(textOf(unsafe), /chartMissing/)
    }
  } finally { network.restore(); storage.restore() }
})

await check('toolbar icons have accessible names and the status bar counts cells', () => {
  const fetchState = installFetch(viewOf([cellOf()]))
  try {
    const tree = primedTree()
    const controls = [...findAll(tree, 'button'), ...findAll(tree, 'a')]
    for (const name of ['exportIpynb', 'importIpynb', 'interrupt', 'restart', 'clearEvery', 'manageServers']) {
      const control = controls.find(node => node.props['aria-label'] === name)
      assert.ok(control?.props.title, name)
      assert.equal(findAll(control, 'svg')[0].props['aria-hidden'], 'true')
    }
    assert.match(textOf(flatten(tree).find(node => node.props?.className === 'dshj-status')), /1 cellSingle/)
    const cell = renderCell(page, cellOf({ durationMs: 1345 }))
    assert.match(textOf(cell), /1\.3 s/)
  } finally {
    fetchState.restore()
  }
})

function openPicker(tree) {
  const trigger = findAll(tree, 'button').find(node => node.props.className === 'dshj-picker')
  assert.equal(trigger.props['aria-expanded'], false)
  trigger.props.onClick()
  return flatten(rerender()).find(node => node.props.className === 'dshj-pages')
}

await check('the picker names every notebook and marks the one on screen', () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 94, notebook: 'Untitled', notebooks: ['main', 'Untitled'] }))
  try {
    const tree = primedTree({ notebook: 'Untitled', notebooks: ['main', 'Untitled'] })
    const picker = openPicker(tree)
    const choices = findAll(picker, 'button')
    assert.deepEqual(choices.map(option => option.props.title), ['main', 'Untitled'])
    assert.deepEqual(choices.map(option => option.props['aria-current']), [false, true])
    assert.equal(picker.props['aria-label'], 'notebookPicker')
  } finally {
    fetchState.restore()
  }
})

await check('choosing another notebook asks the host to switch, once', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 95, notebooks: ['main', 'Untitled'] }))
  try {
    const tree = primedTree({ notebooks: ['main', 'Untitled'] })
    await findAll(openPicker(tree), 'button')[1].props.onClick()
    assert.ok(!flatten(rerender()).some(node => node.props.className === 'dshj-pages'))
    const sent = fetchState.calls.map((call) => call.command).filter((command) => command !== null)
    assert.equal(sent.length, 1, 'one switch, not one per render')
    assert.equal(sent[0].action, 'switchNotebook')
    assert.equal(sent[0].notebook, 'Untitled')
  } finally {
    fetchState.restore()
  }
})

await check('new notebook lets the user choose a project folder and filename before creating', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 96, folders: ['reports'], root: '/project' }))
  try {
    const tree = primedTree({})
    const button = byText(tree, 'newNotebook')
    assert.ok(button !== undefined, 'a session with one notebook still needs a way to start another')
    assert.equal(button.props.title, 'newNotebookHint')
    await button.props.onClick()
    assert.equal(fetchState.calls.filter(c => c.command).length, 0)
    const dialog = () => findAll(rerender(), 'dialog').find(d => d.props['aria-label'] === 'createTitle')
    assert.equal(button.props['aria-haspopup'], 'dialog')
    fieldOf(dialog(), 'fileName').props.onChange({ target: { value: 'daily' } })
    await byText(dialog(), 'reports').props.onClick()
    assert.equal(textOf(findAll(dialog(), 'output')[0]), 'reports/daily.ipynb')
    await byText(dialog(), 'project').props.onClick()
    assert.equal(textOf(findAll(dialog(), 'output')[0]), 'daily.ipynb')
    await byText(dialog(), 'reports').props.onClick()
    fieldOf(dialog(), 'fileName').props.onChange({ target: { value: 'daily.ipynb' } })
    await byText(dialog(), 'createFile').props.onClick()
    assert.equal(dialog(), undefined)
    const sent = fetchState.calls.map((call) => call.command).filter((command) => command !== null)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].action, 'newNotebook')
    assert.equal(sent[0].path, 'reports/daily.ipynb')
  } finally {
    fetchState.restore()
  }
})

await check('new notebook accepts nested paths, prevents traversal and does not submit while composing or cancelling', async () => {
  const fetchState = installFetch(viewOf([], { folders: [], root: '/project' }))
  try {
    await byText(primedTree(), 'newNotebook').props.onClick()
    assert.ok(textOf(rerender()).includes('emptyFolder'))
    byText(rerender(), 'enterFolder').props.onClick()
    const enter = (key, value) => fieldOf(rerender(), key).props.onChange({ target: { value } })
    enter('localPath', '../outside')
    assert.equal(byText(rerender(), 'createFile').props.disabled, true)
    enter('localPath', '数据/报表/')
    enter('fileName', '每周汇总')
    assert.equal(textOf(findAll(rerender(), 'output')[0]), '数据/报表/每周汇总.ipynb')
    fieldOf(rerender(), 'fileName').props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } })
    findAll(rerender(), 'dialog')[0].props.onCancel({ preventDefault() {} })
    assert.equal(findAll(rerender(), 'dialog').length, 0)
    assert.equal(fetchState.calls.filter(c => c.command).length, 0)
  } finally { fetchState.restore() }
})

await check('new notebook retains the chosen folder and name on collision, then accepts the corrected path', async () => {
  const fetchState = installFetch(viewOf([], { folders: ['analysis'], root: '/project' }))
  try {
    await byText(primedTree(), 'newNotebook').props.onClick()
    await byText(rerender(), 'analysis').props.onClick()
    const original = globalThis.fetch
    globalThis.fetch = async () => ({ json: async () => ({ error: 'File already exists. Choose another name.' }) })
    await byText(rerender(), 'createFile').props.onClick()
    globalThis.fetch = original
    assert.ok(textOf(findAll(rerender(), 'dialog')[0]).includes('fileExists'))
    assert.equal(fieldOf(rerender(), 'fileName').props.value, 'untitled')
    fieldOf(rerender(), 'fileName').props.onChange({ target: { value: 'fixed' } })
    assert.ok(!textOf(rerender()).includes('fileExists'))
    fieldOf(rerender(), 'fileName').props.onKeyDown({ key: 'Enter', preventDefault() {} })
    await tick()
    assert.equal(fetchState.calls.find(c => c.command).command.path, 'analysis/fixed.ipynb')
  } finally { fetchState.restore() }
})

await check('visible tab reports focused Markdown cell and releases on hide without sharing drafts', async () => {
  const cell = cellOf({ kind: 'markdown' })
  const view = viewOf([cell], { notebookId: 'page' })
  const net = installFetch(view)
  const fresh = loadBundle()
  const render = visible => {
    fresh.React.reset()
    const tree = fresh.component('sidebar.right.pane.tab')({ ...panelProps, useTabInfo: () => ({ tab: { visible } }) })
    return { tree, cleanup: () => fresh.React.effects.forEach(fn => fn?.()) }
  }
  try {
    fresh.slots[0] = view
    const hidden = render(false)
    assert.ok(!net.calls.some(c => c.command))
    const node = findComponent(hidden.tree, p => p.cell?.id === cell.id)
    node.type(node.props).props.onFocusCapture()
    fresh.slots[5] = { page: { [cell.id]: 'private draft' } }
    const visible = render(true)
    try {
      const state = net.calls.find(c => c.command)?.command
      assert.equal(state.visible, true)
      assert.equal(state.id, cell.id)
      assert.equal(state.dirty, true)
      assert.ok(!JSON.stringify(state).includes('private draft'))
    } finally { visible.cleanup() }
    assert.equal(net.calls.at(-1).command.visible, false)
  } finally { net.restore() }
})

await check('a switch in another window reloads this one instead of patching it', async () => {
  const source = installEventSource()
  const fetchState = installFetch(viewOf([cellOf({ id: 'c1', source: 'main_cell = 1' })], { revision: 97 }))
  try {
    const props = { sessionId: 's1', t: (key) => key }
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = viewOf([cellOf({ id: 'c1', source: 'main_cell = 1' })], { revision: 97 })
    page.component('sidebar.right.pane.tab')(props)
    const before = fetchState.calls.length
    source.instances[0].emit({ type: 'notebook', notebook: 'Untitled' })
    // A reload, because the cell list belongs to a document that is no longer on screen.
    assert.equal(fetchState.calls.length, before + 1)
    assert.equal(fetchState.calls.at(-1).command, null, 'a read, not a command')
    // A window that missed the frame still gets there through the poll, so the switch is not lost.
    assert.equal(fetchState.calls.at(-1).url.includes('since='), false, 'the whole view, not a delta')
  } finally {
    fetchState.restore()
    source.restore()
  }
})

await check('drafts survive a switch away from the page they belong to', () => {
  const storage = installSessionStorage({})
  const fetchState = installFetch(viewOf([cellOf()], { revision: 98 }))
  try {
    const props = { sessionId: 's1', t: (key) => key }
    page.React.reset()
    page.slots.length = 0
    page.slots[0] = viewOf([cellOf()], { revision: 98 })
    // A draft typed on `main`, then the host's answer to a switch: a different document.
    page.slots[5] = { main: { c1: 'only in main' } }
    page.component('sidebar.right.pane.tab')(props)
    const saved = JSON.parse(storage.map.get('dshj:draft:s1'))
    assert.deepEqual(saved.drafts, { main: { c1: 'only in main' } }, 'the text is stored per page')
    assert.equal(saved.notebook, 'main')
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

console.log('\nseveral servers')

/** One entry of the describe list the host sends (never a credential). */
function serverOf(overrides = {}) {
  const key = overrides.key ?? 'http://127.0.0.1:9002'
  return {
    key,
    url: overrides.url ?? key,
    label: overrides.label ?? key.replace(/^https?:\/\//, ''),
    authMode: 'token',
    hasCredentials: true,
    default: false,
    ...overrides,
  }
}

/**
 * The server fields `view()` sends once a session can hold several servers.
 *
 * Mirrors the host contract: `server` is the resolved key of the page, `serverUrl` is null when the
 * key is unknown there, and `serverConnected` says whether the registry still has it.
 */
function serverFields(servers, options = {}) {
  const bound = options.server === undefined ? (servers[0]?.key ?? null) : options.server
  const known = servers.find((entry) => entry.key === bound)
  return {
    configured: servers.length > 0,
    defaultServer: known?.default === true ? known.key : (servers[0]?.key ?? undefined),
    servers,
    server: bound,
    serverUrl: options.serverUrl === undefined ? (known?.url ?? null) : options.serverUrl,
    serverConnected: options.serverConnected === undefined ? known !== undefined : options.serverConnected,
    ...options.extra,
  }
}

/** The panel props every server test drives. */


await check('an older host cannot silently run stale saved code', () => {
  const fake = installFetch(viewOf([cellOf()]))
  try {
    primedTree({ notebookId: 'p1', syncMode: undefined })
    page.slots[5] = { p1: { c1: 'print(42)' } }
    byText(rerender(), 'runAll').props.onClick()
    assert.equal(page.slots[1], 'restartHost')
    assert.equal(fake.calls.some(call => call.command?.action === 'runAll'), false)
  } finally { fake.restore() }
})

await check('Esc and reopening keep the draft, Run all carries only this page', async () => {
  const extra = { notebookId: 'p1', notebook: 'main' }
  const fake = installFetch(viewOf([cellOf()], extra))
  try {
    primedTree(extra)
    page.slots[5] = { p1: { c1: 'print(42)' }, p2: { c1: 'other' } }
    const props = () => findComponent(rerender(), props => props.cell?.id === 'c1').props
    props().onCancel()
    props().onEdit('c1', cellOf().source)
    assert.equal(props().draft, 'print(42)')
    await byText(rerender(), 'runAll').props.onClick()
    const command = fake.calls.find(call => call.command?.action === 'runAll').command
    assert.equal(command.notebookId, 'p1')
    assert.deepEqual(command.drafts, [{ id: 'c1', source: 'print(42)', base: cellOf().source }])
  } finally { fake.restore() }
})

await check('a rejected run keeps the local text and releases the running badge', async () => {
  const fake = installFetch({ error: 'unavailable' })
  try {
    primedTree({ notebookId: 'p1' })
    page.slots[5] = { p1: { c1: 'my draft' } }
    const props = findComponent(rerender(), props => props.cell?.id === 'c1').props
    await props.onRun('c1', props.draft)
    assert.equal(page.slots[5].p1.c1, 'my draft')
    assert.notEqual(page.slots[0].cells[0].status, 'running')
  } finally { fake.restore() }
})

await check('a remote conflict offers only a copy and targets the visible project', async () => {
  const remote = { root: 'data/project', server: 'http://host', status: 'conflict' }
  const fake = installFetch(viewOf([cellOf()], { notebookId: 'p1', remote }))
  try {
    const tree = primedTree({ notebookId: 'p1', remote })
    flatten(tree).find(node => node.props?.className === 'dshj-project').props.onClick()
    const panel = rerender()
    assert.equal(fieldOf(panel, 'projectPath').props.value, remote.root)
    assert.equal(byText(panel, 'saveRemote'), undefined)
    await byText(panel, 'copyRemote').props.onClick()
    const command = fake.calls.find(call => call.command?.action === 'saveRemote').command
    assert.equal(command.copy, true)
    assert.equal(command.root, remote.root)
    assert.equal(command.notebookId, 'p1')
  } finally { fake.restore() }
})

// Keep the file pane mounted across clicks, with refs and effects independent of the parent.
function projectBrowser(respond, kernel, ui) {
  const { document, window, fetch } = globalThis
  const { React, slots, component } = loadBundle(ui)
  Object.assign(globalThis, { document, window })
  const remote = { root: 'work/analysis', server: 'https://example.test', status: 'local' }
  const view = viewOf([cellOf()], { notebookId: 'page1', server: remote.server, remote, kernel })
  const calls = []
  globalThis.fetch = async (_url, options) => {
    const cmd = options?.body ? JSON.parse(options.body) : null
    if (cmd) calls.push(cmd)
    return { json: () => cmd?.action === 'projectFiles' ? respond(cmd) : view }
  }
  slots[0] = view
  const panel = () => {
    React.reset()
    return component('sidebar.right.pane.tab')(panelProps)
  }
  flatten(panel()).find(node => node.props?.className === 'dshj-project').props.onClick()
  const files = findComponent(panel(), props => 'canRead' in props)
  const hooks = makeReact([])
  const refs = []
  let i, cleanup
  React.useState = hooks.useState
  React.useRef = initial => refs[i++] ??= { current: initial }
  React.useEffect = fn => { cleanup ??= fn() }
  const render = () => {
    hooks.reset()
    i = 0
    return files.type(files.props)
  }
  render()
  return { render, calls, close() { cleanup?.(); globalThis.fetch = fetch } }
}

await check('project files browse by relative path, preview inert text and insert only quoted Python without running', async () => {
  const name = 'Café "run".tsv'
  const browser = projectBrowser(({ mode, path }) => {
    if (mode === 'preview') return { text: '<script>preview only</script>', truncated: true }
    return { entries: path ? [{ name, type: 'file', size: 140 }] : [{ name: 'raw', type: 'directory' }] }
  }, { name: 'python3' })
  const { calls, render } = browser
  try {
    await tick()
    const target = { notebookId: 'page1', sessionId: 's1', server: 'https://example.test' }
    const root = 'work/analysis'
    assert.deepEqual(calls, [{ action: 'projectFiles', mode: 'list', path: '', root, ...target }])
    await chartButton(render(), 'raw').props.onClick()
    assert.equal(calls.at(-1).path, 'raw')
    await chartButton(render(), 'filePreview · ' + name).props.onClick()
    assert.equal(calls.at(-1).path, 'raw/' + name)
    assert.equal(textOf(findAll(render(), 'pre')[0]), '<script>preview only</script>')
    assert.equal(findAll(render(), 'script').length, 0)
    assert.match(textOf(render()), /fileShort/)
    chartButton(render(), 'fileBack').props.onClick()
    await chartButton(render(), 'fileUp').props.onClick()
    assert.equal(calls.at(-1).path, '')
    await chartButton(render(), 'raw').props.onClick()
    const row = flatten(render()).find(n => n.props?.onContextMenu)
    row.props.onContextMenu({ preventDefault() {} })
    assert.equal(findAll(render(), 'pre').length, 0)
    await byText(render(), 'fileRead').props.onClick()
    assert.deepEqual(calls.filter(c => c.action !== 'projectFiles'), [{
      action: 'addCell', kind: 'code', projectRoot: root, ...target,
      source: 'import pandas as pd\ndf = pd.read_csv("raw/Café \\"run\\".tsv", sep="\\t")\ndf.head()',
    }])
    assert.ok(!JSON.stringify(calls).includes('preview only'))
  } finally { browser.close() }
})

await check('project files open notebooks as copies and hide Python insertion for shared or non-Python kernels', async () => {
  for (const kernel of [{ name: 'python3', shared: true }, { name: 'ir' }]) {
    const browser = projectBrowser(() => ({ entries: [
      { name: 'old.ipynb', type: 'notebook' }, { name: 'big.csv', type: 'file', size: 8 * 1024 * 1024 + 1 },
    ] }), kernel)
    const { calls, render } = browser
    try {
      await tick()
      chartButton(render(), 'filePreview · big.csv').props.onClick()
      assert.equal(calls.length, 1)
      assert.equal(byText(render(), 'fileDownload').props.disabled, true)
      assert.equal(byText(render(), 'fileRead'), undefined)
      chartButton(render(), 'fileBack').props.onClick()
      await chartButton(render(), 'openRemote · old.ipynb').props.onClick()
      assert.equal(calls.at(-1).action, 'openRemote')
      assert.equal(calls.at(-1).path, 'work/analysis/old.ipynb')
    } finally { browser.close() }
  }
})

await check('project upload enforces limits, sends binary data only on upload, refreshes and downloads original bytes', async () => {
  const browser = projectBrowser(({ mode }) => mode === 'list'
    ? { entries: [{ name: 'bytes.bin', type: 'file' }] }
    : mode === 'download' ? { content: 'AP8B' } : { ok: true })
  const { calls, render } = browser
  const create = document.createElement
  try {
    await tick()
    const upload = file => fieldOf(render(), 'fileUpload').props.onChange({ target: { files: [file] } })
    await upload({ name: 'file.dat', size: 8 * 1024 * 1024 + 1 })
    assert.match(textOf(render()), /fileLimit/)
    await upload({ name: 'test.IPYNB', size: 32 })
    assert.match(textOf(render()), /fileNotebooks/)
    assert.equal(calls.length, 1)
    await upload({ name: 'bytes.bin', size: 3, arrayBuffer: async () => Uint8Array.of(0, 255, 1).buffer })
    assert.deepEqual(calls.map(c => c.mode), ['list', 'upload', 'list'])
    assert.equal(calls[1].content, 'AP8B')
    assert.equal(calls[1].path, 'bytes.bin')
    assert.equal(calls[2].content, undefined)
    let download
    document.createElement = () => ({ click() { download = this } })
    chartButton(render(), 'fileActions · bytes.bin').props.onClick()
    await byText(render(), 'fileDownload').props.onClick()
    assert.equal(calls.at(-1).mode, 'download')
    assert.equal(download.download, 'bytes.bin')
    assert.match(download.href, /^blob:/)
  } finally { document.createElement = create; browser.close() }
})

await check('an upload cannot target the previous folder during navigation', async () => {
  let release
  const browser = projectBrowser(({ path }) => path === ''
    ? { entries: [{ name: 'raw', type: 'directory' }] }
    : new Promise(resolve => { release = resolve }))
  try {
    const { render, calls } = browser
    await tick()
    const navigating = chartButton(render(), 'raw').props.onClick()
    const input = fieldOf(render(), 'fileUpload')
    assert.equal(input.props.disabled, true)
    let read = false
    await input.props.onChange({ target: { files: [{ name: 'x', size: 1, arrayBuffer() { read = true } }] } })
    assert.equal(read, false)
    assert.deepEqual(calls.map(c => c.mode), ['list', 'list'])
    release({ entries: [] })
    await navigating
    assert.equal(fieldOf(render(), 'fileUpload').props.disabled, false)
  } finally { browser.close() }
})

await check('closing project files during local file reading prevents a late upload', async () => {
  const browser = projectBrowser(() => ({ entries: [], missing: true }))
  try {
    await tick()
    assert.match(textOf(browser.render()), /fileMissing/)
    let release
    const file = { name: 'report.csv', size: 2, arrayBuffer: () => new Promise(resolve => { release = resolve }) }
    const upload = fieldOf(browser.render(), 'fileUpload').props.onChange({ target: { files: [file] } })
    browser.close()
    release(Uint8Array.of(1, 2).buffer)
    await upload
    assert.deepEqual(browser.calls.map(c => c.mode), ['list'])
  } finally { browser.close() }
})

await check('returning to files invalidates the old preview even if a new preview finishes first', async () => {
  let release
  const browser = projectBrowser(({ mode, path }) => {
    if (mode === 'list') return { entries: ['first', 'second'].map(name => ({ name, type: 'file', size: null })) }
    return path === 'first' ? new Promise(resolve => { release = resolve }) : { text: 'second file' }
  })
  try {
    const { render } = browser
    await tick()
    const first = chartButton(render(), 'filePreview · first').props.onClick()
    chartButton(render(), 'fileBack').props.onClick()
    await chartButton(render(), 'filePreview · second').props.onClick()
    release({ text: 'stale content' })
    await first
    assert.equal(textOf(findAll(render(), 'pre')[0]), 'second file')
  } finally { browser.close() }
})

await check('the notebook manager targets the displayed page and asks twice before deletion', async () => {
  const extra = { notebook: 'main', notebookId: 'page1', notebooks: ['main'], closedNotebooks: ['old'] }
  const fetchState = installFetch(viewOf([cellOf()], { revision: 99, ...extra }))
  try {
    const open = () => {
      const tree = primedTree(extra)
      assert.ok(flatten(openPicker(tree)).some(node => node.props['aria-label'] === 'closedNotebooks'))
      findAll(tree, 'button').find(b => b.props['aria-label'] === 'manageNotebook').props.onClick()
      return rerender()
    }
    fieldOf(open(), 'renameNotebook').props.onChange({ target: { value: 'results' } })
    await byText(rerender(), 'renameNotebook').props.onClick()
    await byText(open(), 'closeNotebook').props.onClick()
    byText(open(), 'deleteNotebook').props.onClick()
    const sent = () => fetchState.calls.map(call => call.command).filter(Boolean)
    assert.equal(sent().length, 2)
    await byText(rerender(), 'confirmNotebookDelete').props.onClick()
    assert.deepEqual(sent().map(c => c.action), ['renameNotebook', 'closeNotebook', 'deleteNotebook'])
    assert.equal(sent()[0].name, 'results')
    assert.equal(sent()[2].confirm, true)
    assert.ok(sent().every(c => c.notebookId === 'page1' && c.notebook === 'main'))
  } finally {
    fetchState.restore()
  }
})

await check('a renamed page keeps drafts under its stable identifier', () => {
  const fetchState = installFetch(viewOf([cellOf()]))
  try {
    primedTree({ notebook: 'results', notebookId: 'page1' })
    page.slots[5] = { page1: { c1: 'unsaved text' } }
    const tree = rerender()
    assert.equal(findComponent(tree, props => props.cell?.id === 'c1').props.draft, 'unsaved text')
  } finally {
    fetchState.restore()
  }
})

console.log('\nnotebook inspectors')

const toolButton = (tree, name) => findAll(tree, 'button').find(node => node.props['data-tool'] === name)
const variableBrowser = tree => findComponent(tree, props => 'initialTable' in props)
const inspectorPage = { notebookId: 'page1', server: 'https://lab', kernel: { name: 'python3', id: 'k1', state: 'idle' } }

await check('opening the variable browser queries metadata only and binds later reads to the same page and kernel', async () => {
  const network = installFetch({ ...inspectorPage, kernelId: 'k1', status: 'ok', total: 1,
    variables: [{ name: 'df', type: 'DataFrame', shape: [9, 2] }] })
  try {
    const tree = primedTree(inspectorPage)
    const commands = () => network.calls.map(c => c.command).filter(Boolean)
    assert.equal(commands().length, 0)
    toolButton(tree, 'vars').props.onClick()
    const browser = variableBrowser(rerender())
    await tick() // Let the notebook's GET finish before reusing its hook slots for the child.
    page.slots.length = 0
    const render = () => { page.React.reset(); return browser.type(browser.props) }
    assert.match(textOf(render()), /varsWait/)
    await tick()
    const target = { sessionId: 's1', action: 'inspectVariables', notebookId: 'page1', server: inspectorPage.server, kernelId: 'k1' }
    assert.deepEqual(commands(), [{ ...target, mode: 'list', from: 1, count: 40, search: '' }])
    const row = chartButton(render(), 'varsTable · df')
    assert.match(textOf(row), /9 × 2/)
    row.props.onClick()
    const grid = findComponent(render(), p => p.name === 'df' && p.inspect)
    const request = { mode: 'table', name: 'df', from: 21 }
    await grid.props.inspect(request)
    assert.deepEqual(commands().at(-1), { ...request, ...target })
    assert.ok(commands().every(command => command.action === 'inspectVariables'))
  } finally { network.restore() }
})

await check('no variable request when there is no kernel, while running or after a page change', () => {
  const network = installFetch({})
  try {
    const tree = primedTree({ ...inspectorPage, kernel: null })
    toolButton(tree, 'vars').props.onClick()
    assert.match(textOf(rerender()), /varsIdle/)
    Object.assign(page.slots[0], inspectorPage, { runningAll: true })
    assert.match(textOf(rerender()), /varsBusy/)
    page.slots[0].runningAll = false
    assert.ok(variableBrowser(rerender()))
    page.slots[0].notebookId = 'page2'
    assert.equal(variableBrowser(rerender()), undefined)
    page.slots[0].notebookId = 'page1'
    assert.equal(variableBrowser(rerender()), undefined)
    assert.equal(network.calls.some(c => c.command), false)
  } finally { network.restore() }
})

await check('a live table shortcut needs an unchanged bare name, an HTML table and a matching run', () => {
  const network = installFetch({})
  try {
    const cell = cellOf({ source: 'df', runServer: inspectorPage.server, runKernelId: 'k1', runStatus: 'ok',
      outputs: [{ type: 'html', text: '<table><tr><td>1</td></tr></table>' }] })
    const el = findComponent(primedTree({ ...inspectorPage, cells: [cell] }), p => p.cell === cell)
    const shortcut = (patch = {}, draft) => findAll(el.type({ ...el.props, cell: { ...cell, ...patch },
      draft: draft ?? patch.source ?? cell.source }), 'button').find(b => textOf(b).includes('varsTable'))
    for (const patch of [{ runKernelId: 'k2' }, { runServer: 'other' }, { unexecuted: true }, { source: 'df.head()' },
      { outputs: [{ type: 'html', text: 'plain' }] }]) assert.equal(shortcut(patch), undefined)
    assert.equal(shortcut({}, 'df2'), undefined)
    shortcut().props.onClick()
    const first = variableBrowser(rerender()).props
    assert.equal(first.initialTable, 'df')
    assert.equal(variableBrowser(rerender()).props.initialTable, null)
    shortcut().props.onClick()
    const again = variableBrowser(rerender()).props
    assert.equal(again.initialTable, 'df')
    assert.notEqual(first.key, again.key)
  } finally { network.restore() }
})

await check('dependencies include unsaved drafts and let the user jump without sending a command', () => {
  const network = installFetch({})
  try {
    const cells = [cellOf({ source: 'other = 1' }), cellOf({ id: 'c2', source: 'print(x)' })]
    const tree = primedTree({ ...inspectorPage, cells })
    page.slots[5] = { page1: { c1: 'x = 123' } }
    toolButton(tree, 'deps').props.onClick()
    const panel = () => findComponent(rerender(), p => 'analysis' in p)
    const first = panel()
    assert.deepEqual(first.props.active.downstream, [{ index: 1, names: ['x'] }])
    const rendered = first.type(first.props)
    assert.match(textOf(rendered), /depsStale.*#1 → #2/)
    chartButton(rendered, 'depsJump #2').props.onClick()
    assert.equal(panel().props.active.id, 'c2')
    assert.equal(cells[0].source, 'other = 1')
    page.slots[0].kernel = { name: 'julia-1.10', id: 'j1' }
    const other = panel()
    assert.match(textOf(other.type(other.props)), /depsNotPython/)
    assert.equal(network.calls.some(c => c.command), false)
  } finally { network.restore() }
})

await check('dependency review preselects the transitive chain, keeps unrelated drafts local and allows deselection', async () => {
  const cells = [
    cellOf({ source: 'x = 1' }), cellOf({ id: 'c2', source: 'note = 1' }),
    cellOf({ id: 'c3', source: 'y = x + 1' }), cellOf({ id: 'c4', kind: 'markdown', source: '# Intro' }),
    cellOf({ id: 'c5', source: 'print(y)' }), cellOf({ id: 'c6', source: '  ' }),
  ]
  const network = installFetch(viewOf(cells, inspectorPage))
  try {
    const tree = primedTree({ ...inspectorPage, cells })
    page.slots[5] = { page1: { c1: 'x = 2', c2: 'private draft' } }
    toolButton(tree, 'deps').props.onClick()
    const deps = findComponent(rerender(), p => p.analysis)
    byText(deps.type(deps.props), 'runAffected').props.onClick()
    const modal = findComponent(rerender(), p => p.plan)
    assert.deepEqual(modal.props.plan.affected, ['c1', 'c3', 'c5'])
    assert.equal(network.calls.some(c => c.command), false)
    await tick()
    page.slots.length = 0
    const render = () => { page.React.reset(); return modal.type(modal.props) }
    const inputs = () => findAll(render(), 'input')
    assert.deepEqual(inputs().map(item => item.props.checked), [true, false, true, true, true])
    inputs()[3].props.onChange()
    await byText(render(), 'runSelected · 2').props.onClick()
    const cmd = network.calls.find(c => c.command)?.command
    assert.deepEqual(cmd, {
      action: 'runPlan', sessionId: 's1', notebookId: 'page1', revision: 99, server: inspectorPage.server,
      ids: ['c1', 'c3'], stopOnError: true, drafts: [{ id: 'c1', base: 'x = 1', source: 'x = 2' }],
    })
  } finally { network.restore() }
})

await check('range presets include the focused cell, reject empty or stale submissions and let users continue on error', async () => {
  const cells = ['a', 'b', 'c'].map(id => cellOf({ id }))
  const network = installFetch(viewOf(cells, inspectorPage))
  try {
    const tree = primedTree({ ...inspectorPage, cells })
    findComponent(tree, p => p.cell?.id === 'b').props.focusCell('b', true)
    chartButton(rerender(), 'runPlan').props.onClick()
    const modal = findComponent(rerender(), p => p.plan)
    const original = page.slots[0]
    page.slots[0] = { ...original, remote: { server: inspectorPage.server, root: 'changed' } }
    assert.equal(findComponent(rerender(), p => p.plan).props.stale, true)
    page.slots[0] = original
    page.slots[0] = { ...page.slots[0], revision: page.slots[0].revision + 1 }
    assert.equal(findComponent(rerender(), p => p.plan).props.stale, true)
    await tick()
    page.slots.length = 0
    const render = (stale = false) => { page.React.reset(); return modal.type({ ...modal.props, stale }) }
    const checks = () => findAll(render(), 'input').map(item => item.props.checked)
    byText(render(), 'planThrough #2').props.onClick()
    assert.deepEqual(checks(), [true, true, false, true])
    byText(render(), 'planNone').props.onClick()
    assert.equal(byText(render(), 'runSelected · 0').props.disabled, true)
    byText(render(), 'planFrom #2').props.onClick()
    assert.deepEqual(checks(), [false, true, true, true])
    assert.equal(byText(render(true), 'runSelected · 2').props.disabled, true)
    findAll(render(), 'input').at(-1).props.onChange()
    await byText(render(), 'runSelected · 2').props.onClick()
    const cmd = network.calls.find(c => c.command).command
    assert.equal(cmd.stopOnError, false)
    assert.deepEqual(cmd.ids, ['b', 'c'])
  } finally { network.restore() }
})

await check('queue distinguishes skip, stop after this cell, and cancellation of a submitted cell', async () => {
  const cells = [cellOf({ id: 'a', status: 'running', phase: 'executing' }),
    cellOf({ id: 'b', status: 'running', phase: 'queued', canCancel: true, rev: 17 }),
    cellOf({ id: 'c' })]
  const batch = { id: 'job', ids: ['a', 'c'], index: 0 }
  const network = installFetch(viewOf(cells, inspectorPage))
  try {
    const tree = primedTree({ ...inspectorPage, cells, batch, runningAll: true })
    const item = findComponent(tree, p => p.cell?.id === 'b')
    const cancel = byText(item.type(item.props), 'cancelQueued')
    const queue = findComponent(tree, p => p.batch === batch)
    await tick()
    page.slots.length = 0
    const render = () => { page.React.reset(); return queue.type(queue.props) }
    byText(render(), 'runQueue · 1 / 2').props.onClick()
    const open = render()
    assert.equal(chartButton(open, 'skipRunCell #1'), undefined)
    await chartButton(open, 'skipRunCell #3').props.onClick()
    await byText(open, 'stopAfter').props.onClick()
    await cancel.props.onClick()
    const target = { sessionId: 's1', notebookId: 'page1' }
    assert.deepEqual(network.calls.flatMap(c => c.command || []), [
      { ...target, action: 'skipRunCell', id: 'c', batchId: 'job' },
      { ...target, action: 'stopRunAll', batchId: 'job' },
      { ...target, action: 'cancelQueued', id: 'b', ifRevision: 17 },
    ])
  } finally { network.restore() }
})

console.log('\nDataFrame table')

// Keep the grid's effects keyed like React so only a changed page request runs a probe.
function gridHarness(inspect, profileProps, ui) {
  const { document, window } = globalThis
  const { React, grid, profile } = loadBundle(ui)
  Object.assign(globalThis, { document, window })
  const effects = []
  let i
  React.useEffect = (fn, deps) => {
    const n = i++
    const old = effects[n]
    if (old && deps.every((v, j) => v === old.deps[j])) return
    old?.stop?.()
    effects[n] = { deps, stop: fn() }
  }
  return (name = 'df') => {
    i = 0
    React.reset()
    if (profileProps) return profile({ name, t: key => key, inspect, close() {}, ...profileProps })
    return grid({ name, t: key => key, inspect, onBack() {} })
  }
}
const sampleTable = (extra = {}) => ({ status: 'ok', table: {
  shape: [5, 4], total: 5, from: 1, columnFrom: 1, columns: ['city', 'visits'], dtypes: ['str', 'int64'],
  index: ['s1', 's2'], rows: [['Paris', '90'], ['Berlin', null]], nextFrom: 3, truncated: true, ...extra,
} })

await check('the grid pages by returned offsets, retains source indexes and expands without another probe', async () => {
  const calls = []
  const grid = gridHarness(async options => {
    calls.push(options)
    return sampleTable({ from: options.from, columnFrom: options.columnFrom, nextFrom: options.from + 2 })
  })
  const click = async label => {
    chartButton(grid(), label).props.onClick()
    grid()
    await tick()
  }
  assert.match(textOf(grid()), /gridLoading/)
  await tick()
  assert.deepEqual(calls[0], { mode: 'table', name: 'df', from: 1, count: 20, columnFrom: 1, columnCount: 8 })
  assert.match(textOf(grid()), /s1Paris90s2Berlin∅/)
  assert.equal(chartButton(grid(), 'gridPrev').props.disabled, true)
  await click('gridNext')
  assert.equal(calls.at(-1).from, 3)
  await click('gridPrev')
  assert.equal(calls.at(-1).from, 1)
  await click('gridRight')
  assert.equal(calls.at(-1).columnFrom, 3)
  assert.equal(chartButton(grid(), 'gridRight').props.disabled, true)
  await click('gridLeft')
  assert.equal(calls.at(-1).columnFrom, 1)
  const total = calls.length
  await click('gridExpand')
  findAll(grid(), 'dialog')[0].props.onCancel({ preventDefault() {} })
  assert.equal(findAll(grid(), 'dialog').length, 0)
  assert.equal(calls.length, total)
})

await check('grid sorts and filters duplicate labels by one-based position, including literal punctuation', async () => {
  const calls = []
  const grid = gridHarness(async options => {
    calls.push(options)
    return sampleTable({ columns: ['same', 'same'] })
  })
  const fire = async fn => { fn(); grid(); await tick() }
  grid()
  await tick()
  const second = label => chartButton(findAll(grid(), 'th')[2], label + ' · same')
  await fire(second('gridAsc').props.onClick)
  assert.equal(calls.at(-1).sortColumn, 2)
  assert.equal(calls.at(-1).direction, 'asc')
  assert.equal(findAll(grid(), 'th')[2].props['aria-sort'], 'ascending')
  await fire(second('gridDesc').props.onClick)
  assert.equal(calls.at(-1).direction, 'desc')
  await fire(second('gridUnsort').props.onClick)
  assert.equal(calls.at(-1).sortColumn, undefined)
  await fire(second('gridColumn').props.onClick)
  const search = '.*["奇"]'
  findAll(grid(), 'input')[0].props.onChange({ target: { value: search } })
  assert.equal(calls.length, 4, 'typing must not execute any probe')
  await fire(() => findAll(grid(), 'form')[0].props.onSubmit({ preventDefault() {} }))
  assert.equal(calls.at(-1).search, search)
  assert.equal(calls.at(-1).filterColumn, 2)
  await fire(chartButton(grid(), 'gridClear').props.onClick)
  assert.equal(calls.at(-1).filterColumn, undefined)
  assert.equal(calls.at(-1).search, undefined)
})

await check('grid narrows over-budget column windows and ignores late replies when the target changes', async () => {
  let resolve
  const attempts = []
  const grid = gridHarness(async options => {
    attempts.push(options.columnCount)
    if (options.name === 'old') return new Promise(done => { resolve = done })
    if (options.name === 'busy') return { status: 'busy' }
    return options.columnCount > 2 ? { status: 'limit' } : sampleTable()
  })
  grid('old')
  grid()
  await tick()
  assert.deepEqual(attempts, [8, 8, 4, 2])
  resolve(sampleTable({ columns: ['stale'] }))
  await tick()
  assert.match(textOf(grid()), /city/)
  assert.doesNotMatch(textOf(grid()), /stale/)
  chartButton(grid(), 'gridNext').props.onClick()
  grid()
  await tick()
  assert.equal(attempts.at(-1), 2)
  grid('busy')
  await tick()
  assert.match(textOf(grid('busy')), /varsBusy/)
  assert.equal(findAll(grid('busy'), 'table').length, 0)
})

await check('a page-wide search never drops columns to fit the budget and can be reset after an error', async () => {
  const calls = []
  const grid = gridHarness(async options => {
    calls.push(options)
    return options.search ? { status: 'limit' } : sampleTable()
  })
  grid()
  await tick()
  findAll(grid(), 'input')[0].props.onChange({ target: { value: 'Paris' } })
  findAll(grid(), 'form')[0].props.onSubmit({ preventDefault() {} })
  grid()
  await tick()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].filterColumn, undefined)
  assert.equal(calls[1].search, 'Paris')
  assert.match(textOf(grid()), /varsLimit/)
  findAll(grid(), 'button').find(node => textOf(node) === 'gridReset').props.onClick()
  grid()
  await tick()
  assert.deepEqual(calls[2], calls[0])
  assert.equal(findAll(grid(), 'input')[0].props.value, '')
  assert.equal(findAll(grid(), 'table').length, 1)
})

await check('grid copies only this page as TSV and guards formula-like text in headers and values', async () => {
  const grid = gridHarness(async () => sampleTable({
    columns: ['=bad', 'visits'], rows: [['\t=1+1', '-30'], ['two\nlines', null]],
  }))
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let text
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: value => { text = value } } } })
    grid()
    await tick()
    await chartButton(grid(), 'gridCopy').props.onClick()
    assert.equal(text, "gridIndex\t'=bad\tvisits\ns1\t' =1+1\t-30\ns2\ttwo lines\t")
    globalThis.navigator.clipboard.writeText = () => { throw new Error('offline') }
    await chartButton(grid(), 'taskCopied').props.onClick()
    assert.equal(findAll(grid(), 'textarea')[0].props.value, text)
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
    else delete globalThis.navigator
  }
})

const profileSample = (extra = {}) => {
  const column = { name: 'rate', position: 1, dtype: 'float64', missing: 1, unique: 4, nonfinite: 0, unsupported: 0,
    numeric: { count: 5, min: 0, q1: 1, median: 1, q3: 2, max: 10, mean: 2.8, outliers: 1, bins: [1,2,1,0,0,0,0,0,0,1] } }
  const category = { ...column, position: 3, name: 'city', dtype: 'object', numeric: undefined, unique: 2, top: [['<script>', 4], ['', 1]] }
  return { status: 'ok', profile: { shape: [6, 3], rows: 6, columnFrom: 1,
    columns: [column, { ...column, position: 2 }, category], correlations: [{ a: 1, b: 2, n: 4, r: -0.875 }], ...extra } }
}

await check('data quality opens on demand and closing it preserves the filtered table without another query', async () => {
  const calls = []
  const grid = gridHarness(async params => { calls.push(params); return sampleTable() })
  grid()
  await tick()
  findAll(grid(), 'input')[0].props.onChange({ target: { value: 'Paris' } })
  findAll(grid(), 'form')[0].props.onSubmit({ preventDefault() {} })
  grid()
  await tick()
  const profile = () => findComponent(grid(), props => 'filtered' in props)
  assert.equal(profile(), undefined)
  byText(grid(), 'profileTitle').props.onClick()
  assert.equal(profile().props.name, 'df')
  assert.equal(profile().props.filtered, true)
  profile().props.close()
  assert.equal(profile(), undefined)
  assert.equal(findAll(grid(), 'input')[0].props.value, 'Paris')
  assert.deepEqual(calls.map(c => c.mode), ['table', 'table'])
})

await check('profile shows counts, distributions, pair sizes and literal categories without extra probes', async () => {
  const calls = []
  let closed = false
  const render = gridHarness(async query => { calls.push(query); return profileSample() },
    { filtered: true, close() { closed = true } })
  assert.match(textOf(render()), /profileLoading/)
  await tick()
  const tree = render()
  assert.deepEqual(calls, [{ mode: 'profile', name: 'df', columnFrom: 1, columnCount: 10 }])
  assert.match(textOf(tree), /profileUnfiltered/)
  assert.equal(findAll(tree, 'details').length, 3)
  assert.match(textOf(findAll(tree, 'summary')[0]), /profileMissing16.67%profileUnique4profileOutliers1/)
  assert.match(textOf(tree), /profileMedian1/)
  assert.match(textOf(tree), /profileRange-0.5 – 3.5/)
  assert.match(textOf(tree), /profileTop<script>4profileBlank1/)
  assert.equal(findAll(tree, 'script').length, 0)
  byText(tree, 'profilePairs').props.onClick()
  assert.match(textOf(render()), /#1 rate#2 rate-0.875n = 4/)
  assert.equal(calls.length, 1)
  render().props.onCancel({ preventDefault() {} })
  assert.ok(closed)
})

await check('profile labels rounded int64 ranges honestly and avoids reporting unknown data as complete', async () => {
  const { columns: [x, y] } = profileSample().profile
  const large = 2 ** 62
  const render = gridHarness(async () => profileSample({ columns: [
    { ...x, numeric: { ...x.numeric, min: large, max: large + 1 } },
    { ...y, missing: 0, unsupported: 6, unique: null, numeric: undefined },
  ] }), {})
  render()
  await tick()
  const tree = render()
  assert.match(textOf(tree), /profilePrecision/)
  assert.doesNotMatch(textOf(tree), /\[461168/)
  assert.match(textOf(findAll(tree, 'summary')[1]), /profileMissing—profileUnique—profileUnsupported6/)
})

await check('profile uses real column offsets, remembers a comparison across pages and resets on a changed frame', async () => {
  const calls = []
  const render = gridHarness(async params => {
    calls.push(params)
    if (params.columnCount > 2) return { status: 'limit' }
    if (params.columnFrom > 3) return { status: 'changed' }
    const { columns } = profileSample().profile
    const first = params.columnFrom === 1
    return profileSample({ shape: [25000, 6], rows: 10000, columnFrom: params.columnFrom,
      columns: first ? columns.slice(0, 2) : [{ ...columns[0], name: 'later', position: 3 }],
      comparison: params.compareColumn && { name: 'rate', position: params.compareColumn },
      correlations: [{ a: 1, b: first ? 2 : 3, r: null, n: 1 }] })
  }, {})
  const next = async button => { button.props.onClick(); render(); await tick() }
  render()
  await tick()
  assert.deepEqual(calls.map(c => c.columnCount), [10, 5, 2])
  assert.match(textOf(render()), /profileSample 10000 \/ 25000/)
  await next(byText(render(), 'profilePairs'))
  // A native click on the picker also installs its focus listeners.
  const add = document.addEventListener
  const remove = document.removeEventListener
  document.addEventListener = document.removeEventListener = () => {}
  try {
    await next(chartButton(render(), 'profileCompare · profileAll'))
    await next(byText(render(), '#1 rate'))
    assert.equal(calls.at(-1).compareColumn, 1)
  } finally { document.addEventListener = add; document.removeEventListener = remove }
  await next(chartButton(render(), 'gridRight'))
  assert.deepEqual(calls.at(-1), { mode: 'profile', name: 'df', columnFrom: 3, columnCount: 2, compareColumn: 1 })
  assert.match(textOf(render()), /#1 rate#3 later—n = 1/)
  await next(chartButton(render(), 'gridLeft'))
  assert.equal(calls.at(-1).columnFrom, 1)
  await next(chartButton(render(), 'gridRight'))
  await next(chartButton(render(), 'gridRight'))
  assert.equal(calls.at(-1).columnFrom, 4)
  assert.match(textOf(render()), /varsChanged/)
  await next(byText(render(), 'profileReset'))
  assert.equal(calls.at(-1).compareColumn, undefined)
  assert.equal(calls.at(-1).columnFrom, 1)
})

await check('profiles discard late replies and distinguish empty, oversized and busy frames', async () => {
  let release
  const render = gridHarness(async ({ name }) => {
    if (name === 'first') return new Promise(resolve => { release = resolve })
    if (name === 'empty') return profileSample({ shape: [0, 0], rows: 0, columns: [], correlations: [] })
    if (name === 'blank') return profileSample({ shape: [0, 3], rows: 0 })
    return { status: name }
  }, {})
  render('first')
  for (const [name, message] of [['empty', 'profileNone'], ['blank', 'profileNoData'], ['too_large', 'profileOversize'], ['busy', 'varsBusy']]) {
    render(name)
    await tick()
    assert.ok(textOf(render(name)).includes(message))
  }
  release(profileSample())
  await tick()
  assert.match(textOf(render('busy')), /varsBusy/)
  assert.equal(findAll(render('busy'), 'details').length, 0)
})

/** Render the panel again without discarding the hook state a click just wrote. */
function rerender() {
  page.React.reset()
  return page.component('sidebar.right.pane.tab')({ ...panelProps, ...page.registered.slots.find(slot => slot.spec.name === 'sidebar.right.pane.tab').spec.inject('s1') })
}

/** The connections panel, when it is open. */
function connectionsOf(tree) {
  return flatten(tree).find((node) => String(node.props?.className ?? '').includes('dshj-connections'))
}

/** The add-connection form inside the open panel. */
function formOf(tree) {
  return flatten(connectionsOf(tree)).find((node) => node.type === 'form')
}

/** One input (or textarea) of the connect form, by its accessible name. */
function fieldOf(form, label) {
  return flatten(form).find((node) => (node.type === 'input' || node.type === 'textarea')
    && node.props?.['aria-label'] === label)
}

// Render the main slot and its editor separately, as the fake React has a single hook array.
let renderEditor
function openConnections(tree, options) {
  const main = page.registered.slots.find(slot => slot.spec.name === 'main')
  const panels = []
  page.ctx.get = name => name === 'layout' ? { selectPanel: id => panels.push(id) } : undefined
  assert.equal(connectionsOf(tree), undefined)
  const buttons = findAll(tree, 'button').filter(node => node.props.title === 'manageServers')
  assert.equal(buttons.length, 1)
  assert.equal(findAll(tree, 'button').some(node => ['editServerHint', 'forgetServerHint'].includes(node.props.title)), false)
  buttons[0].props.onClick()
  assert.deepEqual(panels, [main.spec.key])
  page.slots.length = 0
  page.React.reset()
  const props = main.spec.inject()
  const manager = main.Component({ t: key => key, ...props })
  for (const dispose of page.React.effects) dispose?.()
  const editor = flatten(manager).find(node => node.props?.target === props.edits.getSnapshot())
  page.slots.length = 0
  renderEditor = ({ load = false } = {}) => {
    if (!props.edits.getSnapshot()) return null
    page.React.reset()
    const result = editor.type(editor.props)
    // Give the real mount effects a turn to load suggestions when the test requests it.
    const effects = page.React.effects.slice()
    const dispose = () => effects.forEach(cleanup => cleanup?.())
    if (load) return tick().then(() => { dispose(); return renderEditor() })
    dispose()
    return result
  }
  return renderEditor(options)
}

function inlineChoices(trigger, render = rerender) {
  trigger.props.onClick()
  const list = flatten(render()).find(node => node.props?.className === 'dshj-pages')
  assert.ok(list, 'the choices expand in the panel')
  return findAll(list, 'button')
}

await check('quoting sends only the visible page, cell, revision and part, even with sync off', async () => {
  const cell = cellOf({ rev: 17, outputs: [{ type: 'text', text: 'abc' }, { type: 'error', text: 'oops' }] })
  const fields = { notebookId: 'page-1', cells: [cell], syncMode: 'off' }
  const state = installFetch(viewOf([cell], fields))
  try {
    const node = findComponent(primedTree(fields), props => props.cell === cell)
    const render = overrides => node.type({ ...node.props, ...overrides })
    const button = (label, overrides) => findAll(render(overrides), 'button').find(item => item.props.title === label)
    for (const part of ['source', 'output', 'error']) {
      await button('ref' + part[0].toUpperCase() + part.slice(1)).props.onClick()
      assert.deepEqual(state.calls.filter(item => item.command).at(-1).command, {
        sessionId: 's1', action: 'referenceCell', notebookId: 'page-1', id: 'c1', ifRevision: 17, part,
      })
    }
    assert.equal(button('refSave', { draft: 'draft' }).props.disabled, true)
    assert.equal(button('refOutput', { busy: true }), undefined)
    assert.equal(button('refError', { cell: { ...cell, status: 'running' } }), undefined)
  } finally { state.restore() }
})

await check('preparing, queued and executing remain locked while a different cell can still run', () => {
  const network = installFetch(viewOf([]))
  try {
    for (const [phase, label] of [['preparing', 'runPrep'], ['queued', 'runQueued'], ['executing', 'runActive']]) {
      const first = cellOf({ status: 'running', phase, unexecuted: true, durationMs: 3898 })
      const tree = primedTree({ cells: [first, cellOf({ id: 'second' })] })
      const render = id => {
        const el = findComponent(tree, p => p.cell?.id === id)
        return el.type(el.props)
      }
      const running = render('c1')
      const badge = flatten(running).find(n => n.props?.['data-phase'] === phase)
      assert.equal(textOf(badge), label)
      assert.doesNotMatch(textOf(running), /3\.9 s|unexecuted/)
      assert.equal(byText(running, 'run').props.disabled, true)
      assert.equal(byText(render('second'), 'run').props.disabled, false)
      assert.equal(byText(tree, 'runAll').props.disabled, true)
      assert.equal(findAll(tree, 'button').find(n => n.props.title === 'clearEvery').props.disabled, true)
    }
  } finally { network.restore() }
})

await check('settled runs distinguish waiting from execution and flag a different server or kernel', () => {
  const network = installFetch(viewOf([]))
  try {
    const fields = { server: 'https://b', servers: [{ key: 'https://b', name: 'CPU' }, { key: 'https://a', name: 'GPU' }] }
    const done = cellOf({ status: 'idle', runStatus: 'ok', runServer: 'https://a', runKernelId: 'result-kernel',
      durationMs: 1500, waitMs: 2500, historyCount: 2 })
    const tree = primedTree({ ...fields, cells: [done] })
    const el = findComponent(tree, p => p.cell === done)
    const rendered = el.type(el.props)
    assert.match(textOf(rendered), /runDone.*1\.5 s.*runWait 2\.5 s.*runFrom GPU.*result-k.*runHere CPU/)
    const origin = props => flatten(el.type({ ...el.props, ...props })).find(n => n.props?.className === 'dshj-run-from')
    assert.equal(origin({ server: done.runServer }).props['data-other'], true)
    assert.equal(origin({ server: done.runServer, kernelId: done.runKernelId }).props['data-other'], false)
    assert.equal(network.calls.some(call => call.url.includes('history=1')), false)
  } finally { network.restore() }
})

await check('history opens on demand and scopes quotes, restore and clear to the selected run and current cell revision', async () => {
  const cell = cellOf({ historyCount: 2, rev: 14, runStatus: 'ok' })
  const old = { runId: 'r1', source: 'old()', status: 'error', executionCount: 1, outputs: [{ type: 'error', text: 'failure' }] }
  const latest = { ...old, runId: 'r2', executionCount: 2, status: 'ok', source: cell.source, outputs: [] }
  const fields = { notebookId: 'p/1', cells: [cell], notes: [
    { type: 'reference', part: 'source', notebookId: 'p/1', cellId: 'c1', rev: 14, runId: 'r1', count: 1, index: 0, uid: 'h1' },
  ] }
  const network = installFetch({ ...fields, id: 'c1', rev: 14, history: [latest, old] })
  try {
    const element = tree => findComponent(tree, p => p.cell?.id === 'c1')
    const first = element(primedTree(fields))
    assert.equal(first.props.quoted, undefined, 'the historical source is independent of the current one')
    findAll(first.type(first.props), 'button').find(n => n.props.title === 'runHistory').props.onClick()
    const opened = element(rerender())
    const history = findComponent(opened.type(opened.props), p => p.cell?.id === 'c1' && p.send)
    const commands = []
    const render = extra => {
      page.React.reset()
      return history.type({ ...history.props, send: async command => { commands.push(command); return true }, close() {}, ...extra })
    }
    page.slots.length = 0
    assert.match(textOf(render()), /loading/)
    assert.ok(network.calls.some(item => item.url.endsWith('history=1&notebookId=p%2F1&id=c1')))
    await tick()
    byText(render(), 'In[1]').props.onClick()
    const selected = render()
    assert.match(textOf(selected), /old\(\)/)
    assert.equal(byText(selected, 'runCodeQuote').props.disabled, true)
    await byText(selected, 'refError').props.onClick()
    const identity = { notebookId: 'p/1', id: 'c1', ifRevision: 14 }
    assert.deepEqual(commands.pop(), { ...identity, action: 'referenceCell', part: 'error', runId: 'r1' })
    assert.equal(byText(render({ dirty: true }), 'runCopy'), undefined)
    assert.equal(byText(render({ locked: true }), 'runCopy').props.disabled, true)
    byText(render(), 'runCopy').props.onClick()
    assert.equal(commands.length, 0)
    assert.match(textOf(render()), /runCopyHint/)
    await byText(render(), 'runCopy').props.onClick()
    assert.deepEqual(commands.pop(), { ...identity, action: 'restoreRun', runId: 'r1' })
    byText(render(), 'cancel').props.onClick()
    byText(render(), 'runClear').props.onClick()
    const confirmation = render()
    assert.equal(findAll(confirmation, 'button').filter(b => textOf(b) === 'runClear').length, 1)
    await byText(confirmation, 'runClear').props.onClick()
    assert.deepEqual(commands.pop(), { ...identity, action: 'clearHistory' })
    byText(render(), 'cancel').props.onClick()
    page.slots[0] = { history: [{ ...old, sourceTruncated: true }] }
    assert.equal(byText(render(), 'runCopy'), undefined)
  } finally { network.restore() }
})

await check('manual references from multiple pages can be previewed and removed by uid', async () => {
  const note = { type: 'reference', uid: 'x', key: 'k1', notebookId: 'p1', page: 'main', index: 0, cellId: 'c1', rev: 1, part: 'source' }
  const fields = { notebookId: 'p1', notes: [note, { ...note, key: 'k2', uid: 'y', notebookId: 'p2', page: 'analysis', part: 'error' }],
    pendingNotes: 2, syncMode: 'off' }
  const state = installFetch(viewOf([cellOf()], fields))
  try {
    const tree = primedTree(fields)
    const cell = findComponent(tree, props => props.cell?.id === 'c1')
    assert.equal(cell.props.quoted, 'source')
    const items = flatten(tree).filter(n => n.props?.className === 'dshj-ref')
    assert.equal(items.length, 2)
    assert.match(textOf(items[1]), /analysis.*#1.*refError/)
    findAll(items[0], 'button')[0].props.onClick()
    assert.match(textOf(rerender()), /refHelp/)
    assert.ok(state.calls.some(item => item.url.includes('preview=1')))
    await findAll(items[1], 'button')[1].props.onClick()
    assert.deepEqual(state.calls.filter(item => item.command).map(item => item.command), [
      { sessionId: 's1', action: 'discardNote', uid: 'y' },
    ])
  } finally { state.restore() }
})

await check('the kernel picker checks live notebook paths on demand and requires confirmation for this binding', async () => {
  const fields = { server: 'https://lab.test/base', notebookId: 'p1', kernelPages: ['main', 'other'],
    kernels: [{ id: 'candidate', name: 'python3', state: 'idle', paths: ['console.py'], notebookPaths: ['work/file.ipynb'] },
      { id: 'occupied', name: 'python3', state: 'busy', notebookPaths: ['busy.ipynb'] }] }
  const state = installFetch(viewOf([cellOf()], { ...fields, revision: 400 }))
  try {
    const tree = primedTree(fields)
    assert.ok(!state.calls.some(call => call.url.includes('/tasks')))
    await findAll(tree, 'button').find(b => b.props.className === 'dshj-kernel').props.onClick()
    assert.ok(state.calls.some(call => call.url.endsWith('/tasks?server=' + encodeURIComponent(fields.server))))
    const opened = rerender()
    assert.doesNotMatch(textOf(opened), /console.py/)
    const path = name => findAll(opened, 'button').find(b => textOf(b).includes(name))
    assert.equal(path('busy.ipynb').props.disabled, true)
    path('work/file.ipynb').props.onClick()
    const dialog = rerender()
    assert.match(textOf(dialog), /kernelScope.*main, other/)
    assert.ok(!state.calls.some(call => call.command))
    await byText(dialog, 'kernelAttach').props.onClick()
    assert.deepEqual(state.calls.find(call => call.command).command, { action: 'attachKernel', kernelId: 'candidate',
      server: fields.server, path: 'work/file.ipynb', notebookId: 'p1', expectedKernelId: 'kernel-abcd1234', sessionId: 's1' })
  } finally { state.restore() }
})

for (const status of ['dead', 'unavailable']) await check(`a ${status} shared kernel can still be detached, never implicitly restarted`, async () => {
  const fields = { server: 'http://lab.test', notebookId: 'p2', kernels: [],
    kernel: { id: 'external', name: 'python3', shared: true, state: status, path: 'analysis.ipynb' } }
  const state = installFetch(viewOf([cellOf()], { ...fields, revision: 500 }))
  try {
    const tree = primedTree(fields)
    assert.match(textOf(tree), /sharedKernel.*kernelGone/)
    assert.equal(flatten(tree).find(n => n.props?.className === 'dshj-dot').props['data-ready'], 'false')
    assert.ok(findAll(tree, 'button').find(b => b.props.title === 'interrupt').props.disabled)
    assert.ok(findAll(tree, 'button').find(b => b.props.title === 'kernelRestartHelp').props.disabled)
    await findAll(tree, 'button').find(b => b.props.className === 'dshj-kernel').props.onClick()
    byText(rerender(), 'kernelDetach').props.onClick()
    const dialog = rerender()
    assert.match(textOf(dialog), /kernelDetachHelp/)
    assert.ok(!state.calls.some(call => call.command))
    await byText(dialog, 'kernelDetach').props.onClick()
    assert.deepEqual(state.calls.find(call => call.command).command, { action: 'detachKernel', kernelId: 'external',
      server: fields.server, notebookId: 'p2', expectedKernelId: 'external', sessionId: 's1' })
  } finally { state.restore() }
})

await check('the inline sync picker changes the mode without selecting a notebook', async () => {
  const state = installFetch(viewOf([cellOf()]))
  try {
    const tree = primedTree({ syncMode: 'smart' })
    findAll(tree, 'button').find(node => node.props.title === 'syncMode').props.onClick()
    const opened = rerender()
    const panel = flatten(opened).find(node => node.props?.className === 'dshj-notes')
    assert.match(textOf(panel), /smartHelp.*compactHelp/)
    assert.doesNotMatch(textOf(panel), /discardNotes|syncHelp/)
    const picker = findAll(opened, 'button').find(node => node.props.value === 'smart')
    const modes = inlineChoices(picker)
    assert.deepEqual(modes.map(item => item.props.value), ['smart', 'compact', 'off'])
    await modes[1].props.onClick()
    const commands = state.calls.map(call => call.command).filter(Boolean)
    assert.deepEqual(commands.map(cmd => [cmd.action, cmd.mode]), [['setSyncMode', 'compact']])
  } finally { state.restore() }
})

await check('the server picker lists the connections and marks the page\'s server', () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002', label: '127.0.0.1:9002', name: 'local' })
  const remote = serverOf({ key: 'http://aimax395.local:9003', label: 'aimax395.local:9003', name: 'GPU box', authMode: 'password' })
  const fields = serverFields([local, remote], { server: remote.key })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 110, ...fields }))
  try {
    const tree = primedTree(fields)
    const picker = findAll(tree, 'button').find((node) => String(node.props.className).includes('dshj-server'))
    assert.ok(picker !== undefined, 'the header must show which server this page runs on')
    assert.equal(picker.props.value, remote.key, 'the open notebook is the selected server')
    const toggle = tree => findAll(tree, 'button').find(node => node.props['data-tool'] === 'terminal')
    const pane = tree => flatten(tree).find(node => node.type?.name === 'TerminalPane')
    const status = flatten(tree).find(node => node.props?.className === 'dshj-status')
    assert.equal(toggle(status), toggle(tree))
    assert.equal(pane(tree), undefined)
    toggle(tree).props.onClick()
    const opened = rerender()
    assert.equal(pane(opened).props.server, remote.key)
    assert.equal(pane(opened).props.visible, true)
    pane(opened).props.hide()
    const hidden = rerender()
    assert.equal(pane(hidden).props.visible, false)
    toggle(hidden).props.onClick()
    assert.equal(pane(rerender()).props.visible, true)
    const options = inlineChoices(picker)
    assert.deepEqual(options.map(option => option.props.value), [local.key, remote.key])
    assert.deepEqual(options.map(option => option.props['aria-current']), [false, true])
    assert.deepEqual(options.map(textOf), ['local', 'GPU box'],
      'a named connection shows its name, not the address')
    assert.equal(picker.props['aria-label'], 'serverPicker · GPU box')
    assert.equal(picker.props.title, 'serverPicker')
    assert.notEqual(picker.props.disabled, true, 'a configured session can switch servers')
  } finally {
    fetchState.restore()
  }
})

await check('choosing a server binds the page to it with one command', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const remote = serverOf({ key: 'http://aimax395.local:9003' })
  const fields = serverFields([local, remote], { server: remote.key })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 111, ...fields }))
  try {
    const picker = findAll(primedTree(fields), 'button').find((node) => String(node.props.className).includes('dshj-server'))
    await inlineChoices(picker).find(item => item.props.value === local.key).props.onClick()
    const sent = fetchState.calls.map((call) => call.command).filter((command) => command !== null)
    assert.equal(sent.length, 1, 'one switch, not one per render')
    assert.deepEqual(sent[0], { action: 'bindServer', server: local.key, sessionId: 's1' })
  } finally {
    fetchState.restore()
  }
})

await check('a loopback connection is called localhost in the picker', () => {
  const local = serverOf({ key: 'http://127.0.0.1:8765', label: '127.0.0.1:8765' })
  const fields = serverFields([local])
  const fetchState = installFetch(viewOf([cellOf()], { revision: 113, ...fields }))
  try {
    const picker = findAll(primedTree(fields), 'button').find((node) => String(node.props.className).includes('dshj-server'))
    assert.deepEqual(inlineChoices(picker).map(textOf), ['localhost'],
      'the local machine has a name; the port is only a tooltip away')
    assert.equal(findAll(primedTree(fields), 'button').find((node) => String(node.props.className).includes('dshj-server')).props.title, 'serverPicker')
  } finally {
    fetchState.restore()
  }
})

await check('a stored connection can be edited: identity fixed, blank credential keeps the secret', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002', name: 'local' })
  const remote = serverOf({ key: 'https://kml.example/lab', name: 'KML', authMode: 'password' })
  const fields = serverFields([local, remote], { server: remote.key })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 121, ...fields }))
  try {
    const sidebar = primedTree(fields)
    await tick()
    const list = openConnections(sidebar)
    const edit = findAll(list, 'button').find(node => node.props['aria-label'] === 'editServer: KML')
    edit.props.onClick()
    const tree = renderEditor()
    let form = formOf(tree)
    assert.equal(fieldOf(form, 'serverName').props.value, 'KML')
    assert.equal(fieldOf(form, 'serverUrl').props.value, 'https://kml.example/lab')
    assert.equal(fieldOf(form, 'serverUrl').props.disabled, true, 'the address is the connection identity')
    const mode = flatten(form).find((node) => node.type === 'button' && node.props.title === 'authModeLabel')
    assert.equal(mode.props.value, 'password', 'the stored auth mode is shown')
    assert.equal(mode.props.disabled, true)
    assert.equal(fieldOf(form, 'authPassword').props.value, '', 'the host never sends a stored secret back')
    const submit = flatten(form).find((node) => node.type === 'button' && node.props.type === 'submit')
    assert.equal(textOf(submit), 'save', 'saving an edit is not creating a connection')
    assert.equal(submit.props.disabled, false, 'a blank credential means keep the stored one')
    fieldOf(form, 'serverName').props.onChange({ target: { value: 'KML prod' } })
    form = formOf(renderEditor())
    fieldOf(form, 'proxyCookie').props.onChange({ target: { value: 'accessproxy_session=fresh' } })
    form = formOf(renderEditor())
    const original = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('verification failed') }
    await form.props.onSubmit({ preventDefault() {} })
    globalThis.fetch = original
    assert.match(textOf(renderEditor()), /verification failed/)
    form = formOf(renderEditor())
    assert.equal(fieldOf(form, 'serverName').props.value, 'KML prod')
    await form.props.onSubmit({ preventDefault() {} })
    const posts = fetchState.calls.filter((call) => call.command?.action === 'connectServer')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].command, {
      action: 'connectServer',
      url: 'https://kml.example/lab',
      name: 'KML prod',
      cookie: 'accessproxy_session=fresh',
    })
    assert.equal('password' in posts[0].command, false, 'a blank field must not clear the stored password')
    assert.equal(renderEditor(), null)
  } finally {
    fetchState.restore()
  }
})

await check('with no server configured the picker is disabled and says so', () => {
  const fields = serverFields([], { server: null, serverUrl: null, serverConnected: false })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 112, ...fields }))
  try {
    const tree = primedTree(fields)
    const picker = findAll(tree, 'button').find((node) => String(node.props.className).includes('dshj-server'))
    assert.equal(picker.props.disabled, true, 'nothing to choose yet')
    assert.equal(picker.props.value, '')
    assert.equal(textOf(picker), 'serverNotConnected')
    assert.ok(formOf(openConnections(tree)), 'the manager can add the first server')
  } finally {
    fetchState.restore()
  }
})

await check('a page bound to a forgotten server says so, and Run still asks the host', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const gone = 'http://old.local:9004'
  const fields = serverFields([local], { server: gone, serverUrl: gone, serverConnected: false })
  const fetchState = installFetch(viewOf([cellOf()], { revision: 113, ...fields, kernel: undefined }))
  try {
    const tree = primedTree({ ...fields, kernel: undefined })
    const picker = findAll(tree, 'button').find((node) => String(node.props.className).includes('dshj-server'))
    assert.equal(picker.props.value, gone, 'the page keeps its key even though the server is gone')
    assert.deepEqual(inlineChoices(picker).map(option => option.props.value), [gone, local.key],
      'the forgotten key still has to be representable, or the picker has no valid value')
    const row = flatten(tree).find((node) => String(node.props?.className ?? '').startsWith('dshj-kernel'))
    assert.match(row.props.className, /dshj-server-off/, 'the kernel row carries the error styling')
    assert.equal(row.props.role, 'status')
    assert.match(textOf(row), /serverNotConnected/)
    assert.match(textOf(row), /old\.local:9004/, 'and names the server it cannot reach')
    // The host's error is the useful one: the command must still be sent.
    const cell = findComponent(tree, (props) => props.cell?.id === 'c1')
    await cell.props.onRun('c1', 'print(1)')
    await tick()
    assert.ok(fetchState.calls.some((call) => call.command?.action === 'runCell'), 'Run still posts runCell')
  } finally {
    fetchState.restore()
  }
})

await check('the connection panel lists what is connected and forgets on request', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002', authMode: 'token' })
  const remote = serverOf({ key: 'http://aimax395.local:9003', authMode: 'password' })
  const proxy = serverOf({ key: 'https://proxy.example', authMode: 'cookie' })
  const fields = serverFields([local, remote, proxy])
  const fetchState = installFetch(viewOf([cellOf()], { revision: 114, ...fields }))
  try {
    const first = primedTree(fields)
    assert.equal(connectionsOf(first), undefined, 'the panel starts closed: the header stays a header')
    const opened = openConnections(first)
    const panel = connectionsOf(opened)
    assert.ok(panel !== undefined, 'pressing Connect… must reveal the connection list')
    assert.equal(findAll(panel, 'button').filter(node => node.props.title === 'editServerHint').length, 3)
    assert.equal(panel.props.role, 'region')
    assert.equal(panel.props['aria-label'], 'connectionsTitle')
    assert.match(textOf(panel), /127\.0\.0\.1:9002/)
    assert.match(textOf(panel), /aimax395\.local:9003/)
    const chips = flatten(panel).filter(node => node.props?.className === 'dshj-auth-chip')
    assert.deepEqual(chips.map(textOf), ['authToken', 'authPassword', 'authCookie'])
    const forgets = flatten(panel).filter((node) => node.type === 'button' && textOf(node) === 'forgetServer')
    assert.equal(forgets.length, 3, 'one Forget per connection')
    assert.equal(forgets[1].props['aria-label'], 'forgetServer: aimax395.local:9003')
    forgets[1].props.onClick()
    assert.equal(fetchState.calls.some(call => call.command), false)
    await byText(renderEditor(), 'confirmForget').props.onClick()
    await tick()
    const sent = fetchState.calls.map((call) => call.command).filter((command) => command !== null)
    assert.deepEqual(sent, [{ action: 'forgetServer', server: remote.key, confirm: true }])
  } finally {
    fetchState.restore()
  }
})

const localCandidate = { id: 'candidate-a', port: 8888, url: 'http://127.0.0.1:8888', authMode: 'token', added: false }
const localChoices = tree => findAll(tree, 'button').filter(button => button.props.className === 'dshj-local-choice')

await check('local suggestions only prefill the editor and an explicit add references the host token', async () => {
  const fields = serverFields([])
  const candidates = [localCandidate, { ...localCandidate, id: 'known', port: 8889, url: 'http://127.0.0.1:8889', added: true }]
  const state = installFetch(viewOf([], { ...fields, candidates }))
  try {
    const sidebar = primedTree(fields)
    assert.ok(!state.calls.some(call => call.url.includes('discover')))
    let tree = await openConnections(sidebar, { load: true })
    assert.ok(state.calls.some(call => call.url === 'api/jupyterlab/tasks?discover=1'))
    assert.equal(fieldOf(formOf(tree), 'serverUrl').props.value, '')
    const [first, known] = localChoices(tree)
    assert.equal(known.props.disabled, true)
    assert.match(textOf(known), /serverAdded/)
    first.props.onClick()
    tree = renderEditor()
    assert.equal(fieldOf(formOf(tree), 'serverName').props.value, 'localName · 8888')
    assert.equal(fieldOf(formOf(tree), 'serverUrl').props.value, localCandidate.url)
    assert.equal(fieldOf(formOf(tree), 'authToken').props.value, '')
    assert.equal(fieldOf(formOf(tree), 'authToken').props.placeholder, 'useLocalToken')
    assert.equal(byText(tree, 'verifyAdd').props.disabled, false)
    byText(tree, 'cancel').props.onClick()
    tree = renderEditor()
    assert.equal(fieldOf(formOf(tree), 'serverUrl').props.value, '')
    localChoices(tree)[0].props.onClick()
    fieldOf(formOf(renderEditor()), 'serverName').props.onChange({ target: { value: 'Data lab' } })
    assert.ok(!state.calls.some(call => call.command))
    await formOf(renderEditor()).props.onSubmit({ preventDefault() {} })
    assert.deepEqual(state.calls.map(call => call.command).filter(Boolean), [{
      action: 'connectServer', name: 'Data lab', url: localCandidate.url, localId: localCandidate.id, useLocalToken: true,
    }])
  } finally { state.restore() }
})

await check('rechecking preserves manual input, invalidates stale choices and never transfers a local credential', async () => {
  const fields = serverFields([])
  const view = viewOf([], { ...fields, candidates: [] })
  const state = installFetch(view)
  try {
    let tree = await openConnections(primedTree(fields), { load: true })
    assert.match(textOf(tree), /noLocal/)
    fieldOf(formOf(tree), 'serverUrl').props.onChange({ target: { value: 'https://manual.test' } })
    fieldOf(formOf(tree), 'proxyCookie').props.onChange({ target: { value: 'secret' } })
    view.candidates = [localCandidate, { ...localCandidate, id: 'b', port: 8890, url: 'http://127.0.0.1:8890', authMode: 'password' }]
    byText(tree, 'checkLocal').props.onClick()
    tree = await renderEditor({ load: true })
    assert.equal(fieldOf(formOf(tree), 'serverUrl').props.value, 'https://manual.test')
    localChoices(tree)[1].props.onClick()
    tree = renderEditor()
    assert.equal(fieldOf(formOf(tree), 'proxyCookie').props.value, '')
    assert.equal(byText(tree, 'verifyAdd').props.disabled, true)
    fieldOf(formOf(tree), 'authPassword').props.onChange({ target: { value: 'password' } })
    assert.equal(byText(renderEditor(), 'verifyAdd').props.disabled, false)
    view.candidates = [localCandidate]
    byText(tree, 'checkLocal').props.onClick()
    tree = await renderEditor({ load: true })
    assert.match(textOf(tree), /localChanged/)
    assert.equal(byText(tree, 'verifyAdd').props.disabled, true)
    localChoices(tree)[0].props.onClick()
    tree = renderEditor()
    assert.equal(fieldOf(formOf(tree), 'authToken').props.value, '')
    fieldOf(formOf(tree), 'serverUrl').props.onChange({ target: { value: 'https://other.test' } })
    tree = renderEditor()
    assert.equal(fieldOf(formOf(tree), 'serverName').props.value, '', 'a suggested port does not label a different host')
    assert.equal(byText(tree, 'connect').props.disabled, true)
    await formOf(tree).props.onSubmit({ preventDefault() {} })
    assert.ok(!state.calls.some(call => call.command))
    fieldOf(formOf(tree), 'authToken').props.onChange({ target: { value: 'manual-token' } })
    await formOf(renderEditor()).props.onSubmit({ preventDefault() {} })
    assert.deepEqual(state.calls.at(-1).command, {
      action: 'connectServer', url: 'https://other.test', token: 'manual-token',
    })
  } finally { state.restore() }
})

await check('the connect form posts a token, then closes', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const fetchState = installFetch(viewOf([cellOf()], { revision: 115, ...fields }))
  try {
    const opened = openConnections(primedTree(fields))
    let form = formOf(opened)
    assert.ok(form !== undefined, 'the panel must offer a form, not just a list')
    assert.equal(flatten(form).find((node) => node.type === 'button' && node.props.type === 'submit').props.disabled, true,
      'an empty address cannot be sent')
    // Password is the default; a token is one mode switch away.
    const mode = flatten(form).find((node) => node.type === 'button' && node.props.title === 'authModeLabel')
    inlineChoices(mode, renderEditor).find(item => item.props.value === 'token').props.onClick()
    form = formOf(renderEditor())
    fieldOf(form, 'serverUrl').props.onChange({ target: { value: 'http://localhost:9003' } })
    form = formOf(renderEditor())
    fieldOf(form, 'authToken').props.onChange({ target: { value: 'sekret-token' } })
    form = formOf(renderEditor())
    await form.props.onSubmit({ preventDefault() {} })
    const posts = fetchState.calls.filter((call) => call.command?.action === 'connectServer')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].command, {
      action: 'connectServer',
      url: 'http://localhost:9003',
      token: 'sekret-token',
    })
    // The credential travels in the body and nowhere else.
    assert.equal(posts[0].url, 'api/jupyterlab/tasks')
    assert.doesNotMatch(posts[0].url, /sekret-token/)
    assert.equal(connectionsOf(renderEditor()), undefined, 'a successful connection closes the panel')
  } finally {
    fetchState.restore()
  }
})

await check('password is the default, there is no username, and a name is sent along', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const fetchState = installFetch(viewOf([cellOf()], { revision: 116, ...fields }))
  try {
    let tree = openConnections(primedTree(fields))
    let form = formOf(tree)
    // Password is the first mode, so the form starts ready for the common case behind a gateway.
    assert.ok(fieldOf(form, 'authPassword') !== undefined, 'the form must default to password auth')
    assert.equal(fieldOf(form, 'authToken'), undefined, 'a password connection shows no token field')
    assert.equal(fieldOf(form, 'username'), undefined, 'Jupyter ignores the username: do not ask for it')
    fieldOf(form, 'serverName').props.onChange({ target: { value: 'GPU box' } })
    form = formOf(renderEditor())
    fieldOf(form, 'serverUrl').props.onChange({ target: { value: 'http://localhost:9004' } })
    form = formOf(renderEditor())
    fieldOf(form, 'authPassword').props.onChange({ target: { value: 'pw-secret' } })
    form = formOf(renderEditor())
    await form.props.onSubmit({ preventDefault() {} })
    const posts = fetchState.calls.filter((call) => call.command?.action === 'connectServer')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].command, {
      action: 'connectServer',
      url: 'http://localhost:9004',
      name: 'GPU box',
      password: 'pw-secret',
    })
    assert.equal('token' in posts[0].command, false, 'password mode must not send a token field')
    assert.equal('username' in posts[0].command, false, 'the form has no username to send')
  } finally {
    fetchState.restore()
  }
})

await check('a failed connection keeps the form open and shows the host\'s error', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const view = viewOf([cellOf()], { revision: 117, ...fields })
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const command = init.body === undefined ? null : JSON.parse(init.body)
    calls.push({ url: String(url), command })
    if (command?.action === 'connectServer') {
      return { status: 200, json: async () => ({ error: 'JUPYTER_AUTH: the token was rejected' }) }
    }
    return { status: 200, json: async () => ({ ...view, revision: view.revision + calls.length }) }
  }
  try {
    const sidebar = primedTree(fields)
    await tick()
    let tree = openConnections(sidebar)
    fieldOf(formOf(tree), 'serverUrl').props.onChange({ target: { value: 'http://bad.local:9005' } })
    tree = renderEditor()
    fieldOf(formOf(tree), 'authPassword').props.onChange({ target: { value: 'wrong-password' } })
    tree = renderEditor()
    await formOf(tree).props.onSubmit({ preventDefault() {} })
    tree = renderEditor()
    const panel = connectionsOf(tree)
    assert.ok(panel !== undefined, 'a rejected connection must not close the panel')
    const banner = flatten(tree).find((node) => String(node.props?.className ?? '').includes('dshj-err'))
    assert.ok(banner !== undefined, 'the host error must be on screen')
    assert.match(textOf(banner), /token was rejected/)
    assert.equal(fieldOf(formOf(tree), 'serverUrl').props.value, 'http://bad.local:9005',
      'the typed address survives, so fixing the token is one edit')
    assert.equal(fieldOf(formOf(tree), 'authPassword').props.value, 'wrong-password')
  } finally {
    globalThis.fetch = original
  }
})

await check('a proxy cookie rides along with the token and is never stored', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const storage = installSessionStorage({})
  const fetchState = installFetch(viewOf([cellOf()], { revision: 118, ...fields }))
  try {
    let tree = openConnections(primedTree(fields))
    fieldOf(formOf(tree), 'serverUrl').props.onChange({ target: { value: 'https://proxied.corp.example/lab' } })
    tree = renderEditor()
    fieldOf(formOf(tree), 'authPassword').props.onChange({ target: { value: 'jupyter-password' } })
    tree = renderEditor()
    assert.equal(findAll(formOf(tree), 'details').find(node => node.props.className === 'dshj-cookie-guide').props.open, false)
    // A proxied deployment needs the browser's SSO cookie *and* Jupyter's own credential.
    fieldOf(formOf(tree), 'proxyCookie').props.onChange({
      target: { value: 'accessproxy_session=abc123; apdid=device-1' },
    })
    tree = renderEditor()
    await formOf(tree).props.onSubmit({ preventDefault() {} })
    const posts = fetchState.calls.filter((call) => call.command?.action === 'connectServer')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].command, {
      action: 'connectServer',
      url: 'https://proxied.corp.example/lab',
      password: 'jupyter-password',
      cookie: 'accessproxy_session=abc123; apdid=device-1',
    })
    // The cookie is a credential: it travels only in the body, never in the URL or the tab store.
    assert.doesNotMatch(posts[0].url, /accessproxy_session/)
    const stored = [...storage.map.keys(), ...storage.map.values()].join('\n')
    assert.doesNotMatch(stored, /accessproxy_session/, 'a proxy cookie must never reach sessionStorage')
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

await check('cookie checks are explicit, isolated from passwords and discard stale results', async () => {
  const fields = serverFields([])
  const state = installFetch({ ...fields, check: 'passed' })
  try {
    let form = formOf(openConnections(primedTree(fields)))
    const button = () => findAll(form, 'button').find(node => textOf(node) === 'checkCookie')
    const change = (field, value) => {
      fieldOf(form, field).props.onChange({ target: { value } })
      form = formOf(renderEditor())
    }
    assert.equal(button(), undefined)
    change('proxyCookie', 'session=first')
    assert.equal(button().props.disabled, true)
    change('serverUrl', 'https://example.org/lab')
    change('authPassword', 'private')
    assert.equal(button().props.type, 'button')
    assert.equal(state.calls.some(call => call.command), false)
    const pending = button().props.onClick()
    form = formOf(renderEditor())
    assert.match(textOf(form), /checkingCookie/)
    change('proxyCookie', 'session=second')
    await pending
    form = formOf(renderEditor())
    assert.doesNotMatch(textOf(form), /cookiePassed/)
    await button().props.onClick()
    form = formOf(renderEditor())
    assert.match(textOf(form), /cookiePassed/)
    assert.deepEqual(state.calls.filter(call => call.command).map(call => call.command),
      ['first', 'second'].map(value => ({ action: 'checkCookie', url: 'https://example.org/lab', cookie: 'session=' + value })))
    change('serverUrl', 'https://example.org/user/me/lab')
    assert.doesNotMatch(textOf(form), /cookiePassed/)
    globalThis.fetch = async () => { throw new Error('session=second') }
    await button().props.onClick()
    form = formOf(renderEditor())
    assert.match(textOf(form), /cookieFailed/)
    assert.doesNotMatch(textOf(form), /session=second/)
  } finally {
    state.restore()
  }
})

await check('cookie-only mode asks for the cookie and nothing else', async () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const fetchState = installFetch(viewOf([cellOf()], { revision: 118, ...fields }))
  try {
    let tree = openConnections(primedTree(fields))
    const mode = flatten(formOf(tree)).find((node) => node.type === 'button' && node.props.title === 'authModeLabel')
    inlineChoices(mode, renderEditor).find(item => item.props.value === 'cookie').props.onClick()
    tree = renderEditor()
    let form = formOf(tree)
    assert.equal(fieldOf(form, 'authToken'), undefined, 'cookie-only mode has no token field')
    assert.equal(fieldOf(form, 'authPassword'), undefined, 'cookie-only mode has no password field')
    const guide = () => findAll(form, 'details').find(node => node.props.className === 'dshj-cookie-guide')
    assert.equal(guide().props.open, true)
    assert.match(textOf(guide()), /cookieNetwork.*cookieRequest.*cookieCopy.*cookiePrivacy/)
    for (const url of ['javascript:alert(1)', 'https://user:pass@example.org/', 'https://']) {
      fieldOf(form, 'serverUrl').props.onChange({ target: { value: url } })
      form = formOf(renderEditor())
      assert.equal(findAll(guide(), 'a').length, 0)
    }
    fieldOf(form, 'serverUrl').props.onChange({ target: { value: 'https://example.org/user/me/lab?token=secret#private' } })
    form = formOf(renderEditor())
    const link = findAll(guide(), 'a')[0]
    assert.equal(link.props.href, 'https://example.org/user/me/lab')
    assert.equal(link.props.rel, 'noopener noreferrer')
    fieldOf(form, 'serverUrl').props.onChange({ target: { value: 'https://proxied.corp.example/lab' } })
    form = formOf(renderEditor())
    const submit = flatten(form).find((node) => node.type === 'button' && node.props.type === 'submit')
    assert.equal(submit.props.disabled, true, 'a cookie-only connection needs the cookie')
    fieldOf(formOf(renderEditor()), 'cookieLabel').props.onChange({ target: { value: 'accessproxy_session=only' } })
    form = formOf(renderEditor())
    await form.props.onSubmit({ preventDefault() {} })
    const posts = fetchState.calls.filter((call) => call.command?.action === 'connectServer')
    assert.equal(posts.length, 1)
    assert.deepEqual(posts[0].command, {
      action: 'connectServer',
      url: 'https://proxied.corp.example/lab',
      cookie: 'accessproxy_session=only',
    })
  } finally {
    fetchState.restore()
  }
})

await check('a credential typed into the form is never written to the tab', () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const storage = installSessionStorage({})
  const fetchState = installFetch(viewOf([cellOf()], { revision: 118, ...fields }))
  try {
    const tree = openConnections(primedTree(fields))
    fieldOf(formOf(tree), 'authPassword').props.onChange({ target: { value: 'sk-live-secret-123' } })
    renderEditor()
    const stored = [...storage.map.keys(), ...storage.map.values()].join('\n')
    assert.doesNotMatch(stored, /sk-live-secret-123/, 'a token must never reach sessionStorage')
    assert.equal(fetchState.calls.every((call) => call.command === null), true,
      'typing a credential is not a command — it goes out only on submit')
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

await check('closing the connection panel clears the credential field', () => {
  const local = serverOf({ key: 'http://127.0.0.1:9002' })
  const fields = serverFields([local])
  const storage = installSessionStorage({})
  const fetchState = installFetch(viewOf([cellOf()], { revision: 119, ...fields }))
  try {
    let tree = openConnections(primedTree(fields))
    fieldOf(formOf(tree), 'authPassword').props.onChange({ target: { value: 'sk-live-secret-456' } })
    tree = renderEditor()
    const close = flatten(connectionsOf(tree)).find((node) => node.type === 'button' && node.props?.title === 'close')
    assert.ok(close !== undefined, 'the panel needs a close control of its own')
    close.props.onClick()
    tree = renderEditor()
    assert.equal(connectionsOf(tree), undefined, 'closing hides the panel')
    const reopened = openConnections(primedTree(fields))
    assert.equal(fieldOf(formOf(reopened), 'authPassword').props.value, '',
      'reopening must not resurrect a credential the user already dismissed')
    assert.equal([...storage.map.values()].join('\n').includes('sk-live-secret-456'), false)
  } finally {
    fetchState.restore()
    storage.restore()
  }
})

console.log('\nhighlighting')

await check('code is highlighted without changing its text', () => {
  const source = 'def area(r):  # circle\n    return 3.14 * r ** 2\nprint(area("x"))'
  const rendered = renderCell(page, cellOf({ source }))
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  assert.equal(textOf(pre), source, 'highlighting must not alter what the cell says')
  const classes = findAll(pre, 'span').map((node) => node.props.className)
  for (const cls of ['dshj-t-kw', 'dshj-t-def', 'dshj-t-com', 'dshj-t-num', 'dshj-t-str', 'dshj-t-fn']) {
    assert.ok(classes.includes(cls), `missing ${cls} in ${classes.join('|')}`)
  }
})
await check('a hash inside a string stays a string, and the comment after it is a comment', () => {
  const rendered = renderCell(page, cellOf({ source: 'x = "# not a comment"  # comment' }))
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  const spans = findAll(pre, 'span')
  assert.deepEqual(spans.filter((node) => node.props.className === 'dshj-t-str').map(textOf), ['"# not a comment"'])
  assert.deepEqual(spans.filter((node) => node.props.className === 'dshj-t-com').map(textOf), ['# comment'])
})
await check('an IPython magic is recognised at a line start only', () => {
  const rendered = renderCell(page, cellOf({ source: '%timeit sum(range(10))\nrem = 10 % 3' }))
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  const magic = findAll(pre, 'span').filter((node) => node.props.className === 'dshj-t-magic').map(textOf)
  assert.equal(magic.length, 1, `only the magic line may be coloured: ${JSON.stringify(magic)}`)
  assert.match(magic[0], /^%timeit/)
})
await check('edit mode puts the highlight layer under a transparent textarea', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  page.slots[4] = 'c1'
  page.slots[5] = { main: { c1: 'x = 1' } }
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  const rendered = node.type({ ...node.props, editing: 'c1', draft: 'x = 1' })
  const layer = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-hl')
  assert.ok(layer !== undefined, 'a highlight layer must sit under the editor')
  assert.equal(textOf(layer).trimEnd(), 'x = 1')
  const areas = findAll(rendered, 'textarea')
  assert.equal(areas.length, 1)
  assert.equal(areas[0].props.value, 'x = 1')
  assert.equal(areas[0].props.className, 'dshj-editor')
  assert.equal(typeof areas[0].props.onCompositionStart, 'function', 'an IME must be able to reveal the textarea text')
})
await check('tokenizing preserves every character of a tricky snippet', () => {
  const corpus = [
    'x = f"{a!r:>{w}}"',
    's = """triple\nquoted # not a comment"""',
    "t = r'\\d+' + 'it\\'s'",
    '%matplotlib inline\nimport numpy as np',
    '!ls -la',
    'def f(x: int = 0x1F) -> None:\n    """doc"""\n    return x',
    'a = 1_000.5e-3 + 2j',
    '@decorator(arg)\nclass C(Base): ...',
    'ünïcode = "∑"  # 中文注释',
    'values = [i ** 2 for i in range(10) if i % 2]',
  ]
  for (const source of corpus) {
    const rendered = renderCell(page, cellOf({ source }))
    const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
    assert.equal(textOf(pre), source, `tokenizing changed ${JSON.stringify(source)}`)
  }
})

// The dependency pass is pure and does not need a browser, kernel, or host.
const dependenciesOf = (...entries) => page.analyze(entries.map((item, index) =>
  cellOf({ id: 'c' + index, ...(typeof item === 'string' ? { source: item } : item) })))

await check('dependencies keep document positions, group direct edges and follow rewrites transitively', () => {
  const graph = dependenciesOf(
    { source: 'raw = 1; limit = 2', unexecuted: true },
    { kind: 'markdown', source: 'raw = 100' },
    'clean = raw * limit + raw',
    'score = clean + limit',
    'raw = 200',
    'print(raw)')
  assert.equal(graph[1], null)
  assert.deepEqual(graph[2].upstream, [{ index: 0, names: ['raw', 'limit'] }])
  assert.deepEqual(graph[0].downstream, [{ index: 2, names: ['raw', 'limit'] }, { index: 3, names: ['limit'] }])
  assert.deepEqual(graph[0].affected, [2, 3])
  assert.deepEqual(graph[3].upstream.map(link => link.index), [0, 2])
  assert.deepEqual(graph[5].upstream, [{ index: 4, names: ['raw'] }])
  assert.deepEqual(graph.map(node => node?.stale), [true, undefined, true, true, false, false])
})

await check('dependencies handle imports, annotations, Unicode and multiline calls without attribute or string matches', () => {
  const graph = dependenciesOf(
    'from pandas import (\n  DataFrame as Frame,\n  Series,\n)\nimport numpy as np, os.path',
    'columns = price = axis = 1\nvalues = [1, 2]',
    '价格: Frame = Frame(\n  np.array(values), # price\n  columns=["price"],\n)\n"""price\naxis"""\nlabel = f"cost: {价格.shape}"',
    'print(价格.price.sum(axis=0), label)')
  assert.deepEqual(graph[0].defines, ['Frame', 'Series', 'np', 'os'])
  assert.deepEqual(graph[1].defines, ['columns', 'price', 'axis', 'values'])
  assert.deepEqual(graph[2].defines, ['价格', 'label'])
  assert.deepEqual(graph[2].reads, ['Frame', 'np', 'values'])
  assert.deepEqual(graph[3].upstream, [{ index: 2, names: ['价格', 'label'] }])
  assert.equal(graph[2].uncertain, false)
})

await check('function parameters, local assignments, lambdas and comprehensions do not escape into the notebook', () => {
  const graph = dependenciesOf(
    'x = tmp = i = 0\nscale = 3\nbase = 1\nitems = [1,2]',
    'def transform(x: int, offset=base):\n    tmp = x + offset\n    return tmp * scale',
    'scores = [transform(i) for i in items if i > 0]',
    'result = list(map(lambda x: x * scale, scores))',
    'print(i, x, tmp)')
  assert.deepEqual(graph[1].defines, ['transform'])
  assert.deepEqual(graph[1].reads, ['base', 'scale'])
  assert.deepEqual(graph[2].reads, ['transform', 'items'])
  assert.deepEqual(graph[3].reads, ['scale', 'scores'])
  assert.deepEqual(graph[4].upstream, [{ index: 0, names: ['i', 'x', 'tmp'] }])
})

await check('unpacking, augmented assignments and in-place changes update the nearest writer', () => {
  const graph = dependenciesOf(
    'data = []\nvalues = (1, (2, 3))',
    'first, (index, *rest) = values',
    'data.append(first)',
    'data[index] = first',
    'first += len(data)',
    'print(first)',
    'del first',
    'print(first)')
  assert.deepEqual(graph[1].defines, ['first', 'index', 'rest'])
  assert.deepEqual(graph[2].defines, ['data'])
  assert.deepEqual(graph[3].upstream, [{ index: 1, names: ['first', 'index'] }, { index: 2, names: ['data'] }])
  assert.deepEqual(graph[4].reads, ['first', 'data'])
  assert.deepEqual(graph[5].upstream, [{ index: 4, names: ['first'] }])
  assert.deepEqual(graph[7].upstream, [])
  assert.deepEqual(graph[0].affected, [1, 2, 3, 4, 5, 6])
})

await check('loop iterables, lambda defaults and f-string expressions resolve in their Python surroundings', () => {
  const graph = dependenciesOf(
    'data = [1,2]\nweight = 2\nmatch = 8',
    'result = [data * weight for data in data]',
    'f = lambda match=weight: match + 1',
    'print(f"{{data}} {f(match) + weight:.2f}")',
    'last = result.pop()',
    'print(result)')
  assert.deepEqual(graph[1].reads, ['weight', 'data'])
  assert.deepEqual(graph[2].defines, ['f'])
  assert.deepEqual(graph[2].reads, ['weight'])
  assert.deepEqual(graph[3].reads, ['f', 'match', 'weight'])
  assert.deepEqual(graph[5].upstream, [{ index: 4, names: ['result'] }])
})

await check('lambda parameters stop shadowing at the next argument, including after defaults', () => {
  const graph = dependenciesOf(
    'data = [1, 2]\nscale = 3',
    'result = list(map(lambda data: data + 1, data))',
    'other = list(map(lambda data, k=scale: max(data, k), data))',
    'fns = (lambda data: data, lambda scale: scale, data, scale)')
  assert.deepEqual(graph[1].upstream, [{ index: 0, names: ['data'] }])
  assert.deepEqual(graph[2].reads, ['scale', 'data'])
  assert.deepEqual(graph[3].reads, ['data', 'scale'])
  assert.ok(graph.every(node => !node.uncertain))
})

await check('function and lambda globals can change at call time, while defaults are evaluated immediately', () => {
  const graph = dependenciesOf(
    'scale = 2',
    'def f(x): return x * scale',
    'g = lambda x: x * scale',
    'def fixed(x, k=scale):\n    return x * k',
    'scale = 4',
    'print(f(2), g(2), fixed(2))')
  assert.ok(graph[1].uncertain && graph[2].uncertain)
  assert.equal(graph[3].uncertain, false)
  assert.deepEqual(graph[3].upstream, [{ index: 0, names: ['scale'] }])
  assert.deepEqual(graph[5].reads, ['f', 'g', 'fixed'])
})

await check('NumPy operations and pandas arithmetic do not make unrelated consumers stale', () => {
  const graph = dependenciesOf(
    'import numpy as np, pandas as pd\ndf = pd.DataFrame({"x": [2, 1]})',
    { source: 'arr = np.sort(df.x)\nnp.add(arr, 1)\nnp.insert(arr, 0, 9)\nnext_df = df.add(1)\ndf.add(2)', unexecuted: true },
    'other = np.zeros(2)\nprint(df.head())',
    'df.dropna(inplace=True)',
    'print(df)',
    'np = [2, 1]',
    'np.sort()',
    'print(np)')
  assert.deepEqual(graph[1].defines, ['arr', 'next_df'])
  assert.equal(graph[1].uncertain, false)
  assert.equal(graph[2].stale, false)
  assert.deepEqual(graph[2].upstream, [{ index: 0, names: ['np', 'df'] }])
  assert.deepEqual(graph[4].upstream, [{ index: 3, names: ['df'] }])
  assert.deepEqual(graph[7].upstream, [{ index: 6, names: ['np'] }])
})

await check('set.add remains a write until the set name is rebound', () => {
  const graph = dependenciesOf(
    'seen = set()\nother = {1, 2}',
    'seen.add(1)\nother.add(3)',
    'seen.add(2)\nprint(other)',
    'seen = pd.Series([1, 2])',
    'seen.add(1)',
    'print(seen)')
  assert.deepEqual(graph[1].defines, ['seen', 'other'])
  assert.deepEqual(graph[2].defines, ['seen'])
  assert.deepEqual(graph[2].upstream, [{ index: 1, names: ['seen', 'other'] }])
  assert.deepEqual(graph[5].upstream, [{ index: 3, names: ['seen'] }])
})

await check('execution order only suggests stale downstream runs with matching known kernel identity', () => {
  const run = { runServer: 'lab', runKernelId: 'k1', executionCount: 3, source: 'print(x)' }
  const graph = dependenciesOf(
    { ...run, source: 'x = 42', executionCount: 5 },
    run, { ...run, runServer: 'other' }, { ...run, runKernelId: 'k2' },
    { ...run, runKernelId: undefined }, { ...run, executionCount: 6 })
  assert.deepEqual(graph.map(node => node.stale), [false, true, false, false, false, false])
  assert.deepEqual(graph[0].affected, [1, 2, 3, 4, 5])
})

await check('magic, dynamic execution, incomplete drafts and input limits report uncertainty and never execute', () => {
  const graph = dependenciesOf(
    'x = 1', '%%sql\nSELECT x FROM data', '%time x\nprint(x)', 'from package import *',
    'exec("raise Exception()")', 'if x:\n    y = 1', 'z = (x', 'z = "unfinished',
    '('.repeat(5000), 'x'.repeat(32769), 'print(x)')
  assert.ok(graph.slice(1, -1).every(node => node.uncertain))
  assert.deepEqual(graph[1].upstream, [])
  assert.deepEqual(graph[2].upstream, [{ index: 0, names: ['x'] }])
  assert.deepEqual(graph.at(-1).upstream, [], 'never jump across a skipped cell and assert an older binding')
  const large = dependenciesOf(...Array(501).fill('x = 1'))
  assert.equal(large[499].uncertain, false)
  assert.equal(large[500].uncertain, true)
})

console.log('\nlanguage, keyboard, and landmarks')

/** Render one cell through the panel's own path, with a view whose kernel decides the language. */
function renderCellIn(page, cell = cellOf(), options = {}) {
  const Notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cell], options.view ?? {})
  const tree = Notebook({ sessionId: 's-lang', t: (key) => key, ...(options.channel ?? {}) })
  const node = findComponent(tree, (props) => props.cell?.id === cell.id)
  assert.ok(node !== undefined, 'the cell element must appear in the panel tree')
  page.React.reset()
  return node.type({ ...node.props, ...(options.props ?? {}) })
}

/** Render a cell with its editor open, without going through the double-click. */
function renderEditing(page, options = {}) {
  const cell = options.cell ?? cellOf({ source: 'x = 1' })
  return renderCellIn(page, cell, {
    ...options,
    props: { editing: cell.id, draft: options.draft ?? cell.source, ...(options.props ?? {}) },
  })
}

/** The one textarea of an editing cell. */
function editorOf(tree) {
  const areas = findAll(tree, 'textarea')
  assert.equal(areas.length, 1, 'an editing cell has exactly one editor')
  return areas[0]
}

/** Press one key on an editor, with a cursor selection. */
function press(area, key, options = {}) {
  const prevented = []
  area.props.onKeyDown({
    key,
    shiftKey: options.shiftKey ?? false,
    metaKey: options.metaKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    altKey: false,
    isComposing: options.isComposing ?? false,
    preventDefault: () => prevented.push(key),
    target: { selectionStart: options.start ?? 0, selectionEnd: options.end ?? options.start ?? 0 },
  })
  return prevented
}

await check('an R kernel is coloured with R grammar, not with Python keywords', () => {
  const cell = cellOf({ source: 'f <- function(x) { if (x) TRUE else FALSE }  # note' })
  const rendered = renderCellIn(page, cell, { view: { kernel: { id: 'k1', name: 'ir', state: 'idle' } } })
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  assert.equal(textOf(pre), cell.source, 'highlighting must not alter what the cell says')
  const spans = findAll(pre, 'span')
  const keywords = spans.filter((node) => node.props.className === 'dshj-t-kw').map(textOf)
  for (const word of ['function', 'if', 'else', 'TRUE', 'FALSE']) {
    assert.ok(keywords.includes(word), `R keyword ${word} missing from ${keywords.join('|')}`)
  }
  assert.ok(!keywords.includes('def'), 'Python keywords must not appear in an R cell')
  assert.deepEqual(spans.filter((node) => node.props.className === 'dshj-t-op' && textOf(node) === '<-').length, 1)
  assert.deepEqual(spans.filter((node) => node.props.className === 'dshj-t-com').map(textOf), ['# note'])
  assert.equal(textOf(flatten(rendered).find((node) => node.props?.className === 'dshj-kind')), 'R')
})

await check('a Julia kernel gets Julia comments, including the block form', () => {
  const cell = cellOf({ source: 'function area(r)\n  #= circle =#\n  r .^ 2\nend' })
  const rendered = renderCellIn(page, cell, { view: { kernel: { id: 'k2', name: 'julia-1.10', state: 'idle' } } })
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  assert.equal(textOf(pre), cell.source)
  const spans = findAll(pre, 'span')
  assert.deepEqual(spans.filter((node) => node.props.className === 'dshj-t-com').map(textOf), ['#= circle =#'])
  const keywords = spans.filter((node) => node.props.className === 'dshj-t-kw').map(textOf)
  assert.deepEqual(keywords, ['function', 'end'])
  assert.equal(textOf(flatten(rendered).find((node) => node.props?.className === 'dshj-kind')), 'Jl')
})

await check('a kernel nobody wrote a tokenizer for is shown, not guessed at', () => {
  const source = 'def f(x: Int) = x + 1'
  const rendered = renderCellIn(page, cellOf({ source }), { view: { kernel: { id: 'k3', name: 'scala212', state: 'idle' } } })
  const pre = findAll(rendered, 'pre').find((node) => node.props.className === 'dshj-source')
  assert.equal(textOf(pre), source)
  assert.equal(findAll(pre, 'span').length, 0, 'an unknown language is rendered as plain text')
  assert.equal(textOf(flatten(rendered).find((node) => node.props?.className === 'dshj-kind')), '<>')
})

await check('Tab indents the line instead of leaving the editor', () => {
  const drafts = []
  const area = editorOf(renderEditing(page, { cell: cellOf({ source: 'x = 1' }), props: { onDraft: (value) => drafts.push(value) } }))
  const prevented = press(area, 'Tab', { start: 0 })
  assert.deepEqual(prevented, ['Tab'], 'the browser must not move focus')
  assert.deepEqual(drafts, ['  x = 1'])
})

await check('Shift+Tab outdents, one level at a time', () => {
  const drafts = []
  const area = editorOf(renderEditing(page, { cell: cellOf({ source: '    x = 1' }), props: { onDraft: (value) => drafts.push(value) } }))
  press(area, 'Tab', { shiftKey: true, start: 6 })
  assert.deepEqual(drafts, ['  x = 1'])
})

await check('a selection indents every line it touches', () => {
  const drafts = []
  const source = 'a = 1\nb = 2'
  const area = editorOf(renderEditing(page, { cell: cellOf({ source }), props: { onDraft: (value) => drafts.push(value) } }))
  press(area, 'Tab', { start: 0, end: source.length })
  assert.deepEqual(drafts, ['  a = 1\n  b = 2'])
})

await check('Enter carries the indentation, and opens one level after a colon', () => {
  const drafts = []
  const opener = editorOf(renderEditing(page, { cell: cellOf({ source: 'if x:' }), props: { onDraft: (value) => drafts.push(value) } }))
  press(opener, 'Enter', { start: 5 })
  const nested = editorOf(renderEditing(page, { cell: cellOf({ source: '    if x:' }), props: { onDraft: (value) => drafts.push(value) } }))
  press(nested, 'Enter', { start: 9 })
  const plain = editorOf(renderEditing(page, { cell: cellOf({ source: 'x = 1' }), props: { onDraft: (value) => drafts.push(value) } }))
  press(plain, 'Enter', { start: 5 })
  assert.deepEqual(drafts, ['if x:\n  ', '    if x:\n      ', 'x = 1\n'])
})

await check('prose does not open a block at a colon', () => {
  const drafts = []
  const area = editorOf(renderEditing(page, {
    cell: cellOf({ kind: 'markdown', source: 'Note:' }),
    draft: 'Note:',
    props: { onDraft: (value) => drafts.push(value) },
  }))
  press(area, 'Enter', { start: 5 })
  assert.deepEqual(drafts, ['Note:\n'], 'a markdown cell indents, it does not nest')
})

await check('Ctrl+Enter runs in place, Shift+Enter runs and leaves', () => {
  const runs = []
  const area = editorOf(renderEditing(page, { props: { onRun: (id, source, options) => runs.push({ id, source, options }) } }))
  press(area, 'Enter', { ctrlKey: true, start: 5 })
  press(area, 'Enter', { shiftKey: true, start: 5 })
  assert.deepEqual(runs.map((call) => call.id), ['c1', 'c1'])
  assert.equal(runs[0].options.keepEditing, true, 'Ctrl+Enter keeps the editor open')
  assert.equal(runs[1].options.keepEditing, false, 'Shift+Enter closes it')
})

await check('Ctrl+S saves without running or leaving', () => {
  const commits = []
  const runs = []
  const area = editorOf(renderEditing(page, {
    props: {
      onCommit: (id, source, options) => commits.push({ id, source, options }),
      onRun: () => runs.push(1),
    },
  }))
  press(area, 's', { ctrlKey: true })
  assert.equal(commits.length, 1)
  assert.equal(commits[0].source, 'x = 1')
  assert.equal(commits[0].options.keepEditing, true)
  assert.deepEqual(runs, [], 'saving must not run the cell')
})

await check('an IME owns the keyboard while it is composing', () => {
  const drafts = []
  const runs = []
  const area = editorOf(renderEditing(page, {
    props: { onDraft: (value) => drafts.push(value), onRun: () => runs.push(1) },
  }))
  press(area, 'Enter', { isComposing: true, start: 5 })
  press(area, 'Tab', { isComposing: true, start: 5 })
  assert.deepEqual(drafts, [])
  assert.deepEqual(runs, [])
})

await check('a cell is a labelled list item, and its output is a group', () => {
  const rendered = renderCell(page, cellOf({ outputs: [{ type: 'text', text: '1' }], error: 'boom' }))
  assert.equal(rendered.props.role, 'listitem')
  assert.equal(rendered.props['aria-label'], 'cellLabel 1')
  assert.equal(rendered.props.tabIndex, -1, 'focus can return to the cell that just closed')
  assert.equal(rendered.props['aria-busy'], 'false')
  const out = flatten(rendered).find((node) => node.props?.className === 'dshj-out')
  assert.equal(out.props.role, 'group')
  assert.equal(out.props['aria-label'], 'outputLabel')
  const banner = flatten(rendered).find((node) => node.props?.className === 'dshj-err')
  assert.equal(banner.props.role, 'alert')
  const running = renderCell(page, cellOf({ status: 'running' }))
  assert.equal(running.props['aria-busy'], 'true')
  const status = flatten(running).find((node) => node.props?.className === 'dshj-running')
  assert.equal(status.props.role, 'status', 'a screen reader should hear that the cell started')
})

await check('the panel announces itself and its list of cells', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 140 }))
  try {
    const tree = panelTree({ sessionId: 's-a11y', t: (key) => key })
    const root = flatten(tree).find((node) => node.props?.className === 'dshj-root')
    assert.equal(root.props.role, 'region')
    assert.equal(root.props['aria-label'], 'title')
    const list = flatten(tree).find((node) => node.props?.className === 'dshj-cells')
    assert.equal(list.props.role, 'list')
  } finally {
    fetchState.restore()
  }
})

console.log('\nmarkdown and rich output')

await check('a markdown cell renders its markdown and offers Render instead of Run', () => {
  const rendered = renderCell(page, cellOf({ kind: 'markdown', source: '# Title\n\n**bold** text\n\n- one\n- two' }))
  // The harness leaves child components as elements; a markdown block is one, so call it.
  const markdown = flatten(rendered).find((node) => typeof node.type === 'function' && node.props?.source !== undefined)
  assert.ok(markdown !== undefined, 'the cell body must reach the Markdown component')
  const tree = markdown.type(markdown.props)
  assert.equal(findAll(tree, 'h1').length, 1, 'the heading must render as a heading')
  assert.equal(textOf(findAll(tree, 'strong')[0]), 'bold')
  assert.equal(findAll(tree, 'li').length, 2)
  const labels = findAll(rendered, 'button').map((node) => node.props['aria-label'] ?? textOf(node))
  assert.ok(labels.includes('render'), `a markdown cell renders: ${labels.join(',')}`)
  assert.ok(!labels.includes('run'), 'it must not offer to run prose through the kernel')
  assert.equal(textOf(findAll(rendered, 'button').find(button => button.props.className === 'dshj-kind')), 'MD')
})
await check('a markdown cell edits as plain text rather than highlighted code', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf({ kind: 'markdown', source: '# Title' })])
  page.slots[4] = 'c1'
  page.slots[5] = { main: { c1: '# Title' } }
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  const rendered = node.type({ ...node.props, editing: 'c1', draft: '# Title' })
  assert.equal(findAll(rendered, 'pre').filter((node) => node.props.className === 'dshj-hl').length, 0)
  assert.equal(findAll(rendered, 'textarea').length, 1)
})
await check('a text/markdown output renders as markdown, tables included', () => {
  const rendered = renderCell(page, cellOf({
    outputs: [{ type: 'markdown', text: '## Result\n\n| a | b |\n| --- | --- |\n| 1 | 2 |' }],
  }))
  const block = renderOutputs(rendered).find((node) => typeof node.type === 'function' && node.props?.source !== undefined)
  assert.ok(block !== undefined, 'the markdown output must reach a Markdown component')
  const tree = block.type(block.props)
  assert.equal(findAll(tree, 'h2').length, 1)
  assert.equal(findAll(tree, 'table').length, 1)
  assert.equal(findAll(tree, 'td').length, 2)
})
await check('a fenced python block in markdown is highlighted too', () => {
  const rendered = renderCell(page, cellOf({ kind: 'markdown', source: '```python\nx = 1\n```' }))
  const markdown = flatten(rendered).find((node) => typeof node.type === 'function' && node.props?.source !== undefined)
  const tree = markdown.type(markdown.props)
  const code = findAll(tree, 'code')[0]
  assert.ok(code !== undefined, 'the fence must become a code block')
  assert.ok(findAll(code, 'span').some((node) => node.props.className === 'dshj-t-num'), 'its numbers must be coloured')
})
await check('a text/html output is mounted in its own shadow host', () => {
  const rendered = renderCell(page, cellOf({ outputs: [{ type: 'html', text: '<table><tr><td>1</td></tr></table>' }] }))
  const host = renderOutputs(rendered).find((node) => typeof node.type === 'function' && node.props?.html !== undefined)
  assert.ok(host !== undefined, 'html output must go through the sanitizing host')
  const div = host.type(host.props)
  assert.equal(div.type, 'div')
  assert.equal(div.props.className, 'dshj-html')
  assert.notEqual(div.props.ref, undefined, 'the host needs a ref to attach its shadow root to')
})
await check('the kind chip switches a cell between code and markdown', () => {
  const notebook = page.component('sidebar.right.pane.tab')
  page.React.reset()
  page.slots.length = 0
  page.slots[0] = viewOf([cellOf()])
  const node = findComponent(notebook({ sessionId: 's1', t: (key) => key }), (props) => props.cell?.id === 'c1')
  const seen = []
  const rendered = node.type({ ...node.props, onKind: (id, kind) => seen.push([id, kind]) })
  findAll(rendered, 'button').find((button) => button.props.children === 'Py').props.onClick()
  assert.deepEqual(seen, [['c1', 'markdown']])
})

console.log('\nentry point')

await check('the startup guard collapses only the first restored notebook, never a user-opened tab', async () => {
  for (const kind of ['jupyter-notebook', 'files']) {
    const fresh = loadBundle()
    let session, notify, adopted, toggles = 0
    const sidebarRight = {
      mounted: { getSnapshot: () => session, subscribe: listener => { notify = listener; return () => {} } },
      openTabs: { subscribe: listener => { adopted = listener } },
      active: () => undefined, isExpanded: () => true, toggleExpanded: () => { toggles++ },
    }
    fresh.bundle.apply({ ...fresh.ctx, sidebarRight })
    session = 'a'
    notify()
    await tick()
    assert.equal(toggles, 0)
    sidebarRight.active = () => ({ kind })
    adopted()
    await tick()
    session = 'b'
    notify()
    await tick()
    assert.equal(toggles, kind === 'files' ? 0 : 1)
  }
})

await check('the left navigation targets a root panel, and running requires a confirmation', async () => {
  const fresh = loadBundle()
  const find = name => fresh.registered.slots.find(slot => slot.spec.name === name)
  assert.equal(find('sidebar.panellist').spec.id, find('main').spec.key)
  const payload = { server: 'srv', servers: [{ key: 'srv' }], specs: ['python3', 'julia'], kernels: [],
    pages: [{ name: 'Analysis', notebookId: 'id', revision: 6, session: 'session', count: 1, active: true, runnable: true }] }
  const calls = []
  globalThis.fetch = async (url, options) => {
    if (options.body) calls.push(JSON.parse(options.body))
    return { json: async () => options.body ? { ok: true } : payload }
  }
  const render = () => {
    fresh.React.reset()
    const tree = find('main').Component({ t: k => k })
    for (const dispose of fresh.React.effects) dispose?.()
    return tree
  }
  try {
    fresh.slots[0] = payload
    const picker = title => findAll(render(), 'button').find(item => item.props.title === title)
    const hosts = inlineChoices(picker('taskServer'), render)
    assert.deepEqual(hosts.map(item => item.props.value), ['srv'])
    const types = inlineChoices(picker('taskType'), render)
    assert.deepEqual(types.map(item => item.props.value), ['python3', 'julia'])
    types[1].props.onClick()
    assert.equal(picker('taskType').props.value, 'julia')
    assert.equal(calls.length, 0)
    byText(render(), 'taskRun').props.onClick()
    assert.equal(calls.length, 0)
    byText(render(), 'cancel').props.onClick()
    assert.equal(calls.length, 0)
    byText(render(), 'taskRun').props.onClick()
    await byText(render(), 'taskConfirm').props.onClick()
    assert.deepEqual(calls, [{ server: 'srv', action: 'run', session: 'session', notebookId: 'id', revision: 6, active: true, confirm: true }])
    assert.deepEqual(fresh.opened, [])
  } finally { delete globalThis.fetch }
})

await check('task search follows DSH project and conversation names, and preview remains separate from opening a tab', async () => {
  const fresh = loadBundle()
  const page = { name: 'main', notebookId: 'book', session: 'sess', count: 2 }
  const payload = { server: 'srv', servers: [{ key: 'srv' }], pages: [page] }
  const summary = { title: 'Analysis' }
  const opened = []
  const services = {
    sessions: { list: { getSnapshot: () => ({ byId: { sess: summary } }) } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ sessionIds: ['sess'], path: '/local/Reports' }] }) } },
    uiWorkspace: { openSession: id => opened.push(id) },
  }
  fresh.ctx.get = key => services[key]
  const main = fresh.registered.slots.find(slot => slot.spec.name === 'main')
  const render = () => {
    fresh.React.reset()
    const tree = main.Component({ t: key => key, ...main.spec.inject() })
    for (const dispose of fresh.React.effects) dispose?.()
    return tree
  }
  const calls = []
  globalThis.fetch = async (_, options) => {
    if (options.body) calls.push(JSON.parse(options.body))
    return { json: async () => options.body ? { ok: true } : payload }
  }
  try {
    fresh.slots[0] = payload
    const initial = render()
    assert.ok(byText(initial, 'Reports / Analysis'))
    const search = value => findAll(render(), 'input')[0].props.onChange({ target: { value } })
    search('reports')
    byText(render(), 'main').props.onClick()
    const preview = findComponent(render(), props => props.page === page)
    assert.equal(preview.props.owner.title, 'Analysis')
    assert.deepEqual(opened, [])
    assert.deepEqual(calls, [])
    assert.deepEqual(fresh.opened, [])
    summary.title = 'Renamed'
    search('analysis')
    assert.equal(byText(render(), 'main'), undefined)
    search('renamed')
    await byText(render(), 'Reports / Renamed').props.onClick()
    assert.deepEqual(opened, ['sess'])
    assert.deepEqual(fresh.opened, [])
    fresh.ctx.sidebarRight.mounted = { getSnapshot: () => 'sess' }
    await preview.props.navigate(true)
    await new Promise(resolve => setTimeout(resolve, 110))
    assert.deepEqual(calls, [{ action: 'open', server: 'srv', session: 'sess', notebookId: 'book' }])
    assert.deepEqual(fresh.opened, ['jupyter-notebook'])
  } finally { delete globalThis.fetch }
})

await check('the first mount leaves the panel closed', () => {
  const fresh = loadBundle()
  fresh.React.reset()
  fresh.component('conversation.input.left')({ t: (key) => key, sidebarRight: fresh.ctx.sidebarRight })
  assert.deepEqual(fresh.opened, [])
})
await check('a later mount does not fight the user by reopening it', () => {
  const fresh = loadBundle()
  const Button = fresh.component('conversation.input.left')
  fresh.React.reset()
  Button({ t: (key) => key, sidebarRight: fresh.ctx.sidebarRight })
  fresh.React.reset()
  Button({ t: (key) => key, sidebarRight: fresh.ctx.sidebarRight })
  assert.deepEqual(fresh.opened, [], 'no mount may auto-open')
  const button = findAll(Button({ t: (key) => key, sidebarRight: fresh.ctx.sidebarRight }), 'button')[0]
  button.props.onClick()
  assert.deepEqual(fresh.opened, ['jupyter-notebook'], 'clicking must still open it')
})
await check('a controller that rejects the first attempt does not crash the panel', () => {
  const fresh = loadBundle()
  let attempts = 0
  const sidebarRight = { openTab: () => { attempts += 1; if (attempts === 1) throw new Error('no session on screen') } }
  fresh.React.reset()
  const button = fresh.component('conversation.input.left')({ t: (key) => key, sidebarRight })
  assert.equal(attempts, 0)
  button.props.onClick()
  assert.equal(attempts, 1)
})

console.log('\noptional DSH UI')

// Exercise the fallback React mounts if a host export throws during render.
function failedHost(tree, type) {
  const wrapper = findComponent(tree, props => props.children?.type === type)
  assert.ok(wrapper, 'host component needs an error boundary')
  const boundary = new wrapper.type()
  boundary.props = wrapper.props
  boundary.state = wrapper.type.getDerivedStateFromError(new Error('incompatible host'))
  return boundary.render()
}

function hostPanel(ui, extra = {}) {
  const app = loadBundle(ui)
  app.slots[0] = viewOf([cellOf(), cellOf({ id: 'c2', source: 'plot()' })], { ...inspectorPage, ...extra })
  // Events below drive the only requests in these tests.
  app.React.useEffect = () => {}
  const panel = () => {
    app.React.reset()
    return app.component('sidebar.right.pane.tab')(panelProps)
  }
  return { ...app, panel }
}

await check('DSH auth tabs mount only the current fields and never carry a password into a token', () => {
  const ui = { SegmentedControl() {} }
  const { ctx, registered, React, slots } = hostPanel(ui)
  ctx.get = () => undefined
  const main = registered.slots.find(entry => entry.spec.name === 'main')
  const props = main.spec.inject()
  props.edits.set({ id: 1, servers: [] })
  slots.length = 0
  const manager = main.Component({ ...props, t: key => key })
  const editor = findComponent(manager, props => props.target?.id === 1)
  slots.length = 0
  const render = () => {
    React.reset()
    return formOf(editor.type(editor.props))
  }
  const select = mode => findAll(render(), ui.SegmentedControl)[0].props.onChange(mode)
  const initial = render()
  const { id, options } = findAll(initial, ui.SegmentedControl)[0].props
  const panels = tree => findAll(tree, 'section').filter(s => s.props.role === 'tabpanel')
  const ids = options.map(o => id + '-' + o.value)
  assert.deepEqual(panels(initial).map(s => [s.props['aria-labelledby'], s.props.id]), ids.map(i => [i, i + '-panel']))
  assert.deepEqual(panels(initial).map(s => s.props.hidden), [false, true, true])
  fieldOf(initial, 'authPassword').props.onChange({ target: { value: 'old password' } })
  fieldOf(initial, 'proxyCookie').props.onChange({ target: { value: 'proxy=1' } })
  select('token')
  assert.equal(fieldOf(render(), 'authPassword'), undefined)
  assert.equal(fieldOf(render(), 'authToken').props.value, '')
  fieldOf(render(), 'authToken').props.onChange({ target: { value: 'old token' } })
  select('cookie')
  assert.deepEqual(panels(render()).map(s => s.props.hidden), [true, true, false])
  assert.equal(findAll(render(), 'input').some(n => n.props.type === 'password'), false)
  assert.equal(findAll(render(), 'textarea').length, 1)
  assert.equal(fieldOf(render(), 'cookieLabel').props.value, 'proxy=1')
  select('password')
  assert.equal(fieldOf(render(), 'authPassword').props.value, '')
})

await check('DSH chart modal handles zoom shortcuts and preserves zoom if the host dialog fails', () => {
  const ui = { Modal() {} }
  const { React, slots, panel } = hostPanel(ui, { cells: [chartCell(chartAsset('a'))] })
  chartButton(renderedChart(panel()), 'enlargeChart').props.onClick()
  const workspace = findComponent(panel(), props => props.charts?.active && !props.cell)
  const closed = []
  const charts = { ...workspace.props.charts, open: target => closed.push(target) }
  slots.length = 0
  const render = () => {
    React.reset()
    return workspace.type({ ...workspace.props, charts })
  }
  const modal = findAll(render(), ui.Modal)[0].props
  assert.equal(modal.headless, true)
  const event = { key: '=', preventDefault() {}, stopPropagation() {} }
  modal.onKeyDownCapture({ ...event, ctrlKey: true })
  modal.onKeyDownCapture({ ...event, isComposing: true })
  assert.equal(textOf(findAll(render(), 'output')[0]), '100%')
  modal.onKeyDownCapture(event)
  const native = failedHost(render(), ui.Modal)
  assert.equal(textOf(findAll(native, 'output')[0]), '125%')
  native.props.onKeyDown({ ...event, key: '0' })
  assert.equal(textOf(findAll(render(), 'output')[0]), '100%')
  native.props.onCancel({ preventDefault() {} })
  assert.deepEqual(closed, [null])
})

await check('DSH run plan accepts controlled checkbox values and keeps the reviewed selection on fallback', () => {
  const ui = { Modal() {}, Checkbox() {}, Tag() {}, FailureNotice() {} }
  const { React, slots, panel } = hostPanel(ui)
  chartButton(panel(), 'runPlan').props.onClick()
  const plan = findComponent(panel(), props => props.plan)
  plan.props.plan.rows[0].dirty = true
  const submissions = []
  let closed = 0
  slots.length = 0
  const render = (flags = {}) => {
    React.reset()
    return plan.type({ ...plan.props, submit: (...args) => submissions.push(args), close: () => closed++, ...flags })
  }
  const modal = flags => findAll(render(flags), ui.Modal)[0].props
  const first = modal()
  assert.equal(first.title, 'runPlan')
  assert.equal(first.closeLabel, 'close')
  assert.equal(findAll(first.children, ui.Tag)[0].props.tone, 'info')
  const [row] = findAll(first.children, ui.Checkbox)
  assert.match(row.props.label, /#1.*print\(1\)/)
  row.props.onChange(false)
  row.props.onChange(false)
  findAll(first.footer, ui.Checkbox)[0].props.onChange(false)
  assert.deepEqual(findAll(modal().children, ui.Checkbox).map(c => c.props.checked), [false, true])
  assert.equal(byText(modal({ stale: true }).footer, 'runSelected · 1').props.disabled, true)
  assert.equal(findAll(modal({ stale: true }).children, ui.FailureNotice)[0].props.message, 'planStale')
  modal({ busy: true }).onClose()
  assert.equal(closed, 0)
  const local = failedHost(render(), ui.Modal)
  assert.equal(local.type, 'dialog')
  let open = false
  local.props.ref({ showModal() { open = true }, close() { open = false }, querySelector() {} })
  assert.equal(open, true)
  const nativeRow = findAll(failedHost(local, ui.Checkbox), 'input')[0]
  assert.equal(nativeRow.props.checked, false)
  byText(local, 'runSelected · 1').props.onClick()
  assert.deepEqual(submissions, [[['c2'], false]])
  nativeRow.props.onChange()
  assert.equal(findAll(modal().children, ui.Checkbox)[0].props.checked, true)
  local.props.onCancel({ preventDefault() {} })
  local.props.ref(null)
  assert.equal(open, false)
  assert.equal(closed, 1)
})

await check('DSH create modal shares the input, relative path and directory actions with the native fallback', async () => {
  const ui = { Modal() {}, Input() {}, PathLabel() {}, FileTypeIcon() {} }
  const { panel } = hostPanel(ui, { path: 'work/current.ipynb' })
  const network = installFetch(viewOf([cellOf()], { root: '/project', folders: ['stats'] }))
  try {
    assert.equal(findAll(panel(), ui.PathLabel)[0].props.path, 'work/current.ipynb')
    await byText(panel(), 'newNotebook').props.onClick()
    const modal = () => findAll(panel(), ui.Modal)[0].props
    const input = findAll(modal().children, ui.Input)[0]
    assert.equal(input.props['data-modal-autofocus'], '')
    input.props.onChange({ target: { value: 'daily' } })
    assert.equal(findAll(modal().children, ui.FileTypeIcon)[0].props.kind, 'folder')
    await byText(modal().children, 'stats').props.onClick()
    assert.equal(findAll(modal().children, ui.PathLabel)[0].props.path, 'stats/daily.ipynb')
    const local = failedHost(panel(), ui.Modal)
    assert.equal(failedHost(local, ui.Input).props.value, 'daily')
    assert.equal(failedHost(local, ui.PathLabel), 'stats/daily.ipynb')
    assert.equal(network.calls.some(call => call.command), false)
    await byText(modal().footer, 'createFile').props.onClick()
    const sent = network.calls.filter(call => call.command)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].command.path, 'stats/daily.ipynb')
    assert.equal(findAll(panel(), ui.Modal).length, 0)
  } finally { network.restore() }
})

await check('DSH paths and file types use the current directory and never change the relative transfer path', async () => {
  const ui = { PathLabel() {}, FileTypeIcon() {}, FailureNotice() {} }
  const browser = projectBrowser(({ path, mode }) => {
    if (mode === 'preview') return { error: 'unavailable' }
    return { entries: path ? [{ name: 'sales.csv', type: 'file' }, { name: 'demo.ipynb', type: 'notebook' }]
      : [{ name: 'data', type: 'directory' }] }
  }, { name: 'python3' }, ui)
  try {
    await tick()
    const { render } = browser
    assert.equal(findAll(render(), ui.FileTypeIcon)[0].props.kind, 'folder')
    await chartButton(render(), 'data').props.onClick()
    assert.equal(findAll(render(), ui.PathLabel)[0].props.path, 'work/analysis/data')
    assert.equal(failedHost(render(), ui.PathLabel), 'data')
    const [csv, notebook] = findAll(render(), ui.FileTypeIcon)
    assert.equal(csv.props.path, 'data/sales.csv')
    assert.equal(notebook.props.kind, 'code')
    assert.equal(failedHost(render(), ui.FileTypeIcon).type, 'svg')
    await chartButton(render(), 'filePreview · sales.csv').props.onClick()
    assert.equal(browser.calls.at(-1).path, 'data/sales.csv')
    assert.equal(findAll(render(), ui.FailureNotice)[0].props.message, 'unavailable')
    assert.equal(failedHost(render(), ui.FailureNotice).props.role, 'alert')
  } finally { browser.close() }
})

await check('DSH profile tabs link both panels, preserve the table query and fall back independently', async () => {
  const ui = { Modal() {}, SegmentedTabs() {}, SegmentedControl() {} }
  let reads = 0, closed = 0
  const render = gridHarness(async () => { reads++; return profileSample() }, { close: () => closed++ }, ui)
  render()
  await tick()
  const tree = render()
  const modal = findAll(tree, ui.Modal)[0]
  assert.equal(modal.props.headless, true)
  const { items, label, onChange, value } = findAll(tree, ui.SegmentedTabs)[0].props
  assert.equal(label, 'profileTitle')
  assert.equal(value, 'profileOverview')
  const panels = node => findAll(node, 'section').filter(n => n.props.role === 'tabpanel')
  assert.deepEqual(panels(tree).map(n => [n.props.id, n.props['aria-labelledby']]), items.map(i => [i.panelId, i.id]))
  assert.deepEqual(panels(tree).map(n => n.props.hidden), [false, true])
  onChange('profilePairs')
  assert.deepEqual(panels(render()).map(n => n.props.hidden), [true, false])
  assert.equal(findAll(render(), 'details').length, 0)
  const previous = failedHost(render(), ui.SegmentedTabs)
  assert.equal(findAll(previous, ui.SegmentedControl)[0].props.value, 'profilePairs')
  const local = failedHost(previous, ui.SegmentedControl)
  let focused
  const tabs = findAll(local, 'button')
  tabs[1].props.onKeyDown({ key: 'Home', preventDefault() {}, stopPropagation() {},
    currentTarget: { parentElement: { querySelectorAll: () => tabs.map((_, i) => ({ focus() { focused = i } })) } } })
  assert.equal(focused, 0)
  assert.equal(findAll(render(), 'details').length, 3)
  assert.equal(reads, 1)
  modal.props.onClose()
  assert.equal(closed, 1)
})

await check('DSH table headers keep the dtype and sort by column position after a tooltip failure', async () => {
  const ui = { Button() {}, Tooltip() {} }
  const calls = []
  const grid = gridHarness(async query => {
    calls.push(query)
    return sampleTable({ columns: ['same', 'same'] })
  }, null, ui)
  const header = () => findAll(grid(), 'th')[2]
  grid()
  await tick()
  const sort = findAll(header(), ui.Button)[0]
  assert.equal(sort.props['aria-label'], 'gridAsc · same')
  assert.equal(textOf(findAll(sort, 'small')[0]), 'int64')
  assert.equal(findAll(header(), ui.Tooltip)[0].props.label, 'gridAsc · same')
  sort.props.onClick()
  grid()
  await tick()
  assert.equal(header().props['aria-sort'], 'ascending')
  const fallback = failedHost(header(), ui.Tooltip)
  assert.equal(fallback.props.title, 'gridDesc · same')
  fallback.props.onClick()
  grid()
  await tick()
  assert.deepEqual(calls.slice(1).map(q => [q.sortColumn, q.direction]), [[2, 'asc'], [2, 'desc']])
})

await check('native parent dialogs never cover the profile, even if only the grid Modal failed', async () => {
  const ui = { Modal() {}, SegmentedTabs() {} }
  const grid = gridHarness(async () => sampleTable(), null, ui)
  grid()
  await tick()
  chartButton(grid(), 'gridExpand').props.onClick()
  const outer = grid()
  const fallback = failedHost(outer, ui.Modal)
  fallback.props.ref({ showModal() {}, close() {}, querySelector() {} })
  byText(fallback, 'profileTitle').props.onClick()
  const entry = findComponent(grid(), p => 'filtered' in p)
  assert.equal(entry.props.nativeOnly, true)
  const profile = gridHarness(async () => profileSample(), { nativeOnly: entry.props.nativeOnly }, ui)
  assert.equal(profile().type, 'dialog')
  await tick()
  assert.equal(findAll(profile(), ui.SegmentedTabs).length, 1)
  fallback.props.ref(null)
})

await check('DSH read failure retries the inspected frame without losing the modal or repeating a write', async () => {
  const ui = { Modal() {}, FailureNotice() {} }
  const calls = []
  const profile = gridHarness(async q => {
    calls.push(q)
    return calls.length === 1 ? { status: 'busy' } : profileSample()
  }, {}, ui)
  profile()
  await tick()
  const notice = findAll(profile(), ui.FailureNotice)[0].props
  assert.equal(notice.retryLabel, 'retry')
  assert.equal(notice.message, 'varsBusy')
  assert.equal(failedHost(profile(), ui.FailureNotice).props.role, 'alert')
  notice.onRetry()
  assert.equal(findAll(profile(), ui.Modal).length, 1)
  await tick()
  assert.deepEqual(calls.map(c => c.mode), ['profile', 'profile'])
  assert.deepEqual(calls[1], calls[0])
  assert.equal(findAll(profile(), ui.FailureNotice).length, 0)
  assert.equal(findAll(profile(), 'details').length, 3)
})

await check('DSH queue disclosure, stop and skip controls keep distinct keyboard and command targets', () => {
  const ui = { DisclosureRow() {}, IconQueueOutlineRegular() {} }
  const batch = { id: 'batch', ids: ['c1', 'c2'], index: 0 }
  const { React, slots, panel } = hostPanel(ui, { batch, runningAll: true })
  const node = findComponent(panel(), p => p.batch === batch)
  const commands = []
  slots.length = 0
  const render = () => { React.reset(); return node.type({ ...node.props, send: cmd => commands.push(cmd) }) }
  const header = findAll(render(), ui.DisclosureRow)[0].props
  assert.equal(header.title, 'runQueue · 1 / 2')
  assert.equal(header.expandOnRowClick, true)
  assert.equal(findAll(header.icon, ui.IconQueueOutlineRegular).length, 1)
  assert.equal(findAll(header.headerAccessory, 'progress')[0].props.max, 2)
  header.onToggle()
  assert.equal(commands.length, 0)
  const open = render()
  assert.equal(findAll(open, ui.DisclosureRow)[0].props.open, true)
  chartButton(open, 'skipRunCell #2').props.onClick()
  byText(header.headerAccessory, 'stopAfter').props.onClick()
  assert.deepEqual(commands.map(c => [c.action, c.batchId]), [['skipRunCell', 'batch'], ['stopRunAll', 'batch']])
  assert.equal(byText(failedHost(open, ui.DisclosureRow), header.title).props['aria-expanded'], true)
})

await check('DSH pills and tags keep cell selection, agent attribution and the native label on failure', () => {
  const ui = { Pill() {}, Tag() {}, IconStopFillRegular() {}, IconBranchOutlineRegular() {} }
  const { panel, React } = hostPanel(ui, { cells: [cellOf({ source: 'a = 1', origin: 'agent' }), cellOf({ id: 'c2', source: 'print(a)' })] })
  const tree = panel()
  assert.ok(findAll(tree, ui.IconStopFillRegular).length)
  assert.ok(findAll(tree, ui.IconBranchOutlineRegular).length)
  const item = findComponent(tree, p => p.cell?.id === 'c1')
  const cell = item.type(item.props)
  assert.equal(textOf(findAll(cell, ui.Tag)[0]), 'agent')
  assert.equal(textOf(failedHost(cell, ui.Tag)), 'agent')
  assert.ok(findAll(cell, 'span').some(node => node.props.title === 'agentCell'))
  byText(tree, 'deps').props.onClick()
  const dep = findComponent(panel(), p => p.analysis)
  let selected
  React.reset()
  const pills = findAll(dep.type({ ...dep.props, select: id => { selected = id } }), ui.Pill)
  assert.deepEqual(pills.map(p => p.props.active), [true, false])
  pills[1].props.onClick()
  assert.equal(selected, 'c2')
})

await check('a partial host can supply just the toolbar, with a per-control error fallback', () => {
  const ui = { Button() {}, Tooltip() {}, IconPlayOutlineRegular() {} }
  const fresh = loadBundle(ui)
  let ran
  const tree = renderCellIn(fresh, cellOf(), { props: { onRun: (...args) => { ran = args } } })
  const run = findAll(tree, ui.Button).find(node => node.props.variant === 'primary')
  assert.equal(findAll(run, ui.IconPlayOutlineRegular).length, 1)
  assert.ok(findAll(tree, ui.Tooltip).some(node => node.props.label === 'runHint'))
  assert.ok(findAll(tree, 'pre').some(node => node.props.className === 'dshj-source'))
  const wrapper = findComponent(tree, props => props.children?.props?.label === 'runHint')
  const boundary = new wrapper.type()
  boundary.props = wrapper.props
  boundary.state = wrapper.type.getDerivedStateFromError(new Error('incompatible host'))
  const local = boundary.render()
  assert.equal(local.type, 'button')
  assert.equal(local.props.title, 'runHint')
  local.props.onClick()
  assert.deepEqual(ran, ['c1', 'print(1)'])
})

await check('host buttons keep quote targets and the disabled draft guard', () => {
  const ui = { Button() {}, Tooltip() {} }
  const fresh = loadBundle(ui)
  let quoted
  const props = { notebookId: 'main', onReference: (...args) => { quoted = args } }
  const cell = cellOf({ rev: 7 })
  const quote = tree => findAll(tree, ui.Button).find(node => node.props['data-quoted'] === false)
  const tree = renderCellIn(fresh, cell, { props })
  assert.ok(findAll(tree, ui.Tooltip).some(node => node.props.label === 'refSource'))
  quote(tree).props.onClick()
  assert.deepEqual(quoted, ['main', cell.id, 7, 'source'])
  assert.equal(quote(renderCellIn(fresh, cell, { props: { ...props, draft: 'edited' } })).props.disabled, true)
})

await check('create dialog uses host inputs and buttons with native folder hints and recoverable fields', async () => {
  const ui = { Button() {}, Input() {}, Tooltip() {} }
  const fresh = loadBundle(ui)
  const view = viewOf([cellOf()], { folders: ['reports'], root: '/project' })
  const net = installFetch(view)
  fresh.slots[0] = view
  const render = () => {
    fresh.React.reset()
    return fresh.component('sidebar.right.pane.tab')(panelProps)
  }
  const dialog = () => findAll(render(), 'dialog').find(node => node.props['aria-label'] === 'createTitle')
  const field = label => findAll(dialog(), ui.Input).find(node => node.props['aria-label'] === label)
  try {
    await findAll(render(), ui.Button).find(node => node.props['aria-label'] === 'newNotebookHint').props.onClick()
    const folder = findAll(dialog(), ui.Button).find(node => node.props.title === 'reports')
    assert.equal(folder.props.nativeTitle, undefined)
    await folder.props.onClick()
    findAll(dialog(), ui.Button).find(node => textOf(node) === 'enterFolder').props.onClick()
    assert.equal(field('localPath').props.value, 'reports')
    field('fileName').props.onChange({ target: { value: '汇总' } })
    field('fileName').props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } })
    assert.equal(net.calls.filter(c => c.command).length, 0)
    const wrapper = findComponent(dialog(), props => props.children?.props?.['aria-label'] === 'fileName')
    const boundary = new wrapper.type()
    boundary.props = wrapper.props
    boundary.state = wrapper.type.getDerivedStateFromError(new Error('broken Input'))
    const local = boundary.render()
    assert.equal(local.type, 'input')
    assert.equal(local.props.value, '汇总')
    await local.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    assert.equal(net.calls.find(c => c.command).command.path, 'reports/汇总.ipynb')
  } finally { net.restore() }
})

await check('host code and diff cards keep editing, kernel language, undo and large-diff guards', () => {
  const ui = { CodeBlock() {}, DiffBlock() {} }
  const fresh = loadBundle(ui)
  const cell = cellOf({ previousSource: 'print(0)' })
  let reverted, edited
  const tree = renderCellIn(fresh, cell, {
    view: { kernel: { name: 'ir' } },
    props: { diffOpen: true, onRevertDiff: id => { reverted = id }, onEdit: id => { edited = id } },
  })
  assert.equal(findAll(tree, ui.CodeBlock)[0].props.lang, 'r')
  const [{ props: { diffs } }] = findAll(tree, ui.DiffBlock)
  assert.deepEqual([diffs[0].oldText, diffs[0].newText], [cell.previousSource, cell.source])
  flatten(tree).find(node => node.props?.className === 'dshj-code').props.onDoubleClick()
  byText(tree, 'undoChange').props.onClick()
  assert.equal(reverted, cell.id)
  assert.equal(edited, cell.id)
  assert.equal(findAll(renderEditing(fresh), ui.CodeBlock).length, 0)
  const unknown = renderCellIn(fresh, cell, { view: { kernel: { name: 'scala' } } })
  assert.equal(findAll(unknown, ui.CodeBlock).length, 0)
  assert.equal(findAll(unknown, ui.DiffBlock).length, 0)
  const large = renderCellIn(fresh, cellOf({ previousSource: 'x\n'.repeat(500) }), { props: { diffOpen: true } })
  assert.equal(findAll(large, ui.DiffBlock).length, 0)
  assert.ok(findAll(large, 'div').some(node => node.props.className === 'dshj-diff-body'))
})

await check('host Markdown receives ordinary documents while URL filtering stays local', () => {
  const ui = { MarkdownText() {} }
  const fresh = loadBundle(ui)
  const render = source => {
    const node = findComponent(renderCell(fresh, cellOf({ kind: 'markdown', source })), p => p.source === source)
    return node.type(node.props)
  }
  assert.equal(findAll(render('## Example\n$x^2$'), ui.MarkdownText)[0].props.omitHtml, true)
  for (const bad of ['[bad](javascript:alert(1))', '![a](data:text/html,abc)', '<file:///tmp/a>']) {
    const result = render(bad)
    assert.equal(findAll(result, ui.MarkdownText).length, 0)
    assert.equal(findAll(result, 'img').length + findAll(result, 'a').length, 0)
  }
})

await check('only validated stored images reach DSH menus and preview galleries under a path prefix', () => {
  const fresh = loadBundle()
  document.baseURI = 'https://example.test/prefix/'
  const calls = []
  const renderFactorySlot = (name, props, { fallback }) => { calls.push({ name, props }); return fallback }
  const url = 'api/jupyterlab/asset?name=12345678901234567890.png'
  const image = value => {
    const cell = renderCell(fresh, cellOf({ outputs: [{ type: 'image', url: value }] }), { renderFactorySlot })
    return findComponent(cell, p => !!p.output)
  }
  const node = image(url)
  const full = node.type({ ...node.props, useContextMenu: false })
  assert.ok(findAll(full, 'img').length)
  assert.ok(findAll(full, 'button').some(button => button.props.className === 'dshj-open-chart'))
  assert.equal(calls[0].name, 'contextMenu.button')
  assert.equal(calls[0].props.target.value.url, document.baseURI + url)
  node.type({ ...node.props, preview: true })
  assert.equal(calls[1].name, 'conversation.images.content')
  assert.equal(calls[1].props.images[0].preview.url, document.baseURI + url)
  for (const value of ['https://other.test/file.png', 'data:image/png;base64,YQ==']) {
    const other = image(value)
    other.type(other.props)
  }
  assert.equal(calls.length, 2)
})

await check('the fold Factory toggles the local output and falls back when a provider throws', () => {
  const fresh = loadBundle()
  const output = { type: 'stream', text: 'abc\n'.repeat(50) }
  const tree = renderCell(fresh, cellOf({ outputs: [output] }), {
    renderFactorySlot: (name, props) => ({ type: name, props }),
  })
  const block = renderOutputs(tree).find(node => node.props?.long)
  fresh.slots.length = 0
  fresh.React.reset()
  const initial = block.type(block.props)
  const fold = findAll(initial, 'conversation.session.panel.fold')[0]
  assert.equal(fold.props.expanded, false)
  fold.props.onToggle()
  fresh.React.reset()
  const opened = block.type({ ...block.props, renderFactorySlot: () => { throw Error('missing') } })
  assert.equal(opened.props['data-open'], 'true')
  assert.equal(byText(opened, 'showLess').props['aria-expanded'], 'true')
})


await check('recovery follows upstream diamonds once in document order and excludes unrelated cells', () => {
  const cells = ['import pandas as pd', 'df = pd.DataFrame()', 'a = df.copy()', 'b = df.copy()', 'c = 4', 'display(a, b)']
    .map((source, index) => cellOf({ source, id: 'c' + index }))
  const plan = page.features.recoveryPlan(cells, 'c5')
  assert.deepEqual(plan.rows.map(row => row.index), [0, 1, 2, 3, 5])
  assert.ok(plan.names.includes('pd') && plan.names.includes('df'))
  assert.ok(!plan.names.includes('c'))
})

await check('recipes keep free text in literals and preserve the source frame', () => {
  const value = 'x"\nprint(123)\n#'
  const result = page.features.recipeCode('df', [
    { op: 'contains', column: value, value },
    { op: 'above', column: 'score', value: '1e-2' },
    { op: 'group', column: 'city', other: 'score', agg: 'sum' },
  ])
  assert.match(result, /^result = df\.copy\(\)/)
  assert.ok(result.includes(JSON.stringify(value)))
  assert.doesNotMatch(result, /\nprint/)
  assert.match(result, / > 1e-2\]/)
  assert.match(result, /groupby\("city", as_index=False\)\["score"\]\.sum\(\)/)
  assert.match(page.features.recipeCode('result', []), /^result_copy = result\.copy/)
})

await check('quality comparison aligns by column name and does not guess among duplicate labels', () => {
  const { profile } = profileSample()
  const baseline = { profile, name: 'before' }
  const tree = page.features.ProfileComparison({ t: key => key, name: 'after', baseline, pin() {},
    profile: { ...profile, columns: [{ ...profile.columns[2], missing: 3 }, profile.columns[0]] } })
  const rows = findAll(tree, 'tr')
  assert.match(textOf(rows[1]), /city.*16.67% → 50%/)
  assert.match(textOf(rows[2]), /rate.*— → 16.67%/)
})

await check('the recipe dialog inserts reviewed code only on an explicit click', async () => {
  const inserted = []
  const render = () => {
    page.React.reset()
    return page.features.Recipe({ t: key => key, name: 'df', table: sampleTable().table,
      close() {}, insert: async code => { inserted.push(code); return true } })
  }
  page.slots.length = 0
  const tree = render()
  assert.equal(byText(tree, 'insertRecipe').props.disabled, true)
  byText(tree, 'addStep').props.onClick()
  assert.equal(inserted.length, 0)
  await byText(render(), 'insertRecipe').props.onClick()
  assert.match(inserted[0], /dropna/)
})

await check('reports respect code visibility and render notebook markup as inert HTML', async () => {
  const cells = [{ index: 2, cell: cellOf({ source: 'private()', outputs: [{ type: 'text', text: '</pre><script>bad()</script>' }] }) }]
  const html = await page.features.reportText(cells, '<title>', true, false)
  assert.doesNotMatch(html, /private\(\)|<script>/)
  assert.match(html, /&lt;script&gt;/)
  const md = await page.features.reportText(cells, 'Analysis', false, true)
  assert.match(md, /private\(\)/)
  assert.match(md, /### 3/)
  cells[0].cell.outputs = [{ type: 'image', url: 'https://example.org/img' }]
  await assert.rejects(page.features.reportText(cells, 'test', true, true), /Image unavailable/)
})


console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { label, error } of failures) console.error(`\n${label}\n${error?.stack ?? error}`)
  process.exit(1)
}
process.exit(0)
