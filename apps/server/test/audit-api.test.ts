import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AuditLogEntry } from "@pilot/contracts";
import { CompositePlatformAdapter, resolveDefaultAssetsDir } from "@pilot/device-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { type ControlPlaneInstance, startControlPlane } from "../src/index.js";

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const pair = setCookie.split(";")[0]?.trim() ?? "";
  return pair;
}

describe("@pilot/server audit log API & instrumentation", () => {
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-audit-api-"));
    inst = await startControlPlane({
      dbPath: ":memory:",
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir: resolveDefaultAssetsDir(),
      runtimeDir: tmpDir,
      host: "127.0.0.1",
      port: 0,
      enableBackgroundSchedulers: false,
    });
    const baseUrl = `http://${inst.address.host}:${inst.address.port}`;
    return { baseUrl, inst };
  }

  it("audits auth lifecycle, Bearer token / MCP / Webhook actors, never leaks secrets, ignores GET polling, and enforces append-only", async () => {
    const { baseUrl } = await bootServer();

    const INITIAL_PASS = "InitialPass#2026";
    const UPDATED_PASS = "UpdatedPass#2026";
    const ENV_SECRET = "pt_key=ULTRA_SECRET_COOKIE_VALUE_9999;";

    // 1. Setup admin account
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "rootadmin", password: INITIAL_PASS }),
    });
    expect(setupRes.status).toBe(200);
    const adminCookie = extractSessionCookie(setupRes);
    expect(adminCookie).toContain("pilot_session=");

    // 2. Failed login & valid login
    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "rootadmin", password: "WrongPassword#1" }),
    });
    expect(badLoginRes.status).toBe(401);

    const okLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "rootadmin", password: INITIAL_PASS }),
    });
    expect(okLoginRes.status).toBe(200);
    const sessionCookie = extractSessionCookie(okLoginRes);

    // 3. Failed password change & successful password change
    const badPwRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({ currentPassword: "WrongCurrent#1", newPassword: UPDATED_PASS }),
    });
    expect(badPwRes.status).toBe(400);

    const okPwRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({ currentPassword: INITIAL_PASS, newPassword: UPDATED_PASS }),
    });
    expect(okPwRes.status).toBe(200);
    const newSessionCookie = extractSessionCookie(okPwRes);

    // 4. Create API Bearer token (as admin)
    const tokCreateRes = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: newSessionCookie },
      body: JSON.stringify({ name: "ci-bot" }),
    });
    expect(tokCreateRes.status).toBe(200);
    const tokData = (await tokCreateRes.json()) as {
      token: string;
      record: { tokenId: string; name: string };
    };
    const rawBearerToken = tokData.token;
    expect(rawBearerToken.length).toBeGreaterThan(16);

    const tokenHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${rawBearerToken}`,
    };

    // 5. Env CRUD & reveal via API Bearer Token
    const envCreateRes = await fetch(`${baseUrl}/api/env`, {
      method: "POST",
      headers: tokenHeaders,
      body: JSON.stringify({
        name: "SHOP_COOKIE",
        value: ENV_SECRET,
        remark: "Main Account",
      }),
    });
    expect(envCreateRes.status).toBe(201);
    const { item: envItem } = (await envCreateRes.json()) as { item: { id: string } };

    const envRevealRes = await fetch(`${baseUrl}/api/env/${envItem.id}/reveal`, {
      headers: { Authorization: `Bearer ${rawBearerToken}` },
    });
    expect(envRevealRes.status).toBe(200);

    const envPatchRes = await fetch(`${baseUrl}/api/env/${envItem.id}`, {
      method: "PATCH",
      headers: tokenHeaders,
      body: JSON.stringify({ value: `${ENV_SECRET}_v2`, remark: "Updated Account" }),
    });
    expect(envPatchRes.status).toBe(200);

    const envDelRes = await fetch(`${baseUrl}/api/env/${envItem.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${rawBearerToken}` },
    });
    expect(envDelRes.status).toBe(200);

    // 6. MCP write tool via Streamable HTTP with Bearer token (should attribute actorType = "mcp")
    const mcpSaveRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: tokenHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "pilot_save_schedule",
          arguments: {
            id: "sched-mcp-audit",
            label: "MCP Audit Schedule",
            enabled: true,
            targetKind: "headless",
            times: ["09:00"],
            steps: ["script:acme.noop"],
          },
        },
      }),
    });
    expect(mcpSaveRes.status).toBe(200);
    const mcpSaveBody = (await mcpSaveRes.json()) as {
      result?: { isError?: boolean };
    };
    expect(mcpSaveBody.result?.isError).toBeFalsy();

    // 7. Webhook create, rotate, disabled trigger (denied), delete
    const whCreateRes = await fetch(`${baseUrl}/api/webhooks`, {
      method: "POST",
      headers: tokenHeaders,
      body: JSON.stringify({
        name: "=CMD('calc')",
        actionKind: "schedule",
        targetKind: "headless",
        scheduleId: "sched-mcp-audit",
        enabled: false,
      }),
    });
    expect(whCreateRes.status).toBe(200);
    const { item: wh } = (await whCreateRes.json()) as {
      item: { webhookId: string; secret: string };
    };

    const whRotateRes = await fetch(`${baseUrl}/api/webhooks/${wh.webhookId}/rotate`, {
      method: "POST",
      headers: tokenHeaders,
    });
    expect(whRotateRes.status).toBe(200);
    const { item: rotatedWh } = (await whRotateRes.json()) as {
      item: { webhookId: string; secret: string };
    };

    const whDeniedTriggerRes = await fetch(`${baseUrl}/api/webhooks/trigger/${rotatedWh.secret}`, {
      method: "POST",
    });
    expect(whDeniedTriggerRes.status).toBe(403);

    // 8. Check noise control: routine GET polling must NOT add audit rows
    const beforePollRes = await fetch(`${baseUrl}/api/audit?limit=200`, {
      headers: { Cookie: newSessionCookie },
    });
    expect(beforePollRes.status).toBe(200);
    const beforePoll = (await beforePollRes.json()) as {
      items: AuditLogEntry[];
      total: number;
      stats: { total: number; last24h: number; failures24h: number };
    };
    const countBeforePoll = beforePoll.total;

    await fetch(`${baseUrl}/api/status`, { headers: { Cookie: newSessionCookie } });
    await fetch(`${baseUrl}/api/env`, { headers: { Cookie: newSessionCookie } });
    await fetch(`${baseUrl}/api/runs`, { headers: { Cookie: newSessionCookie } });
    await fetch(`${baseUrl}/api/schedules`, { headers: { Cookie: newSessionCookie } });
    await fetch(`${baseUrl}/api/audit`, { headers: { Cookie: newSessionCookie } });

    const afterPollRes = await fetch(`${baseUrl}/api/audit?limit=200`, {
      headers: { Cookie: newSessionCookie },
    });
    const afterPoll = (await afterPollRes.json()) as {
      items: AuditLogEntry[];
      total: number;
      stats: { total: number; last24h: number; failures24h: number };
    };
    expect(afterPoll.total).toBe(countBeforePoll);

    // 9. Verify expected audit records & actor attribution
    const items = afterPoll.items;
    expect(items.some((e) => e.action === "auth.setup" && e.outcome === "success")).toBe(true);
    expect(
      items.some(
        (e) => e.action === "auth.login" && e.outcome === "failure" && e.actorType === "anonymous",
      ),
    ).toBe(true);
    expect(items.some((e) => e.action === "auth.login" && e.outcome === "success")).toBe(true);
    expect(items.some((e) => e.action === "auth.password.change" && e.outcome === "failure")).toBe(
      true,
    );
    expect(items.some((e) => e.action === "auth.password.change" && e.outcome === "success")).toBe(
      true,
    );
    expect(
      items.some(
        (e) =>
          e.action === "auth.token.create" &&
          e.actorType === "admin" &&
          e.resourceId === tokData.record.tokenId,
      ),
    ).toBe(true);

    const envRevealEntry = items.find((e) => e.action === "env.reveal");
    expect(envRevealEntry).toBeDefined();
    expect(envRevealEntry?.actorType).toBe("token");
    expect(envRevealEntry?.actorLabel).toBe("ci-bot");

    const mcpEntry = items.find((e) => e.action === "schedule.save" && e.actorType === "mcp");
    expect(mcpEntry).toBeDefined();
    expect(mcpEntry?.actorLabel).toBe("MCP · ci-bot");
    expect(mcpEntry?.detail?.tool).toBe("pilot_save_schedule");
    expect(mcpEntry?.detail?.authVia).toBe("token");

    const whDeniedEntry = items.find(
      (e) => e.action === "webhook.trigger" && e.outcome === "denied",
    );
    expect(whDeniedEntry).toBeDefined();
    expect(whDeniedEntry?.actorType).toBe("webhook");

    // 9b. Multi-outcome query (failure,denied) matches stats.failures24h
    const anomalyRes = await fetch(`${baseUrl}/api/audit?outcome=failure,denied&limit=200`, {
      headers: { Cookie: newSessionCookie },
    });
    expect(anomalyRes.status).toBe(200);
    const anomalyBody = (await anomalyRes.json()) as {
      items: AuditLogEntry[];
      total: number;
      stats: { failures24h: number };
    };
    expect(anomalyBody.total).toBe(anomalyBody.stats.failures24h);
    expect(anomalyBody.items.some((e) => e.outcome === "failure")).toBe(true);
    expect(anomalyBody.items.some((e) => e.outcome === "denied")).toBe(true);
    expect(anomalyBody.items.every((e) => e.outcome !== "success")).toBe(true);

    // 10. Zero secret leakage guarantee across the ENTIRE audit log
    const serializedAll = JSON.stringify(items);
    expect(serializedAll).not.toContain(INITIAL_PASS);
    expect(serializedAll).not.toContain(UPDATED_PASS);
    expect(serializedAll).not.toContain("WrongPassword#1");
    expect(serializedAll).not.toContain("WrongCurrent#1");
    expect(serializedAll).not.toContain(rawBearerToken);
    expect(serializedAll).not.toContain(ENV_SECRET);
    expect(serializedAll).not.toContain(wh.secret);
    expect(serializedAll).not.toContain(rotatedWh.secret);

    // 11. Append-only enforcement: DELETE / PUT must not exist
    const delAuditRes = await fetch(`${baseUrl}/api/audit`, {
      method: "DELETE",
      headers: { Cookie: newSessionCookie },
    });
    expect(delAuditRes.status).toBe(404);

    // 12. CSV export with UTF-8 BOM, formula-injection escaping, and self-audit
    const csvRes = await fetch(`${baseUrl}/api/audit/export?format=csv`, {
      headers: { Cookie: newSessionCookie },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    expect(csvRes.headers.get("cache-control")).toContain("no-store");
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(csvBytes);
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    // The webhook named "=CMD('calc')" must be neutralized with leading "'"
    expect(csvText).toContain("'=CMD('calc')");

    // JSON export & verify audit.export itself was audited
    const jsonExportRes = await fetch(`${baseUrl}/api/audit/export?format=json&category=auth`, {
      headers: { Cookie: newSessionCookie },
    });
    expect(jsonExportRes.status).toBe(200);
    const jsonExportBody = (await jsonExportRes.json()) as {
      items: AuditLogEntry[];
      count: number;
    };
    expect(jsonExportBody.count).toBeGreaterThan(0);
    expect(jsonExportBody.items.every((e) => e.category === "auth")).toBe(true);

    const exportAuditCheck = await fetch(`${baseUrl}/api/audit?action=audit.export`, {
      headers: { Cookie: newSessionCookie },
    });
    const exportAuditBody = (await exportAuditCheck.json()) as { total: number };
    expect(exportAuditBody.total).toBe(2);

    // 13. Token delete + Logout
    const tokDelRes = await fetch(`${baseUrl}/api/auth/tokens/${tokData.record.tokenId}`, {
      method: "DELETE",
      headers: { Cookie: newSessionCookie },
    });
    expect(tokDelRes.status).toBe(200);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: newSessionCookie },
    });
    expect(logoutRes.status).toBe(200);
  });

  it("sets security headers on CSV/ZIP exports and masks proxy credentials across GET/PUT /api/config", async () => {
    const { baseUrl, inst: serverInst } = await bootServer();
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "rootadmin", password: "SetupPass#2026" }),
    });
    expect(setupRes.status).toBe(200);
    const cookie = extractSessionCookie(setupRes);

    // 1. Audit CSV export includes nosniff + no-store
    const csvRes = await fetch(`${baseUrl}/api/audit/export?format=csv`, {
      headers: { Cookie: cookie },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(csvRes.headers.get("cache-control")).toContain("no-store");

    // 2. Config backup ZIP export includes nosniff + no-store
    const zipRes = await fetch(`${baseUrl}/api/system/config-backup?includeScripts=1`, {
      headers: { Cookie: cookie },
    });
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get("content-type")).toContain("application/zip");
    expect(zipRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(zipRes.headers.get("cache-control")).toContain("no-store");

    // 3. scriptGateway.httpProxy password is masked in config view and preserved on masked PUT round-trip
    const proxyUrl = new URL("http://proxy.example.com:8080");
    proxyUrl.username = "demo";
    proxyUrl.password = "demo-pass-123";
    const fullProxy = proxyUrl.toString().replace(/\/$/, "");

    const putRes = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ scriptGateway: { httpProxy: fullProxy } }),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as {
      scriptGateway: { httpProxy: string };
    };
    const returnedMasked = putBody.scriptGateway.httpProxy;
    expect(returnedMasked).not.toContain("demo-pass-123");
    const parsedMasked = new URL(returnedMasked);
    expect(parsedMasked.username).toBe("demo");
    expect(decodeURIComponent(parsedMasked.password)).toBe("***");
    expect(parsedMasked.host).toBe("proxy.example.com:8080");

    const getRes = await fetch(`${baseUrl}/api/config`, {
      headers: { Cookie: cookie },
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      scriptGateway: { httpProxy: string };
    };
    expect(getBody.scriptGateway.httpProxy).toBe(returnedMasked);

    const roundTripRes = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        scriptGateway: {
          httpProxy: returnedMasked,
          allowProxyFakeIp: true,
        },
      }),
    });
    expect(roundTripRes.status).toBe(200);
    expect(serverInst.context.configRepo.getConfig().scriptGateway.httpProxy).toBe(fullProxy);
    expect(serverInst.context.configRepo.getConfig().scriptGateway.allowProxyFakeIp).toBe(true);
  });
});
