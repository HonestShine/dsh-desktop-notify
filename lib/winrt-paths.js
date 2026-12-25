import { existsSync } from 'node:fs'
import path from 'node:path'

const SYSTEM_POWERSHELL = path.win32.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
)
const SYSTEM_ROOT = process.env.SystemRoot ?? 'C:\\Windows'

/** Absolute system PowerShell; never fall back to a PATH-shadowable name. */
export function powershellPath() {
  if (process.platform === 'win32') return SYSTEM_POWERSHELL
  try { return existsSync(SYSTEM_POWERSHELL) ? SYSTEM_POWERSHELL : 'powershell.exe' } catch { return 'powershell.exe' }
}

/** GUI-subsystem Windows Script Host; lets the registered protocol start without a console. */
export function wscriptPath() {
  return path.win32.join(SYSTEM_ROOT, 'System32', 'wscript.exe')
}

/** GUI-subsystem Windows shell launcher for allowlisted application URIs. */
export function rundll32Path() {
  return path.win32.join(SYSTEM_ROOT, 'System32', 'rundll32.exe')
}
