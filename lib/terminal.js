/**
 * Each streaming POST owns one Jupyter terminal socket. A random handle authorizes
 * writes only while that stream lives. Never replay input or delete on disconnect.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { AgentTerminal, quoteCommand } from './agent-terminal.js'
import { KernelSocket } from './websocket.js'

export const TERMINAL_ROUTE = '/api/jupyterlab/terminal'
const assets = new Set(['terminal-ui.mjs', 'vendor/xterm.mjs', 'vendor/addon-fit.mjs', 'vendor/xterm.css'])
const api = '/api/terminals'
const valid = name => typeof name === 'string' && /^\w{1,256}$/.test(name)
const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })

export class TerminalSessions {
  #sessions = new Map()
  #agents = new Map()
  #generation = 0

  constructor(runtime) {
    this.runtime = runtime
  }

  invalidate() {
    for (const entry of this.#agents.values()) if (!this.#current(entry)) entry.shell.close()
    for (const session of this.#sessions.values()) {
      if (!this.#current(session)) session.close('changed')
    }
  }

  dispose() {
    this.#generation++
    for (const { shell } of this.#agents.values()) shell.close()
    for (const session of this.#sessions.values()) session.close('closed')
  }

  #current({ server, client }) {
    try { return this.runtime.client(server) === client } catch { return false }
  }

  async agent(owner, { action, server, name, command, waitMs }, signal) {
    signal?.throwIfAborted()
    if (!server || !this.runtime.servers().some(item => item.key === server)) {
      throw new Error('Choose a connected server from jupyter_status.')
    }
    if (waitMs !== undefined && (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000)) {
      throw new Error('waitMs must be an integer from 0 to 30000.')
    }
    const client = this.runtime.client(server)
    const generation = this.#generation
    const check = () => {
      signal?.throwIfAborted()
      if (generation !== this.#generation || !this.#current({ server, client })) throw new Error('Connection changed.')
    }
    const key = name => JSON.stringify([owner, server, name])
    const owned = name => {
      const entry = this.#agents.get(key(name))
      if (entry?.client === client && entry.shell.connected && !entry.shell.closing) return entry.shell
    }
    if (action === 'list') {
      const models = await client.json(api, { signal })
      check()
      const names = models.map(model => model.name).filter(valid)
      return { server, action, names, owned: names.filter(owned) }
    }
    const quoted = action === 'exec' ? quoteCommand(command) : undefined
    if (action === 'create' || (action === 'exec' && name === undefined)) {
      if (name !== undefined) throw new Error('create does not accept a name.')
      const model = await client.json(api, { method: 'POST', json: {}, signal })
      check()
      name = model.name
      if (!valid(name)) throw new Error('Unsupported terminal name.')
      const id = key(name)
      this.#agents.get(id)?.shell.close()
      const shell = new AgentTerminal(client, name, () => this.#agents.delete(id))
      this.#agents.set(id, { server, client, shell })
      await shell.ready
      check()
      if (shell.closed) throw new Error('Could not attach to new terminal ' + name + '. Check the terminal panel.')
    }
    const shell = owned(name)
    if (!shell) throw new Error('Use an owned terminal name from list, or exec without name for a new shell.')
    const result = { server, action, name }
    if (action === 'create') return { ...result, state: 'idle' }
    if (action === 'close') {
      shell.closing = true
      try {
        await client.json(api + '/' + name, { method: 'DELETE', signal })
      } finally { shell.close() }
      return { ...result, state: 'closed' }
    }
    if (action === 'exec') shell.run(quoted)
    if (action === 'interrupt') {
      if (!shell.job || shell.job.exitCode !== undefined) throw new Error('No pending command.')
      shell.send('\x03')
      shell.job.interrupted = true
    }
    return { ...result, ...await shell.read(waitMs ?? (action === 'exec' ? 10000 : 0), signal) }
  }

  async fetch(request) {
    try {
      if (request.method === 'GET') {
        const file = new URL(request.url).searchParams.get('file')
        if (!assets.has(file)) return json({}, 404)
        return new Response(await readFile(new URL(file, import.meta.url)), { headers: {
          'content-type': file.endsWith('.css') ? 'text/css' : 'text/javascript',
          'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
        } })
      }
      if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type'))) return json({}, 415)
      const { action, server, name, id, data, rows, cols } = await request.json()
      if (!server || !this.runtime.servers().some(item => item.key === server)) return json({}, 404)
      const client = this.runtime.client(server)
      if (action === 'create') {
        const model = await client.json(api, { method: 'POST', json: {} })
        return valid(model.name) ? json({ name: model.name }) : json({}, 502)
      }
      if (action === 'list' || action === 'attach') {
        const generation = this.#generation
        const models = await client.json(api)
        const names = models.map(item => item.name).filter(valid)
        if (action === 'list') return json({ names })
        if (request.signal.aborted || generation !== this.#generation || !names.includes(name) || !this.#current({ server, client })) return json({}, 409)
        return this.#stream({ server, name, client }, request.signal)
      }
      const session = this.#sessions.get(id)
      if (!session || session.client !== client || session.server !== server || !session.ready) return json({}, 409)
      if (action === 'terminate') {
        session.ready = false
        try {
          await client.json(api + '/' + session.name, { method: 'DELETE' })
        } finally {
          session.close('closed')
        }
      } else if (action === 'input' && typeof data === 'string' && data.length <= 65536) {
        session.socket.send(JSON.stringify(['stdin', data]))
      } else if (action === 'resize' && [rows, cols].every(n => Number.isInteger(n) && n > 0 && n <= 4096)) {
        session.socket.send(JSON.stringify(['set_size', rows, cols, 0, 0]))
      } else return json({}, 400)
      return json({})
    } catch (error) {
      // Upstream errors may include gateway URLs, credentials or shell text.
      return json({}, [401, 403, 404].includes(error?.status) ? error.status : 502)
    }
  }

  #stream(session, signal) {
    const id = randomUUID()
    const target = session.client.wsTarget('/terminals/websocket/' + session.name)
    const socket = session.socket = new KernelSocket(target.url, { ...target, maxPayloadBytes: 1024 * 1024 })
    const encoder = new TextEncoder()
    const body = new ReadableStream({
      start: controller => {
        const emit = frame => controller.enqueue(encoder.encode('data: ' + JSON.stringify(frame) + '\n\n'))
        const abort = () => session.close()
        const timeout = setTimeout(() => session.close('timeout'), 20000)
        const heartbeat = setInterval(() => send(['ping']), 20000)
        session.close = reason => {
          if (!this.#sessions.delete(id)) return
          clearTimeout(timeout)
          clearInterval(heartbeat)
          signal.removeEventListener('abort', abort)
          socket.close()
          if (reason) emit(['end', reason])
          controller.close()
        }
        const send = frame => {
          if (!this.#sessions.has(id)) return
          if (controller.desiredSize <= 0) return session.close('overflow')
          emit(frame)
        }
        this.#sessions.set(id, session)
        signal.addEventListener('abort', abort, { once: true })
        socket.addEventListener('close', () => session.close(session.ready ? 'closed' : 'upgrade'))
        socket.addEventListener('message', ({ data }) => {
          try {
            const [kind, value] = JSON.parse(data)
            if (kind === 'setup' && !session.ready) {
              clearTimeout(timeout)
              session.ready = true
              send(['ready', id])
            } else if (kind === 'stdout' && typeof value === 'string') send(['output', value])
            else if (kind === 'disconnect') session.close('closed')
          } catch { session.close('protocol') }
        })
        if (signal.aborted) abort()
      },
      cancel: () => session.close(),
    }, new ByteLengthQueuingStrategy({ highWaterMark: 1024 * 1024 }))
    return new Response(body, { headers: {
      'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no',
    } })
  }
}
