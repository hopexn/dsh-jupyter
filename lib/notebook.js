/**
 * The notebook model behind the right-side panel.
 *
 * A notebook is a list of cells shared by the sessions in a DeepSeek Harness workspace. Running a cell sends its
 * code to **the same kernel the agent uses** for that session, so the user and the agent share one
 * namespace: a variable defined in a cell is visible to `jupyter_execute`, and vice versa.
 *
 * **A page is bound to a server.** One session can be connected to several Jupyter servers at once
 * (a local one and a remote one), so every notebook record carries a `server` key — the normalised
 * base URL of the connection its code runs on — or `null`, meaning "follow the default connection".
 * Executions, kernel status and kernel lifecycle commands all receive that key, which is what makes
 * two pages of the same desk run against two different host processes. The panel can add
 * (token/password) and forget connections without restarting the host; the registry itself lives
 * behind the injected `servers` / `connectServer` / `forgetServer` callbacks, so this model can be
 * tested without a network and never touches a credential. Secrets stay host-side: the view only
 * ever carries a key, a URL, a label and an auth mode.
 *
 * The model is deliberately separate from the HTTP routes that expose it, so it can be tested
 * without a browser, and separate from the kernel client, so a run is just an injected async
 * function.
 *
 * **A run is owned by the model, not by a request.** Clicking Run starts the execution and answers
 * immediately; output arrives through {@link Notebooks.subscribe} as it is produced, and the final
 * state is written back into the cell regardless of whether anyone is still listening. That is what
 * lets a 60-second cell show its first line after a second, and what keeps a page reload from
 * cancelling work the user asked for.
 *
 * Notebooks are mirrored to `$DSH_HOME/jupyterlab/notebooks/<workspace-or-session>.json` and restored on the
 * next read, so a page reload — or an app restart — does not lose the user's work.
 *
 * @module dsh-jupyterlab/notebook
 */

import { mkdirSync, readFileSync, readdirSync, statSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { workspaceKey, listFolders, localFile, writeNotebook } from './workspace.js'
import { projectPath } from './projects.js'
import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { referenceSource } from './activity.js'
import { journalCommand, recordChange, sourceEntry } from './journal.js'
import { historyBytes, historyRun, rememberRun } from './history.js'
import { ipynbToCells, notebookToIpynb } from './ipynb.js'

/** Rich outputs sent to the browser: enough for a plot, small enough to keep the payload sane. */
const MAX_IMAGES_PER_CELL = 8
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_TEXT_PER_CELL = 200_000
/**
 * Largest `text/html` bundle forwarded to the panel.
 *
 * A DataFrame is a few kilobytes; a Styler over a large frame or a library that renders a whole
 * figure as markup can be megabytes, and that would be re-sent with every full view. Past the cap
 * the plain-text repr is shown instead, which is smaller and still readable.
 */
const MAX_HTML_BYTES = 256 * 1024

/** What a cell's text is cut off with once its budget is spent. */
const TRUNCATION_MARK = '\n… [truncated]'

/**
 * How long a *large* mirror waits before it is written.
 *
 * Every panel click mutates the notebook, and the mirror is the whole notebook including any
 * base64 images in it. Writing megabytes on the click path put a serialization of that payload
 * between the click and its response, on the same event loop that streams the conversation. Small
 * notebooks are written immediately — they cost nothing and durability is worth more — and only a
 * heavy one is coalesced, so a burst of edits costs one write and a click costs no I/O at all.
 */
const PERSIST_DELAY_MS = 60

/** Above this much cell payload, the mirror write is deferred and coalesced. */
const HEAVY_MIRROR_BYTES = 256 * 1024

/** MIME types the panel can render as an image. */
const RENDERABLE_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** Cell kinds the model accepts. */
const CELL_KINDS = new Set(['code', 'markdown'])

/** Longest name a notebook may have, in characters. */
const NOTEBOOK_NAME_MAX = 40

/** Closed pages remain available for reopening without using an open slot. */
const MAX_NOTEBOOKS = 12

function openNames(desk) {
  return [...desk.docs.values()].filter(doc => !doc.closed).map(doc => doc.name)
}

function sourceHash(source) {
  return createHash('sha256').update(source).digest('hex')
}

// Keep the last execution's provenance even if it produced no output. Only its canonical
// server key, kernel id and outcome need to travel with the view, never the source excerpt.
function runContext(source, rev, execution, server) {
  return {
    source: referenceSource(source), hash: sourceHash(source), rev,
    server: execution.server ?? server, kernelId: execution.kernelId, status: execution.status,
  }
}

// Execution controls belong to the live cell only. No callback or promise may
// enter a mirror, snapshot or event, even if another cell saves this page.
const manualRuns = new WeakMap()

function cellView(cell) {
  const { runContext, history, ...view } = cell
  if (view.phase === 'queued' && manualRuns.get(cell)?.cancel) view.canCancel = true
  if (history?.length) view.historyCount = history.length
  if (runContext) {
    view.runServer = runContext.server
    view.runKernelId = runContext.kernelId
    view.runStatus = runContext.status
  }
  return view
}

function clearRun(cell) {
  delete cell.runContext
  delete cell.phase
  delete cell.startedAt
  delete cell.executingAt
  delete cell.waitMs
  cell.executionCount = null
  cell.durationMs = null
  cell.outputs = []
  cell.error = null
  cell.status = 'idle'
}

function prepareRun(cell) {
  clearRun(cell)
  cell.startedAt = Date.now()
  cell.status = 'running'
  cell.phase = 'preparing'
  cell.rev += 1
}

// Parallel submissions need not follow document order. The task list should point at
// the cell actually running before one above it that's waiting its turn.
function runningIndex(cells) {
  const executing = cells.findIndex(cell => cell.phase === 'executing')
  if (executing >= 0) return executing
  const queued = cells.findIndex(cell => cell.phase === 'queued')
  return queued >= 0 ? queued : cells.findIndex(cell => cell.status === 'running')
}

/**
 * A fresh notebook record.
 * @param name - Its name in the session's desk.
 * @param server - Key of the connection its code runs on; `null` follows the default connection.
 */
function freshNotebook(name = 'main', server = null) {
  return { name, id: randomUUID(), cells: [newCell('code')], path: null, revision: 0, server }
}

/** Restore one stored cell: unknown fields survive, live state does not. */
function hydrateCell({ phase, ...cell }) {
  return { ...newCell(cell.kind, cell.source, cell.origin), ...cell, status: 'idle', error: null }
}

/**
 * A name no notebook in the desk is using.
 *
 * New pages get an automatic name. The only job
 * here is to keep "Untitled", "Untitled 2", … distinct without asking anyone.
 */
function uniqueName(desk, requested) {
  const cleaned = String(requested ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, NOTEBOOK_NAME_MAX)
  const base = cleaned.length > 0 ? cleaned : 'Untitled'
  if (!desk.docs.has(base)) return base
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base} ${n}`
    if (!desk.docs.has(candidate)) return candidate
  }
  return `${base} ${Date.now()}`
}

/**
 * Shape of one cell as the browser sees it.
 *
 * @typedef {object} CellView
 * @property {string} id - Stable cell id.
 * @property {'code'|'markdown'} kind - Cell language.
 * @property {'user'|'agent'} origin - Who created the cell. The panel marks agent cells so a
 *   conversation's work is distinguishable from the user's own edits; it changes nothing else.
 * @property {string} source - Cell text.
 * @property {string|null} previousSource - What the source was before the model last rewrote it.
 *   Set only for a change the agent made through `jupyter_notebook`, so the panel can show what it
 *   did instead of silently swapping the text under the user. Cleared by the user's next edit, by
 *   `dismissDiff`, and by `revertCell`.
 * @property {number} rev - Per-cell revision: changes whenever the cell does. The panel uses it to
 *   keep the object identity of untouched cells, which is what makes `React.memo` worthwhile.
 * @property {'idle'|'running'|'ok'|'error'|'aborted'|'cancelled'|'timeout'|'disconnected'} status - Last run outcome.
 * @property {number|null} executionCount - Kernel execution counter, when reported.
 * @property {number|null} durationMs - How long the last run took.
 * @property {'preparing'|'queued'|'executing'} [phase] - Transient detail while status is running.
 * @property {boolean} [canCancel] - A panel submission that is still waiting in the kernel queue.
 * @property {number} [startedAt] - Submission time, including preparation and queueing.
 * @property {number} [executingAt] - Time the kernel request was sent.
 * @property {number} [waitMs] - Time from submission through preparation and queueing.
 * @property {string} [runServer] - Actual server key, independent of the current page binding.
 * @property {string} [runKernelId] - Actual kernel id of the recorded execution.
 * @property {string} [runStatus] - Recorded outcome, retained even when the mirror resets status.
 * @property {Array<object>} outputs - Renderable outputs, newest run only.
 * @property {number} [historyCount] - Number of local snapshots available on demand.
 * @property {string|null} error - Failure of the DSH-side call (not the cell's own traceback).
 */

/** A new, empty code cell. */
function newCell(kind = 'code', source = '', origin = 'user') {
  return {
    id: randomUUID(),
    kind: CELL_KINDS.has(kind) ? kind : 'code',
    origin: origin === 'agent' ? 'agent' : 'user',
    source: String(source ?? ''),
    // Only a change *to an existing cell* has a previous source; a fresh cell has nothing to diff.
    previousSource: null,
    rev: 0,
    status: 'idle',
    executionCount: null,
    durationMs: null,
    outputs: [],
    error: null,
  }
}

/**
 * Turn a run's normalized outputs into renderable entries in one pass.
 *
 * Kept as a function because it is the reference behaviour: {@link OutputRenderer} produces the
 * same result incrementally, and the two are covered by the same tests.
 *
 * @param outputs - Entries from the kernel connection.
 * @param options - Rendering controls.
 * @param options.asset - `(mime, base64) => { url } | undefined`; without it images are inlined as
 *   data URLs, which is only appropriate for a one-off payload, never for a document that is
 *   re-sent on every click.
 * @returns Browser-renderable output entries.
 */
export function renderableOutputs(outputs = [], options = {}) {
  const renderer = new OutputRenderer(options)
  for (const output of outputs) renderer.push(output)
  return renderer.finish()
}

/** Keep at most `limit` characters, saying how many were dropped. */
function clip(text, limit) {
  const value = String(text ?? '')
  return value.length <= limit ? value : `${value.slice(0, limit)}\n… [${value.length - limit} characters omitted]`
}

/** The visible text of an HTML fragment, for a model that wants to read a rendered table. */
function stripMarkup(html) {
  return String(html ?? '')
    .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Summarize stored outputs as the text a model can read.
 *
 * The cell keeps renderable entries, not kernel messages: a `text/html` table has no plain-text
 * twin by the time it is stored, so markup is stripped rather than skipped — otherwise reading a
 * cell that printed a DataFrame would report nothing at all.
 */
function summarizeCellOutputs(outputs, limit) {
  const parts = []
  for (const output of outputs ?? []) {
    if (output.type === 'image') parts.push(`[${output.mime ?? 'image'} image]`)
    else if (output.type === 'html') {
      const text = stripMarkup(output.text)
      parts.push(text.length > 0 ? text : '[text/html output]')
    } else if (typeof output.text === 'string') parts.push(output.text)
  }
  return clip(parts.join('\n').trim(), limit)
}

/**
 * A patch the panel can apply without re-reading the cell.
 *
 * @typedef {{kind:'append', output: object}|{kind:'text', index: number, text: string}} OutputPatch
 */

/**
 * Incremental renderer for one cell's outputs.
 *
 * Streaming needs the panel's view to grow as the kernel produces bytes, which rules out rendering
 * the whole list at the end. It also rules out *appending one entry per iopub message*: a loop that
 * prints in a thousand chunks would become a thousand `<pre>` elements and a thousand reflows.
 * Consecutive chunks of the same stream are therefore merged into one entry, and the caller is told
 * exactly what changed.
 */
export class OutputRenderer {
  /** Renderable entries, in arrival order. Handed straight to the cell. */
  outputs = []
  /** Decoded images already emitted for this cell. */
  #images = 0
  /** Characters of text still allowed. */
  #budget = MAX_TEXT_PER_CELL
  /** Whether anything was dropped, so `finish()` can say so once. */
  #truncated = false
  #asset

  /**
   * @param options - Rendering controls.
   * @param options.asset - `(mime, base64) => { url } | undefined` image store, when available.
   */
  constructor({ asset } = {}) {
    this.#asset = asset
  }

  /** Drop everything rendered so far; the kernel asked to clear its output. */
  clear() {
    this.outputs = []
    this.#images = 0
    this.#budget = MAX_TEXT_PER_CELL
    this.#truncated = false
  }

  /**
   * Render one kernel output, mutating {@link OutputRenderer#outputs}.
   *
   * @param output - Normalized kernel output, or `{ kind: 'clear' }`.
   * @returns The patches describing the change, if any.
   */
  push(output) {
    switch (output.kind) {
      case 'stream':
        return this.#text({
          type: 'stream',
          name: output.name === 'stderr' ? 'stderr' : 'stdout',
          text: String(output.text ?? ''),
        })
      case 'error': {
        const traceback = Array.isArray(output.traceback) && output.traceback.length > 0
          ? output.traceback.join('\n')
          : `${output.ename ?? 'Error'}: ${output.evalue ?? ''}`
        // eslint-disable-next-line no-control-regex
        return this.#text({ type: 'error', text: traceback.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '') })
      }
      case 'result':
      case 'display':
        return this.#bundle(output)
      default:
        return undefined
    }
  }

  /**
   * Finish rendering: mark truncated text once, and hand back the list.
   *
   * @returns The renderable outputs.
   */
  finish() {
    if (this.#truncated) {
      const last = this.outputs[this.outputs.length - 1]
      if (last !== undefined && typeof last.text === 'string' && !last.text.endsWith(TRUNCATION_MARK)) {
        last.text += TRUNCATION_MARK
      }
    }
    return this.outputs
  }

  /** Render a text-bearing output, merging consecutive streams from the same channel. */
  #text(entry) {
    const last = this.outputs[this.outputs.length - 1]
    if (entry.type === 'stream' && last?.type === 'stream' && last.name === entry.name) {
      return this.#appendText(last, entry.text, this.outputs.length - 1)
    }
    if (this.#budget <= 0) {
      this.#truncated = true
      return undefined
    }
    const fresh = { ...entry, text: '' }
    this.outputs.push(fresh)
    return this.#appendText(fresh, entry.text, this.outputs.length - 1)
  }

  /** Move text into one entry, respecting the cell's remaining budget. */
  #appendText(target, text, index) {
    if (text.length === 0) return undefined
    if (this.#budget <= 0) {
      this.#truncated = true
      return undefined
    }
    const allowed = text.length > this.#budget ? text.slice(0, this.#budget) : text
    if (allowed.length < text.length) this.#truncated = true
    target.text += allowed
    this.#budget -= allowed.length
    return [{ kind: 'text', index, text: allowed }]
  }

  /** Render a MIME bundle: its richest representation the panel can draw, plus its images. */
  #bundle(output) {
    const data = output.data ?? {}
    const plain = typeof data['text/plain'] === 'string' ? data['text/plain'] : undefined
    const patches = []
    let image
    for (const mime of RENDERABLE_IMAGES) {
      const payload = data[mime]
      if (typeof payload !== 'string' || this.#images >= MAX_IMAGES_PER_CELL) continue
      if (payload.length > MAX_IMAGE_BYTES) {
        patches.push(...(this.#text({ type: 'text', text: `[${mime} output omitted: ${Math.round(payload.length / 1024)} KiB]` }) ?? []))
        continue
      }
      this.#images += 1
      const base64 = payload.replace(/\s+/g, '')
      const stored = this.#asset?.(mime, base64)
      // With a store the cell keeps a URL that the browser caches forever; without one the bytes
      // ride along inside the notebook document.
      image = stored === undefined
        ? { type: 'image', mime, dataUrl: `data:${mime};base64,${base64}` }
        : { type: 'image', mime, url: stored.url }
      break
    }
    if (image !== undefined) {
      // A figure's own `<Figure size …>` repr is what a text-only client sees; keep it, then the
      // picture — the pair is what a notebook has always shown.
      if (plain !== undefined && plain.trim().length > 0) patches.push(...(this.#text({ type: 'text', text: plain }) ?? []))
      this.outputs.push(image)
      patches.push({ kind: 'append', output: image })
      return patches.length === 0 ? undefined : patches
    }

    // No picture: prefer markup the panel can render. `text/html` is what pandas, polars, and
    // Styler produce; `text/markdown` is what IPython.display.Markdown and many libraries produce.
    const html = typeof data['text/html'] === 'string' ? data['text/html'] : undefined
    if (html !== undefined && html.trim().length > 0) {
      if (html.length <= MAX_HTML_BYTES && html.length <= this.#budget) {
        return [...patches, ...(this.#rich('html', html) ?? [])]
      }
      patches.push(...(this.#text({ type: 'text', text: `[text/html output omitted: ${Math.round(html.length / 1024)} KiB — showing the plain text]` }) ?? []))
    }
    const markdown = typeof data['text/markdown'] === 'string' ? data['text/markdown'] : undefined
    if (markdown !== undefined && markdown.trim().length > 0) {
      if (markdown.length <= this.#budget) return [...patches, ...(this.#rich('markdown', markdown) ?? [])]
      patches.push(...(this.#text({ type: 'text', text: markdown }) ?? []))
      return patches.length === 0 ? undefined : patches
    }
    if (plain !== undefined && plain.trim().length > 0) {
      patches.push(...(this.#text({ type: 'text', text: plain }) ?? []))
    } else if (output.kind === 'display') {
      const summary = Object.keys(data).join(', ')
      if (summary.length > 0) patches.push(...(this.#text({ type: 'text', text: `[${summary} output]` }) ?? []))
    }
    return patches.length === 0 ? undefined : patches
  }

  /**
   * Push a rich output that arrives whole (html or markdown) and report it as one append.
   *
   * These are not streamed: the kernel sends a MIME bundle in one message, and a half-written
   * `<table>` is not worth rendering. They still draw on the cell's text budget, so one cell
   * cannot flood the panel with markup.
   */
  #rich(type, text) {
    if (this.#budget <= 0) {
      this.#truncated = true
      return undefined
    }
    const output = { type, text }
    this.#budget -= text.length
    this.outputs.push(output)
    return [{ kind: 'append', output }]
  }
}

/**
 * One spelling of a server address, reduced to what two spellings of the same server share.
 *
 * A connection's identity is `normalizeJupyterUrl(url).baseUrl` (`http://host:9002`), but the panel
 * and the tools may hand back that string with a trailing slash, with the `/lab` application path,
 * or without a scheme. Normalising properly is the registry's job (`lib/connections.js`); this is
 * only enough to match a spelling against the describe list the panel model is given, and it is
 * deliberately conservative — no lower-casing, because a gateway prefix can be case-sensitive.
 */
function serverSpelling(url) {
  const trimmed = String(url ?? '').trim().replace(/\/+$/, '')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  return withScheme.replace(/\/(?:lab|tree|notebooks)(?:\/.*)?$/i, '').replace(/\/+$/, '')
}

/** One session's notebooks, and which of them the panel is showing. */
export class Notebooks {
  /** @type {Map<string, {active: string, docs: Map<string, {name: string, cells: object[], path: string|null, revision: number, server: string|null}>}>} */
  #notebooks = new Map()
  #workspaces
  #environmentDirectory

  #workspace(session) {
    return this.#workspaces?.().find(item => item.sessionIds.includes(session))
  }

  // Keep the real conversation ID at kernel and activity boundaries.
  projectKey(session) {
    const workspace = this.#workspace(session)
    return workspace && workspaceKey(workspace)
  }

  #key(session) {
    return this.projectKey(session) ?? session
  }

  #root(session) {
    const workspace = this.#workspace(session)
    if (workspace) {
      // DSH 0.4 stores the directory on the workspace's default environment.
      // Resolve only for file I/O. A missing environment never authorizes the process cwd.
      const id = workspace.defaultEnvironmentId
      const root = id == null ? workspace.path : this.#environmentDirectory?.(id)
      if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('Workspace directory is unavailable.')
      return root
    }
    const root = path.join(this.#directory, 'files', sourceHash(session).slice(0, 24))
    mkdirSync(root, { recursive: true })
    return root
  }

  folders(session, folder) {
    const root = this.#root(session)
    return { root, folders: listFolders(root, folder) }
  }

  catalog(session) {
    const desk = this.#desk(session)
    return [...desk.docs.values()].map(doc => ({
      name: doc.name, active: desk.active === doc.name, closed: !!doc.closed,
      ...(doc.local && { path: doc.local.path }),
      ...(doc.remote?.path && { remote: doc.remote.path }),
      ...(doc.remote?.status && { status: doc.remote.status }),
      ...(doc.remote?.server && { server: doc.remote.server }),
      ...(doc.localError && { error: doc.localError }),
    }))
  }

  #saveLocal(session, doc) {
    if (!doc.local || this.#notebooks.get(this.#key(session))?.docs.get(doc.name) !== doc) return
    try {
      const document = notebookToIpynb(doc.cells, { readAsset: this.#readAsset, language: doc.language ?? 'python' })
      doc.local = writeNotebook(this.#root(session), doc.local.path, document, doc.local)
      delete doc.localError
    } catch (error) {
      doc.localError = error.message
    }
  }

  #projects
  #timers = new Map()
  #saving = new Map()

  // Only retain summaries of unopened mirrors. Polling the global panel must neither
  // instantiate every desk nor reparse notebooks full of outputs on each refresh.
  #taskIndex = new Map()

  taskPages(server) {
    const summarize = (desk) => [...desk.docs.values()].filter(doc => !doc.closed).map(doc => {
      const code = doc.cells.filter(cell => cell.kind === 'code' && cell.source.trim())
      const index = runningIndex(code)
      return {
        notebookId: doc.id, name: doc.name, revision: doc.revision, bound: doc.server, owner: doc.owner,
        active: desk.active === doc.name, count: code.length, running: index >= 0 ? index + 1 : 0,
        remote: doc.remote, language: doc.language, updatedAt: doc.updatedAt,
        startedAt: code[index]?.startedAt, phase: code[index]?.phase,
      }
    })
    const pages = []
    const owners = new Map()
    const grouped = new Set()
    for (const workspace of this.#workspaces?.() ?? []) {
      const key = workspaceKey(workspace)
      const ids = workspace.sessionIds
      for (const id of ids) grouped.add(id)
      owners.set(key, ids)
    }
    const sessions = new Set(this.#notebooks.keys())
    for (const file of listMirroredNotebooks(this.#directory)) sessions.add(file.slice(0, -5))
    for (const key of sessions) {
      const members = owners.get(key)
      if (grouped.has(key) || (/^workspace-[a-f0-9]{24}$/.test(key) && !members?.length)) continue
      const desk = this.#notebooks.get(key)
      let rows
      if (desk) rows = summarize(desk)
      else {
        try {
          const { mtimeMs, size } = statSync(this.#file(key))
          const cached = this.#taskIndex.get(key)
          if (cached?.mtimeMs === mtimeMs && cached.size === size) rows = cached.rows
          else {
            rows = summarize(this.#load(key))
            this.#taskIndex.set(key, { rows, mtimeMs, size })
          }
        } catch { continue }
      }
      for (const { bound, remote, owner, ...row } of rows) {
        const session = members?.includes(owner) ? owner : members?.[0] ?? key
        if (this.#pageServer({ server: bound }).key !== server) continue
        const batch = row.active && this.#runningAll.get(key)
        pages.push({ ...row, saveStatus: remote?.server === server ? remote.status : undefined, startedAt: batch?.startedAt ?? row.startedAt, session, path: remote?.server === server ? remote.path : undefined, runningAll: row.active && this.isRunningAll(session),
          runnable: row.count > 0 && !this.#runningAll.has(this.#key(session)) && !this.isRunning(session) && !rows.some(other => other.running) })
      }
    }
    return pages
  }

  // Read a specific page without mounting a desk, selecting a tab or contacting a kernel.
  async taskPreview(server, session, notebookId, offset, checkRemote) {
    const key = this.#key(session)
    const live = this.#notebooks.get(key)
    if (!live && !listMirroredNotebooks(this.#directory).includes(key + '.json')) throw new Error('Unknown session')
    const desk = live ?? this.#load(key)
    const doc = [...desk.docs.values()].find(item => item.id === notebookId)
    if (!doc || doc.closed || this.#pageServer(doc).key !== server) throw new Error('Notebook unavailable')
    const remote = this.remoteState(session, doc)
    const running = runningIndex(doc.cells)
    const size = 20
    const at = offset === 'running' ? running : Number(offset)
    const start = Math.floor(Math.max(0, Math.min(Number.isSafeInteger(at) ? at : 0, doc.cells.length - 1)) / size) * size
    const cells = doc.cells.slice(start, start + size).map(cell => {
      let remaining = 16384
      const outputs = []
      const source = cell.source.slice(0, 8192)
      let clipped = source.length < cell.source.length
      for (const output of cell.outputs ?? []) {
        if (!remaining || outputs.length >= 32) { clipped = true; break }
        if (output.type === 'image') {
          if (output.url?.startsWith('api/jupyterlab/asset?name=')) outputs.push({ type: 'image', url: output.url })
          else clipped = true
          continue
        }
        const text = (output.text ?? '').slice(0, remaining)
        remaining -= text.length
        if (text.length < output.text?.length) clipped = true
        outputs.push({ type: output.type, name: output.name, text })
      }
      return { id: cell.id, kind: cell.kind, status: cell.status, phase: cell.phase, executionCount: cell.executionCount,
        source, outputs, clipped, error: cell.error?.slice(0, 2048), unexecuted: cell.unexecuted }
    })
    const result = { notebookId, name: doc.name, live: !!live, language: doc.language, remote,
      start, total: doc.cells.length, running, cells, runningAll: desk.active === doc.name && this.isRunningAll(session) }
    if (checkRemote && remote?.path && doc.remote?.version) {
      result.changed = await this.#projects.changed(server, remote.path, doc.remote.version)
    }
    return result
  }

  async openTask(server, session, notebookId) {
    const page = this.taskPages(server).find(item => item.session === session && item.notebookId === notebookId)
    if (!page) throw new Error('Notebook unavailable')
    if (page.active) return
    if (this.#runningAll.has(this.#key(session))) throw new Error('Wait for Run all to finish before switching notebooks')
    await this.command(session, { action: 'switchNotebook', notebook: page.name })
  }

  async runTask(server, { session, notebookId, name, revision }) {
    const check = () => {
      const { docs } = this.#desk(session)
      const doc = docs.get(name)
      if (!doc || doc.closed || doc.id !== notebookId || doc.revision !== revision ||
          this.#pageServer(doc).key !== server || this.isRunning(session) || this.#runningAll.has(this.#key(session)) ||
          [...docs.values()].some(page => page.cells.some(cell => cell.status === 'running'))) {
        throw new Error('Notebook changed or already running. Refresh before starting.')
      }
      return doc
    }
    if (check() !== this.#peek(session)) {
      await this.command(session, { action: 'switchNotebook', notebook: name })
      if (check() !== this.#peek(session)) throw new Error('Active notebook changed')
    }
    this.runAll(session, { stopOnError: true }).catch(() => {})
  }

  projectSelection(session, server) {
    return (this.#notebooks.get(this.#key(session)) ?? this.#load(this.#key(session))).projects?.[server]
  }

  remoteState(session, doc = this.#peek(session)) {
    if (!this.#projects || !doc) return
    const page = this.#pageServer(doc)
    if (!page.connected) return
    let root
    try {
      root = this.#projects.resolve(session, page.key)
    } catch (error) {
      return { root: '', server: page.key, status: 'error', error: error.message }
    }
    const remote = doc.remote
    const copyRoot = doc.local && this.#projects.copyRoot ? this.#projects.copyRoot(session) : root
    const linked = remote?.server === page.key && remote?.root === copyRoot
    return { root, ...(copyRoot !== root && { copyRoot }), server: page.key, status: linked ? remote.status : 'local',
      path: linked ? remote.path : undefined, error: linked ? remote.error : undefined }
  }

  #checkProject(session, doc, { notebookId, server, root }) {
    const target = this.remoteState(session)
    if (!doc || doc !== this.#peek(session) || doc.id !== notebookId || !target?.root ||
        target.server !== server || target.root !== root) {
      throw new Error('Remote project changed. Refresh the panel.')
    }
  }

  // File transfers never enter a view, execution, notebook history or activity note.
  async projectFiles(session, command) {
    const doc = this.#peek(session)
    const check = () => this.#checkProject(session, doc, command)
    check()
    try {
      return await this.#projects.files(command.server, command.root, command, check)
    } catch (error) {
      // An upstream error body can echo a file or a request. Only expose the HTTP status.
      if (error.status === 409) throw new Error('File already exists. Choose a different name.')
      if (Number.isInteger(error.status)) throw new Error(`Jupyter file request failed (HTTP ${error.status}).`)
      throw error
    }
  }

  #scheduleSave(session, doc) {
    const target = this.remoteState(session, doc)
    if (!target?.root) {
      if (doc.local && doc.server && doc.remote?.server === doc.server && doc.remote.status !== 'conflict') {
        doc.remote.status = 'pending'
      }
      return
    }
    if (doc.cells.some(cell => cell.status === 'running')) return
    const { root, server } = target
    if (target.status === 'conflict') return
    if (target.status === 'local') {
      if (doc.local && doc.remote) {
        doc.copies ??= {}
        doc.copies[doc.remote.server] = doc.remote
      }
      const destination = target.copyRoot ?? root
      const name = doc.local && doc.name.replace(/[\/:*?"<>|]/g, '_') + '-' + doc.id.slice(0, 8) + '.ipynb'
      doc.remote = doc.copies?.[server] ?? { root: destination, server,
        ...(name && { name, path: destination + '/notebooks/' + name }) }
      if (doc.copies) delete doc.copies[server]
      if (doc.remote.status === 'conflict') return
    }
    doc.remote.status = 'pending'
    clearTimeout(this.#timers.get(doc))
    const timer = setTimeout(() => {
      this.#timers.delete(doc)
      this.#saveRemote(session, doc, target).catch(() => {})
    }, 900)
    timer.unref?.()
    this.#timers.set(doc, timer)
  }

  async #saveRemote(session, doc, target, copy = false) {
    clearTimeout(this.#timers.get(doc))
    this.#timers.delete(doc)
    const prior = this.#saving.get(doc)
    if (prior) {
      await prior
      return this.#saveRemote(session, doc, target, copy)
    }
    const current = this.remoteState(session, doc)
    if (!current?.root || current.root !== target.root || current.server !== target.server ||
        this.#notebooks.get(this.#key(session))?.docs.get(doc.name) !== doc) return
    if (doc.cells.some(cell => cell.status === 'running')) throw new Error('Wait for execution to finish')
    if (!copy && current.status === 'conflict') throw new Error('Remote file changed. Save a copy instead.')
    const { server, copyRoot: root = current.root } = current
    const base = doc.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60)
    const previous = current.status === 'local' || copy ? {} : doc.remote
    const suffix = copy ? '-' + randomUUID().slice(0, 8) : doc.local ? '-' + doc.id.slice(0, 8) : ''
    const name = previous.name || base + suffix + '.ipynb'
    const remote = doc.remote = { server, root, name, version: previous.version,
      path: root + '/notebooks/' + name, status: 'saving' }
    const revision = doc.revision
    const write = async () => {
      try {
        const members = this.#workspace(session)?.sessionIds
        if (this.#isSharedPath?.(session, server, remote.path, members)) {
          remote.status = 'conflict'
          return
        }
        const document = notebookToIpynb(doc.cells, { readAsset: this.#readAsset, language: doc.language ?? 'python' })
        const result = await this.#projects.save(server, root, name, document, remote.version)
        if (result.conflict) remote.status = 'conflict'
        else {
          remote.version = result.version
          remote.status = revision === doc.revision ? 'saved' : 'pending'
        }
      } catch (error) {
        remote.status = 'error'
        remote.error = error.message
      } finally {
        if (this.#notebooks.has(this.#key(session))) this.#persist(session)
      }
    }
    const pending = write()
    this.#saving.set(doc, pending)
    try { await pending } finally {
      if (this.#saving.get(doc) === pending) this.#saving.delete(doc)
    }
  }

  async #remoteCommand(session, doc, command) {
    const target = this.remoteState(session, doc)
    if (!target || command.notebookId !== doc.id || command.server !== target.server || command.root !== target.root) {
      throw new Error('Remote project changed. Refresh the panel.')
    }
    const desk = this.#desk(session)
    const { server } = target
    const check = () => {
      const live = this.remoteState(session)
      if (this.#peek(session) !== doc || live?.server !== server || live?.root !== target.root ||
          this.isRunning(session) || this.isRunningAll(session) ||
          [...desk.docs.values()].some(page => page.cells.some(cell => cell.status === 'running'))) {
        throw new Error('Wait for execution to finish and check the active notebook.')
      }
    }
    check()
    if (command.action === 'setProject') {
      const root = projectPath(command.path)
      await this.#projects.prepare(server, root)
      check()
      if ([...desk.docs.values()].some(page => this.#saving.has(page) || this.#timers.has(page))) {
        throw new Error('Wait for pending saves before switching projects.')
      }
      desk.projects = { ...desk.projects, [server]: root }
      this.#flushPersistence(session)
      this.#emit(session, { type: 'notebook', notebook: doc.name, server })
      return
    }
    if (command.action === 'openRemote') {
      const path = projectPath(command.path)
      const document = await this.#projects.open(server, path)
      check()
      if (openNames(desk).length >= MAX_NOTEBOOKS) throw new Error('Close a notebook first.')
      // Parse before changing the active page. A malformed file must leave the desk intact.
      const parsed = ipynbToCells(document, { putAsset: this.#asset })
      const name = uniqueName(desk, path.split('/').pop().replace(/\.ipynb$/i, '') + ' (copy)')
      const page = freshNotebook(name, server)
      desk.docs.set(name, page)
      desk.active = name
      this.importDocument(session, document, { parsed, localOnly: true })
      this.#flushPersistence(session)
      this.#emit(session, { type: 'notebook', notebook: name, server })
      return parsed.warnings.slice(0, 6).join('\n')
    }
    await this.#saveRemote(session, doc, target, command.copy === true)
  }



  /** Pending mirror writes, listeners and full runs use the same key as the desk. */
  #pendingPersistence = new Map()
  #listeners = new Map()
  /** Runs still in flight, keyed by session, so tests and `dispose` can wait for them. */
  #runs = new Map()
  /**
   * Sequences of "run every cell" still going, keyed by desk.
   *
   * The value is the stop flag the loop checks between cells: an interrupt has to stop the *next*
   * cell too, otherwise interrupting one cell of a run-all only makes the following one start.
   */
  #runningAll = new Map()
  #turns = new Map()

  startTurn(sessionId) {
    this.#turns.set(sessionId, randomUUID())
  }

  #record(sessionId, doc, index, before, after) {
    if (!this.#turns.has(sessionId)) this.startTurn(sessionId)
    recordChange(doc, this.#turns.get(sessionId), index, before, after)
  }

  journal(sessionId, { notebookId, section }) {
    const doc = this.#notebook(sessionId)
    if (doc.id !== notebookId) throw new Error('Notebook changed.')
    const result = { notebookId, revision: doc.revision }
    return section === 'experiments' ? { ...result, experiments: doc.experiments ?? [] }
      : { ...result, rounds: doc.rounds ?? [], checkpoints: doc.checkpoints ?? [], dropped: doc.roundsDropped }
  }
  /** @type {string} */
  #directory
  /** Executes code in the session's kernel; injected so tests can drive the model directly. */
  #execute
  /** Reports the session's kernel, for the panel's status row. */
  #kernelInfo
  /** Local binding lookup only. A shared file is never a destination for DSH saves. */
  #isSharedPath
  /** Image store, when the host half provided one. */
  #asset
  /** Reads an image back out of the store, for `.ipynb` export. */
  #readAsset
  /** Buffer of user activity destined for the model, when the host half provided one. */
  #activity
  /**
   * The connection registry, as `() => {configured, default, servers}`.
   *
   * A function rather than a snapshot: the panel adds and forgets connections while it is open, and
   * a view rendered a second later must not describe the world from before the change.
   */
  #servers
  /** `async (patch) => {key, url, authMode, version?, kernelspecs}`; adds and probes a connection. */
  #connectServer
  /** `async (server) => {key, url, removed}`; forgets a connection without touching the desk. */
  #forgetServer

  /**
   * @param options - Wiring.
   * @param options.directory - Directory for the on-disk mirror; defaults under `$DSH_HOME`.
   * @param options.workspaces - Current workspace registry entries with session membership.
   * @param options.environmentDirectory - Resolve a DSH environment id to its current main directory.
   * @param options.execute - `(sessionId, code, options) => Promise<execution result>`; `options.server`
   *   is the resolved key of the page's connection (undefined when none is configured).
   * @param options.kernelInfo - `(sessionId, {server}) => Promise<{id, name, state}|undefined>`.
   * @param options.isSharedPath - `(sessionId, server, path) => boolean`.
   * @param options.asset - `(mime, base64) => { url } | undefined` image store.
   * @param options.readAsset - `(name) => {mime, data}` reverse lookup, for export.
   * @param options.activity - `{ record(sessionId, event), pending(sessionId) }` context buffer.
   * @param options.servers - `() => ({configured, default, servers})`; the describe list carries no
   *   secret. Absent in tests and in headless hosts: the panel then offers no connection at all.
   * @param options.connectServer - `async (patch)`; patch is `{url, token?, password?, username?,
   *   cookie?, name?, kernelName?}`. Returns `{key, url, authMode, kernelspecs, ...}`, never secrets.
   * @param options.forgetServer - `async (server) => {key, url, removed}`.
   */
  constructor({
    directory, workspaces, environmentDirectory, execute, kernelInfo, isSharedPath, asset, readAsset, activity, projects,
    servers, connectServer, forgetServer,
  } = {}) {
    this.#directory = directory ?? path.join(
      process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'),
      'jupyterlab',
      'notebooks',
    )
    this.#workspaces = workspaces
    this.#environmentDirectory = environmentDirectory
    this.#projects = projects
    this.#execute = execute
    this.#kernelInfo = kernelInfo
    this.#isSharedPath = isSharedPath
    this.#asset = asset
    this.#readAsset = readAsset
    this.#activity = activity
    this.#servers = servers
    this.#connectServer = connectServer
    this.#forgetServer = forgetServer
  }

  /**
   * The connection registry as the panel model needs it: a default key plus a describe list.
   *
   * Read live on every call, and projected to the fields the contract allows: the registry is the
   * host's, but the view is the browser's, and a stray credential in a describe entry would be a
   * token on the wire. Defensive mapping here means that cannot happen by accident.
   */
  #registry() {
    const info = this.#servers?.()
    const servers = (info?.servers ?? []).map(({ key, url, name, label, authMode, hasCredentials, default: preferred }) => ({
      key, url, ...(name ? { name } : {}), label, authMode, hasCredentials, default: preferred,
    }))
    return {
      configured: info?.configured === true || servers.length > 0,
      defaultServer: info?.default ?? servers.find(entry => entry.default)?.key,
      servers,
    }
  }

  /**
   * Resolve one page's connection: the page's own binding wins, `null` follows the default.
   *
   * `connected` is deliberately separate from `key`: a page bound to a connection somebody forgot
   * still renders (and still reports the key it was bound to), it just cannot run — the host's
   * execution layer answers with a readable "not configured" error instead of quietly running on
   * the default server, which is the one thing a user must never see happen.
   *
   * @param notebook - The notebook record, when one exists.
   * @returns `{key, url, connected, registry}`; `key`/`url` are null when nothing is configured.
   */
  #pageServer(notebook, registry = this.#registry()) {
    const key = notebook.server ?? registry.defaultServer ?? null
    // An exact key match is the normal case; the spelling comparison only repairs a mirror whose
    // key was written by an older/simpler normaliser (a trailing slash, a `/lab` path). The
    // registry's key wins when they differ, so the run reaches the connection that exists.
    const entry = key === null
      ? undefined
      : registry.servers.find((candidate) => candidate.key === key)
        ?? registry.servers.find((candidate) => serverSpelling(candidate.key) === serverSpelling(key))
    const resolved = entry?.key ?? key
    return {
      key: resolved,
      // The key *is* the normalised base URL, so a forgotten connection is still nameable. Only a
      // page with no binding at all — nothing configured anywhere — has no URL to show.
      url: entry?.url ?? resolved,
      connected: entry !== undefined,
      registry,
    }
  }

  /**
   * Turn a key or URL spelling into the key of a live connection, or fail readably.
   *
   * The panel sends the picker's value (a key), but a URL with `/lab`, a trailing slash or no scheme
   * is the same server; matching through {@link serverSpelling} keeps that promise. The registry
   * does the authoritative normalisation — this only has to agree with its describe list.
   */
  #matchServer(registry, value) {
    const wanted = serverSpelling(value)
    const match = registry.servers.find((entry) =>
      serverSpelling(entry.key) === wanted || serverSpelling(entry.url) === wanted)
    if (match === undefined) throw new Error(`"${value}" is not a connected Jupyter server`)
    return match
  }

  focusedCell(session, id) {
    const doc = this.#peek(session)
    const index = doc?.cells.findIndex(cell => cell.id === id) ?? -1
    if (index < 0) return
    return this.snapshot(session, { from: index + 1, count: 1, maxSource: 900, maxOutput: 800 }).cells[0]
  }

  contextPage(sessionId) {
    const doc = this.#peek(sessionId)
    if (!doc) return
    return { id: doc.id, name: doc.name, ...(doc.local && { path: doc.local.path }), server: this.#pageServer(doc).url,
      project: this.remoteState(sessionId)?.root,
      mode: this.#notebooks.get(this.#key(sessionId)).syncMode ?? 'smart' }
  }

  syncState(sessionId, preview = false) {
    const notes = this.pendingNoteList(sessionId)
    return {
      localError: this.#peek(sessionId)?.localError,
      remote: this.remoteState(sessionId),
      syncMode: this.contextPage(sessionId)?.mode ?? 'smart',
      pendingNotes: notes.length,
      ...(notes.length ? { notes } : {}),
      ...(preview ? { preview: this.#activity?.message?.(sessionId, this)?.content[0].text ?? '' } : {}),
    }
  }

  // A failed status lookup must not prevent reading or exporting the page.
  async #displayKernel(sessionId, server) {
    try {
      return await this.#kernelInfo?.(sessionId, { server: server ?? undefined })
    } catch {
      return undefined
    }
  }

  async freshKernel(sessionId) {
    const doc = this.#peek(sessionId)
    if (!doc) return {}
    try {
      const kernel = await this.#kernelInfo?.(sessionId, { server: this.#pageServer(doc).key ?? undefined, maxAgeMs: 0 })
      return doc === this.#peek(sessionId) ? { kernel: kernel ?? null, notebookId: doc.id } : {}
    } catch { return {} }
  }

  // Failed notification must never undo an edit.
  #note(sessionId, event, page) {
    try {
      this.#activity?.record(sessionId, event, page ?? this.contextPage(sessionId))
    } catch {
      // Deliberately ignored.
    }
  }

  /** How many panel actions are waiting to be handed to the model. */
  pendingNotes(sessionId) {
    return this.#activity?.pending(sessionId) ?? 0
  }

  /** The pending notes themselves, so the badge can be opened instead of guessed at. */
  pendingNoteList(sessionId) {
    return this.#activity?.list?.(sessionId) ?? []
  }

  /** Throw away everything queued for the model. */
  discardNotes(sessionId) {
    this.#activity?.forget?.(sessionId)
  }

  #selectedCell(notebook, { id, notebookId, ifRevision }) {
    if (notebookId !== notebook.id) throw new Error('Notebook changed. Select the cell again.')
    const cell = this.#cell(notebook, id)
    if (cell.rev !== ifRevision) throw new Error('Cell changed. Select the cell again.')
    return cell
  }

  // This read must work even when the original server is gone. It neither binds a
  // kernel nor mounts an unopened desk (which could resume pending project saves).
  runHistory(sessionId, notebookId, id) {
    const desk = this.#notebooks.get(this.#key(sessionId)) ?? this.#load(this.#key(sessionId))
    const notebook = desk.docs.get(desk.active)
    if (notebookId !== notebook.id) throw new Error('Notebook changed. Select the cell again.')
    const cell = this.#cell(notebook, id)
    return { notebookId, id, rev: cell.rev, history: cell.history ?? [] }
  }

  // Share one finalization path between user, tool and agent runs, including failures.
  #rememberRun(sessionId, notebook, cell, source) {
    manualRuns.delete(cell)
    this.#saveLocal(sessionId, notebook)
    // Withdrawing before send must not evict a real result from the history.
    const historyCounts = cell.status === 'cancelled' ? undefined : rememberRun(notebook, cell, source, stripMarkup)
    this.#persist(sessionId)
    this.#emit(sessionId, { type: 'cell', settled: true, notebookId: notebook.id, revision: notebook.revision,
      cell: cellView(cell), ...(historyCounts ? { historyCounts } : {}) })
  }

  // Only the identity and selected part come from the browser. Resolve the exact snapshot on
  // the host before any await, and surface queue errors to the user instead of swallowing them.
  #referenceCell(sessionId, notebook, command) {
    if (!this.#activity?.record) throw new Error('Notebook context is unavailable')
    const { id, part, runId } = command
    const cell = this.#selectedCell(notebook, command)
    if (!['source', 'output', 'error'].includes(part)) throw new Error('Unknown reference part')
    const page = this.contextPage(sessionId)
    const event = { type: 'reference', id, part, index: notebook.cells.indexOf(cell), rev: cell.rev, kind: cell.kind }
    const recorded = runId === undefined ? undefined : historyRun(cell, runId)
    if (!recorded && part === 'source') {
      if (!cell.source.trim()) throw new Error('This cell has no saved source')
      event.source = cell.source
    } else {
      if (!recorded && cell.status === 'running') throw new Error('Wait for this cell to finish')
      const run = recorded ?? cell.runContext
      const result = recorded ?? cell
      page.server = run?.server
      delete page.project
      if (recorded) {
        event.kind = 'code'
        event.runId = runId
        event.finishedAt = run.finishedAt
        event.sourceChanged = !run.sourceTruncated && run.source !== cell.source
        event.execution = { rev: run.rev, kernelId: run.kernelId, executionCount: run.executionCount,
          status: run.status, source: referenceSource(run.source) }
      } else {
        event.execution = { ...run, executionCount: cell.executionCount }
        event.sourceChanged = run && sourceHash(cell.source) !== run.hash
      }
      if (part !== 'source') {
        event.excerpt = part === 'error'
          ? result.error || result.outputs.find(output => output.type === 'error')?.text
          : summarizeCellOutputs(result.outputs.filter(output => output.type !== 'error'), Infinity)
        if (!event.excerpt) throw new Error(`This cell has no ${part} to reference`)
      }
    }
    if (part === 'error' && typeof command.diagnosis === 'string') {
      event.diagnosis = command.diagnosis.slice(0, 700)
    }
    this.#activity.record(sessionId, event, page)
  }

  /**
   * Watch every change to one session's notebook.
   *
   * Events are deliberately small: a run start or end sends the cell, and the output produced in
   * between arrives as `append` / `text` / `clear` deltas. A `cell` event at the end carries the
   * authoritative final state, so a client that dropped a delta repairs itself.
   *
   * @param sessionId - Owning DSH session.
   * @param listener - Called with `{ type, revision, ... }`.
   * @returns Unsubscribe function.
   */
  subscribe(sessionId, listener) {
    sessionId = this.#key(sessionId)
    let listeners = this.#listeners.get(sessionId)
    if (listeners === undefined) {
      listeners = new Set()
      this.#listeners.set(sessionId, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = this.#listeners.get(sessionId)
      if (current === undefined) return
      current.delete(listener)
      if (current.size === 0) this.#listeners.delete(sessionId)
    }
  }

  /**
   * Wait for every run of one session to finish.
   *
   * @param sessionId - Owning DSH session.
   * @returns A promise resolved when nothing is executing.
   */
  async idle(sessionId) {
    const runs = this.#runs.get(sessionId)
    if (runs === undefined || runs.size === 0) return
    await Promise.all([...runs])
  }

  /** Whether a cell is executing right now. */
  isRunning(sessionId) {
    return (this.#runs.get(sessionId)?.size ?? 0) > 0
  }

  /**
   * Whether a "run every cell" sequence is still going.
   *
   * Different from {@link Notebooks.isRunning}: between two cells of a sequence nothing is
   * executing, yet the sequence owns the queue and the panel must still offer a stop. The answer
   * is scoped to the notebook the sequence belongs to: after a switch the panel is looking at a
   * different page, and a stop button for work it cannot see would be a riddle.
   */
  isRunningAll(sessionId) {
    const state = this.#runningAll.get(this.#key(sessionId))
    if (state === undefined) return false
    return state.notebook === this.#peek(sessionId)
  }

  // Only ids and a cursor cross the wire. Never serialize the desk, drafts or kernel callbacks.
  batchState(sessionId, known) {
    const state = this.#runningAll.get(this.#key(sessionId))
    if (!state || state.notebook !== this.#peek(sessionId)) return
    // Only skipping a step mutates the list, and it always shortens it.
    if (known === [state.id, state.ids.length, state.index, +state.stop].join(':')) return
    return { id: state.id, ids: [...state.ids], index: state.index, stopping: state.stop }
  }

  // The registry is global. Refresh open pickers without creating any conversation.
  serversChanged() {
    for (const key of this.#listeners.keys()) this.#broadcast(key, { type: 'notebook' })
  }

  // A binding change affects all pages on this server but changes no document revision.
  kernelChanged(sessionId, server) {
    const doc = this.#peek(sessionId)
    if (doc && this.#pageServer(doc).key === server) this.#emit(sessionId, { type: 'notebook', notebook: doc.name, server })
  }

  /** Deliver one event to every listener, without letting one of them break the others. */
  #emit(sessionId, event) {
    this.#broadcast(this.#key(sessionId), event)
  }

  #broadcast(key, event) {
    const listeners = this.#listeners.get(key)
    if (listeners === undefined) return
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // A dead stream is removed by its own abort handler, not by failing this one.
      }
    }
  }

  /**
   * The workspace desk, loading it from disk on first use.
   *
   * A desk is everything one project's panel can hold: several notebooks and the name of the
   * one on screen. Keeping the active pointer on the host — rather than in every request — is what
   * lets "cell 3" mean the same thing to the panel, the model and a run that is already in flight.
   *
   * @param sessionId - Owning DSH session.
   * @returns The mutable desk record.
   */
  #desk(sessionId) {
    const key = this.#key(sessionId)
    let desk = this.#notebooks.get(key)
    if (desk === undefined) {
      const workspace = this.#workspace(sessionId)
      const files = workspace && new Set(listMirroredNotebooks(this.#directory))
      desk = this.#load(key)
      this.#notebooks.set(key, desk)
      // Import legacy mirrors once, in workspace order, retaining originals as backups.
      if (workspace && !files.has(key + '.json')) {
        let first = true
        const ids = new Set()
        for (const id of workspace.sessionIds) {
          if (!files.has(id + '.json')) continue
          const legacy = this.#load(id)
          if (first) {
            desk.docs.clear()
            desk.active = legacy.active
            desk.syncMode = legacy.syncMode
            desk.projects = legacy.projects
            first = false
          }
          for (const doc of legacy.docs.values()) {
            doc.name = uniqueName(desk, doc.name)
            if (ids.has(doc.id)) doc.id = randomUUID()
            ids.add(doc.id)
            if (openNames(desk).length >= MAX_NOTEBOOKS) doc.closed = true
            desk.docs.set(doc.name, doc)
          }
        }
        if (!first) this.#flushPersistence(sessionId)
      }
      if (this.#projects) for (const doc of desk.docs.values()) {
        if (['pending', 'saving'].includes(this.remoteState(sessionId, doc)?.status)) this.#scheduleSave(sessionId, doc)
      }
    }
    return desk
  }

  /**
   * The notebook the panel is showing, creating a session if needed.
   *
   * @param sessionId - Owning DSH session.
   * @returns The mutable notebook record.
   */
  #notebook(sessionId) {
    const desk = this.#desk(sessionId)
    return desk.docs.get(desk.active)
  }

  /** Workspace tools can resume a saved desk even before a panel GET in a new chat. */
  #peek(sessionId) {
    const desk = this.#workspace(sessionId) ? this.#desk(sessionId) : this.#notebooks.get(sessionId)
    return desk === undefined ? undefined : desk.docs.get(desk.active)
  }

  /** Restore a mirrored desk, or start one with a single empty notebook. */
  #load(sessionId) {
    try {
      const raw = JSON.parse(readFileSync(this.#file(sessionId), 'utf8'))
      // The current shape: several notebooks and the active name.
      if (raw?.notebooks && typeof raw.notebooks === 'object') {
        const docs = new Map()
        for (const [name, doc] of Object.entries(raw.notebooks)) {
          if (!Array.isArray(doc?.cells)) continue
          docs.set(name, {
            name,
            // Old tabs stored drafts under the original name. Keep that key through renames.
            id: typeof doc.id === 'string' ? doc.id : name,
            rounds: doc.rounds, roundsDropped: doc.roundsDropped, checkpoints: doc.checkpoints, experiments: doc.experiments,
            owner: doc.owner, local: doc.local, localError: doc.localError,
            remote: doc.remote, copies: doc.copies, language: doc.language, updatedAt: doc.updatedAt,
            closed: doc.closed === true,
            cells: doc.cells.map(hydrateCell),
            path: typeof doc.path === 'string' ? doc.path : null,
            revision: Number.isFinite(doc.revision) ? doc.revision : 0,
            // A mirror written before servers were bindable has no `server`; following the default
            // connection is exactly what the single-server behaviour was.
            server: typeof doc.server === 'string' && doc.server.length > 0 ? doc.server : null,
          })
        }
        if (docs.size > 0) {
          const active = docs.has(raw.active) ? raw.active : [...docs.keys()][0]
          docs.get(active).closed = false
          return { active, docs, projects: raw.projects, syncMode: ['compact', 'off'].includes(raw.syncMode) ? raw.syncMode : 'smart' }
        }
      }
      // A mirror written before a session could hold more than one: it is the `main` notebook.
      if (Array.isArray(raw?.cells)) {
        return {
          active: 'main',
          docs: new Map([['main', {
            name: 'main', id: 'main',
            cells: raw.cells.map(hydrateCell),
            path: typeof raw.path === 'string' ? raw.path : null,
            revision: Number.isFinite(raw.revision) ? raw.revision : 0,
            server: null,
          }]]),
        }
      }
    } catch {
      // No mirror yet, or it is unreadable: a fresh notebook is the correct fallback.
    }
    return { active: 'main', docs: new Map([['main', freshNotebook()]]) }
  }

  /** Best-effort mirror of one session: immediate when cheap, coalesced when heavy. */
  #persist(sessionId) {
    sessionId = this.#key(sessionId)
    const desk = this.#notebooks.get(sessionId)
    if (!desk || this.#pendingPersistence.has(sessionId)) return
    if (!isHeavy(desk)) {
      this.#flushKey(sessionId)
      return
    }
    const timer = setTimeout(() => {
      this.#pendingPersistence.delete(sessionId)
      this.#write(sessionId)
    }, PERSIST_DELAY_MS)
    // A pending mirror write must never hold the host process open.
    timer.unref()
    this.#pendingPersistence.set(sessionId, timer)
  }

  /** Write the mirror immediately, cancelling any scheduled write. */
  #flushPersistence(sessionId) {
    this.#flushKey(this.#key(sessionId))
  }

  #flushKey(key) {
    const timer = this.#pendingPersistence.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.#pendingPersistence.delete(key)
    }
    this.#write(key)
  }

  /** Serialize and atomically replace one session's mirror. */
  #write(sessionId) {
    const desk = this.#notebooks.get(sessionId)
    if (desk === undefined) return
    try {
      mkdirSync(this.#directory, { recursive: true })
      const file = this.#file(sessionId)
      const temporary = `${file}.${process.pid}.tmp`
      // One file per desk, every notebook in it: the active pointer has to be written atomically
      // with the documents, or a crash between two files would open the wrong page.
      const notebooks = Object.create(null)
      for (const [name, doc] of desk.docs) {
        notebooks[name] = {
          rounds: doc.rounds, roundsDropped: doc.roundsDropped, checkpoints: doc.checkpoints, experiments: doc.experiments,
          id: doc.id, owner: doc.owner, local: doc.local, localError: doc.localError, copies: doc.copies,
          remote: doc.remote, language: doc.language, updatedAt: doc.updatedAt,
          closed: doc.closed === true,
          // A sibling can save while this cell is in flight. Don't resurrect its live
          // clocks or display the interrupted attempt's waiting time beside an older run.
          cells: doc.cells.map(cell => ({
            ...cell, status: 'idle', phase: undefined, error: null,
            ...(cell.status === 'running' ? { startedAt: undefined, executingAt: undefined, waitMs: undefined } : {}),
          })),
          path: doc.path,
          revision: doc.revision,
          // Which connection this page runs on travels with the page, not with the process: after a
          // restart, reopening the panel must not silently move the user's notebook to another
          // server. `null` means "follow the default", and is written as such.
          server: doc.server,
        }
      }
      // Compact on purpose: this file is machine state, and pretty-printing a base64 image costs
      // roughly twice the bytes and twice the time for no benefit.
      writeFileSync(temporary, JSON.stringify({
        active: desk.active,
        projects: desk.projects,
        syncMode: desk.syncMode,
        notebooks,
        updatedAt: new Date().toISOString(),
      }))
      renameSync(temporary, file)
    } catch {
      // A read-only or missing home directory must never break editing.
    }
  }

  /** Mirror file for a session. */
  #file(sessionId) {
    return path.join(this.#directory, `${String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')}.json`)
  }

  /** Find a cell by id, or throw a message the UI can show. */
  #cell(notebook, id) {
    const cell = notebook.cells.find((candidate) => candidate.id === id)
    if (cell === undefined) throw new Error(`cell ${id} is not in this notebook`)
    return cell
  }

  /** Bump the revision every mutation so the client can tell states apart. */
  #touch(sessionId, notebook, localOnly = false) {
    notebook.updatedAt = Date.now()
    notebook.revision += 1
    if (!localOnly) {
      this.#saveLocal(sessionId, notebook)
      this.#scheduleSave(sessionId, notebook)
    }
    this.#persist(sessionId)
  }

  /**
   * Render the notebook for the browser, including live kernel status.
   *
   * The connection fields are part of the view, not a separate endpoint: the header's server picker,
   * the "not connected" row and the kernel status row are all rendered from one payload, and a
   * second optional request would let them disagree for a frame.
   *
   * @param sessionId - Owning DSH session.
   * @param options - Extra top-level fields, such as connection state.
   * @returns The JSON payload the panel renders.
   */
  async view(sessionId, options = {}) {
    const desk = this.#desk(sessionId)
    const notebook = desk.docs.get(desk.active)
    const page = this.#pageServer(notebook)
    // Reconnect a previously bound copy after offline edits. Never upload an
    // unbound local page just because someone added a new global connection.
    if (notebook.local && notebook.server && page.connected && notebook.remote?.status === 'pending' &&
        !this.#timers.has(notebook) && !this.#saving.has(notebook)) this.#scheduleSave(sessionId, notebook)
    const kernel = await this.#displayKernel(sessionId, page.key)
    if (this.#peek(sessionId) !== notebook || this.#pageServer(notebook).key !== page.key) {
      return this.view(sessionId, options)
    }
    const notes = this.pendingNoteList(sessionId)
    return {
      sessionId,
      // Which page the panel is on, and what else this session holds. Both are needed by the
      // picker: the name is what the client compares before it trusts a revision.
      notebook: notebook.name,
      notebookId: notebook.id,
      notebooks: openNames(desk),
      closedNotebooks: [...desk.docs.values()].filter(doc => doc.closed).map(doc => doc.name),
      // Which connection this page runs on, and everything the picker can offer. `server` is the
      // resolved key (`doc.server` or the registry default), so a page that follows the default
      // still tells the client exactly which host its next run will reach.
      server: page.key,
      serverUrl: page.url,
      serverConnected: page.connected,
      kernelPages: page.connected ? [...desk.docs.values()]
        .filter(doc => this.#pageServer(doc, page.registry).key === page.key).map(doc => doc.name) : [],
      defaultServer: page.registry.defaultServer ?? null,
      configured: page.registry.configured,
      // Describe entries only: key, URL, label, auth mode. A credential never becomes a view field.
      servers: page.registry.servers,
      revision: notebook.revision,
      path: notebook.local?.path ?? notebook.path,
      localError: notebook.localError,
      // A sequence that is between two cells still has to show its stop button, and that state
      // changes without a revision bump.
      runningAll: this.isRunningAll(sessionId),
      batch: this.batchState(sessionId),
      // A shallow copy per cell is enough: the route serializes this immediately, and a deep clone
      // would copy every base64 image a second time on the way to the socket.
      cells: notebook.cells.map(cellView),
      ...(kernel === undefined ? {} : { kernel }),
      // Only present when there is something to say, so the steady-state payload stays unchanged.
      remote: this.remoteState(sessionId),
      syncMode: desk.syncMode ?? 'smart',
      ...(notes.length > 0 ? { pendingNotes: notes.length, notes } : {}),
      ...options,
    }
  }

  /**
   * Where one page's code runs, for callers that need the key without the whole view.
   *
   * The tools use this as their default server, so the model's `jupyter_execute` lands in the same
   * kernel the user is looking at. A workspace may already have a page from another conversation.
   *
   * @param sessionId - Owning DSH session.
   * @returns `{key, url, connected}`, or undefined when the session has no page or no connection.
   */
  activeServer(sessionId) {
    const notebook = this.#peek(sessionId)
    if (notebook === undefined) return undefined
    const page = this.#pageServer(notebook)
    if (page.key === null) return undefined
    return { key: page.key, url: page.url, connected: page.connected }
  }

  /**
   * A compact, synchronous view of the notebook for the model.
   *
   * Deliberately not {@link Notebooks.view}: that one asks the kernel for its status, which is a
   * network round trip a tool call does not need, and it carries image URLs. This one is bounded
   * per cell so a notebook with a megabyte of output cannot flood the transcript.
   *
   * @param sessionId - Owning DSH session.
   * @param options - Windowing and truncation.
   * @returns `{notebook, revision, path, server, total, cells}`; `cells` is empty before the panel
   *   has been used, and `server` is the page's server URL (null when none is known).
   */
  snapshot(sessionId, { from = 1, count = 40, maxSource = 2000, maxOutput = 1200 } = {}) {
    const notebook = this.#peek(sessionId)
    if (notebook === undefined) return { notebook: null, revision: 0, path: null, server: null, total: 0, cells: [] }
    const start = Math.max(0, Math.trunc(from) - 1)
    const size = Math.max(1, Math.trunc(count))
    const remote = this.remoteState(sessionId, notebook)
    return {
      notebook: notebook.name,
      revision: notebook.revision,
      path: notebook.local?.path ?? remote?.path ?? notebook.path,
      localError: notebook.localError, remote,
      // Which host the cells last ran on: two pages of one desk can be two different servers, and a
      // summary that omitted this would let the model assume the variables are shared.
      server: this.#pageServer(notebook).url,
      project: remote?.root,
      total: notebook.cells.length,
      cells: notebook.cells.slice(start, start + size).map((cell, offset) => {
        const source = String(cell.source ?? '')
        return {
          index: start + offset + 1,
          id: cell.id,
          kind: cell.kind,
          origin: cell.origin ?? 'user',
          rev: cell.rev,
          status: cell.status,
          ...(cell.unexecuted ? { unexecuted: true } : {}),
          // Omitted rather than null: the model-facing schema says integer, and "never run" is
          // already carried by `status: 'idle'` and the absent execution count.
          ...(cell.executionCount === null || cell.executionCount === undefined ? {} : { executionCount: cell.executionCount }),
          ...(cell.durationMs === null || cell.durationMs === undefined ? {} : { durationMs: cell.durationMs }),
          source: clip(source, maxSource),
          sourceTruncated: source.length > maxSource,
          output: summarizeCellOutputs(cell.outputs, maxOutput),
        }
      }),
    }
  }

  /**
   * One line per cell, attached to the first context note of a session.
   *
   * @param sessionId - Owning DSH session.
   * @returns A short map of the notebook, or undefined when there is nothing to describe.
   */
  outline(sessionId, { metadataOnly = false } = {}) {
    const notebook = this.#peek(sessionId)
    if (notebook === undefined) return undefined
    // The first line has to say which server the cell numbers belong to: cell 3 of a second page is
    // a different kernel, and a model that assumed one namespace would reason about stale variables.
    const page = this.#pageServer(notebook)
    const where = page.url === null
      ? ''
      : page.connected
        ? `, running on ${page.url}`
        : `, bound to ${page.url} (not connected)`
    const lines = [`The notebook "${notebook.name}" this session's panel currently holds (revision ${notebook.revision}${where}):`]
    const cells = metadataOnly ? notebook.cells.slice(0, 32) : notebook.cells
    cells.forEach((cell, index) => {
      if (metadataOnly) {
        lines.push(`${index + 1}. ${cell.kind} · ${cell.unexecuted ? 'modified' : cell.status}`)
        return
      }
      const first = String(cell.source ?? '').split('\n').map((line) => line.trim()).find((line) => line.length > 0)
      const label = first === undefined ? '(empty)' : (first.length > 80 ? `${first.slice(0, 79)}…` : first)
      const bits = [`[${cell.kind}${cell.origin === 'agent' ? ', agent' : ''}]`]
      if (cell.executionCount !== null && cell.executionCount !== undefined) bits.push(`Out[${cell.executionCount}]`)
      if ((cell.outputs ?? []).length > 0) bits.push(`${cell.outputs.length} output block(s)`)
      lines.push(`${index + 1}. ${bits.join(' ')} ${label}`)
    })
    return lines.join('\n')
  }

  /**
   * Create a cell for a run the model is about to perform.
   *
   * The panel and the agent share one kernel, but until now only the user's half of the
   * conversation left a trace there. Recording the model's runs makes the notebook a complete
   * record of the analysis instead of a document with holes in it. The cell is inserted before
   * execution and filled as output arrives, exactly like a user's run.
   *
   * @param sessionId - Owning DSH session.
   * @param source - Code about to run.
   * @returns A recorder: `{cellId, onPhase, onOutput, finish, fail}`.
   */
  beginAgentRun(sessionId, source) {
    const notebook = this.#notebook(sessionId)
    const cell = newCell('code', source, 'agent')
    notebook.owner = sessionId
    prepareRun(cell)
    const runRevision = cell.rev
    notebook.cells.push(cell)
    this.#record(sessionId, notebook, notebook.cells.length - 1, undefined, cell)
    this.#touch(sessionId, notebook)
    this.#emit(sessionId, {
      type: 'insert',
      revision: notebook.revision,
      index: notebook.cells.length - 1,
      cell: cellView(cell),
    })
    const renderer = new OutputRenderer({ asset: this.#asset })
    cell.outputs = renderer.outputs
    const stream = this.#streamInto(sessionId, cell, renderer)
    return {
      cellId: cell.id,
      onPhase: this.#phaseInto(sessionId, notebook, cell),
      onOutput: stream,
      finish: (execution) => {
        this.#settle(sessionId, notebook, cell, execution, { source, runRevision })
        return cellView(cell)
      },
      fail: (error) => {
        // A host-side failure never reached the kernel, so it has no output of its own; the
        // message belongs in `error`, which the panel already renders as its own line.
        cell.status = 'error'
        delete cell.phase
        cell.waitMs ??= Math.max(0, Date.now() - cell.startedAt)
        cell.error = error instanceof Error ? error.message : String(error)
        cell.outputs = renderer.outputs
        cell.rev += 1
        cell.runContext = runContext(source, runRevision, { status: 'error' })
        notebook.updatedAt = Date.now()
        notebook.revision += 1
        this.#scheduleSave(sessionId, notebook)
        this.#rememberRun(sessionId, notebook, cell, source)
        return cellView(cell)
      },
    }
  }

  /**
   * Run one stored cell and wait for it.
   *
   * `runCell` answers as soon as the kernel has the code, which is right for a click and wrong for
   * a tool call: the model asked what the cell prints. This shares the same run path, including
   * the streamed output and the note, and resolves with the execution outcome.
   *
   * @param sessionId - Owning DSH session.
   * @param id - Cell id.
   * @returns The execution outcome, or a rendered-markdown result.
   */
  async runCellNow(sessionId, id) {
    const notebook = this.#notebook(sessionId)
    const cell = this.#cell(notebook, id)
    if (cell.status === 'running') throw new Error('This cell is already running.')
    if (cell.kind === 'markdown') {
      cell.status = 'ok'
      cell.outputs = []
      cell.error = null
      cell.rev += 1
      this.#touch(sessionId, notebook)
      this.#emit(sessionId, { type: 'cell', revision: notebook.revision, cell: cellView(cell) })
      return { status: 'ok', executionCount: null, durationMs: 0, output: '' }
    }
    await this.#beginCodeRun(sessionId, notebook, cell, { note: false })
    // The user may delete the cell while it runs; the execution still belongs to the kernel, but
    // there is no cell left to report it on.
    const settled = notebook.cells.find((candidate) => candidate.id === id)
    if (settled === undefined) {
      return { status: 'error', executionCount: null, durationMs: null, output: '', error: 'the cell was deleted while it ran' }
    }
    return {
      status: settled.status,
      executionCount: settled.executionCount,
      durationMs: settled.durationMs,
      output: summarizeCellOutputs(settled.outputs, 4000),
      ...(settled.error === null || settled.error === undefined ? {} : { error: settled.error }),
    }
  }

  /**
   * The notebook's current revision, which is what the panel's cheap poll compares against.
   *
   * @param sessionId - Owning DSH session.
   * @returns The revision counter.
   */
  revision(sessionId) {
    return this.#notebook(sessionId).revision
  }

  /**
   * The notebook's own path, when the panel was told one; used to name an export.
   *
   * @param sessionId - Owning DSH session.
   * @returns The stored path, or the notebook's name when it is not `main`, or null. Does not
   *   create a notebook.
   */
  notebookPath(sessionId) {
    const notebook = this.#peek(sessionId)
    if (notebook === undefined) return null
    if (notebook.local) return notebook.local.path
    if (notebook.path !== null) return notebook.path
    // `main` exporting as `notebook.ipynb` is the old, predictable name; a second notebook called
    // "Untitled 2" should not overwrite it in the downloads folder.
    return notebook.name === 'main' ? null : notebook.name
  }

  /**
   * Render the notebook as an `nbformat` 4 document.
   *
   * The language comes from the bound kernel so an export from a Julia or R session does not claim
   * to be Python — it is metadata, but it is the metadata JupyterLab uses to pick a kernel back up.
   * A missing or failing kernel costs the field, never the export.
   *
   * @param sessionId - Owning DSH session.
   * @returns The document, ready to serialize.
   */
  async exportDocument(sessionId) {
    const notebook = this.#notebook(sessionId)
    const kernel = await this.#displayKernel(sessionId, this.#pageServer(notebook).key)
    const language = kernel?.name || 'python'
    return notebookToIpynb(notebook.cells, { language, readAsset: this.#readAsset })
  }

  /**
   * Load cells from an `nbformat` 4 document.
   *
   * `mode: 'replace'` is the default because that is what opening a file means; `'append'` exists
   * for folding a downloaded notebook into the one on screen. Imported cells are always marked
   * `origin: 'user'` — the file is the user's, whoever wrote it originally.
   *
   * The whole list is announced as one `replace` event rather than a burst of inserts: the client
   * can apply that without tracking indices, and a partially applied import would be worse than a
   * slightly larger frame.
   *
   * @param sessionId - Owning DSH session.
   * @param document - Parsed `.ipynb` JSON.
   * @param options - Import controls.
   * @param options.mode - `'replace'` (default) or `'append'`.
   * @returns Warnings about everything the panel could not keep; empty when nothing was lost.
   * @throws {Error} When the document is not a supported notebook.
   */
  importDocument(sessionId, document, { mode = 'replace', parsed, localOnly = false } = {}) {
    const notebook = this.#notebook(sessionId)
    parsed ??= ipynbToCells(document, { putAsset: this.#asset })
    const cells = parsed.cells.map((entry) => {
      const cell = newCell(entry.kind, entry.source, 'user')
      cell.outputs = entry.outputs ?? []
      cell.executionCount = entry.executionCount ?? null
      // A file's outputs are history: show the cells as having run, including a failed one, so a
      // traceback does not appear next to a cell labelled idle.
      if (cell.outputs.some((output) => output.type === 'error')) cell.status = 'error'
      else if (cell.outputs.length > 0) cell.status = 'ok'
      return cell
    })
    if (mode === 'append') notebook.cells.push(...cells)
    else notebook.cells = cells
    this.#touch(sessionId, notebook, localOnly)
    if (!localOnly) this.#emit(sessionId, {
      type: 'replace',
      revision: notebook.revision,
      cells: notebook.cells.map(cellView),
    })
    this.#note(sessionId, {
      type: 'import',
      count: cells.length,
      mode,
      dropped: parsed.warnings.length,
    })
    return parsed.warnings
  }

  /**
   * Run all or a reviewed selection through the same per-project sequence. Snapshot ids before
   * starting so appended cells cannot extend the sequence. A selection also pins the reviewed
   * revisions and positions. If another window changes a pending step, stop for a fresh review.
   */
  async runAll(sessionId, { stopOnError = false, selected } = {}) {
    const key = this.#key(sessionId)
    if (this.#runningAll.has(key)) return false
    const notebook = this.#notebook(sessionId)
    if (notebook.cells.some(cell => cell.status === 'running')) return false
    const ids = []
    const reviewed = selected && new Map()
    notebook.cells.forEach((cell, index) => {
      if (cell.kind !== 'code' || !cell.source.trim() || (selected && !selected.has(cell.id))) return
      ids.push(cell.id)
      reviewed?.set(cell.id, { cell, index, rev: cell.rev })
    })
    const server = this.#pageServer(notebook).key
    const state = { stop: false, notebook, startedAt: Date.now(), id: randomUUID(), ids, index: 0 }
    notebook.owner = sessionId
    this.#runningAll.set(key, state)
    this.#emit(sessionId, { type: 'runall', running: true, notebookId: notebook.id,
      revision: notebook.revision, batch: this.batchState(sessionId) })
    let reason
    try {
      for (; state.index < ids.length; state.index++) {
        if (this.#runningAll.get(key) !== state || state.stop || this.#peek(sessionId) !== notebook) break
        const id = ids[state.index]
        const expected = reviewed?.get(id)
        const cell = notebook.cells.find(candidate => candidate.id === id)
        if (server !== this.#pageServer(notebook).key || (expected &&
            (cell !== expected.cell || notebook.cells[expected.index] !== cell || cell.rev !== expected.rev))) {
          reason = 'changed'
          break
        }
        // Plain Run all keeps following edits, skips deleted/blank cells and respects other runs.
        if (!cell || cell.kind !== 'code' || !cell.source.trim() || cell.status === 'running') continue
        await this.#beginCodeRun(sessionId, notebook, cell, { batch: state })
        if (cell.status === 'cancelled' || (stopOnError && cell.status !== 'ok')) break
      }
    } finally {
      if (this.#runningAll.get(key) === state) {
        this.#runningAll.delete(key)
        this.#emit(sessionId, { type: 'runall', running: false, notebookId: notebook.id,
          revision: notebook.revision, ...(reason && { reason }) })
      }
    }
    return true
  }

  /**
   * Ask a running sequence to stop after the cell that is executing.
   *
   * The executing cell is not interrupted here: `interrupt` already sends that to the kernel, and a
   * user pressing stop wants "stop after this one" or "kill this one" as two separate decisions.
   *
   * @param sessionId - Owning DSH session.
   * @returns Whether a sequence was running.
   */
  stopRunAll(sessionId) {
    const state = this.#runningAll.get(this.#key(sessionId))
    if (state === undefined) return false
    state.stop = true
    return true
  }

  /**
   * Apply one panel command.
   *
   * `runCell` answers as soon as the run has started: the output arrives through
   * {@link Notebooks.subscribe}. Everything else is synchronous enough to answer with the new view.
   *
   * @param sessionId - Owning DSH session.
   * @param command - `{ action, ... }` as sent by the panel.
   * @param options - Extra fields merged into the returned view.
   * @param controls - Extra behaviour.
   * @param controls.note - Set false for a command the model issued: its own action must not come
   *   back to it as a note about what the user did.
   * @returns The updated view.
   */
  async command(sessionId, command, options = {}, { note = true } = {}) {
    const notebook = this.#notebook(sessionId)
    const action = String(command?.action ?? '')
    if (command?.expectedPage && command.expectedPage !== notebook.id) throw new Error('Notebook changed. Refresh the panel.')
    if (['updateCell', 'runCell'].includes(action) && typeof command.base === 'string') {
      const saved = this.#cell(notebook, command.id).source
      if (saved !== command.base && saved !== command.source) throw new Error('Cell changed. Review the saved source before replacing it.')
    }
    // A command sent by `jupyter_notebook` is the model acting, not the user: telling the model
    // about its own edit on the next step would read as if the user had made it.
    const notify = note ? (event) => this.#note(sessionId, event) : () => {}
    if ((action === 'addCell' || action === 'runPlan') && command.projectRoot !== undefined) {
      this.#checkProject(sessionId, notebook, { ...command, root: command.projectRoot })
    }
    switch (action) {
      case 'quoteExperiment': {
        const entry = notebook.experiments?.find(item => item.id === command.recordId)
        if (!entry || command.notebookId !== notebook.id || command.revision !== notebook.revision) {
          throw new Error('Experiment changed. Review it again.')
        }
        if (!this.#activity?.record) throw new Error('Notebook context is unavailable')
        const { name, params, metrics, run } = entry
        const page = { ...this.contextPage(sessionId), server: run.server, project: undefined }
        this.#activity.record(sessionId, {
          type: 'reference', part: 'experiment', id: entry.id, rev: notebook.revision,
          excerpt: JSON.stringify({ name, params, metrics, durationMs: run.durationMs, status: run.status }),
          execution: { kernelId: run.kernelId }, finishedAt: run.finishedAt, runId: run.runId,
        }, page)
        break
      }
      case 'saveExperiment':
      case 'copyExperiment':
      case 'deleteExperiment':
      case 'checkpoint':
      case 'restoreCheckpoint':
      case 'deleteCheckpoint':
      case 'reviewRound': {
        if (this.isRunningAll(sessionId)) throw new Error('Wait for execution to finish.')
        const changed = journalCommand(notebook, command, newCell)
        this.#touch(sessionId, notebook, !changed)
        this.#emit(sessionId, { type: 'notebook', notebook: notebook.name })
        if (changed) notify({ type: 'restore', action })
        break
      }
      case 'addCell': {
        if (command.notebookId && command.notebookId !== notebook.id) throw new Error('Notebook changed.')
        if (command.kernelId && (command.server !== this.#pageServer(notebook).key ||
            (await this.freshKernel(sessionId)).kernel?.id !== command.kernelId ||
            this.#peek(sessionId) !== notebook || command.server !== this.#pageServer(notebook).key)) throw new Error('Kernel changed.')
        // The panel never sends `origin`; `jupyter_notebook` does, so a cell the model wrote is
        // marked the same way as a cell it ran.
        const cell = newCell(command.kind, command.source, command.origin)
        const index = command.afterId === undefined ? notebook.cells.length : notebook.cells.findIndex((c) => c.id === command.afterId) + 1
        const at = index <= 0 ? notebook.cells.length : index
        notebook.cells.splice(at, 0, cell)
        if (!note) this.#record(sessionId, notebook, at, undefined, cell)
        this.#touch(sessionId, notebook)
        notify({ type: 'add', index: at, id: cell.id, kind: cell.kind, source: cell.source })
        break
      }
      case 'clearHistory': {
        const cell = this.#selectedCell(notebook, command)
        if (cell.history?.length) {
          delete cell.history
          cell.rev += 1
          this.#touch(sessionId, notebook, true)
        }
        break
      }
      case 'restoreRun':
      case 'updateCell': {
        if (action === 'restoreRun') {
          const target = this.#selectedCell(notebook, command)
          if (target.kind !== 'code') throw new Error('Only code cells can restore a run.')
          if (target.status === 'running' || this.isRunningAll(sessionId)) throw new Error('Wait for execution to finish.')
          const run = historyRun(target, command.runId)
          if (run.sourceTruncated) throw new Error('An incomplete source snapshot cannot be restored.')
          // Only the source is restored. Keep the current outputs, provenance and
          // execution hash so the usual modified marker describes exactly what ran.
          command = { id: target.id, source: run.source }
        }
        const cell = this.#cell(notebook, command.id)
        const index = notebook.cells.indexOf(cell)
        const original = !note && sourceEntry(cell)
        const before = { kind: cell.kind, source: cell.source }
        if (cell.status === 'running' && command.kind === 'markdown') throw new Error('Wait for execution to finish.')
        if (typeof command.source === 'string') {
          if (command.source !== cell.source) {
            // A rewrite by the model keeps the text it replaced, so the panel can show what it did
            // instead of swapping the user's code out from under them. A second rewrite keeps the
            // *first* baseline: the diff should show everything the model changed since the user
            // last touched the cell, and undo should restore the user's own text. The user's edit
            // is the new baseline and clears any marker still sitting on the cell.
            cell.previousSource = command.origin === 'agent' ? (cell.previousSource ?? cell.source) : null
            cell.source = command.source
          } else if (command.origin !== 'agent') {
            cell.previousSource = null
          }
        }
        if (command.kind !== undefined && CELL_KINDS.has(command.kind) && command.kind !== cell.kind) {
          cell.kind = command.kind
          // What a code cell printed says nothing about the prose that replaces it.
          if (cell.kind === 'markdown') clearRun(cell)
        }
        if (before.source !== cell.source || before.kind !== cell.kind) {
          cell.unexecuted = cell.kind === 'code' && sourceHash(cell.source) !== cell.executedHash
        }
        cell.rev += 1
        if (!note) this.#record(sessionId, notebook, index, original, cell)
        this.#touch(sessionId, notebook)
        notify({
          type: 'edit',
          index,
          id: cell.id,
          kind: cell.kind,
          source: cell.source,
          before,
        })
        break
      }
      case 'dismissDiff': {
        // The user has read the model's version and accepts it: drop the baseline, keep the text.
        const cell = this.#cell(notebook, command.id)
        if (cell.previousSource !== null) {
          cell.previousSource = null
          cell.rev += 1
          this.#touch(sessionId, notebook)
        }
        break
      }
      case 'revertCell': {
        const cell = this.#cell(notebook, command.id)
        if (typeof cell.previousSource !== 'string') throw new Error('this cell has no earlier version to restore')
        const index = notebook.cells.indexOf(cell)
        const before = { kind: cell.kind, source: cell.source }
        cell.source = cell.previousSource
        cell.unexecuted = cell.kind === 'code' && sourceHash(cell.source) !== cell.executedHash
        cell.previousSource = null
        cell.rev += 1
        this.#touch(sessionId, notebook)
        // The revert is the user's edit, so it is reported as one; the model should know that the
        // text it wrote is no longer what the notebook holds.
        notify({
          type: 'edit',
          index,
          id: cell.id,
          kind: cell.kind,
          source: cell.source,
          before,
        })
        break
      }
      case 'deleteCell': {
        const index = notebook.cells.findIndex((c) => c.id === command.id)
        if (index === -1) throw new Error(`cell ${command.id} is not in this notebook`)
        const [removed] = notebook.cells.splice(index, 1)
        const replaced = notebook.cells.length === 0
        if (!note) this.#record(sessionId, notebook, index, sourceEntry(removed))
        if (replaced) {
          notebook.cells.push(newCell('code'))
          if (!note) this.#record(sessionId, notebook, 0, undefined, notebook.cells[0])
        }
        this.#touch(sessionId, notebook)
        notify({
          type: 'delete',
          index,
          id: removed.id,
          kind: removed.kind,
          source: removed.source,
          replaced,
        })
        break
      }
      case 'moveCell': {
        const index = notebook.cells.findIndex((c) => c.id === command.id)
        if (index === -1) throw new Error(`cell ${command.id} is not in this notebook`)
        const target = index + (command.delta < 0 ? -1 : 1)
        if (target < 0 || target >= notebook.cells.length) break
        const [cell] = notebook.cells.splice(index, 1)
        notebook.cells.splice(target, 0, cell)
        this.#touch(sessionId, notebook)
        break
      }
      case 'clearOutput': {
        const cell = this.#cell(notebook, command.id)
        const index = notebook.cells.indexOf(cell)
        if (cell.status === 'running') throw new Error('Wait for execution to finish.')
        clearRun(cell)
        cell.rev += 1
        this.#touch(sessionId, notebook)
        notify({ type: 'clear', index, id: cell.id, kind: cell.kind })
        break
      }
      case 'clearAllOutputs': {
        const count = notebook.cells.length
        if (notebook.cells.some(cell => cell.status === 'running')) throw new Error('Wait for execution to finish.')
        for (const cell of notebook.cells) {
          clearRun(cell)
          cell.rev += 1
        }
        this.#touch(sessionId, notebook)
        notify({ type: 'clear-all', count })
        break
      }
      case 'cancelQueued': {
        const cell = this.#selectedCell(notebook, command)
        const run = manualRuns.get(cell)
        if (cell.phase !== 'queued' || !run?.cancel?.()) throw new Error('This cell is no longer waiting in the queue.')
        // Wait for this cell's normal settlement and SSE event, never its predecessor.
        await run.done
        break
      }
      case 'runCell': {
        const cell = this.#cell(notebook, command.id)
        if (cell.status === 'running') throw new Error('This cell is already running.')
        // The editor sends its draft with the run, so `Shift+Enter` is one request instead of an
        // update followed by a run — every avoided round trip is a visible delay on a click.
        if (typeof command.source === 'string' && command.source !== cell.source) {
          cell.source = command.source
          cell.previousSource = null
          cell.unexecuted = cell.kind === 'code' && sourceHash(cell.source) !== cell.executedHash
        }
        // A markdown cell is prose: running it renders it. Nothing goes to the kernel, and no
        // kernel is started for it — which is also why it never fails on a server that has none.
        if (cell.kind === 'markdown') {
          cell.status = 'ok'
          cell.outputs = []
          cell.error = null
          cell.rev += 1
          this.#touch(sessionId, notebook)
          this.#emit(sessionId, { type: 'cell', revision: notebook.revision, cell: cellView(cell) })
          notify({
            type: 'markdown',
            index: notebook.cells.indexOf(cell),
            id: cell.id,
            source: cell.source,
          })
          break
        }
        // The run is owned by the notebook, so the command answers now and the output streams.
        this.#beginCodeRun(sessionId, notebook, cell, { note }).catch(() => {})
        break
      }
      case 'attachKernel':
      case 'detachKernel': {
        const { server, notebookId, kernelId, path, expectedKernelId } = command
        if (!this.#kernelAction) throw new Error('Kernel commands are unavailable.')
        if (typeof kernelId !== 'string' || !kernelId ||
            (action === 'attachKernel' && (typeof path !== 'string' || !path))) {
          throw new Error('Select a notebook and kernel.')
        }
        const linked = () => [...this.#desk(sessionId).docs.values()]
          .filter(doc => doc.remote?.server === server && doc.remote.path === path)
        // Check again immediately before the runtime commits the new channel.
        // A slow handshake must never act on behalf of a page the user has left.
        const guard = () => {
          const current = this.#pageServer(notebook)
          if (this.#peek(sessionId) !== notebook || notebook.id !== notebookId || !current.connected || current.key !== server) {
            throw new Error('Notebook or server changed. Refresh the panel.')
          }
          if (this.isRunning(sessionId) || this.#runningAll.has(this.#key(sessionId)) ||
              [...this.#desk(sessionId).docs.values()].some(doc => doc.cells.some(cell => cell.status === 'running'))) {
            throw new Error('Wait for execution to finish before switching kernels.')
          }
          if (action === 'attachKernel' && linked().some(doc => this.#saving.has(doc))) {
            throw new Error('Wait for the pending save before sharing this notebook’s kernel.')
          }
        }
        guard()
        const page = this.contextPage(sessionId)
        await this.#kernelAction(action, sessionId, { server, kernelId, path, expectedKernelId, guard })
        if (action === 'attachKernel') {
          // Autosave must not overwrite a DSH file now being edited in JupyterLab.
          const conflicts = linked()
          for (const doc of conflicts) {
            clearTimeout(this.#timers.get(doc))
            this.#timers.delete(doc)
            doc.remote.status = 'conflict'
          }
          if (conflicts.length) this.#flushPersistence(sessionId)
        }
        if (note) this.#note(sessionId, { type: 'kernel', action }, page)
        this.kernelChanged(sessionId, server)
        return this.view(sessionId, options)
      }
      case 'restartKernel':
      case 'interrupt':
      case 'startKernel': {
        // Stopping the cell that is running is also a decision about the sequence around it;
        // without this, interrupting one cell of a run-all starts the next one a moment later.
        if (action === 'interrupt') this.stopRunAll(sessionId)
        // Kernel lifecycle follows the page too: restarting "the kernel" of a remote page must not
        // restart the local one. The handler receives the resolved key the same way `execute` does.
        const server = this.#pageServer(notebook).key ?? undefined
        const page = this.contextPage(sessionId)
        const outcome = this.#kernelAction
          ? await this.#kernelAction(action, sessionId, { ...options, server })
          : 'kernel commands are unavailable'
        if (note) this.#note(sessionId, { type: 'kernel', action }, page)
        return await this.view(sessionId, { ...options, message: outcome })
      }
      case 'skipRunCell':
      case 'stopRunAll': {
        const state = this.#runningAll.get(this.#key(sessionId))
        if (!state || state.notebook !== notebook || command.notebookId !== notebook.id ||
            command.batchId !== state.id || state.stop) throw new Error('The run queue has changed.')
        if (action === 'stopRunAll') this.stopRunAll(sessionId)
        else {
          const index = state.ids.indexOf(command.id)
          if (index <= state.index) throw new Error('This cell is no longer waiting.')
          state.ids.splice(index, 1)
        }
        this.#emit(sessionId, { type: 'runall', running: true, notebookId: notebook.id,
          revision: notebook.revision, batch: this.batchState(sessionId) })
        break
      }
      case 'runPlan':
      case 'runAll': {
        // A separate verb ensures an older host can never interpret a partial run as Run all.
        let selected
        if (action === 'runPlan') {
          if (command.expectedKernelId !== undefined) {
            const result = await this.freshKernel(sessionId)
            if (result.notebookId !== notebook.id || this.#peek(sessionId) !== notebook ||
                (result.kernel?.id ?? null) !== command.expectedKernelId) throw new Error('Kernel changed. Review recovery again.')
          }
          if (command.notebookId !== notebook.id || command.revision !== notebook.revision ||
              command.server !== this.#pageServer(notebook).key) throw new Error('Notebook changed. Review the run plan again.')
          if (!Array.isArray(command.ids) || !command.ids.length || command.ids.length > notebook.cells.length ||
              new Set(command.ids).size !== command.ids.length) throw new Error('Select code cells to run.')
          selected = new Set(command.ids)
        }
        if (command.notebookId && command.notebookId !== notebook.id) throw new Error('Notebook changed. Check your drafts.')
        if (this.#runningAll.has(this.#key(sessionId)) || notebook.cells.some(cell => cell.status === 'running')) {
          throw new Error('Wait for execution to finish.')
        }
        // Validate the entire batch before touching any source. Never save unrelated drafts.
        const edits = new Map()
        const cells = new Map(notebook.cells.map(cell => [cell.id, cell]))
        for (const { id, source, base } of command.drafts ?? []) {
          const cell = cells.get(id)
          if (!cell || edits.has(cell) || (selected && !selected.has(id)) ||
              typeof source !== 'string' || (cell.source !== source && base !== cell.source)) {
            throw new Error('Cell changed. Check your draft before running.')
          }
          edits.set(cell, source)
        }
        for (const id of selected ?? []) {
          const cell = cells.get(id)
          if (cell?.kind !== 'code' || !(edits.get(cell) ?? cell.source).trim()) {
            throw new Error('Select only non-empty code cells from the active notebook.')
          }
        }
        for (const [cell, source] of edits) {
          if (cell.source === source) continue
          const before = { kind: cell.kind, source: cell.source }
          cell.source = source
          cell.previousSource = null
          cell.unexecuted = cell.kind === 'code' && sourceHash(source) !== cell.executedHash
          cell.rev += 1
          notify({ type: 'edit', index: notebook.cells.indexOf(cell), id: cell.id, kind: cell.kind, before, source })
        }
        if (edits.size) {
          this.#touch(sessionId, notebook)
          // A sibling's next cell event can advance its revision past the new saved sources.
          if (this.#workspaces) this.#emit(sessionId, { type: 'notebook', notebook: notebook.name })
        }
        // The sequence runs in the background like any other run: the panel needs the stop button
        // now, and the output arrives on the stream cell by cell.
        this.runAll(sessionId, { stopOnError: command.stopOnError === true, selected }).catch(() => {})
        break
      }
      case 'importNotebook': {
        const warnings = this.importDocument(sessionId, command.document, { mode: command.mode })
        // The message is what the panel shows after the file lands: a count, plus one line per
        // thing that could not be kept.
        return await this.view(sessionId, {
          ...options,
          message: warnings.length === 0
            ? undefined
            : `${warnings.length} item(s) could not be imported:\n${warnings.slice(0, 6).join('\n')}`,
        })
      }
      case 'setProject':
      case 'openRemote':
      case 'saveRemote': {
        const message = await this.#remoteCommand(sessionId, notebook, command)
        return this.view(sessionId, { ...options, message })
      }
      case 'referenceCell': {
        if (note) this.#referenceCell(sessionId, notebook, command)
        break
      }
      case 'setSyncMode': {
        if (!['smart', 'compact', 'off'].includes(command.mode)) throw new Error('Unknown sync mode')
        const desk = this.#desk(sessionId)
        if ((desk.syncMode ?? 'smart') !== command.mode) {
          for (const id of this.#workspace(sessionId)?.sessionIds ?? [sessionId]) {
            this.#activity?.forget?.(id, { keepReferences: true })
          }
          desk.syncMode = command.mode
          desk.syncEpoch = (desk.syncEpoch ?? 0) + 1
          this.#flushPersistence(sessionId)
        }
        break
      }
      case 'discardNote': {
        this.#activity?.remove?.(sessionId, command.uid)
        break
      }
      case 'discardNotes': {
        // Dropping queued notes changes no cell, so there is deliberately no revision bump: the
        // next view simply has nothing to report.
        this.discardNotes(sessionId)
        break
      }
      case 'setPath': {
        notebook.path = command.path === undefined || command.path === null ? null : String(command.path)
        this.#touch(sessionId, notebook)
        break
      }
      case 'newNotebook': {
        const desk = this.#desk(sessionId)
        if (openNames(desk).length >= MAX_NOTEBOOKS) {
          throw new Error(`this project already holds ${MAX_NOTEBOOKS} notebooks; close a notebook before adding another`)
        }
        // A sequence belongs to the page it was started on; leaving it running unseen would strand
        // a kernel at work with no stop button anywhere.
        // The new page inherits the server of the page it was opened from unless the caller names
        // one: "+" means "another page of what I am doing", and it already runs on a host.
        const previous = this.#pageServer(desk.docs.get(desk.active))
        const requested = command.server === undefined || command.server === null ? '' : String(command.server).trim()
        const server = requested.length === 0
          ? previous.key
          : this.#matchServer(previous.registry, requested).key
        // Only standalone legacy model callers may still request a pathless scratch page.
        const file = (this.#workspaces || command.path !== undefined) ? localFile(command.path) : undefined
        const name = uniqueName(desk, command.notebook ?? file?.split('/').pop().slice(0, -6))
        const page = freshNotebook(name, server ?? null)
        page.owner = sessionId
        if (file) {
          const document = notebookToIpynb(page.cells, { language: 'python' })
          page.local = writeNotebook(this.#root(sessionId), file, document)
        }
        this.stopRunAll(sessionId)
        desk.docs.set(name, page)
        desk.active = name
        if (file) this.#scheduleSave(sessionId, page)
        this.#flushPersistence(sessionId)
        // A second window is looking at the same desk: the page changed under it, and a patch to
        // the cell list cannot express that. It reads the whole view again instead.
        this.#emit(sessionId, { type: 'notebook', notebook: name, server: page.server })
        notify({
          type: 'newNotebook',
          name,
          server: this.#pageServer(page).url,
          previousServer: previous.url,
        })
        break
      }
      case 'renameNotebook':
      case 'closeNotebook':
      case 'deleteNotebook': {
        const desk = this.#desk(sessionId)
        const oldName = notebook.name
        // A confirmation in a stale tab must never delete a different document.
        if (command.notebook !== oldName || command.notebookId !== notebook.id) {
          throw new Error('The active notebook changed. Please try again.')
        }
        const previous = this.#pageServer(notebook)
        if (action === 'renameNotebook') {
          const name = typeof command.name === 'string' ? command.name.trim() : ''
          if (!name || name.length > NOTEBOOK_NAME_MAX || /[\u0000-\u001f]/.test(name)) {
            throw new Error(`Enter a notebook name of 1–${NOTEBOOK_NAME_MAX} characters.`)
          }
          if (name === oldName) break
          if (desk.docs.has(name)) throw new Error(`A notebook named "${name}" already exists.`)
          notebook.name = name
          desk.docs = new Map([...desk.docs.values()].map(doc => [doc.name, doc]))
          desk.active = name
        } else {
          if (action === 'deleteNotebook') {
            if (command.confirm !== true) throw new Error('Confirm notebook deletion first.')
            if (notebook.cells.some(cell => cell.status === 'running')) throw new Error('Wait for execution to finish before deleting.')
          }
          this.stopRunAll(sessionId)
          const names = openNames(desk)
          const index = names.indexOf(oldName)
          let next = names[index + 1] ?? names[index - 1]
          if (next === undefined) {
            next = uniqueName(desk)
            desk.docs.set(next, freshNotebook(next, notebook.server))
          }
          if (action === 'closeNotebook') notebook.closed = true
          else desk.docs.delete(oldName)
          desk.active = next
        }
        const target = desk.docs.get(desk.active)
        const page = this.#pageServer(target)
        this.#flushPersistence(sessionId)
        this.#emit(sessionId, {
          type: 'notebook', notebook: target.name, server: page.key,
          ...(action === 'deleteNotebook' ? { deletedId: notebook.id } : {}),
        })
        notify({ type: action, oldName, name: target.name, count: target.cells.length,
          server: page.url, previousServer: previous.url })
        break
      }
      case 'switchNotebook': {
        const desk = this.#desk(sessionId)
        const name = String(command.notebook ?? '').trim()
        if (name.length === 0) throw new Error('switching needs a notebook name')
        if (!desk.docs.has(name)) throw new Error(`there is no notebook named "${name}"`)
        const previous = this.#pageServer(desk.docs.get(desk.active))
        if (desk.docs.get(name).closed && openNames(desk).length >= MAX_NOTEBOOKS) {
          throw new Error('Close a notebook before reopening another.')
        }
        desk.docs.get(name).closed = false
        this.stopRunAll(sessionId)
        desk.active = name
        const target = desk.docs.get(name)
        const page = this.#pageServer(target)
        this.#persist(sessionId)
        // See newNotebook: switching is a different document, not an edit to this one. The server
        // rides along because the page's kernel lives on it, and the client has to re-read the
        // whole view anyway (a patch cannot express "different document, possibly different host").
        this.#emit(sessionId, { type: 'notebook', notebook: name, server: page.key })
        notify({
          type: 'switchNotebook',
          name,
          count: target.cells.length,
          server: page.url,
          previousServer: previous.url,
        })
        break
      }
      case 'connectServer': {
        const url = typeof command.url === 'string' ? command.url.trim() : ''
        if (url.length === 0) throw new Error('adding a connection needs a server url')
        if (typeof this.#connectServer !== 'function') throw new Error('adding a server connection is unavailable')
        const patch = { url }
        // Only fields the panel actually filled in travel: a blank input means "not given", not an
        // empty credential that would overwrite the ones already stored for that address.
        for (const field of ['name', 'token', 'password', 'username', 'cookie', 'kernelName']) {
          if (typeof command[field] === 'string' && command[field].trim().length > 0) patch[field] = command[field]
        }
        const { key, url: serverUrl, authMode, kernelspecs } = await this.#connectServer(patch)
        const name = this.#registry().servers.find(entry => entry.key === key)?.name
        // The set of connections changed, and no cell revision can express that: every open window
        // re-reads the view so the picker and the "not connected" rows are true again.
        this.#emit(sessionId, { type: 'notebook', notebook: notebook.name, server: this.#pageServer(notebook).key })
        notify({ type: 'connectServer', url: serverUrl, ...(name === undefined ? {} : { name }), authMode })
        return await this.view(sessionId, {
          ...options,
          message: `connected to ${serverUrl} (${authMode} auth); ${kernelspecs.length} kernelspec(s)`,
        })
      }
      case 'forgetServer': {
        const value = typeof command.server === 'string' ? command.server.trim() : ''
        if (value.length === 0) throw new Error('forgetting a connection needs a server')
        if (typeof this.#forgetServer !== 'function') throw new Error('forgetting a server connection is unavailable')
        // Read the name before the removal: afterwards the registry no longer describes it.
        const wanted = serverSpelling(value)
        const known = this.#registry().servers.find(entry => serverSpelling(entry.key) === wanted)
        const { url: serverUrl, removed } = await this.#forgetServer(value)
        // Pages bound to the removed key keep it: they still say which host they belong to and
        // simply report themselves as not connected (a run raises the host's readable error).
        // Silently repointing them at the default server would move the user's notebook to a host
        // they never chose.
        this.#emit(sessionId, { type: 'notebook', notebook: notebook.name, server: this.#pageServer(notebook).key })
        notify({
          type: 'forgetServer',
          url: serverUrl,
          ...(known?.name === undefined ? {} : { name: known.name }),
        })
        return await this.view(sessionId, {
          ...options,
          message: removed ? `disconnected from ${serverUrl}` : `${serverUrl} was not connected`,
        })
      }
      case 'bindServer': {
        const value = typeof command.server === 'string' ? command.server.trim() : ''
        if (value.length === 0) throw new Error('binding needs a server')
        const previous = this.#pageServer(notebook)
        const match = this.#matchServer(previous.registry, value)
        // A sequence belongs to the page — and so to the kernel — it was started on: letting it
        // continue after a rebind would report results from another host into these cells.
        this.stopRunAll(sessionId)
        notebook.server = match.key
        if (notebook.local) this.#scheduleSave(sessionId, notebook)
        // Flush rather than defer: a binding that does not survive a reload would run tomorrow's
        // cells on the default server while the header still showed the chosen one.
        this.#flushPersistence(sessionId)
        this.#emit(sessionId, { type: 'notebook', notebook: notebook.name, server: match.key })
        notify({
          type: 'bindServer',
          url: match.url,
          ...(match.name === undefined ? {} : { name: match.name }),
          previousServer: previous.url,
        })
        return await this.view(sessionId, { ...options, message: `this notebook now runs on ${match.url}` })
      }
      case 'reset': {
        const desk = this.#desk(sessionId)
        let count = 0
        for (const doc of desk.docs.values()) count += doc.cells.length
        const key = this.#key(sessionId)
        this.#notebooks.delete(key)
        const timer = this.#pendingPersistence.get(key)
        if (timer !== undefined) {
          clearTimeout(timer)
          this.#pendingPersistence.delete(key)
        }
        try {
          if (key === sessionId) unlinkSync(this.#file(key))
          else this.#notebooks.set(key, { active: 'main', docs: new Map([['main', freshNotebook()]]) })
        } catch {
          // Nothing to remove.
        }
        const reset = this.#desk(sessionId)
        reset.projects = desk.projects
        reset.syncMode = desk.syncMode
        reset.syncEpoch = (desk.syncEpoch ?? 0) + 1
        if (key !== sessionId || reset.projects || (reset.syncMode && reset.syncMode !== 'smart')) this.#flushPersistence(sessionId)
        for (const id of this.#workspace(sessionId)?.sessionIds ?? []) {
          if (id !== sessionId) this.discardNotes(id)
        }
        if (reset.syncMode === 'compact' || reset.syncMode === 'off') this.discardNotes(sessionId)
        this.#emit(sessionId, { type: 'notebook', notebook: reset.active })
        notify({ type: 'reset', count })
        break
      }
      default:
        throw new Error(`unknown notebook action "${action}"`)
    }
    // A later execution event can advance the poll cursor past an earlier edit.
    // Reload sibling panels for mutations that have no stream patch of their own.
    if (this.#workspaces && ['addCell', 'updateCell', 'deleteCell', 'restoreRun', 'moveCell', 'revertCell',
      'clearOutput', 'clearAllOutputs', 'clearHistory', 'dismissDiff'].includes(action)) {
      this.#emit(sessionId, { type: 'notebook', notebook: notebook.name })
    }
    return await this.view(sessionId, options)
  }

  /**
   * Start one cell's execution and return immediately.
   *
   * The run is tracked so `idle()` can wait for it, and every outcome — including a thrown
   * execution error — is written back into the cell and announced.
   *
   * @param sessionId - Owning DSH session.
   * @param notebook - The notebook record the cell belongs to.
   * @param cell - The cell to run.
   * @returns The tracked run promise; callers that need the result can await it.
   */
  #startRun(sessionId, notebook, cell, { note = true } = {}) {
    const renderer = new OutputRenderer({ asset: this.#asset })
    cell.outputs = renderer.outputs
    // Tool requests have their own cancellation semantics. Only manual runs
    // (including the current step of a batch) may be withdrawn by the panel.
    const manual = note ? {} : undefined
    if (manual) manualRuns.set(cell, manual)
    // `#run` handles its own failures, but a promise that nobody awaits still has to be safe to
    // reject: this is a long-lived process, and an unhandled rejection would take the host down.
    const run = this.#run(sessionId, notebook, cell, renderer, { note }).catch(() => undefined)
    if (manual) manual.done = run
    let runs = this.#runs.get(sessionId)
    if (runs === undefined) {
      runs = new Set()
      this.#runs.set(sessionId, runs)
    }
    runs.add(run)
    run.finally(() => {
      runs.delete(run)
      if (runs.size === 0 && this.#runs.get(sessionId) === runs) this.#runs.delete(sessionId)
    })
    return run
  }

  /**
   * Mark a code cell as running, announce it, and launch it.
   *
   * Shared by the panel's `runCell` (which ignores the promise) and the `jupyter_notebook` tool
   * (which awaits it), so both produce the same streaming events, notes and final state.
   *
   * @param sessionId - Owning DSH session.
   * @param notebook - The notebook record.
   * @param cell - The cell to run.
   * @returns The run promise.
   */
  #beginCodeRun(sessionId, notebook, cell, { note = true, batch } = {}) {
    notebook.owner = sessionId
    prepareRun(cell)
    notebook.updatedAt = Date.now()
    notebook.revision += 1
    this.#saveLocal(sessionId, notebook)
    // Persist the source before running so a reload mid-execution keeps the edit. This write
    // is synchronous on purpose: the cell may run for minutes.
    this.#flushPersistence(sessionId)
    this.#emit(sessionId, { type: 'cell', notebookId: notebook.id, revision: notebook.revision, cell: cellView(cell),
      ...(batch && { batchId: batch.id, batchIndex: batch.index }) })
    return this.#startRun(sessionId, notebook, cell, { note })
  }

  // Keep the running lock throughout preparation and queueing. The actual send time
  // comes from KernelConnection, never guessed from output (some cells have none).
  #phaseInto(sessionId, notebook, cell) {
    return (phase, at = Date.now(), cancel) => {
      if (cell.status !== 'running' || !notebook.cells.includes(cell)) return
      const manual = manualRuns.get(cell)
      if (manual) manual.cancel = phase === 'queued' && typeof cancel === 'function' ? cancel : undefined
      cell.phase = phase
      if (phase === 'executing') {
        cell.executingAt = at
        cell.waitMs = Math.max(0, at - cell.startedAt)
      } else {
        // An aborted request may be retried behind another cell.
        delete cell.executingAt
        delete cell.waitMs
      }
      cell.rev += 1
      notebook.revision += 1
      this.#emit(sessionId, { type: 'cell', notebookId: notebook.id, revision: notebook.revision, cell: cellView(cell) })
    }
  }

  /**
   * Translate kernel output into stream events for one cell.
   *
   * @param sessionId - Owning DSH session.
   * @param cell - The cell the output belongs to.
   * @param renderer - Its incremental renderer.
   * @returns The `onOutput` callback handed to the execution layer.
   */
  #streamInto(sessionId, cell, renderer) {
    // Resolve once per run, not once for each chunk printed by the kernel.
    const key = this.#key(sessionId)
    return (output) => {
      if (output.kind === 'clear') {
        renderer.clear()
        cell.outputs = renderer.outputs
        this.#broadcast(key, { type: 'clear', cellId: cell.id })
        return
      }
      for (const patch of renderer.push(output) ?? []) {
        if (patch.kind === 'append') {
          this.#broadcast(key, { type: 'append', cellId: cell.id, output: patch.output })
        } else if (patch.kind === 'text') {
          this.#broadcast(key, { type: 'text', cellId: cell.id, index: patch.index, text: patch.text })
        }
      }
    }
  }

  /**
   * Write one execution's outcome back into its cell and announce the final state.
   *
   * Rebuilds from the authoritative output list: the incremental view exists to be watched, but
   * the cell that is kept (and mirrored to disk) has to match a non-streamed run exactly.
   *
   * @param sessionId - Owning DSH session.
   * @param notebook - The notebook record.
   * @param cell - The cell that ran.
   * @param execution - Normalized execution result.
   * @param submitted - Source, cell revision and server captured before execution.
   * @returns The settled cell.
   */
  #settle(sessionId, notebook, cell, execution, { source, runRevision, server }) {
    delete cell.phase
    cell.status = execution.status === 'ok' ? 'ok' : execution.status
    if (cell.status === 'cancelled') cell.waitMs = Math.max(0, Date.now() - cell.startedAt)
    cell.executionCount = execution.executionCount ?? null
    cell.durationMs = execution.durationMs ?? null
    cell.outputs = renderableOutputs(execution.outputs, { asset: this.#asset })
    // A non-ok DSH-side outcome (timeout, abort, disconnect) is worth showing next to the
    // cell even when the kernel produced no traceback of its own.
    if (execution.status !== 'ok' && execution.status !== 'error' && execution.message !== undefined) {
      cell.outputs.push({ type: 'error', text: execution.message })
    }
    cell.runContext = runContext(source, runRevision, execution, server)
    if (execution.status === 'ok' || execution.executionCount != null) {
      cell.executedHash = cell.runContext.hash
      cell.unexecuted = cell.source !== source
    }
    cell.rev += 1
    notebook.updatedAt = Date.now()
    notebook.revision += 1
    if (execution.kernelspec) notebook.language = execution.kernelspec
    if (!execution.server || execution.server === this.#pageServer(notebook).key) this.#scheduleSave(sessionId, notebook)
    this.#rememberRun(sessionId, notebook, cell, source)
    return cell
  }

  /**
   * Execute one cell, streaming its output as it arrives.
   *
   * @param sessionId - Owning DSH session.
   * @param notebook - The notebook record.
   * @param cell - The cell being run.
   * @param renderer - The incremental renderer the cell's outputs are built with.
   * @returns The normalized execution outcome.
   */
  async #run(sessionId, notebook, cell, renderer, { note = true } = {}) {
    // The source as it was when the run started: the user may edit the cell while it executes,
    // and a note that quoted the newer text next to the older output would mislead the model.
    const source = cell.source
    const runRevision = cell.rev
    const page = this.contextPage(sessionId)
    const epoch = this.#desk(sessionId).syncEpoch
    const ticket = {}
    const index = notebook.cells.indexOf(cell)
    if (note) this.#note(sessionId, { type: 'run-start', ticket, index, id: cell.id, kind: cell.kind, source }, page)
    // The server is resolved once, at the start: rebinding the page while a cell runs must not move
    // the execution that was already handed to a kernel (the binding only affects the next run).
    const server = this.#pageServer(notebook).key ?? undefined
    /** How this run ended, normalized for the note written below. */
    let outcome
    const onOutput = this.#streamInto(sessionId, cell, renderer)
    try {
      const execution = await this.#execute(sessionId, source, {
        // No `signal`: a run belongs to the notebook, not to the request that started it. A page
        // refresh used to abort the POST, and that abort was wired all the way to an interrupt,
        // so reloading the page killed the cell the user was waiting for.
        onOutput,
        onPhase: this.#phaseInto(sessionId, notebook, cell),
        // Which connection this page runs on. Undefined means "nothing is configured"; a key that
        // is no longer connected is passed as-is on purpose, so the host raises its readable
        // "not configured" error instead of falling back to another server behind the user's back.
        server,
      })
      outcome = execution
      this.#settle(sessionId, notebook, cell, execution, { source, runRevision, server })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      cell.status = 'error'
      delete cell.phase
      cell.waitMs ??= Math.max(0, Date.now() - cell.startedAt)
      cell.error = message
      cell.executionCount = null
      cell.durationMs = null
      cell.outputs = renderer.outputs
      cell.rev += 1
      cell.runContext = runContext(source, runRevision, { status: 'error' }, server)
      notebook.updatedAt = Date.now()
      notebook.revision += 1
      if (server === this.#pageServer(notebook).key) this.#scheduleSave(sessionId, notebook)
      this.#rememberRun(sessionId, notebook, cell, source)
      outcome = { status: 'error', message, outputs: cell.outputs }
    }
    // Same key as the `run-start` note, so only the outcome is left for the next model step.
    if (note && epoch === this.#notebooks.get(this.#key(sessionId))?.syncEpoch) {
      this.#note(sessionId, {
        type: 'run-end', ticket, index, runRevision, changedDuringRun: source !== cell.source,
        id: cell.id,
        kind: cell.kind,
        source,
        execution: { ...outcome, outputs: cell.outputs },
      }, page)
    }
    return outcome
  }

  /** Kernel lifecycle commands, injected by the plugin (`jupyter_kernel`'s own verbs). */
  #kernelAction
  /**
   * Supply the kernel-lifecycle implementation.
   * @param handler - `(action, sessionId, options) => Promise<string>` returning a status message.
   */
  setKernelAction(handler) {
    this.#kernelAction = handler
  }

  /** How many sessions are held in memory; used by tests. */
  get size() {
    return this.#notebooks.size
  }

  /** Mirror directory, for diagnostics. */
  get directory() {
    return this.#directory
  }

  /** Forget every in-memory notebook without touching the mirrors. */
  dispose() {
    // Ask every run-all to stop before dropping the records it is walking; the loop checks the
    // flag before the next cell, so nothing new starts after the plugin is gone.
    for (const state of this.#runningAll.values()) state.stop = true
    this.#runningAll.clear()
    // A scheduled write holds the newest edits; losing it on a plugin remount would undo them.
    for (const key of this.#pendingPersistence.keys()) this.#flushKey(key)
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#timers.clear()
    this.#taskIndex.clear()
    this.#notebooks.clear()
    this.#listeners.clear()
    this.#runs.clear()
  }
}

/** List mirrored notebook files; used by tests and diagnostics. */
export function listMirroredNotebooks(directory) {
  try {
    return readdirSync(directory).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
}

/**
 * Whether the whole mirror payload is big enough that serializing it on the click path hurts.
 *
 * Walks the payload lengths instead of stringifying, so the check itself is cheap: this runs on
 * every mutation, and the thing it is protecting against is exactly the cost of a stringify.
 *
 * @param desk - All pages in the mirror, including closed pages.
 * @returns True when the mirror should be deferred.
 */
function isHeavy(desk) {
  let total = 0
  for (const notebook of desk.docs.values()) {
    for (const point of notebook.checkpoints ?? []) total += historyBytes(point)
    for (const experiment of notebook.experiments ?? []) total += historyBytes(experiment)
    if (notebook.rounds?.length) total += Buffer.byteLength(JSON.stringify(notebook.rounds))
    for (const cell of notebook.cells) {
      total += cell.source.length + (cell.previousSource?.length ?? 0) + (cell.runContext?.source?.length ?? 0)
      for (const entry of cell.history ?? []) total += historyBytes(entry)
      for (const output of cell.outputs ?? []) {
        total += output.text?.length ?? 0
        total += output.dataUrl?.length ?? 0
      }
      if (total > HEAVY_MIRROR_BYTES) return true
    }
  }
  return false
}
