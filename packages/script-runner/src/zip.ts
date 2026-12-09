import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK_TYPE = 0o120000;

export const DEFAULT_MAX_ZIP_FILES = 100;
export const DEFAULT_MAX_ZIP_BYTES = 10 * 1024 * 1024; // 10 MiB

export class ZipSecurityError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ZipSecurityError";
    this.code = code;
  }
}

export interface ExtractZipOptions {
  maxFiles?: number;
  maxTotalBytes?: number;
}

export interface ExtractZipResult {
  files: string[];
  totalBytes: number;
}

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
  mode?: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0;
    const tableVal = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = (tableVal ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateEntryPath(rawName: string): { normalized: string; isDir: boolean } {
  if (!rawName || rawName.includes("\0")) {
    throw new ZipSecurityError("ZIP_INVALID_PATH", `Invalid archive path: '${rawName}'`);
  }
  if (rawName.includes("\\") || rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) {
    throw new ZipSecurityError("ZIP_SLIP", `Absolute or backslash path rejected: '${rawName}'`);
  }
  const isDir = rawName.endsWith("/");
  const trimmed = isDir ? rawName.slice(0, -1) : rawName;
  if (!trimmed) {
    throw new ZipSecurityError("ZIP_INVALID_PATH", `Empty archive path: '${rawName}'`);
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new ZipSecurityError(
        "ZIP_SLIP",
        `Path traversal or empty segment rejected: '${rawName}'`,
      );
    }
  }
  return { normalized: segments.join("/"), isDir };
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        return i;
      }
    }
  }
  throw new ZipSecurityError("ZIP_INVALID_FORMAT", "End of central directory not found");
}

function ensureSafeDestination(destRootReal: string, relativePosixPath: string): string {
  const parts = relativePosixPath.split("/");
  let current = destRootReal;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!part) continue;
    current = path.join(current, part);
    if (fs.existsSync(current)) {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new ZipSecurityError("ZIP_SYMLINK", `Refusing to traverse non-directory: ${current}`);
      }
    } else {
      fs.mkdirSync(current, { mode: 0o755 });
    }
  }
  const target = path.resolve(destRootReal, ...parts);
  if (!target.startsWith(destRootReal + path.sep)) {
    throw new ZipSecurityError("ZIP_SLIP", `Resolved path escapes target directory: ${target}`);
  }
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw new ZipSecurityError("ZIP_SYMLINK", `Refusing to overwrite symlink: ${target}`);
  }
  return target;
}

/**
 * Zero-dependency strict ZIP extractor built on `node:zlib`:
 * - Parses Central Directory + Local File Headers
 * - Rejects path traversal (`..`, backslashes, absolute paths), symlinks, encrypted entries,
 *   multi-disk archives, zip bombs (declared & actual inflated bytes), and file count overflow.
 */
export async function safeExtractZip(
  zipBytes: Uint8Array,
  destDir: string,
  options: ExtractZipOptions = {},
): Promise<ExtractZipResult> {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_ZIP_FILES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_ZIP_BYTES;
  const buf = Buffer.isBuffer(zipBytes)
    ? zipBytes
    : Buffer.from(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  if (buf.length < 22) {
    throw new ZipSecurityError("ZIP_INVALID_FORMAT", "ZIP buffer too small");
  }

  const eocdOffset = findEocdOffset(buf);
  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buf.readUInt16LE(eocdOffset + 6);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0) {
    throw new ZipSecurityError("ZIP_UNSUPPORTED", "Multi-disk ZIP archives are not supported");
  }
  if (totalEntries > maxFiles) {
    throw new ZipSecurityError(
      "ZIP_LIMIT_FILES",
      `Archive contains ${totalEntries} entries, exceeding limit of ${maxFiles}`,
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipSecurityError("ZIP_INVALID_FORMAT", "Central directory exceeds archive bounds");
  }

  fs.mkdirSync(destDir, { recursive: true });
  const destRootReal = fs.realpathSync(destDir);

  let cursor = cdOffset;
  let totalBytes = 0;
  let fileCount = 0;
  const seenFiles = new Set<string>();
  const extractedFiles: string[] = [];

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new ZipSecurityError("ZIP_INVALID_FORMAT", "Truncated central directory header");
    }
    if (buf.readUInt32LE(cursor) !== CD_SIGNATURE) {
      throw new ZipSecurityError("ZIP_INVALID_FORMAT", "Invalid central directory signature");
    }

    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new ZipSecurityError("ZIP_INVALID_FORMAT", "Central directory entry out of bounds");
    }
    const rawName = buf.subarray(cursor + 46, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;

    if ((flags & 0x0001) !== 0) {
      throw new ZipSecurityError("ZIP_ENCRYPTED", `Encrypted entry rejected: ${rawName}`);
    }

    const unixMode = (externalAttr >>> 16) & 0xffff;
    if ((unixMode & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK_TYPE) {
      throw new ZipSecurityError("ZIP_SYMLINK", `Symlink entry rejected: ${rawName}`);
    }

    const { normalized, isDir } = validateEntryPath(rawName);
    if (isDir) {
      continue;
    }

    fileCount += 1;
    if (fileCount > maxFiles) {
      throw new ZipSecurityError(
        "ZIP_LIMIT_FILES",
        `Archive file count exceeds limit of ${maxFiles}`,
      );
    }
    if (seenFiles.has(normalized)) {
      throw new ZipSecurityError("ZIP_DUPLICATE", `Duplicate entry rejected: ${normalized}`);
    }
    seenFiles.add(normalized);

    if (method !== 0 && method !== 8) {
      throw new ZipSecurityError(
        "ZIP_UNSUPPORTED",
        `Unsupported compression method ${method} for ${normalized}`,
      );
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new ZipSecurityError(
        "ZIP_INVALID_FORMAT",
        `Invalid local header offset for ${normalized}`,
      );
    }
    if (buf.readUInt32LE(localHeaderOffset) !== LFH_SIGNATURE) {
      throw new ZipSecurityError(
        "ZIP_INVALID_FORMAT",
        `Invalid local header signature for ${normalized}`,
      );
    }

    const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const lfhName = buf
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen)
      .toString("utf8");
    if (lfhName !== rawName) {
      throw new ZipSecurityError(
        "ZIP_INVALID_FORMAT",
        `Local header name mismatch: ${lfhName} !== ${rawName}`,
      );
    }

    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new ZipSecurityError(
        "ZIP_INVALID_FORMAT",
        `Compressed data out of bounds: ${normalized}`,
      );
    }

    const remainingBudget = maxTotalBytes - totalBytes;
    if (uncompressedSize > remainingBudget) {
      throw new ZipSecurityError(
        "ZIP_LIMIT_BYTES",
        `Archive exceeds max total size of ${maxTotalBytes} bytes`,
      );
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw new ZipSecurityError("ZIP_INVALID_FORMAT", `Stored size mismatch for ${normalized}`);
      }
      content = Buffer.from(compressedSlice);
    } else {
      try {
        content = zlib.inflateRawSync(compressedSlice, {
          maxOutputLength: remainingBudget,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("maxOutputLength") || msg.includes("Cannot create a Buffer")) {
          throw new ZipSecurityError(
            "ZIP_LIMIT_BYTES",
            `Decompressed archive exceeds max total size of ${maxTotalBytes} bytes`,
          );
        }
        throw new ZipSecurityError("ZIP_CORRUPT", `Failed to inflate ${normalized}: ${msg}`);
      }
      if (content.length !== uncompressedSize) {
        throw new ZipSecurityError(
          "ZIP_INVALID_FORMAT",
          `Inflated size mismatch for ${normalized} (header=${uncompressedSize}, actual=${content.length})`,
        );
      }
    }

    if (crc32(content) !== expectedCrc) {
      throw new ZipSecurityError("ZIP_CORRUPT", `CRC32 mismatch for ${normalized}`);
    }

    totalBytes += content.length;
    const targetPath = ensureSafeDestination(destRootReal, normalized);
    fs.writeFileSync(targetPath, content);
    extractedFiles.push(normalized);
  }

  return { files: extractedFiles, totalBytes };
}

/**
 * Minimal ZIP writer (DEFLATE/STORE) used for bundling templates and tests.
 */
export function createZipBuffer(entries: ReadonlyArray<ZipEntryInput>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawData =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : Buffer.from(entry.content);
    const checksum = crc32(rawData);
    const compressed = rawData.length > 0 ? zlib.deflateRawSync(rawData) : rawData;
    const useDeflate = compressed.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : rawData;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(LFH_SIGNATURE, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    const unixMode = entry.mode ?? 0o100644;
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(CD_SIGNATURE, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix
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
