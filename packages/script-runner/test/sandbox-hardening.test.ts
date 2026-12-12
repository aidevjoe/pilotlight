import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  FakeDeviceHandle,
  L2SubprocessDriver,
  ScriptInstaller,
  createZipBuffer,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function runInSandbox(runtimeDir: string, id: string, entryCode: string) {
  const manifest: ScriptManifest = {
    id,
    name: id,
    version: "1.0.0",
    entry: "index.ts",
    permissions: [],
  };
  const installer = new ScriptInstaller({ runtimeDir });
  const zip = createZipBuffer([
    { name: "manifest.json", content: JSON.stringify(manifest) },
    { name: "index.ts", content: entryCode },
  ]);
  const installed = await installer.installZip(zip);
  const gateway = new CapabilityGateway({
    manifest: installed.manifest,
    device: new FakeDeviceHandle(),
  });
  const driver = new L2SubprocessDriver();
  return await driver.run({
    manifest: installed.manifest,
    scriptDir: installed.installDir,
    bundlePath: installed.bundlePath,
    gateway,
  });
}

describe("@pilot/script-runner L2 sandbox hardening regressions", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-sandbox-hardening-");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("blocks query/fragment bypasses, escape/debug builtins, process.binding, and module hook registration", async () => {
    const cases: Array<{ id: string; code: string }> = [
      {
        id: "bypass-query-http",
        code: `export default {
          async run() {
            const spec = ["node:http", "?bypass=1"].join("");
            await import(spec);
          },
        };`,
      },
      {
        id: "bypass-hash-net",
        code: `export default {
          async run() {
            const spec = ["node:net", "#frag"].join("");
            await import(spec);
          },
        };`,
      },
      {
        id: "block-vm",
        code: `export default {
          async run() {
            const spec = ["node", "vm"].join(":");
            await import(spec);
          },
        };`,
      },
      {
        id: "block-inspector",
        code: `export default {
          async run() {
            const spec = ["node", "inspector"].join(":");
            await import(spec);
          },
        };`,
      },
      {
        id: "block-worker-threads",
        code: `export default {
          async run() {
            const spec = ["node", "worker_threads"].join(":");
            await import(spec);
          },
        };`,
      },
      {
        id: "block-process-binding",
        code: `export default {
          run() {
            (process as unknown as { binding: (n: string) => unknown }).binding("tcp_wrap");
          },
        };`,
      },
      {
        id: "block-module-register",
        code: `import mod from "node:module";
        export default {
          run() {
            (mod as unknown as { register: (s: string) => void }).register("data:text/javascript,");
          },
        };`,
      },
    ];

    for (const item of cases) {
      const res = await runInSandbox(tempDir, item.id, item.code);
      expect(res.ok, item.id).toBe(false);
      expect(res.errorCode, item.id).toBe("PERMISSION_DENIED");
    }
  });
});
