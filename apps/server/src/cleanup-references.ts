import type { ControlPlaneContext } from "./context.js";
import { parseScriptTargetId } from "./scripts/script-entries.js";

export interface ScriptCleanupSummary {
  updatedSchedules: number;
  disabledWebhooks: number;
  updatedSshProfiles: number;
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
 * - 从定时调度移除指向该脚本的步骤与恢复步骤；若原本有步骤但清空为 0，自动停用调度，防止静默回退到默认队列。
 * - 将绑定该脚本的 Webhook 置为停用（保留 URL / Secret 与历史记录，方便重新安装后重新启用或改绑）。
 */
export function cleanupScriptReferences(
  ctx: ControlPlaneContext,
  scriptId: string,
): ScriptCleanupSummary {
  let updatedSchedules = 0;
  for (const schedule of ctx.scheduleRepo.listSchedules()) {
    const nextSteps = schedule.steps.filter(
      (step) => parseScriptTargetId(step)?.scriptId !== scriptId,
    );
    const stepsChanged = nextSteps.length !== schedule.steps.length;

    let nextRecovery = schedule.recovery;
    let recoveryChanged = false;
    if (
      schedule.recovery?.recoveryStep &&
      parseScriptTargetId(schedule.recovery.recoveryStep)?.scriptId === scriptId
    ) {
      nextRecovery = {
        ...schedule.recovery,
        enabled: false,
        recoveryStep: "",
      };
      recoveryChanged = true;
    }

    if (!stepsChanged && !recoveryChanged) {
      continue;
    }

    const emptiedSteps = schedule.steps.length > 0 && nextSteps.length === 0;
    const nextEnabled = emptiedSteps ? false : schedule.enabled;
    ctx.scheduleRepo.upsertSchedule({
      ...schedule,
      steps: nextSteps,
      recovery: nextRecovery,
      enabled: nextEnabled,
    });
    updatedSchedules += 1;
  }

  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.actionKind === "script" && wh.scriptId === scriptId && wh.enabled) {
      ctx.webhookRepo.update(wh.webhookId, { enabled: false });
      disabledWebhooks += 1;
    }
  }

  const updatedSshProfiles = ctx.sshProfileRepo.removeScriptFromAllowlists(scriptId);

  return { updatedSchedules, disabledWebhooks, updatedSshProfiles };
}

/**
 * 删除设备时清理孤儿引用：
 * - 从定时调度移除该设备；若原本显式限定了设备列表但清空为 0（空数组语义为“全部设备”），自动停用调度，防止范围意外扩大。
 * - 若无设备调度的跨模态恢复配置绑定了该恢复设备，清除其 deviceId。
 * - 将绑定该设备的 Webhook 置为停用并清空 targetId。
 * - 从通知规则的 targetIds 中移除该设备；若原本限定了目标但清空为 0（空数组语义为“全部目标”），自动停用规则。
 */
export function cleanupDeviceReferences(
  ctx: ControlPlaneContext,
  deviceId: string,
): DeviceCleanupSummary {
  let updatedSchedules = 0;
  for (const schedule of ctx.scheduleRepo.listSchedules()) {
    const nextTargetIds =
      schedule.targetKind === "device"
        ? schedule.targetIds.filter((id) => id !== deviceId)
        : schedule.targetIds;
    const targetsChanged = nextTargetIds.length !== schedule.targetIds.length;

    let nextRecovery = schedule.recovery;
    let recoveryChanged = false;
    if (schedule.recovery?.deviceId === deviceId) {
      nextRecovery = {
        ...schedule.recovery,
        deviceId: undefined,
      };
      recoveryChanged = true;
    }

    if (!targetsChanged && !recoveryChanged) {
      continue;
    }

    const emptiedTargets =
      schedule.targetKind === "device" &&
      schedule.targetIds.length > 0 &&
      nextTargetIds.length === 0;
    const nextEnabled = emptiedTargets ? false : schedule.enabled;
    ctx.scheduleRepo.upsertSchedule({
      ...schedule,
      targetIds: nextTargetIds,
      recovery: nextRecovery,
      enabled: nextEnabled,
    });
    updatedSchedules += 1;
  }

  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.targetKind === "device" && wh.targetId === deviceId) {
      ctx.webhookRepo.update(wh.webhookId, { targetId: "", enabled: false });
      disabledWebhooks += 1;
    }
  }

  let updatedNotificationRules = 0;
  for (const rule of ctx.notificationRuleRepo.list()) {
    if (!rule.targetIds.includes(deviceId)) {
      continue;
    }
    const nextTargetIds = rule.targetIds.filter((id) => id !== deviceId);
    const emptiedTargets = rule.targetIds.length > 0 && nextTargetIds.length === 0;
    const { updatedAt: _ignored, ...rest } = rule;
    ctx.notificationRuleRepo.upsert({
      ...rest,
      targetIds: nextTargetIds,
      enabled: emptiedTargets ? false : rule.enabled,
    });
    updatedNotificationRules += 1;
  }

  return { updatedSchedules, disabledWebhooks, updatedNotificationRules };
}

/**
 * 删除定时调度时，将绑定该调度的 Webhook 置为停用。
 */
export function cleanupScheduleReferences(
  ctx: ControlPlaneContext,
  scheduleId: string,
): ScheduleCleanupSummary {
  let disabledWebhooks = 0;
  for (const wh of ctx.webhookRepo.list()) {
    if (wh.actionKind === "schedule" && wh.scheduleId === scheduleId && wh.enabled) {
      ctx.webhookRepo.update(wh.webhookId, { enabled: false });
      disabledWebhooks += 1;
    }
  }
  return { disabledWebhooks };
}
