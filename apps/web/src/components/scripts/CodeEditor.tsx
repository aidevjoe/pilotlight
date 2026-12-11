import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript, javascriptLanguage, typescriptLanguage } from "@codemirror/lang-javascript";
import { json, jsonLanguage } from "@codemirror/lang-json";
import {
  bracketMatching,
  codeFolding,
  defaultHighlightStyle,
  foldAll,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  unfoldAll,
} from "@codemirror/language";
import {
  forEachDiagnostic,
  forceLinting,
  lintGutter,
  lintKeymap,
  linter,
  openLintPanel,
  setDiagnosticsEffect,
} from "@codemirror/lint";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
  selectSelectionMatches,
} from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  EditorView,
  placeholder as cmPlaceholder,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  tooltips,
} from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import {
  type PilotEditorContext,
  createJsonCompletionSource,
  createPilotCompletionSource,
  createPilotJsonLinter,
  createPilotScriptLinter,
} from "./codeEditorExtensions.js";
import { createCodeSearchPanel } from "./codeEditorSearchPanel.js";

export type CodeEditorLanguage = "ts" | "js" | "json";

export interface CodeEditorCursorInfo {
  line: number;
  col: number;
  selectionLen: number;
  cursorCount: number;
  lineCount: number;
}

export interface CodeEditorDiagnosticSummary {
  errors: number;
  warnings: number;
  infos: number;
}

export interface CodeEditorHandle {
  getSelectionOrLine: () => { text: string; isSelection: boolean; lineNumber: number };
  insertAtCursor: (snippet: string) => void;
  openSearch: () => void;
  openLintPanel: () => void;
  foldAll: () => void;
  unfoldAll: () => void;
  focus: () => void;
}

const ZH_PHRASES: Record<string, string> = {
  // Search
  Find: "查找…",
  Replace: "替换为…",
  next: "下一个",
  previous: "上一个",
  all: "全部",
  "match case": "区分大小写",
  regexp: "正则",
  "by word": "全词",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭",
  // Fold
  "Folded lines": "已折叠代码",
  "Unfolded lines": "展开代码",
  "Fold line": "折叠代码块",
  "Unfold line": "展开代码块",
  // Lint & Diagnostics
  Diagnostics: "代码诊断",
  "No diagnostics": "无诊断问题",
  // Autocomplete
  Completions: "代码补全",
};

function detectDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

function getLanguageExtension(language: CodeEditorLanguage) {
  if (language === "json") {
    return json();
  }
  return javascript({ typescript: language === "ts" });
}

function getLinterExtension(language: CodeEditorLanguage, getContext: () => PilotEditorContext) {
  if (language === "json") {
    return linter(createPilotJsonLinter(), { delay: 300 });
  }
  return linter(createPilotScriptLinter(getContext), { delay: 350 });
}

function getCursorInfo(state: EditorState): CodeEditorCursorInfo {
  const ranges = state.selection.ranges;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  let selectionLen = 0;
  for (const range of ranges) {
    selectionLen += Math.abs(range.to - range.from);
  }
  return {
    line: line.number,
    col: sel.head - line.from + 1,
    selectionLen,
    cursorCount: ranges.length,
    lineCount: state.doc.lines,
  };
}

function computeDiagnosticSummary(state: EditorState): CodeEditorDiagnosticSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  forEachDiagnostic(state, (diag) => {
    if (diag.severity === "error") errors += 1;
    else if (diag.severity === "warning") warnings += 1;
    else infos += 1;
  });
  return { errors, warnings, infos };
}

function buildBaseTheme(minHeight: number, fillHeight: boolean) {
  return EditorView.theme({
    "&": {
      fontSize: "13px",
      borderRadius: "8px",
      border: "1px solid var(--border-subtle)",
      overflow: "hidden",
      backgroundColor: "var(--bg-surface)",
      ...(fillHeight ? { height: "100%", display: "flex", flexDirection: "column" } : {}),
    },
    "&.cm-focused": {
      outline: "none",
      borderColor: "var(--border-focus)",
      boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent-primary) 14%, transparent)",
    },
    ".cm-scroller": {
      minHeight: fillHeight ? "0" : `${minHeight}px`,
      maxHeight: fillHeight ? "none" : "460px",
      ...(fillHeight ? { flex: "1 1 auto", overflow: "auto" } : {}),
      fontFamily: "var(--font-mono)",
      lineHeight: "1.6",
    },
    ".cm-content": {
      padding: "8px 0",
    },
    ".cm-gutters": {
      backgroundColor: "var(--bg-sunken)",
      borderRight: "1px solid var(--border-subtle)",
      color: "var(--text-muted)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "color-mix(in srgb, var(--accent-primary) 8%, var(--bg-sunken))",
      color: "var(--text-primary)",
    },
  });
}

export interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  language: CodeEditorLanguage;
  minHeight?: number;
  fillHeight?: boolean;
  wordWrap?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  filePath?: string;
  permissions?: readonly string[];
  assets?: readonly string[];
  isHeadless?: boolean;
  externalError?: string | null;
  onQuickAddPermission?: (permission: string) => void;
  onRunSnippetShortcut?: () => void;
  onSaveShortcut?: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
  onCursorChange?: (info: CodeEditorCursorInfo) => void;
  onDiagnosticsChange?: (summary: CodeEditorDiagnosticSummary) => void;
}

const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
  {
    value,
    onChange,
    language,
    minHeight = 280,
    fillHeight = false,
    wordWrap = false,
    placeholder,
    ariaLabel,
    filePath,
    permissions,
    assets,
    isHeadless,
    externalError,
    onQuickAddPermission,
    onRunSnippetShortcut,
    onSaveShortcut,
    onSelectionChange,
    onCursorChange,
    onDiagnosticsChange,
  },
  ref,
) {
  const { t, locale } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t("scripts.codeEditor.ariaLabel");
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const lintCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());
  const phrasesCompartmentRef = useRef(new Compartment());
  const placeholderCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunShortcutRef = useRef(onRunSnippetShortcut);
  const onSaveShortcutRef = useRef(onSaveShortcut);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onCursorChangeRef = useRef(onCursorChange);
  const onDiagnosticsChangeRef = useRef(onDiagnosticsChange);
  const onQuickAddPermRef = useRef(onQuickAddPermission);
  const lastValueRef = useRef(value);
  const lastDiagSigRef = useRef("0:0:0");
  const localeRef = useRef(locale);
  const filePathRef = useRef(filePath);
  const permissionsRef = useRef(permissions);
  const assetsRef = useRef(assets);
  const isHeadlessRef = useRef(isHeadless);
  const externalErrorRef = useRef(externalError);
  const initialLanguageRef = useRef(language);
  const initialWordWrapRef = useRef(wordWrap);
  const initialPlaceholderRef = useRef(placeholder);
  const initialLocaleRef = useRef(locale);

  localeRef.current = locale;
  filePathRef.current = filePath;
  permissionsRef.current = permissions;
  assetsRef.current = assets;
  isHeadlessRef.current = isHeadless;
  externalErrorRef.current = externalError;
  onChangeRef.current = onChange;
  onRunShortcutRef.current = onRunSnippetShortcut;
  onSaveShortcutRef.current = onSaveShortcut;
  onSelectionChangeRef.current = onSelectionChange;
  onCursorChangeRef.current = onCursorChange;
  onDiagnosticsChangeRef.current = onDiagnosticsChange;
  onQuickAddPermRef.current = onQuickAddPermission;

  useImperativeHandle(
    ref,
    () => ({
      getSelectionOrLine: () => {
        const view = viewRef.current;
        if (!view) {
          return { text: "", isSelection: false, lineNumber: 1 };
        }
        const nonEmptyRanges = view.state.selection.ranges.filter((r) => !r.empty);
        if (nonEmptyRanges.length > 0) {
          const first = nonEmptyRanges[0];
          return {
            text: nonEmptyRanges.map((r) => view.state.sliceDoc(r.from, r.to)).join("\n"),
            isSelection: true,
            lineNumber: first ? view.state.doc.lineAt(first.from).number : 1,
          };
        }
        const sel = view.state.selection.main;
        const line = view.state.doc.lineAt(sel.head);
        return {
          text: line.text,
          isSelection: false,
          lineNumber: line.number,
        };
      },
      insertAtCursor: (snippet: string) => {
        const view = viewRef.current;
        if (!view) return;
        const spec = view.state.changeByRange((range) => ({
          changes: { from: range.from, to: range.to, insert: snippet },
          range: EditorSelection.cursor(range.from + snippet.length),
        }));
        view.dispatch(spec, { scrollIntoView: true });
        view.focus();
      },
      openSearch: () => {
        const view = viewRef.current;
        if (!view) return;
        openSearchPanel(view);
        view.focus();
      },
      openLintPanel: () => {
        const view = viewRef.current;
        if (!view) return;
        openLintPanel(view);
        view.focus();
      },
      foldAll: () => {
        const view = viewRef.current;
        if (!view) return;
        foldAll(view);
        view.focus();
      },
      unfoldAll: () => {
        const view = viewRef.current;
        if (!view) return;
        unfoldAll(view);
        view.focus();
      },
      focus: () => {
        viewRef.current?.focus();
      },
    }),
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const getEditorContext = (): PilotEditorContext => ({
      permissions: permissionsRef.current,
      assets: assetsRef.current,
      filePath: filePathRef.current,
      locale: localeRef.current,
      isHeadless: isHeadlessRef.current,
      externalError: externalErrorRef.current,
      onQuickAddPermission: onQuickAddPermRef.current
        ? (perm) => onQuickAddPermRef.current?.(perm)
        : undefined,
    });

    const pilotCompletion = createPilotCompletionSource(getEditorContext);
    const jsonCompletion = createJsonCompletionSource(getEditorContext);
    const langExt = getLanguageExtension(initialLanguageRef.current);
    const lintExt = getLinterExtension(initialLanguageRef.current, getEditorContext);
    const dark = detectDarkTheme();

    const state = EditorState.create({
      doc: lastValueRef.current,
      extensions: [
        Prec.highest(
          keymap.of([
            {
              key: "Mod-Enter",
              preventDefault: true,
              run: () => {
                if (!onRunShortcutRef.current) return false;
                onRunShortcutRef.current();
                return true;
              },
            },
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                if (!onSaveShortcutRef.current) return false;
                onSaveShortcutRef.current();
                return true;
              },
            },
          ]),
        ),
        search({
          top: true,
          createPanel: (view) => createCodeSearchPanel(view, () => localeRef.current),
        }),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        codeFolding(),
        foldGutter({
          openText: "▾",
          closedText: "▸",
        }),
        lintGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        bracketMatching(),
        closeBrackets(),
        autocompletion({
          activateOnTyping: true,
          maxRenderedOptions: 40,
        }),
        tooltips({ position: "fixed" }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        typescriptLanguage.data.of({ autocomplete: pilotCompletion }),
        javascriptLanguage.data.of({ autocomplete: pilotCompletion }),
        jsonLanguage.data.of({ autocomplete: jsonCompletion }),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          { key: "Mod-Shift-l", run: selectSelectionMatches, preventDefault: true },
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        langCompartmentRef.current.of(langExt),
        lintCompartmentRef.current.of(lintExt),
        themeCompartmentRef.current.of(dark ? oneDark : []),
        wrapCompartmentRef.current.of(initialWordWrapRef.current ? EditorView.lineWrapping : []),
        placeholderCompartmentRef.current.of(
          initialPlaceholderRef.current ? cmPlaceholder(initialPlaceholderRef.current) : [],
        ),
        phrasesCompartmentRef.current.of(
          initialLocaleRef.current === "zh-CN" ? EditorState.phrases.of(ZH_PHRASES) : [],
        ),
        buildBaseTheme(minHeight, fillHeight),
        EditorView.contentAttributes.of({ "aria-label": resolvedAriaLabel }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextDoc = update.state.doc.toString();
            lastValueRef.current = nextDoc;
            onChangeRef.current(nextDoc);
          }
          if (update.selectionSet || update.docChanged) {
            const hasSel = update.state.selection.ranges.some((r) => !r.empty);
            onSelectionChangeRef.current?.(hasSel);
            onCursorChangeRef.current?.(getCursorInfo(update.state));
          }
          if (
            update.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect)))
          ) {
            const summary = computeDiagnosticSummary(update.state);
            const sig = `${summary.errors}:${summary.warnings}:${summary.infos}`;
            if (sig !== lastDiagSigRef.current) {
              lastDiagSigRef.current = sig;
              onDiagnosticsChangeRef.current?.(summary);
            }
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    onCursorChangeRef.current?.(getCursorInfo(state));

    const observer =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            const nextDark = detectDarkTheme();
            view.dispatch({
              effects: themeCompartmentRef.current.reconfigure(nextDark ? oneDark : []),
            });
          })
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      observer?.disconnect();
      view.destroy();
      viewRef.current = null;
      lastDiagSigRef.current = "0:0:0";
    };
  }, [resolvedAriaLabel, fillHeight, minHeight]);

  // 动态切换 TS / JS / JSON 语法高亮与 Linter
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const getEditorContext = (): PilotEditorContext => ({
      permissions: permissionsRef.current,
      assets: assetsRef.current,
      filePath: filePathRef.current,
      locale: localeRef.current,
      isHeadless: isHeadlessRef.current,
      externalError: externalErrorRef.current,
      onQuickAddPermission: onQuickAddPermRef.current
        ? (perm) => onQuickAddPermRef.current?.(perm)
        : undefined,
    });
    view.dispatch({
      effects: [
        langCompartmentRef.current.reconfigure(getLanguageExtension(language)),
        lintCompartmentRef.current.reconfigure(getLinterExtension(language, getEditorContext)),
      ],
    });
    forceLinting(view);
  }, [language]);

  // 权限白名单、编译错误、当前文件路径、模式或语言切换后立即重跑静态诊断
  const lintTriggerSig = `${permissions ? permissions.join(",") : ""}|${externalError ?? ""}|${filePath ?? ""}|${locale}|${Boolean(isHeadless)}`;
  const prevLintTriggerSigRef = useRef(lintTriggerSig);
  useEffect(() => {
    if (prevLintTriggerSigRef.current === lintTriggerSig) return;
    prevLintTriggerSigRef.current = lintTriggerSig;
    const view = viewRef.current;
    if (!view) return;
    forceLinting(view);
  }, [lintTriggerSig]);

  // 动态切换自动换行
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // 动态切换占位提示
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartmentRef.current.reconfigure(
        placeholder ? cmPlaceholder(placeholder) : [],
      ),
    });
  }, [placeholder]);

  // 动态切换查找/折叠/诊断中英文文案
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: phrasesCompartmentRef.current.reconfigure(
        locale === "zh-CN" ? EditorState.phrases.of(ZH_PHRASES) : [],
      ),
    });
  }, [locale]);

  // 外部重置源码（例如切换文件或切换语言默认模板）时同步文档内容
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (value === lastValueRef.current) return;
    const currentDoc = view.state.doc.toString();
    if (value === currentDoc) {
      lastValueRef.current = value;
      return;
    }
    lastValueRef.current = value;
    view.dispatch({
      changes: { from: 0, to: currentDoc.length, insert: value },
    });
  }, [value]);

  return (
    <div
      ref={hostRef}
      style={
        fillHeight
          ? { flex: 1, minHeight: 0, height: "100%", display: "flex", flexDirection: "column" }
          : undefined
      }
    />
  );
});

export default CodeEditor;
