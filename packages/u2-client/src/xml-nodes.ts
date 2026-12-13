export interface XmlElementNode {
  tagName: string;
  attributes: Record<string, string>;
  children: XmlElementNode[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g;
const FORBIDDEN_ATTR_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export function decodeXmlEntities(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw.replace(ENTITY_RE, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    ch === "_" ||
    ch === "-" ||
    ch === ":" ||
    ch === "."
  );
}

/**
 * 面向 Android uiautomator XML 的零依赖轻量解析器：
 * - 容忍设备端偶发的非标准/截断 XML，不抛出异常
 * - 正确处理属性引号内的 `>`、注释、XML 声明、CDATA 以及标准实体反转义
 */
export function parseXmlTree(xml: string): XmlElementNode[] {
  if (!xml.trim()) {
    return [];
  }

  const roots: XmlElementNode[] = [];
  const stack: XmlElementNode[] = [];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      break;
    }
    i = lt + 1;
    if (i >= len) {
      break;
    }

    const next = xml[i];
    // 注释 <!-- ... --> / CDATA <![CDATA[...]]> / DOCTYPE <!...>
    if (next === "!") {
      if (xml.startsWith("!--", i)) {
        const end = xml.indexOf("-->", i + 3);
        i = end === -1 ? len : end + 3;
        continue;
      }
      if (xml.startsWith("![CDATA[", i)) {
        const end = xml.indexOf("]]>", i + 8);
        i = end === -1 ? len : end + 3;
        continue;
      }
      const end = xml.indexOf(">", i + 1);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // 处理指令 <?xml ... ?>
    if (next === "?") {
      const end = xml.indexOf("?>", i + 1);
      i = end === -1 ? len : end + 2;
      continue;
    }

    // 闭合标签 </tag>
    if (next === "/") {
      i += 1;
      const start = i;
      while (i < len && isNameChar(xml[i] ?? "")) {
        i += 1;
      }
      const closeTag = xml.slice(start, i);
      const gt = xml.indexOf(">", i);
      i = gt === -1 ? len : gt + 1;
      if (closeTag) {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k]?.tagName === closeTag) {
            stack.length = k;
            break;
          }
        }
      }
      continue;
    }

    // 开始标签 <tag attr="val" ...> 或自闭合 <tag ... />
    const tagStart = i;
    while (i < len && isNameChar(xml[i] ?? "")) {
      i += 1;
    }
    const tagName = xml.slice(tagStart, i);
    if (!tagName) {
      continue;
    }

    const attributes: Record<string, string> = {};
    let selfClosing = false;

    while (i < len) {
      while (i < len && isWhitespace(xml[i] ?? "")) {
        i += 1;
      }
      if (i >= len) {
        break;
      }
      const ch = xml[i];
      if (ch === ">") {
        i += 1;
        break;
      }
      if (ch === "/" && xml[i + 1] === ">") {
        selfClosing = true;
        i += 2;
        break;
      }

      const attrStart = i;
      while (i < len && isNameChar(xml[i] ?? "")) {
        i += 1;
      }
      const attrName = xml.slice(attrStart, i);
      if (!attrName) {
        i += 1;
        continue;
      }

      const safeAttr = !FORBIDDEN_ATTR_NAMES.has(attrName);
      while (i < len && isWhitespace(xml[i] ?? "")) {
        i += 1;
      }
      if (xml[i] !== "=") {
        if (safeAttr) attributes[attrName] = "";
        continue;
      }
      i += 1;
      while (i < len && isWhitespace(xml[i] ?? "")) {
        i += 1;
      }

      const quote = xml[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const valStart = i;
        const valEnd = xml.indexOf(quote, i);
        if (valEnd === -1) {
          if (safeAttr) attributes[attrName] = decodeXmlEntities(xml.slice(valStart));
          i = len;
          break;
        }
        if (safeAttr) attributes[attrName] = decodeXmlEntities(xml.slice(valStart, valEnd));
        i = valEnd + 1;
      } else {
        const valStart = i;
        while (i < len && !isWhitespace(xml[i] ?? "") && xml[i] !== ">" && xml[i] !== "/") {
          i += 1;
        }
        if (safeAttr) attributes[attrName] = decodeXmlEntities(xml.slice(valStart, i));
      }
    }

    const element: XmlElementNode = { tagName, attributes, children: [] };
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(element);
    } else {
      roots.push(element);
    }
    if (!selfClosing) {
      stack.push(element);
    }
  }

  return roots;
}

/** 按文档顺序收集指定标签名（省略则收集全部）的所有 XML 元素。 */
export function parseXmlElements(xml: string, tagName?: string): XmlElementNode[] {
  const roots = parseXmlTree(xml);
  const out: XmlElementNode[] = [];
  const visit = (nodes: readonly XmlElementNode[]) => {
    for (const node of nodes) {
      if (!tagName || node.tagName === tagName) {
        out.push(node);
      }
      if (node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(roots);
  return out;
}
