/**
 * Load `ssh2` without letting its optional native addons into the host process
 * on Windows.
 *
 * ssh2 loads two native addons while it initializes: `cpu-features` and its own
 * `./crypto/build/Release/sshcrypto.node`. Node never unloads a native addon,
 * and Windows refuses to rename a directory while a file inside it is open — so
 * a running DSH that has this plugin loaded blocks the next plugin
 * install/upgrade with
 *
 *   [ERR_PNPM_EPERM] [importPackage ...\node_modules\cpu-features]
 *   EPERM: operation not permitted, rename
 *   'cpu-features_tmp_…' -> 'cpu-features'
 *
 * Every `.node` request is refused for the duration of ssh2's own
 * initialization, not a list of file names: a renamed or newly added binding
 * must not slip through and re-open the lock. Making even that too aggressive
 * would break a mandatory addon, so a load that throws because of the block is
 * retried once with addons enabled — ssh2 then either starts with the binding
 * it needs or reports its own failure. Either way the host can say what
 * happened through {@link ssh2LoadStatus}.
 *
 * The hook is installed and restored synchronously around the `require`, so no
 * other module can observe it.
 *
 * A module already in Node's cache cannot be unloaded, so if another plugin
 * imported ssh2 first, the addons are already open. The status reports that
 * case so the plugin can warn instead of promising a guarantee it cannot keep.
 *
 * @module @januory/dsh-remote-workspaces/ssh2-loader
 */
import { Module, createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * Addon files owned by the packages ssh2 loads at import time. Matches flat
 * (`node_modules/ssh2/…`) and pnpm (`.pnpm/ssh2@1.17.0/node_modules/ssh2/…`)
 * layouts; the name is never pinned, so a renamed binding is still recognized.
 */
const OWNED_ADDON = /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:ssh2|cpu-features)[\\/].+\.node$/

/** @type {{ disableNative: boolean, fellBack: boolean } | undefined} */
let lastLoad

/**
 * Whether the guarded load should keep ssh2's native addons out.
 * Windows is where an open addon file blocks the next package replacement.
 * @param platform - platform string, defaulting to the running one.
 * @returns true on Windows.
 */
export function shouldDisableNative(platform = process.platform) {
  return platform === 'win32'
}

/**
 * Whether a module id names one of the addon files ssh2 opens at import time.
 * Matches both slash styles, so a Windows id can be checked on any platform.
 * @param id - absolute module id or file path.
 * @returns true when the id is an ssh2/cpu-features addon file.
 */
export function isOwnedAddonId(id) {
  return OWNED_ADDON.test(id)
}

/**
 * ssh2/cpu-features addon files currently resident in Node's module cache.
 * Read live, so an addon loaded later by another importer is still reported.
 * @returns absolute module ids of loaded addons.
 */
export function nativeAddonsInCache() {
  return Object.keys(require.cache).filter(isOwnedAddonId)
}

/**
 * Require ssh2 with every native addon refused while it initializes.
 * @returns the ssh2 module.
 */
function requireWithoutAddons() {
  const originalLoad = Module._load
  Module._load = function loadWithoutNativeAddons(request, ...rest) {
    if (request === 'cpu-features' || String(request).endsWith('.node')) {
      throw new Error('dsh-remote-workspaces: ssh2 native addons are blocked during this load')
    }
    return originalLoad.call(this, request, ...rest)
  }
  try {
    return require('ssh2')
  } finally {
    Module._load = originalLoad
  }
}

/**
 * Load ssh2, optionally refusing its native addons while it initializes.
 * @param options - `disableNative` defaults to true on Windows.
 * @returns the ssh2 module (CommonJS namespace).
 */
export function loadSsh2({ disableNative = shouldDisableNative() } = {}) {
  if (!disableNative) {
    const ssh2 = require('ssh2')
    lastLoad = { disableNative: false, fellBack: false }
    return ssh2
  }
  try {
    const ssh2 = requireWithoutAddons()
    lastLoad = { disableNative: true, fellBack: false }
    return ssh2
  } catch {
    // The block itself made ssh2 fail: it needs a binding we refused. A loaded
    // addon that a later install may not be able to replace is still better
    // than a plugin that never loads; the status carries the fallback.
    const ssh2 = require('ssh2')
    lastLoad = { disableNative: true, fellBack: true }
    return ssh2
  }
}

/**
 * What the last {@link loadSsh2} call did, for the host half's Windows warning.
 * `nativeAddons` is read live: non-empty means ssh2 is (now) running with its
 * addons loaded — either it was already cached when this plugin imported it, or
 * the guarded load fell back. The guard cannot unload a module, so the host
 * warns instead of claiming the files are closed.
 * @returns a copy of the last load record, or undefined before the first load.
 */
export function ssh2LoadStatus() {
  if (lastLoad === undefined) return undefined
  return { ...lastLoad, nativeAddons: nativeAddonsInCache() }
}
