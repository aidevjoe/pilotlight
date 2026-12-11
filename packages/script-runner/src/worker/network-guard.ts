import { createRequire } from "node:module";
import { RpcError } from "./protocol.js";

/**
 * 需要封堵的内置模块：脚本发起出站请求必须走 `ctx.http.fetch()`（受 `http.outbound`
 * 权限与 SSRF 策略约束），不得直接触碰网络栈。
 */
const BLOCKED_NETWORK_BUILTINS = new Set([
  "net",
  "http",
  "https",
  "http2",
  "tls",
  "dgram",
  "dns",
  "dns/promises",
  "undici",
]);

function normalizeBuiltinId(specifier: string): string {
  return specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
}

function isBlockedNetworkBuiltin(specifier: unknown): specifier is string {
  return (
    typeof specifier === "string" && BLOCKED_NETWORK_BUILTINS.has(normalizeBuiltinId(specifier))
  );
}

function directNetworkDenied(specifier: string): RpcError {
  return new RpcError(
    "PERMISSION_DENIED",
    `Direct network access via '${specifier}' is not allowed; use ctx.http.fetch()`,
  );
}

/**
 * 在导入任何脚本代码之前封闭可以直接取到网络能力的通道。
 */
export function hardenNetworkSurface(): void {
  Object.defineProperty(globalThis, "fetch", {
    configurable: false,
    writable: false,
    value: () =>
      Promise.reject(
        new RpcError(
          "PERMISSION_DENIED",
          "Permission 'http.outbound' via ctx.http.fetch() is required instead of global fetch()",
        ),
      ),
  });

  const denyGlobalNetwork = (name: string) => {
    Object.defineProperty(globalThis, name, {
      configurable: false,
      writable: false,
      value: function denied() {
        throw new RpcError(
          "PERMISSION_DENIED",
          `Direct network access via global ${name} is not allowed; use ctx.http.fetch()`,
        );
      },
    });
  };
  denyGlobalNetwork("WebSocket");
  denyGlobalNetwork("EventSource");

  const realGetBuiltinModule = process.getBuiltinModule?.bind(process);
  if (typeof realGetBuiltinModule === "function") {
    Object.defineProperty(process, "getBuiltinModule", {
      configurable: false,
      writable: false,
      value: (id: string) => {
        if (isBlockedNetworkBuiltin(id)) {
          throw directNetworkDenied(id);
        }
        return realGetBuiltinModule(id);
      },
    });
  }

  try {
    const nodeRequire = createRequire(import.meta.url);
    const NodeModule = nodeRequire("node:module") as {
      _load: (request: string, parent?: unknown, isMain?: boolean) => unknown;
    };
    const originalLoad = NodeModule._load;
    NodeModule._load = function patchedLoad(
      this: unknown,
      request: string,
      parent?: unknown,
      isMain?: boolean,
    ) {
      if (isBlockedNetworkBuiltin(request)) {
        throw directNetworkDenied(request);
      }
      return originalLoad.call(this, request, parent, isMain);
    };
  } catch {
    // 拿不到 CJS 加载器内部实现时保留已生效的 ESM 钩子防护
  }
}
