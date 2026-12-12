import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadLocalEnv } from "./load-env.mjs";

loadLocalEnv(process.cwd());

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "..");
const outPath = path.join(packageRoot, "sdk-types", "index.d.ts");
const localBuiltPath = path.join(repoRoot, "packages/script-sdk/dist/dts.js");

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};
const urlArg =
  readArg("--url") ?? (!fs.existsSync(localBuiltPath) ? process.env.PILOT_URL : undefined);

let dts;
if (urlArg) {
  const baseUrl = urlArg.replace(/\/+$/, "");
  const token = readArg("--token") ?? process.env.PILOT_TOKEN ?? process.env.PILOT_API_TOKEN;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const endpoint = `${baseUrl}/api/scripts/sdk.d.ts`;
  console.log(`正在从 ${endpoint} 同步最新 @pilot/script-sdk 类型声明...`);
  const res = await fetch(endpoint, { headers });
  if (!res.ok) {
    console.error(`同步失败 (HTTP ${res.status}): ${await res.text()}`);
    process.exit(1);
  }
  dts = await res.text();
} else {
  if (!fs.existsSync(localBuiltPath)) {
    console.error(
      `未找到本地平台产物 ${path.relative(repoRoot, localBuiltPath)}（先在仓库根运行 npm run build）`,
    );
    process.exit(1);
  }
  console.log(`正在从本地平台产物 ${path.relative(repoRoot, localBuiltPath)} 生成类型声明...`);
  const mod = await import(pathToFileURL(localBuiltPath).href);
  dts = String(mod.getSdkDts());
}

const match = /declare module "@pilot\/script-sdk" \{([\s\S]*?)\n\}\s*$/.exec(dts);
if (!match) {
  console.error("类型声明不是有效的 @pilot/script-sdk 格式，已中止覆盖。");
  process.exit(1);
}

const body = match[1]
  .split("\n")
  .map((line) => (line.startsWith("  ") ? line.slice(2) : line))
  .join("\n")
  .trim();
if (!body.includes("export function defineScript")) {
  console.error("类型声明缺少 defineScript 声明，已中止覆盖。");
  process.exit(1);
}

const nextContent = `${body}\n`;
fs.mkdirSync(path.dirname(outPath), { recursive: true });
if (fs.existsSync(outPath) && fs.readFileSync(outPath, "utf8") === nextContent) {
  console.log(`类型声明已是最新 -> ${path.relative(repoRoot, outPath)} (${body.length} bytes)`);
} else {
  fs.writeFileSync(outPath, nextContent, "utf8");
  console.log(`同步完成 -> ${path.relative(repoRoot, outPath)} (${body.length} bytes)`);
}
