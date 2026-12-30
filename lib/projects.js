/**
 * A project is relative to the Jupyter Contents root, which need not be the kernel's cwd
 * or even visible on the kernel host. Never guess that an absolute path on DSH is usable.
 * Only paths created by this plugin are updated. An arbitrary imported notebook is lossy,
 * so it opens as a copy. The local mirror holds the version returned by the last PUT.
 * Explicit transfers are confined to the selected project in the server's Contents namespace.
 * Use a temporary file and PATCH to publish uploads: PUT to a user name would overwrite it.
 */
import { createHash, randomUUID } from 'node:crypto'

const FOLDERS = ['notebooks', 'data/raw', 'data/processed', 'outputs/figures', 'outputs/reports', 'scripts', 'tmp']
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_PREVIEW_BYTES = 16 * 1024
const MAX_ENTRIES = 500

function visibleSegment(name) {
  return typeof name === 'string' && name.length > 0 && name === name.trim() &&
    !name.startsWith('.') && !/[\\/:\u0000-\u001f\u007f]|%(?:2e|2f|5c|25)/i.test(name) &&
    !/^dsh-upload-[a-f0-9-]{36}\.tmp$/i.test(name)
}

function fileBytes(content) {
  if (typeof content !== 'string' || content.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
    throw new Error('Expected a base64 file up to 8 MiB.')
  }
  // Buffer.from is deliberately permissive. Reject a damaged upload rather than saving part of it.
  const bytes = Buffer.from(content, 'base64')
  if (bytes.length > MAX_FILE_BYTES || bytes.toString('base64') !== content) {
    throw new Error('Expected a base64 file up to 8 MiB.')
  }
  return bytes
}

function directoryEntries(directory, path) {
  if (directory?.type !== 'directory' || !Array.isArray(directory.content)) throw new Error('Unable to list this directory.')
  const entries = []
  for (const child of directory.content) {
    const { name, type, size } = child ?? {}
    if (!visibleSegment(name) || path.length + 1 + name.length > 512 ||
        !['directory', 'notebook', 'file'].includes(type)) continue
    entries.push({ name, type, size: Number.isSafeInteger(size) && size >= 0 ? size : null })
  }
  entries.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))
  return { entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES }
}

export function projectPath(value) {
  const path = String(value ?? '').trim().replace(/\/+$/, '')
  if (!path || path.length > 512 || path.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\\\u0000-\u001f]/.test(part))) {
    throw new Error('Use a relative Jupyter path without empty segments, . or ..')
  }
  return path
}

function url(path) {
  return '/api/contents/' + projectPath(path).split('/').map(encodeURIComponent).join('/')
}

async function stat(client, path) {
  try {
    return await client.json(url(path) + '?content=0')
  } catch (error) {
    if (error.status !== 404) throw error
  }
}

async function mkdir(client, path, check) {
  const entry = await stat(client, path)
  if (entry) {
    if (entry.type !== 'directory' || entry.writable === false) throw new Error('Not a writable directory: ' + path)
    return
  }
  const slash = path.lastIndexOf('/')
  if (slash > 0) await mkdir(client, path.slice(0, slash), check)
  check?.()
  await client.json(url(path), { method: 'PUT', json: { type: 'directory' } })
}

export class RemoteProjects {
  #ready = new Map()
  #writes = new Map()
  #entered = new WeakMap()

  constructor(runtime, selection, workspace) {
    this.runtime = runtime
    this.selection = selection
    this.workspace = workspace
  }

  resolve(session, server) {
    const configured = this.runtime.settingsFor(server).workingDirectory
    return projectPath(this.selection(session, server) || configured || this.copyRoot(session))
  }

  copyRoot(session) {
    const suffix = createHash('sha256').update(session).digest('hex').slice(0, 16)
    return 'DSH/projects/' + (this.workspace?.(session) ?? 'session-' + suffix)
  }

  async prepare(server, root) {
    const key = JSON.stringify([server, root])
    if (!this.#ready.has(key)) {
      const client = this.runtime.client(server)
      const ready = (async () => {
        await mkdir(client, root)
        // Sequential creation avoids duplicate PUTs for shared parents (data and outputs).
        for (const folder of FOLDERS) await mkdir(client, root + '/' + folder)
      })().catch(error => { this.#ready.delete(key); throw error })
      this.#ready.set(key, ready)
    }
    await this.#ready.get(key)
    return root
  }

  // A one-use marker distinguishes the actual Contents tree from a similarly named folder.
  // The probe uses the ordinary kernel queue, leaves no variables and consumes no In[n].
  async enter(server, root, entry, signal) {
    if (!/python|ipykernel/i.test(entry.name)) return
    const previous = this.#entered.get(entry.conn)
    if (previous?.root === root) return previous.promise
    const promise = this.#verify(server, root, entry, signal)
    const current = { root, promise }
    this.#entered.set(entry.conn, current)
    try { return await promise } catch (error) {
      if (this.#entered.get(entry.conn) === current) this.#entered.delete(entry.conn)
      throw error
    }
  }

  async #verify(server, root, entry, signal) {
    const client = this.runtime.client(server)
    const marker = 'tmp/dsh-' + randomUUID() + '.txt'
    const endpoint = url(root + '/' + marker)
    await client.json(endpoint, { method: 'PUT', json: { type: 'file', format: 'text', content: '' } })
    try {
      const code = `import os
from pathlib import Path
root = Path(${JSON.stringify(root)})
here = Path.cwd()
for candidate in [here, Path.home()/root, *(parent/root for parent in here.parents), here/root]:
    if (candidate / ${JSON.stringify(marker)}).is_file() and os.access(candidate, os.W_OK):
        os.chdir(candidate)
        print("DSH_PROJECT=" + os.getcwd())
        break`
      const result = await entry.conn.execute('exec(' + JSON.stringify(code) + ', {})', { storeHistory: false, signal, timeoutMs: 20000 })
      const cwd = result.outputs.find(o => o.kind === 'stream' && o.text.startsWith('DSH_PROJECT='))?.text.trim().slice(12)
      if (result.status !== 'ok' || !cwd) throw new Error('Kernel cannot access the Jupyter project. Select a shared writable directory or start a new kernel.')
      return cwd
    } finally {
      await client.json(endpoint, { method: 'DELETE' }).catch(() => {})
    }
  }

  async changed(server, path, version) {
    return (await stat(this.runtime.client(server), path))?.last_modified !== version
  }

  async files(server, root, { mode, path, content }, checkPage) {
    if (!['list', 'preview', 'download', 'upload'].includes(mode)) throw new Error('Unknown file operation.')
    const listingRoot = mode === 'list' && path === ''
    if (typeof path !== 'string' || path.length > 512 || (!listingRoot && !path.split('/').every(visibleSegment))) {
      throw new Error('Select a file or folder inside the project. Hidden paths are not supported.')
    }
    const target = projectPath(path ? root + '/' + path : root)
    const client = this.runtime.client(server)
    const check = () => {
      checkPage()
      if (client !== this.runtime.client(server)) throw new Error('Server connection changed. Refresh the panel.')
    }
    if (mode === 'list') {
      let directory
      try {
        directory = await client.json(url(target) + '?content=1&type=directory')
      } catch (error) {
        // A new project need not exist until a user saves, executes or uploads something.
        if (path || error.status !== 404) throw error
        check()
        return { entries: [], missing: true }
      }
      check()
      return directoryEntries(directory, target)
    }
    if (mode === 'upload') {
      if (/\.ipynb$/i.test(path)) throw new Error('Use notebook import for .ipynb files.')
      fileBytes(content)
      const key = JSON.stringify([server, target])
      if (this.#writes.has(key)) throw new Error('A transfer is already in progress for this file.')
      const pending = this.#upload(client, root, target, content, check)
      this.#writes.set(key, pending)
      try { return await pending } finally { this.#writes.delete(key) }
    }
    const metadata = await stat(client, target)
    if (!['file', 'notebook'].includes(metadata?.type)) throw new Error('File no longer available. Refresh the directory.')
    if (metadata.size > MAX_FILE_BYTES) throw new Error('Select a file up to 8 MiB.')
    check()
    // Force type=file to preserve even an .ipynb byte for byte. Jupyter may wrap base64 lines.
    const file = await client.json(url(target) + '?content=1&type=file&format=base64')
    check()
    if (file?.type !== 'file' || file.format !== 'base64' || typeof file.content !== 'string') {
      throw new Error('Unable to read this file.')
    }
    const encoded = file.content.replace(/[\r\n]/g, '')
    const bytes = fileBytes(encoded)
    if (mode === 'download') return { content: encoded }
    const truncated = bytes.length > MAX_PREVIEW_BYTES
    const prefix = bytes.subarray(0, MAX_PREVIEW_BYTES)
    try {
      if (!prefix.includes(0)) {
        // Leave a split multibyte character buffered at the edge of the preview.
        const text = new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: truncated })
        return { text, truncated }
      }
    } catch { /* invalid UTF-8 */ }
    throw new Error('Only UTF-8 text can be previewed. Download the file instead.')
  }

  async #upload(client, root, target, content, check) {
    const folder = target.slice(0, target.lastIndexOf('/'))
    const temp = url(folder + '/dsh-upload-' + randomUUID() + '.tmp')
    if (await stat(client, target)) throw new Error('File already exists. Choose a different name.')
    check()
    if (folder === root) await mkdir(client, root, check)
    check()
    await client.json(temp, { method: 'PUT', json: { type: 'file', format: 'base64', content } })
    let published = false
    try {
      check()
      // Jupyter's Contents rename refuses an existing destination (409), even if another
      // client created it after the initial existence check. Never fall back to a direct PUT.
      await client.json(temp, { method: 'PATCH', json: { path: target } })
      published = true
      check()
      return { ok: true }
    } finally {
      if (!published) await client.json(temp, { method: 'DELETE' }).catch(() => {})
    }
  }

  async open(server, path) {
    if (!/\.ipynb$/i.test(path)) throw new Error('Select an .ipynb file')
    const file = await this.runtime.client(server).json(url(path) + '?content=1&type=notebook')
    if (file.type !== 'notebook' || !file.content) throw new Error('Unable to read notebook')
    return file.content
  }

  async save(server, root, name, document, version) {
    const path = root + '/notebooks/' + projectPath(name)
    const key = JSON.stringify([server, path])
    const before = this.#writes.get(key)
    const write = async () => {
      await this.prepare(server, root)
      const client = this.runtime.client(server)
      const existing = await stat(client, path)
      if (version ? existing?.last_modified !== version : !!existing) {
        return { conflict: true, path }
      }
      const saved = await client.json(url(path), { method: 'PUT', json: { type: 'notebook', format: 'json', content: document } })
      if (!saved?.last_modified) throw new Error('Server did not return a notebook version')
      return { path, version: saved.last_modified }
    }
    const pending = (before ?? Promise.resolve()).then(write, write).catch(error => {
      this.#ready.delete(JSON.stringify([server, root]))
      throw error
    })
    this.#writes.set(key, pending)
    try { return await pending } finally {
      if (this.#writes.get(key) === pending) this.#writes.delete(key)
    }
  }
}
