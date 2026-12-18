import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ScriptManifest } from "@pilot/script-sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  CapabilityGateway,
  clampRunOutput,
  extractStructuredRunOutput,
  InMemoryArtifactHandle,
  InMemoryEnvHandle,
  L2SubprocessDriver,
  MAX_RUN_ARTIFACTS_COUNT,
  MAX_RUN_OUTPUT_BYTES,
  sanitizeArtifactName,
} from "../src/index.js";

function makeTempScript(code: string): { dir: string; bundlePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-output-art-"));
  const bundlePath = path.join(dir, "bundle.mjs");
  fs.writeFileSync(bundlePath, code, "utf8");
  return { dir, bundlePath };
}

describe("structured run output & artifacts", () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("merges ctx.run.setOutput incrementally, redacts secrets, saves binary/text artifacts, and preserves partial output on throw", async () => {
    const secretVal = "SUPER_SECRET_TOKEN_98765";
    const manifest: ScriptManifest = {
      id: "demo.output-artifacts",
      name: "Output Artifacts Demo",
      version: "1.0.0",
      entry: "bundle.mjs",
      permissions: ["env.read"],
      envAllowlist: ["API_KEY"],
      platforms: ["headless"],
    };

    const { dir, bundlePath } = makeTempScript(`
      export default {
        async run(ctx) {
          const token = await ctx.env.get("API_KEY");
          ctx.run.setOutput({ signedIn: true, pointsDelta: 50, rawToken: "Bearer " + token });
          ctx.run.setOutput({ balance: 1280 });
          const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
          const imgMeta = await ctx.run.saveArtifact("capture.png", pngHeader);
          const jsonMeta = await ctx.run.saveArtifact("result.json", JSON.stringify({ token, ok: true }));
          return {
            status: "done",
            data: { imgBytes: imgMeta.sizeBytes, jsonMime: jsonMeta.mimeType },
          };
        }
      };
    `);
    cleanupDirs.push(dir);

    const artifacts = new InMemoryArtifactHandle();
    const gateway = new CapabilityGateway({
      manifest,
      env: new InMemoryEnvHandle([{ id: "e1", name: "API_KEY", value: secretVal }]),
      artifacts,
    });
    const driver = new L2SubprocessDriver({ defaultTimeoutMs: 10_000 });
    const res = await driver.run({
      manifest,
      scriptDir: dir,
      bundlePath,
      gateway,
      runInfo: {
        runId: "run-test-1",
        dryRun: false,
        startedAt: Date.now(),
        targetKind: "headless",
        targetId: "headless:default",
      },
    });

    expect(res.ok).toBe(true);
    const structured = extractStructuredRunOutput(
      gateway.getRunOutput(),
      gateway.redactUnknown(res.output),
    );
    expect(structured).toEqual({
      signedIn: true,
      pointsDelta: 50,
      rawToken: "Bearer ***",
      balance: 1280,
      imgBytes: 8,
      jsonMime: "application/json",
    });

    expect(artifacts.items).toHaveLength(2);
    expect(artifacts.items[0]?.name).toBe("capture.png");
    expect(artifacts.items[0]?.mimeType).toBe("image/png");
    expect(artifacts.items[0]?.sizeBytes).toBe(8);
    expect(artifacts.items[1]?.name).toBe("result.json");
    expect(artifacts.items[1]?.mimeType).toBe("application/json");
    const jsonText = Buffer.from(artifacts.items[1]?.content ?? new Uint8Array()).toString("utf8");
    expect(jsonText).not.toContain(secretVal);
    expect(jsonText).toContain("***");
  });

  it("keeps partial ctx.run.setOutput values even when script throws halfway", async () => {
    const manifest: ScriptManifest = {
      id: "demo.partial-output",
      name: "Partial Output",
      version: "1.0.0",
      entry: "bundle.mjs",
      permissions: [],
      platforms: ["headless"],
    };
    const { dir, bundlePath } = makeTempScript(`
      export default {
        async run(ctx) {
          ctx.run.setOutput({ step1: "ok", signedIn: true });
          throw new Error("Balance API timeout");
        }
      };
    `);
    cleanupDirs.push(dir);

    const gateway = new CapabilityGateway({ manifest });
    const driver = new L2SubprocessDriver({ defaultTimeoutMs: 10_000 });
    const res = await driver.run({
      manifest,
      scriptDir: dir,
      bundlePath,
      gateway,
    });

    expect(res.ok).toBe(false);
    expect(gateway.getRunOutput()).toEqual({ step1: "ok", signedIn: true });
  });

  it("clamps oversized output to 64 KB and rejects path traversal or quota overflow in artifacts", async () => {
    const big = "x".repeat(MAX_RUN_OUTPUT_BYTES + 20_000);
    const { data, truncated } = clampRunOutput({ keep: 42, huge: big }, MAX_RUN_OUTPUT_BYTES);
    expect(truncated).toBe(true);
    expect(data.keep).toBe(42);
    expect(Buffer.byteLength(JSON.stringify(data), "utf8")).toBeLessThanOrEqual(
      MAX_RUN_OUTPUT_BYTES,
    );

    expect(() => sanitizeArtifactName("../etc/passwd")).toThrow();
    expect(() => sanitizeArtifactName("sub/file.png")).toThrow();

    const gateway = new CapabilityGateway({
      manifest: { id: "demo.quota", permissions: [] },
    });
    for (let i = 0; i < MAX_RUN_ARTIFACTS_COUNT; i++) {
      const r = await gateway.handleRequest({
        id: String(i),
        method: "run.saveArtifact",
        params: { name: `f${i}.txt`, content: "hi" },
      });
      expect(r.ok).toBe(true);
    }
    const overflow = await gateway.handleRequest({
      id: "overflow",
      method: "run.saveArtifact",
      params: { name: "extra.txt", content: "hi" },
    });
    expect(overflow.ok).toBe(false);
    expect(overflow.error?.message).toContain("count limit");
  });

  it("prevents concurrent run.saveArtifact TOCTOU quota bypass and rolls back quota on save error", async () => {
    let inFlight = 0;
    let shouldFail = false;
    const savedNames: string[] = [];
    const slowArtifacts = {
      async save(input: { name: string; content: Uint8Array; mimeType?: string }) {
        inFlight += 1;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        if (shouldFail) {
          throw new Error("disk full");
        }
        savedNames.push(input.name);
        return {
          artifactId: `art-${savedNames.length}`,
          name: input.name,
          mimeType: input.mimeType ?? "text/plain",
          sizeBytes: input.content.byteLength,
          sha256: "0".repeat(64),
        };
      },
    };

    const gateway = new CapabilityGateway({
      manifest: { id: "demo.concurrent-quota", permissions: [] },
      artifacts: slowArtifacts,
    });

    // Fire MAX_RUN_ARTIFACTS_COUNT + 5 concurrent requests simultaneously
    const totalRequests = MAX_RUN_ARTIFACTS_COUNT + 5;
    const results = await Promise.all(
      Array.from({ length: totalRequests }, (_, i) =>
        gateway.handleRequest({
          id: `c-${i}`,
          method: "run.saveArtifact",
          params: { name: `c${i}.txt`, content: "hello" },
        }),
      ),
    );
    const succeeded = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    expect(succeeded).toHaveLength(MAX_RUN_ARTIFACTS_COUNT);
    expect(failed).toHaveLength(5);
    expect(savedNames).toHaveLength(MAX_RUN_ARTIFACTS_COUNT);
    expect(inFlight).toBe(0);

    // Failed save must roll back reserved quota so a subsequent save still succeeds
    const gateway2 = new CapabilityGateway({
      manifest: { id: "demo.rollback-quota", permissions: [] },
      artifacts: slowArtifacts,
    });
    shouldFail = true;
    const failedCalls = await Promise.all(
      Array.from({ length: MAX_RUN_ARTIFACTS_COUNT }, (_, i) =>
        gateway2.handleRequest({
          id: `f-${i}`,
          method: "run.saveArtifact",
          params: { name: `f${i}.txt`, content: "hello" },
        }),
      ),
    );
    expect(failedCalls.every((r) => !r.ok)).toBe(true);

    shouldFail = false;
    const afterRollback = await gateway2.handleRequest({
      id: "after-rb",
      method: "run.saveArtifact",
      params: { name: "ok.txt", content: "recovered" },
    });
    expect(afterRollback.ok).toBe(true);
  });
});
