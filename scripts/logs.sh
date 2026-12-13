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
Usage: ./scripts/logs.sh [options]
  --url <base_url>    Control plane URL (default: http://127.0.0.1:8765)
  --run <runId>       Filter by run ID (supports suffix match)
  --target <id>       Filter by execution target ID (device ID or headless:default)
  --device <id>       Filter by device target ID (equivalent to --target <id> with device kind)
  --headless          Filter headless logs only
  --level <a,b>       Filter log levels (e.g. warn,error)
  --grep <text>       Filter by keyword
  --since <seq>       Incremental read returning entries with seq > since
  --limit <n>         Maximum entries to return (default: 200)
  --evidence          Include machine evidence snapshots
  --json              Output raw JSON
USAGE
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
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
    console.log("No matching logs.");
    process.exit(0);
  }
  const lastSeq = items[items.length - 1]?.seq ?? 0;
  console.log(`# ${items.length} log(s) (continue with --since ${lastSeq})`);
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
