import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type OcrBackend,
  type OcrCoordSpace,
  type OcrProvider,
  ValidationError,
} from "@pilot/contracts";
import { createOcrBackend, isOcrError } from "@pilot/device-gateway";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalPlainObject,
  assertOptionalStringField,
  assertSafeOutboundHttpUrlWithDns,
  readJsonBody,
  sendJson,
} from "../http-utils.js";

interface OcrTestBody {
  url?: unknown;
  provider?: unknown;
  headers?: unknown;
  timeoutMs?: unknown;
  coordSpace?: unknown;
  deviceId?: unknown;
  imageBase64?: unknown;
}

const PROVIDERS: readonly OcrProvider[] = ["native", "custom"];
const COORD_SPACES: readonly OcrCoordSpace[] = ["auto", "pixel", "normalized"];

function assertProvider(value: unknown): OcrProvider | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !PROVIDERS.includes(value as OcrProvider)) {
    throw new ValidationError(`Field provider must be one of ${PROVIDERS.join(" | ")}`);
  }
  return value as OcrProvider;
}

function assertCoordSpace(value: unknown): OcrCoordSpace | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !COORD_SPACES.includes(value as OcrCoordSpace)) {
    throw new ValidationError(`Field coordSpace must be one of ${COORD_SPACES.join(" | ")}`);
  }
  return value as OcrCoordSpace;
}

function assertTimeout(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 500 || value > 120_000) {
    throw new ValidationError("Field timeoutMs must be an integer between 500 and 120000");
  }
  return value;
}

function assertHeaders(value: unknown): Record<string, string> | undefined {
  const record = assertOptionalPlainObject(value, "headers");
  if (!record) {
    return undefined;
  }
  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(record)) {
    if (typeof item !== "string") {
      throw new ValidationError(`Field headers.${key} must be a string`);
    }
    if (/[\r\n]/.test(key) || /[\r\n]/.test(item)) {
      throw new ValidationError(`Field headers.${key} cannot contain newlines`);
    }
    headers[key] = item;
  }
  return headers;
}

/**
 * `POST /api/ocr/test`：只验证「OCR API 服务」本身，不改变已保存配置。
 * 图片优先取请求体中的 `imageBase64`（小图），否则用 `deviceId` 的当前截图。
 */
export async function routeOcrRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (method !== "POST" || url.pathname !== "/api/ocr/test") {
    return false;
  }

  const body = await readJsonBody<OcrTestBody>(req);
  const cfg = ctx.configRepo.getConfig();
  const rawEndpoint = assertOptionalStringField(body.url, "url", 2_048) ?? cfg.ocr.api.url.trim();
  if (!rawEndpoint) {
    throw new ValidationError("Enter an OCR service URL before testing the connection");
  }
  const endpoint = await assertSafeOutboundHttpUrlWithDns(rawEndpoint, "url");
  const provider = assertProvider(body.provider) ?? cfg.ocr.provider;
  const headers = assertHeaders(body.headers) ?? cfg.ocr.api.headers;
  const timeoutMs = assertTimeout(body.timeoutMs) ?? cfg.ocr.api.timeoutMs;
  const coordSpace = assertCoordSpace(body.coordSpace) ?? cfg.ocr.api.coordSpace;
  const deviceId = assertOptionalStringField(body.deviceId, "deviceId", 256);

  let bytes: Uint8Array | undefined;
  let deviceLabel = "";
  const imageBase64 = assertOptionalStringField(body.imageBase64, "imageBase64", 900_000);
  if (imageBase64) {
    const raw = imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, "");
    const decoded = Buffer.from(raw, "base64");
    if (decoded.byteLength === 0) {
      throw new ValidationError("Decoded imageBase64 is empty");
    }
    bytes = decoded;
  } else if (deviceId) {
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`Unregistered device: ${deviceId}`);
    }
    const dm = ctx.deviceModule;
    if (!dm) {
      sendJson(res, 501, {
        error: "DEVICE_MODULE_DISABLED",
        message: "Device module is disabled in headless mode",
      });
      return true;
    }
    const slot = dm.gateway.getSlot(deviceId);
    if (!slot) {
      throw new ValidationError(
        `Device ${deviceId} is not connected; cannot capture test screenshot`,
      );
    }
    const size = await slot.adapter.getDisplaySize();
    bytes = await slot.adapter.screenshot();
    deviceLabel = `${rec.name || rec.deviceId}（${size.width}×${size.height}）`;
  } else {
    throw new ValidationError(
      "Testing OCR requires a real screenshot: connect and select a device first, or pass a sample image via imageBase64",
    );
  }

  const started = Date.now();
  const backend: OcrBackend = createOcrBackend({
    config: {
      ...cfg.ocr,
      mode: "api",
      platform: { android: "api", ios: "api" },
      provider,
      api: { ...cfg.ocr.api, url: endpoint, headers, timeoutMs, coordSpace },
    },
    platform: "android",
  });

  try {
    const result = await backend.recognize(bytes);
    sendJson(res, 200, {
      ok: true,
      endpoint,
      engine: result.engine,
      hasCoordinates: result.nodes.length > 0,
      nodeCount: result.nodes.length,
      unpositionedCount: result.unpositioned.length,
      warnings: result.warnings,
      sample: result.nodes.slice(0, 5),
      unpositionedSample: result.unpositioned.slice(0, 5).map((line) => line.text),
      device: deviceLabel || undefined,
      latencyMs: Math.max(1, Date.now() - started),
    });
  } catch (error) {
    if (!isOcrError(error)) {
      throw error;
    }
    sendJson(res, 200, {
      ok: false,
      endpoint,
      engine: { provider, mode: "api", platform: "android", name: backend.name },
      error: { code: error.code, message: error.message, retryable: error.retryable },
      latencyMs: Math.max(1, Date.now() - started),
    });
  }
  return true;
}
