import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSelectorPayload,
  parseCurrentAppOutput,
  queryXPath,
  U2Client,
  type U2JsonRpcRequest,
  U2ServerManager,
} from "../src/index.js";

const servers: http.Server[] = [];

async function startMockRpcServer(
  handler: (reqBody: U2JsonRpcRequest, headers: http.IncomingHttpHeaders) => unknown,
): Promise<string> {
  const srv = http.createServer((req, res) => {
    if (req.url === "/ping") {
      res.statusCode = 200;
      res.end("pong");
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as U2JsonRpcRequest;
      const response = handler(body, req.headers);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(response));
    });
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe("@pilot/u2-client", () => {
  it("builds UiSelector bitmask payloads accurately", () => {
    const payload = buildSelectorPayload({
      text: "Run Now",
      clickable: true,
      resourceId: "com.example.alpha:id/btn",
    });
    expect(payload.mask).toBe(1 | 4096 | 2097152);
    expect(payload.text).toBe("Run Now");
    expect(payload.clickable).toBe(true);
    expect(payload.childOrSibling).toEqual([]);
  });

  it("queries Chinese text and resource-id via XPath and computes node center", () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
      <hierarchy rotation="0">
        <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.alpha" bounds="[0,0][1080,2400]">
          <node index="1" text="Run Now" content-desc="" resource-id="com.example.alpha:id/cta" class="android.widget.Button" package="com.example.alpha" bounds="[700,500][900,580]" />
        </node>
      </hierarchy>`;

    const matches = queryXPath(
      xml,
      '//node[@text="Run Now" or @resource-id="com.example.alpha:id/cta"]',
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.center).toEqual([800, 540]);
    expect(matches[0]?.packageName).toBe("com.example.alpha");
  });

  it("decodes XML entities, handles quoted '>' and complex XPath predicates without external parsers", () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' ?>
      <!-- comment with <node text="ignored" /> -->
      <hierarchy rotation="0">
        <node index="0" text="A &amp; B &gt; C &#x4e2d;&#10;行" content-desc='quote &quot;ok&quot; > 0' resource-id="com.example:id/item_1" clickable="true" package="com.example" bounds="[10,20][110,120]" />
        <node index="1" text="Start Sync" content-desc="" resource-id="com.example:id/item_2" clickable="true" package="com.example" bounds="[200,300][400,380]" />
        <node index="2" text="Completed" content-desc="" resource-id="com.example:id/item_3" clickable="false" package="com.example" bounds="[200,400][400,480]" />
      </hierarchy>`;

    const decoded = queryXPath(xml, '//node[contains(@text, "A & B > C 中")]');
    expect(decoded).toHaveLength(1);
    expect(decoded[0]?.text).toBe("A & B > C 中\n行");
    expect(decoded[0]?.contentDesc).toBe('quote "ok" > 0');

    const compound = queryXPath(
      xml,
      '/hierarchy/node[@clickable="true" and starts-with(@text, "Start") and not(@text="Completed")]',
    );
    expect(compound).toHaveLength(1);
    expect(compound[0]?.resourceId).toBe("com.example:id/item_2");

    const positional = queryXPath(xml, '//node[@clickable="true"][2]');
    expect(positional).toHaveLength(1);
    expect(positional[0]?.text).toBe("Start Sync");

    const union = queryXPath(xml, '//node[@text="Start Sync"] | //node[@text="Completed"]');
    expect(union.map((m) => m.text)).toEqual(["Start Sync", "Completed"]);

    // 容忍截断/不完整 XML，不抛异常
    expect(() =>
      queryXPath('<hierarchy><node text="broken" bounds="[0,0][10,10]"', "//node"),
    ).not.toThrow();

    // 忽略 __proto__ / constructor / prototype 危险属性，防止原型污染
    const hostileXml =
      '<hierarchy><node __proto__="polluted" constructor="bad" prototype="bad" text="safe" bounds="[0,0][10,10]" /></hierarchy>';
    const safeMatches = queryXPath(hostileXml, '//node[@text="safe"]');
    expect(safeMatches).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(safeMatches[0]?.attributes ?? {}, "__proto__")).toBe(false);
    expect(Object.hasOwn(safeMatches[0]?.attributes ?? {}, "constructor")).toBe(false);
    expect(Object.hasOwn(safeMatches[0]?.attributes ?? {}, "prototype")).toBe(false);
  });

  it("parses multi-user current app output cleanly", () => {
    expect(
      parseCurrentAppOutput("mCurrentFocus=Window{123 u10 com.example.alpha/com.example.Main}"),
    ).toBe("com.example.alpha");
    expect(parseCurrentAppOutput("mFocusedApp=ActivityRecord{abc u0 com.example.beta/.Home}")).toBe(
      "com.example.beta",
    );
  });

  it("pressKey maps unified DeviceKey to uiautomator2 key names", async () => {
    const recorded: Array<{ method: string; params: unknown }> = [];
    const endpointUrl = await startMockRpcServer((req) => {
      recorded.push({ method: req.method, params: req.params });
      return { jsonrpc: "2.0", id: req.id, result: true };
    });
    const client = new U2Client({
      deviceId: "dev-mock",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });

    await client.pressKey("return");
    await client.pressKey("enter");
    await client.pressKey("back");
    await client.pressKey("delete");

    expect(recorded).toEqual([
      { method: "pressKey", params: ["enter"] },
      { method: "pressKey", params: ["enter"] },
      { method: "pressKey", params: ["back"] },
      { method: "pressKey", params: ["del"] },
    ]);
  });

  it("routes inputText through the injected text input channel", async () => {
    const endpointUrl = await startMockRpcServer((req) => {
      return { jsonrpc: "2.0", id: req.id, result: true };
    });
    const client = new U2Client({
      deviceId: "dev-mock",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });
    const pasted: string[] = [];
    client.setTextInput(async (text) => {
      pasted.push(text);
    });

    await client.inputText("Sample Text A");
    await client.inputText("Sample Text B");

    expect(pasted).toEqual(["Sample Text A", "Sample Text B"]);
  });

  it("fails clearly when no text input channel is injected", async () => {
    const endpointUrl = await startMockRpcServer((req) => {
      return { jsonrpc: "2.0", id: req.id, result: true };
    });
    const client = new U2Client({
      deviceId: "dev-mock",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });

    await expect(client.inputText("Sample Text A")).rejects.toThrow(/no text input channel/);
  });

  it("sends Accept-Encoding='' and implements retries, swipe steps, screenshot, and xpath click", async () => {
    const recorded: Array<{ method: string; params: unknown; acceptEncoding: string | undefined }> =
      [];
    let dumpAttempts = 0;

    const endpointUrl = await startMockRpcServer((req, headers) => {
      recorded.push({
        method: req.method,
        params: req.params,
        acceptEncoding: headers["accept-encoding"],
      });

      switch (req.method) {
        case "deviceInfo":
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: { displayWidth: 1080, displayHeight: 2400 },
          };
        case "takeScreenshot":
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: Buffer.from("fake-jpeg-bytes").toString("base64"),
          };
        case "dumpWindowHierarchy":
          dumpAttempts += 1;
          if (dumpAttempts === 1) {
            return {
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32602, message: "Invalid argument count" },
            };
          }
          return {
            jsonrpc: "2.0",
            id: req.id,
            result:
              '<hierarchy rotation="0"><node text="Confirm Submit" bounds="[100,200][300,300]" package="com.example.alpha" /></hierarchy>',
          };
        case "click":
          return { jsonrpc: "2.0", id: req.id, result: true };
        case "swipe":
          return { jsonrpc: "2.0", id: req.id, result: true };
        case "swipePoints":
          return { jsonrpc: "2.0", id: req.id, result: true };
        default:
          return { jsonrpc: "2.0", id: req.id, result: null };
      }
    });

    const client = new U2Client({
      deviceId: "dev-mock",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });

    const size = await client.getDisplaySize();
    expect(size).toEqual({ width: 1080, height: 2400 });

    const shot = await client.screenshot();
    expect(Buffer.from(shot).toString("utf8")).toBe("fake-jpeg-bytes");

    await client.swipe(500, 1800, 500, 600, 0.5);
    await client.swipePoints(
      [
        [100, 100],
        [200, 300],
      ],
      0.5,
    );
    const clicked = await client.xpath('//node[@text="Confirm Submit"]').click();
    expect(clicked).toBe(true);

    // Check Accept-Encoding header
    expect(recorded.every((item) => item.acceptEncoding === "")).toBe(true);
    // Check swipe steps (0.5 * 60 = 30) and swipePoints (2 点 1 段，同样 30 步)
    const swipeCall = recorded.find((item) => item.method === "swipe");
    expect(swipeCall?.params).toEqual([500, 1800, 500, 600, 30]);
    const swipePointsCall = recorded.find((item) => item.method === "swipePoints");
    expect(swipePointsCall?.params).toEqual([[100, 100, 200, 300], 30]);
    const clickCall = recorded.find((item) => item.method === "click");
    expect(clickCall?.params).toEqual([200, 250]);
  });

  it("distributes swipePoints steps per segment without inflating total duration", async () => {
    let recorded: U2JsonRpcRequest | undefined;
    const endpointUrl = await startMockRpcServer((req) => {
      if (req.method === "swipePoints") recorded = req;
      return { jsonrpc: "2.0", id: req.id, result: true };
    });
    const client = new U2Client({
      deviceId: "dev-mock-segments",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });

    // 7 个点 = 6 段；0.45s 总步数按 0.45*60=27 均分到 6 段，每段 5 步（四舍五入）。
    await client.swipePoints(
      [
        [540, 1808],
        [548, 1500],
        [532, 1200],
        [546, 900],
        [534, 750],
        [540, 680],
        [540, 610],
      ],
      0.45,
    );
    expect(recorded?.params).toEqual([
      [540, 1808, 548, 1500, 532, 1200, 546, 900, 534, 750, 540, 680, 540, 610],
      5,
    ]);
  });

  it("does NOT retry non-idempotent writes on RPC errors, and triggers restart on dead UiAutomation", async () => {
    let writeCount = 0;
    const endpointUrl = await startMockRpcServer((req) => {
      if (req.method === "click") {
        writeCount += 1;
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32000, message: "uiautomator.UiObjectNotFoundException" },
        };
      }
      return { jsonrpc: "2.0", id: req.id, result: null };
    });

    const client = new U2Client({
      deviceId: "dev-write",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
    });

    await expect(client.click(10, 20)).rejects.toThrow("UiObjectNotFoundException");
    expect(writeCount).toBe(1);
  });

  it("recovers automatically via U2ServerManager when UiAutomation is not connected", async () => {
    let pingAlive = false;
    let launchCount = 0;
    let firstRpc = true;

    const srv = http.createServer((req, res) => {
      if (req.url === "/ping") {
        if (pingAlive) {
          res.statusCode = 200;
          res.end("pong");
        } else {
          res.statusCode = 503;
          res.end("not ready");
        }
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as U2JsonRpcRequest;
        res.setHeader("Content-Type", "application/json");
        if (firstRpc) {
          firstRpc = false;
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32000, message: "UiAutomation not connected" },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { displayWidth: 1080, displayHeight: 2348 },
          }),
        );
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const bridge = {
      shell: async () => "",
      spawnShell: () => {
        launchCount += 1;
        pingAlive = true;
        return {
          stdout: (async function* () {
            yield "[server] INFO: Starting Server\n";
          })(),
          exited: Promise.resolve(0),
          kill: async () => {
            pingAlive = false;
          },
        };
      },
      pushFile: async () => {},
      forward: async () => {},
      removeForward: async () => {},
    };

    const client = new U2Client({
      deviceId: "dev-recover",
      transportAddr: "127.0.0.1:5555",
      localForwardPort: port,
      bridge,
    });

    const size = await client.getDisplaySize();
    expect(size).toEqual({ width: 1080, height: 2348 });
    expect(launchCount).toBe(2);
    await client.close();
  });

  it("recovers via restart when the cached forward port refuses connections (ECONNREFUSED)", async () => {
    // 先拿到一个真实端口，随后关闭它，模拟控制面持有的旧 endpointUrl 失效。
    const stale = await startMockRpcServer(() => ({
      jsonrpc: "2.0",
      id: 0,
      result: null,
    }));
    const staleUrl = stale;
    // 关掉 stale 对应的 server（startMockRpcServer 把它 push 进了 servers）
    const staleServer = servers.pop();
    await new Promise<void>((resolve) => staleServer?.close(() => resolve()));

    // 新地址：restart 后 client 应改用它重发。
    let writeCount = 0;
    const freshUrl = await startMockRpcServer((req) => {
      if (req.method === "click") writeCount += 1;
      return { jsonrpc: "2.0", id: req.id, result: true };
    });

    const restartSpy = vi.spyOn(U2ServerManager.prototype, "restart").mockResolvedValue(freshUrl);

    const bridge = {
      shell: async () => "",
      spawnShell: () => ({
        stdout: (async function* () {})(),
        exited: Promise.resolve(0),
        kill: async () => {},
      }),
      pushFile: async () => {},
      forward: async () => {},
      removeForward: async () => {},
    };
    const client = new U2Client({
      deviceId: "dev-refused",
      transportAddr: "127.0.0.1:5555",
      endpointUrl: staleUrl,
      bridge,
    });

    // 旧端口 ECONNREFUSED → 触发 restart → 用新地址重发 click，服务端只收到一次。
    await expect(client.click(10, 20)).resolves.toBeUndefined();
    expect(restartSpy).toHaveBeenCalledTimes(1);
    expect(writeCount).toBe(1);
    restartSpy.mockRestore();
  });

  it("currentApp() tries displays -> activities -> deviceInfo safely without failing on Flyme SecurityException", async () => {
    const endpointUrl = await startMockRpcServer((req) => ({
      jsonrpc: "2.0",
      id: req.id,
      result: { displayWidth: 1080, displayHeight: 2348, currentPackageName: "com.example.alpha" },
    }));

    const baseBridge = {
      spawnShell: () => ({
        stdout: (async function* () {})(),
        exited: Promise.resolve(0),
        kill: async () => {},
      }),
      pushFile: async () => {},
      forward: async () => {},
      removeForward: async () => {},
    };

    // 1. displays section hits
    const c1 = new U2Client({
      deviceId: "d1",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
      bridge: {
        ...baseBridge,
        shell: async (cmd) =>
          cmd.includes("window displays")
            ? "mCurrentFocus=Window{1 u0 com.example.beta/.Home}"
            : "",
      },
    });
    expect(await c1.currentApp()).toBe("com.example.beta");

    // 2. displays empty -> falls back to activity activities
    const c2 = new U2Client({
      deviceId: "d2",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
      bridge: {
        ...baseBridge,
        shell: async (cmd) =>
          cmd.includes("activity activities")
            ? "topResumedActivity=ActivityRecord{2 u0 com.example.gamma/.Main}"
            : "",
      },
    });
    expect(await c2.currentApp()).toBe("com.example.gamma");

    // 3. all shell queries empty -> falls back to deviceInfo.currentPackageName
    const c3 = new U2Client({
      deviceId: "d3",
      transportAddr: "127.0.0.1:5555",
      endpointUrl,
      bridge: {
        ...baseBridge,
        shell: async () => "",
      },
    });
    expect(await c3.currentApp()).toBe("com.example.alpha");
  });

  it("cleans only uia2 processes when UiAutomation service conflicts", async () => {
    const shellCommands: string[] = [];
    const bridge = {
      shell: async (command: string) => {
        shellCommands.push(command);
        return "";
      },
      spawnShell: () => ({
        stdout: (async function* () {
          yield "[server] ERROR: UiAutomationService already registered";
        })(),
        exited: Promise.resolve(1),
        kill: async () => {},
      }),
      pushFile: async () => {},
      forward: async () => {},
      removeForward: async () => {},
    };

    const manager = new U2ServerManager(
      {
        deviceId: "dev-conflict",
        transportAddr: "127.0.0.1:5555",
        localForwardPort: 9,
        deviceServerPort: 9008,
        launchTimeoutMs: 120,
      },
      bridge,
    );

    await expect(manager.ensureRunning()).rejects.toThrow(/u2\.jar/);
    expect(shellCommands.some((cmd) => cmd.includes("killall app_process"))).toBe(false);
    expect(
      shellCommands.some(
        (cmd) => cmd.includes("pkill -f") && cmd.includes("com\\.wetest\\.uia2\\.Main"),
      ),
    ).toBe(true);
  });
});
