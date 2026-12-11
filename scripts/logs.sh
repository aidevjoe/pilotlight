#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${PILOT_CONSOLE_URL:-http://127.0.0.1:8765}"
RUN_ID=""
TARGET_KIND=""
TARGET_ID=""
LEVELS=""
GREP=""
SINCE=""
LIMIT="200"
EVIDENCE="0"
AS_JSON="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) BASE_URL="$2"; shift 2 ;;
    --run) RUN_ID="$2"; shift 2 ;;
    --target) TARGET_ID="$2"; shift 2 ;;
    --device) TARGET_KIND="device"; TARGET_ID="$2"; shift 2 ;;
    --headless) TARGET_KIND="headless"; shift ;;
    --level) LEVELS="$2"; shift 2 ;;
    --grep) GREP="$2"; shift 2 ;;
    --since) SINCE="$2"; shift 2 ;;
    --limit) LIMIT="$2"; shift 2 ;;
    --evidence) EVIDENCE="1"; shift ;;
    --json) AS_JSON="1"; shift ;;
    -h|--help)
      cat <<'USAGE'
用法: ./scripts/logs.sh [选项]
  --url <base_url>    控制面地址 (默认: http://127.0.0.1:8765)
  --run <runId>       过滤运行 ID（支持后缀）
  --target <id>       过滤执行目标 ID（设备 ID 或 headless:default）
  --device <id>       过滤设备目标 ID（等价于 --target <id> 且限定 device）
  --headless          仅过滤无设备（Headless）日志
  --level <a,b>       过滤日志级别 (如 warn,error)
  --grep <text>       关键字过滤
  --since <seq>       增量读取，仅返回 seq > since 的记录
  --limit <n>         返回条数上限 (默认: 200)
  --evidence          附带 machine 证据快照
  --json              原样输出 JSON
USAGE
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 2
      ;;
  esac
done

QUERY_URL="$(node -e '
  const u = new URL("/api/logs", process.argv[1]);
  const [runId, targetKind, targetId, levels, grep, since, limit, evidence] = process.argv.slice(2);
  if (runId) u.searchParams.set("runId", runId);
  if (targetKind) u.searchParams.set("targetKind", targetKind);
  if (targetId) u.searchParams.set("targetId", targetId);
  if (levels) u.searchParams.set("levels", levels);
  if (grep) u.searchParams.set("grep", grep);
  if (since) u.searchParams.set("sinceSeq", since);
  if (limit) u.searchParams.set("limit", limit);
  if (evidence === "1") u.searchParams.set("includeMachine", "1");
  process.stdout.write(u.toString());
' "$BASE_URL" "$RUN_ID" "$TARGET_KIND" "$TARGET_ID" "$LEVELS" "$GREP" "$SINCE" "$LIMIT" "$EVIDENCE")"

PAYLOAD="$(curl -fsSL "$QUERY_URL")"

if [[ "$AS_JSON" == "1" ]]; then
  printf '%s\n' "$PAYLOAD"
  exit 0
fi

printf '%s' "$PAYLOAD" | node -e '
  const fs = require("node:fs");
  const data = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length === 0) {
    console.log("暂无匹配日志。");
    process.exit(0);
  }
  const lastSeq = items[items.length - 1]?.seq ?? 0;
  console.log(`# 共 ${items.length} 条日志（接着读 --since ${lastSeq}）`);
  for (const evt of items) {
    const clock = new Date(evt.ts || Date.now()).toTimeString().slice(0, 8);
    const targetLabel = evt.targetKind === "headless" ? "headless" : evt.targetId || "";
    const target = targetLabel ? ` (${targetLabel})` : "";
    console.log(`${String(evt.seq ?? 0).padStart(5)} ${clock} [${evt.level}]${target} ${evt.line}`);
    if (evt.machine) {
      console.log(`      machine=${JSON.stringify(evt.machine)}`);
    }
  }
'
