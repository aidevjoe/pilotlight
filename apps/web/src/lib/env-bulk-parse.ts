const VALID_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

export interface ParsedBulkEnvItem {
  lineNumber: number;
  name: string;
  value: string;
  remark: string;
}

export interface BulkEnvParseError {
  lineNumber: number;
  raw: string;
  reason: "invalid_format" | "invalid_name" | "empty_value";
}

export interface BulkEnvParseResult {
  items: ParsedBulkEnvItem[];
  errors: BulkEnvParseError[];
}

function unquoteValue(raw: string): { value: string; inlineRemark: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: "", inlineRemark: "" };
  }
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    let escaped = false;
    let endIdx = -1;
    for (let i = 1; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) {
        endIdx = i;
        break;
      }
    }
    if (endIdx > 0) {
      let inner = trimmed.slice(1, endIdx);
      if (quote === '"') {
        inner = inner
          .replace(/\\n/g, "\n")
          .replace(/\\r/g, "\r")
          .replace(/\\t/g, "\t")
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, "\\");
      }
      const rest = trimmed.slice(endIdx + 1).trim();
      const inlineRemark = rest.startsWith("#") ? rest.slice(1).trim() : "";
      return { value: inner, inlineRemark };
    }
  }

  // 未加引号时支持行尾 ` # 备注`（前面有空白符才视为注释，避免误伤 Cookie/URL 中的 `#`）
  const commentMatch = /\s+#(.*)$/.exec(trimmed);
  if (commentMatch && commentMatch.index !== undefined) {
    return {
      value: trimmed.slice(0, commentMatch.index).trim(),
      inlineRemark: (commentMatch[1] ?? "").trim(),
    };
  }
  return { value: trimmed, inlineRemark: "" };
}

/**
 * 解析批量粘贴的环境变量文本：
 * - 支持 `export KEY="VALUE"`、`export KEY='VALUE'`、`KEY=VALUE`
 * - 支持紧邻上一行的 `# 备注` 或行尾 ` # 备注` 自动提取为备注
 * - 若指定 `defaultName`，未包含合法 `KEY=` 前缀的非空行将按 `defaultName` 归入同名多行（适合直接粘贴多条 Cookie）
 */
export function parseBulkEnvText(text: string, defaultName = ""): BulkEnvParseResult {
  const items: ParsedBulkEnvItem[] = [];
  const errors: BulkEnvParseError[] = [];
  const cleanDefaultName = defaultName.trim();
  const hasValidDefaultName =
    cleanDefaultName.length > 0 && VALID_ENV_NAME_RE.test(cleanDefaultName);

  const lines = text.split(/\r?\n/);
  let pendingRemark = "";

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      pendingRemark = "";
      continue;
    }

    if (trimmed.startsWith("#")) {
      pendingRemark = trimmed.replace(/^#+\s*/, "").trim();
      continue;
    }

    const withoutExport = trimmed.replace(/^export\s+/i, "");
    const eqIdx = withoutExport.indexOf("=");
    const candidateName = eqIdx > 0 ? withoutExport.slice(0, eqIdx).trim() : "";

    if (eqIdx > 0 && VALID_ENV_NAME_RE.test(candidateName)) {
      const { value, inlineRemark } = unquoteValue(withoutExport.slice(eqIdx + 1));
      items.push({
        lineNumber,
        name: candidateName,
        value,
        remark: inlineRemark || pendingRemark,
      });
      pendingRemark = "";
      continue;
    }

    if (hasValidDefaultName) {
      const { value, inlineRemark } = unquoteValue(trimmed);
      if (!value) {
        errors.push({ lineNumber, raw: trimmed, reason: "empty_value" });
      } else {
        items.push({
          lineNumber,
          name: cleanDefaultName,
          value,
          remark: inlineRemark || pendingRemark,
        });
      }
      pendingRemark = "";
      continue;
    }

    errors.push({
      lineNumber,
      raw: trimmed,
      reason: eqIdx > 0 ? "invalid_name" : "invalid_format",
    });
    pendingRemark = "";
  }

  return { items, errors };
}
