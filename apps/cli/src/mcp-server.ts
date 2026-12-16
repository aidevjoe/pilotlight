import { createInterface } from "node:readline";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface PilotMcpServerOptions {
  serverUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_MCP_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Pilotlight stdio-to-HTTP MCP 桥接器：
 * 将本地 AI 客户端的 stdio JSON-RPC 2.0 消息直接转发到服务端 Streamable HTTP 端点 `POST /api/mcp`，
 * 与 Docker / 远端部署共享完全一致的工具集与权限体系。
 */
export class PilotMcpServer {
  private readonly endpointUrl: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: PilotMcpServerOptions) {
    this.endpointUrl = `${options.serverUrl.replace(/\/+$/, "")}/api/mcp`;
    this.token = options.token?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_MCP_REQUEST_TIMEOUT_MS;
  }

  async handleMessage(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = msg.id ?? null;
    const isNotification = msg.id === undefined;

    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Pilotlight MCP request timed out after ${this.timeoutMs}ms`));
    }, this.timeoutMs);

    try {
      const res = await this.fetchImpl(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(msg),
        signal: controller.signal,
      });

      if (res.status === 202 || res.status === 204) {
        return null;
      }

      const text = await res.text();
      if (!res.ok) {
        let message = `Pilotlight MCP HTTP error (${res.status})`;
        try {
          const errJson = JSON.parse(text) as { message?: unknown; error?: unknown };
          if (typeof errJson.message === "string") {
            message = `${message}: ${errJson.message}`;
          } else if (typeof errJson.error === "string") {
            message = `${message}: ${errJson.error}`;
          }
        } catch {
          if (text.trim()) message = `${message}: ${text.trim()}`;
        }
        if (isNotification) return null;
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message },
        };
      }

      if (!text.trim()) {
        return null;
      }
      return JSON.parse(text) as JsonRpcResponse;
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 启动基于 stdio 的 JSON-RPC 2.0 MCP 服务循环。 */
  async runStdio(): Promise<void> {
    const rl = createInterface({
      input: process.stdin,
      crlfDelay: Number.POSITIVE_INFINITY,
    });

    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(line) as JsonRpcRequest;
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
        continue;
      }
      const response = await this.handleMessage(parsed);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }
  }
}
