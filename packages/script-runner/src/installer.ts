import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compareSemver } from "@pilot/contracts";
import type { ScriptManifest, ScriptPermission } from "@pilot/script-sdk";
import * as esbuild from "esbuild";
import { checkMinPilotVersion, parseManifest } from "./manifest.js";
import { DEFAULT_MAX_ZIP_BYTES, DEFAULT_MAX_ZIP_FILES, safeExtractZip } from "./zip.js";

export interface ScriptInstallErrorDetails {
  requiredPilotVersion?: string;
  currentPilotVersion?: string;
}

export class ScriptInstallError extends Error {
  readonly code: string;
  readonly details?: ScriptInstallErrorDetails;

  constructor(code: string, message: string, details?: ScriptInstallErrorDetails) {
    super(message);
    this.name = "ScriptInstallError";
    this.code = code;
    this.details = details;
  }
}

export interface InstalledScriptVersion {
  id: string;
  name: string;
  version: string;
  manifest: ScriptManifest;
  installDir: string;
  bundlePath: string;
  packageSha256: string;
  bundleSha256: string;
  installedAt: string;
}

interface ActivePointer {
  activeVersion: string;
  previousVersion?: string;
  updatedAt: string;
}

export interface ScriptInstallerOptions {
  runtimeDir: string;
  maxFiles?: number;
  maxTotalBytes?: number;
  /** 当前运行宿主 Pilotlight 版本（SemVer 或 getter），用于安装前拦截高版本脚本。 */
  currentPilotVersion?: string | (() => string);
}

export interface InstallZipOptions {
  expectedSha256?: string;
  expectedPermissions?: readonly ScriptPermission[];
  activate?: boolean;
  /** 可选覆盖本次安装的宿主版本（默认使用 ScriptInstallerOptions.currentPilotVersion）。 */
  currentPilotVersion?: string;
}

const VIRTUAL_SDK_SOURCE = `
export const ALL_SCRIPT_PERMISSIONS = [
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "env.read",
  "env.status",
  "env.write",
  "notify.send",
  "http.outbound",
];

export function defineScript(definition) {
  if (!definition || typeof definition !== "object" || typeof definition.run !== "function") {
    throw new TypeError("defineScript requires a definition object with a run(ctx) function");
  }
  return definition;
}

export function defineHeadlessScript(definition) {
  if (!definition || typeof definition !== "object" || typeof definition.run !== "function") {
    throw new TypeError("defineHeadlessScript requires a definition object with a run(ctx) function");
  }
  return definition;
}

export function defineDeviceScript(definition) {
  if (!definition || typeof definition !== "object" || typeof definition.run !== "function") {
    throw new TypeError("defineDeviceScript requires a definition object with a run(ctx) function");
  }
  return definition;
}

export function isPointInNormalizedRegion(point, screenSize, region) {
  if (!screenSize || screenSize.width <= 0 || screenSize.height <= 0) return false;
  const rx = point.x / screenSize.width;
  const ry = point.y / screenSize.height;
  return rx >= region[0] && rx <= region[2] && ry >= region[1] && ry <= region[3];
}

function matchPattern(value, pattern) {
  if (value === undefined) return false;
  if (typeof pattern === "string") return value === pattern;
  pattern.lastIndex = 0;
  return pattern.test(value);
}

export function matchesNode(node, matcher, screenSize) {
  if (matcher.text !== undefined && !matchPattern(node.text, matcher.text)) return false;
  if (matcher.textContains !== undefined && !String(node.text ?? "").includes(matcher.textContains)) return false;
  if (matcher.resourceId !== undefined && node.resourceId !== matcher.resourceId) return false;
  if (matcher.className !== undefined && node.className !== matcher.className) return false;
  if (matcher.contentDesc !== undefined && !matchPattern(node.contentDesc, matcher.contentDesc)) return false;
  if (matcher.source !== undefined && node.source !== matcher.source) return false;
  if (matcher.clickable !== undefined && node.clickable !== matcher.clickable) return false;
  if (matcher.region !== undefined && screenSize) {
    if (!isPointInNormalizedRegion(node.center, screenSize, matcher.region)) return false;
  }
  return true;
}
`;

const VIRTUAL_SDK_PLUGIN: esbuild.Plugin = {
  name: "pilot-virtual-sdk",
  setup(build) {
    build.onResolve({ filter: /^@pilot\/script-sdk$/ }, () => ({
      path: "@pilot/script-sdk",
      namespace: "pilot-sdk-virtual",
    }));
    build.onLoad({ filter: /.*/, namespace: "pilot-sdk-virtual" }, () => ({
      contents: VIRTUAL_SDK_SOURCE,
      loader: "js",
    }));
  },
};

const DIRECT_NETWORK_MODULE_RE =
  /^(?:node:)?(?:http|https|net|tls|dgram|http2|dns(?:\/promises)?)$|^undici$/;
const NETWORK_MODULE_NAMED_EXPORTS = [
  "Agent",
  "Client",
  "ClientRequest",
  "IncomingMessage",
  "METHODS",
  "Resolver",
  "Server",
  "ServerResponse",
  "Socket",
  "STATUS_CODES",
  "TLSSocket",
  "WebSocket",
  "checkServerIdentity",
  "connect",
  "constants",
  "createConnection",
  "createSecureContext",
  "createSecureServer",
  "createServer",
  "createSocket",
  "fetch",
  "get",
  "globalAgent",
  "isIP",
  "lookup",
  "maxHeaderSize",
  "promises",
  "request",
  "resolve",
  "resolve4",
  "resolve6",
  "reverse",
  "setDefaultResultOrder",
  "validateHeaderName",
  "validateHeaderValue",
].filter((name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name));

function directNetworkDenialSource(moduleName: string): string {
  const deny = `function deny() {
  const err = new Error("Direct network access via '${moduleName}' is not allowed; use ctx.http.fetch()");
  err.code = "PERMISSION_DENIED";
  throw err;
}`;
  const named = NETWORK_MODULE_NAMED_EXPORTS.map((name) => `export const ${name} = deny;`).join(
    "\n",
  );
  return `${deny}\nexport default new Proxy({}, { get: deny, apply: deny, construct: deny });\n${named}`;
}

/**
 * 禁止脚本直接 import Node 网络模块或 undici；出站必须经 ctx.http.fetch 的网关。
 */
const DIRECT_NETWORK_DENIAL_PLUGIN: esbuild.Plugin = {
  name: "pilot-deny-direct-network",
  setup(build) {
    build.onResolve({ filter: DIRECT_NETWORK_MODULE_RE }, (args) => ({
      path: args.path,
      namespace: "pilot-deny-network",
    }));
    build.onLoad({ filter: /.*/, namespace: "pilot-deny-network" }, (args) => ({
      contents: directNetworkDenialSource(args.path),
      loader: "js",
    }));
  },
};

function sha256Hex(data: Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

interface EsbuildErrorLocation {
  file?: string;
  line?: number;
  column?: number;
}

interface EsbuildBuildError {
  text?: string;
  location?: EsbuildErrorLocation;
}

/**
 * 把 esbuild 的 BuildFailure 收敛成一条可读错误：保留语法/依赖解析的真实原因与源码位置，
 * 但不把临时 staging 目录的绝对路径暴露给调用方。
 */
function describeBundleError(err: unknown, entry: string): string {
  if (err && typeof err === "object" && "errors" in err) {
    const errors = (err as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) {
      return errors
        .map((raw) => {
          const item = raw as EsbuildBuildError;
          const loc = item.location;
          const where = loc?.line
            ? ` at ${path.basename(loc.file ?? entry)}:${loc.line}:${loc.column ?? 0}`
            : "";
          return `${item.text ?? String(raw)}${where}`;
        })
        .join("; ");
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function assertSafeSegment(segment: string, label: string): void {
  if (
    !segment ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment === "." ||
    segment === ".."
  ) {
    throw new ScriptInstallError("INVALID_ID", `Invalid ${label}: ${segment}`);
  }
}

export class ScriptInstaller {
  readonly runtimeDir: string;
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly currentPilotVersion?: string | (() => string);

  constructor(options: ScriptInstallerOptions) {
    this.runtimeDir = path.resolve(options.runtimeDir);
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_ZIP_FILES;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_ZIP_BYTES;
    this.currentPilotVersion = options.currentPilotVersion;
  }

  private resolveCurrentPilotVersion(override?: string): string | undefined {
    if (typeof override === "string" && override.trim()) {
      return override.trim();
    }
    if (typeof this.currentPilotVersion === "function") {
      const val = this.currentPilotVersion();
      return typeof val === "string" && val.trim() ? val.trim() : undefined;
    }
    return typeof this.currentPilotVersion === "string" && this.currentPilotVersion.trim()
      ? this.currentPilotVersion.trim()
      : undefined;
  }

  /** 脚本根目录即 `runtimeDir` 本身：`<runtimeDir>/<scriptId>/<version>`。 */
  private scriptsRoot(): string {
    return this.runtimeDir;
  }

  private scriptBaseDir(scriptId: string): string {
    assertSafeSegment(scriptId, "scriptId");
    return path.join(this.scriptsRoot(), scriptId);
  }

  private versionDir(scriptId: string, version: string): string {
    assertSafeSegment(version, "version");
    return path.join(this.scriptBaseDir(scriptId), version);
  }

  private activeFile(scriptId: string): string {
    return path.join(this.scriptBaseDir(scriptId), "active.json");
  }

  private metaFile(versionDir: string): string {
    return path.join(versionDir, ".pilot-install.json");
  }

  /**
   * 以磁盘实际位置为准重写 `installDir` / `bundlePath`。
   * meta 里持久化的是安装当时的绝对路径，迁移布局或搬移运行时目录后会失效，
   * 因此读取时一律按 `<root>/<scriptId>/<version>` 重新派生。
   */
  private normalizeRecord(
    record: InstalledScriptVersion,
    versionDir: string,
  ): InstalledScriptVersion {
    let installDir = versionDir;
    try {
      installDir = fs.realpathSync(versionDir);
    } catch {
      // 目录已被并发删除时退回逻辑路径，交由调用方处理缺失
    }
    return {
      ...record,
      installDir,
      bundlePath: path.join(installDir, "bundle.mjs"),
    };
  }

  async installZip(
    zipBytes: Uint8Array,
    options: InstallZipOptions = {},
  ): Promise<InstalledScriptVersion> {
    const packageSha256 = sha256Hex(zipBytes);
    if (options.expectedSha256 && packageSha256 !== options.expectedSha256.toLowerCase()) {
      throw new ScriptInstallError(
        "SHA256_MISMATCH",
        `Package sha256 mismatch: expected ${options.expectedSha256}, got ${packageSha256}`,
      );
    }

    const stagingRoot = path.join(this.runtimeDir, ".staging");
    fs.mkdirSync(stagingRoot, { recursive: true });
    this.pruneStaleStaging(stagingRoot);
    const stageDir = fs.mkdtempSync(path.join(stagingRoot, "pkg-"));

    try {
      await safeExtractZip(zipBytes, stageDir, {
        maxFiles: this.maxFiles,
        maxTotalBytes: this.maxTotalBytes,
      });

      const manifestPath = path.join(stageDir, "manifest.json");
      if (!fs.existsSync(manifestPath)) {
        throw new ScriptInstallError("MISSING_MANIFEST", "manifest.json not found in package");
      }

      let rawManifest: unknown;
      try {
        rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch (err) {
        throw new ScriptInstallError(
          "INVALID_MANIFEST",
          `Invalid manifest.json JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // 必须在 parseManifest（权限/平台白名单校验）和 esbuild 打包之前先校验 minPilotVersion：
      // 新版脚本可能使用了老版本宿主尚不认识的新权限或新 SDK 导出，提前给出清晰升级提示。
      const rawMinPilotVersion =
        rawManifest && typeof rawManifest === "object" && !Array.isArray(rawManifest)
          ? (rawManifest as Record<string, unknown>).minPilotVersion
          : undefined;
      if (typeof rawMinPilotVersion === "string" && rawMinPilotVersion.trim()) {
        const hostVersion = this.resolveCurrentPilotVersion(options.currentPilotVersion);
        const compat = checkMinPilotVersion(rawMinPilotVersion, hostVersion);
        if (!compat.compatible && compat.requiredPilotVersion && compat.currentPilotVersion) {
          const rawName =
            (rawManifest as Record<string, unknown>).name ??
            (rawManifest as Record<string, unknown>).id ??
            "This script";
          throw new ScriptInstallError(
            "INCOMPATIBLE_PILOT_VERSION",
            `Script "${String(rawName)}" requires Pilotlight >= ${compat.requiredPilotVersion}, but current version is ${compat.currentPilotVersion}. Please upgrade Pilotlight first.`,
            {
              requiredPilotVersion: compat.requiredPilotVersion,
              currentPilotVersion: compat.currentPilotVersion,
            },
          );
        }
      }

      const manifest = parseManifest(rawManifest);
      if (options.expectedPermissions) {
        const expected = [...new Set(options.expectedPermissions)].sort();
        const actual = [...new Set(manifest.permissions)].sort();
        const same =
          expected.length === actual.length &&
          expected.every((permission, idx) => permission === actual[idx]);
        if (!same) {
          throw new ScriptInstallError(
            "PERMISSION_MISMATCH",
            `Package permissions ${JSON.stringify(actual)} do not match declared permissions ${JSON.stringify(expected)}`,
          );
        }
      }
      const stageReal = fs.realpathSync(stageDir);
      const entryPath = path.resolve(stageReal, manifest.entry);
      if (!entryPath.startsWith(stageReal + path.sep) || !fs.existsSync(entryPath)) {
        throw new ScriptInstallError(
          "MISSING_ENTRY",
          `Entry file '${manifest.entry}' not found in package`,
        );
      }
      const entryStat = fs.lstatSync(entryPath);
      if (!entryStat.isFile() || entryStat.isSymbolicLink()) {
        throw new ScriptInstallError(
          "INVALID_ENTRY",
          `Entry '${manifest.entry}' must be a regular file`,
        );
      }

      const bundleOutPath = path.join(stageDir, "bundle.mjs");
      try {
        await esbuild.build({
          entryPoints: [entryPath],
          bundle: true,
          format: "esm",
          platform: "node",
          target: "node24",
          charset: "utf8",
          outfile: bundleOutPath,
          plugins: [VIRTUAL_SDK_PLUGIN, DIRECT_NETWORK_DENIAL_PLUGIN],
          external: ["node:*"],
          logLevel: "silent",
        });
      } catch (err) {
        throw new ScriptInstallError(
          "BUNDLE_FAILED",
          `Failed to bundle '${manifest.entry}': ${describeBundleError(err, manifest.entry)}`,
        );
      }

      const bundleBytes = fs.readFileSync(bundleOutPath);
      const bundleSha256 = sha256Hex(bundleBytes);
      const targetDir = this.versionDir(manifest.id, manifest.version);
      fs.mkdirSync(path.dirname(targetDir), { recursive: true });
      // 覆盖安装同一版本时，先把旧目录搬到备份位再让新目录原子就位。
      // 若直接删掉旧目录再改名，rename 失败（磁盘满、权限、瞬时 IO 错误）会让
      // 当前激活版本凭空消失，active.json 指向空目录，脚本不可用且无法回滚。
      const backupDir = path.join(
        stagingRoot,
        `old-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      );
      let hasBackup = false;
      if (fs.existsSync(targetDir)) {
        fs.mkdirSync(path.dirname(backupDir), { recursive: true });
        fs.renameSync(targetDir, backupDir);
        hasBackup = true;
      }
      try {
        fs.renameSync(stageDir, targetDir);
      } catch (error) {
        if (hasBackup && !fs.existsSync(targetDir)) {
          try {
            fs.renameSync(backupDir, targetDir);
            hasBackup = false;
          } catch {
            // 还原也失败时保留备份目录不动，至少旧版本数据还在，交由人工恢复
          }
        }
        throw new ScriptInstallError(
          "INSTALL_FAILED",
          `Failed to activate version ${manifest.version} of '${manifest.id}': ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      const record: InstalledScriptVersion = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        manifest,
        installDir: fs.realpathSync(targetDir),
        bundlePath: fs.realpathSync(path.join(targetDir, "bundle.mjs")),
        packageSha256,
        bundleSha256,
        installedAt: new Date().toISOString(),
      };
      fs.writeFileSync(this.metaFile(targetDir), JSON.stringify(record, null, 2));

      if (options.activate !== false) {
        this.writeActivePointer(manifest.id, manifest.version);
      }

      // 旧版本备份目录只是"垃圾回收"，必须在激活指针写完**之后**做，且失败不能影响安装结果。
      // 之前放在激活前、且直接 rmSync：一旦删除被环境拦下（例如工作区的批量删除保护），
      // 新版本目录已经就位但 active 指针没更新，脚本会停在一个"装了但没激活"的状态，
      // 上层只能看到一个安装失败。
      if (hasBackup) {
        this.removeStagingDir(backupDir, "previous version backup");
      }

      return record;
    } finally {
      if (fs.existsSync(stageDir)) {
        this.removeStagingDir(stageDir, "staging directory");
      }
    }
  }

  /**
   * 清理 `.staging` 下的临时/备份目录：删除失败只记日志，绝不冒泡。
   *
   * 这些目录是纯粹的中间产物——备份目录只在 rename 失败回滚时才有意义，
   * 临时目录在安装结束后就没人用了。它们的删除被环境限制（权限、配额、安全策略）时，
   * 安装结果本身仍然是完整可用的，没有理由让整个导入失败。
   */
  private removeStagingDir(dir: string, what: string, quiet = false): void {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (!quiet) {
        console.warn(
          `[installer] Failed to clean up ${what} (installation unaffected): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * 回收 `.staging` 下超过 1 小时的旧备份目录。
   *
   * 备份清理是容错的（见 `removeStagingDir`）：环境不允许删除时它会一直留在磁盘上，
   * 每次覆盖安装泄漏一份。这里做一次机会性回收，留 1 小时窗口，避免误删并发安装正在用的备份。
   */
  private pruneStaleStaging(stagingRoot: string): void {
    const cutoff = Date.now() - 60 * 60 * 1000;
    let entries: string[];
    try {
      entries = fs.readdirSync(stagingRoot);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!name.startsWith("old-")) continue;
      const dir = path.join(stagingRoot, name);
      try {
        if (fs.statSync(dir).mtimeMs > cutoff) continue;
      } catch {
        continue;
      }
      this.removeStagingDir(dir, `stale backup ${name}`, true);
    }
  }

  private readActivePointer(scriptId: string): ActivePointer | null {
    const file = this.activeFile(scriptId);
    if (!fs.existsSync(file)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(file, "utf8")) as ActivePointer;
  }

  private writeActivePointer(scriptId: string, newActiveVersion: string): void {
    const prev = this.readActivePointer(scriptId);
    const next: ActivePointer = {
      activeVersion: newActiveVersion,
      previousVersion:
        prev && prev.activeVersion !== newActiveVersion
          ? prev.activeVersion
          : prev?.previousVersion,
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(this.scriptBaseDir(scriptId), { recursive: true });
    fs.writeFileSync(this.activeFile(scriptId), JSON.stringify(next, null, 2));
  }

  async listVersions(scriptId: string): Promise<InstalledScriptVersion[]> {
    const baseDir = this.scriptBaseDir(scriptId);
    if (!fs.existsSync(baseDir)) {
      return [];
    }
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    const versions: InstalledScriptVersion[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const versionDir = path.join(baseDir, entry.name);
      const metaPath = this.metaFile(versionDir);
      if (fs.existsSync(metaPath)) {
        const record = JSON.parse(fs.readFileSync(metaPath, "utf8")) as InstalledScriptVersion;
        versions.push(this.normalizeRecord(record, versionDir));
      }
    }
    versions.sort((a, b) => compareSemver(a.version, b.version));
    return versions;
  }

  async getVersion(scriptId: string, version: string): Promise<InstalledScriptVersion | null> {
    const versionDir = this.versionDir(scriptId, version);
    const metaPath = this.metaFile(versionDir);
    if (!fs.existsSync(metaPath)) {
      return null;
    }
    const record = JSON.parse(fs.readFileSync(metaPath, "utf8")) as InstalledScriptVersion;
    return this.normalizeRecord(record, versionDir);
  }

  async getActiveVersion(scriptId: string): Promise<InstalledScriptVersion | null> {
    const pointer = this.readActivePointer(scriptId);
    if (!pointer) {
      return null;
    }
    return this.getVersion(scriptId, pointer.activeVersion);
  }

  async activateVersion(
    scriptId: string,
    version: string,
    options?: { currentPilotVersion?: string },
  ): Promise<InstalledScriptVersion> {
    const record = await this.getVersion(scriptId, version);
    if (!record) {
      throw new ScriptInstallError(
        "VERSION_NOT_FOUND",
        `Version '${version}' of '${scriptId}' is not installed`,
      );
    }
    const hostVersion = this.resolveCurrentPilotVersion(options?.currentPilotVersion);
    const compat = checkMinPilotVersion(record.manifest.minPilotVersion, hostVersion);
    if (!compat.compatible && compat.requiredPilotVersion && compat.currentPilotVersion) {
      throw new ScriptInstallError(
        "INCOMPATIBLE_PILOT_VERSION",
        `Script "${record.name}" (${record.id}@${record.version}) requires Pilotlight >= ${compat.requiredPilotVersion}, but current version is ${compat.currentPilotVersion}. Please upgrade Pilotlight first.`,
        {
          requiredPilotVersion: compat.requiredPilotVersion,
          currentPilotVersion: compat.currentPilotVersion,
        },
      );
    }
    this.writeActivePointer(scriptId, version);
    return record;
  }

  async rollback(
    scriptId: string,
    targetVersion?: string,
    options?: { currentPilotVersion?: string },
  ): Promise<InstalledScriptVersion> {
    const pointer = this.readActivePointer(scriptId);
    const versions = await this.listVersions(scriptId);
    if (versions.length === 0) {
      throw new ScriptInstallError(
        "NOT_INSTALLED",
        `Script '${scriptId}' has no installed versions`,
      );
    }

    let chosen = targetVersion;
    if (!chosen && pointer?.previousVersion) {
      const exists = versions.some((v) => v.version === pointer.previousVersion);
      if (exists) {
        chosen = pointer.previousVersion;
      }
    }
    if (!chosen) {
      const candidates = versions.filter((v) => v.version !== pointer?.activeVersion);
      const fallback = candidates.at(-1);
      if (!fallback) {
        throw new ScriptInstallError(
          "NO_ROLLBACK_TARGET",
          `Script '${scriptId}' has no previous version to roll back to`,
        );
      }
      chosen = fallback.version;
    }

    return this.activateVersion(scriptId, chosen, options);
  }

  async uninstallVersion(scriptId: string, version: string): Promise<void> {
    const dir = this.versionDir(scriptId, version);
    if (!fs.existsSync(dir)) {
      return;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    const pointer = this.readActivePointer(scriptId);
    if (pointer?.activeVersion === version) {
      const remaining = await this.listVersions(scriptId);
      const latest = remaining.at(-1);
      if (latest) {
        this.writeActivePointer(scriptId, latest.version);
      } else if (fs.existsSync(this.activeFile(scriptId))) {
        fs.rmSync(this.activeFile(scriptId), { force: true });
      }
    }
  }

  /**
   * 彻底卸载脚本：删除所有版本目录、active.json 与脚本根目录。
   * 供控制面 `DELETE /api/scripts/:id` 调用，避免数据库记录删除后磁盘残留。
   */
  async uninstallScript(scriptId: string): Promise<{ removedVersions: string[] }> {
    const baseDir = this.scriptBaseDir(scriptId);
    if (!fs.existsSync(baseDir)) {
      return { removedVersions: [] };
    }
    const versions = await this.listVersions(scriptId);
    for (const version of versions) {
      await this.uninstallVersion(scriptId, version.version);
    }
    fs.rmSync(baseDir, { recursive: true, force: true });
    return { removedVersions: versions.map((v) => v.version) };
  }
}

export interface CompileSnippetInput {
  code: string;
  language?: "ts" | "js";
  workDir: string;
  permissions?: readonly ScriptPermission[];
}

export async function compileSnippetBundle(input: CompileSnippetInput): Promise<{
  entryPath: string;
  bundlePath: string;
}> {
  const ext = input.language === "js" ? "js" : "ts";
  const entryName = `__eval_entry.${ext}`;
  const entryPath = path.join(input.workDir, entryName);
  const bundlePath = path.join(input.workDir, "bundle.mjs");
  const permissions = input.permissions ? [...input.permissions] : [];

  // 若选中片段包含顶层单行 import 语句，自动提升到模块顶部，避免函数体内 import 语法报错
  const hoistedImports: string[] = [];
  const bodyLines: string[] = [];
  for (const line of input.code.split(/\r?\n/)) {
    if (/^\s*import\s+(?:type\s+)?(?:[\w*{},\s]+\s+from\s+)?["'][^"']+["']\s*;?\s*$/.test(line)) {
      hoistedImports.push(line.trim());
    } else {
      bodyLines.push(line);
    }
  }

  const wrappedSource = `import { defineScript } from "@pilot/script-sdk";
${hoistedImports.length > 0 ? `${hoistedImports.join("\n")}\n` : ""}
export default defineScript({
  id: "__eval_snippet",
  name: "Ad-hoc snippet",
  version: "1.0.0",
  permissions: ${JSON.stringify(permissions)},
  async run(ctx) {
${bodyLines.join("\n")}
  },
});
`;

  fs.mkdirSync(input.workDir, { recursive: true });
  fs.writeFileSync(entryPath, wrappedSource, "utf8");

  try {
    await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      charset: "utf8",
      outfile: bundlePath,
      plugins: [VIRTUAL_SDK_PLUGIN, DIRECT_NETWORK_DENIAL_PLUGIN],
      external: ["node:*"],
      logLevel: "silent",
    });
  } catch (err) {
    throw new ScriptInstallError(
      "BUNDLE_FAILED",
      `Snippet bundle failed: ${describeBundleError(err, entryName)}`,
    );
  }

  return { entryPath, bundlePath };
}

export interface CompileDraftFile {
  path: string;
  content: string;
}

export interface CompileDraftInput {
  entry: string;
  files: readonly CompileDraftFile[];
  workDir: string;
}

const MAX_DRAFT_FILES = 100;
const MAX_DRAFT_TOTAL_BYTES = 2 * 1024 * 1024;
const RESERVED_DRAFT_NAMES = new Set(["bundle.mjs", ".pilot-install.json", "node_modules"]);

function normalizeDraftRelativePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) {
    throw new ScriptInstallError("INVALID_PATH", `Invalid draft file path: ${rawPath}`);
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new ScriptInstallError("INVALID_PATH", `Unsafe draft file path: ${rawPath}`);
  }
  if (RESERVED_DRAFT_NAMES.has(segments[0] ?? "")) {
    throw new ScriptInstallError("INVALID_PATH", `Reserved draft file path: ${rawPath}`);
  }
  return segments.join("/");
}

/**
 * 编译在线编辑器中尚未落盘的多文件草稿脚本，沿用与 installZip 相同的
 * VIRTUAL_SDK_PLUGIN 与 DIRECT_NETWORK_DENIAL_PLUGIN 安全边界。
 */
export async function compileDraftBundle(input: CompileDraftInput): Promise<{
  entryPath: string;
  bundlePath: string;
}> {
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new ScriptInstallError("MISSING_ENTRY", "Draft script must contain at least one file");
  }
  if (input.files.length > MAX_DRAFT_FILES) {
    throw new ScriptInstallError(
      "TOO_MANY_FILES",
      `Draft script exceeds maximum file limit (${MAX_DRAFT_FILES})`,
    );
  }

  fs.mkdirSync(input.workDir, { recursive: true });
  const workReal = fs.realpathSync(input.workDir);
  let totalBytes = 0;

  for (const file of input.files) {
    const relPath = normalizeDraftRelativePath(file.path);
    const content = typeof file.content === "string" ? file.content : "";
    totalBytes += Buffer.byteLength(content, "utf8");
    if (totalBytes > MAX_DRAFT_TOTAL_BYTES) {
      throw new ScriptInstallError(
        "PAYLOAD_TOO_LARGE",
        `Draft script exceeds maximum size limit (${MAX_DRAFT_TOTAL_BYTES} bytes)`,
      );
    }
    const targetPath = path.resolve(workReal, relPath);
    if (!targetPath.startsWith(workReal + path.sep)) {
      throw new ScriptInstallError("INVALID_PATH", `Draft file escapes sandbox: ${file.path}`);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content, "utf8");
  }

  const normalizedEntry = normalizeDraftRelativePath(input.entry);
  const entryPath = path.resolve(workReal, normalizedEntry);
  if (!entryPath.startsWith(workReal + path.sep) || !fs.existsSync(entryPath)) {
    throw new ScriptInstallError(
      "MISSING_ENTRY",
      `Entry file '${input.entry}' not found in draft files`,
    );
  }
  const entryStat = fs.lstatSync(entryPath);
  if (!entryStat.isFile() || entryStat.isSymbolicLink()) {
    throw new ScriptInstallError("INVALID_ENTRY", `Entry '${input.entry}' must be a regular file`);
  }

  const bundlePath = path.join(workReal, "bundle.mjs");
  try {
    await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      charset: "utf8",
      outfile: bundlePath,
      plugins: [VIRTUAL_SDK_PLUGIN, DIRECT_NETWORK_DENIAL_PLUGIN],
      external: ["node:*"],
      logLevel: "silent",
    });
  } catch (err) {
    throw new ScriptInstallError(
      "BUNDLE_FAILED",
      `Failed to bundle '${normalizedEntry}': ${describeBundleError(err, normalizedEntry)}`,
    );
  }

  return { entryPath, bundlePath };
}
