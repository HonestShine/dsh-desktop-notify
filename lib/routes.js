import { spawn } from 'node:child_process'
import { openWindowsUri } from './win-launch.js'

const BODY_LIMIT = 16 * 1024

/**
 * Register every `/desktop-notify` route on the Host web server.
 * @param {object} scope - A context with `webServer` and `connection` injected.
 * @param {object} service - Desktop notification service facade.
 * @returns {() => void} Disposer for all routes.
 */
export function installRoutes(scope, service) {
  // DSH 0.3.0 moved HTTP admission to the web-server route `auth` rule and
  // removed `connection.requestRejection`. Legacy compositions still carry the
  // connection check, so keep it only when it exists.
  const legacyGuard = typeof scope?.connection?.requestRejection === 'function'
  const register = (kind, pathname, handler) => scope.webServer.register({
    kind,
    path: pathname,
    handler: withErrors(handler),
    ...(legacyGuard ? {} : { auth: 'required' }),
  })
  const routes = [
    ['exact', '/desktop-notify/status', (req, res) => statusRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/health', (req, res) => healthRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/presence', (req, res) => presenceRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/test', (req, res) => testRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/preview-sound', (req, res) => previewSoundRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/preview-attention', (req, res) => previewAttentionRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/open-notification-settings', (req, res) => openSettingsRoute(scope, req, res)],
    ['exact', '/desktop-notify/repair-windows', (req, res) => repairWindowsRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/repair-macos', (req, res) => repairMacosRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/debug', (req, res) => debugRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/report', (req, res) => reportRoute(scope, service, req, res)],
    ['exact', '/desktop-notify/silence', (req, res) => silenceRoute(scope, service, req, res)],
  ]
  const offs = routes.map(([kind, pathname, handler]) => register(kind, pathname, handler))
  return () => {
    for (const off of offs) off()
  }
}

function withErrors(handler) {
  return async (req, res) => {
    try {
      await handler(req, res)
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        code: 'internal-error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

/**
 * Resolve the connection trust decision for one request.
 *
 * DSH 0.2.x exposes `connection.requestRejection(req)`; 0.3.0 removed it and
 * enforces admission through the web-server route `auth` rule instead. When the
 * method is absent the route's own `required` rule decides, so this returns
 * `undefined` (not rejected).
 * @param {object} scope - Context with an optional `connection` service.
 * @param {import('node:http').IncomingMessage} req - Incoming request.
 * @returns {number | undefined} Rejection status, or undefined to continue.
 */
export function requestRejection(scope, req) {
  const check = scope?.connection?.requestRejection
  if (typeof check !== 'function') return undefined
  try {
    return check.call(scope.connection, req)
  } catch {
    return 403
  }
}

/**
 * Apply the shared connection trust check.
 * @returns {boolean} true when the request was rejected and answered.
 */
function rejected(scope, req, res) {
  const rejection = requestRejection(scope, req)
  if (rejection === undefined || rejection === null || rejection === false) return false
  res.statusCode = typeof rejection === 'number' ? rejection : 403
  res.end()
  return true
}

/** @returns {boolean} Whether the method matches, answering 405 otherwise. */
function method(req, res, expected) {
  if (req.method === expected) return true
  res.statusCode = 405
  res.setHeader('allow', expected)
  res.end()
  return false
}

/** @returns {Promise<object | null>} Parsed JSON body, or null after answering. */
async function jsonBody(req, res) {
  const type = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
  if (type !== 'application/json') {
    sendJson(res, 415, { ok: false, code: 'unsupported-media-type', message: 'content-type must be application/json' })
    return null
  }
  let size = 0
  const chunks = []
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > BODY_LIMIT) {
        sendJson(res, 413, { ok: false, code: 'payload-too-large', message: 'request body is too large' })
        return null
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
  } catch {
    sendJson(res, 400, { ok: false, code: 'bad-request', message: 'request body unreadable' })
    return null
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { ok: false, code: 'bad-request', message: 'request body must be a JSON object' })
      return null
    }
    return parsed
  } catch {
    sendJson(res, 400, { ok: false, code: 'bad-request', message: 'request body is not JSON' })
    return null
  }
}

function sendJson(res, status, value) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

async function statusRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'GET')) return
  const status = await service.status()
  sendJson(res, 200, { ok: true, ...status })
}

async function presenceRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  const body = await jsonBody(req, res)
  if (body === null) return
  const clientId = typeof body.clientId === 'string' ? body.clientId.slice(0, 128) : ''
  if (clientId.length === 0) {
    sendJson(res, 400, { ok: false, code: 'bad-request', message: 'clientId is required' })
    return
  }
  service.reportPresence({
    clientId,
    focused: body.focused === true,
    locale: typeof body.locale === 'string' ? body.locale : '',
  })
  sendJson(res, 200, { ok: true })
}

async function healthRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'GET')) return
  const health = await service.health()
  sendJson(res, 200, { ok: true, ...health })
}

async function testRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  const body = await jsonBody(req, res)
  if (body === null) return
  const result = await service.sendTest()
  sendJson(res, 200, { ok: true, ...result })
}

async function previewSoundRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  const body = await jsonBody(req, res)
  if (body === null) return
  const result = await service.previewSound(body.mode, body.file, body.systemName)
  sendJson(res, result.ok ? 200 : 400, result)
}

async function previewAttentionRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  const body = await jsonBody(req, res)
  if (body === null) return
  const result = await service.previewAttention(body.mode, body.file)
  sendJson(res, result.ok ? 200 : 400, result)
}

async function openSettingsRoute(scope, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  if (process.platform === 'win32') {
    openWindowsUri('ms-settings:notifications')
    sendJson(res, 200, { ok: true })
    return
  }
  if (process.platform === 'darwin') {
    runDetached('open', ['x-apple.systempreferences:com.apple.Notifications-Settings.extension'])
    sendJson(res, 200, { ok: true })
    return
  }
  sendJson(res, 200, {
    ok: false,
    code: 'unsupported-platform',
    message: 'desktop notifications support only Windows and macOS',
  })
}

async function repairWindowsRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  if (process.platform !== 'win32') {
    sendJson(res, 400, { ok: false, code: 'unsupported-platform', message: 'Windows action protocol can only be registered on Windows.' })
    return
  }
  const body = await jsonBody(req, res)
  if (body === null) return
  if (body.confirm !== true) {
    sendJson(res, 400, { ok: false, code: 'confirmation-required', message: 'Pass confirm: true after the user confirms the protocol registration.' })
    return
  }
  const result = await service.repairWindowsProtocol()
  sendJson(res, result.ok ? 200 : 500, result)
}

async function repairMacosRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  if (process.platform !== 'darwin') {
    sendJson(res, 400, { ok: false, code: 'unsupported-platform', message: 'macOS notification registration can only be repaired on macOS.' })
    return
  }
  const body = await jsonBody(req, res)
  if (body === null) return
  if (body.confirm !== true) {
    sendJson(res, 400, { ok: false, code: 'confirmation-required', message: 'Pass confirm: true after the user confirms the notification registration repair.' })
    return
  }
  const result = await service.repairMacosProtocol()
  sendJson(res, result.ok ? 200 : 500, result)
}

/**
 * Full diagnostics snapshot: status, the decision ring, and the small caches.
 * Authenticated like every other route; it can contain session ids.
 */
async function debugRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'GET')) return
  const report = await service.debugReport()
  sendJson(res, 200, { ok: true, ...report })
}

/** Append one client-side diagnostic line (bounded by the Host ring). */
async function reportRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  const body = await jsonBody(req, res)
  if (body === null) return
  const line = typeof body.line === 'string' ? body.line.slice(0, 500) : ''
  const result = service.report(line)
  sendJson(res, result.ok ? 200 : 400, result)
}

/** Stop every sound that is still playing. */
async function silenceRoute(scope, service, req, res) {
  if (rejected(scope, req, res)) return
  if (!method(req, res, 'POST')) return
  sendJson(res, 200, service.silence())
}

function runDetached(command, args) {
  try {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true, detached: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // Opening system settings is best effort.
  }
}
