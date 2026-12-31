/**
 * Local, bounded source history. Record only agent mutations, never differences between
 * two whole turns (which could include another editor's work). No run outputs in undo.
 * Experiments retain independent bounded history snapshots even after history eviction.
 */
import { randomUUID } from 'node:crypto'
import { historyRun } from './history.js'

const LIMIT = 2 * 1024 * 1024
const bytes = value => Buffer.byteLength(JSON.stringify(value))
const same = (a, b) => a?.source === b?.source && a?.kind === b?.kind
export function sourceEntry({ id, kind, source, origin, rev }) {
  return { id, kind, source, origin, rev }
}

export function recordChange(doc, turn, index, before, after) {
  if (same(before, after)) return
  const rounds = doc.rounds ??= []
  const id = (before ?? after).id
  let round = rounds.find(item => item.turn === turn)
  let entry = round?.changes.find(item => item.id === id)
  // A user or another agent edited this same cell between two tool calls.
  if (!round || (entry && !same(entry.after, before))) {
    round = { id: randomUUID(), turn, time: Date.now(), changes: [] }
    entry = undefined
  } else {
    rounds.splice(rounds.indexOf(round), 1)
  }
  rounds.unshift(round)
  if (!entry) {
    entry = { id, index, before }
    round.changes.push(entry)
  }
  if (!after) {
    entry.next = doc.cells[index]?.id
    entry.index = index
    // Deletions must be undone in reverse deletion order, even after earlier updates.
    round.changes.splice(round.changes.indexOf(entry), 1)
    round.changes.push(entry)
  }
  entry.after = after && sourceEntry(after)
  if (same(entry.before, entry.after)) round.changes.splice(round.changes.indexOf(entry), 1)
  if (!round.changes.length) rounds.shift()
  while (rounds.length > 8 || bytes(rounds) > LIMIT) {
    rounds.pop()
    doc.roundsDropped = true
  }
}

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new Error('Enter a name (1–80 characters).')
  return value.trim()
}

function measurements(value) {
  if (!value) return {}
  let parsed
  if (typeof value === 'string' && value.length <= 2048) {
    try { parsed = JSON.parse(value) } catch {}
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || Object.keys(parsed).length > 20 ||
      Object.values(parsed).some(x => typeof x !== 'string' && typeof x !== 'boolean' && !Number.isFinite(x))) {
    throw new Error('Use a JSON object with up to 20 numbers, strings or booleans.')
  }
  return parsed
}

function checkpoint(doc, name) {
  const item = { id: randomUUID(), time: Date.now(), name, cells: doc.cells.map(sourceEntry) }
  if (bytes([item]) > LIMIT) throw new Error('Source checkpoint exceeds 2 MiB.')
  const list = [item, ...(doc.checkpoints ?? [])].slice(0, 5)
  while (bytes(list) > LIMIT) list.pop()
  doc.checkpoints = list
}

// Return whether document source changed. All validation precedes the first write.
export function journalCommand(doc, cmd, newCell) {
  if (cmd.notebookId !== doc.id || cmd.revision !== doc.revision || doc.cells.some(c => c.status === 'running')) {
    throw new Error('Notebook changed or busy. Review again.')
  }
  const lookup = list => {
    const item = list?.find(i => i.id === cmd.recordId)
    if (!item) throw new Error('Record unavailable. Refresh the notebook.')
    return item
  }
  const restored = (entry, current) => {
    if (same(entry, current)) return current
    return { ...newCell(entry.kind, entry.source, entry.origin), id: entry.id,
      rev: Math.max(entry.rev, current?.rev ?? 0) + 1, unexecuted: entry.kind === 'code',
      ...(current?.history && { history: current.history }) }
  }
  const current = new Map(doc.cells.map(cell => [cell.id, cell]))
  switch (cmd.action) {
    case 'saveExperiment': {
      const run = historyRun(current.get(cmd.id) ?? {}, cmd.runId)
      const item = { id: randomUUID(), name: label(cmd.name), cellId: cmd.id, run,
        params: measurements(cmd.params), metrics: measurements(cmd.metrics) }
      const list = [item, ...(doc.experiments ?? [])]
      if (list.length > 30 || bytes(list) > LIMIT) throw new Error('Experiment storage full. Remove an experiment first.')
      doc.experiments = list
      return false
    }
    case 'copyExperiment': {
      const { run } = lookup(doc.experiments)
      if (run.sourceTruncated) throw new Error('Incomplete source.')
      doc.cells.push(newCell('code', run.source))
      return true
    }
    case 'deleteExperiment':
    case 'deleteCheckpoint': {
      const list = cmd.action === 'deleteExperiment' ? doc.experiments : doc.checkpoints
      const item = lookup(list)
      list.splice(list.indexOf(item), 1)
      return false
    }
    case 'checkpoint':
      checkpoint(doc, label(cmd.name))
      return false
    case 'restoreCheckpoint': {
      const point = lookup(doc.checkpoints)
      if (cmd.confirm !== true) throw new Error('Confirm source replacement.')
      checkpoint(doc, '↶ ' + new Date().toISOString())
      doc.cells = point.cells.map(entry => restored(entry, current.get(entry.id)))
      return true
    }
    case 'reviewRound': {
      const round = lookup(doc.rounds)
      const changes = round.changes.filter(item => cmd.id === undefined || item.id === cmd.id)
      if (!changes.length || typeof cmd.undo !== 'boolean') throw new Error('Select a change.')
      if (cmd.undo && changes.some(item => !same(item.after, current.get(item.id)))) {
        throw new Error('Cell edited since this turn. Review individual changes.')
      }
      for (const item of changes.reverse()) {
        const cell = current.get(item.id)
        if (cmd.undo) {
          if (!item.before) doc.cells.splice(doc.cells.indexOf(cell), 1)
          else if (cell) doc.cells[doc.cells.indexOf(cell)] = restored(item.before, cell)
          else {
            const next = doc.cells.findIndex(c => c.id === item.next)
            doc.cells.splice(next < 0 ? item.index : next, 0, restored(item.before))
          }
        } else if (cell && same(cell, item.after) && cell.previousSource != null) {
          cell.previousSource = null
          cell.rev++
        }
        round.changes.splice(round.changes.indexOf(item), 1)
      }
      if (!doc.cells.length) doc.cells.push(newCell())
      if (!round.changes.length) doc.rounds.splice(doc.rounds.indexOf(round), 1)
      return cmd.undo
    }
    default: throw new Error('Unknown review action.')
  }
}
