import type { ScriptParamsSchema } from "../../components/scripts/ScriptParamsForm.js";

export interface QuickRunEntry {
  key: string;
  scriptId: string;
  entryId?: string;
  title: string;
  subtitle?: string;
  name: string;
  schema?: ScriptParamsSchema;
  savedParams?: Record<string, unknown>;
}

export interface QuickRunGroup {
  key: string;
  groupTitle?: string;
  appName?: string;
  items: QuickRunEntry[];
}

export interface QuickRunState {
  busy: boolean;
  label: string;
  runIds: string[];
  runningCount: number;
  queuedRunIds: string[];
  queuedCount: number;
  queuePosition?: number;
  stopLabel: string;
  cancelQueueLabel: string;
}

export interface ParamRunTarget {
  scriptId: string;
  entryId?: string;
  displayName: string;
  schema: ScriptParamsSchema;
}

export function formatRunElapsed(startedAt: number, endAt: number): string {
  const sec = Math.max(0, Math.floor((endAt - startedAt) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`;
}
