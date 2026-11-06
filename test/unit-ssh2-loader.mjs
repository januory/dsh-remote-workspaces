/**
 * ssh2 must load without its optional native addons when asked, and still
 * complete a real SSH handshake and exec on the pure-JS fallback.
 *
 * On Windows a running host that holds `cpu-features`/`sshcrypto.node` open
 * makes pnpm fail to replace the package directory
 * (`ERR_PNPM_EPERM ... rename 'cpu-features_tmp_…' -> 'cpu-features'`). The
 * loader blocks those requires for the duration of ssh2's own initialization,
 * which keeps the addon files closed. This test loads ssh2 that way FIRST, so
 * the module cache is the pure-JS build for the whole process, then talks to an
 * in-process ssh2 server over 127.0.0.1 — no external host, no credentials.
 */
import { Module, createRequire } from 'node:module'
import { generateKeyPairSync } from 'node:crypto'
import { loadSsh2 } from '../src/ssh2-loader.js'

const require = createRequire(import.meta.url)

const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}

// --- 1. guarded load ---------------------------------------------------------
const loadBefore = Module._load
const ssh2 = loadSsh2({ disableNative: true })
const nativeModules = Object.keys(require.cache).filter((id) => id.endsWith('.node'))

check('ssh2 loads with native addons blocked', typeof ssh2.Client === 'function' && typeof ssh2.Server === 'function')
check('no .node module entered the cache', nativeModules.length === 0, nativeModules.join(', '))
check('Module._load is restored after the load', Module._load === loadBefore)

// --- 2. a real handshake and exec on the pure-JS fallback --------------------
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
})

const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
  client.on('authentication', (ctx) => ctx.accept())
  client.on('ready', () => {
    client.on('session', (accept) => {
      const session = accept()
      session.on('exec', (acceptExec) => {
        const stream = acceptExec()
        stream.write('native-free-ok\n')
        stream.exit(0)
        stream.end()
      })
    })
  })
})

const port = await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})

const handshake = await new Promise((resolve) => {
  const client = new ssh2.Client()
  let settled = false
  const finish = (value) => { if (!settled) { settled = true; resolve(value) } }
  const timer = setTimeout(() => { client.end(); finish({ ok: false, error: 'timeout' }) }, 15000)
  client.on('ready', () => {
    client.exec('echo ok', (error, stream) => {
      if (error) { clearTimeout(timer); client.end(); return finish({ ok: false, error: error.message }) }
      let output = ''
      stream.on('data', (chunk) => { output += String(chunk) })
      stream.on('close', (code) => {
        clearTimeout(timer)
        client.end()
        finish({ ok: code === 0 && output.includes('native-free-ok'), code, output })
      })
    })
  })
  client.on('error', (error) => { clearTimeout(timer); finish({ ok: false, error: error.message }) })
  client.connect({
    host: '127.0.0.1', port, username: 'tester', password: 'tester', readyTimeout: 12000,
  })
})

check('pure-JS client completes key exchange and auth', handshake.ok === true, JSON.stringify(handshake))

// --- 3. our own client uses the same pure-JS module -------------------------
// The guarded load above already cached ssh2, so importing transport here (even
// with the platform default) resolves to the native-free build.
const { SshClient } = await import('../src/transport.js')
const client = new SshClient({ host: '127.0.0.1', port, user: 'tester' })
const result = await client.run('echo ok', { timeoutMs: 12000 })
check('SshClient runs a command on the native-free fallback',
  result.ok === true && result.exitCode === 0, JSON.stringify({ ok: result.ok, exitCode: result.exitCode, error: result.error }))
client.close?.()

server.close()

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
