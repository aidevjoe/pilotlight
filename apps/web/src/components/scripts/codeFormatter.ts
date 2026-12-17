import type { CodeEditorLanguage } from "./CodeEditor.js";

/**
 * 按需格式化脚本源码：
 * - JSON 使用原生 JSON.parse + JSON.stringify
 * - TS / JS 动态按需加载 prettier/standalone 与插件，避免增大首屏体积
 */
export async function formatCodeSource(
  source: string,
  language: CodeEditorLanguage,
): Promise<string> {
  if (!source.trim()) {
    return source;
  }
  if (language === "json") {
    return `${JSON.stringify(JSON.parse(source), null, 2)}\n`;
  }
  const [prettier, estreePlugin, tsPlugin] = await Promise.all([
    import("prettier/standalone"),
    import("prettier/plugins/estree"),
    import("prettier/plugins/typescript"),
  ]);
  const format = prettier.format ?? prettier.default?.format;
  return await format(source, {
    parser: "typescript",
    plugins: [tsPlugin.default ?? tsPlugin, estreePlugin.default ?? estreePlugin],
    printWidth: 100,
    tabWidth: 2,
    semi: true,
    singleQuote: false,
    trailingComma: "all",
  });
}
