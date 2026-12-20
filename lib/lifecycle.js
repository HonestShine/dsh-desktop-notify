import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, copyFileSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { powershellPath, wscriptPath } from './winrt-paths.js'
import { powershellArgs, windowsProcessOptions } from './win-launch.js'

const PACKAGE_NAME = '@honorshine/dsh-desktop-notify'
const GENERATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SHA256 = /^[0-9a-f]{64}$/u
const REGISTRY_PATH = /^Software\\[A-Za-z0-9_.-]+(?:\\[A-Za-z0-9_.-]+)*$/u
const PROFILE = /^[A-Za-z0-9_.-]{1,80}$/u
const MAX_BACKUP = 65536
const DEFAULT_PACKAGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export class LifecycleError extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.name = 'LifecycleError'
    this.code = code
    this.detail = detail
  }
}

function hash(data) {
  return createHash('sha256').update(data).digest('hex')
}

function directoryDigest(root) {
  const digest = createHash('sha256')
  const visited = new Set()
  const visit = (directory, prefix = '') => {
    const real = realpathSync(directory)
    if (visited.has(real)) throw new Error('package directory contains a symbolic-link cycle')
    visited.add(real)
    try {
      for (const name of readdirSync(directory).sort()) {
        const file = path.join(directory, name)
        const relative = prefix ? `${prefix}/${name}` : name
        const stat = statSync(file)
        if (stat.isDirectory()) {
          digest.update(`d:${relative}\0`)
          visit(file, relative)
        } else if (stat.isFile()) {
          digest.update(`f:${relative}\0${stat.size}\0`)
          digest.update(readFileSync(file))
        } else {
          throw new Error(`package directory contains an unsupported entry: ${relative}`)
        }
      }
    } finally { visited.delete(real) }
  }
  visit(root)
  return digest.digest('hex')
}

function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(temporary, 'wx', 0o600)
    writeFileSync(fd, JSON.stringify(value, null, 2))
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, file)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temporary) } catch { /* renamed or not created */ }
  }
}

function readJson(file, limit = 256 * 1024) {
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw new Error(`unsafe JSON file: ${file}`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function samePath(left, right) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function lifecyclePaths(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(env.USERPROFILE || env.HOME || '.', 'AppData', 'Local')
  return path.join(base, 'dsh-desktop-notify', 'lifecycle', 'v1')
}

function defaultStateRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(env.USERPROFILE || env.HOME || '.', 'AppData', 'Local')
  return path.join(base, 'dsh-desktop-notify', 'protocol', 'v1')
}

export function defaultProfileRoot(profile, env = process.env) {
  if (!PROFILE.test(profile)) throw new LifecycleError('invalid-profile', 'profile name contains unsupported characters')
  return path.join(env.DSH_HOME || path.join(env.USERPROFILE || env.HOME || '.', '.dsh'), 'profiles', profile)
}

function exec(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(command, args, windowsProcessOptions({
      timeout: options.timeout ?? 120_000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, ...options.env }, windowsVerbatimArguments: options.verbatim === true,
    }), (error, stdout, stderr) => resolve({
      ok: error === null, code: error?.code ?? 0,
      stdout: String(stdout).trim(), stderr: String(stderr).trim(),
      error: error === null ? '' : String(error.message),
    }))
  })
}

export async function nativeBroker({ packageDir = DEFAULT_PACKAGE_DIR, stateRoot, registryPath = 'Software\\Classes\\dshnotify', action, generation = '', expectedHash = '', snapshotFile = '', ownerPid = 0, leaseMs = 6000 }) {
  if (!REGISTRY_PATH.test(registryPath)) throw new LifecycleError('invalid-registry-path', 'registry path is outside the permitted subtree')
  const script = path.join(packageDir, 'assets', 'protocol-broker.ps1')
  const args = [
    '-Action', action, '-StateRoot', stateRoot, '-EntrySource', path.join(packageDir, 'assets', 'protocol-entry.ps1'),
    '-RegistryPath', registryPath,
  ]
  if (generation !== '') args.push('-Generation', generation)
  if (expectedHash !== '') args.push('-ExpectedHash', expectedHash)
  if (snapshotFile !== '') args.push('-SnapshotFile', snapshotFile)
  if (ownerPid !== 0) args.push('-OwnerPid', String(ownerPid), '-LeaseMs', String(leaseMs))
  const result = await exec(powershellPath(), powershellArgs(script, args), { timeout: 25_000 })
  let parsed
  try { parsed = JSON.parse(result.stdout.split(/\r?\n/u).at(-1)) } catch { parsed = undefined }
  if (!result.ok || parsed === null || typeof parsed !== 'object') {
    return { ok: false, state: 'failed', reason: parsed?.reason || parsed?.error || result.stderr || result.error || 'native broker failed' }
  }
  return parsed
}

export function desiredProtocolCommand(stateRoot) {
  const executable = wscriptPath()
  const launcher = path.join(stateRoot, 'protocol-launcher.vbs')
  return `"${executable}" //B //Nologo "${launcher}" "%1"`
}

/** Official 4.0.0 registration; accepted only for verified migration or removal. */
export function previousProtocolCommand(stateRoot) {
  const executable = powershellPath()
  const entry = path.join(stateRoot, 'protocol-entry.ps1')
  return `"${executable}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${entry}" "%1"`
}

function sameCommand(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return left.toLowerCase() === right.toLowerCase()
}

function legacyScript(command) {
  const match = /^"[^"]*\\System32\\wscript\.exe"\s+\/\/B\s+\/\/Nologo\s+"([^"]+)\\assets\\activate\.vbs"\s+"[^"]+\\dsh-desktop-notify\\actions"\s+"%1"$/iu.exec(command ?? '')
  return match?.[1]
}

/**
 * Classify a native snapshot without guessing from a command prefix. Legacy
 * entries are removable only when their script resolves to the installed
 * package being replaced or removed.
 */
export function classifySnapshot(snapshot, { stateRoot, installedDir }) {
  if (snapshot?.ok !== true) return { kind: 'unreadable', reason: String(snapshot?.reason ?? 'snapshot failed') }
  if (snapshot.state === 'absent') return { kind: 'absent' }
  if (snapshot.state === 'legacy') {
    const script = legacyScript(snapshot.command)
    if (script === undefined || installedDir === undefined) return { kind: 'unverified-legacy', reason: 'legacy command does not identify an installed official handler' }
    let expected = installedDir
    try { expected = realpathSync(installedDir) } catch { /* package absent; lexical check below */ }
    if (!samePath(script, installedDir) && !samePath(script, expected)) return { kind: 'unverified-legacy', reason: 'legacy command points to another installation' }
    return { kind: 'legacy', command: snapshot.command, generation: snapshot.generation }
  }
  if (snapshot.state === 'owned') {
    if (sameCommand(snapshot.command, desiredProtocolCommand(stateRoot))) {
      return { kind: 'modern', command: snapshot.command, generation: snapshot.generation, active: snapshot.active === true }
    }
    if (sameCommand(snapshot.command, previousProtocolCommand(stateRoot))) {
      return { kind: 'modern', outdated: true, command: snapshot.command, generation: snapshot.generation, active: snapshot.active === true }
    }
    return { kind: 'foreign-modern', reason: 'modern handler command differs from the fixed protocol entry' }
  }
  return { kind: 'foreign', reason: 'registry topology is foreign or modified' }
}

export function readInstalledPackage(profileRoot) {
  try {
    const manifestPath = path.join(profileRoot, 'node_modules', ...PACKAGE_NAME.split('/'), 'package.json')
    const manifest = readJson(manifestPath)
    if (manifest.name !== PACKAGE_NAME || typeof manifest.version !== 'string') return undefined
    return {
      dir: path.dirname(manifestPath), manifestPath, name: manifest.name, version: manifest.version,
      sha256: hash(readFileSync(manifestPath)),
    }
  } catch { return undefined }
}

export function stableEntryMatches(packageDir, stateRoot) {
  try {
    for (const name of ['protocol-entry.ps1', 'protocol-launcher.vbs']) {
      const expected = readFileSync(path.join(packageDir, 'assets', name))
      const actual = readFileSync(path.join(stateRoot, name))
      if (expected.length !== actual.length || hash(expected) !== hash(actual)) return false
    }
    return true
  } catch { return false }
}

/**
 * Durable, single-controller lifecycle engine. It is deliberately independent
 * of the DSH/Cordis runtime so it remains available when the plugin is absent.
 */
export class LifecycleController {
  constructor(options = {}) {
    if (options.platform !== undefined && options.platform !== 'win32') throw new LifecycleError('unsupported-platform', 'the notification protocol lifecycle is Windows-only')
    this.env = options.env ?? process.env
    this.storeRoot = options.storeRoot ?? lifecyclePaths(this.env)
    this.stateRoot = options.stateRoot ?? defaultStateRoot(this.env)
    this.registryPath = options.registryPath ?? 'Software\\Classes\\dshnotify'
    this.packageDir = options.packageDir ?? DEFAULT_PACKAGE_DIR
    this.retryDelayMs = options.retryDelayMs ?? 150
    this.maxAttempts = 3
    this.log = options.log ?? (() => {})
    this.native = options.native ?? ((args) => nativeBroker({ packageDir: this.packageDir, stateRoot: this.stateRoot, registryPath: this.registryPath, ...args }))
    this.dsh = options.dsh ?? ((args) => this.#defaultDsh(args))
    this.isHostRunning = options.isHostRunning ?? (() => this.#detectHost())
    this.#ensureProtocolState()
  }

  #ensureProtocolState() {
    for (const dir of [this.stateRoot, path.join(this.stateRoot, 'generations'), path.join(this.stateRoot, 'inbox')]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  }

  #ensureStore() {
    mkdirSync(this.storeRoot, { recursive: true, mode: 0o700 })
    mkdirSync(path.join(this.storeRoot, 'backups'), { recursive: true, mode: 0o700 })
    mkdirSync(path.join(this.storeRoot, 'packages'), { recursive: true, mode: 0o700 })
  }

  #journalPath() { return path.join(this.storeRoot, 'journal.json') }

  #save(tx) {
    tx.updatedAt = new Date().toISOString()
    atomicJson(this.#journalPath(), tx)
    return tx
  }

  #step(tx, phase, detail = {}) {
    tx.phase = phase
    tx.steps = [...(tx.steps ?? []), { phase, at: new Date().toISOString(), ...detail }]
    this.#save(tx)
    this.log({ operation: tx.id, kind: tx.kind, phase, ...detail })
  }

  status() {
    this.#ensureStore()
    let last = null
    try { last = readJson(this.#journalPath()) } catch { /* no transaction yet */ }
    return { version: 1, storeRoot: this.storeRoot, stateRoot: this.stateRoot, last }
  }

  #lock() {
    this.#ensureStore()
    const directory = path.join(this.storeRoot, 'controller.lock')
    for (let i = 0; i < 3; i++) {
      try {
        mkdirSync(directory)
        atomicJson(path.join(directory, 'owner.json'), { pid: process.pid, startedAt: Date.now(), operation: randomUUID() })
        return () => { try { rmSync(directory, { recursive: true, force: true }) } catch { /* leave for dead-owner recovery */ } }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        let owner
        try { owner = readJson(path.join(directory, 'owner.json'), 2048) } catch { owner = undefined }
        if (owner !== undefined && processAlive(owner.pid)) {
          throw new LifecycleError('controller-busy', `another lifecycle operation is active (pid ${owner.pid})`)
        }
        if (owner === undefined) {
          const age = Date.now() - statSync(directory).mtimeMs
          if (age < 5000) throw new LifecycleError('controller-busy', 'another lifecycle operation is acquiring the lock')
        }
        const stale = `${directory}.stale-${randomUUID()}`
        try { renameSync(directory, stale); rmSync(stale, { recursive: true, force: true }) } catch { /* retry acquisition */ }
      }
    }
    throw new LifecycleError('controller-busy', 'could not acquire the lifecycle lock')
  }

  async #detectHost() {
    if (process.platform !== 'win32') return false
    const command = "Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(DeepSeek.Harness|dsh|dsh-web)$' } | Select-Object -First 1 -ExpandProperty Id"
    const result = await exec(powershellPath(), powershellArgs(command, [], { command: true }), { timeout: 8000 })
    return result.ok && /^\d+$/mu.test(result.stdout)
  }

  async #defaultDsh(args) {
    const executable = this.env.DSH_BIN || 'dsh.cmd'
    const quote = (value) => `"${String(value).replaceAll('"', '""')}"`
    // cmd /s strips the outer quote pair; both it and the executable path must
    // be quoted when the executable itself is a .cmd shim.
    const line = `"${[executable, ...args].map(quote).join(' ')}"`
    return await exec(this.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], { timeout: 300_000, verbatim: true })
  }

  async #snapshot() {
    const value = await this.native({ action: 'snapshot' })
    if (value?.ok !== true) throw new LifecycleError('native-unavailable', String(value?.reason ?? value?.error ?? 'native snapshot failed'))
    return value
  }

  #backup(snapshot) {
    if (snapshot.state === 'absent' && snapshot.ok === true) return ''
    if (typeof snapshot.hash !== 'string' || !SHA256.test(snapshot.hash) || typeof snapshot.snapshotBase64 !== 'string') {
      throw new LifecycleError('invalid-snapshot', 'native broker returned no verifiable snapshot')
    }
    const bytes = Buffer.from(snapshot.snapshotBase64, 'base64')
    if (bytes.length === 0 || bytes.length > MAX_BACKUP || hash(bytes) !== snapshot.hash) throw new LifecycleError('invalid-snapshot', 'snapshot digest does not match its bytes')
    const file = path.join(this.storeRoot, 'backups', `${snapshot.hash}.json`)
    if (!existsSync(file)) {
      const fd = openSync(file, 'wx', 0o600)
      try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
    }
    if (hash(readFileSync(file)) !== snapshot.hash) throw new LifecycleError('backup-corrupt', 'saved snapshot failed verification')
    return file
  }

  async #register() {
    this.#ensureProtocolState()
    const generation = randomUUID().toLowerCase()
    const result = await this.native({ action: 'register', generation })
    if (result?.ok !== true || result.state !== 'owned') {
      throw new LifecycleError(result?.reason === 'active-other-owner' ? 'active-owner' : 'registration-failed', `native registration failed: ${result?.reason ?? result?.error ?? 'unknown'}`)
    }
    const snapshot = await this.#snapshot()
    const kind = classifySnapshot(snapshot, { stateRoot: this.stateRoot })
    if (kind.kind !== 'modern' || !stableEntryMatches(this.packageDir, this.stateRoot)) {
      if (snapshot.state === 'owned') await this.#remove(snapshot)
      throw new LifecycleError('registration-not-confirmed', 'registration was reported but native read-back did not match the new handler', {
        classification: kind.kind,
        commandMatches: kind.kind === 'modern',
        entryMatches: stableEntryMatches(this.packageDir, this.stateRoot),
      })
    }
    return { snapshot, generation }
  }

  async #remove(snapshot, why = '') {
    if (snapshot.state === 'absent') return { ok: true, removed: false, state: 'absent' }
    const result = await this.native({ action: 'remove-snapshot', expectedHash: snapshot.hash })
    if (result?.ok !== true) throw new LifecycleError('unregister-not-confirmed', `native unregistration was refused or failed: ${result?.reason ?? result?.error ?? why}`, { native: result })
    const after = await this.#snapshot()
    if (after.state !== 'absent') throw new LifecycleError('unregister-not-confirmed', 'registration remains after unregistration')
    return { ok: true, removed: true, state: 'absent' }
  }

  async #restore(snapshot, file) {
    const current = await this.#snapshot()
    if (current.state !== 'absent') {
      throw new LifecycleError('restore-conflict', `cannot restore while registration state is ${current.state}`, { current })
    }
    const result = await this.native({ action: 'restore-snapshot', expectedHash: snapshot.hash, snapshotFile: file })
    if (result?.ok !== true) throw new LifecycleError('restore-failed', String(result?.reason ?? result?.error ?? 'native restore failed'))
    const after = await this.#snapshot()
    if (after.hash !== snapshot.hash) throw new LifecycleError('restore-not-confirmed', 'restored registration hash differs from the saved snapshot')
    return after
  }

  async #requireStopped(profileRoot) {
    if (await this.isHostRunning(profileRoot)) {
      throw new LifecycleError('host-running', 'close DSH for this profile before changing the installed plugin; no unsafe registry transaction was started')
    }
  }

  async #backupInstalled(installed) {
    if (installed === undefined) return ''
    const dest = path.join(this.storeRoot, 'packages', `${installed.version}-${installed.sha256.slice(0, 12)}-${Date.now()}`)
    cpSync(installed.dir, dest, { recursive: true, dereference: true, errorOnExist: true, force: false })
    return dest
  }

  async #dshAdd(profile, spec) {
    const result = await this.dsh(['plugin', '--profile', profile, 'add', spec])
    if (!result?.ok) throw new LifecycleError('package-operation-failed', `DSH package installation failed: ${result?.stderr || result?.error || result?.stdout || 'unknown'}`)
    return result
  }

  async #dshRemove(profile) {
    const result = await this.dsh(['plugin', '--profile', profile, 'remove', PACKAGE_NAME])
    if (!result?.ok) throw new LifecycleError('package-operation-failed', `DSH package removal failed: ${result?.stderr || result?.error || result?.stdout || 'unknown'}`)
    return result
  }

  /**
   * Installation and update share one transaction. preUpdate corrects the
   * old registration before package replacement; post checks are followed by
   * an explicit rollback attempt whenever a durable backup exists.
   */
  async install(kind, options) {
    if (kind !== 'install' && kind !== 'update') throw new LifecycleError('invalid-operation', 'expected install or update')
    if (!options?.profile || !options?.spec) throw new LifecycleError('invalid-arguments', 'profile and package spec are required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.#lock()
    const tx = { id: randomUUID(), kind, phase: 'preflight', attempts: 1, maxAttempts: 1, profile: options.profile, spec: options.spec, expectedVersion: options.expectedVersion, steps: [], createdAt: new Date().toISOString() }
    let backup = ''
    let previous
    let previousSnapshot
    let packageMutated = false
    try {
      if (existsSync(path.join(this.storeRoot, 'journal.json'))) {
        const prior = readJson(this.#journalPath())
        if (prior.id !== tx.id && !['completed', 'uninstalled', 'rolled-back', 'failed-restored'].includes(prior.phase)) {
          throw new LifecycleError('unfinished-transaction', `an unfinished ${prior.kind} transaction exists; run recover first`)
        }
      }
      this.#save(tx)
      previous = readInstalledPackage(profileRoot)
      tx.previous = previous === undefined ? null : { version: previous.version, sha256: previous.sha256, dir: previous.dir }
      previousSnapshot = await this.#snapshot()
      backup = this.#backup(previousSnapshot)
      tx.previousSnapshot = { state: previousSnapshot.state, hash: previousSnapshot.hash || '', backup }
      tx.previousPackageBackup = await this.#backupInstalled(previous)
      this.#step(tx, 'pre-flight-recorded', { version: previous?.version ?? null, registration: previousSnapshot.state })
      const classified = classifySnapshot(previousSnapshot, { stateRoot: this.stateRoot, installedDir: previous?.dir })
      if (classified.kind === 'foreign' || classified.kind === 'foreign-modern' || classified.kind === 'unverified-legacy' || classified.kind === 'unreadable') {
        throw new LifecycleError('foreign-registration', `refusing to modify an unrecognized or modified registration: ${classified.reason ?? classified.kind}`)
      }
      if (classified.kind === 'legacy') {
        this.#step(tx, 'correcting-legacy', { removedOldTopology: true })
        await this.#remove(previousSnapshot)
        tx.correctedOldRemoved = true
        try { await this.#register() } catch (error) {
          await this.#restore(previousSnapshot, backup)
          throw new LifecycleError('correction-rolled-back', `old registration was restored after new registration failed: ${error.message}`)
        }
        tx.newRegistration = (await this.#snapshot()).hash
        this.#step(tx, 'legacy-corrected', { registration: 'owned' })
      } else if (classified.kind === 'modern') {
        this.#step(tx, 'correction-skipped', { reason: 'same-registration-method' })
      } else {
        this.#step(tx, 'correction-skipped', { reason: 'no-existing-registration' })
      }
      tx.phase = 'installing'
      this.#save(tx)
      this.log({ operation: tx.id, kind, phase: 'installing' })
      packageMutated = true
      await this.#dshAdd(options.profile, options.spec)
      const installed = readInstalledPackage(profileRoot)
      if (installed === undefined) throw new LifecycleError('install-not-confirmed', 'DSH package manager returned success but the plugin is not installed')
      const expected = options.expectedVersion
      if (expected !== undefined && installed.version !== expected) throw new LifecycleError('wrong-installed-version', `expected ${expected}, found ${installed.version}`)
      tx.installed = { version: installed.version, sha256: installed.sha256 }
      this.#step(tx, 'package-installed', { version: installed.version })
      // Registration is idempotent for the same method. The bootstrap owner
      // has no heartbeat and the next real runtime generation hands it off.
      const registered = await this.#register()
      tx.newRegistration = registered.snapshot.hash
      if (!stableEntryMatches(this.packageDir, this.stateRoot)) throw new LifecycleError('entry-not-confirmed', 'stable protocol entry does not match the newly installed package')
      tx.phase = 'completed'
      this.#step(tx, 'completed', { version: installed.version, registration: 'owned', activation: 'pending-next-runtime-start' })
      return {
        ok: true, operation: tx.id, kind, version: installed.version, registration: 'owned',
        corrected: classified.kind === 'legacy' || classified.outdated === true,
        skipped: classified.kind === 'modern' && classified.outdated !== true,
        activation: 'pending-next-runtime-start',
      }
    } catch (error) {
      tx.error = String(error.message)
      this.#save(tx)
      if (packageMutated || tx.correctedOldRemoved === true) {
        const recovery = await this.#rollbackInstall(tx, backup, previousSnapshot, previous, options)
        tx.rollback = recovery
        if (recovery.ok) tx.phase = 'rolled-back'
        else tx.phase = 'recovery-required'
        this.#save(tx)
      }
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('install-failed', String(error.message), { operation: tx.id })
    } finally { unlock() }
  }

  async #rollbackInstall(tx, backup, snapshot, previous, options) {
    const actions = []
    try {
      const profileRoot = defaultProfileRoot(options.profile, this.env)
      if (tx.previousPackageBackup) {
        await this.#dshAdd(options.profile, tx.previousPackageBackup)
        const now = readInstalledPackage(profileRoot)
        if (now === undefined || now.version !== previous.version) throw new Error('previous package read-back failed')
        actions.push('package-restored')
      } else if (tx.installed !== undefined) {
        await this.#dshRemove(options.profile)
        if (readInstalledPackage(profileRoot) !== undefined) throw new Error('new package removal read-back failed')
        actions.push('new-package-removed')
      }
      if (snapshot.state === 'absent') {
        const current = await this.#snapshot()
        if (current.state !== 'absent') await this.#remove(current)
        actions.push('registration-restored-absent')
      } else if (backup) {
        const current = await this.#snapshot()
        if (current.hash !== snapshot.hash) {
          if (current.state !== 'absent') await this.#remove(current)
          await this.#restore(snapshot, backup)
        }
        actions.push('registration-restored')
      }
      return { ok: true, actions }
    } catch (error) {
      return { ok: false, actions, error: String(error.message), manual: true }
    }
  }

  async #verifyUninstall(profileRoot) {
    const current = await this.#snapshot()
    const installed = readInstalledPackage(profileRoot)
    return { ok: current.state === 'absent' && installed === undefined, registration: current.state, packageInstalled: installed !== undefined }
  }

  /**
   * Total attempts are exactly maxAttempts (3), including the first. Before
   * each retry both the old package and its exact registration are restored.
   */
  async uninstall(options) {
    if (!options?.profile) throw new LifecycleError('invalid-arguments', 'profile is required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.#lock()
    const tx = { id: randomUUID(), kind: 'uninstall', phase: 'preflight', attempts: 0, maxAttempts: this.maxAttempts, profile: options.profile, steps: [], createdAt: new Date().toISOString() }
    let snapshot
    let backup
    let previous
    try {
      this.#save(tx)
      previous = readInstalledPackage(profileRoot)
      if (previous === undefined) throw new LifecycleError('not-installed', 'the notification plugin is not installed in this profile')
      snapshot = await this.#snapshot()
      backup = this.#backup(snapshot)
      tx.previous = { version: previous.version, sha256: previous.sha256, dir: previous.dir }
      tx.previousSnapshot = { state: snapshot.state, hash: snapshot.hash || '', backup }
      tx.previousPackageBackup = await this.#backupInstalled(previous)
      this.#step(tx, 'pre-flight-recorded', { version: previous.version, registration: snapshot.state })
      const classified = classifySnapshot(snapshot, { stateRoot: this.stateRoot, installedDir: previous.dir })
      if (classified.kind === 'foreign' || classified.kind === 'foreign-modern' || classified.kind === 'unverified-legacy' || classified.kind === 'unreadable') {
        throw new LifecycleError('foreign-registration', `refusing to unregister an unrecognized or modified registration: ${classified.reason ?? classified.kind}`)
      }
      if ((classified.kind === 'modern' || classified.kind === 'legacy') && snapshot.active === true) {
        throw new LifecycleError('active-owner', 'another live notification owner still holds this registration; it was not unregistered')
      }
      for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
        tx.attempts = attempt
        tx.phase = 'uninstalling'
        this.#step(tx, 'pre-uninstall', { attempt })
        const before = await this.#snapshot()
        if (before.hash !== snapshot.hash) throw new LifecycleError('uninstall-changed', 'registration changed before the uninstall attempt; nothing was removed')
        let removed = false
        try {
          await this.#remove(before)
          removed = true
          this.#step(tx, 'pre-uninstall-verified', { attempt, registration: 'absent' })
          await this.#dshRemove(options.profile)
          const verdict = await this.#verifyUninstall(profileRoot)
          if (!verdict.ok) throw new LifecycleError('post-uninstall-failed', `post-uninstall check failed: registration=${verdict.registration}, packageInstalled=${verdict.packageInstalled}`)
          tx.phase = 'uninstalled'
          this.#step(tx, 'post-uninstall-verified', { attempt, registration: 'absent', packageInstalled: false })
          return { ok: true, operation: tx.id, attempts: attempt, maxAttempts: this.maxAttempts, registration: 'absent', packageInstalled: false }
        } catch (error) {
          this.#step(tx, 'attempt-failed', { attempt, error: String(error.message) })
          let restored = false
          let rollbackError = ''
          try {
            const now = await this.#snapshot()
            if (now.state === 'absent') {
              if (snapshot.state !== 'absent') await this.#restore(snapshot, backup)
            } else if (removed && now.hash !== snapshot.hash) {
              throw new LifecycleError('rollback-conflict', 'registration was changed by another writer during rollback')
            }
            if (readInstalledPackage(profileRoot) === undefined) {
              await this.#dshAdd(options.profile, tx.previousPackageBackup)
              const installed = readInstalledPackage(profileRoot)
              if (installed === undefined || installed.version !== previous.version) throw new Error('restored package version mismatch')
            }
            const restoredRegistration = await this.#snapshot()
            if (restoredRegistration.hash !== snapshot.hash) throw new Error('restored registration does not match pre-uninstall snapshot')
            restored = true
            tx.lastRollback = { attempt, restored: true }
            this.#step(tx, 'rolled-back-before-retry', { attempt, restored: true })
          } catch (rollbackFailure) {
            rollbackError = String(rollbackFailure.message)
            tx.lastRollback = { attempt, restored: false, error: rollbackError }
            this.#step(tx, 'rollback-failed', { attempt, error: rollbackError })
          }
          if (!restored) {
            tx.phase = 'recovery-required'
            tx.error = `attempt ${attempt} failed: ${error.message}; rollback failed: ${rollbackError}`
            this.#save(tx)
            throw new LifecycleError('recovery-required', tx.error, { attempts: attempt, restored: false })
          }
          if (attempt < this.maxAttempts) {
            tx.phase = 'retry-wait'
            this.#save(tx)
            await delay(this.retryDelayMs * attempt)
          }
        }
      }
      tx.phase = 'failed-restored'
      tx.error = `uninstall failed after ${this.maxAttempts} attempts; previous installation and registration were restored`
      this.#save(tx)
      throw new LifecycleError('uninstall-exhausted', tx.error, { attempts: this.maxAttempts, restored: true })
    } finally { unlock() }
  }

  /** Repair only an already verified official registration; never invent ownership. */
  async repair(options) {
    if (!options?.profile) throw new LifecycleError('invalid-arguments', 'profile is required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.#lock()
    const tx = { id: randomUUID(), kind: 'repair', phase: 'preflight', attempts: 1, maxAttempts: 1, profile: options.profile, steps: [], createdAt: new Date().toISOString() }
    try {
      const installed = readInstalledPackage(profileRoot)
      if (installed === undefined) throw new LifecycleError('not-installed', 'the notification plugin is not installed in this profile')
      const before = await this.#snapshot()
      this.#save(tx)
      const kind = classifySnapshot(before, { stateRoot: this.stateRoot, installedDir: installed.dir })
      if (kind.kind === 'modern' && kind.outdated !== true && stableEntryMatches(this.packageDir, this.stateRoot)) {
        this.#step(tx, 'completed', { skipped: true, reason: 'same-registration-method' })
        return { ok: true, operation: tx.id, skipped: true, registration: 'owned' }
      }
      if (kind.kind === 'foreign' || kind.kind === 'foreign-modern' || kind.kind === 'unverified-legacy' || kind.kind === 'unreadable') throw new LifecycleError('foreign-registration', `refusing to change unrecognized registration: ${kind.reason ?? kind.kind}`)
      const backup = this.#backup(before)
      tx.previousSnapshot = { state: before.state, hash: before.hash || '', backup }
      if (kind.kind === 'modern') {
        // Same command; deploy the updated stable entry with a new idempotent registration.
        await this.#register()
        this.#step(tx, 'completed', { corrected: false, refreshedEntry: true })
        return { ok: true, operation: tx.id, registration: 'owned', refreshedEntry: true }
      }
      if (kind.kind === 'legacy') await this.#remove(before)
      await this.#register()
      const after = await this.#snapshot()
      if (after.state !== 'owned' || !stableEntryMatches(this.packageDir, this.stateRoot)) throw new Error('repair read-back failed')
      tx.phase = 'completed'
      this.#step(tx, 'completed', { corrected: kind.kind === 'legacy', registration: 'owned' })
      return { ok: true, operation: tx.id, registration: 'owned', corrected: kind.kind === 'legacy' }
    } catch (error) {
      tx.error = String(error.message)
      this.#step(tx, 'failed', { error: tx.error })
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('repair-failed', String(error.message))
    } finally { unlock() }
  }

  /**
   * Durable recovery entry point. It restores only states recorded by this
   * controller and refuses when a different live registration has appeared.
   */
  async recover() {
    await this.#requireStopped('')
    const unlock = this.#lock()
    try {
      let tx
      try { tx = readJson(this.#journalPath()) } catch { return { ok: true, recovered: false, reason: 'no-journal' } }
      if (['completed', 'uninstalled', 'rolled-back', 'failed-restored'].includes(tx.phase)) return { ok: true, recovered: false, reason: 'already-terminal', phase: tx.phase }
      if (tx.phase === 'recovery-required') return { ok: false, recovered: false, reason: 'manual-recovery-required', error: tx.error }
      const profileRoot = defaultProfileRoot(tx.profile, this.env)
      const installed = readInstalledPackage(profileRoot)
      if (tx.kind === 'uninstall') {
        if (tx.previousSnapshot?.state !== 'absent') {
          const current = await this.#snapshot()
          if (current.hash !== tx.previousSnapshot.hash) {
            if (current.state !== 'absent') throw new LifecycleError('recovery-conflict', 'unfinished uninstall found a changed or foreign registration')
            const backup = tx.previousSnapshot.backup
            const saved = readFileSync(backup)
            if (hash(saved) !== tx.previousSnapshot.hash) throw new LifecycleError('backup-corrupt', 'saved registration backup is corrupt')
            await this.#restore(tx.previousSnapshot, backup)
          }
        }
        if (installed === undefined && tx.previousPackageBackup) {
          await this.#dshAdd(tx.profile, tx.previousPackageBackup)
        }
        tx.phase = 'failed-restored'
        tx.recovery = 'restored-pre-uninstall'
        this.#save(tx)
        return { ok: true, recovered: true, phase: tx.phase, recovery: tx.recovery }
      }
      // An interrupted install/update is rolled back to the recorded previous
      // package and exact registry snapshot; a fresh install rolls back to none.
      const previousVersion = tx.previous?.version
      const packageChanged = tx.previousPackageBackup && (
        installed === undefined || installed.version !== previousVersion
        || directoryDigest(installed.dir) !== directoryDigest(tx.previousPackageBackup)
      )
      if (packageChanged) {
        await this.#dshAdd(tx.profile, tx.previousPackageBackup)
        const restoredPackage = readInstalledPackage(profileRoot)
        if (restoredPackage === undefined || restoredPackage.version !== previousVersion || directoryDigest(restoredPackage.dir) !== directoryDigest(tx.previousPackageBackup)) {
          throw new Error('recovery package read-back failed')
        }
      } else if (tx.previous === null && installed !== undefined) {
        // DSH may have installed the new package before the controller could
        // persist its read-back. There was no previous package, so recovery
        // must remove this one rather than claiming a rollback that did nothing.
        await this.#dshRemove(tx.profile)
        if (readInstalledPackage(profileRoot) !== undefined) throw new Error('recovery package removal read-back failed')
      }
      if (tx.previousSnapshot) {
        const current = await this.#snapshot()
        if (current.hash !== tx.previousSnapshot.hash) {
          if (current.state !== 'absent') {
            // Only an official handler deployed by this controller may be
            // withdrawn. A foreign, modified or moved installation stays
            // untouched and needs an operator to resolve the conflict.
            const kind = classifySnapshot(current, { stateRoot: this.stateRoot, installedDir: installed?.dir })
            if (kind.kind !== 'modern') throw new LifecycleError('recovery-conflict', 'a different or modified registration appeared during recovery')
            await this.#remove(current)
          }
          if (tx.previousSnapshot.state !== 'absent') {
            if (!tx.previousSnapshot.backup) throw new LifecycleError('backup-missing', 'saved registration backup path is missing')
            if (hash(readFileSync(tx.previousSnapshot.backup)) !== tx.previousSnapshot.hash) throw new LifecycleError('backup-corrupt', 'saved registration backup is corrupt')
            await this.#restore(tx.previousSnapshot, tx.previousSnapshot.backup)
          }
        }
      }
      tx.phase = 'rolled-back'
      tx.recovery = 'restored-pre-install'
      this.#save(tx)
      return { ok: true, recovered: true, phase: tx.phase, recovery: tx.recovery }
    } finally { unlock() }
  }
}
