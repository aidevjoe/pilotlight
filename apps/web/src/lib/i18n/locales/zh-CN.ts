import type { ExactTranslationFor } from "@pilot/contracts";
import { automationZhCN } from "./automation.zh-CN.js";
import { coreZhCN } from "./core.zh-CN.js";
import { devicesZhCN } from "./devices.zh-CN.js";
import type { enUS, Messages } from "./en-US.js";
import { monitorZhCN } from "./monitor.zh-CN.js";
import { scriptsZhCN } from "./scripts.zh-CN.js";
import { sdkZhCN } from "./sdk.zh-CN.js";
import { settingsZhCN } from "./settings.zh-CN.js";

const zhCNRaw = {
  ...coreZhCN,
  ...settingsZhCN,
  ...monitorZhCN,
  ...automationZhCN,
  ...scriptsZhCN,
  ...sdkZhCN,
  ...devicesZhCN,
} as const;

// 编译期同时校验 zh-CN 与 en-US 的键集合及每个键的占位符集合完全一致
type _AssertZhCNParity = ExactTranslationFor<typeof enUS, typeof zhCNRaw>;
export const zhCN: Messages = zhCNRaw satisfies _AssertZhCNParity;
