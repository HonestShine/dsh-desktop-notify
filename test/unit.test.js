import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Readable } from 'node:stream'

import { normalizeConfig } from '../lib/normalize.js'
import { installRoutes, requestRejection } from '../lib/routes.js'
import { DedupeWindow, questionDedupeKey, recentlyErrored } from '../lib/dedupe.js'
import { Diagnostics } from '../lib/diagnostics.js'
import { evaluateHealth } from '../lib/health.js'
import { isPlausibleHostAumid, pickIdentity, sameAppTarget } from '../lib/identity.js'
import { appBundleFromExecPath, normalizeBundleId, resolveMacBundleId } from '../lib/macos.js'
import { Presence } from '../lib/presence.js'
import { isRootSession } from '../lib/session.js'
import {
  buildWindowsUriInvocation,
  powershellArgs,
  powershellInvocation,
  windowsProcessOptions,
} from '../lib/win-launch.js'
import { chooseGeneration, OWNER_SCHEMA, parseIntent, ProtocolCoordinator, validHeartbeat, validOwnerTicket } from '../lib/protocol.js'
import {
  formatApproval,
  formatDuration,
  formatPtcQuestion,
  formatTurnEnd,
  labelsFor,
  localizedReason,
  parseToolArguments,
  resolveLocale,
  truncate,
} from '../lib/messages.js'
import { plainSummary } from '../lib/summary.js'
import { TurnCache } from '../lib/turns.js'
import {
  buildMacOptions,
  buildWindowsOptions,
  mapOutcome,
  Notifier,
  sanitizeActions,
} from '../lib/notifier.js'
import {
  buildPlayerCandidates,
  SoundPlayer,
  toastSoundOptions,
  validateSoundFile,
} from '../lib/sound.js'
import {
  buildNotificationToastXml,
  buildToastXml,
  escapeXml,
  isActionToken,
  normalizeWindowsSound,
  parseAumidLookup,
  parseAumidProbe,
  powershellPath,
  splitAppIdCandidates,
} from '../lib/winrt.js'

const ASSET = fileURLToPath(new URL('../assets/notify.wav', import.meta.url))
const ALERT_ASSET = fileURLToPath(new URL('../assets/alert.wav', import.meta.url))
const PS1 = fileURLToPath(new URL('../assets/play-wav.ps1', import.meta.url))
const ACTIVATE_VBS = fileURLToPath(new URL('../assets/activate.vbs', import.meta.url))

test('sanitizeActions strips platform separators and leading flags', () => {
  const actions = sanitizeActions([
    { id: 'a', label: '拒绝' },
    { id: 'b', label: '允许一次' },
    { id: 'c', label: '-delete, now; please' },
    { id: 'd', label: '拒绝' },
    { id: 'e', label: '' },
  ])
  assert.deepEqual(actions.map((entry) => entry.id), ['a', 'b', 'c'])
  assert.equal(actions[2].label, 'delete now please')
  assert.equal(actions.some((entry) => /[,;]/u.test(entry.label)), false)
})

test('sanitizeActions deduplicates labels case-insensitively', () => {
  const actions = sanitizeActions([
    { id: 'a', label: 'Allow' },
    { id: 'b', label: 'allow' },
    { id: 'c', label: 'Ignore' },
  ])
  assert.equal(actions.length, 3)
  assert.notEqual(actions[0].label.toLowerCase(), actions[1].label.toLowerCase())
})

test('sanitizeActions keeps protocol-safe action ids', () => {
  const actions = sanitizeActions([{ id: 'allow once&x=1', label: 'Allow' }])
  assert.equal(actions[0].id, 'allow-once-x-1')
})

test('sanitizeActions de-duplicates action ids case-insensitively', () => {
  const actions = sanitizeActions([
    { id: 'allow', label: 'Allow' },
    { id: 'ALLOW', label: 'Allow another' },
  ])
  assert.deepEqual(actions.map((entry) => entry.id), ['allow', 'ALLOW2'])
})

test('buildToastXml escapes text and wires protocol actions', () => {
  const xml = buildToastXml({
    title: 'A & B',
    body: 'x < y > z',
    actions: [{ id: 'reject', label: '拒绝' }, { id: 'allow-once', label: '允许一次' }],
    token: 'token-1',
    soundMode: 'system',
    systemName: 'Notification.Mail',
  })
  assert.match(xml, /A &amp; B/u)
  assert.match(xml, /x &lt; y &gt; z/u)
  assert.match(xml, /activationType="protocol"/u)
  assert.match(xml, /ms-winsoundevent:Notification\.Mail/u)
  assert.match(xml, /token=token-1/u)
  assert.match(xml, /decision=allow-once/u)
  assert.match(xml, /&amp;decision=/u)
  assert.match(xml, /launch="dshnotify:\?token=token-1&amp;noop=1"/u)
  assert.equal((xml.match(/focus=0/gu) ?? []).length, 2)

  const silent = buildToastXml({
    title: 'Quiet',
    body: '',
    actions: [],
    token: 'token-2',
    soundMode: 'bundled',
  })
  assert.match(silent, /<audio silent="true"\/>/u)
  assert.doesNotMatch(silent, /<actions>/u)
  assert.equal(escapeXml('&<>"\''), '&amp;&lt;&gt;&quot;&apos;')
  assert.equal(normalizeWindowsSound('Notification.Ping'), 'Notification.Ping')
  assert.equal(normalizeWindowsSound('Bottle'), 'Notification.Default')
})

test('buildToastXml applies the configured duration', () => {
  const defaults = buildToastXml({ title: 'T', body: '', actions: [], token: 't', soundMode: 'none' })
  assert.match(defaults, /^<toast duration="long"/u)
  const short = buildToastXml({
    title: 'T',
    body: '',
    actions: [],
    token: 't',
    duration: 'short',
    soundMode: 'none',
  })
  assert.match(short, /^<toast duration="short"/u)
})

test('plain reminder toasts do not require an interactive action protocol', () => {
  const token = '7c02a4c5-3c17-43d8-82a5-3b18e6d7f9a2'
  const xml = buildNotificationToastXml({
    title: 'Task finished',
    body: 'The background task completed.',
    actions: [],
    token,
    soundMode: 'bundled',
  }, undefined)
  assert.match(xml, /<text>Task finished<\/text>/u)
  assert.match(xml, /<audio silent="true"\/>/u)
  assert.doesNotMatch(xml, /<actions>/u)
  assert.doesNotMatch(xml, /undefined/u)

  const interactive = buildNotificationToastXml({
    title: 'Approval needed',
    body: 'Allow this tool?',
    actions: [{ id: 'allow-once', label: 'Allow once' }],
    token,
    soundMode: 'bundled',
  }, { generation: '8ad5d8f0-56e8-4e7c-918e-76e5a5f3e8db' })
  assert.match(interactive, /token=8ad5d8f0-56e8-4e7c-918e-76e5a5f3e8db\.7c02a4c5-3c17-43d8-82a5-3b18e6d7f9a2&amp;decision=allow-once/u)

  const suppressedReminder = buildNotificationToastXml({
    title: 'Still a reminder', body: 'No actions.', actions: [], token, focusOnClick: false, soundMode: 'bundled',
  }, undefined)
  assert.match(suppressedReminder, /launch="dsh:\/\/open"/u)
  assert.doesNotMatch(suppressedReminder, /noop=1|focus=0|undefined/u)
})

test('approval clicks return without focus by default and only explicit opt-in activates DSH', () => {
  const generation = '8ad5d8f0-56e8-4e7c-918e-76e5a5f3e8db'
  const token = '7c02a4c5-3c17-43d8-82a5-3b18e6d7f9a2'
  const input = {
    title: 'Approval needed',
    body: 'Allow this tool?',
    actions: [{ id: 'reject', label: 'Reject' }, { id: 'allow-once', label: 'Allow once' }],
    token,
    soundMode: 'bundled',
  }
  const explicitActivation = buildNotificationToastXml({ ...input, focusOnClick: true }, { generation })
  assert.match(explicitActivation, /launch="dsh:\/\/open"/u)
  assert.match(explicitActivation, new RegExp(`token=${generation}\\.${token}&amp;decision=reject"`, 'u'))
  assert.match(explicitActivation, new RegExp(`token=${generation}\\.${token}&amp;decision=allow-once"`, 'u'))
  assert.doesNotMatch(explicitActivation, /focus=0|noop=1|undefined/u)

  for (const focusOnClick of [undefined, false, 'true', 1]) {
    const noFocus = buildNotificationToastXml({
      ...input,
      ...(focusOnClick === undefined ? {} : { focusOnClick }),
    }, { generation })
    assert.match(noFocus, new RegExp(`arguments="dshnotify:\\?token=${generation}\\.${token}&amp;decision=reject&amp;focus=0"`, 'u'))
    assert.match(noFocus, new RegExp(`arguments="dshnotify:\\?token=${generation}\\.${token}&amp;decision=allow-once&amp;focus=0"`, 'u'))
    assert.match(noFocus, new RegExp(`launch="dshnotify:\\?token=${generation}\\.${token}&amp;noop=1"`, 'u'))
    assert.doesNotMatch(noFocus, /dsh:\/\/open|undefined/u)
    assert.equal((noFocus.match(/noop=1/gu) ?? []).length, 1)
    assert.equal((noFocus.match(/focus=0/gu) ?? []).length, 2)
  }

  // "noop" remains a legal plugin action id; it is not the body-click marker.
  const pluginNoopInput = {
    ...input, token: '22222222-2222-4222-8222-222222222222',
    actions: [{ id: 'noop', label: 'Keep working' }],
  }
  const pluginNoop = buildNotificationToastXml(pluginNoopInput, { generation })
  assert.match(pluginNoop, /launch="dshnotify:\?token=8ad5d8f0-56e8-4e7c-918e-76e5a5f3e8db\.22222222-2222-4222-8222-222222222222&amp;noop=1"/u)
  assert.match(pluginNoop, /&amp;decision=noop&amp;focus=0"/u)
  const pluginNoopActivating = buildNotificationToastXml({ ...pluginNoopInput, focusOnClick: true }, { generation })
  assert.match(pluginNoopActivating, /launch="dsh:\/\/open"/u)
  assert.match(pluginNoopActivating, /&amp;decision=noop"/u)
  assert.doesNotMatch(pluginNoopActivating, /&amp;noop=1|focus=0/u)
})

test('buildToastXml carries the app logo override when one is resolved', () => {
  const xml = buildToastXml({
    title: 'T',
    body: '',
    actions: [],
    token: 't',
    appLogo: 'file:///C:/Program%20Files/App/resources/icon.png',
    soundMode: 'none',
  })
  assert.ok(xml.includes('placement="appLogoOverride"'))
  assert.ok(xml.includes('src="file:///C:/Program%20Files/App/resources/icon.png"'))
  assert.ok(xml.includes('hint-crop="circle"'))
  const plain = buildToastXml({ title: 'T', body: '', actions: [], token: 't', soundMode: 'none' })
  assert.equal(plain.includes('appLogoOverride'), false)
})

test('parseAumidLookup reads the shortcut lookup result', () => {
  const parsed = parseAumidLookup('{"aumid":"electron.app.DeepSeek Harness","shortcut":"C:\\\\x.lnk","target":"C:\\\\app.exe"}')
  assert.deepEqual(parsed, {
    appId: 'electron.app.DeepSeek Harness',
    shortcut: 'C:\\x.lnk',
    target: 'C:\\app.exe',
  })
  assert.equal(parseAumidLookup('{}'), undefined)
  assert.equal(parseAumidLookup('not json'), undefined)
  assert.equal(parseAumidLookup('{"aumid":"   "}'), undefined)
})

test('isActionToken accepts only the UUID tokens this transport mints', () => {
  assert.equal(isActionToken('2f9d4a10-6c3b-4f8e-9a7d-1b2c3d4e5f60'), true)
  assert.equal(isActionToken('2F9D4A10-6C3B-4F8E-9A7D-1B2C3D4E5F60'), true)
  assert.equal(isActionToken('..\\..\\evil'), false)
  assert.equal(isActionToken('2f9d4a10-6c3b-4f8e-9a7d-1b2c3d4e5f60/../x'), false)
  assert.equal(isActionToken('2f9d4a10-6c3b-4f8e-9a7d-1b2c3d4e5f6'), false)
  assert.equal(isActionToken(''), false)
  assert.equal(isActionToken(undefined), false)
})

test('retired package activators refuse to write caller-controlled scripts or inboxes', () => {
  for (const name of ['activate.vbs', 'register-protocol.ps1', 'unregister-protocol.ps1']) {
    const source = readFileSync(fileURLToPath(new URL(`../assets/${name}`, import.meta.url)), 'utf8')
    assert.doesNotMatch(source, /CreateObject|New-Object|Set-Content|Add-Content|SetValue|CreateSubKey|FromBase64String/iu)
    assert.match(source, /Retired|retired|disabled/u)
  }
})

test('native protocol activation accepts only canonical leasing URIs', () => {
  const source = readFileSync(fileURLToPath(new URL('../assets/protocol-entry.ps1', import.meta.url)), 'utf8')
  assert.match(source, /\^dshnotify:\\\?token=/u)
  assert.match(source, /CreateNew/u)
  assert.match(source, /IndexOfAny\(\[char\[\]\]/u)
  assert.match(source, /ReparsePoint/u)
  assert.match(source, /dsh-desktop-notify\.owner\.v1/u)
  assert.match(source, /owner\.json/u)
  assert.doesNotMatch(source, /Get-ChildItem -LiteralPath \$leases/u)
  assert.match(source, /Start-Process -FilePath 'dsh:\/\/open'/u)
  assert.match(source, /\$match\.Groups\[2\]\.Success/u)
  assert.match(source, /EndsWith\('&focus=0'/u)
  assert.match(source, /if \(-not \$suppressFocus\)/u)
  assert.doesNotMatch(source, /Invoke-Expression|iex |FromBase64String/u)
  const launcher = readFileSync(fileURLToPath(new URL('../assets/protocol-launcher.vbs', import.meta.url)), 'utf8')
  assert.ok(launcher.includes('(&decision=[A-Za-z0-9_-]{1,64}(&focus=0)?|&noop=1)$'))
})

test('client exposes the approval focus switch for Windows only', () => {
  const source = readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
  assert.match(source, /focusOnClick: '点击审批通知时激活 DSH'/u)
  assert.match(source, /focusOnClick: 'Focus DSH when clicking an approval notification'/u)
  assert.match(source, /status\?\.platform === 'win32' \? \[row\(t\('focusOnClick'\)/u)
  assert.match(source, /checked: approval\.focusOnClick === true/u)
  assert.match(source, /write\(\['approval', 'focusOnClick'\], next\)/u)
})

test('native broker removes only exact owned registry topology and generation', () => {
  const source = readFileSync(fileURLToPath(new URL('../assets/protocol-broker.ps1', import.meta.url)), 'utf8')
  assert.match(source, /Same-Set \(Value-Names \$root\)/u)
  assert.match(source, /Same-Set \(Subkey-Names \$root\)/u)
  assert.match(source, /\$view\.generation -ine \$Generation/u)
  assert.match(source, /\$view\.command -ine \$desiredCommand -and \$view\.command -ine \$previousCommand/u)
  assert.match(source, /function Test-LegacyCommand/u)
  assert.match(source, /-not \(Test-LegacyCommand \$installed\)/u)
  assert.match(source, /DeleteValue\('Owner', \$false\)/u)
  assert.match(source, /OpenSubKey\(\$RegistryPath, \$true\)/u)
  assert.doesNotMatch(source, /DeleteSubKeyTree\(\$RegistryPath, \$false\)[\s\S]{0,80}DSHNotifyOwnership/u)
})

test('protocol heartbeats select one bounded deterministic generation', () => {
  const a = '11111111-1111-4111-8111-111111111111'
  const b = '22222222-2222-4222-8222-222222222222'
  const now = 10000
  const beat = (generation, expiresAt, pid = 42) => ({ version: 1, generation, pid, expiresAt })
  assert.equal(validHeartbeat(beat(a, now + 1), a, now), true)
  assert.equal(validHeartbeat(beat(a, now), a, now), false)
  assert.equal(validHeartbeat(beat(a, now + 86400001), a, now), false)
  assert.equal(validHeartbeat({ ...beat(a, now + 1), pid: 0 }, a, now), false)
  assert.equal(validHeartbeat({ ...beat(a, now + 1), generation: b }, a, now), false)
  assert.equal(validHeartbeat({ ...beat(a, now + 1), claimedAt: now + 60001 }, a, now), false)
  assert.equal(chooseGeneration([{ generation: b, value: { ...beat(b, now + 1), claimedAt: now - 10 } }, { generation: a, value: { ...beat(a, now + 1), claimedAt: now - 5 } }], now), b)
  assert.equal(chooseGeneration([{ generation: b, value: { ...beat(b, now + 1), claimedAt: now - 5 } }, { generation: a, value: { ...beat(a, now + 1), claimedAt: now - 5 } }], now), a)
  assert.equal(chooseGeneration([{ generation: a, value: { ...beat(a, now + 1), expiresAt: now - 1 } }], now), undefined)
  assert.equal(validOwnerTicket({ schema: OWNER_SCHEMA, generation: a, pid: 42 }, a, 42), true)
  assert.equal(validOwnerTicket({ schema: OWNER_SCHEMA, generation: a, pid: 43 }, a, 42), false)
  assert.equal(validOwnerTicket({ schema: 'other', generation: a, pid: 42 }, a, 42), false)
})

test('protocol intent parser rejects extra keys and hostile shapes', () => {
  const generation = '11111111-1111-4111-8111-111111111111'
  const token = '22222222-2222-4222-8222-222222222222'
  const intent = { version: 1, generation, token, action: 'allow-once' }
  assert.deepEqual(parseIntent(JSON.stringify(intent)), intent)
  for (const value of [
    'null', '[]', JSON.stringify({ ...intent, extra: true }), JSON.stringify({ ...intent, action: '../x' }),
    JSON.stringify({ ...intent, generation: '../x' }), JSON.stringify({ ...intent, token: 1 }),
    JSON.stringify({ ...intent, version: '1' }), 'x'.repeat(2049),
  ]) assert.equal(parseIntent(value), undefined)
})

function confirmFakeOwner(root, args) {
  const generation = args[args.indexOf('-Generation') + 1]
  writeFileSync(path.join(root, 'owner.json'), JSON.stringify({ schema: OWNER_SCHEMA, generation, pid: process.pid }))
}

test('protocol coordinator registers with runtime owner and fences a transferred native record', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const calls = []
  const lost = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 50, poll: 50, ttl: 1000,
    onLost: (reason) => lost.push(reason),
    nativeBroker: async ({ action, args }) => {
      calls.push(action)
      if (action === 'register') confirmFakeOwner(root, args)
      return { ok: true, state: 'owned' }
    },
  })
  const result = await coordinator.acquire()
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['cleanup', 'register'])
  assert.equal(existsSync(coordinator.heartbeat), true)
  assert.equal(existsSync(coordinator.ownerFile), true)

  const contender = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), ttl: 1000,
    nativeBroker: async ({ action, args }) => {
      calls.push(`contender:${action}`)
      if (action === 'register') confirmFakeOwner(root, args)
      return { ok: true, state: 'owned' }
    },
  })
  // A contender with a lower valid generation cannot take over a live owner.
  writeFileSync(path.join(root, 'generations', '00000000-0000-4000-8000-000000000001.json'),
    JSON.stringify({ version: 1, generation: '00000000-0000-4000-8000-000000000001', pid: 1, expiresAt: Date.now() + 1000 }))
  await coordinator.tick()
  assert.equal(coordinator.status().state, 'active')
  assert.equal(lost.length, 0)
  const other = '00000000-0000-4000-8000-000000000001'
  writeFileSync(coordinator.ownerFile, JSON.stringify({ schema: OWNER_SCHEMA, generation: other, pid: process.pid }))
  await coordinator.tick()
  assert.equal(coordinator.status().state, 'revoked')
  assert.equal(lost.length, 1)
  assert.equal(contender.status().ok, false)

  const released = await coordinator.release()
  assert.equal(released.ok, true)
  assert.equal(released.removed, false)
  assert.equal(existsSync(coordinator.heartbeat), false)
  assert.deepEqual(calls, ['cleanup', 'register'])
})

test('protocol coordinator unregisters on lifecycle teardown and ignores replayed intents', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const calls = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 1000, poll: 1000, ttl: 5000,
    nativeBroker: async ({ action, args }) => {
      calls.push([action, args])
      if (action === 'register') confirmFakeOwner(root, args)
      return { ok: true, state: 'owned', removed: true }
    },
  })
  assert.equal((await coordinator.acquire()).ok, true)
  const seen = []
  coordinator.onIntent = (intent) => seen.push(intent)
  const intent = { version: 1, generation: coordinator.generation,
    token: '22222222-2222-4222-8222-222222222222', action: 'reject' }
  const intentFile = path.join(coordinator.paths.inbox, `${coordinator.generation}-reject-${'a'.repeat(32)}.json`)
  writeFileSync(intentFile, JSON.stringify(intent))
  coordinator.drain()
  assert.equal(seen.length, 1)
  coordinator.drain()
  assert.equal(seen.length, 1)
  const released = await coordinator.release()
  assert.equal(released.ok, true)
  assert.equal(released.removed, true)
  assert.deepEqual(calls.map(([action]) => action), ['cleanup', 'register', 'unregister'])
  assert.equal(existsSync(coordinator.heartbeat), false)
  assert.equal(existsSync(intentFile), false)
  await coordinator.release()
  assert.deepEqual(calls.map(([action]) => action), ['cleanup', 'register', 'unregister'])
})

test('mapOutcome resolves Windows button labels', () => {
  const actions = [{ id: 'reject', label: '拒绝' }, { id: 'allow-once', label: '允许一次' }]
  assert.deepEqual(mapOutcome(actions, '允许一次', { activationType: '允许一次' }), {
    reason: 'action',
    actionId: 'allow-once',
    label: '允许一次',
  })
  assert.equal(mapOutcome(actions, undefined, { activationType: '拒绝' }).actionId, 'reject')
})

test('mapOutcome resolves macOS action metadata', () => {
  const actions = [{ id: 'reject', label: 'Reject' }, { id: 'allow-once', label: 'Allow once' }]
  assert.equal(
    mapOutcome(actions, 'actionclicked', { activationType: 'actionClicked', activationValue: 'Allow once' }).actionId,
    'allow-once',
  )
  assert.equal(mapOutcome(actions, undefined, { activationType: 'contentsClicked' }).reason, 'click')
  assert.equal(mapOutcome(actions, undefined, { activationType: 'timeout' }).reason, 'timeout')
  assert.equal(mapOutcome(actions, undefined, { activationType: 'closed' }).reason, 'dismissed')
})

test('Notifier refuses platforms other than macOS', async () => {
  const notifier = new Notifier({
    platform: 'freebsd',
    config: normalizeConfig({}),
    logger: () => {},
  })
  const capabilities = await notifier.capabilities()
  assert.equal(capabilities.available, false)
  assert.match(capabilities.error, /Windows and macOS/u)
  const outcome = await notifier.show({ title: 'x', body: 'y' })
  assert.equal(outcome.reason, 'error')
})

test('mapOutcome resolves label activation values', () => {
  const actions = [{ id: 'reject', label: '拒绝' }, { id: 'allow-once', label: '允许一次' }]
  assert.equal(mapOutcome(actions, '允许一次', { activationValue: '允许一次' }).actionId, 'allow-once')
  assert.equal(mapOutcome(actions, '拒绝', { activationType: 'click' }).actionId, 'reject')
  assert.equal(mapOutcome(actions, undefined, undefined).reason, 'sent')
})

test('protocol coordinator retries a transient Windows heartbeat sharing conflict while still owner', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let failNext = false
  const lost = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), ttl: 5000, renew: 60_000, poll: 60_000,
    onLost: (reason) => lost.push(reason),
    nativeBroker: async ({ action, args }) => {
      if (action === 'register') confirmFakeOwner(root, args)
      return { ok: true, state: 'owned', removed: true }
    },
    heartbeatWriter: (file, value) => {
      if (failNext) {
        failNext = false
        throw Object.assign(new Error('EPERM: rename could not replace a heartbeat being read'), { code: 'EPERM' })
      }
      writeFileSync(file, JSON.stringify(value))
    },
  })
  assert.equal((await coordinator.acquire()).ok, true)
  assert.equal(existsSync(coordinator.heartbeat), true)

  failNext = true
  await coordinator.tick()
  assert.equal(coordinator.status().state, 'active')
  assert.equal(existsSync(coordinator.heartbeat), true)
  assert.equal(lost.length, 0)
  await coordinator.tick()
  assert.equal(coordinator.status().state, 'active')

  const released = await coordinator.release()
  assert.equal(released.ok, true)
  assert.equal(released.removed, true)
  assert.equal(existsSync(coordinator.heartbeat), false)
})

test('protocol coordinator renews its expired heartbeat when no native ownership transfer occurred', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const calls = []
  const lost = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), ttl: 80, renew: 60_000, poll: 60_000,
    onLost: (reason) => lost.push(reason),
    nativeBroker: async ({ action, args }) => {
      calls.push(action)
      if (action === 'register') confirmFakeOwner(root, args)
      return { ok: true, state: 'owned' }
    },
  })
  assert.equal((await coordinator.acquire()).ok, true)
  await new Promise((resolve) => setTimeout(resolve, 130))
  await coordinator.tick()
  assert.equal(coordinator.status().state, 'active')
  assert.equal(lost.length, 0)
  assert.equal(validHeartbeat(JSON.parse(readFileSync(coordinator.heartbeat, 'utf8')), coordinator.generation, Date.now()), true)
  assert.deepEqual(calls, ['cleanup', 'register'])
  await coordinator.release()
})

test('platform option builders carry actions, sound, and identity', () => {
  const base = {
    title: 'Title',
    body: 'Body',
    actions: [{ id: 'a', label: 'Reject' }, { id: 'b', label: 'Allow once' }],
    id: 7,
    group: 'group-7',
    appId: 'com.deepseek.dsh',
    duration: 'long',
    soundMode: 'bundled',
    systemName: '',
    timeoutSeconds: 30,
  }
  const windows = buildWindowsOptions(base)
  assert.equal(windows.appID, 'com.deepseek.dsh')
  assert.deepEqual(windows.actions, ['Reject', 'Allow once'])
  assert.equal(windows.silent, true)
  assert.equal(windows.message, 'Body')

  const mac = buildMacOptions(base)
  assert.equal(mac.sound, false)
  assert.equal(mac.timeout, 30)
  assert.deepEqual(mac.actions, ['Reject', 'Allow once'])
  assert.equal(mac.activate, undefined)

  const activated = buildMacOptions({ ...base, activate: 'com.deepseek.dsh' })
  assert.equal(activated.activate, 'com.deepseek.dsh')

  const windowsSystem = buildWindowsOptions({ ...base, soundMode: 'system' })
  assert.equal(windowsSystem.sound, 'Notification.Default')
  assert.equal(windowsSystem.silent, undefined)
})

test('macOS helpers normalize bundle ids and locate the app bundle', async () => {
  const app = path.resolve('virtual', 'DeepSeek Harness.app')
  assert.equal(appBundleFromExecPath(path.join(app, 'Contents', 'MacOS', 'DeepSeek Harness')), app)
  assert.equal(appBundleFromExecPath(path.join('virtual', 'DeepSeek Harness', 'DeepSeek Harness.exe')), null)
  assert.equal(normalizeBundleId('  com.deepseek.dsh  '), 'com.deepseek.dsh')
  assert.equal(normalizeBundleId('bad id'), '')

  const configured = await resolveMacBundleId({
    configured: ' com.deepseek.dsh ',
    execPath: app,
    readBundleId: async () => 'detected.id',
  })
  assert.deepEqual(configured, { id: 'com.deepseek.dsh', source: 'config' })

  const detected = await resolveMacBundleId({
    configured: '',
    execPath: path.join(app, 'Contents', 'MacOS', 'DeepSeek Harness'),
    readBundleId: async (plistPath) => {
      assert.match(plistPath, /Info\.plist$/u)
      return 'com.deepseek.dsh'
    },
  })
  assert.deepEqual(detected, { id: 'com.deepseek.dsh', source: 'detected' })

  const unavailable = await resolveMacBundleId({
    configured: '',
    execPath: path.join('virtual', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    readBundleId: async () => 'com.deepseek.dsh',
  })
  assert.deepEqual(unavailable, { id: '', source: 'unavailable' })
})

test('toastSoundOptions honors platform sound rules', () => {
  assert.deepEqual(toastSoundOptions('win32', 'system', 'Notification.Mail'), { sound: 'Notification.Mail' })
  assert.deepEqual(toastSoundOptions('win32', 'system', 'Bottle'), { sound: 'Notification.Default' })
  assert.deepEqual(toastSoundOptions('win32', 'custom', ''), { silent: true })
  assert.deepEqual(toastSoundOptions('darwin', 'system', 'Ping'), { sound: 'Ping' })
  assert.deepEqual(toastSoundOptions('darwin', 'system', 'Unknown'), { sound: true })
  assert.deepEqual(toastSoundOptions('darwin', 'bundled', ''), { sound: false })
})

test('validateSoundFile accepts the bundled wav and rejects missing paths', () => {
  const ok = validateSoundFile('win32', ASSET)
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(path.extname(ok.path), '.wav')

  assert.equal(validateSoundFile('win32', 'relative/file.wav').ok, false)
  assert.equal(validateSoundFile('win32', ASSET.replace(/\.wav$/u, '.mp3')).ok, false)
  assert.equal(validateSoundFile('darwin', ASSET).ok, true)
})

test('both bundled cues are valid RIFF/WAVE files', () => {
  for (const file of [ASSET, ALERT_ASSET]) {
    const head = readFileSync(file)
    assert.equal(head.toString('ascii', 0, 4), 'RIFF')
    assert.equal(head.toString('ascii', 8, 12), 'WAVE')
    assert.ok(head.length > 1000)
  }
})

test('buildPlayerCandidates supports only Windows and macOS', () => {
  const windows = buildPlayerCandidates('win32', ASSET, PS1, 'powershell.exe')
  assert.equal(windows[0].command, 'powershell.exe')
  assert.ok(windows[0].args.includes(PS1))

  assert.equal(buildPlayerCandidates('darwin', ASSET, PS1)[0].command, 'afplay')
  assert.deepEqual(buildPlayerCandidates('freebsd', ASSET, PS1), [])
})

test('normalizeConfig fills defaults and clamps ranges', () => {
  const defaults = normalizeConfig({})
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.approval.timeoutSeconds, 30)
  assert.equal(defaults.approval.focusOnClick, false)
  assert.equal(defaults.sound.mode, 'bundled')
  assert.equal(defaults.windows.appId, '')
  assert.equal(defaults.windows.duration, 'long')
  assert.equal(defaults.attention.enabled, true)
  assert.equal(defaults.attention.mode, 'bundled')
  assert.equal(defaults.attention.file, '')
  assert.equal(defaults.presence.staleSeconds, 120)
  assert.equal(defaults.presence.idleSeconds, 180)
  assert.equal(defaults.macos.activateBundleId, '')

  const clamped = normalizeConfig({
    enabled: false,
    approval: { timeoutSeconds: 999, onlyWhenHidden: false, focusOnClick: false },
    sound: { mode: 'nope' },
    attention: { enabled: false, mode: 'nope', file: 7 },
    presence: { staleSeconds: 5, idleSeconds: -3 },
    macos: { activateBundleId: '  com.deepseek.dsh  ' },
  })
  assert.equal(clamped.enabled, false)
  assert.equal(clamped.approval.timeoutSeconds, 300)
  assert.equal(clamped.approval.onlyWhenHidden, false)
  assert.equal(clamped.approval.focusOnClick, false)
  assert.equal(normalizeConfig({ approval: { focusOnClick: 'false' } }).approval.focusOnClick, false)
  assert.equal(normalizeConfig({ approval: { focusOnClick: 'true' } }).approval.focusOnClick, false)
  assert.equal(normalizeConfig({ approval: { focusOnClick: true } }).approval.focusOnClick, true)
  assert.equal(clamped.sound.mode, 'bundled')
  assert.equal(clamped.attention.enabled, false)
  assert.equal(clamped.attention.mode, 'bundled')
  assert.equal(clamped.attention.file, '')
  assert.equal(clamped.presence.staleSeconds, 30)
  assert.equal(clamped.presence.idleSeconds, 0)
  assert.equal(clamped.macos.activateBundleId, 'com.deepseek.dsh')
})

test('normalizeConfig unwraps live volatile references without mutating the Loader objects', () => {
  const write = Symbol.for('cosmokit.volatile.write')
  const ref = (initial) => {
    let value = initial
    return {
      get: () => value,
      [write]: (next) => { value = next },
    }
  }
  const leaves = {
    enabled: ref(false),
    approval: {
      enabled: ref(false),
      onlyWhenHidden: ref(false),
      timeoutSeconds: ref(999),
      focusOnClick: ref(false),
    },
    events: { question: ref(false), turnEnd: ref(false), errors: ref(false), onlyWhenHidden: ref(false) },
    sound: { mode: ref('system'), file: ref('C:/cue.wav'), systemName: ref('Notification.Default') },
    attention: { enabled: ref(false), mode: ref('custom'), file: ref('C:/alert.wav') },
    windows: { appId: ref('Example.App'), duration: ref('short') },
    presence: { staleSeconds: ref(45), idleSeconds: ref(500) },
  }
  const before = normalizeConfig({ ...leaves, macos: { activateBundleId: ref('  com.deepseek.dsh  ') } })
  assert.deepEqual(before, {
    enabled: false,
    approval: { enabled: false, focusOnClick: false, onlyWhenHidden: false, timeoutSeconds: 300 },
    events: { question: false, turnEnd: false, errors: false, onlyWhenHidden: false },
    sound: { mode: 'system', file: 'C:/cue.wav', systemName: 'Notification.Default' },
    attention: { enabled: false, mode: 'custom', file: 'C:/alert.wav' },
    windows: { appId: 'Example.App', duration: 'short' },
    macos: { customNotifierPath: '', activateBundleId: 'com.deepseek.dsh' },
    presence: { staleSeconds: 45, idleSeconds: 500 },
  })
  // Loader edits change the underlying ref values; a fresh read must observe them.
  leaves.approval.focusOnClick[write](true)
  leaves.windows.duration[write]('long')
  leaves.presence.staleSeconds[write](75)
  const after = normalizeConfig({ ...leaves, macos: { activateBundleId: ref('') } })
  assert.equal(after.approval.focusOnClick, true)
  assert.equal(after.windows.duration, 'long')
  assert.equal(after.presence.staleSeconds, 75)
  leaves.approval.focusOnClick[write](false)
  assert.equal(normalizeConfig(leaves).approval.focusOnClick, false)
  // A throwing or cyclic reference falls back to safe defaults, not truthiness.
  const broken = { get() { throw new Error('revoked') }, [write]: () => {} }
  const cycle = {
    get() { return cycle },
    [write]: () => {},
  }
  const safe = normalizeConfig({
    approval: { focusOnClick: cycle, enabled: broken },
    sound: { mode: broken },
    presence: { staleSeconds: cycle },
  })
  assert.equal(safe.approval.focusOnClick, false)
  assert.equal(safe.approval.enabled, true)
  assert.equal(safe.sound.mode, 'bundled')
  assert.equal(safe.presence.staleSeconds, 120)
})

test('Presence aggregates clients and expires stale reports', async () => {
  const presence = new Presence(1000)
  assert.equal(presence.isPresent(1000), false)
  presence.update({ clientId: 'a', focused: false, locale: 'zh' }, 1000)
  presence.update({ clientId: 'b', focused: true, locale: 'en' }, 1000)
  assert.equal(presence.isPresent(1500), true)
  assert.equal(presence.locale(1500), 'en')
  assert.equal(presence.isPresent(2500), false)
  assert.equal(presence.snapshot(2500).clients, 0)

  let resolved = false
  const waiting = presence.whenPresent().then(() => {
    resolved = true
  })
  assert.equal(resolved, false)
  presence.update({ clientId: 'c', focused: true, locale: 'zh' }, 2600)
  await waiting
  assert.equal(resolved, true)
})

test('messages localize and truncate approval copy', () => {
  assert.equal(resolveLocale('zh-CN'), 'zh')
  assert.equal(resolveLocale('fr'), 'en')
  const zh = formatApproval({ toolName: 'bash', displayReason: '需要写入工作区' }, 'zh', '修复登录')
  assert.equal(zh.title, '需要审批')
  assert.match(zh.body, /修复登录/u)
  assert.match(zh.body, /bash/u)
  assert.equal(zh.actions.reject, '拒绝')
  assert.equal(zh.actions.allowOnce, '允许一次')
  const en = formatApproval({ toolName: 'bash', reason: 'needs network' }, 'en', 'Login fix')
  assert.equal(en.title, 'Approval required')
  assert.match(en.body, /Login fix/u)
  assert.match(en.body, /needs network/u)
  assert.equal(truncate('a'.repeat(20), 10).length, 10)
  assert.equal(truncate('a'.repeat(5), 10), 'aaaaa')
  const turn = formatTurnEnd({ session: { header: { cwd: 'C:/work/project' } } }, 'en', 'My session')
  assert.equal(turn.body, 'My session')
  assert.equal(formatTurnEnd({ session: { header: { cwd: 'C:/work/project' } } }, 'en').body, 'project')
})

test('messages resolve structured displayReason and session lineage', () => {
  const display = { en: 'Needs workspace access', zh: '需要访问工作区' }
  assert.equal(localizedReason(display, 'zh'), '需要访问工作区')
  assert.equal(localizedReason(display, 'en'), 'Needs workspace access')
  assert.equal(localizedReason('plain reason', 'en'), 'plain reason')
  assert.equal(localizedReason(undefined, 'en'), '')
  const copy = formatApproval({ toolName: 'bash', displayReason: display }, 'zh')
  assert.match(copy.body, /需要访问工作区/u)

  assert.equal(isRootSession({ session: { header: { origin: 'subagent', parentSession: 'p' } } }), false)
  assert.equal(isRootSession({ session: { header: { origin: 'user', parentSession: 'p' } } }), true)
  assert.equal(isRootSession({ session: { header: { parentSession: 'p' } } }), false)
  assert.equal(isRootSession({ session: { header: {} } }), true)
})

test('powershellPath resolves to an absolute shell when the system one exists', () => {
  const resolved = powershellPath()
  assert.equal(typeof resolved, 'string')
  assert.ok(resolved.length > 0)
  if (process.platform === 'win32') {
    assert.ok(path.isAbsolute(resolved), 'expected an absolute PowerShell path on Windows')
    assert.match(resolved.replace(/\\/gu, '/'), /powershell\.exe$/iu)
  } else {
    assert.equal(resolved, 'powershell.exe')
  }
})

test('splitAppIdCandidates trims, dedupes, and keeps the written order', () => {
  assert.deepEqual(splitAppIdCandidates(' A ; b;;A;  '), ['A', 'b'])
  assert.deepEqual(splitAppIdCandidates('com.a;COM.A;com.b'), ['com.a', 'com.b'])
  assert.deepEqual(splitAppIdCandidates(''), [])
  assert.deepEqual(splitAppIdCandidates(undefined), [])
})

test('parseAumidProbe reads only a concrete validated identity', () => {
  assert.deepEqual(parseAumidProbe('{"aumid":"X","setting":"Enabled"}'), { appId: 'X', setting: 'Enabled' })
  assert.equal(parseAumidProbe('{}'), undefined)
  assert.equal(parseAumidProbe('not json'), undefined)
  assert.equal(parseAumidProbe('{"aumid":""}'), undefined)
})

test('formatPtcQuestion reads tool arguments from an object or JSON text', () => {
  const copy = formatPtcQuestion({ arguments: { questions: [{ question: '要部署到哪个环境？' }] } }, 'zh')
  assert.equal(copy.title, labelsFor('zh').questionTitle)
  assert.match(copy.body, /要部署到哪个环境/u)
  const fromText = formatPtcQuestion({ arguments: JSON.stringify({ questions: [{ question: 'Which env?' }] }) }, 'en')
  assert.equal(fromText.body, 'Which env?')
  const fallback = formatPtcQuestion({}, 'en')
  assert.equal(fallback.body, labelsFor('en').questionFallback)
  assert.equal(parseToolArguments('{"a":1}')?.a, 1)
  assert.equal(parseToolArguments('nope'), undefined)
  assert.equal(parseToolArguments(undefined), undefined)
})

test('questionDedupeKey scopes the same prompt by session and text', () => {
  const a = questionDedupeKey('session-a', 'Deploy to staging?')
  assert.equal(a, 'session-a:Deploy to staging?')
  assert.notEqual(a, questionDedupeKey('session-b', 'Deploy to staging?'))
  assert.notEqual(a, questionDedupeKey('session-a', 'Deploy to production?'))
  assert.equal(questionDedupeKey(undefined, '  spaced   question  '), 'unknown:spaced question')
  assert.equal(questionDedupeKey('s', ''), 's:')
})

test('DedupeWindow claims a key once per window and forgets it after', () => {
  const window = new DedupeWindow(5000)
  assert.equal(window.claim('k', 1000), true)
  assert.equal(window.claim('k', 2000), false)
  assert.equal(window.claim('other', 2000), true)
  assert.equal(window.claim('k', 7000), true)
  window.clear()
  assert.equal(window.claim('k', 7001), true)

  const bounded = new DedupeWindow(5000, 2)
  assert.equal(bounded.claim('a', 1), true)
  assert.equal(bounded.claim('b', 2), true)
  assert.equal(bounded.claim('c', 3), true)
  assert.equal(bounded.claim('a', 4), true, 'the oldest key is pruned at the cap')
})

test('recentlyErrored only suppresses inside the window', () => {
  assert.equal(recentlyErrored(1000, 4000), true)
  assert.equal(recentlyErrored(1000, 7000), false)
  assert.equal(recentlyErrored(undefined, 4000), false)
  assert.equal(recentlyErrored('bad', 4000), false)
})

test('Presence waitForPresent resolves on focus and can be cancelled', async () => {
  const presence = new Presence(1000)
  const waiter = presence.waitForPresent()
  const resolved = waiter.promise.then(() => true)
  presence.update({ clientId: 'a', focused: true, locale: 'en' }, 1000)
  assert.equal(await resolved, true)

  const second = new Presence(1000)
  let cancelledResolved = false
  const tracked = second.waitForPresent()
  void tracked.promise.then(() => {
    cancelledResolved = true
  })
  tracked.cancel()
  second.update({ clientId: 'b', focused: true, locale: 'zh' }, 1000)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(cancelledResolved, false)
  assert.equal(second.isPresent(1000), true)
})

test('plainSummary flattens markdown and bounds the line', () => {
  const out = plainSummary('# Title\n\n**bold** [link](https://example.com) `code`\n```js\nx\n```\n- item', 60)
  assert.doesNotMatch(out, /\*\*/u)
  assert.doesNotMatch(out, /```/u)
  assert.doesNotMatch(out, /https:\/\//u)
  assert.match(out, /bold link code/iu)
  assert.equal(plainSummary('short'), 'short')
  assert.equal(plainSummary(''), '')
  assert.equal(plainSummary(undefined), '')
  const long = plainSummary('alpha beta gamma delta epsilon zeta eta theta', 20)
  assert.ok(long.length <= 20)
  assert.ok(long.endsWith('…'))
  assert.ok(!long.endsWith(' …'))
})

test('TurnCache folds turn start, assistant text, and turn end', () => {
  const cache = new TurnCache()
  cache.observe({ id: 's1' }, { type: 'turn/start', data: { turn: 2 }, time: 1000 })
  cache.observe({ id: 's1' }, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] } },
    time: 1100,
  })
  cache.observe({ id: 's1' }, { type: 'turn/end', data: { reason: { kind: 'blocked' } }, time: 1200 })
  const snapshot = cache.take('s1', 1300)
  assert.equal(snapshot.reason, 'blocked')
  assert.equal(snapshot.text, 'Hello world')
  assert.equal(snapshot.turn, 2)
  assert.equal(cache.take('s1', 12_000), undefined)
  assert.equal(cache.take('missing', 1300), undefined)
  cache.delete('s1')
  assert.equal(cache.take('s1', 1300), undefined)
})

test('TurnCache resets the reply on a new turn and keeps a bounded size', () => {
  const cache = new TurnCache()
  cache.observe({ id: 's' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'old' }] } }, time: 1 })
  cache.observe({ id: 's' }, { type: 'turn/end', data: { reason: { kind: 'completed' } }, time: 2 })
  cache.observe({ id: 's' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'new' }] } }, time: 3 })
  assert.equal(cache.take('s', 4).text, 'new', 'a fresh assistant message clears the previous turn')
  for (let index = 0; index < 80; index += 1) {
    cache.observe({ id: `s${index}` }, { type: 'turn/end', data: { reason: { kind: 'completed' } }, time: 10 })
  }
  assert.ok(cache.size <= 64)
})

test('formatTurnEnd distinguishes every end reason and keeps the fallback', () => {
  const agent = { session: { header: { cwd: 'C:/work/project' } } }
  const blocked = formatTurnEnd(agent, 'en', 'Login fix', { reason: 'blocked' })
  assert.match(blocked.body, /Login fix/u)
  assert.match(blocked.body, /blocked/u)
  assert.match(formatTurnEnd(agent, 'en', 'x', { reason: 'max-tokens' }).body, /Output limit/u)
  assert.match(formatTurnEnd(agent, 'en', 'x', { reason: 'aborted' }).body, /aborted/u)
  assert.match(formatTurnEnd(agent, 'en', 'x', { reason: 'interrupted' }).body, /interrupted/u)
  assert.match(formatTurnEnd(agent, 'en', 'x', { reason: 'error' }).body, /failed/u)
  assert.match(formatTurnEnd(agent, 'en', 'x', { reason: 'forked' }).body, /ended/u)
  assert.match(formatTurnEnd(agent, 'zh', '修复登录', { reason: 'max-tokens' }).body, /输出达到上限/u)

  const completed = formatTurnEnd(agent, 'en', 'Login fix', {
    reason: 'completed',
    text: '**Done** now',
    durationSeconds: 83,
  })
  assert.match(completed.body, /Login fix/u)
  assert.match(completed.body, /Done now/u)
  assert.match(completed.body, /1m23s/u)

  assert.equal(formatTurnEnd(agent, 'en', 'My session').body, 'My session')
  assert.equal(formatTurnEnd(agent, 'en').body, 'project')
  const long = formatTurnEnd(agent, 'en', 'x'.repeat(120), {
    reason: 'completed',
    text: 'y'.repeat(400),
  })
  assert.ok(long.body.length <= 120)
})

test('formatDuration localizes and drops sub-second values', () => {
  assert.equal(formatDuration(83, 'en'), '1m23s')
  assert.equal(formatDuration(83, 'zh'), '1 分 23 秒')
  assert.equal(formatDuration(5, 'en'), '5s')
  assert.equal(formatDuration(0, 'en'), '')
  assert.equal(formatDuration(undefined, 'en'), '')
  assert.equal(formatDuration(Number.NaN, 'en'), '')
})

test('Diagnostics keeps a bounded newest window', () => {
  const diagnostics = new Diagnostics(3)
  for (let index = 0; index < 5; index += 1) diagnostics.note(`line ${index}`, 0)
  assert.equal(diagnostics.size, 3)
  const snapshot = diagnostics.snapshot()
  assert.equal(snapshot.length, 3)
  assert.match(snapshot[0], /line 2/u)
  assert.match(snapshot[2], /line 4/u)
  diagnostics.note('   ', 0)
  assert.equal(diagnostics.size, 3)
  diagnostics.clear()
  assert.equal(diagnostics.size, 0)
})

test('SoundPlayer stopAll is safe with nothing playing', () => {
  const player = new SoundPlayer({ platform: 'darwin', bundledFile: ASSET, ps1Path: PS1 })
  assert.equal(player.playing, 0)
  assert.equal(player.stopAll(), 0)
})

test('requestRejection keeps the 0.2.x connection guard', () => {
  const rejected = requestRejection({ connection: { requestRejection: () => 403 } }, {})
  assert.equal(rejected, 403)
  const allowed = requestRejection({ connection: { requestRejection: () => undefined } }, {})
  assert.equal(allowed, undefined)
})

test('requestRejection defers to webserver auth when the guard is gone', () => {
  // DSH 0.3.0 route admission: no requestRejection; the route declares required.
  assert.equal(requestRejection({ connection: { admit: () => ({ ok: true }) } }, {}), undefined)
  assert.equal(requestRejection({}, {}), undefined)
})

test('requestRejection fails closed when the guard throws', () => {
  const throwing = {
    connection: {
      requestRejection() {
        throw new Error('boom')
      },
    },
  }
  assert.equal(requestRejection(throwing, {}), 403)
})

test('health verdict prioritizes disabled, protocol and identity', () => {
  assert.equal(evaluateHealth({ enabled: false }).code, 'disabled')
  assert.equal(evaluateHealth({ platform: 'win32', capabilities: null }).code, 'unknown')
  assert.equal(evaluateHealth({
    platform: 'win32',
    capabilities: { available: true, protocol: 'failed', appIdValidated: true },
  }).code, 'protocol_missing')
  assert.equal(evaluateHealth({
    platform: 'win32',
    capabilities: { available: true, protocol: 'registered', appIdValidated: false },
  }).code, 'identity_unvalidated')
})

test('health verdict is ok for a validated identity and clean delivery', () => {
  const verdict = evaluateHealth({
    platform: 'win32',
    capabilities: { available: true, protocol: 'registered', appIdValidated: true, appId: 'electron.app.DeepSeek Harness' },
    lastDelivery: { ok: true },
  })
  assert.equal(verdict.level, 'ok')
  assert.equal(verdict.code, 'ok')
})

test('health verdict covers macOS activation and delivery evidence', () => {
  const base = {
    available: true,
    platform: 'darwin',
    macos: {
      customPath: '',
      customPathValid: true,
      activateBundleId: 'com.deepseek.dsh',
      activateSource: 'detected',
    },
  }
  assert.equal(evaluateHealth({ platform: 'darwin', capabilities: base }).code, 'delivery_unverified')
  assert.equal(evaluateHealth({ platform: 'darwin', capabilities: base, lastDelivery: { ok: true } }).code, 'ok')
  assert.equal(evaluateHealth({
    platform: 'darwin',
    capabilities: { ...base, available: false },
  }).code, 'transport_unavailable')
  assert.equal(evaluateHealth({
    platform: 'darwin',
    capabilities: { ...base, macos: { ...base.macos, customPath: '/missing', customPathValid: false } },
  }).code, 'macos_helper_missing')
  assert.equal(evaluateHealth({
    platform: 'darwin',
    capabilities: { ...base, macos: { ...base.macos, activateBundleId: '' } },
  }).code, 'activation_unavailable')
  assert.equal(evaluateHealth({
    platform: 'darwin',
    capabilities: base,
    lastDelivery: { ok: false, error: 'boom' },
  }).code, 'delivery_failed')
})

test('identity accepts only a plausible shortcut for this executable', () => {
  const execPath = String.raw`C:\Apps\DeepSeek Harness.exe`
  const target = String.raw`c:/apps/deepseek harness.exe`
  assert.equal(sameAppTarget(execPath, target), true)
  assert.equal(isPlausibleHostAumid('electron.app.DeepSeek Harness'), true)
  assert.equal(isPlausibleHostAumid('com.tencent.wechat'), false)
  const picked = pickIdentity({
    execPath,
    shortcuts: [{ appId: 'electron.app.DeepSeek Harness', target: execPath }],
    probes: [{ appId: 'electron.app.DeepSeek Harness', registered: true, setting: 'HasIdentity' }],
  })
  assert.equal(picked?.appId, 'electron.app.DeepSeek Harness')
  assert.equal(picked?.source, 'shortcut')
})

test('identity ignores a shortcut for another executable and unregistered identities', () => {
  assert.equal(pickIdentity({
    execPath: String.raw`C:\Apps\DeepSeek Harness.exe`,
    shortcuts: [{ appId: 'electron.app.DeepSeek Harness', target: String.raw`C:\Other\Other.exe` }],
    probes: [],
  }), null)
  assert.equal(pickIdentity({
    execPath: String.raw`C:\Apps\DeepSeek Harness.exe`,
    shortcuts: [{ appId: 'electron.app.DeepSeek Harness', target: String.raw`C:\Apps\DeepSeek Harness.exe` }],
    probes: [{ appId: 'electron.app.DeepSeek Harness', registered: true, setting: 'NoIdentity' }],
  }), null)
})

test('Windows child launches hide PowerShell and disallow shell interpretation', () => {
  const args = powershellArgs('C:\\fixed script.ps1', ['argument value'], { command: false })
  assert.deepEqual(args, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', 'C:\\fixed script.ps1', 'argument value',
  ])
  assert.equal(powershellArgs('script', [], { command: true })[6], '-Command')
  assert.deepEqual(powershellInvocation('script.ps1', ['a'], { powershell: 'C:\\PowerShell.exe' }), {
    command: 'C:\\PowerShell.exe',
    args: [...args.slice(0, 6), '-File', 'script.ps1', 'a'],
  })
  assert.throws(() => powershellArgs(''), TypeError)
  assert.deepEqual(windowsProcessOptions({ stdio: 'ignore', shell: true, windowsHide: false }), {
    stdio: 'ignore', windowsHide: true, shell: false,
  })
})

test('Windows shell launches are restricted to fixed application URIs', () => {
  for (const uri of ['dsh://open', 'ms-settings:notifications']) {
    const invocation = buildWindowsUriInvocation(uri)
    assert.match(invocation.command, /\\System32\\rundll32\.exe$/iu)
    assert.deepEqual(invocation.args, ['url.dll,FileProtocolHandler', uri])
  }
  for (const uri of ['file:///C:/Windows/System32/cmd.exe', 'dsh://open&calc', 'ms-settings:notifications ', '']) {
    assert.throws(() => buildWindowsUriInvocation(uri), TypeError)
  }
})

test('protocol coordinator can repair a failed initial registration', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let failRegister = true
  const calls = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 10_000, poll: 10_000, ttl: 5000,
    nativeBroker: async ({ action, args }) => {
      calls.push(action)
      if (action === 'register') {
        if (failRegister) return { ok: false, reason: 'access-denied' }
        confirmFakeOwner(root, args)
      }
      return { ok: true, state: 'owned', removed: true }
    },
  })
  assert.equal((await coordinator.acquire()).state, 'failed')
  failRegister = false
  const repaired = await coordinator.repair()
  assert.equal(repaired.ok, true)
  assert.equal(repaired.state, 'active')
  assert.deepEqual(calls, ['cleanup', 'register', 'cleanup', 'register'])
  assert.equal((await coordinator.release()).removed, true)
})

test('protocol coordinator bounds transient retry and backs off to service', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let attempts = 0
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 12, poll: 10_000, ttl: 1000,
    nativeBroker: async ({ action, args }) => {
      if (action === 'register') {
        attempts++
        if (attempts < 3) return { ok: false, reason: 'access-denied' }
        confirmFakeOwner(root, args)
      }
      return { ok: true, state: 'owned', removed: true }
    },
  })
  assert.equal((await coordinator.acquire()).state, 'failed')
  const deadline = Date.now() + 700
  while (!coordinator.status().ok && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.equal(coordinator.status().ok, true)
  assert.equal(attempts, 3)
  await coordinator.release()
})

test('protocol coordinator reports a failed active repair and fences its registration', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let registers = 0
  const lost = []
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 10_000, poll: 10_000, ttl: 5000,
    onLost: (reason) => lost.push(reason),
    nativeBroker: async ({ action, args }) => {
      if (action === 'register') {
        registers++
        if (registers > 1) return { ok: false, reason: 'access-denied' }
        confirmFakeOwner(root, args)
      }
      return { ok: true, state: 'owned', removed: true }
    },
  })
  assert.equal((await coordinator.acquire()).ok, true)
  const repaired = await coordinator.repair()
  assert.equal(repaired.ok, false)
  assert.equal(repaired.state, 'failed')
  assert.equal(lost.length, 1)
  assert.equal((await coordinator.release()).removed, true)
})

test('protocol coordinator does not advertise a lease when native recovery fails', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let registerCalls = 0
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 60_000, poll: 60_000, ttl: 5000,
    nativeBroker: async ({ action }) => {
      if (action === 'cleanup') return { ok: false, state: 'failed', reason: 'recovery-denied' }
      if (action === 'register') registerCalls++
      return { ok: true, state: 'owned' }
    },
  })
  const status = await coordinator.acquire()
  assert.equal(status.ok, false)
  assert.equal(status.state, 'failed')
  assert.match(status.error, /protocol recovery failed: recovery-denied/u)
  assert.equal(registerCalls, 0)
  assert.equal(existsSync(coordinator.heartbeat), false)
  await coordinator.release()
})

test('protocol coordinator treats a busy recovery as ownership arbitration and can repair later', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-protocol-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let recovery = { ok: false, state: 'busy', reason: 'active-owner' }
  let registerCalls = 0
  const coordinator = new ProtocolCoordinator({
    root, pluginDir: path.resolve('.'), renew: 60_000, poll: 60_000, ttl: 5000,
    nativeBroker: async ({ action, args }) => {
      if (action === 'cleanup') return recovery
      if (action === 'register') {
        registerCalls++
        if (recovery.state === 'busy') return { ok: false, state: 'conflict', reason: 'conflict' }
        confirmFakeOwner(root, args)
      }
      return { ok: true, state: 'owned' }
    },
  })
  assert.equal((await coordinator.acquire()).state, 'conflict')
  assert.equal(registerCalls, 1)
  assert.equal(existsSync(coordinator.heartbeat), false)
  recovery = { ok: true, state: 'absent' }
  const repaired = await coordinator.repair()
  assert.equal(repaired.ok, true)
  assert.equal(repaired.state, 'active')
  assert.equal(registerCalls, 2)
  await coordinator.release()
})

test('macOS repair route requires confirmation and forwards the service result', {
  skip: process.platform !== 'darwin',
}, async () => {
  const routes = new Map()
  let calls = 0
  let result = { ok: true, repaired: true }
  installRoutes({
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {}
      },
    },
  }, {
    repairMacosProtocol: async () => { calls += 1; return result },
  })
  const route = routes.get('/desktop-notify/repair-macos')
  assert.ok(route)
  const request = (method, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = method
    req.headers = { 'content-type': 'application/json' }
    return req
  }
  const response = () => ({
    statusCode: 200,
    headers: {},
    body: '',
    writableEnded: false,
    setHeader(name, value) { this.headers[name] = value },
    end(chunk = '') { this.body += chunk; this.writableEnded = true },
  })

  const missing = response()
  await route.handler(request('POST', {}), missing)
  assert.equal(missing.statusCode, 400)
  assert.equal(JSON.parse(missing.body).code, 'confirmation-required')
  assert.equal(calls, 0)

  const confirmed = response()
  await route.handler(request('POST', { confirm: true }), confirmed)
  assert.equal(confirmed.statusCode, 200)
  assert.deepEqual(JSON.parse(confirmed.body), result)
  assert.equal(calls, 1)

  result = { ok: false, code: 'repair-failed', error: 'helper remains broken' }
  const failed = response()
  await route.handler(request('POST', { confirm: true }), failed)
  assert.equal(failed.statusCode, 500)
  assert.deepEqual(JSON.parse(failed.body), result)
  assert.equal(calls, 2)

  const wrongMethod = response()
  await route.handler(request('GET'), wrongMethod)
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')
  assert.equal(calls, 2)
})
