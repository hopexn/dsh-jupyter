/**
 * Opt-in POSIX smoke test of the registered route against a disposable Jupyter.
 * Never attach to an existing shell, print its output, or reuse the user's DSH_HOME.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { JupyterRuntime } from '../lib/runtime.js'
import { registerNotebookRoutes } from '../lib/routes.js'
import { TERMINAL_ROUTE } from '../lib/terminal.js'

const { JUPYTER_TEST_URL: url, JUPYTER_TEST_TOKEN: token, JUPYTER_TEST_PASSWORD: password } = process.env
assert.ok(url, 'Set JUPYTER_TEST_URL to a disposable server')
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'terminal-test-'))
const runtime = new JupyterRuntime({ url, token, password })
const server = runtime.servers()[0].key
const routes = new Map()
let dispose
registerNotebookRoutes({ inject: (_, mount) => mount({
  connection: { fetch: { register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } },
  effect: fn => { dispose = fn() },
}) }, { terminals: runtime.terminals })
const route = routes.get(TERMINAL_ROUTE)
const base = 'http://localhost' + TERMINAL_ROUTE
function post(action, fields = {}, signal) {
  return route.fetch(new Request(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, server, ...fields }), signal,
  }))
}
async function command(action, fields) {
  const response = await post(action, fields)
  assert.equal(response.status, 200, action)
  return response.json()
}

let name
async function exchange(input, expected, terminate = false) {
  const timeout = AbortSignal.timeout(20000)
  const response = await post('attach', { name }, timeout)
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let id
  let output = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      assert.ok(!done, 'stream ended before shell replied')
      const [kind, payload] = JSON.parse(value.slice(6))
      if (kind === 'ready') {
        id = payload
        assert.equal((await post('input', { id, server: '', data: 'x' })).status, 404)
        assert.equal((await post('resize', { id, rows: -1, cols: 92 })).status, 400)
        await command('resize', { id, rows: 28, cols: 92 })
        await command('input', { id, data: input + '\r' })
      } else if (kind === 'output') {
        output = (output + payload).slice(-8192)
        if (output.includes(expected)) return id
      }
    }
  } finally {
    if (terminate && id) await command('terminate', { id })
    await reader.cancel()
  }
}

try {
  assert.equal(route.requestBody, 'buffered')
  assert.equal((await route.fetch(new Request(base + '?file=../package.json'))).status, 404)
  for (const file of ['terminal-ui.mjs', 'vendor/xterm.mjs', 'vendor/addon-fit.mjs', 'vendor/xterm.css']) {
    assert.equal((await route.fetch(new Request(base + '?file=' + file))).status, 200)
  }
  assert.equal((await post('attach', { name: '../' })).status, 409)
  name = (await command('create')).name
  assert.ok((await command('list')).names.includes(name))
  const nonce = randomBytes(8).toString('hex')
  // Neither the echoed command nor replayed output can satisfy the next check.
  const stale = await exchange(`DSH_PROBE=${nonce}; echo first-$DSH_PROBE`, 'first-' + nonce)
  assert.equal((await post('terminate', { id: stale })).status, 409)
  await exchange('echo second-$DSH_PROBE', 'second-' + nonce, true)
  assert.ok(!(await command('list')).names.includes(name))
  name = undefined
  const agent = (action, args = {}) => runtime.terminals.agent('a', { server, action, ...args })
  await assert.rejects(agent('exec', { command: ' ' }), /non-empty/)
  await assert.rejects(agent('list', { server: 'missing' }), /connected server/)
  const first = await agent('exec', { command: "export DSH_TEST='two words'; echo ok; false" })
  name = first.name
  assert.equal(first.exitCode, 1)
  assert.equal(first.output, 'ok\n')
  assert.ok((await agent('list')).owned.includes(name))
  await assert.rejects(runtime.terminals.agent('b', { server, action: 'close', name }), /owned/)
  await exchange('echo panel-$DSH_TEST', 'panel-two words')
  const pending = await agent('exec', { name, command: 'sleep 1; echo "$DSH_TEST"', waitMs: 0 })
  assert.equal(pending.state, 'running')
  await assert.rejects(agent('exec', { name, command: 'echo duplicate' }), /busy/)
  const done = await agent('read', { name, waitMs: 5000 })
  assert.equal(done.output, 'two words\n')
  assert.equal(done.exitCode, 0)
  const large = await agent('exec', { name, command: "printf '%40000s' x" })
  assert.equal(large.truncated, true)
  assert.equal(large.output.length, 32000)
  await agent('exec', { name, command: 'echo starting; sleep 30', waitMs: 300 })
  assert.equal((await agent('interrupt', { name })).state, 'interrupt_sent')
  await agent('close', { name })
  assert.ok(!(await agent('list')).names.includes(name))
  name = undefined
  console.log('Agent shell execution, sharing, isolation, read, truncation and interrupt passed')
  console.log('Terminal route, assets, resize, input, reconnect and deletion passed')
} finally {
  dispose()
  if (name) await runtime.client(server).json('/api/terminals/' + name, { method: 'DELETE', allowStatus: [404] })
  runtime.dispose()
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
}
