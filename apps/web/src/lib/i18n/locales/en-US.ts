import { automationEnUS } from "./automation.en-US.js";
import { coreEnUS } from "./core.en-US.js";
import { devicesEnUS } from "./devices.en-US.js";
import { monitorEnUS } from "./monitor.en-US.js";
import { scriptsEnUS } from "./scripts.en-US.js";
import { sdkEnUS } from "./sdk.en-US.js";
import { settingsEnUS } from "./settings.en-US.js";

export const enUS = {
  ...coreEnUS,
  ...settingsEnUS,
  ...monitorEnUS,
  ...automationEnUS,
  ...scriptsEnUS,
  ...sdkEnUS,
  ...devicesEnUS,
} as const;

export type MessageKey = keyof typeof enUS;
export type Messages = Record<MessageKey, string>;
