/**
 * ssh2 must load without its optional native addons when asked, still complete
 * a real SSH handshake and exec on the pure-JS fallback, and report honestly
 * when an addon was already loaded by someone else.
 *
 * On Windows a running host that holds `cpu-features`/`sshcrypto.node` open
 * makes pnpm fail to replace the package directory
 * (`ERR_PNPM_EPERM ... rename 'cpu-features_tmp_…' -> 'cpu-features'`). The
 * loader blocks every `.node` require while ssh2 initializes, which keeps the
 * files closed. This test loads ssh2 that way FIRST, so the module cache is the
 * pure-JS build for the whole process, then talks to an in-process ssh2 server
 * over 127.0.0.1 — no external host, no credentials.
 *
 * The baseline is enforced: a machine where ssh2's optional bindings did not
 * build cannot demonstrate the guard, and must not report green.
 */
import { Module, createRequire } from 'node:module'
import { generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isOwnedAddonId, loadSsh2, nativeAddonsInCache, shouldDisableNative, ssh2LoadStatus } from '../src/ssh2-loader.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const loaderUrl = pathToFileURL(join(root, 'src', 'ssh2-loader.js')).href
const require = createRequire(import.meta.url)

const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}

/** Native addon module ids resident in this process. */
const allNativeModules = () => Object.keys(require.cache).filter((id) => id.endsWith('.node'))

/**
 * Run one ESM child from the repo root. A hung child is bounded instead of
 * blocking the suite, and a failing child reports as a failed check.
 * @param lines - the child's source lines.
 * @returns `{ ok, value }` or `{ ok: false, error }`.
 */
function runChild(lines) {
  try {
    return {
      ok: true,
      value: execFileSync(process.execPath, ['--input-type=module', '-e', lines.join('\n')], {
        cwd: root, encoding: 'utf8', timeout: 60000,
      }).trim(),
    }
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

/** Parse a child's JSON stdout, or undefined when it failed. */
function parseChild(result) {
  return result.ok ? JSON.parse(result.value) : undefined
}

/** Head of every child: a require rooted at this package. */
function childPrelude() {
  return [
    "import { createRequire } from 'node:module'",
    `const require = createRequire(${JSON.stringify(join(root, 'package.json'))})`,
  ]
}

// --- 0. control: the optional bindings must exist on this machine -----------
// Without this, "no addon was loaded" could pass because the bindings were
// never built, proving nothing about the guard. ssh2's own install script and
// the optional cpu-features package both tolerate a failed build, so a machine
// without a working toolchain has nothing to demonstrate.
const controlResult = runChild([
  ...childPrelude(),
  `const { nativeAddonsInCache } = await import(${JSON.stringify(loaderUrl)})`,
  "require('ssh2')",
  'console.log(JSON.stringify(nativeAddonsInCache()))',
])
const control = parseChild(controlResult) ?? []
check('the unguarded control load runs', controlResult.ok, controlResult.error ?? '')
check('the control load brings native addons in', control.length > 0, `${control.length} addon(s)`)
console.log(`INFO  unguarded ssh2 load brings in ${control.length} native addon(s) on this machine`)

// --- 1. platform predicate --------------------------------------------------
check('the guard is Windows-only',
  shouldDisableNative('win32') === true
  && shouldDisableNative('darwin') === false
  && shouldDisableNative('linux') === false)

// --- 1b. which module ids count as ssh2's addons ----------------------------
// The addon files are only ever present where the optional bindings built, so
// the matcher is checked here against both POSIX and Windows spellings rather
// than on a Windows runner.
const ownedIds = [
  '/app/node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node',
  '/app/node_modules/.pnpm/ssh2@1.17.0/node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.node',
  '/app/node_modules/cpu-features/build/Release/cpufeatures.node',
  'C:\\app\\node_modules\\ssh2\\lib\\protocol\\crypto\\build\\Release\\sshcrypto.node',
  'C:\\app\\node_modules\\.pnpm\\ssh2@1.17.0\\node_modules\\ssh2\\lib\\protocol\\crypto\\build\\Release\\sshcrypto.node',
  'D:\\a\\repo\\repo\\node_modules\\cpu-features\\build\\Release\\cpufeatures.node',
]
const foreignIds = [
  '/app/node_modules/other/build/Release/other.node',
  '/app/build/Release/sshcrypto.node',
  'C:\\app\\node_modules\\other\\build\\Release\\other.node',
  '/app/node_modules/ssh2/lib/protocol/crypto/build/Release/sshcrypto.pdb',
]
check('the addon matcher accepts flat and pnpm ids on both slash styles',
  ownedIds.every((id) => isOwnedAddonId(id)), ownedIds.filter((id) => !isOwnedAddonId(id)).join(', '))
check('the addon matcher rejects everything else',
  foreignIds.every((id) => !isOwnedAddonId(id)))

// --- 2. the production default in a fresh process ---------------------------
const defaultResult = runChild([
  ...childPrelude(),
  `const { loadSsh2, ssh2LoadStatus } = await import(${JSON.stringify(loaderUrl)})`,
  'loadSsh2()',
  'console.log(JSON.stringify(ssh2LoadStatus()))',
])
const defaultLoad = parseChild(defaultResult) ?? { disableNative: null, fellBack: null, nativeAddons: [] }
check('the default load path runs', defaultResult.ok, defaultResult.error ?? '')
check('the default keeps addons out on Windows and loads them elsewhere',
  process.platform === 'win32'
    ? defaultLoad.disableNative === true && defaultLoad.fellBack === false && defaultLoad.nativeAddons.length === 0
    : defaultLoad.disableNative === false,
  JSON.stringify(defaultLoad))

// --- 3. guarded load --------------------------------------------------------
const loadBefore = Module._load
const ssh2 = loadSsh2({ disableNative: true })
const status = ssh2LoadStatus()
check('ssh2 loads with native addons blocked', typeof ssh2.Client === 'function' && typeof ssh2.Server === 'function')
check('the guarded load reports no addon',
  status.disableNative === true && status.fellBack === false && status.nativeAddons.length === 0, JSON.stringify(status))
check('no .node module entered the cache', allNativeModules().length === 0, allNativeModules().join(', '))
check('Module._load is restored after the load', Module._load === loadBefore)

// --- 4. declaring an addon already cached (another plugin got there first) ---
// The guard cannot unload a module, so it must report the addons instead of
// pretending the Windows guarantee still holds.
const preloadedResult = runChild([
  ...childPrelude(),
  "require('ssh2')",
  `const { loadSsh2, ssh2LoadStatus } = await import(${JSON.stringify(loaderUrl)})`,
  'loadSsh2({ disableNative: true })',
  'console.log(JSON.stringify(ssh2LoadStatus()))',
])
const preloaded = parseChild(preloadedResult) ?? { nativeAddons: [] }
check('the preload child runs', preloadedResult.ok, preloadedResult.error ?? '')
check('a preloaded ssh2 is reported, not claimed as clean',
  preloaded.nativeAddons.length === control.length,
  JSON.stringify({ control: control.length, preloaded: preloaded.nativeAddons.length }))

// --- 4b. a load the block breaks is retried with addons enabled -------------
// A mandatory binding must not make the plugin unloadable. Simulate one by
// failing the FIRST `require('ssh2')` — the guarded call — and succeeding on
// the unguarded retry.
const fallbackResult = runChild([
  ...childPrelude(),
  "const Module = require('node:module')",
  'const originalLoad = Module._load',
  'let first = true',
  'Module._load = function (request, ...rest) {',
  "  if (request === 'ssh2' && first) { first = false; throw new Error('pretend the block broke a mandatory addon') }",
  '  return originalLoad.call(this, request, ...rest)',
  '}',
  `const { loadSsh2, ssh2LoadStatus } = await import(${JSON.stringify(loaderUrl)})`,
  'const ssh2 = loadSsh2({ disableNative: true })',
  'console.log(JSON.stringify({ status: ssh2LoadStatus(), client: typeof ssh2.Client }))',
])
const fallback = parseChild(fallbackResult) ?? {}
check('a load broken by the block is retried with addons enabled',
  fallbackResult.ok && fallback.status?.fellBack === true && fallback.client === 'function',
  fallbackResult.ok ? JSON.stringify(fallback) : fallbackResult.error)

// --- 5. a real handshake and exec on the pure-JS fallback --------------------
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
check('no addon loaded during the handshake',
  allNativeModules().length === 0 && nativeAddonsInCache().length === 0,
  allNativeModules().join(', '))

// --- 6. our own client uses the same pure-JS module -------------------------
// The guarded load above already cached ssh2, so importing transport here (even
// with the platform default) resolves to the native-free build.
const { SshClient } = await import('../src/transport.js')
const client = new SshClient({ host: '127.0.0.1', port, user: 'tester' })
const result = await client.run('echo ok', { timeoutMs: 12000 })
check('SshClient runs a command on the native-free fallback',
  result.ok === true && result.exitCode === 0, JSON.stringify({ ok: result.ok, exitCode: result.exitCode, error: result.error }))
check('no addon loaded by SshClient either',
  allNativeModules().length === 0, allNativeModules().join(', '))

server.close()

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
