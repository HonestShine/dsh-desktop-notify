import { existsSync } from 'node:fs'
import path from 'node:path'

const SYSTEM_POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
)

/** Absolute system PowerShell; never fall back to a PATH-shadowable name. */
export function powershellPath() {
  if (process.platform === 'win32') return SYSTEM_POWERSHELL
  try { return existsSync(SYSTEM_POWERSHELL) ? SYSTEM_POWERSHELL : 'powershell.exe' } catch { return 'powershell.exe' }
}
