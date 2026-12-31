/**
 * End-to-end test of the runtime against a real Jupyter server.
 *
 * Runs on plain Node (no DSH runtime needed) and exercises the parts that actually talk to
 * Jupyter: URL normalization, authentication, kernel start/re-attach, execution, output
 * normalization, artifact persistence, interrupt-on-timeout, kernel management — and, since a
 * session may hold several connections at once, a second server key against the same live server
 * (a `localhost` vs `127.0.0.1` spelling) proving that kernels, bindings, `servers.json` and the
 * describe list stay per-connection.
 *
 *   node test/e2e.mjs
 *
 * Environment:
 *   JUPYTER_TEST_URL       default http://127.0.0.1:9003/lab
 *   JUPYTER_TEST_TOKEN     default dsh-test-token
 *   JUPYTER_TEST_PASSWORD  set to exercise the password/login flow instead of a token
 *   JUPYTER_TEST_URL_2     optional second connection; defaults to the `localhost` spelling of
 *                          JUPYTER_TEST_URL (the same server reached through another name)
 *   JUPYTER_TEST_RUNTIME_DIR  opt in to local discovery using the test server's private runtime dir
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { collectArtifacts, summarizeOutputs } from '../lib/kernel.js'
import { JupyterTasks } from '../lib/tasks.js'
import { RemoteProjects } from '../lib/projects.js'
import { Notebooks } from '../lib/notebook.js'
import { NotebookActivity, registerContextInjection } from '../lib/activity.js'
import { JupyterRuntime } from '../lib/runtime.js'
import { ServerLink, serverLabel, serverKey } from '../lib/connections.js'
import { JupyterError, JupyterServerClient, normalizeJupyterUrl } from '../lib/server.js'

const URL_UNDER_TEST = process.env.JUPYTER_TEST_URL ?? 'http://127.0.0.1:9003/lab'
// Only fall back to the local throwaway token when the address does not already carry one;
// otherwise the default would override the credential under test.
const EMBEDDED_TOKEN = normalizeJupyterUrl(URL_UNDER_TEST).token
const TOKEN = process.env.JUPYTER_TEST_PASSWORD !== undefined
  ? undefined
  : process.env.JUPYTER_TEST_TOKEN ?? (URL_UNDER_TEST.includes('token=') ? undefined : 'dsh-test-token')
const PASSWORD = process.env.JUPYTER_TEST_PASSWORD

const FIRST_KEY = serverKey(URL_UNDER_TEST)
const SECOND_URL = process.env.JUPYTER_TEST_URL_2 ?? alternateSpelling(URL_UNDER_TEST)
const SECOND_KEY = SECOND_URL === undefined ? undefined : serverKey(SECOND_URL)
const SECOND_TOKEN = process.env.JUPYTER_TEST_TOKEN_2 ?? TOKEN ?? EMBEDDED_TOKEN
const SECOND_PASSWORD = process.env.JUPYTER_TEST_PASSWORD_2 ?? PASSWORD

/**
 * The same live server reached through its other loopback name.
 *
 * Two spellings are two registry keys, so this proves the multi-connection bookkeeping without
 * needing a second deployment — while still running real kernels over real sockets.
 *
 * @param url - Configured Jupyter address.
 * @returns The alternate spelling, or undefined when the host has no loopback alias.
 */
function alternateSpelling(url) {
  try {
    const parsed = new URL(normalizeJupyterUrl(url).baseUrl)
    const alternate = parsed.hostname === '127.0.0.1'
      ? 'localhost'
      : parsed.hostname === 'localhost' ? '127.0.0.1' : undefined
    if (alternate === undefined) return undefined
    parsed.hostname = alternate
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

// Keep every mirror — kernels.json *and* the new servers.json — out of the developer's real
// `~/.dsh`: a test run must not add connections or rebind kernels in the app they are using.
const stateDirectory = mkdtempSync(path.join(tmpdir(), 'dsh-jupyter-e2e-'))
const homeDirectory = path.join(stateDirectory, 'home')
process.env.DSH_HOME = homeDirectory
const kernelsFile = () => path.join(homeDirectory, 'jupyterlab', 'kernels.json')
const serversFile = () => path.join(homeDirectory, 'jupyterlab', 'servers.json')

/** The mirrored kernel bindings, or an empty object when the mirror was never written. */
function readKernels() {
  try {
    return JSON.parse(readFileSync(kernelsFile(), 'utf8')) ?? {}
  } catch {
    return {}
  }
}

/** Credentials for a throwaway runtime pointed at one of the two test servers. */
function credentialFields(url) {
  const fields = {}
  if (url === SECOND_URL) {
    if (SECOND_PASSWORD !== undefined) fields.password = SECOND_PASSWORD
    else if (SECOND_TOKEN !== undefined) fields.token = SECOND_TOKEN
    return fields
  }
  if (PASSWORD !== undefined) fields.password = PASSWORD
  else if (TOKEN !== undefined) fields.token = TOKEN
  return fields
}

let passed = 0
const failures = []

/** Run one named check, recording failures instead of aborting the run. */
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

console.log(`Jupyter connector end-to-end test\n  server: ${URL_UNDER_TEST}\n  auth:   ${PASSWORD === undefined ? 'token' : 'password'}\n`)

console.log('url normalization')
await check('bare origin is unchanged', () => {
  assert.equal(normalizeJupyterUrl('http://host:9002').baseUrl, 'http://host:9002')
})
await check('/lab is stripped', () => {
  assert.equal(normalizeJupyterUrl('http://host:9002/lab').baseUrl, 'http://host:9002')
})
await check('/lab/tree/... is stripped, keeping a base path', () => {
  assert.equal(normalizeJupyterUrl('http://host/jupyter/lab/tree/x.ipynb').baseUrl, 'http://host/jupyter')
})
await check('a ?token= is recovered and removed from the path', () => {
  const result = normalizeJupyterUrl('http://host:9002/lab?token=abc123')
  assert.equal(result.baseUrl, 'http://host:9002')
  assert.equal(result.token, 'abc123')
})
await check('a scheme-less address is accepted', () => {
  assert.equal(normalizeJupyterUrl('host:9002/lab').baseUrl, 'http://host:9002')
})
await check('nonsense is rejected as an invalid URL', () => {
  assert.throws(() => normalizeJupyterUrl('not a url'), (error) => error instanceof JupyterError && error.code === 'JUPYTER_INVALID_URL')
})

const runtime = new JupyterRuntime({
  url: URL_UNDER_TEST,
  token: TOKEN,
  password: PASSWORD,
  artifactDirectory: stateDirectory,
  executeTimeoutMs: 60000,
})

console.log('\nconnection')
await check('a server label drops the scheme and the UI path', () => {
  assert.equal(serverLabel('http://host:9002/lab/tree/x.ipynb'), 'host:9002')
  assert.equal(serverLabel('https://host/jupyter/lab'), 'host/jupyter')
  assert.equal(serverKey('http://host:9002/lab?token=abc'), 'http://host:9002')
})
await check('a connection without credentials still describes itself', () => {
  const link = new ServerLink({ url: 'http://credential-less.invalid:9000/lab' })
  const description = link.describe()
  assert.equal(description.authMode, 'none')
  assert.equal(description.hasCredentials, false)
  assert.equal(description.label, 'credential-less.invalid:9000')
  // The failure belongs to the client, not the description: the panel may list a half-configured
  // connection and report it as unauthenticated instead of having the list itself throw.
  assert.throws(() => link.client(), (error) => error instanceof JupyterError && error.code === 'JUPYTER_AUTH_FAILED')
  link.dispose()
})
await check('an unconfigured runtime reports how to connect', async () => {
  const empty = new JupyterRuntime({})
  assert.throws(() => empty.client(), (error) => error instanceof JupyterError && error.code === 'JUPYTER_NOT_CONFIGURED')
})
await check('probe returns the version, kernelspecs and kernels', async () => {
  const probe = await runtime.probe()
  assert.ok(probe.kernelspecs.includes('python3'), `expected python3 in ${JSON.stringify(probe.kernelspecs)}`)
  assert.ok(Array.isArray(probe.kernels))
  assert.equal(probe.url, normalizeJupyterUrl(URL_UNDER_TEST).baseUrl)
  assert.equal(probe.key, normalizeJupyterUrl(URL_UNDER_TEST).baseUrl)
})
await check('bad credentials produce an authentication error', async () => {
  const wrong = new JupyterRuntime({ url: URL_UNDER_TEST, token: 'definitely-wrong', requestTimeoutMs: 10000 })
  await assert.rejects(() => wrong.probe(), (error) => error instanceof JupyterError && error.code === 'JUPYTER_AUTH_FAILED')
})
// Deliberately unrelated to the server under test: the rule must hold regardless of which
// server this suite happens to run against.
const FIRST_SERVER = 'http://first.invalid:9000/lab'
const SECOND_SERVER = 'http://second.invalid:9000/lab'
await check('a link reuses its client until the address or credentials change', () => {
  const link = new ServerLink({ url: FIRST_SERVER, token: 'original' })
  const client = link.client()
  link.update({ name: 'local', kernelName: 'ir', token: ' ' })
  assert.equal(link.client(), client)
  assert.throws(() => link.update({ url: 'ftp://invalid' }), /unsupported protocol/)
  assert.equal(link.client(), client)
  link.update({ url: FIRST_SERVER + '?token=embedded', token: 'stale' })
  assert.equal(link.client().token, 'embedded')
  assert.notEqual(link.client(), client)
  link.update({ url: SECOND_SERVER, password: 'fresh' })
  assert.equal(link.client().token, undefined)
  assert.equal(link.authMode, 'password')
})

await check('a credential is never carried across to a different server', () => {
  const switching = new JupyterRuntime({ url: FIRST_SERVER, token: 'secret-token', password: 'secret-password' })
  assert.equal(switching.settings.token, 'secret-token')
  // Same server reached through a different UI path: the credentials stay.
  switching.configure({ url: 'http://first.invalid:9000/tree', kernelName: 'python3' })
  assert.equal(switching.settings.token, 'secret-token')
  assert.equal(switching.settings.password, 'secret-password')
  // Different host: the credentials must be dropped rather than disclosed to it.
  switching.configure({ url: SECOND_SERVER })
  assert.equal(switching.settings.token, undefined)
  assert.equal(switching.settings.password, undefined)
  assert.equal(switching.settings.url, SECOND_SERVER)
  switching.dispose()
})
await check('supplying a credential with the new address keeps it', () => {
  const switching = new JupyterRuntime({ url: FIRST_SERVER, token: 'old-token' })
  switching.configure({ url: SECOND_SERVER, token: 'new-token' })
  assert.equal(switching.settings.token, 'new-token')
  switching.dispose()
})
await check('a connection description never carries a credential', () => {
  // A describe entry is what travels to the browser; a credential in it would be a token on the
  // wire. The password case has no readable representation at all, so only presence is checked.
  const link = new ServerLink({ url: 'http://hidden.invalid:9000', token: 'describe-secret', password: 'describe-password' })
  const description = JSON.stringify(link.describe())
  assert.ok(!description.includes('describe-secret'), 'a token reached describe()')
  assert.ok(!description.includes('describe-password'), 'a password reached describe()')
  assert.equal(link.authMode, 'token')
  const panelVisible = JSON.stringify(runtime.servers())
  if (TOKEN !== undefined) assert.ok(!panelVisible.includes(TOKEN), 'a token reached the panel describe list')
  if (PASSWORD !== undefined) assert.ok(!panelVisible.includes(PASSWORD), 'a password reached the panel describe list')
  link.dispose()
})
await check('a password session is exercised end to end when one is configured', async () => {
  if (PASSWORD === undefined) return // token mode: the login flow is covered by the local suite
  const session = 'e2e-password-session'
  const result = await runtime.execute(session, 'print("password session works")')
  assert.equal(result.status, 'ok', result.message ?? '')
  assert.equal(summarizeOutputs(result.outputs).stdout, 'password session works\n')
  await runtime.kernelAction(session, 'shutdown')
})
await check('an unreachable host produces an unreachable error', async () => {
  const dead = new JupyterRuntime({ url: 'http://127.0.0.1:9/lab', token: 'x', requestTimeoutMs: 3000 })
  await assert.rejects(() => dead.probe(), (error) => error instanceof JupyterError && error.code === 'JUPYTER_UNREACHABLE')
  dead.dispose()
})

console.log('\nexecution')
await check('a local project notebook keeps its versioned DSH copy across chats and custom kernel directories', async () => {
  const key = 'workspace-' + Date.now()
  const workspaces = () => [{ id: key, path: stateDirectory, sessionIds: ['chat-a', 'chat-b'] }]
  const projects = new RemoteProjects(runtime, () => 'custom/' + key, () => key)
  const options = { workspaces, projects,
    servers: () => ({ configured: true, default: runtime.defaultServer(), servers: runtime.servers() }) }
  let model = new Notebooks(options)
  try {
    const view = await model.command('chat-a', { action: 'newNotebook', path: 'notes/report.ipynb' })
    const target = { action: 'saveRemote', server: view.server, notebookId: view.notebookId, root: view.remote.root }
    const first = await model.command('chat-b', target)
    assert.equal(first.remote.status, 'saved', first.remote.error)
    assert.ok(first.remote.path.startsWith('DSH/projects/' + key + '/notebooks/'))
    model.dispose()
    model = new Notebooks(options)
    assert.equal(model.snapshot('chat-b').remote.path, first.remote.path)
    await model.command('chat-b', { action: 'updateCell', id: view.cells[0].id, source: 'x = 42' })
    const next = await model.command('chat-a', target)
    assert.equal(next.remote.status, 'saved', next.remote.error)
    assert.equal(next.remote.path, first.remote.path)
    const document = await projects.open(view.server, next.remote.path)
    assert.match(String(document.cells[0].source), /x = 42/)
    assert.match(readFileSync(path.join(stateDirectory, view.path), 'utf8'), /x = 42/)
    assert.equal(model.taskPages(view.server).filter(item => item.notebookId === view.notebookId).length, 1)
  } finally { model.dispose() }
})

await check('project file transfers work before kernel startup and protect existing files', async () => {
  const session = 'file-browser-' + Date.now()
  const projects = new RemoteProjects(runtime, () => undefined)
  const model = new Notebooks({
    projects, servers: () => ({ default: runtime.defaultServer(), servers: runtime.servers() }),
  })
  try {
    const { server, notebookId, remote: { root } } = await model.view(session)
    const files = (mode, path, content) => model.projectFiles(session, { server, notebookId, root, mode, path, content })
    assert.equal((await files('list', '')).missing, true)
    const name = '访客 #1 & 2%.csv'
    const text = '日期,人次\n2026-01-01,42\n'.repeat(100)
    const encoded = Buffer.from(text).toString('base64')
    assert.deepEqual(await files('upload', name, encoded), { ok: true })
    assert.deepEqual((await files('list', '')).entries, [{ name, type: 'file', size: Buffer.byteLength(text) }])
    await assert.rejects(files('upload', name, 'Yg=='), /already exists/)
    assert.deepEqual(await files('preview', name), { text, truncated: false })
    assert.deepEqual(await files('download', name), { content: encoded })
    await projects.prepare(server, root)
    const binary = Buffer.from([0, 1, 2, 253, 254, 255]).toString('base64')
    await files('upload', 'data/raw/example.bin', binary)
    assert.equal((await files('list', 'data/raw')).entries[0].name, 'example.bin')
    assert.deepEqual(await files('download', 'data/raw/example.bin'), { content: binary })
    await assert.rejects(files('preview', 'data/raw/example.bin'), /UTF-8/)
    assert.equal(await runtime.sessionKernel(session), undefined)
  } finally { model.dispose() }
})

await check('remote projects isolate sessions, verify cwd and protect external edits', async () => {
  const session = 'project-' + Date.now()
  const projects = new RemoteProjects(runtime, (id, server) => model.projectSelection(id, server))
  const model = new Notebooks({
    projects, execute: (...args) => runtime.execute(...args),
    servers: () => ({ configured: true, default: runtime.defaultServer(), servers: runtime.servers() }),
  })
  runtime.projects = projects
  try {
    let view = await model.view(session)
    const { server, root } = view.remote
    const target = { server, root, notebookId: view.notebookId }
    assert.notEqual(projects.resolve(session + '-other', server), root)
    const run = await runtime.execute(session, 'import os\nprint(os.getcwd())\nprint(os.path.isdir("outputs/figures"))')
    assert.equal(run.executionCount, 1)
    assert.ok(run.project.endsWith(root), run.project)
    assert.match(summarizeOutputs(run.outputs).stdout, /True/)
    const id = view.cells[0].id
    const edit = source => model.command(session, { action: 'updateCell', id, source })
    await edit('x = 1')
    for (let i = 0; i < 60 && model.remoteState(session).status !== 'saved'; i++) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const remote = model.remoteState(session)
    assert.equal(remote.status, 'saved', remote.error)
    const original = await projects.open(server, remote.path)
    assert.match(String(original.cells[0].source), /x = 1/)
    const download = await model.projectFiles(session, { ...target, mode: 'download', path: remote.path.slice(root.length + 1) })
    // A notebook model can join source lines, whereas a file download preserves the on-disk array.
    const raw = JSON.parse(Buffer.from(download.content, 'base64').toString('utf8'))
    assert.equal([].concat(raw.cells[0].source).join(''), [].concat(original.cells[0].source).join(''))
    await edit('x = 2')
    const save = copy => model.command(session, { action: 'saveRemote', ...target, copy })
    assert.equal((await save()).remote.status, 'saved')
    const checkVersion = () => model.taskPreview(server, session, view.notebookId, 0, true)
    assert.equal((await checkVersion()).changed, false)
    original.cells[0].source = ['external']
    await runtime.client(server).json('/api/contents/' + remote.path, { method: 'PUT', json: { type: 'notebook', format: 'json', content: original } })
    const stale = await checkVersion()
    assert.equal(stale.changed, true)
    assert.equal(stale.cells[0].source, 'x = 2')
    await edit('x = 3')
    assert.equal((await save()).remote.status, 'conflict')
    assert.notEqual((await save(true)).remote.path, remote.path)
    view = await model.command(session, { action: 'openRemote', ...target, path: remote.path })
    assert.equal(view.cells[0].source, 'external')
    assert.equal(view.remote.status, 'local')
    const path = root + '/中文 项目'
    await model.command(session, { action: 'setProject', ...target, notebookId: view.notebookId, path })
    const moved = await runtime.execute(session, 'print(os.getcwd())')
    assert.ok(moved.project.endsWith(path), moved.project)
  } finally {
    model.dispose()
    runtime.projects = undefined
    await runtime.kernelAction(session, 'shutdown')
  }
})

await check('server management works without a conversation and refreshes open pickers', async () => {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = path.join(stateDirectory, 'server-manager')
  const isolated = new JupyterRuntime({})
  const model = new Notebooks({ directory: path.join(stateDirectory, 'server-pages'), execute: () => {} })
  const tasks = new JupyterTasks(isolated, model)
  const events = []
  model.subscribe('watch', event => events.push(event.type))
  try {
    const check = { action: 'checkCookie', url: URL_UNDER_TEST }
    assert.deepEqual(await tasks.command({ ...check, cookie: 'bad' }), { check: 'format' })
    const browser = new JupyterServerClient({ url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST) })
    await browser.json('/api/kernels')
    const cookie = browser.wsTarget('/api/kernels').headers.cookie
    if (browser.authMode === 'password') {
      assert.deepEqual(await tasks.command({ ...check, cookie }), { check: 'passed' })
    }
    assert.deepEqual(tasks.connections().servers, [])
    assert.deepEqual(events, [])
    const result = await tasks.command({ action: 'connectServer', url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST) })
    assert.equal(result.server, FIRST_KEY)
    assert.deepEqual(await tasks.command({ ...check, url: FIRST_KEY + '?token=' + (TOKEN || 'ignored'),
      cookie: 'session=invalid' }), { check: 'auth' })
    await tasks.command({ action: 'connectServer', url: FIRST_KEY, name: 'Renamed' })
    assert.equal(tasks.connections().servers[0].name, 'Renamed')
    await assert.rejects(tasks.command({ action: 'forgetServer', server: FIRST_KEY }), /Confirm/)
    await tasks.command({ action: 'forgetServer', server: FIRST_KEY, confirm: true })
    assert.deepEqual(tasks.connections().servers, [])
    assert.deepEqual(events, ['notebook', 'notebook', 'notebook'])
  } finally {
    model.dispose()
    isolated.dispose()
    process.env.DSH_HOME = saved
  }
})

if (process.env.JUPYTER_TEST_RUNTIME_DIR) {
  await check('local discovery only saves a named connection on explicit, verified add', async () => {
    const savedHome = process.env.DSH_HOME
    const savedDir = process.env.JUPYTER_RUNTIME_DIR
    const home = path.join(stateDirectory, 'discovery')
    const file = path.join(home, 'jupyterlab', 'servers.json')
    process.env.DSH_HOME = home
    process.env.JUPYTER_RUNTIME_DIR = process.env.JUPYTER_TEST_RUNTIME_DIR
    let isolated
    let model
    try {
      isolated = new JupyterRuntime({})
      model = new Notebooks({ execute: () => {} })
      const tasks = new JupyterTasks(isolated, model)
      const events = []
      model.subscribe('watch', event => events.push(event.type))
      const discovery = await tasks.discover()
      const secret = PASSWORD ?? TOKEN ?? EMBEDDED_TOKEN
      assert.ok(!JSON.stringify(discovery).includes(secret), 'discovery exposed a credential')
      const candidate = discovery.candidates.find(item => item.url === FIRST_KEY)
      assert.ok(candidate?.id, 'the running local test server was not discovered')
      assert.equal(candidate.port, Number(new URL(FIRST_KEY).port))
      assert.equal(candidate.authMode, PASSWORD === undefined ? 'token' : 'password')
      assert.deepEqual(tasks.connections().servers, [])
      assert.equal(existsSync(file), false)
      assert.deepEqual(events, [])

      const add = name => tasks.command({
        action: 'connectServer', localId: candidate.id, url: candidate.url, name,
        ...(PASSWORD === undefined ? { useLocalToken: true } : { password: PASSWORD }),
      })
      const result = await add('Local analysis')
      assert.equal(result.server, FIRST_KEY)
      assert.ok(!JSON.stringify([result, tasks.connections()]).includes(secret), 'adding exposed a credential')
      assert.equal((await isolated.probe()).key, FIRST_KEY)
      await assert.rejects(add('Duplicate'))
      assert.deepEqual(tasks.connections().servers.map(item => item.name), ['Local analysis'])
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).servers.map(item => item.name), ['Local analysis'])
      assert.deepEqual(events, ['notebook'])
    } finally {
      model?.dispose()
      isolated?.dispose()
      process.env.DSH_HOME = savedHome
      if (savedDir === undefined) delete process.env.JUPYTER_RUNTIME_DIR
      else process.env.JUPYTER_RUNTIME_DIR = savedDir
    }
  })
}

await check('global task manager starts a saved run, interrupts its kernel and cleans all bindings on shutdown', async () => {
  const session = 'managed-e2e'
  const model = new Notebooks({
    directory: path.join(stateDirectory, 'managed'),
    execute: (...args) => runtime.execute(...args),
    servers: () => ({ configured: true, default: runtime.defaultServer(), servers: runtime.servers() }),
  })
  const tasks = new JupyterTasks(runtime, model)
  const { cells: [cell] } = await model.view(session)
  const update = source => model.command(session, { action: 'updateCell', id: cell.id, source })
  const list = () => tasks.list(FIRST_KEY)
  const page = async () => (await list()).pages.find(row => row.session === session)
  const command = (action, target) => tasks.command({ server: FIRST_KEY, action, ...target, confirm: true })
  try {
    await update('print(6 * 7)')
    const preview = async () => tasks.preview(new URLSearchParams({ server: FIRST_KEY, session, notebookId: (await page()).notebookId }))
    assert.equal((await preview()).cells[0].source, 'print(6 * 7)')
    assert.equal((await page()).kernelId, undefined)
    await command('start', await page())
    const kernelId = (await page()).kernelId
    assert.ok(kernelId)
    await runtime.execute(session, 'pass')
    await command('run', await page())
    await model.idle(session)
    assert.match(JSON.stringify((await model.view(session)).cells[0].outputs), /42/)
    await update('import time; time.sleep(12)')
    await command('run', await page())
    for (let i = 0; i < 30 && (await page()).state !== 'busy'; i++) await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal((await page()).state, 'busy')
    assert.equal((await preview()).running, 0)
    assert.equal((await preview()).cells[0].status, 'running')
    await command('interrupt', { kernelId })
    await model.idle(session)
    assert.equal((await model.view(session)).cells[0].status, 'error')
    await command('restart', { kernelId })
    assert.equal(runtime.taskBindings(FIRST_KEY).get(session), kernelId)
    await command('shutdown', { kernelId })
    assert.equal(runtime.taskBindings(FIRST_KEY).has(session), false)
    await assert.rejects(command('shutdown', { kernelId }))
    assert.equal((await page()).kernelId, undefined)
  } finally {
    model.dispose()
    await runtime.kernelAction(session, 'shutdown')
  }
})

await check('real panel execution reaches pre-step once, with matching preview and mode', async () => {
  const activity = new NotebookActivity()
  const notebooks = new Notebooks({ activity, execute: (...args) => runtime.execute(...args) })
  const session = 'panel-real'
  const id = (await notebooks.view(session)).cells[0].id
  let hook
  registerContextInjection({ on: (_, listener) => { hook = listener } }, { activity, notebooks })
  const step = () => hook({ agent: { session: { header: { id: session } } }, step: 2 }, async () => ({ kind: 'enter', messages: [] }))
  const run = async source => {
    await notebooks.command(session, { action: 'runCell', id, source })
    await notebooks.idle(session)
    const { preview } = notebooks.syncState(session, true)
    const { messages } = await step()
    assert.equal(messages[0]?.content[0].text ?? '', preview)
    assert.equal((await step()).messages.length, 0)
    return preview
  }
  try {
    const result = await run('print(6*7)\n10**3')
    assert.match(result, /42\s+1000/)
    assert.match(result, /kernel=.*In\[1\]/)
    assert.match(await run('1/0'), /ZeroDivisionError/)
    await notebooks.command(session, { action: 'setSyncMode', mode: 'compact' })
    const compact = await run('print("private-output")')
    assert.match(compact, /Ran cell/)
    assert.doesNotMatch(compact, /private-output/)
    assert.match(await run('1/0'), /ZeroDivisionError/)
    await notebooks.command(session, { action: 'setSyncMode', mode: 'off' })
    assert.equal(await run('print(99)'), '')
  } finally {
    await runtime.kernelAction(session, 'shutdown')
  }
})

const session = 'e2e-session'
let firstKernel
await check('variable inspection never creates a kernel or project, including on a non-Python binding', async () => {
  assert.equal((await runtime.variables(session)).status, 'not_started')
  assert.equal(runtime.taskBindings(FIRST_KEY).has(session), false)
  const test = new JupyterRuntime({ url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST) })
  test.sessionKernel = async () => ({ name: 'unavailable-other-language', state: 'idle' })
  test.ensureKernel = async () => assert.fail('must not open a kernel')
  try {
    assert.equal((await test.variables(session)).status, 'unsupported')
    test.sessionKernel = async () => ({ name: 'python3', state: 'busy' })
    assert.equal((await test.variables(session)).status, 'busy')
  } finally {
    test.dispose()
  }
})
await check('first execution starts a kernel and returns stdout plus the final value', async () => {
  const result = await runtime.execute(session, 'x = 41\nprint("hello from the kernel")\nx')
  firstKernel = result.kernelId
  assert.equal(result.status, 'ok', result.message ?? '')
  assert.equal(result.server, FIRST_KEY)
  const summary = summarizeOutputs(result.outputs)
  assert.equal(summary.stdout, 'hello from the kernel\n')
  assert.equal(summary.result, '41')
  assert.equal(typeof result.executionCount, 'number')
})
await check('variable metadata and preview are bounded and do not call user hooks or consume history', async () => {
  const before = await runtime.execute(session, `
calls = []
class Custom(list):
    def __repr__(self): calls.append("repr"); return "secret"
    def __len__(self): calls.append("len"); return 0
    @property
    def shape(self): calls.append("shape"); return (1,)
custom = Custom()
items = [custom, "private", 2, 3, 4, 5, 6]
表 = {"key": 1}
try:
    import pandas as pd
except ImportError:
    pass
else:
    df_probe = pd.DataFrame({str(i): range(9) for i in range(12)})
    print("has pandas")
_before = set(globals())
`)
  assert.equal(before.status, 'ok')
  const first = await runtime.variables(session, { count: 1 })
  assert.equal(first.kernelId, firstKernel)
  assert.equal(first.nextFrom, 2)
  assert.equal(first.variables.length, 1)
  const rest = await runtime.variables(session, { from: first.nextFrom })
  assert.equal(rest.total, first.total)
  assert.ok(!rest.variables.some(v => v.name === first.variables[0].name))
  assert.doesNotMatch(JSON.stringify(rest), /private|secret/)
  const inspect = async name => (await runtime.variables(session, { name, preview: true })).variables[0]
  assert.deepEqual(await inspect('custom'), { name: 'custom', type: 'Custom' })
  assert.deepEqual((await inspect('items')).preview, [['<Custom>'], ['private'], ['2'], ['3'], ['4']])
  assert.deepEqual((await inspect('表')).preview, [['key', '1']])
  assert.equal(await inspect('no_such_name'), undefined)
  if (summarizeOutputs(before.outputs).stdout.includes('has pandas')) {
    const [metadata] = (await runtime.variables(session, { name: 'df_probe' })).variables
    assert.deepEqual(metadata.shape, [9, 12])
    assert.equal(metadata.columns.length, 8)
    assert.equal(metadata.dtypes.length, 8)
    assert.equal(metadata.preview, undefined)
    const { preview } = await inspect('df_probe')
    assert.equal(preview.length, 5)
    assert.equal(preview[0].length, 8)
  }
  // A remount should see existing bindings without touching remote project initialization.
  const other = new JupyterRuntime({ url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST), maxOutputChars: 60 })
  other.projects = { prepare: () => assert.fail('inspection changed project') }
  try {
    const page = await other.variables(session)
    assert.equal(page.truncated, true)
    assert.ok(JSON.stringify(page.variables).length <= 60)
    const detail = await other.variables(session, { name: 'items', preview: true })
    assert.equal(detail.truncated, true)
    assert.deepEqual(detail.variables, [{ name: 'items', type: 'list', shape: [7] }])
  } finally {
    other.dispose()
  }
  const after = await runtime.execute(session, 'print(calls, [k for k in globals() if k not in _before and not k.startswith("_")])')
  assert.equal(after.executionCount, before.executionCount + 1)
  assert.equal(summarizeOutputs(after.outputs).stdout, '[] []\n')
})
await check('recovery checks include imports, never samples, and resource counters stay numeric', async () => {
  const read = options => runtime.variables(session, { expectedKernelId: firstKernel, ...options })
  const info = await read({ mode: 'bindings', names: ['df_probe', 'missing_dsh_binding', 'pd'] })
  assert.equal(info.status, 'ok')
  assert.ok(info.variables.every(item => !item.preview && ['df_probe', 'pd'].includes(item.name)))
  assert.equal(info.variables.find(item => item.name === 'pd')?.type, info.variables.some(item => item.name === 'df_probe') ? 'module' : undefined)
  const sample = await read({ mode: 'scalars', names: ['x', 'custom', 'items', 'missing'] })
  assert.deepEqual(sample.values, { x: 41 })
  await assert.rejects(read({ mode: 'scalars', names: ['x + 1'] }), /variable name/)
  const stats = await read({ mode: 'resources' })
  assert.equal(stats.status, 'ok')
  assert.ok(stats.disk[1] >= stats.disk[0])
  assert.ok(Array.isArray(stats.gpu))
})

await check('the browser searches names and types, checks its binding and reads values only on detail requests', async () => {
  const read = options => runtime.variables(session, { server: FIRST_KEY, expectedKernelId: firstKernel, mode: 'list', ...options })
  assert.equal((await read({ expectedKernelId: 'stale' })).status, 'changed')
  assert.equal((await read({ isCurrent: () => false })).status, 'changed')
  const list = await read({ search: 'ITEMS', name: 'items', preview: true })
  assert.ok(list.variables.some(item => item.name === 'items'))
  assert.doesNotMatch(JSON.stringify(list), /private|preview/)
  const types = await read({ search: 'LiSt', count: 1 })
  assert.equal(types.variables[0].type, 'list')
  assert.equal(types.nextFrom, 2)
  const more = await read({ search: 'LiSt', from: 2, count: 1 })
  assert.notEqual(more.variables[0].name, types.variables[0].name)
  assert.equal((await read({ mode: 'detail', name: 'items' })).variables[0].preview[1][0], 'private')
  assert.equal((await read({ mode: 'detail', name: 'missing_name' })).total, 0)
  assert.equal((await read({ mode: 'table', name: 'items' })).status, 'not_dataframe')
  assert.equal((await read({ mode: 'table', name: 'missing_name' })).status, 'not_found')
})
await check('DataFrame pages preserve duplicate labels and original row order, never comparing unknown objects', async () => {
  const before = await runtime.execute(session, `
if "pd" in globals():
    class Unknown:
        def __str__(self): calls.append("str"); return "hidden"
        def __repr__(self): calls.append("repr"); return "hidden"
        def __lt__(self, other): calls.append("lt"); return False
    df_grid = pd.DataFrame([[2, "x.*", Unknown()], [10, "绿", Unknown()], [10, "x", None], [None, "B", None]],
        columns=["v","v","unknown"], index=["A","B","B","C"])
    df_large = pd.DataFrame({"v":range(100001)})
    df_long = pd.DataFrame({str(i): ["字"*1000]*50 for i in range(8)})
    df_empty = pd.DataFrame()
    class Metadata:
        def __deepcopy__(self, memo): calls.append("metadata.copy"); return self
    df_meta = pd.DataFrame({"x": [1]})
    metadata = Metadata()
    df_meta.attrs["meta"] = metadata
    df_time = pd.DataFrame({
        "duration": pd.to_timedelta(["2 days", "10 days", "1 day", "-1 day", "-3 days"]),
        "stamp": pd.Series([pd.Timestamp("2024-11-03T01:10:00-05:00"),
                            pd.Timestamp("2024-11-03T01:50:00-04:00"), pd.NaT, pd.NaT, pd.NaT], dtype=object)
    })
    calls.clear()
    print("has pandas")
`)
  assert.equal(before.status, 'ok')
  if (!summarizeOutputs(before.outputs).stdout.includes('has pandas')) return
  const page = options => runtime.variables(session, { mode: 'table', expectedKernelId: firstKernel, name: 'df_grid', ...options })
  const first = await page({ count: 2, columnCount: 2 })
  assert.equal(first.status, 'ok')
  assert.deepEqual(first.table.shape, [4, 3])
  assert.deepEqual(first.table.columns, ['v', 'v'])
  assert.deepEqual(first.table.rows, [['2.0', 'x.*'], ['10.0', '绿']])
  assert.equal(first.table.nextFrom, 3)
  const second = await page({ from: 3, columnFrom: 2 })
  assert.deepEqual(second.table.index, ['B', 'C'])
  assert.deepEqual(second.table.rows, [['x', null], ['B', null]])
  const sorted = await page({ sortColumn: 1, direction: 'desc' })
  assert.deepEqual(sorted.table.rows.map(row => row[1]), ['绿', 'x', 'x.*', 'B'])
  assert.deepEqual(sorted.table.index, ['B', 'B', 'A', 'C'])
  const objects = await page({ sortColumn: 3, filterColumn: 3, search: 'unknown' })
  assert.deepEqual(objects.table.rows.map(row => row[2]), ['<Unknown>', '<Unknown>'])
  assert.deepEqual((await page({ search: '.*', filterColumn: 2, columnCount: 1 })).table.rows, [['2.0']])
  assert.equal((await page({ search: '绿', columnCount: 1 })).table.total, 0)
  assert.equal((await page({ search: '绿' })).table.total, 1)
  assert.equal((await page({ search: '"); calls.append("input"); #' })).table.total, 0)
  assert.equal((await page({ sortColumn: 4 })).status, 'changed')
  assert.deepEqual((await page({ name: 'df_meta' })).table.rows, [['1']])
  const detail = await runtime.variables(session, { name: 'df_meta', preview: true })
  assert.deepEqual(detail.variables[0].preview, [['1']])
  const order = async (sortColumn, direction) => (await page({ name: 'df_time', sortColumn, direction })).table.index
  assert.deepEqual(await order(1, 'asc'), ['4', '3', '2', '0', '1'])
  assert.deepEqual(await order(1, 'desc'), ['1', '0', '2', '3', '4'])
  assert.deepEqual(await order(2, 'asc'), ['1', '0', '2', '3', '4'])
  assert.deepEqual(await order(2, 'desc'), ['0', '1', '2', '3', '4'])
  assert.deepEqual((await page({ name: 'df_empty' })).table.shape, [0, 0])
  assert.equal((await page({ name: 'df_large', sortColumn: 1 })).status, 'too_large')
  assert.deepEqual((await page({ name: 'df_large', from: 100001 })).table.rows, [['100000']])
  const clipped = (await page({ name: 'df_long', count: 50 })).table
  assert.equal(clipped.truncated, true)
  assert.equal(clipped.nextFrom, clipped.rows.length + 1)
  assert.equal(clipped.rows[0][0].length, 97)
  assert.ok(JSON.stringify(clipped).length <= 20000)
  const after = await runtime.execute(session, 'assert df_meta.attrs["meta"] is metadata\nprint(calls, df_grid.iloc[:, 1].tolist())')
  assert.equal(after.executionCount, before.executionCount + 1)
  assert.equal(summarizeOutputs(after.outputs).stdout.trim(), "[] ['x.*', '绿', 'x', 'B']")
})
await check('DataFrame quality counts missing, distinct and extreme values without invoking object hooks or consuming history', async () => {
  const before = await runtime.execute(session, `
if "pd" in globals():
    _quality_calls = []
    class Opaque:
        def __hash__(self): _quality_calls.append("hash"); return 1
        def __eq__(self, other): _quality_calls.append("eq"); return False
        def __repr__(self): _quality_calls.append("repr"); return "sensitive-value"
        def __str__(self): _quality_calls.append("str"); return "sensitive-value"
        def __deepcopy__(self, memo): _quality_calls.append("copy"); return self
    质量表 = pd.DataFrame({
        "value": pd.array([0, 1, 2, 3, 4, 5, 6, 100, pd.NA], dtype="Int64"),
        "other": [100, 99, 98, None, 96, 95, float("inf"), 0, 42],
        "city": pd.Categorical(["绿", "红", None, "绿", None, "绿", "红", "绿", "绿"]),
        "constant": 3,
        "objects": [Opaque(), Opaque()] + [None] * 7,
        "missing": pd.array([pd.NA] * 9, dtype="Float64"),
    }, index=["sensitive-index"] * 9)
    质量表.columns = ["值", "值", "颜色", "常数", "对象", "空"]
    质量表.attrs["meta"] = Opaque()
    _long_text = pd.DataFrame({"text": ["x" * 1024] * 9000})
    _quality_calls.clear()
    print("has pandas")
    _quality_names = set(globals())
`)
  assert.equal(before.status, 'ok')
  if (!summarizeOutputs(before.outputs).stdout.includes('has pandas')) return
  const read = options => runtime.variables(session, { mode: 'profile', expectedKernelId: firstKernel, name: '质量表', ...options })
  const result = await read()
  assert.equal(result.status, 'ok')
  assert.equal(result.kernelId, firstKernel)
  assert.doesNotMatch(JSON.stringify(result), /sensitive-|_quality_calls/)
  const { shape, rows, columns, correlations } = result.profile
  assert.deepEqual(shape, [9, 6])
  assert.equal(rows, 9)
  assert.deepEqual(columns.map(c => [c.position, c.name]), [[1, '值'], [2, '值'], [3, '颜色'], [4, '常数'], [5, '对象'], [6, '空']])
  const [x, y, city, constant, objects, blank] = columns
  assert.deepEqual([x.missing, x.unique, x.numeric.count, x.numeric.outliers], [1, 8, 8, 1])
  assert.deepEqual([x.numeric.min, x.numeric.q1, x.numeric.median, x.numeric.q3, x.numeric.max, x.numeric.mean],
    [0, 1.75, 3.5, 5.25, 100, 15.125])
  assert.deepEqual(x.numeric.bins, [7, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  assert.deepEqual([y.missing, y.nonfinite, y.numeric.count], [1, 1, 7])
  assert.deepEqual([city.missing, city.unique, city.top], [2, 2, [['绿', 5], ['红', 2]]])
  assert.deepEqual(constant.numeric.bins, [9])
  assert.deepEqual([objects.missing, objects.unsupported, objects.unique, objects.top], [7, 2, null, undefined])
  assert.deepEqual([blank.missing, blank.unique, blank.numeric], [9, 0, undefined])
  const pair = correlations.find(({ a, b }) => a === 1 && b === 2)
  assert.equal(pair.n, 6, 'pairwise finite rows only')
  assert.ok(Math.abs(pair.r + 1) < 1e-10)
  assert.equal(correlations.find(({ a, b }) => a === 1 && b === 4).r, null)
  const { profile } = await read({ columnFrom: 2, columnCount: 1, compareColumn: 1 })
  assert.deepEqual(profile.comparison, { position: 1, name: '值' })
  assert.deepEqual(profile.columns, [y])
  assert.deepEqual(profile.correlations, [pair])
  assert.equal((await read({ compareColumn: 3 })).status, 'changed')
  assert.equal((await read({ columnFrom: 7 })).status, 'changed')
  assert.equal((await read({ name: '_long_text' })).status, 'too_large')
  const after = await runtime.execute(session, `
assert not _quality_calls
assert not [k for k in globals() if k not in _quality_names and not k.startswith("_")]
assert 质量表.iloc[7, 0] == 100 and 质量表.iloc[8, 0] is pd.NA
`)
  assert.equal(after.status, 'ok')
  assert.equal(after.executionCount, before.executionCount + 1)
})
await check('quality inspection bounds samples, preserves empty frames and rejects stale targets', async () => {
  const read = (name, options) => runtime.variables(session, { mode: 'profile', expectedKernelId: firstKernel, name, ...options })
  assert.equal((await read('items')).status, 'not_dataframe')
  assert.equal((await read('missing_name')).status, 'not_found')
  assert.equal((await read('df_large', { expectedKernelId: 'old' })).status, 'changed')
  if (!(await runtime.variables(session, { name: 'df_empty' })).total) return // pandas is optional on the test server
  const empty = await read('df_empty')
  assert.deepEqual(empty.profile.shape, [0, 0])
  assert.deepEqual(empty.profile.columns, [])
  const { profile } = await read('df_large')
  assert.deepEqual(profile.shape, [100001, 1])
  assert.equal(profile.rows, 10000)
  const [column] = profile.columns
  assert.equal(column.unique, profile.rows)
  assert.equal(column.numeric.min, 0)
  assert.equal(column.numeric.max, 100000)
  assert.equal(column.numeric.bins.reduce((a, b) => a + b, 0), profile.rows)
  assert.ok(JSON.stringify(profile).length <= 20000)
})
await check('a running cell cannot be interrupted or delayed by variable inspection', async () => {
  let probe
  const run = await runtime.execute(session, 'import time\nprint("started", flush=True)\ntime.sleep(0.3)\nprint("finished")', {
    onOutput: () => { probe ??= runtime.variables(session) },
  })
  assert.equal((await probe).status, 'busy')
  assert.equal(run.status, 'ok')
  assert.match(summarizeOutputs(run.outputs).stdout, /finished/)
})
await check('two panel submissions separate queue wait from execution and preserve the actual kernel', async () => {
  const model = new Notebooks({ execute: (...args) => runtime.execute(...args) })
  const events = []
  const off = model.subscribe(session, event => {
    if (event.type === 'cell') events.push(event.cell)
  })
  try {
    const [slow, next] = (await model.command(session, { action: 'addCell', source: 'print("second")' })).cells
    await model.command(session, { action: 'runCell', id: slow.id, source: '__import__("time").sleep(0.3)' })
    await model.command(session, { action: 'runCell', id: next.id })
    await model.idle(session)
    const phases = id => events.filter(cell => cell.id === id && cell.phase).map(cell => cell.phase)
    assert.deepEqual(phases(slow.id), ['preparing', 'executing'])
    assert.deepEqual(phases(next.id), ['preparing', 'queued', 'executing'])
    const [first, second] = (await model.view(session)).cells
    for (const cell of [first, second]) {
      assert.equal(cell.status, 'ok')
      assert.equal(cell.phase, undefined)
      assert.equal(cell.runServer, FIRST_KEY)
      assert.equal(cell.runKernelId, firstKernel)
      assert.equal(cell.waitMs, cell.executingAt - cell.startedAt)
    }
    assert.ok(first.durationMs >= 250)
    assert.ok(second.waitMs >= 200)
    assert.ok(second.executingAt >= first.executingAt + first.durationMs)
    assert.deepEqual(first.outputs, [])
    assert.equal(second.outputs[0].text, 'second\n')
  } finally {
    off()
    model.dispose()
  }
})
await check('a reviewed run reads an uploaded file in the project and skips unrelated code', async () => {
  const key = 'reviewed-files-' + Date.now()
  const before = runtime.projects
  const projects = new RemoteProjects(runtime, () => undefined)
  const model = new Notebooks({ projects, execute: (...args) => runtime.execute(...args),
    servers: () => ({ configured: true, default: runtime.defaultServer(), servers: runtime.servers() }) })
  runtime.projects = projects
  try {
    const { notebookId, server, remote: { root } } = await model.view(key)
    const transfer = { notebookId, server, root }
    await model.projectFiles(key, { ...transfer, mode: 'upload', path: 'sample.csv',
      content: Buffer.from('price\n21\n').toString('base64') })
    const reader = 'from pathlib import Path\nprice = int(Path("sample.csv").read_text().splitlines()[1])'
    await model.command(key, { action: 'addCell', notebookId, server, projectRoot: root, source: reader })
    await model.command(key, { action: 'addCell', source: 'raise RuntimeError("not selected")' })
    const { revision, cells: [, first, , last] } = await model.command(key, { action: 'addCell', source: 'print(price)' })
    const done = new Promise(resolve => model.subscribe(key, event => {
      if (event.type === 'runall' && !event.running) resolve()
    }))
    await model.command(key, { action: 'runPlan', notebookId, revision, server, ids: [first.id, last.id],
      drafts: [{ id: last.id, base: last.source, source: 'print(price * 2)' }], stopOnError: true })
    await done
    const { cells } = model.snapshot(key)
    assert.deepEqual(cells.map(cell => cell.status), ['idle', 'ok', 'idle', 'ok'])
    assert.equal(cells[3].output.trim(), '42')
  } finally {
    model.dispose()
    runtime.projects = before
    await runtime.kernelAction(key, 'shutdown')
  }
})
await check('withdrawing a queued panel cell leaves its predecessor running and consumes no execution', async () => {
  const key = 'panel-cancel-' + Date.now()
  const model = new Notebooks({ execute: (...args) => runtime.execute(...args) })
  // Observe the send directly so that the second submission can queue on the
  // same open channel without guessing the kernel startup or response time.
  const phase = (id, expected) => new Promise(resolve => {
    const off = model.subscribe(key, event => {
      if (event.cell?.id === id && (event.cell.phase === expected || event.settled)) {
        off()
        resolve(event.cell)
      }
    })
  })
  try {
    const { notebookId, cells: [first, second] } = await model.command(key, { action: 'addCell', source: 'withdrawn = True' })
    const sent = phase(first.id, 'executing')
    await model.command(key, { action: 'runCell', id: first.id, source: 'import time; time.sleep(0.1); finished = True' })
    assert.equal((await sent).phase, 'executing')
    const waiting = phase(second.id, 'queued')
    await model.command(key, { action: 'runCell', id: second.id })
    const queued = await waiting
    assert.equal(queued.canCancel, true)
    const { cells } = await model.command(key, { action: 'cancelQueued', notebookId, id: second.id, ifRevision: queued.rev })
    assert.equal(cells[0].phase, 'executing')
    assert.equal(cells[1].status, 'cancelled')
    const proof = await runtime.execute(key, 'print(finished, "withdrawn" in globals())')
    assert.equal(summarizeOutputs(proof.outputs).stdout, 'True False\n')
    assert.equal(proof.executionCount, 2)
  } finally {
    model.dispose()
    await runtime.kernelAction(key, 'shutdown')
  }
})
await check('concurrent first executions share a kernel and one execution queue', async () => {
  const key = 'parallel-start'
  try {
    const results = await Promise.all([1, 2, 3].map(() =>
      runtime.execute(key, 'n = globals().get("n", 0) + 1\nn')))
    assert.equal(new Set(results.map(result => result.kernelId)).size, 1)
    assert.deepEqual(results.map(result => summarizeOutputs(result.outputs).result).sort(), ['1', '2', '3'])
  } finally {
    await runtime.kernelAction(key, 'shutdown')
  }
})
await check('failed verification keeps the original client, settings, mirror and kernel', async () => {
  const before = runtime.settings
  const client = runtime.client()
  const mirror = () => existsSync(serversFile()) ? readFileSync(serversFile(), 'utf8') : null
  const saved = mirror()
  await assert.rejects(runtime.connectServer({ url: FIRST_KEY, name: 'failed edit', token: 'invalid-test-token' },
    { makeDefault: true, forgetKernels: true }))
  assert.deepEqual(runtime.settings, before)
  assert.equal(runtime.client(), client)
  assert.equal(mirror(), saved)
  assert.equal((await runtime.ensureKernel(session)).entry.kernelId, firstKernel)
  const list = runtime.servers()
  await assert.rejects(runtime.connectServer({ url: 'http://127.0.0.1:9', token: 'unused' }))
  assert.deepEqual(runtime.servers(), list)
  assert.equal(mirror(), saved)
})
await check('state persists across calls on the same kernel', async () => {
  const result = await runtime.execute(session, 'print("x is", x + 1)')
  assert.equal(result.kernelId, firstKernel, 'a new kernel was silently started')
  assert.equal(summarizeOutputs(result.outputs).stdout, 'x is 42\n')
})
await check('a traceback comes back as an error with the kernel still alive', async () => {
  const result = await runtime.execute(session, 'raise ValueError("boom")')
  assert.equal(result.status, 'error')
  const summary = summarizeOutputs(result.outputs)
  assert.match(summary.error ?? '', /ValueError: boom/)
  const after = await runtime.execute(session, 'print("still here")')
  assert.equal(after.status, 'ok')
  assert.equal(summarizeOutputs(after.outputs).stdout, 'still here\n')
})
await check('stderr is separated from stdout', async () => {
  const result = await runtime.execute(session, 'import sys\nprint("to stderr", file=sys.stderr)\nprint("to stdout")')
  const summary = summarizeOutputs(result.outputs)
  assert.equal(summary.stdout, 'to stdout\n')
  assert.equal(summary.stderr, 'to stderr\n')
})
await check('rich outputs are saved as artifacts', async () => {
  const result = await runtime.execute(session, [
    'from IPython.display import display',
    'png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="',
    'display({"image/png": png}, raw=True)',
  ].join('\n'))
  assert.equal(result.status, 'ok', result.message ?? '')
  const files = collectArtifacts(result.outputs, {
    directory: stateDirectory,
    prefix: 'test',
    writeFile: (file, payload, encoding) => writeFileSync(file, payload, encoding),
  })
  assert.equal(files.length, 1, `expected one artifact, got ${JSON.stringify(files)}`)
  assert.ok(existsSync(files[0]), 'artifact file missing')
  assert.ok(readFileSync(files[0]).length > 0, 'artifact file empty')
})
await check('a long-running cell is interrupted at the timeout', async () => {
  const started = Date.now()
  const result = await runtime.execute(session, 'import time\nprint("starting")\ntime.sleep(60)\nprint("never")', { timeoutMs: 2000 })
  const elapsed = Date.now() - started
  assert.equal(result.status, 'timeout')
  assert.ok(elapsed < 20000, `interrupt took ${elapsed}ms`)
  assert.match(summarizeOutputs(result.outputs).stdout, /starting/)
})
await check('the kernel survives an interrupt', async () => {
  const result = await runtime.execute(session, 'print("recovered")')
  assert.equal(result.status, 'ok', result.message ?? '')
  assert.equal(summarizeOutputs(result.outputs).stdout, 'recovered\n')
})

console.log('\nkernel management')
await check('list reports the running kernel', async () => {
  const outcome = await runtime.kernelAction(session, 'list')
  assert.ok(outcome.kernels.some((kernel) => kernel.id === firstKernel), JSON.stringify(outcome.kernels))
  assert.ok(outcome.kernelspecs.includes('python3'))
})
await check('restart keeps the id but clears the state', async () => {
  const outcome = await runtime.kernelAction(session, 'restart')
  assert.equal(outcome.kernelId, firstKernel)
  const result = await runtime.execute(session, 'print(x)')
  assert.equal(result.status, 'error')
  assert.match(summarizeOutputs(result.outputs).error ?? '', /NameError/)
})
await check('shutdown stops the kernel, and the next execution starts a new one', async () => {
  const outcome = await runtime.kernelAction(session, 'shutdown')
  assert.equal(outcome.kernelId, firstKernel)
  const listed = await runtime.kernelAction(session, 'list')
  assert.ok(!listed.kernels.some((kernel) => kernel.id === firstKernel), 'kernel still listed after shutdown')
  const result = await runtime.execute(session, 'print("fresh")')
  assert.equal(result.status, 'ok', result.message ?? '')
  assert.notEqual(result.kernelId, firstKernel)
})
await check('attach binds the session to an existing kernel', async () => {
  const started = await runtime.kernelAction(session, 'start')
  const other = new JupyterRuntime({ url: URL_UNDER_TEST, token: TOKEN, password: PASSWORD })
  await other.kernelAction('other-session', 'attach', { kernelId: started.kernelId })
  const seeded = await other.execute('other-session', 'marker = "shared"')
  assert.equal(seeded.status, 'ok', seeded.message ?? '')
  const outcome = await runtime.kernelAction(session, 'attach', { kernelId: started.kernelId })
  assert.equal(outcome.kernelId, started.kernelId)
  const result = await runtime.execute(session, 'print(marker)')
  assert.equal(summarizeOutputs(result.outputs).stdout, 'shared\n')
  other.dispose()
})
await check('an unknown action is rejected with the valid list', async () => {
  await assert.rejects(() => runtime.kernelAction(session, 'explode'), /unknown kernel action/)
})
await check('attaching to a missing kernel fails clearly', async () => {
  await assert.rejects(
    () => runtime.kernelAction(session, 'attach', { kernelId: '00000000-0000-0000-0000-000000000000' }),
    /does not exist/,
  )
})

await check('attach by notebook path preserves external state and cwd across remount, detach and replacement', async () => {
  const owner = 'jupyterlab-' + Date.now()
  const id = owner + '-panel'
  const file = owner + '.ipynb'
  const client = runtime.client(FIRST_KEY)
  const createRuntime = () => new JupyterRuntime({ url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST) })
  let panel = createRuntime()
  const model = new Notebooks({
    directory: path.join(stateDirectory, 'shared'),
    servers: () => ({ configured: true, default: FIRST_KEY, servers: panel.servers() }),
    execute: (...args) => panel.execute(...args),
    kernelInfo: (key, options) => panel.sessionKernel(key, { allowOffline: true, ...options }),
  })
  model.setKernelAction((action, key, options) =>
    panel.kernelAction(key, action === 'attachKernel' ? 'attach' : 'detach', options))
  let lab, original, replacement
  try {
    const { kernelId } = await runtime.execute(owner, 'import os\noriginal_cwd = os.getcwd()\nfrom_lab = 41')
    lab = await client.json('/api/sessions', { method: 'POST', json: {
      type: 'notebook', name: file, path: file, kernel: { id: kernelId },
    } })
    assert.equal(lab.kernel.id, kernelId)
    const inventory = await new JupyterTasks(panel, model).list(FIRST_KEY)
    assert.deepEqual(inventory.kernels.find(row => row.id === kernelId).notebookPaths, [file])
    original = (await panel.execute(id, 'local_only = 123')).kernelId
    const { notebookId } = await model.view(id)
    const attach = { action: 'attachKernel', notebookId, server: FIRST_KEY, kernelId, path: file, expectedKernelId: original }
    const detach = { action: 'detachKernel', notebookId, server: FIRST_KEY, kernelId }
    await assert.rejects(model.command(id, { ...attach, expectedKernelId: null }), /Kernel changed/)
    await assert.rejects(model.command(id, { ...attach, path: 'stale.ipynb' }), /changed/)
    assert.equal((await model.view(id)).kernel.id, original)
    assert.equal(summarizeOutputs((await panel.execute(id, 'print(local_only)')).outputs).stdout, '123\n')

    const running = panel.execute(id, 'pass')
    await assert.rejects(panel.kernelAction(id, 'attach', { kernelId }), /Wait for execution/)
    await running
    const attaching = model.command(id, attach)
    assert.equal(panel.isSharedPath(id, FIRST_KEY, file), true)
    assert.equal(panel.isSharedPath('sibling', FIRST_KEY, file, ['sibling', id]), true)
    await assert.rejects(panel.execute(id, 'print("wrong kernel")'), /changing/)
    const attached = await attaching
    assert.equal(attached.kernel.shared, true)
    assert.equal(attached.kernel.path, file)
    assert.equal(attached.kernel.id, kernelId)
    assert.ok(await client.getKernel(original), 'attaching disconnected the old channel but should not destroy its kernel')
    panel.projects = new RemoteProjects(panel, () => undefined)
    const checkShared = async () => {
      const result = await panel.execute(id, 'print(from_lab + 1, os.getcwd() == original_cwd)')
      assert.equal(result.project, undefined)
      assert.equal(summarizeOutputs(result.outputs).stdout, '42 True\n')
    }
    await checkShared()
    panel.dispose()
    panel = createRuntime()
    panel.projects = new RemoteProjects(panel, () => undefined)
    const restored = await model.view(id)
    assert.equal(restored.kernel.shared, true)
    assert.equal(restored.kernel.path, file)
    assert.equal(panel.isSharedPath(id, FIRST_KEY, file), true)
    assert.equal(panel.isSharedPath('sibling', FIRST_KEY, file, ['sibling', id]), true)
    assert.equal(panel.openChannelCount, 0)
    await checkShared()
    await assert.rejects(panel.kernelAction(id, 'restart'), /shared/)
    await assert.rejects(panel.kernelAction(id, 'shutdown'), /shared/)
    await assert.rejects(model.command(id, { ...detach, kernelId: original }), /changed/)
    const unavailable = panel.client(FIRST_KEY)
    const getKernel = unavailable.getKernel
    unavailable.getKernel = async () => { throw new Error('offline') }
    try {
      await assert.rejects(panel.sessionKernel(id), /offline/)
      const offline = await model.view(id)
      assert.equal(offline.kernel.state, 'unavailable')
      assert.equal(offline.kernel.shared, true)
      assert.equal(offline.kernel.path, file)
      assert.equal((await model.command(id, detach)).kernel, undefined)
    } finally {
      unavailable.getKernel = getKernel
    }
    assert.equal(panel.isSharedPath(id, FIRST_KEY, file), false)
    assert.equal(panel.taskBindings(FIRST_KEY).has(id), false)
    assert.equal(panel.openChannelCount, 0)
    await panel.kernelAction(id, 'attach', { kernelId })
    await checkShared()
    panel.projects = undefined
    replacement = (await panel.kernelAction(id, 'start')).kernelId
    assert.notEqual(replacement, kernelId)
    const result = await runtime.execute(owner, 'print(from_lab, os.getcwd() == original_cwd)')
    assert.equal(summarizeOutputs(result.outputs).stdout, '41 True\n')

    await model.command(id, { ...attach, expectedKernelId: replacement })
    const tasks = new JupyterTasks(panel, model)
    const events = []
    model.subscribe(id, event => events.push(event.type))
    await tasks.command({ server: FIRST_KEY, action: 'restart', kernelId, confirm: true })
    assert.deepEqual(events, ['notebook'])
    assert.equal((await model.view(id)).kernel.shared, true)
    panel.projects = new RemoteProjects(panel, () => undefined)
    const restarted = await panel.execute(id, 'print("from_lab" in globals())')
    assert.equal(restarted.project, undefined)
    assert.equal(summarizeOutputs(restarted.outputs).stdout, 'False\n')
    await client.json('/api/sessions/' + encodeURIComponent(lab.id), { method: 'DELETE' })
    lab = undefined
    panel.dispose()
    panel = createRuntime()
    assert.equal((await model.view(id)).kernel?.state, 'dead')
    await assert.rejects(panel.execute(id, 'pass'), /Shared kernel unavailable/)
    assert.equal((await model.command(id, detach)).kernel, undefined)
  } finally {
    panel.dispose()
    model.dispose()
    if (lab?.id) await client.json('/api/sessions/' + encodeURIComponent(lab.id), { method: 'DELETE', allowStatus: [404] })
    await runtime.kernelAction(owner, 'shutdown')
    for (const kernelId of [original, replacement]) if (kernelId) await client.shutdownKernel(kernelId)
  }
})

console.log('\nproxy cookie (SSO / access proxy)')
await check('a pasted cookie rides along with token/password auth', async () => {
  // A deployment behind an SSO gateway wants *both*: the gateway's cookie and Jupyter's own
  // credential. The server ignores an unknown cookie, so the proof here is that nothing breaks.
  const client = new JupyterServerClient({
    url: URL_UNDER_TEST,
    token: TOKEN,
    password: PASSWORD,
    cookie: 'accessproxy_session=opaque-session; apdid=device',
  })
  const status = await client.status()
  assert.equal(typeof status, 'object', 'a proxied client could not read /api/status')
  const specs = await client.kernelspecs()
  assert.ok(Array.isArray(specs), 'a proxied client could not read kernelspecs')
})
await check('cookie-only auth reports the server\'s rejection instead of "no credentials"', async () => {
  // The cookie authenticated the proxy, not Jupyter; on a token/password-protected server the
  // request reaches Jupyter and is rejected — which must read as an auth failure, not as a
  // configuration mistake in the plugin.
  const client = new JupyterServerClient({ url: URL_UNDER_TEST, cookie: 'accessproxy_session=opaque' })
  assert.equal(client.authMode, 'cookie')
  await assert.rejects(
    () => client.status(),
    (error) => error instanceof JupyterError
      && error.code === 'JUPYTER_AUTH_FAILED'
      && /authentication failed/.test(error.message),
  )
})
await check('a cookie-authenticated connection is described without its cookie', () => {
  const cookieRuntime = new JupyterRuntime({ url: URL_UNDER_TEST, cookie: 'accessproxy_session=opaque' })
  try {
    const described = cookieRuntime.servers()
    // The mirror may still hold a run-time added connection from an earlier check; the configured
    // one is what this test is about.
    const entry = described.find((item) => item.key === FIRST_KEY)
    assert.notEqual(entry, undefined, 'the configured server is missing from the describe list')
    assert.equal(entry.authMode, 'cookie')
    assert.equal(entry.hasCredentials, true)
    assert.equal(JSON.stringify(described).includes('opaque'), false, 'the cookie leaked into describe()')
  } finally {
    cookieRuntime.dispose()
  }
})

await check('a proxy cookie is persisted like any other credential, and never described', async () => {
  const saved = process.env.DSH_HOME
  const isolated = mkdtempSync(path.join(tmpdir(), 'dsh-jupyter-cookie-'))
  process.env.DSH_HOME = isolated
  try {
    const proxied = new JupyterRuntime({})
    try {
      proxied.addServer({ url: 'http://proxied.invalid:9010/lab', cookie: 'accessproxy_session=opaque-secret' })
    } finally {
      proxied.dispose()
    }
    const file = path.join(isolated, 'jupyterlab', 'servers.json')
    const persisted = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(persisted.servers.length, 1)
    assert.equal(persisted.servers[0].url, 'http://proxied.invalid:9010')
    // The cookie is a credential: persisted (0600, like the rest), so a restart does not ask the
    // user to copy a browser header again. Its expiry is reported by the server, not by us.
    assert.equal(persisted.servers[0].cookie, 'accessproxy_session=opaque-secret')
    const restarted = new JupyterRuntime({})
    try {
      const entry = restarted.servers().find((item) => item.key === 'http://proxied.invalid:9010')
      assert.notEqual(entry, undefined)
      assert.equal(entry.authMode, 'cookie')
      assert.equal(JSON.stringify(restarted.servers()).includes('opaque-secret'), false, 'the describe list leaked the cookie')
      assert.equal(restarted.settingsFor('http://proxied.invalid:9010').cookie, 'accessproxy_session=opaque-secret',
        'the persisted cookie did not come back on the host side')
    } finally {
      restarted.dispose()
    }
  } finally {
    process.env.DSH_HOME = saved
    rmSync(isolated, { recursive: true, force: true })
  }
})

await check('a server name travels with the connection and is never mistaken for a credential', async () => {
  const named = new JupyterRuntime({ url: URL_UNDER_TEST, name: 'local box', token: TOKEN, password: PASSWORD })
  try {
    const entry = named.servers().find((server) => server.key === FIRST_KEY)
    assert.notEqual(entry, undefined)
    assert.equal(entry.name, 'local box')
    assert.equal(entry.hasCredentials, true)
    const secrets = [TOKEN, PASSWORD].filter((value) => typeof value === 'string' && value.length > 0)
    for (const secret of secrets) {
      assert.equal(JSON.stringify(named.servers()).includes(secret), false, 'the describe list leaked a credential')
    }
  } finally {
    named.dispose()
  }
})
await check('a connection name survives a restart', () => {
  const saved = process.env.DSH_HOME
  const isolated = mkdtempSync(path.join(tmpdir(), 'dsh-jupyter-name-'))
  process.env.DSH_HOME = isolated
  try {
    const named = new JupyterRuntime({})
    try {
      named.addServer({ url: 'http://named.invalid:9012/lab', name: 'GPU box' })
    } finally {
      named.dispose()
    }
    const file = path.join(isolated, 'jupyterlab', 'servers.json')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).servers[0].name, 'GPU box')
    const restarted = new JupyterRuntime({})
    try {
      assert.equal(restarted.servers().find((entry) => entry.key === 'http://named.invalid:9012')?.name, 'GPU box')
    } finally {
      restarted.dispose()
    }
  } finally {
    process.env.DSH_HOME = saved
    rmSync(isolated, { recursive: true, force: true })
  }
})

console.log('\nmultiple connections')
/** Kernel ids started on the second connection, so they can be shut down after its removal. */
const secondServerKernels = []

await check('a second connection is added without moving the default', async () => {
  if (SECOND_URL === undefined) {
    console.log('      (no second spelling for this host and no JUPYTER_TEST_URL_2 — skipped)')
    return
  }
  const link = runtime.addServer({ url: SECOND_URL, ...credentialFields(SECOND_URL) })
  assert.equal(link.key, SECOND_KEY)
  const described = runtime.servers()
  assert.deepEqual(described.map((entry) => entry.key).sort(), [FIRST_KEY, SECOND_KEY].sort())
  assert.equal(runtime.defaultServer(), FIRST_KEY, 'adding a connection must not move the default')
  assert.equal(described.find((entry) => entry.key === FIRST_KEY)?.default, true)
  assert.equal(described.find((entry) => entry.key === SECOND_KEY)?.default, false)
  assert.equal(link.authMode, PASSWORD === undefined ? 'token' : 'password')
})
await check('a server argument accepts a key or any URL spelling', async () => {
  if (SECOND_URL === undefined) return
  // Scheme-less, with a UI path: everything normalizes to the same key, so it is the same kernel.
  const viaSpelling = await runtime.execute('e2e-multi-spelling', 'print("spelling")', {
    server: SECOND_URL.replace(/^https?:\/\//, '') + '/tree',
  })
  assert.equal(viaSpelling.status, 'ok', viaSpelling.message ?? '')
  assert.equal(viaSpelling.server, SECOND_KEY)
  assert.equal(summarizeOutputs(viaSpelling.outputs).stdout, 'spelling\n')
  const viaKey = await runtime.execute('e2e-multi-spelling', 'print("key")', { server: SECOND_KEY })
  assert.equal(viaKey.kernelId, viaSpelling.kernelId, 'a spelling of the same server started a second kernel')
  secondServerKernels.push(viaSpelling.kernelId)
})
await check('one session has independent kernels on two connections', async () => {
  if (SECOND_URL === undefined) return
  const first = await runtime.execute('e2e-multi-same', 'marker = "one"\nprint("first")\nmarker', { server: FIRST_KEY })
  assert.equal(first.status, 'ok', first.message ?? '')
  const second = await runtime.execute('e2e-multi-same', 'print(marker)', { server: SECOND_KEY })
  // Same physical server, different registry key: the binding is per connection, so the variable
  // defined through the first key must not exist through the second.
  assert.equal(second.status, 'error')
  assert.match(summarizeOutputs(second.outputs).error ?? '', /NameError/)
  assert.notEqual(first.kernelId, second.kernelId)
  const [kernelA, kernelB] = await Promise.all([
    runtime.sessionKernel('e2e-multi-same', { server: FIRST_KEY }),
    runtime.sessionKernel('e2e-multi-same', { server: SECOND_KEY }),
  ])
  assert.notEqual(kernelA?.id, kernelB?.id)
  assert.ok(runtime.openChannelCount >= 2, 'expected a channel per connection')
  secondServerKernels.push(second.kernelId)
})
await check('an unknown server argument fails readably', async () => {
  assert.throws(
    () => runtime.client('http://not-connected.invalid:9000'),
    (error) => error instanceof JupyterError
      && error.code === 'JUPYTER_NOT_CONFIGURED'
      && /not a connected Jupyter server/.test(error.message),
  )
  await assert.rejects(
    () => runtime.execute('e2e-multi-unknown', '1', { server: 'http://not-connected.invalid:9000' }),
    (error) => error instanceof JupyterError && error.code === 'JUPYTER_NOT_CONFIGURED',
  )
})
await check('a run-time connection persists, a config-provided one is the config\'s to re-create', async () => {
  if (SECOND_URL === undefined) return
  // `servers.json` holds what was added at run time. A server that came from the profile config is
  // re-applied on every boot, so mirroring it would let it outlive its own removal from the config
  // (and would write a second plaintext copy of its credential for no benefit).
  const withoutConfig = new JupyterRuntime({})
  try {
    assert.deepEqual(withoutConfig.servers().map((entry) => entry.key).sort(), [SECOND_KEY].sort())
    assert.equal(withoutConfig.defaultServer(), SECOND_KEY)
    // The credential comes back on the host side (it was written to the private file) but never in
    // the describe list.
    const settings = withoutConfig.settingsFor(SECOND_KEY)
    assert.equal(settings.url !== undefined, true)
    if (PASSWORD !== undefined) assert.equal(settings.password !== undefined, true)
  } finally {
    withoutConfig.dispose()
  }
  const withConfig = new JupyterRuntime({ url: URL_UNDER_TEST, token: TOKEN, password: PASSWORD })
  try {
    assert.deepEqual(withConfig.servers().map((entry) => entry.key).sort(), [FIRST_KEY, SECOND_KEY].sort())
    assert.equal(withConfig.defaultServer(), FIRST_KEY)
  } finally {
    withConfig.dispose()
  }
  const file = JSON.parse(readFileSync(serversFile(), 'utf8'))
  assert.deepEqual(file.servers.map((entry) => entry.url), [SECOND_KEY], 'a config-provided connection was mirrored')
  const stat = statSync(serversFile())
  assert.equal(stat.mode & 0o777, 0o600, 'servers.json must be readable by its owner only')
})
await check('removing a server closes its channels and drops its bindings', async () => {
  if (SECOND_URL === undefined) return
  const live = await runtime.execute('e2e-multi-remove', 'print("bound")', { server: SECOND_KEY })
  assert.equal(live.status, 'ok', live.message ?? '')
  const openBefore = runtime.openChannelCount
  assert.equal(runtime.setDefaultServer(SECOND_KEY), SECOND_KEY)
  const removed = runtime.removeServer(SECOND_KEY)
  assert.equal(removed.removed, true)
  assert.equal(removed.key, SECOND_KEY)
  assert.ok(runtime.openChannelCount < openBefore, 'the channel to the removed server stayed open')
  assert.ok(!runtime.servers().some((entry) => entry.key === SECOND_KEY))
  assert.equal(runtime.defaultServer(), FIRST_KEY, 'the default must move to the first remaining connection')
  await assert.rejects(
    () => runtime.execute('e2e-multi-remove', 'print("again")', { server: SECOND_KEY }),
    (error) => error instanceof JupyterError && error.code === 'JUPYTER_NOT_CONFIGURED',
  )
  const mirrored = readKernels()
  assert.ok(
    !Object.keys(mirrored).some((key) => key.startsWith(`${SECOND_KEY}::`)),
    'kernels.json still has an entry for the removed server',
  )
  // The kernels themselves keep running on the server; clean up the ones this test started.
  secondServerKernels.push(live.kernelId)
  for (const kernelId of secondServerKernels) await shutdownKernelOn(SECOND_URL, kernelId)
  secondServerKernels.length = 0
})
await check('legacy kernels.json keys are found and rewritten canonically', async () => {
  // The single-server build keyed the mirror by the raw configured address (often with /lab), not
  // by the normalized server key. Such an entry must still re-attach — and be migrated on write.
  if (URL_UNDER_TEST === FIRST_KEY) {
    console.log('      (the configured spelling is already canonical — nothing to migrate)')
    return
  }
  const legacySession = 'e2e-multi-legacy'
  const before = new JupyterRuntime({ url: URL_UNDER_TEST, token: TOKEN, password: PASSWORD })
  let kernelId
  try {
    const started = await before.kernelAction(legacySession, 'start')
    kernelId = started.kernelId
  } finally {
    // Drop the channel without touching the mirror, exactly like a plugin reload.
    before.dispose()
  }
  const mirrored = readKernels()
  const canonical = `${FIRST_KEY}::${legacySession}`
  assert.notEqual(mirrored[canonical], undefined, 'the canonical mirror entry was not written')
  const legacyKey = `${URL_UNDER_TEST}::${legacySession}`
  mirrored[legacyKey] = mirrored[canonical]
  delete mirrored[canonical]
  writeFileSync(kernelsFile(), JSON.stringify(mirrored, null, 2))

  const after = new JupyterRuntime({ url: URL_UNDER_TEST, token: TOKEN, password: PASSWORD })
  try {
    const revived = await after.ensureKernel(legacySession)
    assert.equal(revived.entry.kernelId, kernelId, 'the legacy mirror entry did not re-attach to the same kernel')
    assert.match(revived.note ?? '', /re-attached/)
    const migrated = readKernels()
    assert.notEqual(migrated[canonical], undefined, 'the write did not use the canonical key')
    assert.equal(migrated[legacyKey], undefined, 'the legacy key survived the write')
    await after.kernelAction(legacySession, 'shutdown')
  } finally {
    after.dispose()
  }
})

console.log('\nconfiguration-provided connections')
await check('config.servers loads in order, inherits no credential, and is not mirrored', async () => {
  const saved = process.env.DSH_HOME
  const isolated = mkdtempSync(path.join(tmpdir(), 'dsh-jupyter-config-'))
  process.env.DSH_HOME = isolated
  const secondUrl = SECOND_URL ?? 'http://second.invalid:9009/lab'
  let configured
  try {
    configured = new JupyterRuntime({
      url: URL_UNDER_TEST,
      token: TOKEN,
      password: PASSWORD,
      kernelName: 'python3',
      servers: [{ url: secondUrl }],
    })
    const described = configured.servers()
    assert.equal(described.length, 2)
    // `config.servers` loads before the single `config.url` fields, so list order is config.servers
    // first; what matters is which one is the default.
    const first = described.find((entry) => entry.key === FIRST_KEY)
    assert.notEqual(first, undefined, 'config.url was not loaded')
    assert.equal(first.default, true, 'config.url must stay the default')
    const second = described.find((entry) => entry.key === serverKey(secondUrl))
    assert.notEqual(second, undefined, 'config.servers was not loaded')
    // Credentials are per host: the top-level token must not travel to a second server.
    assert.equal(second.authMode, 'none', 'a config.servers entry inherited the top-level credential')
    assert.equal(existsSync(path.join(isolated, 'jupyterlab', 'servers.json')), false,
      'config-provided connections were written to servers.json on boot')
  } finally {
    configured?.dispose()
    process.env.DSH_HOME = saved
    rmSync(isolated, { recursive: true, force: true })
  }
})

await check('configure(forgetKernels) closes only the named server\'s channels', async () => {
  const outcome = await runtime.execute('e2e-forget-kernels', 'marker = 1', { server: FIRST_KEY })
  assert.equal(outcome.status, 'ok', outcome.message ?? '')
  assert.ok(runtime.openChannelCount >= 1, 'the execution did not open a channel')
  // `jupyter_connect` with forgetKernels is the "drop the bindings of this server" path: the
  // kernel keeps running on the server, only this host's channels go away.
  runtime.configure({ url: URL_UNDER_TEST, ...credentialFields(URL_UNDER_TEST) }, { forgetKernels: true })
  assert.equal(runtime.openChannelCount, 0, 'a forgotten kernel still holds a channel')
})

await check('multi-connection kernels are cleaned up', async () => {
  for (const name of ['e2e-multi-same', 'e2e-multi-spelling']) {
    await runtime.kernelAction(name, 'shutdown', { server: FIRST_KEY }).catch(() => {})
  }
})

await check('session kernels are cleaned up', async () => {
  await runtime.kernelAction(session, 'shutdown')
})

runtime.dispose()
rmSync(stateDirectory, { recursive: true, force: true })

// A disposed runtime must not leave kernel channels open behind it: this plugin lives in a
// long-running host process, and a forgotten channel would keep a remote kernel attached forever.
// (Sockets held by the keep-alive agents are expected and drain on their own; the process's own
// stdio pipes are `PipeWrap` handles and were never the plugin's to close.)
await new Promise((resolve) => setTimeout(resolve, 5000))
const lingering = process.getActiveResourcesInfo().filter((kind) => kind !== 'Timeout' && kind !== 'PipeWrap')
await check('no kernel channel outlives the runtime', () => {
  assert.equal(runtime.openChannelCount, 0, 'the runtime still holds an open kernel channel')
})
await check('no sockets outlive the runtime', () => {
  assert.deepEqual(lingering, [], `still active: ${lingering.join(', ')}`)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { label, error } of failures) console.error(`\n${label}\n${error?.stack ?? error}`)
  process.exit(1)
}

/** Shut down one kernel on a server that is no longer (or not yet) in a registry. */
async function shutdownKernelOn(url, kernelId) {
  if (url === undefined || kernelId === undefined) return
  const credentials = credentialFields(url)
  const cleanup = new JupyterRuntime({ url, ...credentials })
  try {
    await cleanup.kernelAction('cleanup', 'shutdown', { kernelId })
  } catch {
    // A kernel the server already reaped is fine.
  } finally {
    cleanup.dispose()
  }
}
