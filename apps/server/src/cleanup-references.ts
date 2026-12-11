import type { ControlPlaneContext } from "./context.js";
import { parseScriptTargetId } from "./scripts/script-entries.js";

export interface ScriptCleanupSummary {
  updatedSchedules: number;
  disabledWebhooks: number;
}

export interface DeviceCleanupSummary {
  updatedSchedules: number;
  disabledWebhooks: number;
  updatedNotificationRules: number;
}

export interface ScheduleCleanupSummary {
  disabledWebhooks: number;
}

/**
 * 卸载脚本时清理孤儿引用：
 * - 从定时调度窗口移除指向该脚本的步骤与恢复步骤；若原本有步骤但清空为 0，自动停用调度，防止静默回退到默认队列。
 * - 将绑定该脚本的 Webhook 置为停用（保留 URL / Secret 与历史记录，方便重新安装后重新启用或改绑）。
 */
export function cleanupScriptReferences(
  ctx: ControlPlaneContext,
  scriptId: string,
): ScriptCleanupSummary {
  let updatedSchedules = 0;
  for (const win of ctx.scheduleRepo.listWindows()) {
    const nextSteps = win.steps.filter((step) => parseScriptTargetId(step)?.scriptId !== scriptId);
    const stepsChanged = nextSteps.length !== win.steps.length;

    let nextRecovery = win.recovery;
    let recoveryChanged = false;
    if (
      win.recovery?.recoveryStep &&
      parseScriptTargetId(win.recovery.recoveryStep)?.scriptId === scriptId
    ) {
      nextRecovery = {
        ...win.recovery,
        enabled: false,
        recoveryStep: "",
      };
      recoveryChanged = true;
    }

    if (!stepsChanged && !recoveryChanged) {
      continue;
    }

    const emptiedSteps = win.steps.length > 0 && nextSteps.length === 0;
    const nextEnabled = emptiedSteps ? false : win.enabled;
    ctx.scheduleRepo.upsertWindow({
      ...win,
      steps: nextSteps,
      recovery: nextRecovery,
      enabled: nextEnabled,
    });
    updatedSchedules += 1;
  }

  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.targetType === "script" && wh.scriptId === scriptId && wh.enabled) {
      ctx.webhookRepo.update(wh.webhookId, { enabled: false });
      disabledWebhooks += 1;
    }
  }

  return { updatedSchedules, disabledWebhooks };
}

/**
 * 删除设备时清理孤儿引用：
 * - 从定时调度窗口移除该设备；若原本显式限定了设备列表但清空为 0（空数组语义为“全部设备”），自动停用调度，防止范围意外扩大。
 * - 若无设备调度的跨模态恢复配置绑定了该恢复设备，清除其 deviceId。
 * - 将绑定该设备的 Webhook 置为停用并清空 deviceId。
 * - 从通知规则的 deviceIds 中移除该设备；若原本限定了设备但清空为 0（空数组语义为“全部设备”），自动停用规则。
 */
export function cleanupDeviceReferences(
  ctx: ControlPlaneContext,
  deviceId: string,
): DeviceCleanupSummary {
  let updatedSchedules = 0;
  for (const win of ctx.scheduleRepo.listWindows()) {
    const nextDevices = win.devices.filter((id) => id !== deviceId);
    const devicesChanged = nextDevices.length !== win.devices.length;

    let nextRecovery = win.recovery;
    let recoveryChanged = false;
    if (win.recovery?.deviceId === deviceId) {
      nextRecovery = {
        ...win.recovery,
        deviceId: undefined,
      };
      recoveryChanged = true;
    }

    if (!devicesChanged && !recoveryChanged) {
      continue;
    }

    const emptiedDevices =
      win.targetType !== "headless" && win.devices.length > 0 && nextDevices.length === 0;
    const nextEnabled = emptiedDevices ? false : win.enabled;
    ctx.scheduleRepo.upsertWindow({
      ...win,
      devices: nextDevices,
      recovery: nextRecovery,
      enabled: nextEnabled,
    });
    updatedSchedules += 1;
  }

  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.runTargetType !== "headless" && wh.deviceId === deviceId) {
      ctx.webhookRepo.update(wh.webhookId, { deviceId: "", enabled: false });
      disabledWebhooks += 1;
    }
  }

  let updatedNotificationRules = 0;
  for (const rule of ctx.notificationRuleRepo.list()) {
    if (!rule.deviceIds.includes(deviceId)) {
      continue;
    }
    const nextDeviceIds = rule.deviceIds.filter((id) => id !== deviceId);
    const emptiedDevices = rule.deviceIds.length > 0 && nextDeviceIds.length === 0;
    const { updatedAt: _ignored, ...rest } = rule;
    ctx.notificationRuleRepo.upsert({
      ...rest,
      deviceIds: nextDeviceIds,
      enabled: emptiedDevices ? false : rule.enabled,
    });
    updatedNotificationRules += 1;
  }

  return { updatedSchedules, disabledWebhooks, updatedNotificationRules };
}

/**
 * 删除定时调度窗口时，将绑定该窗口的 Webhook 置为停用。
 */
export function cleanupScheduleReferences(
  ctx: ControlPlaneContext,
  windowId: string,
): ScheduleCleanupSummary {
  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.targetType === "schedule" && wh.scheduleWindowId === windowId && wh.enabled) {
      ctx.webhookRepo.update(wh.webhookId, { enabled: false });
      disabledWebhooks += 1;
    }
  }
  return { disabledWebhooks };
}
