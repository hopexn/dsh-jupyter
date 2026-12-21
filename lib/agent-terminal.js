/**
 * One live socket per agent-created shell. Never reconnect by name (Jupyter
 * recycles names), replay input, or forward idle shell history to the model.
 * Random control-delimited markers distinguish output from PTY echo/replay.
 */
import { randomUUID } from 'node:crypto'
import { KernelSocket } from './websocket.js'

const limit = 32000

// Keep a single input line below common PTY canonical limits, including
// quoting and markers. Literal tabs can invoke readline completion.
export function quoteCommand(command) {
  if (!command?.trim() || Buffer.byteLength(command) > 3000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(command)) {
    throw new Error('Provide a non-empty shell command up to 3000 bytes without tabs or terminal controls.')
  }
  const quoted = command.replaceAll("'", "'\\''")
  if (Buffer.byteLength(quoted) > 3800) throw new Error('Command too long after shell quoting.')
  return quoted
}

export class AgentTerminal {
  constructor(client, name, release) {
    const target = client.wsTarget('/terminals/websocket/' + name)
    this.socket = new KernelSocket(target.url, { ...target, maxPayloadBytes: 1024 * 1024 })
    this.release = release
    this.ready = new Promise(resolve => {
      const timer = setTimeout(() => this.close(), 20000)
      this.setup = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.socket.addEventListener('close', () => this.close())
    this.socket.addEventListener('message', ({ data }) => {
      try {
        const [kind, value] = JSON.parse(data)
        if (kind === 'setup') {
          this.connected = true
          this.setup()
        } else if (kind === 'disconnect') this.close()
        else if (kind === 'stdout' && typeof value === 'string') this.#append(value)
      } catch { this.close() }
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.release()
    this.setup()
    this.job?.finish()
    this.socket.close()
  }

  send(data) {
    try {
      this.socket.send(JSON.stringify(['stdin', data]))
    } catch (error) {
      this.close()
      throw error
    }
  }

  run(quoted) {
    if (this.job && this.job.exitCode === undefined) throw new Error('Terminal busy. Use read or interrupt.')
    const id = randomUUID()
    const job = this.job = {
      start: '\x1e' + id + '\x1f',
      end: new RegExp('\x1e' + id + ':(\\d+)\x1f'),
      output: '', truncated: false,
    }
    job.done = new Promise(resolve => { job.finish = resolve })
    // Quote as one eval argument so cd/export persist and comments cannot swallow the trailer.
    this.send(`printf '\\036${id}\\037'; eval '${quoted}'; printf '\\036${id}:%s\\037' "$?"\r`)
  }

  #append(chunk) {
    const job = this.job
    if (!job || job.exitCode !== undefined) return
    let text = job.output + chunk
    if (job.start) {
      const index = text.indexOf(job.start)
      if (index < 0) {
        job.output = text.slice(-job.start.length)
        return
      }
      text = text.slice(index + job.start.length)
      job.start = undefined
    }
    const match = job.end.exec(text)
    if (match) {
      text = text.slice(0, match.index)
      job.exitCode = Number(match[1])
      job.finish()
    }
    if (text.length > limit) job.truncated = true
    job.output = text.slice(-limit)
  }

  async read(waitMs, signal) {
    const job = this.job
    if (!job) return { state: 'idle' }
    if (waitMs && job.exitCode === undefined && !signal?.aborted) {
      let timer, abort
      try {
        await Promise.race([job.done, new Promise(resolve => {
          timer = setTimeout(resolve, waitMs)
          signal?.addEventListener('abort', abort = resolve, { once: true })
        })])
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
    }
    return {
      state: job.exitCode !== undefined ? 'finished' : this.closed ? 'disconnected' : job.interrupted ? 'interrupt_sent' : 'running',
      output: job.start ? '' : job.output.replaceAll('\r\n', '\n'),
      truncated: job.truncated,
      ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
    }
  }
}
