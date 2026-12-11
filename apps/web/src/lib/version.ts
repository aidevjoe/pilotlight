/**
 * 应用版本号的唯一前端出口。
 *
 * 值由 vite.config.ts / vitest.config.ts 在构建与测试期从
 * apps/web/package.json 注入为编译期常量；release 脚本 bump 版本后
 * 前端自动跟随，无需在源码里手写版本号。
 */
declare const __APP_VERSION__: string;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0-dev";
