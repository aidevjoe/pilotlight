import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_HEADLESS_POOL_ID,
  DEFAULT_SERVER_URL,
  formatLogEventText,
  isHeadlessTargetId,
  LOG_KINDS,
  LOG_LEVELS,
  type LogKind,
  type LogLevel,
  type ScannedDevice,
  type TargetKind,
} from "@pilot/contracts";
import { NotificationService } from "@pilot/core";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  DeviceGateway,
  OCR_TCP_PORT,
  OcrServiceManager,
  resolveDefaultAssetsDir,
  ScreenReader,
  TcpOcrClient,
  verifyAssets,
} from "@pilot/device-gateway";
import { createControlPlaneContext, resolveRuntimeMode } from "@pilot/server";
import {
  AdminAuthRepository,
  DeviceRepository,
  NotificationRepository,
  RunRepository,
  ScriptRepository,
  SqliteDatabase,
} from "@pilot/storage";
import { PilotMcpServer } from "./mcp-server.js";

const VALID_LEVELS = new Set<string>(LOG_LEVELS);
const VALID_KINDS = new Set<string>(LOG_KINDS);

function readFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function defaultDbPath(): string {
  const runtimeDir =
    process.env.PILOT_RUNTIME_DIR?.trim() || path.resolve(process.cwd(), ".runtime");
  return path.join(runtimeDir, "pilotlight.sqlite");
}

function printUsage(): void {
  console.log(`pilot CLI

Usage:
  pilot assets:verify [--assets-dir <dir>]
  pilot auth:reset-password (--password <newPass> | --password-stdin) [--username <name>] [--db <path>]
  pilot devices:scan  [--db <path>]
  pilot doctor        --device <id-or-addr> [--db <path>] [--assets-dir <dir>]
  pilot logs          [--db <path>] [--run <id>] [--target <id> | --device <id> | --headless] [--level <a,b>] [--kind <a,b>] [--debug] [--grep <text>] [--since <seq>] [--limit <n>] [--evidence]
  pilot mcp           [--url <serverUrl>] [--token <bearerToken>]
  pilot notify:test   --channel <id> [--message <text>] [--db <path>]
  pilot run           (--target <id> | --device <id> | --headless) [--script <scriptId[:entryId]>] [--dry-run] [--db <path>]
  pilot status        [--db <path>] [--assets-dir <dir>]`);
}

async function cmdRun(args: string[]): Promise<number> {
  const targetFlag = readFlag(args, "--target")?.trim();
  const deviceId = readFlag(args, "--device")?.trim();
  const headless = hasFlag(args, "--headless");
  const specifiedCount = Number(Boolean(targetFlag)) + Number(Boolean(deviceId)) + Number(headless);
  if (specifiedCount > 1) {
    console.error(
      "Conflicting arguments: --target, --device, and --headless cannot be used together",
    );
    return 2;
  }
  if (specifiedCount === 0) {
    console.error("Missing required argument: --target <id>, --device <id>, or --headless");
    return 2;
  }
  let targetKind: TargetKind;
  let targetId: string;
  if (targetFlag) {
    targetKind = isHeadlessTargetId(targetFlag) ? "headless" : "device";
    targetId = targetFlag;
  } else if (headless) {
    targetKind = "headless";
    targetId = DEFAULT_HEADLESS_POOL_ID;
  } else {
    targetKind = "device";
    targetId = deviceId as string;
  }
  const isHeadlessRun = targetKind === "headless";
  const scriptTargetRaw = readFlag(args, "--script");
  const dryRun = hasFlag(args, "--dry-run");
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();

  const db = new SqliteDatabase(dbPath);
  let ctx: ReturnType<typeof createControlPlaneContext> | undefined;
  try {
    ctx = createControlPlaneContext({
      db,
      mode: isHeadlessRun ? "headless" : "full",
      runtimeDir: path.dirname(path.resolve(dbPath)),
      ...(isHeadlessRun ? {} : { platformAdapter: new CompositePlatformAdapter() }),
      assetsDir,
    });
    const unsubscribe = ctx.eventBus.on("log", (evt) => {
      console.log(formatLogEventText(evt, { includeSeq: false }));
    });
    try {
      const target = scriptTargetRaw?.trim();
      let runId: string;
      if (target) {
        const cleanTarget = target.startsWith("script:") ? target.slice(7) : target;
        const colonIdx = cleanTarget.indexOf(":");
        const scriptId = colonIdx >= 0 ? cleanTarget.slice(0, colonIdx) : cleanTarget;
        const entryId = colonIdx >= 0 ? cleanTarget.slice(colonIdx + 1) : undefined;
        const summary = await ctx.runManager.startScriptRun({
          targetKind,
          targetId,
          scriptId,
          entryId,
          dryRun,
        });
        runId = summary.runId;
      } else {
        const summary = await ctx.runManager.startQueueRun({
          targetKind,
          targetId,
          dryRun,
        });
        runId = summary.runId;
      }

      await ctx.runManager.waitForRun(runId);
      const record = ctx.runRepo.getRun(runId);
      console.log(
        `Run finished: status=${record?.status ?? "unknown"} label=${record?.label ?? runId}`,
      );
      return record?.status === "success" ? 0 : 1;
    } finally {
      unsubscribe();
    }
  } finally {
    await ctx?.deviceModule?.close();
    db.close();
  }
}

async function cmdAssetsVerify(args: string[]): Promise<number> {
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();
  const report = await verifyAssets(assetsDir);
  console.log(`Assets directory: ${report.assetsDir}`);
  for (const item of report.items) {
    const mark = item.ok ? "PASS" : "FAIL";
    const sizeInfo = item.actualSize !== undefined ? `${item.actualSize}B` : "missing";
    const hashPreview = item.actualSha256 ? item.actualSha256.slice(0, 12) : "n/a";
    console.log(
      `[${mark}] ${item.filename.padEnd(18)} v=${item.version.padEnd(8)} size=${sizeInfo.padEnd(10)} sha256=${hashPreview}${item.reason ? ` (${item.reason})` : ""}`,
    );
  }
  return report.allValid ? 0 : 1;
}

function cmdResetPassword(args: string[]): number {
  const useStdin = hasFlag(args, "--password-stdin");
  const flagPassword = readFlag(args, "--password");
  if (useStdin && flagPassword !== undefined) {
    console.error("Conflicting arguments: --password and --password-stdin cannot be used together");
    return 2;
  }
  const newPassword = useStdin ? readFileSync(0, "utf8").replace(/[\r\n]+$/, "") : flagPassword;
  if (!newPassword) {
    console.error(
      "Missing password: use --password-stdin (recommended) or --password <newPass> (8-128 characters)",
    );
    return 2;
  }
  const username = readFlag(args, "--username");
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const db = new SqliteDatabase(dbPath);
  try {
    const repo = new AdminAuthRepository(db);
    const admin = repo.resetPassword(newPassword, username);
    console.log(
      `Admin password reset for user "${admin.username}"; all existing login sessions have been revoked.`,
    );
    return 0;
  } catch (err) {
    console.error(`Password reset failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    db.close();
  }
}

async function cmdDevicesScan(args: string[]): Promise<number> {
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const db = new SqliteDatabase(dbPath);
  try {
    const deviceRepo = new DeviceRepository(db);
    const platform = new CompositePlatformAdapter();
    let scanned: ScannedDevice[] = [];
    try {
      scanned = await platform.scanDevices();
    } catch (error) {
      console.log(
        `Device scan skipped or unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }

    if (scanned.length === 0) {
      console.log("No Android/iOS devices detected.");
      return 0;
    }

    console.log(`Detected ${scanned.length} device(s):`);
    for (const dev of scanned) {
      const resolvedId =
        deviceRepo.resolveDeviceId(dev.transportAddr, {
          platform: dev.platform,
          hardwareSerial: dev.hardwareSerial,
        }) ?? "(unregistered)";
      console.log(
        `- [${dev.platform}] ${dev.transportAddr.padEnd(24)} state=${dev.state.padEnd(12)} deviceId=${resolvedId} ${dev.info}`,
      );
    }
    return 0;
  } finally {
    db.close();
  }
}

function cmdLogs(args: string[]): number {
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const runId = readFlag(args, "--run");
  const targetFlag = readFlag(args, "--target")?.trim();
  const deviceId = readFlag(args, "--device")?.trim();
  const headless = hasFlag(args, "--headless");
  const specifiedCount = Number(Boolean(targetFlag)) + Number(Boolean(deviceId)) + Number(headless);
  if (specifiedCount > 1) {
    console.error(
      "Conflicting arguments: --target, --device, and --headless cannot be used together",
    );
    return 2;
  }
  const targetKind: TargetKind | undefined = targetFlag
    ? isHeadlessTargetId(targetFlag)
      ? "headless"
      : "device"
    : headless
      ? "headless"
      : deviceId
        ? "device"
        : undefined;
  const targetId = targetFlag ?? (headless ? undefined : deviceId);
  const grep = readFlag(args, "--grep");
  const levelsArg = readFlag(args, "--level");
  const kindsArg = readFlag(args, "--kind");
  const includeDebug = hasFlag(args, "--debug");
  const sinceRaw = readFlag(args, "--since");
  const limitRaw = readFlag(args, "--limit");
  const includeEvidence = hasFlag(args, "--evidence");

  const levels = levelsArg
    ? (levelsArg
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => VALID_LEVELS.has(s)) as LogLevel[])
    : undefined;
  const kinds = kindsArg
    ? (kindsArg
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => VALID_KINDS.has(s)) as LogKind[])
    : undefined;
  const sinceSeq = sinceRaw !== undefined ? Number(sinceRaw) : undefined;
  const limit = limitRaw !== undefined ? Number(limitRaw) : 200;

  const db = new SqliteDatabase(dbPath);
  try {
    const runRepo = new RunRepository(db);
    const validSince = sinceSeq !== undefined && Number.isFinite(sinceSeq) ? sinceSeq : undefined;
    const filter = {
      runId,
      targetKind,
      targetId,
      grep,
      levels: levels && levels.length > 0 ? levels : undefined,
      kinds: kinds && kinds.length > 0 ? kinds : undefined,
      includeDebug,
      limit: Number.isFinite(limit) ? limit : 200,
      includeEvidence,
    };
    const page =
      validSince !== undefined
        ? runRepo.queryEventsPage({ ...filter, sinceSeq: validSince, order: "asc" })
        : runRepo.tailEvents(filter);

    if (page.items.length === 0) {
      console.log("No matching log events found.");
      return 0;
    }

    const lastSeq = page.lastSeq ?? 0;
    console.log(
      `# ${page.items.length}/${page.totalCount} log event(s)${page.hasMore ? " (more available)" : ""} (continue with --since ${lastSeq})`,
    );
    for (const evt of page.items) {
      console.log(formatLogEventText(evt, { includeSeq: true, includeMeta: includeEvidence }));
      if (includeEvidence && evt.screen) {
        console.log(
          `      screen frame#${evt.screen.frameSeq} (${evt.screen.packageName}, ${evt.screen.source}, ${evt.screen.screenSize}, ${evt.screen.nodeCount} nodes)`,
        );
      }
    }
    return 0;
  } finally {
    db.close();
  }
}

async function cmdNotifyTest(args: string[]): Promise<number> {
  const channelId = readFlag(args, "--channel");
  if (!channelId) {
    console.error("Missing required argument: --channel <id>");
    return 2;
  }
  const message = readFlag(args, "--message") ?? "pilotlight CLI test notification";
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();

  const db = new SqliteDatabase(dbPath);
  try {
    const service = new NotificationService({
      notificationRepo: new NotificationRepository(db),
    });
    const log = await service.sendTest(channelId, message);
    console.log(
      `Notification result: status=${log.status} channel=${log.channelId}${log.errorMessage ? ` err=${log.errorMessage}` : ""}`,
    );
    return log.status === "sent" ? 0 : 1;
  } finally {
    db.close();
  }
}

async function cmdStatus(args: string[]): Promise<number> {
  const mode = resolveRuntimeMode(process.env.PILOT_MODE);
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();
  const db = new SqliteDatabase(dbPath);
  try {
    const deviceRepo = new DeviceRepository(db);
    const devices = deviceRepo.list();
    const scripts = new ScriptRepository(db).list();

    console.log("=== pilotlight status ===");
    console.log(`Mode               : ${mode}`);
    console.log(`Node version       : ${process.version}`);
    console.log(`SQLite database    : ${dbPath}`);
    console.log(`Registered devices : ${devices.length}`);
    console.log(`Installed scripts  : ${scripts.length}`);
    if (mode === "headless") {
      console.log("Device assets      : skipped (headless mode)");
      return 0;
    }
    const assetReport = await verifyAssets(assetsDir);
    console.log(
      `Device assets      : ${assetReport.allValid ? "all valid" : "issues detected"} (${assetReport.items.length} items)`,
    );
    return assetReport.allValid ? 0 : 1;
  } finally {
    db.close();
  }
}

async function cmdDoctor(args: string[]): Promise<number> {
  const target = readFlag(args, "--device");
  if (!target) {
    console.error("Missing required argument: --device <id-or-addr>");
    return 2;
  }
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();
  const db = new SqliteDatabase(dbPath);
  const gateway = new DeviceGateway();

  try {
    const rec = new DeviceRepository(db).getById(target);
    const deviceId = rec?.deviceId ?? target;
    const transportAddr = rec?.transportAddr ?? target;

    const platform = new AndroidPlatformAdapter();
    const ensured = await platform.ensureConnected(transportAddr);
    const stableKey = await platform.probeStableKey(ensured.transportAddr);
    const power = await platform.readPowerState(ensured.transportAddr);

    console.log(`=== Device diagnostics (${deviceId} @ ${ensured.transportAddr}) ===`);
    console.log(`ADB state     : ${ensured.state} (stableKey=${stableKey || "unknown"})`);
    console.log(
      `Power/Lock    : wake=${power.wakefulness} awake=${power.isAwake} keyguard=${String(power.isKeyguardShowing)} display=${String(power.displayState)}`,
    );

    const t0 = Date.now();
    const device = await platform.connect(deviceId, ensured.transportAddr);
    const u2Ms = Date.now() - t0;
    const size = await device.getDisplaySize();
    const pkg = await device.currentApp();

    const dumpT0 = Date.now();
    const xml = await device.dumpHierarchy();
    const dumpMs = Date.now() - dumpT0;

    const shotT0 = Date.now();
    const img = await device.screenshot();
    const shotMs = Date.now() - shotT0;

    console.log(
      `u2.jar ready  : ${u2Ms}ms · ${size.width}x${size.height} · pkg=${pkg} · xml=${xml.length}B(${dumpMs}ms) · jpg=${img.byteLength}B(${shotMs}ms)`,
    );

    const ocrManager = new OcrServiceManager({
      apkPath: path.join(assetsDir, "android-agent.apk"),
      tcpPort: OCR_TCP_PORT,
    });
    const ocrHost = await ocrManager.ensureRunning(deviceId, ensured.transportAddr);
    const ocr = new TcpOcrClient({
      host: ocrHost,
      port: OCR_TCP_PORT,
      onRestart: async () => {
        await ocrManager.restart(deviceId, ensured.transportAddr);
        return true;
      },
    });
    gateway.registerAdapter(device, { ocr });

    const ocrT0 = Date.now();
    const ocrResult = await ocr.recognize(img, { width: size.width, height: size.height });
    const ocrMs = Date.now() - ocrT0;

    const reader = new ScreenReader(device, ocr);
    const obs = await reader.read({ source: "full" });
    console.log(
      `On-device OCR : ${ocrHost}:${OCR_TCP_PORT} · raw=${ocrResult.nodes.length} nodes(${ocrMs}ms) · unpositioned=${ocrResult.unpositioned.length} · merged=${obs.nodes.length} nodes`,
    );
    for (const warning of ocrResult.warnings) {
      console.log(`  ! [${warning.code}] ${warning.message}`);
    }
    for (const node of obs.nodes.slice(0, 10)) {
      console.log(`  - [${node.source}] ${JSON.stringify(node.text)} @ [${node.bounds.join(",")}]`);
    }
    return 0;
  } finally {
    await gateway.disposeAll();
    db.close();
  }
}

async function cmdMcp(args: string[]): Promise<number> {
  const serverUrl =
    readFlag(args, "--url")?.trim() ||
    process.env.PILOT_SERVER_URL?.trim() ||
    process.env.PILOTLIGHT_URL?.trim() ||
    DEFAULT_SERVER_URL;
  const token =
    readFlag(args, "--token")?.trim() ||
    process.env.PILOT_API_TOKEN?.trim() ||
    process.env.PILOTLIGHT_TOKEN?.trim();
  const server = new PilotMcpServer({ serverUrl, token });
  await server.runStdio();
  return 0;
}

async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;
  let exitCode = 0;

  if (!command || command === "--help" || command === "-h") {
    printUsage();
    process.exitCode = 0;
    return;
  }

  switch (command) {
    case "assets:verify":
      exitCode = await cmdAssetsVerify(rest);
      break;
    case "auth:reset-password":
      exitCode = cmdResetPassword(rest);
      break;
    case "devices:scan":
      exitCode = await cmdDevicesScan(rest);
      break;
    case "doctor":
      exitCode = await cmdDoctor(rest);
      break;
    case "logs":
      exitCode = cmdLogs(rest);
      break;
    case "mcp":
      exitCode = await cmdMcp(rest);
      break;
    case "notify:test":
      exitCode = await cmdNotifyTest(rest);
      break;
    case "run":
      exitCode = await cmdRun(rest);
      break;
    case "status":
      exitCode = await cmdStatus(rest);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      exitCode = 2;
  }

  process.exitCode = exitCode;
}

await main();
