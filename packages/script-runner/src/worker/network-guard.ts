import * as nodeModuleNamespace from "node:module";
import { createRequire, registerHooks } from "node:module";
import { RpcError } from "./protocol.js";

/**
 * 需要封堵的内置/原生能力模块：
 * 1. 网络栈模块：脚本发起出站请求必须走 `ctx.http.fetch()`（受 `http.outbound` 权限与 SSRF 策略约束）；
 * 2. 沙箱逃逸与调试模块：禁止通过 vm/v8/inspector/worker_threads/cluster/repl 绕过权限边界。
 */
export const BLOCKED_MODULE_ROOTS = new Set([
  "net",
  "http",
  "https",
  "http2",
  "tls",
  "dgram",
  "dns",
  "undici",
  "inspector",
  "vm",
  "v8",
  "repl",
  "trace_events",
  "cluster",
  "worker_threads",
]);

function normalizeBuiltinRoot(specifier: string): string {
  const withoutQuery = specifier.split(/[?#]/, 1)[0] ?? specifier;
  const withoutScheme = withoutQuery.startsWith("node:")
    ? withoutQuery.slice("node:".length)
    : withoutQuery;
  const slashIdx = withoutScheme.indexOf("/");
  return slashIdx === -1 ? withoutScheme : withoutScheme.slice(0, slashIdx);
}

function isBlockedBuiltin(specifier: unknown): specifier is string {
  return typeof specifier === "string" && BLOCKED_MODULE_ROOTS.has(normalizeBuiltinRoot(specifier));
}

function directNetworkDenied(specifier: string): RpcError {
  return new RpcError(
    "PERMISSION_DENIED",
    `Direct network access via '${specifier}' is not allowed; use ctx.http.fetch()`,
  );
}

function hookOverrideDenied(apiName: string): RpcError {
  return new RpcError(
    "PERMISSION_DENIED",
    `Direct network module bypass via '${apiName}' is not allowed; use ctx.http.fetch()`,
  );
}

/**
 * 在导入任何脚本代码之前封闭可以直接取到网络能力或绕过模块钩子的通道。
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

  // 纵深防御：即使 worker 未通过 --import 启动，也在导入脚本前注册同步 ESM resolve 钩子
  try {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (isBlockedBuiltin(specifier)) {
          throw directNetworkDenied(specifier);
        }
        return nextResolve(specifier, context);
      },
    });
  } catch {
    // 若外层已锁定 registerHooks 则跳过
  }

  const realGetBuiltinModule = process.getBuiltinModule?.bind(process);
  if (typeof realGetBuiltinModule === "function") {
    Object.defineProperty(process, "getBuiltinModule", {
      configurable: false,
      writable: false,
      value: (id: string) => {
        if (isBlockedBuiltin(id)) {
          throw directNetworkDenied(id);
        }
        return realGetBuiltinModule(id);
      },
    });
  }

  // 封堵 Node 底层 native binding / dlopen 入口，防止绕过 JS 模块层直连 tcp_wrap / cares_wrap
  for (const prop of ["binding", "_linkedBinding", "dlopen"] as const) {
    if (prop in process) {
      try {
        Object.defineProperty(process, prop, {
          configurable: false,
          writable: false,
          value: () => {
            throw hookOverrideDenied(`process.${prop}`);
          },
        });
      } catch {
        // 不可配置属性忽略
      }
    }
  }

  try {
    const nodeRequire = createRequire(import.meta.url);
    const NodeModule = nodeRequire("node:module") as {
      _load: (request: string, parent?: unknown, isMain?: boolean) => unknown;
      register?: (...args: unknown[]) => unknown;
      registerHooks?: (...args: unknown[]) => unknown;
      syncBuiltinESMExports?: (...args: unknown[]) => unknown;
    };
    const originalLoad = NodeModule._load;
    NodeModule._load = function patchedLoad(
      this: unknown,
      request: string,
      parent?: unknown,
      isMain?: boolean,
    ) {
      if (isBlockedBuiltin(request)) {
        throw directNetworkDenied(request);
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    // 封堵 node:module 的 register / registerHooks，防止脚本后注册 LIFO 钩子通过 shortCircuit 绕过网络守卫
    const denyRegister = () => {
      throw hookOverrideDenied("node:module.register");
    };
    const denyRegisterHooks = () => {
      throw hookOverrideDenied("node:module.registerHooks");
    };
    for (const [key, fn] of [
      ["register", denyRegister],
      ["registerHooks", denyRegisterHooks],
    ] as const) {
      try {
        Object.defineProperty(NodeModule, key, {
          configurable: false,
          writable: false,
          value: fn,
        });
      } catch {
        // ignore non-configurable
      }
    }
    if (typeof NodeModule.syncBuiltinESMExports === "function") {
      try {
        NodeModule.syncBuiltinESMExports();
      } catch {
        // ignore if unsupported in restricted env
      }
    }
    void nodeModuleNamespace;
  } catch {
    // 拿不到 CJS 加载器内部实现时保留已生效的 ESM 钩子防护
  }
}
