/**
 * Host logging shared by this plugin's startup warnings.
 *
 * A host context without a logger (or a logger that throws while the profile is
 * shutting down) must never turn a warning into a plugin failure, so every line
 * goes through this best-effort wrapper.
 * @module @januory/dsh-remote-workspaces/host-log
 */

/**
 * Write one warning line under the plugin's name.
 * @param ctx - host context.
 * @param message - the warning, without the plugin prefix.
 */
export function hostWarn(ctx, message) {
  try {
    ctx.logger?.warn?.(`dsh-remote-workspaces: ${message}`)
  } catch { /* logging is best effort */ }
}
