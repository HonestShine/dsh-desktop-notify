# dsh-desktop-notify

English | [中文](docs/README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/HonestShine/dsh-desktop-notify)](https://github.com/HonestShine/dsh-desktop-notify/releases)
[![npm](https://img.shields.io/npm/v/@honorshine/dsh-desktop-notify)](https://www.npmjs.com/package/@honorshine/dsh-desktop-notify)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Native desktop notifications for DeepSeek Harness: permission requests can be answered directly from the system notification (Reject / Allow once), and turn completion, questions and errors can raise reminders; notification sounds support system sounds, a built-in chime, custom audio and silence.

## Features

- **Native desktop notifications**: Windows (WinRT toast + `dshnotify:` protocol callback) and macOS (a managed terminal-notifier helper branded as DeepSeek Harness, with click activation of the hosting `.app`). The DSH web UI is not a target.
- **Inline notification buttons**: permission notifications carry Reject and Allow once; clicking returns the decision to the Host's `approval/request` waterfall.
- **Foreground fallback**: by default the plugin takes over only while the window is not focused; when the window is focused, the user returns, or the notification times out, the request falls back to DSH's native approval panel.
- **Other reminders**: questions, turn completion and session errors; each switchable and optionally limited to the background. The completion copy names the real end reason (completed / blocked / max-tokens / aborted / interrupted / error) and includes a short summary of the last reply plus the turn duration.
- **Away detection**: a focused window with no keyboard or pointer input for the configured number of seconds counts as away (default 180 s, 0 disables).
- **Session titles**: notification bodies prefer the session title and fall back to the working directory name.
- **Bell entry**: the Notifications settings section uses a bell icon (0.2.2+ uses the native `settings.section.icon`; 0.2.0/0.2.1 use a DOM patch that silently falls back to the default gear if the structure changes).
- **Custom notification sound**: `system` / `bundled` / `custom` / `none`, previewable in settings.
- **Interaction cue**: approvals and questions (including plan prompts) play a separate cue **only while DSH is the active window**; in the background they use a notification and the configured notification sound instead. The cue is configured independently from the notification sound and supports `bundled` / `custom` / `none` and preview.
- **Approval click focus (Windows)**: clicking an approval notification body or either button returns the decision without taking focus by default, independently of whether notification takeover is limited to background use. Enable this option explicitly to activate DSH when an approval notification is clicked.
- **Reusable service**: the Host registers `ctx.desktopNotify`; other plugins can call `show()` to display a notification with buttons.
- **Windows notification identity**: candidates are tried in order — `windows.appId` (semicolon-separated list allowed), the `DSH_NOTIFY_AUMIDS` environment variable, the AppUserModelID of the installed `DeepSeek Harness.lnk`, then the packaged fallback. Each candidate is validated through the WinRT notifier setting, so the toast header shows the real app name and icon; the chosen identity, its source and its validation state are reported in the status route and settings page.
- **Programmatic question reminders**: `ask_user_question` invoked from `run_code` does not emit `user-questions/request`, so the plugin also watches the tool dispatch. Both paths share a five-second dedupe key scoped by session and question text, so the same prompt is never announced twice while two sessions asking at the same moment are both announced.
- **Diagnostics**: a bounded decision ring (40 lines) records why a reminder was suppressed; `GET /desktop-notify/debug` returns it with the turn cache and playing-sound count. `POST /desktop-notify/silence` stops any sound that is still playing.
- **Health check**: `GET /desktop-notify/health` returns one stable verdict (`ok` / `warn` / `error`) for the current notification path, including whether the identity is validated and whether the action protocol is registered, plus the actions that can fix it.
- **Windows protocol repair**: the settings page can re-register the `dshnotify:` protocol and open the system notification settings after confirmation.
- **macOS notification repair**: the settings page can refresh the managed notification registration after confirmation without closing DSH. It re-registers the consent app and active generation helper with LaunchServices and can restart a stopped LaunchAgent or recreate a missing owned service from the installed package; it never changes package membership.

## Platform support

The DeepSeek Harness desktop app ships Windows and macOS installers; this plugin targets those two platforms only. DSH web is not a supported target.

| Capability | Windows | macOS |
|---|---|---|
| Notification display | WinRT toast (PowerShell) | DeepSeek Harness (managed terminal-notifier helper) |
| Inline buttons | Yes (`dshnotify:` leased protocol + PowerShell) | Yes (`-action` stdout callback) |
| Click callback | VBS writes a rendezvous JSON | `@ACTIONCLICKED` / `@CLOSED` / `@TIMEOUT` on stdout |
| Click activation | Protocol callback focuses DSH | `-activate` with an auto-detected/overridden bundle id |
| System sound | toast `<audio ms-winsoundevent:...>` | system sound names (Bottle, etc.) |
| Custom audio | **WAV only** (`SoundPlayer`) | formats supported by `afplay` |
| Notification identity | `DeepSeek Harness` (reuses the installer shortcut) + app icon | `DeepSeek Harness` (install-time branded helper) + DSH desktop icon |
| Interaction cue | Yes (`SoundPlayer` plays a built-in/custom WAV) | `afplay` |

> On macOS the lifecycle controller installs a stable consent copy at `~/Applications/DSH Desktop Notify.app`. It rewrites the bundled `terminal-notifier` helper display name to **DeepSeek Harness**, installs the DSH desktop icon, assigns the helper its own `com.honorshine.dsh-desktop-notify` bundle identifier and ad-hoc signs the copy. The managed notification service still executes its generation-pinned helper. macOS notification permission is tied to the signed helper, so allow **DeepSeek Harness** under System Settings → Notifications; an update that changes the helper signature may require allowing it again. Treat the consent app bundle as part of the installation: removing or modifying it can prevent permission renewal or cleanup. Clicking a notification activates DSH when the hosting bundle id can be resolved; the settings page shows the detected id and lets you override it. `macos.customNotifierPath` is not supported on macOS and a non-empty value makes the service unavailable until cleared.

## DSH compatibility

DSH currently ships prereleases (`0.2.x-rc.x`, `0.3.0-rc.x`, `0.4.0-alpha.x`, `0.4.0-rc.x`); this plugin was audited and adapted against **0.2.0-rc.2 / 0.2.1-rc.5 / 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.3 / 0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-alpha.1 / 0.4.0-rc.1**, covering the intermediate RCs of 0.2.0/0.2.1/0.2.2 (including 0.2.2-rc.1, rc.2, rc.3 and rc.4).

| DSH | Settings nav icon | Config form | Notifications/approvals |
|---|---|---|---|
| 0.4.0-rc.1 | native `settings.section.icon` | `configForms` + `volatile` fields | Windows scope audited; plugin-facing event, approval/question, settings and route contracts unchanged vs 0.4.0-alpha.1; `agent/request-finish`, Agent/SubAgent refactor and Cordis 4.3.0 / Schemastery 3.21.0 compatible |
| 0.4.0-alpha.1 | native `settings.section.icon` | `configForms` + `volatile` fields | same as rc.5; plugin-facing event, approval/question, settings and route contracts unchanged; Cordis object-only listener options and colon service keys compatible; workflow tools removed upstream |
| 0.3.0-rc.5 | native `settings.section.icon` | `configForms` + `volatile` fields | same as rc.4; pwsh tool optional `description` handling and terminal-card timeout/background display changes only |
| 0.3.0-rc.4 | native `settings.section.icon` | `configForms` + `volatile` fields | same as rc.3; Bash tool optional `description` handling and terminal-card display changes only |
| 0.3.0-rc.3 | native `settings.section.icon` | `configForms` + `volatile` fields | same as rc.2; approval/question events unchanged; UI additions for auto-reject countdown only |
| 0.3.0-rc.2 | native `settings.section.icon` | `configForms` + `volatile` fields | same as rc.1; no plugin-facing changes |
| 0.3.0-rc.1 | native `settings.section.icon` | `configForms` + `volatile` fields | route admission via web-server `auth`; approval/question events unchanged |
| 0.2.2-rc.5 / 0.2.2-rc.4 / 0.2.2-rc.3 / 0.2.2-rc.2 / 0.2.2-rc.1 | native `settings.section.icon` | `configForms` + `volatile` fields | unchanged |
| 0.2.1-rc.5 / 0.2.1-rc.4 | DOM patch | `configForms` + `volatile` fields | unchanged |
| 0.2.0-rc.2 | DOM patch | `configForms` + `volatile` fields | unchanged |

Adaptation notes:

- Peer ranges are `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` and `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`, covering cordis `~4.0.4` / schemastery `~3.18.4` in 0.2.0, cordis `~4.1.0` / schemastery `~3.19.0` in 0.2.2, cordis 4.2.0 / schemastery 3.20.0 in 0.3.0-rc.1 and 0.3.0-rc.2, cordis 4.2.1 / schemastery 3.20.1 in 0.3.0-rc.3, 0.3.0-rc.4 and 0.3.0-rc.5, the 0.4.0-alpha.1 vendored prereleases cordis 4.2.2-alpha.3 / schemastery 3.20.2-alpha.3, and the 0.4.0-rc.1 vendored cordis 4.3.0 / schemastery 3.21.0.
- Host requirement is declared in `package.json` as `engines.dsh: >=0.2.0-rc.2 <0.5.0-0` (top-level `engines.dsh` wins over `dsh.engines.dsh`); the plugin market reads it and shows the DSH range on the plugin card.
- `approval/request` and its result vocabulary, `user-questions/request`, `agent/status|error|disposed`, `sessionTitle.get`, `connection.requestRejection` (0.2.x) / web-server route `auth` with `connection.admit` (0.3.0), `typertGateway.hasLiveClient`, `configForms.get/mutate/whileServed`, `settings.section` and volatile form filtering were checked against the 0.2.2, 0.3.0 and 0.4.0 lines (including 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-alpha.1 and 0.4.0-rc.1).
- 0.3.0-rc.1 removes `connection.requestRejection`; HTTP routes now declare their admission rule (`auth: 'required'`) and the Host enforces it. The plugin keeps the legacy connection guard when it exists and otherwise relies on the route rule, so both lines keep working.
- 0.3.0-rc.1 adds `wait` to `user-questions/request`, the `intent` presentation hint (`plan-review` / `approval`) and `displayReason` on approvals; all changes are additive, so notification copy and the `allowed-once` / `rejected` outcomes are unchanged.
- 0.2.2-rc.2/rc.3 changed only backward-compatible surface: the `settings.section` context's `openSettings` accepts an optional `sectionId`, `ui-approval` slots gained an optional `warning` field, and user-questions now permits historical ordinary forks to ask; no approval/question event or result vocabulary changed.
- 0.3.0-rc.2 is a 68-commit increment; every plugin-facing interface file is unchanged versus rc.1, so no code change was required. Upstream changes are the CUA bundle retirement/migration and plugin-manager slot additions (`plugins.item.control`, `openItem`), none of which touch notification, approval, question or settings contracts.
- 0.3.0-rc.3 is a 98-commit increment; plugin-facing event, approval/question request and settings contracts are unchanged versus rc.2, so no code change was required. Upstream changes are CUA default enablement, approval/question client auto-reject countdown UI additions, and version bumps to cordis 4.2.1 / schemastery 3.20.1.
- 0.3.0-rc.4 is a 4-commit increment; 462 paths changed in the full tag-to-tag diff, almost all package.json version bumps, with only 12 non-package.json files (Bash tool optional `description` handling and terminal-card display changes). Plugin-facing event, approval/question request, settings and route contracts are unchanged versus rc.3, so no runtime code change was required. cordis 4.2.1 / schemastery 3.20.1 are unchanged from rc.3.
- 0.3.0-rc.5 is a 7-commit increment; the full tag-to-tag diff has 999 changed paths (almost all package.json version bumps), with source changes limited to the pwsh tool accepting an omitted description and terminal-card display for commands moved to a background job, plus tests, READMEs and snapshots. Plugin-facing event, approval/question request, settings and route contracts are unchanged versus rc.4, so no runtime code change was required. cordis 4.2.1 / schemastery 3.20.1 are unchanged from rc.4.
- 0.4.0-alpha.1 is an 844-commit increment; plugin-facing event, approval/question request, settings and route contracts are unchanged versus 0.3.0-rc.5, so no runtime code change was required. Upstream removes workflow tools, accepts only `EventOptions` objects for `ctx.on`/`ctx.once` and migrates associated service keys to `:`; the plugin already uses option objects and no dotted associated keys. 0.4.0-alpha.1 vendors cordis 4.2.2-alpha.3 / schemastery 3.20.2-alpha.3 (covered by the widened peer ranges) and requires Node `^24.22.3 || >=26.13.1`, which the plugin's existing Node range covers.
- 0.4.0-rc.1 was audited for the Windows target; plugin-facing event, approval/question request, settings and route contracts are unchanged versus 0.4.0-alpha.1, so no Windows runtime code change was required. Upstream replaces `agent/request-error` with `agent/request-finish`, refactors the Agent/SubAgent lifecycle, removes `AgentLoop.create` (replaced by `ctx.agents.create`), moves type-only imports, and ships Cordis 4.3.0 / Schemastery 3.21.0 (covered by the existing peer ranges); 0.4.0-rc.1 requires Node `^24.22.3 || >=26.13.1`, also covered by the plugin's Node range. macOS was not re-verified in this preview.
- 0.2.2-rc.4 is a bug-fix release (unexpected model responses, LiveShare desktop share creation); every plugin-facing file audited unchanged versus rc.3, so no code change was required.
- 0.2.2-rc.5 is an improvement release (DeepSeek models use server-side search with no per-search charge); every plugin-facing file audited unchanged versus rc.4, so no code change was required.
- `displayReason` is a localized `{ en, zh, ... }` object in 0.2.x (not a string); the plugin picks the value for the current UI language.
- 0.2.2 adds the `settings.section.icon` slot; 0.2.0/0.2.1 do not have it, so the plugin falls back to its DOM patch and all three versions show the bell.
- `configForms` is injected optionally: when a composition does not provide it, notifications, approvals and presence keep working; only the settings page is absent.

## Install

Two options; pick one. Afterwards restart `dsh web` (or fully quit and reopen the desktop app), then press F5 in the browser; the configuration page appears under **Settings → Notifications**.

### Option A: a complete resource bundle (local directory / archive) (recommended)

Use this when someone handed you a zip, or you already have an extracted plugin directory (it should contain `package.json`, `cordis.patch.yml`, `lib/`, `assets/`, `README.md`).

```powershell
# 1) Extract to a stable directory you will not move or delete afterwards
#    (never a temp/download directory). Example: D:\Plugins\dsh-desktop-notify
#    Install the layer that contains package.json; do not nest another
#    same-named directory.

# 2) Make sure the key files are present (missing assets/ means no icon/sound)
Test-Path "D:\Plugins\dsh-desktop-notify\package.json",
          "D:\Plugins\dsh-desktop-notify\cordis.patch.yml",
          "D:\Plugins\dsh-desktop-notify\lib\winrt.js",
          "D:\Plugins\dsh-desktop-notify\assets\notify.wav"

# 3) Remove a previous installation of the same plugin to avoid version conflicts
dsh plugin --profile web remove dsh-desktop-notify

# 4) Install using the absolute path (quote paths that contain spaces)
dsh plugin --profile web add link:D:\Plugins\dsh-desktop-notify
```

Notes:

- `link:` is a symlink install: edits in the source directory take effect immediately, but the directory must not be moved or renamed afterwards; if it is, run `add` again.
- If the local directory has no `node_modules`, run `pnpm install` in it before a `link:` install (macOS needs `node-notifier` for terminal-notifier; Windows uses WinRT and usually works without it).
- To install a copy instead: `dsh plugin --profile web add file:D:\Plugins\dsh-desktop-notify` (pnpm installs dependencies too; later changes in the source directory are not picked up and require another `add`).
- The `dsh-desktop-notify-<version>.tgz` from the Releases page can also be installed directly: `dsh plugin --profile web add file:D:\Downloads\dsh-desktop-notify-<version>.tgz`.

### Option B: install straight from GitHub

No local clone required, one command:

```powershell
dsh plugin --profile web add github:HonestShine/dsh-desktop-notify
```

- To pin a release: `dsh plugin --profile web add github:HonestShine/dsh-desktop-notify#v4.1.1-rc.2` (stable: `#v4.1.0`)
- pnpm records the dependency as `github:HonestShine/dsh-desktop-notify#<commit sha>`; `dsh plugin` automatically adds packages that declare `dsh.bundle` to the profile's `dsh.profile.bundles`, so `cordis.patch.yml` does not need manual edits.
- The plugin has no build scripts; pnpm's `prepare` only installs dependencies (`node-notifier`), so the `allowBuilds` prompt normally does not appear.
- Requires Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` (the `node-notifier@12` engine requirement, declared under `engines` in `package.json`).

### Option C: install from npm

The package is published as `@honorshine/dsh-desktop-notify`; a prebuilt install skips the build-approval step:

```powershell
dsh plugin --profile web add @honorshine/dsh-desktop-notify
```

- To pin a version: `dsh plugin --profile web add @honorshine/dsh-desktop-notify@4.1.0`
- The npm package's `repository` field points back at this repository, so storefronts can link the two automatically.

### Notes

- **External lifecycle controller (Windows and macOS)**: close DSH, then install, update, repair or uninstall the notification integration as one recoverable transaction:

```powershell
# Run from an extracted checkout; the command is also installed as dsh-notify-lifecycle.
node bin/dsh-notify-lifecycle.js install --profile web --spec .\honorshine-dsh-desktop-notify-4.1.1-rc.2.tgz
node bin/dsh-notify-lifecycle.js uninstall --profile web
node bin/dsh-notify-lifecycle.js status --profile web
```

`--expected-version <version>` is optional for `install` and `update`. When provided, the controller refuses any other installed version and rolls back. When omitted, it prepares the payload from the version reported by the package installed through `dsh plugin add`.

The controller refuses to run while DSH is running. The one exception is the settings-page **Repair action protocol** action on macOS (`POST /desktop-notify/repair-macos`): it may run inside the open DSH process because it never changes package membership, and an unfinished journal still blocks it. On Windows the external controller installs the package, registers the owned `dshnotify:` protocol and verifies the result. On macOS it registers a per-user notification LaunchAgent: the controller pins a standalone Node runtime, the message agent and the bundled `terminal-notifier.app` in its state directory, then loads the job with `launchctl`. Without overrides, it finds the Node.js 22+ runtime bundled with DSH Desktop, otherwise tries the current non-Electron Node process, `node` on PATH and standard Homebrew/system locations. It likewise uses `DSH_BIN` when set, otherwise the DSH CLI bundled with the installed Desktop app, then `dsh` on PATH. An Electron app binary, including `DSH_NODE_EXECUTABLE`, is detected and rejected as the daemon runtime; set `DSH_NOTIFY_NODE` only when a nonstandard standalone Node.js 22+ executable is required. Each pinned helper is branded as DeepSeek Harness with the DSH icon, assigned the owned `com.honorshine.dsh-desktop-notify` bundle identifier and ad-hoc signed before it is published. The controller also installs a stable consent copy at `~/Applications/DSH Desktop Notify.app` so macOS can show the helper as a user-visible notification application. Existing bundles at that path are replaced only when their contents match a known managed generation; foreign or modified bundles are never overwritten.

Every install, update, repair and uninstall records a checksummed backup and a write-ahead journal before changing state. On macOS, updates and repairs validate plist content, file ownership and generation hashes, exchange the active generation, restart the managed job when needed and require an authenticated health response from the exact generation. Install and repair also restore a missing or outdated owned consent app at `~/Applications/DSH Desktop Notify.app`, verify its contents before publishing it, and back up the previous helper before replacing it; unknown or modified bundles are reported as a conflict. If a later step of installation or update fails, rollback restores the previous package, registration and any replaced helper, or removes a helper created by that failed transaction. Uninstall unregisters and verifies absence before removing the package through `dsh plugin`, then verifies both are gone. A failed step restores the previous package and registration; uninstall retries at most three times, restoring the prior working installation before each retry. An unrecognized or modified registration is never overwritten or removed. On macOS, rollback and retry revalidate ownership immediately before bootout and plist removal, so a concurrently replaced plist is preserved. The controller unregisters an owned helper from LaunchServices before replacing or deleting it; after a successful install, update, repair or completed recovery it unregisters inactive generation helpers, and uninstall unregisters the consent app and every owned generation helper before removing their files. Uninstall removes the consent app only when its contents match a managed helper, then removes only UUID-named regular generation or staging directories from the controller's generations directory and leaves unrelated entries intact. If the process is terminated mid-transaction, close DSH and run `node bin/dsh-notify-lifecycle.js recover` before retrying; recovery refuses to continue an unfinished transaction while DSH is running. Plain `dsh plugin add/remove` does not provide this cross-package transaction.
- The commands above use the `web` profile (the one `dsh web` boots). The desktop (Electron) `desktop` profile is managed by the application itself; the installed DSH 0.3.0-rc.5 CLI accepts `--profile desktop` after Desktop has initialized that profile. Use the app's built-in `plugin_manager` or that CLI to install the package; close DSH before running the external lifecycle controller for the LaunchAgent integration.
- **Notification service lifecycle**: while running, the plugin acquires a heartbeat-backed generation, deploys the stable PowerShell entry and its GUI-subsystem launcher to `%LOCALAPPDATA%\dsh-desktop-notify\protocol\v1`, and only then registers `HKCU\Software\Classes\dshnotify`. The registered `wscript.exe` command starts the launcher without a console window; it rejects non-canonical arguments and runs the entry with fixed hidden-window flags. Registration is serialized and refuses to overwrite a live different owner or a foreign/modified key or launcher. Official 4.0.0 console registration is recognized for verified migration. Disable first removes its generation lease, then asks the native broker to delete only the exact owned registry topology for that generation; modified or newer registrations are left untouched. Successful unregistration also removes the owned stable entry and launcher files, accepting only exact bytes or the same text with normalized line endings and preserving modified, foreign or reparse-point files. Cleanup deletes only protocol files whose bytes match the official package. State left by a force-killed process or power loss is not cleaned at the instant it happens: after its lease expires, the next acquire (startup, enable or repair) uses native compensation to remove stale generation heartbeats, orphaned inboxes and its own interrupted temporary files, while live owners and foreign, modified or reparse-point files still block takeover. Expired leases from crashed processes can be taken over.
- Do not remove the package with plain `dsh plugin remove` while DSH is stopped: it bypasses the lifecycle controller and leaves the externally registered protocol on Windows or the LaunchAgent on macOS behind. Use `dsh-notify-lifecycle uninstall` on both platforms. Direct `dsh plugin add/remove` is not a substitute for the lifecycle controller.
- The plugin writes into a profile and affects every session in it; disabling/uninstalling restores the native behavior.
- If the settings page does not appear after the first install, restart `dsh web` and press F5 again.

## Usage

### Permission approvals

1. Move focus away from the window (switch to another app or minimize it).
2. Trigger a tool action that needs approval.
3. The system notification shows Reject / Allow once; clicking either continues or rejects the tool immediately.
4. If you switch back to the DSH window, the notification is closed and the in-app approval panel takes over.

On Windows, approval notifications keep your current foreground window by default. You can answer from the notification or dismiss its body without switching away from what you are doing. Turn on **Focus DSH when clicking an approval notification** if you want a click to activate DSH instead. Both buttons still return their decision immediately; this option does not affect other notifications or macOS.

While the window is focused no notification appears and the native panel is used; the **interaction cue still plays** (see Sound below).

### Other reminders

- **Question reminder**: fires when the agent calls `ask_user_question`; the notification does not take over the Q&A, and clicking the body focuses the app.
- **Turn completion**: fires on the root session's `running → idle` transition. When the Host forwards `session/event`, the body uses the real `turn/end.reason` (completed / blocked / max-tokens / aborted / interrupted / error) plus a bounded summary of the last reply and the duration; otherwise it falls back to the 0.2.1 session-title copy.
- **Error reminder**: fires on the root session's `agent/error`; identical errors are deduplicated within 2 seconds, and the `idle` that follows an error within 5 seconds no longer adds a completion reminder.

### Sound

The plugin has two kinds of sound, configured separately.

**Notification sound** (turn completion / error reminders / notifications with callback buttons) is selected under Settings → Notifications → Notification sound:

- **System sound**: Windows uses `Notification.Default` (a system sound name can be set in the Notification sound group); macOS uses Bottle.
- **Built-in chime**: `assets/notify.wav`, an original two-tone chime played through the platform player.
- **Custom audio file**: an absolute path. Windows only supports `.wav`; macOS depends on `afplay`.
- **Silent**: no sound.

**Interaction cue** (approvals, questions/plan prompts and other interactions that need your reply) is configured separately in the Interaction cue group:

- By default plays the built-in `assets/alert.wav` (three rising short notes), clearly different from the notification chime;
- `custom` accepts a custom `.wav`; `none` silences it;
- **Not limited by window focus**: it also plays while the window is focused and the in-app approval panel is shown (the key difference from the notification sound);
- The same prompt rings at most once per 800 ms, so an approval and a question arriving together do not stack; on Windows the interaction toast is muted at the same time to avoid a double sound.

The Preview button plays the current mode once. A file-backed sound is a cue, not media: it is stopped after 8 seconds, and returning to the window stops it immediately (`POST /desktop-notify/silence`).

## Configuration

The configuration lives in the profile's `cordis.patch.yml` (written by the settings page), with entry id `desktop-notify`:

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Plugin master switch |
| `approval.enabled` | `true` | Take over permission approval notifications |
| `approval.onlyWhenHidden` | `true` | Take over only while the window is not focused |
| `approval.focusOnClick` | `false` | Windows: activate DSH when clicking the approval notification body or an action button; `false` returns the decision without changing foreground |
| `approval.timeoutSeconds` | `30` | Notification wait limit (5–300) |
| `events.question` | `true` | Question reminder |
| `events.turnEnd` | `true` | Turn-completion reminder |
| `events.errors` | `true` | Error reminder |
| `events.onlyWhenHidden` | `true` | Reminders only in the background |
| `sound.mode` | `bundled` | `system` / `bundled` / `custom` / `none` |
| `sound.file` | `""` | Absolute path to custom audio |
| `sound.systemName` | `""` | Windows/macOS system sound name override |
| `attention.enabled` | `true` | Play the interaction cue on approvals/questions only while DSH is the active window; background prompts use notification sound |
| `attention.mode` | `bundled` | Interaction cue source: `bundled` / `custom` / `none` |
| `attention.file` | `""` | Absolute path to a custom interaction cue |
| `windows.appId` | `""` | Optional manual Windows AppUserModelID; empty auto-reads the registered `DeepSeek Harness.lnk` |
| `windows.duration` | `long` | Windows toast display time (`short` / `long`); Windows may ignore it for toasts with buttons |
| `macos.customNotifierPath` | `""` | Deprecated on macOS; must be empty because the managed service uses its pinned helper |
| `macos.activateBundleId` | `""` | Bundle id passed to `terminal-notifier -activate`; empty auto-detects the hosting `.app` |
| `presence.staleSeconds` | `120` | Presence report expiry |
| `presence.idleSeconds` | `180` | Treat a focused window without input as away after this many seconds; 0 disables |

## Troubleshooting

### Windows notifications missing or buttons unresponsive

1. Open **Settings → System → Notifications** and make sure both the notification master switch and DeepSeek Harness notifications are on, and that Focus assist / Do not disturb is not blocking them.
2. The notification header should show **DeepSeek Harness** and the app icon. The plugin automatically reads the AppUserModelID of `DeepSeek Harness.lnk` in the Start Menu (created by the installer); if it shows the raw AUMID or the wrong icon, verify that shortcut exists, or set an AppUserModelID override under **Settings → Notifications → Advanced → Windows notification identity**.
3. Normally the plugin registers `dshnotify:` when enabled (and unregisters on disable/uninstall); if buttons stop working, use "Repair notification button protocol" in the plugin settings to re-register. The registration lives under `HKCU\Software\Classes\dshnotify` and invokes the stable per-user `%LOCALAPPDATA%\dsh-desktop-notify\protocol\v1\protocol-launcher.vbs` with the GUI-subsystem `wscript.exe`, not a script inside the replaceable plugin package. The launcher validates the canonical `dshnotify:` argument and starts the stable `protocol-entry.ps1` with a hidden PowerShell window.
4. Clicking a button starts the `wscript.exe` launcher, which hands the action to the entry and writes a JSON file into `%LOCALAPPDATA%\dsh-desktop-notify\actions`; the Host polls that directory while a button toast is pending. If no new file appears, check whether Windows blocks `wscript.exe` or security software blocks the custom protocol or its hidden PowerShell child. `GET /desktop-notify/debug` lists the most recent suppression reasons.
5. System sounds are played by the toast's `<audio ms-winsoundevent:...>`; built-in/custom sounds are played by `SoundPlayer`. If neither plays, check the system notification sound settings.

> Windows button callbacks depend on the Host process being alive; after the app quits, buttons in historical notifications are no longer processed. The protocol registration is written to the current-user registry and needs no administrator rights.

### macOS

- After installation or repair, allow **DeepSeek Harness** under **System Settings → Notifications**. On macOS 26, macOS may not show a permission prompt automatically; opening the consent app once from `~/Applications` can make it appear in the notification settings. Because updates can change the helper's ad-hoc signature, recheck this permission after an update. Upgrading from `4.1.0-rc.4` introduces a new bundle identifier (`com.honorshine.dsh-desktop-notify`), so macOS treats it as a new notifier and asks you to allow **DeepSeek Harness** again.
- The notification identity is DeepSeek Harness with the DSH desktop icon and its own `com.honorshine.dsh-desktop-notify` bundle identifier (see above), not the upstream terminal-notifier identity.
- Approval notifications carry **Reject** and **Allow once** buttons. terminal-notifier reports the exact clicked label on stdout, which the managed agent maps back to the corresponding action id; dismissal and timeout return no decision so DSH keeps its native approval panel. Action labels are bounded to 24 characters and at most three buttons are accepted.
- Install, update and repair maintain a stable consent bundle at `~/Applications/DSH Desktop Notify.app`, while the LaunchAgent executes the generation-pinned copy under `~/Library/Application Support/dsh-desktop-notify/lifecycle/v2`. A foreign or modified app at the consent path is refused instead of overwritten. Uninstall removes only an app whose contents match a managed helper. Owned helper registrations are removed from LaunchServices when replaced or deleted; successful install, update, repair or recovery also unregisters inactive generation helpers, and uninstall unregisters every owned helper path. macOS still owns the notification history and its settings record for a removed notifier.
- Click activation uses the bundle id read from the hosting `.app` (`Contents/Info.plist`); set `macos.activateBundleId` only when auto-detection is wrong.
- Notifications are delivered through the managed per-user LaunchAgent labelled `com.honorshine.dsh-desktop-notify.notification-service`. Register, repair, inspect or unregister it only with `dsh-notify-lifecycle`; direct plugin removal or deleting files under `~/Library/Application Support/dsh-desktop-notify` leaves a stale job.
- Use **Repair action protocol** on the settings status card after confirming when notification actions stop working or the managed service was stopped or removed. The action works while DSH remains open, refreshes LaunchServices registration for the consent app and active generation helper, and restarts or rebuilds the owned LaunchAgent when needed. It refuses when a lifecycle journal is unfinished; finish that recovery first. If permission was reset, allow **DeepSeek Harness** again in System Settings afterwards.
- The service stores its pinned runtime, helper and owner-only credential under `~/Library/Application Support/dsh-desktop-notify/lifecycle/v2`; it does not source executables from the replaceable plugin package. Notifications fail closed when the service is absent, degraded, unregistered or has a mismatched generation. They do not silently launch a temporary terminal-notifier process.
- `macos.customNotifierPath` is not supported by the managed service. Clear it to use notifications.
- The macOS implementation is exercised by platform-specific unit and simulated-controller tests and by local installation on macOS. The automated macOS suite covers interactive helper outcomes, authenticated protocol v2 delivery, helper branding and signing, optional expected-version installation and update, helper replacement rollback, removal of a helper created by a failed install, consent-bundle restoration/conflict handling, LaunchServices registration and cleanup after repair/completed recovery, in-app repair while the host is running (healthy, stopped LaunchAgent and missing service), refusal to recover an active journal while DSH is running, preservation of a foreign plist during rollback and preservation of unrelated generation-cache entries during uninstall.

## Architecture

- **Host plugin** (`index.js`): registers the Cordis Service `desktopNotify`; listens for `approval/request` (`prepend + global`), `user-questions/request`, `tool/ptc-dispatch-start|dispatch`, `agent/status`, `agent/error`, `agent/disposed` and the read-only `session/event` stream (turn-end reason + reply text, with a bounded per-session cache); Windows uses `lib/winrt.js` (WinRT toast + protocol callback + `assets/resolve-aumid.ps1` for the notification identity), macOS uses `lib/macos-service.js` (authenticated loopback transport to `assets/macos-notification-agent.mjs`) and `lib/macos.js` (bundle-id detection); `lib/sound.js` plays the notification sound and the interaction cue (two independent `SoundPlayer` instances); `lib/presence.js` tracks multi-window focus. The interaction cue plays only while a fresh client reports DSH focused and is controlled by `attention.enabled` and `attention.mode`; in the background, prompts use a notification with the configured notification sound. Approval, question-waterfall and programmatic question events share an 800 ms throttle, and question dedupe runs before cueing.
- **Notification service** (`assets/macos-notification-agent.mjs`): the per-user agent accepts only bounded, timestamped, HMAC-authenticated requests on an ephemeral loopback port with single-use IDs. It maps validated notification payloads to a fixed executable and argv with no shell or caller-selected flags, bounds concurrent helper processes and removes only its own readiness record. Its credential is a random 32-byte file readable only by the user. The controller (`lib/macos-lifecycle.js`) owns launchd registration; observers and the plugin never call `launchctl` or modify the plist directly.
- **Client plugin** (`client.js`): always reports window focus, idle time and locale; registers the settings page under `settings.section`, reads and writes Host configuration through `ctx.configForms.get('desktop-notify')`, and uses same-origin `/desktop-notify/*` routes for testing, preview, status, diagnostics and Windows/macOS registration repair. 0.2.2+ registers the native `settings.section.icon`; 0.2.0/0.2.1 use a DOM patch (`data-shortcut-modal="settings"` + a label `<span>`) and keep the shell's default gear if it fails.
- **HTTP routes**: `/desktop-notify/status|health|presence|test|preview-sound|preview-attention|open-notification-settings|repair-windows|repair-macos|debug|report|silence`, all gated by `ctx.connection.requestRejection(req)`, JSON body limited to 16 KiB.
- **Windows action flow**: `assets/winrt-toast.ps1` shows the toast; clicking `<action activationType="protocol" arguments="dshnotify:?token=<generation>.<token>&decision=...">` invokes the stable entry. It accepts only canonical UUIDs and bounded decisions for the currently registered generation, writes one new bounded intent file in that generation's private inbox, and never executes or decodes URI data. The owning notifier accepts it only for a currently pending button and deletes it after the first claim; replays, expired generations, timeouts and unknown tokens are ignored.
- **Approval coordination**: pending approvals are delegated back to the native panel only while an active Client exists; without a Client the notification buttons are required, with a hard 2-minute cap that closes them as `unavailable`.
- **No DSH core changes**: `app.asar`, Electron main/preload are untouched and no IPC is added.

## Development

```powershell
pnpm install
node --check index.js
node --check client.js
node test/unit.test.js          # run node:test directly (do not use --test spawn under a sandbox)
node scripts/winrt-probe.mjs 300   # Windows: real WinRT toast + protocol button callback
node scripts/winrt-probe.mjs 300 --auto  # Windows: same, but simulate the button click through the stable entry
node scripts/notify-probe.mjs 300  # macOS: terminal-notifier probe
node scripts/make-chime.mjs        # regenerate assets/notify.wav and assets/alert.wav
```

> The probes normally wait for you to click a button; `--auto` simulates that click through the same registered PowerShell entry. Under the restricted DSH sandbox child processes / registry writes may be blocked, so run them in a normal terminal or an elevated sandbox. The host process is not affected by that sandbox at runtime. Disable the plugin before running `winrt-probe.mjs` so only the probe owns the generation.

## Inspiration

The bell icon, idle-away detection and session-title body are interactions inspired by the open-source project [dsh-notify-me](https://github.com/chromoany/dsh-notify-me) (MIT). This project borrows interaction and implementation ideas only; the code is an independent implementation, and the two have different positioning:

- dsh-notify-me is mostly browser-layer and its desktop approval notifications carry no buttons; this plugin keeps both approvals and notifications in the Host, so Windows notifications carry Reject / Allow once and return the result through a custom protocol.
- Not yet included but worth considering: per-session mute, external push (Discord / Bark / Gotify / Feishu / ServerChan / WxPusher / Webhook), host-side fallback when the page is closed, notification title markers (🔔 / ✅).
- Navigation icon: 0.2.2+ uses the native `settings.section.icon`; 0.2.0/0.2.1 can only use a DOM patch and fall back to the default gear if the host structure changes.

## Known limitations

- macOS delivery still uses the bundled terminal-notifier 3 binary. Installation and repair brand its copied bundle as DeepSeek Harness with the DSH desktop icon, assign it the owned `com.honorshine.dsh-desktop-notify` bundle identifier and ad-hoc sign it. Notification permission is tied to the signed helper, so macOS may require you to allow **DeepSeek Harness** in System Settings before notifications appear, including after an update. Installation and repair maintain `~/Applications/DSH Desktop Notify.app` for this consent; if notifications stop after that helper is deleted or modified, repair or reinstall the integration. Removing the integration does not erase macOS's own notification history.
- Windows uses WinRT plus a custom protocol; the first registration writes `HKCU\Software\Classes\dshnotify` with the system GUI `wscript.exe` launcher. If security software blocks `wscript.exe` or the hidden system PowerShell child, button callbacks are unavailable. A foreign or modified registration or launcher is reported as a conflict and is never overwritten or deleted.
- Windows custom audio only supports WAV; system sound names must start with `Notification.`.
- Action labels are sanitized (`,`, `;` and a leading `-` are removed; max 24 characters); action ids keep only letters, digits, `_` and `-`; at most 3 buttons.
- Concurrent approvals: only one is taken over; the rest go to the in-app panel.
- Bell icon: 0.2.2+ uses the native slot; 0.2.0/0.2.1 use a DOM patch and silently fall back to the default gear if DSH changes the settings structure; notifications are unaffected.
- Idle detection starts when the page loads; if the page just loaded and the user is already away, the first reminder can be up to one threshold (default 180 s) late.
- Configuration changes reload the Host plugin; in-flight notifications are closed and pending approvals are delegated back to the panel.
- The richer completion copy depends on `session/event` being forwarded to the Host plugin; when it is not, the reminder falls back to the session-title copy (0.2.1 behaviour).
- A file-backed notification sound is capped at 8 seconds and stopped when the window regains focus; this is a cue, not a media player.
- No notification center/history; nothing is re-sent after the app quits.

## Versioning & releases

- Version history: [CHANGELOG.md](CHANGELOG.md) (English). Chinese translation: [docs/CHANGELOG.zh-CN.md](docs/CHANGELOG.zh-CN.md).
- Releases: GitHub Releases (since `v0.1.0`); the package is also published to npm as `@honorshine/dsh-desktop-notify`.
- Prereleases (`-rc.N`) are distributed only as GitHub prereleases with preview artifacts and are never published to npm; npm receives stable versions only.

## Documentation

- English introduction: this file (`README.md`).
- Chinese introduction: [docs/README.zh-CN.md](docs/README.zh-CN.md).

## License

Plugin code is MIT. Runtime dependencies:

- [node-notifier](https://github.com/mikaelbr/node-notifier) — MIT
- SnoreToast (bundled with node-notifier) — LGPL-3
- terminal-notifier (bundled with node-notifier) — MIT

`assets/notify.wav` and `assets/alert.wav` are synthesized by `scripts/make-chime.mjs`; no third-party audio copyright applies.
