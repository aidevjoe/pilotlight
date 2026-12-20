import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  BlockedAddressError,
  CapabilityGateway,
  createZipBuffer,
  FakeDeviceHandle,
  type GuardedFetchPolicy,
  InMemoryNotifyHandle,
  InMemoryStoreHandle,
  isBlockedAddress,
  L2SubprocessDriver,
  L3ContainerDriver,
  ManifestValidationError,
  packageTemplate,
  parseManifest,
  resolveScriptEntry,
  ScriptInstallError,
  ScriptInstaller,
  safeExtractZip,
  ZipSecurityError,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

async function installAndRun(
  runtimeDir: string,
  manifest: ScriptManifest,
  entryCode: string,
  opts: {
    timeoutMs?: number;
    memoryLimitMb?: number;
    signal?: AbortSignal;
    params?: Record<string, unknown>;
    device?: FakeDeviceHandle;
    store?: InMemoryStoreHandle;
    notify?: InMemoryNotifyHandle;
    httpPolicy?: GuardedFetchPolicy;
  } = {},
) {
  const installer = new ScriptInstaller({ runtimeDir });
  const zip = createZipBuffer([
    { name: "manifest.json", content: JSON.stringify(manifest) },
    { name: manifest.entry, content: entryCode },
  ]);
  const installed = await installer.installZip(zip);
  const device = opts.device ?? new FakeDeviceHandle();
  const gateway = new CapabilityGateway({
    manifest: installed.manifest,
    device,
    store: opts.store,
    notify: opts.notify,
    signal: opts.signal,
    httpPolicy: opts.httpPolicy,
  });
  const driver = new L2SubprocessDriver();
  const result = await driver.run({
    manifest: installed.manifest,
    scriptDir: installed.installDir,
    bundlePath: installed.bundlePath,
    params: opts.params,
    timeoutMs: opts.timeoutMs,
    memoryLimitMb: opts.memoryLimitMb,
    signal: opts.signal,
    gateway,
  });
  return { result, device, gateway, installed };
}

describe("@pilot/script-runner security & sandbox", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-runner-test-");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("1. kills infinite-loop scripts with SIGKILL on timeout", async () => {
    const { result } = await installAndRun(
      tempDir,
      {
        id: "evil-loop",
        name: "Evil Loop",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      "export default { run() { while (true) {} } };",
      { timeoutMs: 250 },
    );

    expect(result.ok).toBe(false);
    expect(result.terminatedBy).toBe("timeout");
    expect(result.errorCode).toBe("TIMEOUT");
    expect(result.exitSignal).toBe("SIGKILL");
  });

  it("2. terminates scripts exceeding V8 heap limit (--max-old-space-size)", async () => {
    const { result } = await installAndRun(
      tempDir,
      {
        id: "evil-oom",
        name: "Evil OOM",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `export default {
        run() {
          const chunks = [];
          while (true) {
            chunks.push(new Array(65536).fill("x"));
          }
        }
      };`,
      { timeoutMs: 10_000, memoryLimitMb: 64 },
    );

    expect(result.ok).toBe(false);
    expect(result.terminatedBy).toBe("oom");
    expect(result.errorCode).toBe("OOM");
  });

  it("3. blocks reading host sensitive files like /etc/hosts via Node --permission", async () => {
    const { result } = await installAndRun(
      tempDir,
      {
        id: "evil-read-hosts",
        name: "Evil Read Hosts",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `import fs from "node:fs";
      export default {
        run() {
          return fs.readFileSync("/etc/hosts", "utf8");
        }
      };`,
    );

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("ERR_ACCESS_DENIED");
    expect(result.error).toMatch(/restricted|ERR_ACCESS_DENIED|allow-fs-read/i);
  });

  it("3b. blocks writing to filesystem via Node --permission", async () => {
    const targetFile = path.join(tempDir, "pwned.txt");
    const { result } = await installAndRun(
      tempDir,
      {
        id: "evil-write",
        name: "Evil Write",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `import fs from "node:fs";
      export default {
        run() {
          fs.writeFileSync(${JSON.stringify(targetFile)}, "pwned");
        }
      };`,
    );

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("ERR_ACCESS_DENIED");
    expect(fs.existsSync(targetFile)).toBe(false);
  });

  it("4. blocks child_process / execSync via Node --permission", async () => {
    const { result } = await installAndRun(
      tempDir,
      {
        id: "evil-exec",
        name: "Evil Exec",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `import { execSync } from "node:child_process";
      export default {
        run() {
          return execSync("id").toString();
        }
      };`,
    );

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("ERR_ACCESS_DENIED");
    expect(result.error).toMatch(/allow-child-process|restricted/i);
  });

  it("5. rejects ctx.device.shell when manifest lacks device.shell permission", async () => {
    const { result, device } = await installAndRun(
      tempDir,
      {
        id: "evil-shell-rpc",
        name: "Evil Shell RPC",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          return await ctx.device.shell("rm -rf /");
        }
      });`,
    );

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("PERMISSION_DENIED");
    expect(result.error).toContain("device.shell");
    expect(device.actions.some((a) => a.type === "shell")).toBe(false);
  });

  it("6. rejects zip-slip path traversal entries (../evil.js)", async () => {
    const maliciousZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "evil-zip",
          name: "Evil Zip",
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
        }),
      },
      { name: "../evil.js", content: "console.log('escaped');" },
    ]);

    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    await expect(installer.installZip(maliciousZip)).rejects.toThrow(ZipSecurityError);

    const extractDir = path.join(tempDir, "extract");
    await expect(safeExtractZip(maliciousZip, extractDir)).rejects.toMatchObject({
      code: "ZIP_SLIP",
    });
    expect(fs.existsSync(path.join(tempDir, "evil.js"))).toBe(false);
  });

  it("6b. rejects symlink entries inside zip", async () => {
    const symlinkZip = createZipBuffer([
      {
        name: "link.txt",
        content: "/etc/hosts",
        mode: 0o120777,
      },
    ]);
    const extractDir = path.join(tempDir, "sym");
    await expect(safeExtractZip(symlinkZip, extractDir)).rejects.toMatchObject({
      code: "ZIP_SYMLINK",
    });
  });

  it("7. rejects zip bombs exceeding max file count or max uncompressed size", async () => {
    const manyEntries = Array.from({ length: 105 }, (_, i) => ({
      name: `file-${i}.txt`,
      content: "a",
    }));
    const tooManyFilesZip = createZipBuffer(manyEntries);
    await expect(
      safeExtractZip(tooManyFilesZip, path.join(tempDir, "many"), { maxFiles: 100 }),
    ).rejects.toMatchObject({ code: "ZIP_LIMIT_FILES" });

    // Highly compressible payload (>10 MiB uncompressed, tiny compressed)
    const bigPayload = Buffer.alloc(10 * 1024 * 1024 + 1024, 0x41);
    const oversizedZip = createZipBuffer([{ name: "big.bin", content: bigPayload }]);
    await expect(safeExtractZip(oversizedZip, path.join(tempDir, "big"))).rejects.toMatchObject({
      code: "ZIP_LIMIT_BYTES",
    });
  });

  it("8. aborts running script promptly when AbortController.abort() is called", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("user cancelled")), 150);

    const started = Date.now();
    const { result } = await installAndRun(
      tempDir,
      {
        id: "slow-script",
        name: "Slow Script",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          await ctx.sleep(30_000);
          return "done";
        }
      });`,
      { timeoutMs: 30_000, signal: controller.signal },
    );
    const elapsed = Date.now() - started;

    expect(result.ok).toBe(false);
    expect(result.terminatedBy).toBe("abort");
    expect(result.errorCode).toBe("ABORTED");
    expect(elapsed).toBeLessThan(3000);
  });

  it("runs all 10 built-in templates cleanly in L2SubprocessDriver and supports rollback", async () => {
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const driver = new L2SubprocessDriver();

    const templateCases: Array<{
      id: string;
      params?: Record<string, unknown>;
      entryExport?: string;
    }> = [
      { id: "hello-device" },
      { id: "ocr-find-and-tap", params: { targetText: "Check In", timeoutMs: 200 } },
      { id: "feed-browse-loop", params: { rounds: 2, minStayMs: 100, maxStayMs: 120 } },
      { id: "device-vision-patrol", params: { targetText: "Confirm", dryRun: true } },
      {
        id: "device-form-human-handoff",
        params: { fieldText: "Search", inputValue: "pilotlight", dryRun: true },
      },
      { id: "headless-protocol-starter" },
      { id: "headless-health-monitor" },
      { id: "headless-ai-feed-digest" },
      { id: "headless-ssh-ops-approval" },
      { id: "headless-multi-entry-suite", entryExport: "dailySync" },
      { id: "headless-multi-entry-suite", entryExport: "statusPatrol" },
    ];

    for (const tpl of templateCases) {
      const zip = packageTemplate(tpl.id);
      const installed = await installer.installZip(zip);
      const device = new FakeDeviceHandle();
      const store = new InMemoryStoreHandle();
      const notify = new InMemoryNotifyHandle();
      const gateway = new CapabilityGateway({
        manifest: installed.manifest,
        device,
        store,
        notify,
      });

      const res = await driver.run({
        manifest: installed.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
        entryExport: tpl.entryExport,
        params: tpl.params,
        gateway,
      });
      expect(res.ok, tpl.id).toBe(true);
      expect(res.terminatedBy, tpl.id).toBe("completed");
    }

    // Install v1.1.0 of hello-device and roll back to v1.0.0
    const v2Zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "hello-device",
          name: "Hello Device",
          version: "1.1.0",
          entry: "index.ts",
          permissions: ["device.read"],
        }),
      },
      {
        name: "index.ts",
        content: `export default { run: () => "v1.1.0" };`,
      },
    ]);
    await installer.installZip(v2Zip);
    expect((await installer.getActiveVersion("hello-device"))?.version).toBe("1.1.0");
    expect(await installer.listVersions("hello-device")).toHaveLength(2);

    const rolledBack = await installer.rollback("hello-device");
    expect(rolledBack.version).toBe("1.0.0");
    expect((await installer.getActiveVersion("hello-device"))?.version).toBe("1.0.0");
  });

  it("surfaces the real esbuild error instead of a misleading missing-entry message", async () => {
    const installer = new ScriptInstaller({
      runtimeDir: makeTempDir("pilot-bundle-error-"),
    });
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "bundle.error",
          name: "Broken Script",
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
        }),
      },
      { name: "index.ts", content: "export default { run: () => {" },
    ]);

    let caught: unknown;
    try {
      await installer.installZip(zip);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ScriptInstallError);
    expect((caught as ScriptInstallError).code).toBe("BUNDLE_FAILED");
    const message = (caught as Error).message;
    expect(message).toContain("Failed to bundle 'index.ts'");
    expect(message).toMatch(/Expected|Unexpected|end of file/i);
    expect(message).not.toContain("not found in package");
  });

  it("honors configured gateway limits and writes an explicit log truncation notice", async () => {
    const gateway = new CapabilityGateway({
      manifest: { id: "limits.demo", permissions: [] },
      device: new FakeDeviceHandle(),
      rateLimit: { maxCallsPerSecond: 10, maxCallsTotal: 2 },
      maxLogEntries: 2,
    });

    // 权限错误也已在 checkRateLimit 中消耗配额，第三次调用应触发总量上限
    expect((await gateway.handleRequest({ id: "1", method: "device.info" })).error?.code).toBe(
      "PERMISSION_DENIED",
    );
    expect((await gateway.handleRequest({ id: "2", method: "device.info" })).error?.code).toBe(
      "PERMISSION_DENIED",
    );
    expect((await gateway.handleRequest({ id: "3", method: "device.info" })).error?.code).toBe(
      "RATE_LIMITED",
    );

    gateway.emitLog({ level: "info", message: "one" });
    gateway.emitLog({ level: "info", message: "two" });
    gateway.emitLog({ level: "info", message: "three" });
    gateway.emitLog({ level: "info", message: "four" });

    expect(gateway.logs.map((entry) => entry.message)).toEqual([
      "one",
      "two",
      "Log limit reached (2 entries); non-error logs omitted",
    ]);
  });

  it("exposes L3ContainerDriver placeholder with availability check", async () => {
    const l3 = new L3ContainerDriver({ runtime: "gvisor", networkMode: "none" });
    expect(l3.kind).toBe("L3-container");
    const avail = await l3.checkAvailability();
    expect(avail.available).toBe(false);

    const res = await l3.run({
      manifest: {
        id: "demo",
        name: "Demo",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      scriptDir: tempDir,
      bundlePath: path.join(tempDir, "bundle.mjs"),
      gateway: new CapabilityGateway({
        manifest: { id: "demo", permissions: [] },
        device: new FakeDeviceHandle(),
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("L3_NOT_AVAILABLE");
  });

  it("validates targetApp, triggerMode, entries[] and runs distinct named exports in L2 sandbox", async () => {
    expect(() =>
      parseManifest({
        id: "suite.dup",
        name: "Dup Suite",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
        entries: [
          { id: "task-a", name: "Task A" },
          { id: "task-a", name: "Task A2" },
        ],
      }),
    ).toThrow(ManifestValidationError);

    expect(() =>
      parseManifest({
        id: "suite.bad-export",
        name: "Bad Export",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
        entries: [{ id: "task-a", name: "Task A", exportName: "123invalid" }],
      }),
    ).toThrow(ManifestValidationError);

    const manifestRaw = {
      id: "acme.multi-suite",
      name: "Multi-Task Demo Suite",
      version: "1.0.0",
      entry: "index.ts",
      permissions: ["device.read", "ocr.read"],
      targetApp: {
        id: "demo-app",
        name: "Demo App",
        androidPkg: "com.example.demo",
      },
      tags: ["demo", "suite"],
      entries: [
        {
          id: "daily-task",
          name: "Daily Sync",
          exportName: "dailyTask",
          triggerMode: "standard",
          defaultEnabled: true,
          defaultInQueue: true,
        },
        {
          id: "cooldown-patrol",
          name: "Scheduled Monitor",
          exportName: "cooldownPatrol",
          triggerMode: "cooldown",
          defaultEnabled: true,
        },
      ],
    };
    const parsed = parseManifest(manifestRaw);
    expect(parsed.targetApp?.name).toBe("Demo App");
    expect(parsed.entries).toHaveLength(2);
    expect(resolveScriptEntry(parsed, "daily-task").exportName).toBe("dailyTask");

    const zip = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(manifestRaw) },
      {
        name: "shared.ts",
        content: `export function sharedPrefix(label: string) { return "shared:" + label; }`,
      },
      {
        name: "index.ts",
        content: `
          import { defineScript } from "@pilot/script-sdk";
          import { sharedPrefix } from "./shared.js";
          export const dailyTask = defineScript({
            async run() {
              return { status: "done", summary: sharedPrefix("daily") };
            },
          });
          export const cooldownPatrol = defineScript({
            async run() {
              return { status: "waiting", nextRunAfterSec: 900, reason: sharedPrefix("cooldown") };
            },
          });
          export default dailyTask;
        `,
      },
    ]);

    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const installed = await installer.installZip(zip);
    const driver = new L2SubprocessDriver();
    const device = new FakeDeviceHandle();

    const r1 = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      entryExport: "dailyTask",
      gateway: new CapabilityGateway({ manifest: installed.manifest, device }),
    });
    expect(r1.ok).toBe(true);
    expect(r1.output).toEqual({ status: "done", summary: "shared:daily" });

    const r2 = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      entryExport: "cooldownPatrol",
      gateway: new CapabilityGateway({ manifest: installed.manifest, device }),
    });
    expect(r2.ok).toBe(true);
    expect(r2.output).toEqual({
      status: "waiting",
      nextRunAfterSec: 900,
      reason: "shared:cooldown",
    });

    const missing = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      entryExport: "nonExistentExport",
      gateway: new CapabilityGateway({ manifest: installed.manifest, device }),
    });
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe("ENTRY_EXPORT_NOT_FOUND");
  });

  it("14. validates platforms and taskKinds declarations including entry inheritance", () => {
    const parsed = parseManifest({
      id: "acme.plat-test",
      name: "Platform & TaskKinds",
      version: "1.0.0",
      entry: "index.ts",
      permissions: ["device.read"],
      platforms: ["android"],
      taskKinds: [{ id: "sync", label: "Sync" }],
      entries: [
        {
          id: "inherited",
          name: "Inherited Entry",
          exportName: "inherited",
        },
        {
          id: "override",
          name: "iOS Override",
          exportName: "override",
          platforms: ["ios"],
          taskKinds: [{ id: "monitor", label: "Monitor" }],
        },
      ],
    });
    expect(parsed.platforms).toEqual(["android"]);
    expect(parsed.taskKinds).toEqual([{ id: "sync", label: "Sync" }]);
    const e1 = resolveScriptEntry(parsed, "inherited");
    const e2 = resolveScriptEntry(parsed, "override");
    expect(e1.platforms).toEqual(["android"]);
    expect(e1.taskKinds).toEqual([{ id: "sync", label: "Sync" }]);
    expect(e2.platforms).toEqual(["ios"]);
    expect(e2.taskKinds).toEqual([{ id: "monitor", label: "Monitor" }]);

    expect(() =>
      parseManifest({
        id: "acme.bad-plat",
        name: "Bad Platform",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
        platforms: ["harmonyos"],
      }),
    ).toThrow(ManifestValidationError);

    expect(() =>
      parseManifest({
        id: "acme.bad-kind",
        name: "Bad TaskKind",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
        taskKinds: [{ id: "", label: "Missing ID" }],
      }),
    ).toThrow(ManifestValidationError);
  });

  it("14b. validates and preserves params.properties[].placeholder", () => {
    const parsed = parseManifest({
      id: "acme.param-placeholder",
      name: "Param Placeholder",
      version: "1.0.0",
      entry: "index.ts",
      permissions: ["device.read"],
      params: {
        type: "object",
        properties: {
          endpoint: {
            type: "string",
            title: "Endpoint",
            placeholder: "https://api.example.com/health",
          },
          retries: {
            type: "integer",
            placeholder: "3",
            default: 3,
          },
        },
      },
      entries: [
        {
          id: "sub-task",
          name: "Sub Task",
          exportName: "subTask",
          params: {
            type: "object",
            properties: {
              keyword: {
                type: "string",
                placeholder: "e.g. Claim",
              },
            },
          },
        },
      ],
    });

    expect(parsed.params?.properties.endpoint?.placeholder).toBe("https://api.example.com/health");
    expect(parsed.params?.properties.retries?.placeholder).toBe("3");
    expect(
      resolveScriptEntry(parsed, "sub-task").paramsSchema?.properties.keyword?.placeholder,
    ).toBe("e.g. Claim");

    expect(() =>
      parseManifest({
        id: "acme.bad-placeholder-type",
        name: "Bad Placeholder Type",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
        params: {
          type: "object",
          properties: {
            endpoint: { type: "string", placeholder: 123 as unknown as string },
          },
        },
      }),
    ).toThrow(ManifestValidationError);

    expect(() =>
      parseManifest({
        id: "acme.bad-placeholder-len",
        name: "Bad Placeholder Length",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
        params: {
          type: "object",
          properties: {
            endpoint: { type: "string", placeholder: "x".repeat(257) },
          },
        },
      }),
    ).toThrow(ManifestValidationError);
  });

  it("15. exposes ctx.device.info() under device.read permission and rejects without it", async () => {
    const device = new FakeDeviceHandle();
    device.mockDeviceInfo = {
      deviceId: "ios:dev-01",
      platform: "ios",
      name: "Test-iPhone",
    };
    const { result } = await installAndRun(
      tempDir,
      {
        id: "dev-info-ok",
        name: "Device Info OK",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          const info = await ctx.device.info();
          return { status: "done", data: info };
        },
      });`,
      { device },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({
      status: "done",
      data: {
        deviceId: "ios:dev-01",
        platform: "ios",
        name: "Test-iPhone",
        width: 1080,
        height: 2400,
      },
    });

    const denied = await installAndRun(
      tempDir,
      {
        id: "dev-info-denied",
        name: "Device Info Denied",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          return await ctx.device.info();
        },
      });`,
    );
    expect(denied.result.ok).toBe(false);
    expect(denied.result.errorCode).toBe("PERMISSION_DENIED");
  });

  it("16. forwards ctx.log.{debug,info,act,decide} & console.log without consuming RPC rate limits", async () => {
    const { result, gateway } = await installAndRun(
      tempDir,
      {
        id: "log-test",
        name: "Log Pipeline Test",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          console.log("stdout line from console");
          ctx.log.decide("Allow execution", "Test log pipeline");
          ctx.log.act("Read size", "Need resolution", { step: 1 });
          for (let i = 0; i < 45; i += 1) {
            ctx.log.debug("burst debug", { i });
          }
          const size = await ctx.device.size();
          return { status: "done", size };
        },
      });`,
    );

    expect(result.ok).toBe(true);
    expect(
      gateway.logs.some((l) => l.kind === "console" && l.message === "stdout line from console"),
    ).toBe(true);
    expect(
      gateway.logs.some(
        (l) => l.level === "info" && l.kind === "decision" && l.reason === "Test log pipeline",
      ),
    ).toBe(true);
    expect(
      gateway.logs.some(
        (l) => l.level === "info" && l.kind === "action" && l.reason === "Need resolution",
      ),
    ).toBe(true);
    expect(gateway.logs.filter((l) => l.level === "debug")).toHaveLength(45);
  });

  it("17. blocks unmediated global fetch and enforces http.outbound for ctx.http.fetch", async () => {
    const { result: deniedGlobal } = await installAndRun(
      tempDir,
      {
        id: "net-global-denied",
        name: "Global Fetch Denied",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["http.outbound"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run() {
          await fetch("http://127.0.0.1:9/nope");
          return { ok: true };
        },
      });`,
    );
    expect(deniedGlobal.ok).toBe(false);
    expect(deniedGlobal.errorCode).toBe("PERMISSION_DENIED");

    const { result: deniedSdk } = await installAndRun(
      tempDir,
      {
        id: "net-sdk-denied",
        name: "SDK Fetch Denied",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          await ctx.http.fetch("http://127.0.0.1:9/nope");
          return { ok: true };
        },
      });`,
    );
    expect(deniedSdk.ok).toBe(false);
    expect(deniedSdk.errorCode).toBe("PERMISSION_DENIED");
  });

  it("18. blocks direct node network modules and global WebSocket, while ctx.http.fetch remains allowed", async () => {
    const cases: Array<{ id: string; code: string }> = [
      {
        id: "net-default-import",
        code: `import net from "node:net";
        export default { run() { net.connect(9, "127.0.0.1"); } };`,
      },
      {
        id: "http-named-import",
        code: `import { request } from "node:http";
        export default { run() { request("http://127.0.0.1:9/nope"); } };`,
      },
      {
        id: "global-websocket",
        code: `export default { run() { new WebSocket("ws://127.0.0.1:9"); } };`,
      },
      {
        id: "dynamic-network-import",
        code: `export default {
          async run() {
            const specifier = ["node", "net"].join(":");
            await import(specifier);
          },
        };`,
      },
      {
        // process.getBuiltinModule 直接返回内置模块，不经过 ESM resolve 钩子
        id: "get-builtin-module-net",
        code: `export default {
          run() {
            process.getBuiltinModule("node:net");
          },
        };`,
      },
      {
        id: "get-builtin-module-dynamic-specifier",
        code: `export default {
          run() {
            const specifier = ["node", "http"].join(":");
            process.getBuiltinModule(specifier);
          },
        };`,
      },
      {
        // createRequire 走 CJS Module._load，不经过 ESM 钩子
        id: "create-require-dynamic-specifier",
        code: `import { createRequire } from "node:module";
        export default {
          run() {
            const req = createRequire(import.meta.url);
            req(["node", "net"].join(":"));
          },
        };`,
      },
    ];

    for (const item of cases) {
      const { result } = await installAndRun(
        tempDir,
        {
          id: item.id,
          name: item.id,
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
        },
        item.code,
      );
      expect(result.ok, item.id).toBe(false);
      expect(result.errorCode, item.id).toBe("PERMISSION_DENIED");
      expect(result.error, item.id).toMatch(/ctx\.http\.fetch|direct network module/);
    }

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("pong");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("failed to allocate test HTTP port");
    }

    try {
      // 默认策略下回环地址必须被拒绝（SSRF 防护）
      const { result: blocked } = await installAndRun(
        tempDir,
        {
          id: "gateway-fetch-blocked",
          name: "Gateway Fetch Blocked",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["http.outbound"],
        },
        `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            const res = await ctx.http.fetch("http://127.0.0.1:${address.port}/ping", {
              timeoutMs: 2000,
            });
            return res.text;
          },
        });`,
      );
      expect(blocked.ok).toBe(false);
      expect(blocked.errorCode).toBe("BLOCKED_ADDRESS");

      // 显式开启 allowPrivateNetworks 后才允许访问回环地址
      const { result } = await installAndRun(
        tempDir,
        {
          id: "gateway-fetch-allowed",
          name: "Gateway Fetch Allowed",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["http.outbound"],
        },
        `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            const res = await ctx.http.fetch("http://127.0.0.1:${address.port}/ping", {
              timeoutMs: 2000,
            });
            return res.text;
          },
        });`,
        { httpPolicy: { allowPrivateNetworks: true } },
      );
      expect(result.ok).toBe(true);
      expect(result.output).toBe("pong");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("19. blocks private/loopback/link-local/metadata addresses in ctx.http.fetch by default", async () => {
    for (const ip of [
      "127.0.0.1",
      "127.5.5.5",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "64:ff9b::7f00:1",
      "2002:7f00:0001::",
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }

    const gateway = new CapabilityGateway({
      manifest: { id: "ssrf", permissions: ["http.outbound"] },
      device: new FakeDeviceHandle(),
    });

    for (const target of [
      "http://127.0.0.1:9/x",
      "http://localhost:9/x",
      "http://[::1]:9/x",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/x",
      "http://192.168.1.1/x",
    ]) {
      const res = await gateway.handleRequest({
        id: target,
        method: "http.fetch",
        params: { url: target, options: { timeoutMs: 1500 } },
      });
      expect(res.ok, target).toBe(false);
      expect(res.error?.code, target).toBe("BLOCKED_ADDRESS");
    }

    // 非 http/https 协议仍然拒绝
    const fileRes = await gateway.handleRequest({
      id: "file",
      method: "http.fetch",
      params: { url: "file:///etc/passwd" },
    });
    expect(fileRes.ok).toBe(false);
    expect(fileRes.error?.message).toMatch(/Unsupported protocol/);
  });

  it("20. aborts oversized ctx.http.fetch responses instead of buffering them", async () => {
    const TOTAL_BYTES = 64 * 1024 * 1024;
    let bytesSent = 0;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      const chunk = Buffer.alloc(1024 * 1024, 0x61);
      const pump = () => {
        while (bytesSent < TOTAL_BYTES) {
          bytesSent += chunk.byteLength;
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      pump();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("failed to allocate test HTTP port");
    }

    try {
      const maxResponseBytes = 2 * 1024 * 1024;
      const gateway = new CapabilityGateway({
        manifest: { id: "cap", permissions: ["http.outbound"] },
        device: new FakeDeviceHandle(),
        httpPolicy: { allowPrivateNetworks: true, maxResponseBytes },
      });

      const before = process.memoryUsage().rss;
      const res = await gateway.handleRequest({
        id: "big",
        method: "http.fetch",
        params: {
          url: `http://127.0.0.1:${address.port}/big`,
          options: { timeoutMs: 20_000 },
        },
      });
      const after = process.memoryUsage().rss;

      // 超限必须显式失败：静默截断会让脚本拿到被腰斩的响应体却以为是成功的 200
      expect(res.ok).toBe(false);
      expect((res.error as { code: string; message: string }).code).toBe("RESPONSE_TOO_LARGE");
      expect((res.error as { message: string }).message).toMatch(/maxResponseBytes/);
      // 服务端被中止，远小于 64MB 就停止发送
      expect(bytesSent).toBeLessThan(TOTAL_BYTES);
      // 进程 RSS 增长应远小于完整响应体（64MB）
      expect(after - before).toBeLessThan(32 * 1024 * 1024);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("21. falls back to safe defaults when gateway limits are not finite numbers", async () => {
    const gateway = new CapabilityGateway({
      manifest: { id: "nan-limits", permissions: ["device.read"] },
      device: new FakeDeviceHandle(),
      // 模拟被写入非法配置值后得到的 NaN
      rateLimit: {
        maxCallsPerSecond: Number.NaN,
        maxCallsTotal: Number.NaN,
      },
      maxLogEntries: Number.NaN,
    });

    // 默认 120 次/秒：同一毫秒内突发 200 次应被限流
    const burst = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        gateway.handleRequest({ id: `b${i}`, method: "device.size" }),
      ),
    );
    const okCount = burst.filter((r) => r.ok).length;
    const limitedCount = burst.filter((r) => r.error?.code === "RATE_LIMITED").length;
    expect(okCount).toBeLessThanOrEqual(120);
    expect(limitedCount).toBeGreaterThan(0);

    // 默认 5000 条日志上限：写 50 条应全部保留
    for (let i = 0; i < 50; i++) {
      gateway.emitLog({ level: "info", message: `line-${i}` });
    }
    expect(gateway.logs).toHaveLength(50);
  });

  it("22. exposes BlockedAddressError for host resolution failures", async () => {
    const err = new BlockedAddressError("blocked");
    expect(err.code).toBe("BLOCKED_ADDRESS");
    expect(err.name).toBe("BlockedAddressError");
  });

  it("23. installs scripts directly under runtimeDir without the legacy nested scripts/ dir", async () => {
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const zip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "layout-check",
          name: "Layout Check",
          version: "1.0.0",
          entry: "index.ts",
          permissions: [],
        }),
      },
      { name: "index.ts", content: "export default { run() {} };" },
    ]);
    const installed = await installer.installZip(zip);

    expect(fs.existsSync(path.join(tempDir, "layout-check", "1.0.0", "bundle.mjs"))).toBe(true);
    expect(fs.existsSync(path.join(tempDir, "scripts"))).toBe(false);
    expect(installed.installDir).toBe(fs.realpathSync(path.join(tempDir, "layout-check", "1.0.0")));
  });

  it("24. keeps the active version intact when the atomic re-install rename fails", async () => {
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const manifest: ScriptManifest = {
      id: "atomic.reinstall",
      name: "Atomic Reinstall",
      version: "1.0.0",
      entry: "index.ts",
      permissions: [],
    };
    const zip = createZipBuffer([
      { name: "manifest.json", content: JSON.stringify(manifest) },
      { name: "index.ts", content: "export default { run() { return 1; } };" },
    ]);

    const first = await installer.installZip(zip, { activate: true });
    const originalBundle = fs.readFileSync(first.bundlePath, "utf8");

    // 覆盖安装同一版本：第 1 次 rename 把旧目录搬到备份位，第 2 次（stage → target）注入失败
    const realRename = fs.renameSync.bind(fs);
    let renames = 0;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation(((from: string, to: string) => {
      renames += 1;
      if (renames === 2) {
        throw Object.assign(new Error("EACCES: simulated rename failure"), { code: "EACCES" });
      }
      return realRename(from, to);
    }) as unknown as typeof fs.renameSync);

    try {
      await expect(
        installer.installZip(
          createZipBuffer([
            { name: "manifest.json", content: JSON.stringify(manifest) },
            { name: "index.ts", content: "export default { run() { return 2; } };" },
          ]),
          { activate: true },
        ),
      ).rejects.toMatchObject({ code: "INSTALL_FAILED" });
    } finally {
      spy.mockRestore();
    }

    // 旧版本必须原地仍在（以前是先 rmSync 再 renameSync，失败后目录直接消失）
    expect(fs.existsSync(first.bundlePath)).toBe(true);
    expect(fs.readFileSync(first.bundlePath, "utf8")).toBe(originalBundle);
    const active = await installer.getActiveVersion("atomic.reinstall");
    expect(active?.version).toBe("1.0.0");
    expect(fs.existsSync(active?.bundlePath ?? "")).toBe(true);

    // 备份目录已被还原，不应在 .staging 里留下垃圾
    const stagingDir = path.join(tempDir, ".staging");
    const leftovers = fs.existsSync(stagingDir)
      ? fs.readdirSync(stagingDir).filter((name) => name.startsWith("old-"))
      : [];
    expect(leftovers).toEqual([]);
  });

  it("exposes ctx.device.pressKey under device.input and forwards the key to the device", async () => {
    const device = new FakeDeviceHandle();
    const { result } = await installAndRun(
      tempDir,
      {
        id: "press-key-ok",
        name: "Press Key OK",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.input"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          await ctx.device.pressKey("return");
          await ctx.device.pressKey("tab");
          return { status: "done" };
        },
      });`,
      { device },
    );
    expect(result.ok).toBe(true);
    expect(device.actions.filter((a) => a.type === "pressKey")).toEqual([
      { type: "pressKey", args: { key: "return" } },
      { type: "pressKey", args: { key: "tab" } },
    ]);
  });

  it("rejects ctx.device.pressKey when manifest lacks device.input permission", async () => {
    const device = new FakeDeviceHandle();
    const { result } = await installAndRun(
      tempDir,
      {
        id: "press-key-denied",
        name: "Press Key Denied",
        version: "1.0.0",
        entry: "index.ts",
        permissions: ["device.read"],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          return await ctx.device.pressKey("return");
        }
      });`,
      { device },
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("PERMISSION_DENIED");
    expect(result.error).toContain("device.input");
    expect(device.actions.some((a) => a.type === "pressKey")).toBe(false);
  });

  it("supports screen/device/store/http/run convenience APIs end-to-end in L2 sandbox", async () => {
    const device = new FakeDeviceHandle();
    device.mockSnapshot.nodes = [
      {
        text: "Top Confirm",
        bounds: [400, 100, 600, 180],
        center: { x: 500, y: 140 },
        source: "ui",
        score: 1,
      },
      {
        text: "Bottom Confirm",
        bounds: [400, 2000, 600, 2100],
        center: { x: 500, y: 2050 },
        source: "ui",
        score: 1,
      },
    ];
    const store = new InMemoryStoreHandle();

    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (req.method === "POST") {
          res.end(JSON.stringify({ echoed: JSON.parse(body) }));
        } else {
          res.end(JSON.stringify({ ok: true, method: req.method }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("failed to allocate test HTTP port");
    }

    try {
      const { result } = await installAndRun(
        tempDir,
        {
          id: "convenience-apis",
          name: "Convenience APIs",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.read", "device.input", "kv.rw", "http.outbound"],
        },
        `import { defineScript } from "@pilot/script-sdk";
        export default defineScript({
          async run(ctx) {
            // 1. screen region filtering + click + waitAny + waitGone + scrollUntil
            const clicked = await ctx.screen.click(
              { textContains: "Confirm", region: [0, 0.7, 1, 1] },
            );
            const anyHit = await ctx.screen.waitAny(
              { top: { text: "Top Confirm" }, missing: { text: "Nonexistent" } },
              { timeoutMs: 500 },
            );
            const gone = await ctx.screen.waitGone({ text: "Nonexistent" }, { timeoutMs: 300 });
            const scrolled = await ctx.screen.scrollUntil(
              { text: "Top Confirm" },
              { direction: "down", maxSwipes: 2, settleMs: 10 },
            );

            // 2. device convenience methods
            await ctx.device.longClick(100, 200, 600);
            await ctx.device.doubleClick(120, 220, 50);
            await ctx.device.scroll("down", 0.5);
            await ctx.device.inputText("hello", { clear: true });
            await ctx.device.clipboard.set("clip-val");
            const clip = await ctx.device.clipboard.get();
            await ctx.device.app.openUrl("demo://page", "com.demo.app");
            const appReady = await ctx.device.app.waitFor(/com.demo.app/, 500);

            // 3. sleepRandom + ctx.run
            await ctx.sleepRandom(10, 20);

            // 4. store TTL + list
            await ctx.store.set("pref:a", 1, { ttlSec: 60 });
            await ctx.store.set("pref:b", 2);
            await ctx.store.set("other:c", 3);
            const listed = await ctx.store.list("pref:");

            // 5. http getJson / postJson
            const getRes = await ctx.http.getJson("http://127.0.0.1:${address.port}/get");
            const postRes = await ctx.http.postJson("http://127.0.0.1:${address.port}/post", {
              hello: "world",
            });

            return {
              clickedText: clicked?.text,
              anyKey: anyHit?.key,
              gone,
              scrolledText: scrolled?.text,
              clip,
              appReady,
              runHasStartedAt: typeof ctx.run.startedAt === "number",
              listed,
              getRes,
              postRes,
            };
          },
        });`,
        {
          device,
          store,
          httpPolicy: { allowPrivateNetworks: true },
        },
      );

      expect(result.ok).toBe(true);
      expect(result.output).toEqual({
        clickedText: "Bottom Confirm",
        anyKey: "top",
        gone: true,
        scrolledText: "Top Confirm",
        clip: "clip-val",
        appReady: true,
        runHasStartedAt: true,
        listed: { "pref:a": 1, "pref:b": 2 },
        getRes: { ok: true, method: "GET" },
        postRes: { echoed: { hello: "world" } },
      });
      expect(device.actions.some((a) => a.type === "clearText")).toBe(true);
      expect(device.actions.some((a) => a.type === "openUrl")).toBe(true);
      expect(device.actions.some((a) => a.type === "setClipboard")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("redacts raw & URL-encoded secrets in logs and notify.send payloads", async () => {
    const secret = "tok=abc/123+xyz==";
    const encoded = encodeURIComponent(secret);
    const notify = new InMemoryNotifyHandle();
    const gateway = new CapabilityGateway({
      manifest: { id: "redact.demo", permissions: ["notify.send"] },
      device: new FakeDeviceHandle(),
      notify,
    });
    gateway.addRedactedSecret(secret);

    gateway.emitLog({
      level: "info",
      message: `raw=${secret} encoded=${encoded}`,
      meta: { url: `https://example.com/?t=${encoded}` },
    });

    const res = await gateway.handleRequest({
      id: "n1",
      method: "notify.send",
      params: {
        message: {
          title: `Alert ${secret}`,
          body: `Leaked query=${encoded}`,
          level: "warning",
        },
      },
    });
    expect(res.ok).toBe(true);

    const logStr = JSON.stringify(gateway.logs);
    expect(logStr).not.toContain(secret);
    expect(logStr).not.toContain(encoded);
    expect(logStr).toContain("***");

    expect(notify.messages).toHaveLength(1);
    expect(notify.messages[0]?.title).not.toContain(secret);
    expect(notify.messages[0]?.title).toContain("***");
    expect(notify.messages[0]?.body).not.toContain(encoded);
    expect(notify.messages[0]?.body).toContain("***");
  });

  it("supports ctx.log.step, ctx.log.child, ctx.log.redact, console.* bridging, and worker-side timestamps", async () => {
    const { result, gateway } = await installAndRun(
      tempDir,
      {
        id: "log-ergonomics",
        name: "Log Ergonomics",
        version: "1.0.0",
        entry: "index.ts",
        permissions: [],
      },
      `import { defineScript } from "@pilot/script-sdk";
      export default defineScript({
        async run(ctx) {
          ctx.log.redact("dyn-secret-9999");
          console.debug("dbg-console", { a: 1 });
          console.warn("warn-console dyn-secret-9999");
          console.error("err-console");
          const child = ctx.log.child({ module: "auth" });
          child.info("child event", { ok: true });
          child.act("tap login");
          child.decide("already signed in");

          const val = await ctx.log.step("outer", async () => {
            ctx.log.info("inside outer");
            return await ctx.log.step("inner", async () => {
              ctx.log.info("inside inner");
              return 42;
            });
          });

          let caught = false;
          try {
            await ctx.log.step("failing", async () => {
              throw new Error("boom dyn-secret-9999");
            });
          } catch {
            caught = true;
          }
          return { val, caught };
        },
      });`,
    );

    expect(result.ok).toBe(true);
    expect(result.output).toEqual({ val: 42, caught: true });

    // Worker-side timestamps are populated on every entry
    expect(gateway.logs.every((l) => typeof l.ts === "number" && l.ts > 0)).toBe(true);

    // Console bridging preserves level and kind=console + redaction
    expect(
      gateway.logs.some(
        (l) => l.kind === "console" && l.level === "debug" && l.message.includes("dbg-console"),
      ),
    ).toBe(true);
    const warnConsole = gateway.logs.find(
      (l) => l.kind === "console" && l.level === "warn" && l.message.includes("warn-console"),
    );
    expect(warnConsole?.message).toContain("***");
    expect(warnConsole?.message).not.toContain("dyn-secret-9999");
    expect(
      gateway.logs.some(
        (l) => l.kind === "console" && l.level === "error" && l.message === "err-console",
      ),
    ).toBe(true);

    // Child logger merges bindings and supports optional reason on act/decide
    const childInfo = gateway.logs.find((l) => l.message === "child event");
    expect(childInfo?.meta).toEqual({ module: "auth", ok: true });
    expect(
      gateway.logs.some(
        (l) => l.kind === "action" && l.message === "tap login" && l.meta?.module === "auth",
      ),
    ).toBe(true);
    expect(
      gateway.logs.some(
        (l) =>
          l.kind === "decision" && l.message === "already signed in" && l.meta?.module === "auth",
      ),
    ).toBe(true);

    // Nested steps set step path and emit step start / ok / error logs with durationMs
    expect(gateway.logs.find((l) => l.message === "inside outer")?.step).toBe("outer");
    expect(gateway.logs.find((l) => l.message === "inside inner")?.step).toBe("outer / inner");
    const innerDone = gateway.logs.find(
      (l) => l.kind === "step" && l.step === "outer / inner" && l.meta?.status === "ok",
    );
    expect(innerDone?.level).toBe("info");
    expect(typeof innerDone?.meta?.durationMs).toBe("number");
    const failStep = gateway.logs.find(
      (l) => l.kind === "step" && l.step === "failing" && l.meta?.status === "error",
    );
    expect(failStep?.level).toBe("error");
    expect(failStep?.reason).toContain("***");
    expect(failStep?.reason).not.toContain("dyn-secret-9999");
  });

  it("enforces hard maxLogEntries cutoff with emergency budget, sliding rate guard, and field size clamping", () => {
    const downstream: Array<{ level: string; kind?: string; message: string }> = [];
    const gwCap = new CapabilityGateway({
      manifest: { id: "cap.test", permissions: [] },
      maxLogEntries: 3,
      logger: {
        log: (e) => downstream.push({ level: e.level, kind: e.kind, message: e.message }),
      },
    });

    gwCap.emitLog({ level: "info", message: "m1" });
    gwCap.emitLog({ level: "info", message: "m2" });
    gwCap.emitLog({ level: "info", message: "m3" });
    gwCap.emitLog({ level: "info", message: "m4-dropped" });
    gwCap.emitLog({ level: "warn", message: "m5-dropped" });
    // Emergency budget for maxLogEntries=3 is max(1, floor(0.3)) = 1 critical log
    gwCap.emitLog({ level: "error", message: "fatal-1-kept" });
    gwCap.emitLog({ level: "error", message: "fatal-2-dropped" });

    const expectedMessages = [
      "m1",
      "m2",
      "m3",
      "Log limit reached (3 entries); non-error logs omitted",
      "fatal-1-kept",
    ];
    expect(gwCap.logs.map((l) => l.message)).toEqual(expectedMessages);
    expect(downstream.map((l) => l.message)).toEqual(expectedMessages);

    // Sliding-window rate guard throttles normal logs while exempting error/lifecycle
    const gwRate = new CapabilityGateway({
      manifest: { id: "rate.test", permissions: [] },
      maxLogEntries: 100,
      maxLogsPerSecond: 3,
    });
    for (let i = 0; i < 6; i += 1) {
      gwRate.emitLog({ level: "info", message: `burst-${i}` });
    }
    gwRate.emitLog({ level: "error", message: "urgent-error" });
    gwRate.emitLog({ level: "info", kind: "lifecycle", message: "urgent-lifecycle" });

    expect(gwRate.logs.filter((l) => l.message.startsWith("burst-"))).toHaveLength(3);
    expect(gwRate.logs.some((l) => l.message.includes("Log rate limit reached (3/s)"))).toBe(true);
    expect(gwRate.logs.some((l) => l.message === "urgent-error")).toBe(true);
    expect(gwRate.logs.some((l) => l.message === "urgent-lifecycle")).toBe(true);

    // Per-field size clamping protects DB & SSE against oversized messages/reasons/steps/meta
    const gwClamp = new CapabilityGateway({
      manifest: { id: "clamp.test", permissions: [] },
    });
    gwClamp.emitLog({
      level: "info",
      message: "a".repeat(10_000),
      reason: "b".repeat(3_000),
      step: "c".repeat(400),
      meta: { huge: "d".repeat(25_000), small: 1 },
    });
    const entry = gwClamp.logs[0];
    expect(entry?.message).toContain("truncated");
    expect((entry?.message.length ?? 0) < 9_000).toBe(true);
    expect(entry?.reason).toContain("truncated");
    expect(entry?.step).toContain("truncated");
    expect(entry?.meta?._truncated).toBe(true);
  });
});
