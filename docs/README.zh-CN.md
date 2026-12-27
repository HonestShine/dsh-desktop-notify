# dsh-desktop-notify

[English](../README.md) | 中文

[![Release](https://img.shields.io/github/v/release/HonestShine/dsh-desktop-notify)](https://github.com/HonestShine/dsh-desktop-notify/releases)
[![npm](https://img.shields.io/npm/v/@honorshine/dsh-desktop-notify)](https://www.npmjs.com/package/@honorshine/dsh-desktop-notify)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](../LICENSE)

DeepSeek Harness 桌面端的原生通知插件：在系统通知里直接处理权限请求（拒绝 / 允许一次），并为任务完成、提问与错误提供提醒；通知铃声支持系统提示音、内置铃声、自定义音频与静音。

## 功能

- **桌面端原生通知**：Windows（WinRT toast + `dshnotify:` 协议回传）与 macOS（品牌化为 DeepSeek Harness 的受管 terminal-notifier helper，支持点击激活宿主 `.app`）；DSH Web 端不在支持范围内。
- **通知内按钮**：权限确认通知附带「拒绝」「允许一次」，点击后直接把结果交回 Host 的 `approval/request` waterfall。
- **前台回退**：默认只在窗口不在前台时接管；窗口在前台、用户切回前台或通知超时后，自动退回 DSH 原生审批面板。
- **其他提醒**：提问、任务完成、会话错误；均可单独开关，并可限制为仅后台提醒。任务完成文案会区分真实结束原因（completed / blocked / max-tokens / aborted / interrupted / error），并附带最后一条回复的短摘要与用时。
- **离开判定**：窗口虽在前台，但超过设定秒数没有键鼠输入也按离开处理（默认 180 秒，0 关闭）。
- **会话标题**：通知正文优先使用会话标题，退回到工作目录名。
- **铃铛入口**：设置左侧导航的「通知提醒」使用铃铛图标（0.2.2+ 走原生 `settings.section.icon`；0.2.0/0.2.1 走 DOM 补丁，结构变化时静默回落到默认齿轮）。
- **自定义铃声**：`system` / `bundled` / `custom` / `none` 四种模式，设置页可试听；文件铃声 8 秒封顶，回窗立即停止。
- **交互提示音**：权限确认与提问（含计划征询）触发时**仅在 DSH 是活动窗口时**播放独立提示音；在后台时改用系统通知与配置的通知铃声。交互提示音与通知铃声分开配置，支持 `bundled` / `custom` / `none` 与试听。
- **审批通知点击聚焦（Windows）**：默认点击审批通知正文或任一按钮都回传结果，不抢占焦点，且不受“仅后台接管”开关影响；显式开启后才会在点击时激活 DSH。
- **可复用服务**：Host 注册 `ctx.desktopNotify`，其他插件可调用 `show()` 弹出带按钮的通知。
- **Windows 通知身份**：按顺序尝试候选——`windows.appId`（支持分号分隔多个）、环境变量 `DSH_NOTIFY_AUMIDS`、安装包注册的 `DeepSeek Harness.lnk` 的 AppUserModelID、最后是内置兜底值。每个候选都会用 WinRT notifier 的 `Setting` 校验是否真的被 Windows 注册，因此通知头能显示真实应用名与图标；最终采用的身份、来源与校验状态会出现在状态接口与设置页。
- **程序化提问提醒**：`run_code` 内调用的 `ask_user_question` 不会触发 `user-questions/request`，因此额外监听工具分发事件；两条路径共享「会话 + 问题摘要」的 5 秒去重键，同一提问不会提醒两次，并发会话也不会互相吞掉。
- **诊断面**：40 条有界决策环记录「为什么没弹」；`GET /desktop-notify/debug` 返回决策、turn 缓存与在播音效数；`POST /desktop-notify/silence` 立即停止在播音效。
- **健康检查**：`GET /desktop-notify/health` 返回当前通知链路的稳定结论（`ok` / `warn` / `error`），包括身份是否通过 Windows 校验、`dshnotify:` 协议是否注册，以及可执行的修复动作。
- **Windows 协议修复**：设置页可重新注册 `dshnotify:` 协议，并在确认后打开系统通知设置。
- **macOS 通知注册修复**：设置页可在确认后刷新受管的通知注册，无需关闭 DSH。它会重新向 LaunchServices 注册授权应用与活动代际 helper，并可重启已停止的 LaunchAgent，或从已安装的包重建缺失的自有服务；不会改变已安装的包。

## 平台支持

DeepSeek Harness 桌面端仅提供 Windows 与 macOS 安装包，本插件只面向这两个平台；DSH Web 端不在支持范围内。

| 能力 | Windows | macOS |
|---|---|---|
| 通知显示 | WinRT Toast（PowerShell） | DeepSeek Harness（受管 terminal-notifier helper） |
| 通知内按钮 | 支持（`dshnotify:` 租约协议 + PowerShell） | 支持（`-action` stdout 回调） |
| 点击回传 | VBS 写入 rendezvous JSON | stdout 上的 `@ACTIONCLICKED` / `@CLOSED` / `@TIMEOUT` |
| 点击激活 | 协议回调聚焦 DSH | `-activate`，使用自动检测或覆盖的 bundle id |
| 系统提示音 | toast `<audio ms-winsoundevent:...>` | 系统声音名（Bottle 等） |
| 自定义音频 | **仅 .wav**（SoundPlayer） | `afplay` 支持的格式 |
| 通知身份 | `DeepSeek Harness`（自动复用安装包快捷方式）+ 应用图标 | `DeepSeek Harness`（安装时品牌化的 helper）+ DSH 桌面图标 |
| 交互提示音 | 支持（`SoundPlayer` 播放内置/自定义 .wav） | `afplay` |

> 生命周期控制器会在 `~/Applications/DSH Desktop Notify.app` 安装固定的通知授权副本。它把随依赖提供的 `terminal-notifier` helper 的显示名称改写为 **DeepSeek Harness**，换入 DSH 桌面图标，为 helper 分配独有的 `com.honorshine.dsh-desktop-notify` bundle identifier，并进行临时签名。受管通知服务仍运行记录在代际目录中的 helper。macOS 通知权限与已签名 helper 绑定，因此请在 **系统设置 → 通知** 中允许 **DeepSeek Harness**；更新改变 helper 签名后可能需要再次允许。该应用包属于安装的一部分：删除或修改它可能导致通知权限无法续期或无法清理。能解析到宿主 bundle id 时，点击通知会激活 DSH；设置页会显示检测到的 id，并允许覆盖。macOS 不支持 `macos.customNotifierPath`；该值非空时通知服务会报告不可用，清空后才能恢复。

## DSH 兼容性

DSH 目前以预发布形式发布（`0.2.x-rc.x`、`0.3.0-rc.x`、`0.4.0-alpha.x`、`0.4.0-rc.x`）；本插件按 **0.2.0-rc.2 / 0.2.1-rc.5 / 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.3 / 0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-alpha.1 / 0.4.0-rc.1** 审计并适配，覆盖 0.2.0/0.2.1/0.2.2 各中间 RC（含 0.2.2-rc.1 / rc.2 / rc.3 / rc.4）。

| DSH | 设置导航图标 | 配置表单 | 通知/审批 |
|---|---|---|---|
| 0.4.0-rc.1 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 已审计 Windows 范围；与 0.4.0-alpha.1 相比插件相关的事件、审批/提问、设置与路由契约不变；兼容 `agent/request-finish`、Agent/SubAgent 重构以及 Cordis 4.3.0 / Schemastery 3.21.0 |
| 0.4.0-alpha.1 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 与 rc.5 一致；插件相关的事件、审批/提问、设置与路由契约不变；兼容 Cordis 仅接受选项对象与冒号服务键的变更；上游移除工作流工具 |
| 0.3.0-rc.5 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 与 rc.4 一致；仅 pwsh 工具可选 `description` 处理与终端卡片超时转后台展示变化 |
| 0.3.0-rc.4 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 与 rc.3 一致；仅 Bash 工具可选 `description` 处理与终端卡片展示变化 |
| 0.3.0-rc.3 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 与 rc.2 一致；审批/提问事件不变；仅新增超时自动拒绝的 UI 倒计时 |
| 0.3.0-rc.2 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 与 rc.1 一致；无插件相关接口变化 |
| 0.3.0-rc.1 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 路由鉴权改由 web-server `auth` 负责；审批/提问事件不变 |
| 0.2.2-rc.5 / 0.2.2-rc.4 / 0.2.2-rc.3 / 0.2.2-rc.2 / 0.2.2-rc.1 | 原生 `settings.section.icon` | `configForms` + `volatile` 字段 | 不变 |
| 0.2.1-rc.5 / 0.2.1-rc.4 | DOM 补丁 | `configForms` + `volatile` 字段 | 不变 |
| 0.2.0-rc.2 | DOM 补丁 | `configForms` + `volatile` 字段 | 不变 |

适配要点：

- peer 范围为 `@deepseek-ai/cordis ^4.0.0 || >=4.2.2-alpha.3 <5.0.0-0`、`@deepseek-ai/schemastery ^3.18.0 || >=3.20.2-alpha.3 <4.0.0-0`，兼容 0.2.0 的 cordis `~4.0.4` / schemastery `~3.18.4`、0.2.2 的 cordis `~4.1.0` / schemastery `~3.19.0`、0.3.0-rc.1 / rc.2 的 cordis 4.2.0 / schemastery 3.20.0、0.3.0-rc.3 / rc.4 / rc.5 的 cordis 4.2.1 / schemastery 3.20.1、0.4.0-alpha.1 随附的预发布 cordis 4.2.2-alpha.3 / schemastery 3.20.2-alpha.3，以及 0.4.0-rc.1 随附的 cordis 4.3.0 / schemastery 3.21.0。
- 宿主版本要求通过 `package.json` 的 `engines.dsh: >=0.2.0-rc.2 <0.5.0-0` 声明（顶层优先于 `dsh.engines.dsh`），插件市场据此显示 DSH 版本要求。
- 已按 0.2.2、0.3.0 与 0.4.0 版本线核对其插件相关接口：`approval/request` 与结果词表、`user-questions/request`、`agent/status|error|disposed`、`sessionTitle.get`、`connection.requestRejection`（0.2.x）/ web-server 路由 `auth` 与 `connection.admit`（0.3.0）、`typertGateway.hasLiveClient`、`configForms.get/mutate/whileServed`、`settings.section` 与 volatile 表单过滤（含 0.3.0-rc.2、0.3.0-rc.3、0.3.0-rc.4、0.3.0-rc.5、0.4.0-alpha.1 与 0.4.0-rc.1）。
- 0.3.0-rc.1 移除了 `connection.requestRejection`，HTTP 路由改为声明 `auth: 'required'` 并由宿主执行准入检查；插件在旧接口存在时保留旧校验，否则交给路由规则，因此两条版本线都能工作。
- 0.3.0-rc.1 给 `user-questions/request` 增加 `wait`、给提问增加 `intent`（`plan-review` / `approval`）展示提示、给审批增加 `displayReason`；均为增量变化，通知文案与 `allowed-once` / `rejected` 结果词表不变。
- 0.2.2-rc.2/rc.3 仅有向后兼容变化：`settings.section` 上下文的 `openSettings` 增加可选 `sectionId`、`ui-approval` 插槽增加可选 `warning` 字段、user-questions 放宽历史普通 fork 提问；approval/question 事件与结果词表未变。
- 0.3.0-rc.2 为 68 个提交的增量版本；与插件相关的接口文件与 rc.1 完全一致，无需改代码。上游变化是 CUA bundle 退休/迁移与插件管理器插槽新增（`plugins.item.control`、`openItem`），不涉及通知、审批、提问或设置契约。
- 0.3.0-rc.3 为 98 个提交的增量版本；插件相关的事件、审批/提问请求与设置契约与 rc.2 一致，无需改代码。上游变化是 CUA 默认启用、审批/提问客户端自动拒绝倒计时 UI 与 cordis 4.2.1 / schemastery 3.20.1 版本升级。
- 0.3.0-rc.4 为 4 个提交的增量版本；完整 tag 对比共 462 个变更路径，绝大多数是 package.json 版本号，非 package.json 仅 12 个（Bash 工具可选 `description` 处理与终端卡片展示变化）。插件相关的事件、审批/提问请求、设置与路由契约与 rc.3 一致，无需改运行时代码。cordis 4.2.1 / schemastery 3.20.1 与 rc.3 相同。
- 0.3.0-rc.5 为 7 个提交的增量版本；完整 tag 对比共 999 个变更路径，绝大多数是 package.json 版本号，源码变化仅限 pwsh 工具接受省略 `description` 及终端卡片对超时转后台命令的展示，以及测试、README 与快照。插件相关的事件、审批/提问请求、设置与路由契约与 rc.4 一致，无需改运行时代码。cordis 4.2.1 / schemastery 3.20.1 与 rc.4 相同。
- 0.4.0-alpha.1 为 844 个提交的增量版本；插件相关的事件、审批/提问请求、设置与路由契约与 0.3.0-rc.5 一致，无需改运行时代码。上游移除工作流工具、`ctx.on`/`ctx.once` 仅接受 `EventOptions` 对象并将关联服务键迁移为 `:`；插件已使用选项对象且无带点号的关联服务键。0.4.0-alpha.1 随附 cordis 4.2.2-alpha.3 / schemastery 3.20.2-alpha.3（已由放宽的 peer 范围覆盖），并要求 Node `^24.22.3 || >=26.13.1`，插件现有 Node 范围已覆盖。
- 0.4.0-rc.1 针对 Windows 端完成审计；与 0.4.0-alpha.1 相比，插件相关的事件、审批/提问请求、设置与路由契约未变，因此无需修改 Windows 运行时代码。上游用 `agent/request-finish` 取代 `agent/request-error`，重构 Agent/SubAgent 生命周期，移除 `AgentLoop.create`（改由 `ctx.agents.create`），迁移仅类型导入，并随附 Cordis 4.3.0 / Schemastery 3.21.0（现有 peer 范围已覆盖）；0.4.0-rc.1 要求 Node `^24.22.3 || >=26.13.1`，插件现有 Node 范围已覆盖。本次预览未重新验证 macOS。
- 0.2.2-rc.4 为修复版本（模型异常响应、LiveShare 桌面端创建分享），与插件相关的接口文件逐项比对与 rc.3 一致，无需改代码。
- 0.2.2-rc.5 为体验优化版本（DeepSeek 模型使用服务端搜索、不计次收费），与插件相关的接口文件逐项比对与 rc.4 一致，无需改代码。
- `displayReason` 在 0.2.x 是 `{ en, zh, ... }` 本地化对象（不是字符串）；插件会按当前界面语言取值。
- 0.2.2 的 `settings.section.icon` 是新增 slot；0.2.0/0.2.1 没有该 slot，插件自动回落到 DOM 补丁，因此三个版本都能显示铃铛。
- `configForms` 改为可选注入：如果某个组合不提供它，通知、审批、presence 仍工作，只是不显示设置页。

## 安装

两种方式，任选其一。装完重启 `dsh web`（桌面端则完全退出后重开），再 F5 刷新浏览器，即可在 **设置 → 通知提醒** 看到配置页。

### 方式 A：已有本插件的完整资源包（本地目录 / 压缩包）（推荐）

适用于别人直接发你一个 zip，或你手上已有一份解压好的插件目录（目录里应有 `package.json`、`cordis.patch.yml`、`lib/`、`assets/`、`README.md`）。

```powershell
# 1) 解压到一个固定、以后不会移动或删除的目录（不要放临时目录/下载目录）
#    例：D:\Plugins\dsh-desktop-notify
#    要安装的是「包含 package.json 的那一层」，不要多套一层同名目录

# 2) 确认关键文件都在（缺 assets/ 会导致没图、没声）
Test-Path "D:\Plugins\dsh-desktop-notify\package.json",
          "D:\Plugins\dsh-desktop-notify\cordis.patch.yml",
          "D:\Plugins\dsh-desktop-notify\lib\winrt.js",
          "D:\Plugins\dsh-desktop-notify\assets\notify.wav"

# 3) 如果之前装过同名插件，先卸载避免版本冲突
dsh plugin --profile web remove dsh-desktop-notify

# 4) 用绝对路径安装（路径含空格要加引号）
dsh plugin --profile web add link:D:\Plugins\dsh-desktop-notify
```

说明：

- `link:` 是软链安装：源目录里的文件改了立即生效；但安装后不能移动/重命名该目录，移动了要重新 `add` 一次。
- 本地目录没有 `node_modules` 时，`link:` 安装前先在插件目录执行 `pnpm install`（macOS 的 terminal-notifier 适配需要 `node-notifier`；Windows 走 WinRT，通常不装也能弹通知）。
- 想用拷贝安装：`dsh plugin --profile web add file:D:\Plugins\dsh-desktop-notify`（pnpm 会把依赖一起装；此后源目录再改不会同步，需要重新 `add`）。
- Release 页的 `dsh-desktop-notify-<version>.tgz` 也可以直接装：`dsh plugin --profile web add file:D:\Downloads\dsh-desktop-notify-<version>.tgz`。

### 方式 B：直接从 GitHub 安装

无需本地克隆，一条命令：

```powershell
dsh plugin --profile web add github:HonestShine/dsh-desktop-notify
```

- 想固定某个版本：`dsh plugin --profile web add github:HonestShine/dsh-desktop-notify#v4.1.1-rc.1`（稳定版：`#v4.1.0`）
- pnpm 会把依赖记录成 `github:HonestShine/dsh-desktop-notify#<commit sha>`；`dsh plugin` 会自动把带 `dsh.bundle` 的包加入该 profile 的 `dsh.profile.bundles`，不需要手工改 `cordis.patch.yml`。
- 本插件没有构建脚本，git 安装时 pnpm 的 `prepare` 只会安装依赖（`node-notifier`），通常不会触发 `allowBuilds` 提示。
- 需要 Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`（`node-notifier@12` 的引擎要求，已写入 `package.json` 的 `engines`）。

### 方式 C：从 npm 安装

插件已发布为 `@honorshine/dsh-desktop-notify`，预构建安装免 `allowBuilds` 授权：

```powershell
dsh plugin --profile web add @honorshine/dsh-desktop-notify
```

- 固定版本：`dsh plugin --profile web add @honorshine/dsh-desktop-notify@4.1.0`
- npm 包的 `repository` 字段指向本仓库，市场会自动关联下载量。

### 说明

- **外部生命周期控制器（Windows 与 macOS）**：关闭 DSH 后，用独立控制器把安装、更新、修复、卸载作为可恢复的事务执行：

```powershell
# 在解压后的代码目录运行；安装后也提供 dsh-notify-lifecycle 命令。
node bin/dsh-notify-lifecycle.js install --profile web --spec .\honorshine-dsh-desktop-notify-4.1.1-rc.1.tgz
node bin/dsh-notify-lifecycle.js uninstall --profile web
node bin/dsh-notify-lifecycle.js status --profile web
```

`install` 与 `update` 的 `--expected-version <version>` 为可选参数。提供时，控制器拒绝其他已安装版本并回滚；省略时，以通过 `dsh plugin add` 安装后包报告的版本准备 payload。

控制器检测到 DSH 仍在运行会拒绝操作。唯一的例外是 macOS 设置页的**修复通知按钮协议**动作（`POST /desktop-notify/repair-macos`）：它不改变已安装的包，因此可以在 DSH 进程运行期间执行；未完成的事务日志仍会阻止它。Windows 上外部控制器安装包、注册自己拥有的 `dshnotify:` 协议并核对完整拓扑；macOS 上它注册每用户通知 LaunchAgent：控制器把独立 Node 运行时、消息代理和随依赖提供的 `terminal-notifier.app` 固定到自己的状态目录，再通过 `launchctl` 加载任务。无显式覆盖时，它查找 DSH Desktop 随附的 Node.js 22+ 运行时，否则依次尝试当前非 Electron 的 Node 进程、PATH 上的 `node` 与 Homebrew/系统标准位置。它同样优先使用 `DSH_BIN`，其次查找已安装 Desktop 应用随附的 DSH CLI，再回退到 PATH 上的 `dsh`。包括 `DSH_NODE_EXECUTABLE` 在内的 Electron 应用二进制会被识别并拒绝作为后台运行时；只有布局非标准且需要独立的 Node.js 22+ 可执行文件时才需设置 `DSH_NOTIFY_NODE`。每个固定的 helper 在发布前都会改写为 DeepSeek Harness 名称、换入 DSH 图标、分配本插件独有的 `com.honorshine.dsh-desktop-notify` bundle identifier 并临时签名。控制器同时在 `~/Applications/DSH Desktop Notify.app` 安装固定的通知授权副本，让 macOS 可以把 helper 显示为用户可见的通知应用。该路径下已有的应用包只有在内容与本插件某个受管代际一致时才会被替换，外来或被修改的副本绝不会被覆盖。每次安装、更新、修复和卸载都会在改变状态前保存带校验和的备份并写入预写日志。macOS 更新和修复会核对 plist 内容、文件归属与代际哈希，切换活动代际，按需重启受管任务，并要求精确匹配的新代返回经过认证的健康响应。安装和修复还会在授权副本缺失或过期时恢复并校验它，并在替换旧 helper 前备份；未知或被修改的应用包会报告为冲突。若安装或更新的后续步骤失败，回滚会恢复原来的包、注册和被替换的 helper，或删除该失败事务新建的 helper。卸载先注销并验证不存在，再调用 `dsh plugin` 移除包并确认两侧均已消失。任何一步失败都会恢复原来的包与注册；卸载最多尝试三次，每次重试前恢复先前可用的安装。外来、被修改或归属不明的注册不会被覆盖或删除。macOS 的回滚与重试会在 bootout 和删除 plist 之前重新核对归属，因此并发替换的 plist 会被保留；替换或删除受管 helper 前，控制器先从 LaunchServices 注销该 helper；成功安装、更新、修复或已完成恢复后还会注销非活动代际的 helper，而卸载会先注销授权应用与所有受管代际 helper 再删除文件。只有当授权应用内容与受管 helper 一致时，卸载才会删除它，随后只删除控制器代际目录中名称符合 UUID 的普通代际或暂存目录，其他条目原样保留。若进程在事务中途被终止，请关闭 DSH 后先运行 `node bin/dsh-notify-lifecycle.js recover` 再重试；若 DSH 仍在运行，恢复会拒绝继续未完成事务。普通 `dsh plugin add/remove` 不提供这套跨包事务。
- 上面命令里的 profile 是 `web`（`dsh web` 用的 profile）。桌面端（Electron）的 `desktop` profile 由应用自己管理；已安装的 DSH 0.3.0-rc.5 CLI 在 Desktop 初始化该 profile 后接受 `--profile desktop`。可使用桌面端内置的 `plugin_manager` 或该 CLI 安装包；运行外部生命周期控制器管理 LaunchAgent 前请关闭 DSH。
- **通知服务生命周期**：启用时先取得带心跳的 generation 租约，再向 `%LOCALAPPDATA%\dsh-desktop-notify\protocol\v1` 部署带所有权标记的稳定 PowerShell 入口及 GUI 子系统启动垫片，成功后才注册 `HKCU\Software\Classes\dshnotify`。注册的命令通过 `wscript.exe` 启动垫片，不创建控制台窗口；垫片只接受规范协议参数，并以固定的隐藏窗口参数运行稳定入口。原生事务锁串行化注册，拒绝覆盖其他存活所有者或外来/被修改的注册键或启动文件。官方 4.0.0 的控制台注册仅用于经核对的升级迁移。禁用或卸载先撤下自己的租约，再仅删除与当前 generation 及完整拥有拓扑精确匹配的注册；修改过或属于新实例的注册绝不误删。注销成功后还会清理本次部署的稳定入口与启动器文件，仅接受精确字节或换行归一后相同的文本，保留被修改、外来或重解析点文件。清理操作只删除与官方包字节完全一致的协议文件。进程被强杀或机器断电留下的状态不会在发生瞬间被清理：旧租约过期后，下一次获取所有权（启动、启用或修复）会由原生补偿清除陈旧 generation 心跳、孤立 inbox 及自身中断留下的临时文件；存活所有者仍构成冲突，外来、被修改或重解析点文件仍阻止接管。
- Windows 与 macOS 卸载都请用上面的 `dsh-notify-lifecycle uninstall`，不要只执行 `dsh plugin --profile web remove`：这会绕过外部控制器，在 Windows 留下协议注册，或在 macOS 留下 LaunchAgent。
- 插件写入 profile，影响该 profile 的所有会话；禁用/卸载后恢复原生行为。
- 首次安装后若设置页没有立即出现，重启 `dsh web` 再 F5 刷新。

## 使用

### 权限确认

1. 让窗口失去焦点（切到其他应用或最小化）。
2. 触发一次需要审批的工具操作。
3. 系统通知出现「拒绝 / 允许一次」；点击后工具立即继续或被拒。
4. 如果切回 DSH 窗口，通知会被关闭并改由应用内审批面板处理。

在 Windows 上，审批通知默认保持当前前台窗口不变，可直接点击通知按钮或点击正文关闭通知，不必切换到 DSH。若希望点击时激活 DSH，再开启「点击审批通知时激活 DSH」。两个按钮仍会立即回传审批结果；该选项不影响其他通知或 macOS。

窗口在前台时不会弹通知，直接使用原生面板；此时 DSH 是活动窗口，**交互提示音会响**。窗口在后台时改用系统通知和配置的通知铃声（见下方「铃声」）。

### 其他提醒

- **提问提醒**：Agent 调用 `ask_user_question` 时通知；通知不接管问答，点击正文聚焦应用。
- **任务完成**：根会话的 `running → idle` 转变触发。若 Host 转发了 `session/event`，正文会带真实结束原因（completed / blocked / max-tokens / aborted / interrupted / error）、最后一条回复的短摘要与用时；否则回退到 0.2.1 的会话标题文案。
- **错误提醒**：根会话的 `agent/error` 触发；相同错误 2 秒内去重，错误后 5 秒内的 `idle` 不再补一条「回复完成」。

### 铃声

插件有两类声音，分开配置。

**通知铃声**（任务完成 / 错误提醒 / 带回传按钮的通知）在「设置 → 通知提醒 → 通知铃声」选择：

- **系统提示音**：Windows 使用 `Notification.Default`（可在「通知铃声」分组填写系统声音名覆盖）；macOS 使用 Bottle。
- **内置铃声**：`assets/notify.wav`，原创双音提示音，通过平台播放器播放。
- **自定义音频文件**：绝对路径。Windows 仅支持 `.wav`；macOS 取决于 `afplay`。
- **静音**：不播放铃声。

**交互提示音**（权限确认、提问/计划征询等需要你回应的交互）在「交互提示音」分组单独配置：

- 默认播放内置 `assets/alert.wav`（三连上行短音），与通知铃声明显不同；
- `custom` 可选自定义 `.wav`，`none` 静音；
- **仅在 DSH 是活动窗口时播放**：窗口在前台、显示应用内审批面板或提问提示时播放交互提示音；DSH 在后台时改用系统通知与配置的通知铃声，后台提醒不再播放交互提示音；
- 同一提示 800ms 内只会响一次，避免审批/提问同时到达时叠音；Windows 上会同时静音该次交互 toast 的自带提示音，避免双响。

「试听」按钮会按当前模式实际播放一次。文件铃声是提示音而不是播放器：最长 8 秒，窗口回到前台会立即停止。

## 配置项

配置文件位于 profile 的 `cordis.patch.yml`（设置页写入），entry id 为 `desktop-notify`：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 插件总开关 |
| `approval.enabled` | `true` | 接管权限确认通知 |
| `approval.onlyWhenHidden` | `true` | 仅窗口不在前台时接管 |
| `approval.focusOnClick` | `false` | Windows：点击审批通知正文或按钮时激活 DSH；`false`（默认）回传结果但不改变当前前台窗口，需显式开启 |
| `approval.timeoutSeconds` | `30` | 通知等待上限（5–300） |
| `events.question` | `true` | 提问提醒 |
| `events.turnEnd` | `true` | 任务完成提醒 |
| `events.errors` | `true` | 错误提醒 |
| `events.onlyWhenHidden` | `true` | 三类提醒仅后台 |
| `sound.mode` | `bundled` | `system` / `bundled` / `custom` / `none` |
| `sound.file` | `""` | 自定义音频绝对路径 |
| `sound.systemName` | `""` | Windows/macOS 系统声音名覆盖 |
| `attention.enabled` | `true` | DSH 为活动窗口时在权限确认 / 提问播放交互提示音；后台改用通知和通知铃声 |
| `attention.mode` | `bundled` | 交互提示音来源：`bundled` / `custom` / `none` |
| `attention.file` | `""` | 自定义交互提示音的绝对路径 |
| `windows.appId` | `""` | 可选：手工指定 Windows AppUserModelID；留空自动读取已注册的 `DeepSeek Harness.lnk` |
| `windows.duration` | `long` | Windows toast 展示时长（`short` / `long`）；Windows 对带按钮的 toast 可能忽略该值 |
| `macos.customNotifierPath` | `""` | macOS 已弃用；必须留空，受管服务只使用固定版本的 helper |
| `macos.activateBundleId` | `""` | 传给 `terminal-notifier -activate` 的 bundle id；留空自动检测宿主 `.app` |
| `presence.staleSeconds` | `120` | 客户端在场状态过期时间 |
| `presence.idleSeconds` | `180` | 前台但无输入超过该秒数按离开处理；0 关闭 |

## 故障排查

### Windows 通知不出现或按钮无反应

1. 打开 **设置 → 系统 → 通知**，确认「通知」总开关与 DeepSeek Harness 的通知都开启，且专注助手/勿扰没有拦截。
2. 通知头应显示 **DeepSeek Harness** 和应用图标。插件会自动读取开始菜单里 `DeepSeek Harness.lnk` 的 AppUserModelID（安装包已创建）；如果显示成了 AUMID 原文或图标不对，确认该快捷方式存在，或在 **设置 → 通知提醒 → 高级 → Windows 通知身份** 里手工填写 AppUserModelID 覆盖。
3. 正常情况下插件启用时会自动注册 `dshnotify:`（禁用/卸载时自动注销）；若按钮失效，可在插件设置页点击「修复通知按钮协议」重新注册；注册表项位于 `HKCU\Software\Classes\dshnotify`，通过 GUI 子系统程序 `wscript.exe` 调用每用户稳定启动垫片 `%LOCALAPPDATA%\dsh-desktop-notify\protocol\v1\protocol-launcher.vbs`，不依赖可被更新替换的插件包脚本路径。启动垫片校验规范的 `dshnotify:` 参数，再以隐藏窗口方式启动稳定入口 `protocol-entry.ps1`。
4. 按钮点击会启动 `wscript.exe` 启动垫片，由它把动作交给稳定入口并写一个 JSON 到 `%LOCALAPPDATA%\dsh-desktop-notify\actions`，Host 在存在待处理按钮时轮询消费。若该目录没有新文件，检查 Windows 是否拦截了 `wscript.exe`，或安全软件是否阻止了自定义协议或其隐藏的 PowerShell 子进程；`GET /desktop-notify/debug` 可查看最近的抑制原因。
5. 系统提示音由 toast 的 `<audio ms-winsoundevent:...>` 播放；自定义/内置铃声由 `SoundPlayer` 播放。两者都不响时检查系统通知声音设置。

> Windows 的按钮回传依赖 Host 进程存活；应用退出后，历史通知中的按钮不会再被处理。协议注册写在当前用户注册表，不需要管理员权限。

### macOS

- 安装或修复后，请在 **系统设置 → 通知 → DeepSeek Harness** 中允许通知。macOS 26 可能不会自动弹出权限提示；从 `~/Applications` 打开一次授权应用可让该条目出现在通知设置中。由于更新会改变 helper 的临时签名，请在更新后重新检查该权限。从 `4.1.0-rc.4` 升级时启用了新的 bundle identifier（`com.honorshine.dsh-desktop-notify`），macOS 会把它视为新的通知应用，需要再次允许 **DeepSeek Harness**。
- 通知身份是带 DSH 桌面图标和本插件独有 `com.honorshine.dsh-desktop-notify` bundle identifier 的 DeepSeek Harness（见上），不再沿用上游 terminal-notifier 的通知身份。
- 审批通知附带**拒绝**与**允许一次**按钮。terminal-notifier 会通过 stdout 输出被点击按钮的原始标签，受管代理将其映射回对应的动作 id；关闭通知或超时不会返回决定，DSH 继续使用原生审批面板。动作标签最多 24 个字符，最多接受 3 个按钮。
- 安装、更新与修复会在 `~/Applications/DSH Desktop Notify.app` 维护固定的通知授权应用，而 LaunchAgent 执行的是 `~/Library/Application Support/dsh-desktop-notify/lifecycle/v2` 下按代际固定的副本。授权路径上外来或被修改的应用会被拒绝，而不是被覆盖。卸载只删除内容与受管 helper 一致的应用。受管 helper 在替换或删除前会从 LaunchServices 注销；成功安装、更新、修复或恢复还会注销非活动代际的 helper，卸载会注销所有受管 helper 路径。被移除通知应用的系统通知历史及设置记录仍由 macOS 自己保存。
- 点击激活使用从宿主 `.app` 的 `Contents/Info.plist` 读取的 bundle id；仅当自动检测不正确时才需要设置 `macos.activateBundleId`。
- 通知通过标签为 `com.honorshine.dsh-desktop-notify.notification-service` 的每用户 LaunchAgent 投递。只能通过 `dsh-notify-lifecycle` 注册、修复、查询状态或注销；直接移除插件包会留下失效任务。
- 通知动作失效或受管服务被停止、移除后，可在设置状态卡点击**修复通知按钮协议**并确认。该动作在 DSH 保持打开时执行，重新向 LaunchServices 注册授权应用与活动代际 helper，并在需要时重启或重建自有 LaunchAgent。未完成的事务日志存在时会拒绝，请先完成对应恢复。若权限被重置，请随后在系统设置中再次允许 **DeepSeek Harness**。
- 服务把固定版本的运行时、helper 与仅当前用户可读的凭据保存在 `~/Library/Application Support/dsh-desktop-notify/lifecycle/v2`；它不从可替换的插件包加载可执行文件。服务缺失、不健康、未注册或活动代不匹配时通知会明确失败，不静默启动临时 terminal-notifier 进程。
- macOS 受管服务不支持 `macos.customNotifierPath`；要使用通知必须清空该设置。
- macOS 实现由平台专属单元测试、模拟控制器测试与 macOS 本机安装验证共同覆盖。自动化测试还覆盖交互式 helper 结果、认证后的协议 v2 投递、helper 品牌化与签名、可选 expected version 的安装与更新、helper 替换回滚、失败安装新建 helper 的删除、授权应用恢复与冲突处理、修复与已完成恢复后的 LaunchServices 清理、DSH 运行中修复（服务健康、LaunchAgent 已停止和服务缺失）、DSH 运行中拒绝恢复活动事务、回滚时保留并发出现的外来 plist，以及卸载时保留代际缓存目录中的无关条目。

## 架构

- **Host 插件**（`index.js`）：注册 Cordis Service `desktopNotify`；监听 `approval/request`（`prepend + global`）、`user-questions/request`、`tool/ptc-dispatch-start|dispatch`、`agent/status`、`agent/error`、`agent/disposed`，并只读订阅 `session/event`（结束原因 + 回复文本，按会话有界缓存）；Windows 走 `lib/winrt.js`（WinRT toast + 协议回传 + `assets/resolve-aumid.ps1` 解析通知身份），macOS 走 `lib/macos-service.js`（向 `assets/macos-notification-agent.mjs` 发送认证后的回环请求）与 `lib/macos.js`（bundle id 检测），`lib/sound.js` 播放通知铃声与交互提示音（两个独立 `SoundPlayer`，8 秒封顶、可立即停止），`lib/presence.js` 维护多窗口焦点；交互提示音由 `attention.enabled` 与 `attention.mode` 控制，只有新鲜的焦点报告表明 DSH 是活动窗口时播放，后台提示改走配置的通知铃声；审批、提问瀑布与程序化提问共用 800ms 节流，提问先去重再播放提示音。
- **通知服务**（`assets/macos-notification-agent.mjs`）：每用户代理只在临时回环端口接受有大小限制、带时间戳和 HMAC 认证、随机标识仅可使用一次的请求。它把经校验的通知载荷映射到固定可执行文件和参数，不经过 shell，也不接受调用方选择的标志；并发 helper 进程有上限，关闭时只删除自己的就绪记录。密钥是仅当前用户可读的 32 字节随机文件。注册由控制器（`lib/macos-lifecycle.js`）独占管理；观察端和插件不会直接调用 `launchctl` 或修改 plist。
- **Client 插件**（`client.js`）：始终上报窗口焦点、空闲时间与 locale；在 `settings.section` 注册配置页，通过 `ctx.configForms.get('desktop-notify')` 读写 Host 配置，通过同源 `/desktop-notify/*` 路由做测试、试听、状态查询、诊断与 Windows/macOS 注册修复；0.2.2+ 注册原生 `settings.section.icon`，0.2.0/0.2.1 用 DOM 补丁（`data-shortcut-modal="settings"` + 标签 `<span>`），失败时保留外壳默认齿轮。
- **HTTP 路由**：`/desktop-notify/status|health|presence|test|preview-sound|preview-attention|open-notification-settings|repair-windows|repair-macos|debug|report|silence`，全部经过 `ctx.connection.requestRejection(req)` 鉴权，JSON body 上限 16 KiB。
- **Windows 行动作**：`assets/winrt-toast.ps1` 显示 toast；点击 `<action activationType="protocol" arguments="dshnotify:?token=<generation>.<token>&decision=...">` 调用稳定入口。入口仅接受规范 UUID 和已注册 generation 的有界动作标识，在该 generation 的私有收件箱创建单个新的有界意图文件，不执行也不解码 URI 数据。所属通知器只接受当前待处理按钮的第一次认领，消费后即删除；重放、过期 generation、超时与未知 token 均被忽略。
- **审批协同**：只有存在活跃 Client 时才把未决审批委托回原生面板；无 Client 时依赖通知按钮完成，硬上限 2 分钟后以 `unavailable` 关闭。
- **无 DSH 核心改动**：不修改 `app.asar`、Electron main/preload，不新增 IPC。

## 开发

```powershell
pnpm install
node --check index.js
node --check client.js
node test/unit.test.js          # node:test 直接运行（沙箱下不要用 --test spawn）
node scripts/winrt-probe.mjs 300   # Windows：真实 WinRT toast + 协议按钮回传
node scripts/winrt-probe.mjs 300 --auto  # Windows：同上，并通过稳定入口自动模拟点击
node scripts/notify-probe.mjs 300  # macOS：terminal-notifier 探针
node scripts/make-chime.mjs        # 重新生成 assets/notify.wav 与 assets/alert.wav
```

> 探针默认等待用户点击按钮；`--auto` 会通过同一个已注册的 PowerShell 入口模拟点击。在 DSH 受限沙箱下，子进程或注册表写入可能被拦截，需在普通终端或提权沙箱中运行。实际运行时 Host 进程不受该沙箱限制。运行 `winrt-probe.mjs` 前请先禁用插件，确保只有探针持有 generation。

## 灵感来源

设置页的铃铛图标、空闲离开判定、会话标题正文等交互参考了开源项目 [dsh-notify-me](https://github.com/chromoany/dsh-notify-me)（MIT）。本项目只借鉴交互与实现思路，代码为独立实现；两者的定位不同：

- dsh-notify-me 以浏览器层为主，桌面端审批通知不带按钮；本插件把审批与通知都放在 Host 层，Windows 通知直接带「拒绝 / 允许一次」并由自定义协议回传。
- 尚未纳入、但值得后续考虑的能力：按会话静音、外部推送（Discord / Bark / Gotify / 飞书 / Server酱 / WxPusher / Webhook）、页面关闭后的宿主兜底、通知标题标记（🔔 / ✅）。
- 设置导航图标：0.2.2+ 走原生 `settings.section.icon`；0.2.0/0.2.1 只能做 DOM 补丁，宿主结构变化时回落到默认齿轮。

## 已知限制

- macOS 投递仍使用随依赖提供的 terminal-notifier 3 二进制。安装与修复会把复制后的应用包改写为 DeepSeek Harness、换入 DSH 桌面图标、分配本插件独有的 `com.honorshine.dsh-desktop-notify` bundle identifier 并进行临时签名。通知权限与已签名 helper 绑定，因此 macOS 可能要求先在系统设置中允许 **DeepSeek Harness**，更新后也可能需要再次允许。安装与修复会维护用于通知授权的 `~/Applications/DSH Desktop Notify.app`；若该 helper 被删除或修改后通知失效，请修复或重新安装集成。移除集成不会清除 macOS 自己保存的通知历史。
- Windows 使用 WinRT + 自定义协议；首次注册会写 `HKCU\Software\Classes\dshnotify`，注册命令使用系统 GUI 程序 `wscript.exe` 启动垫片。若安全软件拦截 `wscript.exe` 或其隐藏的系统 PowerShell 子进程，按钮回传不可用。遇到外来或被修改的注册或启动文件会报告冲突，不覆盖也不删除。
- Windows 自定义音频只支持 WAV；系统声音名必须以 `Notification.` 开头。
- 动作标签会被清洗（去除 `,`/`;`、开头 `-`，上限 24 字符）；动作 id 只保留字母、数字、`_`、`-`；最多 3 个按钮。
- 多个审批同时到达时只接管一个，其余交给应用内面板。
- 设置导航的铃铛图标：0.2.2+ 使用原生 slot；0.2.0/0.2.1 是 DOM 补丁，DSH 改设置面板结构后会静默回落到默认齿轮，不影响通知功能。
- 空闲判定从页面加载时开始计时；页面刚加载、人已经离开的情况下，第一次提醒最多会晚一个阈值（默认 180 秒）。
- 设置变更会触发 Host 插件重新加载；正在进行中的通知会关闭，未决审批会委托回面板。
- 更丰富的完成文案依赖 Host 把 `session/event` 转发给插件；没有转发时回退到会话标题文案（0.2.1 行为）。
- 文件铃声最长 8 秒并在回窗时停止，这是提示音设计，不是音频播放器。
- 无通知中心/历史；关闭应用后不会补发。

## 版本与发布

- 版本历史：中文翻译见 [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)，英文主文档见 [CHANGELOG.md](../CHANGELOG.md)。
- 发布包：GitHub Releases（`v0.1.0` 起）；同时发布到 npm：`@honorshine/dsh-desktop-notify`。
- 预览版本（`-rc.N`）仅通过 GitHub 预发布版（prerelease）分发预览包，不发布到 npm；npm 只接收正式版本。

## 文档

- 英文介绍：[README.md](../README.md)。
- 中文介绍：本文件（`docs/README.zh-CN.md`）。

## 许可证

插件代码 MIT。运行时依赖：

- [node-notifier](https://github.com/mikaelbr/node-notifier) — MIT
- SnoreToast（node-notifier 内置）— LGPL-3
- terminal-notifier（node-notifier 内置）— MIT

`assets/notify.wav` 与 `assets/alert.wav` 由 `scripts/make-chime.mjs` 合成，无第三方音频版权。
