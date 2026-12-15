/**
 * Usage-mode probes for the Bulk update tab.
 *
 * `harness.mjs` checks the happy path and the fixes already made. This file
 * drives the situations a person actually gets into and that the happy path
 * never reaches: a Host that fails, a refresh during a run, a stop before
 * anything started, a profile whose plugins all vanished, storage that throws,
 * a run started twice, and so on. Every probe prints PASS or FAIL, and the
 * process exits 1 when any probe fails, so a real defect shows up as a failure
 * rather than as a paragraph.
 *
 *   node test/modes.mjs
 */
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

/** Browser storage that can be told to throw, the way a locked-down profile behaves. */
const storage = {
  store: new Map(),
  broken: false,
  getItem(key) {
    if (this.broken) throw new Error('storage is blocked')
    return this.store.has(key) ? this.store.get(key) : null
  },
  setItem(key, value) {
    if (this.broken) throw new Error('storage is blocked')
    this.store.set(key, String(value))
  },
}

let mod
globalThis.window = {
  __ModuleLoader__: { load: (entry) => { mod = entry } },
  localStorage: storage,
}

const requireReact = (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require(${name})`)
}

const load = async () => {
  new Function('window', source)(globalThis.window)
  return mod.factory(requireReact)
}

// ---------------------------------------------------------------------------
// Probe plumbing
// ---------------------------------------------------------------------------

const results = []
const probe = async (title, body) => {
  try {
    await body()
    results.push({ title, ok: true })
    console.log(`PASS  ${title}`)
  } catch (error) {
    results.push({ title, ok: false, error })
    console.log(`FAIL  ${title}`)
    console.log(`      ${error instanceof Error ? error.message : String(error)}`)
  }
}
const check = (condition, message) => {
  if (!condition) throw new Error(message)
}
const equal = (actual, expected, message) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${message}\n      actual:   ${a}\n      expected: ${e}`)
}

/** A Cordis-like context that refuses an undeclared service the way the Harness does. */
function makeContext(services, declared) {
  const provided = new Set(declared)
  return new Proxy({}, {
    get(_target, key) {
      if (key === 'effect') return (callback) => { const off = callback(); return () => { off?.() } }
      if (key === 'inject') return (names, callback) => { callback(makeContext(services, [...provided, ...names])) }
      if (key === 'slots') {
        const slots = services.slots
        return slots === undefined ? undefined : { inject: slots.inject, register: slots.register }
      }
      if (typeof key !== 'string') return undefined
      if (!provided.has(key)) throw new Error(`cannot get property '${key}' without inject`)
      return services[key]
    },
  })
}

/** Boot one fresh tab against `host`, returning its inject face and the calls it made. */
async function boot(host, options = {}) {
  // The tab remembers its ticks in browser storage, and that storage outlives one
  // probe. Clear it unless a probe is deliberately supplying a saved selection,
  // or a tick left by an earlier probe becomes this probe's starting state.
  if (options.storage !== 'keep') storage.store.clear()
  const calls = []
  const remote = {
    pluginManager: {
      listBundles: async () => { calls.push('listBundles'); return host.listBundles() },
      listVersions: async (name, options) => { calls.push(`listVersions:${name}`); return host.listVersions(name, options) },
      updateBundle: async (name, version, options) => { calls.push(`updateBundle:${name}@${version}`); return host.updateBundle(name, version, options) },
    },
  }
  const plugin = await load()
  const services = {
    locale: {
      register: () => () => {},
      bind: () => (key) => (typeof key === 'string' ? key : key.en),
      resolveText: (text) => (typeof text === 'string' ? text : text.en),
    },
    remote,
    slots: {
      inject: (_owner, callback) => { callback() },
      register: (options) => {
        if (typeof options.inject === 'function') services.face = options.inject()
        return () => {}
      },
    },
    face: undefined,
  }
  plugin.apply(makeContext(services, plugin.inject))
  check(services.face !== undefined, 'the tab did not register')
  return { face: services.face, calls, plugin }
}

const bundle = (name, overrides = {}) => ({
  name,
  installed: true,
  official: false,
  availability: 'profile',
  enabled: true,
  version: '1.0.0',
  update: 'registry',
  removable: true,
  rows: [],
  overrides: [],
  ...overrides,
})
const listed = (versions, extra = {}) => ({
  ok: true,
  value: { status: 'listed', installed: '1.0.0', registry: null, attempts: [], versions, omitted: 0, ...extra },
})
const stable = (version) => ({ version, tags: ['latest'], prerelease: false, bundle: true })
const applied = (name, version) => ({
  ok: true,
  value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'applied', stage: 'install', target: name } },
})

/** A Host whose behaviour each probe overrides. */
const healthy = (names = ['pkg-a', 'pkg-b']) => ({
  listBundles: async () => ({ ok: true, value: names.map((name) => bundle(name)) }),
  listVersions: async () => listed([stable('2.0.0')]),
  updateBundle: async (name, version) => applied(name, version),
})

// ---------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------

await probe('a refresh while a run is in flight does not corrupt the run', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  host.updateBundle = async (name, version) => {
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    return applied(name, version)
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  const running = face.actions.runSelected()
  await new Promise((resolve) => { setTimeout(resolve, 10) })
  // The Refresh button is enabled only when idle, but `load` is called by the run
  // itself after every install; a second call must not break the run's own state.
  await face.actions.load()
  await running
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'done', 'the run still finishes after a concurrent load')
  equal(state.run.done, 3, 'every package is still accounted for')
})

await probe('stop before the first install starts leaves a clean idle tab', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  host.listVersions = async () => {
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    return listed([stable('2.0.0')])
  }
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  const running = face.actions.runSelected()
  await new Promise((resolve) => { setTimeout(resolve, 5) })
  face.actions.requestStop()
  await running
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'stopped', 'a stop during the check phase ends as stopped')
  equal(calls.filter((call) => call.startsWith('updateBundle')), [], 'nothing is installed after an early stop')
  equal(state.stopped, false, 'the stopping notice is cleared')

  // And the tab still works afterwards.
  calls.length = 0
  await face.actions.runSelected()
  check(calls.filter((call) => call.startsWith('updateBundle')).length > 0, 'a later run still installs')
})

await probe('a Host that refuses listBundles shows the error, then recovers on retry', async () => {
  let fail = true
  const host = healthy(['pkg-a'])
  const real = host.listBundles
  host.listBundles = async () => {
    if (fail) return { ok: false, error: { code: 'gateway/unavailable', message: 'host is restarting' } }
    return real()
  }
  const { face } = await boot(host)
  await face.actions.load()
  let state = face.store.getSnapshot()
  equal(state.status, 'error', 'a refused listing becomes the error state')
  check(String(state.error).includes('host is restarting'), 'the Host wording reaches the pane')

  fail = false
  await face.actions.load()
  state = face.store.getSnapshot()
  equal(state.status, 'ready', 'retrying after the Host recovers lists the plugins')
  equal(state.rows.length, 1, 'the retry lists the profile plugins')
})

await probe('a transport that throws is reported, not swallowed', async () => {
  const host = healthy(['pkg-a'])
  host.listBundles = async () => { throw new Error('network is down') }
  const { face } = await boot(host)
  await face.actions.load()
  const state = face.store.getSnapshot()
  equal(state.status, 'error', 'a thrown transport becomes the error state')
  check(String(state.error).includes('network is down'), 'the thrown message is shown')
})

await probe('every plugin gone from the profile yields an empty, usable list', async () => {
  const host = healthy([])
  const { face } = await boot(host)
  await face.actions.load()
  const state = face.store.getSnapshot()
  equal(state.status, 'ready', 'an empty profile is ready, not an error')
  equal(state.rows, [], 'no rows are listed')
  equal(state.selected, [], 'nothing is ticked')
})

await probe('a saved selection naming a plugin that is gone is dropped', async () => {
  storage.store.clear()
  storage.store.set('dsh-bulk-update:selection', JSON.stringify(['pkg-a', 'pkg-gone']))
  const host = healthy(['pkg-a', 'pkg-b'])
  // Keep the saved selection this probe just wrote.
  const { face } = await boot(host, { storage: 'keep' })
  await face.actions.load()
  const state = face.store.getSnapshot()
  equal(state.selected, ['pkg-a'], 'only the plugins still present stay ticked')
})

await probe('blocked storage does not stop the tab from working', async () => {
  storage.store.clear()
  storage.broken = true
  try {
    const host = healthy(['pkg-a'])
    const { face } = await boot(host)
    await face.actions.load()
    let state = face.store.getSnapshot()
    equal(state.status, 'ready', 'the tab lists plugins without storage')
    equal(state.selected, ['pkg-a'], 'the default tick applies when nothing can be saved')
    face.actions.toggle('pkg-a', false)
    state = face.store.getSnapshot()
    equal(state.selected, [], 'unticking works in memory')
  } finally {
    storage.broken = false
  }
})

await probe('a second run cannot start while one is in flight', async () => {
  const host = healthy(['pkg-a'])
  host.updateBundle = async (name, version) => {
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    return applied(name, version)
  }
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  const first = face.actions.runSelected()
  await new Promise((resolve) => { setTimeout(resolve, 5) })
  await face.actions.runSelected()
  await first
  equal(
    calls.filter((call) => call.startsWith('updateBundle')).length,
    1,
    'the second call is ignored rather than installing the same plugin twice',
  )
})

await probe('a plugin whose check refuses is skipped and the others still run', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  host.listVersions = async (name) => {
    if (name === 'pkg-b') return { ok: false, error: { code: 'gateway/unavailable', message: 'boom' } }
    return listed([stable('2.0.0')])
  }
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const installed = calls.filter((call) => call.startsWith('updateBundle'))
  equal(installed.sort(), ['updateBundle:pkg-a@2.0.0', 'updateBundle:pkg-c@2.0.0'], 'only the checkable plugins install')
  equal(state.run.phase, 'done', 'the run still ends')
  equal(state.run.done, 3, 'the skipped plugin is still counted as done')
  const b = state.run.results.find((result) => result.name === 'pkg-b')
  equal(b.skipped, true, 'the plugin with a refused check is recorded as skipped')
})

await probe('an install that the Host refuses is recorded and the run continues', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  host.updateBundle = async (name, version) => {
    if (name === 'pkg-a') return { ok: false, error: { code: 'operation-error', message: 'integrity mismatch' } }
    return applied(name, version)
  }
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'done', 'a failure does not abandon the run')
  const a = state.run.results.find((result) => result.name === 'pkg-a')
  equal(a.ok, false, 'the refused install is a failure')
  check(String(a.message).includes('integrity mismatch'), 'the Host diagnostic is kept verbatim')
  check(calls.includes('updateBundle:pkg-b@2.0.0'), 'the next plugin is still installed')
})

await probe('an install that needs a restart says so', async () => {
  const host = healthy(['pkg-a'])
  host.updateBundle = async (name, version) => ({
    ok: true,
    value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'restart-required', restartReason: 'host-module', stage: 'install', target: name } },
  })
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const a = state.run.results.find((result) => result.name === 'pkg-a')
  equal(a.ok, true, 'a restart-required install counts as success')
  equal(a.restart, true, 'and carries the restart flag the row renders')
  equal(a.restartReason, 'host-module', 'the Host reason is kept so the notice can say why')
})

await probe('an install answered "changed: false" is a failure, not a success', async () => {
  const host = healthy(['pkg-a'])
  host.updateBundle = async (name, version) => ({
    ok: true,
    value: { from: '1.0.0', to: version, step: 'install', result: { changed: false, application: 'failed', stage: 'install', target: name, error: { code: 'incompatible-version' } } },
  })
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const a = state.run.results.find((result) => result.name === 'pkg-a')
  equal(a.ok, false, 'an unchanged install is a failure')
  check(String(a.message).includes('incompatible-version'), 'the refusal code is shown')
})

await probe('a Git-installed plugin is listed but never installed', async () => {
  const host = healthy([])
  host.listBundles = async () => ({ ok: true, value: [bundle('pkg-git', { update: 'git' }), bundle('pkg-ok')] })
  const { face, calls } = await boot(host)
  await face.actions.load()
  const state = face.store.getSnapshot()
  equal(state.rows.map((row) => row.name), ['pkg-git', 'pkg-ok'], 'the Git plugin is listed')
  equal(state.selected, ['pkg-ok'], 'and is not ticked by default')
  face.actions.selectAll(true)
  equal(face.store.getSnapshot().selected, ['pkg-ok'], 'Select all skips it too')
  await face.actions.runSelected()
  equal(calls.filter((call) => call.startsWith('updateBundle')), ['updateBundle:pkg-ok@2.0.0'], 'only the registry plugin installs')
})

await probe('a plugin already at the newest version is skipped, not failed', async () => {
  const host = healthy(['pkg-a'])
  host.listVersions = async () => listed([])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(calls.filter((call) => call.startsWith('updateBundle')), [], 'nothing is installed')
  const a = state.run.results.find((result) => result.name === 'pkg-a')
  equal(a.skipped, true, 'the row is skipped')
  equal(state.run.phase, 'done', 'the run still ends cleanly')
})

await probe('a prerelease-only plugin is never installed', async () => {
  const host = healthy(['pkg-a'])
  host.listVersions = async () => listed([{ version: '3.0.0-rc.1', tags: [], prerelease: true, bundle: true }])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  equal(calls.filter((call) => call.startsWith('updateBundle')), [], 'a prerelease is never installed automatically')
})

await probe('a deprecated version is never installed', async () => {
  const host = healthy(['pkg-a'])
  host.listVersions = async () => listed([
    { version: '3.0.0', tags: [], prerelease: false, bundle: true, deprecated: 'use another package' },
    { version: '2.5.0', tags: ['latest'], prerelease: false, bundle: true },
  ])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  equal(calls.filter((call) => call.startsWith('updateBundle')), ['updateBundle:pkg-a@2.5.0'], 'the newest non-deprecated release is installed')
})

await probe('a version this DSH refuses is not installed', async () => {
  const host = healthy(['pkg-a'])
  host.listVersions = async () => listed([
    { version: '9.0.0', tags: ['latest'], prerelease: false, bundle: true, incompatible: { name: 'pkg-a', version: '9.0.0', runtimeVersion: '0.2.2-rc.5', requirements: {} } },
    { version: '2.0.0', tags: [], prerelease: false, bundle: true },
  ])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  equal(calls.filter((call) => call.startsWith('updateBundle')), ['updateBundle:pkg-a@2.0.0'], 'the compatible release is installed instead')
})

await probe('a version that declares no bundle is not installed', async () => {
  const host = healthy(['pkg-a'])
  host.listVersions = async () => listed([
    { version: '3.0.0', tags: ['latest'], prerelease: false, bundle: false },
    { version: '2.0.0', tags: [], prerelease: false, bundle: true },
  ])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  equal(calls.filter((call) => call.startsWith('updateBundle')), ['updateBundle:pkg-a@2.0.0'], 'only a version that declares a bundle installs')
})

await probe('the registry that answered the check is the one asked to install', async () => {
  const host = healthy(['pkg-a'])
  const seen = []
  host.listVersions = async () => listed([stable('2.0.0')], { registry: 'https://registry.npmmirror.com/' })
  host.updateBundle = async (name, version, options) => { seen.push(options); return applied(name, version) }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  equal(seen[0].registry, 'https://registry.npmmirror.com/', 'the install names the registry the listing came from')
})

await probe('an unknown plugin leaves the tick state consistent after a refresh', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.toggle('pkg-b', false)
  equal(face.store.getSnapshot().selected, ['pkg-a'], 'unticking is recorded')
  // pkg-b disappears from the profile between refreshes.
  host.listBundles = async () => ({ ok: true, value: [bundle('pkg-a')] })
  await face.actions.load()
  equal(face.store.getSnapshot().selected, ['pkg-a'], 'the surviving tick is kept')
})

await probe('a ticked plugin that vanishes mid-run does not break the loop', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  let round = 0
  host.listBundles = async () => {
    round += 1
    // After the first install the profile no longer lists pkg-b.
    return { ok: true, value: round === 1 ? [bundle('pkg-a'), bundle('pkg-b')] : [bundle('pkg-a')] }
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'done', 'the run survives a profile that changed under it')
  equal(state.status, 'ready', 'the list is still readable afterwards')
})

await probe('concurrent checks of the same plugin do not interleave badly', async () => {
  const host = healthy(['pkg-a'])
  let inFlight = 0
  let peak = 0
  host.listVersions = async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    inFlight -= 1
    return listed([stable('2.0.0')])
  }
  const { face } = await boot(host)
  await face.actions.load()
  // The page's Check and a run's own check may both be triggered.
  const a = face.actions.checkBatch(['pkg-a'])
  const b = face.actions.runSelected()
  await Promise.all([a, b])
  const state = face.store.getSnapshot()
  equal(state.checks['pkg-a'].phase, 'done', 'the last answer is stored')
  check(state.run.phase === 'done' || state.run.phase === 'stopped', 'the run ends in a terminal phase')
})

await probe('the tab keeps working after its controller is disposed', async () => {
  const host = healthy(['pkg-a'])
  const plugin = await load()
  const calls = []
  const remote = {
    pluginManager: {
      listBundles: async () => { calls.push('listBundles'); return host.listBundles() },
      listVersions: async () => listed([stable('2.0.0')]),
      updateBundle: async (name, version) => applied(name, version),
    },
  }
  let face
  let dispose
  const services = {
    locale: { register: () => () => {}, bind: () => (k) => (typeof k === 'string' ? k : k.en), resolveText: (t) => (typeof t === 'string' ? t : t.en) },
    remote,
    slots: {
      inject: (_o, cb) => cb(),
      register: (options) => { if (typeof options.inject === 'function') face = options.inject(); return () => {} },
    },
    effect: undefined,
  }
  const ctx = new Proxy({}, {
    get(_t, key) {
      if (key === 'effect') {
        return (callback) => { const off = callback(); dispose = off; return () => { off?.() } }
      }
      if (key === 'inject') return (names, callback) => callback(makeContext({ ...services, effect: undefined }, ['slots', 'locale', 'remote', ...names]))
      if (key === 'slots') return { inject: services.slots.inject, register: services.slots.register }
      if (typeof key !== 'string') return undefined
      if (!['slots', 'locale', 'remote'].includes(key)) throw new Error(`cannot get property '${key}' without inject`)
      return services[key]
    },
  })
  plugin.apply(ctx)
  check(face !== undefined, 'the tab registered')
  await face.actions.load()
  check(typeof dispose === 'function', 'the controller effect returned a disposer')
  dispose()
  // A disposed controller must publish nothing and must not throw.
  await face.actions.load()
  await face.actions.checkBatch(['pkg-a'])
  const state = face.store.getSnapshot()
  check(state !== undefined, 'the store is still readable after disposal')
  equal(state.status, 'ready', 'a disposed controller does not change its snapshot')
})

await probe('select all is idempotent and clear is complete', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  face.actions.selectAll(true)
  equal(face.store.getSnapshot().selected.length, 3, 'selecting twice does not duplicate')
  face.actions.selectAll(false)
  equal(face.store.getSnapshot().selected, [], 'clearing empties the selection')
  face.actions.selectAll(false)
  equal(face.store.getSnapshot().selected, [], 'clearing twice is harmless')
})

await probe('toggling the same row twice restores the original selection', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  const { face } = await boot(host)
  await face.actions.load()
  const before = [...face.store.getSnapshot().selected]
  face.actions.toggle('pkg-a', false)
  face.actions.toggle('pkg-a', true)
  equal([...face.store.getSnapshot().selected].sort(), [...before].sort(), 'the selection round-trips')
})

await probe('a tick survives repeated refreshes and the run it enables', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  const { face, calls } = await boot(host)
  await face.actions.load()
  // `load` runs after every install and on Refresh. Once a selection is live it
  // must keep the user's ticks; falling back to the saved list would silently
  // restore an older choice.
  face.actions.toggle('pkg-b', false)
  await face.actions.load()
  equal(face.store.getSnapshot().selected, ['pkg-a'], 'the tick survives the first refresh')
  await face.actions.load()
  equal(face.store.getSnapshot().selected, ['pkg-a'], 'the tick survives the second refresh')
  equal(
    JSON.parse(storage.store.get('dsh-bulk-update:selection')),
    ['pkg-a'],
    'the stored selection matches what the user last did',
  )
  calls.length = 0
  await face.actions.runSelected()
  equal(
    calls.filter((call) => call.startsWith('updateBundle')),
    ['updateBundle:pkg-a@2.0.0'],
    'the run installs only what is still ticked',
  )
})

await probe('a run reuses a check taken moments ago instead of asking twice', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  // Press Check first, then Update: the registry must be asked once per package
  // to decide, plus once for each package that actually changed afterwards.
  await face.actions.checkBatch(['pkg-a', 'pkg-b'])
  equal(
    calls.filter((call) => call.startsWith('listVersions')).length,
    2,
    'the explicit check asks both packages',
  )

  calls.length = 0
  await face.actions.runSelected()
  equal(
    calls.filter((call) => call.startsWith('listVersions')).length,
    2,
    'the run reuses the fresh checks and only re-reads the two it replaced, not four times',
  )
  equal(
    calls.filter((call) => call.startsWith('updateBundle')).length,
    2,
    'and both packages are still installed',
  )
})

await probe('a run re-checks a package whose answer is stale', async () => {
  const host = healthy(['pkg-a'])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  // Age the stored answer past the freshness window, the way an answer carried
  // over from an earlier session would be.
  await face.actions.checkBatch(['pkg-a'])
  const before = face.store.getSnapshot()
  face.store.patch({
    checks: { 'pkg-a': { ...before.checks['pkg-a'], checkedAt: Date.now() - 10 * 60 * 1000 } },
  })
  calls.length = 0
  await face.actions.runSelected()
  // Once to decide (stale), once after the install to show the new version.
  equal(
    calls.filter((call) => call.startsWith('listVersions')).length,
    2,
    'a stale answer is asked again rather than trusted',
  )
  check(
    calls.filter((call) => call.startsWith('updateBundle')).length === 1,
    'the stale check still leads to an install',
  )
})

await probe('the enabled column reports the profile state per row', async () => {
  const host = healthy([])
  host.listBundles = async () => ({
    ok: true,
    value: [bundle('pkg-on'), bundle('pkg-off', { enabled: false })],
  })
  const { face } = await boot(host)
  await face.actions.load()
  const rows = face.store.getSnapshot().rows
  equal(
    rows.map((row) => [row.name, row.enabled]),
    [['pkg-off', false], ['pkg-on', true]],
    'each row keeps whether the profile switches it on',
  )
  equal(
    face.store.getSnapshot().rows.filter((row) => row.enabled).length,
    1,
    'the summary can count the enabled rows from the same field',
  )
})

await probe('a run with nothing to update records the skips, not silence', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  // Every package is already on the newest release.
  host.listVersions = async () => listed([])
  const { face, calls } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'done', 'the run ends normally')
  equal(calls.filter((call) => call.startsWith('updateBundle')), [], 'nothing is installed')
  equal(
    state.run.results.map((result) => [result.name, result.skipped]),
    [['pkg-a', true], ['pkg-b', true], ['pkg-c', true]],
    'every package is recorded as skipped, which is what the summary reports',
  )
  equal(state.run.done, 3, 'all three are counted as done')
  // The panel turns this into "everything is current" rather than a bare
  // "0 updated, 0 failed", which read like a silent no-op.
  equal(
    state.run.results.filter((result) => result.ok === true && result.skipped !== true).length,
    0,
    'no package reports success, so the panel can tell it found nothing to do',
  )
})

await probe('one update among many is reported as an update, not as all-current', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  host.listVersions = async (name) => listed(name === 'pkg-a' ? [stable('2.0.0')] : [])
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(state.run.phase, 'done', 'the run ends normally')
  const installed = state.run.results.filter((result) => result.skipped !== true && result.ok === true)
  equal(installed.map((result) => result.name), ['pkg-a'], 'only the one with a release is installed')
  check(installed.length > 0, 'the panel shows a normal summary, not the all-current notice')
})

await probe('the row hit test ignores clicks that land on a control', async () => {
  // The rule the row uses, read from the plugin rather than restated here: a
  // click in the row's free area toggles, a click that starts on a control is
  // left to that control, which already handled it.
  const plugin = await load()
  const element = (ancestor) => ({ closest: (selector) => (ancestor !== null && selector.includes(ancestor) ? {} : null) })
  equal(plugin.rowClickToggles(element(null), false), true, 'a click on the row itself toggles')
  equal(plugin.rowClickToggles(element('input'), false), false, 'a click on the box is left to its own onChange')
  equal(plugin.rowClickToggles(element('button'), false), false, 'a click on a button in the row is left alone')
  equal(plugin.rowClickToggles(element('a'), false), false, 'a click on a link in the row is left alone')
  equal(plugin.rowClickToggles(element(null), true), false, 'a disabled row ignores clicks')
  equal(plugin.rowClickToggles(null, false), false, 'a click without a usable target toggles nothing')
})

await probe('run results keep run order, so the panel can draw them newest first', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  host.listVersions = async (name) => listed(name === 'pkg-b' ? [] : [stable('2.0.0')])
  host.updateBundle = async (name, version) => {
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    return applied(name, version)
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  // The stored order stays the run's own; the panel reverses it for display.
  // Keeping the array in run order means a later reader can still tell which
  // result came first, which the reverse-for-display approach would lose.
  equal(
    state.run.results.map((result) => result.name),
    ['pkg-a', 'pkg-b', 'pkg-c'],
    'results stay in the order the run produced them',
  )
  equal(
    [...state.run.results].reverse().map((result) => result.name),
    ['pkg-c', 'pkg-b', 'pkg-a'],
    'drawing them reversed puts the newest first, which is what the panel does',
  )
  equal(state.run.results.length, 3, 'every package has a result')
})

await probe('each check lands as its own publish, so rows fill in as they finish', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c'])
  const { face } = await boot(host)
  await face.actions.load()

  // Count publishes while the batch runs, and what each row's phase was at each
  // one. A batch opens with every row marked in flight, then one publish per
  // answer; the row count alone stops being a useful gauge once that opening
  // mark exists, so this reads the phases the row actually renders.
  const phases = []
  const realPatch = face.store.patch
  face.store.patch = (fields) => {
    realPatch(fields)
    if (fields.checks !== undefined) {
      phases.push(['pkg-a', 'pkg-b', 'pkg-c'].map((name) => {
        const check = fields.checks[name]
        return check === undefined ? '-' : check.phase
      }).join(','))
    }
  }
  await face.actions.checkBatch(['pkg-a', 'pkg-b', 'pkg-c'])
  face.store.patch = realPatch

  // The first publish marks all three in flight so a re-check is visibly running;
  // after it each answer lands on its own, which is what fills the rows in one by
  // one instead of all at the end.
  equal(
    phases,
    [
      'checking,checking,checking',
      'done,checking,checking',
      'done,done,checking',
      'done,done,done',
    ],
    'the batch opens with every row in flight, then answers land one at a time',
  )
})

await probe('a run lists only what changed, not every skipped plugin', async () => {
  const host = healthy(['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d'])
  // One plugin has a release; three are already current.
  host.listVersions = async (name) => listed(name === 'pkg-b' ? [stable('2.0.0')] : [])
  host.updateBundle = async (name, version) => applied(name, version)
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()

  // The stored run keeps every result, including the skips: that is the record.
  equal(
    state.run.results.length,
    4,
    'the run records all four packages',
  )
  const shown = state.run.results.filter((result) => result.skipped !== true)
  equal(
    shown.map((result) => result.name),
    ['pkg-b'],
    'the panel has only the one line that changed something to show',
  )
  check(
    state.run.results.filter((result) => result.skipped === true).length === 3,
    'the three unchanged packages are marked skipped and left out of the list',
  )
})

await probe('a transient EPERM install failure is retried once for that package only', async () => {
  const host = healthy(['pkg-a', 'pkg-b'])
  const tries = {}
  host.updateBundle = async (name, version) => {
    tries[name] = (tries[name] ?? 0) + 1
    if (name === 'pkg-a' && tries[name] === 1) {
      return {
        ok: true,
        value: {
          from: '1.0.0', to: version, step: 'remove',
          result: {
            changed: true, application: 'failed', stage: 'remove', target: name,
            error: {
              code: 'operation-error',
              diagnostic: "[EPERM] EPERM: operation not permitted, rename 'C:/Users/someone/.dsh/profiles/desktop/package.json.161245731' -> 'C:/Users/someone/.dsh/profiles/desktop/package.json'",
            },
          },
        },
      }
    }
    return applied(name, version)
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  equal(tries['pkg-a'], 2, 'the locked package is tried a second time')
  equal(tries['pkg-b'], 1, 'the other package is not retried')
  const result = state.run.results.find((entry) => entry.name === 'pkg-a')
  equal(result.ok, true, 'the retry clears the transient failure and the package succeeds')
  equal(state.run.phase, 'done', 'the run finishes normally')
})

await probe('a real install failure is reported on the first attempt, not retried', async () => {
  const host = healthy(['pkg-a'])
  let tries = 0
  host.updateBundle = async (name, version) => {
    tries += 1
    return {
      ok: true,
      value: {
        from: '1.0.0', to: version, step: 'install',
        result: {
          changed: false, application: 'failed', stage: 'install', target: name,
          error: { code: 'operation-error', diagnostic: 'integrity mismatch' },
        },
      },
    }
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const result = state.run.results.find((entry) => entry.name === 'pkg-a')
  equal(tries, 1, 'only a transient lock error is retried')
  equal(result.ok, false, 'the non-transient failure is reported as a failure')
  check(String(result.message).includes('integrity mismatch'), 'the failure keeps the Host diagnostic')
})

await probe('a transient failure that persists is retried only once and stays a failure', async () => {
  const host = healthy(['pkg-a'])
  let tries = 0
  host.updateBundle = async (name, version) => {
    tries += 1
    return {
      ok: true,
      value: {
        from: '1.0.0', to: version, step: 'remove',
        result: {
          changed: true, application: 'failed', stage: 'remove', target: name,
          error: { code: 'operation-error', diagnostic: '[EPERM] EPERM: operation not permitted, rename package.json' },
        },
      },
    }
  }
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const result = state.run.results.find((entry) => entry.name === 'pkg-a')
  equal(tries, 2, 'the package is attempted exactly twice, never in a loop')
  equal(result.ok, false, 'a second transient failure is still reported as a failure')
  check(String(result.message).includes('EPERM'), 'the failure keeps the second attempt diagnostic')
})

await probe('an install the Host reports as overridden is marked as not in effect', async () => {
  const host = healthy(['pkg-a'])
  host.updateBundle = async (name, version) => ({
    ok: true,
    value: { from: '1.0.0', to: version, step: 'install', result: { changed: true, application: 'overridden', stage: 'install', target: name } },
  })
  const { face } = await boot(host)
  await face.actions.load()
  face.actions.selectAll(true)
  await face.actions.runSelected()
  const state = face.store.getSnapshot()
  const result = state.run.results.find((entry) => entry.name === 'pkg-a')
  equal(result.ok, true, 'the Host did apply the change at the profile level')
  equal(result.overridden, true, 'and the row carries the overridden flag it warns with')
  equal(result.restart, false, 'an override is not a pending restart')
})

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const failed = results.filter((result) => !result.ok)
console.log('')
console.log(`${results.length - failed.length} passed, ${failed.length} failed, ${results.length} total`)
if (failed.length > 0) {
  console.log('')
  for (const failure of failed) console.log(`FAILED  ${failure.title}`)
  process.exit(1)
}
