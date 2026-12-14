import type { IncomingMessage, ServerResponse } from "node:http";
import { DEFAULT_HEADLESS_POOL_ID, type ScriptPermission, type TargetKind } from "@pilot/contracts";
import { parseUiHierarchy, ScreenReader } from "@pilot/device-gateway";
import { getSdkDts, type ScriptPlatform } from "@pilot/script-sdk";
import { recordMcpAudit } from "../audit.js";
import { cleanupScheduleReferences, cleanupScriptReferences } from "../cleanup-references.js";
import type { ControlPlaneContext } from "../context.js";
import { computeRunHealthReport } from "../execution/run-health.js";
import { readJsonBody, sendJson } from "../http-utils.js";
import { saveSchedule } from "../schedules/schedule-service.js";
import {
  buildScriptResponseItem,
  collectExportFiles,
  isEditableScriptTextFile,
  rollbackScriptVersion,
  saveEditableScript,
} from "../scripts/script-service.js";
import { readCurrentAppVersion } from "../update-checker.js";
import { ensureConnectedSlot, resolveDeviceOcrBackend } from "./devices/helpers.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export interface McpJsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type McpContentItem =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface McpToolCallResult {
  content: McpContentItem[];
  isError?: boolean;
}

export const SERVER_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "pilot_status",
    description:
      "Get Pilotlight control plane status including runtime mode, devices, active runs, and scripts count.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_list_devices",
    description: "List all registered Android/iOS devices with connection state and active lease.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_inspect_device",
    description:
      "Inspect a device's current screen to retrieve UI hierarchy and/or OCR nodes with bounds and resourceIds.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID (e.g. android:pixel8)" },
        source: {
          type: "string",
          enum: ["auto", "tree", "ocr", "full"],
          description: "Inspection source (default: auto)",
        },
      },
      required: ["deviceId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_screenshot_device",
    description:
      "Capture a live screenshot of a connected device and return it as a multimodal image block plus screen metadata.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
      },
      required: ["deviceId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_device_gesture",
    description:
      "Send a normalized gesture (tap, swipe, back, home, or input_text) to a connected device.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
        kind: {
          type: "string",
          enum: ["tap", "swipe", "back", "home", "input_text"],
          description: "Gesture kind",
        },
        nx: { type: "number", description: "Normalized X coordinate (0..1) for tap/swipe start" },
        ny: { type: "number", description: "Normalized Y coordinate (0..1) for tap/swipe start" },
        nx2: { type: "number", description: "Normalized X coordinate (0..1) for swipe end" },
        ny2: { type: "number", description: "Normalized Y coordinate (0..1) for swipe end" },
        durationMs: { type: "number", description: "Swipe duration in milliseconds" },
        text: { type: "string", description: "Text to input when kind is input_text" },
      },
      required: ["deviceId", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_scripts",
    description: "List all installed Pilotlight scripts with platforms, permissions, and entries.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_get_script",
    description:
      "Read an installed script's manifest metadata and editable source files (e.g. index.ts).",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
      },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_save_script",
    description:
      "Create or update a Pilotlight script (TypeScript/JavaScript source code and manifest) directly on the control plane.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: {
          type: "string",
          description: "Unique script ID (e.g. custom.my_task)",
        },
        name: { type: "string", description: "Display name for the script" },
        sourceCode: {
          type: "string",
          description: "Entry file source code (default index.ts)",
        },
        entry: {
          type: "string",
          description: "Optional entry filename (default: index.ts)",
        },
        version: {
          type: "string",
          description: "Optional semver version (default: 1.0.0)",
        },
        minPilotVersion: {
          type: "string",
          description:
            "Optional minimum Pilotlight host version required by this script (SemVer, e.g. 0.8.0)",
        },
        description: { type: "string", description: "Optional script description" },
        permissions: {
          type: "array",
          items: { type: "string" },
          description:
            "Sandbox permissions (e.g. device.read, device.input, ocr.read, http.outbound)",
        },
        platforms: {
          type: "array",
          items: { type: "string", enum: ["android", "ios", "headless"] },
          description: "Supported platforms (e.g. ['android'], ['headless'])",
        },
        accountEnv: {
          type: "string",
          description:
            "Optional managed env var name for automatic multi-account execution (auto-included in allowedEnv)",
        },
        allowedEnv: {
          type: "array",
          items: { type: "string" },
          description:
            "Env var allowlist required when requesting env.read or env.status (least-privilege)",
        },
        timeoutMs: { type: "number", description: "Execution timeout in ms (default: 30000)" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
            },
            required: ["path", "content"],
          },
          description: "Optional multi-file payload; overrides sourceCode if provided",
        },
      },
      required: ["scriptId", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_eval_snippet",
    description:
      "Execute a temporary TypeScript/JavaScript snippet directly on a device or headless pool for fast debugging and return logs/result.",
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Async snippet body with access to ctx (e.g. 'return await ctx.device.size();')",
        },
        deviceId: {
          type: "string",
          description: "Target device ID (omit to run on headless pool)",
        },
        language: {
          type: "string",
          enum: ["ts", "js"],
          description: "Snippet language (default: ts)",
        },
        permissions: {
          type: "array",
          items: { type: "string" },
          description: "Optional permissions granted to this snippet eval",
        },
        scriptId: {
          type: "string",
          description: "Optional script ID whose assets and env allowlist should be inherited",
        },
        accountEnv: {
          type: "string",
          description: "Optional accountEnv name allowed for ctx.env during snippet eval",
        },
        allowedEnv: {
          type: "array",
          items: { type: "string" },
          description: "Optional env var allowlist for ctx.env during snippet eval",
        },
        timeoutMs: { type: "number", description: "Timeout in ms (default: 20000)" },
        params: {
          type: "object",
          additionalProperties: true,
          description: "Optional params object injected into ctx.params",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_run_script",
    description: "Start a script run on a specific device or the headless execution pool.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        deviceId: {
          type: "string",
          description: "Target device ID (omit or set targetKind='headless' for headless pool)",
        },
        targetKind: {
          type: "string",
          enum: ["device", "headless"],
          description: "Execution target kind (default: device if deviceId is set, else headless)",
        },
        entryId: { type: "string", description: "Optional multi-entry ID" },
        params: {
          type: "object",
          description: "Optional script parameter overrides",
          additionalProperties: true,
        },
      },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_run",
    description:
      "Get status, summary, and recent (tail) logs for a specific runId, with truncation metadata.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Run ID" },
        logLimit: {
          type: "number",
          description: "Max most-recent log events to return (1..500, default: 200)",
        },
        includeDebug: {
          type: "boolean",
          description: "Include debug-level events (default: false)",
        },
        includeEvidence: {
          type: "boolean",
          description: "Hydrate screen OCR/UI evidence snapshots on events (default: false)",
        },
      },
      required: ["runId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_cancel_run",
    description: "Cancel or stop a running or queued script run.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Run ID to cancel" },
      },
      required: ["runId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_schedules",
    description: "List configured schedules and their trigger/enabled status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_get_failure_snapshot",
    description:
      "Retrieve the failure snapshot (multimodal screenshot image, recent actions, and error message) for a failed runId.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Failed run ID" },
      },
      required: ["runId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_open_app",
    description: "Launch an application on a connected device by packageName / bundleId.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
        packageName: {
          type: "string",
          description: "Android package name or iOS bundle ID",
        },
      },
      required: ["deviceId", "packageName"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_open_url",
    description: "Open a URL or deep-link scheme on a connected device.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
        url: { type: "string", description: "URL or app deep-link scheme" },
        packageName: {
          type: "string",
          description: "Optional target app package name to handle the URL",
        },
      },
      required: ["deviceId", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_toggle_script",
    description: "Enable or disable an installed script.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        enabled: { type: "boolean", description: "Whether the script should be enabled" },
      },
      required: ["scriptId", "enabled"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_delete_script",
    description: "Uninstall and delete an installed script if it has no active/queued runs.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID to delete" },
      },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_save_schedule",
    description:
      "Create or update a scheduled task (window, interval, or cron) targeting devices or the headless pool.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Schedule ID (e.g. sched-morning)" },
        label: { type: "string", description: "Display label" },
        enabled: { type: "boolean", description: "Whether schedule is enabled (default: true)" },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional grouping tags (e.g. ['checkin', 'monitor'])",
        },
        scheduleType: {
          type: "string",
          enum: ["window", "interval", "cron"],
          description: "Trigger mode (default: window)",
        },
        targetKind: {
          type: "string",
          enum: ["device", "headless"],
          description: "Target kind (default: device)",
        },
        targetIds: {
          type: "array",
          items: { type: "string" },
          description: "Target device IDs (empty array means all enabled devices)",
        },
        steps: {
          type: "array",
          items: { type: "string" },
          description: "Steps to execute (e.g. ['script:custom.demo'])",
        },
        times: {
          type: "array",
          items: { type: "string" },
          description:
            "Daily trigger times in HH:MM format (default: ['09:00'], e.g. ['09:00', '21:00'])",
        },
        intervalMinutes: { type: "number", description: "Interval in minutes (for interval mode)" },
        cronExpr: {
          type: "string",
          description: "5-field or 6-field cron expression (for cron mode)",
        },
        accountRun: {
          type: "object",
          description:
            "Optional multi-account tuning ({ concurrency?, staggerSeconds?, skipAbnormal?, accountTags? }) for scripts declaring manifest.accountEnv",
        },
      },
      required: ["id", "label", "steps"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_delete_schedule",
    description: "Delete a schedule by ID and clean up any webhook references.",
    inputSchema: {
      type: "object",
      properties: {
        scheduleId: { type: "string", description: "Schedule ID to delete" },
      },
      required: ["scheduleId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_env_vars",
    description:
      "List available environment variable names, remarks, tags, and status (plaintext values are never returned).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_upsert_env_var",
    description:
      "Create or safely update an environment variable entry (toggle enabled, edit remark/tags/status, or rotate value). Never returns plaintext values; overwriting an existing entry's value requires overwriteValue: true.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Existing env var ID to update (omit to create a new entry)",
        },
        name: {
          type: "string",
          description: "Environment variable name (required when creating)",
        },
        value: {
          type: "string",
          description:
            "Secret or config value (required when creating; requires overwriteValue: true when updating an existing entry)",
        },
        overwriteValue: {
          type: "boolean",
          description:
            "Explicit safety confirmation required to overwrite the value of an existing env var (default: false)",
        },
        remark: {
          type: "string",
          description: "Optional human-readable remark (e.g. account label)",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional grouping tags (e.g. ['primary', 'vip'])",
        },
        enabled: { type: "boolean", description: "Whether this entry is enabled" },
        status: {
          type: "string",
          enum: ["active", "expired", "invalid"],
          description: "Optional status update",
        },
        statusMessage: { type: "string", description: "Optional status reason message" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_rollback_script",
    description:
      "Roll back an installed script to its previous version (or a specific installed version from pilot_get_script).",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Script ID to roll back" },
        targetVersion: {
          type: "string",
          description: "Optional specific version to activate (defaults to previous version)",
        },
      },
      required: ["scriptId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_run_health",
    description:
      "Get aggregated task health metrics, daily execution trends, top failing scripts, failed multi-account batches, and expired/invalid credentials over 7, 14, or 30 days.",
    inputSchema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          enum: [7, 14, 30],
          description: "Lookback window in days (7, 14, or 30; default: 7)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_retry_failed_batch",
    description:
      "Re-run failed or blocked accounts from a previous multi-account fan-out batch (expired accounts are skipped by default unless includeExpired is true).",
    inputSchema: {
      type: "object",
      properties: {
        batchId: {
          type: "string",
          description: "Multi-account batch ID (e.g. from pilot_get_run_health)",
        },
        includeExpired: {
          type: "boolean",
          description: "Also retry expired accounts (default: false)",
        },
      },
      required: ["batchId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_runs",
    description:
      "List recent script/task runs with optional filters (status, scriptId, deviceId, targetKind, limit) to find failed or completed runIds.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["queued", "running", "success", "failed", "stopped", "partial"],
          description: "Optional status filter (e.g. 'failed')",
        },
        scriptId: { type: "string", description: "Optional script ID filter" },
        deviceId: { type: "string", description: "Optional device ID filter" },
        targetKind: {
          type: "string",
          enum: ["device", "headless"],
          description: "Optional target kind filter",
        },
        limit: {
          type: "number",
          description: "Max runs to return (1..100, default: 20)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_sdk_docs",
    description:
      "Return the complete @pilot/script-sdk TypeScript type declarations (.d.ts) and permission reference so you can write accurate Pilotlight scripts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pilot_get_foreground",
    description: "Get the current foreground app packageName / bundleId on a connected device.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
      },
      required: ["deviceId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_interventions",
    description:
      "List active runs currently paused waiting for human intervention (waitForHuman), enriched with run metadata and recent decision log lines by default.",
    inputSchema: {
      type: "object",
      properties: {
        includeContext: {
          type: "boolean",
          description: "Include associated run summary and recent log lines (default: true)",
        },
        recentLogLimit: {
          type: "number",
          description:
            "Max recent log lines per intervention when includeContext is true (1..30, default: 10)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_resolve_intervention",
    description: "Resume or abort a run that is waiting for human intervention.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Paused run ID" },
        action: {
          type: "string",
          enum: ["continue", "abort"],
          description: "Whether to continue or abort the run",
        },
        note: { type: "string", description: "Optional operator note" },
      },
      required: ["runId", "action"],
      additionalProperties: false,
    },
  },
];

export const DEVICE_ONLY_MCP_TOOL_NAMES = new Set<string>([
  "pilot_list_devices",
  "pilot_inspect_device",
  "pilot_screenshot_device",
  "pilot_get_foreground",
  "pilot_device_gesture",
  "pilot_open_app",
  "pilot_open_url",
  "pilot_get_failure_snapshot",
]);

export function getAvailableMcpTools(ctx: ControlPlaneContext): readonly McpToolDefinition[] {
  if (ctx.mode === "headless") {
    return SERVER_MCP_TOOLS.filter((t) => !DEVICE_ONLY_MCP_TOOL_NAMES.has(t.name));
  }
  return SERVER_MCP_TOOLS;
}

export const SERVER_MCP_RESOURCES = [
  {
    uri: "pilotlight://sdk/types",
    name: "@pilot/script-sdk Type Declarations",
    description: "Complete TypeScript .d.ts definitions for Pilotlight scripts and permissions.",
    mimeType: "text/plain",
  },
] as const;

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Missing required string argument: ${key}`);
  }
  return val.trim();
}

function clamp01(val: unknown): number {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function okText(data: unknown): McpToolCallResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export async function executeMcpTool(
  ctx: ControlPlaneContext,
  name: string,
  rawArgs: unknown,
  req?: IncomingMessage,
): Promise<McpToolCallResult> {
  if (ctx.mode === "headless" && DEVICE_ONLY_MCP_TOOL_NAMES.has(name)) {
    return {
      isError: true,
      content: [{ type: "text", text: `Tool "${name}" is disabled in headless mode` }],
    };
  }
  const args = asRecord(rawArgs);
  try {
    switch (name) {
      case "pilot_status": {
        return okText({
          version: readCurrentAppVersion(),
          mode: ctx.mode,
          node: process.version,
          devicesCount: ctx.deviceRepo.list().length,
          scriptsCount: ctx.scriptRepo.list().length,
          activeRuns: ctx.runManager.listActiveRuns(),
          queuedRuns: ctx.runManager.listQueuedRuns(),
        });
      }

      case "pilot_list_devices": {
        const leases = new Map(ctx.leaseRepo.listActive().map((l) => [l.deviceId, l]));
        const items = ctx.deviceRepo.list().map((d) => ({
          ...d,
          lease: leases.get(d.deviceId) ?? null,
          connectionStatus:
            ctx.deviceModule?.getDeviceConnectionState(d.deviceId)?.status ?? "unknown",
        }));
        return okText({ items });
      }

      case "pilot_inspect_device": {
        const deviceId = requireString(args, "deviceId");
        const source =
          args.source === "tree" || args.source === "ocr" || args.source === "full"
            ? args.source
            : "auto";
        const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);
        if (source === "tree") {
          const size = await slot.adapter.getDisplaySize();
          const xml = await slot.adapter.dumpHierarchy();
          const parsed = parseUiHierarchy(xml, size.width, size.height);
          return okText({
            deviceId,
            platform: rec.platform,
            width: size.width,
            height: size.height,
            packageName: parsed.packageName,
            source: "ui",
            nodeCount: parsed.nodes.length,
            nodes: parsed.nodes,
          });
        }
        const ocrBackend = resolveDeviceOcrBackend(ctx, rec, slot);
        const reader = new ScreenReader(slot.adapter, ocrBackend);
        const obs = await reader.read({ source });
        return okText({
          deviceId,
          platform: rec.platform,
          width: obs.width,
          height: obs.height,
          packageName: obs.packageName,
          source: obs.source,
          nodeCount: obs.nodes.length,
          nodes: obs.nodes,
        });
      }

      case "pilot_screenshot_device": {
        const deviceId = requireString(args, "deviceId");
        const { slot } = await ensureConnectedSlot(ctx, deviceId);
        const [image, size, packageName] = await Promise.all([
          slot.adapter.screenshot(),
          slot.adapter.getDisplaySize(),
          slot.adapter.currentApp().catch(() => ""),
        ]);
        const mimeType = image[0] === 0xff && image[1] === 0xd8 ? "image/jpeg" : "image/png";
        return {
          content: [
            {
              type: "image",
              data: Buffer.from(image).toString("base64"),
              mimeType,
            },
            {
              type: "text",
              text: JSON.stringify(
                { deviceId, width: size.width, height: size.height, packageName },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "pilot_device_gesture": {
        const deviceId = requireString(args, "deviceId");
        const kind = requireString(args, "kind");
        const { slot } = await ensureConnectedSlot(ctx, deviceId);
        const size = await slot.adapter.getDisplaySize();
        let resultPayload: Record<string, unknown>;
        if (kind === "tap") {
          const x = Math.round(clamp01(args.nx) * size.width);
          const y = Math.round(clamp01(args.ny) * size.height);
          await slot.adapter.click(x, y);
          resultPayload = { ok: true, deviceId, kind, x, y };
        } else if (kind === "swipe") {
          const x1 = Math.round(clamp01(args.nx) * size.width);
          const y1 = Math.round(clamp01(args.ny) * size.height);
          const x2 = Math.round(clamp01(args.nx2) * size.width);
          const y2 = Math.round(clamp01(args.ny2) * size.height);
          const durSec = Math.max(0.05, Math.min(5, Number(args.durationMs ?? 300) / 1000));
          await slot.adapter.swipe(x1, y1, x2, y2, durSec);
          resultPayload = { ok: true, deviceId, kind, x1, y1, x2, y2, durSec };
        } else if (kind === "back") {
          await slot.adapter.back();
          resultPayload = { ok: true, deviceId, kind };
        } else if (kind === "home") {
          await slot.adapter.pressKey("home");
          resultPayload = { ok: true, deviceId, kind };
        } else if (kind === "input_text") {
          const text = typeof args.text === "string" ? args.text : "";
          await slot.adapter.inputText(text);
          resultPayload = { ok: true, deviceId, kind, length: text.length };
        } else {
          throw new Error(`Unsupported gesture kind: ${kind}`);
        }
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "device",
          action: "device.gesture",
          resourceType: "device",
          resourceId: deviceId,
          summary: `Sent gesture "${kind}" to device "${deviceId}" via MCP`,
          detail: { kind },
        });
        return okText(resultPayload);
      }

      case "pilot_list_scripts": {
        const items = ctx.scriptRepo.list().map((s) => buildScriptResponseItem(ctx, s));
        return okText({ items });
      }

      case "pilot_get_script": {
        const scriptId = requireString(args, "scriptId");
        const item = ctx.scriptRepo.getById(scriptId);
        if (!item) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        const activeVer = ctx.scriptVersionRepo.getActive(scriptId);
        const entryFile = item.manifest.entry || "index.ts";
        const files: Array<{ path: string; content: string }> = [];
        if (activeVer) {
          let installDir = activeVer.installDir;
          try {
            const onDisk = await ctx.scriptInstaller.getVersion(scriptId, activeVer.version);
            if (onDisk?.installDir) installDir = onDisk.installDir;
          } catch {
            // fallback to DB path
          }
          for (const diskFile of collectExportFiles(installDir)) {
            if (diskFile.name === "manifest.json") continue;
            if (isEditableScriptTextFile(diskFile.name)) {
              files.push({ path: diskFile.name, content: diskFile.content.toString("utf8") });
            }
          }
        }
        if (files.length === 0) {
          files.push({ path: entryFile, content: item.sourceCode || "" });
        }
        return okText({
          scriptId,
          name: item.name,
          version: activeVer?.version ?? item.version,
          entry: entryFile,
          manifest: item.manifest,
          files,
        });
      }

      case "pilot_save_script": {
        const scriptId = requireString(args, "scriptId");
        const scriptName = requireString(args, "name");
        const permissions = Array.isArray(args.permissions)
          ? args.permissions.filter((p): p is ScriptPermission => typeof p === "string")
          : undefined;
        const platforms = Array.isArray(args.platforms)
          ? args.platforms.filter(
              (p): p is ScriptPlatform => p === "android" || p === "ios" || p === "headless",
            )
          : undefined;
        const files = Array.isArray(args.files)
          ? args.files.map((rawFile) => {
              const f = asRecord(rawFile);
              return {
                path: requireString(f, "path"),
                content: typeof f.content === "string" ? f.content : "",
              };
            })
          : undefined;
        const prevScript = ctx.scriptRepo.getById(scriptId);
        const { item, installed } = await saveEditableScript(ctx, {
          scriptId,
          name: scriptName,
          version: typeof args.version === "string" ? args.version : undefined,
          minPilotVersion:
            typeof args.minPilotVersion === "string" ? args.minPilotVersion : undefined,
          entry: typeof args.entry === "string" ? args.entry : undefined,
          sourceCode: typeof args.sourceCode === "string" ? args.sourceCode : undefined,
          files,
          permissions,
          platforms,
          timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
          description: typeof args.description === "string" ? args.description : undefined,
          accountEnv: typeof args.accountEnv === "string" ? args.accountEnv : undefined,
          allowedEnv: Array.isArray(args.allowedEnv)
            ? args.allowedEnv.filter((v): v is string => typeof v === "string")
            : undefined,
          enabled: true,
        });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.save",
          resourceType: "script",
          resourceId: scriptId,
          resourceName: scriptName,
          summary: `${prevScript ? "Updated" : "Created"} script "${scriptName}" (v${installed.version}) via MCP`,
          detail: {
            isNew: !prevScript,
            version: installed.version,
            permissions: installed.manifest.permissions,
          },
        });
        return okText({
          ok: true,
          item,
          version: installed.version,
        });
      }

      case "pilot_eval_snippet": {
        const code = requireString(args, "code");
        const deviceId = typeof args.deviceId === "string" ? args.deviceId.trim() : "";
        const targetKind: TargetKind = deviceId ? "device" : "headless";
        const targetId = deviceId || DEFAULT_HEADLESS_POOL_ID;
        const language = args.language === "js" ? "js" : "ts";
        const permissions = Array.isArray(args.permissions)
          ? args.permissions.filter((p): p is ScriptPermission => typeof p === "string")
          : undefined;
        const scriptId =
          typeof args.scriptId === "string" && args.scriptId.trim()
            ? args.scriptId.trim()
            : undefined;
        const accountEnv =
          typeof args.accountEnv === "string" && args.accountEnv.trim()
            ? args.accountEnv.trim()
            : undefined;
        const allowedEnv = Array.isArray(args.allowedEnv)
          ? args.allowedEnv
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim())
              .filter(Boolean)
          : undefined;
        const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : 20_000;
        const params =
          args.params && typeof args.params === "object" && !Array.isArray(args.params)
            ? (args.params as Record<string, unknown>)
            : undefined;
        const result = await ctx.runManager.runSnippetEval({
          targetKind,
          targetId,
          code,
          language,
          scriptId,
          permissions,
          accountEnv,
          allowedEnv,
          timeoutMs,
          params,
        });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.eval_snippet",
          outcome: result.ok ? "success" : "failure",
          resourceType: "snippet",
          resourceId: scriptId ?? targetId,
          summary: `Evaluated ${language} snippet on ${targetKind}:${targetId} via MCP`,
          detail: {
            targetKind,
            targetId,
            language,
            scriptId,
            permissions,
            ok: result.ok,
            durationMs: result.durationMs,
          },
        });
        return okText(result);
      }

      case "pilot_run_script": {
        const scriptId = requireString(args, "scriptId");
        const deviceId = typeof args.deviceId === "string" ? args.deviceId.trim() : "";
        const targetKind: TargetKind =
          args.targetKind === "headless" || (!deviceId && args.targetKind !== "device")
            ? "headless"
            : "device";
        const targetId = targetKind === "headless" ? DEFAULT_HEADLESS_POOL_ID : deviceId;
        if (!targetId) {
          throw new Error("deviceId is required when targetKind is device");
        }
        const entryId = typeof args.entryId === "string" ? args.entryId.trim() : undefined;
        const run = await ctx.runManager.startScriptRun({
          targetKind,
          targetId,
          scriptId,
          entryId,
          params:
            args.params && typeof args.params === "object" && !Array.isArray(args.params)
              ? (args.params as Record<string, unknown>)
              : undefined,
        });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.run",
          resourceType: "script",
          resourceId: scriptId,
          summary: `Started script "${scriptId}" on ${targetKind}:${targetId} via MCP`,
          detail: { targetKind, targetId, entryId, runId: run.runId, batchId: run.batchId },
        });
        return okText({ ok: true, ...run });
      }

      case "pilot_get_run": {
        const runId = requireString(args, "runId");
        const run = ctx.runRepo.getRun(runId);
        if (!run) {
          throw new Error(`Run not found: ${runId}`);
        }
        const logLimit =
          typeof args.logLimit === "number" && Number.isFinite(args.logLimit)
            ? Math.max(1, Math.min(500, Math.floor(args.logLimit)))
            : 200;
        const includeDebug = args.includeDebug === true;
        const includeEvidence = args.includeEvidence === true;
        const page = ctx.runRepo.tailEvents({
          runId: run.runId,
          limit: logLimit,
          includeDebug,
          includeEvidence,
        });
        const artifacts = ctx.runRepo.listArtifacts(run.runId).map((a) => ({
          artifactId: a.artifactId,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          createdAt: a.createdAt,
          url: `/api/runs/${encodeURIComponent(a.runId)}/artifacts/${encodeURIComponent(a.artifactId)}`,
        }));
        return okText({
          run,
          events: page.items,
          logMeta: {
            totalCount: page.totalCount,
            returnedCount: page.items.length,
            hasMore: page.hasMore,
            truncated: page.hasMore,
            firstSeq: page.firstSeq,
            lastSeq: page.lastSeq,
          },
          artifacts,
        });
      }

      case "pilot_cancel_run": {
        const runId = requireString(args, "runId");
        const cancelled = await ctx.runManager.stopRun(runId, "Cancelled via MCP");
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "run.cancel",
          resourceType: "run",
          resourceId: runId,
          summary: `Cancelled run "${runId}" via MCP`,
          detail: { stopped: cancelled.stopped },
        });
        return okText({ ok: true, runId, cancelled });
      }

      case "pilot_list_schedules": {
        return okText({ items: ctx.scheduleRepo.listSchedules() });
      }

      case "pilot_get_failure_snapshot": {
        const runId = requireString(args, "runId");
        const snap = ctx.runRepo.getFailureSnapshot(runId);
        if (!snap) {
          throw new Error(`No failure snapshot found for runId: ${runId}`);
        }
        return {
          content: [
            {
              type: "image",
              data: Buffer.from(snap.image).toString("base64"),
              mimeType: snap.mime,
            },
            {
              type: "text",
              text: JSON.stringify(
                {
                  runId: snap.runId,
                  deviceId: snap.deviceId,
                  capturedAt: snap.capturedAt,
                  width: snap.width,
                  height: snap.height,
                  errorMessage: snap.errorMessage,
                  actions: snap.actions,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "pilot_open_app": {
        const deviceId = requireString(args, "deviceId");
        const packageName = requireString(args, "packageName");
        const { slot } = await ensureConnectedSlot(ctx, deviceId);
        await slot.adapter.startApp(packageName);
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "device",
          action: "device.open_app",
          resourceType: "device",
          resourceId: deviceId,
          summary: `Opened app "${packageName}" on device "${deviceId}" via MCP`,
          detail: { packageName },
        });
        return okText({ ok: true, deviceId, packageName });
      }

      case "pilot_open_url": {
        const deviceId = requireString(args, "deviceId");
        const targetUrl = requireString(args, "url");
        const packageName =
          typeof args.packageName === "string" && args.packageName.trim()
            ? args.packageName.trim()
            : undefined;
        const { slot } = await ensureConnectedSlot(ctx, deviceId);
        await slot.adapter.startUrl(targetUrl, packageName);
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "device",
          action: "device.open_url",
          resourceType: "device",
          resourceId: deviceId,
          summary: `Opened URL on device "${deviceId}" via MCP`,
          detail: { packageName },
        });
        return okText({ ok: true, deviceId, url: targetUrl, packageName });
      }

      case "pilot_toggle_script": {
        const scriptId = requireString(args, "scriptId");
        if (typeof args.enabled !== "boolean") {
          throw new Error("Missing required boolean argument: enabled");
        }
        const existing = ctx.scriptRepo.getById(scriptId);
        if (!existing) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        const updated = ctx.scriptRepo.upsert({
          ...existing,
          enabled: args.enabled,
        });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.toggle",
          resourceType: "script",
          resourceId: scriptId,
          resourceName: existing.name,
          summary: `${updated.enabled ? "Enabled" : "Disabled"} script "${existing.name}" via MCP`,
          detail: { enabled: updated.enabled },
        });
        return okText({ ok: true, scriptId, enabled: updated.enabled });
      }

      case "pilot_delete_script": {
        const scriptId = requireString(args, "scriptId");
        const { activeRunIds, queuedRunIds } = ctx.runManager.isScriptInUse(scriptId);
        if (activeRunIds.length > 0 || queuedRunIds.length > 0) {
          throw new Error(
            `Script ${scriptId} is currently in use (${activeRunIds.length} running, ${queuedRunIds.length} queued)`,
          );
        }
        const existing = ctx.scriptRepo.getById(scriptId);
        const removed = await ctx.scriptInstaller.uninstallScript(scriptId);
        const deleted = ctx.scriptRepo.delete(scriptId);
        ctx.patrolRepo.deleteByActivityPrefix(`script:${scriptId}`);
        const clearedKvEntries = ctx.kvRepo.deleteByNamespacePrefix(`script:${scriptId}`);
        const refCleanup = cleanupScriptReferences(ctx, scriptId);
        if (deleted) {
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "script",
            action: "script.delete",
            resourceType: "script",
            resourceId: scriptId,
            resourceName: existing?.name ?? scriptId,
            summary: `Deleted script "${existing?.name ?? scriptId}" via MCP`,
            detail: { removedVersions: removed.removedVersions, clearedKvEntries },
          });
        }
        return okText({
          ok: true,
          scriptId,
          deleted,
          removedVersions: removed.removedVersions,
          clearedKvEntries,
          ...refCleanup,
        });
      }

      case "pilot_save_schedule": {
        const id = requireString(args, "id");
        const label = requireString(args, "label");
        const existingSched = ctx.scheduleRepo.getSchedule(id);
        const payload: Record<string, unknown> = {
          ...args,
          id,
          label,
        };
        // 新建默认 window 调度且未显式传入 times 时沿用工具文档默认值 ["09:00"]
        if (
          !existingSched &&
          (payload.scheduleType === undefined || payload.scheduleType === "window") &&
          payload.times === undefined
        ) {
          payload.times = ["09:00"];
        }
        const { saved, prev: prevSched } = saveSchedule(ctx, payload, { preserveExisting: true });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "schedule",
          action: "schedule.save",
          resourceType: "schedule",
          resourceId: saved.id,
          resourceName: saved.label,
          summary: `${prevSched ? "Updated" : "Created"} schedule "${saved.label}" via MCP`,
          detail: {
            isNew: !prevSched,
            scheduleType: saved.scheduleType,
            targetKind: saved.targetKind,
            enabled: saved.enabled,
          },
        });
        return okText({ ok: true, item: saved });
      }

      case "pilot_delete_schedule": {
        const scheduleId = requireString(args, "scheduleId");
        const existing = ctx.scheduleRepo.getSchedule(scheduleId);
        const deleted = ctx.scheduleRepo.deleteSchedule(scheduleId);
        const refCleanup = cleanupScheduleReferences(ctx, scheduleId);
        if (deleted) {
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "schedule",
            action: "schedule.delete",
            resourceType: "schedule",
            resourceId: scheduleId,
            resourceName: existing?.label ?? scheduleId,
            summary: `Deleted schedule "${existing?.label ?? scheduleId}" via MCP`,
          });
        }
        return okText({ ok: true, scheduleId, deleted, ...refCleanup });
      }

      case "pilot_list_env_vars": {
        const items = ctx.envRepo.list().map((v) => ({
          id: v.id,
          name: v.name,
          remark: v.remark,
          tags: v.tags,
          enabled: v.enabled,
          status: v.status,
          statusMessage: v.statusMessage,
        }));
        return okText({ items });
      }

      case "pilot_upsert_env_var": {
        const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
        const name =
          typeof args.name === "string" && args.name.trim() ? args.name.trim() : undefined;
        const value = typeof args.value === "string" ? args.value : undefined;
        const overwriteValue = args.overwriteValue === true;
        const remark = typeof args.remark === "string" ? args.remark : undefined;
        const tags = Array.isArray(args.tags)
          ? args.tags
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim())
              .filter(Boolean)
          : undefined;
        const enabled = typeof args.enabled === "boolean" ? args.enabled : undefined;
        const status =
          args.status === "active" || args.status === "expired" || args.status === "invalid"
            ? args.status
            : undefined;
        const statusMessage =
          typeof args.statusMessage === "string" ? args.statusMessage : undefined;

        const redactEnv = (v: ReturnType<typeof ctx.envRepo.create>) => ({
          id: v.id,
          name: v.name,
          remark: v.remark,
          tags: v.tags,
          enabled: v.enabled,
          status: v.status,
          statusMessage: v.statusMessage,
        });

        if (id) {
          const existing = ctx.envRepo.getById(id);
          if (!existing) {
            throw new Error(`Env var not found: ${id}`);
          }
          if (value !== undefined && !overwriteValue) {
            throw new Error(
              "Refusing to overwrite an existing env var value without overwriteValue: true",
            );
          }
          const updated = ctx.envRepo.update(id, {
            ...(name !== undefined ? { name } : {}),
            ...(value !== undefined ? { value } : {}),
            ...(remark !== undefined ? { remark } : {}),
            ...(tags !== undefined ? { tags } : {}),
            ...(enabled !== undefined ? { enabled } : {}),
          });
          if (!updated) {
            throw new Error(`Env var not found: ${id}`);
          }
          const finalRec = status
            ? (ctx.envRepo.markStatus(id, status, statusMessage) ?? updated)
            : updated;
          recordMcpAudit(ctx, req, {
            toolName: "pilot_upsert_env_var",
            category: "env",
            action: "env.update",
            resourceType: "env",
            resourceId: id,
            resourceName: finalRec.name,
            summary: `Updated env var "${finalRec.name}" via MCP`,
            detail: { valueChanged: value !== undefined, status },
          });
          return okText({ ok: true, created: false, item: redactEnv(finalRec) });
        }

        if (!name || value === undefined) {
          throw new Error("Both name and value are required when creating a new env var");
        }
        const created = ctx.envRepo.create({
          name,
          value,
          ...(remark !== undefined ? { remark } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
        });
        const finalRec = status
          ? (ctx.envRepo.markStatus(created.id, status, statusMessage) ?? created)
          : created;
        recordMcpAudit(ctx, req, {
          toolName: "pilot_upsert_env_var",
          category: "env",
          action: "env.create",
          resourceType: "env",
          resourceId: finalRec.id,
          resourceName: finalRec.name,
          summary: `Created env var "${finalRec.name}" via MCP`,
        });
        return okText({ ok: true, created: true, item: redactEnv(finalRec) });
      }

      case "pilot_rollback_script": {
        const scriptId = requireString(args, "scriptId");
        const targetVersion =
          typeof args.targetVersion === "string" && args.targetVersion.trim()
            ? args.targetVersion.trim()
            : undefined;
        const fromVersion = ctx.scriptRepo.getById(scriptId)?.version;
        const result = await rollbackScriptVersion(ctx, scriptId, targetVersion);
        if (!result) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.rollback",
          resourceType: "script",
          resourceId: scriptId,
          resourceName: result.item.name,
          summary: `Rolled back script "${result.item.name}" from v${fromVersion} to v${result.rolled.version} via MCP`,
          detail: { fromVersion, toVersion: result.rolled.version },
        });
        return okText({
          ok: true,
          scriptId,
          activeVersion: result.rolled.version,
          item: result.item,
        });
      }

      case "pilot_get_run_health": {
        const rawDays = typeof args.days === "number" && Number.isFinite(args.days) ? args.days : 7;
        return okText(computeRunHealthReport(ctx, rawDays));
      }

      case "pilot_retry_failed_batch": {
        const batchId = requireString(args, "batchId");
        const includeExpired = args.includeExpired === true;
        const result = await ctx.runManager.retryFailedFanOutBatch(batchId, { includeExpired });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "batch.retry_failed",
          resourceType: "batch",
          resourceId: batchId,
          summary: `Retried ${result.totalAccounts} account(s) from batch "${batchId}" via MCP`,
          detail: {
            newBatchId: result.batchId,
            envName: result.envName,
            totalAccounts: result.totalAccounts,
            includeExpired,
          },
        });
        return okText({ ok: true, ...result });
      }

      case "pilot_list_runs": {
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(100, Math.floor(args.limit)))
            : 20;
        const statusFilter = typeof args.status === "string" ? args.status.trim() : "";
        const deviceId = typeof args.deviceId === "string" ? args.deviceId.trim() : "";
        const scriptId = typeof args.scriptId === "string" ? args.scriptId.trim() : "";
        const targetKind: TargetKind | undefined =
          args.targetKind === "headless"
            ? "headless"
            : args.targetKind === "device" || deviceId
              ? "device"
              : undefined;
        const fetched = ctx.runRepo.listRuns({
          ...(targetKind ? { targetKind } : {}),
          ...(deviceId ? { targetId: deviceId } : {}),
          ...(scriptId ? { scriptId } : {}),
          limit: statusFilter ? Math.min(500, limit * 5) : limit,
        });
        const items = statusFilter
          ? fetched.filter((r) => r.status === statusFilter).slice(0, limit)
          : fetched.slice(0, limit);
        return okText({ items });
      }

      case "pilot_get_sdk_docs": {
        return { content: [{ type: "text", text: getSdkDts() }] };
      }

      case "pilot_get_foreground": {
        const deviceId = requireString(args, "deviceId");
        const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);
        const packageName = await slot.adapter.currentApp();
        return okText({ ok: true, deviceId, platform: rec.platform, packageName });
      }

      case "pilot_list_interventions": {
        const includeContext = args.includeContext !== false;
        const recentLogLimit =
          typeof args.recentLogLimit === "number" && Number.isFinite(args.recentLogLimit)
            ? Math.max(1, Math.min(30, Math.floor(args.recentLogLimit)))
            : 10;
        const active = ctx.runManager.listActiveInterventions();
        if (!includeContext) {
          return okText({ items: active });
        }
        const items = active.map((iv) => {
          const run = ctx.runRepo.getRun(iv.runId);
          const events = ctx.runRepo
            .tailEvents({ runId: iv.runId, limit: recentLogLimit })
            .items.map((e) => ({
              seq: e.seq,
              ts: e.ts,
              level: e.level,
              kind: e.kind,
              message: e.message,
              ...(e.reason ? { reason: e.reason } : {}),
              ...(e.step ? { step: e.step } : {}),
            }));
          return {
            ...iv,
            run: run
              ? {
                  label: run.label,
                  scriptId: run.scriptId,
                  entryId: run.entryId,
                  targetKind: run.targetKind,
                  targetId: run.targetId,
                  status: run.status,
                  startedAt: run.startedAt,
                }
              : undefined,
            recentEvents: events,
          };
        });
        return okText({ items });
      }

      case "pilot_resolve_intervention": {
        const runId = requireString(args, "runId");
        const action =
          args.action === "abort"
            ? "abort"
            : args.action === "continue" || args.action === "resume"
              ? "continue"
              : "";
        if (!action) {
          throw new Error("Invalid action: must be 'continue' or 'abort'");
        }
        const note = typeof args.note === "string" ? args.note.trim() : undefined;
        const resolved = ctx.runManager.resolveHumanIntervention(runId, action, note);
        if (!resolved.ok) {
          throw new Error(`Run ${runId} is not currently waiting for manual intervention`);
        }
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "intervention.resolve",
          resourceType: "run",
          resourceId: runId,
          summary: `Resolved human intervention on run "${runId}" (${action}) via MCP`,
          detail: { action, ...(note ? { note } : {}) },
        });
        return okText({ ok: true, runId, action });
      }

      default:
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown MCP tool: ${name}` }],
        };
    }
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }
}

export async function handleMcpJsonRpc(
  ctx: ControlPlaneContext,
  msg: McpJsonRpcRequest,
  req?: IncomingMessage,
): Promise<McpJsonRpcResponse | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;

  switch (msg.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: {
            name: "pilotlight-mcp",
            version: readCurrentAppVersion(),
          },
        },
      };
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: getAvailableMcpTools(ctx) },
      };
    case "resources/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { resources: SERVER_MCP_RESOURCES },
      };
    case "resources/read": {
      const params = asRecord(msg.params);
      const uri = typeof params.uri === "string" ? params.uri.trim() : "";
      if (uri !== "pilotlight://sdk/types") {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: "pilotlight://sdk/types",
              mimeType: "text/plain",
              text: getSdkDts(),
            },
          ],
        },
      };
    }
    case "tools/call": {
      const params = asRecord(msg.params);
      const toolName = typeof params.name === "string" ? params.name : "";
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing tool name in tools/call" },
        };
      }
      const result = await executeMcpTool(ctx, toolName, params.arguments, req);
      return { jsonrpc: "2.0", id, result };
    }
    default:
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      };
  }
}

/**
 * Streamable HTTP MCP 路由：POST /api/mcp
 * 自动复用控制面的 Bearer Token / Session 鉴权，支持 Docker / NAS / 云端 AI 客户端直连。
 */
export async function routeMcpRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  if (url.pathname !== "/api/mcp") {
    return false;
  }
  if (method === "DELETE") {
    // Streamable HTTP 会话结束通知（无状态服务直接返回 204）
    res.statusCode = 204;
    res.end();
    return true;
  }
  if (method !== "POST") {
    res.setHeader("Allow", "POST, DELETE");
    sendJson(res, 405, {
      error: "METHOD_NOT_ALLOWED",
      message: "Pilotlight MCP endpoint accepts JSON-RPC 2.0 requests via HTTP POST /api/mcp",
    });
    return true;
  }
  let rawBody: unknown;
  try {
    rawBody = await readJsonBody<unknown>(req, 8 * 1024 * 1024);
  } catch {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    return true;
  }
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Empty JSON-RPC batch" },
      });
      return true;
    }
    const responses: McpJsonRpcResponse[] = [];
    for (const entry of rawBody) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as McpJsonRpcRequest).method !== "string"
      ) {
        responses.push({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid JSON-RPC request" },
        });
        continue;
      }
      const resp = await handleMcpJsonRpc(ctx, entry as McpJsonRpcRequest, req);
      if (resp) responses.push(resp);
    }
    if (responses.length === 0) {
      res.statusCode = 202;
      res.end();
      return true;
    }
    sendJson(res, 200, responses);
    return true;
  }
  const body = rawBody as McpJsonRpcRequest;
  if (!body || typeof body !== "object" || typeof body.method !== "string") {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC request" },
    });
    return true;
  }
  const response = await handleMcpJsonRpc(ctx, body, req);
  if (response === null) {
    res.statusCode = 202;
    res.end();
    return true;
  }
  sendJson(res, 200, response);
  return true;
}
