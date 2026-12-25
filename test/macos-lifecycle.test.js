import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import net from 'node:net'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PROTOCOL_VERSION, createNotificationAgent, defaultDelivery, interactiveOutcome, isDirectEntry, notificationArgs,
} from '../assets/macos-notification-agent.mjs'
import {
  MacLifecycleController, NOTIFICATION_BUNDLE_ID, NOTIFICATION_ICON_FILE, brandNotificationApp,
  desktopResourcesRoots, locateTerminalNotifierApp, nodeRuntimeCandidates, resolveNodeRuntime,
} from '../lib/macos-lifecycle.js'
import { MacServiceClient, ManagedMacNotifier, SERVICE_LABEL, launchAgentPlistPath, macStateRoot } from '../lib/macos-service.js'
import { digestDirectory, digestPayloadFiles, sha256 } from '../lib/lifecycle-core.js'
import { LifecycleError } from '../lib/lifecycle.js'

const PACKAGE = '@honorshine/dsh-desktop-notify'

test('managed agent recognizes its direct entry through the current-path link', async (t) => {
  const h = await harness(t)
  const source = fileURLToPath(new URL('../assets/macos-notification-agent.mjs', import.meta.url))
  const realDirectory = path.join(h.root, 'real-assets')
  mkdirSync(realDirectory)
  const realEntry = path.join(realDirectory, 'macos-notification-agent.mjs')
  cpSync(source, realEntry)
  const linkedDirectory = path.join(h.root, 'linked-assets')
  symlinkSync(realDirectory, linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(isDirectEntry(path.join(linkedDirectory, 'macos-notification-agent.mjs'), realEntry), true)
  assert.equal(isDirectEntry(realEntry, realEntry), true)
  assert.equal(isDirectEntry(path.join(h.root, 'unrelated.mjs'), realEntry), false)
})

test('managed helper discovery supports the node-notifier 12 compact bundle and legacy layout', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-notifier-layout-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const modern = path.join(root, 'modern', 'node_modules', 'node-notifier')
  const modernApp = path.join(modern, 'vendor', 'mac.noindex', 'terminal-notifier.app')
  mkdirSync(modernApp, { recursive: true })
  assert.equal(locateTerminalNotifierApp(path.join(modern, 'package.json')), modernApp)
  const legacy = path.join(root, 'legacy', 'node-notifier')
  const legacyApp = path.join(legacy, 'vendor', 'terminal-notifier.app')
  mkdirSync(legacyApp, { recursive: true })
  assert.equal(locateTerminalNotifierApp(path.join(legacy, 'package.json')), legacyApp)
  mkdirSync(path.join(root, 'missing', 'vendor'), { recursive: true })
  assert.equal(locateTerminalNotifierApp(path.join(root, 'missing', 'package.json')), undefined)
})

test('macOS runtime discovery selects the standalone DSH Desktop Node, never Electron', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-discovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const resources = path.join(root, 'DeepSeek Harness.app', 'Contents', 'Resources')
  const executable = path.join(root, 'DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness')
  const installDir = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
  const bundled = path.join(resources, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node')
  mkdirSync(path.dirname(executable), { recursive: true })
  mkdirSync(path.join(resources, 'app.asar'), { recursive: true })
  mkdirSync(path.dirname(bundled), { recursive: true })
  writeFileSync(executable, 'electron')
  chmodSync(executable, 0o755)
  writeFileSync(bundled, 'standalone node')
  chmodSync(bundled, 0o755)
  const env = { DSH_INSTALL_DIR: installDir, DSH_NODE_EXECUTABLE: executable, PATH: path.join(root, 'no-path') }
  const options = { execPath: executable, isElectron: true }
  assert.deepEqual(desktopResourcesRoots(env, options), [resources])
  assert.equal(nodeRuntimeCandidates(env, options)[0], bundled)
  assert.equal(nodeRuntimeCandidates(env, options).includes(executable), false)

  const calls = []
  const result = await resolveNodeRuntime({
    env, ...options,
    runner: async (file, args) => { calls.push([file, args]); return { ok: true, stdout: 'v24.22.3\n' } },
  })
  assert.equal(result.path, realpathSync(bundled))
  assert.equal(result.version, 'v24.22.3')
  assert.deepEqual(calls, [[realpathSync(bundled), ['--version']]])

  const electronCalls = []
  await assert.rejects(resolveNodeRuntime({
    env, ...options, configured: executable,
    runner: async (...args) => { electronCalls.push(args); return { ok: true, stdout: 'v26.0.0' } },
  }), (error) => error.code === 'runtime-invalid' && /Electron app binary/u.test(error.message))
  assert.deepEqual(electronCalls, [])
})

test('macOS runtime discovery rejects old Node and missing explicit overrides', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-version-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const old = path.join(root, 'old-node')
  const current = path.join(root, 'node')
  for (const file of [old, current]) {
    writeFileSync(file, 'fake node')
    chmodSync(file, 0o755)
  }
  const calls = []
  const result = await resolveNodeRuntime({
    env: { PATH: root }, execPath: old, isElectron: false,
    runner: async (file) => {
      calls.push(file)
      return { ok: true, stdout: file === realpathSync(old) ? 'v20.19.0\n' : 'v24.22.3\n' }
    },
  })
  assert.equal(result.path, realpathSync(current))
  assert.deepEqual(calls, [realpathSync(old), realpathSync(current)])
  await assert.rejects(resolveNodeRuntime({
    env: {}, configured: path.join(root, 'missing-node'), isElectron: false, execPath: current,
    runner: async () => ({ ok: true, stdout: 'v24.22.3' }),
  }), (error) => error.code === 'runtime-invalid' && /DSH_NOTIFY_NODE/u.test(error.message))
})

class FakeLaunchd {
  loaded = false
  active
  calls = []
  fail = new Set()
  controller
  deliveries = []
  deliveryResult = { sent: true }

  async stop() {
    if (this.active) await this.active.close()
    this.active = undefined
    this.loaded = false
  }

  async start() {
    const dir = this.controller.generationsPath && existsSync(this.controller.currentPath)
      ? path.join(this.controller.generationsPath, path.basename(realpathSync.native(this.controller.currentPath)))
      : undefined
    if (dir === undefined) throw new Error('current generation missing')
    const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    this.active = await createNotificationAgent({
      secret: readFileSync(path.join(this.controller.stateRoot, 'secret.key')),
      generation: manifest.generation, stateRoot: this.controller.stateRoot,
      protocolVersion: manifest.protocol,
      deliver: async (payload) => { this.deliveries.push(payload); return this.deliveryResult },
    })
    this.loaded = true
  }

  run = async (args) => {
    this.calls.push(args[0])
    if (this.fail.has(args[0])) return { ok: false, code: 1, stderr: 'injected failure' }
    if (args[0] === 'print') return this.loaded ? { ok: true, stdout: 'state = running' } : { ok: false, code: 113, stderr: 'Could not find service' }
    if (args[0] === 'bootout') { if (!this.loaded) return { ok: false, code: 3, stderr: 'not loaded' }; await this.stop(); return { ok: true } }
    if (args[0] === 'bootstrap') {
      if (this.loaded || !existsSync(args[2])) return { ok: false, code: 1, stderr: 'bootstrap rejected' }
      try { await this.start(); return { ok: true } } catch (error) { return { ok: false, code: 1, stderr: error.message } }
    }
    if (args[0] === 'kickstart') {
      if (!this.loaded) return { ok: false, code: 3, stderr: 'not loaded' }
      await this.stop()
      try { await this.start(); return { ok: true } } catch (error) { return { ok: false, code: 1, stderr: error.message } }
    }
    return { ok: false, code: 2, stderr: 'unexpected launchctl command' }
  }
}

function packageAt(root, profile, version, extra = {}) {
  const dir = path.join(root, 'dsh-home', 'profiles', profile, 'node_modules', ...PACKAGE.split('/'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: PACKAGE, version, ...extra }))
  return dir
}

async function harness(t, options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-macos-lifecycle-'))
  t.after(async () => { await launchd.stop(); rmSync(root, { recursive: true, force: true }) })
  const env = { HOME: root, DSH_HOME: path.join(root, 'dsh-home') }
  const stateRoot = macStateRoot(env)
  const launchd = new FakeLaunchd()
  mkdirSync(path.join(stateRoot, 'generations'), { recursive: true })
  writeFileSync(path.join(stateRoot, 'secret.key'), randomBytes(32))
  const events = []
  const dsh = async (args) => {
    events.push(args.join(':'))
    const action = args.at(-2)
    const profile = args[2]
    const spec = args.at(-1)
    const target = path.join(root, 'dsh-home', 'profiles', profile, 'node_modules', ...PACKAGE.split('/'))
    if (action === 'add') {
      if (dsh.failAdd > 0) { dsh.failAdd -= 1; return { ok: false, stderr: 'injected add failure' } }
      let version = spec
      if (existsSync(path.join(spec, 'package.json'))) version = JSON.parse(readFileSync(path.join(spec, 'package.json'), 'utf8')).version
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
      if (existsSync(path.join(spec, 'package.json'))) cpSync(spec, target, { recursive: true, dereference: false })
      else {
        mkdirSync(target, { recursive: true })
        writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: PACKAGE, version }))
      }
      return { ok: true, stdout: '' }
    }
    if (action === 'remove') {
      if (dsh.failRemove > 0) {
        dsh.failRemove -= 1
        if (existsSync(target)) rmSync(target, { recursive: true, force: true })
        return { ok: false, stderr: 'injected remove failure after deleting package' }
      }
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
      return { ok: true, stdout: '' }
    }
    return { ok: false, stderr: 'unexpected dsh arguments' }
  }
  dsh.failAdd = 0
  dsh.failRemove = 0
  const preparePayload = async (version) => {
    const generation = randomUUID()
    const staging = path.join(stateRoot, 'generations', `.stage-${generation}`)
    const final = path.join(stateRoot, 'generations', generation)
    if (!existsSync(path.join(stateRoot, 'secret.key'))) writeFileSync(path.join(stateRoot, 'secret.key'), randomBytes(32))
    mkdirSync(path.join(staging, 'runtime'), { recursive: true })
    mkdirSync(path.join(staging, 'assets'), { recursive: true })
    mkdirSync(path.join(staging, 'terminal-notifier.app', 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(path.join(staging, 'runtime', 'node'), 'test runtime')
    writeFileSync(path.join(staging, 'assets', 'macos-notification-agent.mjs'), 'test agent')
    writeFileSync(path.join(staging, 'terminal-notifier.app', 'Contents', 'MacOS', 'terminal-notifier'), `test helper ${version}`)
    const manifest = { v: 1, protocol: PROTOCOL_VERSION, generation, version, createdAt: new Date().toISOString(), payloadSha256: digestPayloadFiles(staging) }
    writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest))
    renameSync(staging, final)
    return { generation, manifest }
  }
  const healthOptions = options.useDefaultHealth ? {} : { healthAttempts: 1, healthDelayMs: 0 }
  const launchServicesCalls = []
  const launchServices = async (args) => {
    launchServicesCalls.push(args)
    return { ok: true, code: 0, stdout: '', stderr: '' }
  }
  const controller = new MacLifecycleController({
    env, stateRoot, plistPath: launchAgentPlistPath(env), runner: launchd.run, dsh, preparePayload,
    isHostRunning: async () => false, ...healthOptions, retryDelayMs: 0,
    pingTimeoutMs: 300, legacyAdapters: options.legacyAdapters ?? [], launchServices,
  })
  launchd.controller = controller
  t.after(async () => { await launchd.stop() })
  return { root, env, stateRoot, controller, launchd, dsh, events, preparePayload, launchServices, launchServicesCalls }
}

test('macOS lifecycle uses the installed DSH CLI even when dsh is not on PATH', async (t) => {
  const h = await harness(t)
  const resources = path.join(h.root, 'DeepSeek Harness.app', 'Contents', 'Resources')
  const cli = path.join(resources, 'runtime', 'cli', 'bin', 'dsh')
  mkdirSync(path.dirname(cli), { recursive: true })
  writeFileSync(cli, '#!/bin/sh\n')
  chmodSync(cli, 0o755)
  const source = path.join(h.root, 'source-package')
  mkdirSync(source)
  writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: PACKAGE, version: '4.1.0-rc.4' }))
  const env = {
    ...h.env,
    DSH_INSTALL_DIR: path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'),
    PATH: path.join(h.root, 'empty-path'),
  }
  const calls = []
  const controller = new MacLifecycleController({
    env, stateRoot: h.stateRoot, plistPath: launchAgentPlistPath(env), runner: h.launchd.run,
    commandRunner: async (command, args, timeout) => { calls.push([command, args, timeout]); return await h.dsh(args) },
    preparePayload: h.preparePayload, isHostRunning: async () => false, healthAttempts: 1, healthDelayMs: 0,
    retryDelayMs: 0, pingTimeoutMs: 300, launchServices: h.launchServices,
  })
  h.launchd.controller = controller
  const result = await controller.install('install', { profile: 'desktop', spec: source, expectedVersion: '4.1.0-rc.4' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [[cli, ['plugin', '--profile', 'desktop', 'add', source], 300_000]])
})

function rawExchange(port, value) {
  return new Promise((resolve, reject) => {
    let data = ''
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.write(`${JSON.stringify(value)}\n`))
    socket.on('error', reject)
    socket.on('data', (chunk) => { data += chunk })
    socket.on('end', () => resolve(JSON.parse(data)))
  })
}

function signedRequest(secret, overrides = {}) {
  const value = { v: PROTOCOL_VERSION, id: randomUUID(), ts: Date.now(), nonce: randomBytes(16).toString('hex'), method: 'ping', payload: {}, ...overrides }
  const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
  const text = `${value.v}\n${value.id}\n${value.ts}\n${value.nonce}\n${value.method}\n${digest(value.payload)}`
  value.hmac = createHmac('sha256', secret).update(text).digest('hex')
  return value
}

test('managed IPC authenticates requests and responses and rejects replay', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-'))
  const secret = randomBytes(32)
  const delivered = []
  const agent = await createNotificationAgent({
    secret, generation: 'generation-test-1', stateRoot: root,
    deliver: async (payload) => { delivered.push(payload); return { sent: true } },
  })
  writeFileSync(path.join(root, 'secret.key'), secret)
  t.after(async () => { await agent.close(); rmSync(root, { recursive: true, force: true }) })
  const client = new MacServiceClient({ stateRoot: root, timeoutMs: 1000 })
  const ping = await client.ping()
  assert.equal(ping.generation, 'generation-test-1')
  assert.equal(ping.protocol, PROTOCOL_VERSION)
  assert.equal((await client.notify({ title: '标题', message: '正文', group: 'a-1', sound: 'Glass', activate: 'com.example.app' })).sent, true)
  assert.deepEqual(delivered[0], { method: 'notify', title: '标题', message: '正文', group: 'a-1', sound: 'Glass', activate: 'com.example.app' })

  const valid = signedRequest(secret)
  assert.equal((await rawExchange(agent.ready.port, valid)).ok, true)
  const replay = await rawExchange(agent.ready.port, valid)
  assert.equal(replay.ok, false)
  assert.equal(replay.result.error, 'replayed-request')
  const badMac = signedRequest(secret)
  badMac.hmac = '0'.repeat(64)
  assert.equal((await rawExchange(agent.ready.port, badMac)).result.error, 'unauthorized')
  assert.equal((await rawExchange(agent.ready.port, signedRequest(secret, { ts: Date.now() - 60_000 }))).result.error, 'stale-request')
  const badMethod = signedRequest(secret, { method: 'execute' })
  assert.equal((await rawExchange(agent.ready.port, badMethod)).result.error, 'unsupported-method')
  assert.equal(delivered.length, 1)
})

test('agent keeps the response socket open while an interactive action is pending', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-pending-'))
  const secret = randomBytes(32)
  writeFileSync(path.join(root, 'secret.key'), secret)
  const agent = await createNotificationAgent({
    secret, generation: 'generation-test-1', stateRoot: root,
    deliver: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5300))
      return { sent: true, outcome: { reason: 'timeout' } }
    },
  })
  t.after(async () => { await agent.close(); rmSync(root, { recursive: true, force: true }) })
  const client = new MacServiceClient({ stateRoot: root, timeoutMs: 7000 })

  const result = await client.notify({
    title: '审批', message: '等待用户操作', group: 'pending-1',
    actions: [{ id: 'reject', label: '拒绝' }], timeoutSeconds: 5,
  })
  assert.deepEqual(result, { sent: true, outcome: { reason: 'timeout' } })
})

test('agent delivery uses fixed executable and rejects option injection', () => {
  const binary = '/managed/terminal-notifier'
  const command = notificationArgs({ method: 'notify', title: '--execute', message: '-group', group: 'desktop-1', sound: 'Glass', activate: 'com.example.dsh' }, binary)
  assert.equal(command.executable, binary)
  assert.deepEqual(command.args.slice(0, 4), ['-title', '--execute', '-message', '-group'])
  assert.equal(command.args.includes('-execute'), false)
  assert.throws(() => notificationArgs({ method: 'notify', title: 'x', message: 'y', sound: '$(touch /tmp/pwned)' }, binary), /invalid-sound/u)
  assert.throws(() => notificationArgs({ method: 'notify', title: 'x', message: 'bad\0value' }, binary), /invalid-text/u)
  assert.throws(() => notificationArgs({ method: 'notify', title: 'x', message: 'y', group: '../../x' }, binary), /invalid-group/u)
  assert.throws(() => notificationArgs({ method: 'execute', command: '/bin/sh' }, binary), /unsupported-payload/u)
})

test('agent envelope owns the operation and an old instance cannot remove a newer ready record', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-agent-wrapper-'))
  const secret = randomBytes(32)
  const delivered = []
  writeFileSync(path.join(root, 'secret.key'), secret)
  const make = (generation) => createNotificationAgent({
    secret, generation, stateRoot: root,
    deliver: async (payload) => { delivered.push(payload); return { sent: true } },
  })
  const first = await make('generation-test-1')
  const client = new MacServiceClient({ stateRoot: root, timeoutMs: 1000 })
  const disguised = signedRequest(secret, {
    method: 'notify', payload: { method: 'clear', title: '标题', message: '正文', group: 'wrapped-1' },
  })
  assert.equal((await rawExchange(first.ready.port, disguised)).ok, true)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].method, 'notify')
  assert.equal(delivered[0].group, 'wrapped-1')
  assert.equal((await rawExchange(first.ready.port, signedRequest(secret, { method: 'notify', payload: [] }))).ok, false)
  const second = await make('generation-test-2')
  t.after(async () => {
    await first.close()
    await second.close()
    rmSync(root, { recursive: true, force: true })
  })
  const readyPath = path.join(root, 'run', 'ready.json')
  await first.close()
  assert.equal(JSON.parse(readFileSync(readyPath, 'utf8')).instance, second.ready.instance)
  assert.equal((await client.ping()).instance, second.ready.instance)
  await second.close()
  assert.equal(existsSync(readyPath), false)
})

test('macOS lifecycle installs, serves notifications, updates by kickstart, repairs and uninstalls', async (t) => {
  const h = await harness(t)
  const c = h.controller
  assert.equal((await c.status()).service.state, 'absent')
  const installed = await c.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  assert.equal(installed.registration, 'managed-launch-agent')
  const first = await c.status()
  assert.equal(first.ok, true)
  assert.equal(first.service.version, '1.0.0')
  const plist = launchAgentPlistPath(h.env)
  assert.equal(existsSync(plist), true)
  assert.match(readFileSync(plist, 'utf8'), new RegExp(SERVICE_LABEL, 'u'))
  assert.equal(readFileSync(plist, 'utf8').includes('secret.key'), false)
  assert.equal(h.events.indexOf('plugin:--profile:work:add:1.0.0') < h.launchd.calls.indexOf('bootstrap'), true)

  const client = new MacServiceClient({ stateRoot: h.stateRoot, timeoutMs: 1000 })
  await client.notify({ title: '安全测试', message: '通知正文', group: 'test-1' })
  assert.equal(h.launchd.deliveries.at(-1).title, '安全测试')
  assert.equal((await c.repair({ profile: 'work' })).skipped, true)

  await h.launchd.stop()
  assert.equal((await c.status()).service.state, 'degraded')
  assert.equal((await c.repair({ profile: 'work' })).repaired, true)
  assert.equal((await c.status()).healthy, undefined)
  assert.equal((await c.status()).ok, true)

  const plistHash = sha256(readFileSync(plist))
  const bootsBefore = h.launchd.calls.filter((name) => name === 'bootstrap').length
  const updated = await c.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' })
  assert.notEqual(updated.generation, installed.generation)
  assert.equal(updated.skipped, false)
  assert.equal(sha256(readFileSync(plist)), plistHash)
  assert.equal(h.launchd.calls.filter((name) => name === 'bootstrap').length, bootsBefore)
  assert.equal(h.launchd.calls.includes('kickstart'), true)
  assert.equal((await c.status()).service.version, '2.0.0')

  const removed = await c.uninstall({ profile: 'work' })
  assert.equal(removed.attempts, 1)
  assert.equal((await c.status()).service.state, 'absent')
  assert.equal(existsSync(path.join(h.stateRoot, 'generations')), true)
  assert.equal(readdirNames(path.join(h.stateRoot, 'generations')).length, 0)
})

test('macOS fresh install and update use the installed version when expectedVersion is omitted', async (t) => {
  const h = await harness(t)
  const c = h.controller
  const installed = await c.install('install', { profile: 'work', spec: '1.0.0' })
  assert.equal(installed.version, '1.0.0')
  assert.equal((await c.status()).service.version, '1.0.0')
  const updated = await c.install('update', { profile: 'work', spec: '2.0.0' })
  assert.equal(updated.version, '2.0.0')
  assert.equal((await c.status()).service.version, '2.0.0')
  const manifest = JSON.parse(readFileSync(path.join(h.stateRoot, 'generations', updated.generation, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, '2.0.0')
})

test('macOS expectedVersion mismatch rolls back fresh install or update', async (t) => {
  const h = await harness(t)
  const c = h.controller
  const packageDir = path.join(h.root, 'dsh-home', 'profiles', 'work', 'node_modules', ...PACKAGE.split('/'))
  await assert.rejects(
    c.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '3.0.0' }),
    (error) => error.code === 'wrong-installed-version' && error.detail.rollback.ok,
  )
  assert.equal(existsSync(packageDir), false)
  assert.equal((await c.status()).service.state, 'absent')
  assert.equal(existsSync(launchAgentPlistPath(h.env)), false)

  await c.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  await assert.rejects(
    c.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '1.0.0' }),
    (error) => error.code === 'wrong-installed-version' && error.detail.rollback.ok,
  )
  const restored = await c.status()
  assert.equal(restored.ok, true)
  assert.equal(restored.service.version, '1.0.0')
})

test('macOS lifecycle keeps polling through a Gatekeeper-delayed first launch', async (t) => {
  const h = await harness(t, { useDefaultHealth: true })
  h.controller.sleep = async () => {}
  const actualPing = h.controller.client.ping.bind(h.controller.client)
  let coldStartFailures = 18
  let attempts = 0
  h.controller.client.ping = async () => {
    attempts += 1
    if (coldStartFailures > 0) {
      coldStartFailures -= 1
      throw new Error('service unavailable during first-launch scan')
    }
    return actualPing()
  }

  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  assert.equal(installed.registration, 'managed-launch-agent')
  assert.equal(attempts, 19)
})

test('macOS rollback restores and health-checks a protocol 1 generation', async (t) => {
  const h = await harness(t)
  const first = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const manifestPath = path.join(h.stateRoot, 'generations', first.generation, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.protocol = 1
  writeFileSync(manifestPath, JSON.stringify(manifest))
  await h.launchd.stop()
  await h.launchd.start()
  assert.equal((await h.controller.status()).ok, true)

  h.launchd.fail.add('kickstart')
  await assert.rejects(
    h.controller.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' }),
    (error) => error.code === 'registration-not-confirmed',
  )
  assert.equal(h.launchd.loaded, true)
  const restored = await h.controller.status()
  assert.equal(restored.ok, true)
  assert.equal(restored.service.version, '1.0.0')
  assert.equal(restored.service.generation, first.generation)
})

test('custom notifier path keeps macOS notifications unavailable even while a service is healthy', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const blocked = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '/tmp/custom-notifier', activateBundleId: '' } }, stateRoot: h.stateRoot,
  })
  const capabilities = await blocked.capabilities()
  assert.equal(capabilities.available, false)
  assert.equal(capabilities.macos.customPathValid, false)
  assert.match(capabilities.error, /not used by the managed/u)
  assert.equal((await blocked.show({ title: 'blocked', body: 'must not deliver' })).reason, 'error')
  assert.equal(h.launchd.deliveries.length, 0)
  const allowed = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '', activateBundleId: '' } }, stateRoot: h.stateRoot,
  })
  assert.equal((await allowed.capabilities()).available, true)
})

function readdirNames(directory) {
  return existsSync(directory) ? readdirSync(directory) : []
}

test('legacy registration is detected, corrected and restored if new installation fails', async (t) => {
  let state = 'present'
  const actions = []
  const adapter = {
    detect: async () => ({ state, label: 'old-method-1' }),
    unregister: async () => { actions.push('legacy-unregister'); state = 'absent' },
    verifyAbsent: async () => state === 'absent',
    restore: async () => { actions.push('legacy-restore'); state = 'present' },
    verifyRestored: async () => state === 'present',
  }
  const h = await harness(t, { legacyAdapters: [adapter] })
  packageAt(h.root, 'work', '1.0.0')
  h.launchd.fail.add('bootstrap')
  await assert.rejects(h.controller.install('install', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' }), (error) => error.code === 'registration-not-confirmed')
  assert.equal(state, 'present')
  assert.deepEqual(actions, ['legacy-unregister', 'legacy-restore'])
  assert.equal(JSON.parse(readFileSync(path.join(h.root, 'dsh-home', 'profiles', 'work', 'node_modules', ...PACKAGE.split('/'), 'package.json'), 'utf8')).version, '1.0.0')
  assert.equal(existsSync(launchAgentPlistPath(h.env)), false)

  h.launchd.fail.delete('bootstrap')
  const installed = await h.controller.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' })
  assert.equal(installed.corrected, true)
  assert.equal(state, 'absent')
  assert.equal((await h.controller.status()).service.version, '2.0.0')
})

test('uninstall retries up to three attempts and restores registration before retry', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  h.dsh.failRemove = 1
  const result = await h.controller.uninstall({ profile: 'work' })
  assert.equal(result.attempts, 2)
  assert.equal(h.dsh.failRemove, 0)
  assert.equal(h.launchd.calls.filter((name) => name === 'bootout').length >= 2, true)
  assert.equal((await h.controller.status()).service.state, 'absent')
})

test('exhausted uninstall restores previous state and reports exhausted error', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  h.dsh.failRemove = 3
  await assert.rejects(h.controller.uninstall({ profile: 'work' }), (error) => error.code === 'uninstall-exhausted' && error.detail.attempts === 3)
  assert.equal(h.dsh.failRemove, 0)
  const status = await h.controller.status()
  assert.equal(status.ok, true)
  assert.equal(status.service.version, '1.0.0')
})

test('failed rollback persists recovery-required and recover restores old state', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  h.dsh.failRemove = 1
  h.dsh.failAdd = 1
  await assert.rejects(h.controller.uninstall({ profile: 'work' }), (error) => error.code === 'recovery-required')
  assert.equal((await h.controller.status()).pendingTransaction.phase, 'recovery-required')
  h.dsh.failRemove = 0
  const recovered = await h.controller.recover()
  assert.equal(recovered.ok, true)
  const status = await h.controller.status()
  assert.equal(status.ok, true)
  assert.equal(status.service.version, '1.0.0')
})

test('modified plist or generation is foreign and never removed by repair, update or uninstall', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  const plist = launchAgentPlistPath(h.env)
  writeFileSync(plist, `${readFileSync(plist, 'utf8')}\n<!-- untrusted -->`)
  const before = sha256(readFileSync(plist))
  await assert.rejects(h.controller.uninstall({ profile: 'work' }), (error) => error.code === 'foreign-registration')
  await assert.rejects(h.controller.install('update', { profile: 'work', spec: '2.0.0' }), (error) => error.code === 'foreign-registration')
  assert.equal(sha256(readFileSync(plist)), before)
  assert.equal(h.launchd.loaded, true)
  assert.equal((await h.controller.status()).service.state, 'foreign')
})

test('repair restores a missing owned plist and a failed repair leaves it absent with the old generation', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const c = h.controller
  const installed = await c.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const plist = launchAgentPlistPath(h.env)
  await h.launchd.stop()
  rmSync(plist)
  const missing = await c.status()
  assert.equal(missing.ok, false)
  assert.equal(missing.service.state, 'degraded')

  h.launchd.fail.add('bootstrap')
  await assert.rejects(c.repair({ profile: 'work' }), (error) => error.code === 'registration-not-confirmed')
  assert.equal(existsSync(plist), false)
  assert.equal(h.launchd.loaded, false)
  assert.equal(realpathSync.native(path.join(h.stateRoot, 'current')), realpathSync.native(path.join(h.stateRoot, 'generations', installed.generation)))
  assert.equal((await c.status()).service.state, 'degraded')

  h.launchd.fail.delete('bootstrap')
  const repaired = await c.repair({ profile: 'work' })
  assert.equal(repaired.repaired, true)
  assert.equal((await c.status()).ok, true)
  assert.equal(existsSync(plist), true)
})

test('failed same-version update restores package files that differ from the installed rollback backup', async (t) => {
  const h = await harness(t)
  const target = packageAt(h.root, 'work', '1.0.0')
  writeFileSync(path.join(target, 'original-only.txt'), 'previous package bytes')
  h.launchd.fail.add('bootstrap')
  await assert.rejects(h.controller.install('update', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' }), (error) => error.code === 'registration-not-confirmed')
  assert.equal(readFileSync(path.join(target, 'original-only.txt'), 'utf8'), 'previous package bytes')
  assert.equal(JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')).version, '1.0.0')
  assert.equal(h.launchd.loaded, false)
  assert.equal(readdirNames(path.join(h.stateRoot, 'generations')).length, 0)
})

test('recover cleans up a prepared generation when no mutation was journaled and rejects unsafe generation ids', async (t) => {
  const h = await harness(t)
  const prepared = await h.preparePayload('1.0.0')
  const transactions = path.join(h.stateRoot, 'transactions')
  const journal = path.join(transactions, 'journal.json')
  const tx = { id: randomUUID(), kind: 'install', phase: 'prepared', profile: 'work', steps: [], createdAt: new Date().toISOString(), activeGeneration: prepared.generation }
  writeFileSync(journal, JSON.stringify(tx))
  const recovered = await h.controller.recover()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.equal(existsSync(path.join(h.stateRoot, 'generations', prepared.generation)), false)

  const victim = path.join(h.stateRoot, 'do-not-remove')
  mkdirSync(victim)
  writeFileSync(path.join(victim, 'sentinel'), 'keep')
  writeFileSync(journal, JSON.stringify({ ...tx, id: randomUUID(), phase: 'prepared', activeGeneration: path.relative(path.join(h.stateRoot, 'generations'), victim) }))
  await assert.rejects(h.controller.recover(), (error) => error.code === 'journal-invalid')
  assert.equal(readFileSync(path.join(victim, 'sentinel'), 'utf8'), 'keep')
})

test('recover removes a switched-in generation before registration leaves the fresh repair absent', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const prepared = await h.preparePayload('1.0.0')
  const generationDir = path.join(h.stateRoot, 'generations', prepared.generation)
  symlinkSync(generationDir, h.controller.currentPath, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(realpathSync.native(h.controller.currentPath), realpathSync.native(generationDir))
  const journal = path.join(h.stateRoot, 'transactions', 'journal.json')
  const tx = {
    id: randomUUID(), kind: 'repair', phase: 'prepared', profile: 'work', steps: [], createdAt: new Date().toISOString(),
    activeGeneration: prepared.generation, registrationMutated: true,
  }
  writeFileSync(journal, JSON.stringify(tx))
  const recovered = await h.controller.recover()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.equal(existsSync(h.controller.currentPath), false)
  assert.equal(existsSync(generationDir), false)
  assert.equal((await h.controller.status()).service.state, 'absent')
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  assert.equal(installed.registration, 'managed-launch-agent')
  assert.equal((await h.controller.status()).ok, true)
})

test('recover refuses an active journal while DSH is running and leaves it untouched', async (t) => {
  const h = await harness(t)
  const prepared = await h.preparePayload('1.0.0')
  const generationDir = path.join(h.stateRoot, 'generations', prepared.generation)
  const journal = path.join(h.stateRoot, 'transactions', 'journal.json')
  const tx = {
    id: randomUUID(), kind: 'install', phase: 'prepared', profile: 'work', steps: [], createdAt: new Date().toISOString(), activeGeneration: prepared.generation,
  }
  const before = JSON.stringify(tx)
  writeFileSync(journal, before)
  let running = true
  h.controller.isHostRunning = async () => running
  await assert.rejects(h.controller.recover(), (error) => error.code === 'host-running')
  assert.equal(readFileSync(journal, 'utf8'), before)
  assert.equal(readFileSync(path.join(generationDir, 'manifest.json'), 'utf8').includes(prepared.generation), true)

  running = false
  const recovered = await h.controller.recover()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.equal(existsSync(generationDir), false)
})

test('macOS lifecycle errors use the same error class as the CLI', async (t) => {
  const h = await harness(t)
  h.controller.isHostRunning = async () => true
  await assert.rejects(
    h.controller.repair({ profile: 'work' }),
    (error) => error instanceof LifecycleError && error.code === 'host-running',
  )
})

test('macOS host detection refuses to run when process inspection fails', { skip: process.platform !== 'darwin' ? 'macOS host inspection uses /bin/ps' : false }, async (t) => {
  const h = await harness(t)
  const controller = new MacLifecycleController({
    env: h.env, stateRoot: h.stateRoot, plistPath: launchAgentPlistPath(h.env), runner: h.launchd.run,
    commandRunner: async () => { throw new Error('spawn EPERM') },
    dsh: h.dsh, preparePayload: h.preparePayload, healthAttempts: 1, healthDelayMs: 0, retryDelayMs: 0,
  })
  await assert.rejects(
    controller.repair({ profile: 'work' }),
    (error) => error instanceof LifecycleError && error.code === 'host-running',
  )
})

test('macOS rollback preserves a foreign plist that appears before registration restoration', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  const plist = launchAgentPlistPath(h.env)
  const originalDsh = h.dsh
  h.controller.dsh = async (args) => {
    if (args.includes('remove')) {
      writeFileSync(plist, 'FOREIGN-PLIST-DURING-UNINSTALL\n')
      return { ok: false, stderr: 'injected remove failure after foreign registration appeared' }
    }
    return await originalDsh(args)
  }
  await assert.rejects(h.controller.uninstall({ profile: 'work' }), (error) => (
    error.code === 'recovery-required' && /refusing to unregister an unrecognized registration/u.test(error.message)
  ))
  assert.equal(readFileSync(plist, 'utf8'), 'FOREIGN-PLIST-DURING-UNINSTALL\n')
  assert.equal(h.launchd.loaded, false)
  assert.equal((await h.controller.status()).service.state, 'foreign')

  // The foreign owner removes its own file; recover may then finish only the
  // recorded transaction and restore the original managed registration.
  rmSync(plist)
  h.controller.dsh = originalDsh
  const recovered = await h.controller.recover()
  assert.equal(recovered.ok, true)
  assert.equal(h.launchd.loaded, true)
  assert.equal((await h.controller.status()).service.state, 'registered')
})

test('macOS uninstall removes only UUID-named owned generations and preserves foreign entries', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.repair({ profile: 'work' })
  const generations = path.join(h.stateRoot, 'generations')
  const foreign = path.join(generations, 'foreign-cache')
  mkdirSync(foreign)
  writeFileSync(path.join(foreign, 'keep.txt'), 'not owned by the notification controller')
  await h.controller.uninstall({ profile: 'work' })
  assert.equal(readFileSync(path.join(foreign, 'keep.txt'), 'utf8'), 'not owned by the notification controller')
  assert.deepEqual(readdirNames(generations), ['foreign-cache'])
})

test('interactive notification arguments are bounded and preserve the raw labels', () => {
  const actions = [{ id: 'reject', label: '拒绝' }, { id: 'allow-once', label: '允许一次' }]
  assert.deepEqual(
    notificationArgs({ method: 'notify', title: '审批', message: '是否继续？', group: 'desk-1', actions, timeoutSeconds: 45 }, '/managed/terminal-notifier'),
    {
      executable: '/managed/terminal-notifier',
      args: ['-title', '审批', '-message', '是否继续？', '-group', 'desk-1', '-action', '拒绝', '-action', '允许一次', '-timeout', '45'],
    },
  )
  assert.throws(() => notificationArgs({
    method: 'notify', title: 't', message: 'm', group: 'g', actions: [{ id: 'same', label: 'A' }, { id: 'SAME', label: 'B' }], timeoutSeconds: 5,
  }, '/helper'), /invalid-actions/u)
  assert.throws(() => notificationArgs({ method: 'notify', title: 't', message: 'm', actions, timeoutSeconds: 5 }, '/helper'), /invalid-group/u)
  assert.throws(() => notificationArgs({ method: 'notify', title: 't', message: 'm', group: 'g', actions, timeoutSeconds: 4 }, '/helper'), /invalid-timeout/u)
  assert.throws(() => notificationArgs({ method: 'notify', title: 't', message: 'm', group: 'g', actions: [{ id: 'a', label: 'A,B' }], timeoutSeconds: 5 }, '/helper'), /invalid-actions/u)
  assert.equal(notificationArgs({ method: 'notify', title: 't', message: 'm' }, '/helper').args.includes('-action'), false)
})

test('interactive helper outcomes prefer exact action labels over reserved marker text', () => {
  const actions = [{ id: 'special', label: '@TIMEOUT' }, { id: 'reject', label: '拒绝' }]
  assert.deepEqual(interactiveOutcome(actions, '拒绝\n', 0), { reason: 'action', actionId: 'reject', label: '拒绝' })
  assert.deepEqual(interactiveOutcome(actions, '@TIMEOUT\n', 0), { reason: 'action', actionId: 'special', label: '@TIMEOUT' })
  assert.deepEqual(interactiveOutcome(actions, '@ACTIONCLICKED\n', 0), { reason: 'click' })
  assert.deepEqual(interactiveOutcome(actions, '@CLOSED\n', 0), { reason: 'dismissed' })
  assert.deepEqual(interactiveOutcome(actions, '', 6), { reason: 'timeout' })
  assert.equal(interactiveOutcome(actions, 'unrecognized', 0), undefined)
  assert.equal(interactiveOutcome(actions, '', 1), undefined)
})

function fakeChildProcess() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  return child
}

test('default macOS delivery resolves interactive actions, timeouts, dismissal and permission errors', async () => {
  const children = []
  const invocations = []
  const deliver = defaultDelivery('/managed/terminal-notifier', 16, (executable, args, options) => {
    const child = fakeChildProcess()
    children.push(child)
    invocations.push({ executable, args, options })
    return child
  })
  const request = {
    method: 'notify', title: '审批', message: '是否继续？', group: 'desk-action',
    actions: [{ id: 'reject', label: '拒绝' }], timeoutSeconds: 30,
  }
  const selected = deliver(request)
  assert.deepEqual(invocations.at(-1), {
    executable: '/managed/terminal-notifier',
    args: ['-title', '审批', '-message', '是否继续？', '-group', 'desk-action', '-action', '拒绝', '-timeout', '30'],
    options: { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  })
  children.at(-1).emit('exit', 0)
  const selectedLabel = Buffer.from('拒绝\n')
  children.at(-1).stdout.emit('data', selectedLabel.subarray(0, 2))
  children.at(-1).stdout.emit('data', selectedLabel.subarray(2))
  children.at(-1).emit('close', 0)
  assert.deepEqual(await selected, { sent: true, outcome: { reason: 'action', actionId: 'reject', label: '拒绝' } })

  const timedOut = deliver({ ...request, group: 'desk-timeout' })
  children.at(-1).emit('close', 6)
  assert.deepEqual(await timedOut, { sent: true, outcome: { reason: 'timeout' } })

  const dismissed = deliver({ ...request, group: 'desk-dismiss' })
  children.at(-1).stdout.emit('data', Buffer.from('@CLOSED\n'))
  children.at(-1).emit('close', 0)
  assert.deepEqual(await dismissed, { sent: true, outcome: { reason: 'dismissed' } })

  const denied = deliver({ ...request, group: 'desk-denied' })
  children.at(-1).stderr.emit('data', Buffer.from('Could not request notification permission: Notifications are not allowed for this application'))
  children.at(-1).emit('close', 3)
  await assert.rejects(denied, /notifications-not-authorized/u)

  const waiting = deliver({ ...request, group: 'desk-close' })
  const closed = deliver({ method: 'close', group: 'desk-close' })
  assert.deepEqual(await waiting, { sent: true, outcome: { reason: 'dismissed' } })
  assert.equal(children.at(-2).killed, true)
  children.at(-1).emit('close', 0)
  assert.deepEqual(await closed, { sent: true })
})

test('managed macOS notifier sends protocol 2 actions and validates action callbacks', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const notifier = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '', activateBundleId: '' }, sound: { mode: 'none', systemName: '' } },
    stateRoot: h.stateRoot,
  })
  const actions = [{ id: 'reject', label: '拒绝' }, { id: 'allow-once', label: '允许一次' }]
  let handle
  h.launchd.deliveryResult = { sent: true, outcome: { reason: 'action', actionId: 'reject', label: '拒绝' } }
  assert.deepEqual(await notifier.show({
    title: '审批', body: '是否继续？', actions, timeoutSeconds: 45, onHandle: (value) => { handle = value },
  }), { reason: 'action', actionId: 'reject', label: '拒绝' })
  const delivered = h.launchd.deliveries.at(-1)
  assert.deepEqual(delivered.actions, actions)
  assert.equal(delivered.timeoutSeconds, 45)
  assert.match(delivered.group, /^desktop-notify-/u)
  assert.equal(handle.group, delivered.group)

  h.launchd.deliveryResult = { sent: true, outcome: { reason: 'action', actionId: 'reject', label: '伪造标签' } }
  assert.deepEqual(await notifier.show({ title: '审批', body: '正文', actions }), { reason: 'unknown' })
  h.launchd.deliveryResult = { sent: true, outcome: { reason: 'dismissed' } }
  assert.deepEqual(await notifier.show({ title: '审批', body: '正文', actions }), { reason: 'dismissed' })
  h.launchd.deliveryResult = { sent: true }
  assert.deepEqual(await notifier.show({ title: '通知', body: '正文' }), { reason: 'sent' })
})

test('macOS lifecycle installs, restores and removes the user-visible consent helper', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const firstGeneration = path.join(h.stateRoot, 'generations', installed.generation, 'terminal-notifier.app')
  assert.equal(digestDirectory(helper), digestDirectory(firstGeneration))
  assert.equal(readFileSync(path.join(helper, 'Contents', 'MacOS', 'terminal-notifier'), 'utf8'), 'test helper 1.0.0')

  const updated = await h.controller.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' })
  assert.equal(updated.helperApp, helper)
  assert.equal(readFileSync(path.join(helper, 'Contents', 'MacOS', 'terminal-notifier'), 'utf8'), 'test helper 2.0.0')

  rmSync(helper, { recursive: true, force: true })
  const repaired = await h.controller.repair({ profile: 'work' })
  assert.equal(repaired.skipped, false)
  assert.equal(repaired.helperInstalled, true)
  assert.equal(readFileSync(path.join(helper, 'Contents', 'MacOS', 'terminal-notifier'), 'utf8'), 'test helper 2.0.0')

  const removed = await h.controller.uninstall({ profile: 'work' })
  assert.equal(removed.helperRemoved, true)
  assert.equal(existsSync(helper), false)
})

test('macOS helper branding writes a DSH identity and icon before re-signing', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-notifier-brand-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = path.join(root, 'helper.app')
  mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true })
  mkdirSync(path.join(app, 'Contents', '_CodeSignature'), { recursive: true })
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key><string>fr.julienxx.oss.terminal-notifier</string>\n<key>CFBundleName</key><string>terminal-notifier</string>\n<key>CFBundleIconFile</key><string>Terminal</string>\n</dict></plist>')
  writeFileSync(path.join(app, 'Contents', 'Resources', 'Terminal.icns'), 'old icon')
  writeFileSync(path.join(app, 'Contents', '_CodeSignature', 'CodeResources'), 'old signature')
  const icon = path.join(root, 'dsh.icns')
  writeFileSync(icon, 'dsh icon')
  const calls = []
  await brandNotificationApp(app, icon, async (executable, args) => { calls.push([executable, args]); return { ok: true } })
  const plist = readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8')
  assert.match(plist, /<key>CFBundleName<\/key><string>DeepSeek Harness<\/string>/u)
  assert.match(plist, /<key>CFBundleDisplayName<\/key>\s*<string>DeepSeek Harness<\/string>/u)
  assert.match(plist, new RegExp(`<key>CFBundleIdentifier</key><string>${NOTIFICATION_BUNDLE_ID}</string>`, 'u'))
  assert.match(plist, new RegExp(`<key>CFBundleIconFile</key><string>${NOTIFICATION_ICON_FILE}</string>`, 'u'))
  assert.equal(readFileSync(path.join(app, 'Contents', 'Resources', `${NOTIFICATION_ICON_FILE}.icns`), 'utf8'), 'dsh icon')
  assert.equal(existsSync(path.join(app, 'Contents', 'Resources', 'Terminal.icns')), false)
  assert.equal(existsSync(path.join(app, 'Contents', '_CodeSignature')), false)
  assert.equal(calls[0][0], '/usr/bin/codesign')
  assert.deepEqual(calls[0][1].slice(0, 4), ['--force', '--deep', '--sign', '-'])
  assert.deepEqual(calls[1][1].slice(0, 4), ['--verify', '--deep', '--strict', app])
})

test('macOS lifecycle registers the consent helper and unregisters helpers before removing them', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  const lifecycle = []
  h.controller.launchServices = async (args) => {
    h.launchServicesCalls.push(args)
    lifecycle.push({ args, exists: existsSync(args[1]) })
    return { ok: true, code: 0, stdout: '', stderr: '' }
  }
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const firstGeneration = path.join(h.stateRoot, 'generations', installed.generation, 'terminal-notifier.app')
  assert.equal(lifecycle.some(({ args, exists }) => args[0] === '-f' && args[1] === helper && exists), true)

  const updated = await h.controller.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' })
  const activeGeneration = path.join(h.stateRoot, 'generations', updated.generation, 'terminal-notifier.app')
  assert.equal(lifecycle.some(({ args, exists }) => args[0] === '-u' && args[1] === firstGeneration && exists), true)
  assert.equal(lifecycle.some(({ args }) => args[0] === '-u' && args[1] === activeGeneration), false)
  const replacement = lifecycle.filter(({ args }) => args[1] === helper)
  const unregister = replacement.findIndex(({ args }) => args[0] === '-u')
  const reregister = replacement.findIndex(({ args }, index) => index > unregister && args[0] === '-f')
  assert.equal(unregister >= 0, true)
  assert.equal(reregister > unregister, true)
  assert.equal(replacement[unregister].exists, true)
  assert.equal(replacement[reregister].exists, true)

  lifecycle.length = 0
  const removed = await h.controller.uninstall({ profile: 'work' })
  assert.equal(removed.helperRemoved, true)
  for (const app of [helper, firstGeneration, path.join(h.stateRoot, 'generations', installed.generation, 'terminal-notifier.app')]) {
    assert.equal(lifecycle.some(({ args, exists }) => args[0] === '-u' && args[1] === app && exists), true, app)
  }
})

test('completed recovery and repair finish inactive LaunchServices cleanup', async (t) => {
  const h = await harness(t)
  const c = h.controller
  const first = await c.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const updated = await c.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' })
  const firstHelper = path.join(h.stateRoot, 'generations', first.generation, 'terminal-notifier.app')
  const activeHelper = path.join(h.stateRoot, 'generations', updated.generation, 'terminal-notifier.app')
  const isUnregister = (generationHelper) => (args) => args[0] === '-u' && args[1] === generationHelper

  // Simulate a crash after the update committed: the normal cleanup never ran.
  h.launchServicesCalls.length = 0
  const recovered = await c.recover()
  assert.equal(recovered.reason, 'already-terminal')
  assert.equal(h.launchServicesCalls.some(isUnregister(firstHelper)), true)
  assert.equal(h.launchServicesCalls.some(isUnregister(activeHelper)), false)

  h.launchServicesCalls.length = 0
  assert.equal((await c.repair({ profile: 'work' })).skipped, true)
  assert.equal(h.launchServicesCalls.some(isUnregister(firstHelper)), true)
  assert.equal(h.launchServicesCalls.some(isUnregister(activeHelper)), false)

  // Healthy repair completed without storing activeGeneration in its journal.
  h.launchServicesCalls.length = 0
  assert.equal((await c.recover()).reason, 'already-terminal')
  assert.equal(h.launchServicesCalls.some(isUnregister(firstHelper)), true)
  assert.equal(h.launchServicesCalls.some(isUnregister(activeHelper)), false)
})

test('a failed update restores the previous notification helper after replacement', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app', 'Contents', 'MacOS', 'terminal-notifier')
  assert.equal(readFileSync(helper, 'utf8'), 'test helper 1.0.0')
  const step = h.controller.store.step.bind(h.controller.store)
  let fail = true
  h.controller.store.step = (tx, name, data) => {
    if (fail && name === 'completed') { fail = false; throw new Error('injected after helper replacement') }
    return step(tx, name, data)
  }
  h.launchServicesCalls.length = 0
  await assert.rejects(h.controller.install('update', { profile: 'work', spec: '2.0.0', expectedVersion: '2.0.0' }), (error) => error.code === 'update-failed')
  assert.equal(readFileSync(helper, 'utf8'), 'test helper 1.0.0')
  const helperApp = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  const registrations = h.launchServicesCalls.filter(([action, app]) => app === helperApp)
  const unregistered = registrations.findIndex(([action]) => action === '-u')
  assert.equal(unregistered >= 0, true)
  assert.equal(registrations.slice(unregistered + 1).some(([action]) => action === '-f'), true)
  const status = await h.controller.status()
  assert.equal(status.ok, true)
  assert.equal(status.service.version, '1.0.0')
  assert.equal(status.service.generation, installed.generation)
})

test('a failed first install removes the newly installed consent helper during rollback', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  const step = h.controller.store.step.bind(h.controller.store)
  let fail = true
  h.controller.store.step = (tx, name, data) => {
    if (fail && name === 'completed') { fail = false; throw new Error('injected after helper installation') }
    return step(tx, name, data)
  }
  h.launchServicesCalls.length = 0
  await assert.rejects(h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' }), (error) => error.code === 'install-failed')
  assert.equal(existsSync(helper), false)
  assert.equal(h.launchServicesCalls.some(([action, app]) => action === '-u' && app === helper), true)
  assert.equal((await h.controller.status()).service.state, 'absent')
})

test('macOS helper install adopts an identical copy and refuses to overwrite a foreign app', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const saved = path.join(h.root, 'saved-helper.app')
  cpSync(helper, saved, { recursive: true })
  await h.controller.uninstall({ profile: 'work' })
  assert.equal(existsSync(helper), false)
  cpSync(saved, helper, { recursive: true })
  const again = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  assert.equal(again.helperApp, helper)
  assert.equal(readFileSync(path.join(helper, 'Contents', 'MacOS', 'terminal-notifier'), 'utf8'), 'test helper 1.0.0')

  // A copy the controller cannot recognize is user data, even if it lives at
  // the path where the controller normally installs its consent anchor.
  await h.controller.uninstall({ profile: 'work' })
  mkdirSync(path.dirname(helper), { recursive: true })
  cpSync(saved, helper, { recursive: true })
  writeFileSync(path.join(helper, 'user-owned.txt'), 'keep')
  await assert.rejects(h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' }), (error) => error.code === 'helper-install-conflict')
  assert.equal(readFileSync(path.join(helper, 'user-owned.txt'), 'utf8'), 'keep')
  assert.equal((await h.controller.status()).service.state, 'absent')
  assert.equal(h.launchd.loaded, false)
})

test('macOS uninstall preserves a modified user-visible helper', async (t) => {
  const h = await harness(t)
  packageAt(h.root, 'work', '1.0.0')
  await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const helper = path.join(h.root, 'Applications', 'DSH Desktop Notify.app')
  writeFileSync(path.join(helper, 'user-owned.txt'), 'keep')
  h.launchServicesCalls.length = 0
  const removed = await h.controller.uninstall({ profile: 'work' })
  assert.equal(removed.helperRemoved, false)
  assert.equal(readFileSync(path.join(helper, 'user-owned.txt'), 'utf8'), 'keep')
  assert.equal(h.launchServicesCalls.some(([action, app]) => action === '-u' && app === helper), false)
})

test('in-app macOS repair refreshes LaunchServices registration without closing the host', async (t) => {
  const h = await harness(t)
  const installed = await h.controller.install('install', { profile: 'work', spec: '1.0.0', expectedVersion: '1.0.0' })
  const firstHelper = path.join(h.stateRoot, 'generations', installed.generation, 'terminal-notifier.app')
  h.controller.isHostRunning = async () => true

  await assert.rejects(
    h.controller.repair({ profile: 'work' }),
    (error) => error.code === 'host-running',
  )
  h.launchServicesCalls.length = 0
  const healthy = await h.controller.repair({ profile: 'work', allowWhileRunning: true })
  assert.equal(healthy.skipped, true)
  assert.equal(h.launchServicesCalls.some(([action, app]) => action === '-f' && app === firstHelper), true)

  await h.launchd.stop()
  assert.equal((await h.controller.status()).service.state, 'degraded')
  h.launchServicesCalls.length = 0
  const degraded = await h.controller.repair({ profile: 'work', allowWhileRunning: true })
  assert.equal(degraded.repaired, true)
  assert.equal(h.launchd.loaded, true)
  assert.equal(h.launchServicesCalls.some(([action, app]) => action === '-f' && app === firstHelper), true)

  h.controller.isHostRunning = async () => false
  await h.controller.uninstall({ profile: 'work' })
  packageAt(h.root, 'work', '1.0.0')
  h.controller.isHostRunning = async () => true
  h.launchServicesCalls.length = 0
  const rebuilt = await h.controller.repair({ profile: 'work', allowWhileRunning: true })
  assert.equal(rebuilt.repaired, true)
  const rebuiltHelper = path.join(h.stateRoot, 'generations', rebuilt.generation, 'terminal-notifier.app')
  assert.equal(h.launchServicesCalls.some(([action, app]) => action === '-f' && app === rebuiltHelper), true)
})

test('managed macOS notifier delegates settings-page repair with the DSH profile', async () => {
  const calls = []
  const notifier = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '', activateBundleId: '' } },
    profile: 'work',
    lifecycleController: {
      repair: async (options) => { calls.push(options); return { ok: true, repaired: true } },
    },
  })
  assert.deepEqual(await notifier.repairProtocol(), { ok: true, repaired: true })
  assert.deepEqual(calls, [{ profile: 'work', allowWhileRunning: true }])

  const coded = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '', activateBundleId: '' } },
    lifecycleController: {
      repair: async () => { throw Object.assign(new Error('managed helper missing'), { code: 'helper-missing' }) },
    },
  })
  assert.deepEqual(await coded.repairProtocol(), {
    ok: false, code: 'helper-missing', error: 'managed helper missing',
  })

  const plain = new ManagedMacNotifier({
    config: { macos: { customNotifierPath: '', activateBundleId: '' } },
    lifecycleController: { repair: async () => { throw 'plain failure' } },
  })
  assert.deepEqual(await plain.repairProtocol(), {
    ok: false, code: 'repair-failed', error: 'plain failure',
  })
})
