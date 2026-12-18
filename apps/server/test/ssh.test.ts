import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupScriptReferences } from "../src/cleanup-references.js";
import { exportConfigBackup, importConfigBackup } from "../src/config-backup.js";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";
import { ServerSshHandle } from "../src/scripts/ssh-handle.js";

describe("@pilot/server /api/ssh/profiles & ServerSshHandle", () => {
  let inst: ControlPlaneInstance | null = null;
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (inst) {
      await inst.close();
      inst = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  async function bootServer() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-ssh-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    const baseUrl = ["http:", "", `${inst.address.host}:${inst.address.port}`].join("/");
    return { baseUrl, inst };
  }

  it("supports SSH profile CRUD, masked views, reveal, draft test validation, and audit logs", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const initRes = await fetch(`${baseUrl}/api/ssh/profiles`);
    expect(initRes.status).toBe(200);
    expect(((await initRes.json()) as { items: unknown[] }).items).toHaveLength(0);

    // Create SSH profile
    const createRes = await fetch(`${baseUrl}/api/ssh/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ops-host",
        host: "192.168.1.100",
        port: 2222,
        username: "ops",
        authType: "privateKey",
        secret: "-----BEGIN OPENSSH PRIVATE KEY-----\nmock-key\n-----END OPENSSH PRIVATE KEY-----",
        passphrase: "my-key-passphrase",
        accessMode: "allowlist",
        allowedScripts: ["acme.deploy-service"],
        remark: "Staging ops host",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: {
        profileId: string;
        name: string;
        hasSecret: boolean;
        hasPassphrase: boolean;
        secretMasked?: string;
        passphraseMasked?: string;
        secret?: string;
        passphrase?: string;
      };
    };
    expect(created.item.name).toBe("ops-host");
    expect(created.item.hasSecret).toBe(true);
    expect(created.item.hasPassphrase).toBe(true);
    expect(created.item.secretMasked).toContain("-----BEGIN OPENSSH PRIVATE KEY-----");
    expect(created.item.secretMasked).not.toContain("mock-key");
    expect(created.item.passphraseMasked).toContain("••••••");
    expect(created.item.secret).toBeUndefined();
    expect(created.item.passphrase).toBeUndefined();

    // Reveal plaintext credentials writes audit log
    const revealRes = await fetch(`${baseUrl}/api/ssh/profiles/${created.item.profileId}/reveal`);
    expect(revealRes.status).toBe(200);
    const revealed = (await revealRes.json()) as {
      profileId: string;
      secret: string;
      passphrase: string;
    };
    expect(revealed.secret).toContain("mock-key");
    expect(revealed.passphrase).toBe("my-key-passphrase");

    // Draft test route validates missing secret (400) and supports profileId fallback without mutating DB
    const badDraftRes = await fetch(`${baseUrl}/api/ssh/profiles/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        host: "192.168.1.100",
        port: 22,
        username: "ops",
        authType: "password",
      }),
    });
    expect(badDraftRes.status).toBe(400);

    const draftTestRes = await fetch(`${baseUrl}/api/ssh/profiles/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profileId: created.item.profileId,
        host: "169.254.169.254",
        port: 22,
        username: "ops",
        authType: "privateKey",
      }),
    });
    expect(draftTestRes.status).toBe(200);
    const draftBody = (await draftTestRes.json()) as { result: { ok: boolean; error?: string } };
    expect(draftBody.result.ok).toBe(false);
    expect(draftBody.result.error).toMatch(/link-local|metadata/i);
    // Stored profile was not mutated by draft test
    expect(srv.context.sshProfileRepo.getById(created.item.profileId)?.lastTestAt).toBeUndefined();

    // Duplicate name returns 409
    const dupRes = await fetch(`${baseUrl}/api/ssh/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ops-host",
        host: "192.168.1.101",
        username: "root",
        authType: "password",
        secret: "other-secret",
      }),
    });
    expect(dupRes.status).toBe(409);

    // PUT without secret preserves existing secret; clearPassphrase clears passphrase
    const updateRes = await fetch(`${baseUrl}/api/ssh/profiles/${created.item.profileId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        port: 22,
        clearPassphrase: true,
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      item: { port: number; hasSecret: boolean; hasPassphrase: boolean };
    };
    expect(updated.item.port).toBe(22);
    expect(updated.item.hasSecret).toBe(true);
    expect(updated.item.hasPassphrase).toBe(false);
    expect(srv.context.sshProfileRepo.getById(created.item.profileId)?.secret).toContain(
      "mock-key",
    );

    // Delete profile
    const delRes = await fetch(`${baseUrl}/api/ssh/profiles/${created.item.profileId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(srv.context.sshProfileRepo.list()).toHaveLength(0);

    const auditRes = await fetch(`${baseUrl}/api/audit?category=ssh&limit=20`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { items: Array<{ action: string }> };
    const actions = auditBody.items.map((a) => a.action);
    expect(actions).toContain("ssh.profile_save");
    expect(actions).toContain("ssh.profile_reveal");
    expect(actions).toContain("ssh.profile_delete");
  });

  it("enforces target name lookup, allowlist, dryRun shape, and redacted full command audit in ServerSshHandle", async () => {
    const { baseUrl, inst: srv } = await bootServer();

    const profile = srv.context.sshProfileRepo.upsert({
      profileId: "ssh-allow-1",
      name: "prod-server",
      host: "192.168.1.100",
      port: 22,
      username: "deploy",
      authType: "password",
      secret: "ssh-secret-token-888",
      defaultTimeoutMs: 30_000,
      accessMode: "allowlist",
      allowedScripts: ["acme.deploy-service"],
      enabled: true,
    });

    const handle = new ServerSshHandle({
      sshProfileRepo: srv.context.sshProfileRepo,
      auditRepo: srv.context.auditRepo,
      runMode: "dryRun",
      runId: "run-ssh-test-1",
    });

    const makeHelpers = () => {
      const secrets = new Set<string>();
      return {
        registerSecret: (s: string | undefined) => {
          if (s) secrets.add(s);
        },
        redactText: (text: string) => {
          let out = text;
          for (const s of secrets) {
            out = out.split(s).join("***");
          }
          return out;
        },
      };
    };

    // Must match profile name, never profileId or raw host
    await expect(
      handle.exec({
        target: profile.profileId,
        command: "uptime",
        scriptId: "acme.deploy-service",
        ...makeHelpers(),
      }),
    ).rejects.toMatchObject({ code: "SSH_PROFILE_NOT_FOUND" });

    await expect(
      handle.exec({
        target: "192.168.1.100",
        command: "uptime",
        scriptId: "acme.deploy-service",
        ...makeHelpers(),
      }),
    ).rejects.toMatchObject({ code: "SSH_PROFILE_NOT_FOUND" });

    // Unlisted script and anonymous snippet are denied by allowlist
    await expect(
      handle.exec({
        target: "prod-server",
        command: "uptime",
        scriptId: "acme.other-script",
        ...makeHelpers(),
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await expect(
      handle.exec({
        target: "prod-server",
        command: "uptime",
        scriptId: undefined,
        ...makeHelpers(),
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Allowed script succeeds in dryRun with full SshExecResult shape and redacted full command audit
    const dryRes = await handle.exec({
      target: "prod-server",
      command: "echo ssh-secret-token-888 && uname -a && uptime",
      options: { cwd: "/srv/demo-app" },
      scriptId: "acme.deploy-service",
      ...makeHelpers(),
    });
    expect(dryRes).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 0,
      truncated: false,
      dryRun: true,
    });

    const auditRes = await fetch(`${baseUrl}/api/audit?category=ssh&limit=10`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      items: Array<{ action: string; outcome: string; detail?: Record<string, unknown> }>;
    };
    const dryAudit = auditBody.items.find(
      (e) => e.action === "ssh.exec" && e.outcome === "success",
    );
    expect(dryAudit).toBeDefined();
    expect(dryAudit?.detail?.command).toContain("uname -a && uptime");
    expect(dryAudit?.detail?.command).not.toContain("ssh-secret-token-888");
    expect(dryAudit?.detail?.dryRun).toBe(true);

    // Disabled profile is blocked
    srv.context.sshProfileRepo.upsert({ ...profile, enabled: false });
    await expect(
      handle.exec({
        target: "prod-server",
        command: "uptime",
        scriptId: "acme.deploy-service",
        ...makeHelpers(),
      }),
    ).rejects.toMatchObject({ code: "SSH_PROFILE_DISABLED" });
  });

  it("cleans up deleted script references from SSH allowlists and round-trips SSH profiles in config backup", async () => {
    const { inst: srv } = await bootServer();

    srv.context.sshProfileRepo.upsert({
      profileId: "ssh-backup-1",
      name: "backup-host",
      host: "192.168.1.200",
      port: 22,
      username: "ops",
      authType: "privateKey",
      secret: "-----BEGIN OPENSSH PRIVATE KEY-----\nbackup-key\n-----END OPENSSH PRIVATE KEY-----",
      passphrase: "backup-passphrase",
      hostKeyFingerprint: "SHA256:testfingerprint123",
      defaultTimeoutMs: 45_000,
      accessMode: "allowlist",
      allowedScripts: ["acme.script-a", "acme.script-b"],
      remark: "Ops host",
      enabled: true,
    });

    // Cleanup references when script-a is deleted
    const cleaned = cleanupScriptReferences(srv.context, "acme.script-a");
    expect(cleaned.updatedSshProfiles).toBe(1);
    expect(srv.context.sshProfileRepo.getById("ssh-backup-1")?.allowedScripts).toEqual([
      "acme.script-b",
    ]);

    // Export & re-import config backup
    const bundle = await exportConfigBackup(srv.context);
    expect(bundle.data.sshProfiles).toHaveLength(1);
    expect(bundle.data.sshProfiles?.[0]?.secret).toContain("backup-key");

    srv.context.sshProfileRepo.delete("ssh-backup-1");
    expect(srv.context.sshProfileRepo.list()).toHaveLength(0);

    const importRes = await importConfigBackup(srv.context, bundle, { strategy: "merge" });
    expect(importRes.counts.sshProfiles).toEqual({ created: 1, updated: 0, skipped: 0 });

    const restored = srv.context.sshProfileRepo.getById("ssh-backup-1");
    expect(restored?.name).toBe("backup-host");
    expect(restored?.hostKeyFingerprint).toBe("SHA256:testfingerprint123");
    expect(restored?.passphrase).toBe("backup-passphrase");
    expect(restored?.allowedScripts).toEqual(["acme.script-b"]);
  });
});
