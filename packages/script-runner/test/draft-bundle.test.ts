import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compileDraftBundle, ScriptInstallError } from "../src/installer.js";

const tmpDirs: string[] = [];

function makeWorkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-draft-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("compileDraftBundle", () => {
  it("bundles multi-file TypeScript drafts with virtual @pilot/script-sdk", async () => {
    const workDir = makeWorkDir();
    const { bundlePath } = await compileDraftBundle({
      entry: "index.ts",
      workDir,
      files: [
        {
          path: "helper.ts",
          content: `export function greet(name: string): string { return "hello " + name; }`,
        },
        {
          path: "index.ts",
          content: `import { defineHeadlessScript } from "@pilot/script-sdk";
import { greet } from "./helper.js";
export default defineHeadlessScript({
  async run() {
    return { status: "done", summary: greet("pilot") };
  },
});`,
        },
      ],
    });

    expect(fs.existsSync(bundlePath)).toBe(true);
    const bundled = fs.readFileSync(bundlePath, "utf8");
    expect(bundled).toContain("defineHeadlessScript");
    expect(bundled).toContain("hello ");
  });

  it("blocks direct node:http network imports with PERMISSION_DENIED stub", async () => {
    const workDir = makeWorkDir();
    const { bundlePath } = await compileDraftBundle({
      entry: "index.js",
      workDir,
      files: [
        {
          path: "index.js",
          content: `import http from "node:http";
export default {
  async run() {
    return http.get("https://example.com");
  },
};`,
        },
      ],
    });

    const bundled = fs.readFileSync(bundlePath, "utf8");
    expect(bundled).toContain("PERMISSION_DENIED");
    expect(bundled).toContain("Direct network access via 'node:http' is not allowed");
  });

  it("rejects path traversal in draft files", async () => {
    const workDir = makeWorkDir();
    await expect(
      compileDraftBundle({
        entry: "index.ts",
        workDir,
        files: [
          { path: "../escape.ts", content: "export const x = 1;" },
          { path: "index.ts", content: "export default { async run() {} };" },
        ],
      }),
    ).rejects.toThrow(ScriptInstallError);
  });
});
