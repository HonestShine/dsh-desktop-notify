/**
 * Turn the WinRT capability record into one user-facing health verdict.
 *
 * The useful part is not "is the plugin loaded" (the page would not render
 * otherwise) but "will the next toast actually be delivered". The answer is a
 * small closed set so the client can render a stable hint and one action.
 */

export const HEALTH_ACTIONS = Object.freeze({
  TEST: 'test',
  REPAIR: 'repair',
  RESTART: 'restart',
  EXPORT: 'export',
})

/**
 * @typedef {object} Health
 * @property {'ok'|'warn'|'error'} level
 * @property {string} code
 * @property {string} title
 * @property {string} hint
 * @property {string[]} actions
 */

/**
 * @param {object} input
 * @param {boolean} [input.enabled]
 * @param {string} [input.platform]
 * @param {object|null} [input.capabilities]
 * @param {{ ok?: boolean } | null} [input.lastDelivery]
 * @returns {Health}
 */
export function evaluateHealth({ enabled = true, platform = process.platform, capabilities = null, lastDelivery = null } = {}) {
  if (!enabled) {
    return verdict('warn', 'disabled', '通知提醒已关闭', '打开「启用通知提醒」后才会显示通知。', [])
  }
  if (platform === 'darwin') {
    if (capabilities === null || typeof capabilities !== 'object') {
      return verdict('warn', 'unknown', '还没有完成通知自检', '点击「重新检查」读取 macOS 通知能力。', [HEALTH_ACTIONS.TEST])
    }
    const macos = capabilities.macos !== null && typeof capabilities.macos === 'object' ? capabilities.macos : {}
    if (typeof macos.customPath === 'string' && macos.customPath.length > 0 && macos.customPathValid !== true) {
      return verdict(
        'error',
        'macos_helper_missing',
        'macOS 定制通知组件无效',
        'macos.customNotifierPath 指向的文件不存在或不可执行；清空该设置或改用有效的 terminal-notifier。',
        [HEALTH_ACTIONS.EXPORT],
      )
    }
    if (capabilities.available !== true) {
      return verdict('error', 'transport_unavailable', 'macOS 通知通道不可用', '当前环境无法加载 terminal-notifier；请查看诊断日志。', [HEALTH_ACTIONS.EXPORT])
    }
    if (lastDelivery?.ok === false) {
      return verdict('error', 'delivery_failed', '最近一次通知投递失败', '点击「测试」重新发送；连续失败请在诊断页导出报告。', [HEALTH_ACTIONS.TEST, HEALTH_ACTIONS.EXPORT])
    }
    if (typeof macos.activateBundleId !== 'string' || macos.activateBundleId.length === 0) {
      return verdict(
        'warn',
        'activation_unavailable',
        '点击通知暂不能激活 DSH',
        '通知仍会显示，但点击不会把应用带到前台。检查安装包是否包含 Info.plist，或手动填写 macos.activateBundleId。',
        [HEALTH_ACTIONS.TEST, HEALTH_ACTIONS.EXPORT],
      )
    }
    if (lastDelivery === null) {
      return verdict(
        'warn',
        'delivery_unverified',
        'macOS 通知尚未验证',
        'macOS 不提供可靠的权限查询接口；请发送测试通知，并在系统设置中确认 DeepSeek Harness 的通知权限。',
        [HEALTH_ACTIONS.TEST],
      )
    }
    return verdict(
      'ok',
      'ok',
      'macOS 通知通道正常',
      `通知身份：terminal-notifier；点击激活：${macos.activateBundleId}`,
      [HEALTH_ACTIONS.TEST],
    )
  }
  if (platform !== 'win32') {
    if (capabilities?.available === true) {
      return verdict(
        'ok',
        'platform_native',
        '系统通知可用',
        `当前平台使用 ${platform} 原生通知，无需 WinRT 身份校验。`,
        [HEALTH_ACTIONS.TEST],
      )
    }
    return verdict('error', 'transport_unavailable', '系统通知通道不可用', '当前平台无法加载通知传输；请查看诊断日志。', [HEALTH_ACTIONS.EXPORT])
  }
  if (capabilities === null || typeof capabilities !== 'object') {
    return verdict('warn', 'unknown', '还没有完成通知自检', '点击「重新检查」读取通知身份与协议状态。', [HEALTH_ACTIONS.TEST])
  }
  if (capabilities.available !== true) {
    return verdict('error', 'transport_unavailable', '通知通道不可用', '当前环境无法加载 WinRT 通知；请查看诊断日志。', [HEALTH_ACTIONS.EXPORT])
  }
  if (capabilities.protocol !== 'registered') {
    return verdict('error', 'protocol_missing', '通知按钮的回传通道未注册', '点击「修复」重新注册 dshnotify: 协议。', [HEALTH_ACTIONS.REPAIR, HEALTH_ACTIONS.EXPORT])
  }
  if (capabilities.appIdValidated !== true) {
    return verdict(
      'warn',
      'identity_unvalidated',
      '通知身份没有被 Windows 验证',
      '通知可能仍会显示，但标题可能显示内部标识。点击「修复」重新注册身份，或设置 windows.appId。',
      [HEALTH_ACTIONS.REPAIR, HEALTH_ACTIONS.TEST],
    )
  }
  if (lastDelivery?.ok === false) {
    return verdict('error', 'delivery_failed', '最近一次通知投递失败', '点击「测试」重新发送；连续失败请在诊断页导出报告。', [HEALTH_ACTIONS.TEST, HEALTH_ACTIONS.EXPORT])
  }
  return verdict('ok', 'ok', '通知通道正常', `通知身份：${String(capabilities.appId ?? 'unknown')}`, [HEALTH_ACTIONS.TEST])
}

function verdict(level, code, title, hint, actions) {
  return { level, code, title, hint, actions }
}
