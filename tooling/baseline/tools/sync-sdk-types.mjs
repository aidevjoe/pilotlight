import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(packageRoot, "sdk-types", "index.d.ts");

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const baseUrl = (readArg("--url") ?? "http://127.0.0.1:8765").replace(/\/+$/, "");
const token = readArg("--token") ?? process.env.PILOT_API_TOKEN;

const headers = token ? { Authorization: `Bearer ${token}` } : {};
const endpoint = `${baseUrl}/api/scripts/sdk.d.ts`;

console.log(`正在从 ${endpoint} 同步最新 @pilot/script-sdk 类型声明...`);
const res = await fetch(endpoint, { headers });
if (!res.ok) {
  console.error(`同步失败 (HTTP ${res.status}): ${await res.text()}`);
  process.exit(1);
}

const dts = await res.text();
const match = /declare module "@pilot\/script-sdk" \{([\s\S]*?)\n\}\s*$/.exec(dts);
if (!match) {
  console.error("响应内容不是有效的 @pilot/script-sdk 类型声明文件，已中止覆盖。");
  process.exit(1);
}

const body = match[1]
  .split("\n")
  .map((line) => (line.startsWith("  ") ? line.slice(2) : line))
  .join("\n")
  .trim();
if (!body.includes("export function defineScript")) {
  console.error("响应内容缺少 defineScript 声明，已中止覆盖。");
  process.exit(1);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${body}\n`, "utf8");
console.log(`同步完成 -> ${path.relative(packageRoot, outPath)} (${body.length} bytes)`);
