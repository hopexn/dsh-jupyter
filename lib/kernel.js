/**
 * Jupyter kernel-protocol client over a WebSocket channel.
 *
 * One {@link KernelConnection} owns one kernel's `/api/kernels/<id>/channels` socket and speaks
 * the Jupyter messaging protocol directly (no `jupyter_client`, no Python on this side):
 * an `execute_request` goes out on the shell channel, and `stream` / `execute_result` /
 * `display_data` / `error` messages come back on iopub until the matching `execute_reply` and
 * the `idle` status arrive.
 *
 * Execution is serialized per connection, because iopub carries no request id on the wire and
 * interleaved executions would otherwise mix their outputs.
 *
 * @module dsh-jupyterlab/kernel
 */

import { randomUUID } from 'node:crypto'

import { KernelSocket } from './websocket.js'

/** MIME types whose payloads the runtime can persist as files. */
export const ARTIFACT_MIME_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
}

/** MIME types carrying base64 rather than UTF-8 text. */
const BASE64_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'])

/**
 * One execution's normalized outcome.
 *
 * @typedef {object} ExecutionResult
 * @property {'ok'|'error'|'timeout'|'aborted'|'cancelled'|'disconnected'} status - How the execution ended.
 *   `cancelled` means the user withdrew a queued cell. Unlike a kernel `aborted` reply it must never be retried.
 * @property {string} [message] - Why a non-`ok` execution ended that way.
 * @property {number|null} executionCount - Kernel execution counter, when reported.
 * @property {Array<object>} outputs - Normalized iopub output entries in arrival order.
 * @property {number|null} durationMs - From sending the request to settlement. Null for a withdrawn request.
 */

/**
 * A live (or reconnectable) connection to one Jupyter kernel.
 */
export class KernelConnection {
  /** @type {KernelSocket|undefined} */
  #ws
  /** In-flight handshake, so concurrent callers share one socket. */
  #connecting
  /** The queue allows only one outstanding execute_request. */
  #active
  /** Tail of the serialization chain; every execution appends to it. */
  #queue = Promise.resolve()
  /** Includes queued requests and handshakes before #active is set. */
  #pending = 0
  /** Set once the connection is deliberately closed. */
  #closed = false

  /**
   * @param options - Connection target.
   * @param options.server - Authenticated REST client used for the upgrade URL and interrupts.
   * @param options.kernelId - Kernel this channel is bound to.
   * @param options.sessionId - Client session id sent in message headers and the query string.
   * @param options.connectTimeoutMs - Handshake budget.
   */
  constructor({ server, kernelId, sessionId = randomUUID(), connectTimeoutMs = 15000 }) {
    this.server = server
    /** Kernel id this channel speaks to. */
    this.kernelId = kernelId
    /** Client session id; stable for the life of the connection. */
    this.sessionId = sessionId
    this.connectTimeoutMs = connectTimeoutMs
  }

  /** Whether the channel is open and usable. */
  get isOpen() {
    return this.#ws !== undefined && this.#ws.readyState === 1
  }

  get busy() {
    return this.#pending > 0
  }

  /**
   * Open the channel if it is not already open.
   *
   * @returns This connection, once the socket is usable.
   * @throws {Error} When the handshake fails — usually because the kernel no longer exists.
   */
  async connect() {
    if (this.isOpen) return this
    if (this.#closed) throw new Error(`jupyter: channel for kernel ${this.kernelId} was closed.`)
    if (this.#connecting !== undefined) return await this.#connecting
    this.#connecting = this.#handshake().finally(() => { this.#connecting = undefined })
    return await this.#connecting
  }

  /** Perform the WebSocket handshake and install the message handlers. */
  async #handshake() {
    const path = `/api/kernels/${encodeURIComponent(this.kernelId)}/channels?session_id=${encodeURIComponent(this.sessionId)}`
    // `wsTarget` carries the resolver, so the handshake shares the REST client's DNS cache instead
    // of paying a fresh `getaddrinfo` — five seconds on a mDNS name — just to open the channel.
    const { url, headers, lookup } = this.server.wsTarget(path)
    const ws = new KernelSocket(url, { headers, lookup, connectTimeoutMs: this.connectTimeoutMs })
    await new Promise((resolve, reject) => {
      const onOpen = () => { cleanup(); resolve() }
      const onError = (event) => {
        cleanup()
        reject(new Error(`jupyter: cannot open the kernel channel for ${this.kernelId} — ${event?.message ?? 'websocket error'}. The kernel may have been shut down.`))
      }
      const onClose = () => {
        cleanup()
        reject(new Error(`jupyter: the kernel channel for ${this.kernelId} closed during the handshake. The kernel may have been shut down.`))
      }
      const cleanup = () => {
        ws.removeEventListener('open', onOpen)
        ws.removeEventListener('error', onError)
        ws.removeEventListener('close', onClose)
      }
      ws.addEventListener('open', onOpen)
      ws.addEventListener('error', onError)
      ws.addEventListener('close', onClose)
    })
    this.#ws = ws
    ws.onmessage = (event) => this.#dispatch(event.data)
    ws.onclose = () => {
      this.#ws = undefined
      this.#active?.settle('disconnected', `the kernel channel closed (kernel ${this.kernelId} may have exited or restarted)`)
    }
    return this
  }

  /**
   * Execute code in the kernel and collect its outputs.
   *
   * Calls are serialized. Withdrawing a queued request resolves its caller immediately while
   * the queue itself keeps waiting for the preceding execution.
   * Caller cancellation and the internal timeout both send an `interrupt_request`, so a runaway
   * cell stops rather than continuing to burn the remote CPU.
   *
   * @param code - Source to run.
   * @param options - Execution controls.
   * @param options.timeoutMs - Budget before the kernel is interrupted.
   * @param options.signal - Caller cancellation.
   * @param options.storeHistory - Whether the kernel increments its execution counter.
   * @param options.probe - Internal user expression. A probe only runs on an idle queue and
   *   receives its result privately in the shell reply. Giving up on it never interrupts a cell.
   * @param options.onPhase - Notify the panel when blocked by a predecessor or sent to the kernel.
   *   The queued phase supplies a third argument, a one-shot withdrawal function.
   * @param options.onOutput - Called for every output as it arrives, before the execution ends, so
   *   a long cell can be watched while it runs. Gets the same normalized entries the result will
   *   carry, plus `{ kind: 'clear' }` when the kernel asked to wipe what came before.
   * @returns The normalized {@link ExecutionResult}.
   */
  async execute(code, { timeoutMs = 180000, signal, storeHistory = true, onOutput, onPhase, probe } = {}) {
    if (probe !== undefined && this.busy) return { status: 'busy' }
    const queued = this.#pending++ > 0
    let waiting = true
    const run = async () => {
      if (!waiting) return
      if (signal?.aborted) throw new DOMException('jupyter: the tool call was cancelled before it started.', 'AbortError')
      await this.connect()
      // A reconnect can yield while the panel still shows "queued". Close the
      // withdrawal window synchronously with sending the actual request.
      if (!waiting) return
      waiting = false
      signal?.throwIfAborted()
      return await this.#runOne(code, { timeoutMs, signal, storeHistory, onOutput, onPhase, probe })
    }
    const result = this.#queue.then(run)
    // Keep the chain alive regardless of this execution's outcome.
    this.#queue = result.then(() => undefined, () => undefined)
    try {
      if (!queued || !onPhase) return await result
      const withdrawn = new Promise(resolve => {
        const cancel = () => {
          if (!waiting) return false
          waiting = false
          resolve({ status: 'cancelled', executionCount: null, durationMs: null, outputs: [] })
          return true
        }
        try { onPhase('queued', Date.now(), cancel) } catch { /* a listener cannot break the queue */ }
      })
      // Race the caller only. A cancelled slot must never release the next slot early.
      return await Promise.race([result, withdrawn])
    } finally {
      waiting = false
      this.#pending--
    }
  }

  /** Send one `execute_request` and await its terminal condition. */
  async #runOne(code, { timeoutMs, signal, storeHistory, onOutput, onPhase, probe }) {
    const inspecting = probe !== undefined
    const msgId = randomUUID()
    let sentAt
    const outputs = []
    const notify = (entry) => {
      if (entry.kind === 'clear') outputs.length = 0
      else outputs.push(entry)
      // A panel listener must not break the kernel protocol or lose the recorded output.
      try { onOutput?.(entry) } catch { /* listener failure */ }
    }
    const record = {
      msgId,
      idle: false,
    }
    const finished = new Promise((resolve) => { record.resolve = resolve })

    const settle = (status, message) => {
      if (this.#active !== record) return
      this.#active = undefined
      clearTimeout(record.timer)
      clearTimeout(record.idleGrace)
      clearTimeout(record.interruptTimer)
      signal?.removeEventListener('abort', onAbort)
      record.resolve({
        status,
        message,
        executionCount: status !== 'disconnected' && typeof record.reply?.execution_count === 'number' ? record.reply.execution_count : null,
        ...(inspecting ? { expression: record.reply?.user_expressions?.dsh?.data?.['text/plain'] } : {}),
        outputs,
        durationMs: sentAt === undefined ? 0 : Math.max(0, Date.now() - sentAt),
      })
    }

    /** Complete once the reply is in and the kernel reported idle (with a short grace). */
    const maybeComplete = () => {
      if (record.reply === undefined) return
      const status = record.reply.status === 'error' ? 'error' : 'ok'
      if (record.idle) {
        settle(status)
        return
      }
      record.idleGrace ??= setTimeout(() => {
        // Some kernels answer a silent/failed request without a trailing idle status.
        settle(status, 'completed without an idle status')
      }, 2000)
    }

    /** Interrupt the kernel, then give it a moment to report the final state. */
    const interruptAndSettle = (status, message) => {
      record.interruptTimer = setTimeout(() => settle(status, message), 3000)
      void this.interrupt()
      // A well-behaved kernel replies to the interrupt; settle as soon as it does.
      record.pendingStatus = { status, message }
      if (record.reply !== undefined) settle(status, message)
    }

    const onAbort = () => inspecting ? settle('aborted') : interruptAndSettle('aborted', 'the tool call was cancelled')

    record.settle = settle
    record.process = (message) => {
      const type = message.header?.msg_type
      if (message.channel === 'shell') {
        if (type === 'execute_reply') {
          record.reply = message.content ?? {}
          if (record.pendingStatus !== undefined) {
            settle(record.pendingStatus.status, record.pendingStatus.message)
          } else if (record.reply.status === 'aborted') {
            // The kernel dropped this request before running it — normally because the previous
            // cell was interrupted and the interrupt was still settling. No output is coming, so
            // settle now rather than waiting out the idle grace.
            settle('aborted', 'the kernel dropped this cell before running it, so nothing was executed')
          } else {
            maybeComplete()
          }
        }
        return
      }
      if (message.channel !== 'iopub' || (inspecting && type !== 'status')) return
      switch (type) {
        case 'status':
          if (message.content?.execution_state === 'idle') {
            record.idle = true
            if (record.pendingStatus !== undefined) settle(record.pendingStatus.status, record.pendingStatus.message)
            else maybeComplete()
          }
          break
        case 'stream':
          notify({ kind: 'stream', name: message.content?.name ?? 'stdout', text: message.content?.text ?? '' })
          break
        case 'execute_result':
          notify({ kind: 'result', data: message.content?.data ?? {}, executionCount: message.content?.execution_count })
          break
        case 'display_data':
          notify({ kind: 'display', data: message.content?.data ?? {} })
          break
        case 'error':
          notify({
            kind: 'error',
            ename: message.content?.ename ?? 'Error',
            evalue: message.content?.evalue ?? '',
            traceback: Array.isArray(message.content?.traceback) ? message.content.traceback : [],
          })
          break
        case 'clear_output':
          notify({ kind: 'clear' })
          break
      }
    }

    this.#active = record
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs > 0) {
      record.timer = setTimeout(() => inspecting
        ? settle('timeout')
        : interruptAndSettle('timeout', `no result within ${timeoutMs}ms; the kernel was interrupted`), timeoutMs)
    }

    const request = {
      header: {
        msg_id: msgId,
        username: 'dsh',
        session: this.sessionId,
        msg_type: 'execute_request',
        version: '5.3',
        date: new Date().toISOString(),
      },
      parent_header: {},
      metadata: {},
      content: {
        code: inspecting ? '' : code,
        silent: inspecting,
        store_history: !inspecting && storeHistory,
        user_expressions: inspecting ? { dsh: probe } : {},
        allow_stdin: false,
        stop_on_error: !inspecting,
      },
      channel: 'shell',
      buffers: [],
    }
    try {
      this.#ws.send(JSON.stringify(request))
      sentAt = Date.now()
    } catch (error) {
      settle('disconnected', `send failed: ${error.message}`)
    }
    if (sentAt !== undefined && !inspecting) {
      try { onPhase?.('executing', sentAt) } catch { /* a listener cannot fail the execution */ }
    }
    return await finished
  }

  /**
   * Ask the kernel to stop the running cell (`POST /api/kernels/<id>/interrupt`).
   * @returns Whether the interrupt request was delivered.
   */
  async interrupt() {
    try {
      await this.server.interruptKernel(this.kernelId)
      return true
    } catch {
      return false
    }
  }

  /** Closing the channel settles the active execution as `disconnected`. */
  close() {
    this.#closed = true
    this.#active?.settle('disconnected', 'the connection was closed')
    this.#ws?.close()
    this.#ws = undefined
  }

  /** Ignore frames for other clients or earlier executions on this kernel. */
  #dispatch(raw) {
    const active = this.#active
    if (!active) return
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (message?.parent_header?.msg_id === active.msgId) active.process(message)
  }
}

/**
 * Fold normalized execution outputs into the model-facing pieces of a tool result.
 *
 * @param outputs - Entries produced by {@link KernelConnection#execute}.
 * @returns Aggregated stdout, stderr, last `text/plain` result, and the first error traceback.
 */
export function summarizeOutputs(outputs) {
  const stdout = []
  const stderr = []
  let result
  let error
  const rich = []
  for (const output of outputs) {
    if (output.kind === 'stream') {
      ;(output.name === 'stderr' ? stderr : stdout).push(output.text)
      continue
    }
    if (output.kind === 'error') {
      error ??= formatError(output)
      continue
    }
    const data = output.data ?? {}
    const plain = plainText(data)
    if (output.kind === 'result') {
      if (plain !== undefined) result = plain
    } else if (plain !== undefined) {
      rich.push(plain)
    }
    for (const mime of Object.keys(data)) {
      if (ARTIFACT_MIME_EXTENSIONS[mime] !== undefined) rich.push(`[${mime} output]`)
    }
  }
  return { stdout: stdout.join(''), stderr: stderr.join(''), result, error, rich }
}

/** Render a Jupyter error message into readable text. */
export function formatError(output) {
  const traceback = Array.isArray(output.traceback) && output.traceback.length > 0
    ? stripAnsi(output.traceback.join('\n'))
    : undefined
  if (traceback !== undefined && traceback.trim().length > 0) return traceback
  return `${output.ename}: ${output.evalue}`
}

/** Pick a text representation out of a MIME bundle. */
export function plainText(data) {
  if (typeof data['text/plain'] === 'string') return data['text/plain']
  if (typeof data['text/markdown'] === 'string') return data['text/markdown']
  if (typeof data['text/html'] === 'string') return stripHtml(data['text/html'])
  if (typeof data['application/json'] === 'string') return data['application/json']
  return undefined
}

/**
 * Save every rich output in a MIME bundle to disk.
 *
 * Images and PDFs are the reason this exists: the model reads text, but the user wants the plot.
 * Files land in the configured artifact directory and their paths are reported in the result.
 *
 * @param outputs - Entries produced by {@link KernelConnection#execute}.
 * @param options - Destination and naming controls.
 * @param options.directory - Absolute directory to write into.
 * @param options.prefix - Filename prefix.
 * @param options.writeFile - Injected writer, so this module stays free of `node:fs`.
 * @returns Absolute paths of every file written.
 */
export function collectArtifacts(outputs, { directory, prefix, writeFile }) {
  const written = []
  let index = 0
  for (const output of outputs) {
    if (output.kind !== 'result' && output.kind !== 'display') continue
    for (const [mime, payload] of Object.entries(output.data ?? {})) {
      const extension = ARTIFACT_MIME_EXTENSIONS[mime]
      if (extension === undefined || typeof payload !== 'string') continue
      const name = `${prefix}-${String(index).padStart(2, '0')}.${extension}`
      const file = `${directory}/${name}`
      try {
        writeFile(file, payload, BASE64_MIME_TYPES.has(mime) ? 'base64' : 'utf8')
        written.push(file)
        index += 1
      } catch {
        // Artifact persistence is best-effort; never fail an execution over it.
      }
    }
  }
  return written
}

/** Remove terminal color escapes so tracebacks read cleanly in a transcript. */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '')
}

/** Crude HTML-to-text for outputs that only ship `text/html`. */
function stripHtml(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
