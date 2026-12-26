/**
 * User-facing host error wording, shared by the host half that emits it and
 * the browser half that localizes it.
 *
 * Pure JavaScript (no Node imports) so both halves can import it. Every
 * templated message has the shape the host writes, and `matchHostError()` is
 * generated from the same definitions, so a wording change cannot leave the
 * client matching a stale phrase without the parity test noticing.
 *
 * @module @januory/dsh-remote-workspaces/host-error-text
 */

/** Stage wording the host embeds in a failed channel-open message. */
export const CHANNEL_STAGE_TEXT = {
  zh: { connect: '连接', handshake: '握手', subsystem: 'SFTP 子系统', shell: 'shell 通道', exec: '执行请求' },
  en: { connect: 'connect', handshake: 'handshake', subsystem: 'subsystem', shell: 'shell', exec: 'exec' },
}

/** Builder names that the channel helper can select (index 1 adds detail). */
const CHANNEL_NAMES = {
  timedOut: ['channelTimedOut', 'channelTimedOutDetail'],
  failed: ['channelFailed', 'channelFailedDetail'],
}

/** Shared server-side error catalog. Order is the browser's match order. */
const DEFINITIONS = [
  // ---- static transport errors --------------------------------------------
  { name: 'authFailed', localeKey: 'errors.authFailed',
    zh: '认证失败：密钥/口令不匹配或服务器未授权该密钥',
    en: 'authentication failed: key/passphrase rejected or the server does not authorize this key' },
  { name: 'noAuthMethods', localeKey: 'errors.noAuthMethods',
    zh: '服务器不接受可用的认证方式',
    en: 'the server accepts no supported authentication method' },
  { name: 'connectionRefused', localeKey: 'errors.connectionRefused',
    zh: '连接被拒绝（主机或端口不可达）',
    en: 'connection refused (host or port unreachable)' },
  { name: 'connectionTimedOut', localeKey: 'errors.connectionTimedOut',
    zh: '连接超时',
    en: 'connection timed out' },
  { name: 'hostNotFound', localeKey: 'errors.hostNotFound',
    zh: '无法解析主机地址',
    en: 'cannot resolve the host address' },
  { name: 'keyExchangeFailed', localeKey: 'errors.keyExchangeFailed',
    zh: '密钥交换失败（服务器可能不支持所选算法）',
    en: 'key exchange failed (the server may not support the offered algorithms)' },
  { name: 'connectionFailed', localeKey: 'errors.connectionFailed',
    zh: '连接失败',
    en: 'Connection failed' },
  { name: 'invalidPath', localeKey: 'errors.invalidPath',
    zh: '路径无效',
    en: 'Invalid path' },
  { name: 'subprocessUnavailable', localeKey: 'errors.subprocessUnavailable',
    en: 'subprocess service unavailable (no spawnTerminal)' },
  { name: 'remoteShellUnavailable', localeKey: 'errors.remoteShellUnavailable',
    en: 'remote shell unavailable (no openShell)' },
  { name: 'commandTimedOut', localeKey: 'errors.commandTimedOut',
    zh: 'SSH 命令执行超时',
    en: 'SSH command timed out' },
  { name: 'profileUnknown', localeKey: 'errors.profileUnknown',
    en: 'cannot determine the remote shell type (exec probe failed); command not executed. Check the host side: the account home/profile directory must exist, the OpenSSH DefaultShell must be valid, and the exec channel itself must be usable.' },

  // ---- parameterized messages (most specific match first) ----------------
  { name: 'cannotReadLocalDirectory', localeKey: 'errors.cannotReadLocalDirectory',
    zh: '无法读取目录：{path}（{detail}）', localize: ['detail'],
    patterns: { path: '(?:[/\\\\]|[A-Za-z]:[\\\\/])[\\s\\S]*', detail: '[\\s\\S]+' } },
  { name: 'aliasNotFound', localeKey: 'errors.aliasNotFound',
    zh: '未在 ~/.ssh/config 找到别名 "{alias}"' },
  { name: 'sftpConnect', localeKey: 'errors.sftpConnect',
    zh: '无法建立 SFTP 连接：{detail}', localize: ['detail'] },
  { name: 'directoryNotFound', localeKey: 'errors.directoryNotFound',
    zh: '目录不存在：{path}' },
  { name: 'cannotReadDirectory', localeKey: 'errors.cannotReadDirectory',
    zh: '无法读取目录：{detail}', localize: ['detail'] },
  { name: 'cannotResolveDirectory', localeKey: 'errors.cannotResolveDirectory',
    zh: '无法解析目录：{detail}', localize: ['detail'] },
  { name: 'cannotReadDrives', localeKey: 'errors.cannotReadDrives',
    zh: '无法读取盘符：{detail}', localize: ['detail'] },
  { name: 'notAbsolute', localeKey: 'errors.notAbsolute',
    zh: '不是完整路径（需要绝对路径或以 ~ 开头）：{path}' },
  { name: 'permissionDenied', localeKey: 'errors.permissionDenied',
    zh: '无权限读取：{path}' },
  { name: 'privateKeyParse', localeKey: 'errors.privateKeyParse',
    zh: '私钥解析失败（口令错误或格式不支持）：{detail}',
    en: 'could not parse the private key (wrong passphrase or unsupported format): {detail}',
    localize: ['detail'] },
  { name: 'privateKeyPassphrase', localeKey: 'errors.privateKeyPassphrase',
    zh: '私钥口令错误：{detail}',
    en: 'wrong private-key passphrase: {detail}',
    localize: ['detail'] },
  { name: 'channelTimedOut', localeKey: 'errors.channelTimedOut',
    zh: '{what} 连接超时（目标：{target}，阶段：{stage}）',
    en: '{what} connection timed out (target: {target}, stage: {stage})',
    enums: { what: ['SFTP', 'SSH shell', 'SSH'] },
    format: { what: 'channelName', stage: 'channelStage' }, detailSuffix: true },
  { name: 'channelTimedOutDetail', localeKey: 'errors.channelTimedOut',
    zh: '{what} 连接超时（目标：{target}，阶段：{stage}）: {detail}',
    en: '{what} connection timed out (target: {target}, stage: {stage}): {detail}',
    enums: { what: ['SFTP', 'SSH shell', 'SSH'] },
    format: { what: 'channelName', stage: 'channelStage' }, localize: ['detail'], detailSuffix: true },
  { name: 'channelFailed', localeKey: 'errors.channelFailed',
    zh: '{what} 连接失败（目标：{target}，阶段：{stage}）',
    en: '{what} connection failed (target: {target}, stage: {stage})',
    enums: { what: ['SFTP', 'SSH shell', 'SSH'] },
    format: { what: 'channelName', stage: 'channelStage' }, detailSuffix: true },
  { name: 'channelFailedDetail', localeKey: 'errors.channelFailed',
    zh: '{what} 连接失败（目标：{target}，阶段：{stage}）: {detail}',
    en: '{what} connection failed (target: {target}, stage: {stage}): {detail}',
    enums: { what: ['SFTP', 'SSH shell', 'SSH'] },
    format: { what: 'channelName', stage: 'channelStage' }, localize: ['detail'], detailSuffix: true },
  { name: 'execRefusedRetry', localeKey: 'errors.execRefusedRetry',
    zh: 'SSH 执行请求被远端拒绝，命令未执行（目标：{target}，阶段：执行请求，载荷：{bytes} 字节，尝试 {attempts} 次）',
    en: 'SSH exec request refused by the remote; the command did not run (target: {target}, stage: exec, payload: {bytes} bytes, attempts: {attempts})',
    numeric: ['bytes', 'attempts'] },
  { name: 'execRefused', localeKey: 'errors.execRefused',
    zh: 'SSH 执行请求被远端拒绝，命令未执行（目标：{target}，阶段：执行请求，载荷：{bytes} 字节）',
    en: 'SSH exec request refused by the remote; the command did not run (target: {target}, stage: exec, payload: {bytes} bytes)',
    numeric: ['bytes'] },
  { name: 'sessionNotFound', localeKey: 'errors.sessionNotFound',
    en: 'shell session not found: {id}' },
]

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** Escape a literal fragment for RegExp. */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Substitute `{name}` placeholders, leaving an unknown placeholder intact. */
function fillTemplate(template, params) {
  return String(template).replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => (
    params !== undefined && params !== null && hasOwn(params, name) ? String(params[name]) : match
  ))
}

/** Compile one text template into a matcher plus its ordered parameter names. */
function compileTemplate(template, definition) {
  const names = []
  let source = '^'
  let lastIndex = 0
  const pattern = /\{([A-Za-z0-9_]+)\}/g
  let match
  while ((match = pattern.exec(template)) !== null) {
    source += escapeRegExp(template.slice(lastIndex, match.index))
    const name = match[1]
    names.push(name)
    if (definition.numeric !== undefined && definition.numeric.includes(name)) {
      source += '(\\d+)'
    } else if (definition.enums !== undefined && hasOwn(definition.enums, name)) {
      source += '(' + definition.enums[name].map(escapeRegExp).join('|') + ')'
    } else if (definition.patterns !== undefined && hasOwn(definition.patterns, name)) {
      source += '(' + definition.patterns[name] + ')'
    } else {
      source += '([\\s\\S]*?)'
    }
    lastIndex = match.index + match[0].length
  }
  source += escapeRegExp(template.slice(lastIndex)) + '$'
  return { regex: new RegExp(source), names }
}

/** Builder-name → definition lookup. */
export const HOST_ERROR_MESSAGES = Object.create(null)
/** Ordered matchers the browser tries in turn. */
const MATCHERS = []
for (const definition of DEFINITIONS) {
  HOST_ERROR_MESSAGES[definition.name] = definition
  for (const language of ['zh', 'en']) {
    if (definition[language] === undefined) continue
    MATCHERS.push({
      ...compileTemplate(definition[language], definition),
      localeKey: definition.localeKey,
      format: definition.format,
      localize: definition.localize,
      detailSuffix: definition.detailSuffix,
    })
  }
}

/** One-line explanation of a failed channel open, in the language the host
 * emits for that audience. */
export function formatChannelOpenMessage(language, { what, timedOut, stage, target, cause }) {
  // A timeout message is already self-explanatory; the original transport also
  // drops the cause wording on that path.
  const detail = timedOut || cause === undefined || cause === '' ? undefined : cause
  const names = timedOut ? CHANNEL_NAMES.timedOut : CHANNEL_NAMES.failed
  const name = names[detail === undefined ? 0 : 1]
  const stageText = (CHANNEL_STAGE_TEXT[language] ?? CHANNEL_STAGE_TEXT.en)[stage] ?? stage
  return hostErrorText(language, name, { what, target, stage: stageText, detail })
}

/** One-line explanation of a refused exec request, in the language the host
 * emits for that audience. */
export function formatExecRefusedMessage(language, { target, bytes, attempts }) {
  const name = attempts > 1 ? 'execRefusedRetry' : 'execRefused'
  return hostErrorText(language, name, { target, bytes, attempts })
}

/**
 * Build one host-side error text from the shared catalog.
 * @param language - `'zh'` for user-facing wording, `'en'` for agent-facing.
 * @param name - builder name from {@link HOST_ERROR_MESSAGES}.
 * @param params - placeholder values.
 * @returns the exact text the host should emit.
 */
export function hostErrorText(language, name, params) {
  const definition = HOST_ERROR_MESSAGES[name]
  if (definition === undefined) throw new Error(`unknown host error message "${name}"`)
  const template = definition[language] ?? definition.en ?? definition.zh
  return fillTemplate(template, params)
}

/**
 * Recognize one of the host's user-facing error texts.
 * @param text - a rendered host error.
 * @returns a matcher result for the browser, or `null` when the wording is
 * unknown (SDK/OS/remote-command output).
 */
export function matchHostError(text) {
  for (const matcher of MATCHERS) {
    const match = matcher.regex.exec(text)
    if (match === null) continue
    const params = {}
    for (let index = 0; index < matcher.names.length; index += 1) {
      params[matcher.names[index]] = match[index + 1]
    }
    return {
      key: matcher.localeKey, params, format: matcher.format,
      localize: matcher.localize, detailSuffix: matcher.detailSuffix,
    }
  }
  return null
}
