/**
 * The global panel is outside any conversation. Resolve a server explicitly and target
 * kernels by id, never through the currently selected conversation or an implicit default.
 * DSH owns its saved notebook runs. External JupyterLab sessions only label live kernels.
 */
import { JupyterServerClient, JUPYTER_ERROR_CODES, normalizeJupyterUrl } from './server.js'
import { discoverLocalServers, localServerAdded, resolveLocalServer } from './discovery.js'
import { notebookPaths, summarizeKernel } from './runtime.js'

// Never reuse stored credentials or an embedded token for a standalone cookie check.
// Return fixed outcomes only. An upstream error page may echo the request headers.
async function checkCookie({ url, cookie }) {
  if (typeof cookie !== 'string' || !/^[^\s;=:]+=[^;\s]/.test(cookie.trim().replace(/^cookie\s*:\s*/i, ''))) {
    return { check: 'format' }
  }
  try {
    const { baseUrl } = normalizeJupyterUrl(url)
    const client = new JupyterServerClient({ url: baseUrl, cookie })
    const kernels = await client.json('/api/kernels')
    return { check: Array.isArray(kernels) ? 'passed' : 'failed' }
  } catch (error) {
    return { check: error.code === JUPYTER_ERROR_CODES.AUTH ? 'auth' : 'failed' }
  }
}

export class JupyterTasks {
  #pending = new Set()

  constructor(runtime, notebooks) {
    this.runtime = runtime
    this.notebooks = notebooks
  }

  connections() {
    return { servers: this.runtime.servers() }
  }

  async discover() {
    return { candidates: await discoverLocalServers(this.runtime.servers()) }
  }

  async list(server) {
    const servers = this.runtime.servers()
    const selected = server || servers.find(item => item.default)?.key || servers[0]?.key
    const result = { servers, server: selected, kernels: [], pages: [], specs: [] }
    if (!selected) return result
    if (!servers.some(item => item.key === selected)) return { ...result, error: 'Server unavailable' }
    try {
      const client = this.runtime.client(selected)
      const [models, sessionList, specs] = await Promise.all([
        client.listKernels(),
        client.json('/api/sessions').catch(() => []),
        client.kernelspecs().catch(() => []),
      ])
      const sessions = Array.isArray(sessionList) ? sessionList : []
      const bindings = this.runtime.taskBindings(selected)
      const kernels = models.map(model => ({
        ...summarizeKernel(model),
        notebookPaths: notebookPaths(sessions, model.id),
        paths: sessions
          .filter(item => item?.kernel?.id === model.id && typeof item.path === 'string').map(item => item.path),
      }))
      const pages = this.notebooks.taskPages(selected).map(page => {
        const kernel = kernels.find(item => item.id === bindings.get(page.session))
        return { ...page, kernelName: kernel?.name, kernelId: kernel?.id, state: kernel?.state }
      })
      return { ...result, kernels, specs, pages }
    } catch (error) {
      return { ...result, error: error.message }
    }
  }

  async preview(params) {
    const server = params.get('server')
    if (!this.runtime.servers().some(item => item.key === server)) throw new Error('Select a connected server')
    return this.notebooks.taskPreview(server, params.get('session'), params.get('notebookId'),
      params.get('offset'), params.get('check') === '1')
  }

  async command(input) {
    const { server, action, kernelId, session, notebookId, revision } = input ?? {}
    if (action === 'checkCookie') return checkCookie(input)
    if (action === 'connectServer') {
      const url = typeof input.url === 'string' && input.url.trim()
      if (!url) throw new Error('A server URL is required')
      const patch = { url }
      for (const key of ['name', 'password', 'token', 'cookie']) {
        if (typeof input[key] === 'string' && input[key].trim()) patch[key] = input[key]
      }
      if (input.localId !== undefined || input.useLocalToken === true) {
        const local = await resolveLocalServer(input.localId, url)
        if (localServerAdded(this.runtime.servers(), url)) throw new Error('Server already added. Edit the existing connection.')
        if (input.useLocalToken === true) {
          if (!local.token || patch.password || patch.token) throw new Error('Select one authentication method.')
          patch.token = local.token
        }
      }
      let result
      try {
        result = await this.runtime.connectServer(patch)
      } catch (error) {
        // A server can echo credentials in its error body. Never forward a host-only token.
        if (input.useLocalToken === true) throw new Error('Could not verify the local token. Check again or enter credentials.')
        throw error
      }
      this.notebooks.serversChanged()
      return { server: result.key }
    }
    if (!this.runtime.servers().some(item => item.key === server)) throw new Error('Select a connected server')
    if (this.#pending.has(server)) throw new Error('A task action is already in progress')
    this.#pending.add(server)
    try {
      if (action === 'forgetServer') {
        if (input.confirm !== true) throw new Error('Confirm the server removal')
        await this.runtime.removeServer(server)
        this.notebooks.serversChanged()
        return { server: '' }
      }
      const client = this.runtime.client(server)
      if (action === 'open') {
        await this.notebooks.openTask(server, session, notebookId)
      } else if (action === 'newKernel') {
        if (!(await client.kernelspecs()).includes(input.name)) throw new Error('Select an installed kernel')
        const path = this.runtime.settingsFor(server).workingDirectory ?? 'DSH/scratch'
        await this.runtime.projects?.prepare(server, path)
        await client.startKernel({ name: input.name, path })
      } else if (action === 'run' || action === 'start') {
        const page = this.notebooks.taskPages(server).find(item => item.session === session && item.notebookId === notebookId)
        if (!page || page.revision !== revision || input.active !== page.active) throw new Error('Notebook changed. Refresh before starting.')
        const current = this.runtime.taskBindings(server).get(session)
        const live = current && await client.getKernel(current)
        if (live?.id !== kernelId) throw new Error('Kernel changed. Refresh before starting.')
        if (action === 'start') {
          if (!live?.id) await this.runtime.ensureKernel(session, { server })
        } else {
          if (input.confirm !== true || !page.runnable || (live?.id && live.execution_state !== 'idle')) {
            throw new Error('Confirm a saved notebook on an idle kernel')
          }
          await this.notebooks.runTask(server, page)
        }
      } else if (['interrupt', 'restart', 'shutdown'].includes(action)) {
        if (!kernelId || typeof kernelId !== 'string' || input.confirm !== true) throw new Error('Confirm the target kernel')
        if (session) {
          const page = this.notebooks.taskPages(server).find(row => row.session === session && row.notebookId === notebookId)
          if (!(page?.running || page?.runningAll) || this.runtime.taskBindings(server).get(session) !== kernelId) {
            throw new Error('Notebook run ended or changed. Refresh before stopping.')
          }
        }
        const changed = []
        await this.runtime.controlKernel(server, kernelId, action, owner => {
          changed.push(owner)
          if (this.notebooks.activeServer(owner)?.key === server) this.notebooks.stopRunAll(owner)
        })
        for (const owner of changed) this.notebooks.kernelChanged(owner, server)
      } else {
        throw new Error('Unknown task action')
      }
    } finally {
      this.#pending.delete(server)
    }
  }
}
