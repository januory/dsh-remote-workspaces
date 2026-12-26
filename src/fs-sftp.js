/**
 * SFTP remote backend (the remote half of the routing provider).
 *
 * A plain backend over the ssh2 SFTP channel — does NOT extend the
 * `FileSystem` service, so the routing provider can hold it without registering
 * `ctx.fs`. Implements the same 13 operations on plain targets and version
 * strings, using SFTP primitives (readdir/stat/readFile/writeFile/rename) so
 * type detection and ENOENT handling are locale-independent (a shell `stat`
 * localized to the remote's locale broke type/absence detection).
 */

import { posix } from 'node:path'
import { createHash } from 'node:crypto'
import { fsError } from './errors.js'
import { byteWindow } from './byte-window.js'
import { applyHunks, normalizeText, crlfOf, restoreText } from './patch-apply.js'

function permissionError(error) {
  const code = error && error.code
  if (code === 'EACCES' || code === 'EPERM' || code === 3) return true
  const message = error && error.message ? String(error.message) : ''
  return /permission denied/i.test(message)
}

function isMissing(error) {
  const code = error && error.code
  const message = error && error.message ? String(error.message) : ''
  return code === 2 || code === 'ENOENT' || /no such file|not exist/i.test(message)
}

/** File type from ssh2 Stats/attrs, with a mode-bits fallback. */
function typeOf(st) {
  if (st && typeof st.isDirectory === 'function' && st.isDirectory()) return 'directory'
  if (st && typeof st.isFile === 'function' && st.isFile()) return 'file'
  if (st && typeof st.mode === 'number') {
    if ((st.mode & 0o170000) === 0o040000) return 'directory'
    if ((st.mode & 0o170000) === 0o100000) return 'file'
  }
  return 'other'
}

export class SftpBackend {
  constructor(client) {
    this.client = client
    this._sftp = undefined
    this._opening = undefined
  }

  /**
   * Lazily open ONE persistent SFTP channel per backend (host). When the
   * underlying ssh2 connection dies (server drop/reset mid-life — the facade
   * flips `alive` to false on conn error/close), the stale channel is dropped
   * and reopened once, so a single network hiccup no longer poisons every
   * later file operation until the process restarts. Concurrent callers share
   * the in-flight reopen.
   */
  async sftp() {
    if (this._sftp !== undefined && this._sftp.alive !== false) return this._sftp
    if (this._sftp !== undefined) {
      try { this._sftp.end() } catch {}
      this._sftp = undefined
    }
    if (this._opening === undefined) {
      // Agent-facing: this channel is opened by the file tools and the agent
      // loop, whose error text must be English (and carry the target/stage).
      this._opening = this.client.sftp({ agentFacing: true })
        .then((facade) => { this._sftp = facade; return facade })
        .finally(() => { this._opening = undefined })
    }
    return this._opening
  }

  async resolve(path, opts = {}) {
    if (typeof path !== 'string' || path.trim() === '') {
      throw fsError('FS_NOT_FOUND', 'file_path must be a non-empty string')
    }
    const base = opts.cwd ?? '/'
    const displayPath = posix.resolve(base, path)
    const sftp = await this.sftp()
    let targetKey = displayPath
    try { targetKey = await sftp.realpath(displayPath) } catch { /* about-to-be-created path keeps its spelling */ }
    return { targetKey, displayPath }
  }

  processPath(target) {
    return target.targetKey
  }

  fileUrl(target) {
    return `ssh://${this.client.host}${target.targetKey}`
  }

  contains(parent, child) {
    const rel = posix.relative(parent.targetKey, child.targetKey)
    return rel === '' || (rel !== '..' && !rel.startsWith('../') && !posix.isAbsolute(rel))
  }

  async stat(target) {
    const sftp = await this.sftp()
    let st
    try {
      st = await sftp.stat(target.targetKey)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw fsError('FS_IO_ERROR', `cannot stat "${target.displayPath}": ${error.message}`, error)
    }
    const type = typeOf(st)
    const mtimeMs = Math.round((typeof st.mtime === 'number' ? st.mtime : 0) * 1000)
    return {
      version: `mtime:${mtimeMs}:size:${st.size ?? 0}`,
      type,
      ...(type === 'file' ? { size: st.size } : {}),
    }
  }

  async lstat(path, opts = {}) {
    // This facade has no no-follow stat; map to resolve + stat.
    const target = await this.resolve(path, opts)
    return this.stat(target)
  }

  async readText(target) {
    const sftp = await this.sftp()
    let buf
    try {
      buf = await sftp.readFile(target.targetKey)
    } catch (error) {
      throw fsError('FS_IO_ERROR', `cannot read "${target.displayPath}": ${error.message}`, error)
    }
    const text = Buffer.from(buf).toString('utf8')
    if (text.includes('\0')) throw fsError('FS_NOT_TEXT', `cannot read "${target.displayPath}": binary file`)
    return text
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
    const sftp = await this.sftp()
    const buf = await sftp.readFile(target.targetKey)
    return new Uint8Array(Buffer.from(buf))
  }

  /**
   * Read the bytes at `[offset, offset + length)` over SFTP — the windowed twin
   * of `readBytes`, and the primitive the harness's `workspace-files` byte
   * routes need to preview a remote image/PDF/HTML. The ssh2 facade carries the
   * raw SFTPWrapper (`raw`), whose `createReadStream` honors `start`/`end`, so
   * the window is what crosses the wire: a 100 MiB remote file costs a window,
   * not the whole file. A facade without that primitive (a test double) falls
   * back to a whole read and slice.
   */
  async readByteRange(target, range, signal) {
    if (signal?.aborted) throw fsError('FS_ABORTED', `cannot read "${target.displayPath}": aborted`)
    const info = await this.stat(target)
    if (info === undefined) throw fsError('FS_NOT_FOUND', `cannot read "${target.displayPath}": not found`)
    if (info.type !== 'file') throw fsError('FS_NOT_REGULAR_FILE', `cannot read "${target.displayPath}": not a regular file`)
    const { offset, length } = byteWindow(range)
    if (length === 0) return new Uint8Array(0)
    const sftp = await this.sftp()
    const raw = sftp.raw
    if (raw === undefined || typeof raw.createReadStream !== 'function') {
      const whole = Buffer.from(await sftp.readFile(target.targetKey))
      return new Uint8Array(whole.subarray(offset, offset + length))
    }
    const stream = raw.createReadStream(target.targetKey, { start: offset, end: offset + length - 1 })
    const onAbort = () => stream.destroy(new Error('aborted'))
    signal?.addEventListener('abort', onAbort, { once: true })
    const chunks = []
    let bytes = 0
    try {
      for await (const chunk of stream) {
        chunks.push(chunk)
        bytes += chunk.length
      }
    } catch (error) {
      if (signal?.aborted) throw fsError('FS_ABORTED', `cannot read "${target.displayPath}": aborted`, error)
      throw fsError('FS_IO_ERROR', `cannot read "${target.displayPath}": ${error.message}`, error)
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
    return new Uint8Array(Buffer.concat(chunks, bytes))
  }

  async listDir(target) {
    const sftp = await this.sftp()
    let entries
    try {
      entries = await sftp.readdir(target.targetKey)
    } catch (error) {
      if (isMissing(error)) throw fsError('FS_NOT_FOUND', `cannot list "${target.displayPath}": not found`)
      throw fsError('FS_IO_ERROR', `cannot list "${target.displayPath}": ${error.message}`, error)
    }
    return (Array.isArray(entries) ? entries : [])
      .filter((e) => e && e.filename !== '.' && e.filename !== '..')
      .map((e) => ({
        name: e.filename,
        type: typeOf(e.attrs ?? {}),
        target: {
          targetKey: posix.join(target.targetKey, e.filename),
          displayPath: posix.join(target.displayPath, e.filename),
        },
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async writeBytes(target, data, expected) {
    const existing = await this.stat(target)
    if (existing !== undefined && existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot write "${target.displayPath}": not a regular file`)
    }
    if (expected && expected.kind === 'createIfAbsent' && existing !== undefined) {
      throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${target.displayPath}" without reading it first`)
    }
    if (expected && expected.kind === 'replaceIfVersion') {
      if (existing === undefined || existing.version !== expected.version) {
        throw fsError('FS_STALE_VERSION', `cannot write "${target.displayPath}": file changed since it was read`)
      }
    }
    const bytes = Buffer.from(data)
    if (expected?.kind === 'createIfAbsent') {
      await this.sftpWrite(target, bytes, { flag: 'wx' })
    } else {
      await this.atomicWrite(target, bytes)
    }
    await this.verifyWrite(target, bytes)
    const after = await this.stat(target)
    if (after === undefined) throw fsError('FS_IO_ERROR', `cannot write "${target.displayPath}": file disappeared after publication`)
    return { operation: existing === undefined ? 'create' : 'update', version: after.version }
  }

  async sftpWrite(target, data, options) {
    const sftp = await this.sftp()
    await new Promise((resolve, reject) => { sftp.writeFile(target.targetKey, data, options ?? {}, (e) => e ? reject(e) : resolve()) })
  }

  async writeText(target, content, expected) {
    const existing = await this.stat(target)
    if (existing !== undefined && existing.type !== 'file') {
      throw fsError('FS_NOT_REGULAR_FILE', `cannot write "${target.displayPath}": not a regular file`)
    }
    if (expected && expected.kind === 'createIfAbsent' && existing !== undefined) {
      throw fsError('FS_NOT_OBSERVED', `cannot overwrite existing "${target.displayPath}" without reading it first`)
    }
    if (expected && expected.kind === 'replaceIfVersion') {
      if (existing === undefined || existing.version !== expected.version) {
        throw fsError('FS_STALE_VERSION', `cannot write "${target.displayPath}": file changed since it was read`)
      }
    }
    let before = null
    if (existing !== undefined && existing.type === 'file') {
      try { before = await this.readText(target) } catch { before = null }
    }
    if (expected?.kind === 'createIfAbsent') {
      await this.sftpWrite(target, content, { flag: 'wx' })
    } else {
      await this.atomicWrite(target, content)
    }
    await this.verifyWrite(target, content)
    const after = await this.stat(target)
    if (after === undefined) throw fsError('FS_IO_ERROR', `cannot write "${target.displayPath}": file disappeared after publication`)
    return { operation: existing === undefined ? 'create' : 'update', version: after.version, before, after: content }
  }

  async editText(target, edit, expected) {
    const existing = await this.stat(target)
    if (existing === undefined) throw fsError('FS_STALE_VERSION', `cannot edit "${target.displayPath}": file changed since it was read`)
    if (existing.type !== 'file') throw fsError('FS_NOT_REGULAR_FILE', `cannot edit "${target.displayPath}": not a regular file`)
    if (expected && existing.version !== expected.version) {
      throw fsError('FS_STALE_VERSION', `cannot edit "${target.displayPath}": file changed since it was read`)
    }
    const before = await this.readText(target)
    const oldString = edit.oldString
    const cur = await this.stat(target)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot edit "${t.displayPath}": file changed since it was read`)
    }
    if (!oldString) throw fsError('FS_EDIT_NOT_FOUND', `cannot edit "${target.displayPath}": old_string must be non-empty`)
    let matches = 0
    let offset = 0
    while (true) {
      const found = before.indexOf(oldString, offset)
      if (found < 0) break
      matches += 1
      offset = found + oldString.length
    }
    if (matches === 0) throw fsError('FS_EDIT_NOT_FOUND', `cannot edit "${target.displayPath}": old_string was not found`)
    if (!edit.replaceAll && matches !== 1) {
      throw fsError('FS_AMBIGUOUS_EDIT', `cannot edit "${target.displayPath}": old_string matched ${matches} times`)
    }
    const after = edit.replaceAll ? before.split(oldString).join(edit.newString) : before.replace(oldString, edit.newString)
    await this.atomicWrite(target, after)
    await this.verifyWrite(target, after)
    const st = await this.stat(target)
    return { version: st.version, before, after }
  }

  /**
   * Require an existing regular file at the target, optionally at an expected
   * version (mirrors the harness's `requireFile`).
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
  async readForEdit(target) {
    const raw = await this.readText(target)
    return { content: normalizeText(raw), crlf: crlfOf(raw) }
  }

  async patchText(target, hunks, expected) {
    const existing = await this.requireFile(target, 'patch', expected && expected.version)
    const { content, crlf } = await this.readForEdit(target)
    const result = applyHunks(content, hunks)
    if (!result.ok) {
      throw fsError(
        'FS_PATCH_MISMATCH',
        `cannot patch "${target.displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
      )
    }
    const cur = await this.stat(target)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot patch "${target.displayPath}": file changed since it was read`)
    }
    const stored = restoreText(result.after, crlf)
    await this.atomicWrite(target, stored)
    await this.verifyWrite(target, stored)
    const after = await this.stat(target)
    return { version: after.version, before: content, after: result.after }
  }

  async deleteFile(target, expected) {
    await this.requireFile(target, 'delete', expected && expected.version)
    let before = null
    try { before = normalizeText(await this.readText(target)) } catch { before = null }
    const cur = await this.stat(target)
    if (cur === undefined || cur.version !== existing.version) {
      throw fsError('FS_STALE_VERSION', `cannot delete "${target.displayPath}": file changed since it was read`)
    }
    const sftp = await this.sftp()
    try {
      await sftp.unlink(target.targetKey)
    } catch (error) {
      if (permissionError(error)) {
        throw fsError('FS_PERMISSION_DENIED', `cannot delete "${target.displayPath}": permission denied`, error)
      }
      throw fsError('FS_IO_ERROR', `cannot delete "${target.displayPath}": ${error.message}`, error)
    }
    return { before }
  }

  async moveFile(source, destination, options = {}) {
    if (source.targetKey === destination.targetKey) {
      throw fsError('FS_SAME_TARGET', `cannot move "${source.displayPath}" to itself`)
    }
    await this.requireFile(source, 'move', options.expectedSource && options.expectedSource.version)
    const existing = await this.writeTargetCheck(destination, options.expectedDestination)
    const { content, crlf } = await this.readForEdit(source)
    let after = content
    if (options.hunks !== undefined) {
      const result = applyHunks(content, options.hunks)
      if (!result.ok) {
        throw fsError(
          'FS_PATCH_MISMATCH',
          `cannot patch "${source.displayPath}": hunk at patch line ${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
        )
      }
      after = result.after
    }
    let before = null
    if (existing !== undefined) {
      try { before = normalizeText(await this.readText(destination)) } catch { before = null }
    }
    const curS = await this.stat(source)
    if (curS === undefined || curS.version !== sourceInfo.version) {
      throw fsError('FS_STALE_VERSION', `cannot move "${source.displayPath}": file changed since it was read`)
    }
    if (existing !== undefined) {
      const curD = await this.stat(destination)
      if (curD === undefined || curD.version !== existing.version) {
        throw fsError('FS_STALE_VERSION', `cannot move "${source.displayPath}": destination changed since it was read`)
      }
    }
    const stored = restoreText(after, crlf)
    await this.atomicWrite(destination, stored)
    await this.verifyWrite(destination, stored)
    const afterInfo = await this.stat(destination)
    const outcome = {
      sourceBefore: content,
      destination: { operation: existing === undefined ? 'create' : 'update', version: afterInfo.version, before, after },
      sourceDeleted: true,
    }
    const sftp = await this.sftp()
    try {
      await sftp.unlink(source.targetKey)
    } catch (error) {
      const code = permissionError(error)
        ? 'FS_PERMISSION_DENIED'
        : isMissing(error) ? 'FS_NOT_FOUND' : 'FS_IO_ERROR'
      return {
        ...outcome,
        sourceDeleted: false,
        sourceFailure: { code, message: `cannot move "${source.displayPath}": ${error.message}` },
      }
    }
    return outcome
  }

  /** Atomic write: temp file in the same dir, then rename over the target. */
  async atomicWrite(target, content) {
    const sftp = await this.sftp()
    const tmp = posix.join(posix.dirname(target.targetKey), `.dsh-${posix.basename(target.targetKey)}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content)
    try {
      await sftp.writeFile(tmp, data)
      try { await sftp.unlink(target.targetKey) } catch { /* target absent — first upload */ }
      await sftp.rename(tmp, target.targetKey)
    } catch (error) {
      await sftp.unlink(tmp).catch(() => {})
      throw fsError('FS_IO_ERROR', `cannot write "${target.targetKey}": ${error.message}`, error)
    }
  }

  /**
   * Post-write verification: compare the on-disk sha256 to the intended bytes
   * (mirrors hermes-agent's write_file check). A mismatch is a hard error, so
   * silent server-side truncation/corruption never reaches the caller. Skipped
   * when the remote has no `sha256sum`/`shasum`.
   */
  async verifyWrite(target, content) {
    const expected = createHash('sha256').update(typeof content === 'string' ? Buffer.from(content, 'utf8') : content).digest('hex')
    const actual = await this.client.sha256(target.targetKey)
    if (actual !== undefined && actual !== expected) {
      throw fsError('FS_IO_ERROR', `post-write verification failed for "${target.displayPath}": on-disk content does not match what was written`)
    }
  }
}

export default SftpBackend
