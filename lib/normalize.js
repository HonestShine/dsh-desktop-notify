const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/**
 * Read a value from a Loader config snapshot or a Cosmokit volatile reference.
 * Loader-backed plugin configs expose immutable `{ get() }` references per
 * leaf; comparing those objects directly treats even `false` as a truthy value.
 * A revoked or throwing reference falls back to the caller's default.
 * @param {unknown} value - Plain value or volatile reference.
 * @returns {unknown} The unwrapped plain value.
 */
function readConfigValue(value) {
  let current = value
  for (let depth = 0; depth < 16; depth += 1) {
    if (!current || typeof current !== 'object' || !(VOLATILE_WRITE in current) || typeof current.get !== 'function') {
      return current
    }
    try {
      current = current.get()
    } catch {
      return undefined
    }
  }
  return undefined
}

function readConfigObject(value) {
  const current = readConfigValue(value)
  return current && typeof current === 'object' && !Array.isArray(current) ? current : {}
}

/**
 * Normalize a validated plugin config into the shape the runtime uses. Kept in
 * its own module so unit tests can exercise it without loading schemastery
 * (which DSH provides at runtime but the plugin does not install itself).
 * @param {object} config - Config as resolved by the Loader, including volatile references.
 * @returns {object} Defensive plain copy with clamped values.
 */
export function normalizeConfig(config) {
  const value = readConfigObject(config)
  const approval = readConfigObject(value.approval)
  const events = readConfigObject(value.events)
  const sound = readConfigObject(value.sound)
  const attention = readConfigObject(value.attention)
  const windows = readConfigObject(value.windows)
  const macos = readConfigObject(value.macos)
  const presence = readConfigObject(value.presence)
  const mode = readConfigValue(sound.mode)
  const attentionMode = readConfigValue(attention.mode)
  const duration = readConfigValue(windows.duration)
  const appId = readConfigValue(windows.appId)
  const soundFile = readConfigValue(sound.file)
  const systemName = readConfigValue(sound.systemName)
  const attentionFile = readConfigValue(attention.file)
  const customNotifierPath = readConfigValue(macos.customNotifierPath)
  const activateBundleId = readConfigValue(macos.activateBundleId)
  return {
    enabled: readConfigValue(value.enabled) !== false,
    approval: {
      enabled: readConfigValue(approval.enabled) !== false,
      // Activating DSH is an explicit opt-in; an absent, invalid or unreachable
      // reference must never take focus away from whatever the user is doing.
      focusOnClick: readConfigValue(approval.focusOnClick) === true,
      onlyWhenHidden: readConfigValue(approval.onlyWhenHidden) !== false,
      timeoutSeconds: clampNumber(readConfigValue(approval.timeoutSeconds), 5, 300, 30),
    },
    events: {
      question: readConfigValue(events.question) !== false,
      turnEnd: readConfigValue(events.turnEnd) !== false,
      errors: readConfigValue(events.errors) !== false,
      onlyWhenHidden: readConfigValue(events.onlyWhenHidden) !== false,
    },
    sound: {
      mode: ['system', 'bundled', 'custom', 'none'].includes(mode) ? mode : 'bundled',
      file: typeof soundFile === 'string' ? soundFile : '',
      systemName: typeof systemName === 'string' ? systemName : '',
    },
    attention: {
      enabled: readConfigValue(attention.enabled) !== false,
      mode: ['bundled', 'custom', 'none'].includes(attentionMode) ? attentionMode : 'bundled',
      file: typeof attentionFile === 'string' ? attentionFile : '',
    },
    windows: {
      appId: typeof appId === 'string' ? appId : '',
      duration: duration === 'short' ? 'short' : 'long',
    },
    macos: {
      customNotifierPath: typeof customNotifierPath === 'string' ? customNotifierPath : '',
      activateBundleId: typeof activateBundleId === 'string' ? activateBundleId.trim() : '',
    },
    presence: {
      staleSeconds: clampNumber(readConfigValue(presence.staleSeconds), 30, 600, 120),
      idleSeconds: clampNumber(readConfigValue(presence.idleSeconds), 0, 3600, 180),
    },
  }
}

/**
 * Clamp a numeric config value.
 * @param {unknown} value - Raw value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @param {number} fallback - Value used when the input is not a finite number.
 * @returns {number}
 */
export function clampNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}
