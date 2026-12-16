import { describe, expect, it } from "vitest";
import {
  detectDynamicHttpParams,
  generateHeadlessScript,
  MAX_HTTP_IMPORT_RAW_BYTES,
  maskHttpImportSecret,
  parseHttpImport,
} from "../src/http-import.js";

const HTTPS = "https";
const fixtureUrl = (host: string, pathname: string) => `${HTTPS}://${host}${pathname}`;

describe("http-import parser and headless script generator", () => {
  it("parses Bash cURL with line continuation, ANSI-C $'...' escapes, multiple -d, and extracts Cookie", () => {
    const raw = `
curl '${fixtureUrl("api.example.com", "/v1/status?src=web")}' \\
  -H 'Accept: application/json' \\
  -H 'User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' \\
  -H 'Cookie: session_id=PLACEHOLDER_SESSION_TOKEN; uid=42' \\
  -H 'Sec-Fetch-Site: same-origin' \\
  -H 'Content-Type: application/x-www-form-urlencoded' \\
  -d 'action=ping' \\
  -d $'note=line1\\nline2'
`;

    const parsed = parseHttpImport(raw);
    expect(parsed.format).toBe("curl");
    expect(parsed.totalCount).toBe(1);
    expect(parsed.noiseCount).toBe(0);
    expect(parsed.suggestedImpersonate).toBe("chrome");
    expect(parsed.suggestedEnvName).toBe("EXAMPLE_COOKIE");
    expect(parsed.primaryCredential?.kind).toBe("cookie");
    expect(parsed.primaryCredential?.value).toBe("session_id=PLACEHOLDER_SESSION_TOKEN; uid=42");
    expect(parsed.primaryCredential?.maskedValue).not.toContain("PLACEHOLDER_SESSION_TOKEN");

    const req = parsed.requests[0];
    expect(req?.method).toBe("POST");
    expect(req?.formFields).toEqual({ action: "ping", note: "line1\nline2" });

    const generated = generateHeadlessScript(parsed);
    expect(generated.manifest.platforms).toEqual(["headless"]);
    expect(generated.manifest.permissions).toEqual(["http.outbound", "env.read", "env.status"]);
    expect(generated.manifest.accountEnv).toBe("EXAMPLE_COOKIE");
    expect(generated.manifest.allowedEnv).toBeUndefined();
    expect(generated.sourceCode).toContain('impersonate: "chrome"');
    expect(generated.sourceCode).toContain("cookies: credential,");
    expect(generated.sourceCode).not.toContain('"Cookie":');
    expect(generated.sourceCode).not.toContain("PLACEHOLDER_SESSION_TOKEN");
    expect(generated.sourceCode).not.toContain("Sec-Fetch-Site");
    expect(generated.sourceCode).not.toContain("User-Agent");
    expect(generated.sourceCode).toContain("session.postForm(");
    expect(generated.sourceCode).toContain('await ctx.env.markCurrent("expired"');
    expect(generated.sourceCode).toContain('await ctx.env.markCurrent("active")');
  });

  it("parses Windows cmd cURL with ^ continuation, ^ escaping, -G query appending, and -u Basic auth", () => {
    const raw = `curl ^"${fixtureUrl("app.demo.test", "/api/tasks")}^" ^
  -G ^
  -u ^"demo_user:PLACEHOLDER_PASS^" ^
  -A ^"okhttp/4.12.0^" ^
  -d ^"page=1^&size=20^"`;

    const parsed = parseHttpImport(raw);
    expect(parsed.format).toBe("curl");
    expect(parsed.suggestedImpersonate).toBe("okhttp");
    expect(parsed.primaryCredential?.kind).toBe("authorization");
    expect(parsed.primaryCredential?.headerName).toBe("Authorization");
    expect(parsed.requests[0]?.method).toBe("GET");
    expect(parsed.requests[0]?.url).toBe(fixtureUrl("app.demo.test", "/api/tasks?page=1&size=20"));

    const generated = generateHeadlessScript(parsed, { useAccountEnv: false });
    // useAccountEnv=false must use allowedEnv and omit env.status & markCurrent
    expect(generated.manifest.accountEnv).toBeUndefined();
    expect(generated.manifest.allowedEnv).toEqual(["APP_TOKEN"]);
    expect(generated.manifest.permissions).toEqual(["http.outbound", "env.read"]);
    expect(generated.sourceCode).toContain('"Authorization": credential,');
    expect(generated.sourceCode).not.toContain("markCurrent");
    expect(generated.sourceCode).toContain('impersonate: "okhttp"');
    expect(generated.sourceCode).not.toContain("PLACEHOLDER_PASS");
  });

  it("supports ios18 and firefox UA detection and impersonate: false opt-out", () => {
    const iosCurl = `curl '${fixtureUrl("m.shop.example", "/api/me")}' -H 'User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'`;
    const iosParsed = parseHttpImport(iosCurl);
    expect(iosParsed.suggestedImpersonate).toBe("ios18");

    const ffCurl = `curl '${fixtureUrl("m.shop.example", "/api/me")}' -H 'User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0'`;
    const ffParsed = parseHttpImport(ffCurl);
    expect(ffParsed.suggestedImpersonate).toBe("firefox");

    // Explicitly disabling impersonate keeps User-Agent and omits impersonate option
    const genNoImp = generateHeadlessScript(iosParsed, { impersonate: false });
    expect(genNoImp.sourceCode).not.toContain("impersonate:");
    expect(genNoImp.sourceCode).toContain('"User-Agent":');
  });

  it("warns and emits TODO comments for cURL @file, -F file=@..., -b cookies.txt, and -k", () => {
    const raw = `
curl -k '${fixtureUrl("upload.example.com", "/api/import")}' \\
  -b cookies.txt \\
  -F 'meta=hello' \\
  -F 'file=@/tmp/local.png'

curl '${fixtureUrl("upload.example.com", "/api/raw")}' \\
  -d @payload.json
`;
    const parsed = parseHttpImport(raw);
    expect(parsed.totalCount).toBe(2);
    expect(parsed.warnings.some((w) => w.includes("cookies.txt"))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes("/tmp/local.png"))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes("payload.json"))).toBe(true);
    expect(parsed.warnings.some((w) => w.includes("-k/--insecure"))).toBe(true);

    const generated = generateHeadlessScript(parsed);
    expect(generated.sourceCode).toContain("// TODO:");
    expect(generated.sourceCode).toContain("session.postMultipart(");
    expect(generated.sourceCode).toContain("new Uint8Array()");
  });

  it("parses HAR 1.2, filters noise, never leaks response bodies, and handles multi-origin CookieJar safely", () => {
    const har = {
      log: {
        version: "1.2",
        entries: [
          {
            _resourceType: "image",
            request: {
              method: "GET",
              url: fixtureUrl("cdn.example.com", "/logo.png"),
              headers: [],
            },
            response: { status: 200, content: { mimeType: "image/png", text: "BINARY_DATA" } },
          },
          {
            request: {
              method: "OPTIONS",
              url: fixtureUrl("api.example.com", "/v1/profile"),
              headers: [],
            },
            response: { status: 204, content: { mimeType: "text/plain" } },
          },
          {
            request: {
              method: "POST",
              url: fixtureUrl("www.google-analytics.com", "/g/collect"),
              headers: [],
            },
            response: { status: 204, content: { mimeType: "text/plain" } },
          },
          {
            _resourceType: "xhr",
            request: {
              method: "GET",
              url: fixtureUrl("auth.example.com", "/api/session"),
              headers: [
                { name: ":authority", value: "auth.example.com" },
                { name: "Cookie", value: "sid=PLACEHOLDER_HAR_COOKIE_123" },
                { name: "X-Api-Key", value: "PLACEHOLDER_SECONDARY_KEY" },
                { name: "Accept", value: "application/json" },
              ],
            },
            response: {
              status: 200,
              content: {
                mimeType: "application/json",
                text: '{"secretResponseField":"TOP_SECRET_RESPONSE_BODY"}',
              },
            },
          },
          {
            _resourceType: "fetch",
            request: {
              method: "POST",
              // biome-ignore lint/suspicious/noTemplateCurlyInString: testing literal template-injection escaping
              url: fixtureUrl("api.example.com", "/v1/redeem?tpl=${process.env.SECRET}"),
              headers: [
                { name: "Content-Type", value: "application/json" },
                // biome-ignore lint/suspicious/noTemplateCurlyInString: testing literal template-injection escaping
                { name: "X-Custom", value: "val-${1+1}" },
              ],
              postData: {
                mimeType: "application/json",
                // biome-ignore lint/suspicious/noTemplateCurlyInString: testing literal template-injection escaping
                text: JSON.stringify({ code: "${injected}", amount: 1 }),
              },
            },
            response: {
              status: 200,
              content: { mimeType: "application/json", text: '{"ok":true}' },
            },
          },
        ],
      },
    };

    const parsed = parseHttpImport(JSON.stringify(har));
    expect(parsed.format).toBe("har");
    expect(parsed.totalCount).toBe(5);
    expect(parsed.noiseCount).toBe(3);

    // Response bodies must never appear in parsed object
    const parsedJson = JSON.stringify(parsed);
    expect(parsedJson).not.toContain("TOP_SECRET_RESPONSE_BODY");
    expect(parsedJson).not.toContain("BINARY_DATA");

    const generated = generateHeadlessScript(parsed);
    expect(generated.selectedCount).toBe(2);
    // Multi-origin Cookie uses session.setCookie(origin, trimmed) instead of headers.Cookie
    expect(generated.sourceCode).toContain(
      `session.setCookie(${JSON.stringify(fixtureUrl("auth.example.com", ""))}, trimmed);`,
    );
    expect(generated.sourceCode).not.toContain('"Cookie":');
    expect(generated.sourceCode).not.toContain("PLACEHOLDER_HAR_COOKIE_123");
    // Secondary sensitive header is stripped with warning & TODO
    expect(generated.sourceCode).not.toContain("PLACEHOLDER_SECONDARY_KEY");
    expect(generated.warnings.some((w) => w.includes("X-Api-Key"))).toBe(true);
    // ${...} payloads are safely emitted via JSON.stringify double-quoted strings, never backtick templates
    expect(generated.sourceCode).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting literal template-injection escaping
      JSON.stringify(fixtureUrl("api.example.com", "/v1/redeem?tpl=${process.env.SECRET}")),
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting literal template-injection escaping
    expect(generated.sourceCode).toContain('"X-Custom": "val-${1+1}"');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting literal template-injection escaping
    expect(generated.sourceCode).toContain('JSON.stringify({"code":"${injected}","amount":1})');
  });

  it("rejects empty input, invalid HAR, and payloads exceeding MAX_HTTP_IMPORT_RAW_BYTES", () => {
    expect(() => parseHttpImport("   ")).toThrow(/non-empty/);
    expect(() => parseHttpImport("{}")).toThrow(/log\.entries/);
    expect(() => parseHttpImport("not a curl command")).toThrow(/No valid 'curl'/);
    expect(() => parseHttpImport("a".repeat(MAX_HTTP_IMPORT_RAW_BYTES + 1))).toThrow(
      /maximum size/,
    );
    expect(maskHttpImportSecret("short")).toBe("•••••");
    expect(maskHttpImportSecret("PLACEHOLDER_LONG_TOKEN")).toBe("PLAC••••••OKEN");
  });

  it("isolates non-Cookie primary credential by origin in multi-origin scripts and warns on secondary Cookies", () => {
    const raw = `
curl '${fixtureUrl("auth.example.com", "/v1/me")}' \\
  -H 'Authorization: Bearer PLACEHOLDER_AUTH_TOKEN_1'

curl '${fixtureUrl("api.other.test", "/v1/public")}' \\
  -H 'Accept: application/json'
`;
    const parsed = parseHttpImport(raw);
    expect(parsed.totalCount).toBe(2);
    const generated = generateHeadlessScript(parsed);

    // Must NOT put Authorization into createSession({ headers }) across origins
    expect(generated.sourceCode).not.toMatch(
      /createSession\(\{[\s\S]*?"Authorization": credential/,
    );
    // Must inject Authorization only on the matching origin request
    expect(generated.sourceCode).toContain('"Authorization": credential,');
    expect(generated.sourceCode.match(/"Authorization": credential/g)?.length).toBe(1);
    expect(generated.warnings.some((w) => w.toLowerCase().includes("multiple origins"))).toBe(true);
    // Generated script uses valid ScriptRunOutcome status ("done") and throws on partial failure before markCurrent("active")
    expect(generated.sourceCode).not.toContain('status: "failed"');
    const throwIdx = generated.sourceCode.indexOf("if (okCount < results.length)");
    const markActiveIdx = generated.sourceCode.indexOf('await ctx.env.markCurrent("active")');
    expect(throwIdx).toBeGreaterThan(-1);
    expect(markActiveIdx).toBeGreaterThan(throwIdx);

    // Multi-origin HAR with two distinct Cookies warns about dropped secondary origin Cookie
    const multiCookieHar = {
      log: {
        version: "1.2",
        entries: [
          {
            request: {
              method: "GET",
              url: fixtureUrl("a.example.com", "/api/one"),
              headers: [{ name: "Cookie", value: "a_sid=PLACEHOLDER_A_COOKIE" }],
            },
            response: { status: 200, content: { mimeType: "application/json" } },
          },
          {
            request: {
              method: "GET",
              url: fixtureUrl("b.example.com", "/api/two"),
              headers: [{ name: "Cookie", value: "b_sid=PLACEHOLDER_B_COOKIE" }],
            },
            response: { status: 200, content: { mimeType: "application/json" } },
          },
        ],
      },
    };
    const multiCookieGen = generateHeadlessScript(parseHttpImport(JSON.stringify(multiCookieHar)));
    expect(multiCookieGen.sourceCode).not.toContain("PLACEHOLDER_B_COOKIE");
    expect(
      multiCookieGen.warnings.some(
        (w) => w.includes("b.example.com") && w.toLowerCase().includes("cookie"),
      ),
    ).toBe(true);
    expect(multiCookieGen.sourceCode).toContain("TODO: stripped secondary Cookie(s)");
  });

  it("parses cURL -I/--head, -c/--cookie-jar, and option-taking flags (--resolve, --cert) without misparsing URL", () => {
    const headParsed = parseHttpImport(`curl -I '${fixtureUrl("api.example.com", "/ping")}'`);
    expect(headParsed.requests[0]?.method).toBe("HEAD");
    expect(headParsed.requests[0]?.url).toBe(fixtureUrl("api.example.com", "/ping"));

    const cookieJarParsed = parseHttpImport(
      `curl -c cookies.txt --resolve api.example.com:443:1.2.3.4 --cert /tmp/client.pem '${fixtureUrl("api.example.com", "/v1/data")}'`,
    );
    expect(cookieJarParsed.requests[0]?.url).toBe(fixtureUrl("api.example.com", "/v1/data"));
    expect(cookieJarParsed.warnings.some((w) => w.includes("cookies.txt"))).toBe(true);
  });

  it("warns on sensitive query/body keys without exposing values and caps scriptId at 64 chars", () => {
    const longPath = `/${"segment_".repeat(12)}end`;
    const raw = `curl -X POST '${fixtureUrl("api.example.com", `${longPath}?access_token=PLACEHOLDER_QS_SECRET`)}' -H 'Content-Type: application/json' -d '{"password":"PLACEHOLDER_BODY_SECRET","name":"ok"}'`;
    const parsed = parseHttpImport(raw);
    const generated = generateHeadlessScript(parsed);

    expect(generated.manifest.id.length).toBeLessThanOrEqual(64);
    expect(generated.warnings.some((w) => w.includes("query:access_token"))).toBe(true);
    expect(generated.warnings.some((w) => w.includes("body:password"))).toBe(true);
    // Warnings themselves must never echo secret values
    expect(generated.warnings.join("\n")).not.toContain("PLACEHOLDER_QS_SECRET");
    expect(generated.warnings.join("\n")).not.toContain("PLACEHOLDER_BODY_SECRET");
  });

  it("emits formatResponsePreview and logs parsed JSON, HTML title, binary summary, plain text, and warns on non-2xx", async () => {
    const raw = `curl -X POST '${fixtureUrl("api.example.com", "/v1/checkin")}' -H 'Accept: application/json'`;
    const generated = generateHeadlessScript(parseHttpImport(raw));

    expect(generated.sourceCode).toContain("function formatResponsePreview(res: HttpResponse)");
    expect(generated.sourceCode).toContain("ctx.log.warn(");
    expect(generated.sourceCode).toContain("ctx.log.info(");

    // Transpile generated TS via esbuild and execute with mock ctx to verify runtime logging behavior
    const esbuild = await import("esbuild");
    const transformed = await esbuild.transform(generated.sourceCode, {
      loader: "ts",
      format: "cjs",
    });

    const loadScript = () => {
      const mod: { exports: { default?: { run: (ctx: unknown) => Promise<unknown> } } } = {
        exports: {},
      };
      const fakeRequire = (id: string) => {
        if (id === "@pilot/script-sdk") {
          return { defineHeadlessScript: (def: unknown) => def };
        }
        throw new Error(`Unexpected require: ${id}`);
      };
      const fn = new Function("require", "module", "exports", transformed.code);
      fn(fakeRequire, mod, mod.exports);
      if (!mod.exports.default) throw new Error("Missing default export");
      return mod.exports.default;
    };

    const runWithMockResponse = async (res: {
      status: number;
      ok: boolean;
      headers: Record<string, string>;
      text: string;
    }) => {
      const infoLogs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
      const warnLogs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
      const ctx = {
        http: {
          createSession: () => ({
            fetch: async () => res,
          }),
        },
        log: {
          step: async (_title: string, fn: () => Promise<unknown>) => fn(),
          info: (msg: string, meta?: Record<string, unknown>) => infoLogs.push({ msg, meta }),
          warn: (msg: string, meta?: Record<string, unknown>) => warnLogs.push({ msg, meta }),
        },
        run: {
          setOutput: () => {},
        },
      };
      const script = loadScript();
      let error: unknown;
      let outcome: unknown;
      try {
        outcome = await script.run(ctx);
      } catch (err) {
        error = err;
      }
      return { infoLogs, warnLogs, outcome, error };
    };

    // 1. Small JSON response -> logged as parsed object (no double escaping)
    const jsonRes = await runWithMockResponse({
      status: 200,
      ok: true,
      headers: { "content-type": "application/json; charset=utf-8" },
      text: '{"code":0,"msg":"checked in"}',
    });
    expect(jsonRes.error).toBeUndefined();
    expect(jsonRes.infoLogs[0]?.meta).toEqual({
      status: 200,
      ok: true,
      body: { code: 0, msg: "checked in" },
    });

    // 2. Large JSON response (> 500 chars) -> truncated compact string
    const longJson = JSON.stringify({ data: "x".repeat(600) });
    const longJsonRes = await runWithMockResponse({
      status: 200,
      ok: true,
      headers: { "content-type": "application/json" },
      text: longJson,
    });
    expect(typeof longJsonRes.infoLogs[0]?.meta?.body).toBe("string");
    expect(String(longJsonRes.infoLogs[0]?.meta?.body)).toContain(`... (${longJson.length} chars)`);

    // 3. HTML response -> extracts <title>
    const htmlRes = await runWithMockResponse({
      status: 200,
      ok: true,
      headers: { "content-type": "text/html; charset=utf-8" },
      text: "<!DOCTYPE html><html><head><title>  Sign\n  In  </title></head><body>...</body></html>",
    });
    expect(htmlRes.infoLogs[0]?.meta?.body).toBe("[HTML] Sign In");

    // 4. Binary response -> summary only
    const binRes = await runWithMockResponse({
      status: 200,
      ok: true,
      headers: { "content-type": "image/png" },
      text: "PNG_BYTES_12345",
    });
    expect(binRes.infoLogs[0]?.meta?.body).toBe("[image/png, 15 chars]");

    // 5. Empty response -> omits body field
    const emptyRes = await runWithMockResponse({
      status: 204,
      ok: true,
      headers: {},
      text: "   ",
    });
    expect(emptyRes.infoLogs[0]?.meta).toEqual({ status: 204, ok: true });
    expect("body" in (emptyRes.infoLogs[0]?.meta ?? {})).toBe(false);

    // 6. 401 response -> logs via warn with parsed JSON body and returns blocked
    const authRes = await runWithMockResponse({
      status: 401,
      ok: false,
      headers: { "content-type": "application/json" },
      text: '{"error":"token_expired"}',
    });
    expect(authRes.warnLogs[0]?.meta).toEqual({
      status: 401,
      ok: false,
      body: { error: "token_expired" },
    });
    expect(authRes.infoLogs).toHaveLength(0);
    expect((authRes.outcome as { status?: string })?.status).toBe("blocked");

    // 7. 500 plain text response -> logs via warn with collapsed text
    const errRes = await runWithMockResponse({
      status: 500,
      ok: false,
      headers: { "content-type": "text/plain" },
      text: "Internal\n  Server   Error",
    });
    expect(errRes.warnLogs[0]?.meta).toEqual({
      status: 500,
      ok: false,
      body: "Internal Server Error",
    });
    expect(errRes.error).toBeInstanceOf(Error);
  });

  it("enforces authExpiredKeywords on every step and successKeywords on the final step", async () => {
    const raw = `
curl '${fixtureUrl("api.example.com", "/v1/csrf")}' \\
  -H 'Cookie: sid=PLACEHOLDER_ASSERT_COOKIE'

curl -X POST '${fixtureUrl("api.example.com", "/v1/checkin")}' \\
  -H 'Cookie: sid=PLACEHOLDER_ASSERT_COOKIE' \\
  -H 'Accept: application/json'
`;
    const generated = generateHeadlessScript(parseHttpImport(raw), {
      authExpiredKeywords: ["未登录", "session_expired"],
      successKeywords: ["已签到", '"code":0'],
    });

    expect(generated.sourceCode).toContain("AUTH_EXPIRED_KEYWORDS");
    expect(generated.sourceCode).toContain("SUCCESS_KEYWORDS");

    const esbuild = await import("esbuild");
    const transformed = await esbuild.transform(generated.sourceCode, {
      loader: "ts",
      format: "cjs",
    });

    const runScenario = async (
      responses: Array<{
        status: number;
        ok: boolean;
        headers: Record<string, string>;
        text: string;
      }>,
    ) => {
      const mod: { exports: { default?: { run: (ctx: unknown) => Promise<unknown> } } } = {
        exports: {},
      };
      const fakeRequire = (id: string) => {
        if (id === "@pilot/script-sdk") {
          return { defineHeadlessScript: (def: unknown) => def };
        }
        throw new Error(`Unexpected require: ${id}`);
      };
      new Function("require", "module", "exports", transformed.code)(fakeRequire, mod, mod.exports);
      if (!mod.exports.default) throw new Error("Missing default export");

      let callIndex = 0;
      const infoLogs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
      const warnLogs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
      const marks: Array<{ status: string; reason?: string }> = [];
      const ctx = {
        env: {
          get: () => "sid=PLACEHOLDER_ASSERT_COOKIE",
          markCurrent: async (status: string, reason?: string) => {
            marks.push({ status, reason });
          },
        },
        http: {
          createSession: () => ({
            fetch: async () => {
              const res = responses[callIndex++];
              if (!res) throw new Error("Unexpected extra fetch call");
              return res;
            },
          }),
        },
        log: {
          step: async (_title: string, fn: () => Promise<unknown>) => fn(),
          info: (msg: string, meta?: Record<string, unknown>) => infoLogs.push({ msg, meta }),
          warn: (msg: string, meta?: Record<string, unknown>) => warnLogs.push({ msg, meta }),
        },
        run: {
          setOutput: () => {},
        },
      };

      let outcome: unknown;
      let error: unknown;
      try {
        outcome = await mod.exports.default.run(ctx);
      } catch (err) {
        error = err;
      }
      return { callIndex, infoLogs, warnLogs, marks, outcome, error };
    };

    // 1. Step 1 HTTP 200 containing auth-expired keyword -> short-circuits, marks expired, returns blocked
    const expiredRun = await runScenario([
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"code":401,"msg":"当前未登录"}',
      },
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"code":0,"msg":"已签到"}',
      },
    ]);
    expect(expiredRun.callIndex).toBe(1);
    expect((expiredRun.outcome as { status?: string })?.status).toBe("blocked");
    expect(expiredRun.marks).toHaveLength(1);
    expect(expiredRun.marks[0]?.status).toBe("expired");
    expect(expiredRun.warnLogs[0]?.meta?.matchedExpiredKeyword).toBe("未登录");

    // 2. Step 1 without success keyword + Step 2 with success keyword -> done + marks active
    const okRun = await runScenario([
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"csrf":"abc123"}',
      },
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"status":"ok","msg":"今日已签到"}',
      },
    ]);
    expect(okRun.error).toBeUndefined();
    expect(okRun.callIndex).toBe(2);
    expect((okRun.outcome as { status?: string })?.status).toBe("done");
    expect(okRun.marks).toEqual([{ status: "active", reason: undefined }]);

    // 3. Step 2 HTTP 200 but missing success keyword -> warns, throws, does not mark active
    const failRun = await runScenario([
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"csrf":"abc123"}',
      },
      {
        status: 200,
        ok: true,
        headers: { "content-type": "application/json" },
        text: '{"code":500,"msg":"系统繁忙"}',
      },
    ]);
    expect(failRun.callIndex).toBe(2);
    expect(failRun.error).toBeInstanceOf(Error);
    expect(failRun.marks).toHaveLength(0);
    expect(failRun.warnLogs[0]?.meta?.assertionFailed).toBe("missing_success_keyword");
  });

  it("generates pure ESM JavaScript (index.js) with zero TypeScript syntax when language is 'js'", async () => {
    const raw = `
curl -X POST '${fixtureUrl("api.example.com", "/v1/checkin")}' \\
  -H 'Cookie: sid=PLACEHOLDER_JS_COOKIE' \\
  -H 'Accept: application/json'
`;
    const generated = generateHeadlessScript(parseHttpImport(raw), {
      language: "js",
      authExpiredKeywords: ["未登录"],
      successKeywords: ["已签到"],
    });

    expect(generated.manifest.entry).toBe("index.js");
    expect(generated.sourceCode).toContain(
      'import { defineHeadlessScript } from "@pilot/script-sdk";',
    );
    expect(generated.sourceCode).not.toContain("type HttpResponse");
    expect(generated.sourceCode).not.toContain(": readonly string[]");
    expect(generated.sourceCode).not.toContain("as const");

    // Must parse & transform strictly as plain JavaScript (loader: "js")
    const esbuild = await import("esbuild");
    const transformed = await esbuild.transform(generated.sourceCode, {
      loader: "js",
      format: "cjs",
    });

    const mod: { exports: { default?: { run: (ctx: unknown) => Promise<unknown> } } } = {
      exports: {},
    };
    const fakeRequire = (id: string) => {
      if (id === "@pilot/script-sdk") {
        return { defineHeadlessScript: (def: unknown) => def };
      }
      throw new Error(`Unexpected require: ${id}`);
    };
    new Function("require", "module", "exports", transformed.code)(fakeRequire, mod, mod.exports);
    if (!mod.exports.default) throw new Error("Missing default export");

    const infoLogs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    const marks: Array<{ status: string; reason?: string }> = [];
    const outcome = await mod.exports.default.run({
      env: {
        get: () => "sid=PLACEHOLDER_JS_COOKIE",
        markCurrent: async (status: string, reason?: string) => {
          marks.push({ status, reason });
        },
      },
      http: {
        createSession: () => ({
          fetch: async () => ({
            status: 200,
            ok: true,
            headers: { "content-type": "application/json" },
            text: '{"code":0,"msg":"已签到"}',
          }),
        }),
      },
      log: {
        step: async (_title: string, fn: () => Promise<unknown>) => fn(),
        info: (msg: string, meta?: Record<string, unknown>) => infoLogs.push({ msg, meta }),
        warn: () => {},
      },
      run: {
        setOutput: () => {},
      },
    });

    expect((outcome as { status?: string })?.status).toBe("done");
    expect(infoLogs[0]?.meta?.body).toEqual({ code: 0, msg: "已签到" });
    expect(marks).toEqual([{ status: "active", reason: undefined }]);
  });

  it("detects dynamic timestamp, signature, and nonce parameters and emits TODO + warning without leaking values", () => {
    const raw = `curl -X POST '${fixtureUrl("api.example.com", "/v1/userinfo?analysis=PLACEHOLDER_SIGN_VAL&ts=1734567890123")}' \\
  -H 'Content-Type: application/json' \\
  -H 'X-Request-Nonce: PLACEHOLDER_NONCE_VAL' \\
  -d '{"sign":"PLACEHOLDER_BODY_SIGN","plain":"ok"}'`;

    const parsed = parseHttpImport(raw);
    const req = parsed.requests[0];
    expect(req).toBeDefined();
    if (!req) return;
    const dynamic = detectDynamicHttpParams(req);
    expect(dynamic).toEqual(
      expect.arrayContaining([
        { location: "query", name: "analysis", kind: "signature" },
        { location: "query", name: "ts", kind: "timestamp" },
        { location: "header", name: "X-Request-Nonce", kind: "nonce" },
        { location: "body", name: "sign", kind: "signature" },
      ]),
    );

    const generated = generateHeadlessScript(parsed);
    expect(generated.sourceCode).toContain("// TODO: dynamic parameter(s) detected:");
    expect(generated.warnings.some((w) => w.includes("query:analysis"))).toBe(true);
    expect(generated.warnings.some((w) => w.includes("query:ts"))).toBe(true);
    expect(generated.warnings.some((w) => w.includes("header:X-Request-Nonce"))).toBe(true);
    expect(generated.warnings.some((w) => w.includes("body:sign"))).toBe(true);
    // Warnings must never echo parameter values
    const joinedWarnings = generated.warnings.join("\n");
    expect(joinedWarnings).not.toContain("PLACEHOLDER_SIGN_VAL");
    expect(joinedWarnings).not.toContain("PLACEHOLDER_NONCE_VAL");
    expect(joinedWarnings).not.toContain("PLACEHOLDER_BODY_SIGN");
  });
});
