import type { Bounds } from "@pilot/contracts";
import { parseXmlTree, type XmlElementNode } from "./xml-nodes.js";

const BOUNDS_RE = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/;

export interface XPathMatch {
  text: string;
  contentDesc: string;
  resourceId: string;
  className: string;
  packageName: string;
  bounds: Bounds;
  center: readonly [number, number];
  attributes: Record<string, string>;
}

export function parseBoundsString(raw: string | null | undefined): Bounds | undefined {
  if (!raw) {
    return undefined;
  }
  const match = BOUNDS_RE.exec(raw);
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
}

interface PathStep {
  axis: "child" | "descendant";
  tagName: string;
  predicates: string[];
}

type Token =
  | { type: "ident"; value: string }
  | { type: "attr"; value: string }
  | { type: "string"; value: string }
  | { type: "number"; value: number }
  | { type: "op"; value: "=" | "!=" }
  | { type: "punct"; value: "(" | ")" | "," };

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === delimiter && bracketDepth === 0 && parenDepth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function parseSteps(expr: string): PathStep[] {
  const trimmed = expr.trim();
  if (!trimmed) {
    return [];
  }

  const steps: PathStep[] = [];
  let i = 0;
  const len = trimmed.length;

  while (i < len) {
    let axis: "child" | "descendant" = "child";
    if (trimmed.startsWith("//", i)) {
      axis = "descendant";
      i += 2;
    } else if (trimmed[i] === "/") {
      axis = "child";
      i += 1;
    }
    if (i >= len) {
      break;
    }

    const tagStart = i;
    while (i < len && trimmed[i] !== "/" && trimmed[i] !== "[") {
      i += 1;
    }
    const tagName = trimmed.slice(tagStart, i).trim();
    if (!tagName) {
      return [];
    }

    const predicates: string[] = [];
    while (i < len && trimmed[i] === "[") {
      i += 1;
      const predStart = i;
      let depth = 1;
      let quote: string | null = null;
      while (i < len && depth > 0) {
        const ch = trimmed[i];
        if (quote) {
          if (ch === quote) {
            quote = null;
          }
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "[") {
          depth += 1;
        } else if (ch === "]") {
          depth -= 1;
          if (depth === 0) {
            break;
          }
        }
        i += 1;
      }
      predicates.push(trimmed.slice(predStart, i).trim());
      if (trimmed[i] === "]") {
        i += 1;
      }
    }

    steps.push({ axis, tagName, predicates });
  }

  return steps;
}

function tokenizePredicate(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i] ?? "";
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      const start = i;
      while (i < len && input[i] !== quote) {
        i += 1;
      }
      tokens.push({ type: "string", value: input.slice(start, i) });
      if (input[i] === quote) {
        i += 1;
      }
      continue;
    }
    if (ch === "!" && input[i + 1] === "=") {
      tokens.push({ type: "op", value: "!=" });
      i += 2;
      continue;
    }
    if (ch === "=") {
      tokens.push({ type: "op", value: "=" });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === ",") {
      tokens.push({ type: "punct", value: ch });
      i += 1;
      continue;
    }
    if (ch === "@") {
      i += 1;
      const start = i;
      while (i < len && /[A-Za-z0-9_.:-]/.test(input[i] ?? "")) {
        i += 1;
      }
      tokens.push({ type: "attr", value: input.slice(start, i) });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9]/.test(input[i] ?? "")) {
        i += 1;
      }
      tokens.push({ type: "number", value: Number(input.slice(start, i)) });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(input[i] ?? "")) {
        i += 1;
      }
      tokens.push({ type: "ident", value: input.slice(start, i) });
      continue;
    }
    // 跳过未识别字符防止死循环
    i += 1;
  }
  return tokens;
}

function evaluatePredicate(
  predicate: string,
  node: XmlElementNode,
  position: number,
  size: number,
): boolean {
  const tokens = tokenizePredicate(predicate);
  if (tokens.length === 0) {
    return true;
  }
  // 单独的位置谓词 [1] / [last()]
  if (tokens.length === 1 && tokens[0]?.type === "number") {
    return position === tokens[0].value;
  }

  let cursor = 0;
  const peek = () => tokens[cursor];
  const consume = () => tokens[cursor++];

  const evalValue = (): string => {
    const tok = peek();
    if (!tok) {
      return "";
    }
    if (tok.type === "string") {
      consume();
      return tok.value;
    }
    if (tok.type === "attr") {
      consume();
      return node.attributes[tok.value] ?? "";
    }
    if (tok.type === "number") {
      consume();
      return String(tok.value);
    }
    if (tok.type === "ident") {
      consume();
      if (peek()?.type === "punct" && peek()?.value === "(") {
        consume(); // '('
        if (peek()?.type === "punct" && peek()?.value === ")") {
          consume();
        }
        if (tok.value === "position") {
          return String(position);
        }
        if (tok.value === "last") {
          return String(size);
        }
      }
      return "";
    }
    return "";
  };

  const evalPrimary = (): boolean => {
    const tok = peek();
    if (!tok) {
      return false;
    }
    if (tok.type === "punct" && tok.value === "(") {
      consume();
      const val = evalOr();
      if (peek()?.type === "punct" && peek()?.value === ")") {
        consume();
      }
      return val;
    }
    if (tok.type === "ident" && tok.value === "not") {
      consume();
      if (peek()?.type === "punct" && peek()?.value === "(") {
        consume();
        const inner = evalOr();
        if (peek()?.type === "punct" && peek()?.value === ")") {
          consume();
        }
        return !inner;
      }
      return false;
    }
    if (
      tok.type === "ident" &&
      (tok.value === "contains" || tok.value === "starts-with" || tok.value === "ends-with")
    ) {
      const fn = tok.value;
      consume();
      if (peek()?.type === "punct" && peek()?.value === "(") {
        consume();
      }
      const haystack = evalValue();
      if (peek()?.type === "punct" && peek()?.value === ",") {
        consume();
      }
      const needle = evalValue();
      if (peek()?.type === "punct" && peek()?.value === ")") {
        consume();
      }
      if (fn === "contains") {
        return haystack.includes(needle);
      }
      if (fn === "starts-with") {
        return haystack.startsWith(needle);
      }
      return haystack.endsWith(needle);
    }
    if (tok.type === "ident" && tok.value === "last") {
      consume();
      if (peek()?.type === "punct" && peek()?.value === "(") {
        consume();
        if (peek()?.type === "punct" && peek()?.value === ")") {
          consume();
        }
      }
      if (peek()?.type === "op") {
        const op = consume() as { type: "op"; value: "=" | "!=" };
        const rhs = evalValue();
        return op.value === "=" ? String(size) === rhs : String(size) !== rhs;
      }
      return position === size;
    }
    if (tok.type === "attr") {
      const attrName = tok.value;
      consume();
      const opTok = peek();
      if (opTok?.type === "op") {
        consume();
        const rhs = evalValue();
        const lhs = node.attributes[attrName] ?? "";
        return opTok.value === "=" ? lhs === rhs : lhs !== rhs;
      }
      return Object.hasOwn(node.attributes, attrName) && node.attributes[attrName] !== "";
    }
    // 通用值比较（如 position()=1 或 "a"=@text）
    const lhs = evalValue();
    const opTok = peek();
    if (opTok?.type === "op") {
      consume();
      const rhs = evalValue();
      return opTok.value === "=" ? lhs === rhs : lhs !== rhs;
    }
    return Boolean(lhs);
  };

  const evalAnd = (): boolean => {
    let left = evalPrimary();
    while (peek()?.type === "ident" && peek()?.value === "and") {
      consume();
      const right = evalPrimary();
      left = left && right;
    }
    return left;
  };

  const evalOr = (): boolean => {
    let left = evalAnd();
    while (peek()?.type === "ident" && peek()?.value === "or") {
      consume();
      const right = evalAnd();
      left = left || right;
    }
    return left;
  };

  return evalOr();
}

function collectDescendants(
  nodes: readonly XmlElementNode[],
  includeSelf: boolean,
): XmlElementNode[] {
  const result: XmlElementNode[] = [];
  const visit = (list: readonly XmlElementNode[]) => {
    for (const n of list) {
      result.push(n);
      if (n.children.length > 0) {
        visit(n.children);
      }
    }
  };
  if (includeSelf) {
    visit(nodes);
  } else {
    for (const n of nodes) {
      visit(n.children);
    }
  }
  return result;
}

function evaluateSinglePath(
  roots: readonly XmlElementNode[],
  expression: string,
): XmlElementNode[] {
  const steps = parseSteps(expression);
  if (steps.length === 0) {
    return [];
  }

  let current: XmlElementNode[] = [];
  let isRootContext = true;

  for (const step of steps) {
    const candidates: XmlElementNode[] = [];
    const seen = new Set<XmlElementNode>();
    const add = (node: XmlElementNode) => {
      if ((step.tagName === "*" || node.tagName === step.tagName) && !seen.has(node)) {
        seen.add(node);
        candidates.push(node);
      }
    };

    if (isRootContext) {
      isRootContext = false;
      const pool = step.axis === "descendant" ? collectDescendants(roots, true) : roots;
      for (const node of pool) {
        add(node);
      }
    } else if (step.axis === "descendant") {
      for (const node of collectDescendants(current, false)) {
        add(node);
      }
    } else {
      for (const parent of current) {
        for (const child of parent.children) {
          add(child);
        }
      }
    }

    let filtered = candidates;
    for (const pred of step.predicates) {
      const size = filtered.length;
      filtered = filtered.filter((node, idx) => evaluatePredicate(pred, node, idx + 1, size));
    }
    current = filtered;
    if (current.length === 0) {
      break;
    }
  }

  return current;
}

/**
 * 零依赖轻量 XPath 查询（覆盖 Android uiautomator2 常用子集）：
 * 支持 `/path`、`//node`、`*`、`|` 并集、`@attr="v"` / `@attr!='v'`、
 * `and` / `or` / `not(...)` / `(...)`、`contains()` / `starts-with()` / `ends-with()` 以及位置谓词 `[1]` / `[last()]`。
 */
export function queryXPath(xml: string, expression: string): XPathMatch[] {
  if (!xml.trim() || !expression.trim()) {
    return [];
  }

  const roots = parseXmlTree(xml);
  if (roots.length === 0) {
    return [];
  }

  const branches = splitTopLevel(expression, "|");
  const matchedNodes: XmlElementNode[] = [];
  const seen = new Set<XmlElementNode>();

  for (const branch of branches) {
    for (const node of evaluateSinglePath(roots, branch)) {
      if (!seen.has(node)) {
        seen.add(node);
        matchedNodes.push(node);
      }
    }
  }

  return matchedNodes.map((node) => {
    const attributes = { ...node.attributes };
    const bounds = parseBoundsString(attributes.bounds) ?? [0, 0, 0, 0];
    const center: readonly [number, number] = [
      Math.trunc((bounds[0] + bounds[2]) / 2),
      Math.trunc((bounds[1] + bounds[3]) / 2),
    ];
    return {
      text: attributes.text ?? "",
      contentDesc: attributes["content-desc"] ?? "",
      resourceId: attributes["resource-id"] ?? "",
      className: attributes.class ?? "",
      packageName: attributes.package ?? "",
      bounds,
      center,
      attributes,
    };
  });
}
