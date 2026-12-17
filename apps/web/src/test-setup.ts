import { registerLocaleMessages } from "./lib/i18n/index.js";
import { enUS } from "./lib/i18n/locales/en-US.js";
import { zhCN } from "./lib/i18n/locales/zh-CN.js";

// jsdom 缺少的浏览器 API 的最小垫片
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
registerLocaleMessages("zh-CN", zhCN);
registerLocaleMessages("en-US", enUS);
try {
  window.localStorage.setItem("pilotlight:locale", "en-US");
} catch {
  // ignore
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
