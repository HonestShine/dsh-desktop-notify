/**
 * Manual WinRT transport probe. Run with the plugin disabled so the probe is
 * the only enabled instance leasing the Windows action protocol.
 *
 *   node scripts/winrt-probe.mjs [seconds] [--auto]
 *
 * `--auto` simulates the button click through the stable PowerShell entry, so
 * the whole show -> leased intent -> drain path can be checked
 * without a human click.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WinRtNotifier } from '../lib/winrt.js'
import { protocolPaths } from '../lib/protocol.js'
import { powershellPath } from '../lib/winrt-paths.js'

const args = process.argv.slice(2)
const auto = args.includes('--auto')
const seconds = Number(args.find((value) => /^\d+$/u.test(value)) ?? '300')
const pluginDir = fileURLToPath(new URL('..', import.meta.url))
const notifier = new WinRtNotifier({
  appId: process.env.DSH_NOTIFY_APP_ID || 'com.deepseek.dsh',
  soundMode: 'system',
  systemName: '',
  pluginDir,
  enabled: true,
  logger: (message) => console.error(`[winrt-probe] ${message}`),
})

const capabilities = await notifier.capabilities()
console.log('capabilities', JSON.stringify(capabilities))
let handle
const keepAlive = setInterval(() => {}, 1000)
const shown = notifier.show({
  title: 'DeepSeek Harness WinRT 探针',
  body: auto ? '自动点击“允许一次”验证按钮回传…' : '点击“允许一次”验证通知按钮回传；最长等待 5 分钟。',
  actions: [
    { id: 'reject', label: '拒绝' },
    { id: 'allow-once', label: '允许一次' },
  ],
  timeoutMs: Math.max(5, Math.min(seconds, 300)) * 1000,
  onHandle: (value) => {
    handle = value
  },
})

if (auto) {
  await new Promise((resolve) => setTimeout(resolve, 1200))
  if (handle === undefined) {
    console.error('[winrt-probe] no handle was returned; cannot simulate the click')
  } else {
    const generation = handle.generation ?? capabilities.protocolGeneration
    const uri = `dshnotify:?token=${generation}.${handle.token}&decision=allow-once`
    const child = spawn(powershellPath(), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', protocolPaths().entry, uri,
    ], {
      stdio: 'ignore',
      windowsHide: true,
    })
    await new Promise((resolve, reject) => {
      child.once('exit', resolve)
      child.once('error', reject)
    })
    console.log('auto-click', JSON.stringify({ uri: 'dshnotify:?token=<generation>.<token>&decision=allow-once' }))
  }
}

const outcome = await shown
clearInterval(keepAlive)
console.log('outcome', JSON.stringify(outcome))
notifier.clearAll()
const released = await notifier.unregisterProtocol()
if (released.removed !== true && capabilities.protocol === 'registered') {
  console.error('[winrt-probe] protocol unregistration did not remove the registration', JSON.stringify(released))
}
process.exitCode = outcome.reason === 'action' ? 0 : 1
