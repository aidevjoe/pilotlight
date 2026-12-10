import type { IncomingMessage, ServerResponse } from "node:http";
import { ValidationError } from "@pilot/contracts";
import type { VisionModelId, VisionModelMirror } from "@pilot/script-runner";
import type { ControlPlaneContext } from "../context.js";
import {
  assertOptionalStringField,
  assertStringField,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from "../http-utils.js";

const VALID_MODEL_IDS = new Set<VisionModelId>(["icon-detect", "icon-embed"]);
const VALID_MIRRORS = new Set<VisionModelMirror>(["hf-mirror", "huggingface"]);

function assertHttpUrl(raw: string, field: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ValidationError(`Field ${field} is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(`Field ${field} must use http or https`);
  }
  return parsed.toString();
}

export async function routeVisionRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/vision/models") {
    const models = await ctx.visionModelManager.listStatus();
    sendJson(res, 200, {
      models,
      modelsDir: ctx.visionModelManager.runtimeModelsDir,
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/vision/models/download") {
    const body = await readJsonBody<Record<string, unknown>>(req);
    const id = assertStringField(body.id, "id", 64) as VisionModelId;
    if (!VALID_MODEL_IDS.has(id)) {
      throw new ValidationError(`Unknown vision model ID: ${id}`);
    }
    const mirrorRaw = assertOptionalStringField(body.mirror, "mirror", 32);
    if (mirrorRaw && !VALID_MIRRORS.has(mirrorRaw as VisionModelMirror)) {
      throw new ValidationError(`Unknown mirror source: ${mirrorRaw}`);
    }
    const mirror = (mirrorRaw as VisionModelMirror | undefined) ?? "hf-mirror";
    const rawCustomUrl = assertOptionalStringField(body.customUrl, "customUrl", 2048);
    const customUrl = rawCustomUrl ? assertHttpUrl(rawCustomUrl, "customUrl") : undefined;
    const expectedSha256 = assertOptionalStringField(body.expectedSha256, "expectedSha256", 128);
    if (expectedSha256 && !/^[a-fA-F0-9]{64}$/.test(expectedSha256)) {
      throw new ValidationError("Field expectedSha256 must be a 64-character hex SHA-256 digest");
    }

    try {
      const status = await ctx.visionModelManager.downloadModel(id, {
        mirror,
        customUrl,
        expectedSha256,
      });
      await ctx.iconDetector.release();
      sendJson(res, 200, { ok: true, model: status });
    } catch (err) {
      sendJson(res, 500, {
        error: "DOWNLOAD_FAILED",
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  const deleteMatch = pathname.match(/^\/api\/vision\/models\/([^/]+)$/);
  if (method === "DELETE" && deleteMatch) {
    const id = safeDecodeURIComponent(deleteMatch[1] ?? "", "model ID").trim() as VisionModelId;
    if (!VALID_MODEL_IDS.has(id)) {
      throw new ValidationError(`Unknown vision model ID: ${id}`);
    }
    const deleted = await ctx.visionModelManager.deleteModel(id);
    await ctx.iconDetector.release();
    sendJson(res, 200, { ok: true, deleted });
    return true;
  }

  return false;
}
