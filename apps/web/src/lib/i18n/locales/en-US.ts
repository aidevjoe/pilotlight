import { automationEnUS } from "./automation.en-US.js";
import { coreEnUS } from "./core.en-US.js";
import { devicesEnUS } from "./devices.en-US.js";
import { monitorEnUS } from "./monitor.en-US.js";
import { scriptsEnUS } from "./scripts.en-US.js";
import { sdkEnUS } from "./sdk.en-US.js";
import { settingsEnUS } from "./settings.en-US.js";
import type { Messages } from "./zh-CN.js";

export const enUS: Messages = {
  ...coreEnUS,
  ...settingsEnUS,
  ...monitorEnUS,
  ...automationEnUS,
  ...scriptsEnUS,
  ...sdkEnUS,
  ...devicesEnUS,
};
