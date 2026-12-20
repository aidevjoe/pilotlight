import type { NotificationEvent } from "@pilot/contracts";

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function getNestedValue(root: unknown, segments: readonly string[]): unknown {
  let cur: unknown = root;
  for (const seg of segments) {
    if (!seg || FORBIDDEN_SEGMENTS.has(seg)) {
      return undefined;
    }
    if (!cur || typeof cur !== "object") {
      return undefined;
    }
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return undefined;
      }
      cur = cur[idx];
    } else {
      if (!Object.hasOwn(cur, seg)) {
        return undefined;
      }
      cur = (cur as Record<string, unknown>)[seg];
    }
  }
  return cur;
}

function formatTemplateValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 安全的无 eval 通知模板渲染：
 * 支持 `{{summary}}`、`{{output.xxx}}`、`{{run.label}}`、`{{run.status}}`、`{{run.summary}}`、
 * `{{run.durationMs}}`、`{{target.name}}`、`{{target.id}}`、`{{title}}`、`{{body}}`、`{{severity}}` 等点路径占位符。
 */
export function renderNotificationTemplate(
  template: string,
  event: NotificationEvent,
  maxLength = 4000,
): string {
  const meta =
    event.metadata && typeof event.metadata === "object"
      ? (event.metadata as Record<string, unknown>)
      : {};
  const metaTarget =
    meta.target && typeof meta.target === "object" && !Array.isArray(meta.target)
      ? (meta.target as Record<string, unknown>)
      : undefined;
  const metaRun =
    meta.run && typeof meta.run === "object" && !Array.isArray(meta.run)
      ? (meta.run as Record<string, unknown>)
      : undefined;
  const summaryText =
    typeof meta.summary === "string"
      ? meta.summary
      : typeof metaRun?.summary === "string"
        ? metaRun.summary
        : "";
  const eventType = typeof meta.eventType === "string" ? meta.eventType : "";
  const errorText =
    typeof meta.error === "string"
      ? meta.error
      : typeof metaRun?.error === "string"
        ? metaRun.error
        : "";
  const durationText =
    typeof metaRun?.duration === "string"
      ? metaRun.duration
      : typeof meta.duration === "string"
        ? meta.duration
        : "";
  const scope: Record<string, unknown> = {
    title: event.title,
    body: event.body,
    summary: summaryText,
    error: errorText,
    duration: durationText,
    eventType,
    severity: event.severity,
    runId: event.runId ?? "",
    ts: event.ts ?? 0,
    target: {
      id: event.targetId ?? "",
      kind: event.targetKind ?? "",
      name: typeof metaTarget?.name === "string" ? metaTarget.name : (event.targetId ?? ""),
      transportAddr: typeof metaTarget?.transportAddr === "string" ? metaTarget.transportAddr : "",
    },
    step: meta.step && typeof meta.step === "object" ? meta.step : {},
    output: meta.output && typeof meta.output === "object" ? meta.output : {},
    run: metaRun ?? { id: event.runId ?? "" },
    account: meta.account && typeof meta.account === "object" ? meta.account : {},
    meta,
  };

  const rendered = template.replace(PLACEHOLDER_RE, (_match, rawPath: string) => {
    const segments = rawPath.split(".");
    const val = getNestedValue(scope, segments);
    return formatTemplateValue(val);
  });

  if (rendered.length > maxLength) {
    return `${rendered.slice(0, maxLength)}…`;
  }
  return rendered;
}
