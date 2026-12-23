import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isPlausibleHostAumid, sameAppTarget } from './identity.js'
import { sanitizeActions } from './notifier.js'
import { powershellPath } from './winrt-paths.js'
import { powershellArgs, windowsProcessOptions } from './win-launch.js'
import { isUuid, protocolPaths, subscribeProtocol } from './protocol.js'
export { powershellPath } from './winrt-paths.js'

const PROTOCOL = 'dshnotify'
const COMMAND_TIMEOUT = 15_000
const POLL_INTERVAL = 300
/**
 * A click that lands a few milliseconds after the approval timeout must still
 * count: the user pressed the button, but the timeout callback had already
 * started closing the toast. Keep the pending entry for one short grace window
 * so the rendezvous poll can still claim it.
 */
const LATE_ACTION_GRACE = 400
/** Token names are UUIDs minted by this transport; anything else is untrusted. */
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
/** Product name used only when the running executable has no shortcut of its own. */
const APP_PRODUCT_NAME = 'DeepSeek Harness'
/** Last-resort AUMID when no Start Menu shortcut can be read; its toast header shows this text. */
const LEGACY_APP_ID = 'com.deepseek.dsh'
/**
 * Whether one rendezvous token is safe to treat as a file name. Protocol
 * activation can hand this transport an arbitrary token, so the file layer only
 * accepts the UUID shape produced by `show()`.
 * @param {unknown} token - Candidate token.
 * @returns {boolean}
 */
export function isActionToken(token) {
  return typeof token === 'string' && TOKEN_PATTERN.test(token)
}

/**
 * Parse the JSON emitted by `assets/resolve-aumid.ps1`. Kept pure so the shape
 * check can be tested without Windows.
 * @param {unknown} stdout - Script output.
 * @returns {{ appId: string, shortcut: string, target: string } | undefined}
 */
export function parseAumidLookup(stdout) {
  let value
  try {
    value = JSON.parse(String(stdout ?? '').trim())
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object') return undefined
  if (typeof value.aumid !== 'string' || value.aumid.trim().length === 0) return undefined
  return {
    appId: value.aumid.trim(),
    shortcut: typeof value.shortcut === 'string' ? value.shortcut : '',
    target: typeof value.target === 'string' ? value.target : '',
  }
}

/**
 * Split one AppUserModelID setting into ordered, de-duplicated candidates.
 * Keeping the list in a single semicolon-separated field avoids a second schema
 * knob while still allowing a config override plus an environment override.
 * Pure so it can be tested without Windows.
 * @param {unknown} value - Raw setting (config field or environment variable).
 * @returns {string[]} Identifiers in the order they were written.
 */
export function splitAppIdCandidates(value) {
  if (typeof value !== 'string') return []
  const seen = new Set()
  const result = []
  for (const part of value.split(';')) {
    const trimmed = part.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

/**
 * Parse the JSON emitted by `assets/probe-aumid.ps1`.
 * @param {unknown} stdout - Script output.
 * @returns {{ appId: string, setting: string } | undefined}
 */
export function parseAumidProbe(stdout) {
  let value
  try {
    value = JSON.parse(String(stdout ?? '').trim())
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object') return undefined
  if (typeof value.aumid !== 'string' || value.aumid.trim().length === 0) return undefined
  return {
    appId: value.aumid.trim(),
    setting: typeof value.setting === 'string' ? value.setting : '',
  }
}

/**
 * The application icon shipped beside the executable, as a `file:///` URL the
 * toast XML can render. Undefined when the layout is not the desktop bundle.
 * @param {string} target - Shortcut target or running executable.
 * @returns {string | undefined}
 */
function appLogoUrl(target) {
  const candidates = []
  if (typeof target === 'string' && target.length > 0) {
    candidates.push(path.join(path.dirname(target), 'resources', 'icon.png'))
  }
  if (typeof process.execPath === 'string' && process.execPath.length > 0) {
    candidates.push(path.join(path.dirname(process.execPath), 'resources', 'icon.png'))
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return pathToFileURL(candidate).href
    } catch {
      // Not this layout; try the next candidate.
    }
  }
  return undefined
}

/**
 * Build the Windows Toast XML for one notification. Pure so the escaping and
 * protocol arguments can be unit tested without Windows.
 * @param {object} input - Notification input.
 * @returns {string} Toast XML.
 */
export function buildToastXml(input) {
  const actions = sanitizeActions(input.actions)
  const activationToken = typeof input.activationToken === 'string' ? input.activationToken : input.token
  // Taking focus is an explicit opt-in. Absent or invalid input must keep the
  // user's current foreground window untouched; plain reminders never use this path.
  const keepFocus = actions.length > 0 && input.focusOnClick !== true
  const duration = input.duration === 'short' ? 'short' : 'long'
  const logo = typeof input.appLogo === 'string' && input.appLogo.length > 0
    ? `<image placement="appLogoOverride" src="${escapeXml(input.appLogo)}" hint-crop="circle"/>`
    : ''
  const audio = input.soundMode === 'system'
    ? `<audio src="ms-winsoundevent:${escapeXml(normalizeWindowsSound(input.systemName))}" loop="false"/>`
    : '<audio silent="true"/>'
  const body = typeof input.body === 'string' && input.body.length > 0
    ? `<text>${escapeXml(input.body)}</text>`
    : ''
  const actionXml = actions.map((action) => (
    `<action content="${escapeXml(action.label)}" activationType="protocol" `
    + `arguments="${PROTOCOL}:?token=${encodeURIComponent(activationToken)}&amp;decision=${encodeURIComponent(action.id)}${keepFocus ? '&amp;focus=0' : ''}"/>`
  )).join('')
  // A dismissed approval body must not write a decision or activate the app.
  // Keep its activation distinct from every action id, including a plugin's
  // own "noop" action, and leave plain reminders on the ordinary open path.
  const launch = keepFocus
    ? `${PROTOCOL}:?token=${encodeURIComponent(activationToken)}&amp;noop=1`
    : 'dsh://open'
  return `<toast duration="${duration}" activationType="protocol" launch="${launch}">`
    + `<visual><binding template="ToastGeneric">${logo}<text>${escapeXml(input.title)}</text>${body}</binding></visual>`
    + `${actionXml.length === 0 ? '' : `<actions>${actionXml}</actions>`}`
    + `${audio}`
    + '</toast>'
}

/**
 * Build toast XML for a live notification. Interactive toasts bind their
 * buttons to the currently owned protocol generation. Plain reminders have no
 * action protocol, so they fall back to their own fresh activation token.
 * @param {object} input - Input for {@link buildToastXml}, without activationToken.
 * @param {{ generation: string } | undefined} protocol - Active protocol, if any.
 * @returns {string} Toast XML.
 */
export function buildNotificationToastXml(input, protocol) {
  const activationToken = protocol === undefined ? input.token : `${protocol.generation}.${input.token}`
  return buildToastXml({ ...input, activationToken })
}

/**
 * Escape one XML text or attribute value.
 * @param {unknown} value - Raw value.
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;')
}

/** @param {string | undefined} systemName @returns {string} */
export function normalizeWindowsSound(systemName) {
  return typeof systemName === 'string' && systemName.startsWith('Notification.')
    ? systemName
    : 'Notification.Default'
}

/**
 * WinRT toast transport for Windows. It replaces node-notifier's SnoreToast
 * transport, which reports Hidden without rendering on current Windows 11.
 * Actions are delivered by a `dshnotify:` protocol activation that writes a
 * decision file consumed by this process.
 */
export class WinRtNotifier {
  #appId
  #identity
  #duration
  #soundMode
  #systemName
  #logger
  #toastScript
  #resolveScript
  #probeScript
  #pluginDir
  #protocolEnabled
  #protocolSubscription
  #intentHandler = (intent) => this.#acceptIntent(intent)
  #protocolReady = Promise.resolve({ ok: false, state: 'disabled' })
  #pending = new Map()
  #counter = 0
  #protocol
  #timer
  #draining = false

  /**
   * @param {object} options - Transport wiring.
   * @param {string} [options.appId] - Optional AppUserModelID override.
   * @param {string} [options.duration] - Toast lifetime (`short` or `long`).
   * @param {string} options.soundMode - Active sound mode.
   * @param {string} options.systemName - Optional system sound name.
   * @param {string} options.pluginDir - Plugin root containing `assets/`.
   * @param {boolean} [options.enabled] - Only an enabled service may register.
   * @param {(message: string) => void} [options.logger] - Diagnostic sink.
   */
  constructor({ appId, duration, soundMode, systemName, pluginDir, enabled = false, logger }) {
    this.#appId = typeof appId === 'string' ? appId : ''
    this.#duration = duration === 'short' ? 'short' : 'long'
    this.#soundMode = soundMode
    this.#systemName = systemName
    this.#logger = logger ?? (() => {})
    this.#pluginDir = pluginDir
    this.#protocolEnabled = enabled === true
    this.#toastScript = path.join(pluginDir, 'assets', 'winrt-toast.ps1')
    this.#resolveScript = path.join(pluginDir, 'assets', 'resolve-aumid.ps1')
    this.#probeScript = path.join(pluginDir, 'assets', 'probe-aumid.ps1')
    if (this.#protocolEnabled) {
      this.#protocolSubscription = subscribeProtocol({
        root: protocolPaths().root,
        pluginDir,
        // Isolated end-to-end tests can redirect the handler to a throwaway
        // HKCU subtree; the broker still validates the exact registry path.
        testRegistryPath: process.env.DSH_NOTIFY_TEST_REGISTRY || undefined,
        onLost: () => this.#onProtocolLost(),
      })
      this.#protocolReady = this.#protocolSubscription
        .join(this.#intentHandler, () => this.#onProtocolLost())
        .catch((error) => ({ ok: false, state: 'failed', error: messageOf(error) }))
    }
  }

  /**
   * Resolve the toast identity and the protocol registration ahead of the first
   * notification. Both spawn PowerShell, so this is scheduled after startup to
   * keep the first approval toast from paying the cold-start cost.
   * @returns {Promise<void>}
   */
  async warmup() {
    try {
      await Promise.all([this.#resolveIdentity(), this.#protocolReady])
    } catch {
      // Warmup is best effort; the first real show() retries and reports.
    }
  }

  /** @param {object} config - Replacement config after a settings reload. */
  updateConfig(config) {
    this.#soundMode = config?.sound?.mode ?? this.#soundMode
    this.#systemName = config?.sound?.systemName ?? this.#systemName
    if (config?.windows?.duration === 'short' || config?.windows?.duration === 'long') {
      this.#duration = config.windows.duration
    }
    const nextAppId = config?.windows?.appId
    if (typeof nextAppId === 'string' && nextAppId !== this.#appId) {
      this.#appId = nextAppId
      this.#identity = undefined
    }
  }

  /**
   * Resolve the toast identity once. Windows attributes a toast through the
   * AUMID of a registered Start Menu shortcut, which supplies both the display
   * name and the icon; an unregistered AUMID makes the header show the raw
   * identifier, so the shortcut is preferred over the packaged appId.
   * @returns {Promise<{ appId: string, source: string, shortcut?: string, target?: string, logoUrl?: string }>}
   */
  async #resolveIdentity() {
    if (this.#identity !== undefined) return this.#identity
    // Candidates are ordered: explicit configuration first, then the
    // environment override, then whatever the Start Menu shortcut carries, and
    // finally the packaged fallback. Windows is asked which ones it accepts.
    const candidates = []
    const push = (appId, source, extra = {}) => {
      const value = String(appId ?? '').trim()
      if (value.length === 0) return
      if (candidates.some((entry) => entry.appId.toLowerCase() === value.toLowerCase())) return
      candidates.push({ appId: value, source, ...extra })
    }
    for (const value of splitAppIdCandidates(this.#appId)) push(value, 'config')
    for (const value of splitAppIdCandidates(process.env.DSH_NOTIFY_AUMIDS)) push(value, 'env')
    const shortcut = await this.#lookupShortcut()
    if (shortcut !== undefined) {
      const targetMatches = shortcut.target === undefined
        || String(shortcut.target).length === 0
        || sameAppTarget(shortcut.target, process.execPath)
      if (isPlausibleHostAumid(shortcut.appId) && targetMatches) {
        push(shortcut.appId, 'shortcut', { shortcut: shortcut.shortcut, target: shortcut.target })
      } else {
        this.#logger(`ignoring shortcut identity "${shortcut.appId}" because it does not belong to this executable`)
      }
    }
    push(LEGACY_APP_ID, 'fallback')

    const probed = await this.#probeIdentities(candidates.map((entry) => entry.appId))
    let chosen
    if (probed === 'unavailable') {
      // The probe itself failed; keep the ordered chain rather than guessing.
      chosen = { ...candidates[0], validated: false }
    } else if (probed === undefined) {
      chosen = { ...candidates[0], validated: false }
      this.#logger(`no AppUserModelID candidate is registered with Windows; using "${chosen.appId}" from ${chosen.source}`)
    } else {
      const matched = candidates.find((entry) => entry.appId.toLowerCase() === probed.appId.toLowerCase())
      chosen = { ...(matched ?? candidates[0]), validated: matched !== undefined }
    }
    this.#identity = {
      appId: chosen.appId,
      source: chosen.source,
      shortcut: chosen.shortcut,
      target: chosen.target,
      validated: chosen.validated === true,
      candidates: candidates.map((entry) => entry.appId),
      logoUrl: appLogoUrl(chosen.target ?? process.execPath),
    }
    if (!this.#identity.validated) {
      this.#logger(`Windows notification identity "${this.#identity.appId}" (source: ${this.#identity.source}) was not validated; set windows.appId if the toast header shows an identifier instead of the app name`)
    }
    return this.#identity
  }

  /**
   * Read the Start Menu shortcut that carries this app's AUMID.
   * @returns {Promise<{ appId: string, shortcut: string, target: string } | undefined>}
   */
  async #lookupShortcut() {
    try {
      const result = await runPowerShell(this.#resolveScript, [
        '-Executable', process.execPath,
        '-ProductName', APP_PRODUCT_NAME,
      ])
      if (!result.ok) {
        this.#logger(`cannot resolve the Windows notification identity: ${result.error}`)
        return undefined
      }
      return parseAumidLookup(result.stdout)
    } catch (error) {
      this.#logger(`cannot resolve the Windows notification identity: ${messageOf(error)}`)
      return undefined
    }
  }

  /**
   * Ask Windows which of these identifiers it actually accepts.
   * @param {string[]} candidates - Ordered identifiers.
   * @returns {Promise<{ appId: string, setting: string } | 'unavailable' | undefined>}
   */
  async #probeIdentities(candidates) {
    try {
      const result = await runPowerShell(this.#probeScript, ['-Candidates', candidates.join(';')])
      if (!result.ok) {
        this.#logger(`cannot validate the Windows notification identity: ${result.error}`)
        return 'unavailable'
      }
      return parseAumidProbe(result.stdout)
    } catch (error) {
      this.#logger(`cannot validate the Windows notification identity: ${messageOf(error)}`)
      return 'unavailable'
    }
  }

  /**
   * Probe the WinRT transport and the action protocol.
   * @returns {Promise<object>} Capability record.
   */
  async capabilities() {
    await this.#protocolReady
    const protocol = this.#protocolSubscription?.current() ?? { ok: false, state: 'disabled' }
    const identity = await this.#resolveIdentity()
    return {
      available: true,
      platform: 'win32',
      transport: 'winrt',
      actions: protocol.ok,
      protocol: protocol.ok ? 'registered' : (protocol.state ?? 'failed'),
      ...(protocol.ok ? { protocolGeneration: protocol.generation } : {}),
      appId: identity.appId,
      appIdSource: identity.source,
      appIdValidated: identity.validated === true,
      appIdCandidates: identity.candidates ?? [],
      appLogo: identity.logoUrl !== undefined,
      ...(protocol.ok ? {} : { error: protocol.error }),
    }
  }

  /**
   * Re-register the `dshnotify:` protocol.
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async repairProtocol() {
    if (this.#protocolSubscription === undefined) {
      return { ok: false, error: 'enable notifications before repairing the protocol' }
    }
    const result = await this.#protocolSubscription.repair()
    this.#protocolReady = Promise.resolve(result)
    if (result.ok) this.#logger('notification action protocol repaired')
    return result
  }

  /**
   * Show one Windows toast.
   * @param {object} input - Notification input.
   * @returns {Promise<{ reason: string, actionId?: string, label?: string, error?: string }>}
   */
  async show(input) {
    const identity = await this.#resolveIdentity()
    const actions = sanitizeActions(input.actions)
    let protocol
    if (actions.length > 0) {
      await this.#protocolReady
      const current = this.#protocolSubscription?.current() ?? { ok: false, state: 'disabled' }
      if (!current.ok) {
        return { reason: 'error', error: current.error ?? 'notification action protocol is not registered' }
      }
      protocol = current
    }
    const token = randomUUID()
    const tag = `dn${(++this.#counter).toString(36)}`
    const xml = buildNotificationToastXml({
      title: input.title,
      body: input.body,
      actions,
      focusOnClick: input.focusOnClick,
      token,
      duration: this.#duration,
      appLogo: identity.logoUrl,
      soundMode: input.silent === true ? 'none' : this.#soundMode,
      systemName: this.#systemName,
    }, protocol)
    const encoded = Buffer.from(xml, 'utf8').toString('base64')
    let settled = false
    let resolveOutcome
    const outcome = new Promise((resolve) => {
      resolveOutcome = resolve
    })
    const settle = (value) => {
      if (settled) return
      settled = true
      resolveOutcome(value)
    }
    /** @type {{ resolve: (value: object) => void, timer?: NodeJS.Timeout, grace?: NodeJS.Timeout, actions: object[], handle?: object } | undefined} */
    let pending
    if (actions.length > 0) {
      pending = {
        resolve: settle,
        timer: undefined,
        grace: undefined,
        actions,
        handle: undefined,
      }
      // Register before displaying. A button can be clicked while the
      // PowerShell show call is still in flight; that activation must find a
      // pending entry instead of being deleted as an unknown token.
      this.#pending.set(token, pending)
    }
    const shown = await runPowerShell(this.#toastScript, [
      '-Mode', 'show',
      '-AppId', identity.appId,
      '-EncodedXml', encoded,
      '-Tag', tag,
      '-Group', tag,
    ])
    if (!shown.ok) {
      if (pending !== undefined && this.#pending.get(token) === pending) {
        this.#pending.delete(token)
        if (this.#pending.size === 0) this.#stopDrainTimer()
      }
      settle({ reason: 'error', error: shown.error })
      return await outcome
    }
    const handle = { id: 0, group: tag, tag, token, generation: protocol?.generation }
    if (pending !== undefined) pending.handle = handle
    if (typeof input.onHandle === 'function') {
      try {
        input.onHandle(handle)
      } catch {
        // A broken handle observer must not prevent the notification.
      }
    }
    if (actions.length === 0) return { reason: 'sent' }
    // A focus/close may have won while the toast was being created. The
    // pending entry is gone at this point, so remove the toast we just made
    // and report the cancellation instead of leaving it clickable.
    if (this.#pending.get(token) !== pending) {
      await this.close(handle)
      if (!settled) settle({ reason: 'dismissed' })
      return await outcome
    }
    // The activation may have arrived before show returned. Do not start a
    // timeout for an already-settled toast.
    if (settled) return await outcome
    const timer = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? setTimeout(() => {
          const entry = this.#pending.get(token)
          if (entry === undefined) return
          // Do not settle immediately: a protocol activation may already be
          // in flight. The drain handler clears the grace timer as soon as it
          // claims the action, so a real click always wins over the timeout.
          entry.grace = setTimeout(() => {
            const current = this.#pending.get(token)
            if (current === undefined) return
            this.#pending.delete(token)
            void this.close(handle)
            settle({ reason: 'timeout' })
          }, LATE_ACTION_GRACE)
          entry.grace?.unref?.()
        }, input.timeoutMs)
      : undefined
    timer?.unref?.()
    pending.timer = timer
    return await outcome
  }

  /**
   * Remove one toast.
   * @param {{ group: string, tag?: string }} handle - Handle returned to the caller.
   * @returns {Promise<void>}
   */
  async close(handle) {
    const tag = handle?.tag ?? handle?.group
    if (typeof tag !== 'string' || tag.length === 0) return
    const pending = handle?.token === undefined ? undefined : this.#pending.get(handle.token)
    if (pending !== undefined) {
      this.#pending.delete(handle.token)
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      if (pending.grace !== undefined) clearTimeout(pending.grace)
      if (this.#pending.size === 0) this.#stopDrainTimer()
      pending.resolve({ reason: 'dismissed' })
    }
    const identity = await this.#resolveIdentity()
    await runPowerShell(this.#toastScript, [
      '-Mode', 'remove',
      '-AppId', identity.appId,
      '-Tag', tag,
      '-Group', tag,
    ])
  }

  /** Stop polling and settle pending action waiters. */
  clearAll() {
    this.#stopDrainTimer()
    for (const pending of this.#pending.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      if (pending.grace !== undefined) clearTimeout(pending.grace)
      pending.resolve({ reason: 'dismissed' })
    }
    this.#pending.clear()
  }

  /** Stop the legacy drain timer; intents are now delivered by the protocol coordinator. */
  #stopDrainTimer() {
    if (this.#timer === undefined) return
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  /**
   * Remove the `dshnotify:` protocol on uninstall or disable. Release fences
   * this generation first; the native transaction then deletes only an exact,
   * unmodified registration owned by this generation. Private inbox state is
   * removed only after that transaction succeeds.
   * @returns {Promise<{ ok: boolean, removed: boolean, reason?: string }>}
   */
  async unregisterProtocol() {
    if (this.#protocolSubscription === undefined) {
      return { ok: true, removed: false, reason: 'not-enabled' }
    }
    const result = await this.#protocolSubscription.leave(this.#intentHandler)
    this.#protocolSubscription = undefined
    return result
  }

  /** Host-side authorization: a valid action for a still-pending token. */
  #acceptIntent(intent) {
    if (!this.#protocolSubscription?.current().ok || !isUuid(intent?.token)) return false
    const pending = this.#pending.get(intent.token)
    if (pending === undefined) return false
    const action = pending.actions.find((candidate) => candidate.id === intent.action)
    if (action === undefined) return false
    this.#pending.delete(intent.token)
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    if (pending.grace !== undefined) clearTimeout(pending.grace)
    if (this.#pending.size === 0) this.#stopDrainTimer()
    pending.resolve({ reason: 'action', actionId: action.id, label: action.label })
    return true
  }

  #onProtocolLost() {
    const handles = [...this.#pending.values()].map((pending) => pending.handle).filter(Boolean)
    for (const handle of handles) void this.close(handle).catch(() => {})
    // Pending waiters must fall back to the in-app approval panel.
    for (const pending of this.#pending.values()) pending.resolve({ reason: 'dismissed' })
    this.#stopDrainTimer()
    for (const pending of this.#pending.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      if (pending.grace !== undefined) clearTimeout(pending.grace)
    }
    this.#pending.clear()
  }
}

function runPowerShell(script, args) {
  return new Promise((resolve) => {
    execFile(
      powershellPath(),
      powershellArgs(script, args),
      windowsProcessOptions({ timeout: COMMAND_TIMEOUT }),
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ ok: true, stdout: String(stdout ?? '') })
          return
        }
        resolve({
          ok: false,
          error: String(stderr ?? '').trim() || error.message,
        })
      },
    )
  })
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
