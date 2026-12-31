/**
 * HTTP routes backing the right-side notebook panel.
 *
 * Routes registered through `ctx.connection.fetch` sit inside the harness's own Host/Origin fence
 * and browser-session authentication, so the panel talks to them with a plain same-origin `fetch`
 * and no token handling of its own.
 *
 * The task manager has a separate root-scoped route, independent of conversation ids:
 * - /api/jupyterlab/tasks — inventory and explicit kernel or saved notebook actions.
 * The notebook itself uses four routes:
 *
 * - `/api/jupyterlab/notebook` — one exact path with two methods: `GET` for the current view,
 *   `POST` for a command. One command endpoint keeps the client's error handling in one place.
 * - `/api/jupyterlab/notebook/stream` — Server-Sent Events, the output of a running cell as it is
 *   produced. `POST runCell` answers in milliseconds now, so this is what makes a long cell
 *   watchable instead of a blank box with a spinner.
 * - `/api/jupyterlab/asset` — the pictures a cell produced, content-addressed and immutable.
 *   Serving them from here is what keeps a notebook document down to kilobytes.
 *
 * The fourth only answers with a file:
 *
 * - `/api/jupyterlab/notebook/download` — the notebook as an `nbformat` 4 document. A `GET` rather
 *   than a command so the browser can save it with a plain link: no blob juggling in the client,
 *   and no size limit imposed by an inline JSON response.
 *
 * Routes are matched by **exact pathname** (`connection.fetch` is an exact registry), which is why
 * the asset name travels in a query parameter rather than in a path segment.
 *
 * **Registration is deferred, and that matters.** The `connection` entry itself waits on
 * `inject: [webRuntime]`, so on a cold boot the service is frequently *not yet provided* when a
 * plugin mounting later runs `apply`. Reading `ctx.get('connection')` once and giving up silently
 * has exactly one symptom: the panel loads, and every call it makes returns 404 because the route
 * was never registered. `ctx.inject` is therefore not optional here — it registers the routes when
 * the service arrives and tears them down when the service leaves.
 *
 * @module dsh-jupyterlab/routes
 */

import { TERMINAL_ROUTE } from './terminal.js'

/**
 * How the `/api` carrier must hand a request body to a route.
 *
 * The carrier defaults a route that does not declare this to **streaming**, and then builds the
 * Request with a body stream. A GET/HEAD request cannot carry a body, so `new Request(…)` throws
 * inside the carrier and the browser gets **400** before the handler runs. Every route here is
 * `buffered` — including GET routes whose handler ignores the body — because that path builds a
 * Request without one. (Learned the hard way: the asset route answered 400 and images never
 * painted, while commands kept working because the command route declared it.)
 */
const REQUEST_BODY = 'buffered'

export const TASK_ROUTE = '/api/jupyterlab/tasks'

/** The one exact path the panel uses for reads and commands. */
export const NOTEBOOK_ROUTE = '/api/jupyterlab/notebook'

/** Server-Sent Events carrying a running cell's output. */
export const STREAM_ROUTE = '/api/jupyterlab/notebook/stream'

/** Content-addressed images referenced by cell outputs. */
export const ASSET_ROUTE = '/api/jupyterlab/asset'

/** The notebook as a `.ipynb` file, for the browser's own save dialog. */
export const DOWNLOAD_ROUTE = '/api/jupyterlab/notebook/download'

/**
 * A file name for the export.
 *
 * ASCII only, because a `Content-Disposition` header is bytes and a notebook called `分析.ipynb`
 * would either need RFC 5987 encoding (which some proxies mangle) or arrive as mojibake. A leading
 * path is dropped: the file is saved wherever the browser is configured to save it.
 */
function downloadName(stored) {
  const base = typeof stored === 'string' && stored.length > 0 ? stored.split(/[\\/]/).pop() : 'notebook'
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  const name = cleaned.length > 0 ? cleaned : 'notebook'
  return name.endsWith('.ipynb') ? name : `${name}.ipynb`
}

/**
 * How long output deltas are coalesced before they are written to the stream.
 *
 * A print loop can produce hundreds of iopub messages per second, and one SSE frame per message
 * would cost more than the rendering it feeds. 60 ms is below the threshold where a human sees the
 * delay and above the point where the framing dominates.
 */
const STREAM_FLUSH_MS = 60

/** Comment frames keep proxies and the browser from treating an idle stream as dead. */
const STREAM_HEARTBEAT_MS = 25_000

/**
 * Read a session id from a request, rejecting anything unusable.
 *
 * @param value - Candidate session id.
 * @returns The trimmed id.
 * @throws {Error} When it is missing or not a string.
 */
function requireSessionId(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('a sessionId is required')
  }
  return value.trim()
}

/** JSON response that browsers and proxies must not cache. */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * Build the SSE response for one session.
 *
 * The stream owns its subscription: when the browser goes away (a reload, a closed tab, a dropped
 * network) the request's abort signal releases the listener and the heartbeat, so a panel that is
 * opened and closed a hundred times leaves nothing behind.
 *
 * @param sessionId - Session whose notebook to watch.
 * @param notebooks - The notebook model.
 * @param request - The incoming request, for its abort signal.
 * @returns A streaming `text/event-stream` response.
 */
function openEventStream(sessionId, notebooks, { signal }) {
  const encoder = new TextEncoder()
  let cleanup
  const body = new ReadableStream({
    start(controller) {
      const send = text => controller.enqueue(encoder.encode(text))
      const queue = []
      let flushTimer
      const flush = () => {
        flushTimer = undefined
        send(queue.join(''))
        queue.length = 0
      }

      send(': connected\n\n')
      const unsubscribe = notebooks.subscribe(sessionId, event => {
        queue.push(`data: ${JSON.stringify(event)}\n\n`)
        // Coalesce streamed output, but flush cell boundaries and run-all changes immediately.
        if (event.type === 'cell' || event.type === 'insert' || event.type === 'replace' || event.type === 'runall') {
          clearTimeout(flushTimer)
          flush()
        } else {
          flushTimer ??= setTimeout(flush, STREAM_FLUSH_MS)
        }
      })
      const heartbeat = setInterval(() => send(': ping\n\n'), STREAM_HEARTBEAT_MS)
      heartbeat.unref()

      const onAbort = () => {
        cleanup()
        controller.close()
      }
      cleanup = () => {
        clearTimeout(flushTimer)
        clearInterval(heartbeat)
        unsubscribe()
        signal.removeEventListener('abort', onAbort)
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort)
    },
    cancel() {
      // A consumer cancellation has already closed the body.
      cleanup()
    },
  })

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      // nginx-style proxies buffer by default, which would defeat the whole point.
      'x-accel-buffering': 'no',
    },
  })
}

/**
 * Register the panel's routes once the Connection service is available.
 *
 * The routes are optional: without a Connection service (a headless profile) the tools keep working
 * and only the panel is unavailable. The outcome is reported through `onState` rather than thrown,
 * so a headless profile stays quiet while a broken panel stays diagnosable.
 *
 * @param ctx - Plugin context.
 * @param options - Wiring.
 * @param options.notebooks - The notebook model.
 * @param options.inspectVariables - Read the active Python namespace on an explicit panel request.
 * @param options.assets - The image store backing cell pictures, when one is configured.
 * @param options.connectionInfo - `() => { configured, url, servers }` for the panel's status row.
 *   The server describe list is merged into every answer, including the `unchanged` poll: it is
 *   the one thing the panel can say about a connection set that changed without any cell changing.
 *   It never carries a credential — the registry's `describe()` does not expose one.
 * @param options.onState - `(state: 'pending'|'registered'|'unavailable') => void` observer.
 */
export function registerNotebookRoutes(ctx, { notebooks, presence, tasks, terminals, assets, inspectVariables, connectionInfo, onState }) {
  const report = (state) => { onState?.(state) }
  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => {
      const connection = connectionCtx.connection
      if (connection === undefined || connection === null || typeof connection.fetch?.register !== 'function') {
        report('unavailable')
        return () => report('pending')
      }

      const register = (definition) => connection.fetch.register(definition)

      const terminalRoute = terminals && register({
        path: TERMINAL_ROUTE, methods: ['GET', 'POST'], requestBody: REQUEST_BODY,
        fetch: request => terminals.fetch(request),
      })
      const taskRoute = register({
        path: TASK_ROUTE,
        methods: ['GET', 'POST'],
        requestBody: REQUEST_BODY,
        async fetch(request) {
          try {
            if (request.method === 'GET') {
              const params = new URL(request.url).searchParams
              if (params.has('connections')) return json(tasks.connections())
              if (params.get('discover') === '1') return json(await tasks.discover())
              return json(params.has('preview') ? await tasks.preview(params) : await tasks.list(params.get('server')))
            }
            const result = await tasks.command(await request.json())
            return json({ ok: true, ...result })
          } catch (error) {
            return json({ error: error.message }, 400)
          }
        },
      })

      const notebookRoute = register({
        path: NOTEBOOK_ROUTE,
        methods: ['GET', 'POST'],
        requestBody: REQUEST_BODY,
        async fetch(request) {
          const url = new URL(request.url)
          const info = connectionInfo?.() ?? {}
          try {
            if (request.method === 'GET') {
              const sessionId = requireSessionId(url.searchParams.get('sessionId'))
              if (url.searchParams.has('folders')) return json(notebooks.folders(sessionId, url.searchParams.get('folders')))
              if (url.searchParams.get('history') === '1') {
                return json(notebooks.runHistory(sessionId, url.searchParams.get('notebookId'), url.searchParams.get('id')))
              }
              // A poll: the panel already has this revision, so answering with the whole notebook —
              // cells, outputs and images — would be pure waste.
              if (url.searchParams.has('preview')) return json(notebooks.syncState(sessionId, true))
              const fresh = url.searchParams.has('fresh') ? await notebooks.freshKernel(sessionId) : {}
              const since = url.searchParams.get('since')
              if (since !== null) {
                const revision = Number(since)
                if (Number.isFinite(revision) && notebooks.revision(sessionId) === revision &&
                    (!url.searchParams.has('page') || url.searchParams.get('page') === notebooks.contextPage(sessionId)?.id)) {
                  // The notes ride along because the badge has to fall back to zero once the agent
                  // has taken them, and that happens without a revision bump.
                  return json({
                    sessionId,
                    revision,
                    unchanged: true,
                    ...notebooks.syncState(sessionId),
                    ...fresh,
                    // A run-all that ends between two cells changes no revision, so the stop button
                    // would stay lit until the next full view without this.
                    runningAll: notebooks.isRunningAll(sessionId),
                    batch: notebooks.batchState(sessionId, url.searchParams.get('batch')),
                    ...info,
                  })
                }
              }
              return json(await notebooks.view(sessionId, info))
            }
            let body
            try {
              body = await request.json()
            } catch {
              return json({ error: 'request body is not JSON' }, 400)
            }
            const sessionId = requireSessionId(body?.sessionId)
            if (body.action === 'presence') {
              presence.update(sessionId, body)
              return json({ ok: true })
            }
            if (body.action === 'journal') return json(notebooks.journal(sessionId, body))
            if (body.action === 'projectFiles') return json(await notebooks.projectFiles(sessionId, body))
            // A read-only probe. Keep the search term out of URLs and its response out
            // of notebook views, saved cells, activity notes and the agent's context.
            if (body.action === 'inspectVariables') {
              const { server, notebookId, kernelId, mode, from, count, name, search,
                columnFrom, columnCount, sortColumn, direction, filterColumn } = body
              if (!inspectVariables || !['list', 'detail', 'table', 'profile', 'resources', 'bindings', 'scalars'].includes(mode)) {
                throw new Error('Unsupported variable inspection request.')
              }
              const isCurrent = () => {
                const page = notebooks.activeServer(sessionId)
                return page?.connected && page.key === server && notebooks.contextPage(sessionId)?.id === notebookId
              }
              if (typeof kernelId !== 'string' || !kernelId || !isCurrent()) return json({ status: 'changed' })
              const result = await inspectVariables(sessionId, {
                server, expectedKernelId: kernelId, isCurrent, mode,
                ...(mode === 'bindings' || mode === 'scalars' ? { names: body.names } : mode === 'profile' ? { name, columnFrom, columnCount, compareColumn: body.compareColumn }
                  : { from, count, name, search, columnFrom, columnCount, sortColumn, direction, filterColumn }),
              })
              if (!isCurrent() || (result.status === 'ok' && (result.server !== server || result.kernelId !== kernelId))) {
                return json({ status: 'changed' })
              }
              return json(result)
            }
            // No `signal` on purpose: a command must not be cancelled by the browser navigating
            // away, and `runCell` no longer waits for the execution it starts.
            const view = await notebooks.command(sessionId, body, { ...info })
            return json(view)
          } catch (error) {
            // A command that cannot be applied is a client-visible failure, not a server fault.
            return json({ ...info, error: error instanceof Error ? error.message : String(error) }, 200)
          }
        },
      })

      const streamRoute = register({
        path: STREAM_ROUTE,
        methods: ['GET'],
        requestBody: REQUEST_BODY,
        fetch(request) {
          try {
            const sessionId = requireSessionId(new URL(request.url).searchParams.get('sessionId'))
            return openEventStream(sessionId, notebooks, request)
          } catch (error) {
            return json({ error: error instanceof Error ? error.message : String(error) }, 200)
          }
        },
      })

      const downloadRoute = register({
        path: DOWNLOAD_ROUTE,
        methods: ['GET'],
        requestBody: REQUEST_BODY,
        async fetch(request) {
          try {
            const sessionId = requireSessionId(new URL(request.url).searchParams.get('sessionId'))
            const document = await notebooks.exportDocument(sessionId)
            return new Response(JSON.stringify(document, null, 1), {
              status: 200,
              headers: {
                // The registered MIME type for a notebook file; a browser that does not know it
                // still saves the body, which is what the link is for.
                'content-type': 'application/x-ipynb+json; charset=utf-8',
                'content-disposition': `attachment; filename="${downloadName(notebooks.notebookPath(sessionId))}"`,
                'cache-control': 'no-store',
              },
            })
          } catch (error) {
            return json({ error: error instanceof Error ? error.message : String(error) }, 200)
          }
        },
      })

      const assetRoute = register({
        path: ASSET_ROUTE,
        methods: ['GET'],
        requestBody: REQUEST_BODY,
        fetch(request) {
          const name = new URL(request.url).searchParams.get('name')
          const asset = name === null ? undefined : assets?.get(name)
          if (asset === undefined) {
            return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } })
          }
          return new Response(asset.data, {
            status: 200,
            headers: {
              'content-type': asset.mime,
              'content-length': String(asset.data.length),
              // The name is the hash of the bytes, so this response can never go stale.
              'cache-control': 'public, max-age=31536000, immutable',
            },
          })
        },
      })

      report('registered')
      return () => {
        report('pending')
        terminalRoute?.()
        terminals?.dispose()
        taskRoute()
        assetRoute()
        downloadRoute()
        streamRoute()
        notebookRoute()
      }
    }, 'jupyterlab: notebook route')
  })
}
