/**
 * Local filesystem backend (the "local path" half of the routing provider).
 *
 * Self-contained over `node:fs` so the plugin does not depend on the
 * `deepseek-harness` local backend (which would register `ctx.fs` and conflict
 * with the routing provider). Implements the same 13 operations as the
 * `@deepseek-ai/dsh-fs` `FileSystem` seam, on plain `{ targetKey, displayPath }`
 * targets and plain version strings.
 */

import { createReadStream } from 'node:fs'
import { readFile, readdir, rename, rm, stat, lstat, realpath, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, dirname, basename, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fsError } from './errors.js'
import { byteWindow } from './byte-window.js'
import { writableRoots, isPathUnder } from './containment.js'
import { applyHunks, normalizeText, crlfOf, restoreText } from './patch-apply.js'

function versionOf(st) {
  return `mtime:${Math.round(st.mtimeMs)}:size:${st.size}`
}

function typeOf(st) {
  if (st.isDirectory()) return 'directory'
  if (st.isFile()) return 'file'
  return 'other'
}

export class LocalBackend {
  constructor({ cwd = process.cwd(), getPolicy } = {}) {
    this.cwd = cwd
    this.getPolicy = getPolicy
  }

  async resolve(path, opts = {}) {
    const base = opts.cwd ?? this.cwd
    const displayPath = isAbsolute(path) ? resolve(path) : resolve(base, path)
    let targetKey = displayPath
    try {
      targetKey = await realpath(displayPath)
    } catch {
      // A path about to be created has no canonical form yet; keep the resolved path.
    }
    return { targetKey, displayPath }
  }

  processPath(target) {
    return target.targetKey
  }

  fileUrl(target) {
    return pathToFileURL(target.targetKey).href
  }

  contains(parent, child) {
    const rel = relative(parent.targetKey, child.targetKey)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  }

  async stat(target) {
    try {
      const st = await stat(target.targetKey)
      return { version: versionOf(st), type: typeOf(st), ...(st.isFile() ? { size: st.size } : {}) }
    } catch (error) {
      if (error && error.code === 'ENOENT') return undefined
      throw fsError('FS_IO_ERROR', `cannot stat "${target.displayPath}": ${error.message}`, error)
    }
  }

  async lstat(path, opts = {}) {
    const base = opts.cwd ?? this.cwd
    const full = isAbsolute(path) ? path : resolve(base, path)
    try {
      const st = await lstat(full)
      const type = st.isSymbolicLink() ? 'symlink' : typeOf(st)
      return { version: versionOf(st), type, ...(st.isFile() ? { size: st.size } : {}) }
    } catch (error) {
      if (error && error.code === 'ENOENT') return undefined
      throw fsError('FS_IO_ERROR', `cannot lstat "${full}": ${error.message}`, error)
    }
  }

  async readText(target) {
    try {
      const text = await readFile(target.targetKey, 'utf8')
      if (text.includes('\0')) throw fsError('FS_NOT_TEXT', `cannot read "${target.displayPath}": binary file`)
      return text
    } catch (error) {
      if (error && error.code) throw error
      throw fsError('FS_IO_ERROR', `cannot read "${target.displayPath}": ${error.message}`, error)
    }
  }

  async streamText(target) {
    const text = await this.readText(target)
    return {
      async *[Symbol.asyncIterator]() {
        yield text
      },
    }
  }

  async readBytes(target, signal, maxBytes) {
    const info = await this.stat(target)
    if (info === undefined) throw fsError('FS_NOT_FOUND', `cannot read "${target.displayPath}": not found`)
    if (info.type !== 'file') throw fsError('FS_NOT_REGULAR_FILE', `cannot read "${target.displayPath}": not a regular file`)
    if (info.size !== undefined && info.size > maxBytes) {
      throw fsError('FS_TOO_LARGE', `cannot read "${target.displayPath}": ${info.size} bytes exceeds the ${maxBytes}-byte limit`)
    }
    try {
      return await readFile(target.targetKey)
    } catch (error) {
      throw fsError('FS_IO_ERROR', `cannot read "${target.displayPath}": ${error.message}`, error)
    }
  }

  /**
   * Read the bytes at `[offset, offset + length)` with no decoding and no
   * binary rejection — the windowed twin of `readBytes`. The window is the
   * bound: the stream opens at `offset` and ends after `length` bytes, so a
   * 100 MiB image costs a window, not the whole file. The harness's
   * `workspace-files` byte routes (the Sidebar Files / document preview, i.e.
   * PDF, HTML and image rendering) read through this exact method, which the
   * `@deepseek-ai/dsh-fs` seam declares abstract — a provider without it fails
   * with `this.ctx.fs.readByteRange is not a function` at preview time.
   */
  async readByteRange(target, range, signal) {
    if (signal?.aborted) throw fsError('FS_ABORTED', `cannot read "${target.displayPath}": aborted`)
    const info = await this.stat(target)
    if (info === undefined) throw fsError('FS_NOT_FOUND', `cannot read "${target.displayPath}": not found`)
    if (info.type !== 'file') throw fsError('FS_NOT_REGULAR_FILE', `cannot read "${target.displayPath}": not a regular file`)
    const { offset, length } = byteWindow(range)
    if (length === 0) return new Uint8Array(0)
    const stream = createReadStream(target.targetKey, {
      start: offset,
      end: offset + length - 1,
      ...(signal !== undefined ? { signal } : {}),
    })
    const chunks = []
    let bytes = 0
    try {
      for await (const chunk of stream) {
        chunks.push(chunk)
        bytes += chunk.length
      }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        throw fsError('FS_ABORTED', `cannot read "${target.displayPath}": aborted`, error)
      }
      throw fsError('FS_IO_ERROR', `cannot read "${target.displayPath}": ${error.message}`, error)
    }
    return new Uint8Array(Buffer.concat(chunks, bytes))
  }

  async listDir(target) {
    try {
      const entries = await readdir(target.targetKey, { withFileTypes: true })
      return entries
        .map((entry) => ({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
          target: {
            targetKey: join(target.targetKey, entry.name),
            displayPath: join(target.displayPath, entry.name),
          },
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    } catch (error) {
      if (error && error.code === 'ENOENT') throw fsError('FS_NOT_FOUND', `cannot list "${target.displayPath}": not found`, error)
      throw fsError('FS_IO_ERROR', `cannot list "${target.displayPath}": ${error.message}`, error)
    }
  }

  async writeBytes(target, data, expected, signal, sandboxPolicy) {
    if (signal?.aborted) throw fsError('FS_ABORTED', 'write aborted')
    const t = await this.checkedTarget(target, sandboxPolicy)
    const existing = await this.stat(t)
    if (existing !== undefined && existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot write "${t.displayPath}": not a regular file`)
    }
    if (expected && expected.kind === 'createIfAbsent' && existing !== undefined) {
      throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${t.displayPath}" without reading it first`)
    }
    if (expected && expected.kind === 'replaceIfVersion') {
      if (existing === undefined || existing.version !== expected.version) {
        throw fsError('FS_STALE_VERSION', `cannot write "${t.displayPath}": file changed since it was read`)
      }
    }
    if (signal?.aborted) throw fsError('FS_ABORTED', 'write aborted')
    if (expected?.kind === 'createIfAbsent') {
      // O_EXCL creation: no check-then-write window.
      try { await writeFile(t.targetKey, Buffer.from(data), { flag: 'wx' }) } catch (error) {
        if (error && error.code === 'EEXIST') throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${t.displayPath}" without reading it first`, error)
        throw fsError('FS_IO_ERROR', `cannot write "${t.targetKey}": ${error.message}`, error)
      }
    } else {
      await this.atomicWrite(t.targetKey, Buffer.from(data))
    }
    const after = await this.stat(t)
    if (after === undefined) throw fsError('FS_IO_ERROR', `cannot write "${t.displayPath}": file disappeared after publication`)
    return { operation: existing === undefined ? 'create' : 'update', version: after.version }
  }

  async writeText(target, content, expected, signal, sandboxPolicy) {
    const t = await this.checkedTarget(target, sandboxPolicy)
    const existing = await this.stat(t)
    if (existing !== undefined && existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot write "${t.displayPath}": not a regular file`)
    }
    if (expected && expected.kind === 'createIfAbsent' && existing !== undefined) {
      throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${t.displayPath}" without reading it first`)
    }
    if (expected && expected.kind === 'replaceIfVersion') {
      if (existing === undefined || existing.version !== expected.version) {
        throw fsError('FS_STALE_VERSION', `cannot write "${t.displayPath}": file changed since it was read`)
      }
    }
    let before = null
    if (existing !== undefined && existing.type === 'file') {
      try { before = await this.readText(t) } catch { before = null }
    }
    if (signal?.aborted) throw fsError('FS_ABORTED', 'write aborted')
    if (expected?.kind === 'createIfAbsent') {
      try { await writeFile(t.targetKey, content, { flag: 'wx' }) } catch (error) {
        if (error && error.code === 'EEXIST') throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${t.displayPath}" without reading it first`, error)
        throw fsError('FS_IO_ERROR', `cannot write "${t.targetKey}": ${error.message}`, error)
      }
    } else {
      await this.atomicWrite(t.targetKey, content)
    }
    const after = await this.stat(t)
    if (after === undefined) throw fsError('FS_IO_ERROR', `cannot write "${t.displayPath}": file disappeared after publication`)
    return { operation: existing === undefined ? 'create' : 'update', version: after.version, before, after: content }
  }

  async editText(target, edit, expected, signal, sandboxPolicy) {
    const t = await this.checkedTarget(target, sandboxPolicy)
    const existing = await this.stat(t)
    if (existing === undefined) throw fsError('FS_STALE_VERSION', `cannot edit "${t.displayPath}": file changed since it was read`)
    if (existing.type !== 'file') throw fsError('FS_NOT_REGULAR_FILE', `cannot edit "${t.displayPath}": not a regular file`)
    if (expected && existing.version !== expected.version) {
      throw fsError('FS_STALE_VERSION', `cannot edit "${t.displayPath}": file changed since it was read`)
    }
    const content = await this.readText(t)
    const oldString = edit.oldString
    if (!oldString) throw fsError('FS_EDIT_NOT_FOUND', `cannot edit "${t.displayPath}": old_string must be non-empty`)
    let matches = 0
    let offset = 0
    while (true) {
      const found = content.indexOf(oldString, offset)
      if (found < 0) break
      matches += 1
      offset = found + oldString.length
    }
    if (matches === 0) throw fsError('FS_EDIT_NOT_FOUND', `cannot edit "${t.displayPath}": old_string was not found`)
    if (!edit.replaceAll && matches !== 1) {
      throw fsError('FS_AMBIGUOUS_EDIT', `cannot edit "${t.displayPath}": old_string matched ${matches} times`)
    }
    const next = edit.replaceAll ? content.split(oldString).join(edit.newString) : content.replace(oldString, edit.newString)
    if (signal?.aborted) throw fsError('FS_ABORTED', 'edit aborted')
    const cur = await this.stat(t)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot edit "${t.displayPath}": file changed since it was read`)
    }
    await this.atomicWrite(t.targetKey, next)
    const after = await this.stat(t)
    return { version: after.version, before: content, after: next }
  }

  /**
   * Enforce the per-call sandbox policy against `target` (mirrors the harness's
   * `@deepseek-ai/dsh-fs-sandbox` fence). No policy service or
   * `danger-full-access` → target unchanged; `read-only` → deny;
   * `workspace-write` → re-canonicalize and require containment under a
   * writable root.
   */
  async checkedTarget(target, sandboxPolicy) {
    const policy = sandboxPolicy ?? this.getPolicy?.()?.resolve?.()
    if (policy === undefined) return target
    const { mode } = policy
    if (mode === 'danger-full-access') return target
    if (mode === 'read-only') {
      throw fsError('FS_SANDBOX_DENIED', `cannot write "${target.displayPath}": file access denied under read-only mode`)
    }
    const fresh = await this.resolve(target.displayPath)
    let contained = false
    for (const root of writableRoots(policy)) {
      if (await isPathUnder(fresh.targetKey, root)) { contained = true; break }
    }
    if (!contained) {
      throw fsError('FS_SANDBOX_DENIED', `cannot write "${target.displayPath}": file access denied under workspace-write mode`)
    }
    return fresh
  }

  /**
   * Require an existing regular file at the target, optionally at an expected
   * version. Missing or stale reports `FS_STALE_VERSION`; a non-file reports
   * `FS_NOT_REGULAR_FILE` (mirrors the harness's `requireFile`).
   */
  async requireFile(target, verb, expectedVersion) {
    const existing = await this.stat(target)
    if (existing === undefined) {
      throw fsError('FS_STALE_VERSION', `cannot ${verb} "${target.displayPath}": file changed since it was read`)
    }
    if (existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot ${verb} "${target.displayPath}": not a regular file`)
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw fsError('FS_STALE_VERSION', `cannot ${verb} "${target.displayPath}": file changed since it was read`)
    }
    return existing
  }

  /** Check a write destination against the write intent (mirrors `writeTarget`). */
  async writeTargetCheck(target, expected) {
    const existing = await this.stat(target)
    if (existing !== undefined && existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot write "${target.displayPath}": not a regular file`)
    }
    if (expected && expected.kind === 'replaceIfVersion') {
      if (existing === undefined) throw fsError('FS_STALE_VERSION', `cannot write "${target.displayPath}": file no longer exists`)
      if (existing.version !== expected.version) {
        throw fsError('FS_STALE_VERSION', `cannot write "${target.displayPath}": file changed since it was read`)
      }
    } else if (expected && expected.kind === 'createIfAbsent' && existing !== undefined) {
      throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${target.displayPath}" without reading it first`)
    }
    return existing
  }

  /** Text for a patch or move: LF-normalized with the stored line-ending style. */
  async readForEdit(target, verb) {
    const raw = await this.readText(target)
    const content = normalizeText(raw)
    return { content, crlf: crlfOf(raw) }
  }

  async patchText(target, hunks, expected, signal, sandboxPolicy) {
    if (signal?.aborted) throw fsError('FS_ABORTED', 'patch aborted')
    const t = await this.checkedTarget(target, sandboxPolicy)
    const existing = await this.requireFile(t, 'patch', expected && expected.version)
    const { content, crlf } = await this.readForEdit(t, 'patch')
    const result = applyHunks(content, hunks)
    if (!result.ok) {
      throw fsError(
        'FS_PATCH_MISMATCH',
        `cannot patch "${t.displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
      )
    }
    if (signal?.aborted) throw fsError('FS_ABORTED', 'patch aborted')
    const cur = await this.stat(t)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot patch "${t.displayPath}": file changed since it was read`)
    }
    await this.atomicWrite(t.targetKey, restoreText(result.after, crlf))
    const after = await this.stat(t)
    return { version: after.version, before: content, after: result.after }
  }

  async deleteFile(target, expected, signal, sandboxPolicy) {
    if (signal?.aborted) throw fsError('FS_ABORTED', 'delete aborted')
    const t = await this.checkedTarget(target, sandboxPolicy)
    const existing = await this.requireFile(t, 'delete', expected && expected.version)
    let before = null
    try { before = normalizeText(await this.readText(t)) } catch { before = null }
    if (signal?.aborted) throw fsError('FS_ABORTED', 'delete aborted')
    const cur = await this.stat(t)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot delete "${t.displayPath}": file changed since it was read`)
    }
    try {
      await unlink(t.targetKey)
    } catch (error) {
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
        throw fsError('FS_PERMISSION_DENIED', `cannot delete "${t.displayPath}": permission denied`, error)
      }
      throw fsError('FS_IO_ERROR', `cannot delete "${t.displayPath}": ${error.message}`, error)
    }
    return { before }
  }

  async moveFile(source, destination, options = {}, signal, sandboxPolicy) {
    if (signal?.aborted) throw fsError('FS_ABORTED', 'move aborted')
    const s = await this.checkedTarget(source, sandboxPolicy)
    const d = await this.checkedTarget(destination, sandboxPolicy)
    if (s.targetKey === d.targetKey) {
      throw fsError('FS_SAME_TARGET', `cannot move "${s.displayPath}" to itself`)
    }
    const sourceInfo = await this.requireFile(s, 'move', options.expectedSource && options.expectedSource.version)
    const existing = await this.writeTargetCheck(d, options.expectedDestination)
    const { content, crlf } = await this.readForEdit(s, 'move')
    let after = content
    if (options.hunks !== undefined) {
      const result = applyHunks(content, options.hunks)
      if (!result.ok) {
        throw fsError(
          'FS_PATCH_MISMATCH',
          `cannot patch "${s.displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
        )
      }
      after = result.after
    }
    let before = null
    if (existing !== undefined) {
      try { before = normalizeText(await this.readText(d)) } catch { before = null }
    }
    if (signal?.aborted) throw fsError('FS_ABORTED', 'move aborted')
    const curS = await this.stat(s)
    if (curS === undefined || curS.version !== sourceInfo.version) {
      throw fsError('FS_STALE_VERSION', `cannot move "${s.displayPath}": file changed since it was read`)
    }
    if (existing !== undefined) {
      const curD = await this.stat(d)
      if (curD === undefined || curD.version !== existing.version) {
        throw fsError('FS_STALE_VERSION', `cannot move "${s.displayPath}": destination changed since it was read`)
      }
    }
    await this.atomicWrite(d.targetKey, restoreText(after, crlf))
    const afterInfo = await this.stat(d)
    const outcome = {
      sourceBefore: content,
      destination: { operation: existing === undefined ? 'create' : 'update', version: afterInfo.version, before, after },
      sourceDeleted: true,
    }
    try {
      await unlink(s.targetKey)
    } catch (error) {
      const code = error && (error.code === 'EACCES' || error.code === 'EPERM')
        ? 'FS_PERMISSION_DENIED'
        : error && error.code === 'ENOENT' ? 'FS_NOT_FOUND' : 'FS_IO_ERROR'
      return {
        ...outcome,
        sourceDeleted: false,
        sourceFailure: { code, message: `cannot move "${s.displayPath}": ${error.message}` },
      }
    }
    return outcome
  }

  async atomicWrite(targetKey, content) {
    const tmp = join(dirname(targetKey), `.dsh-${basename(targetKey)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    try {
      if (typeof content === 'string') await writeFile(tmp, content, 'utf8')
      else await writeFile(tmp, content)
      await rename(tmp, targetKey)
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      throw fsError('FS_IO_ERROR', `cannot write "${targetKey}": ${error.message}`, error)
    }
  }
}

export default LocalBackend
