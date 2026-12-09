import path from "node:path";
import { LOG_LEVELS, type LogLevel, type ScannedDevice } from "@pilot/contracts";
import { NotificationService, ScreenReader } from "@pilot/core";
import {
  AndroidPlatformAdapter,
  CompositePlatformAdapter,
  DeviceGateway,
  OCR_TCP_PORT,
  OcrServiceManager,
  TcpOcrClient,
  resolveDefaultAssetsDir,
  verifyAssets,
} from "@pilot/device-gateway";
import { createControlPlaneContext } from "@pilot/server";
import {
  AdminAuthRepository,
  ConfigRepository,
  DeviceRepository,
  NotificationRepository,
  RunRepository,
  ScriptRepository,
  SqliteDatabase,
} from "@pilot/storage";

const VALID_LEVELS = new Set<string>(LOG_LEVELS);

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

用法:
  pilot assets:verify [--assets-dir <dir>]
  pilot auth:reset-password --password <newPass> [--username <name>] [--db <path>]
  pilot devices:scan  [--db <path>]
  pilot doctor        --device <id-or-addr> [--db <path>] [--assets-dir <dir>]
  pilot logs          [--db <path>] [--run <id>] [--device <id>] [--level <a,b>] [--grep <text>] [--since <seq>] [--limit <n>] [--evidence]
  pilot notify:test   --channel <id> [--message <text>] [--db <path>]
  pilot run           --device <id> [--script <scriptId[:entryId]>] [--dry-run] [--db <path>]
  pilot status        [--db <path>] [--assets-dir <dir>]`);
}

async function cmdRun(args: string[]): Promise<number> {
  const deviceId = readFlag(args, "--device");
  if (!deviceId) {
    console.error("缺少必填参数 --device <id>");
    return 2;
  }
  const scriptTargetRaw = readFlag(args, "--script");
  const dryRun = hasFlag(args, "--dry-run");
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();

  const db = new SqliteDatabase(dbPath);
  let ctx: ReturnType<typeof createControlPlaneContext> | undefined;
  try {
    ctx = createControlPlaneContext({
      db,
      runtimeDir: path.dirname(path.resolve(dbPath)),
      platformAdapter: new CompositePlatformAdapter(),
      assetsDir,
    });
    const unsubscribe = ctx.eventBus.on("log", (evt) => {
      console.log(evt.line);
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
          deviceId,
          scriptId,
          entryId,
          dryRun,
        });
        runId = summary.runId;
      } else {
        const summary = await ctx.runManager.startQueueRun({
          deviceId,
          dryRun,
        });
        runId = summary.runId;
      }

      await ctx.runManager.waitForRun(runId);
      const record = ctx.runRepo.getRun(runId);
      console.log(
        `执行结束: status=${record?.status ?? "unknown"} label=${record?.label ?? runId}`,
      );
      return record?.status === "success" ? 0 : 1;
    } finally {
      unsubscribe();
    }
  } finally {
    await ctx?.gateway.disposeAll();
    db.close();
  }
}

async function cmdAssetsVerify(args: string[]): Promise<number> {
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();
  const report = await verifyAssets(assetsDir);
  console.log(`资产目录: ${report.assetsDir}`);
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
  const newPassword = readFlag(args, "--password");
  if (!newPassword) {
    console.error("缺少必填参数 --password <newPass>（长度 8~128 位）");
    return 2;
  }
  const username = readFlag(args, "--username");
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const db = new SqliteDatabase(dbPath);
  try {
    const repo = new AdminAuthRepository(db);
    const admin = repo.resetPassword(newPassword, username);
    console.log(`已重置管理员密码（账号: ${admin.username}），所有旧登录会话已失效。`);
    return 0;
  } catch (err) {
    console.error(`重置失败: ${err instanceof Error ? err.message : String(err)}`);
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
    const platform = new AndroidPlatformAdapter();
    let scanned: ScannedDevice[] = [];
    try {
      scanned = await platform.scanDevices();
    } catch (error) {
      console.log(
        `ADB 扫描跳过或未就绪: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }

    if (scanned.length === 0) {
      console.log("当前未检测到 ADB 设备。");
      return 0;
    }

    console.log(`检测到 ${scanned.length} 台 ADB 设备:`);
    for (const dev of scanned) {
      const resolvedId = deviceRepo.resolveDeviceId(dev.transportAddr) ?? "(未登记)";
      console.log(
        `- ${dev.transportAddr.padEnd(22)} state=${dev.state.padEnd(12)} deviceId=${resolvedId} ${dev.info}`,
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
  const deviceId = readFlag(args, "--device");
  const grep = readFlag(args, "--grep");
  const levelsArg = readFlag(args, "--level");
  const sinceRaw = readFlag(args, "--since");
  const limitRaw = readFlag(args, "--limit");
  const includeMachine = hasFlag(args, "--evidence");

  const levels = levelsArg
    ? (levelsArg
        .split(",")
        .map((s) => s.trim())
        .filter((s) => VALID_LEVELS.has(s)) as LogLevel[])
    : undefined;
  const sinceSeq = sinceRaw !== undefined ? Number(sinceRaw) : undefined;
  const limit = limitRaw !== undefined ? Number(limitRaw) : 200;

  const db = new SqliteDatabase(dbPath);
  try {
    const runRepo = new RunRepository(db);
    const items = runRepo.queryEvents({
      runId,
      deviceId,
      grep,
      levels,
      sinceSeq: sinceSeq !== undefined && Number.isFinite(sinceSeq) ? sinceSeq : undefined,
      limit: Number.isFinite(limit) ? limit : 200,
      includeMachine,
    });

    if (items.length === 0) {
      console.log("暂无匹配的日志事件。");
      return 0;
    }

    const lastSeq = items[items.length - 1]?.seq ?? 0;
    console.log(`# 共 ${items.length} 条日志（接着读 --since ${lastSeq}）`);
    for (const evt of items) {
      const clock = new Date(evt.ts).toTimeString().slice(0, 8);
      console.log(`${String(evt.seq ?? 0).padStart(5)} ${clock} [${evt.level}] ${evt.line}`);
      if (includeMachine && evt.machine) {
        console.log(`      machine=${JSON.stringify(evt.machine)}`);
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
    console.error("缺少必填参数 --channel <id>");
    return 2;
  }
  const message = readFlag(args, "--message") ?? "pilotlight CLI 测试推送";
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();

  const db = new SqliteDatabase(dbPath);
  try {
    const service = new NotificationService({
      notificationRepo: new NotificationRepository(db),
    });
    const log = await service.sendTest(channelId, message);
    console.log(
      `推送结果: status=${log.status} channel=${log.channelId}${log.errorMessage ? ` err=${log.errorMessage}` : ""}`,
    );
    return log.status === "sent" ? 0 : 1;
  } finally {
    db.close();
  }
}

async function cmdStatus(args: string[]): Promise<number> {
  const dbPath = readFlag(args, "--db") ?? defaultDbPath();
  const assetsDir = readFlag(args, "--assets-dir") ?? resolveDefaultAssetsDir();
  const db = new SqliteDatabase(dbPath);
  try {
    const deviceRepo = new DeviceRepository(db);
    const devices = deviceRepo.list();
    const scripts = new ScriptRepository(db).list();
    const assetReport = await verifyAssets(assetsDir);

    console.log("=== pilotlight 状态 ===");
    console.log(`Node 版本     : ${process.version}`);
    console.log(`SQLite 数据库 : ${dbPath}`);
    console.log(`已登记设备数  : ${devices.length}`);
    console.log(`已安装脚本数  : ${scripts.length}`);
    console.log(
      `设备端资产    : ${assetReport.allValid ? "全部校验通过" : "存在异常"} (${assetReport.items.length} 项)`,
    );
    return assetReport.allValid ? 0 : 1;
  } finally {
    db.close();
  }
}

async function cmdDoctor(args: string[]): Promise<number> {
  const target = readFlag(args, "--device");
  if (!target) {
    console.error("缺少必填参数 --device <id-or-addr>");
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
    const cfg = new ConfigRepository(db).getConfig();

    const platform = new AndroidPlatformAdapter();
    const ensured = await platform.ensureConnected(transportAddr);
    const stableKey = await platform.probeStableKey(ensured.transportAddr);
    const power = await platform.readPowerState(ensured.transportAddr);

    console.log(`=== 真机诊断 (${deviceId} @ ${ensured.transportAddr}) ===`);
    console.log(`ADB 状态      : ${ensured.state} (stableKey=${stableKey || "unknown"})`);
    console.log(
      `电源/锁屏     : wake=${power.wakefulness} awake=${power.isAwake} keyguard=${String(power.isKeyguardShowing)} display=${String(power.displayState)}`,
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
      `u2.jar 连通   : ${u2Ms}ms · ${size.width}x${size.height} · pkg=${pkg} · xml=${xml.length}B(${dumpMs}ms) · jpg=${img.byteLength}B(${shotMs}ms)`,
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
      `端侧 OCR      : ${ocrHost}:${OCR_TCP_PORT} · raw=${ocrResult.nodes.length} 节点(${ocrMs}ms) · 无坐标=${ocrResult.unpositioned.length} · merged=${obs.nodes.length} 节点`,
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
      console.error(`未知命令: ${command}`);
      printUsage();
      exitCode = 2;
  }

  process.exitCode = exitCode;
}

await main();
