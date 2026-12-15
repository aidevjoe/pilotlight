import { describe, expect, it } from "vitest";
import {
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
});
