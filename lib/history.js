/**
 * Bounded snapshots of finished code cells. The current source is mutable while the kernel
 * works, so the submitted text comes from the caller and the result from the settled cell.
 * These records live only in the local mirror. Images reuse immutable asset URLs, and an
 * oversized source is explicitly read-only because restoring a prefix would lose user code.
 */

import { randomUUID } from 'node:crypto'
import { withoutImages } from './activity.js'

const MAX_RUNS = 5
const MAX_RUN_CHARS = 16 * 1024
const MAX_RUN_OUTPUTS = 32
const MAX_HISTORY_BYTES = 1024 * 1024

// Reuse the exact serialized size of immutable runs across budget checks and mirror writes.
// A cleared, evicted or deleted record must not be retained by this cache.
const sizes = new WeakMap()

export function historyBytes(run) {
  if (!sizes.has(run)) sizes.set(run, Buffer.byteLength(JSON.stringify(run)))
  return sizes.get(run)
}

export function historyRun(cell, runId) {
  const entry = cell.history?.find(run => run.runId === runId)
  if (!entry) throw new Error('This run is no longer available. Refresh the history.')
  return entry
}

function snapshot(cell, source, stripMarkup) {
  const run = cell.runContext
  const record = {
    runId: randomUUID(), rev: run.rev, finishedAt: Date.now(),
    status: cell.status, executionCount: cell.executionCount,
    server: run.server, kernelId: run.kernelId,
    durationMs: cell.durationMs, waitMs: cell.waitMs,
    source: withoutImages(source).slice(0, MAX_RUN_CHARS), outputs: [],
    error: cell.error == null ? null : withoutImages(cell.error).slice(-MAX_RUN_CHARS),
  }
  if (record.source !== source) record.sourceTruncated = true
  if (record.error !== cell.error || cell.outputs.length > MAX_RUN_OUTPUTS) record.outputTruncated = true
  // Keep the tail so the final traceback and result survive even after a noisy print loop.
  let remaining = MAX_RUN_CHARS - (record.error?.length ?? 0)
  for (const output of cell.outputs.slice(-MAX_RUN_OUTPUTS).reverse()) {
    if (output.type === 'image') {
      if (/^api\/jupyterlab\/asset\?name=[a-f0-9]{20}\.(png|jpg|webp|gif)$/.test(output.url)) {
        record.outputs.push({ type: 'image', mime: output.mime, url: output.url })
      } else record.outputTruncated = true
      continue
    }
    if (!remaining) { record.outputTruncated = true; continue }
    let type = output.type
    let text = withoutImages(output.text)
    if (text !== output.text) record.outputTruncated = true
    if (text.length > remaining) {
      record.outputTruncated = true
      // Avoid handing a half table, link or image to a markup renderer.
      if (type === 'html') text = stripMarkup(text)
      if (type === 'html' || type === 'markdown') type = 'text'
    }
    const tail = text.slice(Math.max(0, text.length - remaining))
    remaining -= tail.length
    record.outputs.push({ type, name: output.name, text: tail })
  }
  record.outputs.reverse()
  return record
}

/**
 * A large notebook needs a page limit as well as a per-cell limit. Only remove whole
 * snapshots, oldest first. Return changed sibling counts for the settlement SSE patch,
 * without re-sending those cells or invalidating unrelated source revisions.
 */
export function rememberRun(notebook, cell, source, stripMarkup) {
  if (!notebook.cells.includes(cell)) return
  const entry = snapshot(cell, source, stripMarkup)
  cell.history = [entry, ...(cell.history ?? [])].slice(0, MAX_RUNS)
  const owners = notebook.cells.filter(item => item.history?.length)
  let total = 0
  for (const owner of owners) {
    total += 1 // array brackets and separators
    for (const run of owner.history) total += historyBytes(run) + 1
  }
  let counts
  while (total > MAX_HISTORY_BYTES) {
    let oldest
    for (const owner of owners) {
      const run = owner.history?.at(-1)
      if (run && run !== entry && (!oldest || run.finishedAt < oldest.history.at(-1).finishedAt)) oldest = owner
    }
    oldest ??= cell
    total -= historyBytes(oldest.history.pop()) + 1
    if (oldest !== cell) {
      counts ??= Object.create(null)
      counts[oldest.id] = oldest.history.length
    }
    if (!oldest.history.length) {
      delete oldest.history
      total--
    }
  }
  return counts
}
