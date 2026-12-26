/**
 * Browser half of the SSH remote workspace plugin:
 *
 * 1. A "远程工作区" settings section — a multi-machine SSH registry (add /
 *    edit / delete / test) with `~/.ssh/config` as a one-click form-fill
 *    convenience.
 *
 * 2. A composed directory-flow picker registered into the harness's two
 *    workspace-add holes (`conversation.hero.workspace.directoryFlow` and
 *    `sidebar.workspaces.directoryFlow`) at a lower priority so it shadows the
 *    native chooser and offers BOTH "本地文件夹" and "远程目录".
 *
 * 3. A "RW终端" tab type (kind `shell`, guide entry on the 开始/Start page,
 *    terminal glyph on the tab chip) whose body renders a real xterm terminal
 *    backed by a local PTY session or a remote SSH shell channel. The chip's
 *    text turns into the actual login shell (`bash`, `zsh`, `PowerShell`, `cmd`)
 *    once the session opens, falling back to "RW终端" while it connects.
 *
 * Built by `scripts/build-client.mjs` (esbuild) into `lib/client.js`: the
 * bundle registers `window.__ModuleLoader__.load({id, factory})`, keeps `react`
 * as a platform seed word (resolved by the factory's injected `require`), and
 * INLINES `@xterm/xterm` + its CSS. `exports["./client"]` points at the built
 * artifact, so no deepseek-harness source is modified.
 */

import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import xtermCss from '@xterm/xterm/css/xterm.css'
import { LOCALES } from './client-locales.js'
import { LOCALE_NS, humanizeError, setTranslator, t, terminalDisplayLabel } from './client-i18n.js'

var React = require('react')

// ---------------------------------------------------------------------------
// Remote contract (must match src/index.js). Parameters carry strict codecs
// whose `schema` parses pass-through JSON (the client `$mount`
// face rejects `src-json`).
// ---------------------------------------------------------------------------
var PACKAGE = '@januory/dsh-remote-workspaces'
var NAMESPACE = 'remoteWorkspaces'

// A strict codec must carry a `schema` with `parse()` (the client `$mount` face
// rejects `src-json`, and the Typert registry rejects a strict codec whose
// schema cannot parse), plus `create` for the 0.1.5-line harness, which spelled
// the same contract as a factory.
var JSON_SCHEMA = Object.freeze({
  parse: function (value) { return value },
})

var JSON_CODEC = Object.freeze({
  mode: 'strict',
  typeSymbol: 'JsonValue',
  schema: JSON_SCHEMA,
  create: function () { return JSON_SCHEMA },
})

function jsonParameter(name, options) {
  var parameter = { name: name, wire: name, source: 'json', codec: JSON_CODEC }
  // `acceptsUndefined: true` marks a field the caller may omit entirely (see
  // src/index.js): the gateway DROPS an undefined positional argument when it
  // builds `args`, and the host rejects a call that lacks a declared-required
  // field with `args fields do not match the descriptor: missing "cwd"`.
  if (options && options.acceptsUndefined === true) parameter.acceptsUndefined = true
  return parameter
}

function invocation(method, parameters) {
  return {
    id: NAMESPACE + '/' + method,
    service: NAMESPACE,
    namespace: NAMESPACE,
    method: method,
    invocation: { kind: 'direct' },
    parameters: parameters || [],
    result: JSON_CODEC,
  }
}

var INVOCATIONS = [
  invocation('listMachines'),
  invocation('saveMachine', [jsonParameter('machine')]),
  invocation('deleteMachine', [jsonParameter('id')]),
  invocation('listSshAliases'),
  invocation('sshAliasDetail', [jsonParameter('alias')]),
  invocation('describeWorkspace', [jsonParameter('cwd')]),
  invocation('testConnection', [jsonParameter('machine')]),
  invocation('listRemoteDir', [jsonParameter('machine'), jsonParameter('path')]),
  invocation('listLocalDir', [jsonParameter('path')]),
  invocation('openRemoteWorkspace', [jsonParameter('machine'), jsonParameter('path')]),
  invocation('openShellLocal', [jsonParameter('opts')]),
  invocation('openShellRemote', [jsonParameter('machine'), jsonParameter('opts')]),
  // Must match src/index.js: `cwd` is omissible.
  invocation('openShellAt', [jsonParameter('cwd', { acceptsUndefined: true }), jsonParameter('opts')]),
  invocation('shellWrite', [jsonParameter('id'), jsonParameter('data')]),
  invocation('shellRead', [jsonParameter('id')]),
  invocation('shellResize', [jsonParameter('id'), jsonParameter('rows'), jsonParameter('cols')]),
  invocation('shellClose', [jsonParameter('id')]),
  invocation('shellList'),
]

function unwrapRemote(res) {
  if (res === undefined || res === null) return { ok: false, error: 'errors.noResponse' }
  if (res.ok === false) {
    var e = res.error
    return { ok: false, error: e && e.message ? e.message : 'errors.callFailed' }
  }
  return res.value || { ok: false, error: 'errors.emptyResult' }
}

    var sectionStyle = { padding: 16, fontSize: 14, lineHeight: 1.6, maxWidth: 820, color: 'inherit' }
    var labelStyle = { color: '#8b8f98', margin: 0, fontSize: 12.5 }
    var monoStyle = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12.5 }
    // Control styling mirrors the "网关接入 → 查询状态" button (plugins/
    // dsh-gateway-agent): neutral translucent surfaces + `color: inherit` so the
    // text follows the host theme in both dark and light themes. The primary
    // button is a fixed brand fill, matching the reference's S.primary.
    var btnStyle = {
      padding: '7px 14px', fontSize: 13.5, cursor: 'pointer',
      background: 'rgba(127,127,127,0.12)', color: 'inherit',
      border: '1px solid rgba(127,127,127,0.3)', borderRadius: 6, whiteSpace: 'nowrap',
    }
    var mobileBtnStyle = {
      padding: '11px 14px', fontSize: 14, cursor: 'pointer',
      background: 'rgba(127,127,127,0.12)', color: 'inherit',
      border: '1px solid rgba(127,127,127,0.3)', borderRadius: 6, minHeight: 44, whiteSpace: 'nowrap',
    }
    var btnPrim = {
      padding: '7px 14px', fontSize: 13.5, cursor: 'pointer',
      background: '#6e56cf', color: '#fff', border: '1px solid transparent',
      borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap',
    }
    var btnPrimMob = {
      padding: '11px 14px', fontSize: 14, cursor: 'pointer',
      background: '#6e56cf', color: '#fff', border: '1px solid transparent',
      borderRadius: 6, fontWeight: 600, minHeight: 44, whiteSpace: 'nowrap',
    }
    var btnDanger = {
      padding: '7px 14px', fontSize: 13.5, cursor: 'pointer',
      background: '#e5484d', color: '#fff', border: '1px solid transparent',
      borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap',
    }
    var btnDangerMob = {
      padding: '11px 14px', fontSize: 14, cursor: 'pointer',
      background: '#e5484d', color: '#fff', border: '1px solid transparent',
      borderRadius: 6, fontWeight: 600, minHeight: 44, whiteSpace: 'nowrap',
    }
    var inputStyle = {
      padding: '7px 10px', fontSize: 13.5, width: '100%', boxSizing: 'border-box',
      background: 'rgba(127,127,127,0.08)', color: 'inherit',
      border: '1px solid rgba(127,127,127,0.3)', borderRadius: 6,
    }
    var mobileInputStyle = {
      padding: '9px 12px', fontSize: 16, width: '100%', boxSizing: 'border-box', minHeight: 44,
      background: 'rgba(127,127,127,0.08)', color: 'inherit',
      border: '1px solid rgba(127,127,127,0.3)', borderRadius: 6,
    }
    var mobileSectionStyle = { padding: 12, fontSize: 14, lineHeight: 1.6, color: 'inherit' }
    var dangerColor = '#e5484d'
    var successColor = '#46a758'
    var borderColor = 'rgba(127,127,127,0.3)'
    var modalBg = '#1f1f21'
    var modalText = '#e8e8e8'
    var chipStyle = { display: 'inline-block', padding: '1px 8px', borderRadius: 10, background: 'rgba(127,127,127,0.18)', fontSize: 11.5, lineHeight: '18px', color: 'inherit' }

    // Detect a narrow (mobile) viewport so the UI can switch to a stacked,
    // larger-touch-target layout. Pure clickable hooks; no CSS build step.
    function useIsMobile() {
      var state = React.useState(false)
      var matches = state[0]
      var setMatches = state[1]
      React.useEffect(function () {
        if (typeof window === 'undefined' || !window.matchMedia) return
        var mq = window.matchMedia('(max-width: 640px)')
        function onChange(e) { setMatches(e.matches) }
        setMatches(mq.matches)
        if (mq.addEventListener) mq.addEventListener('change', onChange)
        else if (mq.addListener) mq.addListener(onChange)
        return function () {
          if (mq.removeEventListener) mq.removeEventListener('change', onChange)
          else if (mq.removeListener) mq.removeListener(onChange)
        }
      }, [])
      return matches
    }

    function pathBasename(p) {
      if (!p) return ''
      var s = String(p).replace(/[\\/]+$/, '')
      var idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
      return idx >= 0 ? s.slice(idx + 1) : s
    }

    // =========================================================================
    // Settings section: machine registry only (no remote browsing).
    // =========================================================================
    function SshWorkspaceSection(props) {
      var getRemote = props.getRemote
      var mount = props.mount

      var machinesState = React.useState([])
      var machines = machinesState[0]
      var setMachines = machinesState[1]
      var loadingState = React.useState(true)
      var loading = loadingState[0]
      var setLoading = loadingState[1]
      var errorState = React.useState(null)
      var error = errorState[0]
      var setError = errorState[1]
      var remoteState = React.useState(null)
      var remote = remoteState[0]
      var setRemote = remoteState[1]
      var mountErrorState = React.useState(null)
      var mountError = mountErrorState[0]
      var setMountError = mountErrorState[1]
      var formState = React.useState(null)
      var form = formState[0]
      var setForm = formState[1]
      var aliasesState = React.useState(null)
      var aliases = aliasesState[0]
      var setAliases = aliasesState[1]
      var showAliasesState = React.useState(false)
      var showAliases = showAliasesState[0]
      var setShowAliases = showAliasesState[1]
      var resultsState = React.useState({})
      var results = resultsState[0]
      var setResults = resultsState[1]
      var expandedHostsState = React.useState({})
      var expandedHosts = expandedHostsState[0]
      var setExpandedHosts = expandedHostsState[1]
      var deleteTargetState = React.useState(null)
      var deleteTarget = deleteTargetState[0]
      var setDeleteTarget = deleteTargetState[1]
      var deletingState = React.useState(false)
      var deleting = deletingState[0]
      var setDeleting = deletingState[1]
      var isMobile = useIsMobile()

      React.useEffect(function () {
        var alive = true
        mount.then(
          function () {
            if (!alive) return
            var ns = getRemote()
            setRemote(ns)
            ns.listMachines().then(
              function (res) {
                var b = unwrapRemote(res)
                if (!alive) return
                if (b.ok) setMachines(b.machines || [])
                else setError(b.error || 'errors.loadHostsFailed')
                setLoading(false)
              },
              function (err) {
                if (!alive) return
                setError(err && err.message ? err.message : String(err))
                setLoading(false)
              },
            )
          },
          function (err) { if (alive) setMountError(err && err.message ? err.message : String(err)) },
        )
        return function () { alive = false }
      }, [])

      function refreshMachines() {
        setLoading(true)
        setError(null)
        remote.listMachines().then(
          function (res) {
            var b = unwrapRemote(res)
            setLoading(false)
            if (b.ok) setMachines(b.machines || [])
            else setError(b.error || 'errors.loadHostsFailed')
          },
          function (err) {
            setLoading(false)
            setError(err && err.message ? err.message : String(err))
          },
        )
      }

      function scrollToForm() {
        if (typeof document === 'undefined') return
        var run = function () {
          var el = document.getElementById('dsh-rw-host-form')
          if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
        // The form is rendered above the list; wait for React to commit the
        // new FormPanel before scrolling it into view, or the click looks dead.
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { requestAnimationFrame(run) })
        else setTimeout(run, 0)
      }
      function openNew() {
        setForm({ isNew: true, machine: { id: undefined, alias: '', host: '', port: '', user: '', identityFile: '', hasPassword: false } })
        scrollToForm()
      }
      function openEdit(machine) { setForm({ isNew: false, machine: machine }); scrollToForm() }
      function closeForm() { setForm(null) }

      function doSave(values) {
        var payload = {
          id: form.isNew ? undefined : form.machine.id,
          alias: values.alias,
          host: values.host,
          port: values.port,
          user: values.user,
          identityFile: values.identityFile,
          password: values.password === '' ? undefined : values.password,
          passphrase: values.passphrase === '' ? undefined : values.passphrase,
        }
        remote.saveMachine(payload).then(
          function (res) {
            var b = unwrapRemote(res)
            if (b.ok) { closeForm(); refreshMachines() }
            else setError(b.error || 'errors.saveFailed')
          },
          function (err) { setError(err && err.message ? err.message : String(err)) },
        )
      }

      function doDelete(machine) {
        setDeleteTarget(machine)
      }

      function closeDelete() {
        if (!deleting) setDeleteTarget(null)
      }

      function confirmDelete() {
        if (!remote || !deleteTarget || deleting) return
        setDeleting(true)
        var machine = deleteTarget
        remote.deleteMachine(machine.id).then(
          function () {
            setDeleting(false)
            setDeleteTarget(null)
            refreshMachines()
          },
          function (err) {
            setDeleting(false)
            setError(err && err.message ? err.message : String(err))
          },
        )
      }

      function doTest(machine) {
        var key = machine.id
        setResults(function (prev) { var next = Object.assign({}, prev); next[key] = { testing: true }; return next })
        remote.testConnection(machine).then(
          function (res) {
            setResults(function (prev) { var next = Object.assign({}, prev); next[key] = unwrapRemote(res); return next })
          },
          function (err) {
            setResults(function (prev) {
              var next = Object.assign({}, prev)
              next[key] = { ok: false, error: err && err.message ? err.message : String(err) }
              return next
            })
          },
        )
      }

      function toggleAliases() {
        var next = !showAliases
        setShowAliases(next)
        if (next && aliases === null) {
          remote.listSshAliases().then(
            function (res) {
              var b = unwrapRemote(res)
              if (b.ok) setAliases(b.aliases || [])
              else setAliases([])
            },
            function () { setAliases([]) },
          )
        }
      }

      function fillFromAlias(alias) {
        remote.sshAliasDetail(alias).then(
          function (res) {
            var b = unwrapRemote(res)
            if (b.ok) setForm({ isNew: true, machine: b.machine })
            else setError(b.error || 'errors.readAliasesFailed')
          },
          function (err) { setError(err && err.message ? err.message : String(err)) },
        )
      }

      function toggleHost(id) {
        setExpandedHosts(function (prev) {
          var n = Object.assign({}, prev)
          n[id] = prev[id] === false // default open → first click collapses
          return n
        })
      }

      return React.createElement(
        'div',
        { className: 'dsh-rw-btn', style: isMobile ? mobileSectionStyle : sectionStyle },
        React.createElement('div', { style: { fontWeight: 600, fontSize: 16, marginBottom: 8 } }, t('settings.title')),
        React.createElement('p', { style: { margin: '0 0 12px' } },
          t('settings.intro')),
        mountError !== null
          ? React.createElement('p', { style: { color: dangerColor, margin: '0 0 12px' } }, t('errors.namespaceMountFailed', { error: humanizeError(mountError) }))
          : null,
        error !== null
          ? React.createElement('p', { style: { color: dangerColor, margin: '0 0 12px' } }, humanizeError(error))
          : null,
        React.createElement('div', { style: Object.assign({ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }, isMobile ? { flexDirection: 'column' } : {}) },
          React.createElement('button', { type: 'button', onClick: openNew, disabled: !remote, style: Object.assign({}, btnPrim, isMobile ? btnPrimMob : {}) }, t('settings.addHost')),
          React.createElement('button', { type: 'button', onClick: toggleAliases, disabled: !remote, style: Object.assign({}, btnStyle, isMobile ? mobileBtnStyle : {}) }, t('settings.importAliases')),
        ),
        showAliases
          ? React.createElement('div', { style: { border: '1px solid ' + borderColor, borderRadius: 6, padding: 10, marginBottom: 12 } },
              React.createElement('div', { style: { fontWeight: 600, marginBottom: 6 } }, t('settings.chooseAlias')),
              aliases === null
                ? React.createElement('div', { style: labelStyle }, t('loading'))
                : aliases.length === 0
                  ? React.createElement('div', { style: labelStyle }, t('settings.aliasesEmpty'))
                  : React.createElement('div', {},
                      aliases.map(function (alias) {
                        return React.createElement('span', { key: alias, onClick: function () { fillFromAlias(alias) }, style: Object.assign({}, monoStyle, { display: 'inline-block', padding: '3px 8px', margin: '0 6px 6px 0', border: '1px solid ' + borderColor, borderRadius: 4, cursor: 'pointer' }) }, alias)
                      }),
                    ),
            )
          : null,
        form !== null
          ? React.createElement(FormPanel, { key: (form.machine.alias || '') + '|' + (form.machine.host || '') + '|' + (form.machine.id || 'new'), form: form, onSave: doSave, onCancel: closeForm })
          : null,
        loading
          ? React.createElement('div', { style: labelStyle }, t('loading'))
          : machines.length === 0
            ? React.createElement('div', { style: labelStyle }, t('settings.noMachines'))
            : React.createElement('div', { style: { marginTop: 4 } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
                  React.createElement('div', { style: { fontWeight: 600 } }, t('settings.hostsCount', { count: machines.length })),
                ),
                machines.map(function (machine) {
                  var open = expandedHosts[machine.id] !== false
                  return MachineRow(
                    machine,
                    results[machine.id],
                    open,
                    function () { toggleHost(machine.id) },
                    function () { doTest(machine) },
                    function () { openEdit(machine) },
                    function () { doDelete(machine) },
                    isMobile,
                  )
                }),
              ),
        deleteTarget !== null
          ? React.createElement('div', { style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: 16 } },
              React.createElement('div', { style: { background: modalBg, border: '1px solid ' + borderColor, borderRadius: 8, padding: isMobile ? 14 : 16, width: 440, maxWidth: '100%', color: modalText } },
                React.createElement('div', { style: { fontWeight: 600, fontSize: 15, marginBottom: 10 } }, t('settings.deleteTitle')),
                React.createElement('p', { style: { margin: '0 0 12px', lineHeight: 1.6 } },
                  t('settings.confirmDelete', { name: deleteTarget.alias || deleteTarget.host })),
                React.createElement('div', { style: Object.assign({ display: 'flex', gap: 8, justifyContent: 'flex-end' }, isMobile ? { flexDirection: 'column' } : {}) },
                  React.createElement('button', { type: 'button', onClick: closeDelete, disabled: deleting, style: Object.assign({}, btnStyle, isMobile ? mobileBtnStyle : {}) }, t('cancel')),
                  React.createElement('button', { type: 'button', onClick: confirmDelete, disabled: deleting, style: isMobile ? btnDangerMob : btnDanger }, deleting ? t('settings.deleting') : t('delete')),
                ),
              ),
            )
          : null,
      )
    }

    function MachineRow(machine, result, open, onToggle, onTest, onEdit, onDelete, isMobile) {
      var summary = [machine.alias || t('settings.unnamed')]
      if (machine.host) summary.push(machine.host)
      if (machine.user) summary.push('@' + machine.user)
      if (machine.port) summary.push(':' + machine.port)
      var mobileBtn = isMobile ? Object.assign({}, mobileBtnStyle) : btnStyle
      var dangerBtn = isMobile ? btnDangerMob : btnDanger
      function action(label, handler, style) {
        return React.createElement('button', { type: 'button', onClick: function (e) { e.stopPropagation(); handler() }, style: style }, label)
      }
      var testBtn = action(t('settings.testConnection'), onTest, mobileBtn)
      var editBtn = action(t('edit'), onEdit, mobileBtn)
      var deleteBtn = action(t('delete'), onDelete, dangerBtn)
      return React.createElement(
        'div',
        { style: { borderTop: '1px solid ' + borderColor, padding: '8px 0' } },
        React.createElement('div', { onClick: onToggle, style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' } },
          React.createElement('span', { style: { color: '#8b8f98', width: 16, flexShrink: 0 } }, open ? '▾' : '▸'),
          React.createElement('span', { style: Object.assign({}, monoStyle, { fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }) }, summary.join(' ')),
          React.createElement('span', { style: { flex: 1 } }),
          isMobile ? null : testBtn,
          isMobile ? null : editBtn,
          isMobile ? null : deleteBtn,
        ),
        isMobile
          ? React.createElement('div', { style: { display: 'flex', gap: 8, marginTop: 6, paddingLeft: 24, flexWrap: 'wrap' } }, testBtn, editBtn, deleteBtn)
          : null,
        React.createElement('div', { style: { display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap', paddingLeft: 24 } },
          machine.identityFile
            ? React.createElement('span', { title: t('settings.chipKeyTitle', { path: machine.identityFile }), style: chipStyle }, t('settings.chipKey', { name: pathBasename(machine.identityFile) }))
            : null,
          machine.hasPassword
            ? React.createElement('span', { title: t('settings.passwordSavedTitle'), style: chipStyle }, t('settings.passwordSaved'))
            : null,
          machine.hasPassphrase
            ? React.createElement('span', { title: t('settings.passphraseSavedTitle'), style: chipStyle }, t('settings.passphraseSaved'))
            : null,
        ),
        result && result.testing
          ? React.createElement('div', { style: Object.assign({}, labelStyle, { paddingLeft: 24, marginTop: 2 }) }, t('settings.testing'))
          : result && result.ok === true
            ? React.createElement('div', { style: { color: successColor, margin: 0, paddingLeft: 24, marginTop: 2 } }, t('settings.connectedMs', { ms: result.ms }))
            : result
              ? React.createElement('div', { style: { color: dangerColor, margin: 0, paddingLeft: 24, marginTop: 2 } }, humanizeError(result.error || 'errors.connectionFailed'))
              : null,
      )
    }

    function FormPanel(props) {
      var initial = props.form.machine || {}
      var valuesState = React.useState({
        alias: initial.alias || '',
        host: initial.host || '',
        port: initial.port || '',
        user: initial.user || '',
        identityFile: initial.identityFile || '',
        password: '',
        passphrase: '',
      })
      var values = valuesState[0]
      var setValues = valuesState[1]
      var isMobile = useIsMobile()

      function set(field) {
        return function (e) {
          var next = Object.assign({}, values)
          next[field] = e.target.value
          setValues(next)
        }
      }

      function submit(e) {
        e.preventDefault()
        props.onSave(values)
      }

      function field(label, name, type, placeholder) {
        return React.createElement('div', { style: { marginBottom: 8 } },
          React.createElement('div', { style: labelStyle }, label),
          React.createElement('input', { type: type || 'text', value: values[name], onChange: set(name), placeholder: placeholder || '', style: isMobile ? mobileInputStyle : inputStyle }),
        )
      }

      var formBtn = isMobile ? mobileBtnStyle : btnStyle
      var formBtnPrim = isMobile ? btnPrimMob : btnPrim
      return React.createElement(
        'form',
        { id: 'dsh-rw-host-form', onSubmit: submit, style: { border: '1px solid ' + borderColor, borderRadius: 6, padding: isMobile ? 10 : 12, marginBottom: 12 } },
        React.createElement('div', { style: { fontWeight: 600, marginBottom: 8 } }, props.form.isNew ? t('settings.addHost') : t('settings.editHost')),
        field(t('form.alias'), 'alias', 'text', t('form.aliasPlaceholder')),
        field(t('form.host'), 'host', 'text', t('form.hostPlaceholder')),
        field(t('form.port'), 'port', 'number', t('form.portPlaceholder')),
        field(t('form.user'), 'user', 'text', t('form.userPlaceholder')),
        field(t('form.identityFile'), 'identityFile', 'text', t('form.identityFilePlaceholder')),
        field(t('form.password'), 'password', 'password', props.form.isNew ? t('form.passwordOptional') : t('form.passwordEditPlaceholder')),
        field(t('form.passphrase'), 'passphrase', 'password', props.form.isNew ? t('form.passwordOptional') : t('form.passphraseEditPlaceholder')),
        React.createElement('div', { style: Object.assign({ display: 'flex', gap: 8, marginTop: 4 }, isMobile ? { flexDirection: 'column' } : {}) },
          React.createElement('button', { type: 'submit', style: formBtnPrim }, t('save')),
          React.createElement('button', { type: 'button', onClick: props.onCancel, style: formBtn }, t('cancel')),
        ),
      )
    }

    // =========================================================================
    // Composed directory-flow picker (workspace add): local + remote.
    // =========================================================================
    function joinPosix(base, name) {
      if (base === '' || base === undefined || base === null) return name
      if (base === '/') return '/' + name
      return base.replace(/\/+$/, '') + '/' + name
    }

    function parentPosix(path) {
      if (path === '' || path === undefined || path === null || path === '/') return '/'
      var s = path.replace(/\/+$/, '')
      if (s === '') return '/'
      var idx = s.lastIndexOf('/')
      return idx <= 0 ? '/' : s.slice(0, idx)
    }

    // -----------------------------------------------------------------------
    // Remote-access discrimination for the LOCAL folder tab (pure origin rule,
    // plugin-agnostic — any remote proxy/portal serves the page from its own
    // non-loopback host, so only a page direct from the host's own loopback is
    // treated as local). Mirrors dsh's own isLoopbackHostname semantics.
    // -----------------------------------------------------------------------
    function isLoopbackHostname(hostname) {
      var h = String(hostname || '').toLowerCase()
      if (h === 'localhost' || h === '[::1]' || h === '::1') return true
      var parts = h.split('.')
      return parts.length === 4 && parts[0] === '127'
        && parts.every(function (part) { return /^\d{1,3}$/.test(part) && Number(part) <= 255 })
    }

    // True when the page is NOT served from the host's own loopback: remote
    // access (e.g. via the dsh gateway portal) — the OS chooser would open on
    // an unattended desktop, so the local tab must browse in-app instead.
    function pageIsRemote() {
      try {
        if (typeof location === 'undefined' || location === null || !location.hostname) return true
        return !isLoopbackHostname(location.hostname)
      } catch (e) { return true }
    }

    // Local browse keeps paths in '/' canonical form (the host resolves either
    // separator); '..' requests walk up through the host's platform resolver.
    function canonicalLocal(p) { return String(p || '').replace(/\\/g, '/') }
    function localUpPath(p) { return canonicalLocal(p).replace(/\/+$/, '') + '/..' }
    function localIsDriveRoot(p) { return /^[A-Za-z]:\/$/.test(canonicalLocal(p)) }

    // Virtual Windows drive-selection level (keep in sync with src/local-browse.js).
    var LOCAL_DRIVES_REQUEST = '::drives::'

    // In-app browser for the LOCAL filesystem (shown when the page is NOT
    // served from the host's own loopback — remote access cannot see an OS
    // chooser that opens on the host desktop). Same interaction as the remote
    // pane: path bar + one-level listing + 上一级/跳转, open adopts the path.
    function LocalDirectoryBrowse(props) {
      var getRemote = props.getRemote
      var onPicked = props.onPicked
      var busy = props.busy
      var isMobile = props.isMobile
      var browseState = React.useState(null)
      var browse = browseState[0]
      var setBrowse = browseState[1]
      var pathInputState = React.useState('')
      var pathInput = pathInputState[0]
      var setPathInput = pathInputState[1]

      function load(path) {
        var ns = getRemote()
        if (!ns) {
          setBrowse({ loading: false, error: 'errors.namespaceNotReady', path: '', entries: [], truncated: false })
          return
        }
        setBrowse({ loading: true, error: null, path: typeof path === 'string' && path !== '' ? canonicalLocal(path) : '', entries: [], truncated: false })
        // Always pass exactly one argument (Typert counts arguments): '' = home.
        ns.listLocalDir(typeof path === 'string' && path !== '' ? path : '').then(
          function (res) {
            var b = unwrapRemote(res)
            setBrowse(function (prev) {
              if (!prev || !prev.loading) return prev
              if (b.ok) return { loading: false, error: null, path: canonicalLocal(b.path), virtual: !b.path, entries: b.entries || [], truncated: !!b.truncated }
              return { loading: false, error: b.error || 'errors.listDirectoryFailed', path: '', entries: [], truncated: false }
            })
          },
          function (err) {
            setBrowse(function (prev) {
              if (!prev || !prev.loading) return prev
              return { loading: false, error: err && err.message ? err.message : String(err), path: '', entries: [], truncated: false }
            })
          },
        )
      }

      // Fresh listing of the host home directory on open ('' = home).
      React.useEffect(function () { load('') }, [])

      // Keep the path input in sync with the listed directory.
      React.useEffect(function () {
        if (browse && browse.path !== undefined && browse.path !== null) setPathInput(browse.path)
        else setPathInput('')
      }, [browse && browse.path])

      function navigate(name) {
        if (!browse) return
        // Virtual drive level: its rows ARE drive roots ('C:' → 'C:/').
        if (browse.virtual) { load(name + '/'); return }
        if (!browse.path) return
        load(browse.path.replace(/\/+$/, '') + '/' + name)
      }
      function goUp() {
        if (!browse || !browse.path || browse.virtual) return
        // At a Windows drive root there is no real '..' (it resolves back to the
        // same root): step up to the virtual drive-selection level instead.
        if (localIsDriveRoot(browse.path)) { load(LOCAL_DRIVES_REQUEST); return }
        load(localUpPath(browse.path))
      }
      function jumpTo() {
        var v = pathInput.trim()
        if (v !== '') load(v)
      }
      function confirmOpen() {
        if (browse && browse.path && !browse.loading && !busy) onPicked(browse.path)
      }

      var disabled = !browse || browse.loading
      var atFilesystemTop = !browse || browse.virtual || !browse.path || canonicalLocal(browse.path) === '/'
      var rows = (browse ? browse.entries : []) || []
      return React.createElement('div', { style: { border: '1px solid ' + borderColor, borderRadius: 6, padding: 10 } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
          React.createElement('input', {
            type: 'text',
            value: pathInput,
            onChange: function (e) { setPathInput(e.target.value) },
            onKeyDown: function (e) { if (e.key === 'Enter') jumpTo() },
            placeholder: t('browser.pathPlaceholder'),
            spellCheck: false,
            style: Object.assign({}, monoStyle, isMobile
              ? { flex: '1 1 100%', minWidth: 0, padding: '9px 8px', fontSize: 16, boxSizing: 'border-box' }
              : { flex: 1, minWidth: 0, padding: '5px 8px', fontSize: 13, boxSizing: 'border-box' }),
          }),
          React.createElement('button', { type: 'button', onClick: jumpTo, disabled: disabled, style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}) }, t('browser.jump')),
          React.createElement('button', { type: 'button', onClick: goUp, disabled: disabled || atFilesystemTop, style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}) }, t('browser.up')),
        ),
        browse && browse.loading
          ? React.createElement('div', { style: labelStyle }, t('loading'))
          : browse && browse.error
            ? React.createElement('div', { style: { color: dangerColor, margin: 0 } }, humanizeError(browse.error))
            : browse
              ? React.createElement('div', { style: { maxHeight: 220, overflow: 'auto', border: '1px solid ' + borderColor, borderRadius: 6 } },
                  rows.slice().sort(function (a, b) {
                    if (a.dir !== b.dir) return a.dir ? -1 : 1
                    var an = a.name.toLowerCase()
                    var bn = b.name.toLowerCase()
                    return an < bn ? -1 : an > bn ? 1 : 0
                  }).map(function (e) {
                    return React.createElement(EntryRow, { key: (e.dir ? 'd:' : 'f:') + e.name, entry: e, onOpen: navigate })
                  }),
                )
              : null,
        browse && browse.truncated
          ? React.createElement('div', { style: Object.assign({}, labelStyle, { marginTop: 6 }) }, t('browser.truncated'))
          : null,
        React.createElement('div', { style: { marginTop: 10 } },
          React.createElement('button', { type: 'button', onClick: confirmOpen, disabled: disabled || busy || !browse || !browse.path, style: Object.assign({}, btnPrim, isMobile ? { width: '100%' } : {}, isMobile ? btnPrimMob : {}) }, t('browser.open')),
        ),
      )
    }

    // One remote directory/file row: directories render first with a folder
    // icon and are clickable; files render below with a muted style.
    function EntryRow(props) {
      var entry = props.entry
      var onOpen = props.onOpen
      var hoverState = React.useState(false)
      var hover = hoverState[0]
      var setHover = hoverState[1]
      var rowStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 8px',
        borderRadius: 4,
        cursor: entry.dir ? 'pointer' : 'default',
        background: hover ? 'rgba(127,127,127,0.16)' : 'transparent',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 13,
        color: entry.dir ? 'inherit' : 'rgba(232,232,232,0.55)',
      }
      return React.createElement(
        'div',
        {
          style: rowStyle,
          onClick: entry.dir ? function () { onOpen(entry.name) } : undefined,
          onMouseEnter: function () { setHover(true) },
          onMouseLeave: function () { setHover(false) },
          title: entry.dir ? entry.name + '/' : entry.name,
        },
        React.createElement('span', { style: { width: 18, textAlign: 'center', flexShrink: 0 } }, entry.dir ? '📁' : '📄'),
        React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.name),
        entry.dir ? React.createElement('span', { style: { color: '#8b8f98', flexShrink: 0 } }, '/') : null,
      )
    }

    function RemoteDirectoryFlow(props) {
      var open = props.open
      var busy = props.busy
      var onPicked = props.onPicked
      var onCancel = props.onCancel
      var onError = props.onError
      var getRemote = props.getRemote
      var pickLocal = props.pickLocal

      var modeState = React.useState('remote')
      var mode = modeState[0]
      var setMode = modeState[1]
      var machinesState = React.useState([])
      var machines = machinesState[0]
      var setMachines = machinesState[1]
      var machinesLoadedState = React.useState(false)
      var machinesLoaded = machinesLoadedState[0]
      var setMachinesLoaded = machinesLoadedState[1]
      var selectedState = React.useState(null)
      var selected = selectedState[0]
      var setSelected = selectedState[1]
      var browseState = React.useState(null)
      var browse = browseState[0]
      var setBrowse = browseState[1]
      var openingState = React.useState(false)
      var opening = openingState[0]
      var setOpening = openingState[1]
      var localPickingState = React.useState(false)
      var localPicking = localPickingState[0]
      var setLocalPicking = localPickingState[1]
      var pathInputState = React.useState('')
      var pathInput = pathInputState[0]
      var setPathInput = pathInputState[1]
      var isMobile = useIsMobile()
      // Not served from the host's own loopback (remote access): the OS folder
      // chooser would open on an unattended desktop — use the in-app browser.
      var remoteAccess = pageIsRemote()

      // Reset per open edge, then load machines.
      React.useEffect(function () {
        if (!open) return
        setMode('remote')
        setMachines([])
        setMachinesLoaded(false)
        setSelected(null)
        setBrowse(null)
        setOpening(false)
        setLocalPicking(false)
        var ns = getRemote()
        if (!ns) return
        ns.listMachines().then(
          function (res) {
            var b = unwrapRemote(res)
            if (b.ok) setMachines(b.machines || [])
            setMachinesLoaded(true)
          },
          function () { setMachinesLoaded(true) },
        )
      }, [open])

      // Keep the path input in sync with the browsed directory (but not while
      // the user is editing it).
      React.useEffect(function () {
        if (browse && browse.path !== undefined && browse.path !== null) setPathInput(browse.path)
        else setPathInput('')
      }, [browse && browse.path])

      function pickMachine(machine) {
        setSelected(machine)
        setBrowse(null)
        loadEntries(machine, '')
      }

      function loadEntries(machine, path) {
        setBrowse({ machine: machine, path: path, loading: true, error: null, entries: [] })
        getRemote().listRemoteDir(machine, path).then(
          function (res) {
            var b = unwrapRemote(res)
            setBrowse(function (prev) {
              if (!prev || prev.machine !== machine) return prev
              if (b.ok) {
                // The host returns the resolved absolute path (home expanded),
                // so "上一级" can walk past home all the way up to `/`.
                var resolved = b.path !== undefined && b.path !== null && b.path !== '' ? b.path : path
                return { machine: machine, path: resolved, loading: false, error: null, entries: b.entries || [] }
              }
              return { machine: machine, path: path, loading: false, error: b.error || 'errors.listDirectoryFailed', entries: [] }
            })
          },
          function (err) {
            setBrowse(function (prev) {
              if (!prev || prev.machine !== machine) return prev
              return { machine: machine, path: path, loading: false, error: err && err.message ? err.message : String(err), entries: [] }
            })
          },
        )
      }

      function navigate(name) {
        loadEntries(browse.machine, joinPosix(browse.path, name))
      }
      function goUp() {
        if (!browse || !browse.path) return
        var parent = parentPosix(browse.path)
        if (parent === browse.path) return
        loadEntries(browse.machine, parent)
      }
      function jumpTo() {
        if (!selected) return
        loadEntries(selected, pathInput)
      }

      function doLocal() {
        if (localPicking) return
        setLocalPicking(true)
        pickLocal().then(
          function (path) {
            if (path === null || path === undefined || path === '') onCancel()
            else onPicked(path)
          },
          function (err) {
            onError(humanizeError(err && err.message ? err.message : String(err)))
          },
        )
      }

      function doOpenRemote() {
        if (opening || !selected || !browse) return
        setOpening(true)
        getRemote().openRemoteWorkspace(selected, browse.path).then(
          function (res) {
            var b = unwrapRemote(res)
            if (b.ok && b.localDir) onPicked(b.localDir)
            else onError(humanizeError(b.error || 'errors.openRemoteWorkspaceFailed'))
          },
          function (err) { onError(humanizeError(err)) },
        )
      }

      if (!open) return null

      return React.createElement(
        'div',
        { style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 } },
        React.createElement(
          'div',
          { className: 'dsh-rw-btn', style: { background: modalBg, border: '1px solid ' + borderColor, borderRadius: 8, padding: isMobile ? 14 : 16, width: 560, maxWidth: '92vw', maxHeight: '82vh', overflow: 'auto', color: modalText } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', marginBottom: 12 } },
            React.createElement('span', { style: { fontWeight: 600, fontSize: 15 } }, t('picker.title')),
            React.createElement('span', { style: { flex: 1 } }),
            React.createElement('button', { type: 'button', onClick: onCancel, style: isMobile ? mobileBtnStyle : btnStyle }, t('cancel')),
          ),
          React.createElement('div', { style: { display: 'flex', gap: 8, marginBottom: 12 } },
            React.createElement('button', { type: 'button', onClick: function () { setMode('local') }, style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}, mode === 'local' ? { background: '#6e56cf', color: '#fff', border: '1px solid transparent' } : {}) }, t('picker.localFolder')),
            React.createElement('button', { type: 'button', onClick: function () { setMode('remote') }, style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}, mode === 'remote' ? { background: '#6e56cf', color: '#fff', border: '1px solid transparent' } : {}) }, t('picker.remoteDirectory')),
          ),
          mode === 'local'
            ? remoteAccess
              ? React.createElement(LocalDirectoryBrowse, { getRemote: getRemote, onPicked: onPicked, busy: busy, isMobile: isMobile })
              : React.createElement('div', {},
                  React.createElement('p', { style: { margin: '0 0 12px' } }, t('picker.localHelp')),
                  React.createElement('button', { type: 'button', onClick: doLocal, disabled: localPicking || busy, style: Object.assign({}, btnStyle, isMobile ? { width: '100%' } : {}, isMobile ? mobileBtnStyle : {}) }, localPicking ? t('picker.waiting') : t('picker.chooseLocalFolder')),
                )
            : React.createElement('div', {},
                React.createElement('div', { style: { marginBottom: 8 } }, t('picker.chooseHost')),
                machinesLoaded && machines.length === 0
                  ? React.createElement('div', { style: { color: dangerColor, margin: '0 0 8px' } }, t('picker.noHosts'))
                  : React.createElement('select', {
                      value: selected ? selected.id : '',
                      onChange: function (e) {
                        var id = e.target.value
                        var m = machines.find(function (x) { return x.id === id })
                        if (m) pickMachine(m)
                      },
                      style: Object.assign({}, isMobile ? mobileInputStyle : inputStyle, { marginBottom: 8 }),
                    },
                      React.createElement('option', { value: '' }, t('picker.chooseHostPlaceholder')),
                      machines.map(function (m) {
                        return React.createElement('option', { key: m.id, value: m.id }, (m.alias || m.host) + ' (' + m.host + (m.user ? '@' + m.user : '') + ')')
                      }),
                    ),
                selected
                  ? React.createElement('div', { style: { border: '1px solid ' + borderColor, borderRadius: 6, padding: 10 } },
                      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
                        React.createElement('input', {
                          type: 'text',
                          value: pathInput,
                          onChange: function (e) { setPathInput(e.target.value) },
                          onKeyDown: function (e) { if (e.key === 'Enter') jumpTo() },
                          placeholder: t('browser.pathPlaceholder'),
                          spellCheck: false,
                          style: Object.assign({}, monoStyle, isMobile
                            ? { flex: '1 1 100%', minWidth: 0, padding: '9px 8px', fontSize: 16, boxSizing: 'border-box' }
                            : { flex: 1, minWidth: 0, padding: '5px 8px', fontSize: 13, boxSizing: 'border-box' }),
                        }),
                        React.createElement('button', { type: 'button', onClick: jumpTo, disabled: !browse || browse.loading, style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}) }, t('browser.jump')),
                        React.createElement('button', { type: 'button', onClick: goUp, disabled: !browse || browse.loading || !browse.path || browse.path === '/', style: Object.assign({}, btnStyle, isMobile ? { flex: 1 } : {}, isMobile ? mobileBtnStyle : {}) }, t('browser.up')),
                      ),
                      browse && browse.loading
                        ? React.createElement('div', { style: labelStyle }, t('loading'))
                        : browse && browse.error
                          ? React.createElement('div', { style: { color: dangerColor, margin: 0 } }, humanizeError(browse.error))
                          : browse
                            ? React.createElement('div', { style: { maxHeight: 220, overflow: 'auto', border: '1px solid ' + borderColor, borderRadius: 6 } },
                                (browse.entries || []).slice().sort(function (a, b) {
                                  if (a.dir !== b.dir) return a.dir ? -1 : 1
                                  var an = a.name.toLowerCase()
                                  var bn = b.name.toLowerCase()
                                  return an < bn ? -1 : an > bn ? 1 : 0
                                }).map(function (e) {
                                  return React.createElement(EntryRow, { key: (e.dir ? 'd:' : 'f:') + e.name, entry: e, onOpen: navigate })
                                }),
                              )
                            : null,
                      React.createElement('div', { style: { marginTop: 10 } },
                        React.createElement('button', { type: 'button', onClick: doOpenRemote, disabled: opening || busy || (browse && browse.loading), style: Object.assign({}, btnPrim, isMobile ? { width: '100%' } : {}, isMobile ? btnPrimMob : {}) },
                          opening ? t('picker.opening') : t('browser.open')),
                      ),
                    )
                  : null,
              ),
        ),
      )
    }

    // =========================================================================
    // Shell tab: a real xterm terminal opened directly AT the current workspace
    // cwd — no local/remote chooser. The host resolves the cwd to a local PTY
    // or to a remote shell channel on the matching anchor machine.
    //
    // A shell session is KEPT ALIVE across session switches: the tab body
    // unmounts when its session leaves the screen but its occurrence signal is
    // NOT aborted, so the host session persists and the next mount re-attaches
    // to it (no reconnect, no "连接中").
    // =========================================================================
    var shellSessionCache = {}

    // Live per-tab terminal labels. The tab chip's text is captured when the tab
    // opens (the type's `title()`), which is before anything knows which shell
    // will actually run, so the title seat reads this store instead and flips to
    // `bash` / `zsh` / `PowerShell` / `cmd` once the session reports it. Keyed
    // exactly like `shellSessionCache` (session + tab id) so two sessions' shells
    // never collide.
    var shellTabLabels = {}
    var shellTabLabelListeners = new Set()

    function setShellTabLabel(key, shell) {
      if (typeof key !== 'string' || key === '' || typeof shell !== 'string' || shell === '') return
      if (shellTabLabels[key] === shell) return
      shellTabLabels[key] = shell
      shellTabLabelListeners.forEach(function (fn) { try { fn() } catch (e) { /* one render must not break the rest */ } })
    }

    function useShellTabLabel(key) {
      var pair = React.useState(function () { return shellTabLabels[key] })
      React.useEffect(function () {
        var read = function () { pair[1](shellTabLabels[key]) }
        shellTabLabelListeners.add(read)
        read()
        return function () { shellTabLabelListeners.delete(read) }
      }, [key])
      return pair[0]
    }

    function ShellBody(props) {
      var getRemote = props.getRemote
      var getCwd = props.getCwd
      var getSessionId = props.getSessionId
      var useTabInfo = props.useTabInfo
      return React.createElement(TerminalPane, { getRemote: getRemote, getCwd: getCwd, getSessionId: getSessionId, useTabInfo: useTabInfo })
    }

    function TerminalPane(props) {
      var getRemote = props.getRemote
      var getCwd = props.getCwd
      var getSessionId = props.getSessionId
      var useTabInfo = props.useTabInfo
      var info = useTabInfo ? useTabInfo() : null
      var tabSignal = info ? info.tab.signal : null
      var tabId = info && info.tab ? info.tab.id : 'shell'
      var containerRef = React.useRef(null)
      var termRef = React.useRef(null)
      var sessionRef = React.useRef(null)
      var kindRef = React.useRef(null)
      var timerRef = React.useRef(null)
      var statusState = React.useState('connecting')
      var status = statusState[0]
      var setStatus = statusState[1]
      var errState = React.useState(null)
      var err = errState[0]
      var setErr = errState[1]
      var labelState = React.useState(null)
      var label = labelState[0]
      var setLabel = labelState[1]

      React.useEffect(function () {
        var disposed = false
        var el = containerRef.current
        if (!el) return undefined

        var fg = resolveShellFg()

        var term = new Terminal({
          cursorBlink: true,
          fontSize: 13,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          scrollback: 2000,
          convertEol: false,
          allowTransparency: true,
          theme: { background: 'transparent', foreground: fg, cursor: fg, cursorAccent: 'transparent' },
        })
        var fitAddon = new FitAddon()
        term.loadAddon(fitAddon)
        termRef.current = term
        term.open(el)
        term.focus()

        // Follow theme switches (dark <-> light): the pane background is
        // transparent, so the foreground must re-resolve or light-mode text
        // turns white-on-white.
        var themeObserver = null
        if (typeof MutationObserver !== 'undefined' && document.body) {
          themeObserver = new MutationObserver(function () {
            if (disposed) return
            var next = resolveShellFg()
            try { term.options.theme = { background: 'transparent', foreground: next, cursor: next, cursorAccent: 'transparent' } } catch (e2) { /* noop */ }
          })
          themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
        }

        var ns = getRemote()
        if (!ns) {
          setStatus('error')
          setErr('errors.namespaceNotReady')
          term.writeln('\x1b[31m[shell] ' + humanizeError('errors.namespaceNotReady') + '\x1b[0m')
          return undefined
        }

        // Stable per-(session, tab) key derived from the session id + the dock
        // tab id. Both survive a page refresh (the session is resumed and the
        // layout restores the tab id), so a re-mount — or a re-load — re-attaches
        // to the same host session instead of reconnecting or leaking a new one.
        var key = (getSessionId ? getSessionId() : 's') + ':' + tabId

        var opened = false
        var ro = null
        var rafId = 0
        var resizePending = false

        function openWithFittedSize() {
          if (disposed || opened) return
          opened = true
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
          try { fitAddon.fit() } catch (e) { /* keep default rows/cols */ }
          var cached = shellSessionCache[key]
          if (cached && cached.id) {
            // Re-attaching to a kept-alive session: show connected at once,
            // and the full scrollback replays when the attach resolves below.
            kindRef.current = cached.kind || null
            setLabel(cached.label || null)
            setShellTabLabel(key, cached.shell)
            setStatus('open')
          }
          var opts = { rows: term.rows, cols: term.cols, key: key }
          // A seat with no current session yet has no cwd, and `undefined`
          // must never be the wire value: the gateway builds `args` from the
          // positional call and drops an undefined parameter, after which the
          // host rejects the call — `args fields do not match the descriptor:
          // missing "cwd"`. '' is this plugin's spelling of "no cwd"; the
          // host then opens the shell at the harness process cwd. The `cwd`
          // field is also declared `acceptsUndefined: true`, which keeps an
          // already-loaded older host half working.
          var wanted = getCwd ? getCwd() : undefined
          var cwd = typeof wanted === 'string' ? wanted : ''
          ns.openShellAt(cwd, opts).then(
            function (res) {
              if (disposed) return
              var b = unwrapRemote(res)
              if (!b.ok) {
                setStatus('error')
                setErr(b.error || 'errors.openFailed')
                term.writeln('\x1b[31m[shell] ' + humanizeError(b.error || 'errors.openFailed') + '\x1b[0m')
                return
              }
              // Attach replays the capped scrollback so the terminal is not blank.
              if (b.attached && b.history) term.write(b.history)
              sessionRef.current = b.id
              kindRef.current = b.kind || null
              setLabel(b.label || null)
              setShellTabLabel(key, b.shell)
              setStatus('open')
              shellSessionCache[key] = { id: b.id, kind: b.kind || null, label: b.label || null, shell: b.shell || null }
              timerRef.current = setTimeout(tick, 60)
            },
            function (e) {
              if (disposed) return
              setStatus('error')
              var message = e && e.message ? e.message : String(e)
              setErr(message)
              term.writeln('\x1b[31m[shell] ' + humanizeError(message) + '\x1b[0m')
            },
          )
        }

        function tick() {
          if (disposed) return
          var id = sessionRef.current
          if (!id) return
          ns.shellRead(id).then(
            function (r) {
              if (disposed) return
              var out = unwrapRemote(r)
              if (out.ok) {
                if (out.text) term.write(out.text)
                if (out.eof) { endSession(); return }
              } else if (/session not found/.test(out.error || '')) {
                endSession()
                return
              }
              timerRef.current = setTimeout(tick, 60)
            },
            function () {
              if (disposed) return
              timerRef.current = setTimeout(tick, 60)
            },
          )
        }

        function endSession() {
          if (disposed || sessionRef.current === null) return
          var id = sessionRef.current
          sessionRef.current = null
          if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
          term.writeln('\r\n\x1b[2m[shell] ' + t('terminal.sessionEnded') + '\x1b[0m')
          setStatus('ended')
          delete shellSessionCache[key]
          if (id) ns.shellClose(id)
        }

        function scheduleFit() {
          if (disposed || !opened || sessionRef.current === null) return
          if (resizePending) return
          resizePending = true
          requestAnimationFrame(function () {
            resizePending = false
            if (disposed || !opened || sessionRef.current === null) return
            var beforeR = term.rows
            var beforeC = term.cols
            try { fitAddon.fit() } catch (e) { /* noop */ }
            if (term.rows !== beforeR || term.cols !== beforeC) {
              var id = sessionRef.current
              if (kindRef.current === 'remote') ns.shellResize(id, term.rows, term.cols)
            }
          })
        }

        // Fit once when the flex chain gives real dimensions, then re-fit live
        // on resize. Remote sessions push the new rows/cols to the PTY via
        // setWindow; local sessions only re-fit the view (no seam resize — S0).
        if (typeof ResizeObserver !== 'undefined') {
          ro = new ResizeObserver(function (entries) {
            var r = entries[0] && entries[0].contentRect
            if (!r || r.height <= 0 || r.width <= 0) return
            if (opened) scheduleFit()
            else openWithFittedSize()
          })
          ro.observe(el)
        }
        var attempt = function () {
          if (disposed || opened) return
          if (el.clientHeight > 0 && el.clientWidth > 0) { openWithFittedSize(); return }
          rafId = requestAnimationFrame(attempt)
        }
        rafId = requestAnimationFrame(attempt)

        var dataDisposable = term.onData(function (data) {
          var id = sessionRef.current
          if (id && ns) ns.shellWrite(id, data)
        })

        return function () {
          disposed = true
          if (ro !== null) ro.disconnect()
          if (themeObserver !== null) themeObserver.disconnect()
          if (rafId) cancelAnimationFrame(rafId)
          if (timerRef.current) clearTimeout(timerRef.current)
          if (dataDisposable && dataDisposable.dispose) dataDisposable.dispose()
          var id = sessionRef.current
          // Close the host session only when the tab is genuinely removed
          // (occurrence signal aborted). A session switch unmounts the body
          // WITHOUT aborting, so the shell stays alive for the next re-attach.
          var removed = tabSignal ? tabSignal.aborted : true
          if (id && ns && removed) {
            delete shellSessionCache[key]
            delete shellTabLabels[key]
            ns.shellClose(id)
          }
          if (termRef.current) { try { termRef.current.dispose() } catch (e2) { /* noop */ } }
          termRef.current = null
          sessionRef.current = null
        }
      }, [])

      return React.createElement(
        'div',
        { className: 'dsh-rw-shell', style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' } },
        React.createElement('div', { style: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', borderBottom: '1px solid ' + borderColor, fontSize: 12, color: '#8b8f98' } },
          React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            status === 'open' ? t('terminal.status', { label: terminalDisplayLabel(label, kindRef.current), status: t('terminal.connected') }) : status === 'ended' ? t('terminal.status', { label: terminalDisplayLabel(label, kindRef.current), status: t('terminal.ended') }) : status === 'error' ? t('terminal.status', { label: terminalDisplayLabel(label, kindRef.current), status: t('terminal.error') }) : t('terminal.connecting')),
          React.createElement('button', {
            type: 'button',
            title: t('terminal.newRwTitle'),
            onClick: function () {
              try { if (info && info.tab && info.tab.actions) info.tab.actions.openTab(info.tab.kind, { revealIfOpened: false }) } catch (e2) { /* noop */ }
            },
            style: { padding: '2px 8px', fontSize: 11.5, cursor: 'pointer', background: 'rgba(127,127,127,0.12)', color: 'inherit', border: '1px solid rgba(127,127,127,0.3)', borderRadius: 4, whiteSpace: 'nowrap' },
          }, '＋ ' + t('terminal.new')),
        ),
        err !== null
          ? React.createElement('div', { style: { flex: '0 0 auto', padding: '6px 10px', color: '#e5484d', fontFamily: 'ui-monospace, monospace', fontSize: 12, whiteSpace: 'pre-wrap' } }, humanizeError(err))
          : null,
        React.createElement('div', { ref: containerRef, style: { flex: 1, minHeight: 0, width: '100%' } }),
      )
    }

    // Terminal glyph for the 开始 page entry box and the tab chip (drawn at 16px;
    // color rides currentColor). `className`/`style` pass through so each seat can
    // place it the way the harness's own chip glyphs do (see ShellTitle).
    function ShellIcon(props) {
      var size = props && props.size ? props.size : 16
      var attrs = {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        xmlns: 'http://www.w3.org/2000/svg',
      }
      if (props && props.className) attrs.className = props.className
      if (props && props.style) attrs.style = props.style
      return React.createElement('svg', attrs,
        React.createElement('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }),
        React.createElement('path', { d: 'M4.5 5.5 L7 8 L4.5 10.5' }),
        React.createElement('line', { x1: 8, y1: 10.5, x2: 11.5, y2: 10.5 }),
      )
    }

    // The type's chip title: the same terminal glyph before the label, mirroring
    // the files type's folder sheet. The tab strip's title row is a flex row with
    // a 5px gap that centres a leading glyph, so the glyph is one more child with
    // `flex:none` — no wrapper of our own. The label prefers the LIVE shell name
    // reported by the tab's own session (`shellTabLabels`, e.g. `bash`), which
    // arrives after the tab opened, and otherwise shows the type label in the
    // active locale (the layout record's captured title would go stale on a
    // language switch).
    function ShellTitle(props) {
      var useTabInfo = props && props.useTabInfo
      var getSessionId = props && props.getSessionId
      var info = null
      try { info = useTabInfo ? useTabInfo() : null } catch (e) { info = null }
      var tabId = info && info.tab ? info.tab.id : 'shell'
      var live = useShellTabLabel((getSessionId ? getSessionId() : 's') + ':' + tabId)
      var label = live || t('terminal.title')
      return React.createElement(
        React.Fragment,
        null,
        React.createElement(ShellIcon, { size: 16, style: { flex: 'none' } }),
        label,
      )
    }

    // =========================================================================
    // Environment row: the harness's Session panel names the working folder of
    // the current session. For a remote workspace that folder is the local
    // anchor (`~/.dsh/remote-workspaces/<host>-<user>/<remote-path>`), so this
    // shadows the built-in `project` row with one that asks the host what
    // remote origin the cwd stands for and shows `host · remote path`.
    // Local sessions keep the built-in name · parent rendering.
    // =========================================================================
    function isWindowsStylePath(value) {
      return /^[A-Za-z]:[/\\]/.test(value) || value.indexOf('\\\\') === 0
    }

    function abbreviateHomePath(p, home) {
      if (home === undefined || home === null || home === '') return p
      if (isWindowsStylePath(p) || isWindowsStylePath(home)) return p
      var root = String(home).replace(/\/+$/, '')
      if (root === '' || root === '/') return p
      if (String(p).replace(/\/+$/, '') === root) return '~'
      if (String(p).indexOf(root + '/') === 0) return '~' + String(p).slice(root.length)
      return p
    }

    function pathPartsOf(p) {
      var trimmed = String(p).replace(/[/\\]+$/, '')
      if (trimmed === '') return { directory: '', name: p }
      var cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1
      return { directory: trimmed.slice(0, cut), name: trimmed.slice(cut) }
    }

    function EnvFolderIcon() {
      return React.createElement('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', xmlns: 'http://www.w3.org/2000/svg',
      }, React.createElement('path', { d: 'M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.6.8l.9 1.2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' }))
    }

    function RemoteProjectRow(props) {
      var sessionId = props.sessionId
      var current = typeof props.useProjection === 'function' ? props.useProjection('workingDirectory') : undefined
      var createdIn = typeof props.useSessions === 'function'
        ? props.useSessions(function (snapshot) {
            var row = snapshot && snapshot.byId ? snapshot.byId[sessionId] : undefined
            return row ? row.cwd : undefined
          })
        : undefined
      var workspacePath = typeof props.useWorkspaces === 'function'
        ? props.useWorkspaces(function (snapshot) {
            var items = snapshot && snapshot.items ? snapshot.items : []
            for (var i = 0; i < items.length; i++) {
              var item = items[i]
              if (item && Array.isArray(item.sessionIds) && item.sessionIds.indexOf(sessionId) >= 0) return item.path
            }
            return undefined
          })
        : undefined
      var path = current !== undefined && current !== null ? current : (createdIn !== undefined ? createdIn : workspacePath)

      var infoState = React.useState(null)
      var info = infoState[0]
      var setInfo = infoState[1]
      React.useEffect(function () {
        var alive = true
        if (typeof path !== 'string' || path === '') { setInfo(null); return function () { alive = false } }
        var remote = typeof props.getRemote === 'function' ? props.getRemote() : undefined
        if (!remote || typeof remote.describeWorkspace !== 'function') { setInfo(null); return function () { alive = false } }
        remote.describeWorkspace(path).then(
          function (res) {
            if (!alive) return
            var body = unwrapRemote(res)
            setInfo({ path: path, remote: body && body.ok && body.remote ? body.remote : null })
          },
          function () { if (alive) setInfo({ path: path, remote: null }) },
        )
        return function () { alive = false }
      }, [path])

      if (typeof path !== 'string' || path === '') return null

      var remote = info && info.path === path ? info.remote : null
      var name
      var parent
      var tip
      if (remote) {
        name = remote.host || remote.alias || path
        parent = remote.remotePath || ''
        var authority = (remote.host || '') + (remote.port ? ':' + remote.port : '')
        tip = t('env.remoteWorkspace') + '\n' + (remote.alias ? remote.alias + ' · ' : '') + authority
          + (remote.user ? ' (' + remote.user + ')' : '') + (parent ? '\n' + parent : '')
      } else {
        var home = typeof props.getHome === 'function' ? props.getHome() : undefined
        var shown = abbreviateHomePath(path, home)
        var parts = pathPartsOf(shown)
        name = parts.name
        var isRoot = /^(?:[/\\]|[A-Za-z]:[/\\])$/.test(parts.directory)
        parent = isRoot ? parts.directory : parts.directory.replace(/[/\\]+$/, '')
        tip = t('env.workingDirectory') + '\n' + shown
      }

      var target = { kind: 'directory', value: { sessionId: sessionId, path: path } }
      var triggerProps = {}
      try {
        if (typeof props.useContextMenu === 'function') {
          var menu = props.useContextMenu()
          if (menu && typeof menu.getTriggerProps === 'function') triggerProps = menu.getTriggerProps(target)
        }
      } catch (e) { triggerProps = {} }

      var menuSlot = null
      try {
        if (typeof props.renderFactorySlot === 'function') {
          menuSlot = props.renderFactorySlot('contextMenu.button', { target: target, label: t('env.workingDirectoryActions') })
        }
      } catch (e) { menuSlot = null }

      return React.createElement(
        'div',
        Object.assign({}, triggerProps, { 'data-session-panel-row': '', 'data-session-panel-project': '' }),
        React.createElement('span', { 'data-row-part': 'body' },
          React.createElement('span', { 'data-row-part': 'icon', 'aria-hidden': 'true' }, React.createElement(EnvFolderIcon)),
          React.createElement('span', { 'data-row-part': 'content' },
            React.createElement('span', { className: 'dsh-rw-env-folder', tabIndex: 0, title: tip },
              React.createElement('span', { className: 'dsh-rw-env-name' }, name),
              parent !== '' ? React.createElement('span', { className: 'dsh-rw-env-parent' }, parent) : null,
            ),
          ),
        ),
        React.createElement('span', { 'data-row-part': 'menu' }, menuSlot),
      )
    }

    // Foreground for the xterm: the theme's primary label color, with a
    // dark/light fallback. `--dsw-alias-label-primary` is dark in light mode
    // and light in dark mode; resolving it through a real DOM probe follows the
    // active theme exactly, while the attribute fallback keeps the shell
    // readable if the probe ever fails (or the token is unavailable).
    function resolveShellFg() {
      var dark = false
      try { dark = document.body !== null && document.body.hasAttribute('data-ds-dark-theme') } catch (e) { /* default light */ }
      var fallback = dark ? '#e6edf3' : '#0f1115'
      try {
        if (typeof document !== 'undefined' && typeof getComputedStyle === 'function' && document.body) {
          var probe = document.createElement('div')
          probe.style.color = 'var(--dsw-alias-label-primary)'
          document.body.appendChild(probe)
          var resolved = getComputedStyle(probe).color
          document.body.removeChild(probe)
          if (resolved && resolved !== 'rgba(0, 0, 0, 0)' && resolved !== 'transparent') return resolved
        }
      } catch (e) { /* use fallback */ }
      return fallback
    }

    exports.inject = ['slots', 'remote', 'uiWorkspace', 'sidebarRightTabs', 'sessions', 'locale']

    exports.apply = function apply(ctx) {
      setTranslator(ctx.locale.bind(LOCALE_NS))
      ctx.effect(function () { return ctx.locale.register(LOCALE_NS, LOCALES) }, 'dsh-remote-workspaces: dictionaries')
      // Inject a small set of theme-aware control styles (hover / focus /
      // disabled). Backgrounds are deliberately left to the theme so buttons
      // adapt to dark and light instead of forcing a hard-coded box.
      if (typeof document !== 'undefined' && document.head && !document.getElementById('dsh-rw-controls')) {
        var styleEl = document.createElement('style')
        styleEl.id = 'dsh-rw-controls'
        styleEl.textContent = [
          '.dsh-rw-btn button:disabled{opacity:.5;cursor:not-allowed}',
          '.dsh-rw-btn button:focus-visible{outline:2px solid #6e56cf;outline-offset:2px}',
          '.dsh-rw-btn input:focus,.dsh-rw-btn select:focus{box-shadow:0 0 0 1px #6e56cf}',
          // The host chooser sits inside the always-dark modal (modalBg #1f1f21,
          // text #e8e8e8), but a native <select> renders its option popup on the
          // OS theme. Without dark color-scheme the light inherited text lands on
          // a light popup and the host list is unreadable. Force the popup dark,
          // and give the options an explicit light-on-dark fallback.
          '.dsh-rw-btn select{color-scheme:dark}',
          '.dsh-rw-btn select option{color:#e8e8e8;background:#1f1f21}',
          '.dsh-rw-btn select option:checked{background:#6e56cf;color:#fff}',
          // The Environment row we register in place of the harness's folder
          // row uses the harness's own row/part data attributes for layout and
          // only needs the name · parent text style the built-in row gets from
          // its CSS module.
          '.dsh-rw-env-folder{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;height:1lh;overflow:hidden;white-space:nowrap}',
          '.dsh-rw-env-folder:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
          '.dsh-rw-env-name{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis}',
          '.dsh-rw-env-parent{flex:1 1 0;min-width:5em;overflow:hidden;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis}',
          '.dsh-rw-env-parent::before{padding:0 4px;content:"\\00b7" / ""}',
        ].join('\n')
        document.head.appendChild(styleEl)
      }

      // Inject xterm's stylesheet (inlined as text by the esbuild build).
      if (typeof document !== 'undefined' && document.head && xtermCss && !document.getElementById('dsh-rw-xterm')) {
        var xtermStyle = document.createElement('style')
        xtermStyle.id = 'dsh-rw-xterm'
        xtermStyle.textContent = xtermCss
          + '\n.dsh-rw-shell .xterm{height:100%}'
          + '\n.dsh-rw-shell .xterm-viewport{background-color:transparent!important}'
          + '\n.dsh-rw-shell .xterm-screen{background-color:transparent!important}'
        document.head.appendChild(xtermStyle)
      }

      var mount = ctx.remote.$mount({ package: PACKAGE, descriptors: INVOCATIONS })
      var getRemote = function () { return ctx.get('remote.' + NAMESPACE) }
      /**
       * The CURRENT main-view session id.
       *
       * DSH 0.1.7 removed `current` from the session-list snapshot
       * (`SessionListState` is now `{ ids, byId, phase, projectionsBySession }`;
       * core commit 6830e1460d), so `snap.current` silently became `undefined`
       * here and every seat lost its session: `getCwd()` returned nothing and
       * `openShellAt('')` opened a LOCAL shell at the harness process cwd
       * instead of one on the remote host. The selection now lives on
       * `ctx.uiSession`, whose adapter publishes the main-view binding
       * (`ui-session` client, `publishMain`); fall back to the same retention
       * marker that service uses (`retainedBy.mainView`) for a composition
       * without it.
       */
      var currentSessionId = function () {
        try {
          var ui = typeof ctx.get === 'function' ? ctx.get('uiSession') : undefined
          var source = ui && ui.adapter ? ui.adapter.current : undefined
          var binding = source && typeof source.getSnapshot === 'function' ? source.getSnapshot() : undefined
          var key = binding && binding.key
          if (typeof key === 'string' && key !== '') return key
        } catch (e) { /* fall through to the retention scan */ }
        try {
          var sessions = ctx.sessions
          if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return undefined
          var snap = sessions.list.getSnapshot()
          if (!snap || !Array.isArray(snap.ids) || !snap.byId) return undefined
          for (var i = 0; i < snap.ids.length; i++) {
            var row = snap.byId[snap.ids[i]]
            if (row && row.retainedBy && row.retainedBy.mainView > 0) return String(snap.ids[i])
          }
          return undefined
        } catch (e) { return undefined }
      }
      var getCwd = function () {
        try {
          var id = currentSessionId()
          if (id === undefined) return undefined
          var sessions = ctx.sessions
          if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return undefined
          var snap = sessions.list.getSnapshot()
          var row = snap && snap.byId ? snap.byId[id] : undefined
          return row ? row.cwd : undefined
        } catch (e) { return undefined }
      }
      var getSessionId = function () {
        try {
          var id = currentSessionId()
          return id === undefined ? undefined : String(id)
        } catch (e) { return undefined }
      }

      // Settings section: machines + open remote workspaces (grouped by host).
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          { name: 'settings.section', id: 'dsh-remote-workspaces', order: 100, label: function () { return t('settings.title') }, locale: LOCALE_NS },
          function () {
            return React.createElement(SshWorkspaceSection, {
              mount: mount,
              getRemote: getRemote,
            })
          },
        )
      })

      // Session panel Environment row: shadow the built-in folder row (id
      // 'project', default priority 0) so a remote workspace shows its host and
      // remote path instead of the local anchor directory.
      ctx.slots.inject('conversation.session.panel.environment.row', function () {
        return ctx.slots.register(
          {
            name: 'conversation.session.panel.environment.row',
            locale: LOCALE_NS,
            id: 'project',
            order: 0,
            priority: -1,
            inject: function () {
              return {
                getRemote: getRemote,
                getHome: function () {
                  try { return ctx.remote && ctx.remote.$host ? ctx.remote.$host.home : undefined } catch (e) { return undefined }
                },
              }
            },
          },
          RemoteProjectRow,
        )
      })

      // RW终端 tab type + body (real xterm terminal; S0 = local shell only).
      // `multiple` is what makes "＋ 新建" open a SECOND terminal: without it the
      // harness records a page type at one fixed address per pane and every open
      // just reveals the tab already there.
      var SHELL_KIND = 'shell'
      var SHELL_ID = 'dsh-remote-workspaces/shell'
      ctx.effect(function () {
        return ctx.sidebarRightTabs.register({
          id: SHELL_ID,
          kind: SHELL_KIND,
          multiple: true,
          priority: 'extension',
          title: function () { return t('terminal.title') },
          guide: [{
            id: SHELL_KIND,
            order: 20,
            title: function () { return t('terminal.title') },
            description: function () { return t('terminal.guide') },
            icon: ShellIcon,
          }],
        })
      })
      ctx.slots.inject('sidebar.right.pane.tab', function () {
        return ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: SHELL_ID, locale: LOCALE_NS, inject: function () { return { getRemote: getRemote, getCwd: getCwd, getSessionId: getSessionId } } },
          ShellBody,
        )
      })
      // The chip seat, keyed by the same id as the body (that id — not the kind —
      // is what the seat dispatches on). It injects `getSessionId` because the
      // live shell label is keyed by (session, tab), exactly like the body's
      // shell-session key.
      ctx.slots.inject('sidebar.right.pane.tab.title', function () {
        return ctx.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: SHELL_ID, locale: LOCALE_NS, inject: function () { return { getSessionId: getSessionId } } },
          ShellTitle,
        )
      })

      // Composed workspace-add picker (shadows the native chooser at a lower priority).
      var flowInjected = function () {
        return {
          getRemote: getRemote,
          pickLocal: function () { return ctx.uiWorkspace.pickDirectory() },
        }
      }
      ctx.slots.inject('conversation.hero.workspace.directoryFlow', function () {
        return ctx.slots.inject('sidebar.workspaces.directoryFlow', function* () {
          yield ctx.slots.register(
            { name: 'conversation.hero.workspace.directoryFlow', locale: LOCALE_NS, inject: flowInjected, priority: -1 },
            RemoteDirectoryFlow,
          )
          yield ctx.slots.register(
            { name: 'sidebar.workspaces.directoryFlow', locale: LOCALE_NS, inject: flowInjected, priority: -1 },
            RemoteDirectoryFlow,
          )
        })
      })
    }
