import type { Locale } from "./i18n/index.js";

const DOCS_BASE_URL = "https://aidevjoe.github.io/pilotlight";

export function getResetPasswordDocUrl(locale: Locale): string {
  if (locale === "zh-CN") {
    return `${DOCS_BASE_URL}/zh/guide/security#_3-忘记管理员密码如何重置`;
  }
  return `${DOCS_BASE_URL}/guide/security#_3-resetting-a-forgotten-admin-password`;
}
