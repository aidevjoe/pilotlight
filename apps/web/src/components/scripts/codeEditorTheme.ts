import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

/**
 * Pilotlight Obsidian & Amber — Dark syntax palette
 * Tuned for --bg-surface (#13111c) and --accent-primary (#f59e0b).
 */
const darkHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword], color: "#f59e0b" },
  { tag: [t.operatorKeyword, t.definitionKeyword], color: "#fbbf24" },
  { tag: [t.operator, t.punctuation, t.separator, t.derefOperator], color: "#9892ac" },
  { tag: [t.bracket, t.brace, t.paren, t.squareBracket], color: "#b9b3c8" },
  { tag: [t.string, t.special(t.string), t.inserted], color: "#6ee7b7" },
  { tag: [t.regexp, t.escape], color: "#fda4af" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: "#f6ad7b" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName],
    color: "#7dd3fc",
  },
  { tag: [t.className, t.typeName, t.namespace, t.macroName], color: "#c4b5fd" },
  { tag: [t.propertyName, t.attributeName], color: "#e5d9ff" },
  { tag: [t.definition(t.variableName), t.self], color: "#fde68a" },
  { tag: [t.variableName], color: "#f7f4ee" },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "#8d86a6",
    fontStyle: "italic",
  },
  { tag: [t.meta, t.annotation], color: "#a78bfa" },
  { tag: [t.deleted, t.invalid], color: "#f87171" },
  { tag: t.heading, fontWeight: "700", color: "#fbbf24" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.link, color: "#7dd3fc", textDecoration: "underline" },
]);

const darkChromeTheme = EditorView.theme(
  {
    "&": {
      color: "var(--text-primary)",
      backgroundColor: "var(--bg-surface)",
    },
    ".cm-matchingBracket, .cm-nonmatchingBracket": {
      backgroundColor: "rgba(245, 158, 11, 0.22)",
      outline: "1px solid rgba(245, 158, 11, 0.45)",
      borderRadius: "2px",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(125, 211, 252, 0.16)",
      borderRadius: "2px",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(245, 158, 11, 0.26)",
      outline: "1px solid rgba(245, 158, 11, 0.5)",
      borderRadius: "2px",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(245, 158, 11, 0.48)",
    },
  },
  { dark: true },
);

/**
 * Pilotlight Warm Paper & Amber — Light syntax palette
 * Tuned for --bg-surface (#ffffff) and --accent-primary (#b45309).
 */
const lightHighlightStyle = HighlightStyle.define([
  {
    tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword],
    color: "#b45309",
    fontWeight: "500",
  },
  { tag: [t.operatorKeyword, t.definitionKeyword], color: "#92400e", fontWeight: "500" },
  { tag: [t.operator, t.punctuation, t.separator, t.derefOperator], color: "#645e56" },
  { tag: [t.bracket, t.brace, t.paren, t.squareBracket], color: "#534e46" },
  { tag: [t.string, t.special(t.string), t.inserted], color: "#0f766e" },
  { tag: [t.regexp, t.escape], color: "#be123c" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: "#c2410c" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName],
    color: "#1d4ed8",
  },
  { tag: [t.className, t.typeName, t.namespace, t.macroName], color: "#6d28d9" },
  { tag: [t.propertyName, t.attributeName], color: "#4c1d95" },
  { tag: [t.definition(t.variableName), t.self], color: "#9a3412" },
  { tag: [t.variableName], color: "#181613" },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "#6f6960",
    fontStyle: "italic",
  },
  { tag: [t.meta, t.annotation], color: "#7c3aed" },
  { tag: [t.deleted, t.invalid], color: "#b91c1c" },
  { tag: t.heading, fontWeight: "700", color: "#b45309" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.link, color: "#1d4ed8", textDecoration: "underline" },
]);

const lightChromeTheme = EditorView.theme(
  {
    "&": {
      color: "var(--text-primary)",
      backgroundColor: "var(--bg-surface)",
    },
    ".cm-matchingBracket, .cm-nonmatchingBracket": {
      backgroundColor: "rgba(180, 83, 9, 0.14)",
      outline: "1px solid rgba(180, 83, 9, 0.36)",
      borderRadius: "2px",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(37, 99, 235, 0.12)",
      borderRadius: "2px",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(217, 119, 6, 0.22)",
      outline: "1px solid rgba(180, 83, 9, 0.42)",
      borderRadius: "2px",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(217, 119, 6, 0.4)",
    },
  },
  { dark: false },
);

export function getPilotlightEditorTheme(dark: boolean): Extension {
  return dark
    ? [darkChromeTheme, syntaxHighlighting(darkHighlightStyle)]
    : [lightChromeTheme, syntaxHighlighting(lightHighlightStyle)];
}
