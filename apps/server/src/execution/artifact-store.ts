import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type ArtifactHandle,
  type ArtifactSaveInput,
  InMemoryArtifactHandle,
  type RunMode,
} from "@pilot/script-runner";
import type { ScriptArtifactInfo } from "@pilot/script-sdk";
import type { RunArtifactRecord, RunRepository } from "@pilot/storage";

const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;

function safeRunDirName(runId: string): string {
  const cleaned = runId.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid runId for artifact directory: ${runId}`);
  }
  return cleaned;
}

function safeExt(name: string): string {
  const ext = path.extname(name).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) {
    return ext;
  }
  return "";
}

/**
 * 运行附件磁盘存储管理器：
 * - 文件落盘到 `<runtimeDir>/artifacts/<runId>/<artifactId><ext>`
 * - 元数据入库 `run_artifacts` 表
 * - 与 `RunRepository.pruneHistory()` / `clearRuns()` 联动过期删除
 */
export class RunArtifactStore {
  readonly rootDir: string;
  private readonly dryRunHandles = new Map<string, InMemoryArtifactHandle>();

  constructor(
    runtimeDir: string,
    private readonly runRepo: RunRepository,
  ) {
    this.rootDir = path.resolve(runtimeDir, "artifacts");
  }

  /** 创建绑定到指定 `runId` 的沙箱附件句柄；`dryRun` 模式下复用内存句柄不落盘也不入库，供当次运行的审批附件解析读取。 */
  createHandle(runId: string, runMode: RunMode = "live"): ArtifactHandle {
    if (runMode === "dryRun") {
      const existing = this.dryRunHandles.get(runId);
      if (existing) {
        return existing;
      }
      const handle = new InMemoryArtifactHandle();
      this.dryRunHandles.set(runId, handle);
      return handle;
    }
    return {
      save: (input: ArtifactSaveInput) => this.save(runId, input),
    };
  }

  /** 读取当前运行在 `dryRun` 模式下暂存于内存中的附件（仅限同一 `runId`）。 */
  readDryRunArtifact(
    runId: string,
    artifactId: string,
  ): { name: string; mimeType: string; bytes: Uint8Array } | undefined {
    const handle = this.dryRunHandles.get(runId);
    if (!handle) {
      return undefined;
    }
    const found = handle.items.find((item) => item.artifactId === artifactId);
    if (!found) {
      return undefined;
    }
    return {
      name: found.name,
      mimeType: found.mimeType,
      bytes: new Uint8Array(found.content),
    };
  }

  /** 释放指定 `runId` 的 `dryRun` 内存附件句柄，防止运行结束后内存驻留。 */
  releaseDryRun(runId: string): void {
    this.dryRunHandles.delete(runId);
  }

  async save(runId: string, input: ArtifactSaveInput): Promise<ScriptArtifactInfo> {
    const artifactId = randomUUID().replace(/-/g, "").slice(0, 16);
    const runDirSegment = safeRunDirName(runId);
    const fileName = `${artifactId}${safeExt(input.name)}`;
    const relPath = path.posix.join(runDirSegment, fileName);
    const absDir = path.resolve(this.rootDir, runDirSegment);
    const absFile = path.resolve(this.rootDir, runDirSegment, fileName);

    if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
      throw new Error("Resolved artifact path escapes artifacts root directory");
    }

    await fsp.mkdir(absDir, { recursive: true });
    await fsp.writeFile(absFile, input.content);

    const record: RunArtifactRecord = {
      artifactId,
      runId,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.content.byteLength,
      relPath,
      createdAt: Date.now(),
    };
    try {
      this.runRepo.addArtifact(record);
    } catch (err) {
      await fsp.rm(absFile, { force: true }).catch(() => {});
      throw err;
    }

    return {
      artifactId: record.artifactId,
      name: record.name,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
    };
  }

  readContent(record: RunArtifactRecord): Buffer | null {
    const absFile = path.resolve(this.rootDir, record.relPath);
    if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
      return null;
    }
    if (!fs.existsSync(absFile)) {
      return null;
    }
    return fs.readFileSync(absFile);
  }

  /** 仅读取附件前 maxBytes 字节（例如解析 30 字节回放片段头），避免列表/详情接口整文件读入内存。 */
  readHeader(record: RunArtifactRecord, maxBytes: number): Buffer | null {
    const absFile = path.resolve(this.rootDir, record.relPath);
    if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
      return null;
    }
    if (!fs.existsSync(absFile)) {
      return null;
    }
    const fd = fs.openSync(absFile, "r");
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  }

  deleteRunArtifacts(runIds: readonly string[]): number {
    let removedDirs = 0;
    for (const runId of runIds) {
      let dirSegment: string;
      try {
        dirSegment = safeRunDirName(runId);
      } catch {
        continue;
      }
      const absDir = path.resolve(this.rootDir, dirSegment);
      if (!absDir.startsWith(`${this.rootDir}${path.sep}`)) {
        continue;
      }
      try {
        if (fs.existsSync(absDir)) {
          fs.rmSync(absDir, { recursive: true, force: true });
          removedDirs += 1;
        }
      } catch {
        // ignore fs cleanup error
      }
    }
    return removedDirs;
  }

  /** 清理磁盘上已无对应 DB 运行记录的孤儿附件目录（防止异常退出残留）。 */
  cleanupOrphans(): number {
    if (!fs.existsSync(this.rootDir)) {
      return 0;
    }
    const existing = this.runRepo.listExistingRunIds();
    const existingSafe = new Set<string>();
    for (const id of existing) {
      try {
        existingSafe.add(safeRunDirName(id));
      } catch {
        // ignore
      }
    }
    let removed = 0;
    try {
      for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) {
          continue;
        }
        if (existingSafe.has(entry.name)) {
          continue;
        }
        const absDir = path.resolve(this.rootDir, entry.name);
        if (!absDir.startsWith(`${this.rootDir}${path.sep}`)) {
          continue;
        }
        try {
          fs.rmSync(absDir, { recursive: true, force: true });
          removed += 1;
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    return removed;
  }
}
