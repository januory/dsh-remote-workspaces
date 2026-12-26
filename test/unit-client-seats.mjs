/**
 * Offline test for the client half's right-Sidebar SEATS: the Shell tab type
 * must register its body AND its chip title under the same type `id`.
 *
 * Why this is worth a test: a tab chip's leading glyph comes from the keyed
 * `sidebar.right.pane.tab.title` seat, not from the type definition — the
 * definition's `guide[].icon` only draws the 开始-page entry box. Registering
 * the body alone therefore leaves the chip with the bare label, silently: the
 * pane renders, nothing throws, and only a human looking at the strip notices.
 * (Same wiring as the harness's own files type: `FilesBody` + `FilesTitle`.)
 *
 * The client source is bundled with esbuild the way `scripts/build-client.mjs`
 * does, except that `@xterm/xterm` and its fit addon are aliased to stubs: this
 * test asserts the SLOT REGISTRATIONS, and a terminal emulator has no part in
 * them. What it cannot see is pixels — that the glyph is the right size and
 * spacing on the strip is verified in the browser, by eye.
 */
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const { LOCALES, LOCALE_IDS } = await import('../src/client-locales.js')
const results = []
function check(label, cond, detail = '') {
  results.push({ label, ok: !!cond })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  [' + detail + ']' : ''}`)
}

// --- bundle the client half with the terminal stubbed out -------------------
const scratch = mkdtempSync(join(tmpdir(), 'dsh-rw-client-'))
const outfile = join(scratch, 'client.cjs')
const XTERM_STUB = [
  'export class Terminal {',
  '  constructor() { this.cols = 80; this.rows = 24 }',
  '  onData() {} onResize() {} open() {} write() {} writeln() {} dispose() {} focus() {} loadAddon() {}',
  '}',
  'export class FitAddon { fit() {} }',
].join('\n')

await build({
  entryPoints: [join(root, 'src', 'client.js')],
  outfile,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react'],
  loader: { '.css': 'text' },
  logLevel: 'silent',
  plugins: [{
    name: 'stub-xterm',
    setup(build) {
      // The stylesheet is NOT stubbed: the `.css` text loader must keep handling
      // it, exactly as the real build does.
      build.onResolve({ filter: /^@xterm\// }, (args) => (
        /\.css$/.test(args.path) ? undefined : { path: args.path, namespace: 'xterm-stub' }
      ))
      build.onLoad({ filter: /.*/, namespace: 'xterm-stub' }, () => ({ contents: XTERM_STUB, loader: 'js' }))
    },
  }],
  banner: { js: 'window.__ModuleLoader__.load({ id: "test", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
  footer: { js: 'return module.exports; } });' },
})

// --- load it the way the browser does, with a fake React --------------------
const React = {
  Fragment: Symbol('react.fragment'),
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  // Minimal hooks: ShellTitle subscribes to the live shell-label store through
  // useState/useEffect. The store is empty in this offline test, so the chip
  // falls back to the type label in the active locale — asserted below.
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
}
let loaded = null
const windowStub = { __ModuleLoader__: { load: (def) => { loaded = def } } }
const requireStub = (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected platform module: ${name}`)
}
// eslint-disable-next-line no-new-func
new Function('window', 'require', (await import('node:fs')).readFileSync(outfile, 'utf8'))(windowStub, requireStub)
check('the bundle registers itself through window.__ModuleLoader__', loaded !== null && loaded.id === 'test')
const plugin = loaded.factory(requireStub)
check('the client half exposes an apply()', typeof plugin.apply === 'function')
check('the client half still injects the sidebar seats', Array.isArray(plugin.inject) && plugin.inject.includes('sidebarRightTabs'), JSON.stringify(plugin.inject))
check('the client half injects the locale runtime', Array.isArray(plugin.inject) && plugin.inject.includes('locale'), JSON.stringify(plugin.inject))

// --- run apply() against a recording context --------------------------------
const registrations = []
const tabTypes = []
const disposed = []
// DSH 0.1.7 removed `current` from the session-list snapshot; the selection now
// lives on `ctx.uiSession`. Both sources are mutable so the fallback and the
// no-session case can be exercised below.
let uiSession = { adapter: { current: { getSnapshot: () => ({ key: 'sess-9' }) } } }
let sessionSnapshot = { ids: ['sess-9'], byId: { 'sess-9': { id: 'sess-9', cwd: '/remote/workspace' } } }
// The locale runtime contract the plugin consumes: `bind(ns)` returns a stable
// translator that resolves against whatever language is active RIGHT NOW.
let activeLocale = 'zh'
const localeRegistrations = []
function interpolate(template, params) {
  return String(template).replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => (
    params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  ))
}
const locale = {
  register: (ns, dictionaries) => {
    localeRegistrations.push({ ns, dictionaries })
    return () => {}
  },
  bind: (ns) => (key, params) => {
    const dict = LOCALES[activeLocale] ?? LOCALES.en
    return interpolate(Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key, params)
  },
}
const ctx = {
  effect: (fn) => { const d = fn(); disposed.push(d); return () => { if (typeof d === 'function') d() } },
  get: (name) => (name === 'uiSession' ? uiSession : undefined),
  locale: locale,
  remote: { $mount: () => ({}) },
  sessions: { list: { getSnapshot: () => sessionSnapshot } },
  sidebarRightTabs: { register: (spec) => { tabTypes.push(spec); return () => {} } },
  slots: {
    inject: (_name, fn) => {
      const result = fn()
      if (result && typeof result !== 'string' && typeof result[Symbol.iterator] === 'function') {
        for (const _ of result) { /* materialize generator registrations */ }
      }
      return () => {}
    },
    register: (spec, component) => { registrations.push({ spec, component }); return () => {} },
  },
}
plugin.apply(ctx)

const localeRegistration = localeRegistrations.find((entry) => entry.ns === 'remote-workspaces')
check('apply registers its dictionaries under the plugin locale namespace',
  localeRegistration !== undefined && LOCALE_IDS.every((id) => localeRegistration.dictionaries[id] !== undefined),
  JSON.stringify(localeRegistrations.map((entry) => entry.ns)))
const settingsSeat = registrations.find((r) => r.spec.name === 'settings.section')
check('every registered slot declares the plugin locale namespace (live rerender on language change)',
  settingsSeat !== undefined && registrations.every((r) => r.spec.locale === 'remote-workspaces')
  && tabTypes.every((t) => typeof t.title === 'function' && typeof t.guide[0].title === 'function' && typeof t.guide[0].description === 'function'),
  JSON.stringify(registrations.map((r) => `${r.spec.name}:${r.spec.locale}`)))

const SHELL_ID = 'dsh-remote-workspaces/shell'
const shellType = tabTypes.find((t) => t.id === SHELL_ID)
check('the Shell tab type registers under its id', shellType !== undefined, JSON.stringify(tabTypes.map((t) => t.id)))
check('the sidebar tab label is RW终端', shellType !== undefined && shellType.title() === 'RW终端', shellType && shellType.title())
const localeSwitchProblems = []
for (const id of LOCALE_IDS) {
  activeLocale = id
  const expected = LOCALES[id]
  if (shellType.title() !== expected['terminal.title']) localeSwitchProblems.push(`${id}:tab=${shellType.title()}`)
  if (shellType.guide[0].title() !== expected['terminal.title']) localeSwitchProblems.push(`${id}:guideTitle=${shellType.guide[0].title()}`)
  if (shellType.guide[0].description() !== expected['terminal.guide']) localeSwitchProblems.push(`${id}:guideDescription=${shellType.guide[0].description()}`)
  if (settingsSeat.spec.label() !== expected['settings.title']) localeSwitchProblems.push(`${id}:settings=${settingsSeat.spec.label()}`)
}
activeLocale = 'zh'
check('tab and settings labels follow live locale switches for all eight locales',
  localeSwitchProblems.length === 0, localeSwitchProblems.join(' | '))
check('the Shell tab type creates independent content per open (＋ 新建 works)',
  shellType !== undefined && shellType.multiple === true, shellType && String(shellType.multiple))
check('the guide entry carries an id (the registry requires one per provider)',
  shellType !== undefined && typeof shellType.guide[0].id === 'string' && shellType.guide[0].id !== '',
  JSON.stringify(shellType === undefined ? null : shellType.guide[0].id))
check('the 开始-page guide entry is RW终端 + the unchanged description',
  shellType !== undefined && shellType.guide[0].title() === 'RW终端'
  && shellType.guide[0].description() === '打开当前工作区的交互终端',
  JSON.stringify(shellType === undefined ? null : { title: shellType.guide[0].title(), description: shellType.guide[0].description() }))
const shellBody = registrations.find((r) => r.spec.name === 'sidebar.right.pane.tab' && r.spec.key === SHELL_ID)
const shellTitle = registrations.find((r) => r.spec.name === 'sidebar.right.pane.tab.title' && r.spec.key === SHELL_ID)
check('the Shell body registers into sidebar.right.pane.tab', shellBody !== undefined, registrations.map((r) => `${r.spec.name}:${r.spec.key}`).join(' | '))
check('the Shell chip title registers into sidebar.right.pane.tab.title', shellTitle !== undefined, JSON.stringify(shellTitle === undefined ? null : shellTitle.spec))
check('both seats use the SAME type id (the seat dispatches on it, not on the kind)', shellBody !== undefined && shellTitle !== undefined)
check('the chip title seat injects getSessionId (keys the live shell label)',
  typeof shellTitle.spec.inject === 'function' && typeof shellTitle.spec.inject().getSessionId === 'function')

// --- the current session actually resolves (0.1.7 removed snapshot.current) --
// Regression: `sessions.list.getSnapshot().current` no longer exists, so the
// seats silently saw no session, sent `cwd: ''`, and the host opened a LOCAL
// shell instead of one on the remote workspace.
const titleInject = shellTitle.spec.inject()
const bodyInject = shellBody.spec.inject()
check('the seat reads the current session from ctx.uiSession',
  titleInject.getSessionId() === 'sess-9', String(titleInject.getSessionId()))
check('the shell body sends that session\'s cwd to openShellAt',
  bodyInject.getCwd() === '/remote/workspace', String(bodyInject.getCwd()))
check('the body and title agree on the session key', titleInject.getSessionId() === bodyInject.getSessionId())
// A composition without uiSession falls back to the same retention marker the
// core's own publishMain uses (`retainedBy.mainView`).
uiSession = undefined
sessionSnapshot = {
  ids: ['sess-1', 'sess-2'],
  byId: {
    'sess-1': { id: 'sess-1', cwd: '/other', retainedBy: { mainView: 0 } },
    'sess-2': { id: 'sess-2', cwd: '/main', retainedBy: { mainView: 1 } },
  },
}
check('without uiSession the main-view retention marker still resolves the session',
  titleInject.getSessionId() === 'sess-2' && bodyInject.getCwd() === '/main',
  JSON.stringify({ id: titleInject.getSessionId(), cwd: bodyInject.getCwd() }))
// No session at all: undefined, which the body spells as '' for the gateway.
sessionSnapshot = { ids: [], byId: {} }
check('with no session selected the seats report nothing (cwd falls back to \'\')',
  titleInject.getSessionId() === undefined && bodyInject.getCwd() === undefined,
  JSON.stringify({ id: titleInject.getSessionId(), cwd: bodyInject.getCwd() }))

// --- the title really draws a glyph before the live label -------------------
// One element→component pass, the way React resolves a function component
// before painting it (the fake React returns hook values without re-rendering,
// so one pass is enough). Without this the fake `createElement` would hand back
// the component itself instead of the `<svg>` it returns.
const render = (node) => (node && typeof node.type === 'function' ? node.type(node.props) : node)
// The tab title 'RW终端' is deliberately a stale captured value: the chip
// must show the type label in the language that is active now.
activeLocale = 'ja'
const title = shellTitle.component({ useTabInfo: () => ({ tab: { title: 'RW终端', id: 'tab-1' } }), getSessionId: () => 'sess-1' })
check('the chip title renders the terminal glyph and the tab label', title.type === React.Fragment && title.children.length === 2, JSON.stringify(title.children.map((c) => (typeof c === 'string' ? c : typeof c.type))))
const glyph = render(title.children[0])
check('the glyph is an inline svg', glyph.type === 'svg' && glyph.props.width === 16 && glyph.props.height === 16, JSON.stringify({ type: glyph.type, width: glyph.props.width }))
check('the glyph draws on currentColor at the strip\'s ink', glyph.props.stroke === 'currentColor' && glyph.props.fill === 'none', JSON.stringify({ stroke: glyph.props.stroke, fill: glyph.props.fill }))
check('the glyph is a fixed-width flex child (the strip spaces it)', glyph.props.style && glyph.props.style.flex === 'none', JSON.stringify(glyph.props.style))
check('the label follows the active locale instead of the captured tab title',
  title.children[1] === LOCALES.ja['terminal.title'], JSON.stringify(title.children[1]))
const fallback = shellTitle.component({ useTabInfo: () => ({ tab: {} }), getSessionId: () => 'sess-1' })
check('a tab record without a title still shows the active locale type label',
  fallback.children[1] === LOCALES.ja['terminal.title'], JSON.stringify(fallback.children[1]))
activeLocale = 'zh'

// --- the Environment row shows a remote workspace as host · remote path ----
const envRow = registrations.find((r) => r.spec.name === 'conversation.session.panel.environment.row')
check('the Environment folder row is shadowed (same id, lower priority)',
  envRow !== undefined && envRow.spec.id === 'project' && envRow.spec.priority < 0, JSON.stringify(envRow && envRow.spec))
const envInject = envRow === undefined ? {} : envRow.spec.inject()
check('the Environment row injects getRemote and getHome',
  typeof envInject.getRemote === 'function' && typeof envInject.getHome === 'function')
const nodesOf = (node, out = []) => {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const n of node) nodesOf(n, out); return out }
  if (typeof node === 'object') {
    out.push(node)
    if (node.children) nodesOf(node.children, out)
  }
  return out
}
const anchorCwd = '/Users/january/.dsh/remote-workspaces/192.168.151.58-admini/E--AI'
const envProps = {
  sessionId: 'sess-9',
  useProjection: () => anchorCwd,
  useSessions: () => undefined,
  useWorkspaces: () => undefined,
  useContextMenu: () => ({ getTriggerProps: () => ({}) }),
  renderFactorySlot: () => null,
  getRemote: () => undefined,
  getHome: () => '/Users/january',
}
const savedUseState = React.useState
React.useState = () => [{ path: anchorCwd, remote: { host: '192.168.151.58', user: 'admini', port: null, remotePath: '/E:/AI', alias: 'xinyu' } }, () => {}]
const remoteTree = envRow.component(envProps)
React.useState = savedUseState
const findClass = (tree, className) => nodesOf(tree).find((n) => n.props && n.props.className === className)
const envName = findClass(remoteTree, 'dsh-rw-env-name')
const envParent = findClass(remoteTree, 'dsh-rw-env-parent')
check('a remote workspace shows the host and the remote path',
  envName !== undefined && envName.children[0] === '192.168.151.58'
  && envParent !== undefined && envParent.children[0] === '/E:/AI',
  JSON.stringify({ name: envName && envName.children[0], parent: envParent && envParent.children[0] }))
const folder = findClass(remoteTree, 'dsh-rw-env-folder')
check('the row tooltip names the remote origin',
  folder !== undefined && typeof folder.props.title === 'string' && folder.props.title.includes('/E:/AI'))
const localTree = envRow.component(envProps)
const localName = findClass(localTree, 'dsh-rw-env-name')
const localParent = findClass(localTree, 'dsh-rw-env-parent')
check('a local folder keeps the name · abbreviated path rendering',
  localName !== undefined && localName.children[0] === 'E--AI'
  && localParent !== undefined && localParent.children[0] === '~/.dsh/remote-workspaces/192.168.151.58-admini',
  JSON.stringify({ name: localName && localName.children[0], parent: localParent && localParent.children[0] }))

rmSync(scratch, { recursive: true, force: true })

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
