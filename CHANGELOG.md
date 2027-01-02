# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

Chinese translation: [docs/CHANGELOG.zh-CN.md](docs/CHANGELOG.zh-CN.md).

## [4.2.0-rc.1] - 2027-01-02

Preview release candidate: documentation-only cleanup on top of `4.1.1`. This prerelease is distributed through GitHub Releases only and is not published to npm.

### Changed

- Simplified the compatibility section of `README.md` and `docs/README.zh-CN.md` to a single supported-DSH range line; removed the per-version compatibility table and adaptation notes from the user-facing docs. The supported range remains `>=0.2.0-rc.2 <0.5.0-0`, matching `engines.dsh` and the plugin market label.
- Removed or simplified incidental per-version implementation notes in both READMEs while keeping the documented behavior.
- Package and lifecycle CLI version are `4.2.0-rc.1`.

### Verification

- Re-checked the support floor: DSH `0.1.7-rc.1` and `0.1.7-rc.2` already expose `approval/request`, `user-questions/request`, `configForms` and `settings.section`, but their gateway has no `hasLiveClient`; the plugin's approval delegation needs that API, which first appears in DSH `0.2.0-rc.2`. Earlier versions therefore do not qualify as fully supported, so the declared range and market label are unchanged.
- Isolated runtime boot check with DSH `0.1.7-rc.1` loaded the plugin host service and returned HTTP 200 on `/desktop-notify/status` and `/desktop-notify/health` (Windows protocol registration was blocked only by the DSH sandbox). `0.2.0-rc.2` and later provide `hasLiveClient`.
- Syntax checks pass. On Windows, the existing unit (67 tests, 1 skipped), attention (13 tests, 1 skipped) and macOS contract (43 tests, 1 skipped) suites also pass. No runtime code changed; see `4.1.1` for the full test record.

## [4.1.1] - 2026-12-27

Stable release: consolidates the `4.1.1` preview line (`4.1.1-rc.1` and `4.1.1-rc.2`). Published to GitHub Releases and npm as `@honorshine/dsh-desktop-notify@4.1.1`.

### Compatibility

- Adapted to DeepSeek Harness `0.4.0-rc.1` (2026-12-26) on Windows. The plugin-facing `approval/request` and outcome vocabulary, `user-questions/request`, `agent/status|error|disposed`, `session/event`, `sessionTitle.get`, `typertGateway.hasLiveClient`, web-server route admission, `configForms` and `settings.section` contracts are unchanged versus `0.4.0-alpha.1`; no Windows runtime code changes were required.
- Upstream `0.4.0-rc.1` changes that do not alter the plugin integration include replacing `agent/request-error` with `agent/request-finish`, the Agent/SubAgent refactor, type-only import moves, and `AgentLoop.create` removal. Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`; peer ranges already cover `0.4.0-rc.1`'s Cordis `4.3.0`, Schemastery `3.21.0` and Node `^24.22.3 || >=26.13.1`. Supported platforms remain Windows and macOS only (Linux is unsupported; DSH Web is not a target).

### Fixed

- Send the active DSH profile from `ctx.get('profileContext')?.name` to the managed macOS notifier. The in-app **Repair action protocol** flow previously fell back to `desktop` unless `DSH_PROFILE` was exported; `dsh web` can run the `web` profile without exporting it, so repair could fail with `not-installed`. `DSH_PROFILE` and then `desktop` remain as fallbacks. Added a regression test constructing the real service with a `web` profile context.

### Verification

- Syntax checks pass. On Windows, all applicable automated tests pass: 67 unit tests (1 skipped), 13 attention tests (1 skipped), 43 macOS contract tests (1 skipped) and 26 native Windows lifecycle tests; 3 platform-specific tests are skipped.
- Real-machine Windows check on 2026-12-27: the actual WinRT toast transport displayed a test notification with the **DeepSeek Harness** header. The native Windows lifecycle suite exercises protocol registration, action callbacks and uninstall.
- macOS validation recorded for `4.1.1-rc.2`: the plugin loads in the official npm-distributed DSH `0.4.0-rc.1` host on macOS 26.7.5 (x64); the status route reported a healthy managed LaunchAgent, the installed helper accepted a test notification, and `POST /desktop-notify/repair-macos` returned HTTP 200 in an isolated `web` profile without `DSH_PROFILE`. The 123 applicable tests passed. A packaged macOS x64 DSH `0.4.0-rc.1` desktop app was not available, so runtime validation used the npm-distributed backend.
- The generated `honorshine-dsh-desktop-notify-4.1.1.tgz` matches the `v4.1.1` tag content. Published to GitHub Releases and npm.

## [4.1.1-rc.2] - 2026-12-27

Preview release candidate: macOS compatibility validation and an active-profile repair fix for DeepSeek Harness `0.4.0-rc.1`, on top of `4.1.1-rc.1`. This prerelease is distributed through GitHub Releases only and is not published to npm.

### Fixed

- Send the active DSH profile from `ctx.get('profileContext')?.name` to the managed macOS notifier. The in-app **Repair action protocol** flow previously fell back to `desktop` unless `DSH_PROFILE` was exported. `dsh web` can run the `web` profile without exporting that variable, so the repair route failed with `not-installed` even though the plugin was installed and loaded. `DSH_PROFILE` and then `desktop` remain as fallbacks.
- Add a regression test that constructs the real service with a `web` profile context and verifies the macOS repair controller receives that profile and `allowWhileRunning: true`.

### Compatibility and verification

- Re-audited the plugin-facing DSH `0.4.0-rc.1` contracts on macOS. The plugin loads in the official npm-distributed `0.4.0-rc.1` host on macOS 26.7.5 (25G450), x64. Its status route reports the healthy managed LaunchAgent, and the installed helper accepts a test notification.
- Installed the generated `honorshine-dsh-desktop-notify-4.1.1-rc.2.tgz` into the isolated `web` profile of a real DSH `0.4.0-rc.1` host with isolated `HOME` and `DSH_HOME`. After the fix, `POST /desktop-notify/repair-macos` with `confirm: true` returns HTTP 200 without `DSH_PROFILE` being set, reporting a successful no-op repair for the healthy generation.
- All 123 automated tests applicable on macOS pass: 67 unit tests, 13 attention tests and 43 macOS contract tests. The 26 Windows-native lifecycle tests are skipped on macOS and were not re-run on Windows in this session. Syntax checks and `git diff --check` pass.
- A packaged macOS x64 DSH `0.4.0-rc.1` desktop app was not available for validation: the upstream GitHub release lists no assets and the public x64 DMG URL still resolves to the previous `0.3.0-rc.5` build. Runtime validation therefore used the official npm-distributed DSH `0.4.0-rc.1` backend on this Mac, not a newly packaged Desktop app. Repeat app-bundle-level validation once that artifact is available.
- Package and lifecycle CLI version are `4.1.1-rc.2`; GitHub prerelease only, with no npm publication. The stable `4.1.0` release and existing npm `latest` remain unchanged.

## [4.1.1-rc.1] - 2026-12-27

Preview release candidate: DeepSeek Harness `0.4.0-rc.1` compatibility for the Windows target, on top of the stable `4.1.0` release. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm.

### Compatibility

- Audited against DeepSeek Harness `0.4.0-rc.1` (2026-12-26) for the Windows desktop target. The plugin-facing `approval/request` and outcome vocabulary, `user-questions/request`, `agent/status|error|disposed`, `session/event`, `sessionTitle.get`, `typertGateway.hasLiveClient`, web-server route admission, `configForms` and `settings.section` contracts are unchanged versus `0.4.0-alpha.1`, and no Windows runtime code changes were required.
- Upstream `0.4.0-rc.1` changes that do not alter the plugin integration include replacing `agent/request-error` with `agent/request-finish`, the Agent/SubAgent refactor, type-only import moves, and `AgentLoop.create` removal (replaced by `ctx.agents.create`). The plugin already uses `EventOptions` objects, colon-free service keys and the `settings.section.icon` / optional `configForms` contracts; its `agent.session.header.parentSession` and `cwd` fields are unchanged.
- Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` and `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`. These already cover `0.4.0-rc.1`'s Cordis `4.3.0`, Schemastery `3.21.0` and Node `^24.22.3 || >=26.13.1` (the plugin's existing Node range is `^22.22.2 || ^24.15.0 || >=26.0.0`).
- Supported platforms remain Windows and macOS only (Linux is unsupported; DSH Web is not a target). This release's verification is Windows-only; the macOS lifecycle path was not changed or re-verified on macOS hardware.
- Package and lifecycle CLI version are `4.1.1-rc.1`; prereleases are distributed through GitHub Releases only and are never published to npm. The stable `4.1.0` release, existing `v4.1.0-rc.*` preview tags and npm `latest` remain unchanged.

### Verification

- Syntax checks pass for `index.js`, `client.js`, all `lib/*.js`, `assets/macos-notification-agent.mjs` and `bin/dsh-notify-lifecycle.js`.
- On Windows, all applicable automated suites pass: 66 unit tests, 12 attention tests, 42 macOS contract tests and 26 native Windows lifecycle tests; 2 platform-specific tests are skipped. The native Windows lifecycle suite requires an unconfined host.
- Live validation against a DSH `0.4.0-rc.1` desktop host was not performed in this session; the locally installed DSH remains `0.3.0-rc.5`. The compatibility conclusion is based on the source audit and the Windows test suites above.
- The generated `honorshine-dsh-desktop-notify-4.1.1-rc.1.tgz` matches the `v4.1.1-rc.1` tag content. GitHub prerelease only; no npm publication.

## [4.1.0] - 2026-12-25

Stable release: consolidates all changes from the `4.1.0` preview line (`4.1.0-rc.1` through `4.1.0-rc.7`). Published to GitHub Releases and npm as `@honorshine/dsh-desktop-notify@4.1.0`.

### Compatibility

- Audited against DeepSeek Harness `0.4.0-alpha.1` (2026-12-23). Plugin-facing event, approval/question request, settings and route contracts are unchanged versus `0.3.0-rc.5`; no runtime code changes were required for the upstream update.
- Host requirement is `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`; peer ranges are `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` and `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`.
- Supported platforms are Windows and macOS only (Linux is unsupported; DSH Web is not a target).
- The package and lifecycle CLI version are `4.1.0`.

### Included

- **Focus-free Windows approval decisions**: clicking the notification body or Reject / Allow once returns the decision without taking focus by default; `approval.focusOnClick` opts into activating DSH. Live Loader volatile configuration updates now reach the running service.
- **Windows protocol lifecycle hardening**: startup compensation after a force-killed process or power loss, explicit repair and bounded transient retries, teardown waiting for unregistration, verified migration from the official launcher, cleanup of owned stable entry and launcher files, and preservation of foreign or modified files.
- **Managed macOS notifications and lifecycle controller**: generation-pinned LaunchAgent helper, pinned Node runtime and helper, stable consent app at `~/Applications/DSH Desktop Notify.app`, notification action callbacks over authenticated protocol v2, DeepSeek Harness branding with the owned `com.honorshine.dsh-desktop-notify` bundle identifier, LaunchServices cleanup, and transactional install/update/repair/uninstall with journal, rollback and recovery.
- **macOS settings repair**: the Notifications settings page can open system notification settings and, after confirmation, call `POST /desktop-notify/repair-macos` to refresh LaunchServices registrations and repair a stopped or missing owned LaunchAgent while DSH remains open.
- **macOS lifecycle fixes**: optional `--expected-version`, the shared `LifecycleError` error vocabulary, fail-closed host-running detection, LaunchServices cleanup after repair and completed recovery, and consent/helper ownership and rollback handling.

### Verification

- Syntax checks pass for `index.js`, `client.js`, all `lib/*.js`, `assets/macos-notification-agent.mjs` and `bin/dsh-notify-lifecycle.js`.
- On this Windows host, all applicable automated tests pass: 66 unit tests, 12 attention tests, 26 native Windows lifecycle tests and 42 macOS contract tests; 2 platform-specific tests are skipped on Windows.
- macOS runtime validation was performed on macOS 26.7.5 (25G450), x64 during the 4.1.0 preview line (rc.4–rc.7): real LaunchAgent and LaunchServices registration, notification delivery, approval action callbacks, lifecycle install/update/repair/uninstall, and in-app macOS notification registration repair. The stable runtime code is identical to rc.7; see the preview entries for details.

## [4.1.0-rc.7] - 2026-12-25

Preview release candidate: adds in-app macOS notification registration repair on top of `4.1.0-rc.6`. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm.

### Added

- Add a macOS **Repair action protocol** button beside **Open system notification settings**. Like the Windows action, it asks for confirmation before calling `POST /desktop-notify/repair-macos`. The authenticated route requires `confirm: true`, returns structured errors, and forwards to `ManagedMacNotifier.repairProtocol()`.
- Allow the internal macOS repair path to run while DSH Desktop is open. It still takes the lifecycle lock, refuses an unfinished journal or foreign registration, and never changes package membership. It refreshes LaunchServices registration for the consent app and active generation helper, and can restart a stopped LaunchAgent or recreate a missing owned plist from the installed package and generation cache.
- Update the macOS settings copy to describe the owned DeepSeek Harness notification identity instead of `terminal-notifier`.

### Compatibility

- The in-app repair action requires macOS and a managed installation; the CLI lifecycle guard for install, update, uninstall and recover is unchanged. The existing `POST /desktop-notify/repair-windows` contract is unchanged.
- Package and lifecycle CLI version are `4.1.0-rc.7`. GitHub preview publication and npm publication remain separate; no push or publication is part of this local verification.

### Verification

- All 122 automated tests applicable on macOS pass: 67 unit tests, 12 attention tests and 43 macOS contract tests. The 26 Windows-native lifecycle tests are skipped on macOS and were not re-run on Windows in this session. Syntax checks and `git diff --check` pass. New tests cover the in-app repair path while the host is running, LaunchServices refreshes, and missing or stopped LaunchAgent repair; the macOS route test covers confirmation, forwarding, structured failure and method rejection.
- Installed the packed rc.7 artifact into the daily DeepSeek Harness Desktop profile on macOS 26.7.5 (25G450), x64. The plugin manager reported the plugin active and the settings slot present. Calling the installed package's `ManagedMacNotifier.repairProtocol()` while Desktop was running succeeded for a healthy service, for a LaunchAgent stopped with `launchctl bootout`, and for a missing owned plist; the last rebuilt the plist from the installed package. Each resulting status reported healthy and loaded with generation `fcddbd46-e0b6-4d06-865b-ee288345462a`; the helper responded to a protocol-v2 ping and LaunchServices listed the consent app plus the active generation helper.
- The automated UI host did not have Screen Recording permission, so the rendered settings page and live HTTP click were not visually captured in this session; the client slot was active, the packaged client contains the new control, and the route/controller chain was exercised through automated tests and the installed package's public repair method.

## [4.1.0-rc.6] - 2026-12-25

Preview release candidate: macOS lifecycle entrypoint, rollback and cleanup corrections on top of `4.1.0-rc.5`. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm.

### Fixed

- Allow `install` and `update` to omit `--expected-version`. When supplied, the explicit version is still enforced and a mismatch rolls back. Otherwise the controller prepares the payload from the version reported by the package installed by `dsh plugin add` instead of rejecting a first install or comparing against the previous version on update.
- Share the same `LifecycleError` class between the Windows and macOS lifecycle controllers so the CLI reports specific error codes such as `host-running`, `version-missing` and `wrong-installed-version` instead of collapsing them to `unexpected-error`. A failed `/bin/ps` host probe now fails closed as host-running rather than escaping as an unexpected error.
- Finish LaunchServices cleanup after a successful repair and after recovery of a transaction that had already reached its `completed` commit point. Install and update already unregistered inactive generation helpers; repair and completed recovery now do the same. A transaction interrupted before commit still rolls back, and an interrupted uninstall still completes under its original recovery rules.

### Verification

- All 119 automated tests applicable on macOS pass: 66 unit tests, 12 attention tests and 41 macOS contract tests. The 26 Windows-native lifecycle tests are skipped on macOS and were not re-run on Windows in this session. Syntax checks and `git diff --check` pass.
- Re-ran the lifecycle matrix on macOS 26.7.5 (25G450), x64, Node.js 26.15.1 using the packed rc.6 artifact, a real per-user LaunchAgent, real `launchctl`, real LaunchServices registrations and actual notifications with isolated `HOME`/`DSH_HOME` state. The matrix covered install with and without an explicit expected version, status, update, healthy repair, repair after bootout and after plist removal, wrong-version rollback, uninstall while loaded and while stopped, terminal recovery, reinstall and another uninstall. Notifications delivered after install, update, both repairs and rollback. After final uninstall, the LaunchAgent/plist, consent app, generation helpers and owned LaunchServices paths were absent. The daily rc.5 LaunchAgent was temporarily stopped during isolated cases and restored healthy and unchanged afterwards.
- Exercised real interruption with `SIGKILL` during update: a kill after `registration-confirmed` rolled back to the original generation and package, while a kill after the `completed` commit point was recovered by unregistering the old helper without rolling back. The CLI `status` and terminal `recover` paths succeeded on the daily profile; while Desktop was running, every mutating CLI verb refused with `host-running` and made no change. The mutating lifecycle methods were exercised through the public controller because that guard correctly blocks them while the Desktop host is active.

## [4.1.0-rc.5] - 2026-12-25

Preview release candidate: macOS notification identity and cleanup fix on top of `4.1.0-rc.4`. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm.

### Fixed

- Give every managed helper its own `com.honorshine.dsh-desktop-notify` bundle identifier instead of sharing the upstream `fr.julienxx.oss.terminal-notifier` identifier. macOS caches notification names and icons by bundle identifier; the shared identity could leave **System Settings → Notifications** showing `terminal-notifier` or the old icon even when a notification rendered the new DeepSeek Harness branding. Upgrading from `4.1.0-rc.4` makes macOS treat the helper as a new notifier, so allow **DeepSeek Harness** again.
- Unregister owned helper bundles from LaunchServices before replacing or deleting them, register the adopted consent bundle, and unregister inactive generation helpers after a successful install, update, repair or recovery. Rollback re-registers restored helper bundles. This prevents the plugin from leaving stale helper registrations behind when generations are replaced or removed. macOS still owns notification history and settings records for removed apps.

### Verification

- All 114 automated tests applicable on macOS pass: 66 unit tests, 12 attention tests and 36 macOS contract tests. The 26 Windows-native lifecycle tests are skipped on macOS and were not re-run on Windows in this session. Syntax checks and `git diff --check` pass.
- On macOS 26.7.5 (25G450), x64, upgraded the daily DSH Desktop profile from the packed rc.4 artifact to the packed rc.5 artifact. The new LaunchAgent became healthy with the new bundle identifier and a valid ad-hoc signature, a real notification was delivered, and the new helper reported `authorization authorized`. After cleanup, NotificationCenter refresh and user approval of the new identity, System Settings showed a single **DeepSeek Harness** row with the DSH icon; the old `terminal-notifier` and duplicate rows were gone.

## [4.1.0-rc.4] - 2026-12-25

Preview release candidate: the first macOS-native adaptation and validation on top of `4.1.0-rc.3`. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm.

### Added

- Support approval actions in the managed macOS notification path. Notification protocol v2 carries up to three normalized action ids and their original labels over the authenticated local socket; the agent passes validated `-action` and timeout arguments to the pinned `terminal-notifier` helper and maps its `@ACTIONCLICKED` stdout callback back to the action id. Timeout, dismissal and permission errors return no decision, so DSH keeps its native approval panel.
- Install and repair maintain a user-visible consent bundle at `~/Applications/DSH Desktop Notify.app`. On macOS 26, permission was denied when the bundled helper ran from an unregistered path; after the helper was registered in `~/Applications` and allowed in System Settings, notifications worked from the generation-pinned copies sharing its bundle id. The lifecycle controller therefore maintains this stable copy separately from the pinned generation. It adopts only known managed contents and never overwrites or removes a foreign or modified app.
- Brand each pinned helper and the consent app as `DeepSeek Harness`, replace its icon with the DSH desktop icon, and ad-hoc sign the result from the lifecycle controller while preserving the terminal-notifier bundle identifier. Updates and repairs back up and verify the previous helper before replacement; failed install/update cleanup restores it or removes a helper newly created by that transaction.

### Behavior and compatibility

- Keep the generation-pinned LaunchAgent helper, authenticated protocol, ownership checks and rollback boundaries from `4.1.0-rc.3`. Interactive requests are limited to the helper's wait budget; a 5-second socket timeout no longer cuts off an interactive wait after its request has been authenticated. Action outcomes are read after the child closes so buffered stdout cannot lose the clicked label.
- Wait up to 60 seconds for a newly bootstrapped macOS agent to become healthy. Real first launch exceeded the former one-second wait, which incorrectly triggered rollback.
- Resolve an ordinary Node runtime and DSH CLI automatically from the current DSH Desktop installation, so lifecycle commands also work when invoked with the Electron executable. The standalone bundled Node runtime is selected instead of Electron; `DSH_NOTIFY_NODE` and `DSH_BIN` remain explicit overrides.
- Persist consent-helper ownership and backups in the write-ahead journal so a failed install or update restores the previous owned helper or removes a helper created by that transaction. Recovery and retry remain available after an interrupted operation and keep refusing to continue while DSH is running.
- Use `path.win32` for Windows asset locations so the Windows path logic and its tests also work on macOS. Windows runtime behavior is unchanged.
- DeepSeek Harness compatibility ranges and public notification config contracts are unchanged from `4.1.0-rc.3`. Package and lifecycle CLI version are `4.1.0-rc.4`; formal releases and npm publication remain separate from preview candidates.

### Verification

- All 113 automated tests applicable on macOS pass: 66 unit tests, 12 attention tests and 35 macOS contract tests. The 26 Windows-native lifecycle tests are skipped on macOS and were not re-run on Windows in this session. Syntax checks pass for `index.js`, `client.js`, all `lib/*.js`, `assets/macos-notification-agent.mjs` and `bin/dsh-notify-lifecycle.js`.
- Real macOS 26.7.5 (25G450), x64, Node.js 26.15.1 verification used a packed rc.4 artifact and an isolated DSH profile: the packaged helper was installed into a real LaunchAgent, status became healthy, a real update installed the branded helper, and uninstall removed the registration, package and helper. The consent app's display name, icon and ad-hoc signature matched the packaged helper, and its visible notification was observed after the host permission denial and System Settings authorization.
- On that isolated host, a real approval notification's click on **Reject** returned `{reason: "action", actionId: "DENY", label: "拒绝"}`; the interactive timeout returned `{reason: "timeout"}` after about 5.4 seconds, and repair detected the healthy installation and skipped. Running the lifecycle under DSH's Electron executable also resolved the bundled Node.js 24.22.3 runtime and DSH CLI 0.3.0-rc.5 automatically.
- Installed the rc.4 package into the daily DeepSeek Harness Desktop profile, where it loaded and was enabled, and verified its healthy real LaunchAgent, protocol v2 ping and non-interactive notification delivery. For real DSH approval acceptance, DSH was unfocused and a read-only command required approval; the macOS notification appeared and clicking **Allow once** returned the decision to DSH, allowing the command to run. The daily Desktop **Reject** button path was not exercised separately; rejection is covered by the automated contract and isolated-host checks.

## [4.1.0-rc.3] - 2026-12-24

Preview release candidate: adds DeepSeek Harness `0.4.0-alpha.1` compatibility on top of the preview changes in `4.1.0-rc.1`/`4.1.0-rc.2`. This prerelease is distributed through GitHub Releases with preview artifacts and is not published to npm. It supersedes the unpublished `4.1.0-rc.2` candidate.

### Compatibility

- Audited against DeepSeek Harness `0.4.0-alpha.1` (2026-12-23). The 844-commit increment keeps the plugin-facing event, approval/question request, settings and route contracts unchanged versus `0.3.0-rc.5`; no runtime code changes were required. Notable upstream changes are workflow tool removal, Agent/SubAgent lifecycle refactoring, Cordis listener-option migration to `EventOptions` objects only, and associated service keys using `:`.
- Host requirement is widened to `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`. Peer ranges now include the prerelease versions vendored by alpha.1: `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` and `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0` (alpha.1 vendors cordis 4.2.2-alpha.3 and schemastery 3.20.2-alpha.3).
- Supported platforms remain Windows and macOS only (Linux is unsupported; DSH Web is not a target). macOS behavior remains contract-tested with a simulated `launchctl` and has not been verified on real Mac hardware.
- Package and lifecycle CLI version are `4.1.0-rc.3`; prereleases are distributed through GitHub Releases only and are never published to npm.

### Verification

- Syntax checks pass for `index.js`, `client.js`, all `lib/*.js` and `bin/dsh-notify-lifecycle.js`. The fast suites pass: 65 unit tests, 12 attention tests and 19 macOS contract tests (96 total). The 37 native Windows lifecycle tests require an unconfined host and were not re-run in this adaptation session.

## [4.1.0-rc.2] - 2026-12-24

Preview release candidate. Not published yet to GitHub Releases or npm. It supersedes the unpublished `4.1.0-rc.1` candidate.

### Added

- Add startup compensation for Windows protocol state left by a force-killed process or power loss. On the next acquire after the previous lease expires, the native broker clears stale generation heartbeats, orphaned inboxes and its own interrupted temporary files before ownership is registered. This is recovery on a later startup, enable or repair, not an asynchronous action at the instant a process dies.
- Harden the macOS lifecycle controller: active-journal recovery now refuses to continue while DSH is running and leaves the journal and prepared generation untouched. Rollback and uninstall retries revalidate that the managed LaunchAgent and plist are still owned before bootout or removal, preserving a concurrently replaced foreign plist. Successful uninstall cleans only UUID-named regular generation or interrupted staging directories and leaves unrelated generation-cache entries intact.

### Behavior and compatibility

- Compensation preserves the existing ownership boundary: a live owner remains a conflict, and foreign, modified or reparse-point handlers are never overwritten or removed. Only files with the exact current or known released bytes are reclaimable; a partial uninstall with no remaining ownership record still removes those verified owned bytes.
- Normal disable, explicit repair after a failed registration, transactional rollback and uninstall keep their existing behavior. Package and lifecycle CLI version are `4.1.0-rc.2`; formal releases and npm publication remain separate from preview candidates.
- macOS hardening is covered only by simulated contract tests on the Windows development host and has not been tested on real Mac hardware.

### Verification

- All 133 automated tests pass after the final changes, including native Windows tests that force-kill a child coordinator and verify cleanup by the next process, clean an expired simulated power-loss generation, preserve live owners and foreign or modified files, and cover normal unregister, failed repair recovery and transactional rollback. macOS coverage includes 19 simulated contract tests and remains automated simulation only; the added cases cover refusal to recover while DSH is running, preservation of a foreign plist during rollback and preservation of unrelated generation-cache entries during uninstall.

## [4.1.0-rc.1] - 2026-12-23

Preview release candidate. Not published yet to GitHub Releases or npm.

### Added

- Add `approval.focusOnClick` (default `false`) and a Windows-only settings switch. Approval notifications return the decision without stealing focus by default, whether you dismiss the body or click Reject / Allow once. Enable the switch explicitly to activate DSH on a click; both buttons still return their decisions immediately.
- Use a dedicated `noop=1` toast-body activation with the verified generation token when approval activation is focus-free, independent of action IDs. Native validation runs before any directory, file, heartbeat or process work; malformed flags fail closed, and focus-free decisions retain the existing ownership and heartbeat checks.

### Behavior and compatibility

- The option is scoped to actionable approval notifications. Generic plugin notifications and other reminder types keep their existing payloads and focus behavior; the public notification defaults are unchanged. Notification takeover limited to the background remains independent of click focus.
- Unwrap Loader volatile configuration references before applying defaults and refresh cached notifier and presence settings on `loader/volatile-update`. Previously a reference holding `false` was treated as truthy and settings edits did not reach the live service without a reload.
- Upgrading from the released GUI launcher migrates only its exact published bytes. The broker no longer mistakes that official file for tampering; it still refuses a one-byte modification, can remove the legacy file during cleanup, and restores its previous bytes if registration fails after replacement.
- macOS behavior is unchanged; its managed notification path does not implement Windows approval action callbacks.
- Package and lifecycle CLI version are `4.1.0-rc.1`. Formal releases and npm publication are managed separately from preview candidates.

### Fixed

- Repair and transient recovery now go through the native ownership broker again. A failed first registration can be retried explicitly with **Repair notification button protocol**, transient failures back off up to three times, and a failed active repair reports loss of ownership instead of leaving stale success state.
- Plugin teardown now waits for Windows protocol unregistration and refreshes cached protocol health after an explicit repair. Normal disable, reload and unload paths no longer start cleanup that is abandoned when the package or process exits.
- Unregistering a protocol generation now also removes its owned stable entry and launcher files when deregistration succeeds. Ownership checks accept the deployed bytes with CRLF or LF line endings, but modified, foreign or reparse-point files are preserved. This prevents a later official release from treating leftover preview launcher bytes as tampering after the preview is uninstalled.

### Verification

- All 115 automated tests pass on this Windows host: 63 unit/service tests, 12 focus and attention-routing tests, 24 native Windows lifecycle tests and 16 macOS contract tests. Tests cover focus-free decisions with pure no-op dismissal and rejection of ambiguous flags or unauthorized attempts, live Loader reference updates for approval policy, reminder modes and presence timeouts, explicit repair after an initial registration failure, bounded transient retries and failed active repair reporting ownership loss. Native tests also cover migration from the exact released launcher, near-miss tamper refusal, failed-upgrade rollback, unregister cleanup of owned launchers with normalized line endings and preservation of modified files. macOS remains contract-tested only.
- Real Windows DSH validation covered automatic registration, enable/disable/re-enable ownership handoff, refusal to overwrite foreign protocol files, manual repair from the failed state, notification button callback, and cleanup on uninstall.
- A real foreground probe on this Windows host placed an owned sentinel window in front and invoked the deployed-style native entry from an isolated temporary protocol state. Dismissing the body and returning both allow-once and reject with `focus=0` left the sentinel foreground; the default action without `focus=0` moved foreground to DSH, confirming the probe detects real focus changes.
- Modified PowerShell passed parser validation and eight asset scripts parsed successfully; the launcher grammar was exercised with `VBScript.RegExp`. Modified JavaScript passed `node --check`.

## [4.0.3] - 2026-12-23

Stable patch release: adapts to DeepSeek Harness `0.3.0-rc.5` (2026-12-23). Published to GitHub Releases and npm as `@honorshine/dsh-desktop-notify@4.0.3`.

### Compatibility

- Audited against DeepSeek Harness `0.3.0-rc.5` (2026-12-23). Plugin-facing event, approval/question request, settings and route contracts are unchanged versus `0.3.0-rc.4`; no runtime code changes were required.
- `0.3.0-rc.5` is a 7-commit increment; the full tag-to-tag diff has 999 changed paths (almost all `package.json` version bumps), with source changes limited to the pwsh tool accepting an omitted `description` and terminal-card display for commands moved to a background job, plus tests, READMEs and snapshots. cordis 4.2.1 / schemastery 3.20.1 are unchanged from rc.4.
- Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0`.
- Supported platforms remain Windows and macOS only (Linux is unsupported; DSH Web is not a target). macOS behavior is validated by contract tests with a simulated platform and `launchctl`, not on a real Mac host.
- The package and lifecycle CLI version are `4.0.3`.

### Verification

- All 100 automated tests pass on this Windows host: 57 unit/service tests, 9 focus and attention-routing tests, 18 native Windows lifecycle tests and 16 macOS contract tests. macOS remains contract-tested only.
- All checked JavaScript passed `node --check`.

## [4.0.2] - 2026-12-20

Stable patch release: consolidates the protocol ownership hardening, focus-aware interaction routing and plain-reminder delivery fix. Published to GitHub Releases and npm as `@honorshine/dsh-desktop-notify@4.0.2`.

### Compatibility

- Runtime compatibility is unchanged from `4.0.1`. Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0`.
- Supported platforms remain Windows and macOS only (Linux is unsupported; DSH Web is not a target). macOS behavior is validated by contract tests with a simulated platform and `launchctl`, not on a real Mac host.
- The package and lifecycle CLI version are `4.0.2`.

### Fixed

- Keep non-interactive reminders working when there is no interactive action protocol: interactive toasts bind action tokens to the verified generation, while plain notifications use their own single-use token and the configured notification sound.
- Route interaction prompts strictly by DSH focus: approvals, question-waterfall requests and programmatic `ask_user_question` calls play the configured interaction cue only while a fresh DSH client reports focus. In the background, they use a notification with the configured notification sound instead of the interaction cue. Disabled or silent interaction cues do not play notification sound in the foreground, and background notification settings remain independent.
- Make protocol ownership authoritative instead of electing a winner by heartbeat timestamps. The native broker writes a single ownership record under its registration lock; a runtime registration must hold a valid ticket for the current process, and heartbeat renewal keeps only that verified owner active. A transient heartbeat-file disappearance, event-loop pause or clock skew can no longer make a healthy owner revoke itself because another generation appears newer.

### Verification

- All 100 automated tests pass on this Windows host: 57 unit/service tests, 9 focus and attention-routing tests, 18 native Windows lifecycle tests and 16 macOS contract tests. Native coverage includes exclusive protocol ownership, heartbeat renewal, generation-scoped rollback and real hidden PowerShell action delivery. macOS remains contract-tested only.
- A real isolated DSH session on this Windows host verified the user-visible audio split: a background programmatic question used the notification path and configured notification sound, while a foreground question used only the interaction cue and suppressed the toast. The same session exposed the plain-reminder protocol regression covered above before the final fix was validated.
- Modified JavaScript passed `node --check`, modified PowerShell passed parser validation, and `git diff --check` passed.

## [4.0.1] - 2026-12-18

Stable patch release: consolidates the Windows console-window remediation and focused-window interaction-cue fixes from the unpublished 4.0.1 preview line. Published to GitHub Releases and npm as `@honorshine/dsh-desktop-notify@4.0.1`.

### Compatibility

- Runtime compatibility is unchanged from `4.0.0`. Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0`.
- Supported platforms are Windows and macOS only (Linux is unsupported; DSH Web is not a target). macOS behavior is validated by contract tests with a simulated platform and `launchctl`, not on a real Mac host.
- The package and lifecycle CLI version are `4.0.1`.

### Fixed

- Restore the configured interaction cue for approvals, question-waterfall requests and programmatic `ask_user_question` calls while DSH is focused, even when toast notifications are suppressed or their switches are off. The cue is still controlled by the plugin master switch and its own `attention.enabled` / `attention.mode` settings. Question dedupe runs before cueing, and the existing 800 ms throttle and notification-sound muting are preserved. Windows and macOS share this host handler.
- Register the Windows `dshnotify:` protocol through the GUI-subsystem `wscript.exe` and a strict, fixed launcher instead of a console-subsystem PowerShell command. The launcher accepts only canonical protocol actions and starts the stable entry with a hidden window; it never evaluates URI content or uses a shell.
- Run PowerShell children used for protocol registration, heartbeat, toasts and sounds with hidden-window options and without shell interpretation. Launch the fixed notification-settings and DSH-focus URIs through `rundll32.exe` instead of shell-launched PowerShell or `cmd.exe`.
- Deploy and verify the launcher alongside the stable entry, recognize the official 4.0.0 console registration for migration, and refuse to overwrite, delete or clean up a modified/foreign launcher. A failed launcher deployment leaves existing ownership and files unchanged.

### Verification

- All 94 automated tests pass on this Windows host: 61 unit/service tests, 17 native Windows lifecycle tests and 16 macOS contract tests. Six service-handler regression tests cover foreground approvals, question waterfalls, programmatic questions, notification-switch independence, silent/disabled cue modes, dedupe, throttling and background notification sounds on both `win32` and `darwin` detection paths. Native Windows coverage includes real `wscript.exe` → hidden PowerShell action delivery, migration from the official 4.0.0 registration and modified-launcher refusal after the version bump. macOS remains contract-tested only.

## [4.0.0] - 2026-12-18

Stable release: consolidates all changes from the 4.0.0 preview line and is published to npm as `@honorshine/dsh-desktop-notify@4.0.0`.

### Compatibility

- Audited against DeepSeek Harness `0.3.0-rc.4` (2026-12-17). Plugin-facing event, approval/question request, settings and route contracts are unchanged versus `0.3.0-rc.3`.
- Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0`.
- Supported platforms are Windows and macOS only; Linux is unsupported and DSH Web is not a target. macOS behavior is validated by contract tests with a simulated `launchctl` and has not been verified on a real Mac host.
- The package and lifecycle CLI version are `4.0.0`.

### Included

- **Managed macOS notification service and lifecycle controller** (from `4.0.0-rc.2`): authenticated per-user LaunchAgent loopback service, pinned Node runtime/agent/helper, generation and ownership validation, checksummed backups and write-ahead journal, restore on failure, and `dsh-notify-lifecycle` support for `install`, `update`, `repair`, `uninstall`, `status` and `recover`. Includes fixes for startup through the `current` link, bundled helper discovery, recovery after switching generations and unavailable custom notifier paths.
- **Windows notification action protocol hardening, durable lifecycle management and crash recovery** (from `4.0.0-rc.1`).
- **DSH `0.3.0-rc.4` compatibility metadata** and declared host/peer ranges (from `4.0.0-rc.3`).

### Verification

- `node --check index.js client.js lib/*.js bin/dsh-notify-lifecycle.js` all passed.
- All 83 automated tests pass: 53 unit tests, 14 native Windows lifecycle tests on this Windows host and 16 macOS contract tests using a simulated `launchctl`.

## [4.0.0-rc.3] - 2026-12-18

Preview only: adapted for DeepSeek Harness `0.3.0-rc.4`. This prerelease is distributed through GitHub Releases and is not published to npm.

### Compatibility

- Audited against DSH `0.3.0-rc.4` (2026-12-17). Plugin-facing event, approval/question request, settings and route contracts are unchanged versus `0.3.0-rc.3`; upstream changes affect only the Bash tool (optional `description` handling) and terminal-card display.
- Host requirement remains `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`; peer ranges remain `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0` (`0.3.0-rc.4` still carries cordis 4.2.1 and schemastery 3.20.1).
- Supported platforms remain Windows and macOS only (Linux unsupported; DSH Web is not a target).
- Bumped the preview package and lifecycle CLI version to `4.0.0-rc.3`; no runtime code change was required.

### Verification

- `node --check index.js client.js lib/*.js bin/dsh-notify-lifecycle.js` all passed.
- All 83 automated tests pass: 53 unit tests, 14 native Windows lifecycle tests on this Windows host and 16 macOS contract tests using a simulated `launchctl`.

## [4.0.0-rc.2] - 2026-12-17

Preview only: managed macOS notification lifecycle with Windows behavior regression-verified on a native host. This prerelease is distributed through GitHub Releases and is not published to npm.

### Added

- **Managed macOS notification service**: notifications on macOS now go through an authenticated per-user LaunchAgent loopback service. The service pins its standalone Node runtime, message agent and `terminal-notifier.app` in a user-only state directory, validates fixed executable argv without a shell, bounds concurrent helper processes and fails closed when its generation or ownership is invalid. Plain package uninstall no longer silently launches an ephemeral notifier.
- **macOS lifecycle controller**: `dsh-notify-lifecycle` now supports `install`, `update`, `repair`, `uninstall`, `status` and `recover` on macOS. It validates the plist, job ownership and generation hashes, uses checksummed backups and a write-ahead journal, restores the previous package and job on failure, bounds uninstall retries and refuses to overwrite or remove foreign or modified registrations. `macos.customNotifierPath` is deprecated on macOS and must be empty.

### Fixed

- **Stable entry through the current link**: the notification agent now recognizes its direct entry after resolving the `current` symlink, so the LaunchAgent starts instead of exiting without serving.
- **Bundled helper discovery**: the lifecycle controller now locates both the compact `vendor/mac.noindex/terminal-notifier.app` bundle shipped by node-notifier 12 and the legacy `vendor/terminal-notifier.app` layout.
- **Recovery after switching generations**: when registration still refers to the pre-install state, recovery now removes the `current` link before deleting the newly prepared generation, so a failed first repair does not leave a dangling link that blocks a fresh install.
- **Unavailable custom notifier on macOS**: managed macOS notifications now consistently report `available: false` when `macos.customNotifierPath` is configured, even if an older managed service is healthy.

### Verification

- All 83 automated tests pass: 53 unit tests, 14 native Windows lifecycle tests on this Windows host and 16 macOS contract tests using a simulated `launchctl`. Windows install, update, repair, uninstall, rollback and recovery regressions remain green.
- macOS contract tests exercise install, update, repair, uninstall, rollback, recovery, stale-generation rejection and managed service delivery. They do not prove real macOS LaunchAgent loading, TCC notification permission, desktop delivery or recovery under a real `launchctl`; macOS remains unverified on a Mac host.

## [4.0.0-rc.1] - 2026-12-17

Preview only: Windows notification action protocol security hardening, durable lifecycle management and crash recovery, validated against real DSH. This prerelease is not published to npm.

### Fixed

- **Interrupted fresh-install recovery**: `recover` now removes a package that DSH installed before the controller could persist its read-back, instead of reporting rollback while leaving the new package behind.
- **Interrupted update recovery**: an owned handler created by the controller is no longer mistaken for a foreign registration. Recovery removes that exact handler, verifies the saved registration backup checksum, compares the installed package tree with the saved previous package (including same-version rebuilds), restores both sides, and reports the read-back failure if the previous package is not restored.
- **Recovery result reporting**: successful install and uninstall recovery results now include the `recovery` disposition already stored in the journal.

### Added

- **Crash-window native tests**: injected crashes during fresh install, legacy-handler update, same-version update and uninstall verify that `recover` restores both package and registration, or leaves the original absent for a fresh install (67 automated and native lifecycle tests total).

### Lifecycle management and runtime validation

#### Added

- **Out-of-package lifecycle controller**: `dsh-notify-lifecycle install|update|uninstall|repair|status|recover` keeps packages and the Windows protocol registration consistent even when the plugin is removed. It verifies the installed package, backs up only an owned registration, rolls back both package and registration on failure, and never deletes a foreign or modified key.
- **Stable per-user protocol entry**: updates deploy the stable entry independently of the replaceable package. A legacy official `wscript.exe` handler is migrated only when its command resolves to the exact installed package; competing live generations and stale owners cannot overwrite or remove the current owner.
- **Stress and lifecycle tests**: real concurrent heartbeat renewals and readers, registration contention, legacy migration, rollback, retry exhaustion and host-running preflight coverage (63 tests).

#### Fixed

- **Heartbeat replacement races**: a native reader observing a missing heartbeat during replacement no longer causes a live owner to revoke its still-valid lease. Transient renewal conflicts are retried.
- **Real `dsh plugin` invocation**: Windows `.cmd` shims are invoked through `cmd.exe /d /s /c` with explicit quoting; the controller also handles registration that becomes owned but not yet active while the host is stopped.

#### Verified locally

- Packed preview installed into an isolated DSH web profile, loaded by the real DSH runtime, and registered the owned native protocol with the matching generation.
- Real WinRT test notification returned `sent: true` with two action labels. An early isolated invocation did not forward the temporary environment to its child process, so removal targeted a profile without the package; the controller exhausted its three attempts and restored the original package and registration. With the environment correctly inherited, isolated uninstall removed the package and verified the registration absent.
- macOS remains theoretically compatible only (unchanged macOS path, not exercised on macOS).

### Protocol security hardening

#### Security

- **Contention-safe Windows heartbeat renewal**: live testing showed a heartbeat replacement can fail with a sharing violation while the native entry reads it. The owner now keeps its valid lease and retries instead of revoking; the entry tolerates a transient miss during replacement. Verified with concurrent real Node renewals and PowerShell readers.
- **Verified upgrade from the retired handler**: the native broker recognizes only the exact previous official `wscript.exe`/`activate.vbs` registration topology and replaces it with the stable entry. Foreign or modified registrations remain rejected.
- **Leased protocol ownership**: generation heartbeats, first-claimant election and a native registry transaction prevent two live windows from overwriting each other's handler, including a contender with a lower UUID.
- **Exact registration and unregistration**: the broker refuses foreign or modified registry topology, replaces only an owned stable entry, and deletes only the matching owned generation. A stale or losing instance cannot remove the new owner's handler.
- **Stable, bounded activation boundary**: the registered command invokes a per-user stable PowerShell entry with canonical UUID/decision validation. It never loads scripts from the replaceable package. Intents are bounded, create-new files carrying generation, token and action; claims are single-use and accepted only by the owning notifier while the token is pending.
- **Retired unsafe legacy scripts**: package-side VBS/registry helpers no longer write caller-controlled files or remove wildcard registry matches. Removed install-time environment-controlled script paths and non-action polling directory ambiguity.

## [0.3.2] - 2026-12-16

### Changed

- **DSH 0.3.0-rc.3 compatibility**: audited `approval/request`, `user-questions/request`, `agent/status|error|disposed`, `sessionTitle.get`, `configForms`, `settings.section`, `typertGateway.hasLiveClient` and the web-server route contract against `dsh-v0.3.0-rc.3`; plugin-facing event, approval/question request and settings contracts are unchanged versus rc.2, so no code change was required.
- **Host range**: `engines.dsh` stays `>=0.2.0-rc.2 <0.4.0-0`; 0.3.0-rc.3 ships cordis 4.2.1 / schemastery 3.20.1, covered by the existing peer ranges `^4.0.0` / `^3.18.0`.
- **Upstream changes**: 0.3.0-rc.3 is a 98-commit increment (CUA default enablement, approval/question client auto-reject countdown UI additions, and cordis/schemastery version bumps); none touch notification, approval, question or settings contracts.
- Notifications, sounds, health checks and platform behavior are unchanged.

## [0.3.1] - 2026-12-14

### Changed

- **DSH 0.3.0-rc.2 compatibility**: audited `approval/request`, `user-questions/request`, `agent/status|error|disposed`, `sessionTitle.get`, `configForms`, `settings.section`, `typertGateway.hasLiveClient` and the web-server route contract against `dsh-v0.3.0-rc.2`; every plugin-facing interface file is unchanged versus 0.3.0-rc.1, so no code change was required.
- **Host range**: `engines.dsh` stays `>=0.2.0-rc.2 <0.4.0-0`; 0.3.0-rc.2 still ships cordis 4.2.0 / schemastery 3.20.0, covered by the existing peer ranges `^4.0.0` / `^3.18.0`.
- **Upstream changes**: 0.3.0-rc.2 is a 68-commit increment (CUA bundle retirement/migration and plugin-manager slot additions `plugins.item.control` / `openItem`); none touch notification, approval, question or settings contracts.
- Notifications, sounds, health checks and platform behavior are unchanged.

## [0.3.0] - 2026-12-13

Stable release: macOS click activation and platform-specific health checks.

### Added

- **macOS click activation**: resolve the hosting `.app` bundle id from `Contents/Info.plist` (or `macos.activateBundleId`) and pass it to `terminal-notifier -activate`, so clicking a notification brings DSH forward. The status route, health verdict and settings page show the detected source and whether activation is available.
- **macOS transport health**: `GET /desktop-notify/health` now distinguishes helper missing, transport failure, delivery failure, activation unavailable and delivery unverified instead of treating every non-Windows path as native.

### Fixed

- **Invalid macOS notifier path**: a configured custom notifier that does not exist is reported as `macos_helper_missing` with a stable reason, and the settings page marks the path invalid instead of failing silently.

## [0.3.0-rc.2] - 2026-12-13

Preview packaging: the package version now matches the `v0.3.0-rc.2` preview tag.

### Added

- **Health verdict**: `GET /desktop-notify/health` returns a stable `ok` / `warn` / `error` verdict with the failing stage, a short hint, and the actions that can fix it (test, repair, export).
- **Conservative Windows identity selection**: a shortcut candidate is accepted only when it is plausible for DSH and its target matches the running executable, so another Electron app's AUMID cannot silently take over the toast header.

### Fixed

- **Approval focus race**: when `approval.onlyWhenHidden` is on, a focus change that wins before the toast handle exists now closes the toast as soon as it appears instead of leaving a clickable stale notification.
- **Foreground approval takeover**: with `approval.onlyWhenHidden` off, a foreground window no longer resolves the presence waiter immediately and withdraws the toast before it can be shown.
- **Handler failure fallback**: an exception inside the approval takeover now closes any pending toast and always falls back to DSH's native approval panel instead of returning no decision.
- **Click/close race**: the WinRT transport registers its pending entry before showing the toast; a focus/close that wins during the show call now removes the toast instead of leaving it clickable.
- **Cue suppression order**: approval and question cues now play only after the event switch and foreground suppression checks have passed, and error markers are recorded before the error-switch check so a delayed idle event cannot produce a false completion toast.

## [0.2.5] - 2026-12-12

### Changed

- **DSH 0.3.0-rc.1 compatibility**: audited `approval/request`, `user-questions/request`, `agent/status|error|disposed`, `sessionTitle.get`, `configForms`, `settings.section`, `typertGateway.hasLiveClient` and the web-server route contract against `dsh-v0.3.0-rc.1`.
- **Route admission**: DSH 0.3.0 removed `connection.requestRejection`; the plugin's `/desktop-notify/*` routes now declare `auth: 'required'` and let the Host admit the request, while 0.2.x keeps the legacy connection guard when that method exists.
- **Host range**: `engines.dsh` is now `>=0.2.0-rc.2 <0.4.0-0`; 0.3.0-rc.1 ships cordis 4.2.0 / schemastery 3.20.0, both covered by the existing peer ranges.
- **Additive upstream changes**: `displayReason` on approvals and `wait` / `intent` on user questions need no copy or protocol change; `allowed-once` / `rejected` outcomes are unchanged.
- Notifications, sounds, presence, diagnostics and platform behavior are unchanged.

## [0.2.4] - 2026-11-25

### Removed

- **Unread badge and message counts**: removed the Host-side unread set, the `unread` / `badge` fields from `/status`, unread bookkeeping for approvals and reminders, client-side `setAppBadge` / `clearAppBadge` synchronization, and the "Unread badge" group in the settings page.
- **Tray integration scaffolding**: removed the `window.dshDesktop.setAttention` branch; the plugin no longer attempts to control the DSH core tray or blink it.

### Changed

- Notifications, the approval waterfall, `dshnotify:` callback, sounds, presence, diagnostics, and platform logic are unchanged.
- README / Chinese README no longer advertise badges, tray status, or message counts.

## [0.2.3] - 2026-11-21

### Added

- **Turn-end reasons and reply summary**: listens to `session/event` `turn/end` and `assistant/message`; completion reminders distinguish `completed` / `blocked` / `max-tokens` / `aborted` / `interrupted` / `error`; completion reminders include a flattened summary of the last reply (≤110 characters) and the elapsed time. Falls back to the generic 0.2.1 copy when `session/event` is unavailable.
- **Diagnostics surface**: bounded 40-entry decision ring; `GET /desktop-notify/debug` returns status, decisions, turn cache, unread set, and active sound count; `POST /desktop-notify/report` for client reports; `POST /desktop-notify/silence` stops active sounds immediately.
- **Sound governance**: `SoundPlayer` tracks playing child processes with an 8-second cap; stops immediately on window refocus, disable, or mute; cleans up on plugin unload.
- **Click grace period**: a 400 ms grace window after approval timeout so button clicks at the timeout boundary are still accepted instead of dropped.
- **Windows identity prewarm**: resolves the AUMID and protocol in the background 1.5 seconds after startup, reducing cold-start latency for the first approval notification.

### Changed

- **Session-level unread**: the badge number means "number of sessions with pending reminders"; multiple reminders in one session count once; test notifications from the settings page no longer count toward the badge.
- **Question dedupe**: changed from a 2-second global slot to a 5-second window keyed by "session + first 40 characters of the question summary"; concurrent questions in two sessions no longer swallow each other, and a single question from both waterfall/PTC sources still notifies only once.
- **Window-return race**: approvals always participate in the `whenPresent()` race, with a new cancellable waiter; notifications can now be withdrawn even when the window opens without a live client.
- **On-demand polling**: the Windows rendezvous directory is polled every 300 ms only while pending buttons exist, and stops when idle; the badge syncs every 5 seconds only while the window is hidden/unfocused, and clears locally and stops requesting when focused.
- **Copy budget**: title 48 characters, body 120 characters, reducing Windows toast truncation on the system side.

### Fixed

- **Duplicate completion after error**: `idle` within 5 seconds after `agent/error` no longer appends a "reply complete" reminder; `agentErrorAt` is now actually used for gating instead of being write-only.
- **Test notifications polluting the badge**: test notifications no longer increase the unread count; the settings page still shows results via `lastOutcome.test`.
- **Session disposal cleanup**: `agent/disposed` now also clears the turn cache, timers, and unread entries.

### Compatibility

- **Platform convergence**: only Windows and macOS are supported for the DeepSeek Harness desktop app; removed Linux `notify-send` / `paplay` / `canberra-gtk-play` / `aplay` code paths and docs; non-Windows/macOS platforms return "unsupported". DSH Web is not a target.
- Versions before 0.2.3 included a Linux branch; it is no longer maintained since 0.2.3.
- No new runtime dependencies; still pure ESM JavaScript; Node range unchanged.
- If the Host does not forward `session/event` to plugins, the turn-end reason cache stays empty and reminders fall back to 0.2.1 copy and behavior.
- Config changes still reload the Host plugin (see "Known limitations" in the README); if an approval is in progress while changing settings, the notification is closed and the panel is restored.

## [0.2.2] - 2026-11-21

### Added

- Declared the host version requirement in `package.json` as `engines.dsh: >=0.2.0-rc.2 <0.3.0-0`; the plugin market now displays the DSH version requirement (previously "host requirement not declared").

### Documentation

- README / Chinese README document the `engines.dsh` declaration.

## [0.2.1] - 2026-11-19

### Compatibility

- Adapted to DSH `0.2.2-rc.5`: this release only optimizes search behavior (DeepSeek models use server-side search with no per-search charge); the plugin-facing settings/approval/question/typert/connection interface files were compared item by item and are identical to rc.4, so no plugin code changes were required.
- `0.2.2-rc.5` still ships `@deepseek-ai/cordis 4.1.0` and `@deepseek-ai/schemastery 3.19.0`, covered by the existing peer ranges `^4.0.0` / `^3.18.0`.

## [0.2.0] - 2026-11-19

### Added

- **Unread badge**: each reminder increments an unread counter; the client syncs it to the app badge every 5 seconds (Windows taskbar / macOS Dock) and clears it when the window returns to the foreground; automatically skipped when the renderer lacks `navigator.setAppBadge`. The status API adds an `unread` field.
- **Programmatic question reminders**: `ask_user_question` called inside `run_code` does not emit `user-questions/request` (verified); added listeners for `tool/ptc-dispatch-start` / `tool/ptc-dispatch` to cover these reminders. Both paths share a 2-second dedupe slot to avoid duplicate notifications.
- **Multiple Windows notification identity candidates**: `windows.appId` accepts semicolon-separated candidates and adds the `DSH_NOTIFY_AUMIDS` environment variable; candidates are tried in the order "config → environment variable → shortcut → built-in fallback" and validated via `CreateToastNotifier(id).Setting` to check whether the system has registered them. The status API adds `appIdValidated` and the candidate list.

### Fixed

- **PowerShell absolute path**: `lib/winrt.js` used the bare name `powershell.exe` (PATH-dependent); when PATH was trimmed or hijacked, toasts failed silently with exit code 0. It now prefers `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, consistent with `wscript.exe` in the same file.
- **Delivery failures are no longer silent**: transport failures resolve `{ reason: 'error' }` instead of rejecting, but the reminder path only handled rejections, so failures were swallowed. They now record `lastOutcome` and log.
- **Test notifications counted as unread**: the settings page's "Send test notification" now increments the unread counter like other reminders, keeping badge statistics consistent.

### Documentation

- README / Chinese README document the unread badge, programmatic question reminders, the notification identity candidate chain, and the platform support table.
- Added `docs/research/competitor-notify-plugins.md`: benchmarking of two similar plugins and an inspiration list.

## [0.1.3] - 2026-11-18

### Compatibility

- Adapted to DSH `0.2.2-rc.4`: a bugfix release (model abnormal-response handling, LiveShare desktop sharing creation); the plugin-facing interface files (settings/approval/question/typert/connection) are identical to rc.3, so no plugin code changes were required.
- `0.2.2-rc.4` still ships `@deepseek-ai/cordis 4.1.0` and `@deepseek-ai/schemastery 3.19.0`, covered by the existing peer ranges `^4.0.0` / `^3.18.0`.

## [0.1.2] - 2026-11-16

### Compatibility

- Adapted to DSH `0.2.2-rc.2` / `0.2.2-rc.3`: reviewed the approval/question/settings/typert/connection interfaces; only backward-compatible changes (`settings.section`'s `openSettings` gains an optional `sectionId`, the `ui-approval` slot gains an optional `warning` field, user-questions relaxes historical fork questions), so no plugin code changes were required.
- Confirmed `0.2.2-rc.3` ships `@deepseek-ai/cordis 4.1.0` and `@deepseek-ai/schemastery 3.19.0`, covered by the existing peer ranges `^4.0.0` / `^3.18.0`.

### Changed

- Renamed the package to `@honorshine/dsh-desktop-notify` and published it to npm (scoped, public access); module ids in `cordis.patch.yml` and `client.js` were updated accordingly; `package.json` gains `main`, `publishConfig.access`, and drops `private`.

### Documentation

- README split into the English entry `README.md` and the Chinese introduction `docs/README.zh-CN.md`; introduction docs now live under `docs/`.
- Added plugin market images `screenshots.json` and `docs/screenshots/{toast,settings}.png`.

## [0.1.1] - 2026-11-07

### Added

- **Interaction cue**: permission confirmations (`approval/request`) and questions/plan inquiries (`user-questions/request`) play an independent cue sound, configured separately from the notification sound (`bundled` / `custom` / `none`, with preview). It **ignores window focus** and plays even when the window is in the foreground showing the in-app approval panel; identical cues are deduped within 800 ms and the notification sound for that interaction toast is muted to avoid double beeps. The bundled `assets/alert.wav` is a three-note rising chime, clearly different from the notification sound (two-note bell).
- Settings page gains an "Interaction cue" group; new `POST /desktop-notify/preview-attention` preview endpoint.

### Changed

- **Notification service lifecycle**: the plugin registers the `dshnotify:` protocol on load/enable (each instance's nonce is written at registration), and automatically unregisters it and cleans the `%LOCALAPPDATA%\dsh-desktop-notify` polling directory on disable or uninstall; when the plugin reloads, the old instance's unregistration is skipped due to the nonce mismatch, so it never deletes the new instance's registration. The settings page's "Repair notification button protocol" remains.
- The installation section now covers the two DSH ecosystem methods: local directory / archive (`dsh plugin --profile web add link:...`, `file:...`, including the Release tarball), and direct install from GitHub (`dsh plugin --profile web add github:HonestShine/dsh-desktop-notify`).

### Fixed

- **Windows notification identity**: the notification header previously showed the raw AUMID (`com.deepseek.dsh`) and the default icon instead of the app name and icon. `assets/resolve-aumid.ps1` now reads the AppUserModelID of the registered `DeepSeek Harness.lnk` from the Start Menu, so the header shows **DeepSeek Harness**; the toast XML also carries the install directory's `resources/icon.png` as `appLogoOverride`, ensuring the whale icon appears in the notification. `windows.appId` now defaults to empty (auto-detect) and only needs a manual override when auto-detection fails.
- `WinRtNotifier.close()` now closes toasts using the resolved AUMID (previously it used the configured `windows.appId`, which could not close displayed notifications when it was empty for auto-detect).

## [0.1.0] - 2026-11-07

First public release. Adapted to DeepSeek Harness `0.2.0-rc.2` / `0.2.1-rc.x` / `0.2.2-rc.1`. Linux support present in this historical release was removed in 0.2.3 (see the 0.2.3 compatibility notes).

### Added

- **Native desktop notifications**: Windows uses WinRT Toast (PowerShell), macOS uses terminal-notifier, Linux uses `notify-send`.
- **In-notification approval buttons**: permission notifications carry "Deny" / "Allow once", which feed the result back into the Host's `approval/request` waterfall via the Windows custom protocol `dshnotify:` + VBS rendezvous JSON.
- **Foreground fallback**: when the window is in the foreground, the user switches back to the foreground, or the notification times out, the DSH native approval panel is restored automatically.
- **Event reminders**: questions (`user-questions/request`), task completion (root session `running → idle`), and session errors (`agent/error`, 2-second dedupe); each of the three can be toggled separately and restricted to background only.
- **Away detection**: if the window is in the foreground but there is no keyboard/mouse input for longer than `presence.idleSeconds` (default 180 seconds, 0 disables), it is treated as away.
- **Session title**: the notification body prefers the session title, falling back to the working directory name.
- **Settings page**: 0.2.0/0.2.1 add a bell icon to the "Notification reminders" entry via a DOM patch; 0.2.2+ uses the native `settings.section.icon`, falling back silently to the default gear on failure.
- **Notification sounds**: `system` / `bundled` / `custom` / `none` modes with preview; bundled original chime `assets/notify.wav`.
- **Reusable service**: the Host registers `ctx.desktopNotify`; other plugins can call `show()` to display notifications with buttons.
- **Windows protocol repair**: the settings page can re-register the `dshnotify:` protocol and open system notification settings after confirmation.

### Security

- The `token` and `decision` returned by the `dshnotify:` protocol are validated in two layers, `assets/activate.vbs` and `lib/winrt.js`: the token must be a UUID generated by this plugin and the decision must match the protocol-safe charset, so constructed URIs cannot use the token path to traverse or overwrite files outside the rendezvous directory.

### Compatibility

- Peer dependencies relaxed to `@deepseek-ai/cordis ^4.0.0` and `@deepseek-ai/schemastery ^3.18.0`, compatible with both 0.2.0's cordis `~4.0.4` / schemastery `~3.18.4` and 0.2.2's cordis `~4.1.0` / schemastery `~3.19.0`.
- `displayReason` handles the 0.2.x `{ en, zh, ... }` localized object and follows the UI language.
- `configForms` is now an optional injection: without it, notifications, approvals, and presence still work; only the settings page is not shown.

### Known limitations

- macOS notification identity shows terminal-notifier (node-notifier limitation).
- Windows custom audio supports `.wav` only; button callbacks depend on the Host process staying alive.
- Linux in-notification buttons require libnotify 0.7.10+ and a notification daemon that supports actions.
- Notifications are not re-sent after the app is closed.

[0.1.0]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.0
[0.1.1]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.1
[0.1.2]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.2
[0.1.3]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.3
[0.2.0]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.0
[0.2.1]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.1
[0.2.2]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.2
[0.2.3]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.3
[0.2.4]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.4
