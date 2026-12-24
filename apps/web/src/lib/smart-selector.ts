import type { DeviceInspectPayload, InspectNodeItem } from "./api/types.js";

export type SmartSelectorKind = "resourceId" | "contentDesc" | "text" | "ocr";
export type SmartSelectorStability = "high" | "medium" | "low";

export interface SmartSelectorMatcher {
  text?: string;
  contentDesc?: string;
  resourceId?: string;
  region?: [number, number, number, number];
  readSource?: "full";
}

export interface SelectorCandidate {
  id: string;
  kind: SmartSelectorKind;
  /** 是否附加了归一化区域约束用于消歧。 */
  withRegion: boolean;
  matcher: SmartSelectorMatcher;
  /** 在当前屏幕快照中命中的节点下标列表。 */
  matchIndices: number[];
  /** 是否在当前屏幕唯一命中（matchIndices.length === 1）。 */
  unique: boolean;
  stability: SmartSelectorStability;
  score: number;
  /** 便于在录制步骤/UI 上展示的简短标签。 */
  displayLabel: string;
}

export interface SmartPointPickResult {
  nodeIndex: number;
  node: InspectNodeItem;
  candidate: SelectorCandidate;
  bestText?: string;
  bestSource: "ui" | "ocr";
}

/**
 * 判断文本是否疑似动态易变内容（纯数字、时间、金额、计数、过长正文等）。
 * 这类文本仍可作为候选，但在稳定性评分中应低于 resourceId / contentDesc。
 */
export function isLikelyDynamicText(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (s.length > 24) return true;
  if (/^\d[\d,.:/%+-]*$/.test(s)) return true;
  if (/^[¥$€£]\s*\d/.test(s)) return true;
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return true;
  if (/^\d+\s*\/\s*\d+$/.test(s)) return true;
  return false;
}

/** 为节点计算带轻微外扩的归一化区域 [x1, y1, x2, y2]。 */
export function buildNodeRegion(
  bounds: readonly [number, number, number, number],
  width: number,
  height: number,
  pad = 0.05,
): [number, number, number, number] | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const [l, t, r, b] = bounds;
  return [
    Number(Math.max(0, l / width - pad).toFixed(3)),
    Number(Math.max(0, t / height - pad).toFixed(3)),
    Number(Math.min(1, r / width + pad).toFixed(3)),
    Number(Math.min(1, b / height + pad).toFixed(3)),
  ];
}

/** 在当前屏幕节点快照上模拟 NodeMatcher 匹配，返回所有命中的节点下标。 */
export function evaluateSelectorMatches(
  nodes: readonly InspectNodeItem[],
  width: number,
  height: number,
  matcher: SmartSelectorMatcher,
): number[] {
  const matches: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    if (
      matcher.resourceId !== undefined &&
      (node.resourceId?.trim() ?? "") !== matcher.resourceId
    ) {
      continue;
    }
    if (
      matcher.contentDesc !== undefined &&
      (node.contentDesc?.trim() ?? "") !== matcher.contentDesc
    ) {
      continue;
    }
    if (matcher.text !== undefined && node.text.trim() !== matcher.text) {
      continue;
    }
    if (matcher.region && width > 0 && height > 0) {
      const [rx1, ry1, rx2, ry2] = matcher.region;
      const nx = node.center.x / width;
      const ny = node.center.y / height;
      if (nx < rx1 || nx > rx2 || ny < ry1 || ny > ry2) {
        continue;
      }
    }
    matches.push(i);
  }
  return matches;
}

function shortResourceId(resourceId: string): string {
  const idx = resourceId.lastIndexOf("/");
  return idx >= 0 && idx < resourceId.length - 1 ? resourceId.slice(idx + 1) : resourceId;
}

function stabilityFromScore(score: number, unique: boolean): SmartSelectorStability {
  if (unique && score >= 80) return "high";
  if (unique || score >= 60) return "medium";
  return "low";
}

/**
 * 为指定节点生成按稳定性与唯一性排序的多级候选选择器。
 * 优先级：唯一 resourceId > 唯一 contentDesc > 唯一稳定 text > 区域消歧后的 ID/文本 > OCR 文本。
 */
export function recommendSelectors(
  node: InspectNodeItem,
  allNodes: readonly InspectNodeItem[],
  width: number,
  height: number,
): SelectorCandidate[] {
  const candidates: SelectorCandidate[] = [];
  const region = buildNodeRegion(node.bounds, width, height);
  const resourceId = node.resourceId?.trim() ?? "";
  const contentDesc = node.contentDesc?.trim() ?? "";
  const text = node.text.trim();
  const isOcr = node.source === "ocr";
  const readSource: "full" | undefined = isOcr ? "full" : undefined;

  const pushCandidate = (
    id: string,
    kind: SmartSelectorKind,
    matcher: SmartSelectorMatcher,
    baseScore: number,
    displayLabel: string,
    withRegion: boolean,
  ) => {
    const matchIndices = evaluateSelectorMatches(allNodes, width, height, matcher);
    const unique = matchIndices.length === 1;
    // 若未命中任何节点（例如传入空 allNodes），回退按 1 计避免异常评分
    const effectiveUnique = allNodes.length === 0 ? true : unique;
    const score = baseScore + (effectiveUnique ? 25 : Math.max(0, 10 - matchIndices.length * 3));
    candidates.push({
      id,
      kind,
      withRegion,
      matcher,
      matchIndices,
      unique: effectiveUnique,
      stability: stabilityFromScore(score, effectiveUnique),
      score,
      displayLabel,
    });
  };

  if (resourceId && !isOcr) {
    const baseMatcher: SmartSelectorMatcher = { resourceId };
    const baseMatches = evaluateSelectorMatches(allNodes, width, height, baseMatcher);
    pushCandidate("resourceId", "resourceId", baseMatcher, 75, shortResourceId(resourceId), false);
    if (region && baseMatches.length > 1) {
      pushCandidate(
        "resourceId+region",
        "resourceId",
        { resourceId, region },
        70,
        shortResourceId(resourceId),
        true,
      );
    }
  }

  if (contentDesc && !isOcr) {
    const dynamic = isLikelyDynamicText(contentDesc);
    const baseMatcher: SmartSelectorMatcher = { contentDesc };
    const baseMatches = evaluateSelectorMatches(allNodes, width, height, baseMatcher);
    pushCandidate("contentDesc", "contentDesc", baseMatcher, dynamic ? 52 : 68, contentDesc, false);
    if (region && baseMatches.length > 1) {
      pushCandidate(
        "contentDesc+region",
        "contentDesc",
        { contentDesc, region },
        dynamic ? 48 : 64,
        contentDesc,
        true,
      );
    }
  }

  if (text) {
    const dynamic = isLikelyDynamicText(text);
    const kind: SmartSelectorKind = isOcr ? "ocr" : "text";
    const baseScore = isOcr ? (dynamic ? 38 : 54) : dynamic ? 44 : 66;
    const baseMatcher: SmartSelectorMatcher = readSource ? { text, readSource } : { text };
    const baseMatches = evaluateSelectorMatches(allNodes, width, height, baseMatcher);
    pushCandidate(kind, kind, baseMatcher, baseScore, text, false);
    if (region && baseMatches.length > 1) {
      const regionMatcher: SmartSelectorMatcher = readSource
        ? { text, region, readSource }
        : { text, region };
      pushCandidate(`${kind}+region`, kind, regionMatcher, baseScore - 2, text, true);
    }
  }

  // 若列表为空但有 region，不再强行造假语义选择器（交给调用方回退到坐标）
  candidates.sort((a, b) => {
    if (a.unique !== b.unique) return a.unique ? -1 : 1;
    return b.score - a.score;
  });

  return candidates;
}

/** 将 SmartSelectorMatcher 格式化为 SDK 调用代码片段。 */
export function formatSelectorMatcherObject(matcher: SmartSelectorMatcher): string {
  const fields: string[] = [];
  if (matcher.resourceId) {
    fields.push(`resourceId: ${JSON.stringify(matcher.resourceId)}`);
  }
  if (matcher.contentDesc) {
    fields.push(`contentDesc: ${JSON.stringify(matcher.contentDesc)}`);
  }
  if (matcher.text) {
    fields.push(`text: ${JSON.stringify(matcher.text)}`);
  }
  if (matcher.region) {
    fields.push(`region: [${matcher.region.join(", ")}]`);
  }
  return `{ ${fields.join(", ")} }`;
}

export function formatSelectorSnippet(
  matcher: SmartSelectorMatcher,
  method: "find" | "click" | "waitAndClick",
): string {
  const obj = formatSelectorMatcherObject(matcher);
  const srcOpt = matcher.readSource === "full" ? ', { source: "full" }' : "";
  return `await ctx.screen.${method}(${obj}${srcOpt});`;
}

/**
 * 在录制手操点击时，根据归一化坐标 (tapNx, tapNy) 从页面检查快照中挑选最合适的元素与最佳选择器。
 * 相比旧版只看 text，本实现支持无文本图标按钮（resourceId / contentDesc）、重复文本区域消歧及 OCR 兜底。
 */
export function pickBestNodeAtPoint(
  res: DeviceInspectPayload,
  tapNx: number,
  tapNy: number,
): SmartPointPickResult | null {
  const px = tapNx * res.width;
  const py = tapNy * res.height;
  const pad = 16;

  let best: {
    nodeIndex: number;
    node: InspectNodeItem;
    candidate: SelectorCandidate;
    area: number;
    rankScore: number;
  } | null = null;

  for (let i = 0; i < res.nodes.length; i++) {
    const node = res.nodes[i];
    if (!node) continue;
    const [l, top, r, b] = node.bounds;
    if (px < l - pad || px > r + pad || py < top - pad || py > b + pad) {
      continue;
    }
    const candidates = recommendSelectors(node, res.nodes, res.width, res.height);
    const topCandidate = candidates[0];
    if (!topCandidate) continue;

    // 过滤过长纯文本且无 resourceId/contentDesc 的大段正文
    if (
      (topCandidate.kind === "text" || topCandidate.kind === "ocr") &&
      topCandidate.displayLabel.length > 32
    ) {
      continue;
    }

    const area = Math.max(1, (r - l) * (b - top));
    const screenArea = Math.max(1, res.width * res.height);
    const areaRatio = area / screenArea;
    // 优先面积更紧凑、且选择器更稳健唯一的命中节点
    const rankScore = topCandidate.score + (topCandidate.unique ? 20 : 0) - areaRatio * 60;

    if (
      !best ||
      rankScore > best.rankScore ||
      (Math.abs(rankScore - best.rankScore) < 1 && area < best.area)
    ) {
      best = {
        nodeIndex: i,
        node,
        candidate: topCandidate,
        area,
        rankScore,
      };
    }
  }

  if (!best) return null;
  const fallbackText = (best.node.text || best.node.contentDesc || "").trim() || undefined;
  return {
    nodeIndex: best.nodeIndex,
    node: best.node,
    candidate: best.candidate,
    bestText: fallbackText ?? best.candidate.displayLabel,
    bestSource: best.node.source,
  };
}

/** 为元素透视拾取或节点检查生成带区域约束的 `ctx.screen.find/click` 代码片段。 */
export function buildMatcherSnippet(
  node: InspectNodeItem,
  width: number,
  height: number,
  method: "find" | "click",
): string {
  const fields: string[] = [];
  if (node.text.trim()) {
    fields.push(`text: ${JSON.stringify(node.text.trim())}`);
  } else if (node.contentDesc?.trim()) {
    fields.push(`contentDesc: ${JSON.stringify(node.contentDesc.trim())}`);
  } else if (node.resourceId?.trim()) {
    fields.push(`resourceId: ${JSON.stringify(node.resourceId.trim())}`);
  }
  const [l, t, r, b] = node.bounds;
  if (width > 0 && height > 0) {
    const pad = 0.05;
    const region = [
      Number(Math.max(0, l / width - pad).toFixed(3)),
      Number(Math.max(0, t / height - pad).toFixed(3)),
      Number(Math.min(1, r / width + pad).toFixed(3)),
      Number(Math.min(1, b / height + pad).toFixed(3)),
    ];
    fields.push(`region: [${region.join(", ")}]`);
  }
  const srcOpt = node.source === "ocr" ? ', { source: "full" }' : "";
  return `await ctx.screen.${method}({ ${fields.join(", ")} }${srcOpt});`;
}
