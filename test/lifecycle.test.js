import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  LifecycleController, LifecycleError, classifySnapshot, defaultProfileRoot, desiredProtocolCommand,
  nativeBroker, previousProtocolCommand,
} from '../lib/lifecycle.js'
import { powershellPath, wscriptPath } from '../lib/winrt-paths.js'
import { ProtocolCoordinator } from '../lib/protocol.js'

// This entire suite exercises the Windows registry, wscript and PowerShell
// registration. The native macOS lifecycle has its own cross-platform tests.
const test = process.platform === 'win32'
  ? nodeTest
  : (name, fn) => nodeTest(name, { skip: 'Windows-only lifecycle tests' }, fn)

const PACKAGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PACKAGE_NAME = '@honorshine/dsh-desktop-notify'
const PACKAGE_VERSION = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')).version
const OLD_GENERATION = '11111111-1111-4111-8111-111111111111'
const LEGACY_LAUNCHER_SHA256 = '2b3fa8c826f7623603dfa9390743fdb47ce9ab3b36f4ce7115456d28448d754d'

function sha(bytes) { return createHash('sha256').update(bytes).digest('hex') }

function officialLegacyLauncher() {
  const current = readFileSync(path.join(PACKAGE_DIR, 'assets', 'protocol-launcher.vbs'), 'utf8')
  const nextPattern = 'pattern.Pattern = "^dshnotify:\\?token=[0-9A-Fa-f.-]{73}(&decision=[A-Za-z0-9_-]{1,64}(&focus=0)?|&noop=1)$"'
  const legacyPattern = 'pattern.Pattern = "^dshnotify:\\?token=[0-9A-Fa-f.-]{73}&decision=[A-Za-z0-9_-]{1,64}$"'
  assert.equal(current.split(nextPattern).length, 2)
  const legacy = Buffer.from(current.replace(nextPattern, legacyPattern), 'utf8')
  assert.equal(sha(legacy), LEGACY_LAUNCHER_SHA256)
  return legacy
}

function seedNativeActivation(h, { generation = OLD_GENERATION, expiresAt = Date.now() + 60_000 } = {}) {
  mkdirSync(path.join(h.stateRoot, 'generations'), { recursive: true })
  mkdirSync(path.join(h.stateRoot, 'inbox', generation), { recursive: true })
  writeFileSync(path.join(h.stateRoot, 'generations', `${generation}.json`), JSON.stringify({
    version: 1, generation, pid: process.pid, expiresAt,
  }))
  writeFileSync(path.join(h.stateRoot, 'owner.json'), JSON.stringify({
    schema: 'dsh-desktop-notify.owner.v1', generation, pid: process.pid,
  }))
  for (const name of ['protocol-launcher.vbs', 'protocol-entry.ps1']) {
    cpSync(path.join(PACKAGE_DIR, 'assets', name), path.join(h.stateRoot, name))
  }
}

function runNativeUri(h, uri) {
  return spawnSync(wscriptPath(), [
    '//B', '//Nologo', path.join(h.stateRoot, 'protocol-launcher.vbs'), uri,
  ], { windowsHide: true, encoding: 'utf8', timeout: 20_000 })
}

async function harness(t, overrides = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-lifecycle-test-'))
  const home = path.join(root, 'home')
  const env = { ...process.env, USERPROFILE: home, HOME: home, DSH_HOME: path.join(home, '.dsh') }
  const stateRoot = path.join(root, 'protocol')
  const registryPath = `Software\\Classes\\dshnotify-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const profileRoot = defaultProfileRoot('desktop', env)
  const installedDir = path.join(profileRoot, 'node_modules', ...PACKAGE_NAME.split('/'))
  const storeRoot = path.join(root, 'store')
  const calls = []
  const dshCalls = []
  const failRemove = new Set()
  const behavior = { ...overrides }
  mkdirSync(home, { recursive: true })
  const native = async (args) => {
    const result = await nativeBroker({ packageDir: PACKAGE_DIR, stateRoot, registryPath, ...args })
    calls.push({ action: args.action, state: result.state, reason: result.reason })
    return result
  }
  const dsh = async (args) => {
    dshCalls.push(args)
    const action = args[3]
    if (typeof behavior.onDsh === 'function') await behavior.onDsh(args)
    if (action === 'remove') {
      const count = dshCalls.filter((call) => call[3] === 'remove').length
      if (behavior.postFailure === true) return { ok: true, stdout: 'pretended' }
      rmSync(installedDir, { recursive: true, force: true })
      if (failRemove.has(count) || behavior.failAllRemove === true) return { ok: false, stderr: 'injected package removal failure after deletion' }
      return { ok: true, stdout: 'removed' }
    }
    if (action === 'add') {
      const source = args[4]
      if (source.endsWith('.tgz')) return { ok: false, stderr: 'tests use package directories' }
      try {
        rmSync(installedDir, { recursive: true, force: true })
        mkdirSync(path.dirname(installedDir), { recursive: true })
        cpSync(source, installedDir, { recursive: true, dereference: true })
        if (behavior.badInstallVersion !== undefined) {
          const manifest = JSON.parse(readFileSync(path.join(installedDir, 'package.json'), 'utf8'))
          manifest.version = behavior.badInstallVersion
          writeFileSync(path.join(installedDir, 'package.json'), JSON.stringify(manifest))
        }
        return { ok: true, stdout: 'added' }
      } catch (error) { return { ok: false, stderr: error.message } }
    }
    return { ok: false, stderr: 'unexpected fake DSH action' }
  }
  const controller = new LifecycleController({
    env, storeRoot, stateRoot, registryPath, packageDir: PACKAGE_DIR, retryDelayMs: 1,
    native, dsh, isHostRunning: async () => behavior.hostRunning === true,
  })
  t.after(() => {
    const cleanup = `$p='HKCU:\\${registryPath}'; if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }`
    try { execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', cleanup], { windowsHide: true }) } catch { /* best effort test-key cleanup */ }
    rmSync(root, { recursive: true, force: true })
  })
  const installOldPackage = () => {
    mkdirSync(installedDir, { recursive: true })
    for (const name of ['package.json', 'assets', 'lib', 'bin']) {
      cpSync(path.join(PACKAGE_DIR, name), path.join(installedDir, name), { recursive: true })
    }
    const manifest = JSON.parse(readFileSync(path.join(installedDir, 'package.json'), 'utf8'))
    manifest.version = '0.3.2'
    writeFileSync(path.join(installedDir, 'package.json'), JSON.stringify(manifest))
  }
  const createLegacy = (generation = OLD_GENERATION) => {
    installOldPackage()
    const actions = path.join(process.env.LOCALAPPDATA, 'dsh-desktop-notify', 'actions')
    const command = `"C:\\Windows\\System32\\wscript.exe" //B //Nologo "${path.join(installedDir, 'assets', 'activate.vbs')}" "${actions}" "%1"`
    const script = [
      `$p='HKCU:\\${registryPath}'`,
      "New-Item -Path \"$p\\shell\\open\\command\" -Force | Out-Null",
      "Set-ItemProperty -LiteralPath $p -Name '(default)' -Value 'URL:DSH Notification Actions'",
      "New-ItemProperty -LiteralPath $p -Name 'URL Protocol' -PropertyType String -Value '' | Out-Null",
      `New-ItemProperty -LiteralPath $p -Name 'Owner' -PropertyType String -Value '${generation}' | Out-Null`,
      `Set-ItemProperty -LiteralPath \"$p\\shell\\open\\command\" -Name '(default)' -Value '${command}'`,
    ].join('; ')
    execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    return command
  }
  return { root, env, stateRoot, registryPath, profileRoot, installedDir, storeRoot, calls, dshCalls, failRemove, behavior, controller, installOldPackage, createLegacy }
}

test('native snapshot is exact, hash-fenced and restorable', async (t) => {
  const h = await harness(t)
  try {
    assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
    const reg = await h.controller.native({ action: 'register', generation: OLD_GENERATION })
    assert.equal(reg.state, 'owned')
    const first = await h.controller.native({ action: 'snapshot' })
    const file = path.join(h.root, 'snapshot.json')
    writeFileSync(file, Buffer.from(first.snapshotBase64, 'base64'))
    const refused = await h.controller.native({ action: 'remove-snapshot', expectedHash: '0'.repeat(64) })
    assert.equal(refused.ok, false)
    assert.equal((await h.controller.native({ action: 'snapshot' })).hash, first.hash)
    assert.equal((await h.controller.native({ action: 'remove-snapshot', expectedHash: first.hash })).ok, true)
    assert.equal((await h.controller.native({ action: 'restore-snapshot', expectedHash: first.hash, snapshotFile: file })).ok, true)
    const restored = await h.controller.native({ action: 'snapshot' })
    assert.equal(restored.hash, first.hash)
    assert.equal(restored.state, 'owned')
  } finally { try { await h.controller.native({ action: 'remove-snapshot', expectedHash: (await h.controller.native({ action: 'snapshot' })).hash }) } catch { /* cleanup */ } }
})

test('GUI launcher hands a protocol action to the stable entry without a shell', async (t) => {
  const h = await harness(t)
  const generations = path.join(h.stateRoot, 'generations')
  const inbox = path.join(h.stateRoot, 'inbox')
  const generation = OLD_GENERATION
  mkdirSync(path.join(inbox, generation), { recursive: true })
  const now = Date.now()
  writeFileSync(path.join(generations, `${generation}.json`), JSON.stringify({ version: 1, generation, pid: process.pid, expiresAt: now + 60000 }))
  writeFileSync(path.join(h.stateRoot, 'owner.json'), JSON.stringify({ schema: 'dsh-desktop-notify.owner.v1', generation, pid: process.pid }))
  for (const name of ['protocol-launcher.vbs', 'protocol-entry.ps1']) {
    cpSync(path.join(PACKAGE_DIR, 'assets', name), path.join(h.stateRoot, name))
  }
  const token = '22222222-2222-4222-8222-222222222222'
  const uri = `dshnotify:?token=${generation}.${token}&decision=allow-once`
  const run = spawnSync(wscriptPath(), ['//B', '//Nologo', path.join(h.stateRoot, 'protocol-launcher.vbs'), uri], { windowsHide: true, encoding: 'utf8', timeout: 20000 })
  assert.equal(run.error, undefined)
  assert.equal(run.status, 0, run.stderr)
  const names = readdirSync(path.join(inbox, generation))
  assert.equal(names.length, 1)
  assert.match(names[0], new RegExp(`^${generation}-allow-once-[0-9a-f]{32}\\.json$`, 'u'))
  assert.deepEqual(JSON.parse(readFileSync(path.join(inbox, generation, names[0]), 'utf8')), {
    version: 1, generation, token, action: 'allow-once',
  })
})

test('focus-free approval actions return decisions only and body clicks are pure no-ops', async (t) => {
  const h = await harness(t)
  const token = '22222222-2222-4222-8222-222222222222'
  const generation = OLD_GENERATION
  const inbox = path.join(h.stateRoot, 'inbox', generation)
  mkdirSync(h.stateRoot, { recursive: true })
  for (const name of ['protocol-launcher.vbs', 'protocol-entry.ps1']) {
    cpSync(path.join(PACKAGE_DIR, 'assets', name), path.join(h.stateRoot, name))
  }

  // Dismissing the toast body succeeds even without live ownership, but must
  // not create owner state, a heartbeat, an inbox, or any other file.
  const beforeNoop = readdirSync(h.stateRoot).sort()
  const noOwner = runNativeUri(h, `dshnotify:?token=${generation}.${token}&noop=1`)
  assert.equal(noOwner.error, undefined)
  assert.equal(noOwner.status, 0, noOwner.stderr)
  assert.deepEqual(readdirSync(h.stateRoot).sort(), beforeNoop)

  seedNativeActivation(h)
  const ownerBefore = readFileSync(path.join(h.stateRoot, 'owner.json'))
  const heartbeatBefore = readFileSync(path.join(h.stateRoot, 'generations', `${generation}.json`))
  const ownedNoop = runNativeUri(h, `dshnotify:?token=${generation}.${token}&noop=1`)
  assert.equal(ownedNoop.status, 0, ownedNoop.stderr)
  assert.deepEqual(readdirSync(inbox), [])
  assert.deepEqual(readFileSync(path.join(h.stateRoot, 'owner.json')), ownerBefore)
  assert.deepEqual(readFileSync(path.join(h.stateRoot, 'generations', `${generation}.json`)), heartbeatBefore)

  // Both approval buttons still produce their exact intent without focus=0.
  for (const decision of ['reject', 'allow-once']) {
    const result = runNativeUri(h, `dshnotify:?token=${generation}.${token}&decision=${decision}&focus=0`)
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0, result.stderr)
  }
  const names = readdirSync(inbox).sort()
  assert.equal(names.length, 2)
  const intents = names.map((name) => ({
    name, value: JSON.parse(readFileSync(path.join(inbox, name), 'utf8')),
  }))
  for (const decision of ['reject', 'allow-once']) {
    const found = intents.filter(({ name }) => name.startsWith(`${generation}-${decision}-`))
    assert.equal(found.length, 1)
    assert.match(found[0].name, new RegExp(`^${generation}-${decision}-[0-9a-f]{32}\\.json$`, 'u'))
    assert.deepEqual(found[0].value, { version: 1, generation, token, action: decision })
  }
})

test('protocol grammar rejects ambiguous flags and focus-free actions keep authorization checks', async (t) => {
  const h = await harness(t)
  const token = '22222222-2222-4222-8222-222222222222'
  const generation = OLD_GENERATION
  const inbox = path.join(h.stateRoot, 'inbox', generation)
  seedNativeActivation(h)
  const invalid = [
    `dshnotify:?token=${generation}.${token}&decision=allow-once&focus=0&noop=1`,
    `dshnotify:?token=${generation}.${token}&decision=allow-once&focus=1`,
    `dshnotify:?token=${generation}.${token}&decision=allow-once&focus=0&x=1`,
    `dshnotify:?token=${generation}.${token}&decision=allow-once&noop=1`,
    `dshnotify:?token=${generation}.${token}&noop=0`,
    `dshnotify:?token=${generation}.${token}&focus=0`,
    `dshnotify:?token=${generation}.${token}&noop=1&focus=0`,
    `dshnotify:?token=${generation}.${token}&decision=allow-once&focus=0 `,
    `dshnotify:?token=${generation}.${token}&decision=allow-once&FOCUS=0`,
    `dshnotify:?token=${generation}.${token}&noop=1&noop=1`,
  ]
  for (const uri of invalid) {
    const run = runNativeUri(h, uri)
    assert.equal(run.error, undefined)
    assert.equal(run.status, 14, uri)
  }
  assert.deepEqual(readdirSync(inbox), [])

  // An action carrying focus=0 still needs a live, matching generation.
  const wrongGeneration = '33333333-3333-4333-8333-333333333333'
  assert.equal(runNativeUri(h, `dshnotify:?token=${wrongGeneration}.${token}&decision=allow-once&focus=0`).status, 8)
  assert.deepEqual(readdirSync(inbox), [])
  writeFileSync(path.join(h.stateRoot, 'generations', `${generation}.json`), JSON.stringify({
    version: 1, generation, pid: process.pid, expiresAt: Date.now() - 1000,
  }))
  assert.equal(runNativeUri(h, `dshnotify:?token=${generation}.${token}&decision=reject&focus=0`).status, 10)
  assert.deepEqual(readdirSync(inbox), [])
})

test('native runtime ownership is exclusive, survives an expired heartbeat, and is not removed by the former owner', async (t) => {
  const h = await harness(t)
  const ownerFile = path.join(h.stateRoot, 'owner.json')
  const generations = path.join(h.stateRoot, 'generations')
  const first = OLD_GENERATION
  const second = '22222222-2222-4222-8222-222222222222'

  // Lifecycle bootstrap installs no runtime owner.
  assert.equal((await h.controller.native({ action: 'register', generation: first })).state, 'owned')
  assert.equal(existsSync(ownerFile), false)

  const registered = await h.controller.native({
    action: 'register', generation: first, ownerPid: process.pid, leaseMs: 1000,
  })
  assert.equal(registered.state, 'owned')
  assert.deepEqual(JSON.parse(readFileSync(ownerFile, 'utf8')), {
    schema: 'dsh-desktop-notify.owner.v1', generation: first, pid: process.pid,
  })
  const firstHeartbeat = JSON.parse(readFileSync(path.join(generations, `${first}.json`), 'utf8'))
  assert.equal(firstHeartbeat.pid, process.pid)
  assert.equal(firstHeartbeat.generation, first)
  assert.ok(firstHeartbeat.expiresAt > Date.now())

  // A live runtime owner cannot be replaced by a different generation.
  const refused = await h.controller.native({
    action: 'register', generation: second, ownerPid: process.pid, leaseMs: 5000,
  })
  assert.equal(refused.ok, false)
  assert.equal(refused.state, 'conflict')
  assert.equal(refused.reason, 'active-other-owner')
  assert.equal(JSON.parse(readFileSync(ownerFile, 'utf8')).generation, first)

  // Once its lease has expired, the native broker may transfer ownership.
  await new Promise((resolve) => setTimeout(resolve, 1100))
  const takeover = await h.controller.native({
    action: 'register', generation: second, ownerPid: process.pid, leaseMs: 5000,
  })
  assert.equal(takeover.state, 'owned')
  assert.equal(JSON.parse(readFileSync(ownerFile, 'utf8')).generation, second)

  // Even a newly written, newer-looking heartbeat for the old generation does
  // not steal action routing from the native owner record.
  writeFileSync(path.join(generations, `${first}.json`), JSON.stringify({
    version: 1, generation: first, pid: process.pid, claimedAt: Date.now() + 1000, expiresAt: Date.now() + 60_000,
  }))
  const inbox = path.join(h.stateRoot, 'inbox')
  mkdirSync(path.join(inbox, second), { recursive: true })
  const token = '33333333-3333-4333-8333-333333333333'
  const launch = (generation) => spawnSync(wscriptPath(), [
    '//B', '//Nologo', path.join(h.stateRoot, 'protocol-launcher.vbs'),
    `dshnotify:?token=${generation}.${token}&decision=allow-once`,
  ], { windowsHide: true, encoding: 'utf8', timeout: 20_000 })
  assert.equal(launch(first).status, 8)
  assert.equal(launch(second).status, 0)
  assert.equal(readdirSync(path.join(inbox, second)).length, 1)

  const staleUnregister = await h.controller.native({ action: 'unregister', generation: first })
  assert.equal(staleUnregister.removed, false)
  assert.equal(JSON.parse(readFileSync(ownerFile, 'utf8')).generation, second)
  assert.equal((await h.controller.native({ action: 'unregister', generation: second })).removed, true)
  assert.equal(existsSync(ownerFile), false)
})

test('a forcibly killed coordinator is compensated when the next process acquires', async (t) => {
  const h = await harness(t)
  let oldGeneration
  const protocolUrl = pathToFileURL(path.join(PACKAGE_DIR, 'lib', 'protocol.js')).href
  const lifecycleUrl = pathToFileURL(path.join(PACKAGE_DIR, 'lib', 'lifecycle.js')).href
  const childCode = `
    import { ProtocolCoordinator } from ${JSON.stringify(protocolUrl)};
    import { nativeBroker } from ${JSON.stringify(lifecycleUrl)};
    const root = ${JSON.stringify(h.stateRoot)}, packageDir = ${JSON.stringify(PACKAGE_DIR)}, registryPath = ${JSON.stringify(h.registryPath)};
    const coordinator = new ProtocolCoordinator({
      root, pluginDir: packageDir, testRegistryPath: registryPath, ttl: 1200, renew: 60000, poll: 60000,
      nativeBroker: async ({ action, args }) => nativeBroker({
        packageDir, stateRoot: root, registryPath, action,
        generation: args[args.indexOf('-Generation') + 1] || '',
        ownerPid: action === 'register' ? Number(args[args.indexOf('-OwnerPid') + 1]) : 0,
        leaseMs: action === 'register' ? Number(args[args.indexOf('-LeaseMs') + 1]) : 0,
      }),
    });
    const result = await coordinator.acquire();
    console.log(JSON.stringify({ ok: result.ok, state: result.state, generation: coordinator.generation }));
    setInterval(() => {}, 1000);
  `
  const child = spawn(process.execPath, ['--input-type=module', '--eval', childCode], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => { try { child.kill('SIGKILL') } catch { /* already dead */ } })
  let stderr = ''
  const ready = await new Promise((resolve, reject) => {
    let stdout = ''
    const timer = setTimeout(() => reject(new Error(`coordinator child did not acquire: ${stderr}`)), 20_000)
    child.stderr.setEncoding('utf8')
    child.stdout.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const end = stdout.indexOf('\n')
      if (end === -1) return
      clearTimeout(timer)
      try { resolve(JSON.parse(stdout.slice(0, end))) } catch (error) { reject(error) }
    })
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      if (!stdout.includes('\n')) { clearTimeout(timer); reject(new Error(`coordinator child exited ${code}/${signal}: ${stderr}`)) }
    })
  })
  assert.equal(ready.ok, true)
  assert.equal(ready.state, 'active')
  oldGeneration = ready.generation
  assert.match(oldGeneration, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  const ownerFile = path.join(h.stateRoot, 'owner.json')
  const generations = path.join(h.stateRoot, 'generations')
  assert.equal(JSON.parse(readFileSync(ownerFile, 'utf8')).generation, oldGeneration)
  assert.equal(existsSync(path.join(generations, `${oldGeneration}.json`)), true)

  // SIGKILL bypasses every JavaScript finally/effect hook. Seed the kind of
  // private inbox and atomic-writer debris a power loss can leave behind too.
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await exited
  const oldInbox = path.join(h.stateRoot, 'inbox', oldGeneration)
  writeFileSync(path.join(oldInbox, 'unread.json'), '{"private":"stale"}')
  const tempFiles = [
    path.join(h.stateRoot, `.owner.${'a'.repeat(32)}.tmp`),
    path.join(generations, `${oldGeneration}.json.${'b'.repeat(36)}.tmp`),
    path.join(generations, 'orphan.json'),
  ]
  for (const file of tempFiles) writeFileSync(file, 'stale')
  await new Promise((resolve) => setTimeout(resolve, 1450))

  const native = async ({ action, args }) => nativeBroker({
      packageDir: PACKAGE_DIR, stateRoot: h.stateRoot, registryPath: h.registryPath, action,
      generation: args[args.indexOf('-Generation') + 1] || '',
      ownerPid: action === 'register' ? Number(args[args.indexOf('-OwnerPid') + 1]) : 0,
      leaseMs: action === 'register' ? Number(args[args.indexOf('-LeaseMs') + 1]) : 0,
  })
  const next = new ProtocolCoordinator({
    root: h.stateRoot, pluginDir: PACKAGE_DIR, testRegistryPath: h.registryPath,
    ttl: 5000, renew: 60000, poll: 60000, nativeBroker: native,
  })
  try {
    const recovered = await next.acquire()
    assert.equal(recovered.ok, true)
    assert.equal(recovered.state, 'active')
    assert.notEqual(next.generation, oldGeneration)
    assert.equal(JSON.parse(readFileSync(ownerFile, 'utf8')).generation, next.generation)
    assert.equal(existsSync(path.join(generations, `${oldGeneration}.json`)), false)
    assert.equal(existsSync(path.join(generations, `${next.generation}.json`)), true)
    assert.equal(existsSync(oldInbox), false)
    for (const file of tempFiles) assert.equal(existsSync(file), false)
    const view = await h.controller.native({ action: 'snapshot' })
    assert.equal(view.state, 'owned')
    assert.equal(view.command.toLowerCase(), desiredProtocolCommand(h.stateRoot).toLowerCase())
    assert.equal(existsSync(path.join(h.stateRoot, 'protocol-entry.ps1')), true)
    assert.equal(existsSync(path.join(h.stateRoot, 'protocol-launcher.vbs')), true)
  } finally {
    await next.release()
  }
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
})

test('power-loss cleanup reclaims only expired owned runtimes and handles a partial uninstall', async (t) => {
  const h = await harness(t)
  const first = OLD_GENERATION
  const second = '77777777-7777-4777-8777-777777777777'
  const generations = path.join(h.stateRoot, 'generations')
  const ownerFile = path.join(h.stateRoot, 'owner.json')
  const registered = await h.controller.native({ action: 'register', generation: first, ownerPid: process.pid, leaseMs: 1000 })
  assert.equal(registered.state, 'owned')
  const oldInbox = path.join(h.stateRoot, 'inbox', first)
  mkdirSync(oldInbox, { recursive: true })
  writeFileSync(path.join(oldInbox, 'left.json'), 'stale')
  const tempFiles = [
    path.join(h.stateRoot, `.launcher.${'c'.repeat(32)}.bak`),
    path.join(generations, `${first}.json.${'d'.repeat(36)}.tmp`),
    path.join(generations, 'not-a-uuid.json'),
  ]
  for (const file of tempFiles) writeFileSync(file, 'stale')

  // While the original lease is live, an independent contender must do no
  // cleanup at all, including leaving its private inbox and debris intact.
  const busy = await h.controller.native({ action: 'cleanup', generation: second })
  assert.equal(busy.ok, false)
  assert.equal(busy.state, 'busy')
  assert.equal(busy.reason, 'active-owner')
  assert.equal(existsSync(path.join(oldInbox, 'left.json')), true)
  assert.equal(existsSync(path.join(generations, `${first}.json`)), true)
  for (const file of tempFiles) assert.equal(existsSync(file), true)

  await new Promise((resolve) => setTimeout(resolve, 1150))
  const recovered = await h.controller.native({ action: 'cleanup', generation: second })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.state, 'absent')
  assert.equal(recovered.removed, true)
  assert.equal(recovered.cleaned.includes(first), true)
  assert.equal(existsSync(ownerFile), false)
  assert.equal(existsSync(oldInbox), false)
  assert.equal(existsSync(path.join(generations, `${first}.json`)), false)
  assert.equal(existsSync(path.join(h.stateRoot, 'protocol-entry.ps1')), false)
  assert.equal(existsSync(path.join(h.stateRoot, 'protocol-launcher.vbs')), false)
  for (const file of tempFiles) assert.equal(existsSync(file), false)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')

  // Simulate a crash after the registry was removed but before the exact
  // deployed handler files were deleted. Absent registration must not make
  // those files immortal, and foreign bytes under the same names stay intact.
  const entry = path.join(h.stateRoot, 'protocol-entry.ps1')
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  cpSync(path.join(PACKAGE_DIR, 'assets', 'protocol-entry.ps1'), entry)
  cpSync(path.join(PACKAGE_DIR, 'assets', 'protocol-launcher.vbs'), launcher)
  const cleaned = await h.controller.native({ action: 'cleanup', generation: second })
  assert.equal(cleaned.ok, true)
  assert.equal(cleaned.removed, false)
  assert.equal(existsSync(entry), false)
  assert.equal(existsSync(launcher), false)

  const foreignEntry = Buffer.from('foreign test entry\r\n')
  const modifiedLauncher = Buffer.from('foreign test launcher\r\n')
  writeFileSync(entry, foreignEntry)
  writeFileSync(launcher, modifiedLauncher)
  const preserved = await h.controller.native({ action: 'cleanup', generation: second })
  assert.equal(preserved.ok, true)
  assert.equal(preserved.removed, false)
  assert.deepEqual(readFileSync(entry), foreignEntry)
  assert.deepEqual(readFileSync(launcher), modifiedLauncher)
})

test('fresh install registers only after the package operation', async (t) => {
  const h = await harness(t)
  const result = await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(result.ok, true)
  assert.equal(result.registration, 'owned')
  assert.equal(result.corrected, false)
  assert.deepEqual(h.calls.map((call) => call.action), ['snapshot', 'register', 'snapshot'])
  assert.deepEqual(h.dshCalls[0].slice(0, 4), ['plugin', '--profile', 'desktop', 'add'])
  const view = await h.controller.native({ action: 'snapshot' })
  assert.equal(view.command.toLowerCase(), desiredProtocolCommand(h.stateRoot).toLowerCase())
  assert.equal(sha(readFileSync(path.join(h.installedDir, 'assets', 'protocol-entry.ps1'))), sha(readFileSync(path.join(h.stateRoot, 'protocol-entry.ps1'))))
  assert.equal(sha(readFileSync(path.join(h.installedDir, 'assets', 'protocol-launcher.vbs'))), sha(readFileSync(path.join(h.stateRoot, 'protocol-launcher.vbs'))))
  assert.match(view.command, /\\System32\\wscript\.exe" \/\/B \/\/Nologo "/iu)
})

test('runtime unregister removes the exact owned launchers, including a CRLF entry', async (t) => {
  const h = await harness(t)
  const generation = '44444444-4444-4444-8444-444444444444'
  const registered = await h.controller.native({ action: 'register', generation })
  assert.equal(registered.ok, true)
  const entry = path.join(h.stateRoot, 'protocol-entry.ps1')
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  // Windows text tooling can turn the owned LF entry into a byte-different
  // CRLF copy. It is the same handler and must not survive unregistration.
  writeFileSync(entry, readFileSync(entry, 'utf8').replace(/\r?\n/gu, '\r\n'))
  assert.notEqual(sha(readFileSync(entry)), sha(readFileSync(path.join(PACKAGE_DIR, 'assets', 'protocol-entry.ps1'))))

  const result = await h.controller.native({ action: 'unregister', generation })
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.equal(existsSync(entry), false)
  assert.equal(existsSync(launcher), false)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
})

test('runtime unregister removes registration but preserves modified or foreign launchers', async (t) => {
  const h = await harness(t)
  const generation = '55555555-5555-4555-8555-555555555555'
  assert.equal((await h.controller.native({ action: 'register', generation })).ok, true)
  const entry = path.join(h.stateRoot, 'protocol-entry.ps1')
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  const modified = Buffer.concat([readFileSync(launcher), Buffer.from("\r\n' modified by another owner\r\n")])
  writeFileSync(launcher, modified)

  const result = await h.controller.native({ action: 'unregister', generation })
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
  assert.equal(existsSync(entry), false)
  assert.deepEqual(readFileSync(launcher), modified)
})

test('official 4.0.0 console registration is upgraded to the GUI launcher', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  const previous = previousProtocolCommand(h.stateRoot)
  const metadata = JSON.stringify({ schema: 'dsh-desktop-notify.protocol.v1', generation: OLD_GENERATION, command: previous })
  const script = [
    "$p='HKCU:\\'+$env:DSH_TEST_REGISTRY",
    "Set-ItemProperty -LiteralPath ($p+'\\shell\\open\\command') -Name '(default)' -Value $env:DSH_TEST_COMMAND",
    "Set-ItemProperty -LiteralPath $p -Name 'DSHNotifyOwnership' -Value $env:DSH_TEST_METADATA",
  ].join('; ')
  execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, env: { ...process.env, DSH_TEST_REGISTRY: h.registryPath, DSH_TEST_COMMAND: previous, DSH_TEST_METADATA: metadata },
  })
  const before = await h.controller.native({ action: 'snapshot' })
  assert.equal(before.state, 'owned')
  assert.equal(classifySnapshot(before, { stateRoot: h.stateRoot }).outdated, true)
  const result = await h.controller.install('update', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(result.corrected, true)
  assert.equal(result.skipped, false)
  const after = await h.controller.native({ action: 'snapshot' })
  assert.equal(after.command.toLowerCase(), desiredProtocolCommand(h.stateRoot).toLowerCase())
})

test('modified launcher is refused by repair and cleanup without deletion', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  const modified = Buffer.concat([readFileSync(launcher), Buffer.from("\r\n' modified by another owner\r\n")])
  writeFileSync(launcher, modified)
  const before = await h.controller.native({ action: 'snapshot' })
  const cleanup = await h.controller.native({ action: 'cleanup' })
  assert.equal(cleanup.ok, false)
  assert.equal(cleanup.state, 'conflict')
  assert.equal(cleanup.reason, 'modified-protocol-file')
  assert.deepEqual(readFileSync(launcher), modified)
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, before.hash)
  await assert.rejects(h.controller.repair({ profile: 'desktop' }), (error) => {
    assert.equal(error.code, 'registration-failed')
    assert.match(error.message, /modified protocol launcher/u)
    return true
  })
  assert.deepEqual(readFileSync(launcher), modified)
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, before.hash)
})

test('published legacy GUI launcher is upgraded exactly once and remains removable', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  const installed = readFileSync(launcher)
  const legacy = officialLegacyLauncher()
  assert.notDeepEqual(legacy, installed)
  writeFileSync(launcher, legacy)

  const repaired = await h.controller.repair({ profile: 'desktop' })
  assert.equal(repaired.ok, true)
  assert.equal(repaired.registration, 'owned')
  assert.deepEqual(readFileSync(launcher), installed)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'owned')

  // An uninstall that starts after the package update but before registration
  // repair must also be able to remove the exact previously released launcher.
  writeFileSync(launcher, legacy)
  const cleanup = await h.controller.native({ action: 'cleanup' })
  assert.equal(cleanup.ok, true)
  assert.equal(cleanup.removed, true)
  assert.equal(cleanup.state, 'absent')
  assert.equal(existsSync(launcher), false)
})

test('near-miss legacy launcher and failed upgrade rollback preserve exact bytes', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  const launcher = path.join(h.stateRoot, 'protocol-launcher.vbs')
  const entry = path.join(h.stateRoot, 'protocol-entry.ps1')
  const legacy = officialLegacyLauncher()

  const tampered = Buffer.from(legacy)
  tampered[tampered.length - 2] ^= 1
  writeFileSync(launcher, tampered)
  const refusedCleanup = await h.controller.native({ action: 'cleanup' })
  assert.equal(refusedCleanup.ok, false)
  assert.equal(refusedCleanup.reason, 'modified-protocol-file')
  assert.deepEqual(readFileSync(launcher), tampered)
  await assert.rejects(h.controller.repair({ profile: 'desktop' }), (error) => {
    assert.match(error.message, /modified protocol launcher/u)
    return true
  })
  assert.deepEqual(readFileSync(launcher), tampered)

  // Force Deploy-Entry to fail after the known legacy launcher is replaced.
  // The registration transaction must put the exact previous bytes back.
  writeFileSync(launcher, legacy)
  const entryBytes = readFileSync(entry)
  writeFileSync(entry, Buffer.from('foreign entry'))
  const failed = await h.controller.native({ action: 'register', generation: OLD_GENERATION })
  assert.equal(failed.ok, false)
  assert.match(failed.reason, /foreign file occupies the stable protocol entry/u)
  assert.deepEqual(readFileSync(launcher), legacy)
  writeFileSync(entry, entryBytes)
})

test('legacy install retires the exact old registration before replacement', async (t) => {
  const h = await harness(t)
  h.createLegacy()
  const before = await h.controller.native({ action: 'snapshot' })
  assert.equal(before.state, 'legacy')
  assert.equal(classifySnapshot(before, { stateRoot: h.stateRoot, installedDir: h.installedDir }).kind, 'legacy')
  const result = await h.controller.install('update', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(result.corrected, true)
  assert.equal(result.registration, 'owned')
  const after = await h.controller.native({ action: 'snapshot' })
  assert.notEqual(after.hash, before.hash)
  assert.equal(after.state, 'owned')
  assert.ok(existsSync(path.join(h.storeRoot, 'backups', `${before.hash}.json`)))
})

test('foreign registrations and legacy commands from other installations are untouched', async (t) => {
  const h = await harness(t)
  const otherState = path.join(h.root, 'other-protocol')
  for (const dir of [otherState, path.join(otherState, 'generations'), path.join(otherState, 'inbox')]) mkdirSync(dir, { recursive: true })
  await nativeBroker({ packageDir: PACKAGE_DIR, stateRoot: otherState, registryPath: h.registryPath, action: 'register', generation: OLD_GENERATION })
  const before = await h.controller.native({ action: 'snapshot' })
  assert.equal(classifySnapshot(before, { stateRoot: h.stateRoot }).kind, 'foreign')
  await assert.rejects(h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR }), (error) => error.code === 'foreign-registration')
  assert.equal(h.dshCalls.length, 0)
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, before.hash)
  await nativeBroker({ packageDir: PACKAGE_DIR, stateRoot: otherState, registryPath: h.registryPath, action: 'remove-snapshot', expectedHash: before.hash })
  h.createLegacy()
  const legacy = await h.controller.native({ action: 'snapshot' })
  assert.equal(classifySnapshot(legacy, { stateRoot: h.stateRoot, installedDir: path.join(h.root, 'another-package') }).kind, 'unverified-legacy')
})

test('update with the same modern registration skips correction and hands off ownership', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  h.calls.length = 0
  const result = await h.controller.install('update', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(result.skipped, true)
  assert.equal(result.corrected, false)
  assert.equal(h.calls.some((call) => call.action === 'remove-snapshot'), false)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'owned')
})

test('uninstall verifies package and exact registration removal', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  h.dshCalls.length = 0
  const before = await h.controller.native({ action: 'snapshot' })
  const result = await h.controller.uninstall({ profile: 'desktop' })
  assert.equal(result.attempts, 1)
  assert.equal(existsSync(h.installedDir), false)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
  assert.equal(existsSync(path.join(h.storeRoot, 'backups', `${before.hash}.json`)), true)
})

test('uninstall rollback restores both sides before retrying and succeeds on attempt three', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  h.dshCalls.length = 0
  const before = await h.controller.native({ action: 'snapshot' })
  h.failRemove.add(1); h.failRemove.add(2)
  const result = await h.controller.uninstall({ profile: 'desktop' })
  assert.equal(result.attempts, 3)
  assert.equal(h.dshCalls.filter((call) => call[3] === 'remove').length, 3)
  assert.equal(h.dshCalls.filter((call) => call[3] === 'add').length, 2)
  assert.equal(h.calls.filter((call) => call.action === 'restore-snapshot' && call.state === 'owned').length, 2)
  assert.equal(h.calls.filter((call) => call.action === 'remove-snapshot' && call.state === 'absent').length, 3)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
  assert.equal(existsSync(h.installedDir), false)
  const journal = JSON.parse(readFileSync(path.join(h.storeRoot, 'journal.json'), 'utf8'))
  assert.equal(journal.attempts, 3)
  assert.equal(journal.phase, 'post-uninstall-verified')
  assert.notEqual(before.hash, '')
})

test('three removed-but-unverified uninstalls stop and leave the original working state', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  h.dshCalls.length = 0
  const before = await h.controller.native({ action: 'snapshot' })
  h.behavior.failAllRemove = true
  await assert.rejects(h.controller.uninstall({ profile: 'desktop' }), (error) => error.code === 'uninstall-exhausted' && error.detail.attempts === 3 && error.detail.restored === true)
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, before.hash)
  assert.equal(JSON.parse(readFileSync(path.join(h.installedDir, 'package.json'), 'utf8')).version, PACKAGE_VERSION)
  assert.equal(h.dshCalls.filter((call) => call[3] === 'remove').length, 3)
  assert.equal(h.dshCalls.filter((call) => call[3] === 'add').length, 3)
})

test('package removal reported successful without deleting is rolled back and retried', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  const before = await h.controller.native({ action: 'snapshot' })
  h.behavior.postFailure = true
  await assert.rejects(h.controller.uninstall({ profile: 'desktop' }), (error) => error.code === 'uninstall-exhausted' && error.detail.restored === true)
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, before.hash)
  assert.equal(existsSync(h.installedDir), true)
  assert.equal(h.dshCalls.filter((call) => call[3] === 'remove').length, 3)
})

test('busy controller and live DSH refusal do not mutate package or registry', async (t) => {
  const h = await harness(t)
  h.behavior.hostRunning = true
  await assert.rejects(h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR }), (error) => error.code === 'host-running')
  assert.equal(h.calls.length, 0)
  assert.equal(h.dshCalls.length, 0)
  h.behavior.hostRunning = false
  await assert.rejects(h.controller.uninstall({ profile: 'bad/profile' }), (error) => error.code === 'invalid-profile')
})

test('recover rolls back a fresh install interrupted after DSH added the package', async (t) => {
  const h = await harness(t)
  let interrupted
  h.behavior.onDsh = async (args) => {
    if (args[3] === 'add') interrupted = readFileSync(path.join(h.storeRoot, 'journal.json'))
  }
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  assert.equal(JSON.parse(interrupted).phase, 'installing')
  // Crash after DSH installed the package but before the controller recorded
  // confirmation and registered the handler.
  const registered = await h.controller.native({ action: 'snapshot' })
  await h.controller.native({ action: 'remove-snapshot', expectedHash: registered.hash })
  writeFileSync(path.join(h.storeRoot, 'journal.json'), interrupted)
  const recovered = await h.controller.recover()
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.equal(recovered.recovery, 'restored-pre-install')
  assert.equal(existsSync(h.installedDir), false)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'absent')
})

test('recover restores the previous package and legacy registration after an interrupted update', async (t) => {
  const h = await harness(t)
  h.createLegacy()
  const previous = await h.controller.native({ action: 'snapshot' })
  let interrupted
  h.behavior.onDsh = async (args) => {
    if (args[3] === 'add' && interrupted === undefined) interrupted = readFileSync(path.join(h.storeRoot, 'journal.json'))
  }
  const updated = await h.controller.install('update', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(updated.corrected, true)
  assert.equal(JSON.parse(interrupted).phase, 'installing')
  // Recreate the crash window: new package and owned handler exist, old
  // registration metadata is absent, and the durable journal is still active.
  writeFileSync(path.join(h.storeRoot, 'journal.json'), interrupted)
  const recovered = await h.controller.recover()
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, previous.hash)
  assert.equal(JSON.parse(readFileSync(path.join(h.installedDir, 'package.json'), 'utf8')).version, '0.3.2')
})

test('recover restores previous contents after an interrupted same-version update', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  const installedAsset = path.join(h.installedDir, 'assets', 'notify.wav')
  const previousBytes = Buffer.concat([readFileSync(installedAsset), Buffer.from('previous build')])
  writeFileSync(installedAsset, previousBytes)
  let interrupted
  h.behavior.onDsh = async (args) => {
    if (args[3] === 'add' && interrupted === undefined) interrupted = readFileSync(path.join(h.storeRoot, 'journal.json'))
  }
  const updated = await h.controller.install('update', { profile: 'desktop', spec: PACKAGE_DIR, expectedVersion: PACKAGE_VERSION })
  assert.equal(updated.skipped, true)
  assert.notDeepEqual(readFileSync(installedAsset), previousBytes)
  // The manifest version did not change, but the package contents did.
  writeFileSync(path.join(h.storeRoot, 'journal.json'), interrupted)
  const recovered = await h.controller.recover()
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.phase, 'rolled-back')
  assert.deepEqual(readFileSync(installedAsset), previousBytes)
  assert.equal((await h.controller.native({ action: 'snapshot' })).state, 'owned')
})

test('recover restores package and registration after an interrupted uninstall', async (t) => {
  const h = await harness(t)
  await h.controller.install('install', { profile: 'desktop', spec: PACKAGE_DIR })
  const previous = await h.controller.native({ action: 'snapshot' })
  let interrupted
  h.behavior.onDsh = async (args) => {
    if (args[3] === 'remove' && interrupted === undefined) interrupted = readFileSync(path.join(h.storeRoot, 'journal.json'))
  }
  await h.controller.uninstall({ profile: 'desktop' })
  assert.notEqual(JSON.parse(interrupted).phase, 'uninstalled')
  writeFileSync(path.join(h.storeRoot, 'journal.json'), interrupted)
  const recovered = await h.controller.recover()
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.phase, 'failed-restored')
  assert.equal(recovered.recovery, 'restored-pre-uninstall')
  assert.equal((await h.controller.native({ action: 'snapshot' })).hash, previous.hash)
  assert.equal(JSON.parse(readFileSync(path.join(h.installedDir, 'package.json'), 'utf8')).version, PACKAGE_VERSION)
})
