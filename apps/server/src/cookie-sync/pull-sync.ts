import { createHash } from "node:crypto";
import {
  COOKIE_SYNC_CAPTURE_RESULT_TTL_MS,
  type CookieSyncCaptureState,
  type CookieSyncLastStats,
} from "@pilot/contracts";
import type { ControlPlaneContext } from "../context.js";
import { assertSafeOutboundHttpUrl, assertSafeOutboundHttpUrlWithDns } from "../http-utils.js";
import {
  applyCookieSyncPayload,
  decryptCookieCloudPayload,
  extractPayloadStructure,
} from "./cookiecloud.js";

const MAX_PULL_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MiB cap
const PULL_TIMEOUT_MS = 15_000;
const MAX_PULL_REDIRECTS = 3;
const POLL_TICK_MS = 60_000;
const EXPIRY_PULL_COOLDOWN_MS = 120_000;

export interface PullSyncOutcome {
  ok: boolean;
  skippedUnchanged?: boolean;
  stats?: CookieSyncLastStats;
  message: string;
  errorCode?: "PULL_FAILED" | "DECRYPT_FAILED";
  capture?: CookieSyncCaptureState;
}

/**
 * 规范化远端 CookieCloud 服务器基地址，并执行 SSRF/元数据地址拦截（放行局域网自建服务）。
 */
export function normalizeRemoteCookieCloudUrl(rawUrl: string): string {
  const safe = assertSafeOutboundHttpUrl(rawUrl, "remoteUrl");
  return safe
    .replace(/\/+$/, "")
    .replace(/\/update$/i, "")
    .replace(/\/get\/[^/]+$/i, "")
    .replace(/\/+$/, "");
}

async function readResponseBounded(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Remote CookieCloud response exceeds ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Remote CookieCloud response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

async function fetchRemoteCookieCloudEncrypted(
  remoteUrl: string,
  uuid: string,
): Promise<{ encrypted: string; cryptoType?: string }> {
  const baseUrl = normalizeRemoteCookieCloudUrl(remoteUrl);
  let currentUrl = `${baseUrl}/get/${encodeURIComponent(uuid)}`;
  let res: Response | undefined;
  for (let hop = 0; hop <= MAX_PULL_REDIRECTS; hop++) {
    await assertSafeOutboundHttpUrlWithDns(currentUrl, "remoteUrl");
    res = await fetch(currentUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(PULL_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")?.trim();
      await res.body?.cancel().catch(() => {});
      if (!location || hop === MAX_PULL_REDIRECTS) {
        throw new Error(`Remote CookieCloud redirect limit exceeded (HTTP ${res.status})`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      assertSafeOutboundHttpUrl(nextUrl, "remoteUrl");
      currentUrl = nextUrl;
      continue;
    }
    break;
  }
  if (!res) {
    throw new Error("Remote CookieCloud request failed");
  }
  if (res.status === 404) {
    throw new Error("Remote CookieCloud returned HTTP 404 (UUID not found or not uploaded yet)");
  }
  if (!res.ok) {
    throw new Error(`Remote CookieCloud returned HTTP ${res.status}`);
  }
  const text = await readResponseBounded(res, MAX_PULL_RESPONSE_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Remote CookieCloud returned invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Remote CookieCloud response must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const encrypted = typeof obj.encrypted === "string" ? obj.encrypted.trim() : "";
  if (!encrypted) {
    throw new Error("Remote CookieCloud response missing encrypted field");
  }
  const cryptoType =
    typeof obj.crypto_type === "string" && obj.crypto_type.trim()
      ? obj.crypto_type.trim()
      : undefined;
  return { encrypted, cryptoType };
}

/**
 * CookieCloud Pull 模式拉取调度器：
 * - 支持定时轮询（按每源 `pollIntervalMin` 独立计时，密文 SHA-256 未变且目标变量健康时零开销跳过）
 * - 支持手动立即拉取与 1 秒无明文键名结构抓取
 * - 支持环境变量被脚本标为 `expired`/`invalid` 时按需触发立即拉取（每源 2 分钟冷却防抖）
 */
export class CookieSyncPullScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ctx?: ControlPlaneContext;
  private readonly inFlight = new Map<string, Promise<PullSyncOutcome>>();
  private readonly lastEncryptedHash = new Map<string, string>();
  private readonly lastAttemptAt = new Map<string, number>();
  private readonly expiryCooldownAt = new Map<string, number>();

  attachContext(ctx: ControlPlaneContext): void {
    this.ctx = ctx;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  clearSourceState(sourceId: string): void {
    this.lastEncryptedHash.delete(sourceId);
    this.lastAttemptAt.delete(sourceId);
    this.expiryCooldownAt.delete(sourceId);
  }

  private hasUnhealthyTargetEnv(ctx: ControlPlaneContext, sourceId: string): boolean {
    const source = ctx.cookieSyncRepo.getById(sourceId);
    if (!source) return false;
    for (const rule of source.rules) {
      if (!rule.enabled) continue;
      const existing = ctx.envRepo
        .list({ name: rule.envName })
        .find((item) => item.remark === rule.envRemark);
      if (existing && existing.status !== "active") {
        return true;
      }
    }
    return false;
  }

  async syncSource(
    sourceId: string,
    options?: { force?: boolean; captureStructure?: boolean; reason?: string },
  ): Promise<PullSyncOutcome> {
    const ctx = this.ctx;
    if (!ctx) {
      return { ok: false, errorCode: "PULL_FAILED", message: "Control plane context not attached" };
    }
    const existingPromise = this.inFlight.get(sourceId);
    if (existingPromise && !options?.captureStructure) {
      return existingPromise;
    }

    const work = this.executeSync(ctx, sourceId, options);
    if (!options?.captureStructure) {
      this.inFlight.set(sourceId, work);
      work.finally(() => {
        if (this.inFlight.get(sourceId) === work) {
          this.inFlight.delete(sourceId);
        }
      });
    }
    return work;
  }

  private async executeSync(
    ctx: ControlPlaneContext,
    sourceId: string,
    options?: { force?: boolean; captureStructure?: boolean; reason?: string },
  ): Promise<PullSyncOutcome> {
    const source = ctx.cookieSyncRepo.getById(sourceId);
    if (!source) {
      return { ok: false, errorCode: "PULL_FAILED", message: `Sync source not found: ${sourceId}` };
    }
    if (source.mode !== "pull" || !source.remoteUrl) {
      return {
        ok: false,
        errorCode: "PULL_FAILED",
        message: "Only pull-mode CookieCloud sources with remoteUrl can be pulled",
      };
    }

    const now = Date.now();
    this.lastAttemptAt.set(sourceId, now);

    let remotePayload: { encrypted: string; cryptoType?: string };
    try {
      remotePayload = await fetchRemoteCookieCloudEncrypted(source.remoteUrl, source.uuid);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!options?.captureStructure) {
        ctx.cookieSyncRepo.recordSyncResult(source.sourceId, {
          status: "error",
          message,
          stats: {
            updated: 0,
            unchanged: 0,
            skipped: 0,
            triggered: 0,
            domainCount: 0,
            errorCode: "PULL_FAILED",
          },
        });
      }
      return { ok: false, errorCode: "PULL_FAILED", message };
    }

    const cipherHash = createHash("sha256").update(remotePayload.encrypted).digest("hex");
    if (
      !options?.force &&
      !options?.captureStructure &&
      this.lastEncryptedHash.get(sourceId) === cipherHash &&
      !this.hasUnhealthyTargetEnv(ctx, sourceId)
    ) {
      return {
        ok: true,
        skippedUnchanged: true,
        message: "Remote ciphertext unchanged; skipped",
      };
    }

    let decrypted: ReturnType<typeof decryptCookieCloudPayload>;
    try {
      decrypted = decryptCookieCloudPayload(
        source.uuid,
        source.password,
        remotePayload.encrypted,
        remotePayload.cryptoType,
      );
    } catch {
      const message = "Decryption failed — verify UUID and end-to-end password";
      if (!options?.captureStructure) {
        ctx.cookieSyncRepo.recordSyncResult(source.sourceId, {
          status: "error",
          message,
          stats: {
            updated: 0,
            unchanged: 0,
            skipped: 0,
            triggered: 0,
            domainCount: 0,
            errorCode: "DECRYPT_FAILED",
          },
        });
      }
      return { ok: false, errorCode: "DECRYPT_FAILED", message };
    }

    if (options?.captureStructure) {
      const capturedAt = Date.now();
      const structure = extractPayloadStructure(decrypted, capturedAt);
      return {
        ok: true,
        message: `Captured ${structure.totalDomainCount} domain(s)`,
        capture: {
          status: "captured",
          capturedAt,
          expiresAt: capturedAt + COOKIE_SYNC_CAPTURE_RESULT_TTL_MS,
          domains: structure.domains,
          totalDomainCount: structure.totalDomainCount,
        },
      };
    }

    const result = await applyCookieSyncPayload(ctx, source, decrypted);
    this.lastEncryptedHash.set(sourceId, cipherHash);

    const parts = [
      `Updated ${result.updated}`,
      `unchanged ${result.unchanged}`,
      `skipped ${result.skipped}`,
    ];
    if (result.triggered > 0) {
      parts.push(`triggered ${result.triggered}`);
    }
    const baseSummary = `${parts.join(", ")} (${result.domainCount} domain(s) pulled)`;
    const summary =
      result.errors.length > 0 ? `${baseSummary}; ${result.errors.join("; ")}` : baseSummary;

    const stats: CookieSyncLastStats = {
      updated: result.updated,
      unchanged: result.unchanged,
      skipped: result.skipped,
      triggered: result.triggered,
      domainCount: result.domainCount,
    };

    ctx.cookieSyncRepo.recordSyncResult(source.sourceId, {
      status: result.errors.length > 0 ? "error" : "ok",
      message: summary,
      stats,
      incrementCount: true,
    });

    return {
      ok: result.errors.length === 0,
      stats,
      message: summary,
    };
  }

  /**
   * 环境变量被脚本标记为 `expired`/`invalid` 时，自动触发关联 Pull 同步源立即拉取一次（每源 2 分钟冷却）。
   */
  triggerForExpiredEnv(envId: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const env = ctx.envRepo.getById(envId);
    if (!env) return;

    const now = Date.now();
    for (const source of ctx.cookieSyncRepo.listEnabledPullSources()) {
      const matches = source.rules.some(
        (rule) => rule.enabled && rule.envName === env.name && rule.envRemark === env.remark,
      );
      if (!matches) continue;
      const lastCooldown = this.expiryCooldownAt.get(source.sourceId) ?? 0;
      if (now - lastCooldown < EXPIRY_PULL_COOLDOWN_MS) continue;
      this.expiryCooldownAt.set(source.sourceId, now);
      void this.syncSource(source.sourceId, { force: true, reason: "env_expired" }).catch(() => {});
    }
  }

  private async tick(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = Date.now();
    const sources = ctx.cookieSyncRepo.listEnabledPullSources();
    for (const source of sources) {
      if (!source.remoteUrl || source.pollIntervalMin <= 0) continue;
      const last = Math.max(this.lastAttemptAt.get(source.sourceId) ?? 0, source.lastSyncAt ?? 0);
      if (now - last < source.pollIntervalMin * 60_000) continue;
      try {
        await this.syncSource(source.sourceId, { force: false, reason: "scheduled" });
      } catch {
        // 单源异常不影响其余同步源轮询
      }
    }
  }
}
