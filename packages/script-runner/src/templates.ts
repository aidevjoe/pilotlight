import type { ScriptManifest } from "@pilot/script-sdk";
import { createZipBuffer } from "./zip.js";

export interface ScriptTemplate {
  id: string;
  manifest: ScriptManifest;
  files: Record<string, string>;
}

const HELLO_DEVICE_MANIFEST: ScriptManifest = {
  id: "hello-device",
  name: "Device & Screen Health Check",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read"],
  platforms: ["android", "ios"],
  triggerMode: "standard",
  author: "Pilotlight",
  description:
    "No specific app or OCR service required. Reads device resolution, foreground app, and UI tree text/coordinates — ideal for first-time setup and diagnostics.",
  timeoutMs: 15_000,
};

const HELLO_DEVICE_ENTRY = `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const [info, currentApp, snapshot] = await Promise.all([
      ctx.device.info(),
      ctx.device.currentApp(),
      ctx.screen.read({ source: "auto" }),
    ]);

    const sampleNodes = snapshot.nodes
      .filter((n) => n.text.trim().length > 0)
      .slice(0, 10)
      .map((n) => ({ text: n.text.trim(), center: n.center, source: n.source }));

    ctx.log.decide(
      \`Health check completed for \${info.name ?? info.deviceId} (\${info.platform})\`,
      \`Foreground: \${currentApp || "unknown"}, detected \${snapshot.nodes.length} nodes\`,
      {
        size: { width: info.width, height: info.height },
        currentApp,
        source: snapshot.source,
        sampleNodes,
      },
    );

    if (sampleNodes.length === 0) {
      ctx.log.warn("No readable text nodes detected on screen (may be locked, image-only, or loading)");
    }

    return {
      status: "done",
      summary: \`\${info.platform} · \${currentApp || "current screen"} · \${snapshot.nodes.length} nodes\`,
      data: { info, currentApp, nodeCount: snapshot.nodes.length, sampleNodes },
    };
  },
});
`;

const OCR_FIND_AND_TAP_MANIFEST: ScriptManifest = {
  id: "ocr-find-and-tap",
  name: "Popup Dismissal & OCR Tap",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "device.input"],
  platforms: ["android", "ios"],
  triggerMode: "standard",
  defaultInQueue: true,
  params: {
    type: "object",
    properties: {
      packageName: {
        type: "string",
        title: "Target App Package (leave empty to run on current screen)",
        placeholder: "e.g. com.example.app",
        default: "",
      },
      targetText: {
        type: "string",
        title: "Target Button Text",
        placeholder: "e.g. Check In",
        default: "Check In",
      },
      dismissPopup: {
        type: "boolean",
        title: "Dismiss Common Popups First",
        default: true,
      },
      timeoutMs: {
        type: "integer",
        title: "Wait Timeout (ms)",
        default: 3000,
        minimum: 100,
        maximum: 60000,
      },
      dryRun: {
        type: "boolean",
        title: "Dry Run (detect only, do not tap)",
        default: false,
      },
    },
    required: ["targetText"],
  },
  author: "Pilotlight",
  description:
    "Optionally launches a target app, dismisses common splash/dialog popups, waits for a target button via OCR and taps it; safely skips if not found.",
  timeoutMs: 30_000,
};

const OCR_FIND_AND_TAP_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  packageName?: string;
  targetText: string;
  dismissPopup?: boolean;
  timeoutMs?: number;
  dryRun?: boolean;
}

const POPUP_KEYWORDS = ["Skip", "Close", "Got it", "Later", "Not now"];

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const pkg = ctx.params.packageName?.trim();

    if (pkg) {
      ctx.log.act(\`Launching app \${pkg}\`, "Target package name configured");
      try {
        await ctx.device.app.start(pkg);
        const ready = await ctx.device.app.waitFor(pkg, 5000);
        if (!ready) {
          ctx.log.warn("Target app did not enter foreground; continuing on current screen", {
            packageName: pkg,
          });
        }
      } catch (err) {
        ctx.log.warn("Failed to launch target app (may not be installed); skipping run", {
          packageName: pkg,
          error: err instanceof Error ? err.message : String(err),
        });
        return { status: "skipped", reason: \`Unable to launch app \${pkg}\` };
      }
    }

    if (ctx.params.dismissPopup !== false) {
      const snapshot = await ctx.screen.read({ source: "auto" });
      const popupNode = snapshot.nodes.find((n) =>
        POPUP_KEYWORDS.some((kw) => n.text.includes(kw)),
      );
      if (popupNode) {
        ctx.log.act(\`Dismissing popup "\${popupNode.text}"\`, "Matched common popup button", popupNode.center);
        if (!isDryRun) {
          await ctx.device.click(popupNode.center.x, popupNode.center.y);
          await ctx.sleep(600);
        }
      }
    }

    const node = await ctx.screen.waitFor(
      { textContains: ctx.params.targetText },
      { timeoutMs: ctx.params.timeoutMs ?? 3000, intervalMs: 250, source: "auto" },
    );

    if (!node) {
      ctx.log.warn("Target text not found on current screen; safely skipped", {
        targetText: ctx.params.targetText,
      });
      return {
        status: "skipped",
        reason: \`"\${ctx.params.targetText}" not found on current screen\`,
      };
    }

    ctx.log.act(
      isDryRun ? \`[Dry Run] Matched "\${node.text}"\` : \`Tapping "\${node.text}"\`,
      "Matched target text node",
      node.center,
    );
    if (!isDryRun) {
      await ctx.device.click(node.center.x, node.center.y);
    }

    return {
      status: "done",
      summary: isDryRun ? \`Dry run matched "\${node.text}"\` : \`Tapped "\${node.text}"\`,
      data: { text: node.text, center: node.center, dryRun: isDryRun },
    };
  },
});
`;

const FEED_BROWSE_LOOP_MANIFEST: ScriptManifest = {
  id: "feed-browse-loop",
  name: "Randomized Feed Browsing",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "device.input"],
  platforms: ["android", "ios"],
  triggerMode: "standard",
  defaultInQueue: true,
  params: {
    type: "object",
    properties: {
      packageName: {
        type: "string",
        title: "Target App Package (leave empty to browse current screen)",
        placeholder: "e.g. com.example.app",
        default: "",
      },
      rounds: {
        type: "integer",
        title: "Scroll Rounds",
        default: 5,
        minimum: 1,
        maximum: 50,
      },
      minStayMs: {
        type: "integer",
        title: "Min Dwell Per Round (ms)",
        default: 1500,
        minimum: 100,
        maximum: 30000,
      },
      maxStayMs: {
        type: "integer",
        title: "Max Dwell Per Round (ms)",
        default: 3500,
        minimum: 100,
        maximum: 60000,
      },
      dryRun: {
        type: "boolean",
        title: "Dry Run (skip actual swipes)",
        default: false,
      },
    },
  },
  author: "Pilotlight",
  description:
    "Works on any scrollable screen: demonstrates randomized swipe distances, human-like pauses, abort-signal checks, and mid-loop popup dismissal.",
  timeoutMs: 120_000,
};

const FEED_BROWSE_LOOP_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  packageName?: string;
  rounds?: number;
  minStayMs?: number;
  maxStayMs?: number;
  dryRun?: boolean;
}

const INTERRUPT_KEYWORDS = ["Skip", "Got it", "Continue", "Not now"];

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const rounds = Math.max(1, Math.min(50, ctx.params.rounds ?? 5));
    const minStayMs = Math.max(100, ctx.params.minStayMs ?? 1500);
    const maxStayMs = Math.max(minStayMs, ctx.params.maxStayMs ?? 3500);
    const pkg = ctx.params.packageName?.trim();

    if (pkg) {
      ctx.log.act(\`Launching app \${pkg}\`, "Target package name configured");
      try {
        await ctx.device.app.start(pkg);
        await ctx.device.app.waitFor(pkg, 5000);
      } catch (err) {
        ctx.log.warn("Failed to launch target app (may not be installed); skipping browse loop", {
          packageName: pkg,
          error: err instanceof Error ? err.message : String(err),
        });
        return { status: "skipped", reason: \`Unable to launch app \${pkg}\` };
      }
    }

    let completedRounds = 0;
    let dismissedPopups = 0;

    for (let i = 1; i <= rounds; i += 1) {
      if (ctx.signal.aborted) {
        ctx.log.info("Abort signal received; stopping browse loop early", { completedRounds });
        break;
      }

      // Check for interrupting popups before scrolling each round
      const snapshot = await ctx.screen.read({ source: "auto" });
      const popup = snapshot.nodes.find((n) =>
        INTERRUPT_KEYWORDS.some((kw) => n.text.includes(kw)),
      );
      if (popup) {
        ctx.log.act(\`Dismissing mid-loop popup "\${popup.text}"\`, \`Round \${i}/\${rounds}\`, popup.center);
        if (!isDryRun) {
          await ctx.device.click(popup.center.x, popup.center.y);
          await ctx.sleep(400);
        }
        dismissedPopups += 1;
      }

      const distance = Number((0.42 + Math.random() * 0.2).toFixed(2));
      ctx.log.act(
        isDryRun ? \`[Dry Run] Scroll down (round \${i}/\${rounds})\` : \`Scrolling down (round \${i}/\${rounds})\`,
        \`Random distance \${distance}\`,
      );
      if (!isDryRun) {
        await ctx.device.scroll("down", distance, "drag");
      }

      completedRounds = i;
      if (i < rounds) {
        await ctx.sleepRandom(minStayMs, maxStayMs);
      }
    }

    return {
      status: "done",
      summary: \`Completed \${completedRounds}/\${rounds} rounds (dismissed \${dismissedPopups} popups)\`,
      data: { completedRounds, rounds, dismissedPopups, dryRun: isDryRun },
    };
  },
});
`;

const SCHEDULED_NOTIFY_CHECK_MANIFEST: ScriptManifest = {
  id: "scheduled-notify-check",
  name: "Scheduled Patrol & Deduplicated Alerts",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "kv.rw", "notify.send"],
  platforms: ["android", "ios"],
  triggerMode: "cooldown",
  params: {
    type: "object",
    properties: {
      keyword: {
        type: "string",
        title: "Trigger Keyword",
        placeholder: "e.g. Reward",
        default: "Reward",
      },
      cooldownSec: {
        type: "integer",
        title: "Next Patrol Interval (sec)",
        default: 900,
        minimum: 60,
        maximum: 86400,
      },
      notifyCooldownSec: {
        type: "integer",
        title: "Alert Deduplication Window (sec)",
        default: 3600,
        minimum: 0,
        maximum: 86400,
      },
    },
    required: ["keyword"],
  },
  author: "Pilotlight",
  description:
    "Scans the current screen for keywords, tracks run counts in isolated KV storage with time-window alert deduplication, and returns waiting cooldown on miss.",
  timeoutMs: 15_000,
};

const SCHEDULED_NOTIFY_CHECK_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  keyword: string;
  cooldownSec?: number;
  notifyCooldownSec?: number;
}

export default defineScript<Params>({
  async run(ctx) {
    const prevRuns = (await ctx.store.get<number>("runCount")) ?? 0;
    const nextRuns = prevRuns + 1;
    await ctx.store.set("runCount", nextRuns);

    const matches = await ctx.screen.findAll({ textContains: ctx.params.keyword });
    const now = Date.now();
    const lastNotifiedAt = (await ctx.store.get<number>("lastNotifiedAt")) ?? 0;
    const notifyCooldownMs = Math.max(0, (ctx.params.notifyCooldownSec ?? 3600) * 1000);
    let notified = false;

    if (matches.length > 0) {
      if (now - lastNotifiedAt >= notifyCooldownMs) {
        ctx.log.decide(
          \`Matched keyword "\${ctx.params.keyword}" (\${matches.length} hits)\`,
          "Outside alert dedupe window; sending notification",
        );
        await ctx.notify.send({
          title: "Patrol Keyword Matched",
          body: \`Patrol #\${nextRuns} matched "\${ctx.params.keyword}" (\${matches.length} hits)\`,
          level: "info",
        });
        await ctx.store.set("lastNotifiedAt", now);
        notified = true;
      } else {
        ctx.log.info(\`Matched "\${ctx.params.keyword}", but still within dedupe window; skipping duplicate alert\`);
      }
    } else {
      ctx.log.info(\`Patrol #\${nextRuns} did not match "\${ctx.params.keyword}"; waiting for next cooldown\`);
    }

    const nextRunAfterSec = ctx.params.cooldownSec ?? 900;
    return {
      status: matches.length > 0 ? "claimed" : "waiting",
      nextRunAfterSec,
      summary: \`Patrol #\${nextRuns} · \${matches.length} hits\${notified ? " · notified" : ""}\`,
      data: { runCount: nextRuns, matchedCount: matches.length, notified },
    };
  },
});
`;

const HEADLESS_PROTOCOL_STARTER_MANIFEST: ScriptManifest = {
  id: "headless-protocol-starter",
  name: "Headless Protocol Starter",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["env.read", "env.status", "http.outbound", "kv.rw", "notify.send"],
  envAllowlist: ["API_TOKEN"],
  platforms: ["headless"],
  triggerMode: "standard",
  defaultInQueue: true,
  params: {
    type: "object",
    properties: {
      envName: {
        type: "string",
        title: "Credential Env Var Name",
        placeholder: "e.g. API_TOKEN",
        default: "API_TOKEN",
      },
      endpointUrl: {
        type: "string",
        title: "Target Endpoint URL (leave empty for local signing dry run)",
        placeholder: "https://api.example.com/v1/status",
        default: "",
      },
      recoveryScriptId: {
        type: "string",
        title: "Device Recovery Script ID on Credential Expiry (optional)",
        placeholder: "e.g. acme.refresh-cookie",
        default: "",
      },
    },
  },
  author: "Pilotlight",
  description:
    "Runs without a physical device: demonstrates multi-account ctx.env reads and status updates, ctx.crypto signing, ctx.http.createSession requests, and blocked cross-modal device recovery hints.",
  timeoutMs: 30_000,
};

const HEADLESS_PROTOCOL_STARTER_ENTRY = `import { defineHeadlessScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
  recoveryScriptId?: string;
}

export default defineHeadlessScript<Params>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const accounts = await ctx.env.list(envName);

    const nonce = ctx.crypto.randomUUID();
    const signature = ctx.crypto.hmac("sha256", "demo-signing-key", \`\${envName}:\${nonce}\`);
    ctx.log.info(\`Starting headless protocol task (env \${envName}, \${accounts.length} active credentials)\`, {
      targetKind: ctx.run.targetKind,
      targetId: ctx.run.targetId,
      nonce,
      signaturePrefix: signature.slice(0, 12),
    });

    const endpoint = ctx.params.endpointUrl?.trim();
    if (!endpoint) {
      return {
        status: "done",
        summary: \`Local signing dry run completed (\${accounts.length} credentials loaded)\`,
        data: { envName, accountCount: accounts.length, nonce },
      };
    }

    if (accounts.length === 0) {
      return {
        status: "skipped",
        reason: \`No enabled entries found for env var \${envName}\`,
      };
    }

    const session = ctx.http.createSession({
      headers: { "X-Request-Id": nonce, "X-Signature": signature },
    });
    let expiredCount = 0;

    for (const acc of accounts) {
      const res = await session.fetch(endpoint, {
        method: "GET",
        headers: { Authorization: \`Bearer \${acc.value}\` },
        retries: 1,
      });
      if (res.status === 401 || res.status === 403) {
        expiredCount += 1;
        await ctx.env.markStatus(acc.id, "expired", \`HTTP \${res.status} credential expired\`);
      } else if (res.ok) {
        await ctx.env.markStatus(acc.id, "active");
      }
    }

    if (expiredCount > 0 && ctx.params.recoveryScriptId?.trim()) {
      return {
        status: "blocked",
        reason: \`\${expiredCount} credential(s) expired; triggering device recovery\`,
        recovery: {
          scriptId: ctx.params.recoveryScriptId.trim(),
          retryAfterRecovery: true,
        },
      };
    }

    return {
      status: "done",
      summary: \`Processed \${accounts.length} credentials, \${expiredCount} expired\`,
      data: { total: accounts.length, expiredCount },
    };
  },
});
`;

const HEADLESS_HEALTH_MONITOR_MANIFEST: ScriptManifest = {
  id: "headless-health-monitor",
  name: "Headless Endpoint Health Monitor",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["http.outbound", "kv.rw", "notify.send"],
  platforms: ["headless"],
  triggerMode: "cooldown",
  params: {
    type: "object",
    properties: {
      targetUrl: {
        type: "string",
        title: "Target URL to Monitor (leave empty for local dry run)",
        placeholder: "https://api.example.com/health",
        default: "",
      },
      expectText: {
        type: "string",
        title: "Expected Response Keyword (optional)",
        placeholder: "e.g. ok",
        default: "",
      },
      alertOnChange: {
        type: "boolean",
        title: "Alert on Response Digest Change",
        default: true,
      },
      cooldownSec: {
        type: "integer",
        title: "Next Patrol Interval (sec)",
        default: 600,
        minimum: 60,
        maximum: 86400,
      },
      notifyCooldownSec: {
        type: "integer",
        title: "Alert Deduplication Window (sec)",
        default: 1800,
        minimum: 0,
        maximum: 86400,
      },
    },
  },
  author: "Pilotlight",
  description:
    "Device-free background patrol example: periodically probes HTTP endpoint availability or content digest changes with isolated KV alert deduplication and dynamic cooldown.",
  timeoutMs: 20_000,
};

const HEADLESS_HEALTH_MONITOR_ENTRY = `import { defineHeadlessScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  targetUrl?: string;
  expectText?: string;
  alertOnChange?: boolean;
  cooldownSec?: number;
  notifyCooldownSec?: number;
}

export default defineHeadlessScript<Params>({
  async run(ctx) {
    const prevChecks = (await ctx.store.get<number>("checkCount")) ?? 0;
    const checkCount = prevChecks + 1;
    await ctx.store.set("checkCount", checkCount);

    const nextRunAfterSec = Math.max(60, ctx.params.cooldownSec ?? 600);
    const targetUrl = ctx.params.targetUrl?.trim();

    if (!targetUrl) {
      ctx.log.info(\`Headless patrol dry run #\${checkCount} (targetUrl not set; skipping HTTP probe)\`, {
        targetKind: ctx.run.targetKind,
        targetId: ctx.run.targetId,
      });
      return {
        status: "waiting",
        nextRunAfterSec,
        summary: \`Patrol dry run #\${checkCount} completed (no targetUrl configured)\`,
        data: { checkCount, dryRun: true },
      };
    }

    const res = await ctx.http.fetch(targetUrl, { method: "GET", timeoutMs: 10_000, retries: 1 });
    const expectText = ctx.params.expectText?.trim();
    const keywordMissing = Boolean(expectText && !res.text.includes(expectText));
    const digest = ctx.crypto.sha256(res.text).slice(0, 16);
    const prevDigest = await ctx.store.get<string>("lastDigest");
    const changed = Boolean(ctx.params.alertOnChange && prevDigest && prevDigest !== digest);

    await ctx.store.set("lastDigest", digest);

    let alertReason = "";
    if (!res.ok) {
      alertReason = \`Endpoint returned unexpected status HTTP \${res.status}\`;
    } else if (keywordMissing) {
      alertReason = \`Expected keyword "\${expectText}" not found in response\`;
    } else if (changed) {
      alertReason = \`Response digest changed (\${prevDigest} -> \${digest})\`;
    }

    let notified = false;
    if (alertReason) {
      const now = Date.now();
      const lastNotifiedAt = (await ctx.store.get<number>("lastNotifiedAt")) ?? 0;
      const notifyCooldownMs = Math.max(0, (ctx.params.notifyCooldownSec ?? 1800) * 1000);

      if (now - lastNotifiedAt >= notifyCooldownMs) {
        ctx.log.decide(alertReason, "Outside alert dedupe window; sending notification", {
          targetUrl,
          status: res.status,
        });
        await ctx.notify.send({
          title: "Headless Endpoint Health Alert",
          body: \`\${targetUrl}\\n\${alertReason}\`,
          level: !res.ok || keywordMissing ? "error" : "warn",
        });
        await ctx.store.set("lastNotifiedAt", now);
        notified = true;
      } else {
        ctx.log.warn(\`\${alertReason} (within dedupe window; skipping duplicate alert)\`);
      }
    } else {
      ctx.log.info(\`Probe #\${checkCount} healthy (HTTP \${res.status}, digest \${digest})\`);
    }

    return {
      status: alertReason ? "claimed" : "waiting",
      nextRunAfterSec,
      summary: alertReason
        ? \`\${alertReason}\${notified ? " · alerted" : ""}\`
        : \`Healthy · HTTP \${res.status}\`,
      data: { checkCount, httpStatus: res.status, digest, changed, notified },
    };
  },
});
`;

export const BUILTIN_TEMPLATES: readonly ScriptTemplate[] = [
  {
    id: HELLO_DEVICE_MANIFEST.id,
    manifest: HELLO_DEVICE_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HELLO_DEVICE_MANIFEST, null, 2),
      "index.ts": HELLO_DEVICE_ENTRY,
    },
  },
  {
    id: OCR_FIND_AND_TAP_MANIFEST.id,
    manifest: OCR_FIND_AND_TAP_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(OCR_FIND_AND_TAP_MANIFEST, null, 2),
      "index.ts": OCR_FIND_AND_TAP_ENTRY,
    },
  },
  {
    id: FEED_BROWSE_LOOP_MANIFEST.id,
    manifest: FEED_BROWSE_LOOP_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(FEED_BROWSE_LOOP_MANIFEST, null, 2),
      "index.ts": FEED_BROWSE_LOOP_ENTRY,
    },
  },
  {
    id: SCHEDULED_NOTIFY_CHECK_MANIFEST.id,
    manifest: SCHEDULED_NOTIFY_CHECK_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(SCHEDULED_NOTIFY_CHECK_MANIFEST, null, 2),
      "index.ts": SCHEDULED_NOTIFY_CHECK_ENTRY,
    },
  },
  {
    id: HEADLESS_PROTOCOL_STARTER_MANIFEST.id,
    manifest: HEADLESS_PROTOCOL_STARTER_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HEADLESS_PROTOCOL_STARTER_MANIFEST, null, 2),
      "index.ts": HEADLESS_PROTOCOL_STARTER_ENTRY,
    },
  },
  {
    id: HEADLESS_HEALTH_MONITOR_MANIFEST.id,
    manifest: HEADLESS_HEALTH_MONITOR_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HEADLESS_HEALTH_MONITOR_MANIFEST, null, 2),
      "index.ts": HEADLESS_HEALTH_MONITOR_ENTRY,
    },
  },
];

export function listTemplates(): ScriptTemplate[] {
  return [...BUILTIN_TEMPLATES];
}

export function getTemplate(id: string): ScriptTemplate | undefined {
  return BUILTIN_TEMPLATES.find((t) => t.id === id);
}

export function packageTemplate(id: string): Buffer {
  const tpl = getTemplate(id);
  if (!tpl) {
    throw new Error(`Unknown script template: ${id}`);
  }
  return createZipBuffer(Object.entries(tpl.files).map(([name, content]) => ({ name, content })));
}
