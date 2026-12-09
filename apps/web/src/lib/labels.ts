export type BadgeTone = "neutral" | "success" | "warn" | "danger" | "info" | "amber";

export function formatRunStatus(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case "queued":
      return { label: "排队中", tone: "info" };
    case "success":
      return { label: "已完成", tone: "success" };
    case "running":
      return { label: "运行中", tone: "amber" };
    case "stopped":
      return { label: "已停止", tone: "warn" };
    case "failed":
      return { label: "执行失败", tone: "danger" };
    default:
      return { label: status || "未知", tone: "neutral" };
  }
}

export function formatRunKind(kind: string): string {
  switch (kind) {
    case "queue":
      return "批量队列";
    case "patrol":
      return "冷却巡检";
    case "script":
      return "单次执行";
    default:
      return kind || "任务";
  }
}

export function formatPatrolState(state: string): { label: string; tone: BadgeTone } {
  switch (state) {
    case "claimable":
      return { label: "可执行", tone: "success" };
    case "running":
      return { label: "运行中", tone: "amber" };
    case "waiting":
      return { label: "冷却中", tone: "amber" };
    case "blocked":
      return { label: "受阻", tone: "danger" };
    default:
      return { label: "待检测", tone: "neutral" };
  }
}

export function formatTriggerMode(mode?: string): { label: string; tone: BadgeTone } {
  switch (mode) {
    case "queue":
      return { label: "队列", tone: "amber" };
    case "cooldown":
      return { label: "自动冷却", tone: "info" };
    case "hybrid":
      return { label: "队列+冷却", tone: "success" };
    default:
      return { label: "手动", tone: "neutral" };
  }
}

export function formatPlatform(platform: string): string {
  return platform === "ios" ? "iOS" : "Android";
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}分${rem > 0 ? `${rem}秒` : ""}`;
}

export function formatTimeShort(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });
}
