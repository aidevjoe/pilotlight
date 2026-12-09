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
  assertSafeOutboundHttpUrl,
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

const PROVIDERS: readonly OcrProvider[] = ["native", "custom", "baidu", "aliyun"];
const COORD_SPACES: readonly OcrCoordSpace[] = ["auto", "pixel", "normalized"];

function assertProvider(value: unknown): OcrProvider | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !PROVIDERS.includes(value as OcrProvider)) {
    throw new ValidationError(`字段 provider 必须是 ${PROVIDERS.join(" | ")} 之一`);
  }
  return value as OcrProvider;
}

function assertCoordSpace(value: unknown): OcrCoordSpace | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !COORD_SPACES.includes(value as OcrCoordSpace)) {
    throw new ValidationError(`字段 coordSpace 必须是 ${COORD_SPACES.join(" | ")} 之一`);
  }
  return value as OcrCoordSpace;
}

function assertTimeout(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 500 || value > 120_000) {
    throw new ValidationError("字段 timeoutMs 必须是 500 ~ 120000 之间的整数");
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
      throw new ValidationError(`字段 headers.${key} 必须是字符串`);
    }
    if (/[\r\n]/.test(key) || /[\r\n]/.test(item)) {
      throw new ValidationError(`字段 headers.${key} 不能包含换行符`);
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
    throw new ValidationError("请先填写 OCR 服务地址，再测试连接");
  }
  const endpoint = assertSafeOutboundHttpUrl(rawEndpoint, "url");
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
      throw new ValidationError("imageBase64 解码后为空");
    }
    bytes = decoded;
  } else if (deviceId) {
    const rec = ctx.deviceRepo.getById(deviceId);
    if (!rec) {
      throw new ValidationError(`未登记设备: ${deviceId}`);
    }
    const slot = ctx.gateway.getSlot(deviceId);
    if (!slot) {
      throw new ValidationError(`设备 ${deviceId} 尚未连接，无法取测试截图`);
    }
    const size = await slot.adapter.getDisplaySize();
    bytes = await slot.adapter.screenshot();
    deviceLabel = `${rec.name || rec.deviceId}（${size.width}×${size.height}）`;
  } else {
    throw new ValidationError(
      "测试连接需要一张真实截图：请先在设备页连接并选择设备，或用小图通过 imageBase64 传入",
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
