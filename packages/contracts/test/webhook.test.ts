import { describe, expect, it } from "vitest";
import {
  DEFAULT_WEBHOOK_PARAM_MAPPING,
  MAX_WEBHOOK_WAIT_SEC,
  normalizeWebhookParamMapping,
  renderWebhookResponseTemplate,
  resolveWebhookParams,
  validateWebhookParamMapping,
  validateWebhookResponseMode,
  validateWebhookResponseTemplate,
  validateWebhookWaitSec,
} from "../src/webhook.js";

describe("webhook contract validation", () => {
  it("validates waitSec bounds", () => {
    expect(validateWebhookWaitSec(undefined)).toBe(0);
    expect(validateWebhookWaitSec(30)).toBe(30);
    expect(validateWebhookWaitSec(MAX_WEBHOOK_WAIT_SEC)).toBe(120);
    expect(() => validateWebhookWaitSec(-1)).toThrow();
    expect(() => validateWebhookWaitSec(121)).toThrow();
    expect(() => validateWebhookWaitSec("30")).toThrow();
  });

  it("validates responseMode and responseTemplate", () => {
    expect(validateWebhookResponseMode(undefined)).toBe("standard");
    expect(validateWebhookResponseMode("output")).toBe("output");
    expect(validateWebhookResponseMode("template")).toBe("template");
    expect(() => validateWebhookResponseMode("xml")).toThrow();

    expect(validateWebhookResponseTemplate(undefined, "standard")).toBeUndefined();
    expect(() => validateWebhookResponseTemplate("", "template")).toThrow();
    expect(validateWebhookResponseTemplate('{"ok": {{ok}}}', "template")).toBe('{"ok": {{ok}}}');
  });

  it("defaults paramMapping to passthrough and rejects legacy or invalid modes", () => {
    expect(DEFAULT_WEBHOOK_PARAM_MAPPING).toEqual({ mode: "passthrough", rules: [] });
    expect(validateWebhookParamMapping(undefined)).toEqual({ mode: "passthrough", rules: [] });
    expect(() => validateWebhookParamMapping({ mode: "explicit", rules: [] })).toThrow();
    expect(() => validateWebhookParamMapping({ mode: "invalid", rules: [] })).toThrow();
  });

  it("validates paramMapping rules and rejects prototype pollution paths", () => {
    const valid = validateWebhookParamMapping({
      mode: "rules",
      rules: [
        { target: "repo", source: "body.repository.full_name", type: "string", required: true },
        { target: "count", source: "query.limit", type: "number", defaultValue: 10 },
      ],
    });
    expect(valid.mode).toBe("rules");
    expect(valid.rules).toHaveLength(2);

    expect(() =>
      validateWebhookParamMapping({
        mode: "rules",
        rules: [{ target: "__proto__", source: "body.x" }],
      }),
    ).toThrow();
    expect(() =>
      validateWebhookParamMapping({
        mode: "rules",
        rules: [{ target: "x", source: "body.constructor.prototype" }],
      }),
    ).toThrow();
  });

  it("normalizes corrupted paramMapping safely to passthrough", () => {
    expect(normalizeWebhookParamMapping(null)).toEqual({ mode: "passthrough", rules: [] });
    expect(
      normalizeWebhookParamMapping({
        mode: "invalid",
        rules: [
          { target: "__proto__", source: "a" },
          { target: "ok", source: "body.ok" },
        ],
      }),
    ).toEqual({
      mode: "passthrough",
      rules: [{ target: "ok", source: "body.ok", type: "auto" }],
    });
  });
});

describe("resolveWebhookParams", () => {
  it("defaults to passthrough mode, merging defaults, query, body, and nested params while stripping control keys", () => {
    const res = resolveWebhookParams({
      defaultParams: { a: "default", env: "prod" },
      body: {
        targetId: "headless:pool-1",
        waitSec: 30,
        b: 42,
        params: { c: true, env: "staging" },
      },
      query: { waitSec: "10", q: "hello" },
    });
    expect(res).toEqual({
      ok: true,
      params: { a: "default", env: "staging", q: "hello", b: 42, c: true },
      mappedKeys: ["a", "env", "q", "b", "c"],
    });
  });

  it("supports rules mode with dot-path, array index, headers, rawBody, and coercion", () => {
    const res = resolveWebhookParams({
      defaultParams: { keepMe: "yes" },
      mapping: {
        mode: "rules",
        rules: [
          { target: "firstTag", source: "body.tags.0.name", type: "string", required: true },
          { target: "shorthandVal", source: "nested.num", type: "number" },
          { target: "isDry", source: "query.dry", type: "boolean" },
          { target: "extra", source: "query.meta", type: "json" },
          { target: "eventType", source: "header.X-GitHub-Event", type: "string" },
          { target: "leakedAuth", source: "header.Authorization", defaultValue: "redacted" },
          { target: "leakedCookie", source: "header.cookie", defaultValue: "none" },
          { target: "payload", source: "$body" },
          { target: "raw", source: "rawBody" },
          { target: "fallback", source: "body.missing", defaultValue: "fallback-val" },
        ],
      },
      body: {
        tags: [{ name: "v1.2.3" }],
        nested: { num: "42.5" },
        unmapped: "should-not-appear",
      },
      rawBody: '{"tags":[{"name":"v1.2.3"}]}',
      query: { dry: "yes", meta: '{"source":"ci"}' },
      headers: {
        "x-github-event": "push",
        authorization: "Bearer super-secret",
        cookie: "session=secret",
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.params).toEqual({
      keepMe: "yes",
      firstTag: "v1.2.3",
      shorthandVal: 42.5,
      isDry: true,
      extra: { source: "ci" },
      eventType: "push",
      leakedAuth: "redacted",
      leakedCookie: "none",
      payload: {
        tags: [{ name: "v1.2.3" }],
        nested: { num: "42.5" },
        unmapped: "should-not-appear",
      },
      raw: '{"tags":[{"name":"v1.2.3"}]}',
      fallback: "fallback-val",
    });
    expect(res.params.unmapped).toBeUndefined();
  });

  it("returns structured error on missing required field or coercion failure", () => {
    const missing = resolveWebhookParams({
      mapping: {
        mode: "rules",
        rules: [{ target: "orderId", source: "body.order.id", required: true }],
      },
      body: {},
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("WEBHOOK_PARAM_MISSING");
      expect(missing.field).toBe("orderId");
    }

    const badNum = resolveWebhookParams({
      mapping: {
        mode: "rules",
        rules: [{ target: "qty", source: "body.qty", type: "number" }],
      },
      body: { qty: "not-a-number" },
    });
    expect(badNum.ok).toBe(false);
    if (!badNum.ok) {
      expect(badNum.code).toBe("WEBHOOK_PARAM_INVALID");
      expect(badNum.field).toBe("qty");
    }

    const badJson = resolveWebhookParams({
      mapping: {
        mode: "rules",
        rules: [{ target: "cfg", source: "body.cfg", type: "json" }],
      },
      body: { cfg: "{broken" },
    });
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.code).toBe("WEBHOOK_PARAM_INVALID");
      expect(badJson.field).toBe("cfg");
    }
  });
});

describe("renderWebhookResponseTemplate", () => {
  it("renders JSON-aware templates with proper escaping and raw JSON insertion", () => {
    const res = renderWebhookResponseTemplate(
      '{"ok": {{ok}}, "msg": "Result: {{output.note}}", "points": {{output.points}}, "data": {{output}}, "missing": {{output.none}}}',
      {
        ok: true,
        output: {
          note: 'Line 1 "quoted"\nLine 2',
          points: 88,
        },
      },
    );
    expect(res.contentType).toBe("application/json; charset=utf-8");
    expect(JSON.parse(res.body)).toEqual({
      ok: true,
      msg: 'Result: Line 1 "quoted"\nLine 2',
      points: 88,
      data: { note: 'Line 1 "quoted"\nLine 2', points: 88 },
      missing: null,
    });
  });

  it("renders plain-text templates safely", () => {
    const res = renderWebhookResponseTemplate(
      "status={{status}} points={{output.points}} firstArtifact={{artifacts.0.name}}",
      {
        status: "success",
        output: { points: 120 },
        artifacts: [{ name: "report.png" }],
      },
    );
    expect(res.contentType).toBe("text/plain; charset=utf-8");
    expect(res.body).toBe("status=success points=120 firstArtifact=report.png");
  });

  it("blocks prototype properties in template paths", () => {
    const res = renderWebhookResponseTemplate("val={{constructor.name}}", { ok: true });
    expect(res.body).toBe("val=");
  });
});
