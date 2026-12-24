import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LifecycleError, TransactionStore, atomicJson, atomicWrite, digestDirectory, digestPayloadFiles, readJson,
  retryUninstall, sha256,
} from './lifecycle-core.js'
import { defaultProfileRoot, readInstalledPackage } from './lifecycle.js'
import { MacServiceClient, SERVICE_LABEL, launchAgentPlistPath, macStateRoot } from './macos-service.js'

const PACKAGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const TERMINAL_ACTIVE = ['completed', 'uninstalled', 'rolled-back']

function command(command, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: error === null, code: error?.code ?? 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error?.message })
    })
  })
}

function xmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

export function renderLaunchAgent({ stateRoot, currentPath }) {
  const args = [
    path.join(currentPath, 'runtime', 'node'),
    path.join(currentPath, 'assets', 'macos-notification-agent.mjs'),
    '--state', stateRoot,
  ]
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>Label</key>', `  <string>${xmlEscape(SERVICE_LABEL)}</string>`,
    '  <key>ProgramArguments</key><array>', ...args.map((arg) => `    <string>${xmlEscape(arg)}</string>`), '  </array>',
    '  <key>WorkingDirectory</key>', `  <string>${xmlEscape(stateRoot)}</string>`,
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    '  <key>ThrottleInterval</key><integer>10</integer>',
    '  <key>Umask</key><integer>63</integer>',
    '  <key>StandardOutPath</key>', `  <string>${xmlEscape(path.join(stateRoot, 'logs', 'agent.stdout.log'))}</string>`,
    '  <key>StandardErrorPath</key>', `  <string>${xmlEscape(path.join(stateRoot, 'logs', 'agent.stderr.log'))}</string>`,
    '</dict></plist>', '',
  ].join('\n')
}

export function locateTerminalNotifierApp(packageJsonPath) {
  let cursor = path.dirname(path.resolve(packageJsonPath))
  for (let i = 0; i < 3; i += 1) {
    for (const candidate of [
      path.join(cursor, 'vendor', 'mac.noindex', 'terminal-notifier.app'),
      path.join(cursor, 'vendor', 'terminal-notifier.app'),
    ]) {
      if (existsSync(candidate)) return candidate
    }
    cursor = path.dirname(cursor)
  }
  return undefined
}

function replaceLink(link, target) {
  const temporary = `${link}.${randomUUID()}.new`
  const type = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(target, temporary, type)
  try {
    if (process.platform === 'win32' && (existsSync(link) || isLink(link))) {
      removeOwnedFile(link)
      if (existsSync(link) || isLink(link)) throw new Error('cannot replace current generation link')
    }
    renameSync(temporary, link)
  } finally {
    if (isLink(temporary)) removeOwnedFile(temporary)
  }
}

function isLink(file) {
  try {
    if (lstatSync(file).isSymbolicLink()) return true
    if (process.platform !== 'win32') return false
    // Recent Node versions resolve Windows junctions in lstat/readlink; the
    // native real path still distinguishes a junction from a real directory.
    return path.resolve(realpathSync.native(file)).toLowerCase() !== path.resolve(file).toLowerCase()
  } catch { return false }
}

function removeOwnedFile(file) {
  if (isLink(file)) {
    // On Windows a junction is a directory reparse point for rmSync; this
    // removes only the junction entry and preserves its target.
    if (process.platform === 'win32') rmSync(file, { recursive: true, force: true })
    else unlinkSync(file)
  }
  else if (existsSync(file)) rmSync(file, { recursive: false, force: true })
}

function removeTree(directory) {
  if (!existsSync(directory)) return
  rmSync(directory, { recursive: true, force: true })
}

function assertPlainDirectory(directory) {
  const info = lstatSync(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new LifecycleError('invalid-generation', 'generation must be a real directory')
  return realpathSync.native(directory)
}

/**
 * macOS controller. Registration is the managed LaunchAgent itself; package
 * manager effects are never invoked by macOS install scripts.
 */
export class MacLifecycleController {
  constructor(options = {}) {
    this.env = options.env ?? process.env
    this.stateRoot = options.stateRoot ?? macStateRoot(this.env)
    this.plistPath = options.plistPath ?? launchAgentPlistPath(this.env)
    this.packageDir = options.packageDir ?? PACKAGE_DIR
    this.uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 501)
    this.domain = options.domain ?? `gui/${this.uid}`
    this.runtimePath = options.runtimePath ?? this.env.DSH_NOTIFY_NODE ?? process.execPath
    this.notifierApp = options.notifierApp
    this.legacyAdapters = options.legacyAdapters ?? []
    this.maxAttempts = options.maxAttempts ?? 3
    this.healthAttempts = options.healthAttempts ?? 10
    this.healthDelayMs = options.healthDelayMs ?? 100
    this.clock = options.clock ?? (() => Date.now())
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.runner = options.runner ?? ((args) => command('/bin/launchctl', args))
    this.commandRunner = options.commandRunner ?? command
    this.dsh = options.dsh ?? ((args) => this.#defaultDsh(args))
    this.isHostRunning = options.isHostRunning ?? (() => this.#defaultHostRunning())
    this.preparePayload = options.preparePayload ?? ((version) => this.#preparePayload(version))
    this.log = options.log ?? (() => {})
    this.client = new MacServiceClient({ stateRoot: this.stateRoot, timeoutMs: options.pingTimeoutMs ?? 1000, clock: this.clock })
    this.store = new TransactionStore(path.join(this.stateRoot, 'transactions'), {
      log: this.log, retryDelayMs: options.retryDelayMs ?? 150, sleep: this.sleep,
    })
    this.currentPath = path.join(this.stateRoot, 'current')
    this.generationsPath = path.join(this.stateRoot, 'generations')
  }

  async #defaultDsh(args) {
    return await this.commandRunner(this.env.DSH_BIN || 'dsh', args, 300_000)
  }

  async #defaultHostRunning() {
    if (process.platform !== 'darwin') return false
    const result = await this.commandRunner('/bin/ps', ['-axo', 'pid=,comm='])
    if (!result.ok) return true
    return result.stdout.split('\n').some((line) => {
      const match = line.trim().match(/^(\d+)\s+(.+)$/u)
      if (!match || Number(match[1]) === process.pid) return false
      return /(?:^|\/)(?:dsh|DeepSeek Harness)$/u.test(match[2])
    })
  }

  #launch(args) {
    return this.runner(args)
  }

  async #job() {
    const result = await this.#launch(['print', `${this.domain}/${SERVICE_LABEL}`])
    if (result.ok) return { loaded: true }
    const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    if (result.code === 113 || /could not find service|service not found|no such process|not loaded/iu.test(text)) return { loaded: false }
    throw new LifecycleError('launchctl-unreadable', `launchctl print failed: ${text.trim() || result.code}`)
  }

  #plistText() { return renderLaunchAgent({ stateRoot: this.stateRoot, currentPath: this.currentPath }) }

  #ownRecord() {
    if (!isLink(this.currentPath)) return undefined
    const real = assertPlainDirectory(realpathSync.native(this.currentPath))
    const generationsRoot = assertPlainDirectory(this.generationsPath)
    if (!real.startsWith(`${generationsRoot}${path.sep}`) || path.dirname(real) !== generationsRoot) {
      throw new LifecycleError('invalid-generation', 'current generation resolves outside managed storage')
    }
    const manifestPath = path.join(real, 'manifest.json')
    const manifestInfo = lstatSync(manifestPath)
    if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size > 16 * 1024) throw new LifecycleError('invalid-manifest', 'unsafe generation manifest')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (manifest.v !== 1 || manifest.protocol !== 1 || manifest.generation !== path.basename(real) || typeof manifest.version !== 'string' || manifest.version.length === 0
      || typeof manifest.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(manifest.payloadSha256)) throw new LifecycleError('invalid-manifest', 'generation manifest is incomplete')
    for (const required of ['runtime/node', 'assets/macos-notification-agent.mjs', 'terminal-notifier.app/Contents/MacOS/terminal-notifier']) {
      const info = lstatSync(path.join(real, required))
      if (!info.isFile() || info.isSymbolicLink()) throw new LifecycleError('invalid-generation', `missing managed file: ${required}`)
    }
    let payloadSha256
    try { payloadSha256 = digestPayloadFiles(real) } catch (error) { throw new LifecycleError('invalid-generation', error.message) }
    if (payloadSha256 !== manifest.payloadSha256) throw new LifecycleError('generation-corrupt', 'generation files do not match their recorded digest')
    let plist
    if (existsSync(this.plistPath) || isLink(this.plistPath)) {
      if (isLink(this.plistPath)) throw new LifecycleError('plist-modified', 'registration plist must not be a symbolic link')
      plist = readFileSync(this.plistPath)
      if (plist.toString('utf8') !== this.#plistText()) throw new LifecycleError('plist-modified', 'registration plist does not match managed content')
    }
    return { dir: real, manifest, plist, plistSha256: plist === undefined ? undefined : sha256(plist) }
  }

  async #ping(generation) {
    try {
      const result = await this.client.ping()
      return result.generation === generation ? result : undefined
    } catch { return undefined }
  }

  async #inspect() {
    const job = await this.#job()
    let owned
    let ownershipError
    try { owned = this.#ownRecord() } catch (error) { ownershipError = error.message }
    if (owned !== undefined) {
      // A missing plist with a loaded job cannot establish which launchd job
      // owns the label. Never claim or replace that registration.
      if (owned.plist === undefined && job.loaded) {
        return { kind: 'foreign', loaded: true, healthy: false, reason: 'loaded job has no owned registration plist', registration: 'foreign' }
      }
      const health = job.loaded ? await this.#ping(owned.manifest.generation) : undefined
      return {
        kind: 'managed', loaded: job.loaded, healthy: health !== undefined, generation: owned.manifest.generation,
        version: owned.manifest.version, owned, registration: job.loaded && health ? 'registered' : 'degraded',
      }
    }
    if (job.loaded || existsSync(this.plistPath) || isLink(this.currentPath)) {
      return { kind: 'foreign', loaded: job.loaded, healthy: false, reason: ownershipError ?? 'unrecognized registration at the managed label', registration: 'foreign' }
    }
    for (let index = 0; index < this.legacyAdapters.length; index += 1) {
      const adapter = this.legacyAdapters[index]
      const snapshot = await adapter.detect()
      if (snapshot?.state !== 'absent') return { kind: 'legacy', adapter: index, snapshot, loaded: true, healthy: false, registration: 'legacy' }
    }
    return { kind: 'absent', loaded: false, healthy: false, registration: 'absent' }
  }

  async status() {
    let tx
    try { tx = this.store.read() } catch { tx = undefined }
    const transaction = tx === undefined ? null : { id: tx.id, kind: tx.kind, phase: tx.phase, attempts: tx.attempts ?? 0, updatedAt: tx.updatedAt, error: tx.error }
    try {
      const info = await this.#inspect()
      return {
        ok: info.kind === 'managed' && info.healthy,
        platform: 'darwin', label: SERVICE_LABEL, stateRoot: this.stateRoot,
        service: { state: info.kind === 'managed' ? info.registration : info.kind, healthy: info.healthy, loaded: info.loaded, generation: info.generation ?? null, version: info.version ?? null },
        pendingTransaction: transaction,
        ...(info.reason ? { reason: info.reason } : {}),
      }
    } catch (error) {
      return { ok: false, platform: 'darwin', label: SERVICE_LABEL, stateRoot: this.stateRoot, service: { state: 'unreadable', healthy: false, error: error.message }, pendingTransaction: transaction }
    }
  }

  #backupRegistration(tx, info) {
    let record
    if (info.kind === 'managed') record = {
      kind: 'managed', generation: info.generation, loaded: info.loaded,
      plistBase64: info.owned.plist === undefined ? null : info.owned.plist.toString('base64'),
    }
    else if (info.kind === 'legacy') record = { kind: 'legacy', adapter: info.adapter, snapshot: info.snapshot }
    else if (info.kind === 'absent') record = { kind: 'absent' }
    else throw new LifecycleError('foreign-registration', `refusing to modify unrecognized registration: ${info.reason ?? info.kind}`)
    const backup = this.store.backupFile('registration', Buffer.from(JSON.stringify(record)))
    tx.previousRegistration = { file: backup.file, sha256: backup.sha256, kind: record.kind }
    return record
  }

  #loadRegistrationBackup(tx) {
    const saved = tx.previousRegistration
    if (saved === undefined) return { kind: 'absent' }
    if (typeof saved.file !== 'string' || !path.resolve(saved.file).startsWith(`${path.resolve(this.store.root)}${path.sep}`)) throw new LifecycleError('backup-invalid', 'registration backup path is outside the transaction store')
    const bytes = readFileSync(saved.file)
    if (sha256(bytes) !== saved.sha256) throw new LifecycleError('backup-corrupt', 'registration backup failed verification')
    return JSON.parse(bytes.toString('utf8'))
  }

  async #ensureAbsent() {
    // Re-establish ownership before the destructive step. A rollback or a
    // retry can run after another process has installed or edited the plist;
    // never boot out or delete that unrelated registration.
    const before = await this.#inspect()
    if (before.kind === 'foreign') {
      throw new LifecycleError('foreign-registration', `refusing to unregister an unrecognized registration: ${before.reason}`)
    }
    if (before.kind !== 'managed') {
      if (isLink(this.plistPath) || existsSync(this.plistPath) || (await this.#job()).loaded) {
        throw new LifecycleError('foreign-registration', 'registration appeared while checking for removal')
      }
      return true
    }
    await this.#bootoutJob()
    const after = this.#ownRecord()
    if (after === undefined || after.plistSha256 !== before.owned.plistSha256) {
      throw new LifecycleError('foreign-registration', 'registration changed while unregistering; refused to remove it')
    }
    if (existsSync(this.plistPath) || isLink(this.plistPath)) removeOwnedFile(this.plistPath)
    if (existsSync(this.plistPath) || isLink(this.plistPath)) throw new LifecycleError('unregister-not-confirmed', 'registration plist remains after removal')
    return true
  }

  async #bootoutJob() {
    let job = await this.#job()
    if (job.loaded) {
      await this.#launch(['bootout', `${this.domain}/${SERVICE_LABEL}`])
      job = await this.#job()
    }
    if (job.loaded) throw new LifecycleError('unregister-not-confirmed', 'LaunchAgent remains loaded after bootout')
  }

  async #unregisterRecord(record) {
    if (record.kind === 'managed') return await this.#ensureAbsent()
    if (record.kind === 'legacy') {
      const adapter = this.legacyAdapters[record.adapter]
      if (adapter === undefined) throw new LifecycleError('legacy-adapter-missing', 'no adapter for the recorded legacy registration')
      await adapter.unregister(record.snapshot)
      if (!(await adapter.verifyAbsent(record.snapshot))) throw new LifecycleError('unregister-not-confirmed', 'legacy registration remains after removal')
      return true
    }
    if (record.kind === 'absent') return true
    throw new LifecycleError('invalid-backup', 'unknown registration kind')
  }

  async #registerGeneration(generation, mode) {
    if (isLink(this.plistPath)) throw new LifecycleError('plist-modified', 'registration plist must not be a symbolic link')
    if (!existsSync(this.plistPath)) {
      mkdirSync(path.dirname(this.plistPath), { recursive: true, mode: 0o700 })
      atomicWrite(this.plistPath, this.#plistText(), 0o600)
    }
    const record = this.#ownRecord()
    if (record === undefined || record.manifest.generation !== generation) throw new LifecycleError('generation-missing', 'new generation is not active on disk')
    const job = await this.#job()
    if (mode === 'kickstart' && job.loaded) {
      await this.#launch(['kickstart', '-k', `${this.domain}/${SERVICE_LABEL}`])
    } else {
      await this.#bootoutJob()
      await this.#launch(['bootstrap', this.domain, this.plistPath])
    }
    let health
    for (let n = 0; n < this.healthAttempts; n += 1) {
      health = await this.#ping(generation)
      if (health !== undefined) break
      await this.sleep(this.healthDelayMs)
    }
    const now = await this.#job()
    if (!now.loaded || health === undefined) throw new LifecycleError('registration-not-confirmed', 'LaunchAgent did not become healthy with the expected generation')
    return health
  }

  async #restoreRegistration(record) {
    if (record.kind === 'absent') { await this.#ensureAbsent(); return }
    if (record.kind === 'managed') {
      if (typeof record.generation !== 'string' || !/^[A-Za-z0-9-]+$/u.test(record.generation)) throw new LifecycleError('backup-invalid', 'invalid saved generation')
      const dir = this.#generationPath(record.generation)
      const manifest = readJson(path.join(dir, 'manifest.json'), 16 * 1024)
      if (manifest.v !== 1 || manifest.protocol !== 1 || manifest.generation !== record.generation || typeof manifest.payloadSha256 !== 'string'
        || !/^[a-f0-9]{64}$/u.test(manifest.payloadSha256)) throw new LifecycleError('backup-invalid', 'saved generation manifest is invalid')
      for (const required of ['runtime/node', 'assets/macos-notification-agent.mjs', 'terminal-notifier.app/Contents/MacOS/terminal-notifier']) {
        const stat = lstatSync(path.join(dir, required))
        if (!stat.isFile() || stat.isSymbolicLink()) throw new LifecycleError('backup-invalid', `saved generation is missing ${required}`)
      }
      let digest
      try { digest = digestPayloadFiles(dir) } catch (error) { throw new LifecycleError('backup-invalid', error.message) }
      if (digest !== manifest.payloadSha256) throw new LifecycleError('backup-corrupt', 'saved generation files failed verification')
      await this.#ensureAbsent()
      replaceLink(this.currentPath, dir)
      // A degraded managed state with no plist was unregistered. Restore that
      // exact state rather than creating a registration the user did not have.
      if (record.plistBase64 === null) return
      if (typeof record.plistBase64 !== 'string') throw new LifecycleError('backup-invalid', 'saved registration plist is invalid')
      atomicWrite(this.plistPath, Buffer.from(record.plistBase64, 'base64'), 0o600)
      await this.#registerGeneration(record.generation, 'bootstrap')
      return
    }
    if (record.kind === 'legacy') {
      const adapter = this.legacyAdapters[record.adapter]
      if (adapter === undefined) throw new LifecycleError('legacy-adapter-missing', 'no adapter for restoring the legacy registration')
      await this.#ensureAbsent()
      if (isLink(this.currentPath)) removeOwnedFile(this.currentPath)
      await adapter.restore(record.snapshot)
      if (typeof adapter.verifyRestored === 'function' && !(await adapter.verifyRestored(record.snapshot))) throw new LifecycleError('restore-not-confirmed', 'legacy registration was not restored')
      return
    }
    throw new LifecycleError('backup-invalid', 'unknown saved registration kind')
  }

  #findNotifierApp() {
    if (this.notifierApp !== undefined) return this.notifierApp
    const require = createRequire(import.meta.url)
    const app = locateTerminalNotifierApp(require.resolve('node-notifier/package.json'))
    if (app !== undefined) return app
    throw new LifecycleError('helper-missing', 'node-notifier terminal-notifier.app is unavailable')
  }

  async #preparePayload(version) {
    if (typeof version !== 'string' || version.length === 0) throw new LifecycleError('version-missing', 'installed package version is required')
    const generation = randomUUID()
    const staging = path.join(this.generationsPath, `.stage-${generation}`)
    const final = path.join(this.generationsPath, generation)
    try {
      mkdirSync(path.join(staging, 'assets'), { recursive: true, mode: 0o700 })
      mkdirSync(path.join(staging, 'runtime'), { recursive: true, mode: 0o700 })
      await this.#ensureSecret()
      copyFileSync(path.join(this.packageDir, 'assets', 'macos-notification-agent.mjs'), path.join(staging, 'assets', 'macos-notification-agent.mjs'))
      chmodSync(path.join(staging, 'assets', 'macos-notification-agent.mjs'), 0o600)
      const runtime = realpathSync(this.runtimePath)
      if (process.versions.electron && runtime === realpathSync(process.execPath)) {
        throw new LifecycleError('runtime-invalid', 'set DSH_NOTIFY_NODE to a standalone Node.js 22+ executable; an Electron app binary cannot be used as the LaunchAgent runtime')
      }
      if (!statSync(runtime).isFile()) throw new LifecycleError('runtime-invalid', 'managed Node runtime is not a file')
      const versionResult = await this.commandRunner(runtime, ['--version'], 5000)
      const major = versionResult.ok && versionResult.stdout.trim().match(/^v(\d+)\./u)?.[1]
      if (!major || Number(major) < 22) throw new LifecycleError('runtime-invalid', 'managed service requires Node.js 22 or newer')
      copyFileSync(runtime, path.join(staging, 'runtime', 'node'))
      chmodSync(path.join(staging, 'runtime', 'node'), 0o700)
      const app = realpathSync(this.#findNotifierApp())
      const appInfo = statSync(app)
      if (!appInfo.isDirectory() || path.extname(app) !== '.app') throw new LifecycleError('helper-missing', 'terminal-notifier.app is not an app bundle')
      cpSync(app, path.join(staging, 'terminal-notifier.app'), { recursive: true, dereference: true, errorOnExist: true, force: false })
      const helper = path.join(staging, 'terminal-notifier.app', 'Contents', 'MacOS', 'terminal-notifier')
      if (!statSync(helper).isFile()) throw new LifecycleError('helper-missing', 'terminal-notifier executable is missing')
      chmodSync(helper, 0o700)
      const manifest = { v: 1, protocol: 1, generation, version, createdAt: new Date().toISOString(), payloadSha256: digestPayloadFiles(staging) }
      atomicJson(path.join(staging, 'manifest.json'), manifest)
      renameSync(staging, final)
      return { generation, manifest }
    } catch (error) {
      removeTree(staging)
      removeTree(final)
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('payload-preparation-failed', String(error.message))
    }
  }

  async #ensureSecret() {
    const secret = path.join(this.stateRoot, 'secret.key')
    if (existsSync(secret)) {
      const info = lstatSync(secret)
      if (!info.isFile() || info.isSymbolicLink() || info.size !== 32) throw new LifecycleError('secret-invalid', 'service credential is not a managed 32-byte file')
      return
    }
    mkdirSync(this.stateRoot, { recursive: true, mode: 0o700 })
    try { writeFileSync(secret, randomBytes(32), { flag: 'wx', mode: 0o600 }) } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const info = lstatSync(secret)
      if (!info.isFile() || info.isSymbolicLink() || info.size !== 32) throw new LifecycleError('secret-invalid', 'service credential is invalid')
    }
  }

  #generationPath(generation) {
    if (typeof generation !== 'string' || !/^[A-Za-z0-9-]{8,80}$/u.test(generation)) throw new LifecycleError('journal-invalid', 'invalid generation identifier')
    const directory = path.resolve(this.generationsPath, generation)
    if (path.dirname(directory) !== path.resolve(this.generationsPath)) throw new LifecycleError('journal-invalid', 'generation is outside managed storage')
    return directory
  }

  #discardActiveGeneration(tx) {
    if (!tx.activeGeneration) return
    const generation = this.#generationPath(tx.activeGeneration)
    if (isLink(this.currentPath) && path.resolve(realpathSync.native(this.currentPath)) === path.resolve(generation)) {
      removeOwnedFile(this.currentPath)
    }
    removeTree(generation)
  }

  async #setCurrent(generation) {
    const dir = assertPlainDirectory(this.#generationPath(generation))
    mkdirSync(path.join(this.stateRoot, 'run'), { recursive: true, mode: 0o700 })
    mkdirSync(path.join(this.stateRoot, 'logs'), { recursive: true, mode: 0o700 })
    replaceLink(this.currentPath, dir)
  }

  #requireStopped(profileRoot) {
    return this.isHostRunning(profileRoot).then((running) => {
      if (running) throw new LifecycleError('host-running', 'close DSH before changing notification lifecycle state')
    })
  }

  #guardJournal(tx) {
    let prior
    try { prior = this.store.read() } catch { throw new LifecycleError('journal-corrupt', 'existing lifecycle journal is unreadable') }
    if (prior !== undefined && prior.id !== tx.id && !TERMINAL_ACTIVE.includes(prior.phase)) {
      throw new LifecycleError('unfinished-transaction', `unfinished ${prior.kind} transaction exists; run recover first`)
    }
  }

  async #backupPackage(tx, installed) {
    if (installed === undefined) return
    const original = digestDirectory(installed.dir)
    const directory = this.store.backupDirectory(installed.dir, `${installed.version}-${installed.sha256.slice(0, 12)}`)
    const saved = digestDirectory(directory)
    if (saved !== original) throw new LifecycleError('backup-corrupt', 'package backup does not match the installed package')
    tx.packageBackup = { directory, sha256: saved, version: installed.version, sha256Package: installed.sha256 }
  }

  async #dshAdd(spec, profile) {
    const result = await this.dsh(['plugin', '--profile', profile, 'add', spec])
    if (!result?.ok) throw new LifecycleError('package-operation-failed', `DSH package installation failed: ${result?.stderr || result?.error || 'unknown'}`)
  }

  async #dshRemove(profile) {
    const result = await this.dsh(['plugin', '--profile', profile, 'remove', '@honorshine/dsh-desktop-notify'])
    if (!result?.ok) throw new LifecycleError('package-operation-failed', `DSH package removal failed: ${result?.stderr || result?.error || 'unknown'}`)
  }

  async #rollback(tx, profileRoot, profile, info, mode) {
    const actions = []
    const errors = []
    try {
      if (tx.packageBackup) {
        const backup = tx.packageBackup
        if (digestDirectory(backup.directory) !== backup.sha256) throw new Error('package backup digest mismatch')
        const matchesBackup = (candidate) => {
          try {
            return candidate?.version === backup.version && candidate?.sha256 === backup.sha256Package && digestDirectory(candidate.dir) === backup.sha256
          } catch { return false }
        }
        let now = readInstalledPackage(profileRoot)
        if (!matchesBackup(now)) {
          await this.#dshAdd(backup.directory, profile)
          now = readInstalledPackage(profileRoot)
          if (!matchesBackup(now)) throw new Error('previous package read-back failed')
        }
        actions.push('package-restored')
      } else if (tx.packageMutated) {
        if (readInstalledPackage(profileRoot) !== undefined) {
          await this.#dshRemove(profile)
          if (readInstalledPackage(profileRoot) !== undefined) throw new Error('new package removal read-back failed')
        }
        actions.push('new-package-removed')
      }
    } catch (error) { errors.push(`package: ${error.message}`) }
    try {
      if (tx.registrationMutated || tx.correctedLegacy) await this.#restoreRegistration(info)
      actions.push(info.kind === 'absent' ? 'registration-confirmed-absent' : 'registration-restored')
    } catch (error) { errors.push(`registration: ${error.message}`) }
    tx.rollback = { ok: errors.length === 0, actions, errors }
    if (errors.length === 0) {
      try { this.#discardActiveGeneration(tx) } catch { /* rollback read-back already succeeded */ }
      tx.phase = mode === 'uninstall' ? 'rolled-back' : 'rolled-back'
    } else tx.phase = 'recovery-required'
    this.store.save(tx)
    return tx.rollback
  }

  async install(kind, options) {
    if (kind !== 'install' && kind !== 'update') throw new LifecycleError('invalid-operation', 'expected install or update')
    if (!options?.profile || !options?.spec) throw new LifecycleError('invalid-arguments', 'profile and package spec are required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.store.lock()
    const tx = { id: randomUUID(), kind, attempts: 1, maxAttempts: 1, profile: options.profile, spec: options.spec, steps: [], createdAt: new Date().toISOString() }
    const previous = readInstalledPackage(profileRoot)
    let info
    let registration
    try {
      this.#guardJournal(tx)
      tx.previous = previous === undefined ? null : { version: previous.version, sha256: previous.sha256 }
      this.store.save(tx)
      info = await this.#inspect()
      if (info.kind === 'foreign') throw new LifecycleError('foreign-registration', `refusing to modify unrecognized registration: ${info.reason}`)
      registration = this.#backupRegistration(tx, info)
      await this.#backupPackage(tx, previous)
      this.store.step(tx, 'preflight-recorded', { registration: info.kind, package: previous?.version ?? null })
      const prepared = await this.preparePayload(options.expectedVersion ?? previous?.version ?? '')
      tx.activeGeneration = prepared.generation
      this.store.save(tx)
      if (info.kind === 'legacy') {
        this.store.step(tx, 'correcting-legacy', { adapter: info.adapter, generation: prepared.generation })
        tx.registrationMutated = true
        this.store.save(tx)
        await this.#unregisterRecord({ kind: 'legacy', adapter: info.adapter, snapshot: info.snapshot })
        tx.correctedLegacy = true
        this.store.step(tx, 'legacy-corrected', { registration: 'absent' })
      } else if (info.kind === 'managed') {
        this.store.step(tx, 'same-method-detected', { healthy: info.healthy, generation: info.generation })
      }
      tx.packageMutated = true
      this.store.step(tx, 'installing-package', { previous: previous?.version ?? null })
      await this.#dshAdd(options.spec, options.profile)
      const installed = readInstalledPackage(profileRoot)
      if (installed === undefined) throw new LifecycleError('install-not-confirmed', 'DSH reported success but the plugin is not installed')
      if (options.expectedVersion !== undefined && installed.version !== options.expectedVersion) throw new LifecycleError('wrong-installed-version', `expected ${options.expectedVersion}, found ${installed.version}`)
      if (installed.version !== prepared.manifest.version) throw new LifecycleError('payload-version-mismatch', 'prepared payload version does not match installed package')
      tx.installed = { version: installed.version, sha256: installed.sha256 }
      this.store.step(tx, 'package-installed', { version: installed.version })
      const current = await this.#inspect()
      if (current.kind === 'foreign') throw new LifecycleError('foreign-registration', 'registration became foreign while installing')
      const sameHealthy = current.kind === 'managed' && current.healthy
      if (info.kind === 'managed' && info.healthy && sameHealthy && info.generation === prepared.generation) {
        this.store.step(tx, 'registration-skipped', { reason: 'same-method-healthy' })
      } else {
        if (current.kind === 'managed' && current.healthy && current.generation !== prepared.generation && info.kind === 'managed') {
          removeOwnedFile(this.currentPath)
        }
        await this.#setCurrent(prepared.generation)
        tx.registrationMutated = true
        this.store.save(tx)
        this.store.step(tx, 'registering', { generation: prepared.generation, method: 'managed-launch-agent', sameMethod: info.kind === 'managed' })
        await this.#registerGeneration(prepared.generation, sameHealthy && current.loaded ? 'kickstart' : 'bootstrap')
        this.store.step(tx, 'registration-confirmed', { generation: prepared.generation })
      }
      await this.#setCurrent(prepared.generation)
      this.store.step(tx, 'completed', { version: installed.version, generation: prepared.generation, correctedLegacy: info.kind === 'legacy' })
      return { ok: true, operation: tx.id, kind, version: installed.version, registration: 'managed-launch-agent', generation: prepared.generation, corrected: info.kind === 'legacy', skipped: info.kind === 'managed' && info.healthy }
    } catch (error) {
      tx.error = String(error.message)
      this.store.save(tx)
      let rollback
      if (tx.packageMutated || tx.registrationMutated || tx.correctedLegacy) {
        rollback = await this.#rollback(tx, profileRoot, options.profile, registration ?? { kind: 'absent' }, 'install')
      } else if (!TERMINAL_ACTIVE.includes(tx.phase)) {
        try { this.#discardActiveGeneration(tx) } catch { /* invalid journal identifiers are never removed */ }
        tx.phase = 'rolled-back'
        this.store.save(tx)
      }
      if (error instanceof LifecycleError) {
        if (rollback) error.detail = { ...error.detail, rollback }
        throw error
      }
      throw new LifecycleError(kind === 'update' ? 'update-failed' : 'install-failed', String(error.message), { rollback })
    } finally { unlock() }
  }

  async uninstall(options) {
    if (!options?.profile) throw new LifecycleError('invalid-arguments', 'profile is required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.store.lock()
    const tx = { id: randomUUID(), kind: 'uninstall', attempts: 0, maxAttempts: this.maxAttempts, profile: options.profile, steps: [], createdAt: new Date().toISOString() }
    let info
    let registration
    try {
      this.#guardJournal(tx)
      const previous = readInstalledPackage(profileRoot)
      if (previous === undefined) throw new LifecycleError('not-installed', 'the notification plugin is not installed in this profile')
      tx.previous = { version: previous.version, sha256: previous.sha256 }
      this.store.save(tx)
      info = await this.#inspect()
      if (info.kind === 'foreign') throw new LifecycleError('foreign-registration', `refusing to unregister an unrecognized registration: ${info.reason}`)
      registration = this.#backupRegistration(tx, info)
      await this.#backupPackage(tx, previous)
      this.store.step(tx, 'preflight-recorded', { registration: info.kind, package: previous.version })
      await retryUninstall({
        store: this.store, tx, maxAttempts: this.maxAttempts,
        attempt: async () => {
          tx.registrationMutated = true
          this.store.save(tx)
          if (info.kind !== 'managed' || existsSync(this.plistPath) || (await this.#job()).loaded) await this.#unregisterRecord(registration)
          this.store.step(tx, 'registration-unregistered', { registration: 'absent', attempt: tx.attempts })
          tx.packageMutated = true
          this.store.save(tx)
          await this.#dshRemove(options.profile)
          if (readInstalledPackage(profileRoot) !== undefined) throw new LifecycleError('post-uninstall-failed', 'plugin remains after DSH removal')
          this.store.step(tx, 'package-uninstalled', { attempt: tx.attempts })
        },
        isAbsent: async () => readInstalledPackage(profileRoot) === undefined && !(await this.#job()).loaded && !existsSync(this.plistPath),
        restore: async () => {
          const result = await this.#rollback(tx, profileRoot, options.profile, registration, 'uninstall')
          if (!result.ok) throw new Error(result.errors.join('; '))
          tx.rollback = undefined
        },
      })
      // Package and registration are confirmed absent; stale generations cannot
      // be reused by a later registration without a fresh prepared payload.
      await this.#cleanupGenerations()
      this.store.step(tx, 'uninstalled', { cleanup: true, attempts: tx.attempts })
      return { ok: true, operation: tx.id, attempts: tx.attempts, maxAttempts: this.maxAttempts, registration: 'absent', packageInstalled: false }
    } catch (error) {
      if (!tx.registrationMutated && !tx.packageMutated && !TERMINAL_ACTIVE.includes(tx.phase ?? '')) {
        tx.phase = 'rolled-back'
        this.store.save(tx)
      }
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('uninstall-failed', String(error.message))
    } finally { unlock() }
  }

  async #cleanupGenerations() {
    removeOwnedFile(this.currentPath)
    if (existsSync(this.generationsPath) && !isLink(this.generationsPath)) {
      for (const name of readdirSync(this.generationsPath)) {
        // Uninstall owns only generations (including interrupted staging
        // entries) named with controller-generated UUIDs. Leave any other
        // file, link or directory alone rather than recursively deleting it.
        if (!/^(?:\.stage-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(name)) continue
        const entry = path.join(this.generationsPath, name)
        try {
          const info = lstatSync(entry)
          if (!info.isDirectory() || info.isSymbolicLink()) continue
        } catch { continue }
        removeTree(entry)
      }
    }
    removeTree(path.join(this.stateRoot, 'run'))
    removeOwnedFile(path.join(this.stateRoot, 'secret.key'))
  }

  async repair(options) {
    if (!options?.profile) throw new LifecycleError('invalid-arguments', 'profile is required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    await this.#requireStopped(profileRoot)
    const unlock = this.store.lock()
    const tx = { id: randomUUID(), kind: 'repair', attempts: 1, maxAttempts: 1, profile: options.profile, steps: [], createdAt: new Date().toISOString() }
    let info
    let registration
    try {
      this.#guardJournal(tx)
      const installed = readInstalledPackage(profileRoot)
      if (installed === undefined) throw new LifecycleError('not-installed', 'the notification plugin is not installed')
      tx.previous = { version: installed.version, sha256: installed.sha256 }
      this.store.save(tx)
      info = await this.#inspect()
      if (info.kind === 'foreign') throw new LifecycleError('foreign-registration', `refusing to change unrecognized registration: ${info.reason}`)
      if (info.kind === 'managed' && info.healthy) {
        this.store.step(tx, 'completed', { skipped: true, reason: 'already-healthy', generation: info.generation })
        return { ok: true, operation: tx.id, skipped: true, registration: 'managed-launch-agent', generation: info.generation }
      }
      registration = this.#backupRegistration(tx, info)
      if (info.kind === 'managed') {
        tx.registrationMutated = true
        this.store.save(tx)
        if (!existsSync(this.plistPath) && !isLink(this.plistPath)) {
          mkdirSync(path.dirname(this.plistPath), { recursive: true, mode: 0o700 })
          atomicWrite(this.plistPath, this.#plistText(), 0o600)
        }
        if (!isLink(this.currentPath)) replaceLink(this.currentPath, info.owned.dir)
        await this.#registerGeneration(info.generation, info.loaded ? 'kickstart' : 'bootstrap')
        this.store.step(tx, 'completed', { repaired: true, generation: info.generation })
        return { ok: true, operation: tx.id, repaired: true, registration: 'managed-launch-agent', generation: info.generation }
      }
      const prepared = await this.preparePayload(installed.version)
      tx.activeGeneration = prepared.generation
      tx.registrationMutated = true
      this.store.save(tx)
      if (info.kind === 'legacy') await this.#unregisterRecord(registration)
      await this.#setCurrent(prepared.generation)
      await this.#registerGeneration(prepared.generation, 'bootstrap')
      this.store.step(tx, 'completed', { repaired: true, correctedLegacy: info.kind === 'legacy', generation: prepared.generation })
      return { ok: true, operation: tx.id, repaired: true, registration: 'managed-launch-agent', generation: prepared.generation, correctedLegacy: info.kind === 'legacy' }
    } catch (error) {
      tx.error = String(error.message)
      this.store.save(tx)
      if (tx.registrationMutated) {
        const rollback = await this.#rollback(tx, profileRoot, options.profile, registration ?? { kind: 'absent' }, 'repair')
        if (error instanceof LifecycleError) error.detail = { ...error.detail, rollback }
      } else if (!TERMINAL_ACTIVE.includes(tx.phase)) {
        if (tx.activeGeneration) {
          try { removeTree(this.#generationPath(tx.activeGeneration)) } catch { /* invalid journal identifiers are never removed */ }
        }
        tx.phase = 'rolled-back'
        this.store.save(tx)
      }
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('repair-failed', String(error.message))
    } finally { unlock() }
  }

  async recover() {
    const unlock = this.store.lock()
    try {
      let tx
      try { tx = this.store.read() } catch { throw new LifecycleError('journal-corrupt', 'lifecycle journal is unreadable; no state was changed') }
      if (tx === undefined) return { ok: true, recovered: false, reason: 'no-journal' }
      if (TERMINAL_ACTIVE.includes(tx.phase)) return { ok: true, recovered: false, reason: 'already-terminal', phase: tx.phase }
      const registration = this.#loadRegistrationBackup(tx)
      const profileRoot = defaultProfileRoot(tx.profile, this.env)
      if (!['install', 'update', 'uninstall', 'repair'].includes(tx.kind) || typeof tx.profile !== 'string' || !tx.profile) throw new LifecycleError('journal-invalid', 'journal contains invalid identifiers')
      await this.#requireStopped(profileRoot)
      const recovery = { actions: [], errors: [] }
      if (tx.packageMutated || tx.correctedLegacy) {
        const rollback = await this.#rollback(tx, profileRoot, tx.profile, registration, tx.kind === 'uninstall' ? 'uninstall' : 'install')
        recovery.actions = rollback.actions
        recovery.errors = rollback.errors
        if (!rollback.ok) {
          tx.phase = 'recovery-required'
          this.store.save(tx)
          return { ok: false, recovered: false, phase: tx.phase, recovery }
        }
      } else if (tx.registrationMutated) {
        try { await this.#restoreRegistration(registration); recovery.actions.push('registration-restored') } catch (error) {
          recovery.errors.push(error.message)
          tx.phase = 'recovery-required'
          this.store.save(tx)
          return { ok: false, recovered: false, phase: tx.phase, recovery }
        }
        this.#discardActiveGeneration(tx)
      } else if (tx.activeGeneration) {
        // A crash after preparing a generation but before any mutation must
        // not leave untracked executable payloads behind.
        this.#discardActiveGeneration(tx)
      }
      tx.phase = 'rolled-back'
      this.store.save(tx)
      return { ok: true, recovered: recovery.actions.length > 0, phase: tx.phase, recovery }
    } finally { unlock() }
  }
}
