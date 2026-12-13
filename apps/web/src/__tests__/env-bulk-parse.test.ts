import { describe, expect, it } from "vitest";
import { parseBulkEnvText } from "../lib/env-bulk-parse.js";

describe("parseBulkEnvText", () => {
  it("parses export and KEY=VALUE lines with comments and quotes", () => {
    const input = `
# Account 1
export MY_COOKIE="token=abc; user=1"
MY_TOKEN='plain-secret' # inline remark
PLAIN_VAR=hello_world
`;
    const res = parseBulkEnvText(input);
    expect(res.errors).toEqual([]);
    expect(res.items).toEqual([
      { lineNumber: 3, name: "MY_COOKIE", value: "token=abc; user=1", remark: "Account 1" },
      { lineNumber: 4, name: "MY_TOKEN", value: "plain-secret", remark: "inline remark" },
      { lineNumber: 5, name: "PLAIN_VAR", value: "hello_world", remark: "" },
    ]);
  });

  it("supports raw value lines when defaultName is provided", () => {
    const input = `
# First cookie
token_1_value; extra=1
# Second cookie
token_2_value; extra=2
`;
    const res = parseBulkEnvText(input, "MY_COOKIE");
    expect(res.errors).toEqual([]);
    expect(res.items).toEqual([
      { lineNumber: 3, name: "MY_COOKIE", value: "token_1_value; extra=1", remark: "First cookie" },
      {
        lineNumber: 5,
        name: "MY_COOKIE",
        value: "token_2_value; extra=2",
        remark: "Second cookie",
      },
    ]);
  });

  it("reports invalid lines when defaultName is not set", () => {
    const input = `
VALID_KEY=123
not a valid line
123_BAD_NAME=456
`;
    const res = parseBulkEnvText(input);
    expect(res.items).toHaveLength(1);
    expect(res.errors).toEqual([
      { lineNumber: 3, raw: "not a valid line", reason: "invalid_format" },
      { lineNumber: 4, raw: "123_BAD_NAME=456", reason: "invalid_name" },
    ]);
  });
});
