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
 * Blocking exactly those requires for the duration of ssh2's own initialization
 * makes ssh2 fall back to its pure-JS crypto paths. The addon files stay closed,
 * so pnpm can replace the directory with the host still running. ssh2 supports
 * this fallback on every platform; the block is Windows-only so other platforms
 * keep the faster binding.
 *
 * The hook is installed and restored synchronously around the one `require`, so
 * no other module can observe it.
 *
 * @module dsh-remote-workspaces/ssh2-loader
 */
import { Module, createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * Load ssh2, optionally refusing its native addons while it initializes.
 * @param options - `disableNative` defaults to true on Windows.
 * @returns the ssh2 module (CommonJS namespace).
 */
export function loadSsh2({ disableNative = process.platform === 'win32' } = {}) {
  const originalLoad = disableNative ? Module._load : undefined
  if (originalLoad !== undefined) {
    Module._load = function loadWithoutNativeAddons(request, ...rest) {
      if (request === 'cpu-features' || request.endsWith('.node')) {
        throw new Error('dsh-remote-workspaces: native ssh2 addons are disabled on Windows')
      }
      return originalLoad.call(this, request, ...rest)
    }
  }
  try {
    return require('ssh2')
  } finally {
    if (originalLoad !== undefined) Module._load = originalLoad
  }
}
