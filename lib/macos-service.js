import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { toastSoundOptions } from './sound.js'
import { resolveMacBundleId } from './macos.js'

export const SERVICE_LABEL = 'com.honorshine.dsh-desktop-notify.notification-service'
export const PROTOCOL_VERSION = 1

export function macStateRoot(env = process.env) {
  return path.join(env.HOME || os.homedir(), 'Library', 'Application Support', 'dsh-desktop-notify', 'lifecycle', 'v2')
}

export function launchAgentPlistPath(env = process.env) {
  return path.join(env.HOME || os.homedir(), 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`)
}

function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function requestMessage(value) {
  return `${value.v}\n${value.id}\n${value.ts}\n${value.nonce}\n${value.method}\n${digest(value.payload)}`
}
function responseMessage(value) {
  return `r\n${value.v}\n${value.id}\n${value.ts}\n${value.nonce}\n${value.ok ? 1 : 0}\n${digest(value.result)}`
}
function signature(secret, value) { return createHmac('sha256', secret).update(value).digest('hex') }

/**
 * Authenticated loopback client. It never trusts ready.json as proof of a
 * healthy service: a fresh HMAC-authenticated ping is always required.
 */
export class MacServiceClient {
  constructor({ stateRoot, timeoutMs = 2000, clock = () => Date.now() }) {
    this.stateRoot = stateRoot
    this.timeoutMs = timeoutMs
    this.clock = clock
  }

  readReady() {
    const ready = JSON.parse(readFileSync(path.join(this.stateRoot, 'run', 'ready.json'), 'utf8'))
    if (ready?.v !== PROTOCOL_VERSION || !Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65535 || typeof ready.generation !== 'string') {
      throw new Error('invalid ready record')
    }
    return ready
  }

  async request(method, payload = {}) {
    const secret = readFileSync(path.join(this.stateRoot, 'secret.key'))
    if (secret.length !== 32) throw new Error('invalid service credential')
    const ready = this.readReady()
    const value = { v: PROTOCOL_VERSION, id: randomUUID(), ts: this.clock(), nonce: randomBytes(16).toString('hex'), method, payload }
    value.hmac = signature(secret, requestMessage(value))
    const response = await new Promise((resolve, reject) => {
      let settled = false
      let buffer = ''
      const finish = (error, result) => {
        if (settled) return
        settled = true
        socket.destroy()
        if (error) reject(error); else resolve(result)
      }
      const socket = net.createConnection({ host: '127.0.0.1', port: ready.port })
      socket.setTimeout(this.timeoutMs, () => finish(new Error('service timeout')))
      socket.on('error', () => finish(new Error('service unavailable')))
      socket.on('connect', () => socket.write(`${JSON.stringify(value)}\n`))
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        if (Buffer.byteLength(buffer) > 64 * 1024) { finish(new Error('response too large')); return }
        const newline = buffer.indexOf('\n')
        if (newline < 0) return
        let reply
        try { reply = JSON.parse(buffer.slice(0, newline)) } catch { finish(new Error('invalid response')); return }
        if (reply?.v !== PROTOCOL_VERSION || reply.id !== value.id || reply.nonce !== value.nonce
          || !Number.isSafeInteger(reply.ts) || Math.abs(reply.ts - this.clock()) > 30_000) {
          finish(new Error('unauthenticated response')); return
        }
        const expected = signature(secret, responseMessage({ ...reply, ok: reply.ok === true }))
        const actual = Buffer.from(String(reply.hmac ?? ''))
        const wanted = Buffer.from(expected)
        if (actual.length !== wanted.length || !actual.equals(wanted)) { finish(new Error('unauthenticated response')); return }
        if (reply.ok !== true) { finish(new Error(String(reply.result?.error ?? 'service rejected request'))); return }
        finish(undefined, reply.result)
      })
      socket.on('end', () => finish(new Error('service closed connection')))
    })
    if (method === 'ping' && (response?.protocol !== PROTOCOL_VERSION || response?.service !== 'dsh-desktop-notify')) {
      throw new Error('unexpected service identity')
    }
    return response
  }

  ping() { return this.request('ping') }
  notify(payload) { return this.request('notify', payload) }
  close(group) { return this.request('close', { group }) }
  clear() { return this.request('clear') }
}

/** Production macOS transport: no dynamic imports, flags or custom executable. */
export class ManagedMacNotifier {
  #config
  #logger
  #client
  #mac

  constructor({ config, logger = () => {}, stateRoot = macStateRoot() }) {
    this.#config = config
    this.#logger = logger
    this.#client = new MacServiceClient({ stateRoot })
  }

  updateConfig(config) {
    const previous = this.#config?.macos?.activateBundleId
    this.#config = config
    if (previous !== config?.macos?.activateBundleId) this.#mac = undefined
  }

  async capabilities() {
    const customPath = this.#config.macos.customNotifierPath
    if (customPath.length > 0) {
      return {
        available: false,
        platform: 'darwin',
        error: 'customNotifierPath is not used by the managed macOS notification service',
        macos: { identity: 'managed-launch-agent', activateBundleId: '', activateSource: 'unavailable', customPath, customPathValid: false },
      }
    }
    try {
      const health = await this.#client.ping()
      return {
        available: true,
        platform: 'darwin',
        macos: {
          identity: 'managed-launch-agent',
          generation: health.generation,
          activateBundleId: this.#mac?.id ?? '',
          activateSource: this.#mac?.source ?? 'unavailable',
          customPath,
          customPathValid: customPath.length === 0,
        },
      }
    } catch (error) {
      return {
        available: false,
        platform: 'darwin',
        error: error instanceof Error ? error.message : String(error),
        macos: { identity: 'managed-launch-agent', activateBundleId: '', activateSource: 'unavailable', customPath, customPathValid: customPath.length === 0 },
      }
    }
  }

  async show(input) {
    try {
      if (this.#config.macos.customNotifierPath.length > 0) throw new Error('customNotifierPath is not supported by the managed macOS service')
      this.#mac ??= await resolveMacBundleId({ configured: this.#config.macos.activateBundleId })
      const sound = toastSoundOptions('darwin', this.#config.sound.mode, this.#config.sound.systemName)
      const soundName = sound.sound === true ? 'Bottle' : typeof sound.sound === 'string' ? sound.sound : undefined
      const group = `desktop-notify-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
      if (typeof input.onHandle === 'function') {
        try { input.onHandle({ id: 0, group }) } catch { /* observer must not break delivery */ }
      }
      await this.#client.notify({
        title: String(input.title ?? ''), message: String(input.body ?? ''), group,
        ...(soundName === undefined ? {} : { sound: soundName }),
        ...(this.#mac?.id ? { activate: this.#mac.id } : {}),
      })
      return { reason: 'sent' }
    } catch (error) {
      return { reason: 'error', error: error instanceof Error ? error.message : String(error) }
    }
  }

  async close(handle) {
    try {
      if (typeof handle?.group === 'string' && /^[A-Za-z0-9_.:-]+$/u.test(handle.group)) await this.#client.close(handle.group)
    } catch (error) {
      this.#logger(`dismiss failed: ${error.message}`)
    }
  }

  clearAll() { void this.#client.clear().catch(() => {}) }
}
