import type { Bounds, Observation, TextNode } from "@pilot/contracts";

export function nodeCenter(bounds: Bounds): readonly [number, number] {
  const [left, top, right, bottom] = bounds;
  return [Math.trunc((left + right) / 2), Math.trunc((top + bottom) / 2)];
}

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, "").toLowerCase();
}

export function findNode(
  observation: Pick<Observation, "nodes">,
  text: string,
  options?: { exact?: boolean },
): TextNode | undefined {
  const needle = normalizeText(text);
  const exact = options?.exact ?? false;
  for (const node of observation.nodes) {
    const value = normalizeText(node.text);
    const matched = exact ? value === needle : value.includes(needle);
    if (matched) {
      return node;
    }
  }
  return undefined;
}

export function findAllNodes(observation: Pick<Observation, "nodes">, text: string): TextNode[] {
  const needle = normalizeText(text);
  return observation.nodes.filter((node) => normalizeText(node.text).includes(needle));
}

export function nearestTitle(nodes: Iterable<TextNode>, action: TextNode, maxGap = 320): string {
  const [ax, ay] = nodeCenter(action.bounds);
  let bestScore = Number.POSITIVE_INFINITY;
  let bestText: string | undefined;

  for (const node of nodes) {
    if (node === action || !node.text.trim()) {
      continue;
    }
    const [nx, ny] = nodeCenter(node.bounds);
    if (ny >= ay || ay - ny > maxGap) {
      continue;
    }
    if (Math.abs(nx - ax) > 900) {
      continue;
    }
    const score = ay - ny + Math.abs(nx - ax) / 20;
    if (score < bestScore) {
      bestScore = score;
      bestText = node.text.trim();
    }
  }

  return bestText ?? action.text.trim();
}
