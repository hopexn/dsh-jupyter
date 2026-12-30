/**
 * Registration and tool-level test against the real DeepSeek Harness runtime.
 *
 * This mounts the plugin into a live Cordis context with the actual `@deepseek-ai/dsh-tools`
 * registry from the running DSH installation, so it verifies what a unit test cannot: that the
 * `Config` schema validates, that every `defineTool` definition is accepted by the registry
 * (parameter specs, output schemas, presenters), and that tool arguments and canonical outputs
 * pass the registry's own validation.
 *
 * It needs the DSH packages to be resolvable from this directory, so it is meant to run with the
 * harness `node_modules` link described in README.md ("Verifying a change"):
 *
 *   node test/register.mjs
 *
 * Environment: same as test/e2e.mjs.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Context, Service } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'

// Keep the test out of the developer's real `~/.dsh`: the notebook tool writes a mirror, and a
// test run must not add cells to the notebook they are using. `servers.json` lives under the same
// home, so a connection added by a test must not leak into the running app either. Forced rather
// than defaulted because the app's shell exports DSH_HOME, and inheriting it would defeat both.
const testHome = mkdtempSync(path.join(tmpdir(), 'dsh-jupyter-register-'))
process.env.DSH_HOME = testHome

import * as plugin from '../lib/index.js'
import { normalizeJupyterUrl } from '../lib/server.js'

const URL_UNDER_TEST = process.env.JUPYTER_TEST_URL ?? 'http://127.0.0.1:9003/lab'
// Only fall back to the local throwaway token when the address does not already carry one;
// otherwise the default would override the credential under test.
const PASSWORD = process.env.JUPYTER_TEST_PASSWORD
const EMBEDDED_TOKEN = normalizeJupyterUrl(URL_UNDER_TEST).token
const TOKEN = PASSWORD !== undefined
  ? undefined
  : process.env.JUPYTER_TEST_TOKEN ?? (URL_UNDER_TEST.includes('token=') ? undefined : 'dsh-test-token')
/** The same live server through its other loopback name, for the multi-connection checks. */
const SECOND_URL = alternateSpelling(URL_UNDER_TEST)

/**
 * The same server reached through the other loopback spelling (`127.0.0.1` vs `localhost`).
 *
 * @param url - Configured Jupyter address.
 * @returns The alternate spelling, or undefined when this host has no loopback alias.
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

/** Escape a string for use inside a regular expression. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Minimal stand-in for the runtime's prompt service, which `ToolRuntime` injects. */
class SystemPromptStub extends Service {
  constructor(ctx) {
    super(ctx, 'systemPrompt')
    this.sections = []
    this.toolProviders = []
  }

  section(section) {
    this.sections.push(section)
    return () => {}
  }

  tools(provider) {
    this.toolProviders.push(provider)
    return () => {}
  }

  getSectionOrder() {
    return undefined
  }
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

const tick = () => new Promise((resolve) => setTimeout(resolve, 40))

async function executeCall(ctx, input) {
  if (!ctx.tools.setRoot) return ctx.tools.execute(input)
  const { agent, signal, callId, name } = input
  const calls = [{ id: callId, type: 'tool-call', name, arguments: JSON.stringify(input.arguments) }]
  return (await ctx.tools.execute({ agent, signal, calls })).results[0].result
}

/** Call a tool through the registry, exactly as the agent loop does. */
async function callTool(ctx, name, args, callId = name) {
  return await executeCall(ctx, {
    callId,
    name,
    arguments: args,
    signal: new AbortController().signal,
  })
}

/** The model-facing text of a tool result. */
function textOf(result) {
  return (result.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')
}

/** Tear down a Cordis context and everything mounted in it. */
async function disposeContext(context) {
  await context?.fiber?.dispose?.()
}

console.log(`DeepSeek Harness registration test\n  plugin: ${plugin.name}\n  server: ${URL_UNDER_TEST}\n`)

console.log('config schema')
/** Validate a raw config the way Cordis does. */
const validateConfig = (raw) => plugin.Config['~standard'].validate(raw)

await check('the config schema speaks the Standard Schema protocol', () => {
  assert.equal(plugin.Config['~standard'].version, 1)
  assert.equal(typeof plugin.Config['~standard'].validate, 'function')
})
await check('the schema applies its documented defaults', () => {
  const { value, issues } = validateConfig({ url: URL_UNDER_TEST })
  assert.equal(issues, undefined)
  assert.equal(value.kernelName, 'python3')
  assert.equal(value.requestTimeoutMs, 20000)
  assert.equal(value.executeTimeoutMs, 180000)
  assert.equal(value.autoStartKernel, true)
  assert.equal(value.maxOutputChars, 20000)
  assert.deepEqual(value.servers, [])
  // A top-level proxy cookie is a string like any other credential.
  assert.equal(validateConfig({ url: URL_UNDER_TEST, cookie: 'accessproxy_session=abc' }).value.cookie, 'accessproxy_session=abc')
  // A name is a label, not a credential: the panel shows it instead of the address.
  assert.equal(validateConfig({ url: URL_UNDER_TEST, name: 'local' }).value.name, 'local')
})
await check('the config schema accepts a servers list and reports bad entries', () => {
  const ok = validateConfig({
    servers: [
      { url: URL_UNDER_TEST, token: 'config-token' },
      { url: 'http://other.invalid:9002/lab', kernelName: 'python3', cookie: 'sso=1; apdid=d', name: 'GPU box' },
    ],
  })
  assert.equal(ok.issues, undefined, JSON.stringify(ok.issues))
  assert.equal(ok.value.servers.length, 2)
  assert.equal(ok.value.servers[0].token, 'config-token')
  assert.equal(ok.value.servers[1].kernelName, 'python3')
  assert.equal(ok.value.servers[1].cookie, 'sso=1; apdid=d')
  assert.equal(ok.value.servers[1].name, 'GPU box')
  const notAnArray = validateConfig({ servers: 'nope' })
  assert.equal(notAnArray.issues.length, 1)
  assert.match(notAnArray.issues[0].message, /must be an array/)
  const missingUrl = validateConfig({ servers: [{ token: 'x' }] })
  assert.match(missingUrl.issues.map((issue) => issue.message).join(' '), /servers\[0\]\.url/)
  const wrongType = validateConfig({ servers: [{ url: 7 }] })
  assert.equal(wrongType.issues.length, 1)
  assert.deepEqual(wrongType.issues[0].path, ['servers', 0, 'url'])
  assert.match(wrongType.issues[0].message, /servers\[0\]\.url/)
  assert.match(validateConfig({ servers: [{ url: '  ' }] }).issues[0].message, /non-empty string/)
})
await check('an empty config is accepted, so the plugin loads unconfigured', () => {
  const { value, issues } = validateConfig({})
  assert.equal(issues, undefined)
  assert.equal(value.url, undefined)
})
await check('bad options are reported together as validation issues', () => {
  const { issues } = validateConfig({ requestTimeoutMs: -5, kernelName: 7, autoStartKernel: 'yes' })
  assert.equal(issues.length, 3, JSON.stringify(issues))
  assert.match(issues.map((issue) => issue.message).join(' '), /positive number/)
})
await check('the plugin declares the tool registry as its only dependency', () => {
  assert.deepEqual([...plugin.inject], ['tools'])
})
await check('the plugin imports no host packages', () => {
  // A profile-installed bundle cannot rely on the running host's module interception, so the
  // plugin must be importable with nothing but Node builtins and its own relative modules.
  const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const match of source.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
    const specifier = match[1]
    assert.ok(
      specifier.startsWith('node:') || specifier.startsWith('.'),
      `lib/index.js imports the bare specifier "${specifier}"`,
    )
  }
})

const routes = new Map()
class ConnectionStub extends Service {
  constructor(ctx) {
    super(ctx, 'connection')
    this.fetch = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } }
  }
}
class WorkspacesStub extends Service {
  constructor(ctx) { super(ctx, 'workspaceRegistry') }
  environments = { mainDirectory(id) { assert.equal(id, 'env-test'); return testHome } }
  list() { return [{ id: 'workspace-test', defaultEnvironmentId: 'env-test', sessionIds: ['a', 'b'] }] }
}
async function setVisible(sessionId, visible, sequence = 1) {
  const route = routes.get('/api/jupyterlab/notebook')
  const result = await route.fetch(new Request('http://localhost' + route.path, {
    method: 'POST', body: JSON.stringify({ action: 'presence', sessionId, instance: 'body', visible, sequence }),
  }))
  assert.deepEqual(await result.json(), { ok: true })
}
const ctx = new Context()
ctx.plugin(ConnectionStub)
ctx.plugin(WorkspacesStub)
ctx.plugin(SystemPromptStub)
ctx.plugin(ToolRuntime)
await tick()
if (ctx.tools.setRoot) {
  ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-native'))
  await tick()
}
// Follow the host's own projection, including its scoped visibility masks.
const toolSchemas = scope => ctx.tools.schemas?.(scope) ?? ctx.get('systemPrompt').toolProviders[0]({ scope }).schemas

console.log('\nregistration')
await check('the plugin mounts into a live runtime', async () => {
  ctx.plugin(
    { apply: plugin.apply, name: plugin.name, Config: plugin.Config, inject: plugin.inject },
    { url: URL_UNDER_TEST, ...(TOKEN === undefined ? {} : { token: TOKEN }), ...(PASSWORD === undefined ? {} : { password: PASSWORD }) },
  )
  await tick()
  await tick()
})
await check('management tools load independently per agent and respect other restrictions', async () => {
  const a = { id: 'a', session: { header: { id: 'a' } } }
  const b = { id: 'b', session: { header: { id: 'b' } } }
  const scopes = [a, b].map(agent => createScope(ctx, agent))
  const names = agent => toolSchemas(agent).map(tool => tool.name).filter(name => name.startsWith('jupyter_')).sort()
  const core = ['jupyter_execute', 'jupyter_notebook', 'jupyter_status', 'jupyter_terminal']
  const load = (agent, tool) => executeCall(ctx, {
    agent, name: 'jupyter_status', arguments: { load: tool }, callId: 'load-' + tool, signal: new AbortController().signal,
  })
  try {
    for (const [i, agent] of [a, b].entries()) {
      agent.ctx = scopes[i].ctx
      await ctx.serial('agent/created', { agent })
      assert.deepEqual(names(agent), [])
      await setVisible(agent.id, true)
      assert.deepEqual(names(agent), core)
    }
    const notebook = (agent, args) => executeCall(ctx, {
      agent, name: 'jupyter_notebook', arguments: args, callId: args.action, signal: new AbortController().signal,
    })
    const missingPath = await notebook(a, { action: 'create' })
    assert.equal(missingPath.isError, true)
    assert.match(textOf(missingPath), /choose .*path yourself/i)
    const created = await notebook(a, { action: 'create', path: 'reports/sales.ipynb' })
    assert.notEqual(created.isError, true, textOf(created))
    assert.match(textOf(created), /reports\/sales.ipynb/)
    assert.match(textOf(await notebook(b, { action: 'list' })), /sales/)
    await notebook(b, { action: 'switch', name: 'main' })
    await notebook(b, { action: 'switch', name: 'sales' })
    const added = await notebook(b, { action: 'add', source: 'print(431)' })
    assert.notEqual(added.isError, true, textOf(added))
    assert.match(textOf(await notebook(a, { action: 'read' })), /print\(431\)/)
    assert.match(readFileSync(path.join(testHome, 'reports/sales.ipynb'), 'utf8'), /print\(431\)/)
    for (const tool of ['kernel', 'kernel', 'connect']) {
      const result = await load(a, tool)
      assert.notEqual(result.isError, true, textOf(result))
      assert.ok(names(a).includes('jupyter_' + tool))
      if (tool === 'kernel') assert.ok(!names(a).includes('jupyter_connect'))
      assert.deepEqual(names(b), core)
    }
    const listed = await executeCall(ctx, {
      agent: a, name: 'jupyter_kernel', arguments: { action: 'list' }, callId: 'list-loaded', signal: new AbortController().signal,
    })
    assert.notEqual(listed.isError, true, textOf(listed))
    assert.match(textOf(listed), /kernel\(s\) running/)
    await setVisible('a', false, 2)
    assert.deepEqual(names(a), [])
    assert.deepEqual(names(b), core)
    b.ctx.get('tools').restrict({ deny: ['jupyter_kernel'] })
    assert.equal((await load(b, 'kernel')).isError, true)
    assert.deepEqual(names(b), core)
  } finally {
    for (const [i, agent] of [a, b].entries()) {
      await scopes[i].dispose()
      ctx.emit('agent/disposed', { agent })
    }
  }
})
await check('all six tools remain registered globally', () => {
  for (const name of ['jupyter_connect', 'jupyter_status', 'jupyter_execute', 'jupyter_notebook', 'jupyter_kernel', 'jupyter_terminal']) {
    assert.notEqual(ctx.tools.get(name), undefined, `${name} was not registered`)
  }
})
await check('terminal tool validates its action and resolves the requested server', async () => {
  const invalid = await callTool(ctx, 'jupyter_terminal', { action: 'other' })
  assert.equal(invalid.isError, true)
  if (!process.env.JUPYTER_TEST_TERMINAL) return
  const run = async args => {
    const result = await callTool(ctx, 'jupyter_terminal', { server: URL_UNDER_TEST, ...args })
    assert.notEqual(result.isError, true, textOf(result))
    return JSON.parse(textOf(result))
  }
  const { name } = await run({ action: 'create' })
  try {
    assert.ok((await run({ action: 'list' })).owned.includes(name))
    const result = await run({ action: 'exec', name, command: 'echo registered' })
    assert.equal(result.exitCode, 0)
    assert.equal(result.output.trim(), 'registered')
  } finally { await run({ action: 'close', name }) }
})
await check('the execute tool exposes its parameters and hides its timeout budget', () => {
  const schemas = toolSchemas()
  const schema = schemas.find((entry) => entry.name === 'jupyter_execute')
  assert.notEqual(schema, undefined, 'jupyter_execute missing from the model-facing schema list')
  assert.equal(schema.parameters.type, 'object')
  assert.deepEqual(schema.parameters.required, ['code'])
  assert.ok(schema.parameters.properties.code.description.length > 0)
  assert.equal(schema.timeoutMs, undefined, 'timeoutMs must not be sent to the model')
})
await check('the kernel tool constrains its action to the supported set', () => {
  const schema = toolSchemas().find((entry) => entry.name === 'jupyter_kernel')
  assert.deepEqual(schema.parameters.properties.action.enum, ['list', 'start', 'restart', 'interrupt', 'shutdown', 'attach'])
})
await check('the connect tool exposes the name and proxy-cookie parameters', () => {
  const schema = toolSchemas().find((entry) => entry.name === 'jupyter_connect')
  assert.notEqual(schema, undefined, 'jupyter_connect missing from the model-facing schema list')
  assert.equal(schema.parameters.properties.cookie.type, 'string', 'jupyter_connect.cookie is not documented')
  assert.ok(!(schema.parameters.required ?? []).includes('cookie'), 'jupyter_connect.cookie must be optional')
  assert.equal(schema.parameters.properties.name.type, 'string', 'jupyter_connect.name is not documented')
  assert.ok(!(schema.parameters.required ?? []).includes('name'), 'jupyter_connect.name must be optional')
})
await check('the execute and kernel tools expose an optional server argument', () => {
  const schemas = toolSchemas()
  for (const name of ['jupyter_execute', 'jupyter_kernel']) {
    const schema = schemas.find((entry) => entry.name === name)
    assert.notEqual(schema, undefined, `${name} missing from the model-facing schema list`)
    assert.equal(schema.parameters.properties.server.type, 'string', `${name}.server is not documented`)
    assert.ok(!(schema.parameters.required ?? []).includes('server'), `${name}.server must be optional`)
  }
})
await check('the notebook tool publishes workspace and cell actions', () => {
  const schema = toolSchemas().find((entry) => entry.name === 'jupyter_notebook')
  assert.deepEqual(schema.parameters.properties.action.enum, ['read', 'add', 'update', 'delete', 'run', 'variables', 'list', 'switch', 'create'])
  assert.match(schema.parameters.properties.path.description, /choose the folder and descriptive filename yourself/i)
  assert.equal(schema.parameters.properties.name.type, 'string')
  assert.equal(schema.parameters.properties.preview.type, 'boolean')
  assert.deepEqual(schema.parameters.required, ['action'])
})
await check('there is no global Jupyter system prompt', () => {
  assert.equal(ctx.get('systemPrompt').sections.length, 0)
})

console.log('\ntool calls through the registry')
await check('jupyter_status reports a reachable server', async () => {
  const result = await callTool(ctx, 'jupyter_status', {})
  assert.notEqual(result.isError, true, textOf(result))
  assert.match(textOf(result), /is reachable/)
  assert.match(textOf(result), /python3/)
})
await check('jupyter_status can report configuration without a live probe', async () => {
  const result = await callTool(ctx, 'jupyter_status', { probe: false })
  assert.notEqual(result.isError, true, textOf(result))
  assert.match(textOf(result), /live state not requested/)
})
await check('variables refuses expressions, unscoped previews and invalid pages, and never creates a kernel', async () => {
  for (const options of [{ name: 'x[0]' }, { name: 'len(x)' }, { preview: true }, { from: 0 }, { count: 101 }]) {
    const result = await callTool(ctx, 'jupyter_notebook', { action: 'variables', ...options })
    assert.equal(result.isError, true, textOf(result))
  }
  const empty = await callTool(ctx, 'jupyter_notebook', { action: 'variables' })
  assert.notEqual(empty.isError, true, textOf(empty))
  assert.match(textOf(empty), /not_started/)
})
await check('jupyter_execute runs code and returns stdout', async () => {
  const result = await callTool(ctx, 'jupyter_execute', { code: 'print("from a tool call")\n6 * 7' })
  assert.notEqual(result.isError, true, textOf(result))
  const text = textOf(result)
  assert.match(text, /^ok · /, text)
  assert.match(text, /from a tool call/)
  assert.match(text, /result:\n42/)
})
await check('kernel state persists between tool calls', async () => {
  await callTool(ctx, 'jupyter_execute', { code: 'shared_state = "kept"' }, 'seed')
  const result = await callTool(ctx, 'jupyter_execute', { code: 'print(shared_state)' }, 'read')
  assert.match(textOf(result), /kept/)
})
await check('variables reads the active namespace with opt-in previews and leaves the notebook empty', async () => {
  const query = { action: 'variables', name: 'shared_state' }
  const metadata = await callTool(ctx, 'jupyter_notebook', query)
  assert.notEqual(metadata.isError, true, textOf(metadata))
  assert.match(textOf(metadata), /shared_state.+str/)
  assert.doesNotMatch(textOf(metadata), /kept/)
  const preview = await callTool(ctx, 'jupyter_notebook', { ...query, preview: true })
  assert.notEqual(preview.isError, true, textOf(preview))
  assert.match(textOf(preview), /kept/)
  assert.match(textOf(await callTool(ctx, 'jupyter_notebook', { action: 'read' })), /no notebook/)
})
await check('a failing cell is reported as an error result, not a crash', async () => {
  const result = await callTool(ctx, 'jupyter_execute', { code: 'raise RuntimeError("tool-level boom")' })
  assert.notEqual(result.isError, true, 'a cell error is a successful tool call carrying the traceback')
  const text = textOf(result)
  assert.match(text, /^error · /, text)
  assert.match(text, /RuntimeError: tool-level boom/)
})
await check('jupyter_notebook starts empty and adds a cell', async () => {
  const empty = await callTool(ctx, 'jupyter_notebook', { action: 'read' })
  assert.notEqual(empty.isError, true, textOf(empty))
  assert.match(textOf(empty), /no notebook/)
  const added = await callTool(ctx, 'jupyter_notebook', { action: 'add', source: 'print("from the notebook")' })
  assert.notEqual(added.isError, true, textOf(added))
  assert.match(textOf(added), /added cell \d+ \(code\)/)
  const id = /id: ([0-9a-f-]{36})/.exec(textOf(added))?.[1]
  assert.equal(typeof id, 'string', textOf(added))
  const read = await callTool(ctx, 'jupyter_notebook', { action: 'read', count: 100 })
  assert.ok(textOf(read).includes(`· ${id} · agent ---`), textOf(read))
  assert.match(textOf(read), /print\("from the notebook"\)/)
  // The reply names the server the page runs on: with several connections a session can hold, the
  // kernel behind these cell numbers is not obvious unless the tool says so.
  assert.match(textOf(read), /^server: http/m, textOf(read))
})
await check('jupyter_notebook runs, updates and deletes that cell', async () => {
  const added = await callTool(ctx, 'jupyter_notebook', { action: 'add', source: 'print("from the notebook")' })
  const id = /id: ([0-9a-f-]{36})/.exec(textOf(added))?.[1]
  assert.equal(typeof id, 'string', textOf(added))

  const ran = await callTool(ctx, 'jupyter_notebook', { action: 'run', id }, 'notebook-run')
  assert.notEqual(ran.isError, true, textOf(ran))
  assert.match(textOf(ran), /from the notebook/)
  assert.match(textOf(ran), /ok/)

  const updated = await callTool(ctx, 'jupyter_notebook', { action: 'update', id, source: 'print("changed")' }, 'notebook-update')
  assert.match(textOf(updated), /updated cell/)

  const omitted = await callTool(ctx, 'jupyter_notebook', { action: 'update', id, source: null })
  assert.equal(omitted.isError, true)
  assert.match(textOf(omitted), /needs a "source" or a "kind"/)
  const cleared = await callTool(ctx, 'jupyter_notebook', { action: 'update', id, source: '' })
  assert.notEqual(cleared.isError, true, textOf(cleared))
  const read = await callTool(ctx, 'jupyter_notebook', { action: 'read' })
  assert.doesNotMatch(textOf(read), /print\("changed"\)/)

  const deleted = await callTool(ctx, 'jupyter_notebook', { action: 'delete', id }, 'notebook-delete')
  assert.match(textOf(deleted), /deleted cell/)
})
await check('an edit against a revision the model did not see is refused', async () => {
  const added = await callTool(ctx, 'jupyter_notebook', { action: 'add', source: 'x = 1' })
  const id = /id: ([0-9a-f-]{36})/.exec(textOf(added))?.[1]
  const refused = await callTool(ctx, 'jupyter_notebook', { action: 'update', id, source: 'x = 2', ifRevision: 999 })
  assert.equal(refused.isError, true)
  assert.match(textOf(refused), /changed since you read it/)
})
await check('an invalid argument is rejected by the registry before the body runs', async () => {
  const result = await callTool(ctx, 'jupyter_execute', {})
  assert.equal(result.isError, true)
  assert.match(textOf(result), /invalid arguments/)
})
await check('jupyter_kernel lists, then reports the bound kernel', async () => {
  const listed = await callTool(ctx, 'jupyter_kernel', { action: 'list' })
  assert.notEqual(listed.isError, true, textOf(listed))
  assert.match(textOf(listed), /kernel\(s\) running/)
  const started = await callTool(ctx, 'jupyter_kernel', { action: 'start' })
  assert.match(textOf(started), /started|new kernel/)
  const status = await callTool(ctx, 'jupyter_status', {})
  assert.match(textOf(status), /bound to this session: [0-9a-f-]{36}/)
})
await check('jupyter_connect verifies an address given at runtime', async () => {
  // Arguments must be losslessly JSON-serializable, so absent credentials are omitted rather
  // than passed as `undefined`.
  const args = { url: `${URL_UNDER_TEST}${URL_UNDER_TEST.includes('?') ? '&' : '?'}probe=1`, kernelName: 'python3' }
  if (TOKEN !== undefined) args.token = TOKEN
  if (PASSWORD !== undefined) args.password = PASSWORD
  const result = await callTool(ctx, 'jupyter_connect', args)
  assert.notEqual(result.isError, true, textOf(result))
  assert.match(textOf(result), /connected to http/)
  assert.match(textOf(result), /kernelspecs: .*python3/)
})
await check('a second connection is added without dropping the first', async () => {
  if (SECOND_URL === undefined) {
    console.log('      (no second loopback spelling for this host — skipped)')
    return
  }
  const args = { url: SECOND_URL }
  if (TOKEN !== undefined || EMBEDDED_TOKEN !== undefined) args.token = TOKEN ?? EMBEDDED_TOKEN
  if (PASSWORD !== undefined) args.password = PASSWORD
  const connected = await callTool(ctx, 'jupyter_connect', args, 'connect-second')
  assert.notEqual(connected.isError, true, textOf(connected))
  const connectText = textOf(connected)
  assert.match(connectText, /connected servers:/)
  assert.match(connectText, /2 server\(s\) connected/)
  if (TOKEN !== undefined) assert.ok(!connectText.includes(TOKEN), 'the token leaked into tool output')
  if (PASSWORD !== undefined) assert.ok(!connectText.includes(PASSWORD), 'the password leaked into tool output')

  const secondKey = normalizeJupyterUrl(SECOND_URL).baseUrl
  // The new connection is the default now, so a call without `server` runs on it.
  const ran = await callTool(ctx, 'jupyter_execute', { code: 'print("on the second connection")' }, 'exec-second')
  assert.notEqual(ran.isError, true, textOf(ran))
  assert.match(textOf(ran), new RegExp(`server: ${escapeRegExp(secondKey)}`))
  const explicit = await callTool(ctx, 'jupyter_execute', { code: 'print("on the first connection")', server: URL_UNDER_TEST }, 'exec-first')
  assert.notEqual(explicit.isError, true, textOf(explicit))
  assert.match(textOf(explicit), /server: http/)
  const status = await callTool(ctx, 'jupyter_status', {})
  assert.match(textOf(status), /2 server\(s\) connected/)
  // Clean up the kernels this check started; the connections themselves are harmless in a temp home.
  await callTool(ctx, 'jupyter_kernel', { action: 'shutdown', server: secondKey }, 'shutdown-second')
  await callTool(ctx, 'jupyter_kernel', { action: 'shutdown', server: URL_UNDER_TEST }, 'shutdown-first')
})
await check('a bad token surfaces as a readable authentication failure', async () => {
  const bad = new Context()
  bad.plugin(SystemPromptStub)
  bad.plugin(ToolRuntime)
  await tick()
  if (bad.tools.setRoot) {
    bad.plugin(await import('@deepseek-ai/dsh-tool-registry-native'))
    await tick()
  }
  bad.plugin(
    { apply: plugin.apply, name: plugin.name, Config: plugin.Config, inject: plugin.inject },
    { url: URL_UNDER_TEST, token: 'wrong-token' },
  )
  await tick()
  await tick()
  const result = await callTool(bad, 'jupyter_status', {})
  assert.match(textOf(result), /authentication failed/)
  await disposeContext(bad)
})
await check('jupyter_kernel rejects an unknown action', async () => {
  const result = await callTool(ctx, 'jupyter_kernel', { action: 'detonate' })
  assert.equal(result.isError, true)
  assert.match(textOf(result), /invalid arguments|unknown kernel action/)
})

console.log('\ncleanup')
await check('the mounted plugin disposes cleanly', async () => {
  await disposeContext(ctx)
  await tick()
})
rmSync(testHome, { recursive: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { label, error } of failures) console.error(`\n${label}\n${error?.stack ?? error}`)
  process.exit(1)
}
process.exit(0)
