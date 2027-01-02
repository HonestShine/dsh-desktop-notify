# 更新日志

本文件是英文主文档 [CHANGELOG.md](../CHANGELOG.md) 的中文翻译，内容与英文版保持同步；如有出入，以英文版为准。

本项目的所有重要变更都会记录在此文件。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [4.2.0-rc.1] - 2027-01-02

预览候选版：在 `4.1.1` 基础上仅整理文档。此预发布版本仅通过 GitHub Releases 分发，不发布到 npm。

### 变更

- 将 `README.md` 与 `docs/README.zh-CN.md` 的兼容性章节简化为一行支持版本说明，移除面向用户的逐版本兼容表和适配说明。支持范围保持 `>=0.2.0-rc.2 <0.5.0-0`，与 `engines.dsh` 及插件市场版本标签一致。
- 简化或移除中英文 README 中零散的按版本说明，保留原有行为文档。
- 包与生命周期 CLI 版本为 `4.2.0-rc.1`。

### 验证

- 重新核对支持下限：DSH `0.1.7-rc.1`/`0.1.7-rc.2` 已有 `approval/request`、`user-questions/request`、`configForms` 与 `settings.section`，但网关没有 `hasLiveClient`；本插件的审批委托依赖该接口，而它最早出现在 DSH `0.2.0-rc.2`。因此更早版本不能算完整支持，声明范围与市场标签保持不变。
- 使用 DSH `0.1.7-rc.1` 做隔离运行验证：插件 Host 服务成功加载，`/desktop-notify/status` 与 `/desktop-notify/health` 返回 HTTP 200（Windows 协议注册仅因 DSH 沙箱限制失败）。`0.2.0-rc.2` 及之后版本提供 `hasLiveClient`。
- 语法检查通过；在 Windows 上，既有单元测试（67 项，1 项跳过）、attention 测试（13 项，1 项跳过）与 macOS 契约测试（43 项，1 项跳过）也全部通过。本次未改动运行时代码，完整测试记录见 `4.1.1`。

## [4.1.1] - 2026-12-27

正式版本：合并 `4.1.1` 预览系列（`4.1.1-rc.1` 与 `4.1.1-rc.2`）的全部变更。已发布到 GitHub Releases 与 npm：`@honorshine/dsh-desktop-notify@4.1.1`。

### 兼容性

- 已针对 DeepSeek Harness `0.4.0-rc.1`（2026-12-26）的 Windows 目标完成适配。与 `0.4.0-alpha.1` 相比，插件相关的 `approval/request` 及结果词表、`user-questions/request`、`agent/status|error|disposed`、`session/event`、`sessionTitle.get`、`typertGateway.hasLiveClient`、web-server 路由准入、`configForms` 与 `settings.section` 契约均未变化，因此无需修改 Windows 运行时代码。
- `0.4.0-rc.1` 中不涉及插件集成的上游变化包括：以 `agent/request-finish` 取代 `agent/request-error`、重构 Agent/SubAgent 生命周期、迁移仅类型导入，以及移除 `AgentLoop.create`。宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`；peer 范围已覆盖 `0.4.0-rc.1` 的 Cordis `4.3.0`、Schemastery `3.21.0` 与 Node `^24.22.3 || >=26.13.1`。支持平台仍仅为 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。

### 修复

- 将 Cordis 当前 profile 名称 `ctx.get('profileContext')?.name` 传给 macOS 托管通知器。此前只有导出 `DSH_PROFILE` 时设置页的 **修复通知按钮协议** 才能找到正确 profile，否则回退到 `desktop`；`dsh web` 可以在未导出该变量的情况下运行 `web` profile，导致插件已安装并加载时修复仍报 `not-installed`。环境变量 `DSH_PROFILE` 与 `desktop` 继续作为回退。新增构造真实服务并使用 `web` profile 上下文的回归测试。

### 验证

- 语法检查通过。在 Windows 上适用的自动化测试全部通过：67 项单元测试（1 项跳过）、13 项 attention 测试（1 项跳过）、43 项 macOS 契约测试（1 项跳过）与 26 项原生 Windows 生命周期测试；共 3 项平台相关测试跳过。
- 2026-12-27 的 Windows 真机测试：实际 WinRT toast 传输成功显示了一条测试通知，标题栏显示 **DeepSeek Harness**。原生 Windows 生命周期测试覆盖协议注册、按钮回传与卸载。
- `4.1.1-rc.2` 记录的 macOS 验证：插件可在官方 npm 分发的 DSH `0.4.0-rc.1` 宿主（macOS 26.7.5 / x64）中加载；状态路由报告托管 LaunchAgent 健康，已安装 helper 可接收测试通知；在未设置 `DSH_PROFILE` 的隔离 `web` profile 中，`POST /desktop-notify/repair-macos` 返回 HTTP 200；123 项适用测试通过。当时无法取得可验证的 macOS x64 DSH `0.4.0-rc.1` 桌面应用包，因此运行时验证使用官方 npm 分发的后端。
- 生成的 `honorshine-dsh-desktop-notify-4.1.1.tgz` 与 `v4.1.1` 标签内容一致。已发布到 GitHub Releases 与 npm。

## [4.1.1-rc.2] - 2026-12-27

预览候选版：在 `4.1.1-rc.1` 基础上补充 macOS 对 DeepSeek Harness `0.4.0-rc.1` 的兼容验证，并修复按当前 profile 执行的设置页修复。此预发布版本仅通过 GitHub Releases 分发，不发布到 npm。

### 修复

- 将 Cordis 当前 profile 名称 `ctx.get('profileContext')?.name` 传给 macOS 托管通知器。此前只有导出 `DSH_PROFILE` 时设置页的 **修复通知按钮协议** 才能找到正确 profile，否则回退到 `desktop`。`dsh web` 可以在未导出该变量的情况下运行 `web` profile，导致插件已安装并加载时修复仍报 `not-installed`。环境变量 `DSH_PROFILE` 与 `desktop` 继续作为回退。
- 新增回归测试：用 `web` profile 上下文构造真实服务，验证 macOS 修复控制器收到该 profile 以及 `allowWhileRunning: true`。

### 兼容性与验证

- 在 macOS 上重新核对插件面向 DSH `0.4.0-rc.1` 的契约。插件可在官方 npm 分发的 `0.4.0-rc.1` 宿主中加载（macOS 26.7.5 / 25G450 / x64）；状态路由报告托管 LaunchAgent 健康，已安装 helper 可接收测试通知。
- 将生成的 `honorshine-dsh-desktop-notify-4.1.1-rc.2.tgz` 安装到真实 DSH `0.4.0-rc.1` 宿主的隔离 `web` profile（`HOME` 与 `DSH_HOME` 均隔离）。修复后，不设置 `DSH_PROFILE` 时 `POST /desktop-notify/repair-macos`（`confirm: true`）返回 HTTP 200，并报告对健康 generation 的成功空修复。
- macOS 上适用的 123 项自动化测试全部通过：67 项单元测试、13 项 attention 测试、43 项 macOS 契约测试。26 项 Windows 原生生命周期测试在 macOS 上跳过，本次会话未在 Windows 重新运行。语法检查与 `git diff --check` 通过。
- 当前无法取得可验证的 macOS x64 DSH `0.4.0-rc.1` 桌面应用：上游 GitHub Release 未列出资产，公开的 x64 DMG 地址仍返回先前的 `0.3.0-rc.5` 构建。因此本次运行时验证使用官方 npm 分发的 DSH `0.4.0-rc.1` 后端，而非新打包的桌面应用；上游提供该构建后仍需补做应用包级验证。
- 包与生命周期 CLI 版本为 `4.1.1-rc.2`；仅发布 GitHub 预发布版本，不发布 npm 包。正式版 `4.1.0` 与 npm `latest` 保持不变。

## [4.1.1-rc.1] - 2026-12-27

预览候选版：在正式版 `4.1.0` 基础上适配 Windows 端的 DeepSeek Harness `0.4.0-rc.1` 兼容。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm。

### 兼容性

- 已针对 DeepSeek Harness `0.4.0-rc.1`（2026-12-26）的 Windows 桌面端目标完成审计。与 `0.4.0-alpha.1` 相比，插件相关的 `approval/request` 及其结果词表、`user-questions/request`、`agent/status|error|disposed`、`session/event`、`sessionTitle.get`、`typertGateway.hasLiveClient`、web-server 路由准入、`configForms` 与 `settings.section` 契约均未变化，因此无需修改 Windows 运行时代码。
- `0.4.0-rc.1` 中不涉及插件集成的上游变化包括：以 `agent/request-finish` 取代 `agent/request-error`、重构 Agent/SubAgent 生命周期、迁移仅类型导入，以及移除 `AgentLoop.create`（改由 `ctx.agents.create`）。插件已使用 `EventOptions` 对象、无冒号服务键，以及 `settings.section.icon` / 可选 `configForms` 契约；其读取的 `agent.session.header.parentSession` 与 `cwd` 字段未变。
- 宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` 与 `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`。现有范围已覆盖 `0.4.0-rc.1` 的 Cordis `4.3.0`、Schemastery `3.21.0` 与 Node `^24.22.3 || >=26.13.1`（插件现有 Node 范围为 `^22.22.2 || ^24.15.0 || >=26.0.0`）。
- 支持平台仍仅为 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。本次发布仅对 Windows 进行验证，macOS 生命周期路径未作改动，也未在 macOS 硬件上重新验证。
- 包与生命周期 CLI 版本为 `4.1.1-rc.1`；预发布版仅通过 GitHub Releases 分发，不发布到 npm。正式版 `4.1.0`、既有 `v4.1.0-rc.*` 预览标签与 npm `latest` 均保持不变。

### 验证

- `index.js`、`client.js`、全部 `lib/*.js`、`assets/macos-notification-agent.mjs` 与 `bin/dsh-notify-lifecycle.js` 均通过语法检查。
- 在本 Windows 宿主机上，适用的自动化测试全部通过：66 项单元测试、12 项 attention 测试、42 项 macOS 契约测试与 26 项原生 Windows 生命周期测试；2 项平台相关测试跳过。原生 Windows 生命周期测试需要非沙箱宿主环境。
- 本次会话未在真实 DSH `0.4.0-rc.1` 桌面宿主上执行验证；本机安装的 DSH 仍为 `0.3.0-rc.5`。兼容性结论基于上述源码审计与 Windows 测试套件。
- 生成的 `honorshine-dsh-desktop-notify-4.1.1-rc.1.tgz` 与 `v4.1.1-rc.1` 标签内容一致。仅发布 GitHub 预发布版本，不发布 npm 包。

## [4.1.0] - 2026-12-25

正式版本：合并 `4.1.0` 预览系列（`4.1.0-rc.1` 至 `4.1.0-rc.7`）的全部变更。已发布到 GitHub Releases 与 npm：`@honorshine/dsh-desktop-notify@4.1.0`。

### 兼容性

- 已针对 DeepSeek Harness `0.4.0-alpha.1`（2026-12-23）完成核对。与上游 `0.3.0-rc.5` 相比，插件所依赖的事件、审批/提问请求、设置与路由契约均未变化，因此不需要修改运行时代码。
- 宿主版本要求为 `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`；peer 范围为 `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` 与 `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`。
- 支持平台仅为 Windows 与 macOS（不支持 Linux；DSH Web 不在支持范围）。
- 包与生命周期 CLI 版本为 `4.1.0`。

### 包含

- **Windows 审批通知不抢焦点**：默认点击通知正文或「拒绝 / 允许一次」都会回传结果，但不抢占焦点；开启 `approval.focusOnClick` 后才会在点击时激活 DSH。Loader 的易变配置引用更新现在会实时生效到运行中的服务。
- **Windows 协议生命周期加固**：进程被强杀或断电后，在一次获取所有权时进行启动补偿；显式修复与有界瞬时重试；teardown 等待注销完成；对官方启动器的经核对迁移；清理自有稳定入口与启动文件；保留外来或被修改的文件。
- **受管的 macOS 通知与生命周期控制器**：代际固定的 LaunchAgent helper、固定 Node 运行时与消息代理、`~/Applications/DSH Desktop Notify.app` 稳定授权应用、经过认证的协议 v2 通知动作回调、以自有 `com.honorshine.dsh-desktop-notify` bundle identifier 显示的 DeepSeek Harness 品牌身份、LaunchServices 清理，以及带预写日志、回滚与恢复的安装/更新/修复/卸载事务。
- **macOS 设置页修复**：在「通知提醒」设置页可以打开系统通知设置，并在确认后调用 `POST /desktop-notify/repair-macos` 刷新 LaunchServices 注册，并在 DSH 保持打开时修复已停止或缺失的自有 LaunchAgent。
- **macOS 生命周期修正**：`--expected-version` 改为可选；Windows 与 macOS 共用 `LifecycleError` 错误语义；宿主探测失败时按运行中处理并失败关闭；修复与已完成恢复后补齐 LaunchServices 清理；完善授权应用与 helper 的归属与回滚处理。

### 验证

- `index.js`、`client.js`、全部 `lib/*.js`、`assets/macos-notification-agent.mjs` 与 `bin/dsh-notify-lifecycle.js` 均通过语法检查。
- 在本 Windows 宿主机上，适用的自动化测试全部通过：66 项单元测试、12 项 attention 测试、26 项 Windows 原生生命周期测试与 42 项 macOS 契约测试；2 项平台相关测试在 Windows 上跳过。
- macOS 运行验证在 `4.1.0` 预览系列（rc.4–rc.7）期间于 macOS 26.7.5（25G450）、x64 上完成：真实 LaunchAgent 与 LaunchServices 注册、通知投递、审批动作回调、生命周期安装/更新/修复/卸载，以及设置页内的 macOS 通知注册修复。正式版运行时代码与 rc.7 相同，详见各预览版本条目。

## [4.1.0-rc.7] - 2026-12-25

预览候选版：在 `4.1.0-rc.6` 基础上为 macOS 增加应用内通知注册修复。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm。

### 新增

- macOS 的**打开系统通知设置**旁新增**修复通知按钮协议**按钮。与 Windows 动作一致，它会先请求确认，再调用 `POST /desktop-notify/repair-macos`。经过认证的路由要求 `confirm: true`，返回结构化错误，并转交 `ManagedMacNotifier.repairProtocol()`。
- 内部 macOS 修复路径可以在 DSH Desktop 打开时运行。它仍获取生命周期锁、拒绝未完成日志与外来注册，且绝不改变已安装的包。它会刷新授权应用与活动代际 helper 的 LaunchServices 注册，并可重启已停止的 LaunchAgent，或从已安装的包与代际缓存重建缺失的自有 plist。
- 更新 macOS 设置页文案，改用自有 DeepSeek Harness 通知身份，不再描述为 `terminal-notifier`。

### 兼容性

- 应用内修复要求 macOS 与受管安装；install、update、uninstall 和 recover 的 CLI 生命周期保护不变。既有 `POST /desktop-notify/repair-windows` 契约不变。
- 包与生命周期 CLI 版本为 `4.1.0-rc.7`。GitHub 预览发布与 npm 发布仍分开管理；本次本地验证不包含 push 或发布。

### 验证

- macOS 上适用的全部 122 项自动化测试通过：67 项单元测试、12 项 attention 测试与 43 项 macOS 契约测试。26 项 Windows 原生生命周期测试在 macOS 上跳过，本次会话未在 Windows 上重新运行。语法检查与 `git diff --check` 通过。新增测试覆盖宿主运行期间的应用内修复、LaunchServices 刷新、缺失或停止的 LaunchAgent 修复；macOS 路由测试覆盖确认、转发、结构化失败与方法拒绝。
- 在 macOS 26.7.5（25G450）、x64 上，将打包后的 rc.7 产物安装到日常 DeepSeek Harness Desktop profile。插件管理器报告插件已激活，设置槽位存在。Desktop 运行期间调用已安装包的 `ManagedMacNotifier.repairProtocol()`，分别验证了健康服务、以 `launchctl bootout` 停止的 LaunchAgent 以及缺失的自有 plist 三种情况，最后一种从已安装的包重建 plist。每次修复后的状态均为 healthy、loaded，代际为 `fcddbd46-e0b6-4d06-865b-ee288345462a`；helper 对协议 v2 ping 正常响应，LaunchServices 列出授权应用与活动代际 helper。
- 自动化 UI 宿主没有屏幕录制权限，因此本次会话未对渲染后的设置页与真实 HTTP 点击进行截图验证；客户端槽位已激活，打包后的客户端包含新控件，路由与控制器链路通过自动化测试和已安装包的公开修复方法验证。

## [4.1.0-rc.6] - 2026-12-25

预览候选版：在 `4.1.0-rc.5` 基础上修正 macOS 生命周期入口、回滚与清理。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm。

### 修复

- `install` 与 `update` 可省略 `--expected-version`。提供该参数时仍严格校验，版本不符则回滚；省略时控制器以 `dsh plugin add` 安装后包报告的版本准备 payload，不再因此拒绝首次安装，也不会在更新时错误地拿旧版本比较。
- Windows 与 macOS 生命周期控制器共用同一个 `LifecycleError` 类，CLI 因此能返回 `host-running`、`version-missing`、`wrong-installed-version` 等具体错误码，不再折叠为 `unexpected-error`。`/bin/ps` 宿主探测失败时改为按宿主仍在运行处理并失败关闭，不再冒泡为意外错误。
- 成功修复以及从已达 `completed` 提交点的事务恢复后，都会补齐 LaunchServices 清理。安装与更新原先已注销非活动代际 helper，现在修复与已完成恢复也会执行；未到提交点的事务仍按原规则回滚，被中断的卸载仍按原恢复规则完成。

### 验证

- macOS 上适用的全部 119 项自动化测试通过：66 项单元测试、12 项 attention 测试与 41 项 macOS 契约测试。26 项 Windows 原生生命周期测试在 macOS 上跳过，本次会话未在 Windows 上重新运行。语法检查与 `git diff --check` 通过。
- 在 macOS 26.7.5（25G450）、x64、Node.js 26.15.1 上，使用打包的 rc.6 产物、真实每用户 LaunchAgent、真实 `launchctl`、真实 LaunchServices 注册与实际通知，在隔离的 `HOME`/`DSH_HOME` 状态中重新运行生命周期矩阵：携带及省略 expected version 的安装、状态查询、更新、健康修复、bootout 后及删除 plist 后的修复、错误版本回滚、加载中与已停止状态卸载、终止态恢复、重装以及再次卸载。安装、更新、两次修复与回滚后均成功投递通知。最终卸载后，LaunchAgent/plist、授权应用、代际 helper 与自有 LaunchServices 路径均不存在。隔离用例期间曾临时停用日常 rc.5 LaunchAgent，用例结束后已恢复且保持健康、内容未变。
- 通过 `SIGKILL` 真实中断 update：在 `registration-confirmed` 后终止会回滚到原代与原包；在 `completed` 提交点后终止的恢复只注销旧 helper，不回滚提交。日常 profile 上 CLI 的 `status` 与终止态 `recover` 成功；Desktop 运行期间所有会修改状态的 CLI 子命令均以 `host-running` 拒绝且不作更改。会修改生命周期的方法通过公开控制器执行，因为该保护在 Desktop 宿主运行时正确阻止了 CLI 直接调用它们。

## [4.1.0-rc.5] - 2026-12-25

预览候选版：在 `4.1.0-rc.4` 基础上修复 macOS 通知身份与清理问题。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm。

### 修复

- 每个受管 helper 改用独有的 `com.honorshine.dsh-desktop-notify` bundle identifier，不再沿用上游的 `fr.julienxx.oss.terminal-notifier`。macOS 按 bundle identifier 缓存通知名称与图标；共享身份会导致通知已经使用新的 DeepSeek Harness 品牌，但 **系统设置 → 通知** 仍显示 `terminal-notifier` 或旧图标。从 `4.1.0-rc.4` 升级后，macOS 会把 helper 视为新的通知应用，请再次允许 **DeepSeek Harness**。
- 在替换或删除受管 helper 前从 LaunchServices 注销其应用包，注册被接管的授权应用，并在安装、更新、修复或恢复成功后注销非活动代际的 helper。回滚会重新注册恢复的 helper。这样插件在替换或移除代际时不会留下陈旧的 helper 注册。已移除应用的通知历史及设置记录仍由 macOS 自己保存。

### 验证

- macOS 上适用的全部 114 项自动化测试通过：66 项单元测试、12 项 attention 测试与 36 项 macOS 契约测试。26 项 Windows 原生生命周期测试在 macOS 上跳过，本次会话未在 Windows 上重新运行。语法检查与 `git diff --check` 通过。
- 在 macOS 26.7.5（25G450）、x64 上，将日常 DSH Desktop profile 从打包的 rc.4 产物升级到打包的 rc.5 产物。新 LaunchAgent 使用新 bundle identifier 与有效临时签名并恢复健康，真实通知投递成功，新 helper 报告 `authorization authorized`。清理并刷新 NotificationCenter、且用户允许新身份后，系统设置只显示一条带 DSH 图标的 **DeepSeek Harness**，旧的 `terminal-notifier` 与重复条目均已消失。

## [4.1.0-rc.4] - 2026-12-25

预览候选版：在 `4.1.0-rc.3` 基础上首次进行 macOS 原生适配与验证。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm。

### 新增

- 在受管 macOS 通知路径中支持审批动作。通知协议 v2 通过经过认证的本地套接字传递最多三个规范化动作 id 及其原始标签；代理向固定版本的 `terminal-notifier` helper 传入经过校验的 `-action` 与超时参数，并把 stdout 的 `@ACTIONCLICKED` 回调映射回动作 id。超时、关闭与权限错误不返回决定，DSH 继续使用原生审批面板。
- 安装与修复会在 `~/Applications/DSH Desktop Notify.app` 维护用户可见的授权应用。在 macOS 26 上，helper 从未注册的路径运行时权限被拒绝；把 helper 注册到 `~/Applications` 并在系统设置中允许后，共享其 bundle id 的代际固定副本可以发送通知。因此生命周期控制器把稳定副本与代际固定副本分开维护；它只接管已知的受管内容，绝不覆盖或删除外来、被修改的应用。
- 把每个固定 helper 与授权应用品牌化为 `DeepSeek Harness`，换入 DSH 桌面图标，并由生命周期控制器临时签名，同时保留 terminal-notifier 的 bundle identifier。更新与修复在替换前备份并校验旧 helper；安装或更新失败后的清理会恢复旧 helper，或删除该事务新建的 helper。

### 行为与兼容性

- 保留 `4.1.0-rc.3` 的代际固定 LaunchAgent helper、认证协议、归属检查与回滚边界。交互请求受 helper 等待预算限制；请求通过认证后，5 秒套接字超时不再截断交互等待。动作结果在子进程关闭后读取，避免 stdout 缓冲丢失已点击的标签。
- 新启动的 macOS 代理最多等待 60 秒恢复健康。真实首次启动超过原先的一秒等待时间，曾因此错误触发回滚。
- 自动从当前 DSH Desktop 安装中解析普通 Node 运行时与 DSH CLI，使以 Electron 可执行文件调用生命周期命令时也可工作。选择随附的独立 Node 运行时而非 Electron；`DSH_NOTIFY_NODE` 与 `DSH_BIN` 仍为显式覆盖项。
- 在预写日志中持久化授权 helper 的归属与备份，使失败的安装或更新能恢复先前自有 helper，或删除该事务新建的 helper。中断后仍可恢复和重试，并继续拒绝在 DSH 运行中继续操作。
- Windows 资源路径改用 `path.win32`，使 Windows 路径逻辑及其测试也可在 macOS 上运行。Windows 运行时行为不变。
- DeepSeek Harness 兼容范围与公开通知配置契约保持 `4.1.0-rc.3` 不变。包与生命周期 CLI 版本为 `4.1.0-rc.4`；正式版本及 npm 发布仍与预览候选分开管理。

### 验证

- macOS 上适用的全部 113 项自动化测试通过：66 项单元测试、12 项 attention 测试与 35 项 macOS 契约测试。26 项 Windows 原生生命周期测试在 macOS 上跳过，本次会话未在 Windows 上重新运行。`index.js`、`client.js`、全部 `lib/*.js`、`assets/macos-notification-agent.mjs` 与 `bin/dsh-notify-lifecycle.js` 语法检查通过。
- 在真实 macOS 26.7.5（25G450）、x64、Node.js 26.15.1 上，使用打包后的 rc.4 产物与隔离的 DSH profile 验证：打包的 helper 安装到真实 LaunchAgent，状态恢复正常，真实更新安装了品牌化 helper，卸载移除了注册、包与 helper。授权应用的显示名称、图标与临时签名均与打包的 helper 一致；宿主观察到权限拒绝、随后在系统设置中的授权以及可见通知。
- 在该隔离宿主上点击真实审批通知的**拒绝**后返回 `{reason: "action", actionId: "DENY", label: "拒绝"}`；交互超时在约 5.4 秒后返回 `{reason: "timeout"}`，修复操作检测到安装健康并跳过。以 DSH 的 Electron 可执行文件运行生命周期时同样自动解析到随附的 Node.js 24.22.3 运行时与 DSH CLI 0.3.0-rc.5。
- 将 rc.4 包安装到日常 DeepSeek Harness Desktop profile，确认其加载并启用，并验证其健康运行的真实 LaunchAgent、协议 v2 ping 与非交互通知投递。真实 DSH 审批验收时，DSH 不在前台，一个只读命令需要审批；macOS 通知出现，点击**允许一次**后决定返回 DSH，命令得以执行。日常 Desktop 的**拒绝**按钮路径未单独执行；拒绝路径已由自动化契约与隔离宿主检查覆盖。

## [4.1.0-rc.3] - 2026-12-24

预览候选版：在 `4.1.0-rc.1` / `4.1.0-rc.2` 的预览改动基础上增加对 DeepSeek Harness `0.4.0-alpha.1` 的兼容。此预发布版本仅通过 GitHub Releases 分发预览产物，不发布到 npm，取代尚未发布的 `4.1.0-rc.2` 候选版本。

### 兼容性

- 按 DeepSeek Harness `0.4.0-alpha.1`（2026-12-23）审计。相对 `0.3.0-rc.5` 的 844 个提交未改变插件相关事件、审批/提问请求、设置与路由契约，无需运行时代码改动。上游主要变化包括移除 workflow 工具、Agent/SubAgent 生命周期重构、Cordis 监听选项迁移为仅支持 `EventOptions` 对象，以及关联服务键改用 `:`。
- 宿主版本要求放宽为 `engines.dsh: >=0.2.0-rc.2 <0.5.0-0`。peer 范围包含 alpha.1 随依赖提供的预发布版本：`@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0` 与 `@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`（alpha.1 携带 cordis 4.2.2-alpha.3、schemastery 3.20.2-alpha.3）。
- 支持平台仍仅为 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。macOS 行为仍通过模拟 `launchctl` 的契约测试覆盖，尚未在真实 Mac 硬件上验证。
- 包与生命周期 CLI 版本为 `4.1.0-rc.3`；预发布版仅通过 GitHub Releases 分发，不发布到 npm。

### 验证

- `index.js`、`client.js`、全部 `lib/*.js` 与 `bin/dsh-notify-lifecycle.js` 语法检查通过。快速测试通过：65 项单元测试、12 项 attention 测试与 19 项 macOS 契约测试（共 96 项）。37 项原生 Windows 生命周期测试需要非沙箱宿主环境，本次适配会话未重新运行。

## [4.1.0-rc.2] - 2026-12-24

预览候选版，暂未发布到 GitHub Releases 或 npm，取代尚未发布的 `4.1.0-rc.1` 候选版本。

### 新增

- 为 Windows 进程被强杀或机器断电后遗留的协议状态增加启动补偿。旧租约过期后，下一次获取所有权时，原生代理先清理陈旧 generation 心跳、孤立 inbox 和自身中断留下的临时文件，再注册所有权。这是后续启动、启用或修复时的恢复，不是进程死亡瞬间的异步动作。
- 加固 macOS 生命周期控制器：存在活动事务日志时，若 DSH 仍在运行，恢复会拒绝继续并保留日志与已准备的代际文件；回滚和卸载重试会在 bootout 或删除 plist 前重新核对受管 LaunchAgent 与 plist 仍归自己所有，保留并发替换的外来 plist；成功卸载只清理名称符合 UUID 的普通代际或中断暂存目录，保留代际缓存中的无关条目。

### 行为与兼容性

- 补偿仍遵守原有所有权边界：活跃所有者仍判为冲突，外来、被修改或重解析点入口文件绝不覆盖或删除。只有与当前或已知正式发布字节完全一致的文件才可回收；即使部分卸载后已无所有权记录，也能清理这些经校验的自有文件。
- 正常禁用、注册失败后的显式修复、事务回滚和卸载保持原有行为。包与生命周期 CLI 版本为 `4.1.0-rc.2`；正式版本及 npm 发布仍与预览候选分开管理。
- macOS 加固仅在 Windows 开发主机上通过模拟契约测试覆盖，尚未在真实 Mac 硬件上测试。

### 验证

- 最终修改后全部 133 项自动化测试通过，包括强制终止子进程 coordinator 并由下一进程验证补偿、清理模拟断电后的过期 generation、保留活跃所有者及外来或被修改文件，以及正常注销、注册失败恢复和事务回滚等原生 Windows 测试。macOS 共 19 项模拟契约测试，仍仅有自动化模拟覆盖；新增用例验证 DSH 运行中拒绝恢复、回滚时保留外来 plist，以及卸载时保留代际缓存中的无关条目。

## [4.1.0-rc.1] - 2026-12-23

预览候选版，暂未发布到 GitHub Releases 或 npm。

### 新增

- 新增 `approval.focusOnClick`（默认 `false`）及仅 Windows 显示的设置开关。默认点击审批通知正文或「拒绝 / 允许一次」都回传结果而不抢走当前窗口焦点；显式开启后才会在点击时激活 DSH，两个按钮仍立即回传审批结果。
- 关闭聚焦时，通知正文使用绑定已校验 generation token 的独立 `noop=1` 激活，不占用动作 ID。原生入口在任何目录、文件、心跳或进程操作前完成校验；非法组合一律拒绝，关闭聚焦的审批动作仍保留原有的所有权与心跳检查。

### 行为与兼容性

- 此选项仅作用于可操作的审批通知。其他插件的通用通知、提问、完成与错误提醒的载荷及聚焦行为均保持原样，公共通知入口的默认值不变。「仅后台接管」与点击通知是否聚焦彼此独立。
- 在应用默认值前解包 Loader 的 volatile 配置引用，并在 `loader/volatile-update` 时刷新通知器与在线状态的缓存设置。此前保存 `false` 的引用会被当作真值，且设置修改必须重载后才能到达运行中的服务。
- 从正式版图形界面启动器升级时，只迁移其精确的已发布字节。代理不再把该官方文件误判为篡改；单字节修改仍会被拒绝，清理时允许移除旧官方文件，若替换后的注册失败则恢复其原有字节。
- macOS 行为不变；其受管通知路径不实现 Windows 的审批动作回传。
- 包与生命周期 CLI 版本为 `4.1.0-rc.1`。预览候选版与正式版本、npm 发布分开管理。

### 修复

- 修复与瞬时恢复重新交由原生所有权代理裁决。首次注册失败后可通过「修复通知按钮协议」显式重试，瞬时失败最多按退避策略重试三次；持有期间修复失败会报告所有权已丢失，不再保留过期的成功状态。
- 插件卸载清理现在会等待 Windows 协议注销完成，并在显式修复后刷新缓存的协议健康状态。正常禁用、重载和卸载不再启动会随包或进程退出而中断的异步清理。
- 注销协议代际成功后，同时清理该代际自己部署的稳定入口与启动器文件。归属校验接受部署文件使用 CRLF 或 LF 换行，但会保留被修改、外来或重解析点文件。这样卸载预览版后，后续正式版不会把残留的预览启动器字节误判为篡改。

### 验证

- 全部 115 项自动化测试在本机 Windows 通过：63 项单元/服务测试、12 项焦点与交互提醒分流测试、24 项 Windows 原生生命周期测试及 16 项 macOS 契约测试。测试覆盖无聚焦决策、无副作用的正文关闭、非法或未授权参数拒绝、Loader 实时引用更新对审批策略、提醒模式和在线超时的影响、首次注册失败后的显式修复、有界瞬时重试及持有期间修复失败的上报。原生测试还覆盖从精确已发布启动器迁移、近似篡改拒绝、升级失败回滚、注销时清理换行归一后仍属于自己启动器及保留被修改文件。macOS 仍仅做契约验证。
- 在真实 Windows DSH 中验证了加载后自动注册、启用/禁用/重新启用的所有权交接、拒绝覆盖外来协议文件、失败状态下手动修复、通知按钮回调以及卸载清理。
- 在本机真实桌面使用独立前景哨兵窗口，并以隔离临时协议状态调用原生入口：关闭正文、带 `focus=0` 的允许与拒绝按钮均未改变前台窗口；不带 `focus=0` 的默认动作把前台切到 DSH，证明探针能观测真实焦点变化。
- 修改的 PowerShell 通过解析验证，全部 8 个资源脚本解析通过；启动器语法由真实 `VBScript.RegExp` 验证。修改的 JavaScript 通过 `node --check`。

## [4.0.3] - 2026-12-23

正式补丁版：适配 DeepSeek Harness `0.3.0-rc.5`（2026-12-23）。已发布到 GitHub Releases 与 npm：`@honorshine/dsh-desktop-notify@4.0.3`。

### 兼容性

- 按 DeepSeek Harness `0.3.0-rc.5`（2026-12-23）审计。与 `0.3.0-rc.4` 相比，插件相关的事件、审批/提问请求、设置与路由契约无变化，无需改动运行时代码。
- `0.3.0-rc.5` 为 7 个提交的增量版本；完整 tag 对比共 999 个变更路径（绝大多数是 `package.json` 版本号），源码变化仅限 pwsh 工具接受省略 `description` 及终端卡片对超时转后台命令的展示，以及测试、README 与快照。cordis 4.2.1 / schemastery 3.20.1 与 rc.4 相同。
- 宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0` 与 `@deepseek-ai/schemastery ^3.18.0`。
- 支持平台仍仅 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。macOS 行为通过模拟平台与 `launchctl` 的契约测试验证，未在真实 Mac 主机上验证。
- 包与生命周期 CLI 版本为 `4.0.3`。

### 验证

- 全部 100 项自动化测试在本机 Windows 通过：57 项单元/服务测试、9 项焦点与交互提醒分流测试、18 项 Windows 原生生命周期测试及 16 项 macOS 契约测试。macOS 仍仅做契约验证。
- 被检查的 JavaScript 全部通过 `node --check`。

## [4.0.2] - 2026-12-20

正式补丁版：整合协议归属加固、按焦点分流的交互提醒与普通提醒投递修复。已发布到 GitHub Releases 与 npm：`@honorshine/dsh-desktop-notify@4.0.2`。

### 兼容性

- 运行时兼容性与 `4.0.1` 相同。宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0` 与 `@deepseek-ai/schemastery ^3.18.0`。
- 支持平台仍仅 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。macOS 行为通过模拟平台与 `launchctl` 的契约测试验证，未在真实 Mac 主机上验证。
- 包与生命周期 CLI 版本为 `4.0.2`。

### 修复

- 修复无交互动作协议的普通提醒：交互通知继续将动作令牌绑定到经验证的 generation，普通通知使用各自的一次性令牌并播放已配置的通知铃声。
- 交互提醒严格按 DSH 焦点分流：权限确认、提问瀑布及程序化 `ask_user_question` 仅在新鲜的 DSH 客户端报告聚焦时播放已配置的交互提示音；窗口在后台时改为发送通知并播放已配置的通知铃声，不再误播交互提示音。前台关闭或静音交互提示音时不会播放通知铃声，后台通知设置保持独立。
- 协议归属改由原生代理在注册锁下写入唯一权威记录，不再按心跳时间戳选主。运行时注册必须持有属于当前进程的有效所有票，心跳续期只延长经验证的归属者租约。心跳文件短暂缺失、事件循环暂停或时钟偏差，不再会让健康实例因另一 generation 看似更新而错误注销自己。

### 验证

- 全部 100 项自动化测试在本机 Windows 通过：57 项单元/服务测试、9 项焦点与交互提醒分流测试、18 项 Windows 原生生命周期测试及 16 项 macOS 契约测试。原生覆盖包括协议排他归属、心跳续期、按 generation 校验的回滚及真实隐藏 PowerShell 动作投递；macOS 仍仅做契约验证。
- 在本机 Windows 的真实隔离 DSH 会话中验证了用户可感知的声音分流：后台提问走通知通路并播放已配置的通知铃声，前台提问仅播放交互提示音并抑制通知。同一会话也在最终修复验证前暴露并定位了上文所述的普通提醒协议回归。
- 修改的 JavaScript 通过 `node --check`，修改的 PowerShell 通过解析器校验，`git diff --check` 通过。

## [4.0.1] - 2026-12-18

正式补丁版：合并尚未发布的 4.0.1 预览线中的 Windows 控制台闪窗修复与前台交互提示音修复。已发布到 GitHub Releases 与 npm：`@honorshine/dsh-desktop-notify@4.0.1`。

### 兼容性

- 运行时兼容性与 `4.0.0` 相同。宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0` 与 `@deepseek-ai/schemastery ^3.18.0`。
- 支持平台仅 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。macOS 行为通过模拟平台与 `launchctl` 的契约测试验证，未在真实 Mac 主机上验证。
- 包与生命周期 CLI 版本为 `4.0.1`。

### 修复

- 当 DSH 位于前台时，权限确认、提问瀑布及程序化 `ask_user_question` 也会播放已配置的交互提示音，不再由通知前台抑制或通知开关吞掉。提示音仍受插件总开关及自身的 `attention.enabled` / `attention.mode` 控制；提问先去重再提示，并保留既有的 800ms 节流和避免双响的通知铃声静音逻辑。Windows 与 macOS 共用同一 Host 处理器。
- Windows `dshnotify:` 协议改为通过 GUI 子系统 `wscript.exe` 和严格校验的固定启动垫片注册，不再直接注册控制台子系统 PowerShell 命令。垫片只接受规范的协议动作，以隐藏窗口启动稳定入口，不执行 URI 内容，也不经过 shell。
- 协议注册、心跳、通知和音效使用的 PowerShell 子进程统一附加隐藏窗口参数并禁止 shell 解释。固定允许的通知设置与 DSH 聚焦 URI 改由 `rundll32.exe` 启动，不再通过 shell 启动 PowerShell 或 `cmd.exe`。
- 部署并核对稳定入口旁的启动垫片，识别官方 4.0.0 控制台注册以完成迁移；拒绝覆盖、删除或清理被修改或外来的启动文件。垫片部署失败不会破坏现有归属或文件。

### 验证

- 全部 94 项自动化测试在本机 Windows 通过：61 项单元/服务测试、17 项 Windows 原生生命周期测试、16 项 macOS 契约测试。6 项服务处理器回归测试在 `win32` 与 `darwin` 两条检测路径下覆盖前台审批、提问瀑布、程序化提问、通知开关独立性、静音/关闭提示音模式、去重、节流及后台通知铃声。Windows 原生覆盖还包括版本提升后真实 `wscript.exe` → 隐藏 PowerShell 的动作投递、官方 4.0.0 注册迁移和被修改启动文件的拒绝；macOS 仍仅由契约测试覆盖。

## [4.0.0] - 2026-12-18

正式版：合并 4.0.0 预览线的全部变更，并发布到 npm：`@honorshine/dsh-desktop-notify@4.0.0`。

### 兼容性

- 按 DeepSeek Harness `0.3.0-rc.4`（2026-12-17）审计。与 `0.3.0-rc.3` 相比，插件相关的事件、审批/提问请求、设置与路由契约无变化。
- 宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0` 与 `@deepseek-ai/schemastery ^3.18.0`。
- 支持平台仍仅为 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。macOS 行为通过模拟 `launchctl` 的契约测试验证，尚未在真实 Mac 主机上验证。
- 包与生命周期 CLI 版本为 `4.0.0`。

### 包含内容

- **受管 macOS 通知服务与生命周期控制器**（自 `4.0.0-rc.2`）：经认证的每用户 LaunchAgent 回环服务、固定的 Node 运行时/消息代理/helper、代际与归属校验、带校验和的备份与预写日志、失败恢复，以及 `dsh-notify-lifecycle` 的 `install`、`update`、`repair`、`uninstall`、`status`、`recover` 支持。包含通过 `current` 链接启动、随依赖提供的 helper 定位、切换代际后的恢复以及自定义通知路径不可用等修复。
- **Windows 通知动作协议安全加固、持久化生命周期管理与崩溃恢复**（自 `4.0.0-rc.1`）。
- **DSH `0.3.0-rc.4` 兼容性元数据**及宿主/peer 范围声明（自 `4.0.0-rc.3`）。

### 验证

- `node --check index.js client.js lib/*.js bin/dsh-notify-lifecycle.js` 全部通过。
- 83 项自动化测试全部通过：53 项单元测试、在本机 Windows 上运行的 14 项原生 Windows 生命周期测试，以及 16 项使用模拟 `launchctl` 的 macOS 契约测试。

## [4.0.0-rc.3] - 2026-12-18

仅预览：适配 DeepSeek Harness `0.3.0-rc.4`。此预发布版本仅通过 GitHub Releases 分发，不发布到 npm。

### 兼容性

- 按 DSH `0.3.0-rc.4`（2026-12-17）审计。与 `0.3.0-rc.3` 相比，插件相关的事件、审批/提问请求、设置与路由契约无变化；上游改动仅涉及 Bash 工具（可选 `description` 处理）与终端卡片展示。
- 宿主要求保持 `engines.dsh: >=0.2.0-rc.2 <0.4.0-0`；peer 范围保持 `@deepseek-ai/cordis ^4.0.0` 与 `@deepseek-ai/schemastery ^3.18.0`（`0.3.0-rc.4` 仍携带 cordis 4.2.1 与 schemastery 3.20.1）。
- 支持平台仍仅为 Windows 与 macOS（不支持 Linux；DSH Web 不是目标）。
- 预览包与生命周期 CLI 版本提升到 `4.0.0-rc.3`；无需改运行时代码。

### 验证

- `node --check index.js client.js lib/*.js bin/dsh-notify-lifecycle.js` 全部通过。
- 83 项自动化测试全部通过：53 项单元测试、在本机 Windows 上运行的 14 项原生 Windows 生命周期测试，以及 16 项使用模拟 `launchctl` 的 macOS 契约测试。

## [4.0.0-rc.2] - 2026-12-17

仅预览：包含受管 macOS 通知生命周期，并在 Windows 本机重新验证了 Windows 行为。此预发布版本仅通过 GitHub Releases 分发，不发布到 npm。

### 新增

- **受管 macOS 通知服务**：macOS 通知改为经过认证的每用户 LaunchAgent 回环服务。服务把独立 Node 运行时、消息代理与 `terminal-notifier.app` 固定在仅当前用户可访问的状态目录，用固定参数映射执行 helper（不经过 shell），限制并发 helper 进程数，并在代际或归属无效时明确失败。直接卸载包后不会再静默启动临时 notifier。
- **macOS 生命周期控制器**：`dsh-notify-lifecycle` 在 macOS 上支持 `install`、`update`、`repair`、`uninstall`、`status` 与 `recover`。控制器核对 plist、任务归属与代际哈希，使用带校验和的备份和预写日志，失败时还原旧包与原任务，限制卸载重试次数，并拒绝覆盖或删除外来、被修改的注册。macOS 上 `macos.customNotifierPath` 已弃用且必须留空。

### 修复

- **通过 current 链接启动的入口识别**：通知代理会先解析 `current` 符号链接再识别直接入口，使 LaunchAgent 能正常启动并提供服务，而不是未监听就退出。
- **随依赖提供的 helper 定位**：生命周期控制器现在同时支持 node-notifier 12 的紧凑布局 `vendor/mac.noindex/terminal-notifier.app` 与旧版 `vendor/terminal-notifier.app`。
- **切换代际后的恢复**：注册仍指向安装前状态时，恢复会先移除 `current` 链接再删除新准备的代际，避免首次修复失败后留下悬空链接、阻止重新安装。
- **macOS 自定义通知路径不可用**：配置了 `macos.customNotifierPath` 时，受管 macOS 通知即使发现旧服务健康，也会始终报告 `available: false`。

### 验证

- 83 项自动化测试全部通过：53 项单元测试、在本机 Windows 上运行的 14 项原生 Windows 生命周期测试，以及 16 项使用模拟 `launchctl` 的 macOS 契约测试。Windows 安装、更新、修复、卸载、回滚与恢复回归保持通过。
- macOS 契约测试覆盖安装、更新、修复、卸载、回滚、恢复、过期代际拒绝及受管服务投递。这些测试不能证明真实 macOS 上的 LaunchAgent 加载、TCC 通知权限、桌面投递或真实 `launchctl` 下的恢复；macOS 尚未在 Mac 主机实测。

## [4.0.0-rc.1] - 2026-12-17

仅预览：Windows 通知动作协议安全加固、持久化生命周期管理与崩溃恢复，并在真实 DSH 中验证。此预发布版本不发布到 npm。

### 修复

- **首次安装中断恢复**：`recover` 现在会移除 DSH 已安装、但控制器尚未来得及持久化读回结果的新包，不再在留下新包的同时声称回滚成功。
- **更新中断恢复**：控制器自己创建的拥有型处理器不再被误判为外来注册。恢复会精确移除该处理器、核对已保存注册备份的校验和、比较已安装包与保存的旧包目录树（包括同版本重新构建）、还原两侧状态；如旧包未恢复则报告读回失败。
- **恢复结果回报**：安装与卸载的恢复成功结果现在包含日志中已记录的 `recovery` 处置。

### 新增

- **崩溃窗口原生测试**：在首次安装、旧处理器升级、同版本更新和卸载过程中注入中断，验证 `recover` 同时还原包与注册，或对首次安装恢复至原先的未安装状态（共 67 项自动化与原生生命周期测试）。

### 生命周期管理与运行时验证

#### 新增

- **包外生命周期控制器**：`dsh-notify-lifecycle install|update|uninstall|repair|status|recover` 在插件包被移除时仍能保持一致地管理包与 Windows 协议注册。它核对已安装包，只备份自己拥有的注册，失败时回滚包和注册，绝不删除外来或被修改的键。
- **稳定的每用户协议入口**：更新将稳定入口独立于可替换包部署。只有旧官方 `wscript.exe` 命令精确指向已安装的官方包时才迁移；存活的竞争 generation 与过期所有者均不能覆盖或删除当前所有者。
- **压力与生命周期测试**：真实并发心跳续租与读取、注册竞争、旧处理器迁移、回滚、重试耗尽及主机运行前检共 63 项测试。

#### 修复

- **心跳替换竞态**：原生读取器在替换瞬间不见心跳不再导致仍持有有效租约的所有者撤销；短暂续租冲突会重试。
- **真实 `dsh plugin` 调用**：Windows `.cmd` shim 通过正确引号的 `cmd.exe /d /s /c` 调用；主机停止时已拥有但尚未激活的注册也能正确处理。

#### 本机验证

- 预览包装入隔离的 DSH web profile，由真实 DSH 运行时加载，并以一致的 generation 注册自己拥有的原生协议。
- 真实 WinRT 测试通知返回 `sent: true` 及两个动作标签。首次隔离调用未将临时环境传给子进程，导致移除操作指向不含该包的 profile；控制器耗尽三次尝试后恢复了原来的包与注册。正确继承环境后，隔离卸载移除了包并确认注册已不存在。
- macOS 仅依据未改动的 macOS 路径推断兼容，未在 macOS 实机验证。

### 协议安全加固

#### 安全

- **可承受并发竞争的 Windows 心跳续租**：本机实测发现，原生入口读取心跳时，替换心跳可能因共享冲突失败。所有者现在保留仍有效的心跳并在后续续租重试，不再因此撤销租约；原生入口也能容忍替换瞬间的短暂不可见。已用并发的真实 Node 续租与 PowerShell 读取验证。
- **验证可升级旧处理器**：原生 broker 只识别旧正式版精确的 `wscript.exe`/`activate.vbs` 注册拓扑，并将其迁移为稳定入口；外来或被修改的注册仍被拒绝。
- **租约化协议所有权**：generation 心跳、先到者认领与原生注册表事务防止两个存活窗口互相覆盖处理器，低 UUID 的后来竞争者也不能抢占。
- **精确注册与注销**：原生 broker 拒绝外来或被修改的注册，只替换自己部署的稳定入口，只删除匹配 generation 的完整拥有拓扑；过期或竞争失败的实例不能删除新所有者的处理器。
- **稳定且有界的激活边界**：注册命令调用每用户稳定 PowerShell 入口，严格验证规范 UUID 与动作标识，不从可替换插件包加载脚本。意图文件大小有界、仅新建并携带 generation/token/action；只由所属通知器为待处理 token 单次消费。
- **退役不安全的旧脚本**：包内 VBS/注册表辅助脚本不再写调用者可控文件或按通配匹配删除注册表；移除受环境变量控制的安装脚本路径与非动作轮询目录歧义。

## [0.3.2] - 2026-12-16

### 变更

- **适配 DSH 0.3.0-rc.3**：按 `dsh-v0.3.0-rc.3` 逐项核对 `approval/request`、`user-questions/request`、`agent/status|error|disposed`、`sessionTitle.get`、`configForms`、`settings.section`、`typertGateway.hasLiveClient` 与 web-server 路由契约；与插件相关的事件、审批/提问请求与设置契约与 rc.2 一致，无需改代码。
- **宿主范围**：`engines.dsh` 维持 `>=0.2.0-rc.2 <0.4.0-0`；0.3.0-rc.3 携带 cordis 4.2.1 / schemastery 3.20.1，现有 peer 范围 `^4.0.0` / `^3.18.0` 均已覆盖。
- **上游变化**：0.3.0-rc.3 为 98 个提交的增量版本（CUA 默认启用、审批/提问客户端自动拒绝倒计时 UI 与 cordis/schemastery 版本升级），不涉及通知、审批、提问或设置契约。
- 通知、音效、健康检查与平台行为保持不变。

## [0.3.1] - 2026-12-14

### 变更

- **适配 DSH 0.3.0-rc.2**：按 `dsh-v0.3.0-rc.2` 逐项核对 `approval/request`、`user-questions/request`、`agent/status|error|disposed`、`sessionTitle.get`、`configForms`、`settings.section`、`typertGateway.hasLiveClient` 与 web-server 路由契约；与插件相关的接口文件与 0.3.0-rc.1 完全一致，无需改代码。
- **宿主范围**：`engines.dsh` 维持 `>=0.2.0-rc.2 <0.4.0-0`；0.3.0-rc.2 仍携带 cordis 4.2.0 / schemastery 3.20.0，现有 peer 范围 `^4.0.0` / `^3.18.0` 均已覆盖。
- **上游变化**：0.3.0-rc.2 为 68 个提交的增量版本（CUA bundle 退休/迁移与插件管理器插槽新增 `plugins.item.control` / `openItem`），不涉及通知、审批、提问或设置契约。
- 通知、音效、健康检查与平台行为保持不变。

## [0.3.0] - 2026-12-13

稳定版：macOS 点击激活与平台专属健康检查。

### 新增

- **macOS 点击激活**：从宿主 `.app` 的 `Contents/Info.plist`（或 `macos.activateBundleId`）解析 bundle id，并传给 `terminal-notifier -activate`，点击通知即可把 DSH 带到前台。状态接口、健康检查与设置页会显示来源以及激活是否可用。
- **macOS 传输健康检查**：`GET /desktop-notify/health` 现在区分 helper 缺失、传输失败、投递失败、激活不可用与投递未验证，不再把所有非 Windows 平台都当作原生可用。

### 修复

- **无效 macOS notifier 路径**：配置的定制 notifier 不存在时返回稳定的 `macos_helper_missing` 原因，设置页标记路径无效，而不是静默失败。

## [0.3.0-rc.2] - 2026-12-13

预览打包：包版本号与 `v0.3.0-rc.2` 预览标签保持一致。

### 新增

- **健康检查**：`GET /desktop-notify/health` 返回稳定的 `ok` / `warn` / `error` 结论，指出失败阶段，并给出可执行的测试、修复或导出动作。
- **保守的 Windows 身份选择**：只有 AUMID 看起来属于 DSH、且快捷方式目标与当前可执行文件一致时，才接受该快捷方式候选，避免其他 Electron 应用的身份覆盖通知头。

### 修复

- **审批焦点竞态**：开启 `approval.onlyWhenHidden` 时，若焦点变化在 toast 句柄创建前胜出，句柄创建后会立即关闭 toast，不再留下可点击的旧通知。
- **前台审批接管**：关闭 `approval.onlyWhenHidden` 时，前台窗口不再立刻唤醒 presence waiter 并在 toast 出现前将其撤回。
- **异常回退**：审批接管内部抛错时会先关闭未决 toast，再回退到 DSH 原生审批面板，而不是返回无决定。
- **点击/关闭竞态**：WinRT 传输在显示 toast 前注册 pending；显示期间到达的关闭请求会移除该 toast，而不是留下可点击通知。
- **提示音顺序**：审批与提问的提示音只在事件开关和前台抑制检查通过后播放；错误标记提前记录，避免延迟的 idle 事件产生错误的完成通知。

## [0.2.5] - 2026-12-12

### 变更

- **适配 DSH 0.3.0-rc.1**：按 `dsh-v0.3.0-rc.1` 逐项核对 `approval/request`、`user-questions/request`、`agent/status|error|disposed`、`sessionTitle.get`、`configForms`、`settings.section`、`typertGateway.hasLiveClient` 与 web-server 路由契约。
- **路由鉴权**：DSH 0.3.0 移除了 `connection.requestRejection`；插件的 `/desktop-notify/*` 路由改为声明 `auth: 'required'` 交由宿主准入，0.2.x 在旧方法存在时继续使用旧校验。
- **宿主范围**：`engines.dsh` 更新为 `>=0.2.0-rc.2 <0.4.0-0`；0.3.0-rc.1 携带 cordis 4.2.0 / schemastery 3.20.0，现有 peer 范围均已覆盖。
- **上游增量变化**：审批新增 `displayReason`，提问新增 `wait` / `intent`，均无需修改文案或协议；`allowed-once` / `rejected` 结果词表不变。
- 通知、音效、presence、诊断与平台行为保持不变。

## [0.2.4] - 2026-11-25

### 移除

- **未读角标与消息计数**：删除 Host 侧的未读集合、`/status` 的 `unread` / `badge` 字段、审批与提醒的未读记账，以及客户端 `setAppBadge` / `clearAppBadge` 同步和设置页「未读角标」分组。
- **托盘适配预留**：删除 `window.dshDesktop.setAttention` 分支；插件不再尝试控制 DSH 核心托盘，也不做托盘闪烁。

### 变更

- 通知、审批 waterfall、`dshnotify:` 回传、音效、presence、诊断与平台逻辑保持不变。
- README / 中文 README 不再宣传角标、托盘状态或消息计数。

## [0.2.3] - 2026-11-21

### 新增

- **结束原因与回复摘要**：监听 `session/event` 的 `turn/end` 与 `assistant/message`，任务完成提醒区分 `completed` / `blocked` / `max-tokens` / `aborted` / `interrupted` / `error`；完成类提醒附带最后一条回复的扁平化摘要（≤110 字）与用时。`session/event` 不可用时自动回退到 0.2.1 的通用文案。
- **诊断面**：新增 40 条有界决策环；`GET /desktop-notify/debug` 返回状态、决策记录、turn 缓存、未读集合与在播音效数；`POST /desktop-notify/report` 供客户端上报；`POST /desktop-notify/silence` 立即停止在播音效。
- **音效治理**：`SoundPlayer` 登记在播子进程，8 秒封顶；回窗、禁用、静音模式下立即停止；插件卸载时清理。
- **点击宽限**：审批超时后保留 400ms 宽限，超时边界上的按钮点击仍会被接收，不再被丢弃。
- **Windows 身份预热**：启动 1.5 秒后后台解析 AUMID 与协议，降低首次审批通知的冷启动延迟。

### 变更

- **未读改为会话级**：角标数字表示「有未处理提醒的会话数」，同一会话多条提醒只计 1；设置页的测试通知不再计入角标。
- **提问去重**：从 2 秒全局时间槽改为「会话 + 问题摘要前 40 字」的 5 秒窗口；两个会话并发提问不再互相吞掉，同一提问的瀑布/PTC 双源仍只提醒一次。
- **回窗竞速**：审批始终参与 `whenPresent()` 竞速，并新增可取消 waiter；无 live client 时打开窗口也能撤回通知。
- **按需轮询**：Windows rendezvous 目录只在存在待处理按钮时每 300ms 轮询，空闲时停止；角标只在窗口隐藏/失焦时每 5 秒同步，聚焦时本地清除并停止请求。
- **文案预算**：标题 48 字、正文 120 字，减少 Windows toast 在系统侧被截断。

### 修复

- **错误后重复完成**：`agent/error` 后 5 秒内的 `idle` 不再补一条「回复完成」；`agentErrorAt` 从只写不读改为真正参与门控。
- **测试通知污染角标**：测试通知不再增加未读计数，设置页仍通过 `lastOutcome.test` 展示结果。
- **会话销毁清理**：`agent/disposed` 同时清理 turn 缓存、计时与未读条目。

### 兼容性

- **平台收敛**：仅支持 DeepSeek Harness 桌面端的 Windows 与 macOS；移除 Linux 的 `notify-send` / `paplay` / `canberra-gtk-play` / `aplay` 代码路径与文档，非 Windows/macOS 平台返回「不支持」。DSH Web 端不作为目标。
- 0.2.3 之前的版本曾包含 Linux 分支，自 0.2.3 起不再维护。
- 无新增运行时依赖，仍为纯 ESM JavaScript；Node 范围不变。
- 若 Host 未把 `session/event` 转发给插件，结束原因缓存为空，提醒退回 0.2.1 的文案与行为。
- 配置变更仍会重载 Host 插件（见 README「已知限制」）；改动设置时若有审批正在进行，通知会被关闭并回退面板。

## [0.2.2] - 2026-11-21

### 新增

- 在 `package.json` 声明宿主版本要求 `engines.dsh: >=0.2.0-rc.2 <0.3.0-0`，插件市场会显示 DSH 版本要求（此前显示「未声明宿主要求」）。

### 文档

- README / 中文 README 补充 `engines.dsh` 声明说明。

## [0.2.1] - 2026-11-19

### 兼容性

- 适配 DSH `0.2.2-rc.5`：该版本仅优化搜索行为（DeepSeek 模型使用服务端搜索、不计次收费），与插件相关的 settings/approval/question/typert/connection 接口文件逐项比对与 rc.4 一致，插件代码无需改动。
- `0.2.2-rc.5` 仍携带 `@deepseek-ai/cordis 4.1.0`、`@deepseek-ai/schemastery 3.19.0`，现有 peer 范围 `^4.0.0` / `^3.18.0` 覆盖。

## [0.2.0] - 2026-11-19

### 新增

- **未读角标**：每条提醒累加未读计数，客户端每 5 秒同步到应用角标（Windows 任务栏 / macOS Dock），窗口回到前台即清零；渲染层无 `navigator.setAppBadge` 时自动跳过。状态接口新增 `unread` 字段。
- **程序化提问提醒**：`run_code` 内调用 `ask_user_question` 时不会触发 `user-questions/request`（实测确认），新增对 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 的监听补上这类提醒。两条路径共享两秒去重槽，避免重复通知。
- **Windows 通知身份多候选**：`windows.appId` 支持分号分隔多个候选，并新增环境变量 `DSH_NOTIFY_AUMIDS`；候选按「配置 → 环境变量 → 快捷方式 → 内置兜底」顺序，用 `CreateToastNotifier(id).Setting` 校验是否被系统注册。状态接口新增 `appIdValidated` 与候选列表。

### 修复

- **PowerShell 绝对路径**：`lib/winrt.js` 之前用裸名 `powershell.exe`（依赖 PATH），PATH 被裁剪或被劫持时 toast 会静默失败且退出码为 0。现改为优先使用 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，与同文件 `wscript.exe` 的写法对齐。
- **提醒失败不再静默**：传输层失败时 resolve `{ reason: 'error' }` 而不是 reject，原提醒路径只处理 reject，导致失败被完全吞掉。现在会记录 `lastOutcome` 并写日志。
- **测试通知计入未读**：设置页「发送测试通知」现在与其他提醒一样累加未读计数，避免角标统计口径不一致。

### 文档

- README / 中文 README 补充未读角标、程序化提问提醒、通知身份候选链与平台支持表。
- 新增 `docs/research/competitor-notify-plugins.md`：两个同类插件的对标调研与灵感清单。

## [0.1.3] - 2026-11-18

### 兼容性

- 适配 DSH `0.2.2-rc.4`：该版本为修复版本（模型异常响应处理、LiveShare 桌面端创建分享），与插件相关的接口文件（settings/approval/question/typert/connection）逐项比对与 rc.3 一致，插件代码无需改动。
- `0.2.2-rc.4` 仍携带 `@deepseek-ai/cordis 4.1.0`、`@deepseek-ai/schemastery 3.19.0`，现有 peer 范围 `^4.0.0` / `^3.18.0` 覆盖。

## [0.1.2] - 2026-11-16

### 兼容性

- 适配 DSH `0.2.2-rc.2` / `0.2.2-rc.3`：核对 approval/question/settings/typert/connection 相关接口，仅有向后兼容变化（`settings.section` 的 `openSettings` 增加可选 `sectionId`、`ui-approval` 插槽增加可选 `warning` 字段、user-questions 放宽历史 fork 提问），插件代码无需改动。
- 确认 `0.2.2-rc.3` 携带 `@deepseek-ai/cordis 4.1.0`、`@deepseek-ai/schemastery 3.19.0`，现有 peer 范围 `^4.0.0` / `^3.18.0` 覆盖。

### 变更

- 包名改为 `@honorshine/dsh-desktop-notify` 并发布到 npm（scoped、public access）；`cordis.patch.yml` 与 `client.js` 的模块 id 同步更新；`package.json` 增加 `main`、`publishConfig.access`，移除 `private`。

### 文档

- README 拆分为英文入口 `README.md` 与中文介绍 `docs/README.zh-CN.md`；介绍文档统一放在 `docs/` 下。
- 新增插件市场配图 `screenshots.json` 与 `docs/screenshots/{toast,settings}.png`。

## [0.1.1] - 2026-11-07

### 新增

- **交互提示音**：权限确认（`approval/request`）与提问/计划征询（`user-questions/request`）触发时播放
  独立提示音，与通知铃声分开配置（`bundled` / `custom` / `none`，可试听）。它**不检查窗口焦点**，
  窗口在前台、显示应用内审批面板时也会响；同一提示 800ms 内去重，并静音该次交互 toast 的自带提示音
  避免双响。内置 `assets/alert.wav` 为三连上行短音，与通知铃声（双音钟声）明显不同。
- 设置页新增「交互提示音」分组；新增 `POST /desktop-notify/preview-attention` 试听接口。

### 变更

- **通知服务生命周期**：插件加载/启用时注册 `dshnotify:` 协议（注册时写入每实例 nonce），
  禁用或卸载时自动注销协议并清理 `%LOCALAPPDATA%\dsh-desktop-notify` 轮询目录；插件重载时
  旧实例的注销因 nonce 不匹配而跳过，不会误删新实例的注册。设置页的「修复通知按钮协议」仍保留。
- 安装章节改为 DSH 生态的两种方式：本地目录 / 压缩包（`dsh plugin --profile web add link:...`、`file:...`，
  含 Release tarball），以及直接从 GitHub 安装（`dsh plugin --profile web add github:HonestShine/dsh-desktop-notify`）。

### 修复

- **Windows 通知身份**：通知头此前显示 AUMID 原文（`com.deepseek.dsh`）和默认图标，而不是应用名与图标。
  现在 `assets/resolve-aumid.ps1` 会读取开始菜单里已注册的 `DeepSeek Harness.lnk` 的 AppUserModelID，
  通知头显示 **DeepSeek Harness**；toast XML 同时带上安装目录 `resources/icon.png` 作为
  `appLogoOverride`，确保通知内显示鲸鱼图标。`windows.appId` 默认改为留空（自动识别），仅在自动
  识别失败时需要手工覆盖。
- `WinRtNotifier.close()` 现在使用解析后的 AUMID 关闭 toast（此前用配置里的 `windows.appId`，
  留空自动识别时无法关闭已显示的通知）。

## [0.1.0] - 2026-11-07

首个公开版本。适配 DeepSeek Harness `0.2.0-rc.2` / `0.2.1-rc.x` / `0.2.2-rc.1`。该历史版本中的 Linux 支持已在 0.2.3 移除（见 0.2.3 兼容性说明）。

### 新增

- **原生桌面通知**：Windows 使用 WinRT Toast（PowerShell），macOS 使用 terminal-notifier，Linux 使用 `notify-send`。
- **通知内审批按钮**：权限确认通知附带「拒绝」「允许一次」，通过 Windows 自定义协议 `dshnotify:` + VBS 回传
  rendezvous JSON，直接把结果交回 Host 的 `approval/request` waterfall。
- **前台回退**：窗口在前台、用户切回前台或通知超时后，自动退回 DSH 原生审批面板。
- **事件提醒**：提问（`user-questions/request`）、任务完成（根会话 `running → idle`）、会话错误
  （`agent/error`，2 秒去重），三类提醒可单独开关并可限制为仅后台。
- **离开判定**：窗口虽在前台但超过 `presence.idleSeconds`（默认 180 秒，0 关闭）无键鼠输入时按离开处理。
- **会话标题**：通知正文优先使用会话标题，回退到工作目录名。
- **设置页**：0.2.0/0.2.1 通过 DOM 补丁给「通知提醒」入口加铃铛图标，0.2.2+ 使用原生
  `settings.section.icon`，失败时静默回落到默认齿轮。
- **通知铃声**：`system` / `bundled` / `custom` / `none` 四种模式，支持试听；内置原创提示音
  `assets/notify.wav`。
- **可复用服务**：Host 注册 `ctx.desktopNotify`，其他插件可调用 `show()` 弹出带按钮的通知。
- **Windows 协议修复**：设置页可重新注册 `dshnotify:` 协议，并在确认后打开系统通知设置。

### 安全

- `dshnotify:` 协议回传的 `token` 与 `decision` 在 `assets/activate.vbs` 与 `lib/winrt.js` 两层校验：
  token 必须是本插件生成的 UUID，decision 必须匹配协议安全字符集，构造的 URI 无法借 token 路径穿越或覆盖
  rendezvous 目录外的文件。

### 兼容性

- peer 依赖放宽为 `@deepseek-ai/cordis ^4.0.0`、`@deepseek-ai/schemastery ^3.18.0`，同时兼容
  0.2.0 的 cordis `~4.0.4` / schemastery `~3.18.4` 与 0.2.2 的 cordis `~4.1.0` / schemastery `~3.19.0`。
- `displayReason` 按 0.2.x 的 `{ en, zh, ... }` 本地化对象处理，并随界面语言取值。
- `configForms` 改为可选注入：缺失时通知、审批、presence 仍工作，仅不显示设置页。

### 已知限制

- macOS 通知身份显示为 terminal-notifier（node-notifier 限制）。
- Windows 自定义音频仅支持 `.wav`；按钮回传依赖 Host 进程存活。
- Linux 通知内按钮需要 libnotify 0.7.10+ 且通知守护进程支持 actions。
- 关闭应用后不会补发通知。

[0.1.0]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.0
[0.1.1]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.1
[0.1.2]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.2
[0.1.3]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.1.3
[0.2.0]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.0
[0.2.1]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.1
[0.2.2]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.2
[0.2.3]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.3
[0.2.4]: https://github.com/HonestShine/dsh-desktop-notify/releases/tag/v0.2.4
