import { indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { Compartment, EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { useI18n } from "../../lib/i18n/index.js";

export type CodeEditorLanguage = "ts" | "js" | "json";

export interface CodeEditorHandle {
  getSelectionOrLine: () => { text: string; isSelection: boolean; lineNumber: number };
  insertAtCursor: (snippet: string) => void;
  focus: () => void;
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

function buildBaseTheme(minHeight: number, fillHeight: boolean) {
  return EditorView.theme({
    "&": {
      fontSize: "13px",
      borderRadius: "8px",
      border: "1px solid var(--border-subtle)",
      overflow: "hidden",
      backgroundColor: "var(--bg-elevated)",
      ...(fillHeight ? { height: "100%", display: "flex", flexDirection: "column" } : {}),
    },
    "&.cm-focused": {
      outline: "2px solid var(--accent-primary)",
      outlineOffset: "-1px",
    },
    ".cm-scroller": {
      minHeight: fillHeight ? "0" : `${minHeight}px`,
      maxHeight: fillHeight ? "none" : "460px",
      ...(fillHeight ? { flex: "1 1 auto", overflow: "auto" } : {}),
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      lineHeight: "1.55",
    },
    ".cm-gutters": {
      borderRight: "1px solid var(--border-subtle)",
    },
  });
}

export interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  language: CodeEditorLanguage;
  minHeight?: number;
  fillHeight?: boolean;
  ariaLabel?: string;
  onRunSnippetShortcut?: () => void;
  onSelectionChange?: (hasSelection: boolean) => void;
}

const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
  {
    value,
    onChange,
    language,
    minHeight = 280,
    fillHeight = false,
    ariaLabel,
    onRunSnippetShortcut,
    onSelectionChange,
  },
  ref,
) {
  const { t } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t("scripts.codeEditor.ariaLabel");
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunShortcutRef = useRef(onRunSnippetShortcut);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const lastValueRef = useRef(value);
  const initialLanguageRef = useRef(language);
  onChangeRef.current = onChange;
  onRunShortcutRef.current = onRunSnippetShortcut;
  onSelectionChangeRef.current = onSelectionChange;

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
        basicSetup,
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              if (!onRunShortcutRef.current) return false;
              onRunShortcutRef.current();
              return true;
            },
          },
          indentWithTab,
        ]),
        langCompartmentRef.current.of(langExt),
        themeCompartmentRef.current.of(dark ? oneDark : []),
        buildBaseTheme(minHeight, fillHeight),
        EditorView.contentAttributes.of({ "aria-label": resolvedAriaLabel }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextDoc = update.state.doc.toString();
            lastValueRef.current = nextDoc;
            onChangeRef.current(nextDoc);
          }
          if (update.selectionSet) {
            onSelectionChangeRef.current?.(!update.state.selection.main.empty);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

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
