/**
 * Identity selection shared by the WinRT transport and its tests.
 *
 * The dangerous failure is not "no candidate"; it is picking a shortcut that
 * looks like DSH but belongs to another Electron app. A toast attributed to the
 * wrong AUMID silently inherits the wrong name and icon, so the picker is kept
 * pure and conservative.
 */

export const OWN_AUMID = 'DshNotification'
export const HOST_AUMID_HINTS = Object.freeze([
  'electron.app.DeepSeek Harness',
  'com.deepseek.dsh',
  'ai.deepseek.dsh.desktop',
])

/** Strip quoting, extended-length prefixes and duplicate separators. */
export function normalizePath(value) {
  let text = String(value ?? '').trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1)
  text = text.replace(/^\\\\\?\\/, '').replace(/^\\\\.\\/, '')
  text = text.replace(/\//g, '\\')
  text = text.replace(/\\+/g, '\\').replace(/\\$/, '')
  return text.toLowerCase()
}

/** Whether two executable paths name the same file. */
export function sameAppTarget(left, right) {
  return normalizePath(left) !== '' && normalizePath(left) === normalizePath(right)
}

/** Accept only identities that clearly belong to this application family. */
export function isPlausibleHostAumid(appId) {
  return /dsh|deepseek/i.test(String(appId ?? ''))
}

/**
 * @param {object} input
 * @param {string} [input.ownAumid]
 * @param {Array<{appId?: string, target?: string}>} [input.shortcuts]
 * @param {Array<{appId?: string, setting?: string, registered?: boolean}>} [input.probes]
 * @param {string} [input.execPath]
 * @param {string[]} [input.hints]
 * @returns {{ appId: string, source: 'own'|'shortcut'|'hint'|'none', target?: string } | null}
 */
export function pickIdentity({ ownAumid = OWN_AUMID, shortcuts = [], probes = [], execPath = '', hints = HOST_AUMID_HINTS } = {}) {
  const registered = new Map()
  for (const probe of probes) {
    const appId = String(probe?.appId ?? '').trim()
    if (appId.length === 0) continue
    const setting = String(probe?.setting ?? '')
    const registeredOk = probe?.registered !== false && setting !== 'NoIdentity' && setting !== ''
    if (registeredOk) registered.set(appId.toLowerCase(), probe)
  }

  if (registered.has(ownAumid.toLowerCase()) && isPlausibleHostAumid(ownAumid)) {
    return { appId: ownAumid, source: 'own' }
  }

  for (const shortcut of shortcuts) {
    const appId = String(shortcut?.appId ?? '').trim()
    if (appId.length === 0) continue
    if (shortcut?.target !== undefined && String(shortcut.target).length > 0 && !sameAppTarget(shortcut.target, execPath)) continue
    if (registered.has(appId.toLowerCase()) && isPlausibleHostAumid(appId)) {
      return { appId, source: 'shortcut', target: shortcut.target }
    }
  }

  for (const hint of hints) {
    if (registered.has(hint.toLowerCase())) return { appId: hint, source: 'hint' }
  }
  return null
}

/** Parse the resolve script output, tolerating PowerShell warnings before the JSON. */
export function parseResolveOutput(stdout) {
  const text = String(stdout ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}
