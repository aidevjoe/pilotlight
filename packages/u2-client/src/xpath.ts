import type { Bounds } from "@pilot/contracts";
import { DOMParser } from "@xmldom/xmldom";
import xpath from "xpath";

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

export function queryXPath(xml: string, expression: string): XPathMatch[] {
  if (!xml.trim()) {
    return [];
  }
  const doc = new DOMParser({
    onError: () => {
      // 容忍设备端 XML 中偶发的非致命警告
    },
  }).parseFromString(xml, "text/xml");

  const rawResult = xpath.select(expression, doc as unknown as Node);
  if (!Array.isArray(rawResult)) {
    return [];
  }

  const matches: XPathMatch[] = [];
  for (const node of rawResult) {
    if (!xpath.isElement(node)) {
      continue;
    }
    const attributes: Record<string, string> = {};
    for (let i = 0; i < node.attributes.length; i++) {
      const attr = node.attributes.item(i);
      if (attr) {
        attributes[attr.name] = attr.value;
      }
    }
    const bounds = parseBoundsString(attributes.bounds) ?? [0, 0, 0, 0];
    const center: readonly [number, number] = [
      Math.trunc((bounds[0] + bounds[2]) / 2),
      Math.trunc((bounds[1] + bounds[3]) / 2),
    ];
    matches.push({
      text: attributes.text ?? "",
      contentDesc: attributes["content-desc"] ?? "",
      resourceId: attributes["resource-id"] ?? "",
      className: attributes.class ?? "",
      packageName: attributes.package ?? "",
      bounds,
      center,
      attributes,
    });
  }
  return matches;
}
