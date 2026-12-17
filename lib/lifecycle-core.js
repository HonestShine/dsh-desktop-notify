import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import path from 'node:path'

/** Errors shared by the external lifecycle controllers. */
export class LifecycleError extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.name = 'LifecycleError'
    this.code = code
    this.detail = detail
  }
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function atomicWrite(file, data, mode = 0o600) {
  const temporary = `${file}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(temporary, 'wx', mode)
    writeFileSync(fd, data)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(temporary, file)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temporary) } catch { /* renamed or never created */ }
  }
}

export function atomicJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2))
}

export function readJson(file, limit = 256 * 1024) {
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw new Error(`unsafe JSON file: ${file}`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function digestDirectory(root) {
  const digest = createHash('sha256')
  const visit = (directory, prefix = '') => {
    for (const name of readdirSync(directory).sort()) {
      const file = path.join(directory, name)
      const stat = lstatSync(file)
      const relative = prefix ? `${prefix}/${name}` : name
      if (stat.isSymbolicLink()) throw new Error(`unsupported symbolic link: ${relative}`)
      if (stat.isDirectory()) {
        digest.update(`d:${relative}\0`)
        visit(file, relative)
      } else if (stat.isFile()) {
        digest.update(`f:${relative}\0${stat.size}\0`)
        digest.update(readFileSync(file))
      } else throw new Error(`unsupported entry: ${relative}`)
    }
  }
  visit(root)
  return digest.digest('hex')
}

/** Digest the exact regular-file inventory recorded by a generation manifest. */
export function digestPayloadFiles(root) {
  const files = []
  const visit = (directory, prefix = '') => {
    for (const name of readdirSync(directory).sort()) {
      if (prefix === '' && name === 'manifest.json') continue
      const file = path.join(directory, name)
      const stat = lstatSync(file)
      const relative = prefix ? `${prefix}/${name}` : name
      if (stat.isSymbolicLink()) throw new Error(`unsupported symbolic link: ${relative}`)
      if (stat.isDirectory()) visit(file, relative)
      else if (stat.isFile()) files.push({ path: relative, size: stat.size, sha256: sha256(readFileSync(file)) })
      else throw new Error(`unsupported entry: ${relative}`)
    }
  }
  visit(root)
  return sha256(JSON.stringify(files))
}

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

/**
 * Durable single-writer journal used by platform controllers. Every side effect
 * must be preceded by `step()` and followed by a verified `step()`.
 */
export class TransactionStore {
  constructor(storeRoot, { log = () => {}, retryDelayMs = 150, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    this.root = storeRoot
    this.retryDelayMs = retryDelayMs
    this.sleep = sleep
    this.log = log
    for (const dir of [storeRoot, path.join(storeRoot, 'backups'), path.join(storeRoot, 'packages')]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
  }

  get journalPath() { return path.join(this.root, 'journal.json') }

  read() {
    try { return readJson(this.journalPath) } catch { return undefined }
  }

  save(tx) {
    tx.updatedAt = new Date().toISOString()
    atomicJson(this.journalPath, tx)
    return tx
  }

  step(tx, phase, detail = {}) {
    tx.phase = phase
    tx.steps = [...(tx.steps ?? []), { phase, at: new Date().toISOString(), ...detail }]
    this.save(tx)
    this.log({ operation: tx.id, kind: tx.kind, phase, ...detail })
  }

  lock() {
    const directory = path.join(this.root, 'controller.lock')
    for (let i = 0; i < 3; i++) {
      try {
        mkdirSync(directory, { mode: 0o700 })
        atomicJson(path.join(directory, 'owner.json'), { pid: process.pid, startedAt: Date.now(), operation: randomUUID() })
        return () => { try { rmSync(directory, { recursive: true, force: true }) } catch { /* dead-owner recovery */ } }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        let owner
        try { owner = readJson(path.join(directory, 'owner.json'), 2048) } catch { owner = undefined }
        if (owner !== undefined && processAlive(owner.pid)) {
          throw new LifecycleError('controller-busy', `another lifecycle operation is active (pid ${owner.pid})`)
        }
        if (owner === undefined && Date.now() - statSync(directory).mtimeMs < 5000) {
          throw new LifecycleError('controller-busy', 'another lifecycle operation is acquiring the lock')
        }
        const stale = `${directory}.stale-${randomUUID()}`
        try { renameSync(directory, stale); rmSync(stale, { recursive: true, force: true }) } catch { /* retry */ }
      }
    }
    throw new LifecycleError('controller-busy', 'could not acquire the lifecycle lock')
  }

  backupFile(name, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new LifecycleError('invalid-backup', 'backup is empty')
    const digest = sha256(bytes)
    const file = path.join(this.root, 'backups', `${name}-${digest}.bin`)
    if (!existsSync(file)) atomicWrite(file, bytes)
    if (sha256(readFileSync(file)) !== digest) throw new LifecycleError('backup-corrupt', 'saved backup failed verification')
    return { file, sha256: digest }
  }

  backupDirectory(source, label) {
    const real = realpathSync(source)
    if (!statSync(real).isDirectory()) throw new LifecycleError('invalid-package', 'installed package is not a directory')
    const destination = path.join(this.root, 'packages', `${label}-${randomUUID()}`)
    cpSync(real, destination, { recursive: true, dereference: false, errorOnExist: true, force: false, verbatimSymlinks: true })
    return destination
  }
}

/** Retry a destructive operation, restoring the saved state before every retry. */
export async function retryUninstall({ store, tx, maxAttempts = 3, attempt, restore, isAbsent }) {
  let lastError
  for (let n = 1; n <= maxAttempts; n += 1) {
    tx.attempts = n
    store.step(tx, 'uninstall-attempt', { attempt: n, maxAttempts })
    try {
      await attempt(n)
      if (!(await isAbsent())) throw new LifecycleError('post-uninstall-failed', 'service or package remains after uninstall')
      store.step(tx, 'uninstalled', { attempt: n })
      return { ok: true, attempts: n, maxAttempts }
    } catch (error) {
      lastError = error
      tx.error = String(error?.message ?? error)
      store.step(tx, 'uninstall-attempt-failed', { attempt: n, error: tx.error })
      if (n === maxAttempts) break
      try {
        await restore()
        store.step(tx, 'rollback-for-retry', { nextAttempt: n + 1 })
      } catch (restoreError) {
        tx.phase = 'recovery-required'
        tx.error = `${tx.error}; rollback failed: ${restoreError.message}`
        store.save(tx)
        throw new LifecycleError('recovery-required', tx.error, { attempts: n })
      }
      await store.sleep(store.retryDelayMs)
    }
  }
  try {
    await restore()
    tx.phase = 'rolled-back'
    store.save(tx)
  } catch (restoreError) {
    tx.phase = 'recovery-required'
    tx.error = `${tx.error}; final rollback failed: ${restoreError.message}`
    store.save(tx)
    throw new LifecycleError('recovery-required', tx.error, { attempts: maxAttempts })
  }
  throw new LifecycleError('uninstall-exhausted', String(lastError?.message ?? lastError), { attempts: maxAttempts, restored: true })
}
