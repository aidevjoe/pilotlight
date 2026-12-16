import { describe, expect, it } from "vitest";
import { SqliteDatabase, SshProfileRepository } from "../src/index.js";

describe("@pilot/storage SshProfileRepository", () => {
  it("supports CRUD, lookup by name, test status updates, and allowlist cleanup", () => {
    const db = new SqliteDatabase(":memory:");
    try {
      const repo = new SshProfileRepository(db);

      const created = repo.upsert({
        profileId: "ssh-prod",
        name: "prod-server",
        host: "192.168.1.100",
        port: 22,
        username: "deploy",
        authType: "privateKey",
        secret: "-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----",
        passphrase: "key-passphrase",
        defaultTimeoutMs: 30_000,
        accessMode: "allowlist",
        allowedScripts: ["acme.deploy-app", "acme.health-check", "acme.deploy-app"],
        remark: "Production Docker host",
        enabled: true,
      });

      expect(created.profileId).toBe("ssh-prod");
      expect(created.name).toBe("prod-server");
      expect(created.allowedScripts).toEqual(["acme.deploy-app", "acme.health-check"]);
      expect(repo.getById("ssh-prod")?.host).toBe("192.168.1.100");
      expect(repo.getByName("prod-server")?.profileId).toBe("ssh-prod");
      expect(repo.list()).toHaveLength(1);

      // Unique name constraint rejects another profile with the same name
      expect(() =>
        repo.upsert({
          profileId: "ssh-dup",
          name: "prod-server",
          host: "192.168.1.101",
          port: 22,
          username: "root",
          authType: "password",
          secret: "pw",
          defaultTimeoutMs: 30_000,
          accessMode: "all",
          allowedScripts: [],
          enabled: true,
        }),
      ).toThrow();

      // TOFU auto-pin only writes when hostKeyFingerprint is empty
      expect(repo.pinHostKeyFingerprintIfEmpty("ssh-prod", "SHA256:tofu-first-pin")).toBe(true);
      expect(repo.getById("ssh-prod")?.hostKeyFingerprint).toBe("SHA256:tofu-first-pin");
      expect(repo.pinHostKeyFingerprintIfEmpty("ssh-prod", "SHA256:tofu-second-attempt")).toBe(
        false,
      );
      expect(repo.getById("ssh-prod")?.hostKeyFingerprint).toBe("SHA256:tofu-first-pin");

      // Update test status and pin host key fingerprint
      repo.updateTestStatus("ssh-prod", {
        ok: true,
        hostKeyFingerprint: "SHA256:abcdef1234567890",
      });
      const tested = repo.getById("ssh-prod");
      expect(tested?.lastTestOk).toBe(true);
      expect(tested?.lastTestAt).toBeTypeOf("number");
      expect(tested?.hostKeyFingerprint).toBe("SHA256:abcdef1234567890");

      // Record failed test without wiping pinned fingerprint
      repo.updateTestStatus("ssh-prod", {
        ok: false,
        error: "Connection refused",
      });
      const failed = repo.getById("ssh-prod");
      expect(failed?.lastTestOk).toBe(false);
      expect(failed?.lastTestError).toBe("Connection refused");
      expect(failed?.hostKeyFingerprint).toBe("SHA256:abcdef1234567890");

      // Remove deleted script from allowlists
      const changed = repo.removeScriptFromAllowlists("acme.deploy-app");
      expect(changed).toBe(1);
      expect(repo.getById("ssh-prod")?.allowedScripts).toEqual(["acme.health-check"]);
      expect(repo.removeScriptFromAllowlists("acme.nonexistent")).toBe(0);

      // Delete profile
      expect(repo.delete("ssh-prod")).toBe(true);
      expect(repo.delete("ssh-prod")).toBe(false);
      expect(repo.getById("ssh-prod")).toBeUndefined();
      expect(repo.getByName("prod-server")).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
