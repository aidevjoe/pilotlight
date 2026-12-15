import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  auditPermissions,
  computeSha256,
  MarketClient,
  type MarketIndex,
  MarketVerificationError,
  resolveCompatibleMarketRelease,
  verifyPackageBeforeInstall,
} from "@pilot/script-market";
import { createZipBuffer, packageTemplate, ScriptInstaller } from "@pilot/script-runner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

describe("@pilot/script-market", () => {
  let tempDir: string;
  let runtimeDir: string;
  let localRepoDir: string;

  beforeEach(() => {
    tempDir = makeTempDir("pilot-market-test-");
    runtimeDir = path.join(tempDir, "runtime");
    localRepoDir = path.join(tempDir, "local-market");
    fs.mkdirSync(localRepoDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("fails on sha256 mismatch even with confirmUnsafe=true", () => {
    const zipBytes = packageTemplate("hello-device");

    expect(() =>
      verifyPackageBeforeInstall(
        {
          id: "hello-device",
          name: "Hello Device",
          version: "1.0.0",
          description: "test",
          author: "Pilotlight",
          sha256: "0".repeat(64),
          downloadUrl: "hello-device.zip",
          permissions: ["device.read"],
          updatedAt: new Date().toISOString(),
        },
        zipBytes,
        { confirmUnsafe: true },
      ),
    ).toThrowError(expect.objectContaining({ code: "SHA256_MISMATCH" }));
  });

  it("audits permissions (Tampermonkey style) and requires confirmUnsafe=true only for sensitive permissions", () => {
    const safeAudit = auditPermissions(["device.read", "ocr.read", "kv.rw", "notify.send"]);
    expect(safeAudit.riskLevel).toBe("low");
    expect(safeAudit.requiresConfirmation).toBe(false);
    expect(safeAudit.sensitivePermissions).toEqual([]);

    const sensitiveAudit = auditPermissions(["device.read", "device.shell", "http.outbound"]);
    expect(sensitiveAudit.riskLevel).toBe("high");
    expect(sensitiveAudit.sensitivePermissions).toEqual(["device.shell", "http.outbound"]);
    expect(sensitiveAudit.requiresConfirmation).toBe(true);

    const envStatusAudit = auditPermissions(["env.status"]);
    expect(envStatusAudit.riskLevel).toBe("high");
    expect(envStatusAudit.sensitivePermissions).toEqual(["env.status"]);
    expect(envStatusAudit.requiresConfirmation).toBe(true);

    const envWriteAudit = auditPermissions(["env.write"]);
    expect(envWriteAudit.riskLevel).toBe("high");
    expect(envWriteAudit.sensitivePermissions).toEqual(["env.write"]);
    expect(envWriteAudit.requiresConfirmation).toBe(true);

    const zipBytes = packageTemplate("hello-device");
    const sha256 = computeSha256(zipBytes);

    // Normal permissions install cleanly without confirmUnsafe
    const safeResult = verifyPackageBeforeInstall(
      {
        id: "hello-device",
        name: "Hello Device",
        version: "1.0.0",
        description: "safe",
        author: "Community",
        sha256,
        downloadUrl: "hello.zip",
        permissions: ["device.read"],
        updatedAt: new Date().toISOString(),
      },
      zipBytes,
    );
    expect(safeResult.sha256).toBe(sha256);

    // Sensitive permission requires confirmUnsafe=true
    expect(() =>
      verifyPackageBeforeInstall(
        {
          id: "hello-device",
          name: "Hello Device",
          version: "1.0.0",
          description: "uses shell",
          author: "Community",
          sha256,
          downloadUrl: "hello.zip",
          permissions: ["device.read", "device.shell"],
          updatedAt: new Date().toISOString(),
        },
        zipBytes,
      ),
    ).toThrow(MarketVerificationError);

    const confirmed = verifyPackageBeforeInstall(
      {
        id: "hello-device",
        name: "Hello Device",
        version: "1.0.0",
        description: "uses shell",
        author: "Community",
        sha256,
        downloadUrl: "hello.zip",
        permissions: ["device.read", "device.shell"],
        updatedAt: new Date().toISOString(),
      },
      zipBytes,
      { confirmUnsafe: true },
    );
    expect(confirmed.audit.sensitivePermissions).toEqual(["device.shell"]);
  });

  it("searches and installs packages from local directory source with permission confirmation gate", async () => {
    const helloZip = packageTemplate("hello-device");
    const shellZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "diag-shell",
          name: "Diag Shell",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.shell"],
        }),
      },
      { name: "index.ts", content: `export default { run: () => "ok" };` },
    ]);

    fs.writeFileSync(path.join(localRepoDir, "hello-device-1.0.0.zip"), helloZip);
    fs.writeFileSync(path.join(localRepoDir, "diag-shell-1.0.0.zip"), shellZip);

    const index: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "hello-device",
          name: "Hello Device",
          version: "1.0.0",
          description: "Official device info script",
          author: "Pilotlight",
          sha256: computeSha256(helloZip),
          downloadUrl: "hello-device-1.0.0.zip",
          permissions: ["device.read"],
          rating: 4.9,
          updatedAt: new Date().toISOString(),
          tags: ["starter"],
        },
        {
          id: "diag-shell",
          name: "Diag Shell",
          version: "1.0.0",
          description: "Shell helper",
          author: "ThirdParty",
          sha256: computeSha256(shellZip),
          downloadUrl: "diag-shell-1.0.0.zip",
          permissions: ["device.shell"],
          rating: 4.1,
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    fs.writeFileSync(path.join(localRepoDir, "index.json"), JSON.stringify(index, null, 2));

    const client = new MarketClient({
      sources: [
        {
          id: "local-main",
          name: "Local Market",
          kind: "local",
          dirPath: localRepoDir,
        },
      ],
    });

    const lowRiskHits = await client.search({ maxRisk: "low" });
    expect(lowRiskHits).toHaveLength(1);
    expect(lowRiskHits[0]?.entry.id).toBe("hello-device");

    const installer = new ScriptInstaller({ runtimeDir });
    const installedHello = await client.install("hello-device", { installer });
    expect(installedHello.installed.version).toBe("1.0.0");

    // Sensitive package blocked without confirmUnsafe
    await expect(client.install("diag-shell", { installer })).rejects.toMatchObject({
      code: "UNSAFE_PACKAGE",
    });

    // Succeeds when confirmUnsafe=true
    const installedDiag = await client.install("diag-shell", {
      installer,
      confirmUnsafe: true,
    });
    expect(installedDiag.audit.sensitivePermissions).toEqual(["device.shell"]);
  });

  it("rejects a package whose real manifest permissions differ from the market index", async () => {
    const zipBytes = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "perm-mismatch",
          name: "Perm Mismatch",
          version: "1.0.0",
          entry: "index.ts",
          permissions: ["device.shell"],
        }),
      },
      { name: "index.ts", content: `export default { run: () => "ok" };` },
    ]);
    fs.writeFileSync(path.join(localRepoDir, "perm-mismatch-1.0.0.zip"), zipBytes);
    const index: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "perm-mismatch",
          name: "Perm Mismatch",
          version: "1.0.0",
          description: "index claims low-risk permissions",
          author: "ThirdParty",
          sha256: computeSha256(zipBytes),
          downloadUrl: "perm-mismatch-1.0.0.zip",
          permissions: ["device.read"],
          rating: 4.0,
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    fs.writeFileSync(path.join(localRepoDir, "index.json"), JSON.stringify(index));

    const client = new MarketClient({
      sources: [{ id: "local-main", name: "Local Market", kind: "local", dirPath: localRepoDir }],
    });
    const installer = new ScriptInstaller({ runtimeDir });

    await expect(client.install("perm-mismatch", { installer })).rejects.toMatchObject({
      code: "PERMISSION_MISMATCH",
    });
  });

  it("searches and installs from an HTTP remote JSON index source", async () => {
    const ocrZip = packageTemplate("ocr-find-and-tap");
    const index: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "ocr-find-and-tap",
          name: "OCR Find and Tap",
          version: "1.0.0",
          description: "Tap text detected by OCR",
          author: "Pilotlight",
          sha256: computeSha256(ocrZip),
          downloadUrl: "/packages/ocr-find-and-tap-1.0.0.zip",
          permissions: ["device.read", "ocr.read", "device.input"],
          rating: 5.0,
          updatedAt: new Date().toISOString(),
        },
      ],
    };

    const server = http.createServer((req, res) => {
      if (req.url === "/index.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(index));
        return;
      }
      if (req.url === "/packages/ocr-find-and-tap-1.0.0.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" });
        res.end(ocrZip);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    try {
      const client = new MarketClient({
        allowPrivateNetworks: true,
        sources: [
          {
            id: "remote-http",
            name: "Remote HTTP Market",
            kind: "http",
            indexUrl: `${baseUrl}/index.json`,
          },
        ],
      });

      const results = await client.search({ text: "OCR", permission: "ocr.read" });
      expect(results).toHaveLength(1);
      expect(results[0]?.sourceKind).toBe("http");

      const installer = new ScriptInstaller({ runtimeDir });
      const res = await client.install("ocr-find-and-tap", { installer });
      expect(res.installed.id).toBe("ocr-find-and-tap");
      expect(fs.existsSync(res.installed.bundlePath)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects oversized packages and indexes instead of buffering them whole", async () => {
    const index: MarketIndex = {
      packages: [
        {
          id: "huge.pkg",
          name: "Huge",
          version: "1.0.0",
          description: "",
          author: "tester",
          sha256: "a".repeat(64),
          downloadUrl: "/huge.zip",
          permissions: [],
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    const server = http.createServer((req, res) => {
      if (req.url === "/index.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(index));
        return;
      }
      // 声明一个远超上限的响应体（真实源可能是被投毒或被错误配置的静态资源）
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": String(64 * 1024 * 1024),
      });
      res.write(Buffer.alloc(1024));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    try {
      const blockedClient = new MarketClient({
        sources: [
          { id: "remote-blocked", name: "Remote", kind: "http", indexUrl: `${baseUrl}/index.json` },
        ],
      });
      await expect(blockedClient.fetchIndex()).rejects.toThrow(/Blocked address/i);

      const client = new MarketClient({
        allowPrivateNetworks: true,
        sources: [
          { id: "remote", name: "Remote", kind: "http", indexUrl: `${baseUrl}/index.json` },
        ],
        maxPackageBytes: 1024 * 1024,
      });
      const installer = new ScriptInstaller({ runtimeDir });

      // content-length 阶段就应拒绝，不会把 64MB 读进内存后再校验 SHA-256
      await expect(client.install("huge.pkg", { installer })).rejects.toThrow(/exceeds max size/);
    } finally {
      // 服务端还有一个没写完的响应，close() 会一直等连接结束
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("resolves host compatibility, auto-falls back to highest compatible compatRelease, and blocks incompatible explicit/unbacked installs", async () => {
    const makePkgZip = (version: string, minPilotVersion: string, perms: string[] = []) =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "acme.compat-pkg",
            name: "Compat Pkg",
            version,
            minPilotVersion,
            entry: "index.ts",
            platforms: ["headless"],
            permissions: perms,
          }),
        },
        { name: "index.ts", content: `export default { run: () => "${version}" };` },
      ]);

    const v1Zip = makePkgZip("1.0.0", "0.3.0", []);
    const v15Zip = makePkgZip("1.5.0", "0.4.0", []);
    const v2Zip = makePkgZip("2.0.0", "1.0.0", ["http.outbound"]);
    const noFallbackZip = createZipBuffer([
      {
        name: "manifest.json",
        content: JSON.stringify({
          id: "acme.only-new",
          name: "Only New",
          version: "3.0.0",
          minPilotVersion: "2.0.0",
          entry: "index.ts",
          platforms: ["headless"],
          permissions: [],
        }),
      },
      { name: "index.ts", content: `export default { run: () => "3.0.0" };` },
    ]);

    fs.writeFileSync(path.join(localRepoDir, "compat-1.0.0.zip"), v1Zip);
    fs.writeFileSync(path.join(localRepoDir, "compat-1.5.0.zip"), v15Zip);
    fs.writeFileSync(path.join(localRepoDir, "compat-2.0.0.zip"), v2Zip);
    fs.writeFileSync(path.join(localRepoDir, "only-new-3.0.0.zip"), noFallbackZip);

    const index: MarketIndex = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      packages: [
        {
          id: "acme.compat-pkg",
          name: "Compat Pkg",
          version: "2.0.0",
          minPilotVersion: "1.0.0",
          description: "Multi-release script",
          author: "Pilotlight",
          sha256: computeSha256(v2Zip),
          downloadUrl: "compat-2.0.0.zip",
          permissions: ["http.outbound"],
          updatedAt: new Date().toISOString(),
          compatReleases: [
            {
              version: "1.0.0",
              minPilotVersion: "0.3.0",
              sha256: computeSha256(v1Zip),
              downloadUrl: "compat-1.0.0.zip",
              permissions: [],
            },
            {
              version: "1.5.0",
              minPilotVersion: "0.4.0",
              sha256: computeSha256(v15Zip),
              downloadUrl: "compat-1.5.0.zip",
              permissions: [],
            },
          ],
        },
        {
          id: "acme.only-new",
          name: "Only New",
          version: "3.0.0",
          minPilotVersion: "2.0.0",
          description: "Requires 2.0.0",
          author: "Pilotlight",
          sha256: computeSha256(noFallbackZip),
          downloadUrl: "only-new-3.0.0.zip",
          permissions: [],
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    fs.writeFileSync(path.join(localRepoDir, "index.json"), JSON.stringify(index, null, 2));

    // Direct helper check: picks 1.5.0 (highest compatible) for host 0.4.1
    const firstPkg = index.packages[0];
    expect(firstPkg).toBeDefined();
    if (!firstPkg) {
      throw new Error("Expected first package in index");
    }
    const directCompat = resolveCompatibleMarketRelease(firstPkg, "0.4.1");
    expect(directCompat).toMatchObject({
      compatible: false,
      requiredPilotVersion: "1.0.0",
      currentPilotVersion: "0.4.1",
      fallbackRelease: { version: "1.5.0" },
    });

    const client = new MarketClient({
      currentPilotVersion: "0.4.1",
      sources: [{ id: "local-main", name: "Local Market", kind: "local", dirPath: localRepoDir }],
    });
    const hits = await client.search();
    const compatHit = hits.find((h) => h.entry.id === "acme.compat-pkg");
    expect(compatHit?.compatibility?.compatible).toBe(false);
    expect(compatHit?.compatibility?.fallbackRelease?.version).toBe("1.5.0");

    const onlyNewHit = hits.find((h) => h.entry.id === "acme.only-new");
    expect(onlyNewHit?.compatibility?.compatible).toBe(false);
    expect(onlyNewHit?.compatibility?.fallbackRelease).toBeUndefined();

    const installer = new ScriptInstaller({ runtimeDir, currentPilotVersion: "0.4.1" });

    // Auto-fallback installs v1.5.0 without requiring confirmUnsafe (v1.5.0 has no sensitive perms)
    const installedFallback = await client.install("acme.compat-pkg", { installer });
    expect(installedFallback.installed.version).toBe("1.5.0");

    // Explicit request for incompatible v2.0.0 throws INCOMPATIBLE_PILOT_VERSION
    await expect(
      client.install("acme.compat-pkg", { installer, version: "2.0.0", confirmUnsafe: true }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof MarketVerificationError &&
        err.code === "INCOMPATIBLE_PILOT_VERSION" &&
        err.details?.requiredPilotVersion === "1.0.0" &&
        err.details?.currentPilotVersion === "0.4.1"
      );
    });

    // Package with no compatible fallback throws INCOMPATIBLE_PILOT_VERSION
    await expect(client.install("acme.only-new", { installer })).rejects.toMatchObject({
      code: "INCOMPATIBLE_PILOT_VERSION",
      details: { requiredPilotVersion: "2.0.0", currentPilotVersion: "0.4.1" },
    });

    // Search filters (maxRisk / permission) evaluate fallbackRelease permissions when latest falls back
    const lowRiskOnOldHost = await client.search({ maxRisk: "low" });
    expect(lowRiskOnOldHost.some((h) => h.entry.id === "acme.compat-pkg")).toBe(true);
    const outboundOnOldHost = await client.search({ permission: "http.outbound" });
    expect(outboundOnOldHost.some((h) => h.entry.id === "acme.compat-pkg")).toBe(false);
  });

  it("installs an explicit version from a secondary source when the first source's matching version is incompatible", async () => {
    const repoA = path.join(tempDir, "repo-a");
    const repoB = path.join(tempDir, "repo-b");
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });

    const makeZip = (minPilotVersion: string, tag: string) =>
      createZipBuffer([
        {
          name: "manifest.json",
          content: JSON.stringify({
            id: "acme.dual-source",
            name: "Dual Source",
            version: "1.0.0",
            minPilotVersion,
            entry: "index.ts",
            platforms: ["headless"],
            permissions: [],
          }),
        },
        { name: "index.ts", content: `export default { run: () => "${tag}" };` },
      ]);

    const zipA = makeZip("2.0.0", "source-a");
    const zipB = makeZip("0.4.0", "source-b");
    fs.writeFileSync(path.join(repoA, "dual-1.0.0.zip"), zipA);
    fs.writeFileSync(path.join(repoB, "dual-1.0.0.zip"), zipB);

    const writeIndex = (dir: string, zip: Uint8Array, minPilotVersion: string) => {
      const idx: MarketIndex = {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        packages: [
          {
            id: "acme.dual-source",
            name: "Dual Source",
            version: "1.0.0",
            minPilotVersion,
            description: "Dual source test",
            author: "Pilotlight",
            sha256: computeSha256(zip),
            downloadUrl: "dual-1.0.0.zip",
            permissions: [],
            updatedAt: new Date().toISOString(),
          },
        ],
      };
      fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(idx, null, 2));
    };
    writeIndex(repoA, zipA, "2.0.0");
    writeIndex(repoB, zipB, "0.4.0");

    const client = new MarketClient({
      currentPilotVersion: "0.4.1",
      sources: [
        { id: "src-a", name: "Source A", kind: "local", dirPath: repoA },
        { id: "src-b", name: "Source B", kind: "local", dirPath: repoB },
      ],
    });
    const installer = new ScriptInstaller({ runtimeDir, currentPilotVersion: "0.4.1" });

    const res = await client.install("acme.dual-source", { installer, version: "1.0.0" });
    expect(res.sourceId).toBe("src-b");
    expect(res.installed.manifest.minPilotVersion).toBe("0.4.0");
  });
});
