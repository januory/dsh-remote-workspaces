/**
 * The Environment section's folder row asks the host what a session cwd stands
 * for, so a remote workspace can show `host · remote path` instead of the
 * local anchor directory. Exercises `describeWorkspace` on the registered
 * Remote service: exact anchor, descendant, and a non-anchor path.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'dsh-env-row-'))
process.env.DSH_HOME = home

const { registerAnchor } = await import('../src/registry.js')
const { upsertMachine } = await import('../src/machine-store.js')
const host = await import('../src/index.js')

const provided = {}
const hostCtx = {
  provide(name, value) { provided[name] = value },
  on() {},
  effect(fn) { const disposer = fn?.(); return () => { if (typeof disposer === 'function') disposer() } },
  inject() { return () => {} },
  get() { return undefined },
}
host.apply(hostCtx)
const service = provided.remoteWorkspaces

const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}

const machine = upsertMachine({ alias: 'xinyu', host: '192.168.151.58', user: 'admini' })
const anchor = join(home, 'remote-workspaces', '192.168.151.58-admini', 'E--AI')
registerAnchor({ anchorPath: anchor, machineId: machine.id, host: '192.168.151.58', user: 'admini', port: null, remotePath: '/E:/AI' })

const root = service.describeWorkspace(anchor)
check('an anchor cwd resolves to its remote host and path',
  root.ok === true && root.remote !== null && root.remote.host === '192.168.151.58'
  && root.remote.remotePath === '/E:/AI' && root.remote.user === 'admini' && root.remote.alias === 'xinyu'
  && root.remote.port === null, JSON.stringify(root))

const child = service.describeWorkspace(join(anchor, 'Startup'))
check('a descendant keeps its remote subpath',
  child.ok === true && child.remote !== null && child.remote.remotePath === '/E:/AI/Startup', JSON.stringify(child))

const local = service.describeWorkspace(join(home, 'local'))
check('a non-anchor cwd is not reported as remote', local.ok === true && local.remote === null, JSON.stringify(local))

rmSync(home, { recursive: true, force: true })

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
