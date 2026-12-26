import { LOCALES } from './client-locales.js'
import { CHANNEL_STAGE_TEXT, matchHostError } from './host-error-text.js'

// ---------------------------------------------------------------------------
// Locale integration. Every UI string goes through `ctx.locale`; the built
// dictionaries keep the language switch live without a client reload. Host
// error messages are recognized through the shared wording catalog
// (`host-error-text.js`), never the user's remote command output.
// ---------------------------------------------------------------------------
export var LOCALE_NS = 'remote-workspaces'
var boundTranslate = null

/** Bind the host locale runtime translator, or restore the English fallback. */
export function setTranslator(translator) {
  boundTranslate = typeof translator === 'function' ? translator : null
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function interpolate(template, params) {
  if (params === undefined || params === null) return String(template)
  return String(template).replace(/\{([A-Za-z0-9_]+)\}/g, function (match, name) {
    return hasOwn(params, name) ? String(params[name]) : match
  })
}

export function fallbackTranslate(key, params) {
  var template = hasOwn(LOCALES.en, key) ? LOCALES.en[key] : key
  return interpolate(template, params)
}

export function t(key, params) {
  var translator = typeof boundTranslate === 'function' ? boundTranslate : fallbackTranslate
  return translator(key, params)
}

var CHANNEL_NAMES = {
  'SSH shell': 'errors.channelShell',
  SSH: 'errors.channelSsh',
  SFTP: 'errors.channelSftp',
}

var STAGE_KEYS = {
  connect: 'errors.stageConnect',
  handshake: 'errors.stageHandshake',
  subsystem: 'errors.stageSubsystem',
  shell: 'errors.stageShell',
  exec: 'errors.stageExec',
}

function localizeChannelName(what) {
  return hasOwn(CHANNEL_NAMES, what) ? t(CHANNEL_NAMES[what]) : what
}

function localizeChannelStage(stage) {
  if (hasOwn(STAGE_KEYS, stage)) return t(STAGE_KEYS[stage])
  for (var name in STAGE_KEYS) {
    if (hasOwn(STAGE_KEYS, name) && CHANNEL_STAGE_TEXT.zh[name] === stage) return t(STAGE_KEYS[name])
  }
  return stage
}

/**
 * Translate a known transport/service error into the active locale. Returns
 * `null` for unknown errors (SDK/OS wording and remote command output), which
 * callers surface verbatim as diagnostic detail.
 */
export function localizeErrorText(text) {
  // Semantic keys handed to humanizeError are errors.* keys from the client
  // dictionaries. Raw SDK/remote text that happens to equal an ordinary UI
  // label (for example "save") must stay verbatim.
  if (text.indexOf('errors.') === 0 && hasOwn(LOCALES.en, text)) return t(text)

  var parsed = matchHostError(text)
  if (parsed === null) return null

  var params = {}
  for (var key in parsed.params) {
    if (hasOwn(parsed.params, key)) params[key] = parsed.params[key]
  }
  if (parsed.format !== undefined) {
    for (var name in parsed.format) {
      if (!hasOwn(parsed.format, name) || !hasOwn(params, name)) continue
      var format = parsed.format[name]
      if (format === 'channelName') params[name] = localizeChannelName(params[name])
      else if (format === 'channelStage') params[name] = localizeChannelStage(params[name])
    }
  }
  if (parsed.localize !== undefined) {
    for (var index = 0; index < parsed.localize.length; index += 1) {
      var detailName = parsed.localize[index]
      if (hasOwn(params, detailName)) params[detailName] = humanizeError(params[detailName])
    }
  }
  if (parsed.detailSuffix === true) {
    // The channel templates in the locale dictionaries carry `{detail}` as a
    // whole suffix (`': ' + cause`), while the host catalog stores the cause
    // itself. Empty detail means no suffix at all.
    var detail = hasOwn(params, 'detail') ? params.detail : ''
    params.detail = detail === '' ? '' : t('errors.detailSuffix', { detail: detail })
  }
  return t(parsed.key, params)
}

export function humanizeError(value) {
  var raw = value instanceof Error ? value.message : value === undefined || value === null ? '' : String(value)
  if (raw === '') return raw

  var localized = localizeErrorText(raw)
  if (localized !== null) return localized

  // Generic connection failures carry the target as an English transport suffix
  // (`… (target: user@host:22)`). Keep the target verbatim without inserting
  // untranslated transport words into a localized sentence.
  var tagged = /^([\s\S]*) \(target: ([\s\S]+)\)$/.exec(raw)
  if (tagged) {
    var core = localizeErrorText(tagged[1])
    if (core !== null) return core + ' (' + tagged[2] + ')'
  }
  return raw
}

/**
 * Show a shell label verbatim when the host supplied one (an alias or host
 * name), and fall back to the translated built-in label only when it did not.
 * @param label - host-supplied label, or null/undefined/'' when the host has no
 *   user label (the old Chinese/English sentinel spellings are gone).
 * @param kind - `'local'` or `'remote'`.
 */
export function terminalDisplayLabel(label, kind) {
  if (label !== undefined && label !== null && label !== '') return label
  if (kind === 'remote') return t('terminal.remoteLabel')
  if (kind === 'local') return t('terminal.localLabel')
  return t('terminal.defaultLabel')
}
