import type { IncomingMessage, ServerResponse } from "node:http";
import type { ControlPlaneContext } from "./context.js";
import { safeDecodeURIComponent } from "./http-utils.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  ctx: ControlPlaneContext;
  url: URL;
  params: Record<string, string>;
}

export type RouteHandler = (routeCtx: RouteContext) => void | Promise<void>;

interface CompiledParamRoute {
  method: HttpMethod;
  regex: RegExp;
  paramNames: string[];
  handler: RouteHandler;
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compilePattern(pattern: string): { regex: RegExp; paramNames: string[] } | null {
  if (!pattern.includes(":")) {
    return null;
  }
  const paramNames: string[] = [];
  const segments = pattern.split("/");
  const regexParts = segments.map((seg) => {
    if (seg.startsWith(":")) {
      const isWildcard = seg.endsWith("*");
      const name = isWildcard ? seg.slice(1, -1) : seg.slice(1);
      paramNames.push(name);
      return isWildcard ? "(.+)" : "([^/]+)";
    }
    return escapeRegex(seg);
  });
  return {
    regex: new RegExp(`^${regexParts.join("/")}$`),
    paramNames,
  };
}

/**
 * 声明式轻量 HTTP 路由器：
 * - 静态路由采用 Map O(1) 精确查找，优先于参数路由（避免 `/items/new` 被 `/items/:id` 吞掉）；
 * - 参数路由（`:id` 或尾段通配 `:path*`）按注册顺序匹配，并自动做 `safeDecodeURIComponent`。
 */
export class Router {
  private readonly staticRoutes = new Map<string, Map<HttpMethod, RouteHandler>>();
  private readonly paramRoutes: CompiledParamRoute[] = [];

  add(method: HttpMethod, pattern: string, handler: RouteHandler): this {
    const compiled = compilePattern(pattern);
    if (!compiled) {
      let byMethod = this.staticRoutes.get(pattern);
      if (!byMethod) {
        byMethod = new Map();
        this.staticRoutes.set(pattern, byMethod);
      }
      byMethod.set(method, handler);
      return this;
    }
    this.paramRoutes.push({
      method,
      regex: compiled.regex,
      paramNames: compiled.paramNames,
      handler,
    });
    return this;
  }

  get(pattern: string, handler: RouteHandler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: RouteHandler): this {
    return this.add("POST", pattern, handler);
  }

  put(pattern: string, handler: RouteHandler): this {
    return this.add("PUT", pattern, handler);
  }

  patch(pattern: string, handler: RouteHandler): this {
    return this.add("PATCH", pattern, handler);
  }

  delete(pattern: string, handler: RouteHandler): this {
    return this.add("DELETE", pattern, handler);
  }

  mount(other: Router): this {
    for (const [pathKey, byMethod] of other.staticRoutes) {
      let target = this.staticRoutes.get(pathKey);
      if (!target) {
        target = new Map();
        this.staticRoutes.set(pathKey, target);
      }
      for (const [method, handler] of byMethod) {
        target.set(method, handler);
      }
    }
    for (const route of other.paramRoutes) {
      this.paramRoutes.push(route);
    }
    return this;
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: ControlPlaneContext,
    method: string,
    url: URL,
  ): Promise<boolean> {
    const upperMethod = method.toUpperCase() as HttpMethod;
    const pathname = url.pathname;

    const staticHandler = this.staticRoutes.get(pathname)?.get(upperMethod);
    if (staticHandler) {
      await staticHandler({ req, res, ctx, url, params: {} });
      return true;
    }

    for (const route of this.paramRoutes) {
      if (route.method !== upperMethod) {
        continue;
      }
      const match = route.regex.exec(pathname);
      if (!match) {
        continue;
      }
      const params: Record<string, string> = {};
      for (let i = 0; i < route.paramNames.length; i += 1) {
        const key = route.paramNames[i];
        const rawVal = match[i + 1] ?? "";
        if (key) {
          params[key] = safeDecodeURIComponent(rawVal).trim();
        }
      }
      await route.handler({ req, res, ctx, url, params });
      return true;
    }

    return false;
  }
}
