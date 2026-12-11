import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "../lib/version.js";

describe("APP_VERSION", () => {
  it("equals the version in apps/web/package.json injected by vite/vitest define", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")) as {
      version: string;
    };

    // 若 define 漏配，APP_VERSION 会落到 "0.0.0-dev" 兜底值，此处立即失败。
    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION).not.toBe("0.0.0-dev");
  });
});
