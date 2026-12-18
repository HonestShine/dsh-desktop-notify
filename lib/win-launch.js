import { spawn } from 'node:child_process'
import { powershellPath, rundll32Path } from './winrt-paths.js'

/** Arguments shared by every PowerShell process started on a user's behalf. */
const POWERSHELL_FLAGS = Object.freeze([
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
])

/** Only fixed, application-owned URIs may be handed to the Windows shell. */
const WINDOWS_URIS = new Set(['dsh://open', 'ms-settings:notifications'])

/** Build PowerShell arguments without allowing callers to replace hiding flags. */
export function powershellArgs(script, args = [], { command = false } = {}) {
  if (typeof script !== 'string' || script.length === 0) throw new TypeError('PowerShell script is required')
  return [...POWERSHELL_FLAGS, command ? '-Command' : '-File', script, ...args.map(String)]
}

/** Process options that keep child processes detached from any console window. */
export function windowsProcessOptions(extra = {}) {
  return { ...extra, windowsHide: true, shell: false }
}

/** One fixed PowerShell invocation shared by protocol, toast and sound code. */
export function powershellInvocation(script, args = [], { command = false, powershell } = {}) {
  return {
    command: powershell ?? powershellPath(),
    args: powershellArgs(script, args, { command }),
  }
}

/** Shell-open a fixed URI through a GUI-subsystem binary, never cmd.exe. */
export function buildWindowsUriInvocation(uri) {
  if (!WINDOWS_URIS.has(uri)) throw new TypeError('unsupported Windows URI')
  return {
    command: rundll32Path(),
    args: ['url.dll,FileProtocolHandler', uri],
  }
}

/** Best-effort GUI URI launch. Failure to open is not a notification failure. */
export function openWindowsUri(uri) {
  let invocation
  try { invocation = buildWindowsUriInvocation(uri) } catch { return false }
  try {
    const child = spawn(invocation.command, invocation.args, windowsProcessOptions({ stdio: 'ignore' }))
    child.on('error', () => {})
    child.unref()
    return true
  } catch { return false }
}
