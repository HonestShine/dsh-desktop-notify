import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  accessSync, chmodSync, constants as fsConstants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LifecycleError, TransactionStore, atomicJson, atomicWrite, digestDirectory, digestPayloadFiles, readJson,
  retryUninstall, sha256,
} from './lifecycle-core.js'
import { defaultProfileRoot, readInstalledPackage } from './lifecycle.js'
import { MacServiceClient, PROTOCOL_VERSION, SERVICE_LABEL, launchAgentPlistPath, macStateRoot, supportedProtocolVersion } from './macos-service.js'

const PACKAGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const TERMINAL_ACTIVE = ['completed', 'uninstalled', 'rolled-back']
const NOTIFICATION_APP_NAME = 'DeepSeek Harness'
const NOTIFICATION_BUNDLE_ICON = path.join(PACKAGE_DIR, 'assets', 'dsh-desktop.icns')
export const NOTIFICATION_BUNDLE_ID = 'com.honorshine.dsh-desktop-notify'
export const NOTIFICATION_ICON_FILE = 'DSHDesktop'
const LAUNCH_SERVICES_REGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

function command(command, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: error === null, code: error?.code ?? 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error?.message })
    })
  })
}

function addUnique(list, item) {
  if (typeof item !== 'string' || item.length === 0) return
  if (!list.includes(item)) list.push(item)
}

function enclosingAppResources(executable) {
  if (typeof executable !== 'string' || executable.length === 0) return undefined
  let cursor = path.resolve(executable)
  while (cursor !== path.dirname(cursor)) {
    if (cursor.endsWith('.app')) return path.join(cursor, 'Contents', 'Resources')
    cursor = path.dirname(cursor)
  }
  return undefined
}

/**
 * Locate the Resources directory of the installed DSH Desktop app without
 * relying on a particular launch cwd. The runtime and CLI live below it.
 */
export function desktopResourcesRoots(env = process.env, options = {}) {
  const isElectron = options.isElectron ?? Boolean(process.versions.electron)
  const execPath = options.execPath ?? process.execPath
  const roots = []
  addUnique(roots, options.resourcesPath ?? process.resourcesPath)
  if (typeof env.DSH_INSTALL_DIR === 'string' && env.DSH_INSTALL_DIR.length > 0) {
    let cursor = path.resolve(env.DSH_INSTALL_DIR)
    while (cursor !== path.dirname(cursor)) {
      if (path.basename(cursor) === 'app.asar') { addUnique(roots, path.dirname(cursor)); break }
      cursor = path.dirname(cursor)
    }
    // Installed layout: Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh.
    addUnique(roots, path.resolve(env.DSH_INSTALL_DIR, '..', '..', '..', '..', '..'))
  }
  addUnique(roots, enclosingAppResources(env.DSH_NODE_EXECUTABLE))
  if (isElectron) addUnique(roots, enclosingAppResources(execPath))
  return roots.filter((root) => typeof root === 'string' && root.length > 0)
}

function isElectronRuntime(runtime, env = process.env, options = {}) {
  const known = [env.DSH_NODE_EXECUTABLE]
  if (options.isElectron ?? Boolean(process.versions.electron)) known.push(options.execPath ?? process.execPath)
  for (const executable of known) {
    if (typeof executable !== 'string' || executable.length === 0) continue
    try { if (realpathSync(executable) === runtime) return true } catch { /* candidate might be gone */ }
  }
  const marker = `${path.sep}Contents${path.sep}MacOS${path.sep}`
  const index = runtime.indexOf(marker)
  if (index < 0) return false
  const app = runtime.slice(0, index)
  return existsSync(path.join(app, 'Contents', 'Resources', 'app.asar'))
    || existsSync(path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework'))
}

/**
 * Candidates for the standalone Node runtime copied into a managed generation.
 * An explicit DSH_NOTIFY_NODE is authoritative; otherwise a non-Electron
 * current executable, DSH Desktop's bundled Node and PATH nodes are tried.
 */
export function nodeRuntimeCandidates(env = process.env, options = {}) {
  const configured = options.configured ?? env.DSH_NOTIFY_NODE
  if (typeof configured === 'string' && configured.length > 0) return [path.resolve(configured)]
  const isElectron = options.isElectron ?? Boolean(process.versions.electron)
  const execPath = options.execPath ?? process.execPath
  const candidates = []
  if (!isElectron) addUnique(candidates, path.resolve(execPath))
  for (const root of desktopResourcesRoots(env, options)) {
    addUnique(candidates, path.join(root, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node'))
  }
  for (const directory of String(env.PATH ?? '').split(path.delimiter)) {
    if (directory.length > 0) addUnique(candidates, path.join(directory, 'node'))
  }
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) addUnique(candidates, candidate)
  return candidates
}

/**
 * Resolve a real standalone Node.js 22+ executable. Electron consumes --version
 * differently and must never be copied out as the LaunchAgent runtime.
 */
export async function resolveNodeRuntime(options = {}) {
  const env = options.env ?? process.env
  const runner = options.runner ?? command
  const configured = options.configured ?? env.DSH_NOTIFY_NODE
  const failures = []
  for (const candidate of nodeRuntimeCandidates(env, { ...options, configured })) {
    let runtime
    try {
      runtime = realpathSync(candidate)
      if (!statSync(runtime).isFile()) throw new Error('not a regular file')
      accessSync(runtime, fsConstants.X_OK)
    } catch (error) {
      failures.push(`${candidate}: ${error.message}`)
      continue
    }
    if (isElectronRuntime(runtime, env, options)) {
      failures.push(`${candidate}: Electron app binary`)
      continue
    }
    const result = await runner(runtime, ['--version'], 5000)
    const output = String(result?.stdout ?? '').trim()
    const major = result?.ok && /^v(\d+)\./u.exec(output)?.[1]
    if (!major) {
      failures.push(`${candidate}: --version did not identify Node.js (${output || result?.stderr || result?.error || 'no output'})`)
      continue
    }
    if (Number(major) < 22) {
      failures.push(`${candidate}: Node.js ${major} is older than 22`)
      continue
    }
    return { path: runtime, version: output, major: Number(major) }
  }
  const detail = failures.length > 0 ? `: ${failures.join('; ')}` : ''
  const hint = configured
    ? 'DSH_NOTIFY_NODE must name a standalone Node.js 22+ executable; an Electron app binary cannot be used as the LaunchAgent runtime'
    : 'install DSH Desktop or set DSH_NOTIFY_NODE to a standalone Node.js 22+ executable'
  throw new LifecycleError('runtime-invalid', `could not resolve the macOS notification Node runtime (${hint})${detail}`)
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

function setPlistString(xml, key, value) {
  const escaped = xmlEscape(value)
  const entry = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`, 'u')
  if (!entry.test(xml)) throw new Error(`Info.plist is missing ${key}`)
  return xml.replace(entry, `$1${escaped}$2`)
}

/**
 * Give the consent app the DSH identity shown by macOS notifications. Use our
 * own bundle id: macOS caches Settings names and icons by identity, so reusing
 * terminal-notifier's id can leave its old icon or a residual settings entry.
 */
export async function brandNotificationApp(appPath, iconPath = NOTIFICATION_BUNDLE_ICON, runner = command) {
  const contents = path.join(appPath, 'Contents')
  const plistPath = path.join(contents, 'Info.plist')
  try {
    let plist = readFileSync(plistPath, 'utf8')
    plist = setPlistString(plist, 'CFBundleName', NOTIFICATION_APP_NAME)
    plist = setPlistString(plist, 'CFBundleIdentifier', NOTIFICATION_BUNDLE_ID)
    plist = setPlistString(plist, 'CFBundleIconFile', NOTIFICATION_ICON_FILE)
    if (plist.includes('<key>CFBundleDisplayName</key>')) {
      plist = setPlistString(plist, 'CFBundleDisplayName', NOTIFICATION_APP_NAME)
    } else {
      const escaped = xmlEscape(NOTIFICATION_APP_NAME)
      plist = plist.replace('</dict>', `\t<key>CFBundleDisplayName</key>\n\t<string>${escaped}</string>\n</dict>`)
    }
    writeFileSync(plistPath, plist, 'utf8')
    copyFileSync(iconPath, path.join(contents, 'Resources', `${NOTIFICATION_ICON_FILE}.icns`))
    rmSync(path.join(contents, 'Resources', 'Terminal.icns'), { force: true })
    rmSync(path.join(contents, '_CodeSignature'), { recursive: true, force: true })
  } catch (error) {
    throw new LifecycleError('helper-brand-failed', `could not brand the notification app: ${error.message}`)
  }
  const signed = await runner('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], 30_000)
  if (!signed.ok) throw new LifecycleError('helper-brand-failed', `could not sign the notification app: ${signed.stderr || signed.error || signed.code}`)
  const verified = await runner('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], 10_000)
  if (!verified.ok) throw new LifecycleError('helper-brand-failed', `notification app signature failed verification: ${verified.stderr || verified.error || verified.code}`)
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
    this.helperAppPath = options.helperAppPath ?? path.join(this.env.HOME || os.homedir(), 'Applications', 'DSH Desktop Notify.app')
    this.packageDir = options.packageDir ?? PACKAGE_DIR
    this.uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 501)
    this.domain = options.domain ?? `gui/${this.uid}`
    this.runtimePath = options.runtimePath ?? (this.env.DSH_NOTIFY_NODE || undefined)
    this.notifierApp = options.notifierApp
    this.legacyAdapters = options.legacyAdapters ?? []
    this.maxAttempts = options.maxAttempts ?? 3
    // macOS Gatekeeper can scan the freshly copied Node binary for >15 seconds
    // before its first LaunchAgent exec reaches the agent. Keep polling for a
    // cold start instead of rolling back a healthy installation.
    this.healthAttempts = options.healthAttempts ?? 600
    this.healthDelayMs = options.healthDelayMs ?? 100
    this.clock = options.clock ?? (() => Date.now())
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.runner = options.runner ?? ((args) => command('/bin/launchctl', args))
    this.commandRunner = options.commandRunner ?? command
    this.launchServices = options.launchServices ?? ((args) => command(LAUNCH_SERVICES_REGISTER, args, 10_000))
    this.dsh = options.dsh ?? ((args) => this.#defaultDsh(args))
    this.isHostRunning = options.isHostRunning ?? (() => this.#defaultHostRunning())
    this.preparePayload = options.preparePayload ?? ((version) => this.#preparePayload(version))
    this.log = options.log ?? (() => {})
    this.pingTimeoutMs = options.pingTimeoutMs ?? 1000
    this.client = new MacServiceClient({ stateRoot: this.stateRoot, timeoutMs: this.pingTimeoutMs, clock: this.clock })
    this.protocolClients = new Map([[PROTOCOL_VERSION, this.client]])
    this.store = new TransactionStore(path.join(this.stateRoot, 'transactions'), {
      log: this.log, retryDelayMs: options.retryDelayMs ?? 150, sleep: this.sleep,
    })
    this.currentPath = path.join(this.stateRoot, 'current')
    this.generationsPath = path.join(this.stateRoot, 'generations')
  }

  async #defaultDsh(args) {
    if (this.env.DSH_BIN) return await this.commandRunner(this.env.DSH_BIN, args, 300_000)
    for (const root of desktopResourcesRoots(this.env)) {
      const executable = path.join(root, 'runtime', 'cli', 'bin', 'dsh')
      if (existsSync(executable)) return await this.commandRunner(executable, args, 300_000)
    }
    return await this.commandRunner('dsh', args, 300_000)
  }

  async #defaultHostRunning() {
    if (process.platform !== 'darwin') return false
    let result
    try { result = await this.commandRunner('/bin/ps', ['-axo', 'pid=,comm=']) } catch { return true }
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
    if (manifest.v !== 1 || !supportedProtocolVersion(manifest.protocol) || manifest.generation !== path.basename(real) || typeof manifest.version !== 'string' || manifest.version.length === 0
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

  #clientFor(protocolVersion) {
    if (!supportedProtocolVersion(protocolVersion)) return undefined
    let client = this.protocolClients.get(protocolVersion)
    if (client === undefined) {
      client = new MacServiceClient({ stateRoot: this.stateRoot, timeoutMs: this.pingTimeoutMs, clock: this.clock, protocolVersion })
      this.protocolClients.set(protocolVersion, client)
    }
    return client
  }

  async #ping(generation, protocolVersion = PROTOCOL_VERSION) {
    try {
      const result = await this.#clientFor(protocolVersion).ping()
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
      const health = job.loaded ? await this.#ping(owned.manifest.generation, owned.manifest.protocol) : undefined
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

  async #registerGeneration(generation, mode, protocolVersion = PROTOCOL_VERSION) {
    if (isLink(this.plistPath)) throw new LifecycleError('plist-modified', 'registration plist must not be a symbolic link')
    if (!existsSync(this.plistPath)) {
      mkdirSync(path.dirname(this.plistPath), { recursive: true, mode: 0o700 })
      atomicWrite(this.plistPath, this.#plistText(), 0o600)
    }
    const record = this.#ownRecord()
    if (record === undefined || record.manifest.generation !== generation) throw new LifecycleError('generation-missing', 'new generation is not active on disk')
    const job = await this.#job()
    let launchFailure
    if (mode === 'kickstart' && job.loaded) {
      const result = await this.#launch(['kickstart', '-k', `${this.domain}/${SERVICE_LABEL}`])
      if (!result.ok) launchFailure = result.stderr || `launchctl exited with code ${result.code}`
    } else {
      await this.#bootoutJob()
      const result = await this.#launch(['bootstrap', this.domain, this.plistPath])
      if (!result.ok) launchFailure = result.stderr || `launchctl exited with code ${result.code}`
    }
    let health
    for (let n = 0; n < this.healthAttempts; n += 1) {
      health = await this.#ping(generation, protocolVersion)
      if (health !== undefined) break
      await this.sleep(this.healthDelayMs)
    }
    const now = await this.#job()
    if (!now.loaded || health === undefined) {
      throw new LifecycleError('registration-not-confirmed', `LaunchAgent did not become healthy with the expected generation${launchFailure ? `: ${launchFailure}` : ''}`)
    }
    return health
  }

  async #restoreRegistration(record) {
    if (record.kind === 'absent') { await this.#ensureAbsent(); return }
    if (record.kind === 'managed') {
      if (typeof record.generation !== 'string' || !/^[A-Za-z0-9-]+$/u.test(record.generation)) throw new LifecycleError('backup-invalid', 'invalid saved generation')
      const dir = this.#generationPath(record.generation)
      const manifest = readJson(path.join(dir, 'manifest.json'), 16 * 1024)
      if (manifest.v !== 1 || !supportedProtocolVersion(manifest.protocol) || manifest.generation !== record.generation || typeof manifest.payloadSha256 !== 'string'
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
      await this.#registerGeneration(record.generation, 'bootstrap', manifest.protocol)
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

  #helperDigests() {
    const digests = new Set()
    if (!existsSync(this.generationsPath) || isLink(this.generationsPath)) return digests
    for (const name of readdirSync(this.generationsPath)) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(name)) continue
      try {
        const directory = path.join(this.generationsPath, name, 'terminal-notifier.app')
        const info = lstatSync(directory)
        if (info.isDirectory() && !info.isSymbolicLink()) digests.add(digestDirectory(directory))
      } catch { /* an incomplete generation cannot own the installed helper */ }
    }
    return digests
  }

  /**
   * Keep a stable, user-visible app bundle for macOS notification consent.
   * Notifications are authorized per bundle identifier, so the managed agent
   * may keep executing its generation-pinned helper after this one-time copy.
   * Never replace a bundle at this path whose contents we cannot recognize.
   */
  #discardHelperBackup(tx) {
    const directory = tx.helperBackup?.directory
    if (typeof directory !== 'string') return false
    try { removeTree(directory); return true } catch { return false }
  }

  async #unregisterNotificationApp(appPath) {
    await this.launchServices(['-u', appPath])
  }

  async #registerNotificationApp(appPath) {
    await this.launchServices(['-f', appPath])
  }

  async #restoreNotificationApp(tx) {
    if (!tx.helperMutated) return undefined
    const backup = tx.helperBackup
    if (!backup || typeof backup.existed !== 'boolean') throw new Error('notification helper backup is missing')
    let exists = true
    let currentDigest
    try {
      const info = lstatSync(this.helperAppPath)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not a plain app bundle')
      currentDigest = digestDirectory(this.helperAppPath)
    } catch (error) {
      if (error?.code === 'ENOENT') exists = false
      else throw error
    }
    if (backup.existed) {
      if (typeof backup.directory !== 'string' || typeof backup.sha256 !== 'string') throw new Error('notification helper backup record is incomplete')
      const root = `${path.resolve(this.store.root, 'packages')}${path.sep}`
      if (!path.resolve(backup.directory).startsWith(root)) throw new Error('notification helper backup is outside managed storage')
      if (digestDirectory(backup.directory) !== backup.sha256) throw new Error('notification helper backup digest mismatch')
      if (exists && currentDigest === backup.sha256) {
        await this.#registerNotificationApp(this.helperAppPath)
        return undefined
      }
      if (exists && !this.#helperDigests().has(currentDigest)) throw new Error('refusing to replace an unrecognized notification helper during rollback')
      const parent = path.dirname(this.helperAppPath)
      const name = path.basename(this.helperAppPath, '.app')
      const suffix = randomUUID()
      const staging = path.join(parent, `.${name}.${suffix}.restore.app`)
      const quarantine = path.join(parent, `.${name}.${suffix}.quarantine.app`)
      let movedCurrent = false
      try {
        cpSync(backup.directory, staging, { recursive: true, dereference: true, errorOnExist: true, force: false })
        if (digestDirectory(staging) !== backup.sha256) throw new Error('restored notification helper failed verification')
        if (exists) {
          await this.#unregisterNotificationApp(this.helperAppPath)
          renameSync(this.helperAppPath, quarantine)
          movedCurrent = true
        }
        try { renameSync(staging, this.helperAppPath) } catch (error) {
          if (movedCurrent && existsSync(quarantine)) renameSync(quarantine, this.helperAppPath)
          movedCurrent = false
          throw error
        }
        await this.#registerNotificationApp(this.helperAppPath)
        if (movedCurrent) removeTree(quarantine)
        return 'notification-helper-restored'
      } finally { removeTree(staging) }
    }
    if (!exists) return undefined
    if (!this.#helperDigests().has(currentDigest)) throw new Error('refusing to remove an unrecognized notification helper during rollback')
    const quarantine = path.join(path.dirname(this.helperAppPath), `.${path.basename(this.helperAppPath, '.app')}.${randomUUID()}.quarantine.app`)
    await this.#unregisterNotificationApp(this.helperAppPath)
    renameSync(this.helperAppPath, quarantine)
    removeTree(quarantine)
    return 'notification-helper-removed'
  }

  async #ensureNotificationApp(generation, tx) {
    const source = path.join(this.#generationPath(generation), 'terminal-notifier.app')
    let sourceDigest
    let sourceInfo
    try {
      sourceInfo = lstatSync(source)
      if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) throw new Error('not a plain app bundle')
      sourceDigest = digestDirectory(source)
    } catch (error) {
      throw new LifecycleError('helper-invalid', `managed notification helper is invalid: ${error.message}`)
    }
    let exists = true
    try { lstatSync(this.helperAppPath) } catch (error) {
      if (error?.code === 'ENOENT') exists = false; else throw new LifecycleError('helper-invalid', error.message)
    }
    let currentDigest
    if (exists) {
      try {
        const info = lstatSync(this.helperAppPath)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('not a plain app bundle')
        currentDigest = digestDirectory(this.helperAppPath)
      } catch (error) {
        throw new LifecycleError('helper-install-conflict', `refusing to replace an unrecognized app at ${this.helperAppPath}: ${error.message}`)
      }
      if (currentDigest === sourceDigest) {
        await this.#registerNotificationApp(this.helperAppPath)
        return { changed: false }
      }
      if (!this.#helperDigests().has(currentDigest)) {
        throw new LifecycleError('helper-install-conflict', `refusing to replace an unrecognized app at ${this.helperAppPath}`)
      }
    }
    if (exists) {
      try {
        const directory = this.store.backupDirectory(this.helperAppPath, 'notification-app')
        if (digestDirectory(directory) !== currentDigest) throw new Error('saved notification helper failed verification')
        tx.helperBackup = { existed: true, directory, sha256: currentDigest }
      } catch (error) {
        throw new LifecycleError('helper-backup-failed', `could not save the notification helper before replacing it: ${error.message}`)
      }
    } else {
      tx.helperBackup = { existed: false }
    }
    tx.helperMutated = true
    this.store.save(tx)
    const parent = path.dirname(this.helperAppPath)
    const name = path.basename(this.helperAppPath, '.app')
    const suffix = randomUUID()
    const staging = path.join(parent, `.${name}.${suffix}.stage.app`)
    const backup = path.join(parent, `.${name}.${suffix}.backup.app`)
    let movedOld = false
    try {
      mkdirSync(parent, { recursive: true, mode: 0o755 })
      cpSync(source, staging, { recursive: true, dereference: true, errorOnExist: true, force: false })
      if (digestDirectory(staging) !== sourceDigest) throw new LifecycleError('helper-install-failed', 'copied notification helper failed verification')
      if (exists) {
        await this.#unregisterNotificationApp(this.helperAppPath)
        renameSync(this.helperAppPath, backup)
        movedOld = true
      }
      try { renameSync(staging, this.helperAppPath) } catch (error) {
        if (movedOld && existsSync(backup)) renameSync(backup, this.helperAppPath)
        movedOld = false
        throw error
      }
      await this.#registerNotificationApp(this.helperAppPath)
      if (movedOld) removeTree(backup)
      return { changed: true }
    } catch (error) {
      removeTree(staging)
      if (movedOld && !existsSync(this.helperAppPath) && existsSync(backup)) {
        try { renameSync(backup, this.helperAppPath) } catch { /* preserve the backup for manual recovery */ }
      }
      if (error instanceof LifecycleError) throw error
      throw new LifecycleError('helper-install-failed', String(error.message))
    }
  }

  async #removeNotificationApp() {
    let info
    try { info = lstatSync(this.helperAppPath) } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
    if (!info.isDirectory() || info.isSymbolicLink()) return false
    if (!this.#helperDigests().has(digestDirectory(this.helperAppPath))) return false
    await this.#unregisterNotificationApp(this.helperAppPath)
    removeTree(this.helperAppPath)
    return true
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
      const runtime = (await resolveNodeRuntime({
        configured: this.runtimePath, env: this.env, runner: this.commandRunner,
        execPath: process.execPath, isElectron: Boolean(process.versions.electron),
      })).path
      copyFileSync(runtime, path.join(staging, 'runtime', 'node'))
      chmodSync(path.join(staging, 'runtime', 'node'), 0o700)
      const app = realpathSync(this.#findNotifierApp())
      const appInfo = statSync(app)
      if (!appInfo.isDirectory() || path.extname(app) !== '.app') throw new LifecycleError('helper-missing', 'terminal-notifier.app is not an app bundle')
      cpSync(app, path.join(staging, 'terminal-notifier.app'), { recursive: true, dereference: true, errorOnExist: true, force: false })
      const helper = path.join(staging, 'terminal-notifier.app', 'Contents', 'MacOS', 'terminal-notifier')
      if (!statSync(helper).isFile()) throw new LifecycleError('helper-missing', 'terminal-notifier executable is missing')
      chmodSync(helper, 0o700)
      await brandNotificationApp(path.join(staging, 'terminal-notifier.app'), NOTIFICATION_BUNDLE_ICON, this.commandRunner)
      const manifest = { v: 1, protocol: PROTOCOL_VERSION, generation, version, createdAt: new Date().toISOString(), payloadSha256: digestPayloadFiles(staging) }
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

  async #discardActiveGeneration(tx) {
    if (!tx.activeGeneration) return
    const generation = this.#generationPath(tx.activeGeneration)
    if (isLink(this.currentPath) && path.resolve(realpathSync.native(this.currentPath)) === path.resolve(realpathSync.native(generation))) {
      removeOwnedFile(this.currentPath)
    }
    await this.#unregisterNotificationApp(path.join(generation, 'terminal-notifier.app'))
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
      if (tx.registrationMutated || tx.correctedLegacy) actions.push(info.kind === 'absent' ? 'registration-confirmed-absent' : 'registration-restored')
    } catch (error) { errors.push(`registration: ${error.message}`) }
    try {
      const action = await this.#restoreNotificationApp(tx)
      if (action) actions.push(action)
    } catch (error) { errors.push(`notification helper: ${error.message}`) }
    tx.rollback = { ok: errors.length === 0, actions, errors }
    if (errors.length === 0) {
      try { await this.#discardActiveGeneration(tx) } catch { /* rollback read-back already succeeded */ }
      tx.phase = 'rolled-back'
    } else tx.phase = 'recovery-required'
    this.store.save(tx)
    if (errors.length === 0) this.#discardHelperBackup(tx)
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
    const requestedVersion = typeof options.expectedVersion === 'string' && options.expectedVersion.length > 0
      ? options.expectedVersion
      : undefined
    let prepared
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
      if (requestedVersion !== undefined) {
        prepared = await this.preparePayload(requestedVersion)
        tx.activeGeneration = prepared.generation
        this.store.save(tx)
      }
      if (info.kind === 'legacy') {
        this.store.step(tx, 'correcting-legacy', { adapter: info.adapter, ...(prepared ? { generation: prepared.generation } : {}) })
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
      if (requestedVersion !== undefined && installed.version !== requestedVersion) throw new LifecycleError('wrong-installed-version', `expected ${requestedVersion}, found ${installed.version}`)
      if (prepared === undefined) {
        prepared = await this.preparePayload(installed.version)
        tx.activeGeneration = prepared.generation
        this.store.save(tx)
      }
      if (installed.version !== prepared.manifest.version) throw new LifecycleError('payload-version-mismatch', 'prepared payload version does not match installed package')
      tx.installed = { version: installed.version, sha256: installed.sha256 }
      this.store.step(tx, 'package-installed', { version: installed.version })
      const current = await this.#inspect()
      if (current.kind === 'foreign') throw new LifecycleError('foreign-registration', 'registration became foreign while installing')
      const sameHealthy = current.kind === 'managed' && current.healthy
      const skippedRegistration = info.kind === 'managed' && info.healthy && sameHealthy && info.generation === prepared.generation
      if (skippedRegistration) {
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
      const helper = await this.#ensureNotificationApp(prepared.generation, tx)
      this.store.step(tx, 'notification-helper-ready', { path: this.helperAppPath, changed: helper.changed })
      this.store.step(tx, 'completed', { version: installed.version, generation: prepared.generation, correctedLegacy: info.kind === 'legacy' })
      this.#discardHelperBackup(tx)
      await this.#unregisterInactiveGenerationHelpers(prepared.generation)
      return { ok: true, operation: tx.id, kind, version: installed.version, registration: 'managed-launch-agent', generation: prepared.generation, helperApp: this.helperAppPath, corrected: info.kind === 'legacy', skipped: skippedRegistration }
    } catch (error) {
      tx.error = String(error.message)
      this.store.save(tx)
      let rollback
      if (tx.packageMutated || tx.registrationMutated || tx.correctedLegacy || tx.helperMutated) {
        rollback = await this.#rollback(tx, profileRoot, options.profile, registration ?? { kind: 'absent' }, 'install')
      } else if (!TERMINAL_ACTIVE.includes(tx.phase)) {
        try { await this.#discardActiveGeneration(tx) } catch { /* invalid journal identifiers are never removed */ }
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
      // Package and registration are now committed as absent. Destructive
      // cleanup happens only after that terminal journal entry: if cleanup is
      // interrupted, recover can finish it instead of restoring a half-removed
      // install whose helper or generation files have already disappeared.
      let helperRemoved = false
      const cleanupErrors = []
      try { helperRemoved = await this.#removeNotificationApp() } catch (error) { cleanupErrors.push(`helper: ${error.message}`) }
      try { await this.#cleanupGenerations() } catch (error) { cleanupErrors.push(`generations: ${error.message}`) }
      tx.cleanup = cleanupErrors.length === 0 ? { ok: true, helperRemoved } : { ok: false, helperRemoved, errors: cleanupErrors }
      this.store.save(tx)
      return {
        ok: true, operation: tx.id, attempts: tx.attempts, maxAttempts: this.maxAttempts, registration: 'absent',
        packageInstalled: false, helperRemoved, ...(cleanupErrors.length > 0 ? { cleanupPending: true, cleanupErrors } : {}),
      }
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
        await this.#unregisterNotificationApp(path.join(entry, 'terminal-notifier.app'))
        removeTree(entry)
      }
    }
    removeTree(path.join(this.stateRoot, 'run'))
    removeOwnedFile(path.join(this.stateRoot, 'secret.key'))
  }

  async #unregisterInactiveGenerationHelpers(activeGeneration) {
    if (!existsSync(this.generationsPath) || isLink(this.generationsPath)) return
    for (const name of readdirSync(this.generationsPath)) {
      if (name === activeGeneration || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(name)) continue
      try { await this.#unregisterNotificationApp(path.join(this.generationsPath, name, 'terminal-notifier.app')) } catch { /* cleanup is best-effort after commit */ }
    }
  }

  async repair(options) {
    if (!options?.profile) throw new LifecycleError('invalid-arguments', 'profile is required')
    const profileRoot = defaultProfileRoot(options.profile, this.env)
    // The in-app repair button runs inside the DSH process. It never changes
    // package membership, so refreshing the consent app and LaunchAgent may
    // safely run while that host is open. CLI lifecycle mutations must still
    // require a closed host.
    if (options.allowWhileRunning !== true) await this.#requireStopped(profileRoot)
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
        const helper = await this.#ensureNotificationApp(info.generation, tx)
        await this.#registerNotificationApp(path.join(this.#generationPath(info.generation), 'terminal-notifier.app'))
        this.store.step(tx, 'completed', { skipped: !helper.changed, reason: helper.changed ? 'notification-helper-restored' : 'already-healthy', generation: info.generation })
        this.#discardHelperBackup(tx)
        await this.#unregisterInactiveGenerationHelpers(info.generation)
        return { ok: true, operation: tx.id, skipped: !helper.changed, helperInstalled: helper.changed, registration: 'managed-launch-agent', generation: info.generation, helperApp: this.helperAppPath }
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
        await this.#registerGeneration(info.generation, info.loaded ? 'kickstart' : 'bootstrap', info.owned.manifest.protocol)
        const helper = await this.#ensureNotificationApp(info.generation, tx)
        await this.#registerNotificationApp(path.join(this.#generationPath(info.generation), 'terminal-notifier.app'))
        this.store.step(tx, 'completed', { repaired: true, generation: info.generation, helperChanged: helper.changed })
        this.#discardHelperBackup(tx)
        await this.#unregisterInactiveGenerationHelpers(info.generation)
        return { ok: true, operation: tx.id, repaired: true, registration: 'managed-launch-agent', generation: info.generation, helperApp: this.helperAppPath }
      }
      const prepared = await this.preparePayload(installed.version)
      tx.activeGeneration = prepared.generation
      tx.registrationMutated = true
      this.store.save(tx)
      if (info.kind === 'legacy') await this.#unregisterRecord(registration)
      await this.#setCurrent(prepared.generation)
      await this.#registerGeneration(prepared.generation, 'bootstrap')
      await this.#ensureNotificationApp(prepared.generation, tx)
      await this.#registerNotificationApp(path.join(this.#generationPath(prepared.generation), 'terminal-notifier.app'))
      this.store.step(tx, 'completed', { repaired: true, correctedLegacy: info.kind === 'legacy', generation: prepared.generation })
      this.#discardHelperBackup(tx)
      await this.#unregisterInactiveGenerationHelpers(prepared.generation)
      return { ok: true, operation: tx.id, repaired: true, registration: 'managed-launch-agent', generation: prepared.generation, helperApp: this.helperAppPath, correctedLegacy: info.kind === 'legacy' }
    } catch (error) {
      tx.error = String(error.message)
      this.store.save(tx)
      if (tx.registrationMutated || tx.helperMutated) {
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
      if (TERMINAL_ACTIVE.includes(tx.phase)) {
        if (tx.phase === 'uninstalled') {
          let helperRemoved = false
          const cleanupErrors = []
          try { helperRemoved = await this.#removeNotificationApp() } catch (error) { cleanupErrors.push(`helper: ${error.message}`) }
          try { await this.#cleanupGenerations() } catch (error) { cleanupErrors.push(`generations: ${error.message}`) }
          tx.cleanup = cleanupErrors.length === 0 ? { ok: true, helperRemoved } : { ok: false, helperRemoved, errors: cleanupErrors }
          this.store.save(tx)
          return {
            ok: true, recovered: cleanupErrors.length === 0, reason: 'already-terminal', phase: tx.phase, helperRemoved,
            ...(cleanupErrors.length > 0 ? { cleanupPending: true, cleanupErrors } : {}),
          }
        }
        if (tx.helperBackup) {
          this.#discardHelperBackup(tx)
          delete tx.helperBackup
          this.store.save(tx)
        }
        if (tx.phase === 'completed') {
          // A crash can land after the commit point but before the
          // post-commit LaunchServices cleanup. Finish that best-effort work
          // from the active generation without rolling back a committed job.
          let activeGeneration = typeof tx.activeGeneration === 'string' ? tx.activeGeneration : undefined
          if (activeGeneration === undefined) {
            try { activeGeneration = this.#ownRecord()?.manifest.generation } catch { /* no trusted active generation */ }
          }
          if (activeGeneration !== undefined) await this.#unregisterInactiveGenerationHelpers(activeGeneration)
        }
        return { ok: true, recovered: false, reason: 'already-terminal', phase: tx.phase }
      }
      const registration = this.#loadRegistrationBackup(tx)
      const profileRoot = defaultProfileRoot(tx.profile, this.env)
      if (!['install', 'update', 'uninstall', 'repair'].includes(tx.kind) || typeof tx.profile !== 'string' || !tx.profile) throw new LifecycleError('journal-invalid', 'journal contains invalid identifiers')
      await this.#requireStopped(profileRoot)
      const recovery = { actions: [], errors: [] }
      if (tx.packageMutated || tx.correctedLegacy || tx.registrationMutated || tx.helperMutated) {
        const rollback = await this.#rollback(tx, profileRoot, tx.profile, registration, tx.kind === 'uninstall' ? 'uninstall' : 'install')
        recovery.actions = rollback.actions
        recovery.errors = rollback.errors
        if (!rollback.ok) {
          tx.phase = 'recovery-required'
          this.store.save(tx)
          return { ok: false, recovered: false, phase: tx.phase, recovery }
        }
      } else if (tx.activeGeneration) {
        // A crash after preparing a generation but before any mutation must
        // not leave untracked executable payloads behind.
        await this.#discardActiveGeneration(tx)
      }
      tx.phase = 'rolled-back'
      this.store.save(tx)
      return { ok: true, recovered: recovery.actions.length > 0, phase: tx.phase, recovery }
    } finally { unlock() }
  }
}
