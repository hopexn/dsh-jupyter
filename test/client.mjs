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
    reset() { index = 0; effects.length = 0 },
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useRef: (initial) => ({ current: initial ?? null }),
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
    useSyncExternalStore: (_, read) => read(),
  }
}

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/**
 * Materialize the bundle exactly as a page load does, with its own module instance.
 * @returns The materialized exports plus everything its `apply` registered.
 */
function loadBundle() {
  const head = installDom()
  let registration
  globalThis.window = { __ModuleLoader__: { load: (spec) => { registration = spec } } }
  // eslint-disable-next-line no-eval
  eval(source)
  const slots = []
  const React = makeReact(slots)
  const bundle = registration.factory((name) => {
    if (name === 'react') return React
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
  return { registration, bundle, registered, opened, React, slots, head, component, ctx }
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
  const keys = ['title', 'cellCount', 'cellSingle', 'open', 'openLabel', 'addCell', 'run', 'runHint', 'remove', 'up', 'down', 'done', 'restart', 'interrupt', 'clearOutputs', 'loading', 'retry', 'noKernel', 'running', 'placeholder', 'notesTitle', 'discardNotes', 'agent', 'agentCell', 'runAll', 'runAllHint', 'stopRunAll', 'stopRunAllHint', 'exportIpynb', 'exportHint', 'importIpynb', 'importHint', 'importBad', 'insertBelow', 'showMore', 'showLess', 'dismiss', 'cellLabel', 'outputLabel', 'toCode', 'toMarkdown', 'editorHint', 'changed', 'changedByAgent', 'keepChange', 'undoChange',
    // Several servers in one session: the picker, the connection list, and the form.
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
    pendingNotes: 2,
    notes: [{ key: 'a', summary: 'Edited cell 1 (code)' }, { key: 'b', summary: 'Ran cell 2 (code)' }],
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
  const fetchState = installFetch(viewOf([cellOf()], { revision: 96 }))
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

await check('the new-notebook button asks the host for a page, not for a name', async () => {
  const fetchState = installFetch(viewOf([cellOf()], { revision: 96 }))
  try {
    const tree = primedTree({})
    const button = byText(tree, 'newNotebook')
    assert.ok(button !== undefined, 'a session with one notebook still needs a way to start another')
    assert.equal(button.props.title, 'newNotebookHint')
    await button.props.onClick()
    const sent = fetchState.calls.map((call) => call.command).filter((command) => command !== null)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].action, 'newNotebook', 'the host picks the name')
  } finally {
    fetchState.restore()
  }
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
function openConnections(tree) {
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
  renderEditor = () => {
    if (!props.edits.getSnapshot()) return null
    page.React.reset()
    const result = editor.type(editor.props)
    for (const dispose of page.React.effects) dispose?.()
    return result
  }
  return renderEditor()
}

function inlineChoices(trigger, render = rerender) {
  trigger.props.onClick()
  const list = flatten(render()).find(node => node.props?.className === 'dshj-pages')
  assert.ok(list, 'the choices expand in the panel')
  return findAll(list, 'button')
}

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
    fieldOf(form, 'serverUrl').props.onChange({ target: { value: 'https://proxied.corp.example/lab' } })
    form = formOf(renderEditor())
    const submit = flatten(form).find((node) => node.type === 'button' && node.props.type === 'submit')
    assert.equal(submit.props.disabled, true, 'a cookie-only connection needs the cookie')
    fieldOf(formOf(renderEditor()), 'proxyCookie').props.onChange({ target: { value: 'accessproxy_session=only' } })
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

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { label, error } of failures) console.error(`\n${label}\n${error?.stack ?? error}`)
  process.exit(1)
}
process.exit(0)
