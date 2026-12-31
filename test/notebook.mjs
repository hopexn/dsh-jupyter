/**
 * Tests for the right-side panel's data plane: the notebook model and its HTTP route.
 *
 * Both halves are exercised without a browser — the route is registered against a fake Connection
 * service and driven with real `Request`/`Response` objects, so the contract the client bundle
 * depends on is covered even when no page is open.
 *
 *   node test/notebook.mjs
 */

import assert from 'node:assert/strict'
import { symlinkSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { JupyterTasks } from '../lib/tasks.js'
import { RemoteProjects } from '../lib/projects.js'
import { NotebookActivity } from '../lib/activity.js'
import { Notebooks, OutputRenderer, renderableOutputs } from '../lib/notebook.js'
import { TASK_ROUTE, ASSET_ROUTE, DOWNLOAD_ROUTE, NOTEBOOK_ROUTE, STREAM_ROUTE, registerNotebookRoutes } from '../lib/routes.js'
import { AssetStore } from '../lib/assets.js'
import { variableQuery, readVariables } from '../lib/variables.js'
import { tableQuery, readTable } from '../lib/table.js'
import { profileQuery, readProfile } from '../lib/profile.js'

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

const directory = mkdtempSync(path.join(tmpdir(), 'dsh-notebook-test-'))
const SESSION = 'session-under-test'

/** Deterministic stand-in for the kernel, recording what it was asked to run and where. */
function fakeRuntime() {
  const calls = []
  /** `{sessionId, code, server}` per execution: which page ran on which connection. */
  const runs = []
  /** `{sessionId, server}` per kernel-status read: the header must describe the page's kernel. */
  const kernelQueries = []
  const kernel = { id: 'kernel-1', name: 'python3', state: 'idle' }
  let next = 1
  const reply = (code, options = {}) => {
    if (code.includes('raise')) {
      return {
        status: 'error',
        executionCount: next++,
        durationMs: 12,
        outputs: [{ kind: 'error', ename: 'ValueError', evalue: 'boom', traceback: ['Traceback', 'ValueError: boom'] }],
      }
    }
    if (code.includes('image')) {
      return {
        status: 'ok',
        executionCount: next++,
        durationMs: 20,
        outputs: [{ kind: 'result', data: { 'text/plain': '<Figure>', 'image/png': 'aGVsbG8=' } }],
      }
    }
    if (code.includes('frame')) {
      return {
        status: 'ok',
        executionCount: next++,
        durationMs: 9,
        outputs: [{
          kind: 'result',
          data: {
            'text/plain': '   a  b\n0  1  2',
            'text/html': '<table class="dataframe"><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
          },
        }],
      }
    }
    if (code.includes('richmarkdown')) {
      return {
        status: 'ok',
        executionCount: next++,
        durationMs: 9,
        outputs: [{ kind: 'result', data: { 'text/plain': '# Title', 'text/markdown': '# Title' } }],
      }
    }
    if (code.includes('slow')) {
      return { status: 'timeout', message: 'no result within 2000ms; the kernel was interrupted', executionCount: null, durationMs: 2000, outputs: [{ kind: 'stream', name: 'stdout', text: 'partial\n' }] }
    }
    if (code.includes('streamy')) {
      // Two chunks in the same channel: the panel must see them grow, not appear all at once.
      options.onOutput?.({ kind: 'stream', name: 'stdout', text: 'first\n' })
      options.onOutput?.({ kind: 'stream', name: 'stdout', text: 'second\n' })
      return {
        status: 'ok',
        executionCount: next++,
        durationMs: 30,
        outputs: [{ kind: 'stream', name: 'stdout', text: 'first\nsecond\n' }],
      }
    }
    return {
      status: 'ok',
      executionCount: next++,
      durationMs: 5,
      outputs: [
        { kind: 'stream', name: 'stdout', text: `ran ${code}\n` },
        { kind: 'stream', name: 'stderr', text: 'warning\n' },
        { kind: 'result', data: { 'text/plain': '42' } },
      ],
    }
  }
  return {
    calls,
    runs,
    kernelQueries,
    runtime: {
      execute: async (sessionId, code, options) => {
        calls.push(code)
        runs.push({ sessionId, code, server: options?.server })
        return reply(code, options)
      },
      kernelInfo: async (sessionId, options) => {
        kernelQueries.push({ sessionId, server: options?.server })
        return kernel
      },
    },
  }
}

const fake = fakeRuntime()
const notebooks = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
notebooks.setKernelAction(async (action) => `kernel ${action} done`)

console.log('notebook model')

await check('DSH environment directories are live, required for local files and independent of project identity', async () => {
  const root = mkdtempSync(path.join(directory, 'environment-'))
  const workspaces = () => [{ id: 'project', path: root, defaultEnvironmentId: 'env', sessionIds: ['a', 'b'] }]
  let current = mkdtempSync(path.join(root, 'data-'))
  const model = new Notebooks({
    directory: root, workspaces,
    environmentDirectory(id) { assert.equal(id, 'env'); return current },
  })
  try {
    const key = model.projectKey('a')
    const file = 'reports/analysis.ipynb'
    await model.command('a', { action: 'newNotebook', path: file })
    assert.equal(JSON.parse(readFileSync(path.join(current, file), 'utf8')).nbformat, 4)
    assert.deepEqual(model.folders('b', ''), { root: current, folders: ['reports'] })
    current = mkdtempSync(path.join(root, 'other-'))
    assert.deepEqual(model.folders('a', ''), { root: current, folders: [] })
    for (current of [undefined, '', 'relative']) {
      assert.equal(model.projectKey('b'), key)
      assert.throws(() => model.folders('a', ''), /Workspace directory is unavailable/)
      await assert.rejects(model.command('a', { action: 'newNotebook', path: 'blocked.ipynb' }), /Workspace directory is unavailable/)
      assert.equal(model.snapshot('b').notebook, 'analysis')
    }
  } finally { model.dispose() }
})

await check('project documents survive restart, share changes and keep kernel and activity ownership', async () => {
  const root = mkdtempSync(path.join(directory, 'workspace-'))
  const workspaces = () => [{ id: 'alpha', path: root, sessionIds: ['a', 'b'] },
    { id: 'beta', path: root, sessionIds: ['c'] }]
  const runtime = fakeRuntime()
  const activity = new NotebookActivity()
  const options = { directory: path.join(root, '.mirrors'), workspaces, activity, ...runtime.runtime }
  const model = new Notebooks(options)
  const seen = []
  const release = model.subscribe('b', event => seen.push(event))
  const create = file => model.command('a', { action: 'newNotebook', path: file })
  const file = 'reports/分析.ipynb'
  try {
    const old = await model.view('b')
    const view = await create(file)
    assert.equal(view.path, file)
    assert.ok(seen.some(e => e.type === 'notebook'))
    assert.equal(model.snapshot('b').notebook, '分析')
    assert.equal(model.snapshot('c').notebook, 'main')
    assert.equal(activity.pending('b'), 0)
    assert.equal(activity.pending('a'), 1)
    const id = view.cells[0].id
    await assert.rejects(model.command('b', { action: 'addCell', expectedPage: old.notebookId }), /changed/)
    await model.command('b', { action: 'updateCell', id, source: 'print(42)' })
    assert.equal(model.focusedCell('a', id).source, 'print(42)')
    for (const action of ['updateCell', 'runCell']) {
      await assert.rejects(model.command('a', { action, id, source: 'stale', base: '' }), /changed/)
    }
    await model.runCellNow('b', id)
    assert.equal(runtime.runs.at(-1).sessionId, 'b')
    const saved = JSON.parse(readFileSync(path.join(root, file), 'utf8'))
    assert.equal(saved.nbformat, 4)
    assert.ok(saved.cells[0].outputs.length)
    assert.equal(saved.cells[0].source.join(''), 'print(42)')
    assert.deepEqual(model.folders('b', '').folders, ['reports'])
    symlinkSync(directory, path.join(root, 'outside'))
    for (const invalid of [undefined, '', '/tmp/a.ipynb', 'a.txt', '../a.ipynb', 'outside/a.ipynb', file]) {
      await assert.rejects(create(invalid))
    }
    assert.equal(model.snapshot('a').notebook, '分析')
  } finally { release(); model.dispose() }
  const restored = new Notebooks(options)
  try {
    const page = restored.snapshot('b')
    assert.equal(page.path, file)
    assert.equal(page.cells[0].source, 'print(42)')
    writeFileSync(path.join(root, file), 'external')
    const conflict = await restored.command('b', { action: 'addCell', source: 'change' })
    assert.match(conflict.localError, /changed/)
    assert.equal(readFileSync(path.join(root, file), 'utf8'), 'external')
    await restored.command('a', { action: 'deleteNotebook', notebook: '分析', notebookId: conflict.notebookId, confirm: true })
    assert.equal(readFileSync(path.join(root, file), 'utf8'), 'external')
  } finally { restored.dispose() }
})

await check('project imports old conversation mirrors once, including duplicate names', async () => {
  const root = mkdtempSync(path.join(directory, 'legacy-'))
  for (const id of ['first', 'second']) {
    writeFileSync(path.join(root, id + '.json'), JSON.stringify({ cells: [{ source: id, kind: 'code' }] }))
  }
  const options = { directory: root, workspaces: () => [{ id: 'test', path: root, sessionIds: ['new', 'first', 'second'] }] }
  const model = new Notebooks(options)
  try {
    assert.deepEqual((await model.view('new')).notebooks, ['main', 'main 2'])
    const other = await model.command('new', { action: 'switchNotebook', notebook: 'main 2' })
    assert.equal(other.cells[0].source, 'second')
    assert.notEqual(other.notebookId, 'main')
    await model.command('first', { action: 'reset' })
  } finally { model.dispose() }
  const next = new Notebooks(options)
  try {
    assert.deepEqual((await next.view('second')).notebooks, ['main'])
    assert.equal(next.snapshot('first').cells[0].source, '')
    assert.match(readFileSync(path.join(root, 'second.json'), 'utf8'), /second/)
  } finally { next.dispose() }
})

await check('a fresh session starts with one empty cell and no kernel requirement', async () => {
  const view = await notebooks.view(SESSION)
  assert.equal(view.cells.length, 1)
  assert.equal(view.cells[0].source, '')
  assert.equal(view.cells[0].status, 'idle')
  assert.deepEqual(view.cells[0].outputs, [])
  assert.equal(view.kernel.name, 'python3')
})

await check('addCell appends, and afterId inserts', async () => {
  const first = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: first.id, source: 'a = 1' })
  const inserted = await notebooks.command(SESSION, { action: 'addCell', afterId: first.id })
  assert.equal(inserted.cells.length, 2)
  assert.equal(inserted.cells[0].id, first.id)
  assert.equal(inserted.cells[1].source, '')
  const appended = await notebooks.command(SESSION, { action: 'addCell' })
  assert.equal(appended.cells.length, 3)
})

await check('updateCell replaces the source', async () => {
  const cells = (await notebooks.view(SESSION)).cells
  const view = await notebooks.command(SESSION, { action: 'updateCell', id: cells[1].id, source: 'b = 2' })
  assert.equal(view.cells[1].source, 'b = 2')
})

await check('a model rewrite keeps what it replaced; a user edit clears it', async () => {
  const session = 'diff-session'
  const first = (await notebooks.view(session)).cells[0]
  await notebooks.command(session, { action: 'updateCell', id: first.id, source: 'x = 1\ny = 2' })
  const rewritten = await notebooks.command(session, {
    action: 'updateCell',
    id: first.id,
    source: 'x = 1\ny = 3',
    origin: 'agent',
  }, {}, { note: false })
  assert.equal(rewritten.cells[0].source, 'x = 1\ny = 3')
  assert.equal(rewritten.cells[0].previousSource, 'x = 1\ny = 2', 'the replaced text is kept for the diff')
  // A second rewrite keeps the first baseline: the diff is everything that changed since the user
  // last touched the cell, not just the last hop.
  const again = await notebooks.command(session, {
    action: 'updateCell',
    id: first.id,
    source: 'x = 1\ny = 4',
    origin: 'agent',
  }, {}, { note: false })
  assert.equal(again.cells[0].previousSource, 'x = 1\ny = 2')
  // The model-facing snapshot is a summary, not the panel state: the extra field would be noise.
  assert.equal(notebooks.snapshot(session).cells[0].previousSource, undefined)

  const edited = await notebooks.command(session, { action: 'updateCell', id: first.id, source: 'x = 9' })
  assert.equal(edited.cells[0].previousSource, null, 'typing over it accepts it')
})

await check('dismissDiff keeps the model version, revertCell puts the old one back', async () => {
  const session = 'diff-revert'
  const first = (await notebooks.view(session)).cells[0]
  await notebooks.command(session, { action: 'updateCell', id: first.id, source: 'print(1)' })
  await notebooks.command(session, { action: 'updateCell', id: first.id, source: 'print(2)', origin: 'agent' }, {}, { note: false })

  const accepted = await notebooks.command(session, { action: 'dismissDiff', id: first.id })
  assert.equal(accepted.cells[0].source, 'print(2)')
  assert.equal(accepted.cells[0].previousSource, null)
  await assert.rejects(() => notebooks.command(session, { action: 'revertCell', id: first.id }), /no earlier version/)

  await notebooks.command(session, { action: 'updateCell', id: first.id, source: 'print(3)', origin: 'agent' }, {}, { note: false })
  const reverted = await notebooks.command(session, { action: 'revertCell', id: first.id })
  assert.equal(reverted.cells[0].source, 'print(2)', 'undo is one command, not a second edit')
  assert.equal(reverted.cells[0].previousSource, null)
})

await check('moveCell reorders and refuses to fall off either end', async () => {
  const cells = (await notebooks.view(SESSION)).cells
  const moved = await notebooks.command(SESSION, { action: 'moveCell', id: cells[2].id, delta: -1 })
  assert.deepEqual(moved.cells.map((cell) => cell.id), [cells[0].id, cells[2].id, cells[1].id])
  const clamped = await notebooks.command(SESSION, { action: 'moveCell', id: cells[0].id, delta: -1 })
  assert.deepEqual(clamped.cells.map((cell) => cell.id), [cells[0].id, cells[2].id, cells[1].id])
})

await check('deleteCell removes it, and never leaves the notebook empty', async () => {
  const cells = (await notebooks.view(SESSION)).cells
  const view = await notebooks.command(SESSION, { action: 'deleteCell', id: cells[0].id })
  assert.equal(view.cells.length, 2)
  await notebooks.command(SESSION, { action: 'deleteCell', id: view.cells[0].id })
  const last = await notebooks.command(SESSION, { action: 'deleteCell', id: (await notebooks.view(SESSION)).cells[0].id })
  assert.equal(last.cells.length, 1, 'the notebook must always keep one cell')
})

await check('runCell sends the code to the kernel and stores its outputs', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'print(1)' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  const ran = view.cells[0]
  assert.equal(ran.status, 'ok')
  assert.equal(ran.executionCount, 1)
  assert.equal(ran.durationMs, 5)
  assert.deepEqual(ran.outputs, [
    { type: 'stream', name: 'stdout', text: 'ran print(1)\n' },
    { type: 'stream', name: 'stderr', text: 'warning\n' },
    { type: 'text', text: '42' },
  ])
  assert.deepEqual(fake.calls, ['print(1)'])
})

await check('a cell traceback becomes a renderable error output', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'raise ValueError("boom")' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  assert.equal(view.cells[0].status, 'error')
  assert.equal(view.cells[0].outputs[0].type, 'error')
  assert.match(view.cells[0].outputs[0].text, /ValueError: boom/)
})

await check('an image result is delivered as a data URL beside its text', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'show image' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  const types = view.cells[0].outputs.map((output) => output.type)
  assert.deepEqual(types, ['text', 'image'])
  assert.equal(view.cells[0].outputs[1].dataUrl, 'data:image/png;base64,aGVsbG8=')
})

await check('a DataFrame result renders as HTML instead of its plain-text repr', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'frame' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  assert.deepEqual(view.cells[0].outputs.map((output) => output.type), ['html'])
  assert.match(view.cells[0].outputs[0].text, /<table class="dataframe">/)
  assert.equal(view.cells[0].outputs[0].text.includes('   a  b'), false, 'the plain repr must not be shown beside the table')
})

await check('a text/markdown result renders as markdown', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'richmarkdown' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  assert.deepEqual(view.cells[0].outputs, [{ type: 'markdown', text: '# Title' }])
})

await check('markup past the HTML cap falls back to the text it came with', () => {
  const huge = `<table>${'<tr><td>x</td></tr>'.repeat(20_000)}</table>`
  const outputs = renderableOutputs([{ kind: 'result', data: { 'text/plain': 'too big', 'text/html': huge } }])
  assert.equal(outputs.length, 2, JSON.stringify(outputs.map((output) => output.type)))
  assert.equal(outputs[0].type, 'text')
  assert.match(outputs[0].text, /text\/html output omitted/)
  assert.equal(outputs[1].text, 'too big')
})

await check('a markdown cell renders without waking the kernel', async () => {
  const notebook = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const cell = (await notebook.view(SESSION)).cells[0]
  await notebook.command(SESSION, { action: 'updateCell', id: cell.id, kind: 'markdown' })
  const before = fake.calls.length
  await notebook.command(SESSION, { action: 'runCell', id: cell.id, source: '# Title' })
  await notebook.idle(SESSION)
  const view = await notebook.view(SESSION)
  assert.equal(view.cells[0].kind, 'markdown')
  assert.equal(view.cells[0].status, 'ok')
  assert.deepEqual(view.cells[0].outputs, [])
  assert.equal(fake.calls.length, before, 'markdown must never reach the kernel')
  notebook.dispose()
})

await check('a timeout keeps the partial output and explains itself', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'slow cell' })
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id })
  await notebooks.idle(SESSION)
  const view = await notebooks.view(SESSION)
  assert.equal(view.cells[0].status, 'timeout')
  const texts = view.cells[0].outputs.map((output) => output.text)
  assert.ok(texts.includes('partial\n'), JSON.stringify(view.cells[0].outputs))
  assert.ok(texts.some((text) => /interrupted/.test(text)))
})

await check('an execution failure is reported on the cell instead of thrown', async () => {
  const failing = new Notebooks({
    directory,
    execute: async () => { throw new Error('cannot reach the kernel') },
    kernelInfo: async () => undefined,
  })
  const cell = (await failing.view(SESSION)).cells[0]
  await failing.command(SESSION, { action: 'runCell', id: cell.id })
  await failing.idle(SESSION)
  const view = await failing.view(SESSION)
  assert.equal(view.cells[0].status, 'error')
  assert.equal(view.cells[0].error, 'cannot reach the kernel')
  failing.dispose()
})

await check('runCell answers before the kernel is done, and the run outlives the request', async () => {
  let release
  const pending = new Notebooks({
    directory,
    execute: () => new Promise((resolve) => { release = resolve }),
    kernelInfo: async () => undefined,
  })
  const cell = (await pending.view('session-async')).cells[0]
  // The old shape awaited the execution here, which is exactly why a 60-second cell left the panel
  // blank for 60 seconds and why a page reload (an aborted POST) killed it.
  const view = await pending.command('session-async', { action: 'runCell', id: cell.id, source: 'sleep(60)' })
  assert.equal(view.cells[0].status, 'running', 'the command must not wait for the execution')
  assert.equal(pending.isRunning('session-async'), true)
  release({ status: 'ok', executionCount: 7, durationMs: 60_000, outputs: [{ kind: 'stream', name: 'stdout', text: 'done\n' }] })
  await pending.idle('session-async')
  const after = await pending.view('session-async')
  assert.equal(after.cells[0].status, 'ok')
  assert.equal(after.cells[0].executionCount, 7)
  assert.deepEqual(after.cells[0].outputs, [{ type: 'stream', name: 'stdout', text: 'done\n' }])
  pending.dispose()
})

await check('output streams to subscribers as it is produced, ending with the whole cell', async () => {
  const events = []
  const off = notebooks.subscribe(SESSION, (event) => events.push(event))
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id, source: 'streamy' })
  await notebooks.idle(SESSION)
  off()
  const kinds = events.map((event) => event.type)
  assert.equal(kinds[0], 'cell', 'the start of a run is announced first')
  const texts = events.filter((event) => event.type === 'text')
  assert.deepEqual(texts.map((event) => event.text), ['first\n', 'second\n'])
  assert.deepEqual(texts.map((event) => event.index), [0, 0], 'both chunks belong to one output')
  const last = events[events.length - 1]
  assert.equal(last.type, 'cell')
  assert.equal(last.cell.status, 'ok')
  assert.deepEqual(last.cell.outputs, [{ type: 'stream', name: 'stdout', text: 'first\nsecond\n' }])
})

await check('unsubscribing stops the events', async () => {
  const seen = []
  notebooks.subscribe(SESSION, (event) => seen.push(event))()
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id, source: 'print(2)' })
  await notebooks.idle(SESSION)
  assert.deepEqual(seen, [])
})

await check('an image is stored once by content and referenced by URL', async () => {
  const assets = new AssetStore({ directory: path.join(directory, 'assets'), maxCachedBytes: 4 })
  const stored = new Notebooks({
    directory,
    execute: fake.runtime.execute,
    asset: (mime, base64) => assets.put(mime, base64),
  })
  const first = async () => {
    const cell = (await stored.view('session-image')).cells[0]
    await stored.command('session-image', { action: 'runCell', id: cell.id, source: 'show image' })
    await stored.idle('session-image')
    return (await stored.view('session-image')).cells[0]
  }
  const cell = await first()
  const image = cell.outputs.find((output) => output.type === 'image')
  assert.ok(image !== undefined, JSON.stringify(cell.outputs))
  assert.equal(image.dataUrl, undefined, 'the bytes must not travel inside the notebook document')
  assert.match(image.url, /^api\/jupyterlab\/asset\?name=[0-9a-f]{20}\.png$/)
  const name = image.url.split('name=')[1]
  assert.equal(assets.get(name)?.data.toString(), 'hello')
  // Running it again stores nothing new: the name is the hash of the bytes.
  await first()
  assert.equal(assets.size, 1)
  // The store refuses anything that is not one of its own names.
  assert.equal(assets.get('../../etc/passwd'), undefined)
  assert.equal(assets.get('nope.png'), undefined)
  stored.dispose()
})

await check('the asset directory is bounded on a schedule, not once per process', () => {
  const assets = new AssetStore({
    directory: path.join(directory, 'assets-prune'),
    maxDiskBytes: 5,
    // Zero makes every write measure the directory, which is the point under test: the old code
    // set a "pruned" flag on the very first call and never looked again.
    pruneIntervalMs: 0,
  })
  for (const payload of ['aaaa', 'bbbb', 'cccc']) assets.put('image/png', Buffer.from(payload).toString('base64'))
  const files = readdirSync(path.join(directory, 'assets-prune')).filter((name) => name.endsWith('.png'))
  assert.equal(files.length, 2, `expected the oldest file to be pruned, found ${files.join(', ')}`)
})

await check('clearOutput and clearAllOutputs empty the outputs', async () => {
  const before = await notebooks.view(SESSION)
  assert.ok(before.cells[0].outputs.length > 0)
  const one = await notebooks.command(SESSION, { action: 'clearOutput', id: before.cells[0].id })
  assert.deepEqual(one.cells[0].outputs, [])
  assert.equal(one.cells[0].status, 'idle')
})

await check('kernel commands are delegated and their message returned', async () => {
  const view = await notebooks.command(SESSION, { action: 'restartKernel' })
  assert.equal(view.message, 'kernel restartKernel done')
})

await check('an unknown action is rejected', async () => {
  await assert.rejects(() => notebooks.command(SESSION, { action: 'explode' }), /unknown notebook action/)
})

await check('a cell id from another notebook is rejected', async () => {
  await assert.rejects(() => notebooks.command(SESSION, { action: 'updateCell', id: 'nope', source: 'x' }), /not in this notebook/)
})

await check('edits are mirrored to disk and restored by a fresh model', async () => {
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'updateCell', id: cell.id, source: 'persisted = True' })
  const restored = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const view = await restored.view(SESSION)
  assert.equal(view.cells[0].source, 'persisted = True')
  restored.dispose()
})

await check('the mirror never carries a stale running status', async () => {
  const file = path.join(directory, `${SESSION}.json`)
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  // The mirror holds every notebook plus the active name, so the cells under test are on the page
  // that was open, not at the top level.
  const cells = raw.notebooks[raw.active].cells
  assert.ok(cells.length > 0, 'expected the active notebook to hold cells')
  for (const cell of cells) assert.equal(cell.status, 'idle')
})

console.log('\noutput rendering')
await check('oversized text is truncated rather than sent whole', () => {
  const rendered = renderableOutputs([{ kind: 'stream', name: 'stdout', text: 'x'.repeat(500_000) }])
  assert.equal(rendered.length, 1)
  assert.ok(rendered[0].text.length < 500_000)
  assert.match(rendered[0].text, /truncated/)
})
await check('an oversized image is summarized instead of embedded', () => {
  const big = 'a'.repeat(3 * 1024 * 1024)
  const rendered = renderableOutputs([{ kind: 'result', data: { 'image/png': big } }])
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /omitted/)
})

console.log('\nagent runs and inspection')

await check('a run the agent performs becomes a cell, streamed like the user\'s own', async () => {
  const SESSION = 'agent-run-session'
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const events = []
  isolated.subscribe(SESSION, (event) => events.push(event))
  const recorder = isolated.beginAgentRun(SESSION, 'streamy')
  assert.equal(events[0].type, 'insert')
  assert.equal(events[0].cell.origin, 'agent')
  assert.equal(events[0].cell.status, 'running')
  const execution = await fake.runtime.execute(SESSION, 'streamy', { onOutput: recorder.onOutput })
  recorder.finish(execution)
  assert.ok(events.some((event) => event.type === 'text'), 'output has to stream, not only land at the end')
  assert.equal(events.at(-1).type, 'cell')
  const cell = (await isolated.view(SESSION)).cells.at(-1)
  assert.equal(cell.origin, 'agent')
  assert.equal(cell.status, 'ok')
  assert.equal(cell.outputs[0].text, 'first\nsecond\n')
})

await check('a host-side failure of an agent run is shown on its cell', async () => {
  const SESSION = 'agent-fail-session'
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const recorder = isolated.beginAgentRun(SESSION, 'boom')
  recorder.fail(new Error('socket closed'))
  const cell = (await isolated.view(SESSION)).cells.at(-1)
  assert.equal(cell.status, 'error')
  assert.equal(cell.error, 'socket closed')
})

await check('runCellNow waits and returns what the cell printed', async () => {
  const SESSION = 'run-now-session'
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const cell = (await isolated.view(SESSION)).cells[0]
  await isolated.command(SESSION, { action: 'updateCell', id: cell.id, source: 'print(7)' })
  const outcome = await isolated.runCellNow(SESSION, cell.id)
  assert.equal(outcome.status, 'ok')
  assert.match(outcome.output, /ran print\(7\)/)
  assert.equal(isolated.isRunning(SESSION), false)
  assert.equal(typeof outcome.executionCount, 'number')
})

await check('a tool-driven run produces no "the user ran" note', async () => {
  const SESSION = 'tool-run-session'
  const notes = []
  const isolated = new Notebooks({
    directory,
    execute: fake.runtime.execute,
    kernelInfo: fake.runtime.kernelInfo,
    activity: { record: (_sessionId, event) => notes.push(event), pending: () => notes.length, list: () => [] },
  })
  const cell = (await isolated.view(SESSION)).cells[0]
  await isolated.command(SESSION, { action: 'updateCell', id: cell.id, source: 'print(1)' })
  const before = notes.length
  await isolated.runCellNow(SESSION, cell.id)
  assert.equal(notes.length, before, 'the model already has the output; a user note would be a lie')
})

await check('the snapshot is bounded and carries the revision needed for a safe edit', async () => {
  const SESSION = 'snapshot-session'
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const cell = (await isolated.view(SESSION)).cells[0]
  await isolated.command(SESSION, { action: 'updateCell', id: cell.id, source: `x = 1\n${'y'.repeat(5000)}` })
  const snapshot = isolated.snapshot(SESSION, { maxSource: 100, maxOutput: 100 })
  assert.equal(snapshot.cells[0].sourceTruncated, true)
  assert.match(snapshot.cells[0].source, /characters omitted/)
  assert.equal(typeof snapshot.cells[0].rev, 'number')
  assert.equal(snapshot.cells[0].index, 1)
})

await check('reading a session that never opened a panel creates nothing', () => {
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const snapshot = isolated.snapshot('never-opened')
  assert.deepEqual(snapshot.cells, [])
  assert.equal(isolated.size, 0)
})

await check('the outline names the cell, its kind and its last execution', async () => {
  const SESSION = 'outline-session'
  const isolated = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  const cell = (await isolated.view(SESSION)).cells[0]
  await isolated.command(SESSION, { action: 'updateCell', id: cell.id, source: 'import pandas as pd\nx = 1' })
  await isolated.command(SESSION, { action: 'runCell', id: cell.id })
  await isolated.idle(SESSION)
  const outline = isolated.outline(SESSION)
  assert.match(outline, /revision \d+/)
  assert.match(outline, /1\. \[code\] Out\[\d+\].*import pandas as pd/)
})

console.log('\npanel activity')

// A recorder instead of the real buffer: this file is about what the model reports, not about how
// a note is worded (that is `test/activity.mjs`).
const events = []
const watched = new Notebooks({
  directory,
  execute: fake.runtime.execute,
  kernelInfo: fake.runtime.kernelInfo,
  activity: {
    record: (sessionId, event) => events.push({ sessionId, event }),
    pending: (sessionId) => events.filter((entry) => entry.sessionId === sessionId).length,
    list: (sessionId) => events
      .filter((entry) => entry.sessionId === sessionId)
      .map((entry, index) => ({ key: `note-${index}`, summary: entry.event.type })),
    forget: (sessionId) => {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        if (events[index].sessionId === sessionId) events.splice(index, 1)
      }
    },
  },
})
const WATCHED = 'watched-session'
const lastEvent = () => events[events.length - 1]

await check('editing a cell reports the cell, its position, and both versions', async () => {
  const first = (await watched.view(WATCHED)).cells[0]
  await watched.command(WATCHED, { action: 'updateCell', id: first.id, source: 'a = 1' })
  const entry = lastEvent()
  assert.equal(entry.sessionId, WATCHED)
  assert.equal(entry.event.type, 'edit')
  assert.equal(entry.event.index, 0)
  assert.equal(entry.event.id, first.id)
  assert.deepEqual(entry.event.before, { kind: 'code', source: '' })
  assert.equal(entry.event.source, 'a = 1')
})

await check('a run reports its start and then its outcome', async () => {
  const cell = (await watched.view(WATCHED)).cells[0]
  const before = events.length
  await watched.command(WATCHED, { action: 'runCell', id: cell.id, source: 'print(2)' })
  assert.equal(events[before].event.type, 'run-start')
  assert.match(events[before].event.source, /print\(2\)/)
  await watched.idle(WATCHED)
  const end = lastEvent()
  assert.equal(end.event.type, 'run-end')
  assert.equal(end.event.execution.status, 'ok')
  assert.equal(end.event.index, 0)
  assert.match(end.event.source, /print\(2\)/, 'the note quotes what actually ran')
})

await check('structural actions are reported in order', async () => {
  const start = events.length
  const added = await watched.command(WATCHED, { action: 'addCell' })
  const addedCell = added.cells[added.cells.length - 1]
  await watched.command(WATCHED, { action: 'clearOutput', id: addedCell.id })
  await watched.command(WATCHED, { action: 'clearAllOutputs' })
  await watched.command(WATCHED, { action: 'deleteCell', id: addedCell.id })
  await watched.command(WATCHED, { action: 'reset' })
  assert.deepEqual(
    events.slice(start).map((entry) => entry.event.type),
    ['add', 'clear', 'clear-all', 'delete', 'reset'],
  )
  assert.ok(lastEvent().event.count >= 1, 'a reset reports how much it discarded')
})

await check('reordering is not worth a note', async () => {
  await watched.command(WATCHED, { action: 'addCell' })
  const cells = (await watched.view(WATCHED)).cells
  const before = events.length
  await watched.command(WATCHED, { action: 'moveCell', id: cells[0].id, delta: 1 })
  assert.equal(events.length, before)
})

await check('the view counts what is waiting for the model, and names it', async () => {
  const view = await watched.view(WATCHED)
  assert.ok(view.pendingNotes > 0)
  assert.equal(watched.pendingNotes(WATCHED), view.pendingNotes)
  assert.equal(view.notes.length, view.pendingNotes)
  assert.equal(typeof view.notes[0].summary, 'string')
})

await check('a notebook with no buffer says nothing about notes', async () => {
  const view = await notebooks.view(SESSION)
  assert.equal('pendingNotes' in view, false)
  assert.equal(notebooks.pendingNotes(SESSION), 0)
})

await check('discarding notes empties the queue without touching the notebook', async () => {
  const before = await watched.view(WATCHED)
  assert.ok(before.pendingNotes > 0)
  const after = await watched.command(WATCHED, { action: 'discardNotes' })
  assert.equal(after.revision, before.revision, 'a discard changes no cell')
  assert.equal('pendingNotes' in after, false)
  assert.equal(watched.pendingNotes(WATCHED), 0)
})

console.log('\nrun all')

// Its own instance and a gated kernel: a sequence is about ordering and about stopping, and both
// are only observable while something is still running.
const sequence = []
let gateOpen = () => {}
let gate = Promise.resolve()
const sequenced = new Notebooks({
  directory,
  execute: async (sessionId, code) => {
    sequence.push(code)
    await gate
    return { status: 'ok', executionCount: sequence.length, durationMs: 1, outputs: [{ kind: 'stream', name: 'stdout', text: `${code}\n` }] }
  },
  kernelInfo: fake.runtime.kernelInfo,
})
const RUNALL = 'run-all-session'
/** Resolve when the sequence announces that it stopped. */
function whenSettled(instance, sessionId) {
  return new Promise((resolve) => {
    const unsubscribe = instance.subscribe(sessionId, (event) => {
      if (event.type === 'runall' && event.running === false) {
        unsubscribe()
        resolve()
      }
    })
  })
}

await check('run all executes code cells in order and leaves prose and blanks alone', async () => {
  const first = (await sequenced.view(RUNALL)).cells[0]
  await sequenced.command(RUNALL, { action: 'updateCell', id: first.id, source: 'x = 1' })
  const withMarkdown = await sequenced.command(RUNALL, { action: 'addCell', kind: 'markdown', source: '# Notes' })
  const markdownId = withMarkdown.cells[1].id
  const blank = await sequenced.command(RUNALL, { action: 'addCell' })
  const blankId = blank.cells[2].id
  const last = await sequenced.command(RUNALL, { action: 'addCell', source: 'print(x)' })
  sequence.length = 0
  assert.equal(await sequenced.runAll(RUNALL), true)
  assert.deepEqual(sequence, ['x = 1', 'print(x)'])
  const view = await sequenced.view(RUNALL)
  assert.equal(view.cells[0].status, 'ok')
  assert.equal(view.cells[1].status, 'idle', 'markdown is prose, not an execution')
  assert.equal(view.cells[1].id, markdownId)
  assert.equal(view.cells[2].status, 'idle', 'an empty cell is a blank line')
  assert.equal(view.cells[2].id, blankId)
  assert.equal(view.cells[3].status, 'ok')
  assert.equal(view.cells[3].id, last.cells[3].id)
})

function reviewedPlan(view, ids = view.cells.map(cell => cell.id)) {
  return { action: 'runPlan', notebookId: view.notebookId, revision: view.revision, server: view.server,
    ids, stopOnError: true }
}

await check('a reviewed run saves only selected drafts and executes in document order after complete validation', async () => {
  const session = 'reviewed-selection'
  const add = (source, kind) => sequenced.command(session, { action: 'addCell', kind, source })
  await add('unrelated()')
  await add('Notes', 'markdown')
  const view = await add('print(n)')
  const [a, b, md, c] = view.cells
  const draft = { id: a.id, base: '', source: 'n = 7' }
  const plan = { ...reviewedPlan(view, [c.id, a.id]), drafts: [draft] }
  sequence.length = 0
  for (const invalid of [
    { notebookId: 'other' }, { server: 'other' }, { revision: view.revision - 1 }, { projectRoot: 'previous' },
    { ids: [] }, { ids: [a.id, a.id] }, { ids: [a.id, md.id] }, { ids: [a.id, 'missing'] },
    { drafts: [] }, { drafts: [draft, draft] }, { drafts: [draft, { id: b.id, source: 'x', base: b.source }] },
    { drafts: [draft, { id: c.id, source: 'x', base: 'stale' }] },
  ]) await assert.rejects(sequenced.command(session, { ...plan, ...invalid }))
  assert.deepEqual(sequence, [])
  assert.equal(sequenced.snapshot(session).cells[0].source, '')
  const finished = whenSettled(sequenced, session)
  await sequenced.command(session, plan)
  await finished
  assert.deepEqual(sequence, ['n = 7', 'print(n)'])
  assert.equal(sequenced.snapshot(session).cells[1].source, b.source)
  assert.equal(sequenced.batchState(session), undefined)
})

await check('batch progress, skip and stop-after-current are guarded by page and batch identity', async () => {
  const session = 'reviewed-queue'
  for (const source of ['one()', 'two()', 'three()']) await sequenced.command(session, { action: 'addCell', source })
  const view = await sequenced.view(session)
  const ids = view.cells.slice(1).map(cell => cell.id)
  const plan = reviewedPlan(view, ids)
  sequence.length = 0
  gate = new Promise(resolve => { gateOpen = resolve })
  const events = []
  const release = sequenced.subscribe(session, event => events.push(event))
  try {
    const finished = whenSettled(sequenced, session)
    const { batch } = await sequenced.command(session, plan)
    assert.deepEqual(batch.ids, ids)
    assert.equal(batch.index, 0)
    const cursor = [batch.id, 3, 0, 0].join(':')
    assert.equal(sequenced.batchState(session, cursor), undefined)
    const cmd = { action: 'skipRunCell', id: ids[1], batchId: batch.id, notebookId: view.notebookId }
    for (const invalid of [{ id: ids[0] }, { id: 'missing' }, { batchId: 'stale' }, { notebookId: 'stale' }]) {
      await assert.rejects(sequenced.command(session, { ...cmd, ...invalid }))
    }
    const skipped = await sequenced.command(session, cmd)
    assert.deepEqual(skipped.batch.ids, [ids[0], ids[2]])
    assert.deepEqual(sequenced.batchState(session, cursor), skipped.batch)
    await assert.rejects(sequenced.command(session, cmd))
    await assert.rejects(sequenced.command(session, { action: 'runAll' }), /finish/)
    gateOpen()
    await finished
    assert.deepEqual(sequence, ['one()', 'three()'])
    assert.deepEqual(events.filter(e => e.batchId === batch.id).map(e => e.batchIndex), [0, 1])
    gate = new Promise(resolve => { gateOpen = resolve })
    const next = whenSettled(sequenced, session)
    const started = await sequenced.command(session, { action: 'runAll' })
    const stop = { action: 'stopRunAll', notebookId: view.notebookId, batchId: batch.id }
    await assert.rejects(sequenced.command(session, stop))
    const stopping = await sequenced.command(session, { ...stop, batchId: started.batch.id })
    assert.equal(stopping.batch.stopping, true)
    assert.deepEqual(sequenced.batchState(session, [started.batch.id, 3, 0, 0].join(':')), stopping.batch)
    gateOpen()
    await next
    assert.deepEqual(sequence, ['one()', 'three()', 'one()'])
    assert.equal((await sequenced.view(session)).batch, undefined)
  } finally { gateOpen(); release() }
})

await check('a pending cell edited in another window stops the reviewed selection', async () => {
  const session = 'reviewed-stale'
  await sequenced.command(session, { action: 'addCell', source: 'first()' })
  const view = await sequenced.command(session, { action: 'addCell', source: 'after()' })
  const ids = view.cells.slice(1).map(cell => cell.id)
  const finished = whenSettled(sequenced, session)
  sequence.length = 0
  gate = new Promise(resolve => { gateOpen = resolve })
  let reason
  const off = sequenced.subscribe(session, event => { if (event.reason) reason = event.reason })
  try {
    await sequenced.command(session, reviewedPlan(view, ids))
    await sequenced.command(session, { action: 'updateCell', id: ids[1], source: 'unreviewed()' })
    gateOpen()
    await finished
    assert.equal(reason, 'changed')
    assert.deepEqual(sequence, ['first()'])
  } finally { gateOpen(); off() }
})

await check('a reviewed sequence can stop on any failure and always stops on a withdrawn request', async () => {
  for (const [status, stop, count] of [['error', false, 2], ['error', true, 1], ['timeout', true, 1], ['cancelled', false, 1]]) {
    const session = 'plan-failure-' + status + stop
    const calls = []
    const model = new Notebooks({ directory, execute: async (_, source) => {
      calls.push(source)
      return { status, outputs: [] }
    } })
    try {
      await model.command(session, { action: 'addCell', source: 'broken()' })
      const view = await model.command(session, { action: 'addCell', source: 'after()' })
      const finished = whenSettled(model, session)
      await model.command(session, { ...reviewedPlan(view, view.cells.slice(1).map(cell => cell.id)), stopOnError: stop })
      await finished
      assert.equal(calls.length, count)
    } finally { model.dispose() }
  }
})

await check('a sequence announces itself while it runs, and only one can run', async () => {
  const session = 'run-all-flag'
  const seen = []
  const unsubscribe = sequenced.subscribe(session, (event) => { if (event.type === 'runall') seen.push(event.running) })
  gate = new Promise((resolve) => { gateOpen = resolve })
  const cell = (await sequenced.view(session)).cells[0]
  await sequenced.command(session, { action: 'updateCell', id: cell.id, source: 'slow()' })
  const run = sequenced.runAll(session)
  // Let the first cell reach the kernel, then look at the flag.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sequenced.isRunningAll(session), true)
  assert.equal(sequenced.isRunning(session), true, 'a cell is executing, not just the sequence')
  assert.equal(await sequenced.runAll(session), false, 'a second sequence is refused, not queued')
  gateOpen()
  await run
  assert.equal(sequenced.isRunningAll(session), false)
  assert.deepEqual(seen, [true, false])
  unsubscribe()
})

await check('stopping a sequence lets the running cell finish and starts no other', async () => {
  const session = 'run-all-stop'
  const cell = (await sequenced.view(session)).cells[0]
  await sequenced.command(session, { action: 'updateCell', id: cell.id, source: 'one()' })
  await sequenced.command(session, { action: 'addCell', source: 'two()' })
  await sequenced.command(session, { action: 'addCell', source: 'three()' })
  sequence.length = 0
  gate = new Promise((resolve) => { gateOpen = resolve })
  const settled = whenSettled(sequenced, session)
  const view = await sequenced.command(session, { action: 'runAll' })
  assert.equal(view.runningAll, true, 'the command answers at once, with the stop button armed')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sequenced.stopRunAll(session), true)
  gateOpen()
  await settled
  assert.deepEqual(sequence, ['one()'], 'the current cell finishes, the next one never starts')
  assert.equal(sequenced.stopRunAll(session), false, 'nothing left to stop')
})

await check('an interrupt during a sequence stops the next cell too', async () => {
  const session = 'run-all-interrupt'
  const cell = (await sequenced.view(session)).cells[0]
  await sequenced.command(session, { action: 'updateCell', id: cell.id, source: 'alpha()' })
  await sequenced.command(session, { action: 'addCell', source: 'beta()' })
  sequence.length = 0
  gate = new Promise((resolve) => { gateOpen = resolve })
  const settled = whenSettled(sequenced, session)
  sequenced.command(session, { action: 'runAll' })
  await new Promise((resolve) => setImmediate(resolve))
  await sequenced.command(session, { action: 'interrupt' })
  gateOpen()
  await settled
  assert.deepEqual(sequence, ['alpha()'], 'interrupt is a decision about the whole sequence')
})

console.log('\n.ipynb')

await check('export produces an nbformat 4 document with every cell', async () => {
  const session = 'export-session'
  const cell = (await notebooks.view(session)).cells[0]
  await notebooks.command(session, { action: 'updateCell', id: cell.id, source: 'df.head()' })
  await notebooks.command(session, { action: 'runCell', id: cell.id, source: 'frame' })
  await notebooks.idle(session)
  const ran = (await notebooks.view(session)).cells[0]
  await notebooks.command(session, { action: 'addCell', kind: 'markdown', source: '## Results' })
  const document = await notebooks.exportDocument(session)
  assert.equal(document.nbformat, 4)
  assert.equal(document.nbformat_minor, 5)
  assert.equal(document.metadata.language_info.name, 'python3', 'the bound kernel names the language')
  assert.equal(document.cells.length, 2)
  assert.equal(document.cells[0].cell_type, 'code')
  assert.equal(document.cells[0].execution_count, ran.executionCount, 'the count the user saw survives')
  assert.ok(document.cells[0].outputs.some((output) => output.data?.['text/html'] !== undefined))
  assert.deepEqual(document.cells[1], { cell_type: 'markdown', id: document.cells[1].id, metadata: {}, source: ['## Results'] })
})

await check('import replaces the notebook, and says what it could not keep', async () => {
  const session = 'import-session'
  const document = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      { cell_type: 'code', source: 'a = 1', execution_count: 4, outputs: [{ output_type: 'stream', name: 'stdout', text: 'hi\n' }] },
      { cell_type: 'raw', source: 'raw' },
    ],
  }
  const view = await notebooks.command(session, { action: 'importNotebook', document })
  assert.equal(view.cells.length, 2)
  assert.equal(view.cells[0].source, 'a = 1')
  assert.equal(view.cells[0].executionCount, 4)
  assert.equal(view.cells[0].status, 'ok', 'imported output means the cell has run')
  assert.equal(view.cells[1].kind, 'markdown')
  assert.match(view.message, /raw cell/)
})

await check('import can append instead of replacing', async () => {
  const session = 'import-append'
  const document = { nbformat: 4, cells: [{ cell_type: 'code', source: 'b = 2', outputs: [] }] }
  await notebooks.command(session, { action: 'importNotebook', document })
  const view = await notebooks.command(session, { action: 'importNotebook', document, mode: 'append' })
  assert.deepEqual(view.cells.map((cell) => cell.source), ['b = 2', 'b = 2'])
})

await check('a bad document fails the command instead of emptying the notebook', async () => {
  const session = 'import-bad'
  const before = await notebooks.view(session)
  await notebooks.command(session, { action: 'updateCell', id: before.cells[0].id, source: 'keep me' })
  await assert.rejects(
    () => notebooks.command(session, { action: 'importNotebook', document: { nbformat: 3 } }),
    /nbformat 3 is not supported/,
  )
  const after = await notebooks.view(session)
  assert.equal(after.cells[0].source, 'keep me', 'a refused import must not have half-applied')
})

await check('an imported notebook is announced as one replace, and the model is told', async () => {
  const session = 'import-events'
  const streamed = []
  const unsubscribe = watched.subscribe(session, (event) => streamed.push(event.type))
  const document = { nbformat: 4, cells: [{ cell_type: 'code', source: 'c = 3', outputs: [] }, { cell_type: 'markdown', source: 'x' }] }
  await watched.command(session, { action: 'importNotebook', document })
  unsubscribe()
  assert.deepEqual(streamed.filter((type) => type === 'replace').length, 1, 'one frame, not one per cell')
  const note = lastEvent()
  assert.equal(note.event.type, 'import')
  assert.equal(note.event.mode, 'replace')
  assert.equal(note.event.count, 2)
})

await check('an exported notebook imports back with its sources and outputs', async () => {
  const from = 'round-trip-from'
  const cell = (await notebooks.view(from)).cells[0]
  await notebooks.command(from, { action: 'updateCell', id: cell.id, source: 'round_trip = True' })
  await notebooks.command(from, { action: 'addCell', kind: 'markdown', source: 'prose *here*' })
  const document = await notebooks.exportDocument(from)
  const to = 'round-trip-to'
  const view = await notebooks.command(to, { action: 'importNotebook', document })
  assert.deepEqual(view.cells.map((entry) => [entry.kind, entry.source]), [['code', 'round_trip = True'], ['markdown', 'prose *here*']])
})

console.log('\nseveral notebooks in one session')

/** A model of its own, so a desk under test is not shared with the checks above. */
function desk(session) {
  const model = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: fake.runtime.kernelInfo })
  return { model, session }
}

await check('Run all validates every draft before saving and running the active page', async () => {
  const seen = []
  const model = new Notebooks({ directory, execute: async (_, code) => {
    seen.push(code)
    return { status: 'ok', outputs: [] }
  } })
  const session = 'batch'
  const { cells: [cell], notebookId } = await model.view(session)
  const draft = { id: cell.id, base: cell.source, source: '42' }
  const cmd = { action: 'runAll', notebookId, drafts: [draft] }
  await assert.rejects(model.command(session, { ...cmd, drafts: [draft, { ...draft, id: 'gone' }] }))
  assert.equal((await model.view(session)).cells[0].source, cell.source)
  await model.command(session, cmd)
  await model.idle(session)
  assert.deepEqual(seen, ['42'])
  await model.command(session, { action: 'updateCell', id: cell.id, source: '43' })
  assert.equal(model.snapshot(session).cells[0].unexecuted, true)
  await assert.rejects(model.command(session, cmd))
  await model.command(session, { action: 'updateCell', id: cell.id, source: '42' })
  assert.equal((await model.view(session)).cells[0].unexecuted, false)
})

await check('the running page stays identifiable after switching and sync mode survives reload', async () => {
  let resolve
  const activity = new NotebookActivity()
  const model = new Notebooks({ directory, activity, execute: () => new Promise(done => { resolve = done }) })
  const session = 'sync-pages'
  const { cells: [cell] } = await model.view(session)
  await model.command(session, { action: 'runCell', id: cell.id, source: 'x = 1' })
  await model.command(session, { action: 'updateCell', id: cell.id, source: 'x = 2' })
  await model.command(session, { action: 'newNotebook', notebook: 'other' })
  resolve({ status: 'ok', executionCount: 1, outputs: [] })
  await model.idle(session)
  const { preview, notes } = model.syncState(session, true)
  assert.equal(notes.at(-1).page, 'main')
  assert.match(preview, /Active notebook: "other"/)
  assert.match(preview, /x = 1/)
  assert.match(preview, /x = 2/)
  await model.command(session, { action: 'discardNote', uid: notes.at(-1).uid })
  assert.equal(activity.pending(session), notes.length - 1)
  await model.command(session, { action: 'setSyncMode', mode: 'off' })
  assert.equal(activity.pending(session), 0)
  assert.equal((await new Notebooks({ directory }).view(session)).syncMode, 'off')
})

await check('a new notebook is empty, on screen, and named rather than numbered twice', async () => {
  const { model, session } = desk('desk-new')
  try {
    const first = await model.view(session)
    assert.equal(first.notebook, 'main')
    assert.deepEqual(first.notebooks, ['main'])
    await model.command(session, { action: 'updateCell', id: first.cells[0].id, source: 'main_only = True' })
    const second = await model.command(session, { action: 'newNotebook' })
    assert.equal(second.notebook, 'Untitled', 'the panel asks for a notebook, not for a name')
    assert.deepEqual(second.notebooks, ['main', 'Untitled'])
    assert.equal(second.cells.length, 1)
    assert.equal(second.cells[0].source, '', 'a new page starts empty')
    const third = await model.command(session, { action: 'newNotebook' })
    assert.equal(third.notebook, 'Untitled 2', 'the same default name twice would be unfindable')
  } finally {
    model.dispose()
  }
})

await check('switching back finds the page exactly as it was left', async () => {
  const { model, session } = desk('desk-switch')
  try {
    const main = await model.view(session)
    await model.command(session, { action: 'updateCell', id: main.cells[0].id, source: 'kept = 1' })
    await model.command(session, { action: 'newNotebook' })
    const back = await model.command(session, { action: 'switchNotebook', notebook: 'main' })
    assert.equal(back.notebook, 'main')
    assert.equal(back.cells[0].source, 'kept = 1')
    assert.deepEqual(back.notebooks, ['main', 'Untitled'], 'the list is every page, not only the open one')
    assert.equal(back.cells.some((cell) => cell.source === ''), false)
  } finally {
    model.dispose()
  }
})

await check('a switch leaves the sequence behind instead of running it unseen', async () => {
  let open
  const gate = new Promise((resolve) => { open = resolve })
  const slow = new Notebooks({ directory, execute: () => gate, kernelInfo: async () => undefined })
  try {
    const session = 'desk-runall-switch'
    const main = await slow.view(session)
    await slow.command(session, { action: 'updateCell', id: main.cells[0].id, source: 'slow()' })
    await slow.command(session, { action: 'newNotebook' })
    await slow.command(session, { action: 'switchNotebook', notebook: 'main' })
    const run = slow.runAll(session)
    // Let the first cell reach the kernel, then leave the page it is running on.
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(slow.isRunningAll(session), true)
    const other = await slow.command(session, { action: 'switchNotebook', notebook: 'Untitled' })
    assert.equal(other.notebook, 'Untitled')
    assert.equal(other.runningAll, false, 'the stop button belonged to the page that was left')
    assert.equal(slow.isRunningAll(session), false, 'a second page must not inherit a sequence')
    open({ status: 'ok', executionCount: 1, durationMs: 1, outputs: [] })
    assert.equal(await run, true)
  } finally {
    slow.dispose()
  }
})

await check('a name that is not in the desk is refused instead of starting a stray page', async () => {
  const { model, session } = desk('desk-unknown')
  try {
    await model.view(session)
    await assert.rejects(() => model.command(session, { action: 'switchNotebook', notebook: 'notes' }), /no notebook named "notes"/)
    await assert.rejects(() => model.command(session, { action: 'switchNotebook', notebook: '   ' }), /needs a notebook name/)
  } finally {
    model.dispose()
  }
})

await check('rename, close, reopen and confirmed deletion preserve the active document across reloads', async () => {
  const { model, session } = desk('manage-pages')
  const events = []
  model.subscribe(session, event => events.push(event))
  const target = view => ({ notebook: view.notebook, notebookId: view.notebookId })
  try {
    const main = await model.view(session)
    const second = await model.command(session, { action: 'newNotebook' })
    await model.command(session, { action: 'updateCell', id: second.cells[0].id, source: 'answer = 42' })
    const rename = name => model.command(session, { action: 'renameNotebook', ...target(second), name })
    for (const invalid of ['main', ' ', 'a'.repeat(41)]) await assert.rejects(() => rename(invalid))
    const renamed = await rename('  分析  ')
    assert.equal(renamed.notebookId, second.notebookId)
    assert.deepEqual(renamed.notebooks, ['main', '分析'])
    const closed = await model.command(session, { action: 'closeNotebook', ...target(renamed) })
    assert.equal(closed.notebook, 'main')
    assert.deepEqual(closed.closedNotebooks, ['分析'])
    assert.equal(events.at(-1).type, 'notebook')
    model.dispose()
    const restored = await model.command(session, { action: 'switchNotebook', notebook: '分析' })
    assert.equal(restored.cells[0].source, 'answer = 42')
    assert.equal(restored.notebookId, second.notebookId)
    assert.deepEqual(restored.closedNotebooks, [])
    await assert.rejects(() => model.command(session, { action: 'deleteNotebook', ...target(main), confirm: true }))
    await assert.rejects(() => model.command(session, { action: 'deleteNotebook', ...target(restored) }))
    const back = await model.command(session, { action: 'deleteNotebook', ...target(restored), confirm: true })
    assert.equal(back.notebookId, main.notebookId)
    model.dispose()
    await assert.rejects(() => model.command(session, { action: 'switchNotebook', notebook: '分析' }))
    const fresh = await model.command(session, { action: 'deleteNotebook', ...target(back), confirm: true })
    assert.equal(fresh.notebooks.length, 1)
    assert.notEqual(fresh.notebookId, back.notebookId)
    assert.equal(fresh.cells[0].source, '')
  } finally {
    model.dispose()
  }
})

await check('small edits defer a large session mirror even when only inactive pages make it heavy', async () => {
  const { model, session } = desk('heavy-desk')
  const file = path.join(directory, session + '.json')
  try {
    for (let i = 0; i < 2; i++) {
      await model.command(session, { action: 'addCell', source: 'x'.repeat(140000) })
      await model.command(session, { action: 'newNotebook' })
    }
    model.dispose()
    const before = readFileSync(file, 'utf8')
    const small = await model.view(session)
    for (const source of ['a', 'ab', 'abc']) {
      await model.command(session, { action: 'updateCell', id: small.cells[0].id, source })
    }
    assert.equal(readFileSync(file, 'utf8') === before, true)
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).notebooks[small.notebook].cells[0].source, 'abc')
  } finally {
    model.dispose()
  }
})

await check('closing frees an open slot, and reopening respects the cap', async () => {
  const { model, session } = desk('desk-cap')
  try {
    await model.view(session)
    for (let index = 0; index < 11; index += 1) await model.command(session, { action: 'newNotebook' })
    const full = await model.view(session)
    assert.equal(full.notebooks.length, 12)
    await assert.rejects(() => model.command(session, { action: 'newNotebook' }), /already holds 12 notebooks/)
    // The refusal leaves the desk alone: the cap is a limit, not a state to recover from.
    assert.equal((await model.view(session)).notebooks.length, 12)
    await model.command(session, { action: 'closeNotebook', notebook: full.notebook, notebookId: full.notebookId })
    const added = await model.command(session, { action: 'newNotebook' })
    assert.equal(added.notebooks.length, 12)
    assert.notEqual(added.notebook, full.notebook)
    await assert.rejects(() => model.command(session, { action: 'switchNotebook', notebook: full.notebook }), /Close/)
  } finally {
    model.dispose()
  }
})

await check('a mirror written before several notebooks existed opens as main', async () => {
  const session = 'desk-legacy-mirror'
  const cells = [{ id: 'old-1', kind: 'code', source: 'legacy = True', origin: 'user', outputs: [], status: 'idle', executionCount: 3, durationMs: 5, error: null, rev: 2 }]
  writeFileSync(path.join(directory, `${session}.json`), JSON.stringify({ cells, path: 'old.ipynb', revision: 9 }))
  const model = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: async () => undefined })
  try {
    const view = await model.view(session)
    assert.equal(view.notebook, 'main')
    assert.deepEqual(view.notebooks, ['main'])
    assert.equal(view.cells[0].source, 'legacy = True', 'the old page becomes the first notebook')
    assert.equal(view.path, 'old.ipynb')
  } finally {
    model.dispose()
  }
})

await check('every notebook is in the mirror, and the active one is the page on screen', async () => {
  const { model, session } = desk('desk-mirror')
  try {
    const main = await model.view(session)
    await model.command(session, { action: 'updateCell', id: main.cells[0].id, source: 'in_main = 1' })
    await model.command(session, { action: 'newNotebook' })
    await model.command(session, { action: 'addCell', source: 'in_second = 2' })
    const raw = JSON.parse(readFileSync(path.join(directory, `${session}.json`), 'utf8'))
    assert.equal(raw.active, 'Untitled')
    assert.deepEqual(Object.keys(raw.notebooks), ['main', 'Untitled'])
    assert.equal(raw.notebooks.main.cells[0].source, 'in_main = 1')
    assert.equal(raw.notebooks.Untitled.cells[1].source, 'in_second = 2')
    // A fresh model reads both pages back, including the one that is not on screen.
    const reopened = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: async () => undefined })
    try {
      const view = await reopened.view(session)
      assert.equal(view.notebook, 'Untitled')
      assert.equal(view.cells[1].source, 'in_second = 2')
      const back = await reopened.command(session, { action: 'switchNotebook', notebook: 'main' })
      assert.equal(back.cells[0].source, 'in_main = 1')
    } finally {
      reopened.dispose()
    }
  } finally {
    model.dispose()
  }
})

await check('the model names the notebook it is looking at', async () => {
  const { model, session } = desk('desk-outline')
  try {
    await model.view(session)
    await model.command(session, { action: 'newNotebook' })
    const outline = model.outline(session)
    assert.match(outline, /The notebook "Untitled"/)
    const snapshot = model.snapshot(session)
    assert.equal(snapshot.notebook, 'Untitled')
  } finally {
    model.dispose()
  }
})

console.log('\nseveral servers in one session')

/** The identity rule from the contract: a server key is the normalised base URL. */
function fakeKey(url) {
  let value = String(url ?? '').trim()
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`
  return value.replace(/\/(?:lab|tree|notebooks)(?:\/.*)?$/i, '').replace(/\/+$/, '')
}

/**
 * In-memory stand-in for the host's connection registry, with the same seam the plugin wires: a
 * synchronous describe, an async add-and-probe, an async forget.
 *
 * The entries deliberately keep `token` / `password` on them, so a credential that leaked into a
 * view, an event or a note would be caught here rather than assumed away.
 */
function fakeConnections(initial = []) {
  const servers = []
  const probes = []
  const state = { failProbe: false, default: undefined }
  const entryFor = (patch) => {
    const key = fakeKey(patch.url)
    const authMode = typeof patch.token === 'string' && patch.token.length > 0
      ? 'token'
      : typeof patch.password === 'string' && patch.password.length > 0
        ? 'password'
        : (typeof patch.cookie === 'string' && patch.cookie.length > 0 ? 'cookie' : 'none')
    return {
      key,
      url: key,
      name: patch.name,
      label: key.replace(/^https?:\/\//, ''),
      authMode,
      hasCredentials: authMode !== 'none',
      token: patch.token,
      password: patch.password,
      // Deliberately kept here to prove the view projection drops it.
      cookie: patch.cookie,
    }
  }
  for (const patch of initial) servers.push(entryFor(patch))
  // The first loaded connection is the default, the way the host's registry treats `config.url`.
  state.default = servers[0]?.key
  const defaultKey = () => state.default ?? servers[0]?.key
  return {
    state,
    probes,
    servers: () => ({
      configured: servers.length > 0,
      default: defaultKey(),
      servers: servers.map(({ key, url, name, label, authMode, hasCredentials }) => ({
        key,
        url,
        ...(typeof name === 'string' && name.length > 0 ? { name } : {}),
        label,
        authMode,
        hasCredentials,
        default: key === defaultKey(),
      })),
    }),
    connectServer: async (patch) => {
      if (state.failProbe) throw new Error('jupyter authentication failed (401): the token was rejected')
      probes.push(patch)
      const fresh = entryFor(patch)
      const existing = servers.findIndex((server) => server.key === fresh.key)
      if (existing === -1) servers.push(fresh)
      else servers[existing] = fresh
      if (state.default === undefined) state.default = fresh.key
      return { key: fresh.key, url: fresh.url, authMode: fresh.authMode, version: '2.14.0', kernelspecs: ['python3', 'ir'] }
    },
    forgetServer: async (server) => {
      const key = fakeKey(server)
      const index = servers.findIndex((item) => item.key === key)
      if (index === -1) return { key, url: key, removed: false }
      const [removed] = servers.splice(index, 1)
      if (state.default === removed.key) state.default = servers[0]?.key
      return { key: removed.key, url: removed.url, removed: true }
    },
  }
}

/** A model wired to a fake registry and to {@link fakeRuntime}. */
function connectedModel(connections, overrides = {}) {
  return new Notebooks({
    directory,
    execute: fake.runtime.execute,
    kernelInfo: fake.runtime.kernelInfo,
    servers: connections.servers,
    connectServer: connections.connectServer,
    forgetServer: connections.forgetServer,
    ...overrides,
  })
}

/** A note recorder: this file tests which events the model reports, not how they are worded. */
function noteRecorder() {
  const notes = []
  return {
    notes,
    activity: {
      record: (sessionId, event) => notes.push({ sessionId, event }),
      pending: (sessionId) => notes.filter((entry) => entry.sessionId === sessionId).length,
      list: () => [],
      forget: () => {},
    },
  }
}

const LOCAL = { url: 'http://local.test:9003', token: 'local-secret' }
const REMOTE = { url: 'http://remote.test:9002', password: 'remote-secret' }

await check('local pages retain per-server copy versions after rebinding and offline editing', async () => {
  const root = mkdtempSync(path.join(directory, 'copies-'))
  const connections = fakeConnections([LOCAL, REMOTE])
  const versions = []
  const model = connectedModel(connections, {
    directory: path.join(root, '.mirrors'),
    workspaces: () => [{ id: 'copies', path: root, sessionIds: ['a', 'b'] }],
    projects: {
      resolve: () => 'custom', copyRoot: () => 'DSH/projects/copies',
      async save(server, root, name, document, version) {
        versions.push(version)
        return { path: root + '/notebooks/' + name, version: 'v' + versions.length }
      },
    },
  })
  try {
    const view = await model.command('a', { action: 'newNotebook', path: 'data.ipynb' })
    const save = server => model.command('b', { action: 'saveRemote', server, notebookId: view.notebookId, root: 'custom' })
    assert.match(view.remote.path, /^DSH\/projects\/copies\/notebooks\/data-/)
    await save(LOCAL.url)
    await model.command('b', { action: 'bindServer', server: REMOTE.url })
    await save(REMOTE.url)
    await model.command('a', { action: 'bindServer', server: LOCAL.url })
    await save(LOCAL.url)
    await connections.forgetServer(LOCAL.url)
    await model.command('b', { action: 'addCell', source: 'offline()' })
    await connections.connectServer(LOCAL)
    assert.equal((await model.view('a')).remote.status, 'pending')
    assert.equal((await save(LOCAL.url)).remote.status, 'saved')
    assert.deepEqual(versions, [undefined, undefined, 'v1', 'v3'])
  } finally { model.dispose() }
})

await check('preparation, queue and execution share one running lock and track the request actually sent', async () => {
  const session = 'phase-panel'
  const pending = new Map()
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections, {
    execute: (_, code, { onPhase }) => new Promise(resolve => pending.set(code, { onPhase, resolve })),
  })
  const events = []
  const off = model.subscribe(session, event => events.push(event))
  try {
    const { cells: [a, b], notebookId } = await model.command(session, { action: 'addCell', source: 'first' })
    const start = async (cell, source) => model.command(session, { action: 'runCell', id: cell.id, source })
    const submitted = (await start(b)).cells[1]
    assert.equal(submitted.phase, 'preparing')
    pending.get('first').onPhase('executing', submitted.startedAt + 15)
    const second = (await start(a, 'second')).cells[0]
    pending.get('second').onPhase('queued')
    const active = (await model.view(session)).cells
    assert.deepEqual(active.map(cell => cell.phase), ['queued', 'executing'])
    assert.ok(active.every(cell => cell.status === 'running'))
    assert.equal(active[0].executingAt, undefined)
    assert.equal(active[1].waitMs, 15)
    const preview = await model.taskPreview(LOCAL.url, session, notebookId, 'running')
    assert.equal(preview.running, 1)
    assert.deepEqual(preview.cells.map(cell => cell.phase), ['queued', 'executing'])
    const row = model.taskPages(LOCAL.url).find(page => page.session === session)
    assert.equal(row.running, 2)
    assert.equal(row.phase, 'executing')
    await assert.rejects(start(a, 'wrong'), /already running/)
    await assert.rejects(model.runCellNow(session, a.id), /already running/)
    for (const action of ['runAll', 'clearAllOutputs', 'clearOutput', 'updateCell']) {
      await assert.rejects(model.command(session, { action, id: a.id, kind: 'markdown' }), /finish/)
    }
    assert.equal((await model.view(session)).cells[0].source, 'second')
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
    pending.get('first').resolve({ status: 'ok', kernelId: 'kernel-a', executionCount: 3, outputs: [], durationMs: 90 })
    pending.get('second').onPhase('executing', second.startedAt + 105)
    pending.get('second').resolve({ status: 'ok', kernelId: 'kernel-a', executionCount: 4, outputs: [], durationMs: 2 })
    await model.idle(session)
    const settled = (await model.view(session)).cells[0]
    assert.equal(settled.runServer, LOCAL.url)
    assert.equal(settled.runKernelId, 'kernel-a')
    assert.equal(settled.waitMs, 105)
    assert.equal(settled.durationMs, 2)
    assert.equal(settled.phase, undefined)
    const streamed = events.filter(e => e.cell?.id === a.id)
    assert.deepEqual(streamed.map(e => e.cell.phase), ['preparing', 'queued', 'executing', undefined])
    assert.ok(streamed.every((e, i) => !i || e.cell.rev > streamed[i - 1].cell.rev))
    assert.doesNotMatch(JSON.stringify(events), /secret|runContext/)
    model.dispose()
    const restored = connectedModel(connections)
    const prior = (await restored.view(session)).cells[0]
    assert.equal(prior.status, 'idle')
    assert.equal(prior.runStatus, 'ok')
    assert.equal(prior.runServer, LOCAL.url)
    assert.equal(prior.runKernelId, 'kernel-a')
    assert.equal(prior.waitMs, 105)
    const cleared = (await restored.command(session, { action: 'clearOutput', id: a.id })).cells[0]
    assert.equal(cleared.runServer, undefined)
    assert.equal(cleared.waitMs, undefined)
    assert.equal(cleared.durationMs, null)
    restored.dispose()
  } finally {
    off()
    model.dispose()
  }
})

await check('cancelQueued validates the visible run and never fabricates kernel output or an execution', async () => {
  const session = 'phase-cancel'
  const activity = new NotebookActivity()
  const events = []
  let pending, withdrawals = 0
  const model = connectedModel(fakeConnections([LOCAL]), {
    activity,
    execute: (_, code, { onPhase }) => new Promise(resolve => {
      pending = { resolve, onPhase }
      onPhase('queued', Date.now(), () => {
        withdrawals++
        resolve({ status: 'cancelled', executionCount: null, durationMs: null, outputs: [] })
        return true
      })
    }),
  })
  const off = model.subscribe(session, event => events.push(event))
  try {
    const { notebookId, cells: [{ id }] } = await model.view(session)
    const run = () => model.command(session, { action: 'runCell', id, source: 'a = 123' })
    const [queued] = (await run()).cells
    const cancel = { action: 'cancelQueued', notebookId, id, ifRevision: queued.rev }
    assert.equal(queued.canCancel, true)
    assert.equal(events.at(-1).cell.canCancel, true)
    assert.equal(queued.phase, 'queued')
    await assert.rejects(model.command(session, { ...cancel, notebookId: 'elsewhere' }), /Notebook changed/)
    await assert.rejects(model.command(session, { ...cancel, ifRevision: undefined }), /Cell changed/)
    assert.equal(withdrawals, 0)
    const [result] = (await model.command(session, cancel)).cells
    assert.equal(result.status, 'cancelled')
    assert.equal(result.phase, undefined)
    assert.equal(result.canCancel, undefined)
    assert.equal(result.executionCount, null)
    assert.equal(result.durationMs, null)
    assert.ok(result.waitMs >= 0)
    assert.equal(result.source, 'a = 123')
    assert.equal(result.unexecuted, true)
    assert.deepEqual(result.outputs, [])
    assert.equal(events.at(-1).settled, true)
    assert.equal(events.at(-1).cell.status, 'cancelled')
    assert.deepEqual(model.runHistory(session, notebookId, id).history, [])
    assert.deepEqual(activity.drain(session).map(note => note.status), ['cancelled'])
    const [next] = (await run()).cells
    await assert.rejects(model.command(session, cancel), /Cell changed/)
    pending.onPhase('executing')
    await assert.rejects(model.command(session, { ...cancel, ifRevision: next.rev }), /Cell changed/)
    const [sent] = (await model.view(session)).cells
    assert.equal(sent.canCancel, undefined)
    await assert.rejects(model.command(session, { ...cancel, ifRevision: sent.rev }), /no longer waiting/)
    assert.equal(withdrawals, 1)
    pending.resolve({ status: 'ok', executionCount: 1, outputs: [] })
    await model.idle(session)
    assert.equal((await model.view(session)).cells[0].status, 'ok')
  } finally {
    off()
    model.dispose()
  }
})

await check('a queued tool call cannot be withdrawn using a panel command', async () => {
  const session = 'phase-tool'
  let finish, withdrawals = 0
  const withdraw = () => { withdrawals++; return false }
  const model = connectedModel(fakeConnections([LOCAL]), {
    execute: (_, code, { onPhase }) => new Promise(resolve => {
      finish = resolve
      onPhase('queued', Date.now(), withdraw)
    }),
  })
  try {
    const { notebookId, cells: [{ id }] } = await model.view(session)
    const tool = model.runCellNow(session, id)
    const agent = model.beginAgentRun(session, 'pass')
    agent.onPhase('queued', Date.now(), withdraw)
    for (const cell of (await model.view(session)).cells) {
      assert.equal(cell.phase, 'queued')
      assert.equal(cell.canCancel, undefined)
      await assert.rejects(model.command(session, {
        action: 'cancelQueued', notebookId, id: cell.id, ifRevision: cell.rev,
      }), /no longer waiting/)
    }
    assert.equal(withdrawals, 0)
    agent.finish({ status: 'ok', outputs: [] })
    finish({ status: 'ok', outputs: [] })
    assert.equal((await tool).status, 'ok')
  } finally { model.dispose() }
})

await check('agent cells report retried timing and explicit remote provenance, never replay a live phase', async () => {
  const session = 'phase-agent'
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  try {
    const recorder = model.beginAgentRun(session, 'x = 1')
    const started = (await model.view(session)).cells.at(-1).startedAt
    recorder.onPhase('executing', started + 3)
    const mid = await model.command(session, { action: 'addCell', source: 'another' })
    assert.equal(mid.cells[1].waitMs, 3)
    const restored = connectedModel(connections)
    const stale = (await restored.view(session)).cells[1]
    assert.equal(stale.phase, undefined)
    assert.equal(stale.waitMs, undefined)
    assert.equal(stale.executingAt, undefined)
    restored.dispose()
    recorder.onPhase('queued')
    assert.equal((await model.view(session)).cells[1].waitMs, undefined)
    recorder.onPhase('executing', started + 404)
    const result = recorder.finish({ status: 'ok', server: REMOTE.url, kernelId: 'kernel-b', durationMs: 6, outputs: [] })
    assert.equal(result.waitMs, 404)
    assert.equal(result.durationMs, 6)
    assert.equal(result.runServer, REMOTE.url)
    assert.equal(result.runKernelId, 'kernel-b')
    assert.equal(result.phase, undefined)
    const failed = model.beginAgentRun(session, 'pass').fail(new Error('cannot connect'))
    assert.equal(failed.phase, undefined)
    assert.equal(failed.executingAt, undefined)
    assert.ok(failed.waitMs >= 0)
    assert.equal(failed.durationMs, null)
  } finally {
    model.dispose()
  }
})

function reference(view, part, cell = view.cells[0]) {
  return { action: 'referenceCell', notebookId: view.notebookId, id: cell.id, ifRevision: cell.rev, part }
}

await check('history keeps the submitted source and actual provenance across edits, reruns, rebinding and reload', async () => {
  const session = 'history-provenance'
  const servers = fakeConnections([LOCAL, REMOTE])
  const assets = new AssetStore({ directory: path.join(directory, 'run-assets') })
  let finish
  const model = connectedModel(servers, {
    asset: (mime, base64) => assets.put(mime, base64),
    execute: () => new Promise(resolve => { finish = resolve }),
  })
  const { notebookId, cells: [{ id }] } = await model.view(session)
  await model.command(session, { action: 'runCell', id, source: 'old_fig()' })
  await model.command(session, { action: 'updateCell', id, source: 'new_fig()' })
  await model.command(session, { action: 'bindServer', server: REMOTE.url })
  finish({ status: 'ok', executionCount: 7, durationMs: 55, kernelId: 'k1', outputs: [
    { kind: 'display', data: { 'image/png': 'cGxvdA==' } },
    { kind: 'result', data: { 'text/html': '<table><tr><td>old result</td></tr></table>' } },
  ] })
  await model.idle(session)
  const events = []
  model.subscribe(session, event => events.push(event))
  await model.command(session, { action: 'runCell', id })
  finish({ status: 'error', executionCount: 7, kernelId: 'k2', outputs: [
    { kind: 'error', traceback: ['KeyError: missing'] },
  ] })
  await model.idle(session)
  const current = await model.view(session)
  assert.equal(current.cells[0].historyCount, 2)
  assert.equal(events.at(-1).cell.historyCount, 2)
  const publicData = [current, events, model.snapshot(session), await model.exportDocument(session),
    await model.taskPreview(REMOTE.url, session, notebookId)]
  assert.doesNotMatch(JSON.stringify(publicData), /"history":|runId|old_fig|old result|k1/)
  model.dispose()
  const activity = new NotebookActivity()
  const restored = connectedModel(servers, { activity })
  const { history: [recent, old] } = restored.runHistory(session, notebookId, id)
  assert.equal(restored.size, 0, 'reading history alone does not resume the desk')
  assert.equal(old.source, 'old_fig()')
  assert.equal(old.server, LOCAL.url)
  assert.equal(old.durationMs, 55)
  assert.equal(old.kernelId, 'k1')
  assert.match(old.outputs[0].url, /^api\/jupyterlab\/asset\?name=[0-9a-f]{20}\.png$/)
  assert.equal(recent.status, 'error')
  assert.equal(recent.server, REMOTE.url)
  assert.equal(recent.source, 'new_fig()')
  assert.ok(recent.finishedAt >= old.finishedAt)
  assert.notEqual(recent.runId, old.runId)
  assert.doesNotMatch(JSON.stringify(old), /secret|base64|cGxvdA/)
  await restored.command(session, { action: 'setSyncMode', mode: 'off' })
  for (const [part, { runId }] of [['source', old], ['source', recent], ['output', old], ['error', recent]]) {
    await restored.command(session, { ...reference(current, part), runId, source: 'forged' })
  }
  const { notes, preview } = restored.syncState(session, true)
  assert.deepEqual(notes.map(n => n.runId), [old.runId, recent.runId, old.runId, recent.runId])
  assert.match(preview, /Historical run/)
  assert.match(preview, /kernel=k1/)
  assert.match(preview, /kernel=k2/)
  assert.match(preview, /old_fig\(\)/)
  assert.match(preview, /old result/)
  assert.match(preview, /KeyError: missing/)
  assert.match(preview, /current source differs/)
  assert.doesNotMatch(preview, /forged|secret|base64|<table>/)
})

await check('history actions guard the page, cell version and run, and restore only complete source without executing', async () => {
  const session = 'history-restore'
  const runtime = fakeRuntime()
  const model = new Notebooks({ directory, activity: new NotebookActivity(), ...runtime.runtime })
  const { notebookId, cells: [{ id }] } = await model.view(session)
  for (const source of ['first()', 'second()']) {
    await model.command(session, { action: 'updateCell', id, source })
    await model.runCellNow(session, id)
  }
  const view = await model.view(session)
  const { history: [, old] } = model.runHistory(session, notebookId, id)
  const restore = { ...reference(view, 'source'), action: 'restoreRun', runId: old.runId }
  for (const action of ['restoreRun', 'clearHistory', 'referenceCell']) {
    await assert.rejects(model.command(session, { ...restore, action, notebookId: 'wrong' }), /Notebook changed/)
    await assert.rejects(model.command(session, { ...restore, action, ifRevision: undefined }), /Cell changed/)
    if (action !== 'clearHistory') {
      await assert.rejects(model.command(session, { ...restore, action, runId: 'missing' }), /no longer available/)
    }
  }
  const result = await model.command(session, { ...restore, source: 'forged', kind: 'markdown', origin: 'agent' })
  assert.equal(result.cells[0].source, old.source)
  assert.equal(result.cells[0].kind, 'code')
  assert.equal(result.cells[0].previousSource, null)
  assert.equal(result.cells[0].unexecuted, true)
  assert.equal(result.cells[0].executionCount, view.cells[0].executionCount)
  assert.deepEqual(result.cells[0].outputs, view.cells[0].outputs)
  assert.deepEqual(runtime.calls, ['first()', 'second()'])
  await assert.rejects(model.command(session, restore), /Cell changed/)
  const quote = { ...reference(result, 'output'), runId: old.runId }
  await model.command(session, quote)
  const cleared = await model.command(session, { ...quote, action: 'clearHistory' })
  assert.equal(cleared.cells[0].historyCount, undefined)
  assert.deepEqual(cleared.cells[0].outputs, result.cells[0].outputs)
  assert.match(model.syncState(session, true).preview, /ran first/)
  assert.deepEqual(model.runHistory(session, notebookId, id).history, [])
  await assert.rejects(model.command(session, { ...quote, ifRevision: cleared.cells[0].rev }), /no longer available/)
  model.dispose()
  const cold = new Notebooks({ directory })
  assert.deepEqual(cold.runHistory(session, notebookId, id).history, [])
})

await check('history drops old runs, excludes inline images, keeps a bounded error tail and refuses partial restores', async () => {
  const session = 'history-limits'
  const model = new Notebooks({ directory, execute: async (_, source) => {
    if (source === 'offline') throw new Error('connection closed')
    return { status: 'error', outputs: [
      ...Array.from({ length: 40 }, () => ({ kind: 'result', data: { 'text/plain': 'tiny result' } })),
      { kind: 'display', data: { 'image/png': 'aGVsbG8=' } },
      { kind: 'error', traceback: ['x'.repeat(20000), 'KeyError: end'] },
    ] }
  } })
  const { notebookId, cells: [{ id }] } = await model.view(session)
  for (const source of ['1', '2', '3', '4', '5', 'offline', 'y'.repeat(20000)]) {
    await model.command(session, { action: 'runCell', id, source })
    await model.idle(session)
  }
  const { history } = model.runHistory(session, notebookId, id)
  assert.equal(history.length, 5)
  assert.equal(history[4].source, '3')
  assert.equal(history[1].error, 'connection closed')
  const [latest] = history
  assert.equal(latest.source.length, 16384)
  assert.ok(latest.sourceTruncated && latest.outputTruncated)
  assert.equal(latest.outputs.length, 1)
  assert.equal(latest.outputs[0].text.length, 16384)
  assert.match(latest.outputs[0].text, /KeyError: end$/)
  assert.doesNotMatch(JSON.stringify(history), /aGVsbG8=|dataUrl/)
  const cleared = await model.command(session, { action: 'clearOutput', id })
  assert.equal(cleared.cells[0].historyCount, 5)
  await assert.rejects(model.command(session,
    { ...reference(cleared, 'source'), action: 'restoreRun', runId: latest.runId }), /incomplete/)
  model.dispose()
})

await check('agent history respects the per-page byte cap and emits sibling counts when older snapshots expire', async () => {
  const session = 'history-eviction'
  const model = connectedModel(fakeConnections([LOCAL]))
  const { notebookId } = await model.view(session)
  const evictions = {}
  model.subscribe(session, event => {
    if (event.historyCounts) Object.assign(evictions, event.historyCounts)
  })
  const block = '数'.repeat(16384)
  const ids = []
  for (let i = 0; i < 12; i++) {
    const run = model.beginAgentRun(session, block)
    ids.push(run.cellId)
    const settled = run.finish({ status: 'ok', server: REMOTE.url, kernelId: 'other',
      outputs: [{ kind: 'stream', name: 'stdout', text: block }] })
    assert.equal(settled.history, undefined)
  }
  const failed = model.beginAgentRun(session, 'agent()')
  failed.fail(new Error('agent failure'))
  assert.equal(model.runHistory(session, notebookId, failed.cellId).history[0].error, 'agent failure')
  const histories = ids.map(id => model.runHistory(session, notebookId, id).history)
  assert.deepEqual(histories[0], [])
  assert.equal(evictions[ids[0]], 0)
  assert.equal(histories.at(-1)[0].server, REMOTE.url)
  assert.equal(histories.at(-1)[0].kernelId, 'other')
  assert.ok(Buffer.byteLength(JSON.stringify(histories)) <= 1024 * 1024)
  model.dispose()
})

await check('history preserves readable oversized tables, never embeds image bytes and blocks restores during a run', async () => {
  const session = 'history-rich'
  let finish
  const model = new Notebooks({ directory, execute: () => new Promise(resolve => { finish = resolve }) })
  const { notebookId } = await model.view(session)
  const payload = 'data:image/png;base64,aGVsbG8='
  const run = model.beginAgentRun(session, 'img = "' + payload + '"')
  const cell = run.finish({ status: 'ok', outputs: [
    { kind: 'display', data: { 'text/html': '<table><tr><td>' + 'y'.repeat(17000) + ' final</td></tr></table>' } },
    { kind: 'display', data: { 'text/markdown': '![figure](' + payload + ')' } },
  ] })
  const { id } = cell
  const [record] = model.runHistory(session, notebookId, id).history
  assert.equal(record.sourceTruncated, true)
  assert.equal(record.outputTruncated, true)
  assert.equal(record.outputs[0].type, 'text')
  assert.match(record.outputs[0].text, /final$/)
  assert.doesNotMatch(JSON.stringify(record), /aGVsbG8=|<td>/)
  const waiting = await model.command(session, { action: 'runCell', id, source: 'new()' })
  const action = { action: 'restoreRun', notebookId, id, runId: record.runId, ifRevision: waiting.cells.at(-1).rev }
  await assert.rejects(model.command(session, action), /finish/)
  finish({ status: 'ok', outputs: [] })
  await model.idle(session)
  const markdown = await model.command(session, { action: 'updateCell', id, kind: 'markdown' })
  await assert.rejects(model.command(session, { ...action, ifRevision: markdown.cells.at(-1).rev }), /code cells/)
  model.dispose()
})

await check('references validate the selected page, cell revision and part and survive automatic sync changes', async () => {
  const activity = new NotebookActivity()
  const model = new Notebooks({ directory, activity })
  const session = 'selected-cells'
  const initial = await model.view(session)
  const { id } = initial.cells[0]
  await assert.rejects(model.command(session, reference(initial, 'source')), /no saved source/)
  const saved = await model.command(session, { action: 'updateCell', id, source: 'alpha = 1' })
  await assert.rejects(model.command(session, reference(initial, 'source')), /Cell changed/)
  await assert.rejects(model.command(session, reference(saved, 'output')), /no output/)
  await assert.rejects(model.command(session, reference(saved, 'error')), /no error/)
  await assert.rejects(model.command(session, reference(saved, 'bogus')), /Unknown reference/)
  const selected = await model.command(session, { ...reference(saved, 'source'), source: 'client override' })
  assert.equal(selected.pendingNotes, 1, 'a quote supersedes the automatic edit for the same cell')
  assert.equal(selected.revision, saved.revision)
  assert.equal(selected.notes[0].type, 'reference')
  assert.equal(selected.notes[0].rev, saved.cells[0].rev)
  await model.command(session, { action: 'updateCell', id, source: 'beta = 2' })
  await model.command(session, { action: 'setSyncMode', mode: 'compact' })
  const other = await model.command(session, { action: 'newNotebook', notebook: 'second' })
  await assert.rejects(model.command(session, reference(saved, 'source')), /Notebook changed/)
  const markdown = await model.command(session, { action: 'updateCell', id: other.cells[0].id, kind: 'markdown',
    source: '# Report\n![plot](data:image/png;base64,YmluYXJ5)' })
  await model.command(session, reference(markdown, 'source'))
  await model.command(session, { action: 'setSyncMode', mode: 'off' })
  const { notes, preview } = model.syncState(session, true)
  assert.deepEqual(notes.map(note => note.page), ['main', 'second'])
  assert.match(preview, /alpha = 1/)
  assert.match(preview, /# Report/)
  assert.doesNotMatch(preview, /beta = 2|client override|YmluYXJ5|Active notebook:/)
  await model.command(session, { action: 'discardNote', uid: notes[0].uid })
  assert.doesNotMatch(model.syncState(session, true).preview, /alpha = 1/)
  await model.command(session, { action: 'reset' })
  assert.equal(activity.pending(session), 0)
})

await check('an error reference uses the executed source and server after mid-run edits, rebinding and reload', async () => {
  const session = 'quoted-error'
  const activity = new NotebookActivity()
  const connections = fakeConnections([LOCAL, REMOTE])
  let resolve
  const model = connectedModel(connections, { activity, execute: () => new Promise(done => { resolve = done }) })
  const streamed = []
  const unsubscribe = model.subscribe(session, event => streamed.push(event))
  const id = (await model.view(session)).cells[0].id
  const run = await model.command(session, { action: 'runCell', id, source: 'raise ValueError("first")' })
  await assert.rejects(model.command(session, reference(run, 'error')), /finish/)
  await model.command(session, { action: 'updateCell', id, source: 'print("second")' })
  await model.command(session, { action: 'bindServer', server: REMOTE.url })
  resolve({ status: 'error', executionCount: 12, kernelId: 'kernel-first', outputs: [
    { kind: 'stream', name: 'stdout', text: 'other printed detail' },
    { kind: 'error', ename: 'ValueError', traceback: ['x'.repeat(3000), 'ValueError: bad batch'] },
  ] })
  await model.idle(session)
  unsubscribe()
  const settled = await model.view(session)
  const quote = reference(settled, 'error')
  const result = await model.command(session, quote)
  assert.ok(!result.notes.some(note => note.type === 'run-end'))
  const selected = result.notes.find(note => note.type === 'reference')
  assert.equal(selected.count, 12)
  assert.equal(selected.part, 'error')
  assert.doesNotMatch(JSON.stringify([settled, result, streamed, await model.exportDocument(session)]), /runContext/)
  model.dispose()
  const restored = connectedModel(connections, { activity: new NotebookActivity() })
  await restored.command(session, quote)
  const { preview } = restored.syncState(session, true)
  assert.match(preview, /server=http:\/\/local\.test:9003/)
  assert.match(preview, /kernel=kernel-first/)
  assert.match(preview, /In\[12\]/)
  assert.match(preview, /raise ValueError\("first"\)/)
  assert.match(preview, /current source differs/)
  assert.match(preview, /ValueError: bad batch/)
  assert.doesNotMatch(preview, /other printed detail|print\("second"\)|secret/)
  assert.ok(preview.length <= 6000)
  const cleared = await restored.command(session, { action: 'clearOutput', id })
  await assert.rejects(restored.command(session, reference(cleared, 'error')), /no error/)
  assert.match(restored.syncState(session, true).preview, /ValueError: bad batch/, 'selection is frozen until removed')
})

await check('agent and imported results quote text and describe images without embedding their payload', async () => {
  const session = 'quoted-output'
  const model = connectedModel(fakeConnections([LOCAL]), { activity: new NotebookActivity() })
  await model.command(session, { action: 'setSyncMode', mode: 'off' })
  const agent = model.beginAgentRun(session, 'df.head()')
  const result = agent.finish({ status: 'ok', server: REMOTE.url, outputs: [
    { kind: 'result', data: { 'text/html': '<table><tr><td>score</td><td>42</td></tr></table>' } },
    { kind: 'display', data: { 'image/png': 'cGF5bG9hZA==' } },
    { kind: 'display', data: { 'text/markdown': 'Sample ![](data:image/png;base64,c2VjcmV0)' } },
  ] })
  await model.command(session, reference(await model.view(session), 'output', result))
  assert.doesNotMatch(JSON.stringify(result), /runContext/)
  const { preview } = model.syncState(session, true)
  assert.match(preview, /server=http:\/\/remote\.test:9002/)
  assert.match(preview, /score 42/)
  assert.match(preview, /image\/png image/)
  assert.match(preview, /Sample/)
  assert.doesNotMatch(preview, /base64|cGF5bG9hZA|c2VjcmV0|<table>/)
  await model.command(session, { action: 'discardNotes' })
  const imported = await model.command(session, { action: 'importNotebook', document: { nbformat: 4, cells: [
    { cell_type: 'code', source: 'possibly_unrelated()', outputs: [{ output_type: 'stream', name: 'stdout', text: 'loaded' }] },
  ] } })
  await model.command(session, reference(imported, 'output'))
  const loaded = model.syncState(session, true).preview
  assert.match(loaded, /original source and execution environment are unknown/)
  assert.match(loaded, /loaded/)
  assert.doesNotMatch(loaded, /possibly_unrelated|local\.test/)
})

await check('an execution failure does not inherit a previous count or replace a selected result', async () => {
  const session = 'quoted-failure'
  const model = connectedModel(fakeConnections([LOCAL]), {
    activity: new NotebookActivity(),
    execute: async (_, code) => {
      if (code === 'next()') throw new Error('Server unavailable')
      return { status: 'ok', executionCount: 3, outputs: [{ kind: 'stream', name: 'stdout', text: 'first result' }] }
    },
  })
  const { id } = (await model.view(session)).cells[0]
  await model.command(session, { action: 'runCell', id, source: 'first()' })
  await model.idle(session)
  await model.command(session, reference(await model.view(session), 'output'))
  await model.command(session, { action: 'runCell', id, source: 'next()' })
  await model.idle(session)
  await model.command(session, reference(await model.view(session), 'error'))
  const { notes, preview } = model.syncState(session, true)
  assert.deepEqual(notes.map(n => [n.part, n.count]), [['output', 3], ['error', null]])
  assert.match(preview, /first result/)
  assert.match(preview, /Server unavailable/)
  assert.equal(preview.split('In[3]').length, 2)
})

await check('shared kernel selection guards the page, server and running desk, and leaves documents intact', async () => {
  const session = 'shared-selection'
  const recorder = noteRecorder()
  let kernel, entered, resume
  const model = connectedModel(fakeConnections([LOCAL, REMOTE]), {
    activity: recorder.activity, kernelInfo: async () => kernel,
  })
  const calls = []
  model.setKernelAction(async (action, owner, options) => {
    assert.equal(owner, session)
    assert.equal(options.server, LOCAL.url)
    calls.push(action)
    if (entered) await new Promise(resolve => { resume = resolve; entered() })
    options.guard()
    kernel = action === 'attachKernel' ? { id: options.kernelId, name: 'python3', shared: true, path: options.path } : undefined
  })
  try {
    const main = await model.view(session)
    const local = await model.command(session, { action: 'newNotebook', notebook: 'local' })
    await model.command(session, { action: 'closeNotebook', notebook: 'local', notebookId: local.notebookId })
    await model.command(session, { action: 'newNotebook', notebook: 'remote', server: REMOTE.url })
    const request = { action: 'attachKernel', notebookId: main.notebookId, server: main.server, kernelId: 'shared', path: 'lab.ipynb' }
    await assert.rejects(model.command(session, request), /changed/)
    const view = await model.command(session, { action: 'switchNotebook', notebook: 'main' })
    assert.deepEqual(view.kernelPages, ['main', 'local'])
    await assert.rejects(model.command(session, { ...request, server: REMOTE.url }), /changed/)
    await assert.rejects(model.command(session, { ...request, path: '' }), /Select a notebook/)
    const run = model.beginAgentRun(session, 'x = 1')
    await assert.rejects(model.command(session, request), /Wait for execution/)
    run.finish({ status: 'ok', outputs: [], executionCount: 1 })
    assert.deepEqual(calls, [])
    const ready = new Promise(resolve => { entered = resolve })
    const attaching = model.command(session, request)
    await ready
    await model.command(session, { action: 'switchNotebook', notebook: 'remote' })
    resume()
    await assert.rejects(attaching, /changed/)
    assert.equal(kernel, undefined)
    entered = undefined
    const before = await model.command(session, { action: 'switchNotebook', notebook: 'main' })
    const events = []
    model.subscribe(session, event => events.push(event.type))
    const attached = await model.command(session, request)
    assert.equal(attached.kernel.shared, true)
    assert.equal(attached.kernel.path, 'lab.ipynb')
    assert.deepEqual(attached.cells, before.cells)
    const detached = await model.command(session, { ...request, action: 'detachKernel' })
    assert.equal(detached.kernel, undefined)
    assert.deepEqual(detached.cells, before.cells)
    assert.deepEqual(events, ['notebook', 'notebook'])
    assert.deepEqual(recorder.notes.slice(-2).map(item => item.event.action), ['attachKernel', 'detachKernel'])
  } finally {
    model.dispose()
  }
})

await check('a shared JupyterLab path cannot be overwritten by pending, new or explicit DSH saves', async () => {
  const session = 'shared-file'
  const connections = fakeConnections([LOCAL])
  const writes = []
  let resolveSave, sharedPath
  const model = connectedModel(connections, {
    projects: {
      resolve: () => 'p',
      save: async (_, root, name) => {
        writes.push(name)
        if (writes.length === 1) await new Promise(resolve => { resolveSave = resolve })
        return { version: 'v' + writes.length }
      },
    },
    isSharedPath: (owner, server, path) => owner === session && server === LOCAL.url && path === sharedPath,
  })
  model.setKernelAction(async (action, _, { path }) => { sharedPath = path })
  try {
    const first = await model.view(session)
    const target = { notebookId: first.notebookId, server: first.server, root: 'p' }
    const attach = { ...target, action: 'attachKernel', kernelId: 'k', path: 'p/notebooks/main.ipynb' }
    const save = () => model.command(session, { ...target, action: 'saveRemote' })
    const saving = save()
    await assert.rejects(model.command(session, attach), /pending save/)
    resolveSave()
    assert.equal((await saving).remote.status, 'saved')
    const edit = () => model.command(session, { action: 'updateCell', id: first.cells[0].id, source: 'stay local' })
    assert.equal((await edit()).remote.status, 'pending')
    const attached = await model.command(session, attach)
    assert.equal(attached.remote.status, 'conflict')
    await assert.rejects(save(), /Save a copy/)
    assert.equal((await edit()).remote.status, 'conflict')
    const copy = await model.command(session, { ...target, action: 'saveRemote', copy: true })
    assert.equal(copy.remote.status, 'saved')
    assert.notEqual(copy.remote.path, attach.path)
    sharedPath = 'p/notebooks/other.ipynb'
    const other = await model.command(session, { action: 'newNotebook', notebook: 'other' })
    const blocked = await model.command(session, { ...target, notebookId: other.notebookId, action: 'saveRemote' })
    assert.equal(blocked.remote.status, 'conflict')
    assert.equal(writes.length, 2)
  } finally {
    model.dispose()
  }
})

await check('remote project selection survives reload, rejects stale actions and protects the original page', async () => {
  const session = 'remote-pages'
  const connections = fakeConnections([LOCAL, REMOTE])
  const writes = []
  let model
  const projects = {
    resolve: (id, server) => model.projectSelection(id, server) ?? 'default',
    prepare: async () => {},
    open: async () => ({ nbformat: 4, cells: [{ cell_type: 'code', source: 'remote()', outputs: [] }] }),
    save: async (server, root, name, document, version) => {
      writes.push({ server, root, name, document, version })
      return { version: 'v' + writes.length }
    },
  }
  model = connectedModel(connections, { projects })
  const first = await model.view(session)
  const target = { notebookId: first.notebookId, server: first.remote.server, root: 'default' }
  const set = path => model.command(session, { ...target, action: 'setProject', path })
  for (const path of ['../wrong', '/absolute', 'a/../b', 'a//b']) await assert.rejects(set(path))
  const moved = await set('analysis')
  assert.equal(moved.remote.root, 'analysis')
  await assert.rejects(set('stale'))
  target.root = 'analysis'
  const save = () => model.command(session, { ...target, action: 'saveRemote' })
  assert.equal((await save()).remote.status, 'saved')
  model.dispose()
  model = connectedModel(connections, { projects })
  assert.equal((await model.view(session)).remote.root, 'analysis')
  await save()
  assert.equal(writes[1].version, 'v1')
  const opened = await model.command(session, { ...target, action: 'openRemote', path: 'example.ipynb' })
  assert.equal(opened.cells[0].source, 'remote()')
  assert.notEqual(opened.notebookId, first.notebookId)
  assert.equal(opened.remote.status, 'local')
  await assert.rejects(save())
  const previous = await model.command(session, { action: 'switchNotebook', notebook: first.notebook })
  assert.equal(previous.cells[0].id, first.cells[0].id)
  assert.equal(writes.length, 2)
  model.dispose()
})

await check('remote failure leaves the local mirror recoverable', async () => {
  const session = 'offline-project'
  const connections = fakeConnections([LOCAL])
  const projects = { resolve: () => 'p', save: async () => { throw new Error('offline') } }
  const model = connectedModel(connections, { projects })
  const view = await model.view(session)
  await model.command(session, { action: 'updateCell', id: view.cells[0].id, source: 'local_only' })
  const failed = await model.command(session, { action: 'saveRemote', server: view.remote.server, root: 'p', notebookId: view.notebookId })
  assert.equal(failed.remote.status, 'error')
  model.dispose()
  const restored = connectedModel(connections, { projects })
  assert.equal((await restored.view(session)).cells[0].source, 'local_only')
  restored.dispose()
})

await check('the view names the page server, the default and every connection', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  try {
    const view = await model.view('multi-fields')
    assert.equal(view.server, 'http://local.test:9003', 'a fresh page follows the default connection')
    assert.equal(view.serverUrl, 'http://local.test:9003')
    assert.equal(view.serverConnected, true)
    assert.equal(view.defaultServer, 'http://local.test:9003')
    assert.equal(view.configured, true)
    assert.deepEqual(view.servers.map((entry) => entry.key), ['http://local.test:9003', 'http://remote.test:9002'])
    const remote = view.servers[1]
    assert.equal(remote.label, 'remote.test:9002', 'the label drops the scheme')
    assert.equal(remote.authMode, 'password')
    assert.equal(remote.hasCredentials, true)
    assert.equal(remote.default, false)
    // The registry entry carries the credentials; the view is the browser's.
    assert.equal(JSON.stringify(view).includes('local-secret'), false)
    assert.equal(JSON.stringify(view).includes('remote-secret'), false)
  } finally {
    model.dispose()
  }
})

await check('without any connection the page still renders and names no server', async () => {
  const model = new Notebooks({ directory, execute: fake.runtime.execute, kernelInfo: async () => undefined })
  try {
    const view = await model.view('multi-none')
    assert.equal(view.server, null)
    assert.equal(view.serverUrl, null)
    assert.equal(view.serverConnected, false)
    assert.equal(view.defaultServer, null)
    assert.equal(view.configured, false)
    assert.deepEqual(view.servers, [])
    assert.ok(view.cells.length > 0, 'not being connected is not a reason to hide the notebook')
    assert.equal(model.snapshot('multi-none').server, null)
    assert.equal(model.activeServer('multi-none'), undefined)
    assert.doesNotMatch(model.outline('multi-none'), /running on/)
  } finally {
    model.dispose()
  }
})

await check('each page runs its code on the server it is bound to', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  const session = 'multi-run'
  try {
    const main = await model.view(session)
    await model.command(session, { action: 'updateCell', id: main.cells[0].id, source: 'a = 1' })
    await model.command(session, { action: 'runCell', id: main.cells[0].id })
    await model.idle(session)
    const second = await model.command(session, { action: 'newNotebook', server: REMOTE.url })
    assert.equal(second.server, 'http://remote.test:9002', 'a page opened on a server is bound to it')
    await model.command(session, { action: 'updateCell', id: second.cells[0].id, source: 'b = 2' })
    await model.command(session, { action: 'runCell', id: second.cells[0].id })
    await model.idle(session)
    const runs = fake.runs.filter((run) => run.sessionId === session)
    assert.deepEqual(
      runs.map((run) => run.server),
      ['http://local.test:9003', 'http://remote.test:9002'],
      'code must run on the page\'s server, not on whatever the default is',
    )
    // The header's kernel status is asked from the same server, or it would describe another host.
    const asked = fake.kernelQueries.filter((query) => query.sessionId === session).map((query) => query.server)
    assert.ok(asked.includes('http://local.test:9003'))
    assert.ok(asked.includes('http://remote.test:9002'))
    // Switching back leaves the first page on its own server.
    const back = await model.command(session, { action: 'switchNotebook', notebook: 'main' })
    assert.equal(back.server, 'http://local.test:9003')
  } finally {
    model.dispose()
  }
})

await check('a new page accepts a server, and an unknown one is refused without opening a page', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  const session = 'multi-new'
  try {
    await model.view(session)
    // A URL spelling (`/lab`, the address the user typed) resolves to the connection's key.
    const bound = await model.command(session, { action: 'newNotebook', server: 'http://remote.test:9002/lab' })
    assert.equal(bound.server, 'http://remote.test:9002')
    assert.equal(bound.serverConnected, true)
    const pages = bound.notebooks.length
    await assert.rejects(
      () => model.command(session, { action: 'newNotebook', server: 'http://typo.test:9009' }),
      /not a connected Jupyter server/,
    )
    const after = await model.view(session)
    assert.equal(after.notebooks.length, pages, 'a refused server must not leave a stray page')
    assert.equal(after.notebook, bound.notebook)
    // A page opened without a server inherits the page it was opened from.
    const inherited = await model.command(session, { action: 'newNotebook' })
    assert.equal(inherited.server, 'http://remote.test:9002')
  } finally {
    model.dispose()
  }
})

await check('binding a page announces it, notes the URL and never leaks a credential', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const recorder = noteRecorder()
  const model = connectedModel(connections, { activity: recorder.activity })
  const session = 'multi-bind'
  const events = []
  try {
    await model.view(session)
    model.subscribe(session, (event) => events.push(event))
    const view = await model.command(session, { action: 'bindServer', server: REMOTE.url })
    assert.equal(view.server, 'http://remote.test:9002')
    assert.equal(view.serverUrl, 'http://remote.test:9002')
    assert.equal(view.serverConnected, true)
    assert.match(view.message, /this notebook now runs on http:\/\/remote\.test:9002/)
    const changed = events.filter((event) => event.type === 'notebook')
    assert.equal(changed.length, 1, 'the client re-reads the whole view when the connection changes')
    assert.equal(changed[0].notebook, 'main')
    assert.equal(changed[0].server, 'http://remote.test:9002')
    const note = recorder.notes.at(-1).event
    assert.equal(note.type, 'bindServer')
    assert.equal(note.url, 'http://remote.test:9002')
    assert.equal(JSON.stringify({ view, events, notes: recorder.notes }).includes('remote-secret'), false)
    // A key that is not connected is refused and leaves the binding alone.
    await assert.rejects(
      () => model.command(session, { action: 'bindServer', server: 'http://typo.test:9009' }),
      /not a connected Jupyter server/,
    )
    assert.equal((await model.view(session)).server, 'http://remote.test:9002')
    await assert.rejects(() => model.command(session, { action: 'bindServer' }), /binding needs a server/)
  } finally {
    model.dispose()
  }
})

await check('binding while a sequence runs stops it instead of reporting into another host', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const sequence = []
  let open = () => {}
  let gate = Promise.resolve()
  const model = new Notebooks({
    directory,
    execute: async (_sessionId, code) => {
      sequence.push(code)
      await gate
      return { status: 'ok', executionCount: sequence.length, durationMs: 1, outputs: [] }
    },
    kernelInfo: async () => undefined,
    servers: connections.servers,
    connectServer: connections.connectServer,
    forgetServer: connections.forgetServer,
  })
  const session = 'multi-bind-stop'
  try {
    const first = await model.view(session)
    await model.command(session, { action: 'updateCell', id: first.cells[0].id, source: 'one()' })
    await model.command(session, { action: 'addCell', source: 'two()' })
    sequence.length = 0
    gate = new Promise((resolve) => { open = resolve })
    const settled = whenSettled(model, session)
    const running = model.runAll(session)
    await new Promise((resolve) => setImmediate(resolve))
    const bound = await model.command(session, { action: 'bindServer', server: REMOTE.url })
    assert.equal(bound.server, 'http://remote.test:9002')
    open()
    await settled
    assert.deepEqual(sequence, ['one()'], 'the next cell must not start on the new server')
    assert.equal(model.isRunningAll(session), false, 'the stop button is gone once the running cell settles')
    assert.equal(await running, true)
  } finally {
    model.dispose()
  }
})

await check('connectServer adds and probes a connection, and no secret reaches the panel', async () => {
  const connections = fakeConnections([LOCAL])
  const recorder = noteRecorder()
  const model = connectedModel(connections, { activity: recorder.activity })
  const session = 'multi-connect'
  const events = []
  try {
    await model.view(session)
    model.subscribe(session, (event) => events.push(event))
    const view = await model.command(session, {
      action: 'connectServer',
      url: 'http://new.test:9005/lab',
      token: 'new-secret',
    })
    assert.deepEqual(connections.probes.map((patch) => patch.url), ['http://new.test:9005/lab'])
    assert.equal(connections.probes[0].token, 'new-secret', 'the host is the only one that gets the token')
    assert.deepEqual(view.servers.map((entry) => entry.key), ['http://local.test:9003', 'http://new.test:9005'])
    assert.equal(view.server, 'http://local.test:9003', 'adding a connection does not move the default page')
    assert.match(view.message, /connected to http:\/\/new\.test:9005 \(token auth\); 2 kernelspec\(s\)/)
    assert.equal(events.filter((event) => event.type === 'notebook').length, 1, 'every window re-reads the view')
    const note = recorder.notes.at(-1).event
    assert.equal(note.type, 'connectServer')
    assert.equal(note.url, 'http://new.test:9005')
    assert.equal(note.authMode, 'token')
    assert.equal(JSON.stringify({ view, events, notes: recorder.notes }).includes('new-secret'), false)
    // Password auth: username and kernel name travel too, and the mode is reported as such.
    const password = await model.command(session, {
      action: 'connectServer',
      url: 'http://pw.test:9006',
      password: 'pw-secret',
      username: 'me',
      kernelName: 'ir',
    })
    assert.equal(connections.probes[1].password, 'pw-secret')
    assert.equal(connections.probes[1].username, 'me')
    assert.equal(connections.probes[1].kernelName, 'ir')
    assert.match(password.message, /\(password auth\)/)
    assert.equal(JSON.stringify(password).includes('pw-secret'), false)
    // A deployment behind an SSO/access proxy: the pasted Cookie header is the credential, and it
    // must be handed to the host while never coming back in the view, the events or a note.
    const proxied = await model.command(session, {
      action: 'connectServer',
      url: 'https://sso.test:9007/lab',
      cookie: 'accessproxy_session=abc; _xsrf=xsrf-value',
    })
    assert.equal(connections.probes[2].cookie, 'accessproxy_session=abc; _xsrf=xsrf-value')
    assert.match(proxied.message, /\(cookie auth\)/)
    assert.ok(proxied.servers.some((entry) => entry.key === 'https://sso.test:9007' && entry.authMode === 'cookie'),
      'the connection list must show the proxy-cookie connection')
    const proxiedJson = JSON.stringify({ view: proxied, events, notes: recorder.notes })
    assert.equal(proxiedJson.includes('accessproxy_session'), false, 'a proxy cookie reached the panel')
    assert.equal(proxiedJson.includes('xsrf-value'), false, 'an XSRF value reached the panel')
    await assert.rejects(() => model.command(session, { action: 'connectServer' }), /needs a server url/)
  } finally {
    model.dispose()
  }
})

await check('a connection name reaches the view, the note and the event, and is not a credential', async () => {
  const connections = fakeConnections([LOCAL])
  const recorder = noteRecorder()
  const model = connectedModel(connections, { activity: recorder.activity })
  const session = 'named-connection'
  try {
    await model.view(session)
    const view = await model.command(session, {
      action: 'connectServer',
      url: 'http://named.test:9008/lab',
      password: 'named-secret',
      name: 'GPU box',
    })
    assert.equal(connections.probes.at(-1).name, 'GPU box')
    const entry = view.servers.find((server) => server.key === 'http://named.test:9008')
    assert.equal(entry.name, 'GPU box', 'the picker needs the name in the describe list')
    assert.equal(recorder.notes.at(-1).event.name, 'GPU box')
    // Binding and forgetting name the same connection, so the model does not have to map a URL.
    await model.command(session, { action: 'bindServer', server: 'http://named.test:9008' })
    assert.equal(recorder.notes.at(-1).event.name, 'GPU box')
    await model.command(session, { action: 'forgetServer', server: 'http://named.test:9008' })
    assert.equal(recorder.notes.at(-1).event.name, 'GPU box')
    // A name is a label; the password still never leaves the host.
    assert.equal(JSON.stringify({ view, notes: recorder.notes }).includes('named-secret'), false)
  } finally {
    model.dispose()
  }
})

await check('a connection that fails its probe is reported and changes nothing', async () => {
  const connections = fakeConnections([LOCAL])
  const recorder = noteRecorder()
  const model = connectedModel(connections, { activity: recorder.activity })
  const session = 'multi-connect-fail'
  const events = []
  try {
    await model.view(session)
    model.subscribe(session, (event) => events.push(event))
    connections.state.failProbe = true
    await assert.rejects(
      () => model.command(session, { action: 'connectServer', url: 'http://typo.test:9009', token: 'nope' }),
      /authentication failed/,
    )
    assert.deepEqual((await model.view(session)).servers.map((entry) => entry.key), ['http://local.test:9003'])
    assert.equal(events.length, 0, 'a failed add is not a notebook change')
    assert.equal(recorder.notes.length, 0, 'a failed add is not something the user did to the notebook')
    assert.equal(JSON.stringify(recorder.notes).includes('nope'), false)
  } finally {
    model.dispose()
  }
})

await check('forgetting a connection leaves its page visible, marked not connected, and a run fails readably', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const recorder = noteRecorder()
  const model = new Notebooks({
    directory,
    // A stand-in for the runtime: executing on a connection that is gone fails the way the host does.
    execute: async (_sessionId, code, options) => {
      const known = connections.servers().servers.some((entry) => entry.key === options?.server)
      if (options?.server !== undefined && !known) {
        throw new Error(`jupyter server ${options.server} is not configured; add it in the panel or with jupyter_connect`)
      }
      return { status: 'ok', executionCount: 1, durationMs: 1, outputs: [{ kind: 'stream', name: 'stdout', text: `${code}\n` }] }
    },
    kernelInfo: async () => undefined,
    servers: connections.servers,
    connectServer: connections.connectServer,
    forgetServer: connections.forgetServer,
    activity: recorder.activity,
  })
  const session = 'multi-forget'
  const events = []
  try {
    await model.view(session)
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
    model.subscribe(session, (event) => events.push(event))
    const view = await model.command(session, { action: 'forgetServer', server: REMOTE.url })
    assert.equal(view.server, 'http://remote.test:9002', 'the page keeps the key it was bound to')
    assert.equal(view.serverUrl, 'http://remote.test:9002')
    assert.equal(view.serverConnected, false, 'the page still renders, marked not connected')
    assert.deepEqual(view.servers.map((entry) => entry.key), ['http://local.test:9003'])
    assert.equal(view.defaultServer, 'http://local.test:9003', 'the default moves to a connection that exists')
    assert.match(view.message, /disconnected from http:\/\/remote\.test:9002/)
    assert.ok(view.cells.length >= 1)
    assert.equal(events.filter((event) => event.type === 'notebook').length, 1)
    const note = recorder.notes.at(-1).event
    assert.equal(note.type, 'forgetServer')
    assert.equal(note.url, 'http://remote.test:9002')
    assert.equal(JSON.stringify({ view, events, notes: recorder.notes }).includes('remote-secret'), false)
    // A run on the forgotten server is a readable error on the cell, never a silent fallback.
    await model.command(session, { action: 'runCell', id: view.cells[0].id, source: 'print(1)' })
    await model.idle(session)
    const ran = (await model.view(session)).cells[0]
    assert.equal(ran.status, 'error')
    assert.match(ran.error, /is not configured/)
    // The model-facing summaries keep naming the host the page belongs to.
    assert.equal(model.snapshot(session).server, 'http://remote.test:9002')
    assert.match(model.outline(session), /bound to http:\/\/remote\.test:9002 \(not connected\)/)
  } finally {
    model.dispose()
  }
})

await check('snapshot and outline name the server the page runs on', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  const session = 'multi-naming'
  try {
    const first = await model.view(session)
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
    await model.command(session, { action: 'updateCell', id: first.cells[0].id, source: 'import pandas as pd' })
    const snapshot = model.snapshot(session)
    assert.equal(snapshot.server, 'http://remote.test:9002')
    assert.equal(snapshot.notebook, 'main')
    const outline = model.outline(session)
    assert.match(outline, /running on http:\/\/remote\.test:9002/)
    assert.match(outline, /import pandas as pd/)
  } finally {
    model.dispose()
  }
})

await check('activeServer names the page connection without opening a desk', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const model = connectedModel(connections)
  const session = 'multi-active'
  try {
    assert.equal(model.activeServer('never-opened'), undefined)
    assert.equal(model.size, 0, 'a peek must not create a session')
    await model.view(session)
    assert.deepEqual(model.activeServer(session), {
      key: 'http://local.test:9003',
      url: 'http://local.test:9003',
      connected: true,
    })
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
    assert.equal(model.activeServer(session).key, 'http://remote.test:9002')
    await model.command(session, { action: 'forgetServer', server: REMOTE.url })
    assert.deepEqual(model.activeServer(session), {
      key: 'http://remote.test:9002',
      url: 'http://remote.test:9002',
      connected: false,
    })
  } finally {
    model.dispose()
  }
})

await check('switching or opening a page reports the server when it changes', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const recorder = noteRecorder()
  const model = connectedModel(connections, { activity: recorder.activity })
  const session = 'multi-page-notes'
  try {
    await model.view(session)
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
    await model.command(session, { action: 'newNotebook' })
    let note = recorder.notes.at(-1).event
    assert.equal(note.type, 'newNotebook')
    assert.equal(note.server, 'http://remote.test:9002', 'a new page inherits the bound server')
    assert.equal(note.previousServer, 'http://remote.test:9002')
    await model.command(session, { action: 'bindServer', server: LOCAL.url })
    await model.command(session, { action: 'switchNotebook', notebook: 'main' })
    note = recorder.notes.at(-1).event
    assert.equal(note.type, 'switchNotebook')
    assert.equal(note.server, 'http://remote.test:9002', 'the note carries the target page\'s server URL')
    assert.equal(note.previousServer, 'http://local.test:9003', 'and the page it came from, so the change is visible')
    assert.equal(JSON.stringify(recorder.notes).includes('remote-secret'), false)
  } finally {
    model.dispose()
  }
})

await check('a page binding survives the mirror, and a mirror without one follows the default', async () => {
  const connections = fakeConnections([LOCAL, REMOTE])
  const session = 'multi-mirror'
  const model = connectedModel(connections)
  try {
    const view = await model.view(session)
    await model.command(session, { action: 'updateCell', id: view.cells[0].id, source: 'kept = 1' })
    let raw = JSON.parse(readFileSync(path.join(directory, `${session}.json`), 'utf8'))
    assert.equal(raw.notebooks.main.server, null, 'a page that follows the default stores null')
    await model.command(session, { action: 'bindServer', server: REMOTE.url })
  } finally {
    model.dispose()
  }
  const raw = JSON.parse(readFileSync(path.join(directory, `${session}.json`), 'utf8'))
  assert.equal(raw.notebooks.main.server, 'http://remote.test:9002')
  const reopened = connectedModel(connections)
  try {
    const view = await reopened.view(session)
    assert.equal(view.server, 'http://remote.test:9002', 'the binding must not be lost on reload')
    assert.equal(view.serverConnected, true)
  } finally {
    reopened.dispose()
  }
  // A mirror written before servers were bindable has no `server`: the page follows the default.
  const legacy = 'multi-legacy-binding'
  writeFileSync(path.join(directory, `${legacy}.json`), JSON.stringify({
    cells: [{ id: 'legacy-1', kind: 'code', source: 'legacy = True', origin: 'user', outputs: [], status: 'idle', executionCount: null, durationMs: null, error: null, rev: 1 }],
    path: null,
    revision: 3,
  }))
  const fromLegacy = connectedModel(connections)
  try {
    const view = await fromLegacy.view(legacy)
    assert.equal(view.server, 'http://local.test:9003', 'a mirror with no binding follows the default')
    assert.equal(view.serverUrl, 'http://local.test:9003')
    assert.equal(view.cells[0].source, 'legacy = True')
  } finally {
    fromLegacy.dispose()
  }
})

console.log('\nhttp route')

const registered = []
/** A Connection service that records the routes registered against it. */
const fakeConnection = { fetch: { register: (route) => { registered.push(route); return () => {} } } }
/** A child context shaped like the one `ctx.inject` hands a callback. */
const childContext = (connection) => ({
  connection,
  effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
})
const states = []

await check('the route registers when Connection arrives later, not only at mount', () => {
  // The real bug this guards: on a cold boot `connection` is gated behind its own inject, so it is
  // absent when a later plugin mounts. A one-shot `ctx.get('connection')` silently registered
  // nothing and the panel answered 404 forever.
  const routes = []
  const seen = []
  let deliver
  const ctx = { inject: (deps, callback) => { deliver = callback } }
  registerNotebookRoutes(ctx, { notebooks, connectionInfo: () => ({ configured: true }), onState: (state) => seen.push(state) })
  assert.equal(routes.length, 0, 'nothing may register before the service exists')
  assert.deepEqual(seen, [], 'a pending registration reports nothing yet')

  deliver(childContext({ fetch: { register: (route) => { routes.push(route); return () => {} } } }))
  assert.equal(routes.length, 5)
  assert.deepEqual(routes.map((entry) => entry.path).sort(), [TASK_ROUTE, ASSET_ROUTE, DOWNLOAD_ROUTE, NOTEBOOK_ROUTE, STREAM_ROUTE].sort())
  assert.deepEqual(seen, ['registered'])
})
await check('a headless profile reports the panel as unavailable instead of throwing', () => {
  const seen = []
  let deliver
  registerNotebookRoutes({ inject: (deps, callback) => { deliver = callback } }, {
    notebooks,
    connectionInfo: () => ({}),
    onState: (state) => seen.push(state),
  })
  deliver(childContext(undefined))
  assert.deepEqual(seen, ['unavailable'])
})

// The main context, with the service already present.
const assets = new AssetStore({ directory: path.join(directory, 'assets-route') })
registerNotebookRoutes(
  { inject: (deps, callback) => { callback(childContext(fakeConnection)) } },
  {
    notebooks,
    assets,
    connectionInfo: () => ({ configured: true, url: 'http://example.test' }),
    onState: (state) => states.push(state),
  },
)
const route = registered.find((entry) => entry.path === NOTEBOOK_ROUTE)
const streamRoute = registered.find((entry) => entry.path === STREAM_ROUTE)
const assetRoute = registered.find((entry) => entry.path === ASSET_ROUTE)
const downloadRoute = registered.find((entry) => entry.path === DOWNLOAD_ROUTE)

await check('task inventory stays on the selected server and commands reject stale or unconfirmed targets', async () => {
  const session = 'task-index'
  const connections = fakeConnections([LOCAL, REMOTE])
  const desk = connectedModel(connections)
  const first = await desk.view(session)
  await desk.command(session, { action: 'updateCell', id: first.cells[0].id, source: 'private_code()' })
  await desk.command(session, { action: 'newNotebook', server: REMOTE.url })
  desk.dispose()
  const model = connectedModel(connections)
  const runtime = {
    servers: () => connections.servers().servers,
    client: () => ({ listKernels: async () => [{ id: 'k', name: 'python3', execution_state: 'idle' }],
      kernelspecs: async () => ['python3'], json: async () => [
        { kernel: { id: 'k' }, path: 'lab.ipynb' }, { type: 'console', kernel: { id: 'k' }, path: 'console.ipynb' },
      ] }),
    taskBindings: () => new Map(),
  }
  const tasks = new JupyterTasks(runtime, model)
  const server = LOCAL.url
  const data = await tasks.list(server)
  const rows = data.pages.filter(page => page.session === session)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].active, false)
  assert.equal(rows[0].count, 1)
  assert.deepEqual(data.kernels[0].paths, ['lab.ipynb', 'console.ipynb'])
  assert.deepEqual(data.kernels[0].notebookPaths, ['lab.ipynb'])
  const params = new URLSearchParams({ server, session, notebookId: rows[0].notebookId })
  const preview = await tasks.preview(params)
  assert.equal(preview.live, false)
  assert.equal(preview.cells[0].source, 'private_code()')
  params.set('server', REMOTE.url)
  await assert.rejects(tasks.preview(params), /unavailable/)
  params.set('server', server)
  params.set('notebookId', 'unknown')
  await assert.rejects(tasks.preview(params), /unavailable/)
  assert.doesNotMatch(JSON.stringify(data), /private_code|local-secret|remote-secret/)
  await assert.rejects(tasks.command({ action: 'shutdown', server, kernelId: 'k' }), /Confirm/)
  await assert.rejects(tasks.command({ action: 'run', server, ...rows[0], revision: -1, confirm: true }), /changed/)
  await assert.rejects(tasks.command({ action: 'run', server, ...rows[0] }), /Confirm/)
  await assert.rejects(tasks.command({ action: 'interrupt', server, ...rows[0], kernelId: 'k', confirm: true }), /ended/)
  assert.equal(model.snapshot(session).total, 0, 'inventory and preview must not instantiate the desk')
  await tasks.command({ action: 'open', server, session, notebookId: rows[0].notebookId })
  assert.equal(model.taskPages(server).find(row => row.session === session).active, true)
  model.dispose()
})

await check('manager route lists and updates connections without a session or a kernel request', async () => {
  const registry = fakeConnections()
  const model = connectedModel(registry)
  const tasks = new JupyterTasks({
    servers: () => registry.servers().servers,
    connectServer: registry.connectServer,
    removeServer: registry.forgetServer,
  }, model)
  const entries = []
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: def => entries.push(def) } })) },
    { notebooks: model, tasks })
  const route = entries.find(entry => entry.path === TASK_ROUTE)
  const request = async command => {
    const options = command && { method: 'POST', body: JSON.stringify(command) }
    const response = await route.fetch(new Request('http://localhost' + TASK_ROUTE + '?connections=1', options))
    return response.json()
  }
  try {
    assert.deepEqual(await request(), { servers: [] })
    const result = await request({ action: 'connectServer', url: LOCAL.url, token: 'private-token', kernelName: 'ignored' })
    assert.deepEqual(result, { ok: true, server: LOCAL.url })
    assert.deepEqual(registry.probes, [{ url: LOCAL.url, token: 'private-token' }])
    assert.doesNotMatch(JSON.stringify(await request()), /private-token/)
    registry.state.failProbe = true
    assert.match((await request({ action: 'connectServer', url: LOCAL.url, name: 'bad' })).error, /401/)
    assert.equal((await request()).servers.length, 1)
    assert.ok((await request({ action: 'forgetServer', server: LOCAL.url, confirm: true })).ok)
    assert.deepEqual(await request(), { servers: [] })
  } finally { model.dispose() }
})

await check('discovery checks only live local records and resolves the chosen token on explicit add', async () => {
  const savedDir = process.env.JUPYTER_RUNTIME_DIR
  const dir = mkdtempSync(path.join(directory, 'runtime-'))
  const record = path.join(dir, `jpserver-${process.pid}.json`)
  const legacy = path.join(dir, `nbserver-${process.pid}.json`)
  const registry = fakeConnections()
  const model = connectedModel(registry)
  const tasks = new JupyterTasks({
    servers: () => registry.servers().servers,
    connectServer: registry.connectServer,
  }, model)
  const routes = []
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: def => routes.push(def) } })) },
    { notebooks: model, tasks })
  const route = routes.find(item => item.path === TASK_ROUTE)
  const request = async (query, body) => {
    const options = body && { method: 'POST', body: JSON.stringify(body) }
    const response = await route.fetch(new Request('http://localhost' + TASK_ROUTE + query, options))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  const calls = []
  const peer = createServer((req, res) => {
    calls.push([req.url, req.headers.authorization, req.headers.cookie])
    res.end(req.url === '/wrong/api' ? '<html>' : '{"version":"2.0.0"}')
  })
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve))
  process.env.JUPYTER_RUNTIME_DIR = dir
  try {
    const port = peer.address().port
    const url = 'http://127.0.0.1:' + port + '/prefix'
    const info = { pid: process.pid, hostname: '0.0.0.0', port, secure: false, base_url: '/prefix/',
      url: 'http://machine.invalid/?token=private', token: 'private', root_dir: '/private/home' }
    const discover = async () => (await request('?discover=1')).candidates
    writeFileSync(record, '{')
    writeFileSync(legacy, JSON.stringify({ ...info, hostname: 'remote.example' }))
    const dead = path.join(dir, 'jpserver-2147483647.json')
    writeFileSync(dead, JSON.stringify({ ...info, pid: 2147483647 }))
    assert.deepEqual(await discover(), [])
    assert.deepEqual(calls, [])
    assert.ok(readdirSync(dir).includes(path.basename(dead)), 'stale files belong to Jupyter')

    writeFileSync(record, JSON.stringify(info))
    writeFileSync(legacy, JSON.stringify({ ...info, base_url: '/wrong/' }))
    assert.deepEqual(await request('?connections=1'), { servers: [] })
    assert.deepEqual(calls, [])
    const candidates = await discover()
    const [{ id }] = candidates
    assert.deepEqual(candidates, [{ id, port, url, authMode: 'token', added: false }])
    assert.doesNotMatch(JSON.stringify(candidates), /private|machine|root_dir/)
    assert.deepEqual(calls.sort(), [['/prefix/api', undefined, undefined], ['/wrong/api', undefined, undefined]])
    assert.deepEqual(registry.probes, [])

    const add = { action: 'connectServer', url, name: 'Analysis', localId: id, useLocalToken: true }
    assert.ok((await request('', { ...add, url: 'https://remote.example' })).error)
    assert.ok((await request('', { ...add, localId: 'forged' })).error)
    writeFileSync(legacy, JSON.stringify({ ...info, token: 'stale' }))
    const later = new Date(Date.now() + 10000)
    utimesSync(legacy, later, later)
    assert.ok((await request('', add)).error, 'a replacement on the same port requires a fresh choice')
    utimesSync(legacy, 1, 1)
    assert.deepEqual(await discover(), candidates, 'only the most recent matching record is offered')
    assert.deepEqual(registry.probes, [])
    registry.state.failProbe = true
    const failure = await request('', add)
    assert.ok(failure.error)
    assert.doesNotMatch(JSON.stringify(failure), /private/)
    assert.deepEqual(tasks.connections(), { servers: [] })
    registry.state.failProbe = false
    assert.deepEqual(await request('', add), { ok: true, server: url })
    assert.deepEqual(registry.probes, [{ url, token: 'private', name: 'Analysis' }])
    assert.equal((await discover())[0].added, true)
    assert.ok((await request('', add)).error)
    assert.equal(registry.probes.length, 1)

    rmSync(record)
    writeFileSync(legacy, JSON.stringify({ ...info, token: '', hostname: 'localhost', base_url: '/other/' }))
    assert.ok((await request('', add)).error)
    const [other] = await discover()
    assert.equal(other.authMode, 'password')
    await registry.connectServer({ url: other.url.replace('127.0.0.1', 'localhost'), password: 'private' })
    assert.equal((await discover())[0].added, true, 'a saved localhost spelling is marked as added')
  } finally {
    if (savedDir === undefined) delete process.env.JUPYTER_RUNTIME_DIR
    else process.env.JUPYTER_RUNTIME_DIR = savedDir
    model.dispose()
    await new Promise(resolve => peer.close(resolve))
  }
})

await check('task preview route pages through live output without contacting the kernel or changing cells', async () => {
  const model = connectedModel(fakeConnections([LOCAL]))
  const session = 'preview-stream'
  const server = LOCAL.url
  const { notebookId } = await model.view(session)
  for (let i = 0; i < 19; i++) await model.command(session, { action: 'addCell', source: 'pass' })
  const run = model.beginAgentRun(session, 'x'.repeat(10000))
  const entries = []
  const tasks = new JupyterTasks({ servers: () => [{ key: server }] }, model)
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: def => entries.push(def) } })) },
    { notebooks: model, tasks })
  const task = entries.find(entry => entry.path === TASK_ROUTE)
  const preview = async offset => {
    const params = new URLSearchParams({ session, notebookId, server, offset, preview: '1' })
    const response = await task.fetch(new Request('http://localhost' + TASK_ROUTE + '?' + params))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  try {
    assert.equal((await preview('0')).cells.length, 20)
    const second = await preview('running')
    assert.equal(second.start, 20)
    assert.equal(second.running, 20)
    assert.equal(second.cells[0].clipped, true)
    assert.equal(second.cells[0].source.length, 8192)
    run.onOutput({ kind: 'stream', name: 'stdout', text: 'y'.repeat(20000) })
    const live = await preview('20')
    assert.equal(live.cells[0].outputs[0].text.length, 16384)
    assert.equal((await model.view(session)).cells.at(-1).source.length, 10000)
  } finally {
    run.fail(new Error('finished'))
    model.dispose()
  }
})

await check('the registered route carries the panel protocol', () => {
  assert.equal(registered.length, 5)
  assert.deepEqual([...route.methods].sort(), ['GET', 'POST'])
  assert.equal(route.requestBody, 'buffered')
  assert.deepEqual([...streamRoute.methods], ['GET'])
  assert.deepEqual([...assetRoute.methods], ['GET'])
  assert.deepEqual([...downloadRoute.methods], ['GET'])
  // The `/api` carrier streams the body of a route that declares no `requestBody`, and a GET
  // Request with a body throws inside the carrier — the browser gets 400 before the handler runs.
  // That is what broke images and the output stream while commands kept working, so every route
  // must declare a body mode the carrier accepts.
  for (const entry of registered) {
    assert.ok(entry.requestBody === 'buffered' || entry.requestBody === 'streaming',
      `${entry.path} declares no requestBody: the carrier's streaming default answers GET with 400`)
  }
  assert.deepEqual(states, ['registered'])
})

const get = async (query) => await route.fetch(new Request(`http://127.0.0.1:19387${NOTEBOOK_ROUTE}?${query}`, { method: 'GET' }))
const post = async (body) => await route.fetch(new Request(`http://127.0.0.1:19387${NOTEBOOK_ROUTE}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}))

await check('variable and table probes reject invalid identifiers, oversized requests and malformed replies', () => {
  for (const options of [{ name: 'df.head()' }, { name: 'df\n' }, { from: 0 }, { count: 51 }, { columnCount: 17 },
    { columnFrom: -1 }, { sortColumn: 0 }, { direction: 'up' }, { filterColumn: 1.2 }, { search: '界'.repeat(129) }]) {
    assert.throws(() => tableQuery({ name: 'df', ...options }))
  }
  assert.throws(() => variableQuery({ search: [1] }))
  const reply = data => "'" + Buffer.from(JSON.stringify(data)).toString('hex') + "'"
  const variable = { name: 'x', type: 'DataFrame' }
  for (const patch of [{ name: 1 }, { type: null }, { columns: [], dtypes: ['int'] }, { preview: [[{}]] },
    { dtype: [] }, { shape: [1, -2] }, { preview: 'hidden' }]) {
    const answer = reply({ variables: [{ ...variable, ...patch }], total: 1 })
    assert.throws(() => readVariables(answer, 12000), /No valid variable data/)
  }
  const good = { shape: [9, 1], total: 2, from: 1, columnFrom: 1, columns: ['x'], dtypes: ['int64'],
    rows: [['2'], [null]], index: ['A', 'B'] }
  assert.deepEqual(readTable(reply(good), 2048), { status: 'ok', table: good })
  for (const patch of [{ columns: [] }, { dtypes: [{}] }, { index: [0, 1] }, { rows: [['X'], [{}]] },
    { total: 0 }, { nextFrom: 1 }, { shape: [null, 0] }, { rows: [[]] }]) {
    assert.throws(() => readTable(reply({ ...good, ...patch }), 2048))
  }
  assert.throws(() => readTable(reply(good), 40))
  assert.throws(() => readTable('malformed private result', 2048), error => !error.message.includes('private result'))
})

await check('profiles take a bounded window and a single identifier, never a Python expression or custom sample', () => {
  for (const patch of [{ name: 'df.head()' }, { name: undefined }, { name: 'x\n' }, { columnFrom: 0 },
    { columnCount: 13 }, { columnCount: 0 }, { columnCount: '3' }, { compareColumn: 1.5 },
    { compareColumn: false }, { compareColumn: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => profileQuery({ name: 'df', ...patch }))
  }
  const query = profileQuery({ name: '质量表', columnFrom: 3, columnCount: 12, compareColumn: 1,
    maxRows: 999999, search: 'sensitive', code: 'do_not_eval()' }, 1200)
  assert.equal(query.budget, 1200)
  assert.doesNotMatch(query.expression, /sensitive|do_not_eval|999999/)
  assert.equal(profileQuery({ name: 'df' }, 1000000).budget, 65536)
})

await check('profile replies validate sample, positions, counts, quartiles, histograms and pairwise results', () => {
  const read = (data, budget = 4096) => readProfile("'" + Buffer.from(JSON.stringify(data)).toString('hex') + "'", budget)
  const numeric = { count: 3, min: 5, q1: 5, median: 5, q3: 5, max: 5, mean: 5, bins: [3], outliers: 0 }
  const x = { name: 'dup', position: 2, dtype: 'int64', missing: 1, unique: 1, unsupported: 0, nonfinite: 0, numeric }
  const y = { ...x, position: 3 }
  const pair = { a: 2, b: 3, n: 3, r: null }
  const profile = { shape: [4, 4], rows: 4, columnFrom: 2, columns: [x, y], correlations: [pair] }
  assert.deepEqual(read(profile), { status: 'ok', profile })
  const top = { ...x, numeric: undefined, dtype: 'object', top: [['abc', 3]] }
  const compare = { ...profile, comparison: { position: 1, name: 'outside' },
    columns: [top, y], correlations: [{ ...pair, a: 1 }] }
  assert.deepEqual(read(compare).profile.columns[0].top, top.top)
  for (const status of ['too_large', 'limit', 'changed', 'not_found', 'not_dataframe']) {
    assert.deepEqual(read({ status }), { status })
  }
  for (const patch of [
    { rows: 3 }, { shape: [4, 2] }, { columnFrom: 0 }, { raw: 'secret' }, { comparison: { position: 7, name: 'x' } },
    { correlations: [] }, { correlations: [pair, pair] },
    ...[{ r: 2 }, { r: 0, n: 1 }, { n: 4 }, { b: 2 }, { a: 1 }, { x: 'secret' }].map(bad => ({ correlations: [{ ...pair, ...bad }] })),
    ...[{ position: 1 }, { unique: 4 }, { unsupported: 1 }, { missing: -1 }, { name: 'x'.repeat(195) },
      { preview: 'secret' }, { numeric: { ...numeric, bins: [2] } }, { numeric: { ...numeric, q3: 2 } },
      { numeric: { ...numeric, outliers: 4 } }].map(bad => ({ columns: [{ ...x, ...bad }, y] })),
  ]) assert.throws(() => read({ ...profile, ...patch }), /Invalid DataFrame profile/)
  for (const bad of [[['x', 4]], [['x', 0]], [[{}, 1]], [['x', 2], ['y', 2]]]) {
    assert.throws(() => read({ ...compare, columns: [{ ...top, top: bad }, y] }))
  }
  assert.throws(() => read(profile, 20))
  assert.throws(() => read({ status: 'limit', debug: 'secret' }), e => !e.message.includes('secret'))
  assert.throws(() => readProfile('private traceback', 4096), e => !e.message.includes('private traceback'))
})

await check('project files stay scoped to the active page and project without sending data to the model', async () => {
  const sessionId = 'route-files'
  const { activity, notes } = noteRecorder()
  const root = '项目 #1'
  const calls = []
  let reply
  const client = { json: async (url, init) => {
    calls.push([url, init])
    return reply(url, init)
  } }
  const projects = new RemoteProjects({ settingsFor: () => ({}), client: () => client }, () => root)
  const model = connectedModel(fakeConnections([LOCAL, REMOTE]), { activity, projects })
  const { notebookId, server, revision } = await model.view(sessionId)
  const reads = fake.kernelQueries.length
  const routes = []
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: def => routes.push(def) } })) },
    { notebooks: model })
  const endpoint = routes.find(entry => entry.path === NOTEBOOK_ROUTE)
  const request = async patch => {
    const result = await endpoint.fetch(new Request('http://localhost' + NOTEBOOK_ROUTE, {
      method: 'POST', body: JSON.stringify({ action: 'projectFiles', mode: 'list', sessionId, notebookId, server, root, path: '', ...patch }),
    }))
    assert.equal(result.headers.get('cache-control'), 'no-store')
    return result.json()
  }
  try {
    for (const patch of [{ server: REMOTE.url }, { notebookId: 'old' }, { root: 'other' }, { mode: 'delete' },
      { mode: 'upload', path: 'file.ipynb', content: 'YQ==' }, { mode: 'upload', path: 'file', content: '%garbage' },
      { mode: 'download', path: '' }, ...[true, '.', '../x', '..', 'x/../y', '/abs', 'a//b', '.keys', 'x/.keys',
        'a/b/', 'a\\b', 'x\0', 'a:b', '%2E%2E%2Fsecret', 'a'.repeat(513)].map(path => ({ path }))]) {
      assert.ok((await request(patch)).error)
    }
    assert.equal(calls.length, 0)
    reply = () => { throw Object.assign(new Error('private error body'), { status: 403 }) }
    assert.deepEqual(await request({}), { error: 'Jupyter file request failed (HTTP 403).' })
    calls.length = 0
    reply = () => ({ type: 'directory', content: [
      { type: 'file', name: 'v.csv', size: 8, content: 'private' }, { type: 'directory', name: 'd' },
      { type: 'file', name: '.hidden' }, { type: 'file', name: 'dir/a' }, { type: 'notebook', name: 'n.ipynb' },
    ] })
    assert.deepEqual((await request({ path: 'a&b' })).entries, [
      { type: 'directory', name: 'd', size: null }, { type: 'notebook', name: 'n.ipynb', size: null },
      { type: 'file', name: 'v.csv', size: 8 },
    ])
    assert.equal(calls[0][0], '/api/contents/' + encodeURIComponent(root) + '/a%26b?content=1&type=directory')
    reply = () => ({ type: 'directory', content: Array.from({ length: 501 }, (_, n) => ({ name: 'a' + n, type: 'file' })) })
    const listing = await request({})
    assert.equal(listing.entries.length, 500)
    assert.equal(listing.truncated, true)
    const prefix = 'x'.repeat(16383)
    const encoded = Buffer.from(prefix + '界').toString('base64')
    const file = content => ({ type: 'file', format: 'base64', content })
    reply = url => url.endsWith('?content=0') ? { type: 'file' } : file(encoded + '\n')
    assert.deepEqual(await request({ mode: 'preview', path: 'a' }), { text: prefix, truncated: true })
    assert.deepEqual(await request({ mode: 'download', path: 'a' }), { content: encoded })
    reply = () => file('/w==')
    assert.match((await request({ mode: 'preview', path: 'a' })).error, /UTF-8/)
    reply = () => ({ type: 'file', size: 8 * 1024 * 1024 + 1 })
    const before = calls.length
    assert.match((await request({ mode: 'download', path: 'a' })).error, /8 MiB/)
    assert.equal(calls.length, before + 1, 'oversized file rejected before reading its bytes')
    assert.equal(fake.kernelQueries.length, reads)
    assert.equal(model.revision(sessionId), revision)
    assert.deepEqual(notes, [])
    const insert = { action: 'addCell', source: 'load()', projectRoot: 'old', server, notebookId }
    await assert.rejects(model.command(sessionId, insert), /project changed/)
    reply = async () => {
      await model.command(sessionId, { action: 'newNotebook', notebook: 'other' })
      return { type: 'directory', content: [{ type: 'file', name: 'private' }] }
    }
    const stale = await request({})
    assert.match(stale.error, /project changed/)
    assert.doesNotMatch(JSON.stringify(stale), /private/)
  } finally { model.dispose() }
})

await check('project uploads only PUT to a temporary name, refuse conflicts and clean up abandoned transfers', async () => {
  const session = 'project-uploads'
  const calls = []
  let root = 'project'
  let change = false
  const client = { json: async (url, { method = 'GET', json } = {}) => {
    calls.push({ method, url, json })
    if (method === 'GET') throw Object.assign(new Error('missing'), { status: 404 })
    if (method === 'PUT' && change) root = 'different'
    if (method === 'PATCH') throw Object.assign(new Error('File already exists'), { status: 409 })
  } }
  const projects = new RemoteProjects({ settingsFor: () => ({}), client: () => client }, () => root)
  const model = connectedModel(fakeConnections([LOCAL]), { projects })
  const { server, notebookId } = await model.view(session)
  const send = () => model.projectFiles(session, { mode: 'upload', server, root, notebookId, path: 'data/report.csv', content: 'YQ==' })
  try {
    const first = send()
    await assert.rejects(send(), /already in progress/)
    await assert.rejects(first, /already exists/)
    assert.deepEqual(calls.map(c => c.method), ['GET', 'PUT', 'PATCH', 'DELETE'])
    assert.match(calls[1].url, /^\/api\/contents\/project\/data\/dsh-upload-.+\.tmp$/)
    assert.equal(calls[2].url, calls[1].url)
    assert.equal(calls[2].json.path, 'project/data/report.csv')
    assert.equal(calls[3].url, calls[1].url)
    calls.length = 0
    change = true
    await assert.rejects(send(), /project changed/)
    assert.deepEqual(calls.map(c => c.method), ['GET', 'PUT', 'DELETE'])
    assert.equal(calls[2].url, calls[1].url)
  } finally { model.dispose() }
})

await check('inspection stays outside the cell and note paths and rejects stale pages and stale kernel results', async () => {
  const sessionId = 'route-inspector'
  const { activity, notes } = noteRecorder()
  const model = connectedModel(fakeConnections([LOCAL, REMOTE]), { activity })
  const { notebookId, server, kernel, revision } = await model.view(sessionId)
  const routes = []
  const calls = []
  const inspectVariables = async (session, options) => {
    assert.equal(session, sessionId)
    calls.push(options)
    assert.equal(options.isCurrent(), true)
    if (options.search === 'switch' || options.name === 'switch_page') {
      await model.command(session, { action: 'newNotebook', notebook: 'other' })
      assert.equal(options.isCurrent(), false)
    }
    if (options.mode === 'profile') return { status: 'ok', profile: { marker: 'private profile' }, kernelId: kernel.id, server }
    return { status: 'ok', variables: [{ name: 'sensitive', type: 'list' }], total: 1, kernelId: kernel.id, server }
  }
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: def => routes.push(def) } })) },
    { notebooks: model, inspectVariables })
  const endpoint = routes.find(entry => entry.path === NOTEBOOK_ROUTE)
  const request = async patch => {
    const result = await endpoint.fetch(new Request('http://localhost' + NOTEBOOK_ROUTE, {
      method: 'POST', body: JSON.stringify({ sessionId, notebookId, server, kernelId: kernel.id,
        action: 'inspectVariables', mode: 'list', ...patch }),
    }))
    assert.equal(result.headers.get('cache-control'), 'no-store')
    return result.json()
  }
  try {
    for (const patch of [{ notebookId: 'other' }, { server: REMOTE.url }, { kernelId: '' }]) {
      assert.deepEqual(await request(patch), { status: 'changed' })
    }
    assert.ok((await request({ mode: 'execute' })).error)
    assert.equal(calls.length, 0)
    const data = await request({ mode: 'table', name: 'df', from: 2, count: 3, search: 'a.b', signal: {}, source: 'pass' })
    assert.equal(data.variables[0].name, 'sensitive')
    assert.equal(data.cells, undefined)
    assert.equal(calls[0].signal, undefined)
    assert.equal(calls[0].source, undefined)
    assert.equal(calls[0].expectedKernelId, kernel.id)
    assert.equal(calls[0].search, 'a.b')
    const profile = { mode: 'profile', name: 'df', columnFrom: 11, columnCount: 5, compareColumn: 2 }
    const response = await request({ ...profile, from: 10, search: 'ignored', filterColumn: 7, preview: true, code: 'ignored' })
    assert.deepEqual(response, { status: 'ok', profile: { marker: 'private profile' }, kernelId: kernel.id, server })
    const { isCurrent, ...options } = calls.at(-1)
    assert.equal(isCurrent(), true)
    assert.deepEqual(options, { ...profile, server, expectedKernelId: kernel.id })
    assert.deepEqual(await request({ ...profile, kernelId: 'old' }), { status: 'changed' })
    for (const mode of ['bindings', 'scalars', 'resources']) {
      const answer = await request({ mode, names: ['a'], code: 'ignored', preview: true })
      assert.equal(answer.status, 'ok')
      assert.equal(calls.at(-1).preview, undefined)
      assert.equal(calls.at(-1).code, undefined)
      if (mode !== 'resources') assert.deepEqual(calls.at(-1).names, ['a'])
    }
    const journal = await request({ action: 'journal', section: 'experiments' })
    assert.deepEqual(journal, { notebookId, revision, experiments: [] })
    assert.ok((await request({ action: 'journal', notebookId: 'other' })).error)
    assert.ok(!JSON.stringify(await model.view(sessionId)).includes('private profile'))
    assert.equal((await model.view(sessionId)).revision, revision)
    assert.deepEqual(notes, [])
    assert.deepEqual(await request({ kernelId: 'outdated' }), { status: 'changed' })
    assert.deepEqual(await request({ search: 'switch' }), { status: 'changed' })
    await model.command(sessionId, { action: 'switchNotebook', notebook: 'main' })
    assert.deepEqual(await request({ ...profile, name: 'switch_page' }), { status: 'changed' })
  } finally { model.dispose() }
})

await check('history GET validates the active notebook and returns only the requested cell without a kernel lookup', async () => {
  const sessionId = 'route-history'
  const { notebookId, cells: [{ id }] } = await (await get('sessionId=' + sessionId)).json()
  await post({ sessionId, action: 'runCell', id, source: 'via_route()' })
  await notebooks.idle(sessionId)
  const reads = fake.kernelQueries.length
  const params = new URLSearchParams({ sessionId, notebookId, id, history: '1', fresh: '1' })
  const answer = await get(params)
  assert.equal(answer.headers.get('cache-control'), 'no-store')
  const body = await answer.json()
  assert.deepEqual(Object.keys(body).sort(), ['history', 'id', 'notebookId', 'rev'])
  assert.equal(body.history[0].source, 'via_route()')
  assert.equal(fake.kernelQueries.length, reads)
  params.set('id', 'missing')
  assert.match((await (await get(params)).json()).error, /not in this notebook/)
  params.set('id', id)
  await post({ sessionId, action: 'newNotebook', notebook: 'other' })
  assert.match((await (await get(params)).json()).error, /Notebook changed/)
})

await check('GET returns the view with connection info and no-store caching', async () => {
  const response = await get(`sessionId=${SESSION}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = await response.json()
  assert.equal(body.sessionId, SESSION)
  assert.equal(body.configured, true)
  assert.equal(body.url, 'http://example.test')
  assert.ok(Array.isArray(body.cells))
})
await check('GET without a session id fails cleanly', async () => {
  const body = await (await get('')).json()
  assert.match(body.error, /sessionId is required/)
})
await check('a poll that already has the revision gets the short answer', async () => {
  const view = await (await get(`sessionId=${SESSION}`)).json()
  const body = await (await get(`sessionId=${SESSION}&since=${view.revision}`)).json()
  assert.equal(body.unchanged, true)
  assert.equal(body.revision, view.revision)
  assert.equal(body.pendingNotes, 0, 'the badge must be correctable without a revision bump')
  assert.equal(body.cells, undefined, 'the notebook must not be re-sent')
  assert.equal(body.configured, true, 'connection info still rides along')
})
await check('a stale revision still gets the whole view', async () => {
  const view = await (await get(`sessionId=${SESSION}`)).json()
  const body = await (await get(`sessionId=${SESSION}&since=${view.revision - 1}`)).json()
  assert.equal(body.unchanged, undefined)
  assert.ok(Array.isArray(body.cells))
})
await check('POST applies a command and returns the new view', async () => {
  const before = (await (await get(`sessionId=${SESSION}`)).json()).cells.length
  const body = await (await post({ sessionId: SESSION, action: 'addCell' })).json()
  assert.equal(body.cells.length, before + 1)
})
await check('POST with a bad command reports the error without a 500', async () => {
  const response = await post({ sessionId: SESSION, action: 'not-a-thing' })
  assert.equal(response.status, 200)
  assert.match((await response.json()).error, /unknown notebook action/)
})
await check('POST with a malformed body reports it', async () => {
  const response = await route.fetch(new Request(`http://127.0.0.1:19387${NOTEBOOK_ROUTE}`, { method: 'POST', body: 'not json' }))
  assert.equal(response.status, 400)
})

await check('preview and fresh polls return only the requested context and kernel fields', async () => {
  const registrations = []
  const model = new Notebooks({
    directory, activity: new NotebookActivity(),
    kernelInfo: async (_, options) => ({ id: 'k', state: options.maxAgeMs === 0 ? 'idle' : 'busy' }),
  })
  registerNotebookRoutes(
    { inject: (_, apply) => apply(childContext({ fetch: { register(entry) { registrations.push(entry); return () => {} } } })) },
    { notebooks: model },
  )
  const endpoint = registrations.find(entry => entry.path === NOTEBOOK_ROUTE)
  const read = async query => (await endpoint.fetch(new Request('http://localhost' + NOTEBOOK_ROUTE + '?sessionId=preview&' + query))).json()
  const { cells: [cell] } = await read('')
  const view = await model.command('preview', { action: 'updateCell', id: cell.id, source: 'x = 5' })
  const result = await read('preview=1')
  assert.match(result.preview, /x = 5/)
  assert.equal(result.cells, undefined)
  const short = await read('since=' + view.revision + '&fresh=1')
  assert.equal(short.kernel.state, 'idle')
  assert.equal(short.notes[0].uid, result.notes[0].uid)
  assert.equal(short.preview, undefined)
  assert.equal(short.cells, undefined)
  const quoted = await endpoint.fetch(new Request('http://localhost' + NOTEBOOK_ROUTE, {
    method: 'POST', body: JSON.stringify({ sessionId: 'preview', ...reference(view, 'source') }),
  }))
  const quote = await quoted.json()
  assert.equal(quote.notes[0].type, 'reference')
  assert.equal(quote.revision, view.revision)
  assert.equal((await read('since=' + view.revision)).notes[0].uid, quote.notes[0].uid)
  assert.match((await read('preview=1')).preview, /Saved source/)
})

await check('the route carries connection commands and never echoes a secret', async () => {
  const connections = fakeConnections([LOCAL])
  const routed = connectedModel(connections)
  const registeredHere = []
  registerNotebookRoutes(
    { inject: (_deps, callback) => { callback(childContext({ fetch: { register: (entry) => { registeredHere.push(entry); return () => {} } } })) } },
    { notebooks: routed, connectionInfo: () => ({ configured: true }), onState: () => {} },
  )
  const routeHere = registeredHere.find((entry) => entry.path === NOTEBOOK_ROUTE)
  const postHere = async (body) => (await routeHere.fetch(new Request(`http://127.0.0.1:19387${NOTEBOOK_ROUTE}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))).json()
  try {
    const view = await postHere({
      sessionId: 'route-multi',
      action: 'connectServer',
      url: 'http://route.test:9007',
      token: 'route-secret',
    })
    assert.deepEqual(view.servers.map((entry) => entry.key), ['http://local.test:9003', 'http://route.test:9007'])
    assert.match(view.message, /connected to http:\/\/route\.test:9007/)
    assert.equal(JSON.stringify(view).includes('route-secret'), false)
    const bound = await postHere({ sessionId: 'route-multi', action: 'bindServer', server: 'http://route.test:9007' })
    assert.equal(bound.server, 'http://route.test:9007')
    const fetched = await (await routeHere.fetch(new Request(
      `http://127.0.0.1:19387${NOTEBOOK_ROUTE}?sessionId=route-multi`,
      { method: 'GET' },
    ))).json()
    assert.equal(fetched.server, 'http://route.test:9007')
    assert.equal(fetched.serverConnected, true)
    assert.equal(fetched.defaultServer, 'http://local.test:9003')
    assert.equal(JSON.stringify(fetched).includes('route-secret'), false)
  } finally {
    routed.dispose()
  }
})

await check('the asset route serves the bytes with an immutable cache header', async () => {
  const stored = assets.put('image/png', Buffer.from('hello').toString('base64'))
  assert.ok(stored !== undefined)
  const response = await assetRoute.fetch(new Request(`http://127.0.0.1:19387${ASSET_ROUTE}?name=${stored.name}`, { method: 'GET' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.match(response.headers.get('cache-control'), /immutable/)
  assert.equal(await response.text(), 'hello')
})
await check('the asset route answers 404 for a name it never issued', async () => {
  const response = await assetRoute.fetch(new Request(`http://127.0.0.1:19387${ASSET_ROUTE}?name=../../etc/passwd`, { method: 'GET' }))
  assert.equal(response.status, 404)
})

await check('the download route serves the notebook as an nbformat file', async () => {
  await notebooks.command(SESSION, { action: 'setPath', path: 'reports/q3 analysis.ipynb' })
  const response = await downloadRoute.fetch(new Request(`http://127.0.0.1:19387${DOWNLOAD_ROUTE}?sessionId=${SESSION}`, { method: 'GET' }))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /application\/x-ipynb\+json/)
  // A space would break the quoted header, so it becomes an underscore; the extension is kept.
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="q3_analysis.ipynb"')
  const document = await response.json()
  assert.equal(document.nbformat, 4)
  assert.ok(document.cells.length > 0)
  assert.equal(document.cells[0].cell_type, 'code')
})

await check('a session without a path still downloads as notebook.ipynb', async () => {
  const response = await downloadRoute.fetch(new Request(`http://127.0.0.1:19387${DOWNLOAD_ROUTE}?sessionId=no-path-session`, { method: 'GET' }))
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="notebook.ipynb"')
})

await check('the download route without a session reports the error', async () => {
  const response = await downloadRoute.fetch(new Request(`http://127.0.0.1:19387${DOWNLOAD_ROUTE}`, { method: 'GET' }))
  assert.equal(response.status, 200, 'a client-visible failure, not a server fault')
  assert.match((await response.json()).error, /sessionId is required/)
})

await check('aborting the request or cancelling the reader releases the stream subscription once', async () => {
  const routes = []
  let subscriptions = 0
  const model = {
    subscribe(session, listener) {
      subscriptions++
      listener({ type: 'text', text: 'pending flush' })
      return () => { subscriptions-- }
    },
  }
  registerNotebookRoutes({ inject: (_, fn) => fn(childContext({ fetch: { register: route => routes.push(route) } })) },
    { notebooks: model })
  const stream = routes.find(route => route.path === STREAM_ROUTE)
  for (const cancel of [false, true]) {
    const controller = new AbortController()
    const request = new Request(`http://localhost${STREAM_ROUTE}?sessionId=${SESSION}`, { signal: controller.signal })
    const reader = stream.fetch(request).body.getReader()
    assert.equal(subscriptions, 1)
    assert.match(new TextDecoder().decode((await reader.read()).value), /: connected/)
    if (cancel) await reader.cancel()
    assert.equal(subscriptions, cancel ? 0 : 1)
    controller.abort()
    assert.equal((await reader.read()).done, true)
    assert.equal(subscriptions, 0)
  }
})

await check('the stream route pushes a running cell\'s output as it arrives', async () => {
  const response = await streamRoute.fetch(new Request(`http://127.0.0.1:19387${STREAM_ROUTE}?sessionId=${SESSION}`, { method: 'GET' }))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  /** Read whatever arrives within `ms`, so the test never depends on exact scheduling. */
  const drain = async (ms) => {
    const deadline = Date.now() + ms
    for (;;) {
      const left = deadline - Date.now()
      if (left <= 0) return
      const result = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve(undefined), left)),
      ])
      if (result === undefined || result.done === true) return
      text += decoder.decode(result.value, { stream: true })
    }
  }
  await drain(50)
  const cell = (await notebooks.view(SESSION)).cells[0]
  await notebooks.command(SESSION, { action: 'runCell', id: cell.id, source: 'streamy' })
  await notebooks.idle(SESSION)
  // The deltas are coalesced for 60 ms before they are written; the final cell is sent at once.
  await drain(400)
  await reader.cancel()
  assert.match(text, /: connected/, 'the stream must open immediately')
  assert.match(text, /"type":"cell"/, 'the run start and end are announced')
  assert.match(text, /"type":"text"/, 'streamed chunks arrive as deltas')
  assert.match(text, /first\\nsecond\\n/, 'the final cell carries the coalesced stream')
})


await check('turn review reverses only agent changes, including deletes, after a mirror reload', async () => {
  const session = 'journal'
  const model = new Notebooks({ directory })
  const send = (action, fields, agent = false) => model.command(session, { action, ...fields }, {}, { note: !agent })
  const first = (await model.view(session)).cells[0].id
  await send('updateCell', { id: first, source: 'x = 1' })
  const original = await send('addCell', { source: 'y = 2' })
  const second = original.cells[1].id
  model.startTurn(session)
  await send('updateCell', { id: first, source: 'x = 2', origin: 'agent' }, true)
  await send('updateCell', { id: first, source: 'x = 3', origin: 'agent' }, true)
  await send('deleteCell', { id: second }, true)
  await send('addCell', { source: 'agent()', origin: 'agent' }, true)
  const edited = await send('addCell', { source: 'mine()' })
  model.dispose()
  const restored = new Notebooks({ directory })
  try {
    const { notebookId, revision } = edited
    const { rounds } = restored.journal(session, { notebookId })
    assert.equal(rounds.length, 1)
    assert.equal(rounds[0].changes.length, 3)
    assert.equal(edited.rounds, undefined)
    const cmd = { action: 'reviewRound', recordId: rounds[0].id, notebookId, revision, undo: true }
    await assert.rejects(restored.command(session, { ...cmd, revision: revision - 1 }), /changed/)
    const result = await restored.command(session, cmd)
    assert.deepEqual(result.cells.map(c => c.source), ['x = 1', 'y = 2', 'mine()'])
    assert.equal(result.cells[1].id, second)
    assert.equal(result.cells[0].unexecuted, true)
    assert.equal(restored.journal(session, { notebookId }).rounds.length, 0)
  } finally { restored.dispose() }
})

await check('turn conflicts are atomic and acceptance never replaces a newer edit', async () => {
  const session = 'journal-conflict'
  const { notebookId, cells } = await notebooks.view(session)
  const id = cells[0].id
  const agent = command => notebooks.command(session, { ...command, origin: 'agent' }, {}, { note: false })
  notebooks.startTurn(session)
  await agent({ action: 'updateCell', id, source: 'one' })
  notebooks.startTurn(session)
  await agent({ action: 'updateCell', id, source: 'two' })
  await agent({ action: 'addCell', source: 'added' })
  const view = await notebooks.command(session, { action: 'updateCell', id, source: 'newer' })
  const { rounds } = notebooks.journal(session, { notebookId })
  assert.equal(rounds.length, 2)
  const cmd = { action: 'reviewRound', recordId: rounds[0].id, revision: view.revision, notebookId, undo: true }
  await assert.rejects(notebooks.command(session, cmd), /edited/)
  const partial = await notebooks.command(session, { ...cmd, id: view.cells[1].id })
  assert.deepEqual(partial.cells.map(c => c.source), ['newer'])
  const kept = await notebooks.command(session, { ...cmd, revision: partial.revision, undo: false })
  assert.equal(kept.cells[0].source, 'newer')
})

await check('restore requires confirmation, backs up the current page and never executes code', async () => {
  const session = 'checkpoints'
  const before = fake.calls.length
  const { notebookId, revision } = await notebooks.view(session)
  await notebooks.command(session, { action: 'checkpoint', notebookId, revision, name: 'base' })
  const { checkpoints } = notebooks.journal(session, { notebookId })
  const current = await notebooks.command(session, { action: 'addCell', source: 'training()' })
  const cmd = { action: 'restoreCheckpoint', notebookId, revision: current.revision, recordId: checkpoints[0].id }
  await assert.rejects(notebooks.command(session, cmd), /Confirm/)
  const result = await notebooks.command(session, { ...cmd, confirm: true })
  assert.equal(result.cells.length, 1)
  assert.equal(notebooks.journal(session, { notebookId }).checkpoints[0].cells[1].source, 'training()')
  assert.equal(fake.calls.length, before)
})

await check('experiment source survives history removal and cannot be forged by the panel', async () => {
  const session = 'experiments'
  const { notebookId, cells } = await notebooks.view(session)
  const id = cells[0].id
  await notebooks.command(session, { action: 'runCell', id, source: 'x = 1' })
  await notebooks.idle(session)
  const run = notebooks.runHistory(session, notebookId, id).history[0]
  const cmd = { action: 'saveExperiment', id, notebookId, revision: notebooks.revision(session), runId: run.runId,
    name: 'Trial', metrics: '{"score":0.7}', source: 'forged' }
  await assert.rejects(notebooks.command(session, { ...cmd, params: '{"x":[]}' }), /JSON/)
  const view = await notebooks.command(session, cmd)
  const clear = await notebooks.command(session, { action: 'clearHistory', id, notebookId, ifRevision: view.cells[0].rev })
  const item = notebooks.journal(session, { notebookId, section: 'experiments' }).experiments[0]
  assert.equal(item.metrics.score, 0.7)
  assert.equal(item.run.source, 'x = 1')
  assert.equal(view.experiments, undefined)
  const copy = await notebooks.command(session, { action: 'copyExperiment', notebookId, recordId: item.id, revision: clear.revision })
  assert.equal(copy.cells[1].source, 'x = 1')
  assert.equal(copy.cells[1].outputs.length, 0)
  // A new host can quote persisted measurements without including the code or outputs.
  const activity = new NotebookActivity()
  const model = new Notebooks({ directory, activity })
  try {
    const { notebookId, revision } = await model.view(session)
    const item = model.journal(session, { notebookId, section: 'experiments' }).experiments[0]
    await model.command(session, { action: 'quoteExperiment', notebookId, revision, recordId: item.id, metrics: 'forged' })
    const text = activity.message(session).content[0].text
    assert.match(text, /"score":0.7/)
    assert.doesNotMatch(text, /x = 1|forged|warning/)
  } finally { model.dispose() }
})

await check('recovery and generated cells reject stale kernel selections', async () => {
  const session = 'recovery'
  const { notebookId, revision, server, cells } = await notebooks.view(session)
  await assert.rejects(notebooks.command(session, { action: 'runPlan', notebookId, revision, server,
    expectedKernelId: 'old', ids: [cells[0].id] }), /Kernel changed/)
  await assert.rejects(notebooks.command(session, { action: 'addCell', notebookId, server,
    kernelId: 'old', source: 'bad' }), /Kernel changed/)
  assert.equal(notebooks.revision(session), revision)
})


watched.dispose()
notebooks.dispose()
rmSync(directory, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const { label, error } of failures) console.error(`\n${label}\n${error?.stack ?? error}`)
  process.exit(1)
}
process.exit(0)
