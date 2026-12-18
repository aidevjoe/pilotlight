import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_HEADLESS_POOL_ID,
  DEVICE_KEYS,
  isDeviceKey,
  LOG_KINDS,
  LOG_LEVELS,
  type LogKind,
  type LogLevel,
  type ScriptPermission,
  type TargetKind,
  type TextNode,
} from "@pilot/contracts";
import { parseUiHierarchy, ScreenReader } from "@pilot/device-gateway";
import { generateHeadlessScript, parseHttpImport } from "@pilot/script-runner";
import { getSdkDts, type ScriptPlatform } from "@pilot/script-sdk";
import { recordMcpAudit } from "../audit.js";
import { cleanupScheduleReferences, cleanupScriptReferences } from "../cleanup-references.js";
import type { ControlPlaneContext } from "../context.js";
import { computeRunHealthReport } from "../execution/run-health.js";
import { PayloadTooLargeError, readJsonBody, sendJson } from "../http-utils.js";
import { saveSchedule } from "../schedules/schedule-service.js";
import {
  deduplicateScriptId,
  parseFormatInput,
  parseImpersonateOption,
  validateImportedScriptId,
} from "../scripts/http-import-service.js";
import {
  buildScriptResponseItem,
  collectExportFiles,
  installScriptZip,
  isEditableScriptTextFile,
  resolveScriptAssetContext,
  rollbackScriptVersion,
  saveEditableScript,
} from "../scripts/script-service.js";
import { unwrapTtlValue } from "../scripts/session-device-handle.js";
import { readCurrentAppVersion } from "../update-checker.js";
import {
  detectImageMime,
  executeTemplateMatch,
  parseNormalizedRegion,
} from "../vision/template-match-service.js";
import {
  ensureConnectedSlot,
  ensureDeviceOcr,
  probeDeviceHealth,
  resolveDeviceOcrBackend,
  stopDeviceApp,
  wakeDeviceScreen,
} from "./devices/helpers.js";
import { assertValidEnvName } from "./env.js";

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
      "Inspect a device's current screen to retrieve UI hierarchy and/or OCR nodes with bounds and resourceIds (supports minScore, normalized ROI region, same-frame multimodal screenshot, and raw hierarchy XML).",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID (e.g. android:pixel8)" },
        source: {
          type: "string",
          enum: ["auto", "tree", "ocr", "full"],
          description: "Inspection source (default: auto)",
        },
        minScore: {
          type: "number",
          description: "Optional minimum OCR confidence score (0..1) to include",
        },
        region: {
          type: "array",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
          description:
            "Optional normalized ROI [x1, y1, x2, y2] in 0..1 to filter returned nodes by center point",
        },
        includeScreenshot: {
          type: "boolean",
          description:
            "Attach the same-frame device screenshot as a multimodal image block (default: false)",
        },
        includeHierarchy: {
          type: "boolean",
          description: "Include raw UI hierarchy XML string in the response (default: false)",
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
      "Send a normalized gesture or hardware input (tap, long_click, double_click, swipe, back, home, press_key, input_text, or wake) to a connected device.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
        kind: {
          type: "string",
          enum: [
            "tap",
            "long_click",
            "double_click",
            "swipe",
            "back",
            "home",
            "press_key",
            "input_text",
            "wake",
          ],
          description: "Gesture or input kind",
        },
        nx: {
          type: "number",
          description: "Normalized X coordinate (0..1) for tap/long_click/double_click/swipe start",
        },
        ny: {
          type: "number",
          description: "Normalized Y coordinate (0..1) for tap/long_click/double_click/swipe start",
        },
        nx2: { type: "number", description: "Normalized X coordinate (0..1) for swipe end" },
        ny2: { type: "number", description: "Normalized Y coordinate (0..1) for swipe end" },
        durationMs: {
          type: "number",
          description:
            "Duration in milliseconds for swipe (default: 300) or long_click (default: 600)",
        },
        intervalMs: {
          type: "number",
          description: "Interval in milliseconds between taps for double_click (default: 80)",
        },
        key: {
          type: "string",
          enum: [...DEVICE_KEYS],
          description:
            "Key name when kind is press_key (return, enter, back, home, tab, delete, space)",
        },
        text: { type: "string", description: "Text to input when kind is input_text" },
      },
      required: ["deviceId", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_list_scripts",
    description:
      "List all installed Pilotlight scripts with platforms, permissions, entries, and version history (omits sourceCode by default to keep responses compact).",
    inputSchema: {
      type: "object",
      properties: {
        includeSource: {
          type: "boolean",
          description: "Include entry sourceCode for each script (default: false)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_script",
    description:
      "Read an installed script's manifest metadata, installed versions, image assets list, filePaths, and (optionally) editable source files.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        includeSource: {
          type: "boolean",
          description:
            "Include editable source file contents in files[] (default: true; set false for lightweight metadata/filePaths/assets/versions only)",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of specific text file paths to return when includeSource is true (e.g. ['index.ts', 'src/popup.ts'])",
        },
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
        triggerMode: {
          type: "string",
          enum: ["standard", "cooldown"],
          description:
            "Runtime trigger protocol (default: 'standard'; set 'cooldown' for periodic patrol scripts)",
        },
        defaultInQueue: {
          type: "boolean",
          description: "Whether a single-entry script is included in the default batch queue",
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
            "Env var allowlist required when requesting env.read, env.status, or env.write (least-privilege)",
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
        dryRun: {
          type: "boolean",
          description:
            "Run snippet in dry-run mode (isolates ctx.store writes and device side effects where applicable; default: false)",
        },
        includeArtifacts: {
          type: "boolean",
          description:
            "Return artifacts saved via ctx.run.saveArtifact as multimodal image blocks and inline UTF-8 textArtifacts (default: true)",
        },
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
    description:
      "Start a script run on a specific device or the headless execution pool, with optional dryRun, busyPolicy, and synchronous waitSec completion.",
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
        dryRun: {
          type: "boolean",
          description: "Run script in dry-run mode (default: false)",
        },
        busyPolicy: {
          type: "string",
          enum: ["queue", "reject"],
          description: "Policy when target device/pool is busy (default: queue)",
        },
        waitSec: {
          type: "number",
          description:
            "Optional synchronous wait timeout in seconds (0..120, default: 0). When > 0, waits for completion and returns final run record, artifacts, and recentEvents.",
        },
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
      "Get status, summary, artifacts list, and filtered logs for a specific runId (supports levels, kinds, grep, seq cursors, and frameRange filtering).",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Run ID" },
        logLimit: {
          type: "number",
          description: "Max log events to return (1..500, default: 200)",
        },
        includeDebug: {
          type: "boolean",
          description: "Include debug-level events (default: false)",
        },
        levels: {
          type: "array",
          items: { type: "string", enum: ["debug", "info", "warn", "error"] },
          description: "Optional exact log level allowlist",
        },
        minLevel: {
          type: "string",
          enum: ["debug", "info", "warn", "error"],
          description: "Optional minimum log level threshold",
        },
        kinds: {
          type: "array",
          items: {
            type: "string",
            enum: ["log", "action", "decision", "lifecycle", "console", "step"],
          },
          description: "Optional log event kind filter",
        },
        grep: {
          type: "string",
          description: "Optional substring filter across message, reason, step, and meta",
        },
        sinceSeq: {
          type: "number",
          description: "Forward pagination cursor: return events with seq > sinceSeq (ascending)",
        },
        beforeSeq: {
          type: "number",
          description: "Backward pagination cursor: return latest events with seq < beforeSeq",
        },
        frameRange: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "Optional inclusive [minFrameSeq, maxFrameSeq] filter on event frameSeq",
        },
        includeEvidence: {
          type: "boolean",
          description:
            "Hydrate screen OCR/UI evidence snapshots inline on every event (default: false; prefer pilot_get_run_frame for single-frame inspection)",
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
    description:
      "Launch, force-stop, or restart an application on a connected device by packageName / bundleId.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Target device ID" },
        packageName: {
          type: "string",
          description: "Android package name or iOS bundle ID",
        },
        action: {
          type: "string",
          enum: ["start", "stop", "restart"],
          description: "App lifecycle action (default: start; stop/restart are Android-only)",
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
  {
    name: "pilot_match_template",
    description:
      "Match a template image (installed script asset or base64) against a live device screen or an offline frame (saved run artifact, failure snapshot, or screenshotBase64) and return ranked candidate hits with scores and bounds. Lower threshold (e.g. 0.2) to inspect below-threshold candidates.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: {
          type: "string",
          description: "Script ID owning the template asset (pair with assetPath)",
        },
        assetPath: {
          type: "string",
          description: "Relative template asset path inside script (e.g. 'assets/close.png')",
        },
        templateBase64: {
          type: "string",
          description:
            "Raw base64 (or data URI) template image (alternative to scriptId + assetPath)",
        },
        deviceId: {
          type: "string",
          description:
            "Connected device ID to capture a live frame (omit when matching an offline frame)",
        },
        runId: {
          type: "string",
          description: "Run ID of an offline image artifact (pair with artifactId)",
        },
        artifactId: {
          type: "string",
          description: "Image artifact ID saved by ctx.run.saveArtifact (pair with runId)",
        },
        failureSnapshotRunId: {
          type: "string",
          description:
            "Run ID whose saved failure snapshot image should be used as the target frame",
        },
        screenshotBase64: {
          type: "string",
          description: "Offline target screenshot as base64 (or data URI)",
        },
        logicalSize: {
          type: "object",
          properties: {
            width: { type: "number" },
            height: { type: "number" },
          },
          description:
            "Optional logical screen dimensions for scaling offline screenshot coordinates",
        },
        threshold: {
          type: "number",
          description: "Minimum similarity score (0.1..0.99; default 0.85, or 0.68 for edge mode)",
        },
        mode: {
          type: "string",
          enum: ["auto", "pixel", "edge", "mask"],
          description: "Template matching mode (default: auto)",
        },
        region: {
          type: "array",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
          description: "Normalized ROI [x1, y1, x2, y2] in 0..1",
        },
        scales: {
          type: "array",
          items: { type: "number" },
          description: "Relative multi-scale factors, e.g. [0.9, 1.0, 1.1] (max 12)",
        },
        templateBaseWidth: {
          type: "number",
          description: "Reference screen width in pixels where the template was captured",
        },
        grayscale: {
          type: "boolean",
          description: "Use grayscale matching (default: true; set false to distinguish colors)",
        },
        maxResults: {
          type: "number",
          description: "Maximum candidate hits to return after NMS (1..50, default: 10)",
        },
        includeScreenshot: {
          type: "boolean",
          description:
            "Also attach the target screenshot as a multimodal image block (default: false)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_script_asset",
    description:
      "Read an installed script's image asset (e.g. 'assets/close.png' from pilot_get_script) as a multimodal image block plus metadata.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        path: {
          type: "string",
          description: "Relative image asset path (e.g. 'assets/close.png')",
        },
      },
      required: ["scriptId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_put_script_asset",
    description:
      "Upload, replace, or delete an image asset (.png/.jpg/.jpeg/.webp) in an installed script's active version directory without repackaging the whole script.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        path: {
          type: "string",
          description: "Relative image asset path (e.g. 'assets/close.png')",
        },
        contentBase64: {
          type: "string",
          description: "Base64-encoded image bytes (or data URI); required unless delete is true",
        },
        delete: {
          type: "boolean",
          description: "Set true to delete the image asset instead of writing it (default: false)",
        },
      },
      required: ["scriptId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_run_artifact",
    description:
      "Retrieve the content of a saved run artifact (from pilot_get_run's artifacts list). Returns a multimodal image block for images or UTF-8 text for JSON/CSV/plain-text artifacts.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Run ID" },
        artifactId: { type: "string", description: "Artifact ID from pilot_get_run" },
      },
      required: ["runId", "artifactId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_get_run_frame",
    description:
      "Read a specific deduplicated screen observation frame (UI/OCR nodes, packageName, screenSize, unpositionedText) by runId and frameSeq.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Run ID" },
        frameSeq: {
          type: "number",
          description: "Positive integer frame sequence number (e.g. 137)",
        },
      },
      required: ["runId", "frameSeq"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_script_store",
    description:
      "Inspect or clean a script's private persistent KV store (ctx.store), automatically unwrapping TTL envelopes and optionally spanning account namespaces.",
    inputSchema: {
      type: "object",
      properties: {
        scriptId: { type: "string", description: "Installed script ID" },
        action: {
          type: "string",
          enum: ["list", "get", "delete", "clear"],
          description: "KV store action",
        },
        key: { type: "string", description: "Key name (required when action is get or delete)" },
        prefix: {
          type: "string",
          description: "Optional key prefix filter when action is list",
        },
        accountEnvId: {
          type: "string",
          description:
            "Optional account env ID to target isolated namespace script:<scriptId>:env:<accountEnvId>",
        },
        includeAccountNamespaces: {
          type: "boolean",
          description:
            "When action is list or clear without accountEnvId, also span all script:<scriptId>:env:* account namespaces (default: false)",
        },
      },
      required: ["scriptId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_device_diagnose",
    description:
      "Run a unified device health probe (ADB/Swipt transport state, OCR reachability/latency, lease, scrcpy) and optionally self-heal by reconnecting or ensuring/restarting Android on-device OCR.",
    inputSchema: {
      type: "object",
      properties: {
        deviceId: { type: "string", description: "Registered target device ID" },
        reconnect: {
          type: "boolean",
          description:
            "Force-reconnect the device transport slot before the final health probe (default: false)",
        },
        ensureOcr: {
          type: "boolean",
          description: "Ensure Android on-device OCR service is running (default: false)",
        },
        forceRestartOcr: {
          type: "boolean",
          description:
            "Force-restart Android on-device OCR service (implies ensureOcr; default: false)",
        },
      },
      required: ["deviceId"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_install_zip",
    description:
      "Install or upgrade a complete Pilotlight script ZIP archive (manifest.json, multi-file source, and binary assets) from base64.",
    inputSchema: {
      type: "object",
      properties: {
        zipBase64: {
          type: "string",
          description:
            "Base64-encoded ZIP package (supports optional data:application/zip;base64, prefix)",
        },
        expectedSha256: {
          type: "string",
          description: "Optional expected hex SHA-256 digest of the raw ZIP bytes",
        },
        activate: {
          type: "boolean",
          description:
            "Activate the installed version immediately (default: true; set false to stage a new version for an already-installed script without activating)",
        },
      },
      required: ["zipBase64"],
      additionalProperties: false,
    },
  },
  {
    name: "pilot_import_http_script",
    description:
      "Parse a cURL command (or multi-cURL / HAR 1.2 JSON) and generate a draft defineHeadlessScript (manifest + TypeScript sourceCode) without saving to disk or returning plaintext values for recognized credential headers (review warnings for any secrets in query parameters or request bodies). Use pilot_save_script to install the generated draft after review.",
    inputSchema: {
      type: "object",
      properties: {
        raw: {
          type: "string",
          description: "Raw cURL command(s) or HAR 1.2 JSON string",
        },
        format: {
          type: "string",
          enum: ["auto", "curl", "har"],
          description: "Input format (default: auto)",
        },
        selectedIndices: {
          type: "array",
          items: { type: "number" },
          description: "Optional request indices to include (defaults to all non-noise requests)",
        },
        scriptId: { type: "string", description: "Optional target script ID override" },
        name: { type: "string", description: "Optional script display name override" },
        description: { type: "string", description: "Optional script description override" },
        envName: {
          type: "string",
          description: "Optional env var name for extracted credentials",
        },
        useAccountEnv: {
          type: "boolean",
          description:
            "Bind credential via manifest.accountEnv with ctx.env.markCurrent (default: true; set false to use allowedEnv without markCurrent)",
        },
        impersonate: {
          type: "string",
          enum: ["chrome", "firefox", "okhttp", "ios18", "off"],
          description:
            "TLS/HTTP2 fingerprint profile override (omit to auto-detect from User-Agent, or 'off' to disable)",
        },
      },
      required: ["raw"],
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
  "pilot_match_template",
  "pilot_device_diagnose",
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

function filterInspectNodes(
  nodes: readonly TextNode[],
  width: number,
  height: number,
  region?: [number, number, number, number],
  minScore?: number,
): TextNode[] {
  return nodes.filter((node) => {
    if (minScore !== undefined && node.score < minScore) {
      return false;
    }
    if (region && width > 0 && height > 0) {
      const [rx1, ry1, rx2, ry2] = region;
      const cx = (node.bounds[0] + node.bounds[2]) / 2 / width;
      const cy = (node.bounds[1] + node.bounds[3]) / 2 / height;
      if (cx < rx1 || cx > rx2 || cy < ry1 || cy > ry2) {
        return false;
      }
    }
    return true;
  });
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
        let minScore: number | undefined;
        if (args.minScore !== undefined) {
          const parsedMinScore = Number(args.minScore);
          if (!Number.isFinite(parsedMinScore) || parsedMinScore < 0 || parsedMinScore > 1) {
            throw new Error("minScore must be a finite number between 0 and 1");
          }
          minScore = parsedMinScore;
        }
        let region: [number, number, number, number] | undefined;
        if (args.region !== undefined) {
          region = parseNormalizedRegion(args.region);
          if (!region) {
            throw new Error("region must be [x1, y1, x2, y2] in 0..1 with x2 > x1 and y2 > y1");
          }
        }
        const includeScreenshot = args.includeScreenshot === true;
        const includeHierarchy = args.includeHierarchy === true;
        const { rec, slot } = await ensureConnectedSlot(ctx, deviceId);

        const buildInspectResult = (
          payload: Record<string, unknown>,
          screenshotBytes?: Uint8Array,
        ): McpToolCallResult => {
          if (screenshotBytes && screenshotBytes.byteLength > 0) {
            return {
              content: [
                {
                  type: "image",
                  data: Buffer.from(screenshotBytes).toString("base64"),
                  mimeType: detectImageMime(screenshotBytes),
                },
                { type: "text", text: JSON.stringify(payload, null, 2) },
              ],
            };
          }
          return okText(payload);
        };

        if (source === "tree") {
          const size = await slot.adapter.getDisplaySize();
          const xml = await slot.adapter.dumpHierarchy();
          const parsed = parseUiHierarchy(xml, size.width, size.height);
          const nodes = filterInspectNodes(parsed.nodes, size.width, size.height, region, minScore);
          const screenshotBytes = includeScreenshot ? await slot.adapter.screenshot() : undefined;
          return buildInspectResult(
            {
              deviceId,
              platform: rec.platform,
              width: size.width,
              height: size.height,
              packageName: parsed.packageName,
              source: "ui",
              nodeCount: nodes.length,
              ...(region || minScore !== undefined ? { totalNodeCount: parsed.nodes.length } : {}),
              ...(region ? { region } : {}),
              ...(minScore !== undefined ? { minScore } : {}),
              nodes,
              ...(includeHierarchy ? { hierarchyXml: xml } : {}),
            },
            screenshotBytes,
          );
        }
        const ocrBackend = resolveDeviceOcrBackend(ctx, rec, slot);
        const reader = new ScreenReader(slot.adapter, ocrBackend);
        const obs = await reader.read({
          source,
          ...(minScore !== undefined ? { minScore } : {}),
        });
        const nodes = filterInspectNodes(obs.nodes, obs.width, obs.height, region, minScore);
        const [screenshotBytes, hierarchyXml] = await Promise.all([
          includeScreenshot ? (obs.image ?? slot.adapter.screenshot()) : Promise.resolve(undefined),
          includeHierarchy
            ? slot.adapter.dumpHierarchy().catch(() => "")
            : Promise.resolve(undefined),
        ]);
        return buildInspectResult(
          {
            deviceId,
            platform: rec.platform,
            width: obs.width,
            height: obs.height,
            packageName: obs.packageName,
            source: obs.source,
            nodeCount: nodes.length,
            ...(region || minScore !== undefined ? { totalNodeCount: obs.nodes.length } : {}),
            ...(region ? { region } : {}),
            ...(minScore !== undefined ? { minScore } : {}),
            nodes,
            ...(obs.unpositionedText && obs.unpositionedText.length > 0
              ? { unpositionedText: obs.unpositionedText }
              : {}),
            ...(obs.ocrWarnings && obs.ocrWarnings.length > 0
              ? { ocrWarnings: obs.ocrWarnings }
              : {}),
            ...(obs.ocrEngine ? { ocrEngine: obs.ocrEngine } : {}),
            ...(includeHierarchy ? { hierarchyXml } : {}),
          },
          screenshotBytes,
        );
      }

      case "pilot_screenshot_device": {
        const deviceId = requireString(args, "deviceId");
        const { slot } = await ensureConnectedSlot(ctx, deviceId);
        const [image, size, packageName] = await Promise.all([
          slot.adapter.screenshot(),
          slot.adapter.getDisplaySize(),
          slot.adapter.currentApp().catch(() => ""),
        ]);
        const mimeType = detectImageMime(image);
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
        let resultPayload: Record<string, unknown>;
        let auditDetail: Record<string, unknown> = { kind };
        if (kind === "wake") {
          const wakeResult = await wakeDeviceScreen(ctx, deviceId);
          resultPayload = { ...wakeResult, kind };
        } else {
          const { slot } = await ensureConnectedSlot(ctx, deviceId);
          if (kind === "tap") {
            const size = await slot.adapter.getDisplaySize();
            const x = Math.round(clamp01(args.nx) * size.width);
            const y = Math.round(clamp01(args.ny) * size.height);
            await slot.adapter.click(x, y);
            resultPayload = { ok: true, deviceId, kind, x, y };
          } else if (kind === "long_click") {
            const size = await slot.adapter.getDisplaySize();
            const x = Math.round(clamp01(args.nx) * size.width);
            const y = Math.round(clamp01(args.ny) * size.height);
            const durationMs = Math.max(100, Math.min(5000, Number(args.durationMs ?? 600) || 600));
            const durSec = durationMs / 1000;
            await slot.adapter.swipe(x, y, x, y, durSec, "drag");
            resultPayload = { ok: true, deviceId, kind, x, y, durationMs };
          } else if (kind === "double_click") {
            const size = await slot.adapter.getDisplaySize();
            const x = Math.round(clamp01(args.nx) * size.width);
            const y = Math.round(clamp01(args.ny) * size.height);
            const intervalMs = Math.max(20, Math.min(500, Number(args.intervalMs ?? 80) || 80));
            await slot.adapter.click(x, y);
            await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
            await slot.adapter.click(x, y);
            resultPayload = { ok: true, deviceId, kind, x, y, intervalMs };
          } else if (kind === "swipe") {
            const size = await slot.adapter.getDisplaySize();
            const x1 = Math.round(clamp01(args.nx) * size.width);
            const y1 = Math.round(clamp01(args.ny) * size.height);
            const x2 = Math.round(clamp01(args.nx2) * size.width);
            const y2 = Math.round(clamp01(args.ny2) * size.height);
            const rawDurMs = Number(args.durationMs ?? 300);
            const durSec = Math.max(
              0.05,
              Math.min(5, (Number.isFinite(rawDurMs) ? rawDurMs : 300) / 1000),
            );
            await slot.adapter.swipe(x1, y1, x2, y2, durSec);
            resultPayload = { ok: true, deviceId, kind, x1, y1, x2, y2, durSec };
          } else if (kind === "back") {
            await slot.adapter.back();
            resultPayload = { ok: true, deviceId, kind };
          } else if (kind === "home") {
            await slot.adapter.pressKey("home");
            resultPayload = { ok: true, deviceId, kind };
          } else if (kind === "press_key") {
            const key = requireString(args, "key");
            if (!isDeviceKey(key)) {
              throw new Error(`Unsupported key "${key}". Allowed keys: ${DEVICE_KEYS.join(", ")}`);
            }
            await slot.adapter.pressKey(key);
            resultPayload = { ok: true, deviceId, kind, key };
            auditDetail = { kind, key };
          } else if (kind === "input_text") {
            const text = typeof args.text === "string" ? args.text : "";
            await slot.adapter.inputText(text);
            resultPayload = { ok: true, deviceId, kind, length: text.length };
          } else {
            throw new Error(`Unsupported gesture kind: ${kind}`);
          }
        }
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "device",
          action: "device.gesture",
          outcome: resultPayload.ok === false ? "failure" : "success",
          resourceType: "device",
          resourceId: deviceId,
          summary: `Sent gesture "${kind}" to device "${deviceId}" via MCP`,
          detail: auditDetail,
        });
        return okText(resultPayload);
      }

      case "pilot_list_scripts": {
        const includeSource = args.includeSource === true;
        const items = ctx.scriptRepo
          .list()
          .map((s) => buildScriptResponseItem(ctx, s, { includeSource }));
        return okText({ items });
      }

      case "pilot_get_script": {
        const scriptId = requireString(args, "scriptId");
        const item = ctx.scriptRepo.getById(scriptId);
        if (!item) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        const includeSource = args.includeSource !== false;
        const pathFilter = Array.isArray(args.paths)
          ? new Set(
              args.paths
                .filter((p): p is string => typeof p === "string")
                .map((p) => p.trim().replace(/\\/g, "/"))
                .filter(Boolean),
            )
          : null;
        const versions = ctx.scriptVersionRepo.listByScript(scriptId);
        const activeVer = versions.find((v) => v.isActive) ?? versions[0];
        const entryFile = item.manifest.entry || "index.ts";
        const allTextFiles: Array<{ path: string; content: string; sizeBytes: number }> = [];
        const assets: Array<{ path: string; sizeBytes: number }> = [];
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
              allTextFiles.push({
                path: diskFile.name,
                content: diskFile.content.toString("utf8"),
                sizeBytes: diskFile.content.byteLength,
              });
            } else {
              assets.push({ path: diskFile.name, sizeBytes: diskFile.content.byteLength });
            }
          }
        }
        if (allTextFiles.length === 0) {
          const fallbackSrc = item.sourceCode || "";
          allTextFiles.push({
            path: entryFile,
            content: fallbackSrc,
            sizeBytes: Buffer.byteLength(fallbackSrc, "utf8"),
          });
        }
        allTextFiles.sort((a, b) => {
          if (a.path === entryFile) return -1;
          if (b.path === entryFile) return 1;
          return a.path.localeCompare(b.path);
        });
        assets.sort((a, b) => a.path.localeCompare(b.path));
        const filePaths = allTextFiles.map((f) => ({ path: f.path, sizeBytes: f.sizeBytes }));
        const files = includeSource
          ? allTextFiles
              .filter((f) => !pathFilter || pathFilter.size === 0 || pathFilter.has(f.path))
              .map((f) => ({ path: f.path, content: f.content }))
          : undefined;
        return okText({
          scriptId,
          name: item.name,
          version: activeVer?.version ?? item.version,
          enabled: item.enabled,
          entry: entryFile,
          manifest: activeVer?.manifest ?? item.manifest,
          versions: versions.map((v) => ({
            version: v.version,
            isActive: v.isActive,
            packageSha256: v.packageSha256,
            installedAt: v.installedAt,
          })),
          filePaths,
          assets,
          ...(files !== undefined ? { files } : {}),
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
          triggerMode:
            args.triggerMode === "standard" || args.triggerMode === "cooldown"
              ? args.triggerMode
              : undefined,
          defaultInQueue:
            typeof args.defaultInQueue === "boolean" ? args.defaultInQueue : undefined,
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
        const dryRun = args.dryRun === true;
        const includeArtifacts = args.includeArtifacts !== false;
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
          dryRun,
          params,
          includeArtifactContent: includeArtifacts,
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
            dryRun,
            ok: result.ok,
            durationMs: result.durationMs,
          },
        });
        const { artifactContents, ...publicResult } = result;
        if (includeArtifacts && artifactContents && artifactContents.length > 0) {
          const imageBlocks: McpContentItem[] = [];
          const textArtifacts: Array<{
            name: string;
            mimeType: string;
            sizeBytes: number;
            truncated: boolean;
            text: string;
          }> = [];
          const MAX_SNIPPET_ARTIFACT_TEXT_CHARS = 100_000;
          for (const art of artifactContents) {
            const baseMime = art.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
            if (
              baseMime === "image/png" ||
              baseMime === "image/jpeg" ||
              baseMime === "image/webp" ||
              baseMime === "image/gif"
            ) {
              imageBlocks.push({
                type: "image",
                data: Buffer.from(art.content).toString("base64"),
                mimeType: baseMime,
              });
            } else if (
              baseMime.startsWith("text/") ||
              baseMime === "application/json" ||
              baseMime === "application/xml" ||
              baseMime === "application/x-ndjson"
            ) {
              const rawText = Buffer.from(art.content).toString("utf8");
              const truncated = rawText.length > MAX_SNIPPET_ARTIFACT_TEXT_CHARS;
              textArtifacts.push({
                name: art.name,
                mimeType: art.mimeType,
                sizeBytes: art.sizeBytes,
                truncated,
                text: truncated ? rawText.slice(0, MAX_SNIPPET_ARTIFACT_TEXT_CHARS) : rawText,
              });
            }
          }
          const finalPayload =
            textArtifacts.length > 0 ? { ...publicResult, textArtifacts } : publicResult;
          if (imageBlocks.length > 0) {
            return {
              content: [
                ...imageBlocks,
                { type: "text", text: JSON.stringify(finalPayload, null, 2) },
              ],
            };
          }
          return okText(finalPayload);
        }
        return okText(publicResult);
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
        const dryRun = args.dryRun === true;
        const busyPolicy =
          args.busyPolicy === "reject"
            ? "reject"
            : args.busyPolicy === "queue"
              ? "queue"
              : undefined;
        let waitSec = 0;
        if (args.waitSec !== undefined) {
          const parsedWait = Number(args.waitSec);
          if (!Number.isFinite(parsedWait) || parsedWait < 0 || parsedWait > 120) {
            throw new Error("waitSec must be a finite number between 0 and 120");
          }
          waitSec = parsedWait;
        }
        const run = await ctx.runManager.startScriptRun({
          targetKind,
          targetId,
          scriptId,
          entryId,
          dryRun,
          busyPolicy,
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
          detail: {
            targetKind,
            targetId,
            entryId,
            dryRun,
            busyPolicy,
            waitSec,
            runId: run.runId,
            batchId: run.batchId,
          },
        });
        if (waitSec > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              ctx.runManager.waitForRun(run.runId),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, Math.round(waitSec * 1000));
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          const finalRun = ctx.runRepo.getRun(run.runId) ?? null;
          const artifacts = ctx.runRepo.listArtifacts(run.runId).map((a) => ({
            artifactId: a.artifactId,
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            createdAt: a.createdAt,
            url: `/api/runs/${encodeURIComponent(a.runId)}/artifacts/${encodeURIComponent(a.artifactId)}`,
          }));
          const recentEvents = ctx.runRepo.tailEvents({
            runId: run.runId,
            limit: 50,
            includeDebug: false,
            includeEvidence: false,
          }).items;
          const completed =
            finalRun !== null && finalRun.status !== "queued" && finalRun.status !== "running";
          return okText({
            ok: true,
            ...run,
            waited: true,
            completed,
            run: finalRun,
            artifacts,
            recentEvents,
          });
        }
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
        const validLevels = new Set<string>(LOG_LEVELS);
        const validKinds = new Set<string>(LOG_KINDS);
        const levels = Array.isArray(args.levels)
          ? (args.levels
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim().toLowerCase())
              .filter((v) => validLevels.has(v)) as LogLevel[])
          : undefined;
        const minLevelRaw =
          typeof args.minLevel === "string" ? args.minLevel.trim().toLowerCase() : "";
        const minLevel = validLevels.has(minLevelRaw) ? (minLevelRaw as LogLevel) : undefined;
        const kinds = Array.isArray(args.kinds)
          ? (args.kinds
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim().toLowerCase())
              .filter((v) => validKinds.has(v)) as LogKind[])
          : undefined;
        const grep =
          typeof args.grep === "string" && args.grep.trim() ? args.grep.trim() : undefined;
        const sinceSeq =
          typeof args.sinceSeq === "number" && Number.isFinite(args.sinceSeq)
            ? Math.floor(args.sinceSeq)
            : undefined;
        const beforeSeq =
          typeof args.beforeSeq === "number" && Number.isFinite(args.beforeSeq)
            ? Math.floor(args.beforeSeq)
            : undefined;
        let minFrameSeq: number | undefined;
        let maxFrameSeq: number | undefined;
        if (Array.isArray(args.frameRange) && args.frameRange.length === 2) {
          const rawStart = Number(args.frameRange[0]);
          const rawEnd = Number(args.frameRange[1]);
          if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
            throw new Error("frameRange must be a [minFrameSeq, maxFrameSeq] pair of numbers");
          }
          minFrameSeq = Math.floor(Math.min(rawStart, rawEnd));
          maxFrameSeq = Math.floor(Math.max(rawStart, rawEnd));
        }
        const baseFilter = {
          runId: run.runId,
          limit: logLimit,
          includeDebug,
          includeEvidence,
          ...(levels && levels.length > 0 ? { levels } : {}),
          ...(minLevel ? { minLevel } : {}),
          ...(kinds && kinds.length > 0 ? { kinds } : {}),
          ...(grep ? { grep } : {}),
          ...(sinceSeq !== undefined ? { sinceSeq } : {}),
          ...(beforeSeq !== undefined ? { beforeSeq } : {}),
          ...(minFrameSeq !== undefined ? { minFrameSeq } : {}),
          ...(maxFrameSeq !== undefined ? { maxFrameSeq } : {}),
        };
        const page =
          sinceSeq !== undefined && beforeSeq === undefined
            ? ctx.runRepo.queryEventsPage({ ...baseFilter, order: "asc" })
            : ctx.runRepo.tailEvents(baseFilter);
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
        const action = args.action === "stop" || args.action === "restart" ? args.action : "start";
        if (action === "stop") {
          await stopDeviceApp(ctx, deviceId, packageName);
        } else if (action === "restart") {
          await stopDeviceApp(ctx, deviceId, packageName);
          await new Promise<void>((resolve) => setTimeout(resolve, 300));
          const { slot } = await ensureConnectedSlot(ctx, deviceId);
          await slot.adapter.startApp(packageName);
        } else {
          const { slot } = await ensureConnectedSlot(ctx, deviceId);
          await slot.adapter.startApp(packageName);
        }
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "device",
          action: "device.open_app",
          resourceType: "device",
          resourceId: deviceId,
          summary: `${action === "stop" ? "Stopped" : action === "restart" ? "Restarted" : "Opened"} app "${packageName}" on device "${deviceId}" via MCP`,
          detail: { packageName, action },
        });
        return okText({ ok: true, deviceId, packageName, action });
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
          ctx.eventBus.emit("script:updated", {
            scriptId,
            action: "deleted",
          });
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
          typeof args.name === "string" && args.name.trim()
            ? assertValidEnvName(args.name)
            : undefined;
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
        const items = ctx.runRepo.listRuns({
          ...(targetKind ? { targetKind } : {}),
          ...(deviceId ? { targetId: deviceId } : {}),
          ...(scriptId ? { scriptId } : {}),
          ...(statusFilter ? { status: statusFilter } : {}),
          limit,
        });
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

      case "pilot_match_template": {
        const result = await executeTemplateMatch(ctx, {
          imageBase64: typeof args.templateBase64 === "string" ? args.templateBase64 : undefined,
          scriptId: typeof args.scriptId === "string" ? args.scriptId : undefined,
          assetPath: typeof args.assetPath === "string" ? args.assetPath : undefined,
          deviceId: typeof args.deviceId === "string" ? args.deviceId : undefined,
          screenshotBase64:
            typeof args.screenshotBase64 === "string" ? args.screenshotBase64 : undefined,
          runId: typeof args.runId === "string" ? args.runId : undefined,
          artifactId: typeof args.artifactId === "string" ? args.artifactId : undefined,
          failureSnapshotRunId:
            typeof args.failureSnapshotRunId === "string" ? args.failureSnapshotRunId : undefined,
          logicalSize:
            args.logicalSize && typeof args.logicalSize === "object"
              ? (args.logicalSize as { width?: unknown; height?: unknown })
              : undefined,
          threshold: args.threshold,
          mode: args.mode,
          region: args.region,
          scales: args.scales,
          templateBaseWidth: args.templateBaseWidth,
          grayscale: args.grayscale,
          maxResults: args.maxResults,
        });
        const payload = {
          ok: true,
          source: result.source,
          ...(result.deviceId ? { deviceId: result.deviceId } : {}),
          width: result.width,
          height: result.height,
          elapsedMs: result.elapsedMs,
          mode: result.mode,
          threshold: result.threshold,
          hitCount: result.hits.length,
          hits: result.hits,
        };
        if (args.includeScreenshot === true) {
          return {
            content: [
              {
                type: "image",
                data: Buffer.from(result.screenshotBytes).toString("base64"),
                mimeType: result.screenshotMime,
              },
              { type: "text", text: JSON.stringify(payload, null, 2) },
            ],
          };
        }
        return okText(payload);
      }

      case "pilot_get_script_asset": {
        const scriptId = requireString(args, "scriptId");
        const assetPath = requireString(args, "path");
        const assetCtx = await resolveScriptAssetContext(ctx, scriptId);
        if (!assetCtx) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        const asset = assetCtx.readAsset(assetPath);
        if (!asset) {
          throw new Error(`Asset not found: ${scriptId}/${assetPath}`);
        }
        return {
          content: [
            {
              type: "image",
              data: asset.bytes.toString("base64"),
              mimeType: asset.mimeType,
            },
            {
              type: "text",
              text: JSON.stringify(
                {
                  scriptId,
                  version: assetCtx.activeVer.version,
                  path: asset.path,
                  mimeType: asset.mimeType,
                  sizeBytes: asset.sizeBytes,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case "pilot_put_script_asset": {
        const scriptId = requireString(args, "scriptId");
        const assetPath = requireString(args, "path");
        const assetCtx = await resolveScriptAssetContext(ctx, scriptId);
        if (!assetCtx) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        if (args.delete === true) {
          const removed = assetCtx.deleteAsset(assetPath);
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "script",
            action: "script.asset_delete",
            resourceType: "script",
            resourceId: scriptId,
            resourceName: assetCtx.item.name,
            summary: `Deleted asset "${removed.path}" from script "${assetCtx.item.name}" via MCP`,
            detail: { path: removed.path, deleted: removed.deleted },
          });
          return okText({ ok: true, scriptId, ...removed });
        }
        const contentBase64 = requireString(args, "contentBase64");
        const saved = assetCtx.writeAsset(assetPath, contentBase64);
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.asset_put",
          resourceType: "script",
          resourceId: scriptId,
          resourceName: assetCtx.item.name,
          summary: `Updated asset "${saved.path}" on script "${assetCtx.item.name}" via MCP`,
          detail: { path: saved.path, sizeBytes: saved.sizeBytes },
        });
        return okText({ ok: true, scriptId, ...saved });
      }

      case "pilot_get_run_artifact": {
        const runId = requireString(args, "runId");
        const artifactId = requireString(args, "artifactId");
        const record = ctx.runRepo.getArtifact(runId, artifactId);
        if (!record) {
          throw new Error(`Artifact not found: ${runId}/${artifactId}`);
        }
        const content = ctx.artifactStore.readContent(record);
        if (!content) {
          throw new Error(`Artifact file missing on disk: ${runId}/${artifactId}`);
        }
        const baseMime = record.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
        const meta = {
          runId: record.runId,
          artifactId: record.artifactId,
          name: record.name,
          mimeType: record.mimeType,
          sizeBytes: record.sizeBytes,
          createdAt: record.createdAt,
        };
        if (
          baseMime === "image/png" ||
          baseMime === "image/jpeg" ||
          baseMime === "image/webp" ||
          baseMime === "image/gif"
        ) {
          return {
            content: [
              {
                type: "image",
                data: content.toString("base64"),
                mimeType: baseMime,
              },
              { type: "text", text: JSON.stringify(meta, null, 2) },
            ],
          };
        }
        const isTextLike =
          baseMime.startsWith("text/") ||
          baseMime === "application/json" ||
          baseMime === "application/xml" ||
          baseMime === "application/x-ndjson";
        if (isTextLike) {
          const MAX_TEXT_CHARS = 200_000;
          const rawText = content.toString("utf8");
          const truncated = rawText.length > MAX_TEXT_CHARS;
          return okText({
            ...meta,
            encoding: "utf8",
            truncated,
            text: truncated ? rawText.slice(0, MAX_TEXT_CHARS) : rawText,
          });
        }
        const MAX_BINARY_INLINE_BYTES = 2 * 1024 * 1024;
        if (content.byteLength > MAX_BINARY_INLINE_BYTES) {
          return okText({
            ...meta,
            truncated: true,
            message:
              "Binary artifact exceeds 2MB inline MCP limit; download via REST /api/runs/:runId/artifacts/:artifactId",
          });
        }
        return okText({
          ...meta,
          encoding: "base64",
          contentBase64: content.toString("base64"),
        });
      }

      case "pilot_get_run_frame": {
        const runId = requireString(args, "runId");
        const frameSeqRaw = Number(args.frameSeq);
        if (!Number.isInteger(frameSeqRaw) || frameSeqRaw <= 0) {
          throw new Error("frameSeq must be a positive integer");
        }
        const frame = ctx.runRepo.getScreenFrame(runId, frameSeqRaw);
        if (!frame) {
          throw new Error(`Screen frame #${frameSeqRaw} not found for runId: ${runId}`);
        }
        return okText({ runId, frame });
      }

      case "pilot_script_store": {
        const scriptId = requireString(args, "scriptId");
        if (!ctx.scriptRepo.getById(scriptId)) {
          throw new Error(`Script not found: ${scriptId}`);
        }
        const action = requireString(args, "action");
        const accountEnvId =
          typeof args.accountEnvId === "string" && args.accountEnvId.trim()
            ? args.accountEnvId.trim()
            : undefined;
        const includeAccountNamespaces = !accountEnvId && args.includeAccountNamespaces === true;
        const baseNamespace = `script:${scriptId}`;
        const targetNamespace = accountEnvId
          ? `${baseNamespace}:env:${accountEnvId}`
          : baseNamespace;
        const envPrefix = `${baseNamespace}:env:`;
        const now = Date.now();

        if (action === "list") {
          const keyPrefix = typeof args.prefix === "string" ? args.prefix : "";
          const namespaces = includeAccountNamespaces
            ? ctx.kvRepo.listNamespacesByPrefix(baseNamespace)
            : [targetNamespace];
          const entries: Array<{
            namespace: string;
            accountEnvId?: string;
            key: string;
            value: unknown;
            expiresAt?: number;
          }> = [];
          for (const ns of namespaces) {
            const rawMap = ctx.kvRepo.listByNamespace(ns);
            const nsAccountEnvId = ns.startsWith(envPrefix)
              ? ns.slice(envPrefix.length)
              : undefined;
            for (const [k, raw] of Object.entries(rawMap)) {
              if (keyPrefix && !k.startsWith(keyPrefix)) continue;
              const unwrapped = unwrapTtlValue(raw, now);
              if (unwrapped.expired) {
                ctx.kvRepo.delete(ns, k);
                continue;
              }
              entries.push({
                namespace: ns,
                ...(nsAccountEnvId ? { accountEnvId: nsAccountEnvId } : {}),
                key: k,
                value: unwrapped.value,
                ...(unwrapped.expiresAt !== undefined ? { expiresAt: unwrapped.expiresAt } : {}),
              });
            }
          }
          return okText({
            scriptId,
            namespace: targetNamespace,
            includeAccountNamespaces,
            count: entries.length,
            entries,
          });
        }

        if (action === "get") {
          const key = requireString(args, "key");
          const raw = ctx.kvRepo.get(targetNamespace, key);
          if (raw === undefined) {
            return okText({ scriptId, namespace: targetNamespace, key, found: false });
          }
          const unwrapped = unwrapTtlValue(raw, now);
          if (unwrapped.expired) {
            ctx.kvRepo.delete(targetNamespace, key);
            return okText({
              scriptId,
              namespace: targetNamespace,
              key,
              found: false,
              expired: true,
            });
          }
          return okText({
            scriptId,
            namespace: targetNamespace,
            key,
            found: true,
            value: unwrapped.value,
            ...(unwrapped.expiresAt !== undefined ? { expiresAt: unwrapped.expiresAt } : {}),
          });
        }

        if (action === "delete") {
          const key = requireString(args, "key");
          const deleted = ctx.kvRepo.delete(targetNamespace, key);
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "script",
            action: "script.store_delete",
            resourceType: "script",
            resourceId: scriptId,
            summary: `Deleted store key "${key}" from script "${scriptId}" via MCP`,
            detail: { namespace: targetNamespace, key, deleted },
          });
          return okText({ ok: true, scriptId, namespace: targetNamespace, key, deleted });
        }

        if (action === "clear") {
          const cleared = includeAccountNamespaces
            ? ctx.kvRepo.deleteByNamespacePrefix(baseNamespace)
            : ctx.kvRepo.deleteByNamespace(targetNamespace);
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "script",
            action: "script.store_clear",
            resourceType: "script",
            resourceId: scriptId,
            summary: `Cleared ${cleared} store entries for script "${scriptId}" via MCP`,
            detail: { namespace: targetNamespace, includeAccountNamespaces, cleared },
          });
          return okText({
            ok: true,
            scriptId,
            namespace: targetNamespace,
            includeAccountNamespaces,
            cleared,
          });
        }

        throw new Error(`Unsupported store action: ${action}`);
      }

      case "pilot_device_diagnose": {
        const deviceId = requireString(args, "deviceId");
        const reconnect = args.reconnect === true;
        const forceRestartOcr = args.forceRestartOcr === true;
        const ensureOcr = args.ensureOcr === true || forceRestartOcr;
        const actions: Array<{ action: string; ok: boolean; detail?: unknown; error?: string }> =
          [];
        if (reconnect) {
          try {
            await ensureConnectedSlot(ctx, deviceId, true);
            actions.push({ action: "reconnect", ok: true });
          } catch (err) {
            actions.push({
              action: "reconnect",
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        if (ensureOcr) {
          const actionName = forceRestartOcr ? "force_restart_ocr" : "ensure_ocr";
          try {
            const ocrRes = await ensureDeviceOcr(ctx, deviceId, {
              forceRestart: forceRestartOcr,
            });
            actions.push({ action: actionName, ok: true, detail: ocrRes });
          } catch (err) {
            actions.push({
              action: actionName,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        const health = await probeDeviceHealth(ctx, deviceId);
        const connectionState = ctx.deviceModule?.getDeviceConnectionState(deviceId) ?? null;
        if (reconnect || ensureOcr) {
          recordMcpAudit(ctx, req, {
            toolName: name,
            category: "device",
            action: "device.diagnose",
            outcome: actions.every((a) => a.ok) ? "success" : "failure",
            resourceType: "device",
            resourceId: deviceId,
            summary: `Diagnosed device "${deviceId}" with recovery actions via MCP`,
            detail: { reconnect, ensureOcr, forceRestartOcr, actions },
          });
        }
        return okText({
          ...health,
          connectionState,
          ...(actions.length > 0 ? { actions } : {}),
        });
      }

      case "pilot_install_zip": {
        const rawBase64 = requireString(args, "zipBase64");
        const cleaned = rawBase64.replace(/^data:[^;]+;base64,/, "").trim();
        const zipBuffer = Buffer.from(cleaned, "base64");
        if (zipBuffer.byteLength < 4) {
          throw new Error("zipBase64 decoded to an empty or invalid ZIP payload");
        }
        if (zipBuffer.byteLength > 12 * 1024 * 1024) {
          throw new Error("Decoded ZIP package exceeds maximum allowed size (12MB)");
        }
        const expectedSha256 =
          typeof args.expectedSha256 === "string" && args.expectedSha256.trim()
            ? args.expectedSha256.trim()
            : undefined;
        const activate = args.activate !== false;
        const result = await installScriptZip(ctx, {
          zipBuffer,
          expectedSha256,
          activate,
          includeSource: false,
        });
        recordMcpAudit(ctx, req, {
          toolName: name,
          category: "script",
          action: "script.install_zip",
          resourceType: "script",
          resourceId: result.installed.id,
          summary: `${result.upgraded ? "Upgraded" : "Installed"} script "${result.installed.id}@${result.installed.version}" from ZIP via MCP`,
          detail: {
            version: result.installed.version,
            previousVersion: result.previousVersion,
            upgraded: result.upgraded,
            activated: result.activated,
            packageSha256: result.installed.packageSha256,
          },
        });
        return okText({
          ok: true,
          scriptId: result.installed.id,
          version: result.installed.version,
          upgraded: result.upgraded,
          previousVersion: result.previousVersion ?? null,
          activated: result.activated,
          packageSha256: result.installed.packageSha256,
          item: result.item,
        });
      }

      case "pilot_import_http_script": {
        const raw = requireString(args, "raw");
        const format = parseFormatInput(args.format);
        const parsed = parseHttpImport(raw, { format });
        const selectedIndices = Array.isArray(args.selectedIndices)
          ? args.selectedIndices.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0)
          : undefined;
        const explicitScriptId =
          typeof args.scriptId === "string" && args.scriptId.trim()
            ? validateImportedScriptId(args.scriptId)
            : undefined;
        const scriptId = explicitScriptId ?? deduplicateScriptId(ctx, parsed.suggestedScriptId);
        const existingConflict = Boolean(explicitScriptId && ctx.scriptRepo.getById(scriptId));
        const impersonate = parseImpersonateOption(args.impersonate);
        const envName =
          typeof args.envName === "string" && args.envName.trim()
            ? assertValidEnvName(args.envName)
            : undefined;
        const generated = generateHeadlessScript(parsed, {
          ...(selectedIndices && selectedIndices.length > 0 ? { selectedIndices } : {}),
          scriptId,
          ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
          ...(typeof args.description === "string" && args.description.trim()
            ? { description: args.description.trim() }
            : {}),
          ...(envName ? { envName } : {}),
          ...(typeof args.useAccountEnv === "boolean" ? { useAccountEnv: args.useAccountEnv } : {}),
          ...(impersonate !== undefined ? { impersonate } : {}),
        });
        const warnings = existingConflict
          ? [
              ...generated.warnings,
              `Script ID "${scriptId}" already exists; saving this draft via pilot_save_script will overwrite it.`,
            ]
          : generated.warnings;
        return okText({
          ok: true,
          format: parsed.format,
          totalRequests: parsed.totalCount,
          noiseFiltered: parsed.noiseCount,
          selectedCount: generated.selectedCount,
          suggestedEnvName: parsed.suggestedEnvName ?? null,
          suggestedImpersonate: parsed.suggestedImpersonate ?? null,
          manifest: generated.manifest,
          sourceCode: generated.sourceCode,
          warnings,
        });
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
    rawBody = await readJsonBody<unknown>(req, 20 * 1024 * 1024);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      sendJson(res, 413, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: err.message },
      });
      return true;
    }
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    return true;
  }
  if (Array.isArray(rawBody)) {
    const MAX_MCP_BATCH_SIZE = 50;
    if (rawBody.length === 0) {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Empty JSON-RPC batch" },
      });
      return true;
    }
    if (rawBody.length > MAX_MCP_BATCH_SIZE) {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `JSON-RPC batch size exceeds maximum (${MAX_MCP_BATCH_SIZE})`,
        },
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
