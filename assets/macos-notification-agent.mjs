#!/usr/bin/env node
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROTOCOL_VERSION = 2
const MAX_REQUEST = 64 * 1024
const MAX_CLOCK_SKEW_MS = 30_000
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/u
const SOUND = /^(?:Bottle|Blow|Basso|Frog|Funk|Glass|Hero|Morse|Ping|Pop|Purr|Sosumi|Submarine|Tink)$/u
const ACTION_ID = /^[A-Za-z0-9_-]{1,32}$/u
const MAX_ACTIONS = 3
const MAX_ACTION_LABEL = 24
const MAX_ACTION_TIMEOUT_SECONDS = 86_400

function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function requestMessage(value) {
  return `${value.v}\n${value.id}\n${value.ts}\n${value.nonce}\n${value.method}\n${digest(value.payload)}`
}
function responseMessage(value) {
  return `r\n${value.v}\n${value.id}\n${value.ts}\n${value.nonce}\n${value.ok ? 1 : 0}\n${digest(value.result)}`
}
function signature(secret, text) { return createHmac('sha256', secret).update(text).digest('hex') }
function same(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left); const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}
function cleanText(value, max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('invalid-text')
  return value
}
function cleanActions(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ACTIONS) throw new Error('invalid-actions')
  const ids = new Set()
  const labels = new Set()
  return value.map((action) => {
    if (action === null || typeof action !== 'object' || Array.isArray(action)) throw new Error('invalid-actions')
    const { id, label } = action
    if (typeof id !== 'string' || !ACTION_ID.test(id) || ids.has(id.toLowerCase())) throw new Error('invalid-actions')
    if (typeof label !== 'string' || label.length === 0 || label.length > MAX_ACTION_LABEL || label.trim() !== label
      || /[,;\u0000-\u001f\u007f]/u.test(label) || /^[-–—]/u.test(label)) throw new Error('invalid-actions')
    if (labels.has(label.toLowerCase())) throw new Error('invalid-actions')
    ids.add(id.toLowerCase())
    labels.add(label.toLowerCase())
    return { id, label }
  })
}
function writeAtomic(file, value) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try { writeFileSync(temp, value, { mode: 0o600, flag: 'wx' }); renameSync(temp, file) }
  finally { try { unlinkSync(temp) } catch { /* renamed */ } }
}

/** Validated terminal-notifier argv. There is no shell and no executable flag. */
export function notificationArgs(payload, binary) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid-payload')
  if (payload.method === 'notify') {
    const title = cleanText(payload.title, 256)
    const message = cleanText(payload.message, 4096)
    const actions = cleanActions(payload.actions)
    const args = ['-title', title === '' ? ' ' : title, '-message', message]
    if (payload.group !== undefined) {
      const group = cleanText(payload.group, 128)
      if (!/^[A-Za-z0-9_.:-]+$/u.test(group)) throw new Error('invalid-group')
      args.push('-group', group)
    }
    if (payload.sound !== undefined && payload.sound !== '') {
      if (typeof payload.sound !== 'string' || !SOUND.test(payload.sound)) throw new Error('invalid-sound')
      args.push('-sound', payload.sound)
    }
    if (payload.activate !== undefined && payload.activate !== '') {
      if (typeof payload.activate !== 'string' || !BUNDLE_ID.test(payload.activate)) throw new Error('invalid-bundle')
      args.push('-activate', payload.activate)
    }
    if (actions.length > 0) {
      if (payload.group === undefined) throw new Error('invalid-group')
      const timeoutSeconds = payload.timeoutSeconds
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > MAX_ACTION_TIMEOUT_SECONDS) throw new Error('invalid-timeout')
      for (const action of actions) args.push('-action', action.label)
      args.push('-timeout', String(timeoutSeconds))
    }
    return { executable: binary, args }
  }
  if (payload.method === 'close') {
    const group = cleanText(payload.group, 128)
    if (!/^[A-Za-z0-9_.:-]+$/u.test(group)) throw new Error('invalid-group')
    return { executable: binary, args: ['-remove', group] }
  }
  throw new Error('unsupported-payload')
}

/**
 * Translate terminal-notifier's documented stdout contract into a public
 * notification outcome. A clicked action title wins over the reserved marker
 * names, so a user label such as "@TIMEOUT" cannot be misreported as a timeout.
 */
export function interactiveOutcome(actions, stdout, code) {
  if (code === 6) return { reason: 'timeout' }
  if (code !== 0) return undefined
  const text = String(stdout ?? '').trim()
  const action = actions.find((candidate) => candidate.label === text)
  if (action !== undefined) return { reason: 'action', actionId: action.id, label: action.label }
  if (text === '@ACTIONCLICKED') return { reason: 'click' }
  if (text === '@CLOSED') return { reason: 'dismissed' }
  if (text === '@TIMEOUT') return { reason: 'timeout' }
  return undefined
}

function deliveryFailure(stderr) {
  const text = String(stderr ?? '')
  if (/notifications? (?:are|is) not allowed|not (?:allowed|authorized)|permission.{0,40}(?:denied|not allowed)|could not request notification permission/iu.test(text)) {
    return new Error('notifications-not-authorized')
  }
  return new Error('delivery-failed')
}

export function defaultDelivery(binary, maxChildren = 16, spawnProcess = spawn) {
  let active = 0
  const pending = new Map()

  const run = (payload, command, interactive) => new Promise((resolve, reject) => {
    if (interactive) {
      const previous = pending.get(payload.group)
      if (previous !== undefined) previous('dismissed')
    }
    if (active >= maxChildren) { reject(new Error('delivery-busy')); return }
    active += 1
    let settled = false
    let output = []
    let errors = []
    let outputBytes = 0
    let errorBytes = 0
    let timer
    let child
    let cancel
    const finish = (error, result) => {
      if (settled) return
      settled = true
      active -= 1
      if (timer !== undefined) clearTimeout(timer)
      if (interactive && pending.get(payload.group) === cancel) pending.delete(payload.group)
      if (error) reject(error); else resolve(result)
    }
    try {
      child = spawnProcess(command.executable, command.args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      active -= 1
      reject(new Error('delivery-unavailable'))
      return
    }
    if (interactive) {
      cancel = (reason) => {
        if (settled) return
        try { child.kill() } catch { /* the helper may already have exited */ }
        finish(undefined, { sent: true, outcome: { reason } })
      }
      pending.set(payload.group, cancel)
    }
    child.stdout?.on('data', (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (outputBytes + bytes.length > 4096) { try { child.kill() } catch { /* ignore */ }; finish(new Error('delivery-failed')); return }
      output.push(bytes)
      outputBytes += bytes.length
    })
    child.stderr?.on('data', (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (errorBytes >= 4096) return
      const kept = bytes.subarray(0, 4096 - errorBytes)
      errors.push(kept)
      errorBytes += kept.length
    })
    child.once('error', () => finish(new Error('delivery-unavailable')))
    // `close` fires after stdout/stderr are drained; `exit` can fire earlier
    // and lose the action label that interactive delivery relies on.
    child.once('close', (code) => {
      // Decode only after draining: a multibyte action label can be split
      // across pipe chunks, so decoding each chunk separately corrupts it.
      const outputText = Buffer.concat(output).toString('utf8')
      const errorText = Buffer.concat(errors).toString('utf8')
      if (interactive) {
        const outcome = interactiveOutcome(payload.actions, outputText, code)
        if (outcome === undefined) finish(deliveryFailure(errorText)); else finish(undefined, { sent: true, outcome })
        return
      }
      finish(code === 0 ? undefined : deliveryFailure(errorText), code === 0 ? { sent: true } : undefined)
    })
    const timeoutMs = interactive ? (payload.timeoutSeconds + 10) * 1000 : 10_000
    timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      if (interactive) finish(undefined, { sent: true, outcome: { reason: 'timeout' } })
      else finish(new Error('delivery-timeout'))
    }, timeoutMs)
    timer.unref()
  })

  return async (payload) => {
    if (payload.method === 'clear') {
      const groups = [...pending.keys()]
      for (const cancel of [...pending.values()]) cancel('dismissed')
      for (const group of groups) {
        try {
          const remover = spawnProcess(binary, ['-remove', group], { shell: false, windowsHide: true, stdio: 'ignore' })
          remover?.once?.('error', () => {})
          remover?.unref?.()
        } catch { /* clearing is best effort */ }
      }
      return { cleared: true }
    }
    let command
    try { command = notificationArgs(payload, binary) } catch (error) { throw error }
    if ((payload.method === 'notify' || payload.method === 'close') && pending.has(payload.group)) {
      pending.get(payload.group)('dismissed')
    }
    const interactive = payload.method === 'notify' && Array.isArray(payload.actions) && payload.actions.length > 0
    return await run(payload, command, interactive)
  }
}

/**
 * Create an authenticated loopback notification agent. The caller owns the
 * state directory; only one successful start can publish ready.json.
 */
export async function createNotificationAgent({ secret, generation, stateRoot, binary, deliver, clock = () => Date.now(), replayLimit = 1024, protocolVersion = PROTOCOL_VERSION }) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) throw new Error('secret must be 32 bytes')
  if (typeof generation !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/u.test(generation)) throw new Error('invalid-generation')
  const send = deliver ?? defaultDelivery(binary)
  const instance = randomBytes(18).toString('hex')
  const replay = new Map()
  const server = net.createServer((socket) => {
    let buffer = ''
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      if (Buffer.byteLength(buffer) > MAX_REQUEST) { socket.destroy(); return }
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const line = buffer.slice(0, newline)
      buffer = ''
      // The timeout bounds reading one request line. Interactive delivery can
      // legitimately wait much longer before the response is available.
      socket.setTimeout(0)
      void handle(line, socket)
    })
  })
  server.maxConnections = 64

  async function handle(line, socket) {
    let request
    let id = ''
    let nonce = ''
    try {
      request = JSON.parse(line)
      if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error('invalid-request')
      id = request.id
      nonce = request.nonce
    } catch { socket.destroy(); return }
    let response
    try {
      const now = clock()
      if (request.v !== protocolVersion || typeof id !== 'string' || id.length > 80 || typeof nonce !== 'string' || nonce.length > 80) throw new Error('invalid-request')
      if (!Number.isSafeInteger(request.ts) || Math.abs(now - request.ts) > MAX_CLOCK_SKEW_MS) throw new Error('stale-request')
      if (typeof request.method !== 'string' || !same(request.hmac, signature(secret, requestMessage(request)))) throw new Error('unauthorized')
      for (const [key, expires] of replay) if (expires <= now) replay.delete(key)
      if (replay.has(id) || replay.size >= replayLimit) throw new Error('replayed-request')
      replay.set(id, request.ts + MAX_CLOCK_SKEW_MS)
      let result
      if (request.method === 'ping') result = { service: 'dsh-desktop-notify', protocol: protocolVersion, generation, instance }
      else if (request.method === 'notify' || request.method === 'close') {
        if (request.payload === null || typeof request.payload !== 'object' || Array.isArray(request.payload)) throw new Error('invalid-payload')
        // The authenticated envelope chooses the operation; payload data can never override it.
        result = await send({ ...request.payload, method: request.method })
      }
      else if (request.method === 'clear') result = await send({ method: 'clear' })
      else throw new Error('unsupported-method')
      response = { v: protocolVersion, id, ts: clock(), nonce: request.nonce, ok: true, result }
    } catch (error) {
      response = { v: protocolVersion, id, ts: clock(), nonce: request?.nonce ?? '', ok: false, result: { error: String(error?.message ?? error) } }
    }
    response.hmac = signature(secret, responseMessage(response))
    socket.end(`${JSON.stringify(response)}\n`)
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const ready = { v: protocolVersion, pid: process.pid, port: server.address().port, instance, generation, startedAt: clock() }
  const runDir = path.join(stateRoot, 'run')
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  writeAtomic(path.join(runDir, 'ready.json'), JSON.stringify(ready))
  return {
    ready,
    async close() {
      await new Promise((resolve) => server.close(resolve))
      try {
        const published = JSON.parse(readFileSync(path.join(runDir, 'ready.json'), 'utf8'))
        if (published.instance === instance) unlinkSync(path.join(runDir, 'ready.json'))
      } catch { /* already removed or replaced by another live instance */ }
    },
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--self-check') { process.stdout.write(`dsh-desktop-notify-agent ${PROTOCOL_VERSION}\n`); return }
  if (args[0] !== '--state' || args[1] === undefined) throw new Error('usage: agent.mjs --state <private-state-dir>')
  const stateRoot = path.resolve(args[1])
  const assetDir = path.dirname(fileURLToPath(import.meta.url))
  const generationDir = path.dirname(assetDir)
  const manifest = JSON.parse(readFileSync(path.join(generationDir, 'manifest.json'), 'utf8'))
  const secret = readFileSync(path.join(stateRoot, 'secret.key'))
  const binary = path.join(generationDir, 'terminal-notifier.app', 'Contents', 'MacOS', 'terminal-notifier')
  await createNotificationAgent({ secret, generation: manifest.generation, stateRoot, binary })
}

export function isDirectEntry(argvPath = process.argv[1], modulePath = fileURLToPath(import.meta.url)) {
  if (!argvPath) return false
  try {
    // Launchd starts the agent through the `current` symlink. Node realpaths
    // the main ES module, so compare resolved files rather than raw argv text.
    return realpathSync.native(argvPath) === realpathSync.native(modulePath)
  } catch {
    return path.resolve(argvPath) === modulePath
  }
}

if (isDirectEntry()) {
  main().catch((error) => { process.stderr.write(`[notification-agent] ${error.message}\n`); process.exitCode = 1 })
}
