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
  console.log('Terminal route, assets, resize, input, reconnect and deletion passed')
} finally {
  dispose()
  if (name) await runtime.client(server).json('/api/terminals/' + name, { method: 'DELETE', allowStatus: [404] })
  runtime.dispose()
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
}
