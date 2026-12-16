import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdbCommandResult, AdbExecutor } from "../src/adb/adb-client.js";
import {
  describeInstallFailure,
  isInstallSuccess,
  OcrServiceManager,
  parseInstallFailureCode,
  syncAgentReportConfig,
} from "../src/ocr/ocr-service-manager.js";

type Handler = (args: readonly string[]) => Partial<AdbCommandResult> | undefined;

function result(partial: Partial<AdbCommandResult>): AdbCommandResult {
  const stdout = partial.stdout ?? "";
  const stderr = partial.stderr ?? "";
  return {
    exitCode: partial.exitCode ?? 0,
    stdout,
    stderr,
    combined: partial.combined ?? `${stdout}${stderr}`.trim(),
  };
}

class FakeAdb implements AdbExecutor {
  readonly calls: string[] = [];
  constructor(private readonly handler: Handler) {}
  async run(args: readonly string[]): Promise<AdbCommandResult> {
    const line = args.join(" ");
    this.calls.push(line);
    return result(this.handler(args) ?? {});
  }
  spawn(): never {
    throw new Error("not used");
  }
}

let dir: string;
let apk: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pilot-ocr-mgr-"));
  apk = path.join(dir, "android-agent.apk");
  await writeFile(apk, "fake-apk-bytes");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("install result parsing", () => {
  it("treats Android `Failure [...]` output as failure, not success", () => {
    for (const out of [
      "Failure [INSTALL_FAILED_USER_RESTRICTED: Install canceled by user]",
      "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]",
      "Failure [INSTALL_FAILED_VERSION_DOWNGRADE]",
    ]) {
      expect(isInstallSuccess({ exitCode: 0, combined: out })).toBe(false);
    }
    expect(isInstallSuccess({ exitCode: 0, combined: "Success" })).toBe(true);
    expect(isInstallSuccess({ exitCode: 1, combined: "Success" })).toBe(false);
  });

  it("translates restricted installs into an actionable hint", () => {
    const out = "Failure [INSTALL_FAILED_USER_RESTRICTED: Install canceled by user]";
    expect(parseInstallFailureCode(out)).toBe("INSTALL_FAILED_USER_RESTRICTED");
    expect(describeInstallFailure(out)).toMatch(/USB debugging \(Security settings\)/);
  });
});

describe("OcrServiceManager install flow", () => {
  it("throws a friendly error when the APK is missing", async () => {
    const mgr = new OcrServiceManager({
      apkPath: path.join(dir, "missing.apk"),
      executor: new FakeAdb(() => undefined),
    });
    await expect(mgr.localSha256()).rejects.toThrow(/npm run assets:fetch/);
  });

  it("surfaces install failure and does not poison the verified-hash cache", async () => {
    let installAttempts = 0;
    const adb = new FakeAdb((args) => {
      const line = args.join(" ");
      if (line.includes("pm path")) {
        return { stdout: "" };
      }
      if (line.includes("pm install")) {
        installAttempts += 1;
        return {
          exitCode: 1,
          stdout: "Failure [INSTALL_FAILED_USER_RESTRICTED: Install canceled by user]",
        };
      }
      return undefined;
    });
    const mgr = new OcrServiceManager({ apkPath: apk, executor: adb });

    await expect(mgr.install("android:t", "10.0.0.2:5555")).rejects.toThrow(
      /USB debugging \(Security settings\)/,
    );
    // cache must not claim the device is up to date → next call re-attempts install
    expect(await mgr.needsUpdate("android:t", "10.0.0.2:5555")).toBe(true);
    await expect(mgr.install("android:t", "10.0.0.2:5555")).rejects.toThrow();
    expect(installAttempts).toBe(2);
  });

  it("uninstalls and retries on signature mismatch", async () => {
    let installCalls = 0;
    const adb = new FakeAdb((args) => {
      const line = args.join(" ");
      if (line.includes("pm install")) {
        installCalls += 1;
        return installCalls === 1
          ? {
              exitCode: 1,
              stdout: "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]",
            }
          : { stdout: "Success" };
      }
      return undefined;
    });
    const mgr = new OcrServiceManager({ apkPath: apk, executor: adb });

    await mgr.install("android:t", "10.0.0.2:5555");
    expect(installCalls).toBe(2);
    expect(adb.calls.some((c) => c.includes("pm uninstall io.pilotlight.agent"))).toBe(true);
    expect(adb.calls.some((c) => c.includes("pm grant io.pilotlight.agent"))).toBe(true);
  });

  it("falls back to file size when sha256sum is unavailable (no reinstall loop)", async () => {
    const adb = new FakeAdb((args) => {
      const line = args.join(" ");
      if (line.includes("pm path")) {
        return { stdout: "package:/data/app/x/base.apk\n" };
      }
      if (line.includes("sha256sum")) {
        return { exitCode: 127, stderr: "sha256sum: not found" };
      }
      if (line.includes("wc -c")) {
        return { stdout: `${"fake-apk-bytes".length} /data/app/x/base.apk\n` };
      }
      return undefined;
    });
    const mgr = new OcrServiceManager({ apkPath: apk, executor: adb });
    expect(await mgr.needsUpdate("android:t", "10.0.0.2:5555")).toBe(false);
  });

  it("passes report callback extras to am instrument and syncs config via HTTP", async () => {
    const adb = new FakeAdb(() => ({ exitCode: 0, stdout: "" }));
    const mgr = new OcrServiceManager({ apkPath: apk, executor: adb });
    await mgr.start("192.168.1.100:38439", {
      reportUrl: "http://192.168.1.10:8765/api/agent/report-port",
      deviceId: "android:tablet-1",
      token: "tok-abc-123",
    });

    expect(adb.calls[0]).toContain(
      "-e report_url 'http://192.168.1.10:8765/api/agent/report-port'",
    );
    expect(adb.calls[0]).toContain("-e report_device_id 'android:tablet-1'");
    expect(adb.calls[0]).toContain("-e report_token 'tok-abc-123'");

    let received: Record<string, unknown> | undefined;
    const srv = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/agent-config") {
        let buf = "";
        req.on("data", (chunk) => {
          buf += chunk.toString();
        });
        req.on("end", () => {
          received = JSON.parse(buf) as Record<string, unknown>;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const ok = await syncAgentReportConfig(
        "127.0.0.1",
        {
          reportUrl: "http://192.168.1.10:8765/api/agent/report-port",
          deviceId: "android:tablet-1",
          token: "tok-abc-123",
        },
        port,
      );
      expect(ok).toBe(true);
      expect(received).toEqual({
        reportUrl: "http://192.168.1.10:8765/api/agent/report-port",
        deviceId: "android:tablet-1",
        token: "tok-abc-123",
      });
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
