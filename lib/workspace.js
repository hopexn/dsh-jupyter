/**
 * Only DSH's workspace registry can choose a local root. A browser or model may
 * supply a relative filename, never a root. Legacy display paths carry no write
 * authority. Only files we created and whose exact bytes we still recognise are
 * eligible for replacement (ipynb import drops unsupported metadata).
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const digest = value => createHash('sha256').update(value).digest('hex')

export function workspaceKey(workspace) {
  return 'workspace-' + digest(workspace.id).slice(0, 24)
}

function segments(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 ||
      /[\\:\u0000-\u001f]/.test(value) || path.isAbsolute(value)) throw new Error('Expected a project-relative path.')
  const parts = value.trim().split('/')
  if (parts.some(p => !p || p === '.' || p === '..' || p.trim() !== p)) throw new Error('Invalid project path.')
  return parts
}

function directory(root, parts, create) {
  let current = realpathSync(root)
  for (const part of parts) {
    current = path.join(current, part)
    if (create && !lstatSync(current, { throwIfNoEntry: false })) mkdirSync(current)
    if (!lstatSync(current).isDirectory()) throw new Error('Choose a directory inside the project. Symlinks are not supported.')
  }
  return current
}

export function listFolders(root, folder = '') {
  const full = directory(root, folder ? segments(folder) : [], false)
  return readdirSync(full, { withFileTypes: true }).filter(item => item.isDirectory() && !item.name.startsWith('.'))
    .map(item => item.name).sort()
}

export function localFile(value) {
  const parts = segments(value)
  if (!/^.+\.ipynb$/i.test(parts.at(-1))) throw new Error('Enter a relative filename ending in .ipynb.')
  return parts.join('/')
}

export function writeNotebook(root, file, document, previous) {
  const parts = localFile(file).split('/')
  const name = parts.pop()
  const target = path.join(directory(root, parts, !previous), name)
  const bytes = JSON.stringify(document, null, 1) + '\n'
  const hash = digest(bytes)
  if (!previous) {
    try {
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('File already exists. Choose another name or switch to the existing notebook.')
      throw error
    }
  } else {
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size !== previous.size || digest(readFileSync(target)) !== previous.hash) {
      throw new Error('Local notebook changed or disappeared. Export your edits to a separate file.')
    }
    if (previous.hash !== hash) {
      const tmp = target + '.' + randomUUID() + '.tmp'
      try {
        writeFileSync(tmp, bytes, { flag: 'wx', mode: stat.mode & 0o777 })
        renameSync(tmp, target)
      } finally {
        try { unlinkSync(tmp) } catch { /* renamed or never created */ }
      }
    }
  }
  return { path: file, hash, size: Buffer.byteLength(bytes) }
}
