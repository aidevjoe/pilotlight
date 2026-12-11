import type {
  DeviceScriptDefinition,
  HeadlessScriptDefinition,
  NodeMatcher,
  NormalizedRegion,
  ScreenNode,
  ScriptDefinition,
  ScriptManifest,
} from "./types.js";

export * from "./types.js";
export { SDK_DTS, getSdkDts } from "./dts.js";

function assertDefinition<T extends { run: unknown }>(fnName: string, definition: T): T {
  if (!definition || typeof definition !== "object" || typeof definition.run !== "function") {
    throw new TypeError(`${fnName} requires a definition object with a run(ctx) function`);
  }
  return definition;
}

export function defineHeadlessScript<
  TParams extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(
  definition: HeadlessScriptDefinition<TParams, TResult>,
): HeadlessScriptDefinition<TParams, TResult> {
  return assertDefinition("defineHeadlessScript", definition);
}

export function defineDeviceScript<
  TParams extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(definition: DeviceScriptDefinition<TParams, TResult>): DeviceScriptDefinition<TParams, TResult> {
  return assertDefinition("defineDeviceScript", definition);
}

export function defineScript<
  TParams extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(
  definition: Omit<HeadlessScriptDefinition<TParams, TResult>, "meta"> & {
    meta: Partial<Omit<ScriptManifest, "entry" | "platforms">> & {
      platforms: readonly ["headless"];
    };
  },
): HeadlessScriptDefinition<TParams, TResult>;
export function defineScript<
  TParams extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(definition: ScriptDefinition<TParams, TResult>): ScriptDefinition<TParams, TResult>;
export function defineScript<
  TParams extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(
  definition: ScriptDefinition<TParams, TResult> | HeadlessScriptDefinition<TParams, TResult>,
): ScriptDefinition<TParams, TResult> | HeadlessScriptDefinition<TParams, TResult> {
  return assertDefinition("defineScript", definition);
}

function matchPattern(value: string | undefined, pattern: string | RegExp): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof pattern === "string") {
    return value === pattern;
  }
  pattern.lastIndex = 0;
  return pattern.test(value);
}

export function isPointInNormalizedRegion(
  point: { x: number; y: number },
  region: NormalizedRegion,
  screenSize: { width: number; height: number },
): boolean {
  if (screenSize.width <= 0 || screenSize.height <= 0) {
    return true;
  }
  const rx = point.x / screenSize.width;
  const ry = point.y / screenSize.height;
  return rx >= region[0] && rx <= region[2] && ry >= region[1] && ry <= region[3];
}

export function matchesNode(
  node: ScreenNode,
  matcher: NodeMatcher,
  screenSize?: { width: number; height: number },
): boolean {
  if (matcher.text !== undefined && !matchPattern(node.text, matcher.text)) {
    return false;
  }
  if (
    matcher.textContains !== undefined &&
    !String(node.text ?? "").includes(matcher.textContains)
  ) {
    return false;
  }
  if (matcher.resourceId !== undefined && node.resourceId !== matcher.resourceId) {
    return false;
  }
  if (matcher.className !== undefined && node.className !== matcher.className) {
    return false;
  }
  if (matcher.contentDesc !== undefined && !matchPattern(node.contentDesc, matcher.contentDesc)) {
    return false;
  }
  if (matcher.source !== undefined && node.source !== matcher.source) {
    return false;
  }
  if (matcher.clickable !== undefined && node.clickable !== matcher.clickable) {
    return false;
  }
  if (
    matcher.region !== undefined &&
    screenSize &&
    !isPointInNormalizedRegion(node.center, matcher.region, screenSize)
  ) {
    return false;
  }
  return true;
}
