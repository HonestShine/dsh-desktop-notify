import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/u

/**
 * Validate a macOS bundle identifier. terminal-notifier treats `-activate` as a
 * CLI argument, so reject whitespace and leading dashes before it reaches exec.
 * @param {unknown} value - Candidate bundle id.
 * @returns {string} Safe value, or an empty string.
 */
export function normalizeBundleId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return BUNDLE_ID_RE.test(trimmed) ? trimmed : ''
}

/**
 * Locate the nearest `.app` ancestor of the running executable.
 * A packaged Electron main lives at `<App>.app/Contents/MacOS/<binary>`.
 * @param {string} execPath - `process.execPath`, or any path inside the bundle.
 * @returns {string | null} Bundle root without a trailing slash.
 */
export function appBundleFromExecPath(execPath) {
  if (typeof execPath !== 'string' || execPath.trim().length === 0) return null
  let current = path.resolve(execPath)
  while (true) {
    if (current.toLowerCase().endsWith('.app')) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Read CFBundleIdentifier from an Info.plist using macOS's built-in plutil.
 * The runner is injectable so the logic remains testable on Windows.
 * @param {string} plistPath - Absolute path to Contents/Info.plist.
 * @param {(file: string, args: string[], options: object) => Promise<{ stdout: string }>} [run]
 * @returns {Promise<string>} Valid bundle id, or an empty string.
 */
export async function readBundleIdFromPlist(plistPath, run = defaultPlutil) {
  try {
    const { stdout } = await run(
      'plutil',
      ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plistPath],
      { timeout: 2000, windowsHide: true },
    )
    return normalizeBundleId(stdout)
  } catch {
    return ''
  }
}

/**
 * Resolve the bundle id used by terminal-notifier's `-activate` flag.
 * An explicit config wins; otherwise inspect the running app bundle. A missing
 * or unreadable plist is not fatal: notifications still work, they just do not
 * activate DSH on click.
 * @param {object} [input]
 * @param {string} [input.configured] - `macos.activateBundleId`.
 * @param {string} [input.execPath] - Usually `process.execPath`.
 * @param {(plistPath: string) => Promise<string>} [input.readBundleId] - Test seam.
 * @returns {Promise<{ id: string, source: 'config' | 'detected' | 'unavailable' }>}
 */
export async function resolveMacBundleId({
  configured = '',
  execPath = process.execPath,
  readBundleId = readBundleIdFromPlist,
} = {}) {
  const fromConfig = normalizeBundleId(configured)
  if (fromConfig.length > 0) return { id: fromConfig, source: 'config' }

  const bundle = appBundleFromExecPath(execPath)
  if (bundle === null) return { id: '', source: 'unavailable' }
  const id = normalizeBundleId(await readBundleId(path.join(bundle, 'Contents', 'Info.plist')))
  return id.length > 0
    ? { id, source: 'detected' }
    : { id: '', source: 'unavailable' }
}

async function defaultPlutil(file, args, options) {
  return await execFileAsync(file, args, options)
}
