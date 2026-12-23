/**
 * The Jupyter runtime directory is a list of hints, not a connection registry. Crashed
 * servers leave files behind. Read only our own records and check the public /api endpoint
 * on loopback, without logging in, cleaning files, running a CLI or scanning ports.
 * The browser gets a reference to a particular record, never its token or root directory.
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { serverKey } from './connections.js'
import { httpRequest } from './transport.js'

const MAX_RECORD_BYTES = 64 * 1024
const DISCOVERY_TIMEOUT_MS = 1000

function runtimeDirectories() {
  const env = process.env
  if (env.JUPYTER_RUNTIME_DIR) return [env.JUPYTER_RUNTIME_DIR]
  if (env.JUPYTER_DATA_DIR) return [path.join(env.JUPYTER_DATA_DIR, 'runtime')]
  const home = os.homedir()
  // jupyter_core installations using platformdirs can coexist with older installations.
  if (process.platform === 'darwin') return [
    path.join(home, 'Library', 'Jupyter', 'runtime'),
    path.join(home, 'Library', 'Application Support', 'Jupyter', 'runtime'),
  ]
  if (process.platform === 'win32') {
    return [...new Set([env.APPDATA, env.LOCALAPPDATA].filter(Boolean))]
      .map(dir => path.join(dir, 'jupyter', 'runtime'))
  }
  return [path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'jupyter', 'runtime')]
}

async function readRecord(file, pid) {
  try {
    process.kill(pid, 0)
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_RECORD_BYTES || (process.getuid && stat.uid !== process.getuid())) return
      const data = JSON.parse(await handle.readFile('utf8'))
      const { port, base_url: base = '/', hostname, secure } = data
      if (data.pid !== pid || data.sock || !Number.isInteger(port) || port < 1 || port > 65535) return
      if (!['localhost', '127.0.0.1', '0.0.0.0', ''].includes(hostname)) return
      if (typeof base !== 'string' || !base.startsWith('/') || /[?#\\]/.test(base)) return
      // Wildcard bindings advertise a machine name. Never follow the advertised URL or
      // resolve a hostname from a file. Assign the path separately so it cannot set the host.
      const target = new URL((secure ? 'https://' : 'http://') + '127.0.0.1:' + port)
      target.pathname = base
      const url = serverKey(target.href)
      if (url !== target.href.replace(/\/+$/, '')) return
      const token = typeof data.token === 'string' ? data.token.trim() : ''
      const id = createHash('sha256').update(JSON.stringify([file, stat.ino, stat.mtimeMs, url])).digest('hex')
      return { id, url, port, token, mtimeMs: stat.mtimeMs }
    } finally {
      await handle.close()
    }
  } catch {
    // Missing process, invalid file or a server exiting during the read.
  }
}

async function records() {
  const files = []
  let readable = false
  let failed = false
  for (const directory of runtimeDirectories()) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
      readable = true
    } catch (error) {
      if (error.code !== 'ENOENT') failed = true
      continue
    }
    for (const entry of entries) {
      const match = /^(?:jp|nb)server-([1-9]\d*)\.json$/.exec(entry.name)
      if (match && entry.isFile()) files.push(readRecord(path.join(directory, entry.name), Number(match[1])))
    }
  }
  if (failed && !readable) throw new Error('Cannot read the Jupyter runtime directory.')
  // A PID can be reused while an old nbserver file still points at the same port.
  // Apply the same precedence to discovery and confirmation, independent of readdir order.
  const latest = new Map()
  for (const record of await Promise.all(files)) {
    if (!record) continue
    const previous = latest.get(record.url)
    if (!previous || record.mtimeMs > previous.mtimeMs) latest.set(record.url, record)
  }
  return latest
}

async function isRunning({ url }) {
  try {
    const response = await httpRequest(url + '/api', { timeoutMs: DISCOVERY_TIMEOUT_MS })
    if (!response.ok) return false
    const version = JSON.parse(await response.text())?.version
    return typeof version === 'string' && !!version.trim()
  } catch {
    return false
  }
}

// Only discovery treats localhost as a loopback alias. Existing notebook keys stay intact.
export function localServerAdded(servers, url) {
  const alias = url.replace('://127.0.0.1', '://localhost')
  return servers.some(({ key }) => key === url || key === alias)
}

export async function discoverLocalServers(servers) {
  const current = await records()
  const live = await Promise.all([...current.values()].map(async record => {
    if (!await isRunning(record)) return
    const { id, url, port, token } = record
    // Some password-protected servers report password=false. Without a token, prompt for credentials.
    return { id, url, port, authMode: token ? 'token' : 'password', added: localServerAdded(servers, url) }
  }))
  return live.filter(Boolean).sort((a, b) => a.port - b.port || a.url.localeCompare(b.url))
}

/** Resolve at confirmation time. A stale choice or a different URL must never receive a token. */
export async function resolveLocalServer(id, url) {
  const record = (await records()).get(url)
  if (!record || record.id !== id || !await isRunning(record)) {
    throw new Error('Local Jupyter server changed or stopped. Check again.')
  }
  return record
}
