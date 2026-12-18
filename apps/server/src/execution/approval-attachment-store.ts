import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type ApprovalAttachmentKind,
  type ApprovalAttachmentMeta,
  type ApprovalAttachmentMimeType,
  type NotificationAttachment,
  ValidationError,
} from "@pilot/contracts";
import {
  MAX_APPROVAL_ATTACHMENT_BYTES,
  MAX_APPROVAL_ATTACHMENT_STRING_CHARS,
  MAX_APPROVAL_ATTACHMENTS,
  MAX_APPROVAL_CAPTION_CHARS,
  MAX_APPROVAL_NOTIFY_INLINE_IMAGE_BYTES,
  MAX_APPROVAL_QR_TEXT_CHARS,
  MAX_APPROVAL_TOTAL_BYTES,
  MAX_APPROVAL_URL_CHARS,
} from "@pilot/script-runner/limits";
import type { ApprovalAttachmentInput } from "@pilot/script-sdk";
import QRCode from "qrcode";

const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;
const DATA_URL_RE = /^data:([^;,\s]+);base64,(.+)$/i;

const IMAGE_MIME_TO_EXT: Readonly<Record<ApprovalAttachmentMimeType, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const IMAGE_EXT_SET = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const FILE_EXT_TO_MIME: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".7z": "application/x-7z-compressed",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export interface ResolvedRunArtifact {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export type ResolveRunArtifactFn = (
  runId: string,
  artifactId: string,
) => ResolvedRunArtifact | undefined;

function safeDirSegment(id: string): string {
  const cleaned = id.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new ValidationError(`Invalid approvalId for attachment storage: ${id}`);
  }
  return cleaned;
}

function sanitizeDisplayName(raw: string | undefined, fallback: string): string {
  const trimmed = String(raw ?? "")
    .trim()
    .replace(/[\\/\0\r\n]/g, "_");
  if (!trimmed || trimmed === "." || trimmed === "..") {
    return fallback;
  }
  return trimmed.slice(0, 120);
}

function sanitizeFileExt(name: string): string {
  const ext = path.extname(name).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) {
    return ext;
  }
  return ".bin";
}

function sanitizeMimeType(explicit: string | undefined, name: string): string {
  if (explicit) {
    const clean = explicit
      .trim()
      .replace(/[\r\n]/g, "")
      .slice(0, 128);
    if (clean && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(;.*)?$/i.test(clean)) {
      return clean;
    }
  }
  const ext = path.extname(name).toLowerCase();
  return FILE_EXT_TO_MIME[ext] ?? "application/octet-stream";
}

function validateExternalUrl(rawUrl: string, index: number): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ValidationError(`Approval attachment[${index}] url must not be empty`);
  }
  if (trimmed.length > MAX_APPROVAL_URL_CHARS) {
    throw new ValidationError(
      `Approval attachment[${index}] url exceeds maximum length (${MAX_APPROVAL_URL_CHARS} chars)`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(`Approval attachment[${index}] url is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(
      `Approval attachment[${index}] url must use http: or https: protocol`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError(
      `Approval attachment[${index}] url must not contain embedded credentials`,
    );
  }
  return parsed;
}

/**
 * 通过文件头魔数严格识别位图格式（仅允许 png / jpeg / webp / gif），
 * 从根源杜绝 SVG/HTML 等含脚本内容伪装图片。
 */
export function detectImageMimeFromBytes(
  bytes: Uint8Array,
): ApprovalAttachmentMimeType | undefined {
  if (bytes.byteLength < 4) return undefined;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // WebP: RIFF....WEBP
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
  return undefined;
}

function decodeInlineBytes(
  rawData: Uint8Array | string,
  explicitMime: string | undefined,
  requireImage: boolean,
  index: number,
): { bytes: Uint8Array; declaredMime?: string } {
  if (requireImage && explicitMime?.toLowerCase().includes("svg")) {
    throw new ValidationError(
      `Approval attachment[${index}] rejects SVG images for security reasons; use PNG, JPEG, WebP, or GIF`,
    );
  }

  let bytes: Uint8Array;
  let declaredMime = explicitMime;
  if (rawData instanceof Uint8Array) {
    bytes = rawData;
  } else if (typeof rawData === "string") {
    const trimmed = rawData.trim();
    if (!trimmed) {
      throw new ValidationError(`Approval attachment[${index}] data must not be empty`);
    }
    let b64 = trimmed;
    const dataUrlMatch = DATA_URL_RE.exec(trimmed);
    if (dataUrlMatch) {
      const matchedMime = (dataUrlMatch[1] ?? "").toLowerCase();
      if (requireImage && matchedMime.includes("svg")) {
        throw new ValidationError(
          `Approval attachment[${index}] rejects SVG data URLs for security reasons`,
        );
      }
      declaredMime = declaredMime ?? matchedMime;
      b64 = dataUrlMatch[2] ?? "";
    }
    if (b64.length > MAX_APPROVAL_ATTACHMENT_STRING_CHARS) {
      throw new ValidationError(
        `Approval attachment[${index}] exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
      );
    }
    const buf = Buffer.from(b64, "base64");
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    throw new ValidationError(
      `Approval attachment[${index}] data must be a Uint8Array or base64 string`,
    );
  }

  if (bytes.byteLength === 0) {
    throw new ValidationError(`Approval attachment[${index}] data is empty`);
  }
  if (bytes.byteLength > MAX_APPROVAL_ATTACHMENT_BYTES) {
    throw new ValidationError(
      `Approval attachment[${index}] (${bytes.byteLength} bytes) exceeds maximum size (${MAX_APPROVAL_ATTACHMENT_BYTES} bytes)`,
    );
  }
  return { bytes, declaredMime };
}

async function renderQrCodePng(qrText: string, index: number): Promise<Uint8Array> {
  const text = String(qrText ?? "").trim();
  if (!text) {
    throw new ValidationError(`Approval attachment[${index}] qrText must not be empty`);
  }
  if (text.length > MAX_APPROVAL_QR_TEXT_CHARS) {
    throw new ValidationError(
      `Approval attachment[${index}] qrText exceeds maximum length (${MAX_APPROVAL_QR_TEXT_CHARS} chars)`,
    );
  }
  const buf = await QRCode.toBuffer(text, {
    type: "png",
    width: 512,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#000000",
      light: "#FFFFFF",
    },
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * 审批附件独立磁盘存储管理器：
 * - 本地文件落盘到 `<runtimeDir>/approval-artifacts/<approvalId>/<attachmentId><ext>`
 * - 外链 `url` 仅保存元数据，不落盘、不由服务端代理
 * - 支持 `kind: "image" | "qrcode" | "file"`、`redactOnResolve` 自动清理以及流式读取定位
 */
export class ApprovalAttachmentStore {
  readonly rootDir: string;

  constructor(runtimeDir: string) {
    this.rootDir = path.resolve(runtimeDir, "approval-artifacts");
  }

  async materialize(
    approvalId: string,
    inputs: readonly ApprovalAttachmentInput[],
    opts?: {
      runId?: string;
      resolveRunArtifact?: ResolveRunArtifactFn;
    },
  ): Promise<{
    metas: ApprovalAttachmentMeta[];
    notificationAttachments: NotificationAttachment[];
  }> {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      return { metas: [], notificationAttachments: [] };
    }
    if (inputs.length > MAX_APPROVAL_ATTACHMENTS) {
      throw new ValidationError(
        `Approval request supports at most ${MAX_APPROVAL_ATTACHMENTS} attachments`,
      );
    }

    type PreparedItem =
      | {
          mode: "local";
          attachmentId: string;
          name: string;
          mimeType: string;
          ext: string;
          bytes: Uint8Array;
          caption?: string;
          kind: ApprovalAttachmentKind;
          redactOnResolve?: boolean;
        }
      | {
          mode: "url";
          attachmentId: string;
          name: string;
          url: string;
          caption?: string;
          kind: "image" | "file";
          redactOnResolve?: boolean;
        };

    const prepared: PreparedItem[] = [];
    let totalInlineBytes = 0;

    for (let i = 0; i < inputs.length; i++) {
      const item = inputs[i];
      if (!item || typeof item !== "object") {
        throw new ValidationError(`Approval attachment[${i}] must be an object`);
      }

      const caption =
        typeof item.caption === "string" && item.caption.trim()
          ? item.caption.trim().slice(0, MAX_APPROVAL_CAPTION_CHARS)
          : undefined;
      const redactOnResolve = item.redactOnResolve === true ? true : undefined;
      const explicitKind =
        "kind" in item && (item.kind === "image" || item.kind === "file") ? item.kind : undefined;

      const hasArtifact = "artifactId" in item && typeof item.artifactId === "string";
      const hasQr = "qrText" in item && typeof item.qrText === "string";
      const hasData = "data" in item && item.data !== undefined;
      const hasUrl = "url" in item && typeof item.url === "string";
      const modeCount = Number(hasArtifact) + Number(hasQr) + Number(hasData) + Number(hasUrl);
      if (modeCount !== 1) {
        throw new ValidationError(
          `Approval attachment[${i}] must specify exactly one of artifactId, data, qrText, or url`,
        );
      }

      const attachmentId = `att-${randomBytes(6).toString("hex")}`;

      if (hasUrl) {
        const parsed = validateExternalUrl((item as { url: string }).url, i);
        const rawPathExt = path.extname(parsed.pathname).toLowerCase();
        const inferredKind: "image" | "file" =
          explicitKind ?? (IMAGE_EXT_SET.has(rawPathExt) ? "image" : "file");
        let urlFileName = "";
        try {
          urlFileName = decodeURIComponent(path.basename(parsed.pathname));
        } catch {
          urlFileName = path.basename(parsed.pathname);
        }
        const fallbackName = urlFileName || parsed.hostname || `link-${i + 1}`;
        const name = sanitizeDisplayName((item as { name?: string }).name, fallbackName);
        prepared.push({
          mode: "url",
          attachmentId,
          name,
          url: parsed.toString(),
          ...(caption ? { caption } : {}),
          kind: inferredKind,
          ...(redactOnResolve ? { redactOnResolve: true } : {}),
        });
        continue;
      }

      let bytes: Uint8Array;
      let mimeType: string;
      let ext: string;
      let name: string;
      let kind: ApprovalAttachmentKind = "image";

      if (hasArtifact) {
        const artifactId = (item as { artifactId: string }).artifactId.trim();
        if (!artifactId) {
          throw new ValidationError(`Approval attachment[${i}] artifactId must not be empty`);
        }
        if (!opts?.runId || !opts.resolveRunArtifact) {
          throw new ValidationError(
            `Approval attachment[${i}] cannot resolve artifactId '${artifactId}' without an active run context`,
          );
        }
        const artifact = opts.resolveRunArtifact(opts.runId, artifactId);
        if (!artifact) {
          throw new ValidationError(
            `Approval attachment[${i}] artifact '${artifactId}' not found in current run`,
          );
        }
        bytes = artifact.bytes;
        const detectedImage = detectImageMimeFromBytes(bytes);
        if (explicitKind === "image" && !detectedImage) {
          throw new ValidationError(
            `Approval attachment[${i}] artifact '${artifact.name}' is not a supported image (PNG, JPEG, WebP, GIF)`,
          );
        }
        if (explicitKind !== "file" && detectedImage) {
          kind = "image";
          mimeType = detectedImage;
          ext = IMAGE_MIME_TO_EXT[detectedImage];
          name = sanitizeDisplayName(artifact.name, `attachment-${i + 1}${ext}`);
        } else {
          kind = "file";
          name = sanitizeDisplayName(artifact.name, `file-${i + 1}`);
          mimeType = sanitizeMimeType(artifact.mimeType, name);
          ext = sanitizeFileExt(name);
        }
      } else if (hasQr) {
        bytes = await renderQrCodePng((item as { qrText: string }).qrText, i);
        mimeType = "image/png";
        ext = ".png";
        name = `qrcode-${i + 1}.png`;
        kind = "qrcode";
      } else {
        const inline = item as {
          data: Uint8Array | string;
          mimeType?: string;
          name?: string;
          kind?: "image" | "file";
        };
        const isFileMode = explicitKind === "file";
        const decoded = decodeInlineBytes(inline.data, inline.mimeType, !isFileMode, i);
        bytes = decoded.bytes;
        totalInlineBytes += bytes.byteLength;
        if (totalInlineBytes > MAX_APPROVAL_TOTAL_BYTES) {
          throw new ValidationError(
            `Total inline approval attachments size (${totalInlineBytes} bytes) exceeds maximum limit (${MAX_APPROVAL_TOTAL_BYTES} bytes)`,
          );
        }
        if (isFileMode) {
          kind = "file";
          name = sanitizeDisplayName(inline.name, `file-${i + 1}`);
          mimeType = sanitizeMimeType(decoded.declaredMime, name);
          ext = sanitizeFileExt(name);
        } else {
          const detected = detectImageMimeFromBytes(bytes);
          if (!detected) {
            throw new ValidationError(
              `Approval attachment[${i}] has unsupported or invalid image format (only PNG, JPEG, WebP, GIF are supported; pass kind: "file" for non-image files)`,
            );
          }
          kind = "image";
          mimeType = detected;
          ext = IMAGE_MIME_TO_EXT[detected];
          name = sanitizeDisplayName(inline.name, `image-${i + 1}${ext}`);
        }
      }

      prepared.push({
        mode: "local",
        attachmentId,
        name,
        mimeType,
        ext,
        bytes,
        ...(caption ? { caption } : {}),
        kind,
        ...(redactOnResolve ? { redactOnResolve: true } : {}),
      });
    }

    const dirSegment = safeDirSegment(approvalId);
    const absDir = path.resolve(this.rootDir, dirSegment);
    if (!absDir.startsWith(`${this.rootDir}${path.sep}`)) {
      throw new ValidationError("Resolved approval attachment directory escapes storage root");
    }

    const hasLocal = prepared.some((p) => p.mode === "local");
    const metas: ApprovalAttachmentMeta[] = [];
    const notificationAttachments: NotificationAttachment[] = [];

    try {
      if (hasLocal) {
        await fsp.mkdir(absDir, { recursive: true });
      }
      for (const item of prepared) {
        if (item.mode === "url") {
          metas.push({
            attachmentId: item.attachmentId,
            name: item.name,
            ...(item.caption ? { caption: item.caption } : {}),
            kind: item.kind,
            url: item.url,
            ...(item.redactOnResolve ? { redactOnResolve: true } : {}),
          });
          continue;
        }
        const fileName = `${item.attachmentId}${item.ext}`;
        const relPath = path.posix.join(dirSegment, fileName);
        const absFile = path.resolve(absDir, fileName);
        if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
          throw new ValidationError("Resolved approval attachment file escapes storage root");
        }
        await fsp.writeFile(absFile, item.bytes);
        metas.push({
          attachmentId: item.attachmentId,
          name: item.name,
          mimeType: item.mimeType,
          sizeBytes: item.bytes.byteLength,
          ...(item.caption ? { caption: item.caption } : {}),
          kind: item.kind,
          ...(item.redactOnResolve ? { redactOnResolve: true } : {}),
          relPath,
        });
        if (
          (item.kind === "image" || item.kind === "qrcode") &&
          item.bytes.byteLength <= MAX_APPROVAL_NOTIFY_INLINE_IMAGE_BYTES
        ) {
          notificationAttachments.push({
            name: item.name,
            mimeType: item.mimeType as ApprovalAttachmentMimeType,
            bytes: item.bytes,
            sizeBytes: item.bytes.byteLength,
            ...(item.caption ? { caption: item.caption } : {}),
          });
        }
      }
    } catch (err) {
      if (hasLocal) {
        await fsp.rm(absDir, { recursive: true, force: true }).catch(() => {});
      }
      throw err;
    }

    return { metas, notificationAttachments };
  }

  async resolveLocalFile(
    meta: ApprovalAttachmentMeta,
    expectedApprovalId?: string,
  ): Promise<{ absFile: string; sizeBytes: number } | null> {
    if (meta.redacted || !meta.relPath) {
      return null;
    }
    if (expectedApprovalId !== undefined) {
      let dirSegment: string;
      try {
        dirSegment = safeDirSegment(expectedApprovalId);
      } catch {
        return null;
      }
      if (!meta.relPath.startsWith(`${dirSegment}/`)) {
        return null;
      }
    }
    const absFile = path.resolve(this.rootDir, meta.relPath);
    if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
      return null;
    }
    try {
      const stat = await fsp.stat(absFile);
      if (!stat.isFile()) return null;
      return { absFile, sizeBytes: stat.size };
    } catch {
      return null;
    }
  }

  redactAttachments(metas: readonly ApprovalAttachmentMeta[]): {
    updated: ApprovalAttachmentMeta[];
    changed: boolean;
    cleanupPromise: Promise<void>;
  } {
    let changed = false;
    const filesToRemove: string[] = [];
    const updated = metas.map((meta) => {
      if (!meta.redactOnResolve || meta.redacted) {
        return meta;
      }
      changed = true;
      if (meta.relPath) {
        const absFile = path.resolve(this.rootDir, meta.relPath);
        if (absFile.startsWith(`${this.rootDir}${path.sep}`)) {
          filesToRemove.push(absFile);
        }
      }
      const { relPath: _removedRelPath, url: _removedUrl, ...rest } = meta;
      return {
        ...rest,
        redacted: true,
      };
    });
    const cleanupPromise =
      filesToRemove.length > 0
        ? Promise.all(filesToRemove.map((f) => fsp.rm(f, { force: true }).catch(() => {}))).then(
            () => undefined,
          )
        : Promise.resolve();
    return { updated, changed, cleanupPromise };
  }

  async deleteApprovalDirs(approvalIds: readonly string[]): Promise<number> {
    let removed = 0;
    for (const approvalId of approvalIds) {
      let dirSegment: string;
      try {
        dirSegment = safeDirSegment(approvalId);
      } catch {
        continue;
      }
      const absDir = path.resolve(this.rootDir, dirSegment);
      if (!absDir.startsWith(`${this.rootDir}${path.sep}`)) {
        continue;
      }
      try {
        await fsp.access(absDir);
        await fsp.rm(absDir, { recursive: true, force: true });
        removed += 1;
      } catch {
        // ignore missing dir or cleanup error
      }
    }
    return removed;
  }

  async cleanupOrphans(
    existingIds: ReadonlySet<string>,
    opts?: { validRelPaths?: ReadonlySet<string>; maxMtimeMs?: number },
  ): Promise<number> {
    const existingSafe = new Set<string>();
    for (const id of existingIds) {
      try {
        existingSafe.add(safeDirSegment(id));
      } catch {
        // ignore
      }
    }
    const maxMtimeMs = opts?.maxMtimeMs;
    const validRelPaths = opts?.validRelPaths;
    let removed = 0;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) {
        continue;
      }
      const absDir = path.resolve(this.rootDir, entry.name);
      if (!absDir.startsWith(`${this.rootDir}${path.sep}`)) {
        continue;
      }
      if (!existingSafe.has(entry.name)) {
        if (maxMtimeMs !== undefined) {
          try {
            const stat = await fsp.stat(absDir);
            if (stat.mtimeMs >= maxMtimeMs) {
              continue;
            }
          } catch {
            continue;
          }
        }
        try {
          await fsp.rm(absDir, { recursive: true, force: true });
          removed += 1;
        } catch {
          // ignore
        }
        continue;
      }
      if (validRelPaths) {
        let files: import("node:fs").Dirent[];
        try {
          files = await fsp.readdir(absDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.isFile() || !SAFE_ID_RE.test(file.name)) {
            continue;
          }
          const relPath = path.posix.join(entry.name, file.name);
          if (validRelPaths.has(relPath)) {
            continue;
          }
          const absFile = path.resolve(absDir, file.name);
          if (!absFile.startsWith(`${this.rootDir}${path.sep}`)) {
            continue;
          }
          if (maxMtimeMs !== undefined) {
            try {
              const stat = await fsp.stat(absFile);
              if (stat.mtimeMs >= maxMtimeMs) {
                continue;
              }
            } catch {
              continue;
            }
          }
          try {
            await fsp.rm(absFile, { force: true });
            removed += 1;
          } catch {
            // ignore
          }
        }
      }
    }
    return removed;
  }
}
