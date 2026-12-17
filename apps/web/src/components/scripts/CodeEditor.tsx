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
  forceLinting,
  forEachDiagnostic,
  linter,
  lintGutter,
  lintKeymap,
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
import { Compartment, EditorSelection, EditorState, Prec, StateEffect } from "@codemirror/state";
import {
  placeholder as cmPlaceholder,
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  tooltips,
  type ViewUpdate,
} from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { type TranslateFn, useI18n } from "../../lib/i18n/index.js";
import {
  createJsonCompletionSource,
  createPilotCompletionSource,
  createPilotJsonLinter,
  createPilotScriptLinter,
  type PilotEditorContext,
} from "./codeEditorExtensions.js";
import { createCodeSearchPanel } from "./codeEditorSearchPanel.js";
import { getPilotlightEditorTheme } from "./codeEditorTheme.js";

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
  goToLocation: (line: number, col?: number) => void;
  openSearch: () => void;
  openLintPanel: () => void;
  foldAll: () => void;
  unfoldAll: () => void;
  focus: () => void;
}

function buildEditorPhrases(t: TranslateFn): Record<string, string> {
  return {
    // Search
    Find: t("scripts.codeEditor.find"),
    Replace: t("scripts.codeEditor.replacePlaceholder"),
    next: t("scripts.codeEditor.cmNext"),
    previous: t("scripts.codeEditor.cmPrev"),
    all: t("scripts.codeEditor.cmAll"),
    "match case": t("scripts.codeEditor.caseSensitive"),
    regexp: t("scripts.codeEditor.cmRegexp"),
    "by word": t("scripts.codeEditor.cmByWord"),
    replace: t("scripts.codeEditor.replace"),
    "replace all": t("scripts.codeEditor.replaceAll"),
    close: t("scripts.codeEditor.cmClose"),
    // Fold
    "Folded lines": t("scripts.codeEditor.cmFoldedLines"),
    "Unfolded lines": t("scripts.codeEditor.cmUnfoldedLines"),
    "Fold line": t("scripts.codeEditor.cmFoldLine"),
    "Unfold line": t("scripts.codeEditor.cmUnfoldLine"),
    // Lint & Diagnostics
    Diagnostics: t("scripts.codeEditor.cmDiagnostics"),
    "No diagnostics": t("scripts.codeEditor.cmNoDiagnostics"),
    // Autocomplete
    Completions: t("scripts.codeEditor.cmCompletions"),
  };
}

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

const refreshLintEffect = StateEffect.define<null>();

function needsLintRefresh(update: ViewUpdate): boolean {
  return update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLintEffect)));
}

function triggerLintNow(view: EditorView) {
  view.dispatch({ effects: refreshLintEffect.of(null) });
  forceLinting(view);
}

function getLinterExtension(language: CodeEditorLanguage, getContext: () => PilotEditorContext) {
  if (language === "json") {
    return linter(createPilotJsonLinter(), { delay: 300, needsRefresh: needsLintRefresh });
  }
  return linter(createPilotScriptLinter(getContext), {
    delay: 350,
    needsRefresh: needsLintRefresh,
  });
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

function buildBaseTheme(minHeight: number, fillHeight: boolean, frameless: boolean) {
  return Prec.high(
    EditorView.theme({
      "&": {
        position: "relative",
        fontSize: "var(--text-sm)",
        borderRadius: frameless ? "0" : "var(--radius-sm)",
        border: frameless ? "0" : "1px solid var(--border-subtle)",
        overflow: "hidden",
        backgroundColor: "var(--bg-surface)",
        color: "var(--text-primary)",
        ...(fillHeight ? { height: "100%", display: "flex", flexDirection: "column" } : {}),
      },
      "&.cm-focused": frameless
        ? {
            outline: "none",
          }
        : {
            outline: "none",
            borderColor: "var(--border-focus)",
            boxShadow: "var(--focus-ring)",
          },
      ".cm-scroller": {
        minHeight: fillHeight ? "0" : `${minHeight}px`,
        maxHeight: fillHeight ? "none" : "460px",
        ...(fillHeight ? { flex: "1 1 auto", overflow: "auto" } : {}),
        fontFamily: "var(--font-mono)",
        lineHeight: "1.6",
      },
      ".cm-content": {
        padding: "10px 0",
        caretColor: "var(--accent-primary)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--accent-primary)",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
        {
          backgroundColor: "color-mix(in srgb, var(--accent-primary) 22%, transparent)",
        },
      ".cm-activeLine": {
        backgroundColor: "color-mix(in srgb, var(--accent-primary) 5.5%, transparent)",
      },
      ".cm-gutters": {
        backgroundColor: "var(--bg-sunken)",
        borderRight: "1px solid var(--border-subtle)",
        color: "var(--text-muted)",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "color-mix(in srgb, var(--accent-primary) 9%, var(--bg-sunken))",
        color: "var(--text-primary)",
      },
    }),
  );
}

export interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  language: CodeEditorLanguage;
  minHeight?: number;
  fillHeight?: boolean;
  frameless?: boolean;
  wordWrap?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  filePath?: string;
  knownFilePaths?: readonly string[];
  permissions?: readonly string[];
  assets?: readonly string[];
  isHeadless?: boolean;
  externalError?: string | null;
  onQuickAddPermission?: (permission: string) => void;
  onRunSnippetShortcut?: () => void;
  onSaveShortcut?: () => void;
  onFormatShortcut?: () => void;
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
    frameless = false,
    wordWrap = false,
    placeholder,
    ariaLabel,
    filePath,
    knownFilePaths,
    permissions,
    assets,
    isHeadless,
    externalError,
    onQuickAddPermission,
    onRunSnippetShortcut,
    onSaveShortcut,
    onFormatShortcut,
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
  const onFormatShortcutRef = useRef(onFormatShortcut);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onCursorChangeRef = useRef(onCursorChange);
  const onDiagnosticsChangeRef = useRef(onDiagnosticsChange);
  const onQuickAddPermRef = useRef(onQuickAddPermission);
  const valueRef = useRef(value);
  const lastValueRef = useRef(value);
  const lastDiagSigRef = useRef("");
  const filePathRef = useRef(filePath);
  const knownFilePathsRef = useRef(knownFilePaths);
  const prevFilePathRef = useRef(filePath ?? "");
  const stateCacheRef = useRef<
    Map<string, { state: EditorState; scrollTop: number; scrollLeft: number }>
  >(new Map());
  const createStateRef = useRef<((doc: string) => EditorState) | null>(null);
  const permissionsRef = useRef(permissions);
  const assetsRef = useRef(assets);
  const isHeadlessRef = useRef(isHeadless);
  const externalErrorRef = useRef(externalError);
  const languageRef = useRef(language);
  const wordWrapRef = useRef(wordWrap);
  const placeholderRef = useRef(placeholder);
  const tRef = useRef(t);
  valueRef.current = value;
  languageRef.current = language;
  wordWrapRef.current = wordWrap;
  placeholderRef.current = placeholder;
  tRef.current = t;
  filePathRef.current = filePath;
  knownFilePathsRef.current = knownFilePaths;
  permissionsRef.current = permissions;
  assetsRef.current = assets;
  isHeadlessRef.current = isHeadless;
  externalErrorRef.current = externalError;
  onChangeRef.current = onChange;
  onRunShortcutRef.current = onRunSnippetShortcut;
  onSaveShortcutRef.current = onSaveShortcut;
  onFormatShortcutRef.current = onFormatShortcut;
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
      goToLocation: (lineNum: number, colNum = 0) => {
        const view = viewRef.current;
        if (!view) return;
        const clampedLine = Math.max(1, Math.min(view.state.doc.lines, Math.floor(lineNum)));
        const line = view.state.doc.line(clampedLine);
        const clampedCol = Math.max(0, Math.min(line.length, Math.floor(colNum)));
        const pos = line.from + clampedCol;
        view.dispatch({
          selection: EditorSelection.cursor(pos),
          effects: EditorView.scrollIntoView(pos, { y: "center" }),
        });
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
      t: tRef.current,
      isHeadless: isHeadlessRef.current,
      externalError: externalErrorRef.current,
      onQuickAddPermission: onQuickAddPermRef.current
        ? (perm) => onQuickAddPermRef.current?.(perm)
        : undefined,
    });

    const pilotCompletion = createPilotCompletionSource(getEditorContext);
    const jsonCompletion = createJsonCompletionSource(getEditorContext);

    const createFreshState = (doc: string): EditorState => {
      const langExt = getLanguageExtension(languageRef.current);
      const lintExt = getLinterExtension(languageRef.current, getEditorContext);
      const dark = detectDarkTheme();
      return EditorState.create({
        doc,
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
              {
                key: "Shift-Alt-f",
                preventDefault: true,
                run: () => {
                  if (!onFormatShortcutRef.current) return false;
                  onFormatShortcutRef.current();
                  return true;
                },
              },
            ]),
          ),
          search({
            top: true,
            createPanel: (view) => createCodeSearchPanel(view),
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
          themeCompartmentRef.current.of(getPilotlightEditorTheme(dark)),
          wrapCompartmentRef.current.of(wordWrapRef.current ? EditorView.lineWrapping : []),
          placeholderCompartmentRef.current.of(
            placeholderRef.current ? cmPlaceholder(placeholderRef.current) : [],
          ),
          phrasesCompartmentRef.current.of(
            EditorState.phrases.of(buildEditorPhrases(tRef.current)),
          ),
          buildBaseTheme(minHeight, fillHeight, frameless),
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
    };

    createStateRef.current = createFreshState;
    const state = createFreshState(lastValueRef.current);
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    onCursorChangeRef.current?.(getCursorInfo(state));

    const observer =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            const nextDark = detectDarkTheme();
            view.dispatch({
              effects: themeCompartmentRef.current.reconfigure(getPilotlightEditorTheme(nextDark)),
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
      createStateRef.current = null;
      lastDiagSigRef.current = "";
    };
  }, [resolvedAriaLabel, fillHeight, frameless, minHeight]);

  // 动态切换 TS / JS / JSON 语法高亮与 Linter
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const getEditorContext = (): PilotEditorContext => ({
      permissions: permissionsRef.current,
      assets: assetsRef.current,
      filePath: filePathRef.current,
      t: tRef.current,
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
    triggerLintNow(view);
  }, [language]);

  // 权限白名单、编译错误、当前文件路径、模式或语言切换后立即重跑静态诊断
  const lintTriggerSig = `${permissions ? permissions.join(",") : ""}|${externalError ?? ""}|${filePath ?? ""}|${locale}|${Boolean(isHeadless)}`;
  const prevLintTriggerSigRef = useRef(lintTriggerSig);
  useEffect(() => {
    if (prevLintTriggerSigRef.current === lintTriggerSig) return;
    prevLintTriggerSigRef.current = lintTriggerSig;
    const view = viewRef.current;
    if (!view) return;
    triggerLintNow(view);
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
        EditorState.phrases.of(buildEditorPhrases(t)),
      ),
    });
  }, [t]);

  // 文件被删除或重命名（例如 TS ↔ JS 切换）时清理已失效的 stateCacheRef 缓存
  useEffect(() => {
    if (!knownFilePaths) return;
    const allowed = new Set(knownFilePaths);
    for (const cachedPath of stateCacheRef.current.keys()) {
      if (!allowed.has(cachedPath)) {
        stateCacheRef.current.delete(cachedPath);
      }
    }
  }, [knownFilePaths]);

  // 切换文件时按 filePath 独立缓存 EditorState（撤销栈、光标、滚动、折叠互不污染）
  useEffect(() => {
    const view = viewRef.current;
    const nextPath = filePath ?? "";
    const prevPath = prevFilePathRef.current;
    if (!view || nextPath === prevPath) return;

    const known = knownFilePathsRef.current;
    if (!known || known.includes(prevPath)) {
      stateCacheRef.current.set(prevPath, {
        state: view.state,
        scrollTop: view.scrollDOM.scrollTop,
        scrollLeft: view.scrollDOM.scrollLeft,
      });
    } else {
      stateCacheRef.current.delete(prevPath);
    }
    prevFilePathRef.current = nextPath;

    const nextValue = valueRef.current;
    const cached = stateCacheRef.current.get(nextPath);
    if (cached) {
      let nextState = cached.state;
      if (nextState.doc.toString() !== nextValue) {
        nextState = nextState.update({
          changes: { from: 0, to: nextState.doc.length, insert: nextValue },
        }).state;
      }
      lastValueRef.current = nextValue;
      view.setState(nextState);
      view.scrollDOM.scrollTop = cached.scrollTop;
      view.scrollDOM.scrollLeft = cached.scrollLeft;
      onCursorChangeRef.current?.(getCursorInfo(nextState));
      onSelectionChangeRef.current?.(nextState.selection.ranges.some((r) => !r.empty));
      const summary = computeDiagnosticSummary(nextState);
      lastDiagSigRef.current = `${summary.errors}:${summary.warnings}:${summary.infos}`;
      onDiagnosticsChangeRef.current?.(summary);
      triggerLintNow(view);
    } else if (createStateRef.current) {
      lastValueRef.current = nextValue;
      const freshState = createStateRef.current(nextValue);
      view.setState(freshState);
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
      onCursorChangeRef.current?.(getCursorInfo(freshState));
      onSelectionChangeRef.current?.(false);
      const summary = computeDiagnosticSummary(freshState);
      lastDiagSigRef.current = `${summary.errors}:${summary.warnings}:${summary.infos}`;
      onDiagnosticsChangeRef.current?.(summary);
      triggerLintNow(view);
    }
  }, [filePath]);

  // 外部重置源码（例如切换语言默认模板或格式化）时同步文档内容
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

  // 移动端窄屏软键盘弹起时，通过 visualViewport 动态收缩编辑器最大高度，避免遮挡当前编辑行
  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const applyViewportHeight = () => {
      const host = hostRef.current;
      if (!host) return;
      const isNarrow = window.innerWidth <= 1023;
      const keyboardHeight = window.innerHeight - vv.height;
      if (isNarrow && keyboardHeight > 100) {
        const available = Math.max(180, Math.floor(vv.height - 210));
        host.style.maxHeight = `${available}px`;
        const view = viewRef.current;
        if (view?.hasFocus) {
          view.dispatch({
            effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }),
          });
        }
      } else if (host.style.maxHeight) {
        host.style.maxHeight = "";
      }
    };
    vv.addEventListener("resize", applyViewportHeight);
    return () => {
      vv.removeEventListener("resize", applyViewportHeight);
      if (hostRef.current) {
        hostRef.current.style.maxHeight = "";
      }
    };
  }, []);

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
