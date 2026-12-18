#!/usr/bin/env node
import { LifecycleController, LifecycleError, classifySnapshot, readInstalledPackage, defaultProfileRoot as profileRootFor } from '../lib/lifecycle.js'
import { MacLifecycleController } from '../lib/macos-lifecycle.js'

const VERSION = '4.0.0-rc.3'
const USAGE = `dsh-notify-lifecycle ${VERSION}

Manage desktop notification registration outside the DSH plugin package.
Windows uses the notification action protocol; macOS uses a managed per-user
LaunchAgent. No lifecycle operation runs as an npm install script.
Close the target DSH profile before install, update, uninstall or repair.

  dsh-notify-lifecycle install  --profile <name> --spec <package-dir-or-tarball>
  dsh-notify-lifecycle update   --profile <name> --spec <package-dir-or-tarball>
  dsh-notify-lifecycle uninstall --profile <name>
  dsh-notify-lifecycle repair   --profile <name>
  dsh-notify-lifecycle recover
  dsh-notify-lifecycle status   [--profile <name>]

Options:
  --expected-version <version>  Refuse a package with another installed version.
  --json                       Emit one machine-readable result.
  --help                       Show this help.

Installation and updates are delegated to the documented DSH plugin command.
Uninstall verifies removal before finishing and restores the previous working
installation before a retry, with at most three attempts in total.
`

function parse(argv) {
  const [command, ...rest] = argv
  const options = { command, json: false }
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (token === '--json') options.json = true
    else if (token === '--help' || token === '-h') options.help = true
    else if (['--profile', '--spec', '--expected-version'].includes(token)) {
      if (i + 1 >= rest.length) throw new LifecycleError('invalid-arguments', `${token} requires a value`)
      options[token.slice(2).replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase())] = rest[++i]
    } else throw new LifecycleError('invalid-arguments', `unknown argument: ${token}`)
  }
  return options
}

function print(value, json) {
  if (json) process.stdout.write(`${JSON.stringify(value)}\n`)
  else if (typeof value === 'string') process.stdout.write(`${value}\n`)
  else process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

async function main() {
  let options
  try { options = parse(process.argv.slice(2)) } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`)
    process.exitCode = 2
    return
  }
  if (options.help || options.command === undefined || options.command === 'help' || options.command === '--help' || options.command === '-h') { print(USAGE, false); return }
  const log = options.json ? () => {} : (event) => process.stderr.write(`[lifecycle] ${event.phase}${event.reason ? ` (${event.reason})` : ''}\n`)
  const controller = process.platform === 'darwin' ? new MacLifecycleController({ log }) : new LifecycleController({ log })
  try {
    let result
    if (options.command === 'status' && process.platform === 'darwin') {
      const status = await controller.status()
      if (options.profile) {
        const installed = readInstalledPackage(profileRootFor(options.profile))
        status.profile = options.profile
        status.installed = installed === undefined ? null : { version: installed.version, sha256: installed.sha256 }
      }
      result = status
    } else if (options.command === 'status') {
      const status = controller.status()
      if (options.profile) {
        const installed = readInstalledPackage(profileRootFor(options.profile))
        const snapshot = await controller.native({ action: 'snapshot' })
        status.profile = options.profile
        status.installed = installed === undefined ? null : { version: installed.version, sha256: installed.sha256 }
        status.registration = snapshot
        status.classification = classifySnapshot(snapshot, { stateRoot: controller.stateRoot, installedDir: installed?.dir })
      }
      result = status
    } else if (options.command === 'install' || options.command === 'update') {
      result = await controller.install(options.command, { profile: options.profile, spec: options.spec, expectedVersion: options.expectedVersion })
    } else if (options.command === 'uninstall') {
      result = await controller.uninstall({ profile: options.profile })
    } else if (options.command === 'repair') {
      result = await controller.repair({ profile: options.profile })
    } else if (options.command === 'recover') {
      result = await controller.recover()
    } else throw new LifecycleError('invalid-arguments', `unknown command: ${options.command}`)
    print(result, options.json)
  } catch (error) {
    const value = {
      ok: false, code: error instanceof LifecycleError ? error.code : 'unexpected-error',
      error: error.message, ...(error instanceof LifecycleError ? error.detail : {}),
    }
    if (options.json) print(value, true)
    else process.stderr.write(`${value.code}: ${value.error}\n`)
    process.exitCode = 1
  }
}

await main()
