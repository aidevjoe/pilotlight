import {
  buildRemoteCommand,
  CapabilityGateway,
  computeHostKeySha256,
  escapePosixSingleQuote,
  InMemoryEnvHandle,
  normalizeHostKeyFingerprint,
  resolveAndAssertSshHost,
  type SshExecGatewayInput,
  type SshHandle,
} from "@pilot/script-runner";
import { describe, expect, it, vi } from "vitest";

describe("@pilot/script-runner SSH helpers", () => {
  it("safely escapes POSIX single quotes including spaces and embedded single quotes", () => {
    expect(escapePosixSingleQuote("/srv/my app/it's here")).toBe("'/srv/my app/it'\\''s here'");
    expect(escapePosixSingleQuote("$(rm -rf /)")).toBe("'$(rm -rf /)'");
  });

  it("builds remote command with safely escaped cwd and env, and rejects unsafe inputs", () => {
    const cmd = buildRemoteCommand("ls -la && uptime", {
      cwd: "/srv/my app/it's dir",
      env: { APP_ENV: "prod", TAG: "v1.2.3 'quoted'" },
    });
    expect(cmd).toBe(
      "export APP_ENV='prod' && export TAG='v1.2.3 '\\''quoted'\\''' && cd '/srv/my app/it'\\''s dir' && ls -la && uptime",
    );

    expect(() => buildRemoteCommand("   ")).toThrow(/non-empty/);
    expect(() => buildRemoteCommand("echo hi\0bad")).toThrow(/null bytes/);
    expect(() => buildRemoteCommand("ls", { cwd: "/srv/app\nrm -rf /" })).toThrow(/newline/);
    expect(() => buildRemoteCommand("ls", { cwd: "/srv/app\0" })).toThrow(/null bytes/);
    expect(() => buildRemoteCommand("ls", { env: { "BAD-KEY": "1" } })).toThrow(
      /Invalid SSH env variable name/,
    );
    expect(() => buildRemoteCommand("ls", { env: { OK_KEY: "val\0bad" } })).toThrow(/null bytes/);
  });

  it("computes and normalizes SHA-256 host key fingerprints", () => {
    const fp = computeHostKeySha256(Buffer.from("mock-ssh-host-key"));
    expect(fp.startsWith("SHA256:")).toBe(true);
    expect(fp.endsWith("=")).toBe(false);
    expect(normalizeHostKeyFingerprint(`  ${fp}==  `)).toBe(fp);
  });

  it("allows LAN and public IPs but blocks link-local and cloud metadata addresses", async () => {
    expect(await resolveAndAssertSshHost("192.168.1.100")).toBe("192.168.1.100");
    expect(await resolveAndAssertSshHost("203.0.113.10")).toBe("203.0.113.10");

    await expect(resolveAndAssertSshHost("169.254.169.254")).rejects.toThrow(
      /link-local or metadata/,
    );
    await expect(resolveAndAssertSshHost("fe80::1")).rejects.toThrow(/link-local or metadata/);
  });
});

describe("@pilot/script-runner CapabilityGateway ctx.ssh", () => {
  it("blocks ssh.exec when ssh.exec permission is not declared", async () => {
    const exec = vi.fn();
    const ssh: SshHandle = { exec };
    const gateway = new CapabilityGateway({
      manifest: { id: "acme.no-ssh", permissions: ["http.outbound"] },
      scriptId: "acme.no-ssh",
      ssh,
    });

    const res = await gateway.handleRequest({
      id: "1",
      method: "ssh.exec",
      params: { target: "prod-server", command: "uptime" },
    });
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("PERMISSION_DENIED");
    expect(exec).not.toHaveBeenCalled();
  });

  it("forwards scriptId to SshHandle and redacts SSH and env secrets from output and errors", async () => {
    const seenInputs: SshExecGatewayInput[] = [];
    const ssh: SshHandle = {
      exec: vi.fn(async (input: SshExecGatewayInput) => {
        seenInputs.push(input);
        input.registerSecret("super-ssh-password-999");
        if (input.command.includes("fail")) {
          throw new Error("auth failed with super-ssh-password-999 and env-cookie-secret-777");
        }
        return {
          exitCode: 0,
          stdout: "executed with super-ssh-password-999 and env-cookie-secret-777",
          stderr: "warn: super-ssh-password-999",
          truncated: false,
          durationMs: 42,
        };
      }),
    };

    const envHandle = new InMemoryEnvHandle([
      { id: "e1", name: "DEPLOY_TOKEN", value: "env-cookie-secret-777" },
    ]);
    const gateway = new CapabilityGateway({
      manifest: {
        id: "acme.deploy",
        permissions: ["ssh.exec", "env.read"],
        envAllowlist: ["DEPLOY_TOKEN"],
      },
      scriptId: "acme.deploy",
      env: envHandle,
      ssh,
    });

    // Load env secret so gateway tracks it for redaction
    const envRes = await gateway.handleRequest({
      id: "env",
      method: "env.get",
      params: { name: "DEPLOY_TOKEN" },
    });
    expect(envRes.ok).toBe(true);

    // Successful execution redacts both SSH credential and env secret from stdout/stderr
    const okRes = await gateway.handleRequest({
      id: "exec-ok",
      method: "ssh.exec",
      params: {
        target: "prod-server",
        command: "uptime",
        options: { cwd: "/srv/app", timeoutMs: 10_000 },
      },
    });
    expect(okRes.ok).toBe(true);
    expect(seenInputs[0]?.scriptId).toBe("acme.deploy");
    expect(seenInputs[0]?.target).toBe("prod-server");
    expect(seenInputs[0]?.options?.cwd).toBe("/srv/app");

    const result = okRes.result as { stdout: string; stderr: string; exitCode: number };
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("super-ssh-password-999");
    expect(result.stdout).not.toContain("env-cookie-secret-777");
    expect(result.stderr).not.toContain("super-ssh-password-999");

    // Failed execution also redacts secrets from error message
    const errRes = await gateway.handleRequest({
      id: "exec-fail",
      method: "ssh.exec",
      params: { target: "prod-server", command: "fail-cmd" },
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error?.message).not.toContain("super-ssh-password-999");
    expect(errRes.error?.message).not.toContain("env-cookie-secret-777");
  });
});
