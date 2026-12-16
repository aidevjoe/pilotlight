import type { NodeMatcher, ScreenNode, ScreenReadOptions } from "@pilot/script-sdk";

// 注意：worker 运行在 --permission 最小只读白名单内，不能在运行期 import @pilot/script-sdk，
// 因此此处保留零外部依赖的本地匹配实现（需与 @pilot/script-sdk/src/index.ts 保持语义一致）。
export function matchPattern(value: string | undefined, pattern: string | RegExp): boolean {
  if (value === undefined) return false;
  if (typeof pattern === "string") return value === pattern;
  pattern.lastIndex = 0;
  return pattern.test(value);
}

export function matchesNodeLocal(
  node: ScreenNode,
  matcher: NodeMatcher,
  screenSize?: { width: number; height: number },
): boolean {
  if (matcher.text !== undefined && !matchPattern(node.text, matcher.text)) return false;
  if (
    matcher.textContains !== undefined &&
    !String(node.text ?? "").includes(matcher.textContains)
  ) {
    return false;
  }
  if (matcher.resourceId !== undefined && node.resourceId !== matcher.resourceId) return false;
  if (matcher.className !== undefined && node.className !== matcher.className) return false;
  if (matcher.contentDesc !== undefined && !matchPattern(node.contentDesc, matcher.contentDesc)) {
    return false;
  }
  if (matcher.source !== undefined && node.source !== matcher.source) return false;
  if (matcher.clickable !== undefined && node.clickable !== matcher.clickable) return false;
  if (matcher.region !== undefined && screenSize && screenSize.width > 0 && screenSize.height > 0) {
    const rx = node.center.x / screenSize.width;
    const ry = node.center.y / screenSize.height;
    if (
      rx < matcher.region[0] ||
      rx > matcher.region[2] ||
      ry < matcher.region[1] ||
      ry > matcher.region[3]
    ) {
      return false;
    }
  }
  return true;
}

export function buildReadOpts(options?: ScreenReadOptions): ScreenReadOptions | undefined {
  if (!options) return undefined;
  const out: ScreenReadOptions = {};
  if (options.source !== undefined) out.source = options.source;
  if (options.minScore !== undefined) out.minScore = options.minScore;
  if (options.region !== undefined) out.region = options.region;
  return Object.keys(out).length > 0 ? out : undefined;
}
