import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC_ROOT = join(import.meta.dirname, "..");

/**
 * Shared UI primitive files allowed to render native <button> and primitive CSS classes:
 * - components/ui/index.tsx: canonical primitives (Button, ToggleSwitch, SegmentedControl,
 *   FilterChip, Tabs, Modal/Drawer/CommandPalette backdrops, Toast close, CollapsibleSection,
 *   CommandPalette items & clear button, PopoverMenuItem)
 * - components/ui/CopyButton.tsx: shared CopyButton implementation
 * - components/ui/Input.tsx / Select.tsx: canonical .pl-input / .pl-select wrappers
 * - components/ui/SearchInput.tsx / SecretInput.tsx / SortableChips.tsx / TimeInput.tsx:
 *   embedded clear / visibility-toggle / remove / time-picker trigger buttons
 */
const UI_PRIMITIVE_FILES: Record<string, string> = {
  "components/ui/index.tsx":
    "Canonical shared UI primitives (Button, Modal/Drawer/CommandPalette backdrops, Switch, Tabs, SegmentedControl, FilterChip, etc.)",
  "components/ui/CopyButton.tsx": "Shared CopyButton primitive",
  "components/ui/Input.tsx": "Shared Input primitive (sole owner of .pl-input)",
  "components/ui/SearchInput.tsx": "Shared SearchInput embedded clear button",
  "components/ui/SecretInput.tsx": "Shared SecretInput embedded visibility toggle",
  "components/ui/Select.tsx": "Shared Select primitive (sole owner of .pl-select)",
  "components/ui/SortableChips.tsx": "Shared SortableChips embedded remove button",
  "components/ui/TimeInput.tsx": "Shared TimeInput dropdown options and quick actions",
};

/**
 * Reviewed business-file allowlist for native <button> (exact file + maxCount cap):
 * Restricted to non-standard-button structural triggers (fullscreen video HUD, hardware nav bar,
 * clickable cards/tree nodes, transparent backdrops, inline collapsible headers/chips).
 * Do not add new raw <button> usages in business files; lower maxCount when cleaning up entries.
 */
const NATIVE_BUTTON_ALLOWLIST: Record<string, { maxCount: number; reason: string }> = {
  "components/approvals/ApprovalAttachments.tsx": {
    maxCount: 6,
    reason: "Attachment thumbnail trigger and lightbox backdrop/pager/overlay actions",
  },
  "components/dashboard/TaskHealthBoard.tsx": {
    maxCount: 3,
    reason: "Trend chart interactive bars and clickable anomaly list rows",
  },
  "components/device/DeviceProbeDrawer.tsx": {
    maxCount: 1,
    reason: "Recent probe URL quick-fill chip (.pl-probe-recent-chip)",
  },
  "components/device/DeviceScreenConsole.tsx": {
    maxCount: 19,
    reason:
      "Fullscreen screen HUD controls, hardware nav bar, quality menu trigger, and lock toggle",
  },
  "components/device/DeviceShellDrawer.tsx": {
    maxCount: 1,
    reason: "Shell preset command chip (.pl-shell-preset-chip)",
  },
  "components/device/DeviceWallView.tsx": {
    maxCount: 4,
    reason: "Device wall screen hit area, master/sync micro-toggles, and retry pill",
  },
  "components/device/ScreenToolsModal.tsx": {
    maxCount: 5,
    reason: "Canvas zoom micro-buttons, package copy pill, and element tree rows",
  },
  "components/env/CookieSyncDrawer.tsx": {
    maxCount: 4,
    reason: "Inline rule key expand toggle and collapsible form/rule headers",
  },
  "components/history/FailureReplayCard.tsx": {
    maxCount: 1,
    reason: "Failure replay step timeline item (.pl-failure-action-item)",
  },
  "components/history/RunHistoryTable.tsx": {
    maxCount: 1,
    reason: "Full-card clickable run history trigger (.pl-run-mobile-trigger)",
  },
  "components/history/RunOutputPanel.tsx": {
    maxCount: 1,
    reason: "Run artifact thumbnail preview trigger (.pl-artifact-thumb-btn)",
  },
  "components/layout/AppShell.tsx": {
    maxCount: 8,
    reason:
      "Sidebar/bottom nav items, command palette trigger, run pill, and mobile drawer backdrop",
  },
  "components/logs/LiveLogViewer.tsx": {
    maxCount: 3,
    reason: "Log collapse pill, context expand button, and collapsible reason row",
  },
  "components/scripts/editor/EditorFileSidebar.tsx": {
    maxCount: 1,
    reason: "Editor sidebar file selection row (.pl-editor-file-select-btn)",
  },
  "components/scripts/editor/EditorHeader.tsx": {
    maxCount: 1,
    reason: "Editor header inline version bump trigger (.pl-editor-ver-bump)",
  },
  "components/scripts/editor/EditorSnippetConsole.tsx": {
    maxCount: 1,
    reason: "Stack trace inline jump link button (.pl-editor-stack-link)",
  },
  "components/scripts/editor/EditorStatusBar.tsx": {
    maxCount: 3,
    reason: "Editor status bar micro-actions and diagnostics jump trigger",
  },
  "pages/DashboardPage.tsx": {
    maxCount: 5,
    reason: "Clickable KPI summary cards and mobile view-all trigger",
  },
  "pages/EnvVarsPage.tsx": {
    maxCount: 10,
    reason:
      "Group collapse headers, secret reveal trigger, status message expand, and inline chips",
  },
  "pages/MarketPage.tsx": {
    maxCount: 1,
    reason: "Market package permission list expand trigger (.pl-market-pkg-perm-toggle)",
  },
  "pages/NotificationsPage.tsx": {
    maxCount: 2,
    reason: "Failed delivery log error-detail inline expand/collapse buttons (desktop and mobile)",
  },
  "pages/SettingsPage.tsx": {
    maxCount: 1,
    reason: "Settings sidebar navigation item (.pl-settings-nav-item)",
  },
  "pages/devices/DeviceDiagnosticsDrawer.tsx": {
    maxCount: 2,
    reason: "Diagnostics clickable text copy chips (.pl-diag-text-chip)",
  },
  "pages/devices/DeviceListRail.tsx": {
    maxCount: 1,
    reason: "Device list rail selection row (.pl-device-list-select)",
  },
  "pages/schedules/ScheduleScriptPicker.tsx": {
    maxCount: 3,
    reason: "Script picker group collapse header, script row, and selected chip remove button",
  },
  "pages/schedules/ScheduleTriggerSection.tsx": {
    maxCount: 3,
    reason: "Schedule trigger time/date chip remove buttons (.pl-sortable-chip-remove)",
  },
  "pages/schedules/ScheduleWindowCard.tsx": {
    maxCount: 1,
    reason: "Execution window collapsible header trigger",
  },
  "pages/scripts/ScriptCard.tsx": {
    maxCount: 2,
    reason: "Script card inline clickable badge triggers (.pl-badge-btn)",
  },
  "pages/settings/AiSection.tsx": {
    maxCount: 2,
    reason: "AI model preset chip and clickable usage summary card",
  },
  "pages/settings/AuditLogSection.tsx": {
    maxCount: 1,
    reason: "Mobile audit log card collapsible header (.pl-mobile-card-head)",
  },
  "pages/settings/RecognitionSection.tsx": {
    maxCount: 1,
    reason: "OCR sample text quick-fill trigger (.pl-ocr-sample-text)",
  },
  "pages/settings/SshSection.tsx": {
    maxCount: 3,
    reason: "SSH key/host inline expand and selection triggers",
  },
  "pages/settings/webhook/WebhookParamsSection.tsx": {
    maxCount: 3,
    reason: "Webhook parameter mode selection cards and variable insert chips",
  },
  "pages/settings/webhook/WebhookPayloadPicker.tsx": {
    maxCount: 3,
    reason: "Webhook payload JSON field tree nodes (.pl-webhook-tree-node)",
  },
  "pages/settings/webhook/WebhookResponseSection.tsx": {
    maxCount: 3,
    reason: "Webhook response mode selection cards and variable insert chips",
  },
};

const FORBIDDEN_CLASS_TOKENS = [
  "pl-segmented",
  "pl-segmented--compact",
  "pl-segmented-btn",
  "pl-filter-chip",
  "pl-filter-chip--sm",
  "pl-select",
  "pl-select--sm",
  "pl-input",
  "pl-input--sm",
] as const;

const FORBIDDEN_CLASS_RE = new RegExp(`(?<![\\w-])(${FORBIDDEN_CLASS_TOKENS.join("|")})(?![\\w-])`);
const RAW_BUTTON_RE = /<button(?:\s|>|$)/;
const PL_BTN_TOKEN_RE = /(?<![\w-])pl-btn(?![\w-])/;

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      results.push(...collectTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

/** Strip block and line comments while keeping 1:1 line numbers. */
function stripCommentsPreserveLines(source: string): string[] {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    "\n".repeat((match.match(/\n/g) ?? []).length),
  );
  return withoutBlock.split("\n").map((line) => line.replace(/(^|\s)\/\/.*$/, ""));
}

/**
 * Extract the JSX opening tag starting at `<button` while respecting quotes and `{...}` expressions
 * so arrow functions (`=>`) or comparisons (`>=`) inside props do not prematurely terminate the tag.
 */
function extractButtonOpeningTag(windowText: string): string {
  const start = windowText.search(RAW_BUTTON_RE);
  if (start < 0) return "";
  let braceDepth = 0;
  let quote: '"' | "'" | "`" | null = null;
  for (let i = start + 7; i < windowText.length; i++) {
    const ch = windowText[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === ">" && braceDepth === 0) {
      return windowText.slice(start, i + 1);
    }
  }
  return windowText.slice(start);
}

describe("apps/web UI conventions static guard (AGENTS.md §7)", () => {
  const tsxFiles = collectTsxFiles(WEB_SRC_ROOT);

  it("forbids raw <button> outside explicitly allowlisted UI primitives and structural triggers", () => {
    const violations: string[] = [];

    for (const filePath of tsxFiles) {
      const rel = relative(WEB_SRC_ROOT, filePath).replaceAll("\\", "/");
      if (rel in UI_PRIMITIVE_FILES) continue;

      const lines = stripCommentsPreserveLines(readFileSync(filePath, "utf8"));
      const matches: Array<{ line: number; text: string }> = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (RAW_BUTTON_RE.test(line)) {
          const lineNo = i + 1;
          const openingTag = extractButtonOpeningTag(lines.slice(i, i + 12).join("\n"));
          if (PL_BTN_TOKEN_RE.test(openingTag)) {
            violations.push(
              `apps/web/src/${rel}:${lineNo}  [forbidden <button className="pl-btn">]  ${line.trim()}`,
            );
            continue;
          }
          matches.push({ line: lineNo, text: line.trim() });
        }
      }

      const allow = NATIVE_BUTTON_ALLOWLIST[rel];
      if (!allow) {
        for (const m of matches) {
          violations.push(`apps/web/src/${rel}:${m.line}  ${m.text}`);
        }
      } else if (matches.length > allow.maxCount) {
        violations.push(
          `apps/web/src/${rel}:${matches[allow.maxCount]?.line ?? 1}  ` +
            `[exceeded allowlist maxCount=${allow.maxCount}, found=${matches.length}; reason: ${allow.reason}]  ` +
            `${matches[allow.maxCount]?.text ?? ""}`,
        );
      }
    }

    expect(
      violations,
      `Found forbidden raw <button> usage in business .tsx files (use <Button> from components/ui/index.tsx instead):\n${violations.join("\n")}`,
    ).toEqual([]);
  });

  it("forbids hand-rolled pl-segmented / pl-filter-chip / pl-select / pl-input className usage in business .tsx files", () => {
    const violations: string[] = [];

    for (const filePath of tsxFiles) {
      const rel = relative(WEB_SRC_ROOT, filePath).replaceAll("\\", "/");
      if (rel in UI_PRIMITIVE_FILES) continue;

      const lines = stripCommentsPreserveLines(readFileSync(filePath, "utf8"));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        const match = FORBIDDEN_CLASS_RE.exec(line);
        if (match) {
          violations.push(
            `apps/web/src/${rel}:${i + 1}  [forbidden class "${match[1]}"]  ${line.trim()}`,
          );
        }
      }
    }

    expect(
      violations,
      `Found hand-rolled UI primitive className in business .tsx files (use SegmentedControl / FilterChip / Select / Input from components/ui/index.tsx instead):\n${violations.join("\n")}`,
    ).toEqual([]);
  });
});
