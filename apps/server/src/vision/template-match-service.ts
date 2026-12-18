import fs from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "@pilot/contracts";
import { matchTemplateImage } from "@pilot/script-runner/vision";
import type { ImageMatchMode, ImageMatchResult } from "@pilot/script-sdk";
import type { ControlPlaneContext } from "../context.js";
import { assertStringField } from "../http-utils.js";
import { ensureConnectedSlot } from "../routes/devices/helpers.js";

export type TemplateMatchTargetSource = "live" | "snapshot" | "artifact" | "failure_snapshot";

export interface TemplateMatchRequest {
  /** 模板图来源（二选一）：原始 base64（支持 data URI）或已安装脚本资产（scriptId + assetPath）。 */
  imageBase64?: string;
  scriptId?: string;
  assetPath?: string;

  /** 目标画面来源（按优先级：screenshotBase64 > runId+artifactId > failureSnapshotRunId > deviceId 实时帧）。 */
  deviceId?: string;
  screenshotBase64?: string;
  runId?: string;
  artifactId?: string;
  failureSnapshotRunId?: string;

  logicalSize?: { width?: unknown; height?: unknown };
  threshold?: unknown;
  mode?: unknown;
  region?: unknown;
  scales?: unknown;
  templateBaseWidth?: unknown;
  grayscale?: unknown;
  maxResults?: unknown;
}

export interface TemplateMatchExecutionResult {
  source: TemplateMatchTargetSource;
  deviceId?: string;
  width: number;
  height: number;
  elapsedMs: number;
  mode: ImageMatchMode;
  threshold: number;
  hits: ImageMatchResult[];
  screenshotBytes: Uint8Array;
  screenshotMime: "image/jpeg" | "image/png" | "image/webp";
}

export function decodeBase64Image(raw: string): Uint8Array {
  const cleaned = raw.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
  return new Uint8Array(Buffer.from(cleaned, "base64"));
}

export function detectImageMime(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/png";
}

export function readImageDimensions(
  bytes: Uint8Array,
): { width: number; height: number } | undefined {
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height };
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
        const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
        if (width > 0 && height > 0) return { width, height };
        break;
      }
      const segLen = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
  }
  return undefined;
}

export function parseLogicalSize(raw: unknown): { width: number; height: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as { width?: unknown; height?: unknown };
  const width = Math.round(Number(obj.width));
  const height = Math.round(Number(obj.height));
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }
  return undefined;
}

export function parseNormalizedRegion(raw: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
  if ((nums[2] ?? 0) <= (nums[0] ?? 0) || (nums[3] ?? 0) <= (nums[1] ?? 0)) {
    return undefined;
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 1, nums[3] ?? 1];
}

export function parseScaleFactors(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  if (raw.length > 12) {
    throw new ValidationError("scales accepts at most 12 scale factors");
  }
  const parsed: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isFinite(n) || n < 0.1 || n > 5) {
      throw new ValidationError(
        `Invalid scale factor: ${String(item)} (must be between 0.1 and 5)`,
      );
    }
    parsed.push(n);
  }
  return parsed;
}

async function resolveTemplateBytes(
  ctx: ControlPlaneContext,
  req: { imageBase64?: string; scriptId?: string; assetPath?: string },
): Promise<Uint8Array> {
  if (typeof req.imageBase64 === "string" && req.imageBase64.trim()) {
    const decoded = decodeBase64Image(req.imageBase64);
    if (decoded.byteLength >= 16) return decoded;
  }
  if (req.scriptId && req.assetPath) {
    const scriptId = assertStringField(req.scriptId, "scriptId", 128).trim();
    const assetPath = assertStringField(req.assetPath, "assetPath", 200).trim().replace(/\\/g, "/");
    if (
      assetPath.startsWith("/") ||
      assetPath.split("/").some((p) => !p || p === "." || p === "..")
    ) {
      throw new ValidationError(`Invalid asset path: ${assetPath}`);
    }
    const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
    if (!activeVer) {
      throw new ValidationError(`Script ${scriptId} has no active version`);
    }
    let installDir = activeVer.installDir;
    try {
      const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
      if (onDisk?.installDir) installDir = onDisk.installDir;
    } catch {
      // 回退使用 DB 中记录的路径
    }
    const rootReal = await fs.realpath(installDir);
    const candidate = path.resolve(rootReal, assetPath);
    if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) {
      throw new ValidationError(`Asset path escapes script directory: ${assetPath}`);
    }
    const realTarget = await fs.realpath(candidate);
    if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
      throw new ValidationError(`Asset symlink escapes script directory: ${assetPath}`);
    }
    const bytes = new Uint8Array(await fs.readFile(realTarget));
    if (bytes.byteLength >= 16) return bytes;
  }
  throw new ValidationError(
    "Missing valid template image data (provide templateBase64/imageBase64 or scriptId + assetPath)",
  );
}

async function resolveTargetFrame(
  ctx: ControlPlaneContext,
  req: TemplateMatchRequest,
): Promise<{
  source: TemplateMatchTargetSource;
  deviceId?: string;
  shotBytes: Uint8Array;
  logicalSize?: { width: number; height: number };
}> {
  if (typeof req.screenshotBase64 === "string" && req.screenshotBase64.trim().length > 0) {
    const shotBytes = decodeBase64Image(req.screenshotBase64);
    if (shotBytes.byteLength < 16) {
      throw new ValidationError("Missing valid screenshotBase64 image data");
    }
    const logicalSize = parseLogicalSize(req.logicalSize) ?? readImageDimensions(shotBytes);
    return { source: "snapshot", deviceId: req.deviceId, shotBytes, logicalSize };
  }

  if (req.runId && req.artifactId) {
    const runId = assertStringField(req.runId, "runId", 128).trim();
    const artifactId = assertStringField(req.artifactId, "artifactId", 128).trim();
    const record = ctx.runRepo.getArtifact(runId, artifactId);
    if (!record) {
      throw new ValidationError(`Artifact not found: ${runId}/${artifactId}`);
    }
    const baseMime = record.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (!baseMime.startsWith("image/")) {
      throw new ValidationError(
        `Artifact ${artifactId} has MIME type "${record.mimeType}"; expected an image artifact`,
      );
    }
    const content = ctx.artifactStore.readContent(record);
    if (!content || content.byteLength < 16) {
      throw new ValidationError(`Artifact file is missing or unreadable: ${runId}/${artifactId}`);
    }
    const shotBytes = new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    const logicalSize = parseLogicalSize(req.logicalSize) ?? readImageDimensions(shotBytes);
    return { source: "artifact", shotBytes, logicalSize };
  }

  if (typeof req.failureSnapshotRunId === "string" && req.failureSnapshotRunId.trim().length > 0) {
    const snapRunId = assertStringField(
      req.failureSnapshotRunId,
      "failureSnapshotRunId",
      128,
    ).trim();
    const snap = ctx.runRepo.getFailureSnapshot(snapRunId);
    if (!snap || snap.image.byteLength < 16) {
      throw new ValidationError(`No failure snapshot found for runId: ${snapRunId}`);
    }
    const logicalSize =
      parseLogicalSize(req.logicalSize) ??
      (snap.width > 0 && snap.height > 0
        ? { width: snap.width, height: snap.height }
        : readImageDimensions(snap.image));
    return {
      source: "failure_snapshot",
      deviceId: snap.deviceId,
      shotBytes: snap.image,
      logicalSize,
    };
  }

  if (typeof req.deviceId === "string" && req.deviceId.trim().length > 0) {
    const deviceId = req.deviceId.trim();
    const { slot } = await ensureConnectedSlot(ctx, deviceId);
    const [shotBytes, logicalSize] = await Promise.all([
      slot.adapter.screenshot(),
      slot.adapter.getDisplaySize(),
    ]);
    return { source: "live", deviceId, shotBytes, logicalSize };
  }

  throw new ValidationError(
    "Missing target frame source (provide deviceId, screenshotBase64, runId + artifactId, or failureSnapshotRunId)",
  );
}

/**
 * 统一的模板图像匹配执行入口（供 REST `POST /api/devices/:id/match-template` 与 MCP `pilot_match_template` 共用）。
 */
export async function executeTemplateMatch(
  ctx: ControlPlaneContext,
  req: TemplateMatchRequest,
): Promise<TemplateMatchExecutionResult> {
  const tplBytes = await resolveTemplateBytes(ctx, req);
  const started = Date.now();

  const mode: ImageMatchMode =
    req.mode === "pixel" || req.mode === "edge" || req.mode === "mask" ? req.mode : "auto";
  const defaultThreshold = mode === "edge" ? 0.68 : 0.85;
  const thresholdRaw = req.threshold !== undefined ? Number(req.threshold) : defaultThreshold;
  const threshold = Number.isFinite(thresholdRaw)
    ? Math.max(0.1, Math.min(0.99, thresholdRaw))
    : defaultThreshold;
  const region = parseNormalizedRegion(req.region);
  const scales = parseScaleFactors(req.scales);
  const templateBaseWidthRaw =
    req.templateBaseWidth !== undefined ? Number(req.templateBaseWidth) : undefined;
  const templateBaseWidth =
    templateBaseWidthRaw !== undefined &&
    Number.isFinite(templateBaseWidthRaw) &&
    templateBaseWidthRaw > 0
      ? Math.round(templateBaseWidthRaw)
      : undefined;
  const maxResultsRaw = req.maxResults !== undefined ? Number(req.maxResults) : 10;
  const maxResults = Number.isFinite(maxResultsRaw)
    ? Math.max(1, Math.min(50, Math.floor(maxResultsRaw)))
    : 10;
  const grayscale = req.grayscale !== false;

  const target = await resolveTargetFrame(ctx, req);
  const detectedDims = readImageDimensions(target.shotBytes);
  const logicalSize = target.logicalSize ?? detectedDims;

  const hits = await matchTemplateImage(target.shotBytes, tplBytes, {
    threshold,
    mode,
    region,
    scales,
    templateBaseWidth,
    grayscale,
    maxResults,
    ...(logicalSize ? { logicalSize } : {}),
  });

  return {
    source: target.source,
    deviceId: target.deviceId,
    width: logicalSize?.width ?? detectedDims?.width ?? 0,
    height: logicalSize?.height ?? detectedDims?.height ?? 0,
    elapsedMs: Math.max(1, Date.now() - started),
    mode,
    threshold,
    hits,
    screenshotBytes: target.shotBytes,
    screenshotMime: detectImageMime(target.shotBytes),
  };
}
