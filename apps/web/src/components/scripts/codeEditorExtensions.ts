import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  snippetCompletion,
} from "@codemirror/autocomplete";
import { typescriptLanguage } from "@codemirror/lang-javascript";
import { jsonParseLinter } from "@codemirror/lang-json";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { getActiveLocale, type TranslateFn, translate } from "../../lib/i18n/index.js";
import { type SdkMessageKey, sdkEnUS } from "../../lib/i18n/locales/sdk.en-US.js";
import { sdkZhCN } from "../../lib/i18n/locales/sdk.zh-CN.js";
import {
  JSON_SCHEMA_KEYS,
  JSON_SCHEMA_TYPES,
  MEMBER_MAP,
  type SdkMemberSpec,
  TOP_LEVEL_SNIPPETS,
} from "./codeEditorCatalog.js";

function translateSdk(key: SdkMessageKey): string {
  return getActiveLocale() === "zh-CN" ? sdkZhCN[key] : sdkEnUS[key];
}

export interface PilotEditorContext {
  permissions?: readonly string[];
  assets?: readonly string[];
  filePath?: string;
  t?: TranslateFn;
  isHeadless?: boolean;
  externalError?: string | null;
  onQuickAddPermission?: (permission: string) => void;
}

const HEADLESS_EXCLUDED_CTX_MEMBERS = new Set(["screen", "device", "waitForHuman"]);
const HEADLESS_EXCLUDED_TOP_LEVEL = new Set(["matchesNode", "isPointInNormalizedRegion"]);
const DEVICE_ONLY_PERMISSIONS = new Set([
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
]);

function toCompletion(spec: SdkMemberSpec, t: TranslateFn, missingPerm: boolean): Completion {
  const baseDetail = translateSdk(spec.detailKey);
  const detail =
    missingPerm && spec.permission
      ? t("scripts.codeEditor.compMissingPermSuffix", {
          detail: baseDetail,
          permission: spec.permission,
        })
      : baseDetail;
  const info = translateSdk(spec.infoKey);

  if (spec.snippet) {
    return snippetCompletion(spec.snippet, {
      label: spec.label,
      type: spec.type,
      detail,
      info,
      boost: spec.boost,
    });
  }
  return {
    label: spec.label,
    type: spec.type,
    detail,
    info,
    boost: spec.boost,
  };
}

function isInsideCommentOrString(
  treeOrState: EditorState | ReturnType<typeof syntaxTree>,
  pos: number,
): boolean {
  const tree = "resolveInner" in treeOrState ? treeOrState : syntaxTree(treeOrState);
  const node = tree.resolveInner(pos, -1);
  const name = node.name;
  return (
    name === "LineComment" ||
    name === "BlockComment" ||
    name === "String" ||
    name === "TemplateString" ||
    name === "RegExp"
  );
}

/**
 * Pilotlight SDK (`ctx.*`) + 脚本静态资源路径补全源。
 */
export function createPilotCompletionSource(getContext: () => PilotEditorContext) {
  return (context: CompletionContext): CompletionResult | null => {
    const ctxData = getContext();
    const t = ctxData.t ?? translate;
    const isHeadless = Boolean(ctxData.isHeadless);
    const perms = ctxData.permissions ? new Set(ctxData.permissions) : null;

    // 1. ctx.screen.findImage("...") / findAllImages / waitImage -> 补全静态图片资源路径
    if (!isHeadless) {
      const assetMatch = context.matchBefore(
        /\b(?:findImage|findAllImages|waitImage)\s*\(\s*["']([^"'\\]*)$/,
      );
      if (assetMatch) {
        const assets = (ctxData.assets ?? []).filter((p) => /\.(png|jpe?g|webp)$/i.test(p));
        if (assets.length > 0) {
          const prefixLen =
            assetMatch.text.length - (assetMatch.text.match(/["']([^"'\\]*)$/)?.[1]?.length ?? 0);
          return {
            from: assetMatch.from + prefixLen,
            options: assets.map((assetPath) => ({
              label: assetPath,
              type: "text",
              detail: t("scripts.codeEditor.compImageAsset"),
              boost: 95,
            })),
          };
        }
      }
    }

    // 注释或普通字符串内不触发代码成员补全
    if (isInsideCommentOrString(context.state, context.pos)) {
      return null;
    }

    // 3. ctx. / ctx.screen. / ctx.device.app. 等链式成员补全
    const memberMatch = context.matchBefore(
      /\bctx(?:\.(?:screen|device(?:\.(?:app|clipboard))?|http|store|env|log|notify|interact|ai|ssh|crypto|run|signal))?\.[A-Za-z_$]*$/,
    );
    if (memberMatch) {
      const lastDot = memberMatch.text.lastIndexOf(".");
      const chain = memberMatch.text.slice(0, lastDot);
      if (
        isHeadless &&
        (chain === "ctx.screen" || chain === "ctx.device" || chain.startsWith("ctx.device."))
      ) {
        return null;
      }
      const rawSpecs = MEMBER_MAP[chain];
      if (!rawSpecs) return null;
      const specs =
        isHeadless && chain === "ctx"
          ? rawSpecs.filter((spec) => !HEADLESS_EXCLUDED_CTX_MEMBERS.has(spec.label))
          : rawSpecs;
      return {
        from: memberMatch.from + lastDot + 1,
        validFor: /^[A-Za-z_$]*$/,
        options: specs.map((spec) =>
          toCompletion(spec, t, Boolean(perms && spec.permission && !perms.has(spec.permission))),
        ),
      };
    }

    // 4. 顶层标识符补全：ctx / defineScript / matchesNode / isPointInNormalizedRegion
    const word = context.matchBefore(/\b[A-Za-z_$][A-Za-z0-9_$]*$/);
    if (!word && !context.explicit) return null;
    const from = word ? word.from : context.pos;
    const typed = word?.text ?? "";
    if (!context.explicit && typed.length < 2) return null;

    const visibleTopLevel = isHeadless
      ? TOP_LEVEL_SNIPPETS.filter((spec) => !HEADLESS_EXCLUDED_TOP_LEVEL.has(spec.label))
      : TOP_LEVEL_SNIPPETS;
    const options: Completion[] = [
      {
        label: "ctx",
        type: "variable",
        detail: t("scripts.codeEditor.compCtxDetail"),
        info: t(
          isHeadless ? "scripts.codeEditor.compCtxInfoHeadless" : "scripts.codeEditor.compCtxInfo",
        ),
        boost: 90,
      },
      ...visibleTopLevel.map((spec) => toCompletion(spec, t, false)),
    ];

    return {
      from,
      validFor: /^[A-Za-z0-9_$]*$/,
      options,
    };
  };
}

/**
 * JSON Schema 键名与常用类型值补全源（用于参数 Schema 编辑器与 .json 文件）。
 */
export function createJsonCompletionSource(getContext: () => PilotEditorContext) {
  return (context: CompletionContext): CompletionResult | null => {
    const t = getContext().t ?? translate;

    // "type": "st..." -> 补全 JSON Schema 字段类型
    const typeValMatch = context.matchBefore(/"type"\s*:\s*"[a-zA-Z]*$/);
    if (typeValMatch) {
      const typed = typeValMatch.text.match(/"([a-zA-Z]*)$/)?.[1] ?? "";
      return {
        from: typeValMatch.to - typed.length,
        options: JSON_SCHEMA_TYPES.map((tp) => ({
          label: tp,
          type: "type",
          detail: t("scripts.codeEditor.compJsonTypeDetail"),
        })),
      };
    }

    // 在引号内或行首输入键名时补全 JSON Schema 常用属性
    const keyMatch = context.matchBefore(/"[A-Za-z]*$/);
    if (keyMatch) {
      return {
        from: keyMatch.from,
        options: JSON_SCHEMA_KEYS.map((item) =>
          snippetCompletion(item.snippet, {
            label: `"${item.key}"`,
            type: "property",
            detail: translateSdk(item.detailKey),
          }),
        ),
      };
    }

    if (context.explicit) {
      return {
        from: context.pos,
        options: JSON_SCHEMA_KEYS.map((item) =>
          snippetCompletion(item.snippet, {
            label: `"${item.key}"`,
            type: "property",
            detail: translateSdk(item.detailKey),
          }),
        ),
      };
    }

    return null;
  };
}

interface PermissionRule {
  pattern: RegExp;
  permission: string;
}

const PERMISSION_RULES: readonly PermissionRule[] = [
  {
    pattern:
      /\bctx\.device\.(?:click|longClick|doubleClick|swipe|swipePoints|scroll|back|home|pressKey|inputText|clearText)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.app\.(?:start|stop|openUrl)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.clipboard\.set\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.screen\.(?:click|waitAndClick|scrollUntil)\s*\(/g,
    permission: "device.input",
  },
  {
    pattern: /\bctx\.device\.(?:info|size|currentApp|screenshot)\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.app\.waitFor\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.clipboard\.get\s*\(/g,
    permission: "device.read",
  },
  {
    pattern:
      /\bctx\.screen\.(?:read|find|findAll|click|waitFor|waitAndClick|waitGone|waitAny|scrollUntil|findImage|findAllImages|waitImage|hierarchy)\s*\(/g,
    permission: "device.read",
  },
  {
    pattern: /\bctx\.device\.shell\s*\(/g,
    permission: "device.shell",
  },
  {
    pattern: /\bctx\.http\.(?:fetch|getJson|postJson|postForm|postMultipart|createSession)\s*\(/g,
    permission: "http.outbound",
  },
  {
    pattern: /\bctx\.store\.(?:get|set|delete|list)\s*\(/g,
    permission: "kv.rw",
  },
  {
    pattern: /\bctx\.(?:notify\.send|interact\.(?:waitForApproval|requestApproval))\s*\(/g,
    permission: "notify.send",
  },
  {
    pattern: /\bctx\.ai\.(?:ask|vision|locate)\s*\(/g,
    permission: "ai.invoke",
  },
  {
    pattern: /\bctx\.ssh\.exec\s*\(/g,
    permission: "ssh.exec",
  },
  {
    pattern: /\bctx\.env\.(?:get|list)\s*\(/g,
    permission: "env.read",
  },
  {
    pattern: /\bctx\.env\.markStatus\s*\(/g,
    permission: "env.status",
  },
  {
    pattern: /\bctx\.env\.set\s*\(/g,
    permission: "env.write",
  },
  {
    pattern: /\bsource\s*:\s*["'](?:ocr|full)["']/g,
    permission: "ocr.read",
  },
];

const MAX_SYNTAX_DIAGNOSTICS = 15;

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function detectUsedPermissionsFromFiles(
  files: ReadonlyArray<{ path: string; content: string }>,
  isHeadless = false,
): string[] {
  const detected = new Set<string>();
  for (const file of files) {
    if (!/\.(?:ts|mts|cts|js|mjs|cjs)$/i.test(file.path)) continue;
    const text = file.content;
    if (!text.trim()) continue;
    const tree = typescriptLanguage.parser.parse(text);
    for (const rule of PERMISSION_RULES) {
      if (isHeadless && DEVICE_ONLY_PERMISSIONS.has(rule.permission)) continue;
      if (detected.has(rule.permission)) continue;
      rule.pattern.lastIndex = 0;
      for (const match of text.matchAll(rule.pattern)) {
        const idx = match.index ?? -1;
        if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
        detected.add(rule.permission);
        break;
      }
    }
  }
  return Array.from(detected);
}

/**
 * 解析后端 esbuild 返回的编译错误字符串（`<msg> at <file>:<line>:<col>`），
 * 映射到当前打开文件的精确行列区间。
 */
export function parseBuildErrorDiagnostics(
  errorText: string | null | undefined,
  activeFilePath: string | undefined,
  doc: Text,
): Diagnostic[] {
  if (!errorText?.trim()) return [];
  const diagnostics: Diagnostic[] = [];
  const activeBase = activeFilePath ? basenameOf(activeFilePath) : undefined;

  // 去掉可选前缀 "Failed to bundle '...': "
  const cleaned = errorText.replace(/^Failed to bundle\s+['"][^'"]+['"]:\s*/i, "").trim();
  const segments = cleaned.split(/;\s+/);

  for (const segment of segments) {
    const match = /^(.*?)\s+at\s+([^:\s]+):(\d+):(\d+)\s*$/.exec(segment.trim());
    if (!match) continue;
    const message = match[1]?.trim() || segment.trim();
    const errFile = match[2] ?? "";
    const lineNum = Number(match[3]);
    const colNum = Number(match[4]);

    if (activeBase && basenameOf(errFile) !== activeBase) {
      continue;
    }
    if (!Number.isFinite(lineNum) || lineNum < 1 || lineNum > doc.lines) {
      continue;
    }

    const line = doc.line(lineNum);
    const colOffset = Math.max(0, Math.min(colNum, line.length));
    const from = Math.min(line.from + colOffset, doc.length);
    const to = Math.min(Math.max(from + 1, line.to), doc.length);
    diagnostics.push({
      from,
      to: Math.max(to, from),
      severity: "error",
      source: "esbuild",
      message,
    });
  }

  return diagnostics;
}

/**
 * 收集 TS/JS 源码诊断：
 * 1. Lezer 语法树错误节点（零依赖实时语法报错）
 * 2. Pilotlight 沙箱静态提醒（禁止直接调用全局 fetch、建议用 ctx.sleep 替代 setTimeout）
 * 3. 权限白名单一致性检查（并附带一键「添加权限」Quick Fix）
 * 4. 后端 esbuild 编译错误回标
 */
export function collectPilotScriptDiagnostics(
  state: EditorState,
  ctxData: PilotEditorContext,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const t = ctxData.t ?? translate;
  const doc = state.doc;
  const text = doc.toString();

  // 1. Lezer 语法错误（强制解析完整文档，避免长脚本在约 3000 字符截断处误报）
  const tree = ensureSyntaxTree(state, doc.length, 2000) ?? syntaxTree(state);
  let syntaxErrors = 0;
  let lastErrorLine = -1;
  tree.iterate({
    enter(node) {
      if (syntaxErrors >= MAX_SYNTAX_DIAGNOSTICS) return false;
      if (node.type.isError) {
        const from = Math.min(node.from, doc.length);
        const line = doc.lineAt(from);
        if (line.number === lastErrorLine) return false;
        lastErrorLine = line.number;
        const to =
          node.to > node.from
            ? Math.min(node.to, doc.length)
            : Math.min(Math.max(from + 1, line.to), doc.length);
        diagnostics.push({
          from,
          to: Math.max(from, to),
          severity: "error",
          source: "syntax",
          message: t("scripts.codeEditor.diagSyntaxError"),
        });
        syntaxErrors += 1;
        return false;
      }
      return undefined;
    },
  });

  // 2. 沙箱静态规则：直接调用全局 fetch(...)
  const globalFetchRe = /(?<![.\w$])fetch\s*\(/g;
  for (const match of text.matchAll(globalFetchRe)) {
    const idx = match.index ?? -1;
    if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
    diagnostics.push({
      from: idx,
      to: idx + 5,
      severity: "warning",
      source: "sandbox",
      message: t("scripts.codeEditor.diagGlobalFetch"),
    });
  }

  // 3. 沙箱最佳实践：原生 setTimeout / setInterval
  const timerRe = /(?<![.\w$])(?:setTimeout|setInterval)\s*\(/g;
  for (const match of text.matchAll(timerRe)) {
    const idx = match.index ?? -1;
    if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
    const token = match[0].replace(/\s*\($/, "");
    diagnostics.push({
      from: idx,
      to: idx + token.length,
      severity: "info",
      source: "sandbox",
      message: t("scripts.codeEditor.diagTimerHint", { token }),
    });
  }

  // 3.5 无头模式（Headless）下禁止依赖真机屏幕/设备的 API 提醒
  if (ctxData.isHeadless) {
    const deviceApiRe = /\bctx\.(?:screen|device|waitForHuman)\b/g;
    for (const match of text.matchAll(deviceApiRe)) {
      const idx = match.index ?? -1;
      if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
      diagnostics.push({
        from: idx,
        to: idx + match[0].length,
        severity: "warning",
        source: "headless",
        message: t("scripts.codeEditor.diagHeadlessUnsupported", {
          api: match[0],
        }),
      });
    }
  }

  // 3.6 审批回调防循环审批提醒：requestApproval 中使用 callback: true 但未定义 onApproval
  if (/\bctx\.interact\.requestApproval\s*\(/.test(text) && !/\bonApproval\b/.test(text)) {
    const callbackTrueRe = /\bcallback\s*:\s*true\b/g;
    for (const match of text.matchAll(callbackTrueRe)) {
      const idx = match.index ?? -1;
      if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
      diagnostics.push({
        from: idx,
        to: idx + match[0].length,
        severity: "warning",
        source: "approval",
        message: t("scripts.codeEditor.diagApprovalCallbackMissingHandler"),
      });
    }
  }

  // 4. 权限白名单静态提醒（附带一键添加权限 Quick Fix）
  if (ctxData.permissions) {
    const permSet = new Set(ctxData.permissions);
    const seenMissingOnSpan = new Set<string>();
    for (const rule of PERMISSION_RULES) {
      if (ctxData.isHeadless && DEVICE_ONLY_PERMISSIONS.has(rule.permission)) continue;
      if (permSet.has(rule.permission)) continue;
      rule.pattern.lastIndex = 0;
      for (const match of text.matchAll(rule.pattern)) {
        const idx = match.index ?? -1;
        if (idx < 0 || isInsideCommentOrString(tree, idx)) continue;
        const spanKey = `${idx}:${rule.permission}`;
        if (seenMissingOnSpan.has(spanKey)) continue;
        seenMissingOnSpan.add(spanKey);

        const end = idx + match[0].replace(/\s*\($/, "").length;
        const diag: Diagnostic = {
          from: idx,
          to: Math.min(end, doc.length),
          severity: "warning",
          source: "permissions",
          message: t("scripts.codeEditor.diagMissingPermission", {
            permission: rule.permission,
          }),
        };
        if (ctxData.onQuickAddPermission) {
          const addPerm = ctxData.onQuickAddPermission;
          const permId = rule.permission;
          diag.actions = [
            {
              name: t("scripts.codeEditor.diagQuickAddPermission", {
                permission: permId,
              }),
              apply() {
                addPerm(permId);
              },
            },
          ];
        }
        diagnostics.push(diag);
      }
    }
  }

  // 5. 合并后端 esbuild 编译错误
  const buildDiags = parseBuildErrorDiagnostics(ctxData.externalError, ctxData.filePath, doc);
  diagnostics.push(...buildDiags);

  return diagnostics;
}

export function createPilotScriptLinter(getContext: () => PilotEditorContext) {
  return (view: EditorView): Diagnostic[] =>
    collectPilotScriptDiagnostics(view.state, getContext());
}

/**
 * JSON 实时 Linter：空白文档不报错（适配可选的运行参数 Schema），非空时调用 jsonParseLinter。
 */
export function createPilotJsonLinter() {
  const baseLinter = jsonParseLinter();
  return (view: EditorView): Diagnostic[] => {
    if (!view.state.doc.toString().trim()) {
      return [];
    }
    return baseLinter(view);
  };
}
