import fs from "node:fs";
import path from "node:path";
import { VALID_MODES } from "./constants.mjs";

const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const VALID_PLATFORMS = new Set(["android", "ios", "headless"]);

const id = args
  .find((a, i) => !a.startsWith("-") && args[i - 1] !== "--mode" && args[i - 1] !== "--platforms")
  ?.trim();
const isSuite = args.includes("--suite");
const headlessFlag = args.includes("--headless");
const mode = readArg("--mode") ?? "standard";
const platformsRaw = readArg("--platforms") ?? (headlessFlag ? "headless" : "android,ios");
const platforms = [
  ...new Set(
    platformsRaw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => VALID_PLATFORMS.has(s)),
  ),
];
const isHeadlessOnly = platforms.length === 1 && platforms[0] === "headless";

if (!id || !/^[a-z0-9][a-z0-9._-]*$/.test(id) || platforms.length === 0 || !VALID_MODES.has(mode)) {
  console.error(
    "Usage: npm run new -- <script-id> [--suite] [--headless] [--mode standard|cooldown] [--platforms android,ios,headless]",
  );
  console.error("Examples:");
  console.error("  npm run new -- community.my-checkin");
  console.error("  npm run new -- community.shop-suite --suite --platforms android");
  console.error("  npm run new -- community.api-monitor --headless --mode cooldown");
  process.exit(1);
}

const folderName = id.replace(/^[a-z0-9-]+\./, "");
const author = id.includes(".") ? id.split(".")[0] : "community";
const targetDir = path.join(repoRoot, "scripts", folderName);
if (fs.existsSync(targetDir)) {
  console.error(`Directory already exists: ${targetDir}`);
  process.exit(1);
}

if (isSuite) {
  fs.mkdirSync(path.join(targetDir, "src", "common"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "src", "entries"), { recursive: true });

  if (isHeadlessOnly) {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      `${JSON.stringify(
        {
          id,
          name: `${folderName} Headless Suite`,
          version: "1.0.0",
          entry: "src/index.ts",
          author,
          description:
            "Multi-entry headless suite. Add sub-task entries for the same protocol service under src/entries/.",
          tags: ["suite", "headless"],
          platforms,
          permissions: ["env.read", "env.status", "http.outbound", "kv.rw"],
          envAllowlist: ["API_TOKEN"],
          entries: [
            {
              id: "daily-checkin",
              name: "Daily Check-In",
              exportName: "dailyCheckin",
              description: "Sample headless sub-task entry",
              triggerMode: mode,
              platforms,
              defaultEnabled: true,
              defaultInQueue: mode === "standard",
              params: {
                type: "object",
                properties: {
                  envName: {
                    type: "string",
                    title: "Credential Env Variable Name",
                    placeholder: "e.g. API_TOKEN",
                    default: "API_TOKEN",
                  },
                  endpointUrl: {
                    type: "string",
                    title: "Target Endpoint URL (leave empty for local dry run)",
                    placeholder: "https://api.example.com/v1/checkin",
                    default: "",
                  },
                },
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/common/index.ts"),
      `import type { HeadlessScriptContext, ScriptEnvEntry } from "@pilot/script-sdk";

export async function loadActiveCredentials(
  ctx: HeadlessScriptContext,
  envName: string,
): Promise<ScriptEnvEntry[]> {
  const entries = await ctx.env.list(envName);
  ctx.log.info("Loaded environment credentials", { envName, count: entries.length });
  return entries;
}
`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/entries/daily-checkin.ts"),
      `import { defineHeadlessScript } from "@pilot/script-sdk";
import { loadActiveCredentials } from "../common/index.js";

interface CheckinParams extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
}

export const dailyCheckin = defineHeadlessScript<CheckinParams>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const endpoint = ctx.params.endpointUrl?.trim() ?? "";
    const credentials = await loadActiveCredentials(ctx, envName);

    if (!endpoint) {
      ctx.log.decide("Skip outbound request", "endpointUrl is not configured; running local dry run", {
        targetKind: ctx.run.targetKind,
        targetId: ctx.run.targetId,
        credentialCount: credentials.length,
      });
      return {
        status: "done",
        summary: \`Local dry run complete (loaded \${credentials.length} \${envName} credential(s))\`,
      };
    }

    if (credentials.length === 0) {
      return {
        status: "skipped",
        reason: \`No active credentials found for env \${envName}\`,
      };
    }

    const session = ctx.http.createSession();
    let okCount = 0;
    let expiredCount = 0;

    for (const cred of credentials) {
      if (ctx.signal.aborted) {
        return { status: "skipped", reason: "Aborted by signal" };
      }
      const res = await session.fetch(endpoint, {
        method: "POST",
        headers: { Authorization: \`Bearer \${cred.value}\` },
        retries: 1,
      });
      if (res.status === 401 || res.status === 403) {
        expiredCount += 1;
        await ctx.env.markStatus(cred.id, "expired", \`HTTP \${res.status} credential expired\`);
      } else if (res.ok) {
        okCount += 1;
        await ctx.env.markStatus(cred.id, "active");
      }
    }

    return {
      status: expiredCount > 0 && okCount === 0 ? "blocked" : "done",
      summary: \`Processed \${credentials.length} account(s): \${okCount} succeeded, \${expiredCount} expired\`,
      data: { total: credentials.length, okCount, expiredCount },
    };
  },
});
`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/index.ts"),
      `export { dailyCheckin } from "./entries/daily-checkin.js";
export { dailyCheckin as default } from "./entries/daily-checkin.js";
`,
    );
  } else {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      `${JSON.stringify(
        {
          id,
          name: `${folderName} Suite`,
          version: "1.0.0",
          entry: "src/index.ts",
          author,
          description:
            "Multi-entry app suite. Add sub-task entries for the same app under src/entries/.",
          targetApp: {
            id: folderName.replace(/-suite$/, ""),
            name: folderName,
            androidPkg: platforms.includes("android") ? "com.example.app" : undefined,
            iosBundleId: platforms.includes("ios") ? "com.example.app" : undefined,
          },
          tags: ["suite"],
          platforms,
          permissions: ["device.read", "device.input", "ocr.read", "kv.rw"],
          entries: [
            {
              id: "daily-checkin",
              name: "Daily Check-In",
              exportName: "dailyCheckin",
              description: "Sample sub-task entry",
              triggerMode: mode,
              platforms,
              defaultEnabled: true,
              defaultInQueue: mode === "standard",
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/common/index.ts"),
      `import type { ScriptContext } from "@pilot/script-sdk";

export const TARGET_PACKAGE = "com.example.app";

export async function ensureAppReady(ctx: ScriptContext): Promise<void> {
  const current = await ctx.device.currentApp();
  if (current !== TARGET_PACKAGE) {
    ctx.log.act("Launch target app", \`foreground app is \${current || "launcher"}\`, {
      TARGET_PACKAGE,
    });
    await ctx.device.app.start(TARGET_PACKAGE);
    await ctx.sleep(1500);
  }
}
`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/entries/daily-checkin.ts"),
      `import { defineScript } from "@pilot/script-sdk";
import { ensureAppReady } from "../common/index.js";

export const dailyCheckin = defineScript({
  async run(ctx) {
    await ensureAppReady(ctx);
    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.decide("Screen scan complete", "read current UI hierarchy and OCR nodes", {
      nodeCount: snap.nodes.length,
    });
    return {
      status: "done",
      summary: \`Check-in scan complete (\${snap.nodes.length} text node(s) detected)\`,
    };
  },
});
`,
    );

    fs.writeFileSync(
      path.join(targetDir, "src/index.ts"),
      `export { dailyCheckin } from "./entries/daily-checkin.js";
export { dailyCheckin as default } from "./entries/daily-checkin.js";
`,
    );
  }
} else {
  fs.mkdirSync(targetDir, { recursive: true });

  if (isHeadlessOnly) {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      `${JSON.stringify(
        {
          id,
          name: folderName,
          version: "1.0.0",
          entry: "index.ts",
          author,
          description: "Headless single-file script template",
          tags: ["single-file", "headless"],
          triggerMode: mode,
          platforms,
          permissions: ["env.read", "env.status", "http.outbound", "kv.rw"],
          envAllowlist: ["API_TOKEN"],
          params: {
            type: "object",
            properties: {
              envName: {
                type: "string",
                title: "Credential Env Variable Name",
                placeholder: "e.g. API_TOKEN",
                default: "API_TOKEN",
              },
              endpointUrl: {
                type: "string",
                title: "Target Endpoint URL (leave empty for local dry run)",
                placeholder: "https://api.example.com/v1/status",
                default: "",
              },
              dryRun: {
                type: "boolean",
                title: "Dry Run Mode (skip mutating requests)",
                default: false,
              },
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(targetDir, "index.ts"),
      `import { defineHeadlessScript } from "@pilot/script-sdk";

interface ScriptParams extends Record<string, unknown> {
  envName?: string;
  endpointUrl?: string;
  dryRun?: boolean;
}

export default defineHeadlessScript<ScriptParams>({
  async run(ctx) {
    const envName = (ctx.params.envName || "API_TOKEN").trim();
    const endpoint = ctx.params.endpointUrl?.trim() ?? "";
    const credentials = await ctx.env.list(envName);
    const requestId = ctx.crypto.randomUUID();

    ctx.log.info("Headless script started", {
      targetKind: ctx.run.targetKind,
      targetId: ctx.run.targetId,
      dryRun: ctx.run.dryRun,
      envName,
      credentialCount: credentials.length,
      requestId,
    });

    if (!endpoint || ctx.params.dryRun || ctx.run.dryRun) {
      ctx.log.decide("Skip outbound request", "endpointUrl is not configured or dryRun is enabled");
      return {
        status: "done",
        summary: \`Local dry run complete (loaded \${credentials.length} \${envName} credential(s))\`,
        data: { envName, credentialCount: credentials.length, requestId },
      };
    }

    const session = ctx.http.createSession({
      headers: { "X-Request-Id": requestId },
    });
    const res = await session.fetch(endpoint, { method: "GET", retries: 1 });
    await ctx.store.set("lastStatus", res.status, { ttlSec: 86400 });

    return {
      status: res.ok ? "done" : "blocked",
      summary: \`HTTP \${res.status} · \${endpoint}\`,
      data: { status: res.status, ok: res.ok },
    };
  },
});
`,
    );
  } else {
    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      `${JSON.stringify(
        {
          id,
          name: folderName,
          version: "1.0.0",
          entry: "index.ts",
          author,
          description: "Single-file script template",
          tags: ["single-file"],
          triggerMode: mode,
          platforms,
          permissions: ["device.read", "ocr.read"],
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(targetDir, "index.ts"),
      `import { defineScript } from "@pilot/script-sdk";

export default defineScript({
  async run(ctx) {
    const dev = await ctx.device.info();
    ctx.log.info("Script started", { deviceId: dev.deviceId, platform: dev.platform });

    const snap = await ctx.screen.read({ source: "auto" });
    ctx.log.decide("Screen read complete", "captured hybrid screen snapshot", {
      nodeCount: snap.nodes.length,
    });

    return {
      status: "done",
      summary: \`Detected text nodes: \${snap.nodes.length}\`,
    };
  },
});
`,
    );
  }
}

const relDir = path.relative(repoRoot, targetDir);
const kindLabel = `${isHeadlessOnly ? "headless " : ""}${isSuite ? "multi-entry suite" : "single-file script"}`;
console.log(`Created script template (${kindLabel}): ${relDir}`);
console.log("Next steps:");
if (isHeadlessOnly) {
  console.log(`  1. Run locally in headless mode: npm run dev:run -- ${relDir} --headless`);
  console.log(`  2. Push & dry-run remotely:      npm run dev:push -- ${relDir} --headless --dry-run`);
  console.log("  3. Validate, typecheck & build:  npm run check");
} else {
  console.log(`  1. Run locally with mock device: npm run dev:run -- ${relDir}`);
  console.log("  2. Validate, typecheck & build:  npm run check");
}
