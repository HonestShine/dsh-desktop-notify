#!/usr/bin/env node
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROTOCOL_VERSION = 1
const MAX_REQUEST = 64 * 1024
const MAX_CLOCK_SKEW_MS = 30_000
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/u
const SOUND = /^(?:Bottle|Blow|Basso|Frog|Funk|Glass|Hero|Morse|Ping|Pop|Purr|Sosumi|Submarine|Tink)$/u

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
    return { executable: binary, args }
  }
  if (payload.method === 'close') {
    const group = cleanText(payload.group, 128)
    if (!/^[A-Za-z0-9_.:-]+$/u.test(group)) throw new Error('invalid-group')
    return { executable: binary, args: ['-remove', group] }
  }
  throw new Error('unsupported-payload')
}

function defaultDelivery(binary, maxChildren = 16) {
  let active = 0
  return (payload) => new Promise((resolve, reject) => {
    if (payload.method === 'clear') { resolve({ cleared: true }); return }
    let command
    try { command = notificationArgs(payload, binary) } catch (error) { reject(error); return }
    if (active >= maxChildren) { reject(new Error('delivery-busy')); return }
    active += 1
    const child = spawn(command.executable, command.args, { shell: false, windowsHide: true, stdio: 'ignore' })
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      active -= 1
      if (error) reject(error); else resolve({ sent: true })
    }
    const timer = setTimeout(() => { child.kill(); finish(new Error('delivery-timeout')) }, 10_000)
    timer.unref()
    child.once('error', () => finish(new Error('delivery-unavailable')))
    child.once('exit', (code) => {
      clearTimeout(timer)
      child.unref()
      finish(code === 0 ? undefined : new Error('delivery-failed'))
    })
  })
}

/**
 * Create an authenticated loopback notification agent. The caller owns the
 * state directory; only one successful start can publish ready.json.
 */
export async function createNotificationAgent({ secret, generation, stateRoot, binary, deliver, clock = () => Date.now(), replayLimit = 1024 }) {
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
      if (request.v !== PROTOCOL_VERSION || typeof id !== 'string' || id.length > 80 || typeof nonce !== 'string' || nonce.length > 80) throw new Error('invalid-request')
      if (!Number.isSafeInteger(request.ts) || Math.abs(now - request.ts) > MAX_CLOCK_SKEW_MS) throw new Error('stale-request')
      if (typeof request.method !== 'string' || !same(request.hmac, signature(secret, requestMessage(request)))) throw new Error('unauthorized')
      for (const [key, expires] of replay) if (expires <= now) replay.delete(key)
      if (replay.has(id) || replay.size >= replayLimit) throw new Error('replayed-request')
      replay.set(id, request.ts + MAX_CLOCK_SKEW_MS)
      let result
      if (request.method === 'ping') result = { service: 'dsh-desktop-notify', protocol: PROTOCOL_VERSION, generation, instance }
      else if (request.method === 'notify' || request.method === 'close') {
        if (request.payload === null || typeof request.payload !== 'object' || Array.isArray(request.payload)) throw new Error('invalid-payload')
        // The authenticated envelope chooses the operation; payload data can never override it.
        result = await send({ ...request.payload, method: request.method })
      }
      else if (request.method === 'clear') result = await send({ method: 'clear' })
      else throw new Error('unsupported-method')
      response = { v: PROTOCOL_VERSION, id, ts: clock(), nonce: request.nonce, ok: true, result }
    } catch (error) {
      response = { v: PROTOCOL_VERSION, id, ts: clock(), nonce: request?.nonce ?? '', ok: false, result: { error: String(error?.message ?? error) } }
    }
    response.hmac = signature(secret, responseMessage(response))
    socket.end(`${JSON.stringify(response)}\n`)
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const ready = { v: PROTOCOL_VERSION, pid: process.pid, port: server.address().port, instance, generation, startedAt: clock() }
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
