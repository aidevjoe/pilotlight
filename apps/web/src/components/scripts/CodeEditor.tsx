import { indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { openSearchPanel, search } from "@codemirror/search";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { useI18n } from "../../lib/i18n/index.js";
import { createCodeSearchPanel } from "./codeEditorSearchPanel.js";

export type CodeEditorLanguage = "ts" | "js" | "json";

export interface CodeEditorCursorInfo {
  line: number;
  col: number;
  selectionLen: number;
  lineCount: number;
}

export interface CodeEditorHandle {
  getSelectionOrLine: () => { text: string; isSelection: boolean; lineNumber: number };
  insertAtCursor: (snippet: string) => void;
  openSearch: () => void;
  focus: () => void;
}

const ZH_PHRASES: Record<string, string> = {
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

function getCursorInfo(state: EditorState): CodeEditorCursorInfo {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  return {
    line: line.number,
    col: sel.head - line.from + 1,
    selectionLen: Math.abs(sel.to - sel.from),
    lineCount: state.doc.lines,
  };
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
  ariaLabel?: string;
  onRunSnippetShortcut?: () => void;
  onSaveShortcut?: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
  onCursorChange?: (info: CodeEditorCursorInfo) => void;
}

const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
  {
    value,
    onChange,
    language,
    minHeight = 280,
    fillHeight = false,
    wordWrap = false,
    ariaLabel,
    onRunSnippetShortcut,
    onSaveShortcut,
    onSelectionChange,
    onCursorChange,
  },
  ref,
) {
  const { t, locale } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t("scripts.codeEditor.ariaLabel");
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());
  const phrasesCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunShortcutRef = useRef(onRunSnippetShortcut);
  const onSaveShortcutRef = useRef(onSaveShortcut);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onCursorChangeRef = useRef(onCursorChange);
  const lastValueRef = useRef(value);
  const localeRef = useRef(locale);
  const initialLanguageRef = useRef(language);
  const initialWordWrapRef = useRef(wordWrap);
  const initialLocaleRef = useRef(locale);
  localeRef.current = locale;
  onChangeRef.current = onChange;
  onRunShortcutRef.current = onRunSnippetShortcut;
  onSaveShortcutRef.current = onSaveShortcut;
  onSelectionChangeRef.current = onSelectionChange;
  onCursorChangeRef.current = onCursorChange;

  useImperativeHandle(
    ref,
    () => ({
      getSelectionOrLine: () => {
        const view = viewRef.current;
        if (!view) {
          return { text: "", isSelection: false, lineNumber: 1 };
        }
        const sel = view.state.selection.main;
        if (!sel.empty) {
          return {
            text: view.state.sliceDoc(sel.from, sel.to),
            isSelection: true,
            lineNumber: view.state.doc.lineAt(sel.from).number,
          };
        }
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
        const sel = view.state.selection.main;
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: snippet },
          selection: { anchor: sel.from + snippet.length },
          scrollIntoView: true,
        });
        view.focus();
      },
      openSearch: () => {
        const view = viewRef.current;
        if (!view) return;
        openSearchPanel(view);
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

    const langExt = getLanguageExtension(initialLanguageRef.current);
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
        basicSetup,
        keymap.of([indentWithTab]),
        langCompartmentRef.current.of(langExt),
        themeCompartmentRef.current.of(dark ? oneDark : []),
        wrapCompartmentRef.current.of(initialWordWrapRef.current ? EditorView.lineWrapping : []),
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
            onSelectionChangeRef.current?.(!update.state.selection.main.empty);
            onCursorChangeRef.current?.(getCursorInfo(update.state));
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
    };
  }, [resolvedAriaLabel, fillHeight, minHeight]);

  // 动态切换 TS / JS / JSON 语法高亮
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompartmentRef.current.reconfigure(getLanguageExtension(language)),
    });
  }, [language]);

  // 动态切换自动换行
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // 动态切换查找栏中英文文案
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
