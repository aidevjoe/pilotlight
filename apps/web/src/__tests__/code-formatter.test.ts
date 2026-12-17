import { describe, expect, it } from "vitest";
import { formatCodeSource } from "../components/scripts/codeFormatter.js";

describe("formatCodeSource", () => {
  it("formats TypeScript code with prettier standalone", async () => {
    const input = `import {defineScript} from '@pilot/script-sdk'\nexport default defineScript({async run(ctx){return {status:"done",summary:"ok"}}})`;
    const output = await formatCodeSource(input, "ts");
    expect(output).toContain('import { defineScript } from "@pilot/script-sdk";');
    expect(output).toContain("async run(ctx) {");
    expect(output).toContain('status: "done",');
  });

  it("formats JavaScript code with prettier standalone", async () => {
    const input = `import {defineScript} from '@pilot/script-sdk'\nexport default defineScript({async run(ctx){const x=1+2;return {status:"done",summary:\`\${x}\`}}})`;
    const output = await formatCodeSource(input, "js");
    expect(output).toContain('import { defineScript } from "@pilot/script-sdk";');
    expect(output).toContain("const x = 1 + 2;");
  });

  it("formats JSON with 2-space indentation", async () => {
    const output = await formatCodeSource('{"a":1,"b":[2,3]}', "json");
    expect(output).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n');
  });

  it("returns whitespace-only input unchanged", async () => {
    expect(await formatCodeSource("   \n", "ts")).toBe("   \n");
  });
});
