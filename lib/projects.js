/**
 * A project is relative to the Jupyter Contents root, which need not be the kernel's cwd
 * or even visible on the kernel host. Never guess that an absolute path on DSH is usable.
 * Only paths created by this plugin are updated. An arbitrary imported notebook is lossy,
 * so it opens as a copy. The local mirror holds the version returned by the last PUT.
 */
import { createHash, randomUUID } from 'node:crypto'

const FOLDERS = ['notebooks', 'data/raw', 'data/processed', 'outputs/figures', 'outputs/reports', 'scripts', 'tmp']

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

async function mkdir(client, path) {
  const entry = await stat(client, path)
  if (entry) {
    if (entry.type !== 'directory' || entry.writable === false) throw new Error('Not a writable directory: ' + path)
    return
  }
  const slash = path.lastIndexOf('/')
  if (slash > 0) await mkdir(client, path.slice(0, slash))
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
