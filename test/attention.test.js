import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { MacLifecycleController } from '../lib/macos-lifecycle.js'

// The plugin's Cordis and schema packages are provided by DSH at runtime and
// are not installed in this checkout. Load the real service with only those
// peer packages stubbed, then replace the OS-facing notifier and players.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/cordis') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent('export class Service { constructor(ctx, name) { this.ctx = ctx; this.name = name } }'),
      }
    }
    if (specifier === '@deepseek-ai/schemastery') {
      const schemaModule = [
        'const schema = new Proxy(function () {}, {',
        '  get(_target, property) { return property === "then" ? undefined : schema },',
        '  apply() { return schema },',
        '})',
        'export default schema',
      ].join('\n')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(schemaModule),
      }
    }
    return nextResolve(specifier, context)
  },
})
const { default: DesktopNotifyService } = await import('../index.js')

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform) {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
}

function harness(platform, config = {}, { profileContext } = {}) {
  setPlatform(platform)
  const handlers = new Map()
  const calls = { attention: [], sound: [], toasts: [], updates: [], next: 0, notes: [] }
  const dispose = { fn: undefined }
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    effect(fn) {
      dispose.fn = fn()
      return () => {}
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
    },
    inject() {},
    get(service) {
      if (service === 'typertGateway') return { hasLiveClient: () => true }
      if (service === 'profileContext') return profileContext
      return undefined
    },
  }
  const service = new DesktopNotifyService(ctx, config)
  const originalNotifier = service.notifier
  if (service.warmupTimer !== undefined) clearTimeout(service.warmupTimer)
  service.sound = {
    play: async (sound, options) => {
      calls.sound.push({ sound: { ...sound }, options })
      return { ok: true }
    },
    stopAll() {},
  }
  service.attentionSound = {
    play: async (sound, options) => {
      calls.attention.push({ sound: { ...sound }, options })
      return { ok: true }
    },
    stopAll() {},
  }
  service.notifier = {
    show: async (input) => {
      calls.toasts.push({ ...input })
      return { reason: 'action', actionId: 'allow-once' }
    },
    close: async () => {},
    clearAll() {},
    unregisterProtocol: async () => ({ removed: false }),
    updateConfig(config) {
      calls.updates.push(config)
    },
  }
  service.lastCueAt = 0
  // A fresh focused client with the default `onlyWhenHidden` settings is the
  // exact foreground state in which the in-app approval/question panel appears.
  service.presence.update({ clientId: 'foreground', focused: true, locale: 'zh-CN' })
  const next = async () => {
    calls.next += 1
    return 'delegated'
  }
  return {
    service,
    originalNotifier,
    calls,
    handlers,
    next,
    close() {
      dispose.fn?.()
      setPlatform(originalPlatform.value)
    },
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const approval = (toolName = 'bash') => ({ toolName, reason: 'needs confirmation', agent: { id: 'a-' + toolName } })
const question = (text = 'Proceed with the change?', id = 'q1') => ({
  agent: { id: 'a-' + id, session: { id: 's-' + id } },
  questions: [{ question: text }],
})
const ptc = (text = 'Proceed with the change?', id = 'q1') => ({
  name: 'ask_user_question',
  agent: { id: 'a-' + id, session: { id: 's-' + id } },
  arguments: { questions: [{ question: text }] },
})

for (const platform of ['win32', 'darwin']) {
  test(`${platform}: foreground approval, question waterfall and PTC cue independently of toasts`, async () => {
    const h = harness(platform)
    try {
      const approvalResult = await h.handlers.get('approval/request')[0](approval(), h.next)
      assert.equal(approvalResult, 'delegated')
      assert.equal(h.calls.attention.length, 1)
      assert.deepEqual(h.calls.attention[0].sound, { enabled: true, mode: 'bundled', file: '' })
      assert.equal(h.calls.attention[0].options.preview, false)
      assert.equal(h.calls.toasts.length, 0)
      assert.equal(h.calls.sound.length, 0)

      // A different prompt after the cooldown must cue too.
      h.service.lastCueAt = 0
      const request = question()
      await h.handlers.get('user-questions/request')[0](request, h.next)
      await flush()
      assert.equal(h.calls.attention.length, 2)
      assert.equal(h.calls.toasts.length, 0)
      assert.equal(h.calls.sound.length, 0)

      // The same prompt arriving from both PTC dispatch phases must cue once.
      h.service.lastCueAt = 0
      const payload = ptc('Switch branches now?', 'q2')
      for (const event of ['tool/ptc-dispatch-start', 'tool/ptc-dispatch']) {
        await h.handlers.get(event)[0](payload)
      }
      await flush()
      assert.equal(h.calls.attention.length, 3)
      assert.equal(h.calls.toasts.length, 0)
      assert.equal(h.calls.sound.length, 0)
    } finally {
      h.close()
    }
  })
}

test('foreground cue still follows its own switch when notification toggles are off', async () => {
  const h = harness('win32', {
    approval: { enabled: false, onlyWhenHidden: true },
    events: { question: false, onlyWhenHidden: true },
  })
  try {
    assert.equal(await h.handlers.get('approval/request')[0](approval(), h.next), 'delegated')
    await h.handlers.get('user-questions/request')[0](question(), h.next)
    // 800 ms throttle allows one playback for two prompts in the same instant.
    assert.equal(h.calls.attention.length, 1)
    assert.equal(h.calls.toasts.length, 0)
    h.service.lastCueAt = 0
    await h.handlers.get('user-questions/request')[0](question('Another question?', 'q2'), h.next)
    await flush()
    assert.equal(h.calls.attention.length, 2)
    assert.equal(h.calls.toasts.length, 0)
  } finally {
    h.close()
  }
})

test('approval focus policy is forwarded independently of onlyWhenHidden', async () => {
  for (const onlyWhenHidden of [true, false]) {
    for (const focusOnClick of [undefined, true, false, 'false']) {
      const approvalConfig = { enabled: true, onlyWhenHidden, ...(focusOnClick === undefined ? {} : { focusOnClick }) }
      const h = harness('win32', { approval: approvalConfig })
      try {
        if (onlyWhenHidden) h.service.presence.update({ clientId: 'foreground', focused: false })
        assert.equal(await h.handlers.get('approval/request')[0](approval(), h.next), 'allowed-once')
        assert.equal(h.calls.toasts.length, 1)
        assert.equal(h.calls.toasts[0].focusOnClick, focusOnClick === true)
        assert.equal(h.calls.toasts[0].actions.length, 2)
      } finally {
        h.close()
      }
    }
  }
})

test('Loader volatile updates change approval, test, reminder and presence behavior without reloading', async () => {
  const write = Symbol.for('cosmokit.volatile.write')
  const ref = (initial) => {
    let value = initial
    return { get: () => value, [write]: (next) => { value = next } }
  }
  const config = {
    approval: { enabled: ref(true), onlyWhenHidden: ref(false), focusOnClick: ref(false), timeoutSeconds: ref(30) },
    events: { question: ref(true), onlyWhenHidden: ref(false), turnEnd: ref(false), errors: ref(false) },
    sound: { mode: ref('bundled'), systemName: ref('') },
    windows: { appId: ref('Example.First'), duration: ref('long') },
    presence: { staleSeconds: ref(45), idleSeconds: ref(0) },
  }
  const h = harness('win32', config)
  try {
    assert.equal(h.service.config.approval.focusOnClick, false)
    assert.equal(h.service.config.windows.duration, 'long')
    assert.equal(h.service.config.windows.appId, 'Example.First')
    await h.handlers.get('approval/request')[0](approval(), h.next)
    assert.equal(h.calls.toasts[0].focusOnClick, false)
    await h.service.sendTest()
    await flush()
    assert.equal(h.calls.toasts[1].focusOnClick, false)
    // The foreground interaction cue still works when the approval opt-in is off.
    assert.equal(h.calls.attention.length, 1)

    let staleMs
    const applyStaleMs = h.service.presence.setStaleMs.bind(h.service.presence)
    h.service.presence.setStaleMs = (value) => {
      staleMs = value
      applyStaleMs(value)
    }
    config.approval.focusOnClick[write](true)
    config.windows.duration[write]('short')
    config.windows.appId[write]('Example.Second')
    config.sound.mode[write]('custom')
    config.sound.systemName[write]('C:/custom.wav')
    config.presence.staleSeconds[write](75)
    assert.equal(h.handlers.get('loader/volatile-update').length, 1)
    h.handlers.get('loader/volatile-update')[0]()

    assert.equal(staleMs, 75000)
    assert.equal(h.calls.updates.length, 1)
    assert.equal(h.calls.updates[0].approval.focusOnClick, true)
    assert.equal(h.calls.updates[0].windows.duration, 'short')
    assert.equal(h.calls.updates[0].windows.appId, 'Example.Second')
    assert.equal(h.calls.updates[0].sound.mode, 'custom')
    assert.equal(h.calls.updates[0].sound.systemName, 'C:/custom.wav')
    await h.handlers.get('approval/request')[0](approval('edit'), h.next)
    assert.equal(h.calls.toasts[2].focusOnClick, true)
    await h.service.sendTest()
    await flush()
    assert.equal(h.calls.toasts[3].focusOnClick, true)
    await h.handlers.get('user-questions/request')[0](question(), h.next)
    await flush()
    assert.equal(Object.hasOwn(h.calls.toasts[4], 'focusOnClick'), false)

    config.approval.focusOnClick[write](false)
    h.handlers.get('loader/volatile-update')[0]()
    await h.handlers.get('approval/request')[0](approval('write'), h.next)
    assert.equal(h.calls.toasts[5].focusOnClick, false)
    assert.equal(h.service.config.approval.focusOnClick, false)
  } finally {
    h.close()
  }
})

test('generic plugin notifications do not inherit the approval focus policy', async () => {
  const h = harness('win32', { approval: { focusOnClick: false, onlyWhenHidden: false } })
  try {
    await h.service.show({
      title: 'Deployment ready', body: 'Open the release page.', actions: [{ id: 'open', label: 'Open' }],
    })
    assert.equal(h.calls.toasts.length, 1)
    assert.equal(Object.hasOwn(h.calls.toasts[0], 'focusOnClick'), false)
    assert.deepEqual(h.calls.toasts[0].actions, [{ id: 'open', label: 'Open' }])
    h.service.presence.update({ clientId: 'foreground', focused: false })
    await h.handlers.get('user-questions/request')[0](question(), h.next)
    await flush()
    assert.equal(h.calls.toasts.length, 2)
    assert.equal(Object.hasOwn(h.calls.toasts[1], 'focusOnClick'), false)
  } finally {
    h.close()
  }
})

test('attention switches and silent mode never suppress background notifications', async () => {
  for (const config of [
    { attention: { enabled: false } },
    { attention: { enabled: true, mode: 'none' } },
  ]) {
    const h = harness('darwin', config)
    try {
      h.service.presence.update({ clientId: 'foreground', focused: false })
      await h.handlers.get('approval/request')[0](approval(), h.next)
      await h.handlers.get('user-questions/request')[0](question(), h.next)
      await flush()
      assert.equal(h.calls.attention.length, 0)
      assert.equal(h.calls.sound.length, 2)
      assert.equal(h.calls.toasts.length, 2)
      assert.equal(h.calls.toasts[0].silent, false)
    } finally {
      h.close()
    }
  }
})

for (const platform of ['win32', 'darwin']) {
  test(`${platform}: background approval, question waterfall and PTC use notification sound instead of the interaction cue`, async () => {
    const h = harness(platform)
    try {
      h.service.presence.update({ clientId: 'foreground', focused: false })
      await h.handlers.get('approval/request')[0](approval(), h.next)
      await h.handlers.get('user-questions/request')[0](question(), h.next)
      await flush()
      assert.equal(h.calls.attention.length, 0)
      assert.equal(h.calls.sound.length, 2)
      assert.equal(h.calls.toasts.length, 2)
      assert.equal(h.calls.toasts[0].silent, false)
      assert.equal(h.calls.toasts[1].silent, false)

      const payload = ptc('Proceed in the background?', 'q2')
      for (const event of ['tool/ptc-dispatch-start', 'tool/ptc-dispatch']) {
        await h.handlers.get(event)[0](payload)
      }
      await flush()
      assert.equal(h.calls.attention.length, 0)
      assert.equal(h.calls.sound.length, 3)
      assert.equal(h.calls.toasts.length, 3)
      assert.equal(h.calls.toasts[2].silent, false)
    } finally {
      h.close()
    }
  })
}

test('foreground prompts never play notification sound when the interaction cue is disabled', async () => {
  for (const attention of [{ enabled: false }, { enabled: true, mode: 'none' }]) {
    const h = harness('win32', { attention })
    try {
      assert.equal(await h.handlers.get('approval/request')[0](approval(), h.next), 'delegated')
      await h.handlers.get('user-questions/request')[0](question(), h.next)
      await flush()
      assert.equal(h.calls.attention.length, 0)
      assert.equal(h.calls.sound.length, 0)
      assert.equal(h.calls.toasts.length, 0)
    } finally {
      h.close()
    }
  }
})

test('a prompt arriving after focus is lost switches from the cue to notification sound', async () => {
  const h = harness('win32')
  try {
    await h.handlers.get('approval/request')[0](approval(), h.next)
    await flush()
    assert.equal(h.calls.attention.length, 1)
    assert.equal(h.calls.sound.length, 0)
    assert.equal(h.calls.toasts.length, 0)

    h.service.lastCueAt = 0
    h.service.presence.update({ clientId: 'foreground', focused: false })
    await h.handlers.get('user-questions/request')[0](question('Still there?', 'q2'), h.next)
    await flush()
    assert.equal(h.calls.attention.length, 1)
    assert.equal(h.calls.sound.length, 1)
    assert.equal(h.calls.toasts.length, 1)
    assert.equal(h.calls.toasts[0].silent, false)
  } finally {
    h.close()
  }
})

test('the cue remains throttled per burst and plugins off never install listeners', async () => {
  const h = harness('win32')
  try {
    await h.handlers.get('approval/request')[0](approval('bash'), h.next)
    h.service.lastCueAt = Date.now()
    await h.handlers.get('approval/request')[0](approval('edit'), h.next)
    await h.handlers.get('user-questions/request')[0](question('Different question?', 'q9'), h.next)
    await flush()
    assert.equal(h.calls.attention.length, 1)
    h.service.lastCueAt = Date.now() - 801
    await h.handlers.get('user-questions/request')[0](question('After cooldown?', 'q10'), h.next)
    await flush()
    assert.equal(h.calls.attention.length, 2)
  } finally {
    h.close()
  }
  const off = harness('win32', { enabled: false })
  try {
    assert.equal(off.handlers.get('approval/request'), undefined)
    assert.equal(off.handlers.get('user-questions/request'), undefined)
  } finally {
    off.close()
  }
})

test('macOS repair resolves the active DSH profile from profileContext', {
  skip: process.platform !== 'darwin',
}, async () => {
  const originalRepair = MacLifecycleController.prototype.repair
  const repairs = []
  MacLifecycleController.prototype.repair = async function (options) {
    repairs.push(options)
    return { ok: true }
  }
  try {
    const h = harness('darwin', {}, { profileContext: { name: 'web' } })
    try {
      assert.deepEqual(await h.originalNotifier.repairProtocol(), { ok: true })
    } finally {
      h.close()
    }
    assert.equal(repairs.length, 1)
    assert.equal(repairs[0].profile, 'web')
    assert.equal(repairs[0].allowWhileRunning, true)
  } finally {
    MacLifecycleController.prototype.repair = originalRepair
  }
})
