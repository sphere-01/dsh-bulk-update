/**
 * Offline harness for the Bulk update tab: loads client.js the way DSH's module
 * loader does, then drives the controller against a mock `pluginManager`
 * Remote. The context it builds refuses a service the plugin did not declare,
 * with the same message the running Harness printed, so a missing `inject`
 * entry fails here instead of in the page.
 *
 *   node test/harness.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'client.js'), 'utf8')

/** A React stand-in carrying only what the module touches. */
const React = {
  createElement: () => null,
  useState: () => [undefined, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: true }),
  useSyncExternalStore: (_subscribe, get) => get(),
}

/** Collect the module the loader was asked to register, and stand in for browser storage. */
let mod
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { mod = entry } },
  localStorage: {
    store: new Map(),
    getItem(key) { return this.store.has(key) ? this.store.get(key) : null },
    setItem(key, value) { this.store.set(key, String(value)) },
  },
}

/** The browser module table: `require('react')` resolves, anything else is absent. */
const require = (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
}

new Function('window', source)(globalThis.window)
assert.equal(mod.id, 'dsh-bulk-update', 'the module registers under the package name')
const plugin = mod.factory(require)

// ---------------------------------------------------------------------------
// A Cordis-like context. Reading a service it did not declare throws the very
// message the running Harness printed.
// ---------------------------------------------------------------------------

function makeContext(services, declared) {
  const provided = new Set(declared)
  const proxy = new Proxy({}, {
    get(_target, key) {
      if (key === 'effect') return (callback) => { const off = callback(); return () => { off?.() } }
      if (key === 'inject') {
        return (names, callback) => { callback(makeContext(services, [...provided, ...names])) }
      }
      if (key === 'slots') {
        const slots = services.slots
        return slots === undefined ? undefined : { ...slots, inject: slots.inject, register: slots.register }
      }
      if (typeof key !== 'string') return undefined
      if (!provided.has(key)) throw new Error(`cannot get property '${key}' without inject`)
      return services[key]
    },
  })
  return proxy
}

const calls = []
// DSH 0.3.0 requires one argument object; passing none is rejected by the
// client API before the request leaves. Record what the tab actually passes.
let listBundlesArgs = null
const remote = {
  pluginManager: {
    listBundles: async (...args) => {
      calls.push('listBundles')
      listBundlesArgs = args
      return {
        ok: true,
        value: [
          { name: 'third-party-old', installed: true, official: false, availability: 'profile', enabled: true, version: '1.0.0', update: 'registry', removable: true, rows: [], overrides: [], meta: { icon: 'data:image/svg+xml;base64,PHN2Zy8+' } },
          { name: 'third-party-current', installed: true, official: false, availability: 'profile', enabled: true, version: '2.5.0', update: 'registry', removable: true, rows: [], overrides: [] },
          { name: 'third-party-git', installed: true, official: false, availability: 'profile', enabled: true, version: '0.3.0', update: 'git', removable: true, rows: [], overrides: [] },
          // Neither may be listed: a plugin DSH ships, and one whose files went missing.
          { name: '@deepseek-ai/dsh-official', installed: true, official: true, availability: 'profile', enabled: true, version: '1.0.0', removable: false, rows: [], overrides: [] },
          { name: 'third-party-broken', installed: true, official: false, availability: 'missing', enabled: true, removable: true, rows: [], overrides: [] },
        ],
      }
    },
    listVersions: async (name) => {
      calls.push(`listVersions:${name}`)
      if (name === 'third-party-current') {
        return { ok: true, value: { status: 'listed', installed: '2.5.0', registry: null, attempts: [], versions: [], omitted: 0 } }
      }
      return {
        ok: true,
        value: {
          status: 'listed',
          installed: '1.0.0',
          registry: 'https://registry.npmjs.org/',
          attempts: [],
          versions: [
            // A prerelease and a version this DSH refuses come first: neither may be picked.
            { version: '3.0.0-rc.1', tags: [], prerelease: true, bundle: true },
            { version: '2.9.0', tags: [], prerelease: false, bundle: true, incompatible: { name, version: '2.9.0', runtimeVersion: '0.2.2-rc.5', requirements: {} } },
            { version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true },
          ],
          omitted: 0,
        },
      }
    },
    updateBundle: async (name, version, options) => {
      calls.push(`updateBundle:${name}@${version}:${options.registry ?? 'none'}`)
      if (name === 'third-party-old') {
        return { ok: true, value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'applied', stage: 'install', target: name } } }
      }
      return { ok: true, value: { from: '0.0.0', to: version, step: 'install', result: { changed: false, application: 'failed', stage: 'install', target: name, error: { code: 'operation-error', diagnostic: 'boom' } } } }
    },
  },
}

/** Locale and slots stand-ins; `register` keeps the inject face the page would receive. */
function services() {
  let face
  return {
    get face() { return face },
    locale: { register: () => () => {}, bind: () => (key) => (typeof key === 'string' ? key : key.en), resolveText: (t) => (typeof t === 'string' ? t : t.en) },
    remote,
    slots: {
      inject: (_owner, callback) => { callback() },
      register: (options) => { if (typeof options.inject === 'function') face = options.inject(); return () => {} },
    },
  }
}

const ctxServices = services()
const ctx = makeContext(ctxServices, plugin.inject)

// The gate itself: a context that lacks `remote` must refuse it, which is the
// failure the page showed before the fix.
assert.throws(
  () => makeContext({ ...ctxServices, remote: undefined }, ['slots', 'locale']).remote,
  /cannot get property 'remote' without inject/,
  'the stand-in reproduces the Harness refusal',
)
assert.ok(plugin.inject.includes('remote'), 'the top-level inject declares remote')

plugin.apply(ctx)
assert.ok(ctxServices.face !== undefined, 'the tab registered through plugins.tab and exposed its inject face')
const face = ctxServices.face
assert.equal(typeof face.actions.load, 'function')

// --- listing -------------------------------------------------------------
await face.actions.load()
assert.equal(
  listBundlesArgs === null ? 0 : listBundlesArgs.length,
  1,
  'listBundles is called with its options argument (DSH 0.3.0 rejects zero arguments)',
)
assert.equal(typeof listBundlesArgs[0], 'object', 'the options argument is an object')
let state = face.store.getSnapshot()
assert.equal(state.status, 'ready')
assert.deepEqual(
  state.rows.map((row) => row.name),
  ['third-party-current', 'third-party-git', 'third-party-old'],
  'only third-party profile plugins with an update kind are listed, sorted by name',
)
assert.deepEqual(
  state.selected,
  ['third-party-current', 'third-party-old'],
  'with no saved choice every auto-updatable plugin starts ticked; the Git one is left out',
)

// --- artwork -------------------------------------------------------------
// A row carries the icon the Host published, and a plugin without one carries
// nothing: the row then draws the placeholder rather than an empty frame.
assert.equal(
  state.rows.find((row) => row.name === 'third-party-old').icon,
  'data:image/svg+xml;base64,PHN2Zy8+',
  'the manifest icon reaches the row as the data URL the Host published',
)
assert.equal(
  state.rows.find((row) => row.name === 'third-party-current').icon,
  undefined,
  'a plugin with no icon carries none, so the row falls back to the placeholder',
)

// The fallback label must be two letters and must not collide across the
// iconless plugins this profile actually has: one initial made `cost-meter` and
// `computer-use-win` both read `C`, which is what the row would then show.
const labels = Object.fromEntries(
  ['builtin-browser', 'computer-use-win', 'cost-meter', 'prompt', 'see-on-phone', 'synapse', 'bulk-update']
    .map((name) => [`dsh-${name}`, plugin.labelOf(`dsh-${name}`)]),
)
assert.deepEqual(
  labels,
  {
    'dsh-builtin-browser': 'BB',
    'dsh-computer-use-win': 'CU',
    'dsh-cost-meter': 'CM',
    'dsh-prompt': 'PR',
    'dsh-see-on-phone': 'SO',
    'dsh-synapse': 'SY',
    'dsh-bulk-update': 'BU',
  },
  'each iconless plugin reads as its own two-letter label',
)
assert.equal(
  new Set(Object.values(labels)).size,
  Object.keys(labels).length,
  'no two iconless plugins share a label',
)
assert.equal(plugin.labelOf('@michengai/dsh-skills-manager'), 'SM', 'a scoped name drops the scope and the dsh- prefix')

// --- checking ------------------------------------------------------------
calls.length = 0
await face.actions.checkBatch(['third-party-old', 'third-party-current'])
state = face.store.getSnapshot()
assert.equal(
  state.checks['third-party-old'].phase, 'done',
  'every named package is checked',
)
assert.equal(
  state.checks['third-party-current'].phase, 'done',
  'the second package is checked too',
)
assert.deepEqual(
  [...calls].sort(),
  ['listVersions:third-party-current', 'listVersions:third-party-old'],
  'each package is asked exactly once',
)

// --- the worker count, on every queue length -----------------------------
// `Math.min(Math.max(1, limit), queue.length)` decides how many workers start.
// The claim to settle: does any length, including an empty one, either lose a
// package or start a worker that runs nothing?
{
  const lengths = [0, 1, 2, 3, 4, 5, 9]
  for (const count of lengths) {
    const names = Array.from({ length: count }, (_, index) => `pkg-${index}`)
    const asked = []
    const original = remote.pluginManager.listVersions
    remote.pluginManager.listVersions = async (name) => {
      asked.push(name)
      await new Promise((resolve) => { setTimeout(resolve, 1) })
      return { ok: true, value: { status: 'refused', problem: 'not-updatable', reason: 'probe', attempts: [] } }
    }
    await face.actions.checkBatch(names, 4)
    remote.pluginManager.listVersions = original
    assert.equal(asked.length, count, `all ${count} packages are asked, none lost`)
    assert.deepEqual([...asked].sort(), [...names].sort(), `the ${count} asked are exactly the names given`)
  }
}

// --- checking overlaps, installing does not ------------------------------
// The registry lookups may run at the same time; the bound caps how many.
let inFlight = 0
let peak = 0
const slowCheck = async (name) => {
  inFlight += 1
  peak = Math.max(peak, inFlight)
  await new Promise((resolve) => { setTimeout(resolve, 10) })
  inFlight -= 1
  return { ok: true, value: { status: 'listed', installed: '1.0.0', registry: null, attempts: [], versions: [], omitted: 0 } }
}
const listVersionsForReal = remote.pluginManager.listVersions
remote.pluginManager.listVersions = slowCheck
await face.actions.checkBatch(['a', 'b', 'c', 'd', 'e', 'f'], 4)
assert.ok(peak > 1, `checks overlap (peak in flight: ${peak})`)
assert.ok(peak <= 4, `no more than the bound run at once (peak in flight: ${peak})`)
// Restore the per-package answers the rest of this file asserts on.
remote.pluginManager.listVersions = listVersionsForReal
await face.actions.checkBatch(['third-party-old', 'third-party-current'])

// --- picking the candidate ----------------------------------------------
const candidateOf = (name) => face.store.getSnapshot().checks[name].list.versions.find((version) => version.bundle === true
  && version.incompatible === undefined
  && version.deprecated === undefined
  && version.prerelease !== true)
assert.equal(candidateOf('third-party-old').version, '2.0.0',
  'the newest stable, compatible, non-deprecated version wins: not the rc, not the incompatible one')

// --- the run -------------------------------------------------------------
calls.length = 0
await face.actions.runSelected()
state = face.store.getSnapshot()
assert.equal(state.run.phase, 'done')
assert.equal(state.run.done, 2)
assert.deepEqual(
  calls.filter((call) => call.startsWith('updateBundle')),
  ['updateBundle:third-party-old@2.0.0:https://registry.npmjs.org/'],
  'only the package with a candidate is installed, from the registry that listed it',
)
const old = state.run.results.find((result) => result.name === 'third-party-old')
const current = state.run.results.find((result) => result.name === 'third-party-current')
assert.equal(old.ok, true, 'the installed package reports success')
assert.equal(current.skipped, true, 'the up-to-date package is recorded as skipped, not failed')

// --- a failing install does not strand the rest --------------------------
// Re-tick the same plugin, let the version check propose a release again, and
// make the Host refuse the install: the run must record the failure and still
// reach the end rather than throwing.
remote.pluginManager.listVersions = async (name) => ({
  ok: true,
  value: {
    status: 'listed',
    installed: '1.0.0',
    registry: 'https://registry.npmjs.org/',
    attempts: [],
    versions: [{ version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true }],
    omitted: 0,
  },
})
remote.pluginManager.updateBundle = async (name, version, options) => {
  calls.push(`updateBundle:${name}@${version}:${options.registry ?? 'none'}`)
  return { ok: false, error: { code: 'operation-error', message: 'registry unreachable' } }
}
face.actions.toggle('third-party-old', true)
await face.actions.runSelected()
state = face.store.getSnapshot()
assert.equal(state.run.phase, 'done', 'a refused install still ends the run cleanly')
const failed = state.run.results.find((result) => result.name === 'third-party-old')
assert.equal(failed.ok, false)
assert.match(failed.message, /registry unreachable/, 'the Host diagnostic reaches the row verbatim')

// --- the summary line ----------------------------------------------------
// `已勾选` counts the ticks themselves: the Git plugin is ticked here even
// though it cannot be updated, and the number must follow it.
assert.equal(state.rows.length, 3, 'total counts every listed row')
assert.equal(state.rows.filter((row) => row.enabled).length, 3, 'enabled counts the rows the profile switches on')
face.actions.toggle('third-party-git', true)
assert.equal(face.store.getSnapshot().selected.length, 3, 'a ticked row counts even when it cannot be updated')
face.actions.toggle('third-party-git', false)
assert.equal(face.store.getSnapshot().selected.length, 2, 'unticking drops it from the count')

// The fourth field asks a different question: of the ticked rows, how many have
// a release that can actually replace the installed one. Put the Host back into
// a known state first, so the count is arithmetic rather than a restatement.
remote.pluginManager.listVersions = async (name) => ({
  ok: true,
  value: {
    status: 'listed',
    installed: '1.0.0',
    registry: 'https://registry.npmjs.org/',
    attempts: [],
    // Only `third-party-old` gets a usable release; the other ticked row gets none.
    versions: name === 'third-party-old'
      ? [
        { version: '3.0.0-rc.1', tags: [], prerelease: true, bundle: true },
        { version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true },
      ]
      : [{ version: '9.0.0', tags: [], prerelease: true, bundle: true }],
    omitted: 0,
  },
})
await face.actions.checkBatch(['third-party-current', 'third-party-old'])
const selectedNow = face.store.getSnapshot().selected
const withUpdate = selectedNow.filter((name) => {
  const check = face.store.getSnapshot().checks[name]
  if (check === undefined || check.phase !== 'done' || check.list.status !== 'listed') return false
  return check.list.versions.some((version) => version.bundle === true
    && version.incompatible === undefined
    && version.prerelease !== true)
})
assert.deepEqual(selectedNow, ['third-party-current', 'third-party-old'], 'both rows are still ticked')
assert.deepEqual(
  withUpdate,
  ['third-party-old'],
  'only the ticked row with a usable release counts; a prerelease-only row does not',
)

// --- the tick survives a reload ------------------------------------------
assert.equal(
  globalThis.window.localStorage.getItem('dsh-bulk-update:selection'),
  JSON.stringify(face.store.getSnapshot().selected),
  'the ticked packages are remembered',
)

// --- Stop keeps its promise ---------------------------------------------
// Stop is asked for while an install is in flight. The request must survive to
// the end of that install: the run stops, and the flag is cleared only then.
// Clearing it in the `finally` that runs after every stop made the button do
// nothing at all, because `patch({ stopped: false })` reset it before the next
// install could read it.
calls.length = 0
const slowUpdate = async (name, version) => {
  calls.push(`updateBundle:${name}@${version}`)
  // Long enough that the stop below lands inside the first install rather than
  // after the whole batch, which is what makes "stopped early" observable.
  await new Promise((resolve) => { setTimeout(resolve, 120) })
  return { ok: true, value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'applied', stage: 'install', target: name } } }
}
remote.pluginManager.updateBundle = slowUpdate
remote.pluginManager.listVersions = async (name) => ({
  ok: true,
  value: {
    status: 'listed',
    installed: '1.0.0',
    registry: 'https://registry.npmjs.org/',
    attempts: [],
    versions: [{ version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true }],
    omitted: 0,
  },
})
face.actions.selectAll(true)
// A check this recent is reused, so the run goes straight to installing; the
// stop then lands mid-install, which is the case this asserts. Without the
// fresh check the stop would land during the check phase instead.
calls.length = 0
const runOne = face.actions.runSelected()
// Ask to stop once the first install is certainly in flight.
await new Promise((resolve) => { setTimeout(resolve, 40) })
face.actions.requestStop()
await runOne
state = face.store.getSnapshot()
assert.equal(state.run.phase, 'stopped', 'a stop requested during a run ends that run as stopped')
assert.ok(
  calls.filter((call) => call.startsWith('updateBundle')).length < state.rows.length,
  `the run stopped early instead of updating every ticked row (installed ${calls.filter((call) => call.startsWith('updateBundle')).length})`,
)
assert.equal(state.stopped, false, 'the running notice is cleared once the run has ended')

// --- a stop must not disable Check for the rest of the session -----------
// Stopping sets a run-scoped flag that every `checkBatch` worker tests first. If
// the run never clears it, Check returns immediately on every later click and
// silently asks the Host nothing. Stop is only reachable during a run, so this
// drives the real path: a run, stopped mid-install, then another Check.
{
  const names = ['p-s1', 'p-s2', 'p-s3']
  const asked = []
  remote.pluginManager.listBundles = async () => ({
    ok: true,
    value: names.map((name) => ({
      name, installed: true, official: false, availability: 'profile', enabled: true,
      version: '1.0.0', update: 'registry', removable: true, rows: [], overrides: [],
    })),
  })
  remote.pluginManager.listVersions = async (name) => {
    asked.push(name)
    return {
      ok: true,
      value: {
        status: 'listed', installed: '1.0.0', registry: null, attempts: [],
        versions: [{ version: '2.0.0', tags: ['latest'], prerelease: false, bundle: true }], omitted: 0,
      },
    }
  }
  remote.pluginManager.updateBundle = async (name, version) => {
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    return { ok: true, value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'applied', stage: 'install', target: name } } }
  }
  await face.actions.load()
  face.actions.selectAll(true)

  const running = face.actions.runSelected()
  await new Promise((resolve) => { setTimeout(resolve, 30) })
  face.actions.requestStop()
  await running
  state = face.store.getSnapshot()
  assert.equal(state.run.phase, 'stopped', 'the run ends as stopped')

  // The next Check must really run again, not return on a stale flag.
  asked.length = 0
  await face.actions.checkBatch(names)
  assert.deepEqual(
    [...asked].sort(),
    [...names].sort(),
    'after a stopped run, the next Check asks the Host again instead of returning immediately',
  )
}

console.log('OK  every assertion passed')
