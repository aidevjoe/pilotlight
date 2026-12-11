import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  CapabilityGateway,
  InMemoryNotifyHandle,
  InMemoryStoreHandle,
  L2SubprocessDriver,
  ScriptInstaller,
  createZipBuffer,
  parseManifest,
} from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe("@pilot/script-runner headless mode", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-headless-runner-");
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("accepts 'headless' in manifest platforms", () => {
    const parsed = parseManifest({
      id: "acme.headless-job",
      name: "Headless Job",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: ["http.outbound", "kv.rw", "notify.send"],
    });
    expect(parsed.platforms).toEqual(["headless"]);
  });

  it("runs a headless script using defineHeadlessScript and ctx.run.targetKind/targetId", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, value: 42 }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      server.close();
      throw new Error("failed to bind local http server");
    }

    try {
      const manifest: ScriptManifest = {
        id: "acme.headless-ok",
        name: "Headless OK",
        version: "1.0.0",
        entry: "index.ts",
        platforms: ["headless"],
        permissions: ["http.outbound", "kv.rw", "notify.send"],
      };
      const installer = new ScriptInstaller({ runtimeDir: tempDir });
      const installed = await installer.installZip(
        createZipBuffer([
          { name: "manifest.json", content: JSON.stringify(manifest) },
          {
            name: "index.ts",
            content: `import { defineHeadlessScript } from "@pilot/script-sdk";
            export default defineHeadlessScript({
              async run(ctx) {
                const data = await ctx.http.getJson("http://127.0.0.1:${addr.port}/check");
                await ctx.store.set("lastValue", data.value);
                const saved = await ctx.store.get("lastValue");
                await ctx.notify.send({ title: "Headless Done", body: "val=" + saved });
                ctx.log.info("headless completed", {
                  targetKind: ctx.run.targetKind,
                  targetId: ctx.run.targetId,
                });
                return { saved, targetKind: ctx.run.targetKind, targetId: ctx.run.targetId };
              },
            });`,
          },
        ]),
      );

      const store = new InMemoryStoreHandle();
      const notify = new InMemoryNotifyHandle();
      const gateway = new CapabilityGateway({
        manifest: installed.manifest,
        store,
        notify,
        httpPolicy: { allowPrivateNetworks: true },
      });

      const driver = new L2SubprocessDriver();
      const result = await driver.run({
        manifest: installed.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
        runInfo: {
          runId: "run-hl-1",
          startedAt: Date.now(),
          dryRun: false,
          targetKind: "headless",
          targetId: "headless:default",
        },
        gateway,
      });

      expect(result.ok).toBe(true);
      expect(result.output).toEqual({
        saved: 42,
        targetKind: "headless",
        targetId: "headless:default",
      });
      expect(notify.messages).toHaveLength(1);
      expect(notify.messages[0]?.title).toBe("Headless Done");
      expect(gateway.logs.some((l) => l.message === "headless completed")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fails with UNSUPPORTED_IN_HEADLESS when a headless script calls ctx.device.* or ctx.screen.*", async () => {
    const manifest: ScriptManifest = {
      id: "acme.headless-device-call",
      name: "Headless Device Call",
      version: "1.0.0",
      entry: "index.ts",
      platforms: ["headless"],
      permissions: ["device.read", "ocr.read"],
    };
    const installer = new ScriptInstaller({ runtimeDir: tempDir });
    const installed = await installer.installZip(
      createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest) },
        {
          name: "index.ts",
          content: `import { defineScript } from "@pilot/script-sdk";
          export default defineScript({
            async run(ctx) {
              return await ctx.device.size();
            },
          });`,
        },
      ]),
    );

    const gateway = new CapabilityGateway({
      manifest: installed.manifest,
    });
    const driver = new L2SubprocessDriver();
    const res = await driver.run({
      manifest: installed.manifest,
      scriptDir: installed.installDir,
      bundlePath: installed.bundlePath,
      runInfo: {
        runId: "run-hl-2",
        startedAt: Date.now(),
        dryRun: false,
        targetKind: "headless",
        targetId: "headless:default",
      },
      gateway,
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("UNSUPPORTED_IN_HEADLESS");
    expect(res.error).toMatch(/headless/i);

    const screenRes = await gateway.handleRequest({
      id: "s1",
      method: "screen.read",
      params: {},
    });
    expect(screenRes.ok).toBe(false);
    expect(screenRes.error?.code).toBe("UNSUPPORTED_IN_HEADLESS");
  });
});
