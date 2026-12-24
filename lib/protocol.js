import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { powershellPath } from './winrt-paths.js'
import { powershellArgs, windowsProcessOptions } from './win-launch.js'

export const PROTOCOL_SCHEMA = 'dsh-desktop-notify.protocol.v1'
export const OWNER_SCHEMA = 'dsh-desktop-notify.owner.v1'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const ID = /^[A-Za-z0-9_-]{1,64}$/u
const HEARTBEAT_LIMIT = 1024
const INTENT_LIMIT = 2048
const MAX_FILES = 64
const MAX_INTENTS = 32

/** @param {unknown} value @returns {value is string} */
export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value)
}

/** @param {unknown} value @returns {boolean} */
export function isDecision(value) {
  return typeof value === 'string' && ID.test(value)
}

/** Return the private, per-user protocol state root. */
export function protocolPaths(env = process.env, platform = process.platform) {
  const base = platform === 'win32'
    ? (env.LOCALAPPDATA || path.join(env.USERPROFILE || env.HOME || '.', 'AppData', 'Local'))
    : path.join(env.HOME || '.', '.local', 'share')
  const root = path.join(base, 'dsh-desktop-notify', 'protocol', 'v1')
  return {
    root,
    owner: path.join(root, 'owner.json'),
    generations: path.join(root, 'generations'),
    inbox: path.join(root, 'inbox'),
    entry: path.join(root, 'protocol-entry.ps1'),
  }
}

/**
 * Validate one immutable heartbeat. Expiry never extends another generation.
 * @param {unknown} value
 * @param {string} generation
 * @param {number} now
 */
export function validHeartbeat(value, generation, now) {
  return value !== null && typeof value === 'object'
    && value.version === 1 && value.generation === generation
    && Number.isSafeInteger(value.pid) && value.pid > 0
    && Number.isFinite(value.expiresAt) && value.expiresAt > now
    && value.expiresAt <= now + 24 * 60 * 60 * 1000
    && (value.claimedAt === undefined
      || (Number.isFinite(value.claimedAt) && value.claimedAt >= 0 && value.claimedAt <= now + 60_000))
}

/** Validate the native broker's sole ownership record for this process. */
export function validOwnerTicket(value, generation, pid = process.pid) {
  return value !== null && typeof value === 'object'
    && value.schema === OWNER_SCHEMA && typeof value.generation === 'string'
    && value.generation.toLowerCase() === generation.toLowerCase()
    && Number.isSafeInteger(value.pid) && value.pid === pid && value.pid > 0
}

/** First admitted claimant wins; UUID only breaks same-clock ties. Native activation uses the same rule. */
export function chooseGeneration(records, now = Date.now()) {
  return records
    .filter((record) => validHeartbeat(record.value, record.generation, now))
    .map((record) => ({ generation: record.generation.toLowerCase(), claimedAt: record.value.claimedAt ?? 0 }))
    .sort((a, b) => a.claimedAt - b.claimedAt || (a.generation < b.generation ? -1 : a.generation > b.generation ? 1 : 0))[0]?.generation
}

/** Validate the only JSON shape accepted from the private action inbox. */
export function parseIntent(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > INTENT_LIMIT) return undefined
  let value
  try { value = JSON.parse(text) } catch { return undefined }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (Object.keys(value).sort().join(',') !== 'action,generation,token,version') return undefined
  if (value.version !== 1 || !isUuid(value.generation) || !isUuid(value.token) || !isDecision(value.action)) return undefined
  return { version: 1, generation: value.generation.toLowerCase(), token: value.token.toLowerCase(), action: value.action }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function secureDirectory(directory, privateParent) {
  if (existsSync(directory)) {
    const info = lstatSync(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`protocol path is not a private directory: ${directory}`)
    return
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (privateParent !== undefined && path.dirname(directory) !== privateParent) {
    const parent = path.dirname(directory)
    if (existsSync(parent)) {
      const info = lstatSync(parent)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`protocol path is not a private directory: ${parent}`)
    }
  }
}

function readSmall(file, limit) {
  let fd
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const info = lstatSync(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > limit) return undefined
    const buffer = Buffer.alloc(info.size + 1)
    const count = readSync(fd, buffer, 0, info.size + 1, 0)
    if (count > limit) return undefined
    return buffer.subarray(0, count).toString('utf8')
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function atomicWrite(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  } finally {
    try { unlinkSync(temporary) } catch { /* renamed or never created */ }
  }
}

function nativeCommand(script, args) {
  return new Promise((resolve) => {
    execFile(powershellPath(), powershellArgs(script, args), windowsProcessOptions({
      timeout: 15_000, maxBuffer: 128 * 1024,
      // The registered command must not inherit experimental Node switches.
      windowsVerbatimArguments: false,
    }), (error, stdout, stderr) => {
      if (error !== null) {
        let detail
        try {
          const parsed = JSON.parse(String(stdout).trim().split(/\r?\n/u).at(-1))
          if (parsed !== null && typeof parsed === 'object' && typeof parsed.reason === 'string') detail = parsed.reason
        } catch { /* fall through to stderr */ }
        resolve({ ok: false, error: String(detail || stderr || error.message).trim().slice(0, 500) })
        return
      }
      try {
        const value = JSON.parse(String(stdout).trim().split(/\r?\n/u).at(-1))
        resolve(value !== null && typeof value === 'object' ? value : { ok: false, error: 'broker returned no result' })
      } catch {
        resolve({ ok: false, error: 'broker returned malformed output' })
      }
    })
  })
}

/**
 * One process-wide protocol generation. The native broker writes owner.json
 * under its registry lock; heartbeats only advertise liveness of that owner.
 */
export class ProtocolCoordinator {
  constructor({ root, pluginDir, ttl = 6000, renew = 1500, poll = 300, testRegistryPath, onLost = () => {}, nativeBroker, heartbeatWriter = atomicWrite }) {
    this.root = root
    this.pluginDir = pluginDir
    this.generation = randomUUID().toLowerCase()
    this.claimedAt = Date.now()
    this.ttl = ttl
    this.renewMs = renew
    this.pollMs = poll
    this.testRegistryPath = testRegistryPath
    this.onLost = onLost
    this.state = 'idle'
    this.error = ''
    this.onIntent = () => {}
    this.removed = false
    this.timer
    this.pollTimer
    this.stopped = false
    this.releasing = false
    this.acquiring = undefined
    this.pendingRelease = undefined
    this.pendingRepair = undefined
    this.retryTimer = undefined
    this.retryCount = 0
    this.paths = {
      generations: path.join(root, 'generations'),
      inbox: path.join(root, 'inbox', this.generation),
    }
    this.heartbeat = path.join(this.paths.generations, `${this.generation}.json`)
    this.ownerFile = path.join(root, 'owner.json')
    this.broker = path.join(pluginDir, 'assets', 'protocol-broker.ps1')
    this.nativeBroker = nativeBroker
    this.heartbeatWriter = heartbeatWriter
  }

  #native(action, extra = []) {
    const args = ['-Action', action, '-StateRoot', this.root, '-EntrySource', path.join(this.pluginDir, 'assets', 'protocol-entry.ps1'), '-Generation', this.generation]
    if (this.testRegistryPath !== undefined) args.push('-RegistryPath', this.testRegistryPath)
    return this.nativeBroker === undefined
      ? nativeCommand(this.broker, [...args, ...extra])
      : this.nativeBroker({ action, args: [...args, ...extra] })
  }

  #records() {
    const records = []
    let names
    try { names = readdirSync(this.paths.generations) } catch { return records }
    for (const name of names.slice(0, MAX_FILES)) {
      const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/iu.exec(name)
      if (!match) continue
      const text = readSmall(path.join(this.paths.generations, name), HEARTBEAT_LIMIT)
      if (text === undefined) continue
      try {
        const value = JSON.parse(text)
        if (typeof value?.generation === 'string' && value.generation.toLowerCase() === match[1].toLowerCase()) {
          records.push({ generation: value.generation, value })
        }
      } catch { /* malformed heartbeats are not votes */ }
    }
    return records
  }

  #ownsOwnerRecord() {
    const text = readSmall(this.ownerFile, HEARTBEAT_LIMIT)
    if (text === undefined) return false
    try { return validOwnerTicket(JSON.parse(text), this.generation, process.pid) } catch { return false }
  }

  async #writeHeartbeat(now = Date.now()) {
    const value = { version: 1, generation: this.generation, pid: process.pid, claimedAt: this.claimedAt, expiresAt: now + this.ttl }
    this.heartbeatWriter(this.heartbeat, value)
  }

  acquire() {
    if (this.acquiring !== undefined) return this.acquiring
    this.acquiring = this.#performAcquire()
    return this.acquiring
  }

  async #performAcquire() {
    if (this.state === 'active') return this.status()
    if (this.stopped || this.releasing) return this.status()
    this.state = 'starting'
    try {
      secureDirectory(this.root, path.dirname(this.root))
      secureDirectory(path.dirname(this.root), path.dirname(path.dirname(this.root)))
      secureDirectory(this.root)
      secureDirectory(path.join(this.root, 'generations'), this.root)
      secureDirectory(path.join(this.root, 'inbox'), this.root)
      secureDirectory(this.paths.inbox, path.join(this.root, 'inbox'))
      for (const record of this.#records()) {
        if (!validHeartbeat(record.value, record.generation, Date.now()) && record.generation !== this.generation) {
          try { unlinkSync(path.join(this.paths.generations, `${record.generation}.json`)) } catch { /* race */ }
        }
      }
      // Durable compensation before advertising a new lease. If a previous
      // Host was killed or the machine lost power, the native broker owns the
      // reconciliation: it removes only an expired owned registration and
      // byte-identical owned handlers, then discards that generation's
      // private inbox. A live owner reports busy and keeps every artifact;
      // foreign or modified bytes report conflict and are never overwritten.
      const recovery = await this.#native('cleanup')
      if (this.stopped || this.releasing) return this.status()
      if (recovery.ok !== true && recovery.state !== 'busy' && recovery.state !== 'conflict') {
        throw new Error(`protocol recovery failed: ${String(recovery.reason ?? recovery.error ?? 'native broker rejected cleanup').slice(0, 300)}`)
      }
      await this.#writeHeartbeat()
      const result = await this.#native('register', ['-OwnerPid', String(process.pid), '-LeaseMs', String(this.ttl)])
      if (this.stopped || this.releasing) return this.status()
      if (result.ok !== true) {
        this.#discardHeartbeat()
        this.state = result.reason === 'conflict' ? 'conflict' : 'failed'
        this.error = String(result.reason ?? result.error ?? 'protocol registration failed').slice(0, 300)
        this.#retryTransient(result.reason)
        return this.status()
      }
      if (!this.#ownsOwnerRecord()) {
        this.#discardHeartbeat()
        this.state = 'failed'
        this.error = 'native broker did not confirm protocol ownership'
        return this.status()
      }
      this.state = 'active'
      this.error = ''
      this.retryCount = 0
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
      clearInterval(this.timer)
      clearInterval(this.pollTimer)
      this.timer = setInterval(() => { void this.tick() }, this.renewMs)
      this.timer.unref?.()
      this.pollTimer = setInterval(() => { this.drain() }, this.pollMs)
      this.pollTimer.unref?.()
      return this.status()
    } catch (error) {
      this.#discardHeartbeat()
      this.state = 'failed'
      this.error = messageOf(error).slice(0, 300)
      this.#retryTransient()
      return this.status()
    }
  }

  #retryTransient(reason) {
    if (this.stopped || this.releasing || reason === 'conflict' || this.retryCount >= 3) return
    clearTimeout(this.retryTimer)
    const delay = Math.min(this.renewMs * (2 ** this.retryCount), 30_000)
    this.retryCount++
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (!this.stopped && !this.releasing && this.state !== 'active') void this.#attemptRepair()
    }, delay)
    this.retryTimer.unref?.()
  }

  #clearTimers() {
    clearInterval(this.timer)
    clearInterval(this.pollTimer)
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
  }

  #discardHeartbeat() {
    try { unlinkSync(this.heartbeat) } catch { /* already gone */ }
  }

  status() {
    return { state: this.state, ok: this.state === 'active', generation: this.generation, ...(this.error ? { error: this.error } : {}) }
  }

  /** Refresh liveness only for the generation named by the native owner record. */
  async tick() {
    if (this.state !== 'active' || this.stopped || this.releasing) return
    let owned = this.#ownsOwnerRecord()
    for (let attempt = 0; !owned && attempt < 3; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (this.state !== 'active' || this.stopped || this.releasing) return
      owned = this.#ownsOwnerRecord()
    }
    if (!owned) { this.#revoke('protocol ownership was transferred or is unavailable'); return }
    try {
      await this.#writeHeartbeat()
    } catch (error) {
      // A sharing conflict during atomic replacement does not change ownership.
      // The last heartbeat remains valid; retry on the next renewal.
      if (!this.#ownsOwnerRecord()) this.#revoke(messageOf(error))
    }
  }

  #revoke(reason = 'protocol ownership lost') {
    if (this.state === 'revoked' || this.state === 'released') return
    this.state = 'revoked'
    this.error = reason
    this.#clearTimers()
    this.#discardHeartbeat()
    try { this.onLost(reason) } catch { /* consumer teardown must not block fencing */ }
  }

  isActive() {
    return this.state === 'active' && this.#ownsOwnerRecord()
  }

  /**
   * Consume regular, bounded files from this generation's private inbox.
   * Rename-before-read is the atomic claim; an unreadable or extra file stays
   * untrusted and cannot consume any token.
   */
  drain() {
    if (!this.isActive()) return
    let names
    try { names = readdirSync(this.paths.inbox) } catch { return }
    let seen = 0
    for (const name of names) {
      if (seen++ >= MAX_INTENTS) break
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[A-Za-z0-9_-]{1,64}-[0-9a-f]{32}\.json$/iu.test(name)) continue
      const source = path.join(this.paths.inbox, name)
      try {
        const info = lstatSync(source)
        if (!info.isFile() || info.isSymbolicLink() || info.size > INTENT_LIMIT) continue
      } catch { continue }
      const claimed = `${source}.${randomUUID()}.claimed`
      try {
        renameSync(source, claimed)
      } catch {
        continue
      }
      try {
        const text = readSmall(claimed, INTENT_LIMIT)
        const intent = parseIntent(text)
        if (intent === undefined || intent.generation !== this.generation) continue
        if (!this.isActive()) break
        try { this.onIntent(intent) } catch { /* a broken subscriber cannot extend authorization */ }
      } finally {
        try { unlinkSync(claimed) } catch { /* expired inbox cleanup */ }
      }
    }
  }

  async #attemptRepair() {
    if (this.stopped || this.releasing || this.state === 'released') return this.status()
    if (this.acquiring !== undefined) await this.acquiring.catch(() => {})
    if (this.state === 'active') {
      await this.tick()
      if (this.state !== 'active') {
        this.#clearTimers()
        this.#discardHeartbeat()
      }
    }
    if (this.state === 'active') {
      const result = await this.#native('register', ['-OwnerPid', String(process.pid), '-LeaseMs', String(this.ttl)])
      if (result.ok !== true) {
        this.#clearTimers()
        this.#discardHeartbeat()
        const lost = this.state === 'active'
        this.state = result.reason === 'conflict' ? 'conflict' : 'failed'
        this.error = String(result.reason ?? result.error ?? 'protocol repair failed').slice(0, 300)
        if (lost) { try { this.onLost(this.error) } catch { /* teardown is best effort */ } }
      }
      return this.status()
    }
    // A failed first registration used to be a terminal state. Retry through
    // the native broker, which alone arbitrates ownership and exact file bytes.
    this.#clearTimers()
    this.#discardHeartbeat()
    this.stopped = false
    this.releasing = false
    this.state = 'idle'
    this.error = ''
    this.acquiring = this.#performAcquire()
    await this.acquiring
    return this.status()
  }

  async repair() {
    if (this.pendingRepair !== undefined) return this.pendingRepair
    const run = this.#attemptRepair()
    this.pendingRepair = run
    try { return await run } finally { if (this.pendingRepair === run) this.pendingRepair = undefined }
  }

  /**
   * Fence first, then remove only our own registration. The native transaction
   * compares the entire owned topology and generation under its own mutex.
   */
  release() {
    if (this.pendingRelease !== undefined) return this.pendingRelease
    this.pendingRelease = (async () => {
      this.stopped = true
      this.releasing = true
      this.#clearTimers()
      if (this.acquiring !== undefined) await this.acquiring.catch(() => {})
      if (this.pendingRepair !== undefined) await this.pendingRepair.catch(() => {})
      return await this.#releaseNow()
    })()
    return this.pendingRelease
  }

  async #releaseNow() {
    if (this.state === 'released' || this.state === 'idle') return { ok: true, removed: false, reason: 'not-registered' }
    if (this.state === 'conflict' || this.state === 'revoked') {
      const reason = this.state
      this.#clearTimers()
      this.#discardHeartbeat()
      this.state = 'released'
      return { ok: true, removed: false, reason }
    }
    this.releasing = true
    this.stopped = true
    this.state = 'releasing'
    this.#clearTimers()
    this.#discardHeartbeat()
    // Even a failed/conflicting acquire may have reached the native commit
    // point. Ask the broker to remove only our exact generation; it refuses
    // anything owned by another generation or modified by someone else.
    const result = await this.#native('unregister')
    this.state = 'released'
    if (result.ok === true) {
      this.removed = result.removed === true
      try { rmSync(this.paths.inbox, { recursive: true, force: true }) } catch { /* best effort */ }
      this.error = ''
    } else {
      this.error = String(result.reason ?? result.error ?? 'unregistration failed')
    }
    return { ok: result.ok === true, removed: this.removed === true, ...(this.error ? { reason: this.error } : {}) }
  }
}

const shared = new Map()

/**
 * Same-process clients share one generation. A second Host is a separate
 * process and receives `conflict` rather than racing the active registration.
 */
export function subscribeProtocol({ root, pluginDir, testRegistryPath, onLost }) {
  let sharedClient = shared.get(root)
  if (sharedClient === undefined) {
    const coordinator = new ProtocolCoordinator({ root, pluginDir, testRegistryPath, onLost: () => {
      for (const callback of sharedClient.listeners) callback()
    } })
    sharedClient = { coordinator, listeners: new Set(), intentListeners: new Set(), acquired: undefined }
    coordinator.onIntent = (intent) => {
      for (const callback of sharedClient.intentListeners) {
        if (callback(intent) === true) break
      }
    }
    shared.set(root, sharedClient)
    sharedClient.acquired = coordinator.acquire()
  }
  const subscription = {
    state: 'starting',
    result: undefined,
    listeners: sharedClient.listeners,
    async join(onIntent, lost) {
      this.onIntent = onIntent
      this.lost = lost
      sharedClient.intentListeners.add(onIntent)
      sharedClient.listeners.add(lost)
      this.result = await sharedClient.acquired
      this.state = this.result.state
      return this.result
    },
    current() { return sharedClient.coordinator.status() },
    async repair() { return sharedClient.coordinator.repair() },
    async leave(onIntent) {
      sharedClient.intentListeners.delete(onIntent)
      if (onIntent !== undefined) sharedClient.listeners.delete(this.lost)
      if (sharedClient.intentListeners.size > 0) return { ok: true, removed: false, reason: 'in-use' }
      shared.delete(root)
      return sharedClient.coordinator.release()
    },
  }
  return subscription
}
