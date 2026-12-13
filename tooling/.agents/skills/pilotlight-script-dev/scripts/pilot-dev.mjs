import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const LFH_SIGNATURE = 0x04034b50;
const CD_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawData =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : Buffer.from(entry.content);
    const checksum = zlib.crc32(rawData);
    const compressed = rawData.length > 0 ? zlib.deflateRawSync(rawData) : rawData;
    const useDeflate = compressed.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : rawData;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(LFH_SIGNATURE, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, payload);

    const unixMode = 0o100644;
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(CD_SIGNATURE, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE((unixMode << 16) >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function parseCli(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") continue;
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
    } else if (token === "-h") {
      flags.set("help", true);
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`Pilotlight live script debugging CLI (pilot-dev.mjs)

Environment variables:
  PILOT_URL    Control plane base URL (default: http://127.0.0.1:8765, override with --url)
  PILOT_TOKEN  Bearer API token (override with --token)

Commands:
  devices
      List registered devices and lease status.

  health <deviceId>
      Check ADB/Swipt and on-device OCR connectivity for a device.

  inspect <deviceId> [--source auto|tree|ocr|full] [--out <file>] [--no-screenshot]
      Capture a live screenshot and UI/OCR nodes matching ctx.screen.read().

  push <scriptDir> (--device <deviceId> | --headless) [--entry <entryId>] [--params '<json>'] [--dry-run] [--no-wait] [--force] [--timeout 120]
      Bundle a script into a ZIP, hot-install it onto Pilotlight, and run it immediately
      (supports --device or --headless; omit target for headless-only scripts).
      Waits for completion by default and prints decision logs.

  logs <runId> [--evidence] [--debug] [--level <a,b>] [--kind <a,b>] [--grep <text>] [--format text|json|jsonl] [--limit 200]
      View structured logs for a run (--evidence includes UI/OCR screen snapshots).

  stop <runId>
      Stop a running task.`);
}

async function apiFetch(baseUrl, token, reqPath, init = {}) {
  const headers = new Headers(init.headers);
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${baseUrl}${reqPath}`, { ...init, headers });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const err = new Error(
      json?.message || json?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`,
    );
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return { status: res.status, text, json };
}

async function cmdDevices(baseUrl, token) {
  const { json } = await apiFetch(baseUrl, token, "/api/devices");
  const items = json?.items ?? [];
  if (items.length === 0) {
    console.log(
      "No registered devices found. Scan or add a device in the console under Devices & Cast.",
    );
    return;
  }
  console.log(`Found ${items.length} registered device(s) (${baseUrl}):`);
  for (const dev of items) {
    const leaseText = dev.lease
      ? `busy (${dev.lease.ownerLabel}, run=${dev.lease.runId})`
      : "idle";
    console.log(
      `  - ${dev.deviceId}  [${dev.platform}]  name=${dev.name}  addr=${dev.transportAddr}  enabled=${dev.enabled}  lease=${leaseText}`,
    );
  }
}

async function cmdHealth(baseUrl, token, deviceId) {
  if (!deviceId) {
    throw new Error("Missing <deviceId>");
  }
  const { json } = await apiFetch(
    baseUrl,
    token,
    `/api/devices/${encodeURIComponent(deviceId)}/health`,
  );
  console.log(JSON.stringify(json, null, 2));
}

async function cmdInspect(baseUrl, token, deviceId, flags) {
  if (!deviceId) {
    throw new Error("Missing <deviceId>");
  }
  const source = typeof flags.get("source") === "string" ? flags.get("source") : "auto";
  const noScreenshot = Boolean(flags.get("no-screenshot"));
  const outFlag = typeof flags.get("out") === "string" ? flags.get("out") : undefined;

  const res = await apiFetch(
    baseUrl,
    token,
    `/api/devices/${encodeURIComponent(deviceId)}/inspect`,
    {
      method: "POST",
      body: JSON.stringify({ source, includeScreenshot: !noScreenshot }),
    },
  );
  const data = res.json;

  let savedShotPath;
  if (!noScreenshot && data?.screenshotBase64) {
    const ext = data.screenshotMime === "image/png" ? "png" : "jpg";
    const safeId = deviceId.replace(/[^a-zA-Z0-9._-]+/g, "_");
    savedShotPath = outFlag
      ? path.resolve(process.cwd(), outFlag)
      : path.join(os.tmpdir(), `pilot-inspect-${safeId}-${Date.now()}.${ext}`);
    fs.mkdirSync(path.dirname(savedShotPath), { recursive: true });
    fs.writeFileSync(savedShotPath, Buffer.from(data.screenshotBase64, "base64"));
  }

  console.log(`Device: ${data.deviceId} (${data.platform ?? "android"})`);
  console.log(
    `Foreground app: ${data.packageName || "(unknown)"}  |  Resolution: ${data.width}x${data.height}  |  Source: ${data.requestedSource} -> ${data.source} (${data.backend}, ${data.latencyMs}ms)`,
  );
  if (savedShotPath) {
    console.log(`Screenshot saved: ${savedShotPath}`);
  }
  const nodes = data.nodes ?? [];
  console.log(`Detected nodes (${nodes.length}):`);
  for (const [idx, n] of nodes.slice(0, 60).entries()) {
    const attrs = [
      n.source,
      n.clickable ? "clickable" : null,
      n.resourceId ? `id=${n.resourceId}` : null,
      n.contentDesc ? `desc=${n.contentDesc}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(`  [${idx}] "${n.text}" @ (${n.center?.x ?? 0}, ${n.center?.y ?? 0}) [${attrs}]`);
  }
  if (nodes.length > 60) {
    console.log(`  ... ${nodes.length - 60} more node(s) omitted`);
  }
}

async function cmdPush(baseUrl, token, scriptDirArg, flags) {
  if (!scriptDirArg) {
    throw new Error("Missing <scriptDir>");
  }
  const deviceId = typeof flags.get("device") === "string" ? flags.get("device").trim() : "";
  const headlessFlag = Boolean(flags.get("headless"));
  if (headlessFlag && deviceId) {
    throw new Error("Conflicting flags: --headless and --device cannot be used together");
  }
  const scriptDir = path.resolve(process.cwd(), scriptDirArg);
  const manifestPath = path.join(scriptDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entryFile = path.resolve(scriptDir, manifest.entry || "index.ts");
  if (!fs.existsSync(entryFile)) {
    throw new Error(`Entry file not found: ${entryFile}`);
  }

  const entryId = typeof flags.get("entry") === "string" ? flags.get("entry").trim() : undefined;
  const matchedEntry =
    entryId && Array.isArray(manifest.entries)
      ? manifest.entries.find((e) => e.id === entryId || e.exportName === entryId)
      : undefined;
  const effectivePlatforms = matchedEntry?.platforms ?? manifest.platforms;
  const isHeadlessOnly =
    Array.isArray(effectivePlatforms) &&
    effectivePlatforms.length === 1 &&
    effectivePlatforms[0] === "headless";
  const isHeadless = headlessFlag || (!deviceId && isHeadlessOnly);

  if (!isHeadless && !deviceId) {
    throw new Error(
      "Specify a target device with --device <deviceId>, or pass --headless for headless scripts",
    );
  }
  if (
    isHeadless &&
    Array.isArray(effectivePlatforms) &&
    effectivePlatforms.length > 0 &&
    !effectivePlatforms.includes("headless")
  ) {
    throw new Error(
      `Script platforms (${effectivePlatforms.join(", ")}) do not support headless mode`,
    );
  }

  if (!isHeadless) {
    // Check whether the target device is registered and not leased by another run
    const devList = await apiFetch(baseUrl, token, "/api/devices");
    const targetDev = (devList.json?.items ?? []).find((d) => d.deviceId === deviceId);
    if (!targetDev) {
      throw new Error(`Device not registered on server: ${deviceId}`);
    }
    if (targetDev.lease && !flags.get("force")) {
      throw new Error(
        `Device ${deviceId} is currently leased by ${targetDev.lease.ownerLabel} (run=${targetDev.lease.runId}). Wait for it to finish or pass --force to override.`,
      );
    }
  }

  const built = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    charset: "utf8",
    external: ["@pilot/script-sdk", "node:*"],
    write: false,
    logLevel: "silent",
  });
  const code = built.outputFiles?.[0]?.text;
  if (!code) {
    throw new Error(`esbuild produced no output for: ${entryFile}`);
  }

  const pkgManifest = { ...manifest, entry: "index.mjs" };
  const zipEntries = [
    { name: "manifest.json", content: `${JSON.stringify(pkgManifest, null, 2)}\n` },
    { name: "index.mjs", content: code },
  ];
  const assetsDir = path.join(scriptDir, "assets");
  if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
    const walkAssets = (currentDir) => {
      for (const item of fs.readdirSync(currentDir, { withFileTypes: true })) {
        if (item.name.startsWith(".")) continue;
        const full = path.join(currentDir, item.name);
        if (item.isDirectory()) {
          walkAssets(full);
        } else if (item.isFile()) {
          const rel = path.relative(scriptDir, full).split(path.sep).join("/");
          zipEntries.push({ name: rel, content: fs.readFileSync(full) });
        }
      }
    };
    walkAssets(assetsDir);
  }
  const zipBuf = createZipBuffer(zipEntries);

  const installRes = await apiFetch(baseUrl, token, "/api/scripts/install-zip", {
    method: "POST",
    body: JSON.stringify({ zipBase64: zipBuf.toString("base64") }),
  });
  const upgraded = installRes.json?.upgraded;
  console.log(
    `[push] ${upgraded ? "Upgraded" : "Installed"} ${manifest.id}@${manifest.version} -> ${baseUrl} (ZIP=${(zipBuf.byteLength / 1024).toFixed(1)} KiB)`,
  );

  const rawParams = typeof flags.get("params") === "string" ? flags.get("params") : "{}";
  const parsedParams = JSON.parse(rawParams);
  const dryRun = Boolean(flags.get("dry-run")) || parsedParams.dryRun === true;

  const runRes = await apiFetch(
    baseUrl,
    token,
    `/api/scripts/${encodeURIComponent(manifest.id)}/run`,
    {
      method: "POST",
      body: JSON.stringify({
        targetKind: isHeadless ? "headless" : "device",
        targetId: isHeadless ? "headless:default" : deviceId,
        entryId,
        dryRun,
        params: parsedParams,
      }),
    },
  );
  const runId = runRes.json?.item?.runId;
  console.log(
    `[run]  Dispatched${isHeadless ? " headless" : ""} run: runId=${runId} ${isHeadless ? "target=headless:default" : `device=${deviceId}`}${entryId ? ` entry=${entryId}` : ""}${dryRun ? " [dry-run]" : ""}`,
  );

  if (flags.get("no-wait") || !runId) {
    return;
  }

  const timeoutSec = Math.max(5, Number(flags.get("timeout") ?? 120) || 120);
  const deadline = Date.now() + timeoutSec * 1000;
  let finalRun;
  while (Date.now() < deadline) {
    const detail = await apiFetch(baseUrl, token, `/api/runs/${encodeURIComponent(runId)}`);
    finalRun = detail.json?.item;
    if (finalRun && finalRun.status !== "running" && finalRun.status !== "queued") {
      break;
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  const logs = await apiFetch(
    baseUrl,
    token,
    `/api/logs/tail?runId=${encodeURIComponent(runId)}&evidence=1&limit=200`,
  );
  console.log("\n=== Decision Logs & Evidence ===");
  console.log(logs.text.trimEnd());
  if (finalRun) {
    console.log("\n=== Execution Result ===");
    console.log(
      JSON.stringify(
        {
          runId: finalRun.runId,
          status: finalRun.status,
          summary: finalRun.summary,
        },
        null,
        2,
      ),
    );
    if (finalRun.status !== "success") {
      process.exitCode = 1;
    }
  } else {
    console.warn(
      `[warn] Run did not finish within ${timeoutSec}s. Inspect with \`logs ${runId}\` or abort with \`stop ${runId}\`.`,
    );
  }
}

async function cmdLogs(baseUrl, token, runId, flags) {
  if (!runId) {
    throw new Error("Missing <runId>");
  }
  const params = new URLSearchParams();
  params.set("runId", runId);
  const limit = Number(flags.get("limit") ?? 200) || 200;
  params.set("limit", String(limit));
  if (flags.get("evidence")) params.set("evidence", "1");
  if (flags.get("debug")) params.set("includeDebug", "1");
  const levels = typeof flags.get("level") === "string" ? flags.get("level").trim() : "";
  if (levels) params.set("levels", levels);
  const kinds = typeof flags.get("kind") === "string" ? flags.get("kind").trim() : "";
  if (kinds) params.set("kinds", kinds);
  const grep = typeof flags.get("grep") === "string" ? flags.get("grep").trim() : "";
  if (grep) params.set("grep", grep);
  const format = typeof flags.get("format") === "string" ? flags.get("format").trim() : "";
  if (format) params.set("format", format);
  const { text } = await apiFetch(baseUrl, token, `/api/logs/tail?${params.toString()}`);
  console.log(text);
}

async function cmdStop(baseUrl, token, runId) {
  if (!runId) {
    throw new Error("Missing <runId>");
  }
  const { json } = await apiFetch(baseUrl, token, `/api/runs/${encodeURIComponent(runId)}/stop`, {
    method: "POST",
    body: JSON.stringify({ reason: "Stopped by pilot-dev CLI" }),
  });
  console.log(JSON.stringify(json, null, 2));
}

function loadLocalEnv(cwd = process.cwd()) {
  const fileValues = new Map();
  for (const filename of [".env", ".env.local"]) {
    const filePath = path.join(cwd, filename);
    if (!fs.existsSync(filePath)) continue;
    for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eqIdx = cleaned.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!val) continue;
      fileValues.set(key, val);
    }
  }
  for (const [key, val] of fileValues) {
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadLocalEnv(process.cwd());

const { positional, flags } = parseCli(process.argv.slice(2));
const cmd = positional[0];
if (!cmd || cmd === "help" || flags.get("help")) {
  printHelp();
  process.exit(0);
}

const baseUrl = String(
  flags.get("url") || process.env.PILOT_URL || "http://127.0.0.1:8765",
).replace(/\/+$/, "");
const token =
  typeof flags.get("token") === "string"
    ? flags.get("token")
    : (process.env.PILOT_TOKEN ?? process.env.PILOT_API_TOKEN);

try {
  switch (cmd) {
    case "devices":
      await cmdDevices(baseUrl, token);
      break;
    case "health":
      await cmdHealth(baseUrl, token, positional[1]);
      break;
    case "inspect":
      await cmdInspect(baseUrl, token, positional[1], flags);
      break;
    case "push":
      await cmdPush(baseUrl, token, positional[1], flags);
      break;
    case "logs":
      await cmdLogs(baseUrl, token, positional[1], flags);
      break;
    case "stop":
      await cmdStop(baseUrl, token, positional[1]);
      break;
    default:
      console.error(`Unknown subcommand: ${cmd}`);
      printHelp();
      process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
