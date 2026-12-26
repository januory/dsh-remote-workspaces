/**
 * Offline tests for the plugin's eight locale dictionaries, the package
 * locale metadata, the shared host-error wording catalog, and the client error
 * renderer. The renderer must localize known plugin/transport wording, recurse
 * into wrapped causes, strip the transport's English `(target: …)` suffix into
 * a neutral trailing target, and leave unknown SDK/OS/remote-command text
 * verbatim.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LOCALE_IDS,
  LOCALES,
} from '../src/client-locales.js'
import {
  t,
  humanizeError,
  localizeErrorText,
  setTranslator,
  terminalDisplayLabel,
} from '../src/client-i18n.js'
import { PROBE_UNKNOWN_MSG } from '../src/transport.js'
import { HOST_ERROR_MESSAGES, hostErrorText, formatChannelOpenMessage, formatExecRefusedMessage } from '../src/host-error-text.js'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}

const EXPECTED_IDS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const canonicalKeys = Object.keys(LOCALES.en)
const placeholders = (text) => (String(text).match(/\{[A-Za-z0-9_]+\}/g) || []).sort().join(',')

// --- dictionaries -----------------------------------------------------------
check('all eight built-in DSH locale ids ship in display order',
  JSON.stringify(LOCALE_IDS) === JSON.stringify(EXPECTED_IDS), JSON.stringify(LOCALE_IDS))
const dictionaryProblems = []
for (const id of LOCALE_IDS) {
  const dict = LOCALES[id]
  if (dict === undefined) { dictionaryProblems.push(`${id}:missing`); continue }
  const keys = Object.keys(dict)
  const missing = canonicalKeys.filter((key) => !keys.includes(key))
  const extra = keys.filter((key) => !canonicalKeys.includes(key))
  if (missing.length) dictionaryProblems.push(`${id}:missing=${missing.join(',')}`)
  if (extra.length) dictionaryProblems.push(`${id}:extra=${extra.join(',')}`)
  for (const key of keys) {
    const value = dict[key]
    if (typeof value !== 'string' || value === '') dictionaryProblems.push(`${id}:${key}:empty`)
    else if (/[\u200b\ufeff]/.test(value)) dictionaryProblems.push(`${id}:${key}:invisible`)
    else if (key in LOCALES.en && placeholders(value) !== placeholders(LOCALES.en[key])) {
      dictionaryProblems.push(`${id}:${key}:placeholders=${placeholders(value)} != ${placeholders(LOCALES.en[key])}`)
    }
  }
}
check('every dictionary has the same complete nonempty key set and placeholder contract',
  dictionaryProblems.length === 0, dictionaryProblems.join(' | '))
check('English is the key-set authority and mirrors Chinese', canonicalKeys.length > 0 && canonicalKeys.length === Object.keys(LOCALES.zh).length, String(canonicalKeys.length))

// --- shared host wording catalog and browser matcher -------------------------
const sampleHostParams = {
  detail: 'transport detail', alias: 'prod', path: '/work', id: 'sess-9',
  what: 'SFTP', target: 'u@h:22', stage: 'connect', bytes: '7', attempts: '2',
}
const hostCatalogProblems = []
for (const [name, definition] of Object.entries(HOST_ERROR_MESSAGES)) {
  if (!(definition.localeKey in LOCALES.en)) hostCatalogProblems.push(`${name}:unknown-locale-key=${definition.localeKey}`)
  for (const language of ['zh', 'en']) {
    if (definition[language] === undefined) continue
    const message = hostErrorText(language, name, sampleHostParams)
    if (localizeErrorText(message) === null) hostCatalogProblems.push(`${name}:${language}:unmatched=${message.slice(0, 70)}`)
  }
}
check('every shared host error template is recognized by the browser matcher',
  hostCatalogProblems.length === 0, hostCatalogProblems.join(' | '))
check('channel and exec helpers select the same wording as the catalog',
  formatChannelOpenMessage('zh', { what: 'SFTP', timedOut: false, stage: 'connect', target: 'u@h' })
    === hostErrorText('zh', 'channelFailed', { what: 'SFTP', target: 'u@h', stage: '连接' })
  && formatChannelOpenMessage('en', { what: 'SSH shell', timedOut: true, stage: 'handshake', target: 'u@h' })
    === hostErrorText('en', 'channelTimedOut', { what: 'SSH shell', target: 'u@h', stage: 'handshake' })
  && formatExecRefusedMessage('zh', { target: 'u@h', bytes: 7, attempts: 2 })
    === hostErrorText('zh', 'execRefusedRetry', { target: 'u@h', bytes: 7, attempts: 2 }))

// --- package locale metadata and export surface ------------------------------
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const metadataProblems = []
for (const id of LOCALE_IDS) {
  try {
    const raw = readFileSync(join(root, 'locale', `${id}.json`), 'utf8')
    if (raw.charCodeAt(0) === 0xFEFF) metadataProblems.push(`${id}:BOM`)
    const doc = JSON.parse(raw)
    if (typeof doc.meta?.title !== 'string' || doc.meta.title === '') metadataProblems.push(`${id}:title`)
    if (typeof doc.meta?.description !== 'string' || doc.meta.description === '') metadataProblems.push(`${id}:description`)
    if (doc.meta.title !== LOCALES[id]['settings.title']) metadataProblems.push(`${id}:title-mismatch=${doc.meta.title}`)
    if (doc.meta.detail !== undefined) metadataProblems.push(`${id}:unexpected-detail`)
  } catch (error) {
    metadataProblems.push(`${id}:read=${error.message}`)
  }
}
check('all eight metadata resources parse, have title/description, and match their dictionary title',
  metadataProblems.length === 0, metadataProblems.join(' | '))
check('the package exports and packs the locale resource directory',
  manifest.exports?.['./locale/*.json'] === './locale/*.json' && manifest.files.includes('locale'),
  JSON.stringify({ exports: manifest.exports, files: manifest.files }))

// --- runtime translator binding and fallback ---------------------------------
function interpolate(template, params) {
  return String(template).replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => (
    params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  ))
}
function tr(id, key, params) {
  return interpolate(LOCALES[id][key], params)
}
let activeLocale = 'en'
const switchLocale = (id) => {
  activeLocale = id
  setTranslator((key, params) => tr(activeLocale, key, params))
}

switchLocale('en')
setTranslator(null)
check('without a host translator the English fallback interpolates params',
  t('settings.hostsCount', { count: 3 }) === 'Hosts (3)', t('settings.hostsCount', { count: 3 }))
setTranslator((key) => `${key}:${activeLocale}`)
activeLocale = 'ja'
check('a bound translator is consulted for every lookup and follows the active locale',
  t('settings.title') === 'settings.title:ja' && t('save') === 'save:ja', t('settings.title'))

// --- known error wording -----------------------------------------------------
switchLocale('ja')
check('a synthetic semantic error key resolves to its localized sentence',
  humanizeError('errors.namespaceNotReady') === tr('ja', 'errors.namespaceNotReady'),
  humanizeError('errors.namespaceNotReady'))
check('Chinese auth wording localizes and keeps a generic transport target suffix',
  humanizeError('认证失败：密钥/口令不匹配或服务器未授权该密钥 (target: root@example.com:22)')
    === tr('ja', 'errors.authFailed') + ' (root@example.com:22)',
  humanizeError('认证失败：密钥/口令不匹配或服务器未授权该密钥 (target: root@example.com:22)'))
check('English auth wording localizes',
  humanizeError('authentication failed: key/passphrase rejected or the server does not authorize this key')
    === tr('ja', 'errors.authFailed'))
check('private-key parse failure localizes the sentence and preserves raw detail',
  humanizeError('私钥解析失败（口令错误或格式不支持）：bad base64')
    === tr('ja', 'errors.privateKeyParse', { detail: 'bad base64' }),
  humanizeError('私钥解析失败（口令错误或格式不支持）：bad base64'))
check('private-key passphrase failure localizes from the English transport wording',
  localizeErrorText('wrong private-key passphrase: rejected')
    === tr('ja', 'errors.privateKeyPassphrase', { detail: 'rejected' }))
check('invalid path and timeout host wording localize',
  humanizeError('路径无效') === tr('ja', 'errors.invalidPath')
  && humanizeError('SSH 命令执行超时') === tr('ja', 'errors.commandTimedOut'))

switchLocale('en')
const chineseChannel = 'SSH shell 连接失败（目标：u@h:22，阶段：shell 通道）: channel refused'
check('a Chinese channel failure localizes channel name, stage, outcome and raw cause',
  humanizeError(chineseChannel) === tr('en', 'errors.channelFailed', {
    what: tr('en', 'errors.channelShell'),
    target: 'u@h:22',
    stage: tr('en', 'errors.stageShell'),
    detail: tr('en', 'errors.detailSuffix', { detail: 'channel refused' }),
  }),
  humanizeError(chineseChannel))
const englishChannel = 'SFTP connection timed out (target: u@h:22, stage: handshake)'
check('an English channel failure localizes the same parts',
  humanizeError(englishChannel) === tr('en', 'errors.channelTimedOut', {
    what: tr('en', 'errors.channelSftp'),
    target: 'u@h:22',
    stage: tr('en', 'errors.stageHandshake'),
    detail: '',
  }),
  humanizeError(englishChannel))
const chineseOuter = '无法建立 SFTP 连接：SFTP 连接超时（目标：u@h:22，阶段：握手）: boom'
check('the SFTP wrapper recurses into the localized channel error',
  humanizeError(chineseOuter) === tr('en', 'errors.sftpConnect', {
    detail: tr('en', 'errors.channelTimedOut', {
      what: tr('en', 'errors.channelSftp'),
      target: 'u@h:22',
      stage: tr('en', 'errors.stageHandshake'),
      detail: tr('en', 'errors.detailSuffix', { detail: 'boom' }),
    }),
  }),
  humanizeError(chineseOuter))
check('local directory errors localize path and structured detail',
  humanizeError('无法读取目录：/work（EACCES: denied）')
    === tr('en', 'errors.cannotReadLocalDirectory', { path: '/work', detail: 'EACCES: denied' }))
check('remote directory errors localize without eating ordinary detail as a local path',
  humanizeError('无法读取目录：No such file')
    === tr('en', 'errors.cannotReadDirectory', { detail: 'No such file' }))
check('an unresolved ssh-config alias localizes with its alias name',
  humanizeError('未在 ~/.ssh/config 找到别名 "prod"')
    === tr('en', 'errors.aliasNotFound', { alias: 'prod' }))
check('the remote-profile probe refusal localizes',
  humanizeError(PROBE_UNKNOWN_MSG) === tr('en', 'errors.profileUnknown'),
  humanizeError(PROBE_UNKNOWN_MSG).slice(0, 80))

const chineseExec = 'SSH 执行请求被远端拒绝，命令未执行（目标：u@h，阶段：执行请求，载荷：123 字节，尝试 2 次）'
check('a refused exec request localizes payload and attempt count',
  humanizeError(chineseExec) === tr('en', 'errors.execRefusedRetry', { target: 'u@h', bytes: '123', attempts: '2' }),
  humanizeError(chineseExec))
const englishExec = 'SSH exec request refused by the remote; the command did not run (target: u@h, stage: exec, payload: 7 bytes)'
check('an English agent-facing refused exec request localizes',
  humanizeError(englishExec) === tr('en', 'errors.execRefused', { target: 'u@h', bytes: '7' }),
  humanizeError(englishExec))
check('a missing shell session localizes its id',
  humanizeError('shell session not found: sess-9')
    === tr('en', 'errors.sessionNotFound', { id: 'sess-9' }))

switchLocale('ja')
check('subprocess/remote-shell availability errors localize from English host wording',
  humanizeError('subprocess service unavailable (no spawnTerminal)') === tr('ja', 'errors.subprocessUnavailable')
  && humanizeError('remote shell unavailable (no openShell)') === tr('ja', 'errors.remoteShellUnavailable'))

// --- preservation and terminal labels ----------------------------------------
const unknown = 'Permission denied (publickey,password).'
check('unknown SDK/OS/remote-command wording is preserved verbatim',
  humanizeError(unknown) === unknown && humanizeError(new Error(unknown)) === unknown)
check('ordinary UI labels are not mistaken for semantic error keys',
  humanizeError('save') === 'save' && humanizeError('cancel') === 'cancel'
  && humanizeError('errors.connectionFailed') === tr('ja', 'errors.connectionFailed'))
check('terminal labels translate by kind only when the host supplied no user label',
  terminalDisplayLabel(null, 'local') === tr('ja', 'terminal.localLabel')
  && terminalDisplayLabel(null, 'remote') === tr('ja', 'terminal.remoteLabel')
  && terminalDisplayLabel(null, null) === tr('ja', 'terminal.defaultLabel')
  && terminalDisplayLabel('local', 'local') === 'local'
  && terminalDisplayLabel('remote', 'remote') === 'remote'
  && terminalDisplayLabel('本机', 'local') === '本机'
  && terminalDisplayLabel('prod', 'remote') === 'prod',
  JSON.stringify([
    terminalDisplayLabel(null, 'local'), terminalDisplayLabel(null, 'remote'),
    terminalDisplayLabel('local', 'local'), terminalDisplayLabel('remote', 'remote'),
    terminalDisplayLabel('prod', 'remote'),
  ]))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
