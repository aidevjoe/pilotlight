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
    "Reads device resolution, foreground app, and UI tree text with coordinates — no specific app or OCR service required, ideal for first-time diagnostics.",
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
    "Optionally launches a target app, dismisses common splash or dialog popups, waits for a target button via OCR, and taps it — safely skipping if not found.",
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
    "Works on any scrollable screen with randomized swipe distances, human-like pauses, abort-signal checks, and automatic mid-loop popup dismissal.",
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

const DEVICE_VISION_PATROL_MANIFEST: ScriptManifest = {
  id: "device-vision-patrol",
  name: "Vision Fallback & Screenshot Patrol",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "ai.invoke", "device.input"],
  platforms: ["android", "ios"],
  triggerMode: "standard",
  params: {
    type: "object",
    properties: {
      targetText: {
        type: "string",
        title: "OCR / UI Text to Match",
        placeholder: "e.g. Confirm",
        default: "Confirm",
      },
      targetDesc: {
        type: "string",
        title: "Vision Fallback Target Description",
        placeholder: "e.g. primary confirm button at the bottom",
        default: "primary confirm button at the bottom",
      },
      saveScreenshot: {
        type: "boolean",
        title: "Save Screenshot Artifact",
        default: true,
      },
      dryRun: {
        type: "boolean",
        title: "Dry Run (locate only, do not tap)",
        default: true,
      },
    },
    required: ["targetText"],
  },
  author: "Pilotlight",
  description:
    "Tries fast UI tree and OCR matching first, falls back to vision AI localization when configured, saves a screenshot artifact, and defaults to dry run for safe verification.",
  timeoutMs: 45_000,
};

const DEVICE_VISION_PATROL_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  targetText: string;
  targetDesc?: string;
  saveScreenshot?: boolean;
  dryRun?: boolean;
}

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const currentApp = await ctx.device.currentApp();

    let screenshot: Uint8Array | undefined;
    let artifactId: string | undefined;
    if (ctx.params.saveScreenshot !== false) {
      screenshot = await ctx.device.screenshot();
      const saved = await ctx.run.saveArtifact("patrol-screen.png", screenshot, "image/png");
      artifactId = saved.artifactId;
    }

    // 1. Fast path: UI tree / OCR match
    const matchedNode = await ctx.screen.find(
      { textContains: ctx.params.targetText },
      { source: "auto" },
    );

    let method: "screen" | "ai.locate" | "none" = "none";
    let point: { x: number; y: number } | undefined;
    let confidence: number | undefined;

    if (matchedNode) {
      method = "screen";
      point = matchedNode.center;
      confidence = matchedNode.score;
      ctx.log.decide(
        \`Matched "\${matchedNode.text}" via \${matchedNode.source}\`,
        "Fast screen search succeeded without invoking AI",
        { center: point, currentApp },
      );
    } else {
      // 2. Fallback path: platform vision model (gracefully skipped if unconfigured)
      const aiCaps = await ctx.ai.capabilities();
      const targetDesc = ctx.params.targetDesc?.trim() || ctx.params.targetText;
      if (aiCaps.vision && aiCaps.remainingCalls > 0) {
        const located = await ctx.ai.locate(targetDesc, {
          minConfidence: 0.6,
          image: screenshot,
        });
        if (located.found && located.x !== undefined && located.y !== undefined) {
          method = "ai.locate";
          point = { x: located.x, y: located.y };
          confidence = located.confidence;
          ctx.log.decide(
            \`Located "\${targetDesc}" via vision model\`,
            \`Provider \${located.providerName} (\${located.model})\`,
            { point, confidence: located.confidence },
          );
        } else {
          ctx.log.warn("Vision fallback did not find target with sufficient confidence", {
            targetDesc,
            confidence: located.confidence,
            reason: located.reason,
          });
        }
      } else {
        ctx.log.info(
          "Target not found via UI/OCR and no vision AI provider is configured; skipping fallback",
          { targetText: ctx.params.targetText },
        );
      }
    }

    ctx.run.setOutput({
      currentApp,
      method,
      found: Boolean(point),
      point,
      confidence,
      artifactId,
      dryRun: isDryRun,
    });

    if (!point) {
      return {
        status: "skipped",
        reason: \`Target "\${ctx.params.targetText}" not found on current screen\`,
        data: { currentApp, method, artifactId },
      };
    }

    ctx.log.act(
      isDryRun ? \`[Dry Run] Would tap (\${point.x}, \${point.y})\` : \`Tapping (\${point.x}, \${point.y})\`,
      \`Located via \${method}\`,
      { point, method },
    );
    if (!isDryRun) {
      await ctx.device.click(point.x, point.y);
    }

    return {
      status: "done",
      summary: isDryRun
        ? \`Dry run located target via \${method}\`
        : \`Tapped target via \${method}\`,
      data: { currentApp, method, point, confidence, artifactId, dryRun: isDryRun },
    };
  },
});
`;

const DEVICE_FORM_HUMAN_HANDOFF_MANIFEST: ScriptManifest = {
  id: "device-form-human-handoff",
  name: "Form Input & Human Handoff",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["device.read", "ocr.read", "device.input", "notify.send"],
  platforms: ["android", "ios"],
  triggerMode: "standard",
  params: {
    type: "object",
    properties: {
      fieldText: {
        type: "string",
        title: "Input Field Hint Text",
        placeholder: "e.g. Search",
        default: "Search",
      },
      inputValue: {
        type: "string",
        title: "Text to Enter",
        placeholder: "e.g. pilotlight",
        default: "pilotlight",
      },
      successText: {
        type: "string",
        title: "Expected Result Keyword",
        placeholder: "e.g. Results",
        default: "Results",
      },
      challengeText: {
        type: "string",
        title: "Challenge / Captcha Keyword (triggers waitForHuman)",
        placeholder: "e.g. Verify",
        default: "Verify",
      },
      waitTimeoutMs: {
        type: "integer",
        title: "Branch Wait Timeout (ms)",
        default: 5000,
        minimum: 200,
        maximum: 30000,
      },
      dryRun: {
        type: "boolean",
        title: "Dry Run (detect only, do not type or tap)",
        default: true,
      },
    },
    required: ["fieldText", "inputValue"],
  },
  author: "Pilotlight",
  description:
    "Locates an input field, enters text and submits with pressKey, waits across multiple outcome branches via screen.waitAny, and pauses for live user takeover via waitForHuman if a verification challenge appears.",
  timeoutMs: 90_000,
};

const DEVICE_FORM_HUMAN_HANDOFF_ENTRY = `import { defineScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  fieldText: string;
  inputValue: string;
  successText?: string;
  challengeText?: string;
  waitTimeoutMs?: number;
  dryRun?: boolean;
}

export default defineScript<Params>({
  async run(ctx) {
    const isDryRun = ctx.run.dryRun || Boolean(ctx.params.dryRun);
    const successText = ctx.params.successText?.trim() || "Results";
    const challengeText = ctx.params.challengeText?.trim() || "Verify";
    const waitTimeoutMs = Math.max(200, Math.min(30_000, ctx.params.waitTimeoutMs ?? 5000));

    const fieldNode = await ctx.log.step("locate-input-field", () =>
      ctx.screen.find({ textContains: ctx.params.fieldText }, { source: "auto" }),
    );

    if (!fieldNode) {
      ctx.log.warn("Input field not found on current screen; safely skipped", {
        fieldText: ctx.params.fieldText,
      });
      return {
        status: "skipped",
        reason: \`Input field "\${ctx.params.fieldText}" not found on current screen\`,
      };
    }

    await ctx.log.step("fill-and-submit", async () => {
      ctx.log.act(
        isDryRun
          ? \`[Dry Run] Would tap "\${fieldNode.text}" and enter text\`
          : \`Entering text into "\${fieldNode.text}"\`,
        "Submit form input",
        fieldNode.center,
      );
      if (!isDryRun) {
        await ctx.device.click(fieldNode.center.x, fieldNode.center.y);
        await ctx.sleep(250);
        await ctx.device.inputText(ctx.params.inputValue, { clear: true });
        await ctx.device.pressKey("return");
      }
    });

    if (isDryRun) {
      return {
        status: "done",
        summary: \`Dry run matched input field "\${fieldNode.text}"\`,
        data: { fieldText: fieldNode.text, center: fieldNode.center, dryRun: true },
      };
    }

    const branch = await ctx.log.step("wait-outcome-branch", () =>
      ctx.screen.waitAny(
        {
          success: { textContains: successText },
          challenge: { textContains: challengeText },
        },
        { timeoutMs: waitTimeoutMs, intervalMs: 300, source: "auto" },
      ),
    );

    if (!branch) {
      return {
        status: "skipped",
        reason: \`Timed out waiting for "\${successText}" or "\${challengeText}"\`,
      };
    }

    if (branch.key === "challenge") {
      ctx.log.decide(
        \`Detected verification prompt "\${branch.node.text}"\`,
        "Pausing automation for live human takeover",
      );
      const handoff = await ctx.waitForHuman(
        \`Detected "\${branch.node.text}". Complete verification on the live screen, then resume.\`,
        { title: "Verification Needed", timeoutMs: 60_000, notify: true },
      );
      if (!handoff.resumed) {
        return {
          status: "blocked",
          reason: \`Human handoff ended with action: \${handoff.action}\`,
          data: { action: handoff.action, waitedMs: handoff.waitedMs },
        };
      }
      ctx.log.info("Human verification completed; continuing", { waitedMs: handoff.waitedMs });
    }

    return {
      status: "done",
      summary: \`Form submitted (branch: \${branch.key})\`,
      data: { branch: branch.key, matchedText: branch.node.text },
    };
  },
});
`;

const HEADLESS_PROTOCOL_STARTER_MANIFEST: ScriptManifest = {
  id: "headless-protocol-starter",
  name: "Protocol Starter",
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
    "Shows multi-account credential reads and status updates, HMAC request signing, stateful cookie HTTP sessions, and optional recovery script triggers when credentials expire.",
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
  name: "Endpoint Health Monitor",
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
    "Periodically checks HTTP endpoint availability, response keywords, and content digest changes with isolated KV alert deduplication and dynamic cooldown intervals.",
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

const HEADLESS_AI_FEED_DIGEST_MANIFEST: ScriptManifest = {
  id: "headless-ai-feed-digest",
  name: "AI Feed Digest & Daily Brief",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["http.outbound", "kv.rw", "ai.invoke", "notify.send"],
  platforms: ["headless"],
  triggerMode: "standard",
  params: {
    type: "object",
    properties: {
      feedUrl: {
        type: "string",
        title: "RSS / Atom / JSON Feed URL (leave empty for sample items)",
        placeholder: "Paste an RSS, Atom, or JSON Feed URL",
        default: "",
      },
      maxItems: {
        type: "integer",
        title: "Max New Items Per Run",
        default: 8,
        minimum: 1,
        maximum: 30,
      },
      notifyAlways: {
        type: "boolean",
        title: "Send Digest Notification",
        default: true,
      },
    },
  },
  author: "Pilotlight",
  description:
    "Fetches an RSS, Atom, or JSON feed (using built-in sample items when blank), deduplicates via KV, generates structured AI summaries with graceful fallback, saves a Markdown brief, and sends a notification.",
  timeoutMs: 60_000,
};

const HEADLESS_AI_FEED_DIGEST_ENTRY = `import { defineHeadlessScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  feedUrl?: string;
  maxItems?: number;
  notifyAlways?: boolean;
}

interface FeedItem {
  id: string;
  title: string;
  link?: string;
  snippet?: string;
}

interface DigestPayload {
  headline: string;
  bullets: string[];
  tags: string[];
}

const SAMPLE_ITEMS: FeedItem[] = [
  {
    id: "sample-1",
    title: "Sandbox Isolation Guide for L2 Subprocess Scripts",
    snippet: "How Node --permission and CapabilityGateway enforce least-privilege automation.",
  },
  {
    id: "sample-2",
    title: "Headless Cooldown Patrols & Alert Deduplication",
    snippet: "Combining isolated KV cursors with dynamic cooldown intervals to reduce alert noise.",
  },
  {
    id: "sample-3",
    title: "Human-in-the-Loop Approvals for Operations",
    snippet: "Using async requestApproval cards and onApproval callbacks for safe remediation.",
  },
];

function stripTags(input: string): string {
  return input
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/\\s+/g, " ")
    .trim();
}

function parseFeedText(raw: string): FeedItem[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as { items?: Array<Record<string, unknown>> };
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
      return list
        .map((it, idx) => ({
          id: String(it.id ?? it.url ?? it.link ?? idx),
          title: String(it.title ?? "").trim(),
          link: typeof it.url === "string" ? it.url : typeof it.link === "string" ? it.link : undefined,
          snippet: typeof it.summary === "string" ? it.summary : typeof it.content_text === "string" ? it.content_text : undefined,
        }))
        .filter((it) => it.title.length > 0);
    } catch {
      return [];
    }
  }

  const items: FeedItem[] = [];
  const blocks = raw.match(/<(?:item|entry)\\b[\\s\\S]*?<\\/(?:item|entry)>/gi) ?? [];
  for (const block of blocks) {
    const titleMatch = block.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title>/i);
    const linkMatch =
      block.match(/<link\\b[^>]*href=["']([^"']+)["'][^>]*\\/?>/i) ??
      block.match(/<link\\b[^>]*>([\\s\\S]*?)<\\/link>/i);
    const idMatch = block.match(/<(?:guid|id)\\b[^>]*>([\\s\\S]*?)<\\/(?:guid|id)>/i);
    const descMatch = block.match(/<(?:description|summary)\\b[^>]*>([\\s\\S]*?)<\\/(?:description|summary)>/i);
    const title = titleMatch ? stripTags(titleMatch[1] ?? "") : "";
    if (!title) continue;
    const link = linkMatch ? stripTags(linkMatch[1] ?? "") : undefined;
    const id = (idMatch ? stripTags(idMatch[1] ?? "") : link) || title;
    const snippet = descMatch ? stripTags(descMatch[1] ?? "").slice(0, 240) : undefined;
    items.push({ id, title, link, snippet });
  }
  return items;
}

export default defineHeadlessScript<Params>({
  async run(ctx) {
    const feedUrl = ctx.params.feedUrl?.trim();
    const maxItems = Math.max(1, Math.min(30, ctx.params.maxItems ?? 8));

    let fetched: FeedItem[];
    let sourceLabel: string;
    if (feedUrl) {
      const res = await ctx.http.fetch(feedUrl, { method: "GET", timeoutMs: 15_000, retries: 1 });
      if (!res.ok) {
        throw new Error(\`Feed request failed with HTTP \${res.status}\`);
      }
      fetched = parseFeedText(res.text);
      sourceLabel = feedUrl;
    } else {
      fetched = SAMPLE_ITEMS;
      sourceLabel = "sample-feed";
      ctx.log.info("feedUrl is empty; running with built-in sample feed items");
    }

    const seenList = (await ctx.store.get<string[]>("seenIds")) ?? [];
    const seenSet = new Set(seenList);
    const freshItems = fetched.filter((item) => !seenSet.has(item.id)).slice(0, maxItems);

    if (freshItems.length === 0) {
      ctx.run.setOutput({ source: sourceLabel, fetchedCount: fetched.length, newCount: 0, aiUsed: false });
      return {
        status: "skipped",
        reason: "No new feed items since last run",
        data: { source: sourceLabel, fetchedCount: fetched.length, newCount: 0 },
      };
    }

    const nextSeen = [...seenList, ...freshItems.map((it) => it.id)].slice(-200);
    await ctx.store.set("seenIds", nextSeen);

    let digest: DigestPayload = {
      headline: \`Feed Digest (\${freshItems.length} new item\${freshItems.length > 1 ? "s" : ""})\`,
      bullets: freshItems.map((it) => it.title),
      tags: ["feed", "digest"],
    };
    let aiUsed = false;

    const aiCaps = await ctx.ai.capabilities();
    if (aiCaps.text && aiCaps.remainingCalls > 0) {
      const itemLines = freshItems
        .map((it, i) => \`\${i + 1}. \${it.title}\${it.snippet ? \` — \${it.snippet}\` : ""}\`)
        .join("\\n");
      const aiRes = await ctx.ai.ask<DigestPayload>(
        \`Summarize the following \${freshItems.length} feed items into a concise brief:\\n\${itemLines}\`,
        {
          tier: "fast",
          jsonSchema: {
            type: "object",
            properties: {
              headline: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["headline", "bullets", "tags"],
          },
        },
      );
      if (aiRes.json?.headline && Array.isArray(aiRes.json.bullets)) {
        digest = aiRes.json;
        aiUsed = true;
      }
    } else {
      ctx.log.info("No text AI provider configured; using deterministic title digest");
    }

    const mdLines = [
      \`# \${digest.headline}\`,
      "",
      \`- Source: \${sourceLabel}\`,
      \`- Items: \${freshItems.length}\`,
      \`- Mode: \${aiUsed ? "AI Summary" : "Title Digest"}\`,
      "",
      "## Highlights",
      ...digest.bullets.map((b) => \`- \${b}\`),
      "",
      "## Items",
      ...freshItems.map((it) => (it.link ? \`- [\${it.title}](\${it.link})\` : \`- \${it.title}\`)),
    ];
    const artifact = await ctx.run.saveArtifact("feed-digest.md", mdLines.join("\\n"), "text/markdown");

    ctx.run.setOutput({
      source: sourceLabel,
      fetchedCount: fetched.length,
      newCount: freshItems.length,
      aiUsed,
      tags: digest.tags,
      artifactId: artifact.artifactId,
    });

    if (ctx.params.notifyAlways !== false) {
      await ctx.notify.send({
        title: digest.headline,
        body: digest.bullets.map((b) => \`• \${b}\`).join("\\n"),
        level: "info",
      });
    }

    return {
      status: "done",
      summary: \`\${digest.headline} (\${aiUsed ? "AI" : "fallback"})\`,
      data: {
        source: sourceLabel,
        newCount: freshItems.length,
        aiUsed,
        artifactId: artifact.artifactId,
      },
    };
  },
});
`;

const HEADLESS_SSH_OPS_APPROVAL_MANIFEST: ScriptManifest = {
  id: "headless-ssh-ops-approval",
  name: "SSH Inspection & Approval Ops",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["ssh.exec", "notify.send"],
  platforms: ["headless"],
  triggerMode: "standard",
  params: {
    type: "object",
    properties: {
      sshTarget: {
        type: "string",
        title: "Managed SSH Host Name (leave empty for simulated demo)",
        placeholder: "e.g. prod-nas",
        default: "",
      },
      mountPath: {
        type: "string",
        title: "Mount Path to Inspect",
        placeholder: "/",
        default: "/",
      },
      warnUsagePct: {
        type: "integer",
        title: "Alert Threshold (%)",
        default: 80,
        minimum: 10,
        maximum: 99,
      },
    },
  },
  author: "Pilotlight",
  description:
    "Inspects remote host disk usage via managed SSH (or simulated metrics when blank), requests async approval with dynamic form options on threshold breach, and completes remediation in onApproval.",
  timeoutMs: 30_000,
};

const HEADLESS_SSH_OPS_APPROVAL_ENTRY = `import { defineHeadlessScript } from "@pilot/script-sdk";

interface Params extends Record<string, unknown> {
  sshTarget?: string;
  mountPath?: string;
  warnUsagePct?: number;
}

const SAFE_PATH_RE = /^\\/[a-zA-Z0-9._/-]*$/;

function parseDiskUsagePct(dfOutput: string): { usedPct: number; available: string } {
  const lines = dfOutput
    .split(/\\r?\\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const dataLine = lines[lines.length - 1] ?? "";
  const parts = dataLine.split(/\\s+/);
  const pctToken = parts.find((p) => /^\\d+%$/.test(p));
  const usedPct = pctToken ? Number.parseInt(pctToken.replace("%", ""), 10) : 0;
  const available = parts[3] ?? "unknown";
  return { usedPct, available };
}

export default defineHeadlessScript<Params>({
  async run(ctx) {
    const target = ctx.params.sshTarget?.trim() ?? "";
    const mountPath = ctx.params.mountPath?.trim() || "/";
    const warnUsagePct = Math.max(10, Math.min(99, ctx.params.warnUsagePct ?? 80));

    if (!SAFE_PATH_RE.test(mountPath)) {
      throw new Error(\`Invalid mountPath: \${mountPath}\`);
    }

    let usedPct: number;
    let available: string;
    let simulated = false;

    if (target) {
      const res = await ctx.ssh.exec(target, \`df -hP -- \${mountPath}\`, { timeoutMs: 10_000 });
      if (res.exitCode !== 0) {
        throw new Error(\`SSH inspection failed (exit \${res.exitCode}): \${res.stderr.trim()}\`);
      }
      const parsed = parseDiskUsagePct(res.stdout);
      usedPct = parsed.usedPct;
      available = parsed.available;
    } else {
      simulated = true;
      usedPct = Math.max(warnUsagePct + 6, 86);
      available = "18G";
      ctx.log.info("sshTarget is empty; running simulated disk inspection to demonstrate approval flow");
    }

    ctx.run.setOutput({
      target: target || "simulated-host",
      mountPath,
      usedPct,
      available,
      thresholdPct: warnUsagePct,
      simulated,
    });

    if (usedPct < warnUsagePct) {
      return {
        status: "done",
        summary: \`\${target || "simulated-host"} \${mountPath} healthy (\${usedPct}% < \${warnUsagePct}%)\`,
        data: { target: target || "simulated-host", mountPath, usedPct, available, simulated },
      };
    }

    const receipt = await ctx.interact.requestApproval({
      title: \`Disk Usage Alert: \${target || "simulated-host"} (\${usedPct}%)\`,
      body: \`Mount \${mountPath} reached \${usedPct}% usage (available: \${available}, threshold: \${warnUsagePct}%). Choose how to proceed.\`,
      level: "warn",
      actions: [
        { id: "cleanup", label: "Run Cleanup", style: "primary", callback: true },
        {
          id: "ack",
          label: "Acknowledge Only",
          style: "default",
          skipValidation: true,
          callback: true,
        },
      ],
      fields: [
        {
          id: "strategy",
          label: "Remediation Strategy",
          type: "select",
          required: true,
          default: "report-only",
          options: [
            { value: "report-only", label: "Collect top-10 largest directories (read-only)" },
            { value: "prune-tmp", label: "Prune stale temporary files (>7 days)" },
          ],
        },
        {
          id: "note",
          label: "Operator Note",
          type: "text",
          placeholder: "Optional ticket ID or remark",
        },
      ],
      payload: {
        target,
        mountPath,
        usedPct,
        simulated,
      },
    });

    ctx.log.decide(
      \`Requested async approval (\${receipt.approvalId})\`,
      \`Disk usage \${usedPct}% exceeded threshold \${warnUsagePct}%\`,
    );

    return {
      status: "done",
      summary: \`\${usedPct}% exceeds \${warnUsagePct}% · approval requested\`,
      data: { approvalId: receipt.approvalId, usedPct, available, simulated },
    };
  },

  async onApproval(ctx, approval) {
    const payload = (approval.payload ?? {}) as {
      target?: string;
      mountPath?: string;
      usedPct?: number;
      simulated?: boolean;
    };
    const strategy = String(approval.values?.strategy ?? "report-only");
    const note = typeof approval.values?.note === "string" ? approval.values.note.trim() : "";
    const target = payload.target?.trim() ?? "";
    const mountPath = payload.mountPath?.trim() || "/";
    const simulated = Boolean(payload.simulated || !target);

    if (approval.action !== "cleanup") {
      ctx.log.info("Operator acknowledged disk alert without remediation", {
        approvalId: approval.approvalId,
        resolvedBy: approval.resolvedBy,
        note,
      });
      return {
        status: "done",
        summary: "Disk alert acknowledged without remediation",
        data: { action: approval.action, note },
      };
    }

    const command =
      strategy === "prune-tmp"
        ? "find /tmp -maxdepth 1 -type f -mtime +7 -print"
        : \`du -xhd 1 -- \${mountPath} | sort -hr | head -n 10\`;

    if (simulated || ctx.run.dryRun) {
      ctx.log.act(\`[Simulated] Would execute on \${target || "simulated-host"}: \${command}\`, "Approval callback dry run", {
        strategy,
        note,
      });
      return {
        status: "done",
        summary: \`Simulated remediation (\${strategy}) completed\`,
        data: { strategy, command, simulated: true, note },
      };
    }

    const execRes = await ctx.ssh.exec(target, command, { timeoutMs: 15_000 });
    await ctx.notify.send({
      title: \`SSH Remediation Finished (\${target})\`,
      body: \`Strategy: \${strategy}\\nExit: \${execRes.exitCode}\\n\${execRes.stdout.slice(0, 400)}\`,
      level: execRes.exitCode === 0 ? "info" : "warn",
    });

    return {
      status: "done",
      summary: \`Remediation (\${strategy}) exited with \${execRes.exitCode}\`,
      data: { target, strategy, exitCode: execRes.exitCode, note },
    };
  },
});
`;

const HEADLESS_MULTI_ENTRY_SUITE_MANIFEST: ScriptManifest = {
  id: "headless-multi-entry-suite",
  name: "Multi-Entry Suite & Shared Utils",
  version: "1.0.0",
  entry: "index.ts",
  permissions: ["http.outbound", "kv.rw", "notify.send"],
  platforms: ["headless"],
  entries: [
    {
      id: "daily-sync",
      name: "Daily Sync",
      exportName: "dailySync",
      description: "Standard task that runs a daily sync step and updates shared KV state.",
      triggerMode: "standard",
      defaultEnabled: true,
      defaultInQueue: true,
      params: {
        type: "object",
        properties: {
          serviceLabel: {
            type: "string",
            title: "Service Label",
            placeholder: "e.g. demo-service",
            default: "demo-service",
          },
        },
      },
    },
    {
      id: "status-patrol",
      name: "Status Patrol",
      exportName: "statusPatrol",
      description: "Cooldown patrol entry that checks shared sync freshness and alerts when stale.",
      triggerMode: "cooldown",
      defaultEnabled: true,
      params: {
        type: "object",
        properties: {
          maxAgeSec: {
            type: "integer",
            title: "Max Sync Age Before Alert (sec)",
            default: 86400,
            minimum: 60,
            maximum: 604800,
          },
          cooldownSec: {
            type: "integer",
            title: "Patrol Cooldown Interval (sec)",
            default: 1800,
            minimum: 60,
            maximum: 86400,
          },
        },
      },
    },
  ],
  author: "Pilotlight",
  description:
    "Multi-file script suite exposing two independently scheduled entries (dailySync and statusPatrol) that share helper modules, structured step logging, and a common KV namespace.",
  timeoutMs: 30_000,
};

const HEADLESS_MULTI_ENTRY_SUITE_UTILS = `export interface SuiteState {
  lastSyncAt: number;
  serviceLabel: string;
  syncCount: number;
}

export const STATE_KEY = "suite:state";

export function formatAgeMinutes(ms: number): number {
  return Math.max(0, Math.round(ms / 60_000));
}
`;

const HEADLESS_MULTI_ENTRY_SUITE_ENTRY = `import { defineHeadlessScript } from "@pilot/script-sdk";
import { formatAgeMinutes, STATE_KEY, type SuiteState } from "./utils.js";

interface SyncParams extends Record<string, unknown> {
  serviceLabel?: string;
}

interface PatrolParams extends Record<string, unknown> {
  maxAgeSec?: number;
  cooldownSec?: number;
}

export const dailySync = defineHeadlessScript<SyncParams>({
  async run(ctx) {
    const log = ctx.log.child({ entry: "daily-sync" });
    const serviceLabel = ctx.params.serviceLabel?.trim() || "demo-service";

    const nextState = await log.step("update-shared-state", async () => {
      const prev = await ctx.store.get<SuiteState>(STATE_KEY);
      const updated: SuiteState = {
        lastSyncAt: Date.now(),
        serviceLabel,
        syncCount: (prev?.syncCount ?? 0) + 1,
      };
      await ctx.store.set(STATE_KEY, updated);
      return updated;
    });

    ctx.run.setOutput({
      entry: "daily-sync",
      serviceLabel: nextState.serviceLabel,
      syncCount: nextState.syncCount,
    });
    log.info(\`Completed sync #\${nextState.syncCount} for \${serviceLabel}\`);

    return {
      status: "done",
      summary: \`Synced \${serviceLabel} (#\${nextState.syncCount})\`,
      data: { ...nextState },
    };
  },
});

export const statusPatrol = defineHeadlessScript<PatrolParams>({
  async run(ctx) {
    const log = ctx.log.child({ entry: "status-patrol" });
    const maxAgeSec = Math.max(60, ctx.params.maxAgeSec ?? 86400);
    const cooldownSec = Math.max(60, ctx.params.cooldownSec ?? 1800);

    const state = await ctx.store.get<SuiteState>(STATE_KEY);
    if (!state) {
      log.info("No sync recorded yet; waiting for first daily-sync run");
      return {
        status: "waiting",
        nextRunAfterSec: cooldownSec,
        summary: "Waiting for initial sync record",
        data: { initialized: false },
      };
    }

    const ageMs = Date.now() - state.lastSyncAt;
    const stale = ageMs > maxAgeSec * 1000;
    const ageMin = formatAgeMinutes(ageMs);

    ctx.run.setOutput({
      entry: "status-patrol",
      serviceLabel: state.serviceLabel,
      ageMin,
      stale,
    });

    if (stale) {
      await ctx.notify.send({
        title: \`Sync Stale: \${state.serviceLabel}\`,
        body: \`Last sync was \${ageMin} minute(s) ago (threshold: \${Math.round(maxAgeSec / 60)} min).\`,
        level: "warn",
      });
    }

    return {
      status: stale ? "claimed" : "waiting",
      nextRunAfterSec: cooldownSec,
      summary: stale
        ? \`\${state.serviceLabel} stale (\${ageMin}m ago) · alerted\`
        : \`\${state.serviceLabel} fresh (\${ageMin}m ago)\`,
      data: { serviceLabel: state.serviceLabel, ageMin, stale },
    };
  },
});

export default dailySync;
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
    id: DEVICE_VISION_PATROL_MANIFEST.id,
    manifest: DEVICE_VISION_PATROL_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(DEVICE_VISION_PATROL_MANIFEST, null, 2),
      "index.ts": DEVICE_VISION_PATROL_ENTRY,
    },
  },
  {
    id: DEVICE_FORM_HUMAN_HANDOFF_MANIFEST.id,
    manifest: DEVICE_FORM_HUMAN_HANDOFF_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(DEVICE_FORM_HUMAN_HANDOFF_MANIFEST, null, 2),
      "index.ts": DEVICE_FORM_HUMAN_HANDOFF_ENTRY,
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
  {
    id: HEADLESS_AI_FEED_DIGEST_MANIFEST.id,
    manifest: HEADLESS_AI_FEED_DIGEST_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HEADLESS_AI_FEED_DIGEST_MANIFEST, null, 2),
      "index.ts": HEADLESS_AI_FEED_DIGEST_ENTRY,
    },
  },
  {
    id: HEADLESS_SSH_OPS_APPROVAL_MANIFEST.id,
    manifest: HEADLESS_SSH_OPS_APPROVAL_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HEADLESS_SSH_OPS_APPROVAL_MANIFEST, null, 2),
      "index.ts": HEADLESS_SSH_OPS_APPROVAL_ENTRY,
    },
  },
  {
    id: HEADLESS_MULTI_ENTRY_SUITE_MANIFEST.id,
    manifest: HEADLESS_MULTI_ENTRY_SUITE_MANIFEST,
    files: {
      "manifest.json": JSON.stringify(HEADLESS_MULTI_ENTRY_SUITE_MANIFEST, null, 2),
      "utils.ts": HEADLESS_MULTI_ENTRY_SUITE_UTILS,
      "index.ts": HEADLESS_MULTI_ENTRY_SUITE_ENTRY,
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
