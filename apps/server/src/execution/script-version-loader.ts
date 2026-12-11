import { type ScriptInstaller, createZipBuffer } from "@pilot/script-runner";
import type { ScriptManifest } from "@pilot/script-sdk";
import type { ScriptRepository, ScriptVersionRepository } from "@pilot/storage";

export interface ResolvedInstalledVersion {
  version: string;
  manifest: Record<string, unknown>;
  scriptDir: string;
  bundlePath: string;
}

const inFlightInstalls = new Map<string, Promise<ResolvedInstalledVersion>>();

/**
 * 统一解析脚本的可执行版本与磁盘路径：
 * - 若脚本尚未打包安装到版本库，则自动即时打包并激活（同一脚本+版本并发请求自动合并）；
 * - 优先使用安装器按当前磁盘布局派生的路径，避免 DB 中旧绝对路径失效。
 */
export async function ensureInstalledScriptVersion(input: {
  script: NonNullable<ReturnType<ScriptRepository["getById"]>>;
  activeVersion: ReturnType<ScriptVersionRepository["getActive"]>;
  scriptInstaller: ScriptInstaller;
  scriptVersionRepo?: ScriptVersionRepository;
}): Promise<ResolvedInstalledVersion> {
  const { script, scriptInstaller, scriptVersionRepo } = input;
  const targetVersion = input.activeVersion;

  if (!targetVersion) {
    const versionKey = `${script.scriptId}@${script.version || "1.0.0"}`;
    const existingFlight = inFlightInstalls.get(versionKey);
    if (existingFlight) {
      return existingFlight;
    }

    const installPromise = (async (): Promise<ResolvedInstalledVersion> => {
      const rawManifest = script.manifest as Partial<ScriptManifest>;
      const manifest: ScriptManifest = {
        ...rawManifest,
        id: script.scriptId,
        name: script.name,
        version: script.version || "1.0.0",
        entry: "index.ts",
        permissions: script.manifest.permissions as ScriptManifest["permissions"],
        timeoutMs: script.manifest.timeoutMs ?? 30_000,
      };
      const zipBuf = createZipBuffer([
        { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
        { name: "index.ts", content: script.sourceCode },
      ]);
      const installed = await scriptInstaller.installZip(zipBuf, { activate: true });
      const savedVersion = scriptVersionRepo?.upsertVersion({
        scriptId: installed.id,
        version: installed.version,
        manifest: installed.manifest as unknown as Record<string, unknown>,
        installDir: installed.installDir,
        bundlePath: installed.bundlePath,
        packageSha256: installed.packageSha256,
        bundleSha256: installed.bundleSha256,
        isActive: true,
        installedAt: installed.installedAt,
      });
      if (!savedVersion) {
        throw new Error(`Installed script version not found: ${script.scriptId}`);
      }
      return {
        version: savedVersion.version,
        manifest: savedVersion.manifest,
        scriptDir: installed.installDir,
        bundlePath: installed.bundlePath,
      };
    })();

    inFlightInstalls.set(versionKey, installPromise);
    try {
      return await installPromise;
    } finally {
      if (inFlightInstalls.get(versionKey) === installPromise) {
        inFlightInstalls.delete(versionKey);
      }
    }
  }

  let onDisk: Awaited<ReturnType<ScriptInstaller["getVersion"]>> = null;
  try {
    onDisk = await scriptInstaller.getVersion(script.scriptId, targetVersion.version);
  } catch {
    onDisk = null;
  }

  return {
    version: targetVersion.version,
    manifest: targetVersion.manifest,
    scriptDir: onDisk?.installDir ?? targetVersion.installDir,
    bundlePath: onDisk?.bundlePath ?? targetVersion.bundlePath,
  };
}
