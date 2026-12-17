/**
 * Unit tests for the apply-patch filesystem primitives the harness's edit
 * tool calls: `patchText`, `deleteFile`, `moveFile` and `writeBytes` — on the
 * local backend, the SFTP backend (faked by a mirror directory) and through
 * the routing provider.
 */
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, readdirSync, renameSync, unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalBackend } from '../src/local-backend.js'
import { RoutingFileSystem } from '../src/routing-fs.js'
import { registerAnchor } from '../src/registry.js'

const home = mkdtempSync(join(tmpdir(), 'dsh-patch-'))
process.env.DSH_HOME = home

const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}
async function expectCode(code, fn, label) {
  try {
    await fn()
    check(label, false, 'did not throw')
  } catch (e) {
    check(label, e !== undefined && e.code === code, e && `${e.code}: ${e.message}`)
  }
}

const hunk = (oldLines, newLines, extra = {}) => ({
  lineNumber: 1,
  oldLines,
  newLines,
  isEndOfFile: false,
  ...extra,
})

// ── Local backend ─────────────────────────────────────────────────────────────
{
  const root = mkdtempSync(join(tmpdir(), 'dsh-patch-local-'))
  const policy = { mode: 'workspace-write', workspaceRoot: root }
  const be = new LocalBackend({ cwd: root, getPolicy: () => ({ resolve: () => policy }) })
  const file = join(root, 'f.txt')
  writeFileSync(file, 'one\ntwo\n')
  const t = await be.resolve(file)

  const patched = await be.patchText(t, [hunk(['two'], ['TWO'])], undefined, undefined, policy)
  check('patchText returns LF before/after', patched.before === 'one\ntwo\n' && patched.after === 'one\nTWO\n', JSON.stringify(patched))
  check('patchText writes the patched text', readFileSync(file, 'utf8') === 'one\nTWO\n')
  check('patchText returns the new version', patched.version === (await be.stat(t)).version)

  await expectCode('FS_PATCH_MISMATCH',
    () => be.patchText(t, [hunk(['missing'], ['x'])], undefined, undefined, policy),
    'patchText unmatched hunk is FS_PATCH_MISMATCH')
  await expectCode('FS_STALE_VERSION',
    () => be.patchText(t, [hunk(['TWO'], ['two'])], { version: 'mtime:0:size:0' }, undefined, policy),
    'patchText stale version is FS_STALE_VERSION')
  await expectCode('FS_STALE_VERSION',
    async () => be.patchText(await be.resolve(join(root, 'absent.txt')), [hunk(['a'], ['b'])], undefined, undefined, policy),
    'patchText missing file is FS_STALE_VERSION')
  await expectCode('FS_SANDBOX_DENIED',
    () => be.patchText(t, [hunk(['two'], ['x'])], undefined, undefined, { mode: 'read-only', workspaceRoot: root }),
    'patchText denied under read-only')

  // CRLF is preserved on disk; before/after stay LF-normalized.
  const crlf = join(root, 'crlf.txt')
  writeFileSync(crlf, 'a\r\nb\r\n')
  const ct = await be.resolve(crlf)
  const crlfPatched = await be.patchText(ct, [hunk(['b'], ['B'])], undefined, undefined, policy)
  check('patchText preserves CRLF on disk', readFileSync(crlf, 'utf8') === 'a\r\nB\r\n', JSON.stringify(readFileSync(crlf, 'utf8')))
  check('patchText normalizes before/after to LF', crlfPatched.before === 'a\nb\n' && crlfPatched.after === 'a\nB\n')

  // writeBytes writes raw bytes and honors write intents.
  const bin = join(root, 'bin.dat')
  const bt = await be.resolve(bin)
  const bytes = new Uint8Array([0, 1, 2, 255])
  const bw = await be.writeBytes(bt, bytes, { kind: 'createIfAbsent' }, undefined, policy)
  check('writeBytes creates a binary file', bw.operation === 'create' && readFileSync(bin).equals(Buffer.from(bytes)))
  await expectCode('FS_NOT_OBSERVED',
    () => be.writeBytes(bt, bytes, { kind: 'createIfAbsent' }, undefined, policy),
    'writeBytes createIfAbsent refuses existing')
  await expectCode('FS_STALE_VERSION',
    () => be.writeBytes(bt, bytes, { kind: 'replaceIfVersion', version: 'stale' }, undefined, policy),
    'writeBytes replaceIfVersion stale is FS_STALE_VERSION')

  // deleteFile removes a file and returns its LF-normalized text.
  const del = join(root, 'del.txt')
  writeFileSync(del, 'bye\r\n')
  const dt = await be.resolve(del)
  const deleted = await be.deleteFile(dt, undefined, undefined, policy)
  check('deleteFile removes the file', !existsSync(del))
  check('deleteFile returns normalized before', deleted.before === 'bye\n', JSON.stringify(deleted))
  await expectCode('FS_STALE_VERSION',
    () => be.deleteFile(dt, undefined, undefined, policy),
    'deleteFile missing is FS_STALE_VERSION')
  await expectCode('FS_NOT_REGULAR_FILE',
    async () => be.deleteFile(await be.resolve(root), undefined, undefined, policy),
    'deleteFile on a directory is FS_NOT_REGULAR_FILE')

  // moveFile publishes the destination (optionally patched) then deletes the source.
  const src = join(root, 'src.txt')
  writeFileSync(src, 'x\ny\n')
  const dst = join(root, 'dst.txt')
  const st = await be.resolve(src)
  const mt = await be.resolve(dst)
  const moved = await be.moveFile(st, mt, { hunks: [hunk(['y'], ['Y'])] }, undefined, policy)
  check('moveFile deletes the source', moved.sourceDeleted === true && !existsSync(src))
  check('moveFile writes the patched destination', readFileSync(dst, 'utf8') === 'x\nY\n')
  check('moveFile reports the destination outcome',
    moved.destination.operation === 'create' && moved.destination.after === 'x\nY\n' && moved.sourceBefore === 'x\ny\n',
    JSON.stringify(moved))
  const noop = join(root, 'noop.txt')
  writeFileSync(noop, 'stay\n')
  await expectCode('FS_SAME_TARGET',
    async () => be.moveFile(await be.resolve(noop), await be.resolve(noop), {}, undefined, policy),
    'moveFile to itself is FS_SAME_TARGET')
  await expectCode('FS_NOT_OBSERVED',
    async () => be.moveFile(await be.resolve(noop), await be.resolve(dst), { expectedDestination: { kind: 'createIfAbsent' } }, undefined, policy),
    'moveFile createIfAbsent onto existing destination is FS_NOT_OBSERVED')
  rmSync(root, { recursive: true, force: true })
}

// ── Routing provider (local and remote) ──────────────────────────────────────
const REMOTE = Object.freeze({ host: 'remote-a', user: 'alice', port: 2222, root: '/srv/work' })
const anchor = join(home, 'remote-workspaces', `${REMOTE.host}-${REMOTE.user}-${REMOTE.port}`, 'srv--work')
registerAnchor({
  anchorPath: anchor,
  machineId: 'machine-1',
  host: REMOTE.host,
  port: REMOTE.port,
  user: REMOTE.user,
  remotePath: REMOTE.root,
})

const mirror = join(home, 'mirror', 'work')
mkdirSync(mirror, { recursive: true })
function mirrorOf(remotePath) {
  if (remotePath === REMOTE.root) return mirror
  if (typeof remotePath === 'string' && remotePath.startsWith(`${REMOTE.root}/`)) {
    return join(mirror, ...remotePath.slice(REMOTE.root.length + 1).split('/'))
  }
  const error = new Error('no such file')
  error.code = 2
  throw error
}
function attrsOf(st) {
  return {
    mode: st.mode,
    size: st.size,
    mtime: Math.floor(st.mtimeMs / 1000),
    isDirectory: () => st.isDirectory(),
    isFile: () => st.isFile(),
  }
}
const fakeSftp = {
  async realpath(p) {
    if (!existsSync(mirrorOf(p))) { const e = new Error('no such file'); e.code = 2; throw e }
    return p
  },
  async stat(p) {
    let st
    try { st = statSync(mirrorOf(p)) } catch { const e = new Error('no such file'); e.code = 2; throw e }
    return attrsOf(st)
  },
  async readFile(p) { return readFileSync(mirrorOf(p)) },
  async readdir(p) {
    return readdirSync(mirrorOf(p), { withFileTypes: true })
      .filter((d) => d.name !== '.' && d.name !== '..')
      .map((d) => ({ filename: d.name, attrs: attrsOf(statSync(join(mirrorOf(p), d.name))) }))
  },
  async writeFile(p, data) { writeFileSync(mirrorOf(p), data) },
  async unlink(p) {
    const full = mirrorOf(p)
    if (!existsSync(full)) { const e = new Error('no such file'); e.code = 2; throw e }
    unlinkSync(full)
  },
  async rename(from, to) { renameSync(mirrorOf(from), mirrorOf(to)) },
}
const remotePolicy = { mode: 'workspace-write', workspaceRoot: anchor }
const rfs = new RoutingFileSystem({
  getPolicy: () => ({ resolve: () => remotePolicy }),
  clientForRemote: () => ({ host: REMOTE.host, sftp: async () => fakeSftp, sha256: async () => undefined }),
})

try {
  const ws = join(home, 'local-ws')
  mkdirSync(ws, { recursive: true })
  writeFileSync(join(ws, 'l.txt'), 'local one\nlocal two\n')
  const localPolicy = { mode: 'workspace-write', workspaceRoot: ws }
  const lt = await rfs.resolve(join(ws, 'l.txt'))
  const localPatched = await rfs.patchText(lt, [hunk(['local two'], ['LOCAL TWO'])], undefined, undefined, localPolicy)
  check('routing patchText reaches the local backend', localPatched.after === 'local one\nLOCAL TWO\n')
  const localResolved = await rfs.resolve(join(ws, 'l.txt'))
  check('routing readText sees the local patch', (await rfs.readText(localResolved)) === 'local one\nLOCAL TWO\n')
  const localDst = await rfs.resolve(join(ws, 'l-moved.txt'))
  const localMoved = await rfs.moveFile(await rfs.resolve(join(ws, 'l.txt')), localDst, {}, undefined, localPolicy)
  check('routing moveFile reaches the local backend', localMoved.sourceDeleted === true && readFileSync(join(ws, 'l-moved.txt'), 'utf8') === 'local one\nLOCAL TWO\n')
  const localDeleted = await rfs.deleteFile(await rfs.resolve(join(ws, 'l-moved.txt')), undefined, undefined, localPolicy)
  check('routing deleteFile reaches the local backend', localDeleted.before === 'local one\nLOCAL TWO\n' && !existsSync(join(ws, 'l-moved.txt')))

  // Remote side: every new mutation routes through SFTP and fences by policy.
  writeFileSync(join(mirror, 'r.txt'), 'remote one\nremote two\n')
  const rt = await rfs.resolve(join(anchor, 'r.txt'), { cwd: anchor })
  check('remote resolve targets ssh://', rt.targetKey.includes(`${REMOTE.root}/r.txt`), rt.targetKey)

  const remotePatched = await rfs.patchText(rt, [hunk(['remote two'], ['REMOTE TWO'])], undefined, undefined, remotePolicy)
  check('routing patchText patches the remote file',
    remotePatched.after === 'remote one\nREMOTE TWO\n' && readFileSync(join(mirror, 'r.txt'), 'utf8') === 'remote one\nREMOTE TWO\n',
    JSON.stringify(remotePatched))
  await expectCode('FS_SANDBOX_DENIED',
    () => rfs.patchText(rt, [hunk(['remote one'], ['x'])], undefined, undefined, { mode: 'read-only', workspaceRoot: anchor }),
    'routing remote patchText denied under read-only')

  const rbytes = await rfs.resolve(join(anchor, 'r.bin'), { cwd: anchor })
  const rw = await rfs.writeBytes(rbytes, new Uint8Array([7, 8, 9]), { kind: 'createIfAbsent' }, undefined, remotePolicy)
  check('routing writeBytes writes remote bytes', rw.operation === 'create' && readFileSync(join(mirror, 'r.bin')).equals(Buffer.from([7, 8, 9])))

  const rdst = await rfs.resolve(join(anchor, 'moved.txt'), { cwd: anchor })
  const rmoved = await rfs.moveFile(rt, rdst, { hunks: [hunk(['REMOTE TWO'], ['MOVED TWO'])] }, undefined, remotePolicy)
  check('routing moveFile moves and patches the remote file',
    rmoved.sourceDeleted === true && !existsSync(join(mirror, 'r.txt'))
      && readFileSync(join(mirror, 'moved.txt'), 'utf8') === 'remote one\nMOVED TWO\n',
    JSON.stringify(rmoved))
  await expectCode('FS_SANDBOX_DENIED',
    async () => rfs.moveFile(rdst, await rfs.resolve('/etc/out.txt', { cwd: anchor }), {}, undefined, remotePolicy),
    'routing remote moveFile denies a destination outside workspace')

  const rdel = await rfs.deleteFile(rdst, undefined, undefined, remotePolicy)
  check('routing deleteFile deletes the remote file', rdel.before === 'remote one\nMOVED TWO\n' && !existsSync(join(mirror, 'moved.txt')))
  await expectCode('FS_SANDBOX_DENIED',
    async () => rfs.deleteFile(await rfs.resolve('/etc/passwd', { cwd: anchor }), undefined, undefined, remotePolicy),
    'routing remote deleteFile denies outside workspace')
} catch (e) {
  check('routing patch flow no throw', false, e && (e.stack || e.message))
}

rmSync(home, { recursive: true, force: true })

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
