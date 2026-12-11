/**
 * 零依赖纯 TS 5/6 位 Cron 表达式解析器与下一次触发时间计算器。
 *
 * 支持语法：
 * - 5 位标准 Cron：`分 时 日 月 周`（秒固定为 0）
 * - 6 位扩展 Cron：`秒 分 时 日 月 周`
 * - 常用宏：`@hourly`、`@daily`、`@midnight`、`@weekly`、`@monthly`、`@yearly`、`@annually`
 * - 运算符：`*`、`,`、`-`、`/`（步长），周日支持 `0` 或 `7`，支持英文月份/星期缩写
 */

export interface ParsedCron {
  raw: string;
  hasSeconds: boolean;
  seconds: number[];
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

function parseAtom(
  token: string,
  min: number,
  max: number,
  names?: Record<string, number>,
  allowSevenAsZero = false,
): number {
  const upper = token.toUpperCase();
  if (names && upper in names) {
    return names[upper] as number;
  }
  if (!/^\d+$/.test(token)) {
    throw new Error(`Invalid cron token: "${token}"`);
  }
  const num = Number(token);
  if (allowSevenAsZero && num === 7) {
    return 0;
  }
  if (num < min || num > max) {
    throw new Error(`Cron value ${num} out of range [${min}, ${max}]`);
  }
  return num;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  label: string,
  names?: Record<string, number>,
  allowSevenAsZero = false,
): { values: number[]; restricted: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Empty cron field: ${label}`);
  }
  const set = new Set<number>();
  const parts = trimmed.split(",");
  const isWildcard = trimmed === "*";

  for (const part of parts) {
    const seg = part.trim();
    if (!seg) {
      throw new Error(`Invalid list item in cron ${label}: "${raw}"`);
    }
    const slashParts = seg.split("/");
    if (slashParts.length > 2) {
      throw new Error(`Invalid step syntax in cron ${label}: "${seg}"`);
    }
    const base = slashParts[0] ?? "";
    const stepStr = slashParts[1];
    let step = 1;
    if (stepStr !== undefined) {
      if (!/^\d+$/.test(stepStr)) {
        throw new Error(`Invalid step value in cron ${label}: "${stepStr}"`);
      }
      step = Number(stepStr);
      if (step < 1) {
        throw new Error(`Step must be >= 1 in cron ${label}: "${seg}"`);
      }
    }

    let rangeStart: number;
    let rangeEnd: number;

    if (base === "*" || base === "?") {
      rangeStart = min;
      rangeEnd = max;
    } else if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2) {
        throw new Error(`Invalid range in cron ${label}: "${base}"`);
      }
      const rawStart = bounds[0] ?? "";
      const rawEnd = bounds[1] ?? "";
      rangeStart = parseAtom(rawStart, min, max, names, allowSevenAsZero);
      // 特殊处理 MON-SUN (1-7) 或 5-7 的终点
      const trimmedEnd = rawEnd.trim().toUpperCase();
      if (allowSevenAsZero && rangeStart > 0 && (trimmedEnd === "7" || trimmedEnd === "SUN")) {
        rangeEnd = 7;
      } else {
        rangeEnd = parseAtom(rawEnd, min, max, names, allowSevenAsZero);
      }
      if (rangeEnd < rangeStart) {
        throw new Error(`Range start > end in cron ${label}: "${base}"`);
      }
    } else {
      const val = parseAtom(base, min, max, names, allowSevenAsZero);
      if (stepStr !== undefined) {
        rangeStart = val;
        rangeEnd = max;
      } else {
        set.add(val);
        continue;
      }
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      set.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }

  if (set.size === 0) {
    throw new Error(`Cron field ${label} matched no values: "${raw}"`);
  }

  const values = Array.from(set).sort((a, b) => a - b);
  return { values, restricted: !isWildcard && trimmed !== "?" };
}

export function parseCron(expr: string): ParsedCron {
  const trimmed = expr.trim();
  if (!trimmed) {
    throw new Error("Cron expression cannot be empty");
  }
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) {
    throw new Error(
      `Cron expression must have 5 or 6 space-separated fields (got ${fields.length}): "${expr}"`,
    );
  }

  const hasSeconds = fields.length === 6;
  const secField = hasSeconds ? (fields[0] ?? "0") : "0";
  const minField = fields[hasSeconds ? 1 : 0] ?? "*";
  const hourField = fields[hasSeconds ? 2 : 1] ?? "*";
  const domField = fields[hasSeconds ? 3 : 2] ?? "*";
  const monthField = fields[hasSeconds ? 4 : 3] ?? "*";
  const dowField = fields[hasSeconds ? 5 : 4] ?? "*";

  const sec = parseField(secField, 0, 59, "second");
  const min = parseField(minField, 0, 59, "minute");
  const hour = parseField(hourField, 0, 23, "hour");
  const dom = parseField(domField, 1, 31, "day-of-month");
  const month = parseField(monthField, 1, 12, "month", MONTH_NAMES);
  const dow = parseField(dowField, 0, 6, "day-of-week", DOW_NAMES, true);

  return {
    raw: trimmed,
    hasSeconds,
    seconds: sec.values,
    minutes: min.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    domRestricted: dom.restricted,
    dowRestricted: dow.restricted,
  };
}

export function validateCron(
  expr: string,
): { ok: true; parsed: ParsedCron } | { ok: false; error: string } {
  try {
    const parsed = parseCron(expr);
    nextCronFireMs(parsed, Date.now());
    return { ok: true, parsed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function nextInSorted(arr: readonly number[], target: number): number | undefined {
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v !== undefined && v >= target) return v;
  }
  return undefined;
}

function matchesDay(cron: ParsedCron, date: Date): boolean {
  const domMatch = cron.daysOfMonth.includes(date.getDate());
  const dowMatch = cron.daysOfWeek.includes(date.getDay());
  if (cron.domRestricted && cron.dowRestricted) {
    return domMatch || dowMatch;
  }
  if (cron.domRestricted) {
    return domMatch;
  }
  if (cron.dowRestricted) {
    return dowMatch;
  }
  return true;
}

/**
 * 计算严格晚于 `afterMs` 的下一次 Cron 触发时间（毫秒时间戳，本地时区）。
 * 通过逐级字段跳转（月 -> 日 -> 时 -> 分 -> 秒）在微秒级内找到匹配点，最多向后搜索 4 年。
 */
export function nextCronFireMs(expr: string | ParsedCron, afterMs: number): number {
  const cron = typeof expr === "string" ? parseCron(expr) : expr;
  // 从 afterMs 的下一整秒开始搜索
  const startSecMs = Math.floor(afterMs / 1000) * 1000 + 1000;
  const cursor = new Date(startSecMs);
  const maxYear = cursor.getFullYear() + 5;

  let guard = 0;
  while (cursor.getFullYear() <= maxYear && guard < 10_000) {
    guard += 1;

    // 1. Month (1-12)
    const curMonth = cursor.getMonth() + 1;
    const nextMonth = nextInSorted(cron.months, curMonth);
    if (nextMonth === undefined) {
      cursor.setFullYear(cursor.getFullYear() + 1, (cron.months[0] ?? 1) - 1, 1);
      cursor.setHours(cron.hours[0] ?? 0, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }
    if (nextMonth !== curMonth) {
      cursor.setMonth(nextMonth - 1, 1);
      cursor.setHours(cron.hours[0] ?? 0, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }

    // 2. Day of month / week
    if (!matchesDay(cron, cursor)) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(cron.hours[0] ?? 0, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }

    // 3. Hour
    const curHour = cursor.getHours();
    const nextHour = nextInSorted(cron.hours, curHour);
    if (nextHour === undefined) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(cron.hours[0] ?? 0, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }
    if (nextHour !== curHour) {
      cursor.setHours(nextHour, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }

    // 4. Minute
    const curMin = cursor.getMinutes();
    const nextMin = nextInSorted(cron.minutes, curMin);
    if (nextMin === undefined) {
      cursor.setHours(curHour + 1, cron.minutes[0] ?? 0, cron.seconds[0] ?? 0, 0);
      continue;
    }
    if (nextMin !== curMin) {
      cursor.setMinutes(nextMin, cron.seconds[0] ?? 0, 0);
      continue;
    }

    // 5. Second
    const curSec = cursor.getSeconds();
    const nextSec = nextInSorted(cron.seconds, curSec);
    if (nextSec === undefined) {
      cursor.setMinutes(curMin + 1, cron.seconds[0] ?? 0, 0);
      continue;
    }
    if (nextSec !== curSec) {
      cursor.setSeconds(nextSec, 0);
    }

    return cursor.getTime();
  }

  throw new Error(`No matching fire time found within 5 years for cron expression: "${cron.raw}"`);
}

export function previewCronFires(expr: string, count = 5, startMs = Date.now()): number[] {
  const parsed = parseCron(expr);
  const safeCount = Math.max(1, Math.min(20, Math.floor(count)));
  const out: number[] = [];
  let cursor = startMs;
  for (let i = 0; i < safeCount; i++) {
    const next = nextCronFireMs(parsed, cursor);
    out.push(next);
    cursor = next;
  }
  return out;
}
