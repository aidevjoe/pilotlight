import { automationZhCN } from "./automation.zh-CN.js";
import { coreZhCN } from "./core.zh-CN.js";
import { devicesZhCN } from "./devices.zh-CN.js";
import { monitorZhCN } from "./monitor.zh-CN.js";
import { scriptsZhCN } from "./scripts.zh-CN.js";
import { settingsZhCN } from "./settings.zh-CN.js";

export const zhCN = {
  ...coreZhCN,
  ...settingsZhCN,
  ...monitorZhCN,
  ...automationZhCN,
  ...scriptsZhCN,
  ...devicesZhCN,
} as const;

export type MessageKey = keyof typeof zhCN;
export type Messages = Record<MessageKey, string>;
